import {CUSTOMER_REVENUE_LABELS} from '../public/revenue-reconciliation.js';
import {buildAnalysisPeriod,assertCompleteAnalysisPeriod} from '../public/analysis-period.js';
import {MongoNetworkError,MongoOperationTimeoutError,MongoServerError,MongoServerSelectionError} from 'mongodb';
import {isStorageQuotaError} from './mongo-connections.ts';
import {reportDifalContext} from './report-difal-policy.ts';
import {reportRevenueReconciliation, generationRevenueReconciliation} from './report-revenue.ts';
import {ANTICIPATION_VERSION,ANTICIPATION_RATE_PERCENT,calculateAnticipation,isAnticipationVersion,summarizeAnticipation,type AnticipationSummary,type AnticipationOrigin} from './icms-anticipation.ts';
import { calculateDifal, salesOperation, normalizeUf, summarizeDifal, DIFAL_VERSION, DIFAL_OPT_IN_VERSION, outgoingDifalReferenceVersion, DIFAL_RATE_PERCENT, isDifalVersion, type DifalSummary, type DifalOrigin } from './difal.ts';
import {OPERATION_CATALOG_VERSION, normalizeOperationNature, classifyOperationNature, isRental9005002} from './operation-catalog.ts';
import { PURCHASE_SELECTION_VERSION, selectPurchaseLine, summarizePurchaseSelection, type PurchaseSelectionSummary } from './purchase-selection.ts';
import { normalizeCnpj, safeCell } from './domain.ts';
import { documentKind } from './lookup-domain.ts';
import { collection, scope, audit } from './store.ts';
import {PACKED_FORMAT,packedGroups,packedOperations,readPackedRows} from './packed-lines.ts';
import {packedPage} from './packed-page.ts';
import { jobCollection } from './mongo-storage.ts';
import type { Doc } from './store.ts';
import { getJob } from './lookup-db.ts';
import type { LookupActor } from './lookup-db.ts';
import { AppError, need, integer, digest } from './security.ts';
import { PURCHASE_MODE, SALES_MODE, isFinancialMode, financialKind, financialLabel, type FinancialMode, PURCHASE_STATUSES, COMPONENT_FIELDS, MAX_LINE_CENTS, calculationVersion, purchaseFormula, exactCents, exactSignedCents, percentage, signedPercentage, reconciledPercentages, reconciledSignedPercentages, purchaseCsv, reportPeriod, sameReportPeriod, moneyText } from './purchase-domain.ts';

