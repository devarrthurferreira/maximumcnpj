import {DRE_LEASE_MS} from '../public/dre-request-timing.js';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {collection, scope, audit} from './store.ts';
import type {Doc} from './store.ts';
import {AppError, need, digest} from './security.ts';
import {write} from './lookup-db.ts';
import type {LookupActor} from './lookup-db.ts';
import {getSimulation, createReprocessedSimulation} from './simulation-history.ts';
import {rebuildSimulationSource} from './simulation-reprocessing-source.ts';
import {assertGenerationNotDeleted} from './generation-deletion.ts';
import {validateSection22} from './simulation-extrato.ts';
import {buildRbt12Schedule} from '../public/simulator-rbt12.js';
import {annualizeReports, REPORT_GROUPS} from '../public/simulator-projection.js';
import type {ReportGroup} from '../public/simulator-projection.js';

import {baselineMonth, calculateMonthlySimulation, MONTHLY_MODEL_VERSION as MODEL_VERSION} from '../public/simulator-monthly.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {resolveDifalApplication, upgradeDifalPolicy} from '../public/simulator-engine.js';
import {REPROCESS_VERSION} from '../public/simulation-reprocess-contract.js';
import {requiresSimplesReference} from '../public/regime-selection.js';
import {promoteReprocessedAnalysis,prepareAnalysisDre,generateAnalysis,ANALYSIS_CONFLICT_MESSAGE} from './analysis-store.ts';
import {JAN_SEP_POLICY,JAN_SEP_MODEL_VERSION,assertCompleteAnalysisPeriod} from '../public/analysis-period.js';
import {incompleteSnapshot,partialSnapshotFields} from './analysis-partial.ts';
import {lc239SnapshotEligibility,priorPendingSnapshotIds,priorPendingSnapshotReasons} from './simulation-model-upgrade.ts';
import {DIFAL_VERSION} from './difal.ts';
import {OPERATION_CATALOG_VERSION} from './operation-catalog.ts';


export {REPROCESS_VERSION};
export const SERVICE_REVENUE_MIGRATION_REVISION = 'LEGACY_ADDITIONAL_SERVICES_V1';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PAGE_SIZE = 100;
type BatchMode = 'complete'|'historical';
const batchKey = (mode:BatchMode) => 'simulation-reprocessing:' + digest(JSON.stringify(
  mode==='complete'?[scope().workspaceId,REPROCESS_VERSION]:[scope().workspaceId,REPROCESS_VERSION,mode]));
export function reprocessedSimulationId(workspaceId: string, originalId: string, periodPolicy?:string) {
  const value = digest(JSON.stringify([workspaceId, originalId, REPROCESS_VERSION, periodPolicy===JAN_SEP_POLICY?JAN_SEP_MODEL_VERSION:MODEL_VERSION]));
  return `${value.slice(0,8)}-${value.slice(8,12)}-5${value.slice(13,16)}-a${value.slice(17,20)}-${value.slice(20,32)}`;
}
function pending(condition: unknown, code: string, message: string): asserts condition {
  need(condition, message, 409, code);
}
function moneyCents(value: unknown, signed = false): number {
  pending(typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000_000_000 &&
    (signed || value >= 0) && value === Math.round(value * 100) / 100, 'REPROCESS_INPUT', 'O histórico possui um valor financeiro ausente ou inválido.');
  return Math.round((value as number) * 100);
}

