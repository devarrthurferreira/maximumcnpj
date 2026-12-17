import {ISSUANCE_POLICY} from './issuance-purchases.ts';
import {checkOutgoingDifalScope} from './analysis-contract.ts';
import { collection, scope, audit } from './store.ts';
import type { Doc } from './store.ts';
import {presumedTaxChange} from './simulation-model-upgrade.ts';
import { AppError, need, text, digest, escapeRegex, integer } from './security.ts';
import { write } from './lookup-db.ts';
import type { LookupActor } from './lookup-db.ts';
import { VERSION } from './domain.ts';
import {baselineMonth, calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {JAN_SEP_POLICY,assertCompleteAnalysisPeriod} from '../public/analysis-period.js';
import {readRbt12Reference, rbt12InputSource} from './simulation-extrato.ts';
import {buildSimulationRbt12Schedule} from '../public/simulator-rbt12.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import { generationSimulator,selectAnalysisSourceMonths } from './simulator-store.ts';
import { assertGenerationNotDeleted, assertLookupNotDeleted } from './generation-deletion.ts';
import { CALCULATOR_SOURCE_COMMIT, TAX_SOURCES,
  SIMULATION_VALUE_FIELDS, FINANCIAL_VALUE_FIELDS, parseDifalPolicy, upgradeDifalPolicy,parseCbsIbsPercent } from '../public/simulator-engine.js';
import type { SimulationDraft } from '../public/simulator-engine.js';
import {parseRegimeSelection,requiresSimplesReference,comparisonRegimeSelection,issuanceRegimeSelection} from '../public/regime-selection.js';
import {partialAnalysisData} from './analysis-partial.ts';
import type {MissingSector} from './analysis-partial.ts';
import {withLegacyAnalysisDeletion} from './analysis-store.ts';
import {assertAnalysisNotDeleted,simulationAnalysisDeletionStarted} from './analysis-deletion.ts';
import type {AnalysisDeletionReceipt} from './analysis-deletion.ts';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PAGE_SIZE = 20;
const VALUE_LIMIT = 1_000_000_000_000;
const GROUPS = ['salesOptantCents', 'salesNonOptantCents', 'salesCpfCents',
  'purchasesOptantCents', 'purchasesNonOptantCents'] as const;
type GroupKey = typeof GROUPS[number];
type MonthlyGroups = Record<GroupKey, number>;
type Source = Awaited<ReturnType<typeof generationSimulator>>;

function uuid(value: unknown) {
  need(typeof value === 'string' && UUID.test(value), 'Identificador inválido.');
  return value;
}

function object(value: unknown, required: readonly string[], optional: readonly string[] = []): asserts value is Record<string, any> {
  need(value && typeof value === 'object' && !Array.isArray(value), 'Informe um objeto válido.');
  need(Object.keys(value).every(key => required.includes(key) || optional.includes(key)), 'Campo não reconhecido na simulação.');
  need(required.every(key => Object.hasOwn(value, key)), 'Preencha todos os campos da simulação.');
}

function money(value: unknown) {
  need(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= VALUE_LIMIT &&
    value === Math.round(value * 100) / 100,
  'Informe valores entre zero e um trilhão, com no máximo duas casas decimais. Use 0 quando não houver valor.');
  return Math.round(value * 100) / 100;
}
function signedSalesMoney(value: unknown) {
  need(typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= VALUE_LIMIT &&
    value === Math.round(value * 100) / 100,
  'Informe os grupos de vendas entre menos um trilhão e um trilhão, com no máximo duas casas decimais.');
  return Math.round(value * 100) / 100;
}

export function validateSimulationRequest(input: unknown,internal?:{accountingOnly:true}) {
  object(input, ['simulationId', 'generationId', 'clientId', 'reportMonths', 'periodConfirmed', 'monthlyGroups', 'draft'], ['title', 'parentSimulationId', 'rbt12ExtractionId', 'rbt12Source', 'rbt12ManualConfirmed', 'monthlyInputs','periodPolicy']);
  const simulationId = uuid(input.simulationId), generationId = internal?.accountingOnly&&input.generationId===null?null:uuid(input.generationId), clientId = uuid(input.clientId);
  const parentSimulationId = input.parentSimulationId == null ? null : uuid(input.parentSimulationId);
  const rbt12ExtractionId = input.rbt12ExtractionId == null ? null : uuid(input.rbt12ExtractionId);
  need(parentSimulationId !== simulationId, 'A nova simulação precisa de um identificador próprio.');
  need(typeof input.reportMonths === 'number' && Number.isInteger(input.reportMonths) && input.reportMonths >= 1 && input.reportMonths <= 12,
    'Informe de 1 a 12 meses nos relatórios.');
  need(input.periodPolicy===undefined||input.periodPolicy===JAN_SEP_POLICY,'Política de período desconhecida.');
  need(input.periodPolicy!==JAN_SEP_POLICY||input.reportMonths<=9,'A análise deve conter de uma a nove competências disponíveis entre janeiro e setembro.');
  need(input.periodConfirmed === true, 'Confirme que os relatórios correspondem ao mesmo período.');
  const title = input.title === undefined ? null : text(input.title, 160);
  object(input.monthlyGroups, GROUPS);
  const monthlyGroups = Object.fromEntries(GROUPS.map((key, index) => [key, index < 3 ? signedSalesMoney(input.monthlyGroups[key]) : money(input.monthlyGroups[key])])) as MonthlyGroups;
  object(input.draft, ['year', 'salesAnnex', 'serviceAnnex', 'values'], ['rbt12', 'difalPolicy', 'icmsOutside','regimeSelection','cbsIbsPercent']);
  need([2027, 2028].includes(input.draft.year) && [1, 2].includes(input.draft.salesAnnex) && [3, 4, 5].includes(input.draft.serviceAnnex),
    'Ano ou anexo inválido para o modelo da calculadora.');
  object(input.draft.values, SIMULATION_VALUE_FIELDS, FINANCIAL_VALUE_FIELDS);
  if (Object.hasOwn(input.draft, 'icmsOutside')) {
    need(typeof input.draft.icmsOutside === 'boolean', 'Informe se o ICMS/ISS está dentro ou fora do DAS neste cenário.');
  }
  let difalPolicy: SimulationDraft['difalPolicy'];
  let regimeSelection: SimulationDraft['regimeSelection'];
  let cbsIbsPercent: SimulationDraft['cbsIbsPercent'];
  if(Object.hasOwn(input.draft,'cbsIbsPercent')){
    try{cbsIbsPercent=parseCbsIbsPercent(input.draft.cbsIbsPercent);}
    catch(error){throw new AppError(400,'VALIDATION',error instanceof Error?error.message:'Alíquota de CBS/IBS inválida.');}
  }
  if(Object.hasOwn(input.draft,'regimeSelection')){
    try{regimeSelection=parseRegimeSelection(input.draft.regimeSelection);}
    catch(error){throw new AppError(400,'VALIDATION',error instanceof Error?error.message:'Seleção de regimes inválida.');}
  }
  if (Object.hasOwn(input.draft, 'difalPolicy')) {
    try { difalPolicy = parseDifalPolicy(input.draft.difalPolicy); }
    catch (error) { throw new AppError(400, 'VALIDATION', error instanceof Error ? error.message : 'Opções de DIFAL inválidas.'); }
  }
  const draft: SimulationDraft = {year: input.draft.year, salesAnnex: input.draft.salesAnnex, serviceAnnex: input.draft.serviceAnnex,
    // The new optional source canonicalizes omission and null at the same key
    // position, keeping its retry hash stable without changing historical hashes.
    ...(Object.hasOwn(input.draft, 'rbt12') || input.rbt12Source==='NOT_PROVIDED' ? {rbt12:
      (input.rbt12Source==='NOT_PROVIDED' && input.draft.rbt12==null) || (input.draft.rbt12===null && !requiresSimplesReference(regimeSelection))
        ? null : money(input.draft.rbt12)} : {}),
    ...(Object.hasOwn(input.draft, 'icmsOutside') ? {icmsOutside: input.draft.icmsOutside} : {}),
    ...(cbsIbsPercent===undefined?{}:{cbsIbsPercent}),
    // Keep omission and the normalized request hash unchanged for historical retries.
    ...(difalPolicy ? {difalPolicy} : {}),
    ...(regimeSelection ? {regimeSelection} : {}),
    values: Object.fromEntries([...SIMULATION_VALUE_FIELDS,...FINANCIAL_VALUE_FIELDS.filter(key=>Object.hasOwn(input.draft.values,key))].map(key => [key, key==='salesRevenue'?signedSalesMoney(input.draft.values[key]):money(input.draft.values[key])])) as SimulationDraft['values']};
  need(!rbt12ExtractionId || draft.rbt12 != null, 'A extração de RBT12 precisa acompanhar o valor usado na simulação.');
  const rbt12Source = rbt12InputSource(input.rbt12Source, input.rbt12ManualConfirmed, rbt12ExtractionId, draft.rbt12,
    input.rbt12Source==='NOT_REQUIRED'||(!input.rbt12Source&&!rbt12ExtractionId)?draft.regimeSelection:comparisonRegimeSelection(draft.regimeSelection));
  need(Math.round(draft.values.salesRevenue * 100) === GROUPS.slice(0, 3).reduce((sum, key) => sum + Math.round(monthlyGroups[key] * 100), 0) &&
    draft.values.simplePurchases === monthlyGroups.purchasesOptantCents && draft.values.regularPurchases === monthlyGroups.purchasesNonOptantCents,
    'Os totais de vendas e compras devem corresponder aos cinco grupos preenchidos.', 400, 'SIMULATION_TOTAL');
  return {simulationId, generationId, clientId, title, reportMonths: input.reportMonths as number, periodConfirmed: true as const,
    monthlyGroups, draft, parentSimulationId, rbt12ExtractionId,
    ...(input.periodPolicy===JAN_SEP_POLICY?{periodPolicy:JAN_SEP_POLICY}:{}),
    ...(input.monthlyInputs === undefined ? {} : {monthlyInputs: input.monthlyInputs}),
    // Preserve the previous normalized OCR request and hash for retries after an upgrade.
    ...(rbt12Source === 'MANUAL' ? {rbt12Source, rbt12ManualConfirmed: true as const} : rbt12Source==='NOT_REQUIRED'||rbt12Source==='NOT_PROVIDED'?{rbt12Source}:{})};
}

async function simulations() {
  return collection('simulations');
}

function visible(record: Doc) {
  const {workspaceId: _workspace, requestHash: _hash, ...snapshot} = record;
  return snapshot;
}

function deletionAuditId(id: string) {
  return 'simulation-delete:' + digest(JSON.stringify([scope().workspaceId, id]));
}

async function deletionReceipt(id: string) {
  return (await collection('audit')).findOne(scope({_id: deletionAuditId(id), action: 'simulation.delete', target: id}));
}

export async function assertSimulationNotDeleted(id: string) {
  need(!await deletionReceipt(id), 'Esta simulação foi excluída. Use um novo identificador para salvar outra simulação.',
    409, 'SIMULATION_DELETED');
}

/** Read the frozen result: no source hydration, provider request or recalculation. */
export async function getSimulation(id: string, metadataOnly=false) {
  const c = await simulations();
  const projection=metadataOnly?{_id:1,clientId:1,generationId:1,analysisId:1,analysisRevision:1,analysisPublication:1,
    analysisEvidence:1,partialData:1,parentSimulationId:1,'reprocessing.originalId':1,createdAt:1,modelVersion:1}:undefined;
  const record = await c.findOne(scope({_id: uuid(id), deletedAt: {$exists: false}}),{projection});
  need(record && !await deletionReceipt(id), 'Simulação não encontrada.', 404, 'NOT_FOUND');
  need(!await simulationAnalysisDeletionStarted(record),'Simulação não encontrada.',404,'NOT_FOUND');
  if(record.analysisPublication==='PENDING')need(await(await collection('analyses')).findOne(scope({_id:record.analysisId,clientId:record.clientId,'currentSimulation.id':id,'currentSimulation.analysisRevision':record.analysisRevision}),{projection:{_id:1}}),
    'Esta versão ainda não foi publicada pela análise.',404,'NOT_FOUND');
  const parentDeleted = !metadataOnly && record.parentSimulationId && !await c.findOne(scope({
    _id: record.parentSimulationId, deletedAt: {$exists: false}
  }), {projection: {_id: 1}});
  const snapshot = visible(record);
  if (parentDeleted) snapshot.parentSimulationDeleted = true;
  return snapshot;
}

/** Permanently remove only this snapshot; the minimal audit receipt reserves its ID. */
export async function deleteSimulation(actor: LookupActor, id: string) {
  write(actor);
  const simulationId = uuid(id), c = await simulations();
  const managed=await c.findOne(scope({_id:simulationId,analysisId:{$exists:true}}),{projection:{_id:1}});
  need(!managed,'Para remover as versões vinculadas, use Excluir simulação na página da análise da empresa.',409,'ANALYSIS_VERSION_PROTECTED');
  return withLegacyAnalysisDeletion(simulationId,actor,()=>removeSimulationSnapshot(actor,simulationId));
}
/** Server-only cascade; callers determine membership from the persisted analysis and verified lineage. */
export async function removeAnalysisSimulationSnapshot(actor:LookupActor,simulationId:string,receipt:AnalysisDeletionReceipt){
  write(actor);
  return removeSimulationSnapshot(actor,simulationId,receipt);
}
async function removeSimulationSnapshot(actor:LookupActor,simulationId:string,analysisReceipt?:AnalysisDeletionReceipt){
  const c=await simulations();
  const ownership=analysisReceipt?{clientId:analysisReceipt.clientId}:{};
  const claimed = await c.findOneAndUpdate(scope({_id: simulationId,...ownership, deletedAt: {$exists: false}}), {
    $set: {deletedAt: analysisReceipt?.createdAt||new Date(), deletedBy: analysisReceipt?{id:analysisReceipt.actor}:{id: actor._id, name: actor.name}}
  }, {returnDocument: 'after', projection: {_id: 1, workspaceId: 1, deletedAt: 1, deletedBy: 1, reprocessing: 1}});
  const deleted = claimed || await c.findOne(scope({_id: simulationId,...ownership, deletedAt: {$exists: true}}), {
    projection: {_id: 1, workspaceId: 1, deletedAt: 1, deletedBy: 1, reprocessing: 1}
  });
  if (deleted) {
    // Save the receipt before removal, so retries can finish an interrupted deletion without retaining fiscal data.
    try {
      await (await collection('audit')).updateOne(scope({_id: deletionAuditId(simulationId)}), {$setOnInsert: {
        ...scope(), actor: deleted.deletedBy.id, action: 'simulation.delete', target: simulationId, createdAt: deleted.deletedAt,
        ...(analysisReceipt?{analysisId:analysisReceipt.target}:{})
      }}, {upsert: true});
    } catch (error:any) {
      // Concurrent retries can both reach the first upsert. Accept only the
      // receipt for this exact workspace, action and snapshot; other failures remain visible.
      if(error?.code!==11000||!await deletionReceipt(simulationId))throw error;
    }
  } else need(await deletionReceipt(simulationId), 'Simulação não encontrada.', 404, 'NOT_FOUND');
  await c.deleteOne(scope({_id: simulationId,...ownership}));
  const reprocessingItems = await collection('simulationReprocessItems');
  await reprocessingItems.deleteMany(scope({originalId: simulationId}));
  await reprocessingItems.updateMany(scope({$or:[{childId:simulationId},...(deleted?.reprocessing?.originalId ? [{originalId:deleted.reprocessing.originalId}] : [])]}),
    {$set:{childId:null,status:'PENDING',code:'REPROCESS_CHILD_DELETED',message:'A versão corrigida foi excluída e não será recriada automaticamente.',updatedAt:new Date()}});
  return {deleted: true, id: simulationId};
}

/** Append only. Repeated network requests with the same ID never create a second result. */
type ReprocessingContext = {
  version: string; originalId: string; source: Source; rbt12Extraction: any; rbt12Manual: any;
  serviceRevenueMigration?: {revision:string;policy:'ADDITIONAL_TO_REPORT';unit:'CENTS';sourceJobId:string;reportMonths:number;
    sourceServiceTotalCents:number;reportMonthlyServiceCents:number;priorMonthlyServiceCents:number;appliedMonthlyServiceCents:number;warning:string} | null;
};

export async function createSimulation(actor: LookupActor, input: unknown) {
  return createSimulationSnapshot(actor, input);
}

/** Server-only path. HTTP request validation never accepts source or migration context. */
export async function createReprocessedSimulation(actor: LookupActor, input: unknown, context: ReprocessingContext) {
  return createSimulationSnapshot(actor, input, context);
}

type AnalysisContext={analysisId:string;analysisRevision:number;source:Source;beforeInsert:()=>Promise<void>;evidence:Record<string,unknown>;missingSectors?:MissingSector[];accountingOnly?:boolean;fiscalDataUsed?:boolean;previousForPresumedBase?:Doc;refreshOf?:Doc;calculationKey?:string};
/** Server-only: the HTTP contract never accepts a source, computed result or analysis linkage. */
export async function createAnalysisSimulation(actor:LookupActor,input:unknown,context:AnalysisContext){
  return createSimulationSnapshot(actor,input,undefined,context);
}

async function createSimulationSnapshot(actor: LookupActor, input: unknown, reprocessing?: ReprocessingContext,analysis?:AnalysisContext) {
  write(actor);
  const validated = validateSimulationRequest(input,analysis?.accountingOnly?{accountingOnly:true}:undefined), {simulationId, generationId, clientId, draft: submittedDraft, reportMonths, monthlyGroups, parentSimulationId, rbt12ExtractionId} = validated;
  const requestHash = digest(JSON.stringify(validated));
  const c = await simulations();
  const keepPriorIfUnchanged=(candidate:Doc)=>{
    // Explicit refresh always computes first. Keep the published ID only when the
    // complete comparison (including the monthly figures used by the PDF) still matches.
    const prior=analysis?.refreshOf;
    if(prior){
      const amounts=(s:Doc)=>JSON.stringify([s.draft,s.monthlyInputs,s.engineInput,s.result,s.monthlyDre,
        s.projection,s.anticipationProjection,s.difalProjection,s.source.monthlyReports,s.adjustments,
        s.partialData,s.analysisPeriod,s.bestRegimeId,s.bestRegimeName,s.bestAnnualProfit,s.annualRevenue]);
      return prior.analysisId===analysis.analysisId&&prior.analysisRevision===analysis.analysisRevision&&
        prior.clientId===candidate.clientId&&prior.modelVersion===candidate.modelVersion&&amounts(prior)===amounts(candidate);
    }
    const previous=analysis?.previousForPresumedBase;
    if(!previous)return false;
    const change=presumedTaxChange(previous,candidate);
    need(change!=='unknown','DRE preservada. Não foi possível conciliar os valores do Lucro Presumido nas mesmas competências.',409,'PRESUMED_EVIDENCE_MISSING');
    return change==='unchanged';
  };
  const priorId=analysis?.refreshOf?._id??analysis?.previousForPresumedBase?._id;
  const repeated = async (record: Doc) => {
    await assertSimulationNotDeleted(simulationId);
    need(!await simulationAnalysisDeletionStarted(record),'Esta análise foi excluída. Abra uma nova análise da empresa para continuar.',409,'ANALYSIS_DELETED');
    need(!Object.hasOwn(record, 'deletedAt'), 'Esta simulação foi excluída. Use um novo identificador para salvar outra simulação.',
      409, 'SIMULATION_DELETED');
    const sameReprocessing = reprocessing && record.reprocessing?.version === reprocessing.version && record.reprocessing?.originalId === reprocessing.originalId;
    const sameAnalysis=analysis && record.analysisId===analysis.analysisId && record.analysisRevision===analysis.analysisRevision;
    need((record.createdBy.id === actor._id || sameReprocessing || sameAnalysis) && record.requestHash === requestHash,
      'Este identificador já pertence a outra simulação. Gere uma nova versão para guardar alterações.', 409, 'SIMULATION_EXISTS');
    return keepPriorIfUnchanged(record)?getSimulation(priorId!):visible(record);
  };
  await assertSimulationNotDeleted(simulationId);
  const existing = await c.findOne(scope({_id: simulationId}));
  if (existing) return repeated(existing);
  if(generationId)await assertGenerationNotDeleted(generationId);
  let parent:any=null;
  if (parentSimulationId) {
    parent = await getSimulation(parentSimulationId,true);
    need(parent.clientId === clientId && (analysis || parent.generationId === generationId),
      'A simulação original precisa pertencer à mesma empresa e geração.', 409, 'SIMULATION_PARENT');
  }
  let source = analysis?.source || reprocessing?.source || await generationSimulator(generationId!, clientId,
    validated.periodPolicy?{periodPolicy:validated.periodPolicy}:{});
  if(source.analysisPeriod&&Array.isArray(validated.monthlyInputs)&&validated.monthlyInputs.length<source.monthlyReports.length){
    try{source=selectAnalysisSourceMonths(source,validated.monthlyInputs.map((row:any)=>row?.sourceMonth));}
    catch(error){throw new AppError(400,'SIMULATION_MONTHS',error instanceof Error?error.message:'As competências selecionadas são inválidas.');}
  }
  if(validated.periodPolicy===JAN_SEP_POLICY||source.analysisPeriod){
    try{assertCompleteAnalysisPeriod(source.analysisPeriod,source.monthlyReports);}
    catch(error){throw new AppError(422,'ANALYSIS_PERIOD_INCOMPLETE',error instanceof Error?error.message:'Complete janeiro a setembro nos dois relatórios.');}
  }
  if(analysis)need(source.generationId===generationId && source.clientId===clientId,'A origem da análise não corresponde à empresa.',409,'ANALYSIS_SOURCE_CHANGED');
  if (reprocessing) need(parentSimulationId === reprocessing.originalId && source.generationId === generationId && source.clientId === clientId,
    'A origem do recálculo não corresponde ao histórico.', 409, 'REPROCESS_SOURCE');
  // Match a retry against its original request before normalizing the effective
  // policy. New snapshots always describe the directions actually calculated;
  // omitted preferences inherit this company's selection, never another company.
  const issuedSelection=reprocessing||analysis?.previousForPresumedBase?comparisonRegimeSelection:issuanceRegimeSelection;
  const draft: SimulationDraft = {...submittedDraft,
    ...(submittedDraft.regimeSelection?{regimeSelection:issuedSelection(submittedDraft.regimeSelection)}:{}),
    difalPolicy: upgradeDifalPolicy(submittedDraft.difalPolicy ?? source.difalPolicy)};
  checkOutgoingDifalScope(draft.difalPolicy,source.company.code);
  if(draft.difalPolicy?.version==='DIFAL_SCENARIOS_V2' && draft.difalPolicy.outgoingChoice==='INCLUDE')
    need(source.outgoingDifalEligible===true && source.monthlyReports?.length && source.monthlyReports.every(row=>row.outgoingDifalEligible),
      'Confira a estimativa de saída vinculada à empresa antes de gerar a DRE.',409,'DIFAL_SOURCE_MISSING');
  if (source.periodBasis === 'COLUMN_H') {
    need(source.reportMonths === reportMonths && source.period && reportMonths === source.period.months,
      'O período da simulação deve corresponder ao intervalo identificado na coluna H dos relatórios.', 409, 'SIMULATION_PERIOD');
  }
  const rbt12Source = !('rbt12Source' in validated)?'SIMPLES_SECTION_22':validated.rbt12Source==='NOT_REQUIRED'?'NOT_PROVIDED':validated.rbt12Source;
  if(rbt12Source==='NOT_PROVIDED')draft.rbt12=null;
  const rbt12Extraction = rbt12Source === 'SIMPLES_SECTION_22' ? reprocessing?.rbt12Extraction || await readRbt12Reference(rbt12ExtractionId, clientId, draft.rbt12) : null;
  const createdAt = new Date();
  const rbt12Manual = rbt12Source === 'MANUAL' ? reprocessing?.rbt12Manual || {source: 'MANUAL' as const, confirmed: true,
    rbt12Cents: Math.round(draft.rbt12! * 100), confirmedAt: createdAt,
    confirmedBy: {id: actor._id, name: actor.name}} : null;
  need(source.monthlyReports, 'Este relatório não conserva as competências da coluna H. Reimporte compras e vendas para usar valores mensais; o histórico anterior permanece disponível.',409,'SIMULATION_MONTHS');
  need(reportMonths===source.monthlyReports.length,'O período precisa corresponder às competências dos relatórios.',409,'SIMULATION_PERIOD');
  need(Array.isArray(validated.monthlyInputs), 'Atualize a página para enviar os valores de cada competência.',409,'SIMULATION_MONTHS');
  const rbt12Schedule=rbt12Manual||analysis?.accountingOnly?null:
    buildSimulationRbt12Schedule(rbt12Extraction,source.monthlyReports,source.analysisPeriod);
  const computed=(()=>{try{return calculateMonthlySimulation(draft,source.monthlyReports!,validated.monthlyInputs,source.sales.jobId,rbt12Schedule,source.analysisPeriod,source.company.code);}catch(error){throw new AppError(400,'VALIDATION',error instanceof Error?error.message:'Valores mensais inválidos.');}})();
  const {difalProjection,anticipationProjection,engineInput,result,projection,monthlyInputs}=computed;
  const partialData=partialAnalysisData(analysis?.missingSectors||parent?.partialData?.missingSectors||[],{fiscalDataUsed:analysis?analysis.fiscalDataUsed:parent?.partialData?.fiscalDataUsed===true});
  if(partialData){
    const warning={code:'analysis-partial-sectors',severity:'warning',title:partialData.fiscalDataUsed?'DRE com Fiscal pendente':'DRE sem '+(partialData.missingSectors[0]==='fiscal'?'Fiscal':'Contábil'),detail:partialData.warning};
    result.warnings.push(warning);for(const month of result.monthlyResults||[])month.result.warnings.push({...warning});
  }
  const first=baselineMonth(source.monthlyReports[0]);
  const baselineMonthlyGroups=first.groups,baselineServiceRevenue=first.values.serviceRevenue;
  const allAdjustments=computed.adjustments;
  const best = result.regimes.find((regime: any) => regime.id === result.bestRegimeId);
  const snapshot = {_id: simulationId, ...scope(), requestHash, generationId, clientId,
    title: validated.title || `${source.company.name} · ${draft.year}`, company: source.company,
    createdAt, createdBy: {id: actor._id, name: actor.name}, appVersion: VERSION,
    ...(analysis?{analysisId:analysis.analysisId,analysisRevision:analysis.analysisRevision,analysisPublication:'PENDING',analysisEvidence:analysis.evidence}:{}),
    ...(reprocessing && parent?.analysisId?{analysisId:parent.analysisId,analysisRevision:parent.analysisRevision,analysisPublication:'PUBLISHED',analysisEvidence:parent.analysisEvidence}:{}),
    ...(reprocessing ? {reprocessing: {version: reprocessing.version, originalId: reprocessing.originalId, completedAt: createdAt,
      ...(reprocessing.serviceRevenueMigration ? {serviceRevenueMigration:reprocessing.serviceRevenueMigration} : {})}} : {}),
    ...(analysis?.calculationKey?{calculationKey:analysis.calculationKey}:{}),
    ...(!reprocessing&&!analysis?.previousForPresumedBase?{issuancePolicy:ISSUANCE_POLICY}:{}),
    modelVersion: result.version, calculatorSourceCommit: CALCULATOR_SOURCE_COMMIT, taxSources: TAX_SOURCES,
    ...(source.analysisPeriod?{analysisPeriod:source.analysisPeriod}:{}),
    source:partialData?{...source,partialData}:source,...(partialData?{partialData}:{}), projection, difalProjection, anticipationProjection, monthlyInputs, reportMonths, reportPeriod: source.period || null, periodBasis: source.periodBasis, periodConfirmed: true,
    monthlyGroups, monthlyGroupsUnit: 'BRL', baselineMonthlyGroups,
    ...(baselineServiceRevenue === null ? {} : {baselineServiceRevenue}),
    manuallyAdjusted: allAdjustments.length > 0, adjustments: allAdjustments, draft, engineInput, result, parentSimulationId,
    rbt12Source, rbt12Extraction, ...(rbt12Schedule ? {rbt12Schedule} : {}), ...(rbt12Manual ? {rbt12Manual} : {}),
    monthlyDre: buildMonthlyDre(result, draft.year, rbt12Extraction || rbt12Manual, source.period || null),
    year: draft.year, annualRevenue: result.annualRevenue, bestRegimeId: result.bestRegimeId,
    bestRegimeName: best?.name || null, bestAnnualProfit: best?.annualProfit ?? null};
  const requireSources = async () => {
    await assertSimulationNotDeleted(simulationId);
    if(analysis?.analysisId || parent?.analysisId)await assertAnalysisNotDeleted(analysis?.analysisId||parent.analysisId);
    if(generationId)await assertGenerationNotDeleted(generationId);
    if (reprocessing) await Promise.all([assertLookupNotDeleted(source.purchases.jobId), assertLookupNotDeleted(source.sales.jobId)]);
    if (parentSimulationId) await getSimulation(parentSimulationId,true);
  };
  await requireSources();
  if(analysis)await analysis.beforeInsert();
  if(keepPriorIfUnchanged(snapshot)){
    // A checked prior was read by this request. Revalidate visibility without fetching the payload again.
    await getSimulation(priorId!,true);
    return analysis!.refreshOf??analysis!.previousForPresumedBase!;
  }
  try { await c.insertOne(snapshot); }
  catch (error: any) {
    if (error.code !== 11000) throw error;
    await assertSimulationNotDeleted(simulationId);
    const concurrent = await c.findOne(scope({_id: simulationId}));
    need(concurrent, 'Identificador de simulação indisponível. Gere um novo identificador.', 409, 'SIMULATION_EXISTS');
    return repeated(concurrent);
  }
  // Deletion can win while this request hydrates its sources or waits to insert.
  // Discard a late insert before returning or auditing it as a new simulation.
  try { await requireSources(); }
  catch (error: any) {
    if (['SIMULATION_DELETED', 'ANALYSIS_DELETED', 'GENERATION_DELETED', 'LOOKUP_DELETED', 'NOT_FOUND'].includes(error.code)) {
      await c.deleteOne(scope({_id: simulationId}));
    }
    throw error;
  }
  await audit(actor._id, 'simulation.create', simulationId);
  return visible(snapshot);
}

export async function simulationHistory(page: number, filters: {clientId?: string; search?: string; year?: string} = {}) {
  page = integer(page, 1, 100000);
  const query: Record<string, any> = scope({deletedAt: {$exists: false}});
  if (filters.clientId) query.clientId = uuid(filters.clientId);
  // Choose the company's current/latest version before filtering its displayed metadata.
  // Otherwise a search or year filter could make a superseded version reappear.
  const selectedFilters:Record<string,any>={};
  if (filters.year) {
    need(['2027', '2028'].includes(filters.year), 'Ano inválido para filtrar as simulações.');
    selectedFilters.year = Number(filters.year);
  }
  if (filters.search?.trim()) {
    const search = escapeRegex(text(filters.search, 100));
    selectedFilters.$or = ['title', 'company.name', 'company.code', 'createdBy.name'].map(field => ({[field]: {$regex: search, $options: 'i'}}));
  }
  const c = await simulations();
  const projection = {_id: 1, generationId: 1, clientId: 1, title: 1, company: 1, year: 1, createdAt: 1, createdBy: 1,
    annualRevenue: 1, bestRegimeId: 1, bestRegimeName: 1, bestAnnualProfit: 1, partialData:1, manuallyAdjusted: 1, reportMonths: 1, parentSimulationId: 1,
    reportPeriod: 1, periodBasis: 1, modelVersion: 1, analysisPeriod:1, analysisId:1,analysisRevision:1,'result.method': 1, 'projection.version': 1,
    'reprocessing.version': 1, 'reprocessing.originalId': 1, 'reprocessing.completedAt': 1};
  const [pageResult]=await c.aggregate([
    {$match:query},{$project:{...projection,_pending:{$eq:['$analysisPublication','PENDING']}}},
    {$sort:{clientId:1,_pending:1,createdAt:-1,_id:-1}},
    {$group:{_id:'$clientId',snapshot:{$first:'$$ROOT'}}},{$replaceRoot:{newRoot:'$snapshot'}},
    // Join once per company, even while its obsolete snapshots are awaiting cleanup.
    {$lookup:{from:'analyses',let:{client:'$clientId'},pipeline:[
      {$match:{...scope(),$expr:{$eq:['$clientId','$$client']}}},
      {$project:{_id:1,clientId:1,activated:1,currentSimulation:1,deletionStartedAt:1}},{$limit:1}
    ],as:'_historyAnalysis'}},
    {$set:{_historyAnalysis:{$arrayElemAt:['$_historyAnalysis',0]}}},
    {$match:{'_historyAnalysis.deletionStartedAt':{$exists:false}}},
    {$lookup:{from:'simulations',let:{client:'$clientId',analysis:'$_historyAnalysis._id',
      current:'$_historyAnalysis.currentSimulation.id',revision:'$_historyAnalysis.currentSimulation.analysisRevision',selected:{$cond:[
      {$and:[{$eq:['$_historyAnalysis.activated',true]},{$ne:[{$ifNull:['$_historyAnalysis.currentSimulation.id',null]},null]}]},
      '$_historyAnalysis.currentSimulation.id','$_id'
    ]}},pipeline:[
      {$match:{...scope({deletedAt:{$exists:false}}),$expr:{$and:[{$eq:['$_id','$$selected']},{$eq:['$clientId','$$client']},
        {$or:[{$ne:[{$ifNull:['$analysisPublication','']},'PENDING']},
          {$and:[{$eq:['$_id','$$current']},{$eq:['$analysisId','$$analysis']},{$eq:['$analysisRevision','$$revision']}]}]}]}}},
      {$project:projection},{$limit:1}
    ],as:'_historySelected'}},
    {$unwind:'$_historySelected'},{$replaceRoot:{newRoot:'$_historySelected'}},
    ...(Object.keys(selectedFilters).length?[{$match:selectedFilters}]:[]),
    {$facet:{items:[{$sort:{createdAt:-1,_id:-1}},{$skip:(page-1)*PAGE_SIZE},{$limit:PAGE_SIZE}],total:[{$count:'count'}]}}
  ],{maxTimeMS:20000}).toArray();
  const items:Doc[]=pageResult?.items||[],total:number=pageResult?.total?.[0]?.count||0;
  const parentIds = [...new Set(items.map(item => item.parentSimulationId).filter(Boolean))];
  const parents=parentIds.length?await c.find(scope({_id:{$in:parentIds},deletedAt:{$exists:false}}))
    .project({_id:1,clientId:1,generationId:1,analysisId:1}).maxTimeMS(20000).toArray():[];
  const parentsById = new Map(parents.map(row => [row._id, row]));
  const analysisIds=[...new Set(items.map(item=>item.analysisId).filter(id=>typeof id==='string'&&UUID.test(id)))];
  const analyses=items.length?await(await collection('analyses')).find(scope({$or:[
    {'currentSimulation.id':{$in:items.map(item=>item._id)}},...(analysisIds.length?[{_id:{$in:analysisIds}}]:[])
  ]})).project({_id:1,clientId:1,activated:1,'currentSimulation.id':1}).toArray():[];
  const analysesById=new Map(analyses.map(row=>[row._id,row]));
  const currentById=new Map(analyses.filter(row=>row.currentSimulation?.id).map(row=>[row.currentSimulation.id,row]));
  const summaries = items.map(item => {
    const {result, projection: sourceProjection, ...summary} = item;
    const calculationMethod = result?.method === 'REPORT_MONTHS_V1' ? result.method :
      ['AVERAGE_X12_V1', 'AVERAGE_X12_V2'].includes(sourceProjection?.version) ? sourceProjection.version : null;
    const parent = parentsById.get(item.parentSimulationId);
    const analysis=currentById.get(item._id);
    // A managed revision can use a new import. Its parent may be the adopted legacy snapshot.
    const canonicalParent=!!item.analysisId && analysesById.get(item.analysisId)?.clientId===item.clientId &&
      (!parent?.analysisId || parent.analysisId===item.analysisId);
    return {...summary, calculationMethod, updatedSimulationId: null,
      currentAnalysisId:analysis?._id||null,analysisProtected:!!item.analysisId || analysis?.activated===true,
      ...(item.parentSimulationId ? {parentSimulationDeleted: !parent || parent.clientId !== item.clientId ||
        (parent.generationId !== item.generationId && !canonicalParent)} : {})};
  });
  return {items: summaries, total, page, pageSize: PAGE_SIZE};
}