const FINANCIAL_FIELDS = [...COMPONENT_FIELDS, 'totalCents'] as const;
// Stored documents are already normalized. An absent identifier represents its own row, never a shared person.
function documentIdentity() {
  return {$cond: ['$valid', '$cnpj', {$cond: [{$ne: ['$document', '']},
    {$concat: ['NON_CNPJ:', '$documentKind', ':', '$document']}, {$concat: ['MISSING:', {$toString: '$index'}]}]}]};
}
function validLineCents(field: string) {
  return {$cond: [{$isNumber: '$' + field}, {$and: [{$gte: ['$' + field, 0]}, {$lte: ['$' + field, MAX_LINE_CENTS]}, {$eq: ['$' + field, {$trunc: '$' + field}]}]}, false]};
}
async function financialGroups(name: string, id: string, job: Doc) {
  const net = calculationVersion(job) === 'NET_V2';
  const numeric = {$and: (net ? FINANCIAL_FIELDS : ['totalCents']).map(validLineCents)};
  const valid = net ? {$cond: [numeric, {$eq: ['$totalCents', {$subtract: [{$add: [{$subtract: ['$grossCents', '$discountCents']}, '$freightCents']}, '$abatementCents']}]}, false]} : numeric;
  const groups = await (await jobCollection(name,job)).aggregate([
    {$match: scope({jobId: id})}, {$sort: {index: 1}},
    {$group: {_id: documentIdentity(), valid: {$first: '$valid'}, name: {$first: '$name'}, documentKind: {$first: '$documentKind'},
      lines: {$sum: 1}, invalidAmounts: {$sum: {$cond: [valid, 0, 1]}}, totalCents: {$sum: '$totalCents'}, balanceCents: {$sum: {$ifNull: ['$balanceCents', '$totalCents']}},
      ...(job.mode === SALES_MODE ? {servicesTotalCents: {$sum: {$cond: [{$eq: ['$operation', 'SERVICO']}, '$totalCents', 0]}}} : {}),
      ...(net ? Object.fromEntries(COMPONENT_FIELDS.map(field => [field, {$sum: '$' + field}])) : {})}}
  ], {allowDiskUse: true, maxTimeMS: 20000}).toArray();
  need(groups.every(group => group.invalidAmounts === 0), 'Componentes ausentes, inválidos ou divergentes de Q - Y + AA - AB. Emissão bloqueada.', 409, 'PURCHASE_TOTAL');
  return groups;
}
function componentTotals(groups: any[]) {
  return Object.fromEntries(FINANCIAL_FIELDS.map(field => [field, exactCents(groups.reduce((sum, group) => sum + exactCents(group[field]), 0))]));
}
async function financialPeriod(name: string, id: string, job: Doc, sourceRows?: Record<string,any>[]) {
  if (calculationVersion(job) !== 'NET_V2') return null;
  const rows = sourceRows ?? await (await jobCollection(name,job)).find(scope({jobId: id})).project({serviceDate: 1}).sort({index: 1}).maxTimeMS(20000).toArray();
  need(rows.length === job.expectedRows, 'Período fiscal incompleto. Reimporte o relatório.', 409, 'REPORT_PERIOD');
  return reportPeriod(rows.map(row => row.serviceDate));
}
// Prior imports recorded 9005 as unclassified. Validate the captured contract
// before applying the current rule to the original, complete sales nature.
function importedNature(row: Record<string,any>) {
  return row.natureCode==='9005' && row.issExemptRental===true && isRental9005002(row.rawNatureCode)
    ? row.rawNatureCode : row.natureCode;
}
function validateOperationSnapshot(job: Doc, rows: Record<string,any>[], allowMissingIssuer = false) {
  need(rows.length===job.expectedRows&&(allowMissingIssuer&&job.issuerUf===undefined||typeof job.issuerUf==='string'&&job.issuerUf===normalizeUf(job.issuerUf)),
    'Linhas ou UF do catálogo de operações incompletas. Emissão bloqueada.',409,'OPERATION_SNAPSHOT');
  for(const row of rows)need(row.operationVersion===job.operationVersion&&typeof row.natureCode==='string'&&
    row.natureCode===normalizeOperationNature(row.natureCode)&&typeof row.description==='string'&&typeof row.recipientUf==='string'&&
    row.recipientUf===normalizeUf(row.recipientUf)&&row.natureOperation===classifyOperationNature(job.mode===SALES_MODE ? importedNature(row) : row.natureCode)&&
    (row.documentSpecies===undefined||typeof row.documentSpecies==='string'&&row.documentSpecies.length<=80&&row.documentSpecies===row.documentSpecies.trim()),
  'Natureza ou classificação divergente do snapshot. Emissão bloqueada.',409,'OPERATION_SNAPSHOT');
}
// Pass only the fields needed by the tax calculators. A second million-row
// array of object spreads would exhaust the function before reconciliation.
function taxInput(row:Record<string,any>,derive=false){
  return {totalCents:row.totalCents,natureCode:row.natureCode,description:row.description,
    operation:derive?undefined:row.operation,document:row.document,recipientUf:row.recipientUf,documentSpecies:row.documentSpecies};
}
function* taxInputs(rows:Record<string,any>[],derive=false){
  for(const row of rows)yield taxInput(row,derive);
}
/** Recompute from source fields and compare every persisted estimate before exposing it. */
async function financialTaxes(name:string,id:string,job:Doc,deriveLegacy = false,sourceRows?:Record<string,any>[],resolvedClientCode?:unknown):Promise<{difal:DifalSummary|null;difalOrigin:DifalOrigin;anticipation:AnticipationSummary|null;anticipationOrigin:AnticipationOrigin}> {
  need(job.operationVersion===undefined||job.operationVersion===OPERATION_CATALOG_VERSION,
    'Versão do catálogo de naturezas desconhecida. Emissão bloqueada.',409,'OPERATION_VERSION');
  need(job.anticipationVersion===undefined||job.mode===PURCHASE_MODE&&isAnticipationVersion(job.anticipationVersion),
    'Versão da antecipação de ICMS desconhecida. Emissão bloqueada.',409,'ANTICIPATION_VERSION');
  const catalog=job.operationVersion===OPERATION_CATALOG_VERSION;
  const salesTax=job.mode===SALES_MODE&&job.difalVersion!==undefined;
  const purchaseTax=job.mode===PURCHASE_MODE&&job.anticipationVersion!==undefined;
  const derivePurchase=deriveLegacy&&job.mode===PURCHASE_MODE&&job.anticipationVersion!==ANTICIPATION_VERSION&&calculationVersion(job)==='NET_V2';
  const salesVersion=outgoingDifalReferenceVersion(resolvedClientCode);
  const deriveSales=deriveLegacy&&job.mode===SALES_MODE&&job.difalVersion!==salesVersion&&calculationVersion(job)==='NET_V2';
  if(salesTax)need(isDifalVersion(job.difalVersion)&&job.difalVersion!==DIFAL_OPT_IN_VERSION,'Versão do DIFAL desconhecida. Reimporte as vendas.',409,'DIFAL_VERSION');
  if(!catalog&&!salesTax&&!purchaseTax&&!derivePurchase&&!deriveSales)return {difal:null,difalOrigin:'UNAVAILABLE',anticipation:null,anticipationOrigin:'UNAVAILABLE'};
  const rows=sourceRows ?? await (await jobCollection(name,job)).find(scope({jobId:id})).project({totalCents:1,natureCode:1,rawNatureCode:1,issExemptRental:1,description:1,documentSpecies:1,operation:1,document:1,recipientUf:1,
    ...(catalog?{natureOperation:1,operationVersion:1}:{}),...(salesTax?{difal:1}:{}),...(purchaseTax?{anticipation:1}:{})}).maxTimeMS(20000).toArray();
  if(catalog)validateOperationSnapshot(job,rows,(derivePurchase||deriveSales)&&!salesTax&&!purchaseTax);
  if(salesTax||purchaseTax)need(rows.length===job.expectedRows&&typeof job.issuerUf==='string'&&job.issuerUf===normalizeUf(job.issuerUf),
    'Linhas ou UF do estabelecimento divergentes do snapshot. Emissão bloqueada.',409,salesTax?'DIFAL_SNAPSHOT':'ANTICIPATION_SNAPSHOT');
  for(const row of rows){
    if(salesTax){
      const expected=calculateDifal({...taxInput(row),issuerUf:job.issuerUf},job.difalVersion);
      need(row.operation===salesOperation(importedNature(row),row.description,true,job.difalVersion)&&typeof row.recipientUf==='string'&&row.recipientUf===normalizeUf(row.recipientUf)&&row.difal&&
        Object.entries(expected).every(([field,value])=>row.difal[field]===value),
      'DIFAL divergente dos dados da venda. Emissão bloqueada.',409,'DIFAL_SNAPSHOT');
    }
    if(purchaseTax){
      const expected=calculateAnticipation({...taxInput(row),issuerUf:job.issuerUf},job.anticipationVersion);
      need(typeof row.recipientUf==='string'&&row.recipientUf===normalizeUf(row.recipientUf)&&row.anticipation&&
        Object.entries(expected).every(([field,value])=>row.anticipation[field]===value),
      'Antecipação de ICMS divergente dos dados da compra. Emissão bloqueada.',409,'ANTICIPATION_SNAPSHOT');
    }
  }
  // V6 does not depend on eligibility fields. A V7 reference needs a retained
  // nature and buyer for each line. Missing UFs on otherwise eligible lines remain pending.
  const canDeriveSales=deriveSales&&rows.length===job.expectedRows&&
    (salesVersion!==DIFAL_OPT_IN_VERSION||rows.every(row=>typeof row.document==='string'&&/^\d{4}$/.test(row.natureCode)))&&
    (job.issuerUf===undefined||typeof job.issuerUf==='string'&&job.issuerUf===normalizeUf(job.issuerUf));
  const canDerivePurchase=derivePurchase&&rows.length===job.expectedRows&&
    (job.issuerUf===undefined||typeof job.issuerUf==='string'&&job.issuerUf===normalizeUf(job.issuerUf))&&
    rows.every(row=>typeof row.natureCode==='string'&&/^\d{4}$/.test(row.natureCode)&&
      typeof row.recipientUf==='string'&&row.recipientUf===normalizeUf(row.recipientUf));
  const historicalDifal=salesTax?summarizeDifal(taxInputs(rows),job.issuerUf,job.difalVersion):null;
  const historicalAnticipation=purchaseTax?summarizeAnticipation(taxInputs(rows),job.issuerUf,job.anticipationVersion):null;
  // A current read-only view never excuses an inconsistent historical estimate.
  if(deriveLegacy){
    if(historicalDifal)need(sameTaxSummary(historicalDifal,job.purchaseInput?.difal),
      'Resumo DIFAL divergente do snapshot. Emissão bloqueada.',409,'DIFAL_SNAPSHOT');
    if(historicalAnticipation)need(sameTaxSummary(historicalAnticipation,job.purchaseInput?.anticipation),
      'Resumo da antecipação de ICMS divergente do snapshot. Emissão bloqueada.',409,'ANTICIPATION_SNAPSHOT');
  }
  return {difal:deriveSales?(canDeriveSales?summarizeDifal(taxInputs(rows,true),job.issuerUf,salesVersion):null):historicalDifal,
    difalOrigin:deriveSales?(canDeriveSales?'DERIVED_FROM_SNAPSHOT':'UNAVAILABLE'):salesTax?'IMPORTED':'UNAVAILABLE',
    anticipation:derivePurchase?(canDerivePurchase?summarizeAnticipation(taxInputs(rows),job.issuerUf,ANTICIPATION_VERSION):null):historicalAnticipation,
    anticipationOrigin:derivePurchase?(canDerivePurchase?'DERIVED_FROM_SNAPSHOT':'UNAVAILABLE'):purchaseTax?'IMPORTED':'UNAVAILABLE'};
}
/** Derive today's estimate from already reconciled frozen rows for a new scenario. */
export async function currentSalesDifal(summary: Awaited<ReturnType<typeof reconciledPurchaseSummary>>): Promise<DifalSummary | null> {
  return summary.difal || null;
}
type DocumentEstimate = {
  jobId:string;clientId:string;generationId?:string;period:ReturnType<typeof buildAnalysisPeriod>;
  anticipation?:AnticipationSummary;difal?:DifalSummary;outgoingDifalEligible?:true;
};
type DocumentTaxKey = 'anticipation'|'difal';
const DOCUMENT_CACHE_MAX_TIME_MS=2000;
/** Cache availability is optional; authentication, integrity and code errors are not. */
function unavailableDocumentCache(error:unknown):boolean {
  // Server selection can wrap an authentication error, which must remain fatal.
  if(error instanceof MongoServerSelectionError)return error.cause===undefined||unavailableDocumentCache(error.cause);
  return isStorageQuotaError(error)||error instanceof MongoNetworkError||error instanceof MongoOperationTimeoutError||
    error instanceof MongoServerError&&(error.code===50||error.code===262);
}
function validDocumentEstimate(value:any,job:Doc,taxKey:DocumentTaxKey):value is DocumentEstimate {
  const entry=taxKey==='anticipation',version=entry?ANTICIPATION_VERSION:outgoingDifalReferenceVersion(job.clientCode),rate=entry?ANTICIPATION_RATE_PERCENT:DIFAL_RATE_PERCENT;
  if(!value||value.jobId!==job._id||value.clientId!==job.clientId||
    (value.generationId??null)!==(job.generationId??null))return false;
  const tax=value[taxKey];
  if(!tax||tax.version!==version||tax.ratePercent!==rate||tax.issuerUf!==normalizeUf(job.issuerUf)||
    !['baseCents','amountCents','eligibleLines','pendingLines'].every(key=>Number.isSafeInteger(tax[key])&&tax[key]>=0)||
    !Number.isSafeInteger(job.expectedRows)||tax.eligibleLines+tax.pendingLines>job.expectedRows||
    !Number.isSafeInteger(job.purchaseInput?.totalCents)||tax.baseCents>job.purchaseInput.totalCents||tax.amountCents>tax.baseCents||
    !tax.eligibleLines&&(tax.baseCents!==0||tax.amountCents!==0))return false;
  if((value.outgoingDifalEligible===true)!==(version===DIFAL_OPT_IN_VERSION))return false;
  if(version===DIFAL_VERSION&&['baseCents','amountCents','eligibleLines','pendingLines'].some(key=>tax[key]!==0))return false;
  try{
    assertCompleteAnalysisPeriod(value.period);
    const period=buildAnalysisPeriod(job.reportPeriod,job.reportPeriod);
    if(stableFinancialValue(value.period)!==stableFinancialValue(period))return false;
    // When the current version covers the whole file, the frozen summary gives
    // an independent exact check. Historical versions must retain their old tax.
    if(!period.excludedMonths.length&&job[entry?'anticipationVersion':'difalVersion']===version&&
      !sameTaxSummary(tax,job.purchaseInput?.[taxKey]))return false;
    if(entry||version===DIFAL_OPT_IN_VERSION){
      // The file tax rounds each line separately. Its sum can differ from the
      // unrounded aggregate by at most half a cent for each eligible line.
      const difference=BigInt(tax.amountCents)*10000n-BigInt(tax.baseCents)*(entry?732n:1000n);
      const bound=BigInt(tax.eligibleLines)*5000n;
      if(difference < -bound||difference > bound)return false;
    }
  }catch{return false;}
  return true;
}
async function cachedDocumentEstimate<T extends DocumentEstimate>(job:Doc,taxKey:DocumentTaxKey,read:()=>Promise<T>):Promise<T>{
  const id=job._id,version=taxKey==='anticipation'?ANTICIPATION_VERSION:outgoingDifalReferenceVersion(job.clientCode);
  const signature=digest(JSON.stringify(['DOCUMENT_TAX_PERIOD_V2',scope().workspaceId,job.mode,id,job.clientId,job.generationId,
    job.completedAt,job.calculationVersion,job.operationVersion,job.anticipationVersion,job.difalVersion,job.issuerUf,
    job.storageVersion,job.storageSlot,job.expectedRows,job.summary,job.reportPeriod,job.purchaseInput,version,'JAN_SEP_V1']));
  const cache=await collection('documentDifalEstimates');
  // Detect changed cached cents even when they remain inside the legitimate
  // per-line rounding range. Normalize the optional generation for BSON nulls.
  const contentHash=(value:DocumentEstimate)=>digest(stableFinancialValue([
    signature,value.jobId,value.clientId,value.generationId??null,value[taxKey],value.period
  ]));
  const validCached=(entry:Doc|null)=>validDocumentEstimate(entry?.value,job,taxKey)&&entry!.contentHash===contentHash(entry!.value);
  const visibleEstimate=async(value:T)=>{
    // Every reader checks deletion after the read/write, including warm-cache
    // readers. An earlier deletion is detected here; a later one purges the cache.
    try{await purchaseJob(id,job.mode as FinancialMode);}
    catch(error){
      if(error instanceof AppError&&error.code==='NOT_FOUND'){
        try{await cache.deleteOne(scope({_id:signature}),{maxTimeMS:DOCUMENT_CACHE_MAX_TIME_MS});}
        catch(cleanupError){if(!unavailableDocumentCache(cleanupError))throw cleanupError;}
      }
      throw error;
    }
    return value;
  };
  let cached:Doc|null=null,cacheAvailable=true;
  try{cached=await cache.findOne(scope({_id:signature}),{maxTimeMS:DOCUMENT_CACHE_MAX_TIME_MS});}
  catch(error){if(!unavailableDocumentCache(error))throw error;cacheAvailable=false;}
  if(validCached(cached))return visibleEstimate(cached!.value as T);
  const value=await read();
  if(cacheAvailable){
    try{
      // Repair only the invalid value actually read. A concurrent checked value
      // must not be deleted or overwritten, and source documents are never edited.
      if(cached)await cache.deleteOne(scope({_id:signature,value:cached.value,contentHash:cached.contentHash??null}),{maxTimeMS:DOCUMENT_CACHE_MAX_TIME_MS});
      await cache.updateOne(scope({_id:signature}),{$setOnInsert:{...scope(),value,contentHash:contentHash(value),createdAt:new Date()}},
        {upsert:true,maxTimeMS:DOCUMENT_CACHE_MAX_TIME_MS});
    }catch(error:any){
      if(error.code===11000){
        // A duplicate is safe only when its scoped, checked value is identical.
        const concurrent=await cache.findOne(scope({_id:signature}),{maxTimeMS:DOCUMENT_CACHE_MAX_TIME_MS});
        if(!validCached(concurrent)||
          !sameTaxSummary(value[taxKey]!,concurrent!.value[taxKey])||
          stableFinancialValue(value.period)!==stableFinancialValue(concurrent!.value.period))throw error;
      }else if(!unavailableDocumentCache(error))throw error;
    }
  }
  return visibleEstimate(value);
}
/** Read-only Jan–Sep estimate for the analysis document card. Whole-file snapshots stay intact. */
export async function currentSalesDocumentDifal(id: string) {
  const original=await purchaseJob(id,SALES_MODE);
  const owner=await reportDifalContext(original);
  const job={...original,clientCode:owner.clientCode} as Doc;
  need(job.status==='COMPLETED','Conclua o relatório de vendas.',409,'INCOMPLETE');
  return cachedDocumentEstimate(job,'difal',async()=>{
    const {summary:checked,rows}=await reconciledPurchaseData(id,true,SALES_MODE);
    need(checked.period&&checked.difal,'Datas ou dados de DIFAL insuficientes para janeiro a setembro.',409,'DIFAL_PERIOD');
    let period:ReturnType<typeof buildAnalysisPeriod>;
    try{period=buildAnalysisPeriod(checked.period,checked.period);}
    catch{throw new AppError(409,'DIFAL_PERIOD','Não foi possível identificar uma única janela de janeiro a setembro. Confira o ano e as datas do relatório.');}
    need(period.complete,'O arquivo não contém competências entre janeiro e setembro.',409,'DIFAL_PERIOD');
    need(rows.length===checked.totals.lines&&rows.every((row,index)=>row.index===index&&
      typeof row.serviceDate==='string'&&/^20\d{2}-(0[1-9]|1[0-2])-\d{2}$/.test(row.serviceDate)),
      'Datas ou linhas incompletas para selecionar janeiro a setembro.',409,'DIFAL_PERIOD');
    const selected=rows.filter(row=>period.includedMonths.includes(row.serviceDate.slice(0,7)));
    const version=checked.difal.version;
    need(version===outgoingDifalReferenceVersion(owner.clientCode),'O vínculo da saída mudou durante a leitura. Atualize o relatório.',409,'GENERATION_INCONSISTENT');
    return {jobId:id,clientId:checked.job.clientId as string,generationId:checked.job.generationId as string|undefined,
      ...(version===DIFAL_OPT_IN_VERSION?{outgoingDifalEligible:true as const}:{}),
      difal:summarizeDifal(selected.map(row=>({...row,totalCents:row.totalCents,operation:undefined})),checked.job.issuerUf,version),period};
  });
}
/** Read-only Jan–Sep estimate for the analysis document card. Whole-file snapshots stay intact. */
export async function currentPurchaseDocumentAnticipation(id: string) {
  const job=await purchaseJob(id,PURCHASE_MODE);
  need(job.status==='COMPLETED','Conclua o relatório de compras.',409,'INCOMPLETE');
  return cachedDocumentEstimate(job,'anticipation',async()=>{
    const {summary:checked,rows}=await reconciledPurchaseData(id,true,PURCHASE_MODE);
    need(checked.period&&checked.anticipation,'Datas ou dados de antecipação insuficientes para janeiro a setembro.',409,'ANTICIPATION_PERIOD');
    let period:ReturnType<typeof buildAnalysisPeriod>;
    try{period=buildAnalysisPeriod(checked.period,checked.period);}
    catch{throw new AppError(409,'ANTICIPATION_PERIOD','Não foi possível identificar uma única janela de janeiro a setembro. Confira o ano e as datas do relatório.');}
    need(period.complete,'O arquivo não contém competências entre janeiro e setembro.',409,'ANTICIPATION_PERIOD');
    need(rows.length===checked.totals.lines&&rows.every((row,index)=>row.index===index&&
      typeof row.serviceDate==='string'&&/^20\d{2}-(0[1-9]|1[0-2])-\d{2}$/.test(row.serviceDate)),
      'Datas ou linhas incompletas para selecionar janeiro a setembro.',409,'ANTICIPATION_PERIOD');
    const selected=rows.filter(row=>period.includedMonths.includes(row.serviceDate.slice(0,7)));
    return {jobId:id,clientId:checked.job.clientId as string,generationId:checked.job.generationId as string|undefined,
      anticipation:summarizeAnticipation(selected.map(row=>({...row,totalCents:row.totalCents})),checked.job.issuerUf),period};
  });
}
function sameTaxSummary(actual: DifalSummary|AnticipationSummary, saved: any) {
  return !!saved && Object.entries(actual).every(([field, value]) => saved[field] === value);
}
type DocumentTotals = {count: number; lines: number; totalCents: number};
function reportingGroups(groups: any[], unique: number, cents: number, nonCnpj: DocumentTotals, cpf: DocumentTotals, mode: FinancialMode) {
  const optant = groups.find(group => group.status === 'OPTANTE')!;
  const nonOptant = groups.find(group => group.status === 'NAO_OPTANTE')!;
  const unconfirmed = groups.find(group => group.status === 'NAO_CONFIRMADO')!;
  const countPercent = percentage(optant.count, unique), valuePercent = percentage(optant.totalCents, cents);
  const separateCpf = mode === SALES_MODE;
  const otherDocuments = {count: nonCnpj.count - (separateCpf ? cpf.count : 0), lines: nonCnpj.lines - (separateCpf ? cpf.lines : 0), totalCents: nonCnpj.totalCents - (separateCpf ? cpf.totalCents : 0)};
  const combined = {status: 'NAO_OPTANTE', count: nonOptant.count + unconfirmed.count + otherDocuments.count,
    lines: nonOptant.lines + unconfirmed.lines + otherDocuments.lines,
    totalCents: mode === SALES_MODE ? exactSignedCents(nonOptant.totalCents + unconfirmed.totalCents + otherDocuments.totalCents) : exactCents(nonOptant.totalCents + unconfirmed.totalCents + otherDocuments.totalCents),
    unconfirmedCount: unconfirmed.count, unconfirmedCents: unconfirmed.totalCents,
    nonCnpjCount: otherDocuments.count, nonCnpjCents: otherDocuments.totalCents};
  if (separateCpf) {
    const salesGroups = [
      {...optant, unconfirmedCount: 0, unconfirmedCents: 0, nonCnpjCount: 0, nonCnpjCents: 0}, combined,
      {status: 'CPF', count: cpf.count, lines: cpf.lines, totalCents: cpf.totalCents, unconfirmedCount: 0, unconfirmedCents: 0, nonCnpjCount: cpf.count, nonCnpjCents: cpf.totalCents}
    ];
    const counts = reconciledPercentages(salesGroups.map(group => group.count), unique);
    const values = reconciledSignedPercentages(salesGroups.map(group => group.totalCents), cents);
    return salesGroups.map((group, index) => ({...group, countPercent: counts[index], valuePercent: values[index]}));
  }
  // Complement the second rounded percentage so the two displayed groups reconcile to exactly 100%.
  return [{...optant, countPercent, valuePercent, unconfirmedCount: 0, unconfirmedCents: 0, nonCnpjCount: 0, nonCnpjCents: 0},
    {...combined, countPercent: unique ? (10000 - Math.round(countPercent * 100)) / 100 : 0,
      valuePercent: cents ? (10000 - Math.round(valuePercent * 100)) / 100 : 0}];
}
export async function purchaseJob(id: string, mode: FinancialMode = PURCHASE_MODE) {
  const job = await getJob(id);
  need(isFinancialMode(mode) && job.mode === mode, `Relatório de ${financialLabel(mode)} não encontrado.`, 404, 'NOT_FOUND');
  return job;
}
const LEGACY_FINALIZATION_VERSION = 'FINANCIAL_FINALIZE_V1';
const FINALIZATION_VERSION = 'FINANCIAL_FINALIZE_V2';
const FINALIZATION_BATCH = 500;
const FINALIZATION_ROWS_PER_REQUEST = 1000;
const FINANCIAL_COPY_FIELDS = ['_id','workspaceId','jobId','index','document','documentKind','cnpj','name','serviceDate','quantity',
  'natureCode','rawNatureCode','issExemptRental','description','documentSpecies','operation','natureOperation','operationVersion','recipientUf','difal','anticipation','totalCents','balanceCents','valid','kind',...COMPONENT_FIELDS];
