import {collection, scope, type Doc} from './store.ts';
import type {reconciledPurchaseData} from './purchase-store.ts';
import {need} from './security.ts';
import {assertGenerationNotDeleted} from './generation-deletion.ts';
import {PURCHASE_MODE, SALES_MODE, reportPeriod, exactCents, exactSignedCents, financialReportingStatus, reconciledSignedPercentages, type FinancialMode} from './purchase-domain.ts';
import {salesRevenueKpis, applyServiceRecipientDeclaration} from './sales-revenue-kpis.ts';
import {sameReportCompetences} from './report-competence.ts';
import {classifyOperationNature, classifySalesNature, normalizeOperationNature} from './operation-catalog.ts';
import {reconcileRevenueMonths, unavailableRevenueReconciliation, type RevenueMetadata, type RevenueReconciliation, CUSTOMER_REVENUE_LABELS, type SalesAudiencePeriod} from '../public/revenue-reconciliation.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const slots = {PURCHASES_V1: ['purchaseJobId', 'purchaseJobIds'], SALES_V1: ['salesJobId', 'salesJobIds']} as const;
type ReportData = Awaited<ReturnType<typeof reconciledPurchaseData>>;
export type RevenueSummaryReader = (id:string, mode:FinancialMode) => Promise<ReportData>;

function checkedCompany(generation:Doc, clientId:string) {
  need(generation.workspaceId === scope().workspaceId && !generation.deletionStartedAt && Array.isArray(generation.companies),
    'A geração deste fechamento está indisponível.', 409, 'GENERATION_INCONSISTENT');
  const companies = generation.companies.filter((company:any) => company?.clientId === clientId);
  need(companies.length === 1, 'A empresa não pertence de forma única à geração.', 409, 'GENERATION_INCONSISTENT');
  return companies[0];
}
function checkedOwner(generation:Doc, company:Doc, jobId:string, mode:FinancialMode) {
  const owners = generation.companies.flatMap((candidate:any) => Object.values(slots).flatMap(([, history]) =>
    Array.isArray(candidate?.[history]) ? candidate[history].filter((id:unknown) => id === jobId).map(() => ({candidate, history})) : []));
  need(UUID.test(jobId) && owners.length === 1 && owners[0].candidate === company && owners[0].history === slots[mode][1],
    'Os relatórios do fechamento não pertencem ao histórico da empresa.', 409, 'GENERATION_INCONSISTENT');
}
async function readGeneration(id:string) {
  need(UUID.test(id), 'Vínculo do fechamento com a geração inconsistente.', 409, 'GENERATION_INCONSISTENT');
  await assertGenerationNotDeleted(id);
  const generation = await (await collection('generations')).findOne(scope({_id:id}));
  need(generation, 'A geração deste fechamento está indisponível.', 409, 'GENERATION_INCONSISTENT');
  return generation;
}

/** This view only accepts the exact current pair; a recheck never borrows a newer purchases report. */
export async function reportRevenueReconciliation(data:ReportData, read:RevenueSummaryReader):Promise<RevenueReconciliation> {
  const job = data.summary.job;
  need(job.workspaceId === scope().workspaceId && Object.hasOwn(slots, job.mode),
    'Relatório fora do workspace ou tipo financeiro.', 409, 'GENERATION_INCONSISTENT');
  if (!Object.hasOwn(job, 'generationId')) return unavailableRevenueReconciliation(
    'Este relatório não conserva um par de compras e vendas vinculado à mesma geração.', {clientId:job.clientId});
  const generation = await readGeneration(job.generationId), company = checkedCompany(generation, job.clientId);
  checkedOwner(generation, company, job._id, job.mode);
  const ids = {generationId:generation._id, clientId:job.clientId,
    purchaseJobId:company.purchaseJobId, salesJobId:company.salesJobId};
  if (company[slots[job.mode as FinancialMode][0]] !== job._id) return unavailableRevenueReconciliation(
    'Este relatório pertence a uma versão anterior; o par original completo não está registrado para este fechamento.',
    {generationId:generation._id, clientId:job.clientId});
  return companyRevenue(generation, company, read, data, ids);
}

/** Kept separate from generation hydration/history: read only when a company closing is requested. */
export async function generationRevenueReconciliation(id:string, clientId:string, read:RevenueSummaryReader):Promise<RevenueReconciliation> {
  need(UUID.test(clientId), 'Selecione a empresa para conferir a receita.');
  const generation = await readGeneration(id), company = checkedCompany(generation, clientId);
  return companyRevenue(generation, company, read);
}

