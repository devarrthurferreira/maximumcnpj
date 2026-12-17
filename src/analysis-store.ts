import {matchesOutgoingPublication,type OutgoingVerification} from './outgoing-difal-verification.ts';
import {DIFAL_VERSION,DIFAL_OPT_IN_VERSION,type DifalSummary} from './difal.ts';
import {fiscalEvidence,ISSUANCE_POLICY} from './issuance-purchases.ts';
import {DRE_LEASE_MS} from '../public/dre-request-timing.js';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {collection,scope,audit} from './store.ts';
import type {Doc} from './store.ts';
import {AppError,need,digest,escapeRegex,text,integer} from './security.ts';
import {write,withJob} from './lookup-db.ts';
import type {LookupActor} from './lookup-db.ts';
import {createGeneration,getGeneration,withGeneration} from './generation-store.ts';
import {generationSimulator,selectAnalysisSourceMonths} from './simulator-store.ts';
import {createAnalysisSimulation,createSimulation,getSimulation,validateSimulationRequest,assertSimulationNotDeleted,removeAnalysisSimulationSnapshot} from './simulation-history.ts';
import {readRbt12Reference,rbt12InputSource} from './simulation-extrato.ts';
import {buildSimulationRbt12Schedule,describeRbt12Estimate} from '../public/simulator-rbt12.js';
import {baselineMonth} from '../public/simulator-monthly.js';
import {JAN_SEP_POLICY,JAN_SEP_MODEL_VERSION,buildAnalysisPeriod,selectAnalysisPeriod,isAnalysisMonth} from '../public/analysis-period.js';
import type {AnalysisPeriod} from '../public/analysis-period.js';
import {resolveRegimeSelection,requiresSimplesReference,comparisonRegimeSelection,issuanceRegimeSelection} from '../public/regime-selection.js';
import {upgradeDifalPolicy,OUTGOING_DIFAL_RULE} from '../public/simulator-engine.js';
import {rentalIssRefreshPending,rentalIssVersionForSource,regularIssVersionForSource} from './rental-iss-refresh.ts';
import type {DifalPolicy} from '../public/simulator-engine.js';
import {ANALYSIS_VERSION,ANALYSIS_GROUPS,ACCOUNTING_FIELDS,analysisObject,analysisId,analysisRevision,
  analysisYear,analysisSelection,analysisDifalPolicy,checkOutgoingDifalScope,defaultFiscalData,effectiveAnalysisDifalPolicy,parseFiscalData,parseAccountingData,accountingForYear} from './analysis-contract.ts';
import type {AnalysisConfig,AccountingData,FiscalData,AnalysisIssue} from './analysis-contract.ts';
import {accountingOnlyPeriod,partialAnalysisAvailability,incompleteSnapshot,partialSnapshotFields} from './analysis-partial.ts';
import type {MissingSector,PartialAnalysis} from './analysis-partial.ts';
import {retainLatestAnalysisSimulation} from './simulation-retention.ts';
import {presumedBaseEligibility,priorPendingSnapshotIds} from './simulation-model-upgrade.ts';
import {analysisDeletion,analysisDeletionStarted,assertAnalysisNotDeleted,companyHasAnalysisDeletion,reserveAnalysisDeletion} from './analysis-deletion.ts';
import type {AnalysisDeletionReceipt} from './analysis-deletion.ts';

type Author={id:string;name:string};
type Sector<T>={revision:number;status:'DRAFT'|'COMPLETE';data:T;completedAt:Date|null;updatedAt:Date;updatedBy:Author;
  confirmation?:{fingerprint:string;generationId:string;purchaseJobId:string;salesJobId:string;extractionId:string|null;months:string[];configRevision:number;analysisPeriod?:AnalysisPeriod}|null};
type Current={id:string;analysisRevision:number|null;createdAt:Date;modelVersion:string|null;legacy:boolean;sourceFingerprint?:string|null;fiscalDataUsed?:boolean;sourceMonths?:string[];rentalIssPolicyVersion?:string;regularIssPolicyVersion?:string;issuancePolicy?:string;outgoingDifalRule?:string;calculationKey?:string;};
type Analysis=Doc & {clientId:string;company:{name:string;code:string|null;cnpj?:string|null};version:string;activated:boolean;revision:number;
  config:AnalysisConfig;fiscal:Sector<FiscalData>;accounting:Sector<AccountingData>;currentSimulation:Current|null;
  legacy:boolean;legacyReference?:{simulationId:string;monthlyInputsPreserved:boolean};createdAt:Date;createdBy:Author;updatedAt:Date;
  leaseOwner?:string;leaseUntil?:Date;lastGeneration?:{requestId:string;revision:number;simulationId:string};
  deletionStartedAt?:Date;deletionActor?:string;deletionRevision?:number};
type SavedWork=Pick<Analysis,'config'|'fiscal'|'accounting'>;
type Source=Awaited<ReturnType<typeof generationSimulator>>;
export type AnalysisReadOptions={summary?:boolean;includeSource?:boolean};
type SourceError={code:string;message:string};
type Readiness={ready:boolean;issues:AnalysisIssue[];months:string[];checked:Awaited<ReturnType<typeof fiscalSource>>|null;
  source:Source|null;sourceError:SourceError|null;analysisPeriod:AnalysisPeriod|null;partial:PartialAnalysis;verification?:'SAVED'};
const PAGE_SIZE=20;
const author=(actor:LookupActor):Author=>({id:actor._id,name:actor.name});
export const ANALYSIS_CONFLICT_MESSAGE='A análise mudou ou está sendo gerada. Reabra os dados antes de salvar para preservar o trabalho de todos.';
const conflict=()=>new AppError(409,'ANALYSIS_CONFLICT',ANALYSIS_CONFLICT_MESSAGE);
const missingGeneration=(error:unknown)=>error instanceof AppError && ['NOT_FOUND','GENERATION_DELETED'].includes(error.code);
const unavailableGeneration=()=>new AppError(409,'ANALYSIS_GENERATION_UNAVAILABLE',
  'Os relatórios de entradas e saídas vinculados a esta análise não estão mais disponíveis. Prepare novos relatórios no setor Fiscal e importe os arquivos novamente. As informações preenchidas e as versões salvas continuam preservadas.');
const leaseFree=()=>({$or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lt:new Date()}}]});
const active=()=>({deletionStartedAt:{$exists:false}});

async function analyses(){
  return collection('analyses');
}
async function record(id:string):Promise<Analysis>{
  const value=await(await analyses()).findOne(scope({_id:analysisId(id),...active()}));
  need(value && !await analysisDeletion(id),'Análise não encontrada.',404,'NOT_FOUND');return value as Analysis;
}
function ordered(value:any):any {
  if(value instanceof Date)return value.toISOString();
  if(Array.isArray(value))return value.map(ordered);
  if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,ordered(value[key])]));
  return value;
}
function fingerprint(source:Source,reference:unknown,config:AnalysisConfig,data:FiscalData){
  // Showing a new optional estimate must not invalidate a previously confirmed fiscal sector.
  // A new election captures its full evidence under its own revision.
  const legacy=source.outgoingDifalEligible===true && !Object.hasOwn(data.difalPolicy,'outgoingChoice');
  const originalSummary=(difal:DifalSummary|null|undefined)=>difal?.version===DIFAL_OPT_IN_VERSION
    ?{...difal,version:DIFAL_VERSION,baseCents:0,amountCents:0,eligibleLines:0,pendingLines:0}:difal;
  const sales=legacy?{...source.sales,difal:originalSummary(source.sales.difal)}:source.sales;
  const monthlyReports=source.monthlyReports.map(row=>{
    const evidence=fiscalEvidence(row);
    if(!legacy)return evidence;
    const {outgoingDifalEligible:_,...original}=evidence;
    return {...original,difal:originalSummary(row.difal)};
  });
  return digest(JSON.stringify(ordered({generationId:source.generationId,clientId:source.clientId,purchases:source.purchases,sales,
    monthlyReports,fields:source.fields,period:source.period,analysisPeriod:source.analysisPeriod,importedOperationAudit:source.importedOperationAudit,operationVersion:source.operationVersion,
    reference,year:config.year,regimeSelection:config.regimeSelection,salesAnnex:data.salesAnnex,serviceAnnex:data.serviceAnnex,
    difalPolicy:data.difalPolicy,icmsOutside:data.icmsOutside,monthlyOverrides:data.monthlyOverrides,
    ...(data.cbsIbsPercent!==undefined&&data.cbsIbsPercent!==100?{cbsIbsPercent:data.cbsIbsPercent}:{})})));
}
async function fiscalSource(item:Analysis,data=item.fiscal.data,onSource?:(source:Source)=>void,legacyComparison=false){
  need(data.generationId,'Importe as entradas e saídas da empresa.',422,'ANALYSIS_FISCAL_INCOMPLETE');
  let source:Source;
  try{source=await generationSimulator(data.generationId,item.clientId,{periodPolicy:JAN_SEP_POLICY,legacyComparison});}
  catch(error){if(missingGeneration(error))throw unavailableGeneration();throw error;}
  // The Fiscal form still needs the reconciled months while its RBT12 is pending.
  onSource?.(source);
  let months=source.monthlyReports?.map(row=>row.sourceMonth)||[];
  need(source.analysisPeriod?.complete && months.length>=1,
    'Os relatórios precisam ter pelo menos uma competência disponível entre janeiro e setembro.',422,'ANALYSIS_PERIOD_INCOMPLETE');
  let reference:unknown=null;
  const kind=rbt12InputSource(data.rbt12Source,data.rbt12Source==='MANUAL'?data.rbt12ManualConfirmed:undefined,
    data.rbt12ExtractionId,data.rbt12??undefined,data.rbt12Source==='NOT_REQUIRED'?item.config.regimeSelection:comparisonRegimeSelection(item.config.regimeSelection));
  if(kind==='MANUAL')reference={source:'MANUAL',rbt12Cents:Math.round(data.rbt12!*100)};
  else {
    if(kind==='SIMPLES_SECTION_22')reference=await readRbt12Reference(data.rbt12ExtractionId,item.clientId,data.rbt12??undefined);
    const schedule=buildSimulationRbt12Schedule(reference,source.monthlyReports!,source.analysisPeriod);
    if(!schedule.complete){
      const partial=schedule.rows.filter(row=>row.status!=='CONFIRMED');
      source.warnings.push('Simples Nacional com histórico parcial. '+partial.map(row=>row.sourceMonth+' · '+describeRbt12Estimate(row)).join(' '));
      onSource?.(source);
    }
  }
  if(data.rbt12DocumentId){
    const document=await(await collection('simplesDocuments')).findOne(scope({_id:data.rbt12DocumentId,clientId:item.clientId}));
    need(document,'O arquivo do extrato não pertence a esta empresa.',409,'RBT12_COMPANY');
    need(data.rbt12Source==='SIMPLES_SECTION_22' && document.extractionId===data.rbt12ExtractionId && document.status==='READY',
      'O extrato foi alterado ou sua leitura não está concluída. Confira a referência antes de concluir o Fiscal.',409,'RBT12_EXTRACTION');
    need(!document.fileSha256 || document.fileSha256===(reference as any)?.fileSha256,
      'A leitura não corresponde ao arquivo atual do extrato.',409,'RBT12_EXTRACTION');
  }
  if(data.monthlyOverrides){
    const covered=new Set(data.monthlyOverrides.map(row=>row.sourceMonth)),newMonths=months.filter(month=>!covered.has(month));
    if(newMonths.length)source.warnings.push(`Competências sem ajuste fiscal manual: ${newMonths.join(', ')}. Foram utilizados os valores originais dos relatórios.`);
  }
  return {source,months,reference,fingerprint:fingerprint(source,reference,item.config,data)};
}
function savedAnalysisPeriod(item:SavedWork):AnalysisPeriod|null{
  const confirmation=item.fiscal.confirmation;
  if(!confirmation||confirmation.generationId!==item.fiscal.data.generationId)return null;
  if(confirmation.analysisPeriod?.version===JAN_SEP_POLICY)return confirmation.analysisPeriod;
  const months=confirmation.months;
  if(!months?.length)return null;
  try{const period={startMonth:months[0],endMonth:months.at(-1)!,months:months.length};return buildAnalysisPeriod(period,period);}
  catch{return null;}
}
async function readiness(item:Analysis,legacyComparison=false):Promise<Readiness>{
  const issues:AnalysisIssue[]=[];let checked:Awaited<ReturnType<typeof fiscalSource>>|null=null,source:Source|null=null,sourceError:SourceError|null=null;
  if(item.fiscal.status!=='COMPLETE')issues.push({code:'FISCAL_NOT_CONFIRMED',sector:'fiscal',message:'Salve e conclua o setor Fiscal.'});
  try{checked=await fiscalSource(item,item.fiscal.data,value=>{source=value;},legacyComparison);}
  catch(error){if(!(error instanceof AppError))throw error;issues.push({code:error.code,sector:'fiscal',message:error.message});
    if(!source)sourceError={code:error.code,message:error.message};}
  if(checked && item.fiscal.status==='COMPLETE' && (item.fiscal.confirmation?.fingerprint!==checked.fingerprint || item.fiscal.confirmation.configRevision!==item.config.revision)){
    issues.push({code:'FISCAL_SOURCE_CHANGED',sector:'fiscal',message:'Os arquivos ou as opções fiscais mudaram após a confirmação. Confira e conclua o Fiscal novamente.'});
  }
  if(item.accounting.status!=='COMPLETE')issues.push({code:'ACCOUNTING_NOT_CONFIRMED',sector:'accounting',message:'Salve e conclua as despesas do setor Contábil.'});
  const fiscalPeriod=(source as Source|null)?.analysisPeriod||savedAnalysisPeriod(item);
  const accounting=accountingForYear(item.accounting.data,fiscalPeriod?.sourceYear).months.filter(row=>isAnalysisMonth(row.sourceMonth,fiscalPeriod?.sourceYear)&&ACCOUNTING_FIELDS.some(key=>row[key]!==null));
  const available=fiscalPeriod?.includedMonths||checked?.months||[];
  const accountingMonths=available.filter(month=>accounting.some(row=>row.sourceMonth===month&&ACCOUNTING_FIELDS.every(key=>row[key]!==null)));
  // A completed accounting sector may have no movement or no values for an individual fiscal month.
  // Keep the fiscal competence and mark missing accounting amounts as provisional in the generated source.
  const months=accountingMonths.length?available:accountingMonths;
  const analysisPeriod=months.length&&fiscalPeriod?selectAnalysisPeriod(fiscalPeriod,months):fiscalPeriod;
  if(!accounting.length || accounting.some(row=>ACCOUNTING_FIELDS.some(key=>row[key]===null))){
    issues.push({code:'ACCOUNTING_VALUES_MISSING',sector:'accounting',message:'Preencha todas as despesas dos meses utilizados; deixe inteiramente vazios os meses sem dados.'});
  }
  if(available.length&&!months.length){
    issues.push({code:'ACCOUNTING_MONTHS_MISMATCH',sector:'accounting',message:'Preencha ao menos uma competência disponível no Fiscal para gerar o relatório consolidado.'});
  }
  return partialReadiness(item,{ready:issues.length===0,issues,months,analysisPeriod,checked,source,sourceError});
}