const financialCopyProjection = Object.fromEntries(FINANCIAL_COPY_FIELDS.map(field=>[field,1]));
type FinalizationProgress = {version:string;phase:'COPYING'|'PREPARING'|'VERIFYING'|'COMMITTING';copiedRows:number;totalRows:number;
  preparedCnpjs:number;totalCnpjs:number;verifiedRows:number;lastCnpj:string};
function stableFinancialValue(value:any):string {
  if(value===undefined)return 'undefined';
  if(value===null||typeof value!=='object')return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(stableFinancialValue).join(',')+']';
  return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stableFinancialValue(value[key])).join(',')+'}';
}
function financialCopy(line:Doc) {return Object.fromEntries(FINANCIAL_COPY_FIELDS.filter(field=>Object.hasOwn(line,field)).map(field=>[field,line[field]]));}
async function checkCopiedFinancialRows(job:Doc,source:Doc[]) {
  const saved=await (await jobCollection('purchaseLines',job)).find(scope({jobId:job._id,index:{$gte:source[0].index,$lte:source[source.length-1].index}}))
    .project<Doc>(financialCopyProjection).sort({index:1}).maxTimeMS(20000).toArray();
  need(saved.length===source.length&&saved.every((line,index)=>stableFinancialValue(line)===stableFinancialValue(financialCopy(source[index]))),
    'A cópia financeira diverge do documento enviado. Os dados foram preservados para conferência.',409,'PURCHASE_TOTAL');
}
async function financialSourceBatch(job:Doc,offset:number) {
  // A V1 upload already copying rows must finish with its original projection.
  const projection={...financialCopyProjection};
  if(job.finalization?.version===LEGACY_FINALIZATION_VERSION){
    delete projection.rawNatureCode;
    delete projection.issExemptRental;
  }
  const source=await (await jobCollection('lookupStage',job)).find(scope({jobId:job._id,index:{$gte:offset,$lt:Math.min(job.expectedRows,offset+FINALIZATION_BATCH)}}))
    .project<Doc>(projection).sort({index:1}).maxTimeMS(20000).toArray();
  need(source.length===Math.min(FINALIZATION_BATCH,job.expectedRows-offset)&&source.every((line,index)=>line.index===offset+index),
    'Envio incompleto ou expirado. Reenvie a planilha.',409,'INCOMPLETE');
  return source;
}
async function saveFinalizationProgress(job:Doc,progress:FinalizationProgress) {
  const saved=await (await collection('lookupJobs')).updateOne(scope({_id:job._id,status:'UPLOADING',leaseOwner:job.leaseOwner}),{$set:{finalization:progress}});
  need(saved.matchedCount===1,'A finalização foi atualizada por outra requisição. Tente novamente para retomar.',409,'JOB_BUSY');
}
function finalizationProgress(job:Doc):FinalizationProgress {
  const progress=job.finalization;
  if(!progress)return {version:FINALIZATION_VERSION,phase:'COPYING',copiedRows:0,totalRows:job.expectedRows,preparedCnpjs:0,totalCnpjs:0,verifiedRows:0,lastCnpj:''};
  need([FINALIZATION_VERSION,LEGACY_FINALIZATION_VERSION].includes(progress.version)&&['COPYING','PREPARING','VERIFYING','COMMITTING'].includes(progress.phase)&&
    progress.totalRows===job.expectedRows&&Number.isInteger(progress.copiedRows)&&progress.copiedRows>=0&&progress.copiedRows<=job.expectedRows&&
    Number.isInteger(progress.verifiedRows)&&progress.verifiedRows>=0&&progress.verifiedRows<=job.expectedRows&&
    Number.isInteger(progress.preparedCnpjs)&&progress.preparedCnpjs>=0&&progress.preparedCnpjs<=job.expectedRows&&
    Number.isInteger(progress.totalCnpjs)&&progress.totalCnpjs>=0&&progress.totalCnpjs<=job.expectedRows&&
    typeof progress.lastCnpj==='string'&&(!progress.lastCnpj||normalizeCnpj(progress.lastCnpj).valid&&normalizeCnpj(progress.lastCnpj).cnpj===progress.lastCnpj)&&
    (progress.preparedCnpjs===0?progress.lastCnpj==='':progress.lastCnpj!=='')&&
    (progress.phase==='COPYING'?progress.preparedCnpjs===0&&progress.verifiedRows===0&&progress.totalCnpjs===0:progress.copiedRows===job.expectedRows)&&
    (progress.phase==='PREPARING'?progress.verifiedRows===0&&progress.totalCnpjs===0:true)&&
    (['VERIFYING','COMMITTING'].includes(progress.phase)?progress.preparedCnpjs===progress.totalCnpjs:true)&&
    (progress.phase==='COMMITTING'?progress.verifiedRows===job.expectedRows:true),
    'Progresso de finalização inconsistente. Os documentos foram preservados para conferência.',409,'RESULT_COUNT');
  return {...progress};
}
/** Each request owns a job lease and copies a bounded, retry-safe portion of the source. */
export async function finalizePurchaseUpload(actor: LookupActor, job: Doc) {
  need(isFinancialMode(job.mode), 'Tipo de relatório inválido.');
  const id=job._id,stage=await jobCollection('lookupStage',job),rows=await jobCollection('purchaseLines',job),items=await jobCollection('lookupItems',job);
  const packed=job.lineFormat===PACKED_FORMAT;
  const count=packed?job.expectedRows:await stage.countDocuments(scope({jobId:id}));
  need(count===job.expectedRows&&job.uploaded===count,'Envio incompleto ou expirado. Reenvie a planilha.',409,'INCOMPLETE');
  const progress=finalizationProgress(job),large=count>FINALIZATION_ROWS_PER_REQUEST;
  if(!packed&&job.expectedUniqueCnpjs!==undefined&&progress.phase==='COPYING'&&progress.copiedRows===0){
    // The browser's estimate can size the reservation, never determine the
    // actual lookups. Check normalized, server-validated identifiers before copying.
    const [actual]=await stage.aggregate([
      {$match:scope({jobId:id,valid:true})},{$group:{_id:'$cnpj'}},{$count:'unique'}
    ],{allowDiskUse:true,maxTimeMS:20000}).toArray();
    need((actual?.unique??0)===job.expectedUniqueCnpjs,
      'A quantidade de CNPJs distintos diverge da prévia. Confira o arquivo antes de iniciar um novo envio.',409,'STORAGE_RESERVATION_MISMATCH');
  }
  if(!packed&&progress.phase==='COPYING'){
    const limit=Math.min(count,progress.copiedRows+FINALIZATION_ROWS_PER_REQUEST);
    while(progress.copiedRows<limit){
      const source=await financialSourceBatch(job,progress.copiedRows);
      await rows.bulkWrite(source.map(line=>({updateOne:{filter:scope({_id:line._id}),update:{$setOnInsert:financialCopy(line)},upsert:true}})),{ordered:false});
      // Existing partial copies must match exactly; never overwrite them to hide a mismatch.
      await checkCopiedFinancialRows(job,source);
      progress.copiedRows+=source.length;await saveFinalizationProgress(job,progress);
    }
    if(progress.copiedRows===count){progress.phase='PREPARING';await saveFinalizationProgress(job,progress);}
    if(large)return getJob(id);
  }
  if(!packed&&progress.phase==='PREPARING'){
    do {
    // The compound source index bounds the remaining CNPJs. Only this batch is held in memory.
    const groups=await stage.aggregate([
      {$match:scope({jobId:id,valid:true,...(progress.lastCnpj?{cnpj:{$gt:progress.lastCnpj}}:{})})},
      {$sort:{cnpj:1,index:1}},{$group:{_id:'$cnpj',name:{$first:'$name'},lines:{$sum:1},totalCents:{$sum:'$totalCents'}}},
      {$sort:{_id:1}},{$limit:FINALIZATION_BATCH}
    ],{maxTimeMS:20000}).toArray();
    if(groups.length){
      await items.bulkWrite(groups.map(group=>({updateOne:{filter:scope({_id:`${id}:${group._id}`}),update:{$setOnInsert:{
        ...scope(),jobId:id,clientId:job.clientId,cnpj:group._id,submittedName:group.name,kind:financialKind(job.mode),uf:'',occurrences:group.lines,
        totalCents:exactCents(group.totalCents),state:'PENDING',attempts:0,createdAt:new Date()
      }},upsert:true}})),{ordered:false});
      const saved=await items.find(scope({jobId:id,cnpj:{$in:groups.map(group=>group._id)}})).toArray(),byCnpj=new Map(saved.map(item=>[item.cnpj,item]));
      need(saved.length===groups.length&&groups.every(group=>{const item=byCnpj.get(group._id);return item&&item.clientId===job.clientId&&item.occurrences===group.lines&&item.totalCents===group.totalCents&&item.kind===financialKind(job.mode);}),
        'As consultas preparadas divergem do documento enviado.',409,'PURCHASE_TOTAL');
      progress.preparedCnpjs+=groups.length;progress.lastCnpj=groups[groups.length-1]._id;
    }
    if(groups.length<FINALIZATION_BATCH){progress.totalCnpjs=progress.preparedCnpjs;progress.phase='VERIFYING';}
    await saveFinalizationProgress(job,progress);
    } while(!large&&progress.phase==='PREPARING');
    if(large)return getJob(id);
  }
  if(!packed&&progress.phase==='VERIFYING'){
    const limit=Math.min(count,progress.verifiedRows+FINALIZATION_ROWS_PER_REQUEST);
    while(progress.verifiedRows<limit){
      const source=await financialSourceBatch(job,progress.verifiedRows);await checkCopiedFinancialRows(job,source);
      progress.verifiedRows+=source.length;await saveFinalizationProgress(job,progress);
    }
    if(progress.verifiedRows===count){progress.phase='COMMITTING';await saveFinalizationProgress(job,progress);}
    if(large)return getJob(id);
  }
  need(packed||progress.phase==='COMMITTING','Finalização incompleta. Retome o mesmo documento.',409,'INCOMPLETE');
  // Keep the existing financial reconciliation before publishing any totals or final state.
  const frozen=packed?await readPackedRows(job):undefined;
  const groups=frozen?packedGroups(frozen,job.mode===SALES_MODE):await financialGroups('lookupStage',id,job);
  const {difal,anticipation}=await financialTaxes('lookupStage',id,job,false,frozen);
  const period=calculationVersion(job)==='NET_V2'?await financialPeriod('lookupStage',id,job,frozen):null;
  const valid=groups.filter(group=>group.valid),invalid=groups.filter(group=>!group.valid).reduce((sum,group)=>sum+group.lines,0);
  const totalCents=exactCents(groups.reduce((sum,group)=>sum+exactCents(group.totalCents),0));
  if(packed){
    need(job.uploadedPayloadBytes===job.expectedPayloadBytes&&valid.length===job.expectedUniqueCnpjs,
      'O conteúdo ou a quantidade de CNPJs diverge da prévia. Confira o arquivo.',409,'STORAGE_RESERVATION_MISMATCH');
    // One immutable copy doubles as the upload checkpoint. Retries only insert missing CNPJs.
    for(let i=0;i<valid.length;i+=FINALIZATION_BATCH){
      const batch=valid.slice(i,i+FINALIZATION_BATCH);
      await items.bulkWrite(batch.map(group=>({updateOne:{filter:scope({_id:id+':'+group._id}),update:{$setOnInsert:{
        ...scope(),jobId:id,clientId:job.clientId,cnpj:group._id,submittedName:group.name,kind:financialKind(job.mode),uf:'',
        occurrences:group.lines,totalCents:exactCents(group.totalCents),state:'PENDING',attempts:0,createdAt:new Date()
      }},upsert:true}})),{ordered:false});
      const saved=await items.find(scope({jobId:id,cnpj:{$in:batch.map(group=>group._id)}})).toArray();
      const byId=new Map(saved.map(item=>[item.cnpj,item]));
      need(saved.length===batch.length&&batch.every(group=>{
        const row=byId.get(group._id);
        return row&&row.clientId===job.clientId&&row.kind===financialKind(job.mode)&&row.state==='PENDING'&&
          row.submittedName===group.name&&row.occurrences===group.lines&&row.totalCents===group.totalCents;
      }),'As consultas preparadas divergem dos blocos financeiros.',409,'PURCHASE_TOTAL');
    }
    progress.preparedCnpjs=valid.length;
  }else need(await rows.countDocuments(scope({jobId:id}))===count,'Cópia financeira incompleta.',409,'RESULT_COUNT');
  need(await items.countDocuments(scope({jobId:id}))===valid.length&&progress.preparedCnpjs===valid.length,'Quantidade de CNPJs inconsistente.',409,'RESULT_COUNT');
  const summary={lines:count,unique:valid.length,invalid,duplicates:count-invalid-valid.length};
  const update:any={summary,...(period?{reportPeriod:period}:{}),purchaseInput:{...(difal?{difal}:{}),...(anticipation?{anticipation}:{}),totalCents,
    cnpjCents:exactCents(valid.reduce((sum,group)=>sum+group.totalCents,0)),...(job.mode===SALES_MODE?{balanceCents:exactSignedCents(groups.reduce((sum,group)=>sum+exactSignedCents(group.balanceCents),0))}:{}),
    ...(calculationVersion(job)==='NET_V2'?{components:componentTotals(groups)}:{})},status:'PROCESSING',received:0,startedAt:new Date()};
  if(!valid.length){update.status='COMPLETED';update.completedAt=new Date();}
  const committed=await (await collection('lookupJobs')).updateOne(scope({_id:id,status:'UPLOADING',leaseOwner:job.leaseOwner}),{$set:update,$unset:{finalization:''}});
  need(committed.matchedCount===1,'A finalização foi atualizada por outra requisição. Retome o mesmo documento.',409,'JOB_BUSY');
  if(!packed)await stage.deleteMany(scope({jobId:id}));
  await audit(actor._id,job.mode===SALES_MODE?'sales.validated':'purchases.validated',id);
  return getJob(id);
}

