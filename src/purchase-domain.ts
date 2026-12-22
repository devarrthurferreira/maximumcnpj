import {difalDirectionSelection} from '../public/difal-policy.js';
import type {DifalPolicy} from '../public/simulator-engine.js';
import {calculateAnticipation,isAnticipationVersion,isPendingAnticipation,ANTICIPATION_RATE_PERCENT,type AnticipationResult,type AnticipationSummary,type AnticipationOrigin} from './icms-anticipation.ts';
import { calculateDifal, isPendingDifal, normalizeUf, normalizeNatureCode, salesOperation, DIFAL_OPT_IN_VERSION, DIFAL_VERSION, DIFAL_PREVIOUS_VERSION, isDifalVersion, DIFAL_RATE_PERCENT, type SalesOperation, type DifalResult, type DifalSummary, type DifalOrigin } from './difal.ts';
import { normalizeCnpj, csvEncode } from './domain.ts';
import { documentKind } from './lookup-domain.ts';
import { need } from './security.ts';
import { classifyOperationNature, normalizeOperationNature, isIssExemptRentalNature, OPERATION_CATALOG_VERSION, type CatalogOperation } from './operation-catalog.ts';
import { PURCHASE_SELECTION_VERSION, type PurchaseSelectionSummary } from './purchase-selection.ts';