/** Navigation describes saved work only. It never authorizes publication or validates source files. */
function savedReadiness(item:SavedWork):Readiness{
  const issues:AnalysisIssue[]=[],confirmation=item.fiscal.confirmation;
  const fiscalPeriod=savedAnalysisPeriod(item),available=fiscalPeriod?.includedMonths||[];
  if(item.fiscal.status!=='COMPLETE')issues.push({code:'FISCAL_NOT_CONFIRMED',sector:'fiscal',message:'Salve e conclua o setor Fiscal.'});
  if(!item.fiscal.data.generationId)issues.push({code:'ANALYSIS_FISCAL_INCOMPLETE',sector:'fiscal',message:'Importe as entradas e saídas da empresa.'});
  if(item.fiscal.status==='COMPLETE'&&(!confirmation||confirmation.configRevision!==item.config.revision||
    confirmation.generationId!==item.fiscal.data.generationId||!confirmation.fingerprint||!confirmation.analysisPeriod?.complete||!available.length)){
    issues.push({code:'FISCAL_SOURCE_CHANGED',sector:'fiscal',message:'Confira e conclua o Fiscal para estas escolhas da análise.'});
  }
  if(item.accounting.status!=='COMPLETE')issues.push({code:'ACCOUNTING_NOT_CONFIRMED',sector:'accounting',message:'Salve e conclua as despesas do setor Contábil.'});
  const accounting=accountingForYear(item.accounting.data,fiscalPeriod?.sourceYear).months.filter(row=>isAnalysisMonth(row.sourceMonth,fiscalPeriod?.sourceYear)&&ACCOUNTING_FIELDS.some(key=>row[key]!==null));
  const accountingMonths=available.filter(month=>accounting.some(row=>row.sourceMonth===month&&ACCOUNTING_FIELDS.every(key=>row[key]!==null)));
  // A completed accounting sector may have no movement or no values for an individual fiscal month.
  // Keep the fiscal competence and mark missing accounting amounts as provisional in the generated source.
  const months=accountingMonths.length?available:accountingMonths;
  const analysisPeriod=months.length&&fiscalPeriod?selectAnalysisPeriod(fiscalPeriod,months):fiscalPeriod;
  if(!accounting.length||accounting.some(row=>ACCOUNTING_FIELDS.some(key=>row[key]===null))){
    issues.push({code:'ACCOUNTING_VALUES_MISSING',sector:'accounting',message:'Preencha todas as despesas dos meses utilizados; deixe inteiramente vazios os meses sem dados.'});
  }
  if(available.length&&!months.length){
    issues.push({code:'ACCOUNTING_MONTHS_MISMATCH',sector:'accounting',message:'Preencha ao menos uma competência disponível no Fiscal para gerar o relatório consolidado.'});
  }
  return partialReadiness(item,{ready:issues.length===0,issues,months,analysisPeriod,checked:null,source:null,sourceError:null,verification:'SAVED'});
}

function partialReadiness(item:SavedWork,ready:Omit<Readiness,'partial'>):Readiness{
  // Summary navigation can offer a preflight, but generateAnalysis always verifies the current documents again.
  const fiscalDataUsed=!!ready.checked||ready.verification==='SAVED'&&!!item.fiscal.data.generationId;
  const partial=partialAnalysisAvailability(item,ready.issues,{fiscalDataUsed});
  if(partial.allowed){
    if(partial.fiscalDataUsed){
      const period=ready.checked?.source.analysisPeriod||savedAnalysisPeriod(item),months=partial.missingSectors.includes('accounting')?period?.includedMonths||[]:ready.months;
      return {...ready,partial,analysisPeriod:period&&months.length?selectAnalysisPeriod(period,months):period,months};
    }
    const period=partial.missingSectors[0]==='fiscal'?accountingOnlyPeriod(item.accounting.data):ready.checked?.source.analysisPeriod||savedAnalysisPeriod(item);
    return {...ready,partial,analysisPeriod:period||null,months:period?.includedMonths||[]};
  }
  return {...ready,partial};
}

async function presentation(item:Analysis,options:AnalysisReadOptions={},prepared?:Readiness){
  const {checked,source,sourceError,...ready}=options.summary?savedReadiness(item):prepared||await readiness(item);
  const {workspaceId:_workspace,_id:id,leaseOwner:_owner,leaseUntil:_until,activated:_activated,lastGeneration:_last,...rest}=item;
  const current=item.currentSimulation;
  let capturedMonths=current?.sourceMonths;
  if(current&&!options.summary&&!capturedMonths&&ready.months.length){
    const snapshot=await(await collection('simulations')).findOne(scope({_id:current.id,clientId:item.clientId,deletedAt:{$exists:false}}),{projection:{'analysisPeriod.includedMonths':1}});
    capturedMonths=snapshot?.analysisPeriod?.includedMonths;
  }
  const coverageChanged=!!current&&ready.months.length>0&&Array.isArray(capturedMonths)&&!isDeepStrictEqual(capturedMonths,ready.months);
  const comparisonStale=!options.summary&&current?.issuancePolicy!==ISSUANCE_POLICY&&
    (comparisonRegimeSelection(item.config.regimeSelection).selected.length<4||
      !!checked?.source.monthlyReports.some(row=>row.purchaseReview&&ready.months.includes(row.sourceMonth)));
  const rentalPolicyStale=!options.summary&&rentalIssRefreshPending(current,checked?.source);
  const regularIssPolicy=!options.summary&&current&&checked
    ?regularIssVersionForSource(checked.source.monthlyReports.filter(row=>ready.months.includes(row.sourceMonth)),item.fiscal.data.monthlyOverrides,checked.source.company.code)
    :null;
  const policy=item.fiscal.data.difalPolicy;
  const outgoingStale=policy.version==='DIFAL_SCENARIOS_V2'&&policy.outgoingChoice==='INCLUDE'&&current?.outgoingDifalRule!==OUTGOING_DIFAL_RULE;
  const regularIssStale=!!regularIssPolicy&&current?.regularIssPolicyVersion!==regularIssPolicy;
  const canCompleteAccounting=item.accounting.status==='DRAFT'&&ready.issues.every(issue=>issue.sector!=='accounting'||issue.code==='ACCOUNTING_NOT_CONFIRMED')&&
    (!!ready.analysisPeriod?.sourceYear||!!accountingOnlyPeriod(item.accounting.data));
  const analysis={...rest,accounting:{...item.accounting,data:accountingForYear(item.accounting.data,ready.analysisPeriod?.sourceYear)},id,periodPolicy:JAN_SEP_POLICY,readiness:{...ready,canCompleteAccounting},currentSimulation:current?{...current,stale:outgoingStale || coverageChanged || comparisonStale || rentalPolicyStale || regularIssStale || current.legacy || current.modelVersion!==JAN_SEP_MODEL_VERSION || current.analysisRevision!==item.revision ||
    (!options.summary&&(current.fiscalDataUsed===true)!==(ready.partial.fiscalDataUsed===true))||
    (!options.summary&&(!ready.partial.missingSectors.includes('fiscal')||ready.partial.fiscalDataUsed===true)&&
      (!checked || checked.fingerprint!==(current.sourceFingerprint??item.fiscal.confirmation?.fingerprint)))}:null};
  return {analysis,...(options.includeSource?{source,sourceError}:{})};
}
async function visible(item:Analysis,options:AnalysisReadOptions={},prepared?:Readiness){
  return (await presentation(item,options,prepared)).analysis;
}
function reportSector(item:SavedWork|undefined,kind:'fiscal'|'accounting',issues:AnalysisIssue[]){
  const saved=item?.[kind];
  if(!saved || (saved.status!=='COMPLETE' && !saved.revision))return {status:'EMPTY',updatedAt:null,updatedBy:null};
  const status=saved.status==='COMPLETE'?(issues.some(issue=>issue.sector===kind)?'REVIEW':'COMPLETE'):'DRAFT';
  return {status,updatedAt:saved.updatedAt,updatedBy:saved.updatedBy?.name||null};
}