/** Internal reconciliation only. Never include rows or provider statuses in a public response. */
export async function reconciledPurchaseData(id: string, requireComplete = true, mode: FinancialMode = PURCHASE_MODE) {
  const job = await purchaseJob(id,mode),{policy:difalPolicy,clientCode:resolvedClientCode}=await reportDifalContext(job);
  if (requireComplete) need(job.status === 'COMPLETED', `Conclua a consulta para emitir o relatório de ${financialLabel(mode)}.`, 409, 'INCOMPLETE');
  need(job.summary && job.purchaseInput, 'Resumo financeiro ausente.', 409, 'INCOMPLETE');
  const version = calculationVersion(job), formula = purchaseFormula(version);
  // Taxes, dates and purchase selection validate the same immutable rows. Fetch
  // only their required fields once; names and other report display data stay out.
  const packed=job.lineFormat===PACKED_FORMAT;
  const sourceRows = packed?await readPackedRows(job):await (await jobCollection('purchaseLines',job)).find(scope({jobId:id})).project({
    index:1,serviceDate:1,totalCents:1,document:1,natureCode:1,rawNatureCode:1,issExemptRental:1,description:1,documentSpecies:1,natureOperation:1,operationVersion:1,recipientUf:1,
    documentKind:1,valid:1,cnpj:1,balanceCents:1,
    ...Object.fromEntries(COMPONENT_FIELDS.map(field=>[field,1])),
    ...(mode===SALES_MODE?{operation:1,difal:1}:{anticipation:1})
  }).sort({index:1}).maxTimeMS(20000).toArray();
  const {difal,difalOrigin,anticipation,anticipationOrigin} = await financialTaxes('purchaseLines', id, job, true,sourceRows,resolvedClientCode);
  const grouped = packed?packedGroups(sourceRows,mode===SALES_MODE):await financialGroups('purchaseLines', id, job);
  const components = version === 'NET_V2' ? componentTotals(grouped) : null;
  const period = job.reportPeriod ? await financialPeriod('purchaseLines', id, job,sourceRows) : null;
  if (job.reportPeriod) need(!!period && sameReportPeriod(period, job.reportPeriod) && period?.observedMonths === job.reportPeriod.observedMonths &&
    JSON.stringify(period?.missingMonths) === JSON.stringify(job.reportPeriod.missingMonths),
    'Período fiscal divergente do snapshot. Emissão bloqueada.', 409, 'REPORT_PERIOD');
  if (components) need(FINANCIAL_FIELDS.every(field => job.purchaseInput.components?.[field] === components[field]), 'Componentes divergentes do snapshot. Emissão bloqueada.', 409, 'PURCHASE_TOTAL');
  const items = await (await jobCollection('lookupItems',job)).aggregate([
    {$match: scope({jobId: id})},
    {$lookup: {from: 'cnpjStates', let: {state: '$stateId', identity: '$cnpj'}, pipeline: [{$match: {$expr: {$and: [{$eq: ['$_id', '$$state']}, {$eq: ['$cnpj', '$$identity']}, {$eq: ['$workspaceId', scope().workspaceId]}]}}}, {$project: {status: 1}}], as: 'sourceState'}},
    {$project: {cnpj: 1, clientId: 1, kind: 1, state: 1, stateId: 1, status: 1, occurrences: 1, totalCents: 1, sourceState: 1, source: 1}}
  ], {maxTimeMS: 20000}).toArray();
  const valid = grouped.filter(g => g.valid), nonCnpj = grouped.filter(g => !g.valid);
  const reportingValue = (group: any) => mode === SALES_MODE ? exactSignedCents(group.balanceCents ?? group.totalCents) : exactCents(group.totalCents);
  const excludedByKind = new Map<string, {documentKind: string; count: number; lines: number; totalCents: number}>();
  for (const group of nonCnpj) {
    const excluded = excludedByKind.get(group.documentKind) || {documentKind: group.documentKind, count: 0, lines: 0, totalCents: 0};
    excluded.count++; excluded.lines += group.lines; excluded.totalCents = mode === SALES_MODE ? exactSignedCents(excluded.totalCents + reportingValue(group)) : exactCents(excluded.totalCents + reportingValue(group));
    excludedByKind.set(group.documentKind, excluded);
  }
  const excluded = [...excludedByKind.values()];
  const lines = grouped.reduce((sum, g) => sum + g.lines, 0), cnpjLines = valid.reduce((sum, g) => sum + g.lines, 0);
  const rawTotalCents = exactCents(grouped.reduce((sum, g) => sum + exactCents(g.totalCents), 0));
  const rawCnpjCents = exactCents(valid.reduce((sum, g) => sum + exactCents(g.totalCents), 0));
  const cnpjCents = mode === SALES_MODE ? exactSignedCents(valid.reduce((sum, g) => sum + reportingValue(g), 0)) : rawCnpjCents;
  const nonCnpjCents = mode === SALES_MODE ? exactSignedCents(excluded.reduce((sum, g) => sum + g.totalCents, 0)) : exactCents(excluded.reduce((sum, g) => sum + g.totalCents, 0));
  const totalCents = mode === SALES_MODE ? exactSignedCents(cnpjCents + nonCnpjCents) : rawTotalCents;
  need(lines === job.expectedRows && lines === job.summary.lines && valid.length === job.summary.unique && items.length === valid.length &&
    lines - cnpjLines === job.summary.invalid && cnpjLines - valid.length === job.summary.duplicates &&
    job.purchaseInput.totalCents === rawTotalCents && job.purchaseInput.cnpjCents === rawCnpjCents &&
    // Before sales operations existed, the reconciled raw total was also the saved balance.
    (mode !== SALES_MODE || (job.purchaseInput.balanceCents === undefined ? rawTotalCents : job.purchaseInput.balanceCents) === totalCents),
    'Linhas, CNPJs ou valores divergentes do snapshot. Emissão bloqueada.', 409, 'RESULT_COUNT');
  const indexed = new Map(items.map(item => [item.cnpj, item]));
  const groups = PURCHASE_STATUSES.map(status => ({status, count: 0, lines: 0, totalCents: 0, countPercent: 0, valuePercent: 0}));
  for (const line of valid) {
    const item = indexed.get(line._id);
    need(item && item.clientId === job.clientId && item.kind === financialKind(mode) && item.state === 'DONE' && item.occurrences === line.lines && item.totalCents === line.totalCents && PURCHASE_STATUSES.includes(item.status),
      'Snapshot de CNPJ incompleto ou divergente.', 409, 'RESULT_COUNT');
    need(item.stateId ? item.sourceState.length === 1 && item.sourceState[0].status === item.status : item.status === 'NAO_CONFIRMADO',
      'Estado de origem ausente ou divergente.', 409, 'RESULT_COUNT');
    const group = groups.find(g => g.status === item.status)!;
    group.count++; group.lines += line.lines; group.totalCents = mode === SALES_MODE ? exactSignedCents(group.totalCents + reportingValue(line)) : exactCents(group.totalCents + reportingValue(line));
  }
  for (const group of groups) { group.countPercent = percentage(group.count, valid.length); group.valuePercent = mode === SALES_MODE ? signedPercentage(group.totalCents, cnpjCents) : percentage(group.totalCents, cnpjCents); }
  const uniqueDocuments = grouped.length, nonCnpjDocumentCount = nonCnpj.length;
  const sources = [...new Set(items.map(item =>
    (typeof item.source === 'string' && item.source.trim()) ||
    (typeof job.source === 'string' && job.source.trim()) || 'Minha Receita'))].sort();
  const operationTotals = mode === SALES_MODE ? packed?packedOperations(sourceRows):await (await jobCollection('purchaseLines',job)).aggregate([
    {$match: scope({jobId: id})}, {$group: {_id: {$ifNull: ['$operation', 'OUTRAS']}, lines: {$sum: 1}, totalCents: {$sum: '$totalCents'}, balanceCents: {$sum: {$ifNull: ['$balanceCents', '$totalCents']}}}}, {$sort: {_id: 1}}
  ], {maxTimeMS: 20000}).toArray() : [];
  // Use the already reconciled provider snapshots to keep services separate even
  // when one document contains both goods and services. Legacy lines without an
  // operation remain in their original group; never infer a new historical value.
  const serviceGroups = ['OPTANTE', 'NAO_OPTANTE', 'CPF'].map(status => ({status, totalCents: 0}));
  if (mode === SALES_MODE) for (const line of grouped) {
    const status = line.valid && indexed.get(line._id)?.status === 'OPTANTE' ? 'OPTANTE' :
      !line.valid && line.documentKind === 'CPF' ? 'CPF' : 'NAO_OPTANTE';
    const group = serviceGroups.find(group => group.status === status)!;
    group.totalCents = exactCents(group.totalCents + exactCents(line.servicesTotalCents));
  }
  const servicesTotalCents = exactCents(serviceGroups.reduce((sum, group) => sum + group.totalCents, 0));
  if (mode === SALES_MODE) need(servicesTotalCents === exactCents(operationTotals.find(row => row._id === 'SERVICO')?.totalCents ?? 0),
    'Receita de serviços divergente das operações do relatório. Emissão bloqueada.', 409, 'PURCHASE_TOTAL');
  // The complete import above remains the reconciliation contract for historical
  // scenarios, retries and rechecks. Only this explicit view filters purchases.
  let purchaseSelection: PurchaseSelectionSummary | undefined;
  if (mode === PURCHASE_MODE) {
    need(sourceRows.length === lines && sourceRows.every((row, index) => row.index === index) &&
      sourceRows.reduce((sum, row) => sum + row.totalCents, 0) === rawTotalCents,
      'Linhas da seleção de compras divergentes do relatório.', 409, 'PURCHASE_TOTAL');
    need(sourceRows.every(row => {
      if (typeof row.document !== 'string' || row.document !== row.document.trim().replace(/[.\/\-\s]/g, '').toUpperCase()) return false;
      const checked = normalizeCnpj(row.document);
      return row.valid === checked.valid && row.documentKind === documentKind(row.document) && row.cnpj === (checked.valid ? checked.cnpj : '');
    }), 'Identidade do documento divergente do snapshot de compras. Emissão bloqueada.', 409, 'RESULT_COUNT');
    purchaseSelection = summarizePurchaseSelection(sourceRows as Array<{totalCents:number;[key:string]:any}>,
      {origin: 'DERIVED_FROM_SNAPSHOT', includeGroups: true, calculationVersion: version,statusFor:cnpj=>indexed.get(cnpj)?.status});
  }
  const summary = {job, ...(difal?.version===DIFAL_OPT_IN_VERSION?{outgoingDifalCompanyCode:resolvedClientCode}:{}), ...(difalPolicy === undefined ? {} : {difalPolicy}), ...(mode === SALES_MODE ? {difal,difalOrigin,...(difal?.version===DIFAL_OPT_IN_VERSION?{outgoingDifalEligible:true as const}:{}),serviceGroups,servicesTotalCents} : {}), ...(mode===PURCHASE_MODE?{anticipation,anticipationOrigin,purchaseSelection}:{}), calculationVersion: version, formula, components, period, operationTotals: operationTotals.map(row => ({operation: row._id, lines: row.lines, totalCents: exactCents(row.totalCents), balanceCents: exactSignedCents(row.balanceCents)})),
    reportingGroups: reportingGroups(groups, uniqueDocuments, totalCents, {count: nonCnpjDocumentCount, lines: lines - cnpjLines, totalCents: nonCnpjCents}, excludedByKind.get('CPF') || {count: 0, lines: 0, totalCents: 0}, mode),
    totals: {lines, uniqueCnpjs: valid.length, uniqueDocuments, nonCnpjDocumentCount, cnpjLines, nonCnpjLines: lines - cnpjLines, totalCents, cnpjCents, nonCnpjCents}, groups, excluded,
    denominators: {count: 'Documentos distintos do relatório, incluindo CPF, CNO e inválidos. Cada linha sem documento conta separadamente.', value: `Soma de ${formula} de todas as linhas do relatório. Apenas optantes confirmados entram em Simples; ${mode === SALES_MODE ? 'CPF tem grupo próprio nas vendas; os demais, incluindo não confirmados e outros documentos, integram Não optantes.' : 'todo o restante integra Não optantes no agrupamento gerencial.'}`},
    sources, source: `${sources.join(', ') || 'Nenhuma consulta CNPJ neste relatório'} — enquadramento observado na consulta; não comprova o regime na data da ${mode === SALES_MODE ? 'venda' : 'compra'}.`};
  return {summary,rows:sourceRows,statuses:new Map<string,unknown>(items.map(item=>[item.cnpj,item.status]))};
}
/** Reconcile against immutable stored lines and scoped provider snapshots before any report/download. */
export async function reconciledPurchaseSummary(id: string, requireComplete = true, mode: FinancialMode = PURCHASE_MODE) {
  return (await reconciledPurchaseData(id,requireComplete,mode)).summary;
}
const readRevenueData = (id:string, mode:FinancialMode) => reconciledPurchaseData(id, true, mode);