/** All arguments come from stored, scoped server records. Deltas use the frozen old baseline. */
export function planReprocessing(original: any, source: any, workspaceId: string) {
  pending(UUID.test(original?._id || '') && UUID.test(original?.generationId || '') && UUID.test(original?.clientId || ''),
    'REPROCESS_IDENTITY', 'O histórico não possui identificação completa de empresa e geração.');
  pending(source.generationId === original.generationId && source.clientId === original.clientId &&
    source.purchases.jobId === original.source?.purchases?.jobId && source.sales.jobId === original.source?.sales?.jobId,
    'REPROCESS_SOURCE', 'Os relatórios disponíveis não correspondem aos relatórios originais desta simulação.');
  pending(Number.isInteger(original.reportMonths) && original.reportMonths >= 1 && original.reportMonths <= 12 && original.periodConfirmed === true,
    'REPROCESS_PERIOD', 'O histórico não possui um período mensal confirmado.');
  pending(source.periodBasis !== 'COLUMN_H' || source.reportMonths === original.reportMonths,
    'REPROCESS_PERIOD', 'O período dos relatórios diverge do período confirmado no histórico.');
  pending((source.sales.totalCents === original.source.sales.totalCents || source.reprocessingSource?.originalSalesTotalCents === original.source.sales.totalCents) &&
    source.purchases.totalCents === original.source.purchases.totalCents,
    'REPROCESS_SOURCE_TOTAL', 'Os totais dos relatórios originais não reconciliam com o histórico.');
  const oldPeriod = original.reportPeriod || original.source.period;
  if(oldPeriod)pending(source.period && oldPeriod.startMonth === source.period.startMonth && oldPeriod.endMonth === source.period.endMonth && oldPeriod.months === source.period.months,
    'REPROCESS_PERIOD', 'As competências inicial e final diferem das competências congeladas no histórico.');
  const modern=original.result?.method==='REPORT_MONTHS_V1'&&Array.isArray(original.monthlyInputs);
  if(source.analysisPeriod){
    try{assertCompleteAnalysisPeriod(source.analysisPeriod,source.monthlyReports);}
    catch(error){throw new AppError(409,'REPROCESS_PERIOD',error instanceof Error?error.message:'Período fixo inválido.');}
    pending(modern&&isDeepStrictEqual(original.source.analysisPeriod,source.analysisPeriod),'REPROCESS_PERIOD','O período fixo diverge do histórico original.');
  }
  const p = source.analysisPeriod?{monthlyGroupsCents:source.monthlyReports[0].fields}:annualizeReports(source.fields, original.reportMonths);
  pending(p.monthlyGroupsCents.serviceRevenueCents !== undefined, 'REPROCESS_SERVICES', 'A separação dos serviços não está disponível na origem.');
  const frozen = original.baselineMonthlyGroups || (original.projection?.monthlyGroupsCents &&
    Object.fromEntries(REPORT_GROUPS.map(field=>[field,original.projection.monthlyGroupsCents[field]/100])));
  pending(frozen && original.monthlyGroupsUnit === 'BRL' && original.monthlyGroups && original.draft?.values,
    'REPROCESS_BASELINE', 'O histórico não conserva a base mensal necessária para preservar os ajustes manuais.');
  pending(moneyCents(original.draft.values.salesRevenue,true) === REPORT_GROUPS.slice(0,3).reduce((sum,field)=>sum+moneyCents(original.monthlyGroups[field],true),0) &&
    moneyCents(original.draft.values.simplePurchases) === moneyCents(original.monthlyGroups.purchasesOptantCents) &&
    moneyCents(original.draft.values.regularPurchases) === moneyCents(original.monthlyGroups.purchasesNonOptantCents),
    'REPROCESS_INPUT_TOTAL','As receitas ou compras do cenário antigo não correspondem aos grupos mensais congelados.');
  if(original.projection?.monthlyGroupsCents)pending(original.projection.unit === 'CENTS' && original.projection.reportMonths === original.reportMonths &&
    REPORT_GROUPS.every((field,index)=>moneyCents(frozen[field],index<3) === original.projection.monthlyGroupsCents[field]),
    'REPROCESS_BASELINE','A base mensal antiga diverge da projeção congelada no histórico.');
  const monthlyGroups = Object.fromEntries(REPORT_GROUPS.map((field, index) => {
    if(modern)return [field,moneyCents(original.monthlyGroups[field],index<3)/100];
    const delta = moneyCents(original.monthlyGroups[field], index < 3) - moneyCents(frozen[field], index < 3);
    const adjusted = p.monthlyGroupsCents[field] + delta;
    pending(Number.isSafeInteger(adjusted) && (index < 3 || adjusted >= 0), 'REPROCESS_ADJUSTMENT', 'Um ajuste antigo produziria compras negativas ou valor fora do limite.');
    return [field, adjusted / 100];
  })) as Record<ReportGroup,number>;
  const draft = structuredClone(original.draft), priorService = moneyCents(draft.values.serviceRevenue);
  // Upgrade only the linked revision. Frozen requests and original snapshots retain
  // their exact legacy policy, while the new draft records the current directions.
  try { draft.difalPolicy = upgradeDifalPolicy(Object.hasOwn(draft, 'difalPolicy') ? draft.difalPolicy : original.source?.difalPolicy); }
  catch (error) { throw new AppError(409, 'REPROCESS_ADJUSTMENT', error instanceof Error ? error.message : 'Opções de DIFAL inválidas.'); }
  for(const id of ['pure','hybrid'])draft.difalPolicy.operations[id].exit=false;
  const oldSplit = original.source?.revenueSplit?.version === 'SALES_SERVICES_V1';
  if(!oldSplit)pending(!Object.hasOwn(original.source,'revenueSplit') &&
    !Object.hasOwn(original.source.fields || {},'serviceRevenueCents') && original.baselineServiceRevenue == null &&
    !Object.hasOwn(original.projection?.monthlyGroupsCents || {},'serviceRevenueCents'),
    'REPROCESS_SERVICES','O histórico possui indicadores de serviços separados sem uma versão de contrato reconhecida.');
  const newService = p.monthlyGroupsCents.serviceRevenueCents;
  let serviceRevenueMigration = null;
  if (oldSplit) {
    const baselineService = original.baselineServiceRevenue ?? (original.projection?.monthlyGroupsCents?.serviceRevenueCents === undefined ? undefined : original.projection.monthlyGroupsCents.serviceRevenueCents/100);
    pending(baselineService !== undefined, 'REPROCESS_BASELINE', 'O histórico não conserva a base original de serviços.');
    if(original.projection?.monthlyGroupsCents?.serviceRevenueCents !== undefined)pending(
      moneyCents(baselineService) === original.projection.monthlyGroupsCents.serviceRevenueCents,
      'REPROCESS_BASELINE','A base original de serviços diverge da projeção congelada no histórico.');
    draft.values.serviceRevenue = modern?priorService/100:(newService + priorService - moneyCents(baselineService)) / 100;
  } else {
    // The old form explicitly instructed users not to repeat services already in sales.
    // Its monthly service input therefore supplements the imported revenue. Move the
    // imported service baseline out of goods, preserving that additional amount once.
    const appliedService = newService + priorService;
    pending(Number.isSafeInteger(appliedService), 'REPROCESS_ADJUSTMENT', 'A receita de serviços ultrapassa o limite de cálculo.');
    draft.values.serviceRevenue = appliedService / 100;
    serviceRevenueMigration = {revision:SERVICE_REVENUE_MIGRATION_REVISION,policy:'ADDITIONAL_TO_REPORT' as const,unit:'CENTS' as const,
      sourceJobId:source.sales.jobId,reportMonths:original.reportMonths,sourceServiceTotalCents:source.fields.serviceRevenueCents,
      reportMonthlyServiceCents:newService,priorMonthlyServiceCents:priorService,appliedMonthlyServiceCents:appliedService,
      warning:'Os serviços manuais antigos foram preservados como receita mensal adicional aos serviços do relatório, conforme a orientação do formulário original.'};
  }
  draft.values.salesRevenue = REPORT_GROUPS.slice(0,3).reduce((sum, field) => sum + moneyCents(monthlyGroups[field], true), 0) / 100;
  draft.values.simplePurchases = monthlyGroups.purchasesOptantCents;
  draft.values.regularPurchases = monthlyGroups.purchasesNonOptantCents;
  pending(draft.values.serviceRevenue >= 0, 'REPROCESS_ADJUSTMENT',
    'O ajuste antigo produziria um valor de serviços inválido após separar mercadorias e serviços.');
  const needsReference=requiresSimplesReference(draft.regimeSelection);
  if(needsReference && original.rbt12Source!=='NOT_PROVIDED'){
    pending(draft.rbt12 !== undefined, 'RBT12_REQUIRED', 'O histórico não conserva uma RBT12 efetiva. A receita mensal projetada em doze meses não substitui essa informação.');
    moneyCents(draft.rbt12);
  }
  let rbt12Extraction = null, rbt12Manual = null;
  let rbt12Source: 'MANUAL' | 'SIMPLES_SECTION_22' | 'NOT_PROVIDED' | 'NOT_REQUIRED';
  if(!needsReference){
    pending(original.rbt12Source==='NOT_REQUIRED' && draft.rbt12==null && !original.rbt12Extraction && !original.rbt12Manual,
      'RBT12_SOURCE','A versão sem Simples contém uma referência fiscal incompatível. Revise os regimes selecionados.');
    rbt12Source='NOT_REQUIRED';
  } else if(original.rbt12Source==='NOT_PROVIDED'){
    pending(draft.rbt12===null && !original.rbt12Extraction && !original.rbt12Manual && !original.rbt12Schedule,
      'RBT12_SOURCE','A versão sem RBT12 informada contém valor ou referência incompatível. Revise a origem da informação.');
    rbt12Source='NOT_PROVIDED';
  } else if (original.rbt12Source === 'MANUAL') {
    pending(original.rbt12Manual?.source === 'MANUAL' && original.rbt12Manual?.confirmed === true &&
      original.rbt12Manual.rbt12Cents === moneyCents(draft.rbt12) && original.rbt12Manual.confirmedBy?.id && original.rbt12Manual.confirmedAt,
      'RBT12_REQUIRED', 'A confirmação original da RBT12 manual não está disponível.');
    rbt12Source = 'MANUAL'; rbt12Manual = structuredClone(original.rbt12Manual);
  } else {
    pending(original.rbt12Source === 'SIMPLES_SECTION_22' && original.rbt12Extraction,
      'RBT12_REQUIRED', 'O histórico não conserva uma RBT12 efetiva validada; a projeção anual não pode substituí-la.');
    const checked = validateSection22(original.rbt12Extraction);
    pending(checked.rbt12Cents === moneyCents(draft.rbt12) && UUID.test(original.rbt12Extraction.id || ''),
      'RBT12_EXTRACTION', 'A RBT12 e sua identificação não reconciliam com o extrato congelado.');
    rbt12Source = 'SIMPLES_SECTION_22';
    rbt12Extraction = {id: original.rbt12Extraction.id, fileName: original.rbt12Extraction.fileName,
      fileSha256: original.rbt12Extraction.fileSha256, ...checked};
  }
  pending(source.monthlyReports,'SIMULATION_MONTHS','Reimporte compras e vendas com as datas da coluna H para calcular cada competência.');
  const monthlyInputs=source.monthlyReports.map((row:any)=>{
    const entry=baselineMonth(row,draft.values);
    if(modern)return entry;
    for(const field of REPORT_GROUPS)entry.groups[field]=(row.fields[field]+moneyCents(monthlyGroups[field],true)-p.monthlyGroupsCents[field])/100;
    entry.values.serviceRevenue=(row.fields.serviceRevenueCents+moneyCents(draft.values.serviceRevenue)-p.monthlyGroupsCents.serviceRevenueCents!)/100;
    return entry;
  });
  // Versions already using monthly values retain every individual adjustment.
  if(original.monthlyInputs && original.result?.method==='REPORT_MONTHS_V1'){
    pending(original.monthlyInputs.length===monthlyInputs.length&&Array.isArray(original.source.monthlyReports)&&
      original.source.monthlyReports.length===monthlyInputs.length,'REPROCESS_PERIOD','A quantidade de competências antigas não corresponde aos relatórios.');
    for(let i=0;i<monthlyInputs.length;i++){
      const oldRow=original.source.monthlyReports?.[i],oldInput=original.monthlyInputs[i];
      pending(oldRow?.sourceMonth===monthlyInputs[i].sourceMonth&&oldInput?.sourceMonth===oldRow.sourceMonth,'REPROCESS_PERIOD','As competências antigas não reconciliam.');
      const base=baselineMonth(oldRow);
      for(const field of REPORT_GROUPS)monthlyInputs[i].groups[field]=(source.monthlyReports[i].fields[field]+moneyCents(oldInput.groups[field],true)-moneyCents(base.groups[field],true))/100;
      monthlyInputs[i].values={...oldInput.values,serviceRevenue:(source.monthlyReports[i].fields.serviceRevenueCents+moneyCents(oldInput.values.serviceRevenue)-moneyCents(base.values.serviceRevenue))/100};
    }
  }
  Object.assign(monthlyGroups,monthlyInputs[0].groups);
  draft.values={...monthlyInputs[0].values,salesRevenue:REPORT_GROUPS.slice(0,3).reduce((sum,key)=>sum+moneyCents(monthlyGroups[key],true),0)/100,
    simplePurchases:monthlyGroups.purchasesOptantCents,regularPurchases:monthlyGroups.purchasesNonOptantCents};
  // Do not add a new zero-valued field to a historical draft that never had it.
  // Explicit values (including non-zero month overrides) stay in the new version.
  for(const key of ['financialExpenses','financialIncome'] as const)
    if(!Object.hasOwn(original.draft.values,key)&&draft.values[key]===0)delete draft.values[key];
  const rbt12Schedule=rbt12Extraction?buildRbt12Schedule(rbt12Extraction,source.monthlyReports.map((row:any)=>row.sourceMonth)):null;
  pending(!rbt12Schedule||rbt12Schedule.complete||!!source.analysisPeriod,'RBT12_MONTHS_MISSING',`O extrato congelado não cobre todas as competências. Reimporte o extrato com as receitas mensais do quadro 2.2. ${rbt12Schedule?.rows.filter(row=>row.status!=='CONFIRMED').map(row=>`${row.sourceMonth}: faltam ${row.missingMonths.join(', ')}`).join('; ')||''}`);
  const computed=(()=>{try{return calculateMonthlySimulation(draft,source.monthlyReports,monthlyInputs,source.sales.jobId,rbt12Schedule,source.analysisPeriod);}catch(error){throw new AppError(409,'REPROCESS_ADJUSTMENT',error instanceof Error?error.message:'Valores mensais inválidos.');}})();
  for (const [index, report] of source.monthlyReports.entries()) {
    const input = computed.engineInput.months[index].input;
    const applications = computed.result.monthlyResults[index].result.regimes.filter((regime: any) => regime.available).map((regime: any) => resolveDifalApplication({
      policy: draft.difalPolicy, regimeId: regime.id, rbt12: input.rbt12, icmsOutside: input.icmsOutside
    }));
    // A pending estimate matters only in a month and regime that can apply it.
    // Eligibility is independent of its amount: pending rows can have zero cents.
    if (applications.some((application: any) => application.salesDifal)) {
      pending(report.difal, 'DIFAL_SOURCE_MISSING', `O relatório original não possui os dados necessários para confirmar o DIFAL em ${report.sourceMonth}.`);
      // UF não confirmada é uma ressalva da estimativa, não um bloqueio de abertura.
    }
    if (applications.some((application: any) => application.purchaseAnticipation)) {
      pending(report.anticipation, 'ANTICIPATION_SOURCE_MISSING', `O relatório original não possui os dados necessários para confirmar o DIFAL de entrada em ${report.sourceMonth}.`);
      // O motor conserva a antecipação identificada e emite icms-anticipation-partial para as linhas sem UF.
    }
  }
  const alreadyCurrent=modern&&isDeepStrictEqual(original.result,computed.result)&&isDeepStrictEqual(original.projection,computed.projection)&&
    isDeepStrictEqual(original.difalProjection,computed.difalProjection)&&isDeepStrictEqual(original.engineInput,computed.engineInput)&&
    isDeepStrictEqual(original.monthlyDre,buildMonthlyDre(computed.result,draft.year,rbt12Extraction||rbt12Manual,source.period||null));
  const input = {simulationId: reprocessedSimulationId(workspaceId, original._id,source.analysisPeriod?.version), generationId: original.generationId,
    clientId: original.clientId, parentSimulationId: original._id, title: String(original.title || source.company.name).slice(0,140) + ' · Atualizada',
    reportMonths: original.reportMonths, periodConfirmed: true, monthlyGroups, draft, monthlyInputs,
    ...(source.analysisPeriod?{periodPolicy:JAN_SEP_POLICY}:{}),
    ...(rbt12Source === 'MANUAL' ? {rbt12Source, rbt12ManualConfirmed: true} : rbt12Source==='NOT_REQUIRED'||rbt12Source==='NOT_PROVIDED'?{rbt12Source}:{rbt12ExtractionId: rbt12Extraction!.id})};
  return {alreadyCurrent, input, context: {version: REPROCESS_VERSION, originalId: original._id, source, rbt12Extraction, rbt12Manual, serviceRevenueMigration}};
}