async function companyRevenue(generation:Doc, company:Doc, read:RevenueSummaryReader, existing?:ReportData, metadata?:RevenueMetadata):Promise<RevenueReconciliation> {
  const ids = metadata || {generationId:generation._id, clientId:company.clientId,
    purchaseJobId:company.purchaseJobId, salesJobId:company.salesJobId};
  const required = generation.requiredReports || ['PURCHASES'];
  need(Array.isArray(required) && required.length >= 1 && required.length <= 2 && new Set(required).size === required.length &&
    required.every((type:unknown) => type === 'PURCHASES' || type === 'SALES'), 'Tipos da geração inconsistentes.', 409, 'GENERATION_INCONSISTENT');
  if (!required.includes('PURCHASES') || !required.includes('SALES')) return unavailableRevenueReconciliation(
    'O fechamento exige compras e vendas selecionadas na mesma geração.', ids);
  if (!company.purchaseJobId || !company.salesJobId) return unavailableRevenueReconciliation(
    'Adicione e conclua os relatórios de compras e vendas desta empresa para conferir as devoluções.', ids, 'PENDING');
  for (const mode of [PURCHASE_MODE, SALES_MODE] as const) checkedOwner(generation, company, company[slots[mode][0]], mode);
  const jobs = await (await collection('lookupJobs')).find(scope({_id:{$in:[company.purchaseJobId, company.salesJobId]}})).limit(3).toArray();
  need(jobs.length === 2, 'Um relatório vinculado ao fechamento está indisponível.', 409, 'GENERATION_INCONSISTENT');
  for (const mode of [PURCHASE_MODE, SALES_MODE] as const) {
    const job = jobs.find(value => value._id === company[slots[mode][0]]);
    need(job && job.workspaceId === scope().workspaceId && job.clientId === company.clientId && job.generationId === generation._id && job.mode === mode,
      'Os relatórios do fechamento não correspondem à empresa, geração ou tipo.', 409, 'GENERATION_INCONSISTENT');
  }
  if (jobs.some(job => job.status !== 'COMPLETED')) return unavailableRevenueReconciliation(
    'Conclua os dois relatórios para conferir a receita bruta e as devoluções do período.', ids, 'PENDING');
  const [purchases, sales] = await Promise.all(([PURCHASE_MODE, SALES_MODE] as const).map(mode => {
    const id = company[slots[mode][0]];
    return existing?.summary.job._id === id ? Promise.resolve(existing!) : read(id, mode);
  }));
  return revenueFromPair(purchases, sales, ids);
}

function audienceGroups() {
  return new Map(Object.keys(CUSTOMER_REVENUE_LABELS).map(key => [key, {key, newTotalCents:0, returnsCents:0}]));
}

function closeAudience(buckets:ReturnType<typeof audienceGroups>):SalesAudiencePeriod {
  const amounts = Array.from(buckets.values());
  const newTotalCents = amounts.reduce((sum, row) => exactCents(sum + row.newTotalCents), 0);
  const returnsCents = amounts.reduce((sum, row) => exactCents(sum + row.returnsCents), 0);
  const totalCents = exactSignedCents(newTotalCents - returnsCents);
  const balances = amounts.map(row => exactSignedCents(row.newTotalCents - row.returnsCents));
  const shares = reconciledSignedPercentages(balances, totalCents);
  const groups = amounts.map((row, index) => ({...row, totalCents:balances[index], percent:totalCents > 0 ? shares[index] : null}));
  return {newTotalCents, returnsCents, totalCents, groups};
}