/** One row per registered company, including companies that have never opened an analysis. */
export async function sectorProgress(after:string|null){
  const batchSize=250;
  const clients=await collection('clients');
  type ProgressClient={_id:string;code?:string;name:string;cnpj?:string;active:boolean;analysis?:(SavedWork & {_id:string;currentSimulation?:Current})};
  const rows=await clients.aggregate<ProgressClient>([
    {$match:scope(after===null?{}:{_id:{$gt:analysisId(after)}})},
    {$sort:{_id:1}},{$limit:batchSize+1},
    {$project:{code:1,name:1,cnpj:1,active:1}},
    {$lookup:{from:'analyses',localField:'_id',foreignField:'clientId',as:'work',pipeline:[
      {$match:scope(active())},{$project:{_id:1,config:1,fiscal:1,accounting:1,'currentSimulation.id':1}}
    ]}},
    {$set:{analysis:{$first:'$work'}}},{$unset:'work'}
  ]).toArray();
  const batch=rows.slice(0,batchSize);
  return {items:batch.map(({_id,code,name,cnpj,active,analysis})=>{
    const issues=analysis?savedReadiness(analysis).issues:[];
    return {clientId:_id,analysisId:analysis?._id??null,simulationId:analysis?.currentSimulation?.id??null,code:code??'',name,cnpj:cnpj??'',active:active===true,year:analysis?.config.year??null,
      fiscal:reportSector(analysis,'fiscal',issues),accounting:reportSector(analysis,'accounting',issues)};
  }),next:rows.length>batchSize?batch[batch.length-1]._id:null};
}

function sector<T>(data:T,actor:LookupActor,now:Date):Sector<T>{return {revision:0,status:'DRAFT',data,completedAt:null,updatedAt:now,updatedBy:author(actor),confirmation:null};}
function currentOf(snapshot:any,revision:number|null,legacy:boolean):Current{
  return {id:snapshot._id,analysisRevision:revision,createdAt:snapshot.createdAt,modelVersion:snapshot.modelVersion||null,legacy,
    sourceFingerprint:snapshot.analysisEvidence?.fiscal?.sourceFingerprint||null,fiscalDataUsed:snapshot.partialData?.fiscalDataUsed===true,
    ...(snapshot.calculationKey?{calculationKey:snapshot.calculationKey}:{}),
    ...(snapshot.result?.outgoingDifalRule?{outgoingDifalRule:snapshot.result.outgoingDifalRule}:{}),
    ...(snapshot.issuancePolicy?{issuancePolicy:snapshot.issuancePolicy}:{}),
    ...(snapshot.result?.regularIssPolicyVersion?{regularIssPolicyVersion:snapshot.result.regularIssPolicyVersion}:{}),
    ...(snapshot.result?.rentalIssPolicyVersion?{rentalIssPolicyVersion:snapshot.result.rentalIssPolicyVersion}:{}),
    ...(Array.isArray(snapshot.analysisPeriod?.includedMonths)?{sourceMonths:[...snapshot.analysisPeriod.includedMonths]}:{})};
}
/** Only explicit open/legacy writes adopt old data. Reads never migrate snapshots. */
function seedLegacy(item:Analysis,snapshot:any,actor:LookupActor){
  const now=new Date(),selection=resolveRegimeSelection(snapshot.draft?.regimeSelection);
  const fiscalRevision=item.fiscal.revision+1,accountingRevision=item.accounting.revision+1;
  // A visible bridge can already be open in another tab. Never reuse its CAS tokens when adopting another version.
  item.config={revision:item.config.revision+1,year:analysisYear(snapshot.draft?.year||item.config.year),regimeSelection:selection};
  const data=defaultFiscalData(selection);
  Object.assign(data,{generationId:snapshot.generationId,salesAnnex:snapshot.draft?.salesAnnex||1,serviceAnnex:snapshot.draft?.serviceAnnex||3,
    difalPolicy:upgradeDifalPolicy(snapshot.draft?.difalPolicy??snapshot.source?.difalPolicy),icmsOutside:snapshot.draft?.icmsOutside===true,
    cbsIbsPercent:snapshot.draft?.cbsIbsPercent??100});
  if(requiresSimplesReference(selection)) Object.assign(data,{rbt12Source:snapshot.rbt12Source==='NOT_PROVIDED'?'NOT_PROVIDED':snapshot.rbt12Source==='MANUAL'?'MANUAL':'SIMPLES_SECTION_22',
    rbt12ExtractionId:snapshot.rbt12Extraction?.id||null,rbt12:snapshot.draft?.rbt12??null,rbt12ManualConfirmed:snapshot.rbt12Manual?.confirmed===true});
  const inputs=Array.isArray(snapshot.monthlyInputs)?snapshot.monthlyInputs:[];
  const accounting:AccountingData={months:inputs.map((row:any)=>({sourceMonth:row.sourceMonth,
    salariesCents:Math.round(row.values.salaries*100),rentCents:Math.round(row.values.rent*100),cardExpensesCents:Math.round(row.values.cardExpenses*100),
    benefitsCents:Math.round(row.values.benefits*100),adminExpensesCents:Math.round(row.values.adminExpenses*100),financialExpensesCents:Math.round((row.values.financialExpenses??0)*100),financialIncomeCents:Math.round((row.values.financialIncome??0)*100)}))};
  if(inputs.length)data.monthlyOverrides=inputs.map((row:any)=>({sourceMonth:row.sourceMonth,groups:structuredClone(row.groups),serviceRevenue:row.values.serviceRevenue}));
  item.fiscal={...sector(parseFiscalData(data,selection),actor,now),revision:fiscalRevision};
  item.accounting={...sector(parseAccountingData(accounting),actor,now),revision:accountingRevision};
  item.currentSimulation=currentOf(snapshot,null,true);item.legacy=true;
  item.legacyReference={simulationId:snapshot._id,monthlyInputsPreserved:inputs.length>0};
}
async function ensureAnalysis(actor:LookupActor,clientId:string,year:2027|2028,selection:AnalysisConfig['regimeSelection'],activate:boolean,difalPolicy?:DifalPolicy,deferDifalChoice=false):Promise<{item:Analysis;created:boolean}>{
  const c=await analyses();let existing=await c.findOne(scope({clientId}));
  if(existing){
    const receipt=await analysisDeletion(existing._id);
    if(receipt || existing.deletionStartedAt){
      // The deletion was explicitly confirmed already. Repair a failed purge before opening fresh work.
      await deleteAnalysis(actor,existing._id,{expectedRevision:receipt?.revision??existing.deletionRevision,confirmed:true});
      return ensureAnalysis(actor,clientId,year,selection,activate,difalPolicy,deferDifalChoice);
    }
    return {item:existing as Analysis,created:false};
  }
  const client=await(await collection('clients')).findOne(scope({_id:clientId,active:true}));
  need(client,'Empresa ativa não encontrada.',404,'NOT_FOUND');
  checkOutgoingDifalScope(difalPolicy,client.code);
  const now=new Date(),item:Analysis={_id:randomUUID(),...scope(),version:ANALYSIS_VERSION,clientId,company:{name:client.name,code:client.code||null,cnpj:client.cnpj||null},
    activated:activate,revision:0,config:{revision:0,year,regimeSelection:selection},fiscal:sector(defaultFiscalData(selection),actor,now),
    accounting:sector({months:[]},actor,now),currentSimulation:null,legacy:false,createdAt:now,createdBy:author(actor),updatedAt:now};
  if(difalPolicy)item.fiscal.data.difalPolicy=structuredClone(difalPolicy);
  if(deferDifalChoice)item.fiscal.data.difalChoice=null;
  // Reserve only empty data. A delayed insert cannot publish a legacy seed read before another deletion.
  try{await c.insertOne(item);}
  catch(error:any){if(error.code!==11000)throw error;existing=await c.findOne(scope({clientId}));need(existing,'Não foi possível abrir a análise.',409,'ANALYSIS_CONFLICT');await assertAnalysisNotDeleted(existing._id);return {item:existing as Analysis,created:false};}
  try{
    await withAnalysis(item._id,async(current,owner)=>{
      // A concurrent sector/config write owns its data; opening must never replace it with old history.
      if(current.revision!==0 || current.config.revision!==0 || current.fiscal.revision!==0 || current.accounting.revision!==0 ||
        current.currentSimulation || await companyHasAnalysisDeletion(clientId))return;
      const latest=await(await collection('simulations')).find(scope({clientId,deletedAt:{$exists:false},analysisPublication:{$ne:'PENDING'}})).project({_id:1}).sort({createdAt:-1,_id:-1}).limit(1).next();
      if(!latest)return;
      let snapshot;
      try{snapshot=await getSimulation(latest._id);}
      catch(error){if(error instanceof AppError && error.code==='NOT_FOUND')return;throw error;}
      await preserveRevision(current);
      seedLegacy(current,snapshot,actor);
      if(difalPolicy)current.fiscal.data.difalPolicy=structuredClone(difalPolicy);
      const updated=await c.updateOne(scope({_id:item._id,revision:0,...active(),leaseOwner:owner,leaseUntil:{$gt:new Date()}}),
        {$set:{config:current.config,fiscal:current.fiscal,accounting:current.accounting,currentSimulation:current.currentSimulation,
          legacy:true,legacyReference:current.legacyReference,updatedAt:new Date()},$inc:{revision:1}});
      need(updated.matchedCount===1,conflict().message,409,'ANALYSIS_CONFLICT');
    });
  }catch(error){
    // Another active writer may have claimed the freshly reserved document. Its values win.
    if(!(error instanceof AppError) || error.code!=='ANALYSIS_CONFLICT')throw error;
  }
  const created=await record(item._id);await audit(actor._id,'analysis.open',item._id);return {item:created,created:true};
}
async function withAnalysis<T>(id:string,action:(item:Analysis,owner:string)=>Promise<T>,expected?:number,deleting=false,leaseMs=120_000):Promise<T>{
  const c=await analyses(),owner=randomUUID(),now=new Date();
  if(!deleting)await assertAnalysisNotDeleted(id);
  const item=await c.findOneAndUpdate(scope({_id:analysisId(id),...(expected===undefined?{}:{revision:expected}),...(!deleting?active():{}),...leaseFree()}),
    {$set:{leaseOwner:owner,leaseUntil:new Date(now.getTime()+leaseMs)}},{returnDocument:'after'});
  if(!item){
    if(deleting)need(await c.findOne(scope({_id:id})),'Análise não encontrada.',404,'NOT_FOUND');else await record(id);
    throw conflict();
  }
  try{if(!deleting)await assertAnalysisNotDeleted(id);return await action(item as Analysis,owner);}
  finally{await c.updateOne(scope({_id:id,leaseOwner:owner}),{$unset:{leaseOwner:'',leaseUntil:''}});}
}
// A revision is the committed state of both sectors. Save the raw stored months
// before replacing them, including the first edit of a pre-existing analysis.
async function preserveRevision(item:Analysis,change?:{kind:'config'|'fiscal'|'accounting'|'import';actor:LookupActor}){
  await assertAnalysisNotDeleted(item._id);
  const c=await collection('analysisRevisions');
  const key=scope({analysisId:item._id,revision:item.revision});
  // Match the existing unique index, including legacy revisions with a different _id.
  const revisionUpdate={
    $setOnInsert:{_id:digest(JSON.stringify([key.workspaceId,item._id,item.revision])),clientId:item.clientId,createdAt:item.updatedAt},
    $set:{snapshot:{config:item.config,fiscal:item.fiscal,accounting:item.accounting},
      ...(change?{kind:change.kind,createdBy:author(change.actor)}:{})}
  };
  try{
    await c.updateOne(key,revisionUpdate,{upsert:true});
  }catch(error:any){
    // Fiscal and accounting can both preserve the same previous revision
    // before writing their own sector. Never overwrite a conflicting snapshot.
    if(error?.code!==11000)throw error;
    const sameRevision={...key,clientId:item.clientId,snapshot:revisionUpdate.$set.snapshot};
    const retry=await c.updateOne(sameRevision,{$set:revisionUpdate.$set});
    if(retry.matchedCount!==1)throw error;
  }
  if(await analysisDeletionStarted(item._id)){
    // Only a durable deletion receipt authorizes removing saved history.
    if(await analysisDeletion(item._id))await c.deleteOne(key);
    await assertAnalysisNotDeleted(item._id);
  }
}
async function revisionAudit(item:Analysis,actor:LookupActor,kind:'config'|'fiscal'|'accounting'|'import'){
  await preserveRevision(item,{kind,actor});
  await audit(actor._id,`analysis.${kind}`,item._id);
}