const COMPLETE_LEDGER_REVIEW=1;
const LEDGER_REVIEW_PAGE_SIZE=40;

/** Older batches also marked partial results as updated. Only repair their ledger entries. */
async function reviewCompletedItems(batchId:string){
  const items=await collection('simulationReprocessItems');
  const filter=scope({batchId,status:'OK',completeLedgerReview:{$ne:COMPLETE_LEDGER_REVIEW}});
  const rows=await items.find(filter).sort({originalId:1}).limit(LEDGER_REVIEW_PAGE_SIZE)
    .project<Doc>({_id:1,originalId:1,childId:1}).toArray();
  if(!rows.length)return;
  const resultIds=[...new Set(rows.flatMap(row=>row.childId?[row.childId,row.originalId]:[row.originalId]))];
  const live=await(await collection('simulations')).find(scope({_id:{$in:resultIds},deletedAt:{$exists:false},analysisPublication:{$ne:'PENDING'}}))
    .project<Doc>(partialSnapshotFields).toArray();
  const incomplete=new Set(live.filter(incompleteSnapshot).map(snapshot=>snapshot._id));
  const available=new Set(live.map(snapshot=>snapshot._id));
  await items.bulkWrite(rows.map(row=>{
    const partial=incomplete.has(row.childId??row.originalId);
    const message=(row.childId?'Versão recalculada':'Versão salva')+
      ' com dados parciais do Fiscal ou do Contábil. Requer conferência. A versão vinculada continua disponível para consulta.';
    return {updateOne:{
      filter:{...filter,_id:row._id,originalId:row.originalId,childId:row.childId??null},
      update:{$set:{completeLedgerReview:COMPLETE_LEDGER_REVIEW,...(partial?{status:'PENDING',code:'REPROCESS_INCOMPLETE',message,
        originalAvailable:available.has(row.originalId),updatedAt:new Date()}:{})}}
    }};
  }),{ordered:false});
}