async function revenueFromPair(purchases:ReportData, sales:ReportData, ids:RevenueMetadata):Promise<RevenueReconciliation> {
  if (purchases.summary.calculationVersion !== 'NET_V2' || sales.summary.calculationVersion !== 'NET_V2') return unavailableRevenueReconciliation(
    'Os relatórios precisam conservar a base Q − Y + AA − AB para este fechamento.', ids);
  const checkedRows = ({summary,rows}:ReportData) => {
    need(rows.length === summary.totals.lines && rows.every((row,index) => row.index === index &&
      row.totalCents === exactCents(row.grossCents) - exactCents(row.discountCents) + exactCents(row.freightCents) - exactCents(row.abatementCents)) &&
      rows.reduce((total,row) => exactCents(total + exactCents(row.totalCents)), 0) === summary.job.purchaseInput.totalCents &&
      rows.reduce((total,row) => exactSignedCents(total + (summary.job.mode === SALES_MODE ? row.balanceCents ?? row.totalCents : row.totalCents)), 0) === summary.totals.totalCents,
      'Linhas ou valores do fechamento divergem do relatório conciliado.', 409, 'REVENUE_INCONSISTENT');
    return rows;
  };
  const purchaseRows = checkedRows(purchases), salesRows = checkedRows(sales);
  if ([...purchaseRows, ...salesRows].some(row => !row.serviceDate || normalizeOperationNature(row.natureCode).length !== 4)) {
    return unavailableRevenueReconciliation('As linhas salvas não conservam natureza e competência suficientes para conferir todas as devoluções.', ids);
  }
  let pp, sp;
  try { pp = reportPeriod(purchaseRows.map(row => row.serviceDate)); sp = reportPeriod(salesRows.map(row => row.serviceDate)); }
  catch { return unavailableRevenueReconciliation('As competências dos relatórios não permitem um fechamento mensal confiável.', ids); }
  if (!sameReportCompetences(pp, sp)) return unavailableRevenueReconciliation(
    'Compras e vendas cobrem competências diferentes. Use o mesmo mês/ano inicial e final para conferir as devoluções.', ids);
  const [year, month] = pp.startMonth.split('-').map(Number);
  const monthly = Array.from({length:pp.months}, (_, index) => ({sourceMonth:new Date(Date.UTC(year, month - 1 + index, 1)).toISOString().slice(0,7),
    grossSalesCents:0, serviceSalesCents:0, salesReturnsCents:0}));
  const byMonth = new Map(monthly.map(row => [row.sourceMonth, row]));
  const revenueGroups = new Map(monthly.map(row => [row.sourceMonth, new Map(Object.keys(CUSTOMER_REVENUE_LABELS).map(key =>
    [key, {key, newTotalCents:0, returnsCents:0, serviceCents:0}]))]));
  const periodGroups = audienceGroups();
  const monthlyGroups = new Map(monthly.map(row => [row.sourceMonth, audienceGroups()]));
  for (const [rows, mode, statuses] of [[purchaseRows,PURCHASE_MODE,purchases.statuses], [salesRows,SALES_MODE,sales.statuses]] as const) {
    for (const row of rows) {
      const target = byMonth.get(row.serviceDate.slice(0,7))!;
      const nature=row.rawNatureCode??row.natureCode;
      need(normalizeOperationNature(nature)===normalizeOperationNature(row.natureCode),
        'A natureza completa diverge do CFOP salvo no relatório.',409,'REVENUE_INCONSISTENT');
      const operation=mode===SALES_MODE?classifySalesNature(nature):classifyOperationNature(row.natureCode);
      const field = mode === SALES_MODE ? operation === 'VENDA' ? 'grossSalesCents' : operation === 'SERVICO_VENDA' ? 'serviceSalesCents' : null :
        operation === 'DEVOLUCAO_VENDA' ? 'salesReturnsCents' : null;
      if (field) target[field] = exactCents(target[field] + row.totalCents);
      if (mode !== SALES_MODE && field !== 'salesReturnsCents') continue;
      const key = financialReportingStatus({valid:row.valid, documentKind:row.documentKind, status:statuses.get(row.cnpj)}, SALES_MODE);
      const amount = mode === SALES_MODE ? 'newTotalCents' : 'returnsCents';
      if (field) {
        const eligible = revenueGroups.get(target.sourceMonth)!.get(key)!;
        eligible[amount] = exactCents(eligible[amount] + row.totalCents);
        if (field === 'serviceSalesCents') eligible.serviceCents = exactCents(eligible.serviceCents + row.totalCents);
      }
      for (const buckets of [periodGroups, monthlyGroups.get(target.sourceMonth)!]) {
        const group = buckets.get(key)!;
        group[amount] = exactCents(group[amount] + row.totalCents);
      }
    }
  }
  const closing = reconcileRevenueMonths(monthly, ids);
  const totals = closeAudience(periodGroups);
  const audienceMonths = monthly.map(row => ({sourceMonth:row.sourceMonth, ...closeAudience(monthlyGroups.get(row.sourceMonth)!)}));
  need(totals.newTotalCents === sales.summary.components?.totalCents && totals.returnsCents === closing.salesReturnsCents &&
    audienceMonths.every((item,index) => item.returnsCents === monthly[index].salesReturnsCents) &&
    audienceMonths.reduce((sum, item) => exactSignedCents(sum + item.totalCents), 0) === totals.totalCents,
    'O Novo total das saídas e as devoluções por cliente divergem dos documentos.', 409, 'REVENUE_INCONSISTENT');
  const docs = monthly.map(row => ({sourceMonth:row.sourceMonth, groups:[...revenueGroups.get(row.sourceMonth)!.values()]}));
  const originalKpis = await salesRevenueKpis(closing, docs);
  const pureServices = originalKpis.basis === 'PUBLISHED_DRE' && originalKpis.totalCents > 0 &&
    originalKpis.monthly.every(m => m.newTotalCents === 0 && m.groups.every(g => g.key === 'UNIDENTIFIED' || g.totalCents === 0));
  const revenueKpis = await applyServiceRecipientDeclaration(sales.summary.job.clientId,originalKpis);
  const publishedServiceRevenue = pureServices ? {simulationId:revenueKpis.simulationId!, totalCents:revenueKpis.totalCents,
    ...(revenueKpis.declaredServiceRecipient ? {recipientGroup:revenueKpis.declaredServiceRecipient} : {}),
    onlyNature8000:salesRows.length > 0 && salesRows.every(row => normalizeOperationNature(row.natureCode) === '8000'),
    monthly:revenueKpis.monthly.map(({sourceMonth,totalCents}) => ({sourceMonth,totalCents}))} : undefined;
  return {...closing, customers:{basis:'NEW_TOTAL_MINUS_SALES_RETURNS_V1', ...totals, monthly:audienceMonths},
    revenueKpis, ...(publishedServiceRevenue ? {publishedServiceRevenue} : {})};
}