async function saveGenerationRequest(id:string,key:string,data:Record<string,unknown>){
  await assertAnalysisNotDeleted(id);const c=await collection('analysisGenerationRequests');
  await c.updateOne(scope({_id:key}),{$setOnInsert:{...scope(),analysisId:id,...data}},{upsert:true});
  if(await analysisDeletionStarted(id)){
    await c.deleteOne(scope({_id:key,analysisId:id}));await assertAnalysisNotDeleted(id);
  }
}
export async function openAnalysis(actor:LookupActor,input:unknown,options:AnalysisReadOptions={}){
  write(actor);analysisObject(input,['clientId','year','regimeSelection'],['difalPolicy','difalChoice']);
  const deferDifalChoice=Object.hasOwn(input,'difalChoice');
  need(!deferDifalChoice||input.difalChoice===null,'Ao abrir uma análise nova, a decisão de DIFAL deve aguardar a leitura dos relatórios.');
  const difalPolicy=Object.hasOwn(input,'difalPolicy')?analysisDifalPolicy(input.difalPolicy):undefined;
  const {item,created}=await ensureAnalysis(actor,analysisId(input.clientId),analysisYear(input.year),analysisSelection(input.regimeSelection),true,difalPolicy,deferDifalChoice);
  if(!item.activated){
    await withAnalysis(item._id,async(current,owner)=>{
      if(current.activated)return;
      const latest=await companyHasAnalysisDeletion(item.clientId)?null:await(await collection('simulations')).find(scope({clientId:item.clientId,deletedAt:{$exists:false},analysisPublication:{$ne:'PENDING'}})).sort({createdAt:-1,_id:-1}).limit(1).next();
      const reseeded=!!latest && latest._id!==current.currentSimulation?.id;
      if(reseeded){await preserveRevision(current);seedLegacy(current,latest,actor);}
      await(await analyses()).updateOne(scope({_id:item._id,...active(),leaseOwner:owner,leaseUntil:{$gt:new Date()}}),{$set:{activated:true,config:current.config,
        fiscal:current.fiscal,accounting:current.accounting,currentSimulation:current.currentSimulation,legacy:current.legacy,
        ...(current.legacyReference?{legacyReference:current.legacyReference}:{}),updatedAt:new Date()},...(reseeded?{$inc:{revision:1}}:{})});
    });
  }
  // An open may finish a committed publication, but must not delete other versions
  // or consume the retry ID of a still-pending calculation.
  const opened=await record(item._id),current=opened.currentSimulation;
  if(current&&!current.legacy)await (await collection('simulations')).updateOne(scope({_id:current.id,
    analysisId:opened._id,clientId:opened.clientId,analysisRevision:current.analysisRevision,
    analysisPublication:'PENDING',deletedAt:{$exists:false}}),{$set:{analysisPublication:'PUBLISHED'}});
  return {analysis:await visible(opened,options),created};
}
export async function getAnalysis(id:string,options:AnalysisReadOptions={}){return presentation(await record(id),options);}
export async function analysisHistory(page:number,filters:{clientId?:string;search?:string}={},options:AnalysisReadOptions={}){
  page=integer(page,1,100000);const q:any=scope(active());if(filters.clientId)q.clientId=analysisId(filters.clientId);
  if(filters.search?.trim()){const term=escapeRegex(text(filters.search,100));q.$or=['company.name','company.code','company.cnpj'].map(key=>({[key]:{$regex:term,$options:'i'}}));}
  const c=await analyses();const [rows,total]=await Promise.all([c.find(q).sort({updatedAt:-1,_id:-1}).skip((page-1)*PAGE_SIZE).limit(PAGE_SIZE).toArray(),c.countDocuments(q)]);
  const items=[];for(const row of rows)items.push(await visible(row as Analysis,options));
  return {items,pagination:{page,pageSize:PAGE_SIZE,total,totalPages:Math.ceil(total/PAGE_SIZE)}};
}
export async function updateAnalysisConfig(actor:LookupActor,id:string,input:unknown,options:AnalysisReadOptions={}){
  write(actor);analysisObject(input,['expectedConfigRevision','year','regimeSelection']);
  const expected=analysisRevision(input.expectedConfigRevision),year=analysisYear(input.year),selection=analysisSelection(input.regimeSelection),prior=await record(id);
  if(prior.config.revision!==expected)throw conflict();
  const data=structuredClone(prior.fiscal.data),needs=requiresSimplesReference(selection);
  // An explicit reference is still used by the automatic Simples comparison.
  if(data.rbt12Source==='NOT_REQUIRED'&&needs)data.rbt12Source='NOT_PROVIDED';
  if(data.rbt12Source==='NOT_PROVIDED'&&!needs)data.rbt12Source='NOT_REQUIRED';
  await preserveRevision(prior);
  const now=new Date();
  const updated=await(await analyses()).findOneAndUpdate(scope({_id:id,...active(),'config.revision':expected,'fiscal.revision':prior.fiscal.revision,...leaseFree()}),
    {$set:{activated:true,config:{revision:expected+1,year,regimeSelection:selection},'fiscal.data':data,'fiscal.status':'DRAFT','fiscal.completedAt':null,
      'fiscal.confirmation':null,'fiscal.updatedAt':now,'fiscal.updatedBy':author(actor),updatedAt:now},$inc:{revision:1,'fiscal.revision':1}},{returnDocument:'after'});
  if(!updated)throw conflict();await revisionAudit(updated as Analysis,actor,'config');return {analysis:await visible(updated as Analysis,options)};
}
export async function updateAnalysisSector(actor:LookupActor,id:string,kind:'fiscal'|'accounting',input:unknown,options:AnalysisReadOptions={},expectedAnalysisRevision?:number){
  write(actor);analysisObject(input,['expectedSectorRevision','expectedConfigRevision','complete','data']);
  const expected=analysisRevision(input.expectedSectorRevision),configRevision=analysisRevision(input.expectedConfigRevision);
  need(typeof input.complete==='boolean','Informe se deseja concluir o setor.');
  const prior=await record(id);need(prior.config.revision===configRevision && prior[kind].revision===expected,conflict().message,409,'ANALYSIS_CONFLICT');
  const data=kind==='fiscal'?parseFiscalData(input.data,prior.config.regimeSelection):parseAccountingData(input.data,input.complete,
    {periodPolicy:JAN_SEP_POLICY,sourceYear:savedAnalysisPeriod(prior)?.sourceYear});
  let confirmation:Sector<FiscalData>['confirmation']=null;
  if(kind==='fiscal'){
    const fiscal=data as FiscalData;
    checkOutgoingDifalScope(fiscal.difalPolicy,prior.company.code);
    if(fiscal.generationId){
      try{
        const generation=await getGeneration(fiscal.generationId);
        need(generation.companies.some((company:any)=>company.clientId===prior.clientId),'A geração não pertence à empresa da análise.',409,'GENERATION_CLIENT');
      }catch(error){
        // An existing link may outlive explicitly deleted source reports. Saving
        // options/RBT12 must remain possible so the user can prepare a new import.
        // Never accept a new missing link, or bypass ownership/integrity failures.
        if(!missingGeneration(error)||fiscal.generationId!==prior.fiscal.data.generationId)throw error;
        if(input.complete)throw unavailableGeneration();
      }
    }
    if(fiscal.generationId!==prior.fiscal.data.generationId)need(fiscal.monthlyOverrides===null,'Ao trocar os arquivos, revise os ajustes fiscais anteriores.',409,'ANALYSIS_SOURCE_CHANGED');
    if(input.complete){const checked=await fiscalSource(prior,fiscal);
      // Missing UF is a non-blocking warning; retain the existing policy and known amounts.
      const anticipationRows=checked.source.monthlyReports||[];
      const hasPendingUf=anticipationRows.some(row=>(row.purchaseReview?.original.anticipation??row.anticipation)?.pendingLines>0);
      need(!(fiscal.difalChoice===null&&requiresSimplesReference(prior.config.regimeSelection)&&!hasPendingUf&&anticipationRows.some(row=>row.anticipation?.amountCents>0)),
        'Confira a entrada identificada nos relatórios e confirme sua inclusão ou exclusão na DRE.',422,'ANALYSIS_DIFAL_CHOICE');
      confirmation={fingerprint:checked.fingerprint,generationId:fiscal.generationId!,purchaseJobId:checked.source.purchases.jobId,
      salesJobId:checked.source.sales.jobId,extractionId:fiscal.rbt12ExtractionId,months:checked.months,configRevision,analysisPeriod:checked.source.analysisPeriod};}
  }
  await preserveRevision(prior);
  const now=new Date();const value={revision:expected+1,status:input.complete?'COMPLETE':'DRAFT',data,completedAt:input.complete?now:null,updatedAt:now,updatedBy:author(actor),confirmation};
  const updated=await(await analyses()).findOneAndUpdate(scope({_id:id,...active(),...(expectedAnalysisRevision===undefined?{}:{revision:expectedAnalysisRevision}),'config.revision':configRevision,[`${kind}.revision`]:expected,...leaseFree()}),
    {$set:{activated:true,[kind]:value,updatedAt:now},$inc:{revision:1}},{returnDocument:'after'});
  if(!updated)throw conflict();await revisionAudit(updated as Analysis,actor,kind);return {analysis:await visible(updated as Analysis,options)};
}
/** Conclude only a fully filled, already saved draft. The caller cannot supply replacement amounts. */
export async function prepareAnalysisDre(actor:LookupActor,id:string,input:unknown){
  write(actor);analysisObject(input,['expectedRevision']);
  const expected=analysisRevision(input.expectedRevision),item=await record(id);
  if(item.revision!==expected)throw conflict();
  const result=await presentation(item);
  if(!result.analysis.readiness.canCompleteAccounting)return result;
  return updateAnalysisSector(actor,id,'accounting',{expectedSectorRevision:item.accounting.revision,expectedConfigRevision:item.config.revision,
    complete:true,data:item.accounting.data},{},expected);
}
export async function importAnalysisGeneration(actor:LookupActor,id:string,input:unknown,options:AnalysisReadOptions={}){
  write(actor);analysisObject(input,['expectedSectorRevision','expectedConfigRevision']);
  const expected=analysisRevision(input.expectedSectorRevision),configRevision=analysisRevision(input.expectedConfigRevision);
  return withAnalysis(id,async(item,owner)=>{
    need(item.fiscal.revision===expected && item.config.revision===configRevision,conflict().message,409,'ANALYSIS_CONFLICT');
    const generationId=deterministicId(`import:${item._id}:${expected}:${configRevision}`);
    const effectivePolicy=effectiveAnalysisDifalPolicy(item.fiscal.data.difalPolicy,item.config.regimeSelection);
    // The outgoing election belongs to the analysis. Source reports keep their V6 contract.
    if(effectivePolicy.outgoingChoice!==undefined){
      delete effectivePolicy.outgoingChoice;
      delete effectivePolicy.outgoingRegimes;
      for(const regime of ['pure','hybrid'] as const)effectivePolicy.operations[regime].exit=false;
    }
    await preserveRevision(item);
    await createGeneration(actor,{generationId,clientIds:[item.clientId],requiredReports:['PURCHASES','SALES'],companyDifalPolicies:[{clientId:item.clientId,difalPolicy:effectivePolicy}]});
    const now=new Date(),data={...item.fiscal.data,generationId,monthlyOverrides:null};
    const updated=await(await analyses()).findOneAndUpdate(scope({_id:id,...active(),leaseOwner:owner,leaseUntil:{$gt:new Date()},'fiscal.revision':expected,'config.revision':configRevision}),
      {$set:{activated:true,fiscal:{...item.fiscal,revision:expected+1,status:'DRAFT',data,confirmation:null,completedAt:null,updatedAt:now,updatedBy:author(actor)},updatedAt:now},$inc:{revision:1}},{returnDocument:'after'});
    if(!updated)throw conflict();await revisionAudit(updated as Analysis,actor,'import');return {analysis:await visible(updated as Analysis,options),generationId};
  },undefined,false,DRE_LEASE_MS);
}
function deterministicId(key:string){const hex=digest(`${scope().workspaceId}:${key}`);return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;}
function calculationInput(item:Analysis,source:Source,simulationId:string,missingSectors:MissingSector[]=[],fiscalDataUsed=false,legacyComparison=false){
  const missingFiscal=missingSectors.includes('fiscal')&&!fiscalDataUsed,f=missingFiscal?defaultFiscalData(item.config.regimeSelection):item.fiscal.data;
  if(missingFiscal){f.difalPolicy=upgradeDifalPolicy();for(const id of ['pure','hybrid','presumed','actual'] as const)f.difalPolicy.enabled[id]=false;}
  const expenses=new Map(accountingForYear(item.accounting.data,source.analysisPeriod?.sourceYear).months.map(row=>[row.sourceMonth,row]));
  const overrides=new Map((f.monthlyOverrides||[]).map(row=>[row.sourceMonth,row]));
  const monthlyInputs=source.monthlyReports!.map(row=>{
    const expense=missingSectors.includes('accounting')?Object.fromEntries(ACCOUNTING_FIELDS.map(key=>[key,0])):Object.fromEntries(ACCOUNTING_FIELDS.map(key=>[key,expenses.get(row.sourceMonth)?.[key]??0]));
    const entry=baselineMonth(row);const override=overrides.get(row.sourceMonth);
    if(override){entry.groups=structuredClone(override.groups);entry.values.serviceRevenue=override.serviceRevenue;}
    Object.assign(entry.values,{salaries:expense.salariesCents!/100,rent:expense.rentCents!/100,cardExpenses:expense.cardExpensesCents!/100,
      benefits:expense.benefitsCents!/100,adminExpenses:expense.adminExpensesCents!/100,financialExpenses:(expense.financialExpensesCents??0)/100,financialIncome:(expense.financialIncomeCents??0)/100});return entry;
  });
  const first=monthlyInputs[0],draft={year:item.config.year,salesAnnex:f.salesAnnex,serviceAnnex:f.serviceAnnex,regimeSelection:(legacyComparison?comparisonRegimeSelection:issuanceRegimeSelection)(item.config.regimeSelection),
    rbt12:f.rbt12,difalPolicy:effectiveAnalysisDifalPolicy(f.difalPolicy,item.config.regimeSelection,(legacyComparison?comparisonRegimeSelection:issuanceRegimeSelection)(item.config.regimeSelection)),icmsOutside:f.icmsOutside,
    ...(f.cbsIbsPercent===undefined?{}:{cbsIbsPercent:f.cbsIbsPercent}),
    values:{...first.values,salesRevenue:ANALYSIS_GROUPS.slice(0,3).reduce((sum,key)=>sum+Math.round(first.groups[key]*100),0)/100,
      simplePurchases:first.groups.purchasesOptantCents,regularPurchases:first.groups.purchasesNonOptantCents}};
  return {simulationId,generationId:source.generationId,clientId:item.clientId,periodPolicy:JAN_SEP_POLICY,reportMonths:monthlyInputs.length,periodConfirmed:true,monthlyInputs,
    monthlyGroups:first.groups,draft,parentSimulationId:item.currentSimulation?.id||null,
    ...(f.rbt12Source==='MANUAL'?{rbt12Source:'MANUAL',rbt12ManualConfirmed:true}:f.rbt12Source==='NOT_REQUIRED'||f.rbt12Source==='NOT_PROVIDED'?{rbt12Source:'NOT_PROVIDED'}:{rbt12ExtractionId:f.rbt12ExtractionId})};
}
/** Calculation scaffolding only: no fiscal import, invoice, lookup or source ID is invented. */
function accountingOnlySource(item:Analysis,analysisPeriod:AnalysisPeriod):Source{
  const fields=Object.fromEntries([...ANALYSIS_GROUPS,'serviceRevenueCents'].map(key=>[key,0]));
  const absent={available:false,jobId:null,fileName:'Fiscal não preenchido',totalCents:0,selectedTotalCents:0,completedAt:null,formula:'Não informado',calculationVersion:null};
  return {sourceKind:'ACCOUNTING_ONLY',generationId:null,clientId:item.clientId,company:item.company,
    periodBasis:'ACCOUNTING_MONTHS',reportMonths:analysisPeriod.months,period:{startMonth:analysisPeriod.startMonth,endMonth:analysisPeriod.endMonth,months:analysisPeriod.months},
    periodPolicy:JAN_SEP_POLICY,analysisPeriod,monthlyReports:analysisPeriod.includedMonths.map(sourceMonth=>({sourceMonth,month:Number(sourceMonth.slice(5)),fields:{...fields}})),
    fields,purchases:{...absent},sales:{...absent,difal:null},warnings:['Fiscal não preenchido: receitas, compras e impostos não estão confirmados. Os zeros são premissas exclusivas desta simulação.'],
  } as unknown as Source;
}
async function generateAccountingOnly(actor:LookupActor,item:Analysis,owner:string,expected:number,requestId:string,requestKey:string,simulationId:string,source:Source,prepared:Readiness,options:AnalysisReadOptions){
  const id=item._id,missingSectors:MissingSector[]=['fiscal'];
  const unchanged=async()=>{
    const current=await(await analyses()).findOne(scope({_id:id,...active(),revision:expected,leaseOwner:owner,leaseUntil:{$gt:new Date()}}));
    if(!current)throw conflict();await assertAnalysisNotDeleted(id);
    need(current.accounting.status==='COMPLETE'&&current.fiscal.status!=='COMPLETE'&&isDeepStrictEqual(accountingOnlyPeriod(current.accounting.data),source.analysisPeriod),
      'Os setores mudaram durante o cálculo. Confira a análise e gere novamente.',409,'ANALYSIS_CONFLICT');
  };
  await unchanged();
  const simulation=await createAnalysisSimulation(actor,calculationInput(item,source,simulationId,missingSectors),{analysisId:id,analysisRevision:expected,source,beforeInsert:unchanged,missingSectors,accountingOnly:true,
    evidence:{version:ANALYSIS_VERSION,configRevision:item.config.revision,missingSectors,
      fiscal:{revision:item.fiscal.revision,status:'NOT_INCLUDED'},accounting:{revision:item.accounting.revision,confirmedAt:item.accounting.completedAt,confirmedBy:item.accounting.updatedBy},
      partialConfirmedAt:new Date(),partialConfirmedBy:author(actor)}});
  await unchanged();
  const updated=await(await analyses()).findOneAndUpdate(scope({_id:id,...active(),revision:expected,leaseOwner:owner,leaseUntil:{$gt:new Date()}}),
    {$set:{currentSimulation:currentOf(simulation,expected,false),legacy:false,activated:true,lastGeneration:{requestId,revision:expected,simulationId},updatedAt:new Date()}},{returnDocument:'after'});
  if(!updated)throw conflict();
  await(await collection('simulations')).updateOne(scope({_id:simulationId,analysisId:id,analysisRevision:expected}),{$set:{analysisPublication:'PUBLISHED'}});
  await saveGenerationRequest(id,requestKey,{requestId,revision:expected,simulationId,createdAt:new Date(),createdBy:author(actor)});
  await retainLatestAnalysisSimulation(actor,{analysisId:id,clientId:item.clientId,currentId:simulationId,leaseOwner:owner});
  await audit(actor._id,'analysis.generate',id);
  return {analysis:await visible(updated as Analysis,options,prepared),simulation:await generatedSimulation(simulationId,options),reused:false};
}