async function status(page:number, retryAfterMs:number, batchId:string) {
  const batch = await (await collection('simulationReprocessBatches')).findOne(scope({_id:batchId}));
  const c = await collection('simulationReprocessItems');
  const filter = scope({batchId});
  const groups = await c.aggregate([{$match:filter}, {$group:{_id:'$status',count:{$sum:1},nextAttempt:{$min:{$ifNull:['$retryAt',new Date(0)]}},
    updated:{$sum:{$cond:[{$eq:['$code','UPDATED']},1,0]}},unchanged:{$sum:{$cond:[{$eq:['$code','LC239_UNCHANGED']},1,0]}},
    unreviewed:{$sum:{$cond:[{$ne:[{$ifNull:['$completeLedgerReview',0]},COMPLETE_LEDGER_REVIEW]},1,0]}}}}]).toArray();
  const ledgerReviewsRemaining=batchId===batchKey('complete')?(groups.find(group=>group._id==='OK')?.unreviewed??0):0;
  const verified=groups.find(group=>group._id==='OK');
  const counts = {queued:0,processing:0,ok:0,pending:0,failed:0};
  for (const group of groups) if (Object.hasOwn(counts, String(group._id).toLowerCase())) counts[String(group._id).toLowerCase() as keyof typeof counts] = group.count;
  const total = Object.values(counts).reduce((sum,value)=>sum+value,0);
  const retryableFailed = await c.countDocuments({...filter,status:'FAILED',attempts:{$lt:3}});
  const items = await c.find(filter).project({_id:0,originalId:1,originalAvailable:1,childId:1,status:1,code:1,message:1,company:1,title:1,updatedAt:1}).sort({updatedAt:-1,originalId:1}).skip((page-1)*PAGE_SIZE).limit(PAGE_SIZE).toArray();
  const hasMore = !!batch && (!batch.inventoryComplete || counts.queued > 0 || counts.processing > 0 || ledgerReviewsRemaining > 0);
  const nextAttempt=groups.find(group=>group._id==='QUEUED')?.nextAttempt;
  const remainingMs=nextAttempt instanceof Date?nextAttempt.getTime()-Date.now():0;
  const deferredUntil=batch?.inventoryComplete&&!ledgerReviewsRemaining&&remainingMs>0?nextAttempt:null;
  const pollAfterMs=deferredUntil?Math.min(10000,remainingMs+100):1200;
  return {version:REPROCESS_VERSION,modelVersion:MODEL_VERSION,startedAt:batch?.startedAt || null,updatedAt:batch?.updatedAt || null,leaseExpiresAt:batch?.leaseUntil || null,retryableFailed,
    total,counts,impact:{updated:verified?.updated??0,unchanged:verified?.unchanged??0},ledgerReviewsRemaining,deferredUntil,inventoryComplete:batch?.inventoryComplete === true,hasMore,retryAfterMs:hasMore ? retryAfterMs || pollAfterMs : 0,
    items,page,pageSize:PAGE_SIZE,totalPages:Math.ceil(total/PAGE_SIZE)};
}
export async function simulationReprocessingStatus(page=1,mode:BatchMode='complete') { return status(page,0,batchKey(mode)); }

const partialSnapshotMessage='DRE incompleta preservada. A atualização automática exige Fiscal e Contábil completos.';
const previousPendingMessage='DRE preservada. O lote anterior registrou uma pendência que requer conferência.';
const noChangeMessage='DRE preservada. A regra da LC 239/2026 não altera os valores de IRPJ e CSLL do Lucro Presumido deste histórico.';
const noChange=()=>({childId:null,status:'OK',code:'LC239_UNCHANGED',message:noChangeMessage});
const confirmedSectors=(record:Doc)=>!!(record.analysisId&&record.analysisEvidence?.fiscal?.confirmedAt&&record.analysisEvidence?.accounting?.confirmedAt);