/** Public report view. The immutable file totals and the paired revenue closing remain separate. */
export async function purchaseSummary(id:string, requireComplete = true, mode:FinancialMode = PURCHASE_MODE) {
  const data = await reconciledPurchaseData(id, requireComplete, mode);
  return {...data.summary, revenueReconciliation:await reportRevenueReconciliation(data, readRevenueData)};
}
export async function generationRevenue(id:string, clientId:string) {
  return generationRevenueReconciliation(id, clientId, readRevenueData);
}
export async function revenueExport(id:string, mode:FinancialMode = PURCHASE_MODE) {
  const summary = await purchaseSummary(id, true, mode), closing = summary.revenueReconciliation;
  const rows:string[] = [], textCell = (value:unknown) => '"' + safeCell(value).replace(/"/g, '""') + '"';
  const textRow = (values:unknown[]) => rows.push(values.map(textCell).join(';'));
  // Only reconciled, integer monetary values bypass text escaping. Metadata always remains a text cell.
  const moneyRow = (label:string, cents:number[]) => rows.push([textCell(label), ...cents.map(moneyText)].join(';'));
  textRow([mode === SALES_MODE ? 'Fechamento das saídas' : 'Fechamento da receita', closing.version]);textRow(['Empresa', summary.job.clientName || summary.job.clientCode || summary.job.clientId]);
  textRow(['Geração', closing.generationId || '']);textRow(['Empresa ID', closing.clientId || '']);
  textRow(['Relatório de vendas', closing.salesJobId || '']);textRow(['Relatório de compras', closing.purchaseJobId || '']);
  textRow(['Situação', closing.status]);textRow(['Observação', closing.reason || 'Receita de origem conciliada; devoluções abatidas uma única vez.']);
  if (closing.available) {
    textRow(['Período', `${closing.period!.startMonth} a ${closing.period!.endMonth}`]);textRow([]);
    if (mode === SALES_MODE && closing.customers) {
      const summary = closing.customers;
      textRow(['Para quem sua empresa vende?']);
      const kpis = closing.revenueKpis;
      if (kpis) {
        textRow([kpis.basis === 'PUBLISHED_DRE' ? 'Indicadores da receita bruta da DRE publicada' : 'Indicadores da receita dos documentos',
          kpis.monthly[0].sourceMonth + ' a ' + kpis.monthly[kpis.monthly.length-1].sourceMonth]);
        textRow(['Grupo','Novo total de vendas e serviços','(-) Devoluções','Ajustes da DRE','Receita considerada','Participação (%)']);
        for (const group of kpis.groups) {
          const label = group.key === 'UNIDENTIFIED' ? 'Tomadores sem identificação' : CUSTOMER_REVENUE_LABELS[group.key];
          rows.push([textCell(label), ...[group.newTotalCents,-group.returnsCents,group.adjustmentCents,group.totalCents].map(moneyText),
            group.percent === null ? '' : group.percent.toFixed(2).replace('.',',')].join(';'));
        }
        moneyRow('Total dos indicadores de receita',[kpis.newTotalCents,-kpis.returnsCents,kpis.adjustmentCents,kpis.totalCents]);
        if (kpis.declaredServiceRecipient === 'CPF' && !closing.publishedServiceRevenue) textRow(['Classificação dos serviços sem identificação individual','Pessoas físicas (CPF) por confirmação para esta empresa']);
        textRow(['Competência','Novo total de vendas e serviços','(-) Devoluções','Ajustes da DRE','Receita considerada']);
        for (const month of kpis.monthly) moneyRow(month.sourceMonth,[month.newTotalCents,-month.returnsCents,month.adjustmentCents,month.totalCents]);
        textRow([]);
      }
      const statement = closing.publishedServiceRevenue;
      if (statement) {
        moneyRow('Receita de serviços da DRE publicada', [statement.totalCents]);
        textRow(['Identificação dos tomadores', statement.recipientGroup === 'CPF'
          ? 'Pessoas físicas (CPF) · 100,00% · classificação confirmada para esta empresa' : '100,00% sem identificação na origem']);
        textRow(['DRE publicada', statement.simulationId]);
        textRow(['Competência', 'Receita de serviços da DRE (R$)']);
        for (const month of statement.monthly) moneyRow(month.sourceMonth, [month.totalCents]);
        moneyRow('Total da receita de serviços do período', [statement.totalCents]);
        textRow([]);textRow(['Documentos do arquivo de saídas']);
        if (statement.onlyNature8000) textRow(['Natureza 8000', 'Todas as linhas do arquivo de saídas são compras de serviços.']);
      }
      textRow(['Arquivo completo de saídas', closing.period!.startMonth + ' a ' + closing.period!.endMonth]);
      textRow(['Grupo do documento', 'Novo total das saídas (R$)', '(-) Devoluções de venda (R$)', 'Saldo após devoluções (R$)', 'Participação (%)']);
      const customerRow = (label:string, row:{newTotalCents:number;returnsCents:number;totalCents:number}, percent:number|null) => {
        const values = [row.newTotalCents, -row.returnsCents, row.totalCents].map(moneyText);
        rows.push([textCell(label), ...values, percent === null ? '' : percent.toFixed(2).replace('.', ',')].join(';'));
      };
      for (const group of summary.groups) customerRow(CUSTOMER_REVENUE_LABELS[group.key], group, group.percent);
      customerRow('Total das saídas após devoluções', summary, summary.totalCents > 0 ? 100 : null);
      textRow([]);textRow(['Competência','Novo total das saídas (R$)','(-) Devoluções de venda (R$)','Saldo após devoluções (R$)',
        ...summary.groups.map(group => CUSTOMER_REVENUE_LABELS[group.key] + ' — saldo (R$)')]);
      for (const month of summary.monthly) moneyRow(month.sourceMonth, [month.newTotalCents, -month.returnsCents, month.totalCents,
        ...month.groups.map(group => group.totalCents)]);
      if (closing.grossRevenueCents === 0 && summary.newTotalCents > 0)
        textRow(['Naturezas do arquivo', 'Nenhum valor foi classificado como venda ou serviço de venda. Confira a origem antes de usar o saldo como receita.']);
      textRow([]);textRow(['Conferência fiscal por natureza']);
    }
    textRow(['Composição', 'Valor (R$)']);
    moneyRow('Vendas de mercadorias', [closing.grossSalesCents!]);moneyRow('Serviços de venda', [closing.serviceSalesCents!]);
    moneyRow('Receita bruta (vendas + serviços)', [closing.grossRevenueCents!]);
    moneyRow('(-) Devoluções de venda no relatório de compras', [-closing.salesReturnsCents!]);
    moneyRow('Receita após devoluções', [closing.revenueAfterReturnsCents!]);textRow([]);
    textRow(['Competência', 'Vendas de mercadorias (R$)', 'Serviços de venda (R$)', 'Receita bruta (R$)', 'Devoluções de venda — dedução (R$)', 'Receita após devoluções (R$)']);
    for (const month of closing.monthly) moneyRow(month.sourceMonth, [month.grossSalesCents, month.serviceSalesCents,
      month.grossRevenueCents, -month.salesReturnsCents, month.revenueAfterReturnsCents]);
    textRow([]);textRow(['Base', 'Operações VENDA, serviços 9000 e locação 9005002, menos DEVOLUCAO_VENDA do relatório de compras, pela competência da coluna H.']);
    textRow(['Conferência', 'Valores calculados por Q - Y + AA - AB. Outras operações e devoluções de compra não integram esta receita. Os totais dos arquivos originais são preservados.']);
  }
  return {fileName:`fechamento-receita-${summary.job.clientCode || 'empresa'}-${id}.csv`, content:'\uFEFF' + rows.join('\r\n'), mimeType:'text/csv;charset=utf-8'};
}
export function purchaseFilter(value: string, mode: FinancialMode = PURCHASE_MODE) {
  need(['ALL', ...PURCHASE_STATUSES, 'NON_CNPJ', ...(mode === SALES_MODE ? ['CPF'] : [])].includes(value), 'Grupo financeiro inválido.'); return value;
}
export async function purchaseHistory(clientId: string, page: number, mode: FinancialMode = PURCHASE_MODE) {
  need(isFinancialMode(mode), 'Tipo de relatório inválido.');
  const query = scope({mode, ...(clientId ? {clientId} : {})});
  const jobs = await collection('lookupJobs');
  return {items: await jobs.find(query).sort({createdAt: -1, _id: 1}).skip((page - 1) * 30).limit(30).toArray(), total: await jobs.countDocuments(query), page};
}
type FinancialTaxView = {job?:Doc;anticipation?:AnticipationSummary|null;anticipationOrigin?:AnticipationOrigin;difal?:DifalSummary|null;difalOrigin?:DifalOrigin;purchaseSelection?:PurchaseSelectionSummary};
async function financialPage(id: string, status: string, page: number, pageSize: number, grouped = false, mode: FinancialMode = PURCHASE_MODE, view:FinancialTaxView = {}) {
  const lines=await jobCollection('purchaseLines',view.job||id);
  const tax=mode===SALES_MODE?'difal':'anticipation', taxOrigin=(mode===SALES_MODE?view.difalOrigin:view.anticipationOrigin)||'UNAVAILABLE';
  const taxSummary=mode===SALES_MODE?view.difal:view.anticipation;
  const match: any = scope({jobId: id});
  if (status === 'NON_CNPJ') match.valid = false;
  else if (status === 'CPF') { match.valid = false; match.documentKind = 'CPF'; }
  else if (status === 'OPTANTE' || status === 'NAO_CONFIRMADO') match.valid = true;
  const stages: any[] = [{$match: match}];
  if (grouped) stages.push({$sort: {index: 1}}, {$group: {
    _id: documentIdentity(), index: {$first: '$index'}, document: {$first: '$document'}, documentKind: {$first: '$documentKind'},
    cnpj: {$first: '$cnpj'}, name: {$first: '$name'}, valid: {$first: '$valid'}, kind: {$first: '$kind'},
    operations: {$addToSet: {$ifNull: ['$operation', 'OUTRAS']}},
    occurrences: {$sum: 1}, totalCents: {$sum: '$totalCents'}, balanceCents: {$sum: {$ifNull: ['$balanceCents', '$totalCents']}},
    ...Object.fromEntries((mode===SALES_MODE?['difal']:['anticipation']).flatMap(tax=>[
      [tax+'Count',{$sum:{$cond:[{$ne:[{$type:'$'+tax},'missing']},1,0]}}],
      [tax+'BaseCents',{$sum:'$'+tax+'.baseCents'}],[tax+'AmountCents',{$sum:'$'+tax+'.amountCents'}],
      [tax+'EligibleLines',{$sum:{$cond:['$'+tax+'.eligible',1,0]}}],
      [tax+'PendingLines',{$sum:{$cond:[{$in:['$'+tax+'.reason',['MISSING_ISSUER_UF','MISSING_RECIPIENT_UF']]},1,0]}}]
    ]))
  }}, {$set: {operation: {$cond: [{$eq: [{$size: '$operations'}, 1]}, {$arrayElemAt: ['$operations', 0]}, 'MISTAS']}}});
  stages.push({$lookup: {from: 'lookupItems', let: {identity: '$cnpj'}, pipeline: [
    {$match: {...scope({jobId: id}), $expr: {$eq: ['$cnpj', '$$identity']}}},
    {$project: {status: 1, checkedAt: 1, stateId: 1, reason: 1, source: 1}}
  ], as: 'lookup'}}, {$set: {
    status: {$cond: ['$valid', {$arrayElemAt: ['$lookup.status', 0]}, 'NON_CNPJ']},
    checkedAt: {$arrayElemAt: ['$lookup.checkedAt', 0]}, stateId: {$arrayElemAt: ['$lookup.stateId', 0]},
    reason: {$cond: ['$valid', {$arrayElemAt: ['$lookup.reason', 0]}, '$documentKind']},
    source: {$cond: ['$valid', {$arrayElemAt: ['$lookup.source', 0]}, 'Não consultado']}, submittedName: '$name'
  }}, {$set: {reportingStatus: {$cond: [{$and: [mode === SALES_MODE, {$eq: ['$documentKind', 'CPF']}]}, 'CPF', {$cond: [{$and: ['$valid', {$eq: ['$documentKind', 'CNPJ']}, {$eq: ['$status', 'OPTANTE']}]}, 'OPTANTE', 'NAO_OPTANTE']}]}}});
  if (status === 'OPTANTE' || status === 'NAO_OPTANTE' || status === 'CPF') stages.push({$match: {reportingStatus: status}});
  else if (status === 'NAO_CONFIRMADO') stages.push({$match: {status}});
  const pageStages: any[] = [{$sort: grouped ? {document: 1, index: 1} : {index: 1}}, {$skip: (page - 1) * pageSize}, {$limit: pageSize}];
  if (grouped) pageStages.push({$lookup: {from: 'cnpjStates', let: {state: '$stateId', identity: '$cnpj'}, pipeline: [
    {$match: {$expr: {$and: [{$eq: ['$_id', '$$state']}, {$eq: ['$cnpj', '$$identity']}, {$eq: ['$workspaceId', scope().workspaceId]}]}}}
  ], as: 'details'}}, {$set: {details: {$arrayElemAt: ['$details', 0]}}});
  pageStages.push({$project: {workspaceId: 0, lookup: 0}});
  const [result] = await lines.aggregate([
    ...stages, {$facet: {items: pageStages, count: [{$count: 'total'}]}}
  ], {allowDiskUse: true, maxTimeMS: 20000}).toArray();
  const items=result?.items||[], derivedGroups=new Map<string,Record<string,any>[]>();
  if(grouped&&(taxOrigin==='DERIVED_FROM_SNAPSHOT'||mode===PURCHASE_MODE&&view.purchaseSelection?.available)&&items.length){
    // Read only the documents in this page. Sum the rounded estimate of each frozen
    // line, never an estimate recalculated from a document's combined amount.
    const sourceRows=await lines.aggregate([
      {$match:{...scope({jobId:id}),$expr:{$in:[documentIdentity(),items.map((row:any)=>row._id)]}}},
      {$project:{identity:documentIdentity(),document:1,totalCents:1,natureCode:1,recipientUf:1,description:1,documentSpecies:1}}
    ],{maxTimeMS:20000}).toArray();
    for(const row of sourceRows){
      const group=derivedGroups.get(row.identity)||[];group.push(row);derivedGroups.set(row.identity,group);
    }
  }
  return {items: items.map((row: any) => {
    if(grouped){
      row[tax]=row[tax+'Count']===row.occurrences?{baseCents:exactCents(row[tax+'BaseCents']),amountCents:exactCents(row[tax+'AmountCents']),eligibleLines:row[tax+'EligibleLines'],pendingLines:row[tax+'PendingLines']}:null;
      for(const field of ['Count','BaseCents','AmountCents','EligibleLines','PendingLines'])delete row[tax+field];
    }
    row[tax+'Origin']=taxOrigin;
    if(taxOrigin==='DERIVED_FROM_SNAPSHOT'&&taxSummary){
      if(grouped){
        const sourceRows=derivedGroups.get(row._id)||[];
        need(sourceRows.length===row.occurrences&&sourceRows.reduce((sum,source)=>sum+source.totalCents,0)===row.totalCents,
          'Linhas do imposto divergentes do relatório.',409,mode===SALES_MODE?'DIFAL_SNAPSHOT':'ANTICIPATION_SNAPSHOT');
        const inputs=sourceRows.map(source=>({...source,totalCents:source.totalCents}));
        const {baseCents,amountCents,eligibleLines,pendingLines}=mode===SALES_MODE?
          summarizeDifal(inputs,taxSummary.issuerUf,view.difal!.version):summarizeAnticipation(inputs,taxSummary.issuerUf);
        row[tax]={baseCents,amountCents,eligibleLines,pendingLines};
      }else row[tax]=mode===SALES_MODE?
        calculateDifal({...row,operation:undefined,issuerUf:taxSummary.issuerUf},view.difal!.version):calculateAnticipation({...row,issuerUf:taxSummary.issuerUf});
    }else if(taxOrigin!=='IMPORTED')row[tax]=null;
    if (mode === PURCHASE_MODE) {
      const selection = view.purchaseSelection;
      let selected = selectPurchaseLine(row, !!selection?.available);
      if (grouped && selection?.available) {
        const sourceRows = derivedGroups.get(row._id) || [];
        need(sourceRows.length === row.occurrences && sourceRows.reduce((sum, source) => sum + source.totalCents, 0) === row.totalCents,
          'Linhas da seleção de compras divergentes do relatório.', 409, 'PURCHASE_TOTAL');
        const parts = sourceRows.map(source => selectPurchaseLine({...source, totalCents: source.totalCents}));
        const selectedLines = parts.reduce((sum, part) => sum + part.selectedLines!, 0);
        const operations = [...new Set(parts.map(part => part.operation))];
        selected = {available: true, eligible: selectedLines > 0, consideredCents: exactCents(parts.reduce((sum, part) => sum + part.consideredCents!, 0)),
          selectedLines, reason: operations.length === 1 ? operations[0] : 'MIXED_OPERATIONS', operation: operations.length === 1 ? operations[0] : 'MISTAS'};
      }
      row.purchaseSelection = {version: PURCHASE_SELECTION_VERSION, origin: selection?.origin || 'UNAVAILABLE', ...selected};
      row.consideredCents = selected.consideredCents;
      row.selectedLines = selected.selectedLines;
    }
    return {...(grouped ? row : {...row, occurrences: 1}), reportingCents: mode === SALES_MODE ? exactSignedCents(row.balanceCents ?? row.totalCents) : exactCents(row.totalCents)};
  }), total: result?.count?.[0]?.total || 0, page, pageSize};
}
export async function purchaseRows(id: string, status: string, page: number, lines = false, mode: FinancialMode = PURCHASE_MODE) {
  const {summary,rows}=await reconciledPurchaseData(id, true, mode); purchaseFilter(status, mode);
  const result=summary.job.lineFormat===PACKED_FORMAT?await packedPage(summary.job,rows,status,page,100,!lines,summary):
    await financialPage(id,status,page,100,!lines,mode,summary);
  return {...result,
    ...(summary.difalPolicy === undefined ? {} : {difalPolicy:summary.difalPolicy})};
}
export async function purchaseExport(id: string, status: string, part: number, mode: FinancialMode = PURCHASE_MODE) {
  const {summary,rows}=await reconciledPurchaseData(id, true, mode); purchaseFilter(status, mode);
  const result = summary.job.lineFormat===PACKED_FORMAT?await packedPage(summary.job,rows,status,part,2000,false,summary):
    await financialPage(id, status, part, 2000, false, mode,summary), parts = Math.max(1, Math.ceil(result.total / 2000));
  integer(part, 1, parts);
  const content = purchaseCsv(summary.job, result.items,summary);
  need(Buffer.byteLength(content, 'utf8') <= 4_000_000, 'Arquivo acima do limite. Escolha um grupo menor.', 413, 'REPORT_TOO_LARGE');
  return {fileName: `${financialLabel(mode)}-${summary.job.clientCode || 'empresa'}-${id}-${status}-parte-${part}-de-${parts}.csv`, content, mimeType: 'text/csv;charset=utf-8', total: result.total, parts, part};
}