async function generatedSimulation(id:string,options:AnalysisReadOptions){
  // Keep ownership/deletion/publication checks even when navigation only needs the saved ID.
  let snapshot;try{snapshot=await getSimulation(id,!!options.summary);}catch(error){if(error instanceof AppError&&error.code==='NOT_FOUND')throw new AppError(409,'ANALYSIS_VERSION_SUPERSEDED','Esta versão foi substituída. Abra a última DRE salva da empresa.');throw error;}
  return options.summary?{_id:snapshot._id,analysisId:snapshot.analysisId,createdAt:snapshot.createdAt,modelVersion:snapshot.modelVersion}:snapshot;
}
export async function generateAnalysis(actor:LookupActor,id:string,input:unknown,options:AnalysisReadOptions & {completeReplacementOf?:string;verifyOutgoing?:OutgoingVerification}={}){
  write(actor);analysisObject(input,['requestId','expectedRevision'],['confirmedMissingSectors','refreshRegimes']);
  if(input.refreshRegimes!==undefined)need(input.refreshRegimes===true&&!options.completeReplacementOf,'Opção de atualização inválida.');
  if(input.confirmedMissingSectors!==undefined)need(Array.isArray(input.confirmedMissingSectors)&&input.confirmedMissingSectors.length<=2&&new Set(input.confirmedMissingSectors).size===input.confirmedMissingSectors.length&&input.confirmedMissingSectors.every((sector:unknown)=>sector==='fiscal'||sector==='accounting'),'Confirme somente os setores pendentes desta análise.',400,'ANALYSIS_PARTIAL_CONFIRMATION');
  const requestId=analysisId(input.requestId),expected=analysisRevision(input.expectedRevision);
  const initial=await record(id);
  const requests=await collection('analysisGenerationRequests'),requestKey=digest(`${scope().workspaceId}:${id}:${requestId}`);
  const priorRequest=await requests.findOne(scope({_id:requestKey,analysisId:id}));
  if(priorRequest){need(priorRequest.revision===expected,'Este identificador pertence a outra revisão.',409,'ANALYSIS_CONFLICT');
    return {analysis:await visible(initial,options),simulation:await generatedSimulation(priorRequest.simulationId,options),reused:true};}
  if(initial.lastGeneration?.requestId===requestId){
    need(initial.lastGeneration.revision===expected,'Este identificador pertence a outra revisão.',409,'ANALYSIS_CONFLICT');
    await(await collection('simulations')).updateOne(scope({_id:initial.lastGeneration.simulationId,analysisId:id}),{$set:{analysisPublication:'PUBLISHED'}});
    return {analysis:await visible(initial,options),simulation:await generatedSimulation(initial.lastGeneration.simulationId,options),reused:true};
  }
  return withAnalysis(id,async(item,owner)=>{
    if(options.verifyOutgoing)need((item.currentSimulation?.id??null)===options.verifyOutgoing.currentId,'Outra DRE foi publicada durante a conferência.',409,'ANALYSIS_RESULT_CHANGED');
    const prepared=await readiness(item,!!options.completeReplacementOf),missingSectors=prepared.ready?[]:prepared.partial.missingSectors,fiscalDataUsed=prepared.partial.fiscalDataUsed===true;
    let previous:Doc|undefined;
    // The automatic batch can only publish a complete replacement of this exact current DRE.
    // The lease and source fingerprints below protect that decision through publication.
    if(options.completeReplacementOf){
      need(item.currentSimulation?.id===options.completeReplacementOf,'Outra DRE já foi publicada para esta empresa.',409,'ANALYSIS_RESULT_CHANGED');
      need(prepared.ready,'DRE preservada. '+prepared.issues.map(issue=>issue.message).join(' '),409,'REPROCESS_INCOMPLETE');
      const period=prepared.analysisPeriod;
      const missingReports=[...new Set([...(period?.purchasesMissingMonths||[]),...(period?.salesMissingMonths||[])])];
      need(!missingReports.length,'DRE preservada. Confira a cobertura de entradas e saídas nas competências '+missingReports.join(', ')+'.',409,'REPROCESS_INCOMPLETE');
      previous=await getSimulation(options.completeReplacementOf);
      need(!incompleteSnapshot(previous)&&previous.analysisEvidence?.fiscal?.confirmedAt&&previous.analysisEvidence?.accounting?.confirmedAt,
        'DRE preservada. A emissão anterior exige conferência de ambos os setores.',409,'REPROCESS_INCOMPLETE');
      need(previous.analysisId===id&&previous.analysisRevision===expected&&prepared.checked?.fingerprint&&
        previous.analysisEvidence.fiscal.sourceFingerprint===prepared.checked.fingerprint,
        'DRE preservada. As fontes fiscais ou os setores mudaram desde a emissão.',409,'PRESUMED_EVIDENCE_MISSING');
      need(presumedBaseEligibility(previous)==='eligible','DRE preservada. A receita documentada do Lucro Presumido precisa superar R$ 5 milhões no mesmo ano.',409,'PRESUMED_EVIDENCE_MISSING');
    }
    need(prepared.ready||prepared.partial.allowed,prepared.issues.map(issue=>issue.message).join(' '),422,'ANALYSIS_NOT_READY');
    need(!missingSectors.length||isDeepStrictEqual(input.confirmedMissingSectors,missingSectors),'Confirme que deseja gerar a DRE com pendências no '+missingSectors.map(sector=>sector==='fiscal'?'Fiscal':'Contábil').join(' e no ')+'.',422,'ANALYSIS_NOT_READY');
    need(!prepared.ready||!input.confirmedMissingSectors?.length,'Os dois setores estão concluídos. Atualize os dados antes de gerar.',409,'ANALYSIS_CONFLICT');
    const accountingOnly=missingSectors.includes('fiscal')&&!fiscalDataUsed;
    const source=accountingOnly?accountingOnlySource(item,prepared.analysisPeriod!):selectAnalysisSourceMonths(prepared.checked!.source,prepared.months),sourceFingerprint=prepared.checked?.fingerprint||null;
    // A source/options change can invalidate confirmation without incrementing the editable analysis revision.
    const rentalIssPolicy=rentalIssVersionForSource(source);
    const regularIssPolicy=accountingOnly?null:regularIssVersionForSource(source.monthlyReports,item.fiscal.data.monthlyOverrides,source.company.code);
    const selectedDifal=item.fiscal.data.difalPolicy;
    const outgoingRule=source.outgoingDifalEligible&&selectedDifal.version==='DIFAL_SCENARIOS_V2'&&selectedDifal.outgoingChoice==='INCLUDE';
    const revisedComparison=!options.completeReplacementOf&&(source.monthlyReports.some(m=>m.purchaseReview)||
      comparisonRegimeSelection(item.config.regimeSelection).selected.length<4);
    // Leave unaffected companies' deterministic IDs unchanged, including existing published DREs.
    const calculationKey=deterministicId(JSON.stringify(['generate',item._id,item.revision,JAN_SEP_MODEL_VERSION,sourceFingerprint,missingSectors,fiscalDataUsed,source.analysisPeriod?.includedMonths,
      ...(rentalIssPolicy?[rentalIssPolicy]:[]),...(regularIssPolicy?[regularIssPolicy]:[]),...(revisedComparison?[ISSUANCE_POLICY]:[]),...(outgoingRule?[OUTGOING_DIFAL_RULE]:[])]));
    if(!accountingOnly&&!missingSectors.includes('accounting')){
      const expenses=accountingForYear(item.accounting.data,source.analysisPeriod?.sourceYear).months;
      const unfilled=source.monthlyReports!.filter(row=>!expenses.some(expense=>expense.sourceMonth===row.sourceMonth&&ACCOUNTING_FIELDS.every(key=>expense[key]!==null))).map(row=>row.sourceMonth);
      if(options.completeReplacementOf)need(!unfilled.length,'DRE preservada. Complete o Contábil nas competências '+unfilled.join(', ')+'.',409,'REPROCESS_INCOMPLETE');
      if(unfilled.length)source.warnings.push(`Contábil sem valores completos em ${unfilled.join(', ')}. As competências fiscais foram mantidas; campos de despesas ou receitas financeiras ausentes usam zero provisório, não confirmação de ausência de movimento. Confira o Contábil.`);
    }
    const current=item.currentSimulation;
    const matches=current&&(current.calculationKey??current.id)===calculationKey;
    // Never short-circuit an explicit save/update on the basis of an unchanged sector revision.
    const refreshOf=matches&&input.refreshRegimes&&!accountingOnly?await getSimulation(current.id):undefined;
    if(refreshOf)need(refreshOf.analysisId===id&&refreshOf.clientId===item.clientId&&refreshOf.analysisRevision===expected,
      'A DRE atual não corresponde à análise desta empresa.',409,'ANALYSIS_RESULT_CHANGED');
    const simulationId=refreshOf?deterministicId(JSON.stringify(['refresh-regimes',calculationKey,requestKey])):
      matches?current.id:calculationKey;
    if(matches&&!refreshOf){
      await saveGenerationRequest(id,requestKey,{requestId,revision:expected,simulationId,createdAt:new Date(),createdBy:author(actor)});
      return {analysis:await visible(item,options,prepared),simulation:await generatedSimulation(simulationId,options),reused:true};
    }
    if(options.completeReplacementOf){
      const retained=await(await collection('simulations')).find(scope({clientId:item.clientId,deletedAt:{$exists:false}}))
        .project<Doc>(partialSnapshotFields).toArray();
      need(!retained.some(incompleteSnapshot),'DRE preservada. A publicação substituiria uma DRE incompleta desta empresa.',409,'REPROCESS_INCOMPLETE');
      need(!(await priorPendingSnapshotIds(retained.map(row=>row._id))).size,
        'DRE preservada. A publicação substituiria uma versão pendente de conferência no lote anterior.',409,'REPROCESS_PREVIOUS_PENDING');
      need(retained.every(row=>row._id===options.completeReplacementOf||row._id===simulationId),
        'DRE preservada. A publicação também removeria outro histórico da empresa. Confira as versões antes de gerar.',409,'PRESUMED_OTHER_HISTORY');
    }
    if(accountingOnly)return generateAccountingOnly(actor,item,owner,expected,requestId,requestKey,simulationId,source,prepared,options);
    const sources=[source.purchases.jobId,source.sales.jobId].sort();
    return withGeneration(source.generationId,async(_generation,generationOwner)=>withJob(sources[0],async(first)=>withJob(sources[1],async(second)=>{
      let lastChecked=prepared.checked!;
      const checkLocks=async()=>{
        const current=await(await analyses()).findOne(scope({_id:id,...active(),revision:expected,leaseOwner:owner,leaseUntil:{$gt:new Date()}}));if(!current)throw conflict();
        const locked=await(await collection('lookupJobs')).countDocuments(scope({$or:[{_id:first._id,leaseOwner:first.leaseOwner},{_id:second._id,leaseOwner:second.leaseOwner}],leaseUntil:{$gt:new Date()}}));
        need(locked===2,'Os arquivos estão sendo atualizados. Confira os dados e gere novamente.',409,'ANALYSIS_SOURCE_CHANGED');
        need(await(await collection('generations')).findOne(scope({_id:source.generationId,leaseOwner:generationOwner,leaseUntil:{$gt:new Date()}})),
          'A importação está sendo atualizada. Confira os dados e gere novamente.',409,'ANALYSIS_SOURCE_CHANGED');
        return current as Analysis;
      };
      const unchanged=async()=>{
        const checked=await fiscalSource(await checkLocks());
        need(checked.fingerprint===sourceFingerprint,'Os arquivos mudaram durante o cálculo. Tente gerar novamente para conferir e utilizar os dados atuais.',409,'ANALYSIS_SOURCE_CHANGED');
        lastChecked=checked;
      };
      // Reconcile before insertion and again before publication. No source is persisted by the calculation itself.
      await checkLocks();
      const simulation=await createAnalysisSimulation(actor,calculationInput(item,source,simulationId,missingSectors,fiscalDataUsed,!!previous),{analysisId:id,analysisRevision:expected,source,beforeInsert:unchanged,previousForPresumedBase:previous,...(refreshOf?{refreshOf,calculationKey}:{}),missingSectors,fiscalDataUsed,
        evidence:{version:ANALYSIS_VERSION,configRevision:item.config.revision,...(missingSectors.length?{missingSectors,partialConfirmedAt:new Date(),partialConfirmedBy:author(actor)}:{}),
          fiscal:{revision:item.fiscal.revision,confirmedAt:item.fiscal.completedAt,confirmedBy:item.fiscal.updatedBy,sourceFingerprint,
            ...(fiscalDataUsed?{status:'PENDING_CONFIRMATION',issueCodes:prepared.issues.filter(issue=>issue.sector==='fiscal').map(issue=>issue.code)}:{})},
          accounting:{revision:item.accounting.revision,confirmedAt:item.accounting.completedAt,confirmedBy:item.accounting.updatedBy}}});
      if(options.verifyOutgoing)need(matchesOutgoingPublication(simulation,options.verifyOutgoing),'A soma da saída nos quatro regimes diverge das vendas conferidas. A DRE atual foi preservada.',409,'DIFAL_CONFERENCE');
      await unchanged();
      if(refreshOf&&simulation._id===refreshOf._id){
        await saveGenerationRequest(id,requestKey,{requestId,revision:expected,simulationId:refreshOf._id,createdAt:new Date(),createdBy:author(actor)});
        return {analysis:await visible(item,options,prepared),simulation:await generatedSimulation(refreshOf._id,options),reused:true};
      }
      if(previous&&simulation._id===previous._id)return {analysis:await visible(item,options,prepared),
        simulation:await generatedSimulation(previous._id,options),reused:true};
      const updated=await(await analyses()).findOneAndUpdate(scope({_id:id,...active(),revision:expected,leaseOwner:owner,leaseUntil:{$gt:new Date()}}),
        {$set:{currentSimulation:currentOf(simulation,expected,false),legacy:false,activated:true,lastGeneration:{requestId,revision:expected,simulationId},updatedAt:new Date()}},{returnDocument:'after'});
      if(!updated)throw conflict();
      await(await collection('simulations')).updateOne(scope({_id:simulationId,analysisId:id,analysisRevision:expected}),{$set:{analysisPublication:'PUBLISHED'}});
      await saveGenerationRequest(id,requestKey,{requestId,revision:expected,simulationId,createdAt:new Date(),createdBy:author(actor)});
      await retainLatestAnalysisSimulation(actor,{analysisId:id,clientId:item.clientId,currentId:simulationId,leaseOwner:owner,completeReplacementOf:previous?._id,...(options.verifyOutgoing?{replaceOnlyId:options.verifyOutgoing.currentId}: {})});
      await audit(actor._id,'analysis.generate',id);
      // The final source check above still owns all three leases and the CAS.
      // Reuse its verified result for presentation instead of reconciling every line again.
      return {analysis:await visible(updated as Analysis,options,{...prepared,checked:lastChecked,source:lastChecked.source}),
        simulation:await generatedSimulation(simulationId,options),reused:item.currentSimulation?.id===simulationId};
    },DRE_LEASE_MS),DRE_LEASE_MS),DRE_LEASE_MS);
  },expected,false,DRE_LEASE_MS);
}
/** Compatibility bridge: old forms may append until the company is explicitly managed by the new workflow. */
export async function createLegacySimulation(actor:LookupActor,input:unknown){
  write(actor);const parsed=validateSimulationRequest(input);
  const existing=await(await collection('simulations')).findOne(scope({_id:parsed.simulationId}));
  if(existing){if(existing.analysisPublication==='PENDING')await getSimulation(parsed.simulationId);return createSimulation(actor,input);}
  await assertSimulationNotDeleted(parsed.simulationId);
  need(!await companyHasAnalysisDeletion(parsed.clientId),'Abra uma nova análise da empresa para editar e gerar pelos setores Fiscal e Contábil.',409,'ANALYSIS_WORKFLOW_REQUIRED');
  const {item}=await ensureAnalysis(actor,parsed.clientId,parsed.draft.year,resolveRegimeSelection(parsed.draft.regimeSelection),false);
  return withAnalysis(item._id,async(current,owner)=>{
    need(!current.activated,'Esta empresa já usa os setores Fiscal e Contábil. Abra a análise da empresa para editar e gerar uma nova versão.',409,'ANALYSIS_WORKFLOW_REQUIRED');
    try{
      await preserveRevision(current);
      const simulation=await createSimulation(actor,input);await assertAnalysisNotDeleted(current._id);seedLegacy(current,simulation,actor);
      const updated=await(await analyses()).updateOne(scope({_id:current._id,...active(),leaseOwner:owner,leaseUntil:{$gt:new Date()},activated:false}),
        {$set:{config:current.config,fiscal:current.fiscal,accounting:current.accounting,currentSimulation:current.currentSimulation,
          legacy:true,legacyReference:current.legacyReference,updatedAt:new Date()},$inc:{revision:1}});
      need(updated.matchedCount===1,conflict().message,409,'ANALYSIS_CONFLICT');await assertAnalysisNotDeleted(current._id);
      await retainLatestAnalysisSimulation(actor,{analysisId:current._id,clientId:current.clientId,currentId:parsed.simulationId,leaseOwner:owner});return simulation;
    }catch(error){
      // An expired bridge lease must not leave a late, unlinked legacy result after deletion.
      if(await analysisDeletionStarted(current._id)){
        const receipt=await analysisDeletion(current._id),snapshots=await collection('simulations');
        if(await snapshots.findOne(scope({_id:parsed.simulationId,clientId:parsed.clientId}))){
          if(receipt)await removeAnalysisSimulationSnapshot(actor,parsed.simulationId,receipt);
          else await snapshots.deleteOne(scope({_id:parsed.simulationId,clientId:parsed.clientId}));
        }
      }
      throw error;
    }
  },undefined,false,DRE_LEASE_MS);
}