async function inventory(batch: Doc,mode:BatchMode) {
  const batchId=batch._id;
  const simulations=await collection('simulations');
  const projection={_id:1,title:1,company:1,clientId:1,generationId:1,createdAt:1,parentSimulationId:1,reprocessing:1,analysisId:1,
    'analysisEvidence.fiscal.confirmedAt':1,'analysisEvidence.accounting.confirmedAt':1,...partialSnapshotFields};
  const live={deletedAt:{$exists:false},analysisPublication:{$ne:'PENDING'},'source.sourceKind':{$ne:'ACCOUNTING_ONLY'},createdAt:{$lte:batch.startedAt}};
  const automatic=(record:Doc)=>typeof record.reprocessing?.version==='string'&&UUID.test(record.parentSimulationId||'')&&
    record.parentSimulationId===record.reprocessing.originalId&&record.parentSimulationId!==record._id;
  const sameSource=(a:Doc,b:Doc)=>a.clientId===b.clientId&&a.generationId===b.generationId;
  const records=await simulations.find(scope({...live,'reprocessing.version':{$ne:REPROCESS_VERSION},
    ...(batch.cursor?{_id:{$gt:batch.cursor}}:{})})).project<Doc>(projection).sort({_id:1}).limit(500).toArray();
  // Walk metadata in batches. Manual versions are independent roots, while
  // automatic siblings/descendants form a single family even after a root is deleted.
  const nodes=new Map(records.map(record=>[record._id,record])),missing=new Set<string>();
  let pendingParents=records;
  while(pendingParents.length){
    const ids=[...new Set(pendingParents.filter(automatic).map(record=>record.parentSimulationId as string))].filter(id=>!nodes.has(id)&&!missing.has(id));
    pendingParents=[];
    for(let offset=0;offset<ids.length;offset+=500){
      const part=ids.slice(offset,offset+500),parents=await simulations.find(scope({...live,_id:{$in:part}})).project<Doc>(projection).toArray();
      for(const parent of parents){nodes.set(parent._id,parent);pendingParents.push(parent);}
      for(const id of part)if(!nodes.has(id))missing.add(id);
    }
  }
  const families=new Map<string,{root:string;clientId:string;generationId:string;members:Map<string,Doc>}>();
  for(const record of records){
    let node=record,root=record._id;const seen=new Set<string>();
    while(automatic(node)&&!seen.has(node._id)){
      seen.add(node._id);const parent=nodes.get(node.parentSimulationId);
      if(parent&&!sameSource(record,parent))break;
      root=node.parentSimulationId;if(!parent)break;node=parent;
    }
    // Corrupt cycles must not merge unrelated snapshots into a guessed family.
    if(seen.has(root)&&automatic(node))root=record._id;
    const familyId=digest(JSON.stringify([record.clientId,record.generationId,root]));
    if(!families.has(familyId))families.set(familyId,{root,clientId:record.clientId,generationId:record.generationId,members:new Map()});
    const family=families.get(familyId)!;family.members.set(record._id,record);
    const rootNode=nodes.get(root);if(rootNode&&sameSource(record,rootNode))family.members.set(root,rootNode);
  }
  let frontier=[...families].map(([familyId,family])=>({familyId,id:family.root}));
  const visited=new Set<string>();
  while(frontier.length){
    const current=frontier.filter(({familyId,id})=>!visited.has(familyId+':'+id));frontier=[];
    for(const item of current)visited.add(item.familyId+':'+item.id);
    for(let offset=0;offset<current.length;offset+=500){
      const part=current.slice(offset,offset+500),byParent=new Map(part.map(item=>{const family=families.get(item.familyId)!;return [JSON.stringify([family.clientId,family.generationId,item.id]),item.familyId];}));
      const children=await simulations.find(scope({...live,parentSimulationId:{$in:part.map(item=>item.id)},
        'reprocessing.version':{$type:'string'},$expr:{$eq:['$parentSimulationId','$reprocessing.originalId']}})).project<Doc>(projection).toArray();
      for(const child of children){
        const familyId=byParent.get(JSON.stringify([child.clientId,child.generationId,child.parentSimulationId])),family=familyId?families.get(familyId):null;
        if(!family||!automatic(child)||child.clientId!==family.clientId||child.generationId!==family.generationId)continue;
        family.members.set(child._id,child);frontier.push({familyId:familyId!,id:child._id});
      }
    }
  }
  const memberIds=[...new Set([...families.values()].flatMap(family=>[...family.members.keys()]))],currentIds=new Set<string>();
  for(let offset=0;offset<memberIds.length;offset+=500){
    const analyses=await(await collection('analyses')).find(scope({deletionStartedAt:{$exists:false},
      'currentSimulation.id':{$in:memberIds.slice(offset,offset+500)}})).project({clientId:1,'currentSimulation.id':1}).toArray();
    for(const analysis of analyses){
      const id=analysis.currentSimulation.id;
      if([...families.values()].some(family=>family.clientId===analysis.clientId&&family.members.has(id)))currentIds.add(id);
    }
  }
  const selected=[...families].map(([familyId,family])=>({familyId,record:[...family.members.values()]
    .filter(record=>record.reprocessing?.version!==REPROCESS_VERSION)
    .sort((a,b)=>Number(currentIds.has(b._id))-Number(currentIds.has(a._id))||new Date(b.createdAt).getTime()-new Date(a.createdAt).getTime()||b._id.localeCompare(a._id))[0]}))
    .filter((entry):entry is {familyId:string;record:Doc}=>!!entry.record);
  const protectedIds=mode==='complete'?await priorPendingSnapshotReasons(selected.map(({record})=>record._id)):new Map<string,string>();
  if(selected.length)await(await collection('simulationReprocessItems')).bulkWrite(selected.map(({familyId,record})=>({updateOne:{
    filter:scope({_id:batchId+':family:'+familyId}),update:{$setOnInsert:{...scope(),_id:batchId+':family:'+familyId,familyId,batchId,originalId:record._id,
      childId:null,...(mode==='complete'?{completeOnly:true}:{}),...(protectedIds.has(record._id)?{status:'PENDING',code:'REPROCESS_PREVIOUS_PENDING',
        message:protectedIds.get(record._id)||previousPendingMessage}:
        mode==='complete'&&(incompleteSnapshot(record)||!confirmedSectors(record))?{status:'PENDING',code:'REPROCESS_INCOMPLETE',message:partialSnapshotMessage}:
        {status:'QUEUED',code:'QUEUED',message:'Aguardando recálculo.'}),title:record.title,company:record.company,updatedAt:new Date()}},upsert:true}})),{ordered:false});
  if(selected.length) {
    const ids=selected.map(({record})=>record._id);
    const live=await (await collection('simulations')).find(scope({_id:{$in:ids},deletedAt:{$exists:false}})).project({_id:1}).toArray();
    const liveIds=new Set(live.map(record=>record._id)),removed=ids.filter(id=>!liveIds.has(id));
    // Deletion may win between inventory read and upsert. Do not retain its copied
    // company/title in the batch; a later deletion also purges these items itself.
    if(removed.length)await (await collection('simulationReprocessItems')).deleteMany(scope({batchId,originalId:{$in:removed}}));
  }
  await (await collection('simulationReprocessBatches')).updateOne(scope({_id:batchId,leaseOwner:batch.leaseOwner}),{$set:{
    ...(records.length ? {cursor:records.at(-1)!._id} : {}),inventoryComplete:records.length<500,updatedAt:new Date()}});
}

function currentSourceVersions(snapshot: Doc) {
  const source=snapshot.source, modelVersion=source?.analysisPeriod?.version===JAN_SEP_POLICY?JAN_SEP_MODEL_VERSION:MODEL_VERSION;
  return snapshot.modelVersion===modelVersion && snapshot.result?.version===modelVersion &&
    source?.operationVersion===OPERATION_CATALOG_VERSION && source.sales?.difal?.version===DIFAL_VERSION &&
    snapshot.difalProjection?.sourceVersion===DIFAL_VERSION && Array.isArray(source.monthlyReports) &&
    source.monthlyReports.length===snapshot.reportMonths && source.monthlyReports.every((row:any)=>
      row.operationVersion===OPERATION_CATALOG_VERSION && row.difal?.version===DIFAL_VERSION);
}