export const PURCHASE_MODE = 'PURCHASES_V1';
export const SALES_MODE = 'SALES_V1';
export type FinancialMode = typeof PURCHASE_MODE | typeof SALES_MODE;
export function isFinancialMode(mode: unknown): mode is FinancialMode { return mode === PURCHASE_MODE || mode === SALES_MODE; }
export function financialKind(mode: FinancialMode): 'FORNECEDOR' | 'CLIENTE' { return mode === SALES_MODE ? 'CLIENTE' : 'FORNECEDOR'; }
export function financialLabel(mode: FinancialMode) { return mode === SALES_MODE ? 'vendas' : 'compras'; }
/** Managerial grouping never overwrites the provider's original status. */
export function financialReportingStatus(row: {valid?: boolean; documentKind?: string; status?: unknown}, mode: FinancialMode = PURCHASE_MODE) {
  if (mode === SALES_MODE && row.documentKind === 'CPF') return 'CPF';
  return row.valid === true && row.documentKind === 'CNPJ' && row.status === 'OPTANTE' ? 'OPTANTE' : 'NAO_OPTANTE';
}
export const PURCHASE_STATUSES = ['OPTANTE', 'NAO_OPTANTE', 'NAO_CONFIRMADO'] as const;
export const PURCHASE_CALCULATION_VERSION = 'NET_V2';
export const COMPONENT_FIELDS = ['grossCents', 'discountCents', 'accessoryCents', 'freightCents', 'abatementCents'] as const;
export type PurchaseComponents = Record<typeof COMPONENT_FIELDS[number], number> & {totalCents: number};
export { normalizeNatureCode, salesOperation } from './difal.ts';
export type { SalesOperation } from './difal.ts';
export type PurchaseCalculationVersion = 'NET_V2' | 'Q_V1';
export function calculationVersion(job: any): PurchaseCalculationVersion {
  need(job.calculationVersion === undefined || ['NET_V2', 'Q_V1'].includes(job.calculationVersion), 'Versão de cálculo desconhecida.', 409, 'PURCHASE_VERSION');
  need(job.mode !== SALES_MODE || job.calculationVersion === 'NET_V2', 'Relatório de vendas requer a fórmula Q - Y + AA - AB.', 409, 'PURCHASE_VERSION');
  return job.calculationVersion || 'Q_V1';
}
export function purchaseFormula(version: PurchaseCalculationVersion) { return version === 'NET_V2' ? 'Q - Y + AA - AB' : 'Q'; }
export const MAX_LINE_CENTS = 100_000_000_000;
export type ReportPeriod = {startDate: string; endDate: string; startMonth: string; endMonth: string; months: number; observedMonths: number; missingMonths: string[]};
function canonicalFiscalDate(value: unknown) {
  need(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 'Data Escrituração/Serviço (H) inválida.');
  const [year, month, day] = value.split('-').map(Number), date = new Date(Date.UTC(year, month - 1, day));
  need(year >= 1900 && year <= 2200 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day,
    'Data Escrituração/Serviço (H) inválida.');
  return value;
}
export function reportPeriod(values: unknown[]): ReportPeriod {
  need(values.length > 0, 'O relatório não possui datas na coluna H.');
  // The period only depends on distinct dates, even for million-line statements.
  const dates = Array.from(new Set(values), canonicalFiscalDate).sort();
  const startDate = dates[0], endDate = dates[dates.length - 1], [sy, sm] = startDate.split('-').map(Number), [ey, em] = endDate.split('-').map(Number);
  const months = (ey - sy) * 12 + em - sm + 1;
  need(months >= 1 && months <= 12, `O relatório cobre ${months} meses pela coluna H. Use um período entre 1 e 12 meses.`);
  const observed = new Set(dates.map(value => value.slice(0, 7))), missingMonths: string[] = [];
  for (let index = 0; index < months; index++) {
    const absolute = sy * 12 + (sm - 1) + index, year = Math.floor(absolute / 12), month = absolute % 12 + 1;
    const key = `${year}-${String(month).padStart(2, '0')}`;
    if (!observed.has(key)) missingMonths.push(key);
  }
  return {startDate, endDate, startMonth: startDate.slice(0, 7), endMonth: endDate.slice(0, 7), months, observedMonths: observed.size, missingMonths};
}
export function sameReportPeriod(left: any, right: any) {
  return !!left && !!right && left.startDate === right.startDate && left.endDate === right.endDate && left.months === right.months;
}
export type PurchaseLine = Partial<Omit<PurchaseComponents, 'totalCents'>> & {
  document: string; documentKind: string; cnpj: string; name: string; serviceDate: string | null; quantity: string;
  totalCents: number; balanceCents?: number; natureCode?: string; rawNatureCode?: string; issExemptRental?: boolean; description?: string; documentSpecies?: string; operation?: SalesOperation; natureOperation?: CatalogOperation; operationVersion?: typeof OPERATION_CATALOG_VERSION; recipientUf?: string; difal?: DifalResult; anticipation?: AnticipationResult; valid: boolean; kind: 'FORNECEDOR' | 'CLIENTE'; uf: ''; reason: string | null; documentHint: string;
};
/** Browser parsing is only a convenience: the server validates the reduced financial payload. */
export function compactPurchaseLine(input: any, version: PurchaseCalculationVersion = PURCHASE_CALCULATION_VERSION, mode: FinancialMode = PURCHASE_MODE, difalContext?: {issuerUf?: unknown; difalVersion?: unknown; operationVersion?: unknown; anticipationVersion?: unknown}): PurchaseLine {
  need(isFinancialMode(mode), 'Tipo de relatório inválido.');
  need(mode !== SALES_MODE || version === 'NET_V2', 'Relatório de vendas requer a fórmula Q - Y + AA - AB.', 409, 'PURCHASE_VERSION');
  need(input && typeof input === 'object' && !Array.isArray(input), 'Linha financeira inválida.');
  need(typeof input.document === 'string' && input.document.length <= 40, 'Documento deve ser texto de até 40 caracteres.');
  need(typeof input.name === 'string' && input.name.trim().length > 0 && input.name.length <= 200, 'Razão social obrigatória, até 200 caracteres.');
  const serviceDate = version === 'NET_V2' ? canonicalFiscalDate(input.serviceDate) : null;
  const inputQuantity = mode === SALES_MODE && (input.quantity === undefined || input.quantity === null || input.quantity === '') ? '0' : input.quantity;
  need(typeof inputQuantity === 'string' && /^\d{1,9}(?:\.\d{1,6})?$/.test(inputQuantity), 'Quantidade P inválida. Envie decimal sem separador de milhar, com até 6 casas.');
  need(typeof input.totalCents === 'number' && Number.isSafeInteger(input.totalCents) && input.totalCents >= 0 && input.totalCents <= MAX_LINE_CENTS, `${version === 'NET_V2' ? 'Total calculado' : 'Valor Q'} inválido. Envie centavos inteiros não negativos.`);
  const components: Partial<PurchaseComponents> = {};
  if (version === 'NET_V2') {
    for (const field of COMPONENT_FIELDS) {
      need(typeof input[field] === 'number' && Number.isSafeInteger(input[field]) && input[field] >= 0 && input[field] <= MAX_LINE_CENTS,
        `Componente ${field} inválido. Envie centavos inteiros não negativos.`);
      components[field] = input[field];
    }
    const calculated = input.grossCents - input.discountCents + input.freightCents - input.abatementCents;
    need(calculated >= 0, 'Q - Y + AA - AB resulta em total negativo. Revise os valores da linha.');
    need(calculated === input.totalCents, 'Total divergente da fórmula Q - Y + AA - AB. A despesa Z não entra no cálculo.');
  }
  const salesFields: Partial<PurchaseLine> = {};
  need(difalContext?.operationVersion === undefined || difalContext.operationVersion === OPERATION_CATALOG_VERSION,
    'Versão do catálogo de naturezas desconhecida.', 409, 'OPERATION_VERSION');
  const catalogEnabled = version === 'NET_V2' && (!difalContext || difalContext.operationVersion === OPERATION_CATALOG_VERSION);
  if (catalogEnabled) {
    const rawNatureCode = String(input.rawNatureCode ?? input.natureCode ?? '').trim(), natureCode = normalizeOperationNature(rawNatureCode), description = String(input.description ?? '').trim();
    need(input.natureCode===undefined||normalizeOperationNature(input.natureCode)===natureCode,'Natureza normalizada divergente do relatório.');
    need(rawNatureCode.length <= 80 && description.length <= 2000, 'Natureza/descrição acima do limite.');
    // Only the server's job version selects this contract. Never accept a browser-supplied classification.
    Object.assign(salesFields, {natureCode, rawNatureCode, description, recipientUf: normalizeUf(input.recipientUf),
      natureOperation: classifyOperationNature(mode===SALES_MODE ? rawNatureCode : natureCode), operationVersion: OPERATION_CATALOG_VERSION,
      issExemptRental:mode===SALES_MODE&&isIssExemptRentalNature(rawNatureCode)});
  }
  if(mode===PURCHASE_MODE&&difalContext?.anticipationVersion!==undefined){
    need(version==='NET_V2'&&isAnticipationVersion(difalContext.anticipationVersion),'Versão da antecipação de ICMS desconhecida.',409,'ANTICIPATION_VERSION');
    const natureCode=normalizeOperationNature(input.natureCode),recipientUf=normalizeUf(input.recipientUf);
    Object.assign(salesFields,{natureCode,recipientUf,anticipation:calculateAnticipation({...input,natureCode,recipientUf,issuerUf:difalContext.issuerUf},difalContext.anticipationVersion)});
  }
  if (mode === SALES_MODE) {
    if (Object.hasOwn(input, 'documentSpecies')) {
      need(typeof input.documentSpecies === 'string' && input.documentSpecies.length <= 80 && !input.documentSpecies.includes('[FORMULA_NAO_SUPORTADA]'), 'Espécie do documento inválida.');
      salesFields.documentSpecies = input.documentSpecies.trim();
    }
    const rawNatureCode = String(input.natureCode ?? salesFields.rawNatureCode ?? '').trim(), natureCode = normalizeNatureCode(rawNatureCode), description = String(input.description ?? '').trim();
    need(rawNatureCode.length <= 80 && description.length <= 2000, 'Natureza/descrição acima do limite.');
    need(difalContext?.difalVersion === undefined || isDifalVersion(difalContext.difalVersion), 'Versão do DIFAL desconhecida.', 409, 'DIFAL_VERSION');
    const difalVersion = isDifalVersion(difalContext?.difalVersion) ? difalContext.difalVersion : difalContext ? DIFAL_PREVIOUS_VERSION : DIFAL_VERSION;
    const operation = salesOperation(salesFields.rawNatureCode ?? natureCode, description, !difalContext || isDifalVersion(difalContext.difalVersion), difalVersion);
    const balanceCents = operation === 'DEVOLUCAO' ? -input.totalCents : input.totalCents;
    need(Number.isSafeInteger(balanceCents) && Math.abs(balanceCents) <= MAX_LINE_CENTS, 'Saldo da operação inválido.');
    Object.assign(salesFields, {natureCode, description, operation, balanceCents});
    if (difalContext && isDifalVersion(difalContext.difalVersion)) {
      const recipientUf = normalizeUf(input.recipientUf);
      Object.assign(salesFields, {recipientUf, difal: calculateDifal({...input, natureCode, description, operation, recipientUf, issuerUf: difalContext.issuerUf}, difalVersion)});
    }
  }
  const document = input.document.trim().replace(/[.\/\-\s]/g, '').toUpperCase();
  const checked = normalizeCnpj(document), type = documentKind(document);
  const quantity = inputQuantity.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return { document, documentKind: type, cnpj: checked.valid ? checked.cnpj : '', name: input.name.trim(), serviceDate, quantity,
    ...components, totalCents: input.totalCents, ...salesFields, valid: checked.valid, kind: financialKind(mode), uf: '', reason: checked.valid ? null : type,
    documentHint: checked.valid ? checked.cnpj : type === 'CPF' ? 'CPF — não consultado' : 'Documento não consultável — revisar na origem' };
}
export function exactCents(value: unknown): number {
  need(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, 'Soma monetária inconsistente.', 409, 'PURCHASE_TOTAL');
  return value;
}
export function exactSignedCents(value: unknown): number {
  need(typeof value === 'number' && Number.isSafeInteger(value), 'Saldo monetário inconsistente.', 409, 'PURCHASE_TOTAL');
  return value;
}
export function percentage(value: number, denominator: number): number {
  if (!denominator) return 0;
  // Integer half-up rounding avoids binary floating-point ties (e.g. 25.025%).
  const numerator = BigInt(value) * 10000n, base = BigInt(denominator);
  return Number((numerator * 2n + base) / (base * 2n)) / 100;
}
function signedPercentageUnits(value: number, denominator: number): bigint {
  const numerator = BigInt(exactSignedCents(value)) * 10000n, base = BigInt(exactSignedCents(denominator));
  if (!base) return 0n;
  const magnitude = numerator < 0n ? -numerator : numerator, divisor = base < 0n ? -base : base;
  const rounded = (magnitude * 2n + divisor) / (divisor * 2n);
  return (numerator < 0n) !== (base < 0n) ? -rounded : rounded;
}
export function signedPercentage(value: number, denominator: number): number {
  return Number(signedPercentageUnits(value, denominator)) / 100;
}
/** Signed largest remainders reconcile 100% without assigning a residue to an empty group. */
export function reconciledSignedPercentages(values: number[], denominator: number): number[] {
  const base = BigInt(exactSignedCents(denominator));
  need(values.length > 0 && values.reduce((sum, value) => sum + BigInt(exactSignedCents(value)), 0n) === base,
    'Grupos financeiros divergentes do total.', 409, 'PURCHASE_TOTAL');
  if (!base) return values.map(() => 0);
  const divisor = base < 0n ? -base : base, direction = base < 0n ? -1n : 1n;
  const parts = values.map((value, index) => {
    const numerator = BigInt(value) * 10000n * direction;
    let units = numerator / divisor, remainder = numerator % divisor;
    // BigInt division truncates toward zero; largest remainders require floor division.
    if (remainder < 0n) { units--; remainder += divisor; }
    return {index, units, remainder};
  });
  const remaining = Number(10000n - parts.reduce((sum, part) => sum + part.units, 0n));
  const ranked = [...parts].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (let index = 0; index < remaining; index++) ranked[index].units++;
  return parts.map(part => Number(part.units) / 100);
}
/** Largest-remainder apportionment keeps three rounded sales percentages at exactly 100%. */
export function reconciledPercentages(values: number[], denominator: number): number[] {
  need(values.every(value => Number.isSafeInteger(value) && value >= 0) && exactCents(values.reduce((sum, value) => sum + value, 0)) === exactCents(denominator),
    'Grupos financeiros divergentes do total.', 409, 'PURCHASE_TOTAL');
  if (!denominator) return values.map(() => 0);
  const base = BigInt(denominator);
  const parts = values.map((value, index) => ({index, units: Number(BigInt(value) * 10000n / base), remainder: BigInt(value) * 10000n % base}));
  const remaining = 10000 - parts.reduce((sum, part) => sum + part.units, 0);
  const ranked = [...parts].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (let index = 0; index < remaining; index++) ranked[index].units++;
  return parts.map(part => part.units / 100);
}
export function moneyText(cents: number): string {
  need(typeof cents === 'number' && Number.isSafeInteger(cents), 'Valor monetário inconsistente.', 409, 'PURCHASE_TOTAL');
  const sign = cents < 0 ? '-' : '', value = Math.abs(cents);
  return `${sign}${Math.floor(value / 100)},${String(value % 100).padStart(2, '0')}`;
}
type FinancialCsvView = {difalPolicy?:DifalPolicy;anticipation?:AnticipationSummary|null;anticipationOrigin?:AnticipationOrigin;difal?:DifalSummary|null;difalOrigin?:DifalOrigin;purchaseSelection?:PurchaseSelectionSummary};
function selectionCsvFields(row: any, view: FinancialCsvView) {
  const selection = row.purchaseSelection;
  if (!view.purchaseSelection?.available || !selection?.available)
    return ['', '', 'Indisponível', 'Natureza ausente — reimporte as compras', PURCHASE_SELECTION_VERSION, 'UNAVAILABLE'];
  return [moneyText(selection.consideredCents), selection.selectedLines, selection.eligible ? 'SIM' : 'NÃO', selection.reason, PURCHASE_SELECTION_VERSION, view.purchaseSelection.origin];
}
function rawAnticipationCsvFields(job:any,row:any,view:FinancialCsvView) {
  const version=view.anticipation?.version||(isAnticipationVersion(job.anticipationVersion)?job.anticipationVersion:undefined);
  const origin=view.anticipationOrigin||(isAnticipationVersion(job.anticipationVersion)?'IMPORTED':'UNAVAILABLE');
  const prefix=[view.anticipation?.issuerUf??job.issuerUf??'',row.recipientUf||''];
  if(!isAnticipationVersion(version)||!row.anticipation||origin==='UNAVAILABLE')
    return [...prefix,'','','','Indisponível — reimporte as compras','','UNAVAILABLE'];
  const pending=isPendingAnticipation(row.anticipation);
  return [...prefix,ANTICIPATION_RATE_PERCENT,pending?'':moneyText(row.anticipation.baseCents),pending?'':moneyText(row.anticipation.amountCents),
    pending?(row.anticipation.reason==='MISSING_ISSUER_UF'?'Pendente — UF do estabelecimento ausente':'Pendente — UF do fornecedor ausente'):row.anticipation.reason,version,origin];
}
function rawDifalCsvFields(job:any,row:any,view:FinancialCsvView) {
  const version=view.difal?.version||(isDifalVersion(job.difalVersion)?job.difalVersion:undefined);
  const origin=view.difalOrigin||(isDifalVersion(job.difalVersion)?'IMPORTED':'UNAVAILABLE');
  const prefix=[view.difal?.issuerUf??job.issuerUf??'',row.recipientUf||''];
  if(!isDifalVersion(version)||!row.difal||origin==='UNAVAILABLE')
    return [...prefix,'','','','Indisponível — reimporte as vendas','','UNAVAILABLE'];
  const pending=isPendingDifal(row.difal);
  return [...prefix,version===DIFAL_VERSION?0:DIFAL_RATE_PERCENT,pending?'':moneyText(row.difal.baseCents),pending?'':moneyText(row.difal.amountCents),
    pending?(row.difal.reason==='MISSING_ISSUER_UF'?'Pendente — UF do emitente ausente':'Pendente — UF do destinatário ausente'):row.difal.reason,version,origin];
}
function explicitOutgoingSelection(policy:DifalPolicy|undefined, selection:ReturnType<typeof difalDirectionSelection>) {
  return policy?.version==='DIFAL_SCENARIOS_V2' && policy.outgoingChoice==='INCLUDE' && selection?.enabled;
}
function selectedTaxCsvFields(raw: (string|number)[], view: FinancialCsvView, sales: boolean) {
  if(sales && raw[6]===DIFAL_VERSION)return raw;
  const choice = difalDirectionSelection(view.difalPolicy, sales ? 'exit' : 'entry');
  if(sales && raw[6]===DIFAL_OPT_IN_VERSION && !explicitOutgoingSelection(view.difalPolicy,choice))
    return [...raw.slice(0, 2), '', '0,00', '0,00', 'Saída sem inclusão explícita', ...raw.slice(6)];
  // A zero in the selected columns expresses an explicit exclusion, not missing
  // fiscal evidence. Original availability and amounts remain in audit columns.
  return choice && !choice.enabled ? [...raw.slice(0, 2), '', '0,00', '0,00', 'Não incluído por escolha', ...raw.slice(6)] : raw;
}
function taxAuditCsvFields(raw: (string|number)[], view: FinancialCsvView, sales: boolean) {
  if(sales && raw[6]===DIFAL_VERSION)return ['DIFAL de saída desativado',view.difalPolicy?.version||'',...raw.slice(2,6)];
  const choice = difalDirectionSelection(view.difalPolicy, sales ? 'exit' : 'entry');
  if(sales && raw[6]===DIFAL_OPT_IN_VERSION && !explicitOutgoingSelection(view.difalPolicy,choice))
    return ['Saída sem inclusão explícita',view.difalPolicy?.version||'',...raw.slice(2,6)];
  return [choice ? (choice.enabled ? choice.label : (sales?'Saída não incluída no Presumido e no Real':'Não incluído por escolha — Simples puro e híbrido')) : 'Sem escolha registrada — estimativa de origem', view.difalPolicy?.version || '', ...raw.slice(2, 6)];
}
export function purchaseCsv(job: any, rows: any[], view:FinancialCsvView = {}): string {
  const version = calculationVersion(job), net = version === 'NET_V2', sales = job.mode === SALES_MODE;
  return csvEncode([
    ['Código da empresa', 'Empresa', 'Consulta', 'Arquivo', 'Conclusão', 'Linha importada', 'Data Escrituração/Serviço (H)', sales ? 'Documento do comprador (A)' : 'Documento do fornecedor (A)', 'Tipo de documento', sales ? 'Comprador (I)' : 'Razão social informada (I)', 'Natureza / CFOP', 'Descrição da operação', 'Operação', sales ? 'Quantidade (P) — opcional' : 'Quantidade (P)', 'Valor bruto Q (R$)', 'Desconto Y (R$)', 'Despesa acessória Z — informativa (R$)', 'Frete AA (R$)', 'Abatimento AB (R$)', 'Total calculado (R$)', 'Saldo da operação (R$)', 'Fórmula', 'Versão do cálculo', 'Grupo gerencial', 'Situação Simples na fonte', 'Data da consulta', 'Fonte', ...(sales ? ['UF emitente', 'UF destinatário (J)', 'DIFAL estimado — alíquota média (%)', 'Base DIFAL (R$)', 'DIFAL estimado (R$)', 'Situação DIFAL', 'Versão DIFAL', 'Origem DIFAL'] : ['UF estabelecimento comprador', 'UF fornecedor (J)', 'DIFAL de entrada — Antecipação de ICMS — alíquota média (%)', 'Base DIFAL de entrada — Antecipação de ICMS (R$)', 'DIFAL de entrada — Antecipação de ICMS (R$)', 'Situação DIFAL de entrada — Antecipação de ICMS', 'Versão DIFAL de entrada — Antecipação de ICMS', 'Origem DIFAL de entrada']), 'Versão do catálogo de naturezas', ...(!sales ? ['Compras consideradas (R$)', 'Linhas consideradas em compras', 'Elegível para compras', 'Motivo da seleção de compras', 'Versão da seleção de compras', 'Origem da seleção de compras'] : []), 'Escolha de DIFAL por cenário', 'Versão da escolha de DIFAL', 'Auditoria — alíquota estimada na origem (%)', 'Auditoria — base estimada na origem (R$)', sales ? 'Auditoria — DIFAL de saída estimado na origem (R$)' : 'Auditoria — DIFAL de entrada estimado na origem (R$)', 'Auditoria — situação da estimativa de origem', ...(sales ? ['Espécie (D)'] : [])],
    ...rows.map(row => [job.clientCode || '', job.clientName, job._id, job.fileName, job.completedAt?.toISOString?.() || job.completedAt || '', row.index + 1, row.serviceDate || '',
      row.document, row.documentKind, row.name, (sales && (row.natureCode === '5551' || isIssExemptRentalNature(row.rawNatureCode)) ? row.rawNatureCode : '') || row.natureCode || '', row.description || '', sales && isIssExemptRentalNature(row.rawNatureCode) ? 'SERVICO_VENDA' : row.natureOperation || row.operation || '', row.quantity, moneyText(net ? row.grossCents : row.totalCents),
      ...['discountCents', 'accessoryCents', 'freightCents', 'abatementCents'].map(field => net ? moneyText(row[field]) : ''),
      moneyText(row.totalCents), moneyText(row.balanceCents ?? row.totalCents), purchaseFormula(version), version, financialReportingStatus(row, sales ? SALES_MODE : PURCHASE_MODE), row.status,
      row.checkedAt?.toISOString?.() || row.checkedAt || '', row.documentKind === 'CNPJ' ? 'Minha Receita' : 'Não consultado', ...selectedTaxCsvFields(sales ? rawDifalCsvFields(job,row,view) : rawAnticipationCsvFields(job,row,view),view,sales), row.operationVersion || '', ...(!sales ? selectionCsvFields(row,view) : []), ...taxAuditCsvFields(sales ? rawDifalCsvFields(job,row,view) : rawAnticipationCsvFields(job,row,view),view,sales), ...(sales?[row.documentSpecies ?? '']:[])])
  ]);
}