function adoptedSimulationIds(item:Analysis){
  const ids=[item.legacyReference?.simulationId,item.currentSimulation?.legacy?item.currentSimulation.id:null].filter(Boolean) as string[];
  need(ids.every(id=>typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)),
    'O vínculo do histórico da análise está inconsistente.',409,'ANALYSIS_INCONSISTENT');
  return [...new Set(ids)].sort();
}

/** Follow only automatic revisions with matching parent/original identities, never other company history. */
async function legacyRevisionIds(id:string,clientId:string,roots:string[]){
  const found=new Set(roots),c=await collection('simulations');let pending=[...roots];
  while(pending.length){
    const batch=pending.splice(0,200);
    const rows=await c.find(scope({clientId,parentSimulationId:{$in:batch},'reprocessing.originalId':{$in:batch},
      'reprocessing.version':{$type:'string'},$expr:{$eq:['$parentSimulationId','$reprocessing.originalId']},
      $or:[{analysisId:{$exists:false}},{analysisId:id}]})).project({_id:1}).toArray();
    for(const row of rows)if(!found.has(row._id)){found.add(row._id);pending.push(row._id);}
  }
  return [...found];
}

async function checkDeletionOwnership(item:Analysis,legacyIds:string[]){
  const c=await collection('simulations');
  need(!await c.findOne(scope({analysisId:item._id,clientId:{$ne:item.clientId}}),{projection:{_id:1}}),
    'Há um resultado vinculado a outra empresa. A exclusão foi bloqueada.',409,'ANALYSIS_INCONSISTENT');
  const linkedIds=[...new Set([...legacyIds,...(item.currentSimulation?[item.currentSimulation.id]:[])])];
  if(!linkedIds.length)return;
  const linked=await c.find(scope({_id:{$in:linkedIds}})).project({_id:1,clientId:1,analysisId:1}).toArray();
  need(linked.every(row=>row.clientId===item.clientId && (!row.analysisId || row.analysisId===item._id) &&
    (row.analysisId===item._id || legacyIds.includes(row._id))),
    'O resultado corrente ou adotado não pertence a esta análise. A exclusão foi bloqueada.',409,'ANALYSIS_INCONSISTENT');
  need(!await(await analyses()).findOne(scope({_id:{$ne:item._id},$or:[
    {'currentSimulation.id':{$in:linkedIds}},{'legacyReference.simulationId':{$in:linkedIds}}
  ]}),{projection:{_id:1}}),'Há uma versão compartilhada com outra análise. A exclusão foi bloqueada.',409,'ANALYSIS_INCONSISTENT');
}