async function currentAnalysisForRefresh(original: Doc, allowedIds: string[]) {
  if(!original.analysisId)return null;
  const analysis=await(await collection('analyses')).findOne(scope({_id:original.analysisId,deletionStartedAt:{$exists:false}}));
  pending(analysis && analysis.clientId===original.clientId && analysis.revision===original.analysisRevision &&
    analysis.currentSimulation?.analysisRevision===analysis.revision && allowedIds.includes(analysis.currentSimulation.id),
    'ANALYSIS_RESULT_CHANGED','Os dados desta análise mudaram. Abra a análise e gere o resultado com os setores atuais.');
  return analysis;
}

async function reprocessItem(actor: LookupActor, originalId: string, loadedOriginal?: Doc) {
  const original = loadedOriginal || await getSimulation(originalId);
  pending(original.source?.sourceKind!=='ACCOUNTING_ONLY','ANALYSIS_WORKFLOW_REQUIRED','Esta DRE foi gerada sem Fiscal. Abra a análise da empresa para completar os setores ou gerar novamente.');
  const targetId = reprocessedSimulationId(scope().workspaceId, original._id,original.source?.analysisPeriod?.version);
  await currentAnalysisForRefresh(original,[original._id,targetId]);
  // A completed child is recognized across operators and without re-reading mutable sources.
  const existing = await (await collection('simulations')).findOne(scope({_id:targetId,deletedAt:{$exists:false}}));
  if (existing?.reprocessing?.version === REPROCESS_VERSION && existing.reprocessing.originalId === original._id) {
    const child = await getSimulation(targetId);
    pending(child.parentSimulationId === original._id && child.clientId === original.clientId && child.generationId === original.generationId,
      'REPROCESS_SOURCE', 'A versão corrigida não corresponde ao histórico original.');
    pending(currentSourceVersions(child) && planReprocessing(child,child.source,scope().workspaceId).alreadyCurrent,
      'REPROCESS_CHILD_INVALID','A versão corrigida existente não passou na conferência dos cálculos armazenados.');
    await promoteReprocessedAnalysis(actor,original._id,child);
    return {childId:targetId,status:'OK',code:'UPDATED',message:'Versão corrigida já criada e preservada.'};
  }
  const purchaseJobId = original.source?.purchases?.jobId, salesJobId = original.source?.sales?.jobId;
  pending(UUID.test(purchaseJobId || '') && UUID.test(salesJobId || ''), 'REPROCESS_SOURCE', 'Os relatórios originais não estão identificados neste histórico.');
  await assertGenerationNotDeleted(original.generationId);
  const source = await rebuildSimulationSource(original);
  pending(source.reprocessingSource.missingOperationEvidenceLines === 0, 'SOURCE_OPERATION_MISSING',
    'Há linhas antigas sem natureza e sem descrição para reconstruir a classificação das operações com segurança.');
  const plan = planReprocessing(original, source, scope().workspaceId);
  if (plan.context.rbt12Extraction) {
    const client = await (await collection('clients')).findOne(scope({_id:original.clientId}),{projection:{cnpj:1}});
    const cnpj = String(client?.cnpj || '').replace(/[^A-Z0-9]/gi,'').toUpperCase();
    pending(!cnpj || cnpj.slice(0,8) === plan.context.rbt12Extraction.cnpjBasico, 'RBT12_COMPANY', 'O extrato congelado não corresponde ao CNPJ da empresa.');
  }
  if (plan.alreadyCurrent && currentSourceVersions(original)) return {childId:null,status:'OK',code:'ALREADY_CURRENT',message:'Simulação conferida: cálculos e fontes já correspondem às regras atuais.'};
  const child = await createReprocessedSimulation(actor, plan.input, plan.context);
  await promoteReprocessedAnalysis(actor,original._id,child);
  const migration = plan.context.serviceRevenueMigration;
  return {childId:child._id,status:'OK',code:'UPDATED',message:'DRE recalculada com as bases de CBS/IBS e as estimativas de IRPJ e CSLL do cenário. O PDF e o CSV apresentam os valores desta versão.' +
    (migration && migration.priorMonthlyServiceCents > 0 ? ' ' + migration.warning : '')};
}

// Opening a saved DRE can publish only the same monetary correction as the complete-only batch.
// In particular, opening must never complete a sector or use newer sector edits to replace its snapshot.
async function openCurrentSimulation(actor:LookupActor,original:Doc) {
  const linked=await(await collection('analyses')).findOne(scope({clientId:original.clientId,activated:true,deletionStartedAt:{$exists:false},
    ...(original.analysisId?{_id:original.analysisId}:{'currentSimulation.id':original._id})}),
    {projection:{currentSimulation:1,revision:1,'fiscal.status':1,'accounting.status':1}});
  const current=linked?.currentSimulation;
  const saved=current?.id&&current.id!==original._id?await getSimulation(current.id):original;
  const captured={simulation:saved,updated:false,originalId:original._id,openStatus:'SAVED' as const};
  if(saved._id!==original._id){
    pending(saved.clientId===original.clientId&&saved.analysisId === linked?._id,
      'ANALYSIS_RESULT_CHANGED','A última DRE salva não corresponde à análise desta empresa.');
    return captured;
  }
  if(!linked||current?.id!==saved._id||linked._id!==saved.analysisId||current.analysisRevision!==linked.revision||
     saved.analysisRevision!==linked.revision||linked.fiscal?.status!=='COMPLETE'||linked.accounting?.status!=='COMPLETE')return captured;
  const currentModel=saved.source?.analysisPeriod?.version===JAN_SEP_POLICY?JAN_SEP_MODEL_VERSION:MODEL_VERSION;
  if(saved.modelVersion===currentModel||incompleteSnapshot(saved)||!confirmedSectors(saved)||lc239SnapshotEligibility(saved)!=='affected')return captured;
  let reviewed;
  try{reviewed=await reprocessCompleteAnalysis(actor,saved._id);}
  catch(error){
    if(error instanceof AppError&&['REPROCESS_PREVIOUS_PENDING','REPROCESS_INCOMPLETE','LC239_EVIDENCE_MISSING','LC239_OTHER_HISTORY'].includes(error.code))return captured;
    throw error;
  }
  if(!reviewed.childId)return captured;
  const simulation=await getSimulation(reviewed.childId);
  pending(simulation.analysisId===linked._id&&simulation.clientId===original.clientId&&simulation.analysisRevision===linked.revision,
    'ANALYSIS_RESULT_CHANGED','A DRE atualizada não corresponde aos setores conferidos desta empresa.');
  return {simulation,updated:true,originalId:original._id,analysisId:linked._id,analysisRevision:linked.revision};
}