async function purgeAnalysisReceipt(actor:LookupActor,receipt:AnalysisDeletionReceipt,owner?:string){
  const id=receipt.target,c=await analyses();
  // Previously removed descendants remain discoverable without retaining their fiscal data.
  const removed=await(await collection('audit')).find(scope({action:'simulation.delete',analysisId:id})).project({target:1}).toArray();
  const legacyIds=await legacyRevisionIds(id,receipt.clientId,[...new Set([...receipt.legacySimulationIds,...removed.map(row=>row.target as string)])]);
  const snapshots=await(await collection('simulations')).find(scope({clientId:receipt.clientId,
    $or:[{analysisId:id},...(legacyIds.length?[{_id:{$in:legacyIds}}]:[])]})).project({_id:1}).toArray();
  // Hide the entire owned set before physically purging any version.
  for(let offset=0;offset<snapshots.length;offset+=200){
    await(await collection('simulations')).updateMany(scope({_id:{$in:snapshots.slice(offset,offset+200).map(row=>row._id)},clientId:receipt.clientId,deletedAt:{$exists:false}}),
      {$set:{deletedAt:receipt.createdAt,deletedBy:{id:receipt.actor}}});
  }
  for(const snapshot of snapshots)await removeAnalysisSimulationSnapshot(actor,snapshot._id,receipt);
  // A failed request may have removed the snapshot before removing its queue entry.
  const reserved=await(await collection('audit')).find(scope({action:'simulation.delete',analysisId:id})).project({target:1}).toArray();
  const ids=reserved.map(row=>row.target as string);
  for(let offset=0;offset<ids.length;offset+=200){
    const batch=ids.slice(offset,offset+200);
    await(await collection('simulationReprocessItems')).deleteMany(scope({$or:[{originalId:{$in:batch}},{childId:{$in:batch}}]}));
  }
  await(await collection('analysisRevisions')).deleteMany(scope({analysisId:id,clientId:receipt.clientId}));
  await(await collection('analysisGenerationRequests')).deleteMany(scope({analysisId:id}));
  if(owner){
    const result=await c.deleteOne(scope({_id:id,clientId:receipt.clientId,deletionRevision:receipt.revision,leaseOwner:owner}));
    if(!result.deletedCount)need(!await c.findOne(scope({_id:id})),conflict().message,409,'ANALYSIS_CONFLICT');
  }else need(!await c.findOne(scope({_id:id})),conflict().message,409,'ANALYSIS_CONFLICT');
  return {deleted:true,id,clientId:receipt.clientId};
}

/** Explicitly remove one analysis and its owned results; source imports/documents are independent. */
export async function deleteAnalysis(actor:LookupActor,value:string,input:unknown){
  write(actor);const id=analysisId(value);analysisObject(input,['expectedRevision','confirmed']);
  const expected=analysisRevision(input.expectedRevision);
  need(input.confirmed===true,'Confirme a exclusão da análise e de suas versões.',400,'ANALYSIS_DELETE_CONFIRMATION');
  const prior=await analysisDeletion(id),c=await analyses();
  if(prior){
    need(prior.revision===expected,'A confirmação pertence a outra revisão da análise.',409,'ANALYSIS_CONFLICT');
    if(await c.findOne(scope({_id:id}))){
      try{return await withAnalysis(id,(_item,owner)=>purgeAnalysisReceipt(actor,prior,owner),expected,true);}
      catch(error){if(!(error instanceof AppError) || error.code!=='NOT_FOUND' || await c.findOne(scope({_id:id})))throw error;}
    }
    return purgeAnalysisReceipt(actor,prior);
  }
  return withAnalysis(id,async(item,owner)=>{
    const legacySimulationIds=adoptedSimulationIds(item);await checkDeletionOwnership(item,legacySimulationIds);
    const startedAt=item.deletionStartedAt||new Date(),deletionActor=item.deletionActor||actor._id;
    const marked=await c.updateOne(scope({_id:id,revision:expected,leaseOwner:owner,leaseUntil:{$gt:new Date()}}),
      {$set:{deletionStartedAt:startedAt,deletionActor,deletionRevision:expected}});
    need(marked.matchedCount===1,conflict().message,409,'ANALYSIS_CONFLICT');
    try{
      const receipt=await reserveAnalysisDeletion({target:id,clientId:item.clientId,revision:expected,actor:deletionActor,createdAt:startedAt,legacySimulationIds});
      return await purgeAnalysisReceipt(actor,receipt,owner);
    }catch(error){
      // No durable receipt means no purge has begun; restore the explicit retry action.
      if(!await analysisDeletion(id))await c.updateOne(scope({_id:id,leaseOwner:owner}),{$unset:{deletionStartedAt:'',deletionActor:'',deletionRevision:''}});
      throw error;
    }
  },expected,true);
}

/** Keep the newest published result without changing either sector's editable data. */
export async function cleanupAnalysisVersions(actor:LookupActor,id:string,expectedIds?:string[]){
  write(actor);
  return withAnalysis(id,async(item,owner)=>{
    if(expectedIds){
      const rows=await(await collection('simulations')).find(scope({clientId:item.clientId,deletedAt:{$exists:false}}))
        .project({_id:1,analysisPublication:1}).sort({createdAt:-1,_id:-1}).toArray();
      need(item.currentSimulation?.id===expectedIds[0]&&rows.every(row=>row.analysisPublication!=='PENDING')&&
        isDeepStrictEqual(rows.map(row=>row._id),expectedIds),'As versões mudaram após a prévia.',409,'RETENTION_CHANGED');
    }
    return retainLatestAnalysisSimulation(actor,{analysisId:id,clientId:item.clientId,currentId:item.currentSimulation?.id||null,
      leaseOwner:owner,chooseLatest:true,expectedIds});
  });
}

export async function analysisVersions(id:string,page:number){
  const item=await record(id);page=integer(page,1,100000);
  const c=await collection('simulations'),q=scope({_id:item.currentSimulation?.id||null,clientId:item.clientId,deletedAt:{$exists:false},
    $or:[{analysisPublication:{$ne:'PENDING'}},{analysisId:item._id,analysisRevision:item.currentSimulation?.analysisRevision}]});
  const current=page===1?await c.findOne(q,{projection:{_id:1,clientId:1,generationId:1,title:1,createdAt:1,createdBy:1,year:1,modelVersion:1,annualRevenue:1,bestRegimeName:1,bestAnnualProfit:1,
    parentSimulationId:1,analysisId:1,analysisRevision:1,reportMonths:1,analysisPeriod:1,partialData:1,'draft.regimeSelection':1}}):null;
  const total=await c.countDocuments(q);
  return {items:current?[{...current,current:true,legacy:!current.analysisId}]:[],pagination:{page,pageSize:PAGE_SIZE,total,totalPages:Math.ceil(total/PAGE_SIZE)}};
}
/** Reprocessing never creates a second current, nor replaces a version edited or published in the meantime. */
export async function promoteReprocessedAnalysis(actor:LookupActor,originalId:string,child:any){
  const c=await analyses(),found=await c.findOne(scope({clientId:child.clientId,...active(),'currentSimulation.id':originalId}));
  if(!found || await analysisDeletion(found._id))return;
  try{return await withAnalysis(found._id,async(item,owner)=>{
    if(item.currentSimulation?.id!==originalId || item.activated && (item.currentSimulation.analysisRevision!==item.revision || !child.analysisId))return;
    need(child.clientId===item.clientId&&(!child.analysisId||child.analysisId===item._id),'O resultado atualizado pertence a outra análise.',409,'ANALYSIS_INCONSISTENT');
    if(!item.activated){
      await preserveRevision(item);
      const updated=structuredClone(item) as Analysis;seedLegacy(updated,child,actor);
      const changed=await c.updateOne(scope({_id:item._id,...active(),revision:item.revision,leaseOwner:owner,leaseUntil:{$gt:new Date()},'currentSimulation.id':originalId}),
        {$set:{config:updated.config,fiscal:updated.fiscal,accounting:updated.accounting,currentSimulation:updated.currentSimulation,legacy:true,
          legacyReference:updated.legacyReference,updatedAt:new Date()},$inc:{revision:1}});
      if(!changed.matchedCount)throw conflict();
    }else{
      const changed=await c.updateOne(scope({_id:item._id,...active(),revision:item.revision,leaseOwner:owner,leaseUntil:{$gt:new Date()},'currentSimulation.id':originalId}),
        {$set:{currentSimulation:currentOf(child,item.currentSimulation.analysisRevision,item.currentSimulation.legacy),updatedAt:new Date()}});
      if(!changed.matchedCount)throw conflict();
    }
    await retainLatestAnalysisSimulation(actor,{analysisId:item._id,clientId:item.clientId,currentId:child._id,leaseOwner:owner});
  });}catch(error){
    if(!(error instanceof AppError)||error.code!=='ANALYSIS_CONFLICT')throw error;
    // Concurrent refreshes may publish the same deterministic child. Recognize the winning CAS without acquiring its lease.
    for(let attempt=0;attempt<5;attempt++){
      const published=await c.findOne(scope({_id:found._id,clientId:child.clientId,...active(),'currentSimulation.id':child._id}));
      if(published)return;
      await new Promise(resolve=>setTimeout(resolve,20*(attempt+1)));
    }
    throw error;
  }
}

/** A bridge is not activation. Explicit legacy deletion remains available until the sectors are opened. */
export async function withLegacyAnalysisDeletion<T>(simulationId:string,actor:LookupActor,remove:()=>Promise<T>):Promise<T>{
  const c=await analyses(),linked=await c.findOne(scope({'currentSimulation.id':simulationId}));
  if(!linked)return remove();
  return withAnalysis(linked._id,async(item,owner)=>{
    need(item.currentSimulation?.id!==simulationId || !item.activated,
      'A versão corrente da análise é preservada. Edite os setores e gere uma nova versão.',409,'ANALYSIS_VERSION_PROTECTED');
    if(item.currentSimulation?.id===simulationId)await preserveRevision(item);
    const result=await remove();
    if(item.currentSimulation?.id===simulationId){
      const latest=await(await collection('simulations')).find(scope({clientId:item.clientId,deletedAt:{$exists:false},analysisPublication:{$ne:'PENDING'}})).sort({createdAt:-1,_id:-1}).limit(1).next();
      if(latest)seedLegacy(item,latest,actor);
      else{
        item.currentSimulation=null;item.legacy=false;
        item.config={...item.config,revision:item.config.revision+1};
        item.fiscal={...sector(defaultFiscalData(item.config.regimeSelection),actor,new Date()),revision:item.fiscal.revision+1};
        item.accounting={...sector({months:[]},actor,new Date()),revision:item.accounting.revision+1};
      }
      await c.updateOne(scope({_id:item._id,...active(),activated:false,leaseOwner:owner,leaseUntil:{$gt:new Date()},'currentSimulation.id':simulationId}),
        {$set:{currentSimulation:item.currentSimulation,legacy:item.legacy,config:item.config,fiscal:item.fiscal,accounting:item.accounting,
          ...(item.legacyReference?{legacyReference:item.legacyReference}:{}),updatedAt:new Date()},$inc:{revision:1}});
    }
    return result;
  });
}