/** An ordinary open checks only the LC 239 upgrade; sector or legacy recalculation requires explicit intent. */
export async function refreshSimulation(actor: LookupActor, simulationId: string, input: unknown) {
  write(actor);
  const explicit=input!=null&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length===1&&
    Object.hasOwn(input,'mode')&&(input as {mode:unknown}).mode==='recalculate';
  need(explicit||input==null||(typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length===0),
    'A atualização usa somente o histórico armazenado; não envie valores ou identificadores.');
  const original=await getSimulation(simulationId);
  if(!explicit)return openCurrentSimulation(actor,original);
  const linked=await (await collection('analyses')).findOne(scope({clientId:original.clientId,activated:true,deletionStartedAt:{$exists:false},
    ...(original.analysisId?{_id:original.analysisId}:{'currentSimulation.id':original._id})}),
    {projection:{revision:1,legacy:1,'accounting.status':1,'fiscal.status':1,'accounting.revision':1,'fiscal.revision':1}});
  // An untouched legacy bridge still uses the original-report reconciliation below.
  if(linked&&(original.analysisEvidence||!linked.legacy||linked.accounting.status==='COMPLETE'||linked.fiscal.status==='COMPLETE'||
      linked.accounting.revision>1||linked.fiscal.revision>1)){
    const {analysis}=await prepareAnalysisDre(actor,linked._id,{expectedRevision:linked.revision});
    const current=analysis.currentSimulation,ready=analysis.readiness;
    pending(ready.ready||ready.partial.allowed,'ANALYSIS_NOT_READY',ready.issues.map(issue=>issue.message).join(' '));
    if(current&&!current.stale){
      const simulation=current.id===original._id?original:await getSimulation(current.id);
      pending(simulation.analysisId===analysis.id&&simulation.clientId===analysis.clientId&&simulation.analysisRevision===analysis.revision,
        'ANALYSIS_RESULT_CHANGED','A DRE salva não corresponde à revisão atual da empresa.');
      return {simulation,updated:current.id!==original._id,originalId:original._id,analysisId:analysis.id,analysisRevision:analysis.revision};
    }
    if(!ready.ready){
      return {simulation:original,updated:false,originalId:original._id,confirmAnalysis:analysis};
    }
    const generated=await generateAnalysis(actor,analysis.id,{expectedRevision:analysis.revision,requestId:randomUUID()},{summary:true});
    const simulation=await getSimulation(generated.simulation._id);
    return {simulation,updated:simulation._id!==original._id,originalId:original._id,analysisId:analysis.id,analysisRevision:analysis.revision};
  }
  const targetId=reprocessedSimulationId(scope().workspaceId,original._id,original.source?.analysisPeriod?.version);
  const analysis=await currentAnalysisForRefresh(original,[original._id,targetId]);
  if(original.source?.sourceKind==='ACCOUNTING_ONLY'){
    pending(analysis&&analysis.currentSimulation.id===original._id&&original.partialData?.missingSectors?.includes('fiscal')&&original.modelVersion===JAN_SEP_MODEL_VERSION,
      'ANALYSIS_WORKFLOW_REQUIRED','Abra a análise para gerar novamente a DRE com os dados atuais dos setores.');
    return {simulation:original,updated:false,originalId:original._id};
  }
  // A matching engine label alone is insufficient: an older DIFAL source can
  // retain a positive amount. Verify the frozen calculation locally on the fast
  // path, without loading the financial rows or consulting an external provider.
  if((!analysis || analysis.currentSimulation.id===original._id) && currentSourceVersions(original) &&
      planReprocessing(original,original.source,scope().workspaceId).alreadyCurrent){
    await currentAnalysisForRefresh(original,[original._id]);
    return {simulation:original,updated:false,originalId:original._id};
  }
  const outcome=await reprocessItem(actor,original._id,original);
  const simulation=outcome.childId?await getSimulation(outcome.childId):original;
  pending(simulation.clientId===original.clientId && simulation.generationId===original.generationId &&
    (!outcome.childId || (simulation.parentSimulationId===original._id &&
      simulation.reprocessing?.originalId===original._id && simulation.reprocessing.version===REPROCESS_VERSION)),
    'REPROCESS_SOURCE','A versão corrigida não corresponde ao histórico original.');
  await currentAnalysisForRefresh(original,[simulation._id]);
  await audit(actor._id,'simulation.refresh',original._id);
  return {simulation,updated:simulation._id!==original._id,originalId:original._id};
}

class ReprocessLeaseBusy extends AppError{
  readonly until:Date;
  constructor(until:Date){
    super(409,'REPROCESS_BUSY','Outro processamento está usando os dados desta análise.');
    this.until=until;
  }
}
/** Only the company workflow checks both sectors and publishes under the analysis and source leases. */
async function reprocessCompleteAnalysis(actor:LookupActor,originalId:string){
  const original=await getSimulation(originalId);
  pending(!(await priorPendingSnapshotIds([originalId])).has(originalId),'REPROCESS_PREVIOUS_PENDING',previousPendingMessage);
  pending(!incompleteSnapshot(original)&&confirmedSectors(original),'REPROCESS_INCOMPLETE',partialSnapshotMessage);
  const analysis=await(await collection('analyses')).findOne(scope({clientId:original.clientId,activated:true,
    ...(original.analysisId?{_id:original.analysisId}:{}),'currentSimulation.id':originalId,deletionStartedAt:{$exists:false}}),
    {projection:{revision:1,leaseUntil:1,'fiscal.status':1,'fiscal.data.generationId':1,'fiscal.confirmation':1,'accounting.status':1}});
  pending(analysis&&analysis.fiscal?.status==='COMPLETE'&&analysis.accounting?.status==='COMPLETE',
    'REPROCESS_INCOMPLETE','DRE preservada. A conclusão dos setores Fiscal e Contábil desta empresa precisa estar confirmada.');
  const eligibility=lc239SnapshotEligibility(original);
  pending(eligibility!=='unknown','LC239_EVIDENCE_MISSING','DRE preservada. O histórico não comprova a base e o excedente do Lucro Presumido para a LC 239/2026.');
  if(eligibility==='unaffected')return noChange();
  pending(original.analysisRevision===analysis.revision,'LC239_EVIDENCE_MISSING','DRE preservada. Os setores mudaram desde a emissão e exigem conferência para isolar o efeito da LC 239/2026.');
  if(analysis.leaseUntil>Date.now())throw new ReprocessLeaseBusy(analysis.leaseUntil);
  let generated;
  try{
    generated=await generateAnalysis(actor,analysis._id,{expectedRevision:analysis.revision,requestId:randomUUID()},
      {summary:true,completeReplacementOf:originalId});
  }catch(error){
    if(!(error instanceof AppError))throw error;
    const held={leaseUntil:{$gt:new Date()}},options={projection:{leaseUntil:1}};
    let busy;
    if(error.code==='ANALYSIS_CONFLICT')busy=await(await collection('analyses')).findOne(scope({_id:analysis._id,
      revision:analysis.revision,'currentSimulation.id':originalId,...held}),options);
    if(error.code==='GENERATION_BUSY')busy=await(await collection('generations')).findOne(scope({_id:analysis.fiscal.data?.generationId,...held}),options);
    if(error.code==='JOB_BUSY'){
      const fiscal=analysis.fiscal.confirmation;
      if(fiscal)busy=await(await collection('lookupJobs')).findOne(scope({_id:{$in:[fiscal.purchaseJobId,fiscal.salesJobId]},...held}),options);
    }
    if(busy)throw new ReprocessLeaseBusy(busy.leaseUntil);
    throw error;
  }
  const childId=generated.simulation._id;
  return childId===originalId?noChange():
    {childId,status:'OK',code:'UPDATED',message:'DRE atualizada com os dados completos dos setores Fiscal e Contábil.'};
}

export async function reprocessSimulations(actor: LookupActor,input:unknown,mode:BatchMode='complete') {
  const batchId=batchKey(mode);
  write(actor);
  need(input == null || (typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(key=>key==='retryFailed') &&
    (!Object.hasOwn(input,'retryFailed') || (input as any).retryFailed === true)), 'O recálculo usa somente os históricos armazenados; não envie valores ou identificadores.');
  const batches = await collection('simulationReprocessBatches'), now = new Date();
  try { await batches.updateOne(scope({_id:batchId}),{$setOnInsert:{...scope(),_id:batchId,version:REPROCESS_VERSION,startedAt:now,updatedAt:now,inventoryComplete:false}}, {upsert:true}); }
  catch(error:any) { if(error.code!==11000)throw error; }
  const owner = randomUUID();
  const batch = await batches.findOneAndUpdate(scope({_id:batchId,$or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lt:now}}]}),
    {$set:{leaseOwner:owner,leaseUntil:new Date(Date.now()+DRE_LEASE_MS)}},{returnDocument:'after'});
  if(!batch)return status(1,10000,batchId);
  const items = await collection('simulationReprocessItems'), start = Date.now();
  try {
    await items.createIndex({workspaceId:1,batchId:1,status:1,originalId:1});
    // Only the workspace lease owner can claim work. Recover interrupted requests after lease expiry.
    await items.updateMany(scope({batchId,status:'PROCESSING'}),{$set:{status:'QUEUED',code:'QUEUED',message:'Retomando recálculo interrompido.',updatedAt:new Date()}});
    // Revisit only the obsolete ambiguity gate, once for this documented policy.
    // Keep batch/child IDs stable; completed, deleted and other pending items stay untouched.
    await items.updateMany(scope({batchId,status:'PENDING',code:'SERVICE_REVENUE_AMBIGUOUS',
      serviceRevenueMigrationRevision:{$ne:SERVICE_REVENUE_MIGRATION_REVISION}}),{$set:{status:'QUEUED',code:'QUEUED',
      serviceRevenueMigrationRevision:SERVICE_REVENUE_MIGRATION_REVISION,
      message:'Retomando a separação dos serviços com a regra documentada do formulário original.',updatedAt:new Date()}});
    // Old batches stopped on a changed sector revision. Recheck that pending reason once
    // through the complete-only workflow, keeping every previous completion and receipt.
    if(mode==='complete')await items.updateMany(scope({batchId,status:'PENDING',code:'ANALYSIS_RESULT_CHANGED',completeSectorsChecked:{$ne:true}}),
      {$set:{status:'QUEUED',code:'QUEUED',completeSectorsChecked:true,message:'Conferindo a DRE e os setores atuais.',updatedAt:new Date()}});
    // Earlier workers could not distinguish an occupied analysis lease from an edit.
    // Revalidate this legacy conflict once under all normal complete-replacement checks.
    if(mode==='complete')await items.updateMany(scope({batchId,status:'PENDING',code:'ANALYSIS_CONFLICT',message:ANALYSIS_CONFLICT_MESSAGE,
      completeConflictChecked:{$ne:true}}),{$set:{status:'QUEUED',code:'QUEUED',completeConflictChecked:true,
      message:'Conferindo os setores após um conflito de atualização.',updatedAt:new Date()}});
    if((input as any)?.retryFailed === true)await items.updateMany(scope({batchId,status:'FAILED',attempts:{$lt:3}}),{$set:{status:'QUEUED',code:'QUEUED',message:'Nova tentativa solicitada para falha de processamento.',updatedAt:new Date()}});
    if(!batch.inventoryComplete)await inventory(batch,mode);
    if(mode==='complete')await reviewCompletedItems(batchId);
    for(let count=0;count<3 && Date.now()-start<22000;count++) {
      const item = await items.findOneAndUpdate(scope({batchId,status:'QUEUED',$or:[{retryAt:{$exists:false}},{retryAt:{$lte:new Date()}}]}),
        {$set:{status:'PROCESSING',processingOwner:owner,updatedAt:new Date()},$unset:{retryAt:''},$inc:{attempts:1}},{sort:{originalId:1},returnDocument:'after'});
      if(!item)break;
      let outcome;
      try { outcome = mode==='complete'?await reprocessCompleteAnalysis(actor,item.originalId):await reprocessItem(actor,item.originalId); }
      catch(error:any) {
        const expected = typeof error?.status === 'number' && error.status < 500;
        outcome = {childId:null,status:expected?'PENDING':'FAILED',code:expected?error.code || 'REPROCESS_PENDING':'REPROCESS_FAILED',
          message:expected?error.message:'Não foi possível concluir este recálculo. O histórico original foi preservado.'};
        if(mode==='complete'&&error instanceof ReprocessLeaseBusy&&(item.leaseRetries??0)<2){
          outcome={...outcome,status:'QUEUED',retryAt:new Date(error.until.getTime()+100),leaseRetries:(item.leaseRetries??0)+1,
            message:'Aguardando o processamento em andamento para conferir novamente os setores desta DRE.'};
        }else if(mode==='complete'&&error.code==='ANALYSIS_CONFLICT')outcome={...outcome,completeConflictChecked:true};
      }
      await items.updateOne(scope({_id:item._id,status:'PROCESSING',processingOwner:owner}),{$set:{...outcome,...(mode==='complete'&&outcome.status==='OK'?{completeLedgerReview:COMPLETE_LEDGER_REVIEW}:{}),updatedAt:new Date()},$unset:{processingOwner:''}});
      await audit(actor._id,'simulation.reprocess.'+outcome.status.toLowerCase(),item.originalId);
    }
    await batches.updateOne(scope({_id:batchId,leaseOwner:owner}),{$set:{updatedAt:new Date()}});
  } finally { await batches.updateOne(scope({_id:batchId,leaseOwner:owner}),{$unset:{leaseOwner:'',leaseUntil:''}}); }
  return status(1,0,batchId);
}
