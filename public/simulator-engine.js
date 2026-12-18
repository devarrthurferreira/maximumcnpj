import {assessQuarterlyIncomeTaxes,incomeTaxPreTaxExact,presumedActivityCoefficient,PRESUMED_COEFFICIENT_FORMULA,PRESUMED_EXCESS_FORMULA,PRESUMED_INCREASE_FORMULA} from './simulator-income-tax.js';
import {consumptionPurchase,consumptionRevenue,localTaxAmount,revenueAfterConsumptionDebits,revenueBeforeConsumption,serviceIssOutsideDas} from './simulator-cbs-ibs.js';
import {add as plus,amount,compare,decimal,div,exact,mul,roundedCents,sub,sumPosted,total,zero,positive as positiveDecimal} from './simulator-decimal.js';
import {parseIcmsOperations,projectIcmsOperations} from './simulator-icms.js';
import {REGIME_IDS,REGIME_LABELS,parseRegimeSelection,resolveRegimeSelection,requiresSimplesReference,regimeMemoryApplies,regimeWarningApplies} from './regime-selection.js';

/**
 * Maximum simulator: faithful JavaScript port of the existing calculadora model.
 * Source: devarrthurferreira/calculadora@d60e8bc3b2edcc2ebd4ff11cf584689f01d0d381
 * Files: src/lib/tax/{constants,engine,schema}.ts and src/lib/simulation.ts.
 * Monthly revenue context, explicit local-tax treatment and versioned scenario
 * defaults extend the original projection. Schema validation has no dependencies.
 * Forecast assumptions only; this port does not establish fiscal eligibility.
 */
export const CALCULATOR_SOURCE_COMMIT = 'd60e8bc3b2edcc2ebd4ff11cf584689f01d0d381';

export const DEFAULT_RATES = {
    cbs: 0.104,
    ibs: 0.001,
    icms: 0.18,
    iss: 0.05,
    payroll: 0.278,
    irSales: 0.08,
    csSales: 0.12,
    irServices: 0.32,
    csServices: 0.32
};
/** Os valores salvos representam a parcela da alíquota de referência que permanece. */
export const CBS_IBS_OPTIONS = Object.freeze([100,0,30,40,60,70].map(percent=>Object.freeze({
    percent,
    label:percent===100?'Sem redução':`Redução de ${100-percent}%`,
    effective:(DEFAULT_RATES.cbs+DEFAULT_RATES.ibs)*percent
})));
/** Retained portion of the scenario reference rates, kept compatible with choices saved before reduction labels. */
export function parseCbsIbsPercent(value) {
    if (!CBS_IBS_OPTIONS.some(option=>option.percent===value)) throw new TypeError('Selecione uma redução válida de CBS/IBS.');
    return value;
}
export const MODEL_VERSION = '1.35.0-quarterly-income-tax-lc239-net-revenue-shared-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1';
/** Applies only when a source month contains documented ISS-exempt rental revenue. */
export const RENTAL_ISS_POLICY_VERSION='RENTAL_ISS_2026_12_V1';
export const REGULAR_ISS_POLICY_VERSION='ISS_TAXABLE_SERVICES_V1';
export const NET_SERVICES_ISS_POLICY_VERSION='ISS_CBS_IBS_NET_SERVICES_V1';

export function regularIssPolicyForCompany(companyCode) {
  return String(companyCode ?? '').trim() === '852' ? NET_SERVICES_ISS_POLICY_VERSION : REGULAR_ISS_POLICY_VERSION;
}
export const OUTGOING_DIFAL_MESSAGE = 'Não possui DIFAL de saída. Cálculo de saída desativado nesta análise.';
export const SIMPLES_DIAGNOSTIC_VERSION = 'SIMPLES_DIAGNOSTIC_V1';
export const REVENUE_CONTEXT_VERSION = 'SIMPLES_REVENUE_CONTEXT_V1';
export const ICMS_ANTICIPATION_VERSION = 'ICMS_ANTICIPATION_DRE_V1';
const OUTGOING_DIFAL_ESTIMATE_MESSAGE = 'Estimativa gerencial de 10% por venda de mercadoria para CPF de outra UF.';
const hasOutgoingReference = projection => projection?.outgoingDifalEligible === true && projection.sourceVersion === 'DIFAL_ESTIMATE_V7';
export const DIFAL_POLICY_VERSION = 'DIFAL_SCENARIOS_V2';
const LEGACY_DIFAL_POLICY_VERSION = 'DIFAL_SCENARIOS_V1';
const DIFAL_REGIME_IDS = Object.freeze(['pure','hybrid']);
export const OUTGOING_DIFAL_RULE = 'OUTGOING_DIFAL_REGULAR_V1';
export const OUTGOING_DIFAL_REGIMES = Object.freeze(['presumed','actual']);
const DIFAL_OPERATIONS = Object.freeze(['entry','exit']);
export const MONTHS = 12;
export const SUBLIMIT = 3_600_000;
export const SIMPLES_LIMIT = 4_800_000;
export const PRESUMPTION_LIMIT = 5_000_000;
export const PRESUMED_ELIGIBILITY_REFERENCE = 78_000_000;
export {PRESUMPTION_INCREASE} from './simulator-income-tax.js';
export const IRPJ_RATE = 0.15;
export const IRPJ_ADDITIONAL_RATE = 0.1;
export const IRPJ_ADDITIONAL_BASE = 240_000;
export const CSLL_RATE = 0.09;
export const DAS_ISS_CAP = 0.05;
const ceilings = [
    180_000,
    360_000,
    720_000,
    1_800_000,
    3_600_000,
    4_800_000
];
function table(nominal, deduction, cbs, ibs, local, ipi = [
    0,
    0,
    0,
    0,
    0,
    0
]) {
    return ceilings.map((ceiling, i)=>({
            ceiling,
            nominal: nominal[i],
            deduction: deduction[i],
            cbsShare: cbs[i],
            ibsShare: ibs[i],
            localShare: local[i],
            ipiShare: ipi[i]
        }));
}
export const TAX_BANDS = {
    1: table([
        .04,
        .073,
        .095,
        .107,
        .143,
        .189
    ], [
        0,
        5940,
        13860,
        22500,
        87300,
        378000
    ], [
        .1533,
        .1533,
        .1533,
        .1533,
        .1533,
        .3402
    ], [
        .0017,
        .0017,
        .0017,
        .0017,
        .0017,
        0
    ], [
        .34,
        .34,
        .335,
        .335,
        .335,
        0
    ]),
    2: table([
        .045,
        .078,
        .10,
        .112,
        .147,
        .299
    ], [
        0,
        5940,
        13860,
        22500,
        85500,
        720000
    ], [
        .1385,
        .1385,
        .1385,
        .1385,
        .1385,
        .2522
    ], [
        .0015,
        .0015,
        .0015,
        .0015,
        .0015,
        0
    ], [
        .32,
        .32,
        .32,
        .32,
        .32,
        0
    ], [
        .075,
        .075,
        .075,
        .075,
        .075,
        .3513
    ]),
    3: table([
        .06,
        .112,
        .135,
        .16,
        .21,
        .329
    ], [
        0,
        9360,
        17640,
        35640,
        125640,
        648000
    ], [
        .1543,
        .1691,
        .1641,
        .1641,
        .1543,
        .1929
    ], [
        .0017,
        .0019,
        .0019,
        .0019,
        .0017,
        0
    ], [
        .335,
        .32,
        .325,
        .325,
        .335,
        0
    ]),
    4: table([
        .045,
        .09,
        .102,
        .14,
        .22,
        .329
    ], [
        0,
        8100,
        12420,
        39780,
        183780,
        828000
    ], [
        .2126,
        .2473,
        .2374,
        .2275,
        .2176,
        .247
    ], [
        .0024,
        .0027,
        .0026,
        .0025,
        .0024,
        0
    ], [
        .445,
        .4,
        .4,
        .4,
        .4,
        0
    ]),
    5: table([
        .155,
        .18,
        .195,
        .205,
        .23,
        .304
    ], [
        0,
        4500,
        9900,
        17100,
        62100,
        540000
    ], [
        .1696,
        .1696,
        .1795,
        .1894,
        .1696,
        .1978
    ], [
        .0019,
        .0019,
        .002,
        .0021,
        .0019,
        0
    ], [
        .14,
        .17,
        .19,
        .21,
        .235,
        0
    ])
};
export const TAX_SOURCES = [
    {
        label: 'Calculadora de Tributos da Receita Federal — regime regular, bases e reduções',
        url: 'https://github.com/ReceitaFederal/calculadora-rtc-regime-regular'
    },
    {
        label: 'Base de CBS/IBS e tratamento de ICMS e ISS — LC 214/2025, art. 12',
        url: 'https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp214compilado.htm'
    },
    {
        label: 'Fixação da alíquota da CBS pelo Senado Federal',
        url: 'https://www12.senado.leg.br/noticias/audios/2026/10/reforma-tributaria-aliquota-da-cbs-sera-definida-pelo-senado'
    },
    {
        label: 'Partilhas do Simples para 2027/2028 — LC 214/2025 consolidada',
        url: 'https://www2.camara.leg.br/legin/fed/leicom/2025/leicomplementar-214-16-janeiro-2025-796905-normaatualizada-pl.html'
    },
    {
        label: 'Simples Nacional e sublimite — LC 123/2006',
        url: 'https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp123.htm'
    },
    {
        label: 'Créditos de ICMS — LC 87/1996',
        url: 'https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp87.htm'
    },
    {
        label: 'Alíquotas interestaduais de ICMS — Resolução do Senado 22/1989',
        url: 'https://legis.senado.leg.br/norma/586152/publicacao/15646891'
    },
    {
        label: 'Base e alíquota da devolução interestadual — Convênio ICMS 54/2000',
        url: 'https://www.sefanet.pr.gov.br/dados/SEFADOCUMENTOS/8200000054.pdf'
    },
    {
        label: 'Coeficientes de presunção — Lei 9.249/1995',
        url: 'https://www.planalto.gov.br/ccivil_03/leis/l9249.htm'
    },
    {
        label: 'Limite do acréscimo de presunção — LC 224/2025',
        url: 'https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp224.htm'
    },
    {
        label: 'Acréscimo de 20% e vigência por tributo — LC 239/2026, arts. 4º e 15',
        url: 'https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp239.htm'
    },
    {
        label: 'Enquadramento no Lucro Presumido e obrigatoriedade do Lucro Real — Lei 9.718/1998, arts. 13 e 14',
        url: 'https://www.planalto.gov.br/ccivil_03/leis/l9718.htm'
    }
];
export const EXAMPLE_INPUT = {
    year: 2027,
    serviceRevenue: 33_333.33,
    salesRevenue: 8_333.33,
    simplePurchases: 10_433.33,
    regularPurchases: 10_400,
    simpleRegularPurchases: 0,
    salaries: 4_166.67,
    benefits: 0,
    adminExpenses: 833.33,
    rent: 0,
    cardExpenses: 0,
    extraPayroll: 0,
    rbt12: (33_333.33 + 8_333.33) * 12,
    salesAnnex: 1,
    serviceAnnex: 3,
    icmsOutside: false,
    rates: {
        ...DEFAULT_RATES
    },
    credits: {
        simple: {
            base: 10_433.33,
            cbsRate: .015,
            ibsRate: .0002
        },
        simpleRegular: {
            base: 0,
            cbsRate: DEFAULT_RATES.cbs,
            ibsRate: DEFAULT_RATES.ibs
        },
        regular: {
            base: 10_400,
            cbsRate: DEFAULT_RATES.cbs,
            ibsRate: DEFAULT_RATES.ibs
        }
    }
};

// Dependency-free equivalent of the strict source schema. Numbers never coerce.
const VALUE_LIMIT = 1_000_000_000_000;
export const FINANCIAL_VALUE_FIELDS = Object.freeze(['financialExpenses','financialIncome']);
const TAX_AMOUNT_FIELDS = ['serviceRevenue', 'salesRevenue', 'simplePurchases', 'regularPurchases', 'simpleRegularPurchases', 'salaries', 'benefits', 'adminExpenses', 'rent', 'cardExpenses', 'extraPayroll', 'rbt12'];
const RATE_FIELDS = ['cbs', 'ibs', 'icms', 'iss', 'payroll', 'irSales', 'csSales', 'irServices', 'csServices'];
const CREDIT_GROUPS = ['simple', 'simpleRegular', 'regular'];
function failInput(path, message) {
  const error = new TypeError(`${path.join('.')}: ${message}`);
  error.issues = [{ path, message }];
  throw error;
}
function strictObject(value, keys, path = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) failInput(path, 'Informe um objeto válido.');
  for (const key of Object.keys(value)) if (!keys.includes(key)) failInput([...path, key], 'Campo não reconhecido.');
  for (const key of keys) if (!Object.hasOwn(value, key)) failInput([...path, key], 'Campo obrigatório.');
}
function checkNumber(value, max, path) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) failInput(path, `Informe um número entre 0 e ${max}.`);
}
function checkSalesNumber(value, path) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > VALUE_LIMIT) {
    failInput(path, `Informe um número entre -${VALUE_LIMIT} e ${VALUE_LIMIT}.`);
  }
}
function checkChoices(input) {
  for (const [key, values] of [['year', [2027, 2028]], ['salesAnnex', [1, 2]], ['serviceAnnex', [3, 4, 5]]]) {
    if (!values.includes(input[key])) failInput([key], 'Opção inválida.');
  }
}
/** Derived by the monthly adapter, never copied from an editable draft or client result. */
function parseRevenueContext(value) {
  const hasPositiveRevenue=value!=null&&Object.hasOwn(value,'positiveRevenueCents');
  strictObject(value,['version','method','revenueCents','sourceMonths',...(hasPositiveRevenue?['positiveRevenueCents']:[])],['revenueContext']);
  if(value.version!==REVENUE_CONTEXT_VERSION||value.method!=='ACTUAL_REPORT_MONTHS')failInput(['revenueContext'],'Contexto da receita inválido.');
  if(!Number.isSafeInteger(value.revenueCents))failInput(['revenueContext','revenueCents'],'Receita do período inválida.');
  if(hasPositiveRevenue&&(!Number.isSafeInteger(value.positiveRevenueCents)||value.positiveRevenueCents<Math.max(0,value.revenueCents)))failInput(['revenueContext','positiveRevenueCents'],'A soma das receitas positivas do período é inválida.');
  if(!Array.isArray(value.sourceMonths)||value.sourceMonths.length<1||value.sourceMonths.length>12||
      value.sourceMonths.some(month=>typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))||
      new Set(value.sourceMonths).size!==value.sourceMonths.length)failInput(['revenueContext','sourceMonths'],'Competências da receita inválidas.');
  return {...value,sourceMonths:[...value.sourceMonths]};
}
/** New choices never mutate an older draft or normalize its request hash. */
export function defaultDifalPolicy() {
  return {version:DIFAL_POLICY_VERSION,enabled:{pure:true,hybrid:true,presumed:false,actual:false},
    operations:{pure:{entry:true,exit:false},hybrid:{entry:true,exit:false}}};
}
/** An explicit election made before regular regimes could be selected applies to both regular scenarios. */
export function outgoingDifalRegimes(policy) {
  return policy?.outgoingChoice === 'INCLUDE' ? policy.outgoingRegimes ?? OUTGOING_DIFAL_REGIMES : [];
}
export function parseDifalPolicy(value) {
  const current=value?.version===DIFAL_POLICY_VERSION;
  const keys=['version','enabled'];
  if(current)keys.push('operations');
  if(current&&Object.hasOwn(value,'outgoingChoice'))keys.push('outgoingChoice');
  if(current&&Object.hasOwn(value,'outgoingRegimes'))keys.push('outgoingRegimes');
  strictObject(value,keys,['difalPolicy']);
  if(!current&&value.version!==LEGACY_DIFAL_POLICY_VERSION)failInput(['difalPolicy','version'],'Versão das opções de DIFAL inválida.');
  strictObject(value.enabled,REGIME_IDS,['difalPolicy','enabled']);
  for(const id of REGIME_IDS)if(typeof value.enabled[id]!=='boolean')failInput(['difalPolicy','enabled',id],'Escolha incluir ou excluir o DIFAL.');
  const policy={version:value.version,enabled:Object.fromEntries(REGIME_IDS.map(id=>[id,value.enabled[id]]))};
  if(current){
    if(Object.hasOwn(value,'outgoingChoice')){
      if(!['INCLUDE','EXCLUDE'].includes(value.outgoingChoice))failInput(['difalPolicy','outgoingChoice'],'Escolha gerar ou não gerar o DIFAL de saída.');
      policy.outgoingChoice=value.outgoingChoice;
    }
    if(Object.hasOwn(value,'outgoingRegimes')){
      const ids=value.outgoingRegimes;
      if(!Array.isArray(ids)||ids.some(id=>!OUTGOING_DIFAL_REGIMES.includes(id))||new Set(ids).size!==ids.length||
         (ids.length?policy.outgoingChoice!=='INCLUDE':policy.outgoingChoice!=='EXCLUDE'))
        failInput(['difalPolicy','outgoingRegimes'],'Escolha Lucro Presumido, Lucro Real ou Não gerar para o DIFAL de saída.');
      policy.outgoingRegimes=OUTGOING_DIFAL_REGIMES.filter(id=>ids.includes(id));
    }
    for(const id of ['presumed','actual'])if(value.enabled[id])failInput(['difalPolicy','enabled',id],'A opção de antecipação de compras corresponde ao Simples Puro e Híbrido.');
    strictObject(value.operations,DIFAL_REGIME_IDS,['difalPolicy','operations']);
    for(const id of DIFAL_REGIME_IDS){
      strictObject(value.operations[id],DIFAL_OPERATIONS,['difalPolicy','operations',id]);
      for(const operation of DIFAL_OPERATIONS)if(typeof value.operations[id][operation]!=='boolean')failInput(['difalPolicy','operations',id,operation],'Escolha incluir ou excluir o DIFAL de entrada e de saída.');
    }
    policy.operations=Object.fromEntries(DIFAL_REGIME_IDS.map(id=>[id,Object.fromEntries(DIFAL_OPERATIONS.map(operation=>[operation,value.operations[id][operation]]))]));
  }
  return policy;
}
/** Upgrade only for a new calculation or editable copy; immutable snapshots keep their original policy. */
export function upgradeDifalPolicy(value) {
  const current=defaultDifalPolicy();
  if(value===undefined)return current;
  const policy=parseDifalPolicy(value);
  if(policy.version===DIFAL_POLICY_VERSION){
    if(policy.outgoingChoice!==undefined){
      policy.outgoingRegimes=[...outgoingDifalRegimes(policy)];
      for(const id of DIFAL_REGIME_IDS)policy.operations[id].exit=false;
    }
    return policy;
  }
  for(const id of DIFAL_REGIME_IDS){current.enabled[id]=policy.enabled[id];current.operations[id].exit=true;}
  return current;
}
/** Potential application, independent of the source amount (pending lines can have zero). */
export function resolveDifalApplication({policy,regimeId,rbt12,icmsOutside=false,outgoingDifalEligible=false}) {
  if(!REGIME_IDS.includes(regimeId))failInput(['regimeId'],'Regime inválido para as opções de DIFAL.');
  const simple=DIFAL_REGIME_IDS.includes(regimeId);
  if(rbt12!==null&&(simple||rbt12!=null))checkNumber(rbt12,VALUE_LIMIT,['rbt12']);
  if(typeof icmsOutside!=='boolean')failInput(['icmsOutside'],'Informe uma opção válida.');
  const selected=upgradeDifalPolicy(policy);
  const salesDifal=!simple&&outgoingDifalEligible===true&&outgoingDifalRegimes(selected).includes(regimeId);
  const enabled=simple?selected.enabled[regimeId]:salesDifal;
  const operations={entry:simple&&selected.operations[regimeId].entry,exit:salesDifal};
  const reason=!simple?(salesDifal?'ENABLED':outgoingDifalEligible?'USER_EXCLUDED':'NOT_APPLICABLE'):rbt12===null?'MISSING_RBT12':icmsOutside?'ICMS_OUTSIDE_DAS':!enabled?'USER_EXCLUDED':!operations.entry?'NO_OPERATIONS':'ENABLED';
  const blocked=reason==='MISSING_RBT12'||reason==='ICMS_OUTSIDE_DAS';
  const purchaseAnticipation=simple&&selected.enabled[regimeId]&&operations.entry&&!blocked;
  const included=salesDifal?'Incluído: DIFAL de saída nas vendas elegíveis.':'Incluído: DIFAL de entrada (antecipação das compras elegíveis). DIFAL de saída desativado.';
  const message={NOT_APPLICABLE:'Não se aplica: antecipação das compras somente no Simples Puro e Híbrido.',MISSING_RBT12:'Aplicação da entrada pendente no Simples: RBT12 não informada. A referência dos documentos permanece preservada.',ICMS_OUTSIDE_DAS:'Zerado automaticamente: ICMS fora do DAS.',USER_EXCLUDED:'Excluído deste cenário por escolha do usuário.',NO_OPERATIONS:'Antecipação das compras não selecionada. DIFAL de saída desativado.',ENABLED:included}[reason];
  return {version:DIFAL_POLICY_VERSION,enabled,operations,blocked,reason,message,rbt12:rbt12??null,icmsOutside,salesDifal,outgoingDisabled:!salesDifal,purchaseAnticipation};
}
function parseTaxInput(input) {
  // Optional only for requests created before financial accounts were introduced.
  const financial = FINANCIAL_VALUE_FIELDS.filter(key=>Object.hasOwn(input||{},key));
  for(const key of financial)checkNumber(input[key],VALUE_LIMIT,[key]);
  const hasDifal = input != null && Object.hasOwn(input, 'difalMonthly');
  const hasAnticipation = input != null && Object.hasOwn(input, 'icmsAnticipation');
  const hasDifalPolicy=input!=null&&Object.hasOwn(input,'difalPolicy');
  const hasRevenueContext=input!=null&&Object.hasOwn(input,'revenueContext');
  const hasIcmsOperations=input!=null&&Object.hasOwn(input,'icmsOperations');
  const hasRegimeSelection=input!=null&&Object.hasOwn(input,'regimeSelection');
  const hasRental=input!=null&&Object.hasOwn(input,'issExemptRentalRevenue');
  const regimeSelection=hasRegimeSelection?parseRegimeSelection(input.regimeSelection):undefined;
  const needsRbt12=requiresSimplesReference(regimeSelection);
  strictObject(input, [...financial,...TAX_AMOUNT_FIELDS.filter(key=>key!=='rbt12'||needsRbt12||Object.hasOwn(input,'rbt12')), 'year', 'salesAnnex', 'serviceAnnex', 'icmsOutside', 'rates', 'credits', ...(hasDifal ? ['difalMonthly'] : []), ...(hasAnticipation ? ['icmsAnticipation'] : []),...(hasDifalPolicy?['difalPolicy']:[]),...(hasRevenueContext?['revenueContext']:[]),...(hasIcmsOperations?['icmsOperations']:[]),...(hasRegimeSelection?['regimeSelection']:[]),...(hasRental?['issExemptRentalRevenue']:[])]);
  const icmsOperations=hasIcmsOperations?parseIcmsOperations(input.icmsOperations):null;
  const revenueContext=hasRevenueContext?parseRevenueContext(input.revenueContext):null;
  const difalPolicy=hasDifalPolicy?parseDifalPolicy(input.difalPolicy):null;
  if (hasDifal) checkNumber(input.difalMonthly, VALUE_LIMIT, ['difalMonthly']);
  if (hasAnticipation) {
    strictObject(input.icmsAnticipation, ['version', 'monthlyCents'], ['icmsAnticipation']);
    if (input.icmsAnticipation.version !== ICMS_ANTICIPATION_VERSION) failInput(['icmsAnticipation','version'], 'Versão da antecipação de ICMS inválida.');
    checkNumber(input.icmsAnticipation.monthlyCents, VALUE_LIMIT * 100, ['icmsAnticipation','monthlyCents']);
    if (!Number.isSafeInteger(input.icmsAnticipation.monthlyCents) || !Number.isSafeInteger(input.icmsAnticipation.monthlyCents * MONTHS)) failInput(['icmsAnticipation','monthlyCents'], 'A antecipação exige centavos inteiros dentro do limite seguro.');
  }
  checkChoices(input);
  if (typeof input.icmsOutside !== 'boolean') failInput(['icmsOutside'], 'Informe uma opção válida.');
  for (const key of TAX_AMOUNT_FIELDS) if(key!=='rbt12'||needsRbt12||input[key]!=null){
    if(key==='rbt12'&&input[key]===null)continue;
    if(key==='salesRevenue')checkSalesNumber(input[key],[key]);else checkNumber(input[key], VALUE_LIMIT, [key]);
  }
  if(hasRental){
    checkNumber(input.issExemptRentalRevenue,VALUE_LIMIT,['issExemptRentalRevenue']);
    if(input.issExemptRentalRevenue>input.serviceRevenue)failInput(['issExemptRentalRevenue'],'A locação sem ISS não pode exceder a receita de serviços informada.');
  }
  strictObject(input.rates, RATE_FIELDS, ['rates']);
  for (const key of RATE_FIELDS) checkNumber(input.rates[key], 1, ['rates', key]);
  if(icmsOperations&&input.rates.icms!==icmsOperations.internalRatePercent/100)failInput(['rates','icms'],'A taxa interna diverge da premissa de ICMS capturada nas operações.');
  strictObject(input.credits, CREDIT_GROUPS, ['credits']);
  if (input.simpleRegularPurchases > input.simplePurchases) failInput(['simpleRegularPurchases'], 'Esta parcela já está nas compras do Simples e não pode exceder seu total.');
  const purchases = { simple: Math.max(0, input.simplePurchases - input.simpleRegularPurchases), simpleRegular: input.simpleRegularPurchases, regular: input.regularPurchases };
  for (const key of CREDIT_GROUPS) {
    const group = input.credits[key];
    strictObject(group, ['base', 'cbsRate', 'ibsRate'], ['credits', key]);
    checkNumber(group.base, VALUE_LIMIT, ['credits', key, 'base']);
    checkNumber(group.cbsRate, 1, ['credits', key, 'cbsRate']);
    checkNumber(group.ibsRate, 1, ['credits', key, 'ibsRate']);
    if (group.base > purchases[key]) failInput(['credits', key, 'base'], 'A base elegível não pode superar as compras deste grupo. Informe 0 se não houver crédito.');
    if (group.base * (group.cbsRate + group.ibsRate) > purchases[key] + 1e-8) failInput(['credits', key, 'cbsRate'], 'O crédito combinado de CBS e IBS não pode exceder as compras do grupo.');
  }
  return { ...input,rbt12:needsRbt12?input.rbt12:null,...(hasRegimeSelection?{regimeSelection}:{}),...(hasIcmsOperations?{icmsOperations}:{}),...(hasRevenueContext?{revenueContext}:{}),...(hasDifalPolicy?{difalPolicy}:{}), ...(hasAnticipation ? {icmsAnticipation: {...input.icmsAnticipation}} : {}), rates: { ...input.rates }, credits: Object.fromEntries(CREDIT_GROUPS.map(key => [key, { ...input.credits[key] }])) };
}
export const taxInputSchema = Object.freeze({
  parse: parseTaxInput,
  safeParse(input) { try { return { success: true, data: parseTaxInput(input) }; } catch (error) { return { success: false, error }; } },
});


const currency = (value)=>value.toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL',
        maximumFractionDigits: 2
    });
const percent = (value)=>`${(value * 100).toLocaleString('pt-BR', {
        maximumFractionDigits: 6
    })}%`;
const positive = (value)=>Math.max(0, value);
const cleanZero = (value)=>Object.is(value, -0) ? 0 : value;
/** DRE debits are negative. Only credits applied to that tax reduce its settlement. */
export function postedTaxes(dre) {
    return sumPosted([-dre.das,-dre.cbsDebit,-dre.ibsDebit,-dre.icmsNet,-dre.iss,
        -(dre.difal??0),-(dre.icmsAnticipation??0),-dre.payroll,-dre.irpj,-dre.csll,-dre.cbsUsed,-dre.ibsUsed]);
}
/** Scale the monthly settlement only after allocating the posted cents. */
function annualSettlement(debit, potential, {icms = false} = {}) {
    debit = positive(debit);
    // Only ICMS is capped by the output debit. The same purchase credit
    // enters every CBS/IBS comparison, including a month with no sales.
    const used = icms ? Math.min(debit, potential) : potential;
    const monthly = {
        debit,
        potential,
        used,
        due: debit - used,
        ...(icms ? {balance: potential - used} : {})
    };
    return Object.fromEntries(Object.entries(monthly).map(([key, cents]) => [key, cents * MONTHS / 100]));
}
// Keep the rates and the CBS/IBS divisor exact up to the single monthly DAS
// posting. In particular, do not round the effective rate or its shares.
function dasRates(annex,index,rbt12,insideSixth) {
    const band=TAX_BANDS[annex][index],service=annex>=3,cap=decimal(DAS_ISS_CAP);
    const effectiveFor=row=>row?positiveDecimal(sub(decimal(row.nominal),div(decimal(row.deduction),decimal(rbt12)))):zero();
    const effective=effectiveFor(band),localShare=mul(effective,decimal(band?.localShare??0));
    const limit=share=>service&&compare(share,cap)>0?cap:share;
    const fifth=TAX_BANDS[annex][4];
    const supplement=insideSixth?limit(mul(effectiveFor(fifth),decimal(fifth.localShare))):zero();
    const capped=(annex===3||annex===4)&&index===4&&compare(localShare,cap)>0;
    const federal=capped?sub(effective,cap):effective;
    const cbs=mul(federal,decimal(capped?(annex===3 ? .232 : .3627):band?.cbsShare??0));
    const ibs=mul(federal,decimal(capped?(annex===3 ? .0026 : .004):band?.ibsShare??0));
    return {effective,capped,cbs,ibs,local:plus(limit(localShare),supplement),gross:plus(effective,supplement)};
}
// Scoped Jan-Sep 2026 management scenario: documented annual revenue remains
// below the local sublimit. CGSN 140/2018 art. 22 §5 and SC Cosit 35/2022:
// keep the real RBT12 and use the last band, not RBA as a substitute divisor.
function lastBandFor831(input,companyCode) {
    const context=input.revenueContext;
    return String(companyCode??'').trim()==='831'&&input.year===2027&&
      input.salesAnnex===1&&input.serviceRevenue===0&&!input.icmsOutside&&
      input.rbt12>SIMPLES_LIMIT&&context?.method==='ACTUAL_REPORT_MONTHS'&&
      context.sourceMonths.join(',')==='2026-01,2026-02,2026-03,2026-04,2026-05,2026-06,2026-07,2026-08,2026-09'&&
      context.revenueCents>0&&(context.positiveRevenueCents??context.revenueCents)<=SUBLIMIT*100;
}
function diagnoseSimples(input, revenue, companyCode) {
    const context=input.revenueContext;
    const sourceMonths=context?[...context.sourceMonths]:[];
    const revenueReference=context?context.revenueCents/100:revenue;
    const revenueBasis=context?'ACTUAL_REPORT_MONTHS':'AVERAGE_X12';
    const completeYear=sourceMonths.length===12&&new Set(sourceMonths.map(month=>month.slice(0,4))).size===1;
    const referenceLabel=context?'A receita considerada no período':'A projeção de receita em 12 meses';
    let statusCode='READY',available=true;
    let message=input.icmsOutside?'Cálculo disponível com ICMS/ISS fora do DAS, conforme a premissa informada.':'Cálculo disponível com ICMS/ISS no DAS, conforme as premissas informadas.';
    let action='Confira enquadramento, atividade, receita do ano-calendário e demais condições antes de usar o resultado fiscalmente.';
    if(input.rbt12===null){
      statusCode='MISSING_RBT12';available=false;
      message='RBT12 não informada. O cálculo deste cenário do Simples está pendente.';
      action='Se desejar calcular o Simples, informe a RBT12 manualmente ou importe o PDF do PGDAS-D. A análise e os demais regimes podem continuar sem esse documento.';
    }else if(input.rbt12>SIMPLES_LIMIT&&!lastBandFor831(input,companyCode)){
      statusCode='RATE_TABLE_EXCEEDED';available=false;
      message=`A RBT12 de ${currency(input.rbt12)} supera a faixa de R$ 4.800.000 suportada neste modelo. Isso não confirma exclusão do Simples Nacional.`;
      action='Confira RBA, RBAA, mercados interno/externo e a regra de cálculo além da última faixa. O modelo não aplica automaticamente essa apuração especial.';
    }else if(revenueReference>SIMPLES_LIMIT){
      statusCode='REVENUE_REVIEW_REQUIRED';available=false;
      message=`${referenceLabel} de ${currency(revenueReference)} supera a referência de R$ 4.800.000. A data e os efeitos de eventual exclusão precisam de análise específica.`;
      action='Confira a receita por ano-calendário e mercado, início de atividade e percentual de excesso. O total considerado não substitui essa análise.';

    }else if(lastBandFor831(input,companyCode)){
      message='Cálculo gerencial pela sexta faixa, preservando a RBT12 real e a receita acumulada de janeiro a setembro. Confira a RBA/RBAA e a permanência no regime (art. 22, § 5º, Res. CGSN 140/2018).';
    }else if(revenue===0){
      statusCode='ZERO_REVENUE';message='Cálculo disponível com receita zero; custos e despesas permanecem considerados.';
    }else if(revenue<0){
      statusCode='NEGATIVE_REVENUE';message='Cálculo disponível com receita negativa após devoluções; valores, custos e despesas permanecem considerados.';
    }
    return {version:SIMPLES_DIAGNOSTIC_VERSION,available,statusCode,message,action,rbt12:input.rbt12,
      federalLimit:SIMPLES_LIMIT,sublimit:SUBLIMIT,revenueReference,revenueBasis,sourceMonths,
      coveredMonths:context?sourceMonths.length:MONTHS,completeYear,icmsOutside:input.icmsOutside,eligibilityVerified:false,
      assumptions:[
        'RBT12 define a faixa de cálculo. Receita do período, RBT12 e receita acumulada no ano-calendário (RBA/RBAA) são bases diferentes.',
        'O modelo não confirma enquadramento nem datas de exclusão. Receita de cada mercado, início de atividade, vedações e efeitos do excesso exigem conferência.',
        ...(context&&!completeYear?['O período não cobre um ano-calendário completo. Meses ausentes não são presumidos como zero nem projetados.']:[])
      ]};
}
const DRE_LABELS = {
    services: 'Receita de serviços',
    sales: 'Receita de vendas',
    revenue: 'Receita total utilizada',
    das: 'DAS',
    cbsDebit: 'Débito de CBS',
    ibsDebit: 'Débito de IBS',
    icmsNet: 'ICMS líquido fora do DAS',
    iss: 'ISS fora do DAS',
    difal: 'DIFAL de saída — desativado',
    icmsAnticipation: 'Antecipação de ICMS',
    netRevenue: 'Receita líquida',
    cmvSimple: 'Compras/CMV de optantes',
    cmvRegular: 'Compras/CMV de não optantes',
    cmv: 'CMV total',
    cbsUsed: 'Crédito de CBS nas compras',
    ibsUsed: 'Crédito de IBS nas compras',
    grossProfit: 'Lucro bruto',
    salaries: 'Salários',
    benefits: 'FGTS e benefícios',
    payroll: 'Encargos adicionais',
    personnel: 'Pessoal e encargos',
    administrative: 'Despesas administrativas',
    rent: 'Aluguel',
    cards: 'Cartões e vendas',
    ebitda: 'Resultado operacional (EBITDA)',
    financialResult: 'Despesas/Receitas financeiras',
    financialIncome: 'Receitas financeiras',
    financialExpenses: 'Despesas financeiras',
    preTax: 'Resultado antes de IRPJ/CSLL',
    irpj: 'IRPJ',
    csll: 'CSLL',
    netProfit: 'Resultado líquido',
    icmsUsed: 'Crédito ICMS já abatido (informativo)',
    icmsBalance: 'Saldo credor ICMS (informativo)'
};
export function calculateTax(rawInput) {
    return calculateTaxWithIssRounding(rawInput,0);
}

function calculateTaxWithIssRounding(rawInput, issRoundingCents, outgoingDifalEligible=false, companyCode=null) {
    const input = taxInputSchema.parse(rawInput);
    const regimeSelection=resolveRegimeSelection(input.regimeSelection),hasSimples=requiresSimplesReference(regimeSelection);
    const icmsProjection=input.icmsOperations?projectIcmsOperations(input.icmsOperations,{salesRevenueCents:Math.round(input.salesRevenue*100),regularPurchasesCents:Math.round(input.regularPurchases*100)}):null;
    if(icmsProjection)for(const key of ['grossDebitCents','returnDebitReductionCents','unflooredDebitCents','debitFloorAdjustmentCents','debitCents','potentialCents','purchaseCreditCents']){
      if(!Number.isSafeInteger(icmsProjection[key]*MONTHS))failInput(['icmsOperations'],'O ICMS da projeção excede o limite seguro.');
    }
    const applyOutgoing=outgoingDifalEligible&&outgoingDifalRegimes(input.difalPolicy).some(id=>regimeSelection.selected.includes(id));
    const annualDifal=applyOutgoing?Math.round(input.difalMonthly*100)*MONTHS/100:0;
    const outgoingDescription=applyOutgoing?OUTGOING_DIFAL_ESTIMATE_MESSAGE:
      outgoingDifalEligible?'O DIFAL de saída não foi incluído nesta análise.':OUTGOING_DIFAL_MESSAGE;
    const hasAnticipation = Object.hasOwn(input, 'icmsAnticipation');
    const missingRbt12=hasSimples&&input.rbt12===null;
    const anticipationBlocked = missingRbt12 || input.icmsOutside;
    const annualAnticipation = hasAnticipation && !anticipationBlocked ? input.icmsAnticipation.monthlyCents * MONTHS / 100 : 0;
    const difalPolicy=upgradeDifalPolicy(input.difalPolicy);
    if(!applyOutgoing)for(const id of DIFAL_REGIME_IDS)difalPolicy.operations[id].exit=false;
    const difalApplications=Object.fromEntries(regimeSelection.selected.map(regimeId=>[regimeId,resolveDifalApplication({policy:difalPolicy,regimeId,rbt12:input.rbt12,icmsOutside:input.icmsOutside,outgoingDifalEligible})]));
    const memory = [];
    const warnings = [];
    const add = (id, section, label, formula, value, unit = 'currency')=>{
        if(!regimeMemoryApplies(id,regimeSelection,false,applyOutgoing))return;
        memory.push({
            id,
            section,
            label,
            formula,
            value: typeof value === 'number' ? cleanZero(value) : value,
            unit
        });
    };
    const warn = (code, severity, title, detail)=>regimeWarningApplies(code,regimeSelection,applyOutgoing)&&warnings.push({
            code,
            severity,
            title,
            detail
        });
    const annual = {
        services: input.serviceRevenue * MONTHS,
        sales: input.salesRevenue * MONTHS,
        cmvSimple: input.simplePurchases * MONTHS,
        cmvRegular: input.regularPurchases * MONTHS,
        salaries: input.salaries * MONTHS,
        benefits: input.benefits * MONTHS,
        administrative: input.adminExpenses * MONTHS,
        rent: input.rent * MONTHS,
        cards: input.cardExpenses * MONTHS,
        financialResult: ((input.financialIncome ?? 0) - (input.financialExpenses ?? 0)) * MONTHS
    };
    const revenue = annual.services + annual.sales;
    // The financial result keeps returns and losses. A negative assessment base
    // does not create a negative tax, an automatic refund or cross-month credit.
    const taxableSales = positive(annual.sales), taxableRevenue = positive(revenue);
    const simplesDiagnostic=hasSimples?diagnoseSimples(input,revenue,companyCode):null;
    if(simplesDiagnostic&&input.icmsOutside&&icmsProjection&&!icmsProjection.available){
      const previous=simplesDiagnostic.available?'':simplesDiagnostic.message+' ';
      if(simplesDiagnostic.available)simplesDiagnostic.statusCode='ICMS_OPERATIONS_PENDING';
      simplesDiagnostic.available=false;
      simplesDiagnostic.message=previous+icmsProjection.status;
      simplesDiagnostic.action='Confira natureza, UF da empresa e UF da contraparte nos relatórios para completar o ICMS fora do DAS. '+simplesDiagnostic.action;
    }
    const revenueReference=input.revenueContext?input.revenueContext.revenueCents/100:revenue;
    const cmv = annual.cmvSimple + annual.cmvRegular;
    const operational = revenue - cmv - annual.salaries - annual.benefits - annual.administrative - annual.rent - annual.cards;
    add('year', 'Premissas', 'Ano do cenário', hasSimples?'Partilhas do Simples válidas para 2027 e 2028.':'Ano das premissas do cenário gerencial.', input.year, 'number');
    add('months', 'Premissas', 'Horizonte da projeção', 'Um mês informado repetido em 12 meses, com quatro estimativas trimestrais de IRPJ/CSLL; não substitui os valores efetivos por competência.', MONTHS, 'number');
    add('rbt12', 'Premissas', 'RBT12', missingRbt12?'Referência opcional não informada; não equivale a zero nem à receita mensal multiplicada por doze.':'Receita total efetiva dos últimos 12 meses informada pelo usuário; separada da projeção.', missingRbt12?'Não informada':input.rbt12,missingRbt12?'text':'currency');
    add('sublimit', 'Premissas', 'Sublimite de referência', 'Referência preventiva para ICMS/ISS fora do DAS.', SUBLIMIT);
    add('simplesLimit', 'Premissas', 'Limite do Simples', 'Limite de referência do modelo.', SIMPLES_LIMIT);
    add('simples.revenueReference','Simples Nacional',input.revenueContext?'Receita considerada no período':'Receita anual projetada de referência',input.revenueContext?'Soma das receitas de cada competência informada, após devoluções e ajustes do cenário. Não é cada mês multiplicado por 12 nem confirmação de RBA fiscal.':'Receita mensal × 12, identificada como projeção; não substitui RBA/RBAA para enquadramento.',revenueReference);
    if(simplesDiagnostic){
      add('simples.diagnostic','Simples Nacional','Condição do cálculo do Simples','A disponibilidade informa se o modelo suporta o cálculo; não confirma elegibilidade fiscal.',simplesDiagnostic.message,'text');
      add('simples.action','Simples Nacional','Conferência necessária',simplesDiagnostic.statusCode,simplesDiagnostic.action,'text');
    }else add('revenue.reference','Premissas',input.revenueContext?'Receita considerada no período':'Receita anual projetada de referência',input.revenueContext?'Soma das receitas das competências informadas, após devoluções e ajustes do cenário.':'Receita mensal × 12; projeção gerencial.',revenueReference);
    add('outside', 'Premissas', 'ICMS e ISS fora do DAS', 'Situação informada pelo usuário; alerta de sublimite não altera a opção automaticamente.', input.icmsOutside ? 'Sim' : 'Não', 'text');
    const rateLabels = {
        cbs: 'CBS de saída (hipótese)',
        ibs: 'IBS de saída (hipótese)',
        icms: 'ICMS padrão da simulação',
        iss: 'ISS fora do DAS',
        payroll: 'Encargos LP/LR',
        irSales: 'Presunção IRPJ vendas',
        csSales: 'Presunção CSLL vendas',
        irServices: 'Presunção IRPJ serviços',
        csServices: 'Presunção CSLL serviços'
    };
    for (const key of Object.keys(rateLabels))add(`rate.${key}`, 'Premissas', rateLabels[key], 'Percentual informado, armazenado como fração decimal.', input.rates[key], 'percent');
    const selectedReduction = CBS_IBS_OPTIONS.find(({percent}) =>
      input.rates.cbs === Math.round(DEFAULT_RATES.cbs * percent * 1e6) / 1e8 &&
      input.rates.ibs === Math.round(DEFAULT_RATES.ibs * percent * 1e6) / 1e8);
    if (selectedReduction) add('rate.cbsIbsReduction', 'Premissas', 'Redução de CBS/IBS na receita',
      `Parcela reduzida da referência CBS ${percent(DEFAULT_RATES.cbs)} e IBS ${percent(DEFAULT_RATES.ibs)}. O divisor e os débitos usam as alíquotas efetivas da seleção.`,
      (100 - selectedReduction.percent) / 100, 'percent');
    for (const key of Object.keys(annual))add(`annual.${key}`, 'Valores anuais', DRE_LABELS[key], `${currency(annual[key] / MONTHS)} por mês × ${MONTHS}`, annual[key]);
    add('annual.revenue', 'Valores anuais', 'Receita total anual', 'Receita anual de serviços + receita anual de vendas', revenue);
    add('taxable.sales', 'Bases de cálculo', 'Base não negativa de vendas', 'Máximo(0; receita de vendas após devoluções). O saldo negativo permanece na DRE; não cria restituição automática.', taxableSales);
    add('taxable.revenue', 'Bases de cálculo', 'Receita de operações antes das exclusões', 'Máximo(0; vendas após devoluções + serviços), antes de extrair CBS/IBS e excluir ICMS e ISS.', taxableRevenue);
    add('annual.cmv', 'Valores anuais', 'CMV total anual', 'CMV de optantes + CMV de não optantes; a parcela SN regular não é somada outra vez.', cmv);
    add('annual.operational', 'Valores anuais', 'Resultado antes de tributos e encargos', 'Receita − CMV − salários − benefícios − outras despesas (incluem aluguel) − cartões', operational);
    add('difal.annual', 'Tributos e encargos', 'DIFAL de saída', outgoingDescription, annualDifal);
    if (hasAnticipation) {
      add('icmsAnticipation.rate', 'Antecipação de ICMS', 'Percentual sobre compras interestaduais', 'Premissa gerencial aplicada às compras elegíveis do relatório de origem.', .0732, 'percent');
      add('icmsAnticipation.annual', 'Antecipação de ICMS', 'Referência anual da antecipação antes da opção por regime', missingRbt12?'A aplicação no Simples depende da RBT12; o valor importado permanece identificado na origem.':anticipationBlocked ? 'Zero: ICMS fora do DAS, conforme a situação explicitamente informada.' : 'Antecipação mensal importada × 12; a dedução depende da opção de cada cenário Simples, sem crédito adicional.', missingRbt12?'Não calculada':annualAnticipation,missingRbt12?'text':'currency');
      add('icmsAnticipation.status', 'Antecipação de ICMS', 'Condição da antecipação de ICMS', 'RBT12 define a faixa do Simples, não o impedimento por sublimite. A entrada respeita as compras elegíveis e a situação informada do ICMS.', missingRbt12?'Pendente: RBT12 não informada.':anticipationBlocked ? 'Não aplicada: ICMS fora do DAS.' : 'Disponível sem bloqueio automático por RBT12; a opção de cada cenário determina a inclusão.', 'text');
    }
    const groupNames = {
        simple: 'Simples com CBS/IBS no DAS',
        simpleRegular: 'Simples com CBS/IBS no regime regular',
        regular: 'Não optantes pelo Simples'
    };
    const groupPurchases = {
        simple: input.simplePurchases - input.simpleRegularPurchases,
        simpleRegular: input.simpleRegularPurchases,
        regular: input.regularPurchases
    };
    const purchaseIcmsPending = Boolean(icmsProjection?.source.purchases.pendingLines && input.credits.regular.base > 0);
    const purchaseCreditPending = purchaseIcmsPending && (input.credits.regular.cbsRate > 0 || input.credits.regular.ibsRate > 0);
    const monthlyPurchaseIcms = icmsProjection ? icmsProjection.purchaseCreditCents / 100 : localTaxAmount(input.regularPurchases, input.rates.icms);
    let monthlyCbsCreditCents = 0;
    let monthlyIbsCreditCents = 0;
    for (const key of [
        'simple',
        'simpleRegular',
        'regular'
    ]){
        const group = input.credits[key];
        const purchase = consumptionPurchase(group, groupPurchases[key], key === 'regular' ? monthlyPurchaseIcms : 0);
        const cbs = purchase.cbs * MONTHS;
        const ibs = purchase.ibs * MONTHS;
        monthlyCbsCreditCents += Math.round(purchase.cbs * 100);
        monthlyIbsCreditCents += Math.round(purchase.ibs * 100);
        add(`group.${key}.purchases`, 'Compras e créditos', `${groupNames[key]} — compras mensais`, key === 'simple' ? 'Compras de optantes − parcela de optantes no regime regular' : 'Valor mensal informado; parcela SN regular já incluída nas compras de optantes.', groupPurchases[key]);
        add(`group.${key}.base`, 'Compras e créditos', `${groupNames[key]} — base elegível mensal`, 'Base mensal informada, limitada às compras do grupo. Não implica que todo CMV gere crédito.', group.base);
        add(`group.${key}.icmsExcluded`, 'Compras e créditos', `${groupNames[key]} — ICMS excluído da base mensal`,
          'ICMS das compras do grupo × parcela elegível das compras, limitado à base. Compras do Simples não têm ICMS destacado nesta composição.', purchase.icmsExcluded);
        add(`group.${key}.netBase`, 'Compras e créditos', `${groupNames[key]} — valor líquido mensal das compras elegíveis`,
          '(Compra elegível − ICMS proporcional da compra) ÷ (1 + CBS + IBS do grupo fornecedor). O valor líquido é arredondado em centavos.', purchase.base);
        add(`group.${key}.cbsRate`, 'Compras e créditos', `${groupNames[key]} — taxa creditável CBS`, 'Percentual creditável informado para este grupo.', group.cbsRate, 'percent');
        add(`group.${key}.ibsRate`, 'Compras e créditos', `${groupNames[key]} — taxa creditável IBS`, 'Percentual creditável informado para este grupo.', group.ibsRate, 'percent');
        add(`group.${key}.cbs`, 'Compras e créditos', `${groupNames[key]} — crédito CBS anual`, `Crédito mensal arredondado sobre ${currency(purchase.base)} × ${percent(group.cbsRate)}, repetido em ${MONTHS} meses.`, cbs);
        add(`group.${key}.ibs`, 'Compras e créditos', `${groupNames[key]} — crédito IBS anual`, `Crédito mensal arredondado sobre ${currency(purchase.base)} × ${percent(group.ibsRate)}, repetido em ${MONTHS} meses.`, ibs);
    }
    const monthlyIcmsCents=icmsProjection?.debitCents??Math.round(localTaxAmount(positive(input.salesRevenue), input.rates.icms)*100);
    const monthlyIcms=monthlyIcmsCents/100;
    const credits = {
        icms: annualSettlement(monthlyIcmsCents,icmsProjection?.potentialCents??Math.round(monthlyPurchaseIcms*100), {icms: true})
    };
    if(icmsProjection){
      const p=icmsProjection,s=p.source,annualAmount=value=>value*MONTHS/100;
      add('icms.interstateRate','Apuração de ICMS','Alíquota interestadual do cenário','Premissa gerencial solicitada para operações com UFs confirmadas e diferentes; não substitui a alíquota da nota.',s.interstateRatePercent/100,'percent');
      add('icms.grossSales','Apuração de ICMS','Vendas brutas de mercadorias consideradas','Vendas líquidas do cenário + devoluções de venda importadas. A receita da DRE continua após devoluções.',annualAmount(p.grossSalesCents));
      add('icms.salesAdjustment','Apuração de ICMS','Ajuste de vendas na base de ICMS','Diferença manual aplicada à composição de UFs das vendas brutas de origem; não altera as devoluções.',annualAmount(p.salesAdjustmentCents));
      add('icms.purchaseCredit','Apuração de ICMS','Crédito de ICMS das compras elegíveis','Somente COMPRAS do grupo gerencial não optante, por UF: internas 18% e interestaduais 12%. Serviços 8000 excluídos.',annualAmount(p.purchaseCreditCents));
      add('icms.salesGrossDebit','Apuração de ICMS','ICMS bruto das vendas','NFC-e de saídas são internas; demais vendas usam a UF. Internas × 18% + interestaduais × 12%, por linha; ajustes manuais seguem a composição da origem.',annualAmount(p.grossDebitCents));
      add('icms.returnDebitReduction','Apuração de ICMS','Devoluções deduzidas do ICMS débito','Devoluções internas × 18% + devoluções interestaduais × 12%, por linha. Valor abatido do débito, não integra o crédito.',annualAmount(p.returnDebitReductionCents));
      add('icms.debitBeforeFloor','Apuração de ICMS','ICMS débito antes do limite zero','ICMS bruto das vendas − ICMS das devoluções. Pode ser negativo quando as devoluções superam os débitos.',annualAmount(p.unflooredDebitCents));
      add('icms.debitFloorAdjustment','Apuração de ICMS','Ajuste do débito ao mínimo zero','Valor necessário para limitar a zero o débito de cada competência. O excedente não é transferido automaticamente.',annualAmount(p.debitFloorAdjustmentCents));
      add('icms.excludedServices','Apuração de ICMS','Compras 8000 excluídas do crédito de ICMS','Serviços com prefixo 8000 permanecem no custo, sem crédito e sem antecipação de ICMS.',annualAmount(s.excludedServicePurchasesCents));
      for(const [group,label] of [['purchases','Compras elegíveis'],['salesReturns','Devoluções de venda'],['sales','Vendas brutas de origem']]){
        add(`icms.${group}.internalBase`,'Apuração de ICMS',`${label} — base interna`,'UF confirmada igual à UF da empresa; premissa de 18%.',annualAmount(s[group].internalBaseCents));
        add(`icms.${group}.interstateBase`,'Apuração de ICMS',`${label} — base interestadual`,'UFs confirmadas e diferentes; premissa de 12%.',annualAmount(s[group].interstateBaseCents));
      }
      add('icms.operationStatus','Apuração de ICMS','Condição da apuração por operações','Natureza, UF e valores vêm dos relatórios conciliados.',p.status,'text');
    }
    const taxExclusive = revenueBeforeConsumption(input);
    // Keep the original revenue in the DRE; only the ISS-taxable service portion changes.
    const rentalMonthly=input.issExemptRentalRevenue??0;
    const taxableServiceMonthly=amount(positiveDecimal(sub(decimal(input.serviceRevenue), decimal(rentalMonthly))));
    const taxableTaxExclusiveServices=revenueBeforeConsumption({...input,serviceRevenue:taxableServiceMonthly}).services;
    const postedIssCents = roundedCents(serviceIssOutsideDas(input));
    const regularMonthlyIss = decimal((postedIssCents + issRoundingCents) / 100);
    const regularIssPolicy = regularIssPolicyForCompany(companyCode);
    const excludesIssOnNetServices = regularIssPolicy === NET_SERVICES_ISS_POLICY_VERSION;
    const issExcludedFromConsumption = excludesIssOnNetServices
      ? serviceIssOutsideDas(input, taxableTaxExclusiveServices)
      : regularMonthlyIss;
    const regularAnnualIss = roundedCents(regularMonthlyIss) * MONTHS / 100;
    const pureAnnualIss = postedIssCents * MONTHS / 100;
    const regularIssFormula = '(Receita de serviços − locações sem ISS) × alíquota de ISS' +
      (issRoundingCents ? ` (${issRoundingCents>0?'+':'−'}R$ 0,01 de conciliação do período)` : '');
    const regularIssExclusionFormula = excludesIssOnNetServices
      ? '(Receita de serviços − locações sem ISS) ÷ (1 + CBS efetiva + IBS efetivo) × alíquota de ISS, arredondada na competência.'
      : regularIssFormula + '.';
    if(rentalMonthly>0)add('iss.rentalExempt','ISS e locações','Locações de bens móveis sem ISS','Naturezas 90005, 90005.001, 90005.002 e 9005002: ISS não incidente; no Simples, Anexo III deduzida a parcela do ISS (Resolução CGSN 140/2018).',rentalMonthly*MONTHS);
    const regularPayroll = roundedCents(mul(decimal(input.salaries),decimal(input.rates.payroll))) * MONTHS / 100;
    const simplePayroll = roundedCents(decimal(input.extraPayroll)) * MONTHS / 100;
    add('payroll.regular', 'Tributos e encargos', 'Encargos anuais LP/LR', `${currency(annual.salaries)} de salários × ${percent(input.rates.payroll)}`, regularPayroll);
    add('payroll.simple', 'Tributos e encargos', 'Encargos anuais fora do DAS no Simples', `${currency(input.extraPayroll)} informados por mês × ${MONTHS}`, simplePayroll);
    // CGSN 140, art. 21, sole paragraph: use R$ 1 only in the effective-rate
    // formula when verified RBT12 is zero. Actual revenue and the saved RBT12
    // remain unchanged; a missing reference (null) is still unavailable.
    const rateRbt12 = input.rbt12 === 0 ? 1 : input.rbt12;
    const bandIndex = lastBandFor831(input,companyCode) ? 5 : input.rbt12 !== null && input.rbt12 >= 0 ? TAX_BANDS[input.salesAnnex].findIndex((band)=>input.rbt12 <= band.ceiling) : -1;
    const salesBand = bandIndex >= 0 ? TAX_BANDS[input.salesAnnex][bandIndex] : null;
    const serviceBand = bandIndex >= 0 ? TAX_BANDS[input.serviceAnnex][bandIndex] : null;
    // Rental of movable property uses Anexo III without its ISS share (CGSN 140/2018).
    // When local taxes remain inside DAS in the sixth band, retain the
    // fifth-band local supplement. Only the final DAS of each month is rounded.
    const localInsideSixth=bandIndex===5&&!input.icmsOutside;
    const sales=dasRates(input.salesAnnex,bandIndex,rateRbt12,localInsideSixth);
    const services=dasRates(input.serviceAnnex,bandIndex,rateRbt12,localInsideSixth);
    const rental=dasRates(3,bandIndex,rateRbt12,localInsideSixth);
    const salesEffective=amount(sales.effective),serviceEffective=amount(services.effective);
    const salesCbsEffective=amount(sales.cbs),salesIbsEffective=amount(sales.ibs),salesIcmsEffective=amount(sales.local);
    const serviceCbsEffective=amount(services.cbs),serviceIbsEffective=amount(services.ibs),serviceIssEffective=amount(services.local);
    const cappedIII=input.serviceAnnex===3&&services.capped,cappedIV=input.serviceAnnex===4&&services.capped;
    const salesBase=decimal(positive(input.salesRevenue)),serviceBase=decimal(taxableServiceMonthly),rentalBase=decimal(rentalMonthly);
    const grossSalesDas=mul(salesBase,sales.gross);
    const grossServiceDas=plus(mul(serviceBase,services.gross),mul(rentalBase,rental.gross));
    const removedIcms=input.icmsOutside?mul(salesBase,sales.local):zero();
    const removedIss=plus(input.icmsOutside?mul(serviceBase,services.local):zero(),mul(rentalBase,rental.local));
    const salesDas=amount(grossSalesDas)*MONTHS,serviceDas=amount(grossServiceDas)*MONTHS;
    const icmsRemoved=amount(removedIcms)*MONTHS,issRemoved=amount(removedIss)*MONTHS;
    const pureDas=roundedCents(plus(sub(grossSalesDas,removedIcms),sub(grossServiceDas,removedIss)))*MONTHS/100;
    const hybridSales=positiveDecimal(taxExclusive.sales);
    const hybridSalesBase=amount(hybridSales)*MONTHS,hybridServiceBase=amount(taxExclusive.services)*MONTHS;
    const hybridRental=sub(taxExclusive.services,taxableTaxExclusiveServices);
    const hybridPortion=rate=>total([mul(hybridSales,rate(sales)),mul(taxableTaxExclusiveServices,rate(services)),mul(hybridRental,rate(rental))]);
    const residual=hybridPortion(rate=>sub(rate.gross,total([rate.cbs,rate.ibs,input.icmsOutside||rate===rental?rate.local:zero()])));
    const hybridDas=roundedCents(positiveDecimal(residual))*MONTHS/100;
    const cbsRemoved=amount(hybridPortion(rate=>rate.cbs))*MONTHS;
    const ibsRemoved=amount(hybridPortion(rate=>rate.ibs))*MONTHS;
    const hybridSection = 'DAS do Simples Híbrido';
    add('hybrid.dasSalesBase', hybridSection, 'Base de vendas do DAS Híbrido',
      'Máximo(0, vendas após devoluções) ÷ (1 + CBS efetiva + IBS efetivo).', hybridSalesBase);
    add('hybrid.dasServiceBase', hybridSection, 'Base de serviços do DAS Híbrido',
      'Receita de serviços ÷ (1 + CBS efetiva + IBS efetivo).', hybridServiceBase);
    add('hybrid.dasBase', hybridSection, 'Base de cálculo do DAS Híbrido',
      'Por atividade, receita após devoluções ÷ (1 + CBS efetiva + IBS efetivo). Vendas com saldo negativo entram com base zero no DAS.',
      hybridSalesBase + hybridServiceBase);
    // Use the local taxes of each regime, before deducting purchase credits.
    const regularBasis = consumptionRevenue(input, monthlyIcms, exact(issExcludedFromConsumption));
    const presumedRevenues = revenueAfterConsumptionDebits(input, regularBasis);
    if (regimeSelection.selected.includes('presumed')) {
      const allocation = 'Cada débito mensal de CBS e IBS das saídas é repartido entre as bases positivas de vendas e serviços. O arredondamento de cada tributo é conciliado nos serviços.';
      add('presumed.salesRevenueAfterDebits', 'Lucro Presumido', 'Receita de vendas para a presunção', 'Vendas após devoluções menos os débitos de CBS e IBS atribuídos às vendas. ' + allocation, presumedRevenues.presumedSalesRevenue * MONTHS);
      add('presumed.serviceRevenueAfterDebits', 'Lucro Presumido', 'Receita de serviços para a presunção', 'Receita de serviços menos os débitos de CBS e IBS atribuídos aos serviços. ' + allocation, presumedRevenues.presumedServiceRevenue * MONTHS);
    }
    const hybridIcms = input.icmsOutside ? decimal(monthlyIcms) : decimal(roundedCents(mul(hybridSales, sales.local)) / 100);
    const hybridIss = input.icmsOutside ? serviceIssOutsideDas(input,taxableTaxExclusiveServices) : decimal(roundedCents(mul(taxableTaxExclusiveServices, services.local)) / 100);
    const hybridAnnualIss = roundedCents(hybridIss) * MONTHS / 100;
    const hybridBasis = consumptionRevenue(input, exact(hybridIcms), exact(hybridIss));
    const hasRegularRegime = regimeSelection.selected.some(id => id === 'presumed' || id === 'actual');
    const hasHybrid = regimeSelection.selected.includes('hybrid');
    // Settle each tax in monthly cents before scaling the uniform projection.
    credits.cbs = annualSettlement(Math.round(regularBasis.cbs*100), monthlyCbsCreditCents);
    credits.ibs = annualSettlement(Math.round(regularBasis.ibs*100), monthlyIbsCreditCents);
    if (hasHybrid) {
      credits.hybridCbs = annualSettlement(Math.round(hybridBasis.cbs*100), monthlyCbsCreditCents);
      credits.hybridIbs = annualSettlement(Math.round(hybridBasis.ibs*100), monthlyIbsCreditCents);
    }
    for (const [id, basis, icmsExcluded, issExcluded, label] of [
      ['regular', regularBasis, monthlyIcms, amount(issExcludedFromConsumption), 'Presumido/Real'],
      ['hybrid', hybridBasis, amount(hybridIcms), amount(hybridIss), 'Simples Híbrido']
    ]) {
      if (id === 'regular' ? !hasRegularRegime : !hasHybrid) continue;
      const section = `Base de CBS/IBS · ${label}`;
      const insideDas = id === 'hybrid' && !input.icmsOutside;
      const localSource = insideDas ? 'parcela da partilha do DAS' : 'débito antes dos créditos';
      const issRate = insideDas ? 'alíquota de ISS da partilha do DAS' : 'alíquota de ISS fora do DAS';
      add(`${id}.cbsIbsIcms`, section, 'ICMS excluído da receita', `ICMS das vendas, ${localSource}.`, icmsExcluded * MONTHS);
      add(`${id}.cbsIbsIss`, section, 'ISS excluído da receita', id==='regular'?regularIssExclusionFormula:`Serviços tributáveis, sem locações identificadas, ÷ (1 + CBS efetiva + IBS efetivo) × ${issRate}.`, issExcluded * MONTHS);
      add(`${id}.cbsIbsSalesBase`, section, 'Receita ajustada de vendas', '(Vendas após devoluções − ICMS das vendas do regime) ÷ (1 + CBS efetiva + IBS efetivo).', basis.sales * MONTHS);
      add(`${id}.cbsIbsServicesBase`, section, 'Receita ajustada de serviços', 'Serviços ÷ (1 + CBS efetiva + IBS efetivo) − ISS dos serviços. Inclui o centavo de conciliação com o total, quando necessário.', basis.services * MONTHS);
      add(`${id}.cbsIbsBase`, section, 'Base do débito de CBS/IBS', 'Por competência, máximo(0; (receita total − ICMS das vendas do regime) ÷ (1 + CBS efetiva + IBS efetivo) − ISS dos serviços).', basis.base * MONTHS);
    }
    for (const key of [
        'cbs',
        'ibs',
        'icms'
    ]){
        if (key !== 'icms' && !hasRegularRegime) continue;
        const credit = credits[key];
        const name = key.toUpperCase();
        const section = key === 'icms' ? 'Apuração de ICMS' : `Apuração de ${name} · Presumido/Real`;
        add(`${key}.debit`, section, `Débito de ${name}`, key === 'icms' ? icmsProjection?'Máximo(0; vendas internas × 18% + vendas interestaduais × 12% − devoluções internas × 18% − devoluções interestaduais × 12%).':`Máximo(0; ${currency(annual.sales)} de vendas anuais) × ${percent(input.rates.icms)}` : `Base de CBS/IBS do regime regular × ${percent(input.rates[key])}, arredondada por tributo e competência.`, credit.debit);
        add(`${key}.potential`, section, `Crédito potencial de ${name}`, key === 'icms' ? icmsProjection?'Somente crédito das compras elegíveis. Devoluções reduzem o débito; serviços 8000 não geram crédito.':`${currency(annual.cmvRegular)} de compras/CMV de não optantes × ${percent(input.rates.icms)}` : `Soma dos créditos de ${name} dos três grupos; sem compensar outro tributo.`, credit.potential);
        if (key === 'icms') {
          add('icms.used', section, 'Crédito utilizado de ICMS', 'Mínimo entre débito e crédito potencial', credit.used);
          add('icms.due', section, 'ICMS líquido a recolher', 'Débito menos crédito de ICMS utilizado, com piso zero.', credit.due);
          add('icms.balance', section, 'Saldo credor potencial de ICMS', 'Máximo entre zero e crédito potencial menos crédito utilizado. Não integra lucro ou restituição automática.', credit.balance);
        } else {
          add(`${key}.used`, section, `Crédito de ${name} nas compras`, 'Soma dos créditos sobre o valor líquido de cada grupo fornecedor, igual no Híbrido, Presumido e Real.', credit.used);
          add(`${key}.due`, section, `${name} (D − C)`, 'Débito do regime menos o crédito das compras. Diferença negativa indica saldo credor na simulação.', credit.due);
        }
    }
    const ipiRate = salesEffective * (salesBand?.ipiShare ?? 0);
    if (input.salesAnnex === 2) add('hybrid.ipiIncluded', hybridSection, 'IPI incluído no DAS Híbrido do Anexo II',
      'Base de vendas do DAS Híbrido × alíquota efetiva do anexo × participação do IPI.', hybridSalesBase * ipiRate);
    add('simples.band', 'Simples Nacional', 'Faixa pela RBT12 total', lastBandFor831(input,companyCode)?'Sexta faixa por RBA inferior ao limite; RBT12 real preservada (art. 22, § 5º, Res. CGSN 140/2018).':'Primeiro teto que comporta a RBT12; 0 significa sem faixa válida.', bandIndex + 1, 'number');
    for (const [prefix, annex, band, effective] of [
        [
            'sales',
            input.salesAnnex,
            salesBand,
            salesEffective
        ],
        [
            'services',
            input.serviceAnnex,
            serviceBand,
            serviceEffective
        ]
    ]){
        const label = prefix === 'sales' ? 'Vendas' : 'Serviços';
        add(`simples.${prefix}.annex`, 'Simples Nacional', `${label} — anexo`, 'Anexo informado, aplicado apenas à receita desta atividade.', annex, 'number');
        add(`simples.${prefix}.nominal`, 'Simples Nacional', `${label} — alíquota nominal`, 'Tabela do anexo para a faixa da RBT12 total, período 2027/2028.', band?.nominal ?? 0, 'percent');
        add(`simples.${prefix}.deduction`, 'Simples Nacional', `${label} — parcela a deduzir`, 'Dedução correspondente ao anexo e à faixa.', band?.deduction ?? 0);
        add(`simples.${prefix}.effective`, 'Simples Nacional', `${label} — alíquota efetiva`, input.rbt12===0?'Primeira faixa: RBT12 igual a R$ 1 somente na fórmula da alíquota efetiva (art. 21, parágrafo único, Resolução CGSN 140/2018). A receita efetiva informada e a RBT12 registrada permanecem inalteradas.':'Máximo(0; (RBT12 × nominal − dedução) ÷ RBT12); zero quando sem faixa válida.', effective, 'percent');
    }
    for (const [id, label, formula, value] of [
        [
            'sales.cbs',
            'CBS efetiva de vendas',
            'Efetiva do anexo de vendas × participação CBS',
            salesCbsEffective
        ],
        [
            'sales.ibs',
            'IBS efetivo de vendas',
            'Efetiva do anexo de vendas × participação IBS',
            salesIbsEffective
        ],
        [
            'sales.icms',
            'ICMS efetivo no DAS de vendas',
            localInsideSixth ? '((RBT12 × nominal da faixa 5 − dedução da faixa 5) ÷ RBT12) × participação ICMS da faixa 5' : 'Efetiva do anexo de vendas × participação ICMS',
            salesIcmsEffective
        ],
        [
            'services.cbs',
            'CBS efetiva de serviços',
            cappedIII ? '(Efetiva − 5%) × 23,20% (teto de ISS, Anexo III/faixa 5)' : cappedIV ? '(Efetiva − 5%) × 36,27% (teto de ISS, Anexo IV/faixa 5)' : 'Efetiva de serviços × participação CBS',
            serviceCbsEffective
        ],
        [
            'services.ibs',
            'IBS efetivo de serviços',
            cappedIII ? '(Efetiva − 5%) × 0,26% (teto de ISS, Anexo III/faixa 5)' : cappedIV ? '(Efetiva − 5%) × 0,40% (teto de ISS, Anexo IV/faixa 5)' : 'Efetiva de serviços × participação IBS',
            serviceIbsEffective
        ],
        [
            'services.iss',
            'ISS efetivo no DAS de serviços',
            localInsideSixth ? 'Mínimo(5%; ((RBT12 × nominal da faixa 5 − dedução da faixa 5) ÷ RBT12) × participação ISS da faixa 5)' : 'Mínimo(5%; efetiva de serviços × participação ISS)',
            serviceIssEffective
        ]
    ])add(`simples.${id}`, 'Simples Nacional', label, formula, value, 'percent');
    for (const [id, label, formula, value] of [
        [
            'salesDas',
            'DAS cheio de vendas',
            localInsideSixth ? 'Vendas tributáveis × (efetiva federal da faixa 6 + ICMS efetivo pelos coeficientes da faixa 5)' : 'Máximo(0; receita de vendas anual após devoluções) × alíquota efetiva de vendas',
            salesDas
        ],
        [
            'serviceDas',
            'DAS cheio de serviços',
            localInsideSixth ? 'Serviços × (efetiva federal da faixa 6 + ISS efetivo pelos coeficientes da faixa 5, limitado a 5%)' : 'Receita de serviços anual × alíquota efetiva de serviços',
            serviceDas
        ],
        [
            'icmsRemoved',
            'ICMS retirado do DAS',
            'Se recolhimento fora do DAS: máximo(0; vendas anuais) × ICMS efetivo no DAS; caso contrário, zero.',
            icmsRemoved
        ],
        [
            'issRemoved',
            'ISS retirado do DAS',
            'Locação de bens móveis: Anexo III sem parcela de ISS. Demais serviços: retirada adicional de ISS quando recolhido fora do DAS.',
            issRemoved
        ],
        [
            'pureDas',
            'DAS do Simples Puro',
            'DAS cheio de vendas + DAS cheio de serviços − ICMS retirado − ISS retirado, arredondado no total de cada competência.',
            pureDas
        ],
        [
            'cbsRemoved',
            'CBS retirada no Híbrido',
            'Base de vendas do DAS Híbrido × parcela CBS do anexo de vendas + base de serviços do DAS Híbrido × parcela CBS do anexo de serviços.',
            cbsRemoved
        ],
        [
            'ibsRemoved',
            'IBS retirado no Híbrido',
            'Base de vendas do DAS Híbrido × parcela IBS do anexo de vendas + base de serviços do DAS Híbrido × parcela IBS do anexo de serviços.',
            ibsRemoved
        ],
        [
            'hybridDas',
            'DAS residual do Simples Híbrido',
            'Na simulação da Maximum, cada atividade usa sua base do DAS Híbrido × alíquota residual do anexo pela RBT12 da competência. A alíquota residual exclui as parcelas de CBS e IBS e, quando recolhidos fora do DAS, o ICMS ou o ISS. O DAS é arredondado no total de cada competência.',
            hybridDas
        ]
    ])add(`simples.${id}`, 'Simples Nacional', label, formula, value);
    if (regimeSelection.selected.includes('pure')) add('simples.ipiIncluded', 'Simples Nacional', 'IPI incluído no DAS do Simples Puro',
      'Máximo(0, vendas anuais) × alíquota efetiva do anexo × participação do IPI.', taxableSales * ipiRate);
    // Follow the captured DRE's grouping for the displayed float. The separate
    // rational below supplies the exact decimal base, including half-cent ties.
    const actualDifal= difalApplications.actual?.salesDifal ? annualDifal : 0;
    const regularGrossProfit=(revenue-actualDifal-credits.cbs.debit-credits.ibs.debit-credits.icms.due-regularAnnualIss)-cmv+credits.cbs.used+credits.ibs.used;
    const actualPreTax=regularGrossProfit+(-annual.salaries-annual.benefits-regularPayroll)-annual.administrative-annual.rent-annual.cards+annual.financialResult;
    const preTaxBeforeDifal=incomeTaxPreTaxExact(input,icmsProjection?.dueCents??null,{
      cbs:Math.round(credits.cbs.due * 100 / MONTHS) / 100,
      ibs:Math.round(credits.ibs.due * 100 / MONTHS) / 100
    },regularMonthlyIss);
    const preTaxExact=actualDifal?exact(sub(decimal(preTaxBeforeDifal),decimal(input.difalMonthly))):preTaxBeforeDifal;
    const incomeTaxes=assessQuarterlyIncomeTaxes({year:input.year,rates:input.rates,basis:'UNIFORM_PROJECTION',
      regimeIds:regimeSelection.selected.filter(id=>['presumed','actual'].includes(id)),
      months:Array.from({length:12},(_,index)=>({sourceMonth:`${input.year}-${String(index+1).padStart(2,'0')}`,month:index+1,
        salesRevenue:input.salesRevenue,serviceRevenue:input.serviceRevenue,financialIncome:input.financialIncome??0,
        ...presumedRevenues,presumedAvailable:!icmsProjection||icmsProjection.available,
        preTax:icmsProjection&&!icmsProjection.available?null:actualPreTax/12,
        ...(icmsProjection&&!icmsProjection.available?{}:{preTaxExact}),actualAvailable:!icmsProjection||icmsProjection.available}))});
    const incomeTaxAssessment={...incomeTaxes.incomeTaxAssessment,monthlyAssessments:incomeTaxes.monthlyAssessments};
    const presumedAssessment=incomeTaxAssessment.regimes.presumed,actualAssessment=incomeTaxAssessment.regimes.actual;
    const irBase=presumedAssessment?.bases?.irpjBaseWithoutIncrease??0,csBase=presumedAssessment?.bases?.csllBaseWithoutIncrease??0;
    const irIncrease=presumedAssessment?.bases?.irpjIncrease??0,csIncrease=presumedAssessment?.bases?.csllIncrease??0;
    const irTotalBase=presumedAssessment?.bases?.irpjBase??0,csTotalBase=presumedAssessment?.bases?.csllBase??0;
    const excessRevenue=presumedAssessment?.periods.reduce((sum,period)=>sum+(period.lc224?.excessRevenue??0),0)??0;
    const presumedBasicIr=(presumedAssessment?.provision?.irpjNormalCents??0)/100,presumedAdditionalIr=(presumedAssessment?.provision?.irpjAdditionalCents??0)/100;
    const presumedIr=(presumedAssessment?.provision?.irpjTotalCents??0)/100,presumedCs=(presumedAssessment?.provision?.csllCents??0)/100;
    const actualBase=actualAssessment?.bases?.irpjBase??0,actualBasicIr=(actualAssessment?.provision?.irpjNormalCents??0)/100;
    const actualAdditionalIr=(actualAssessment?.provision?.irpjAdditionalCents??0)/100,actualIr=(actualAssessment?.provision?.irpjTotalCents??0)/100,actualCs=(actualAssessment?.provision?.csllCents??0)/100;
    for (const [id, label, formula, value] of [
        [
            'excessRevenue',
            'Receita excedente aos limites da LC 224/2025',
            PRESUMED_EXCESS_FORMULA,
            excessRevenue
        ],
        [
            'irBase',
            'Base IRPJ sem acréscimo',
            `No trimestre, (receita da atividade após devoluções − CBS de débito − IBS de débito) × presunção de vendas (${percent(input.rates.irSales)}) e serviços (${percent(input.rates.irServices)}), mais receitas financeiras integrais. Premissa gerencial da Maximum.`,
            irBase
        ],
        [
            'irIncrease',
            'Acréscimo da base IRPJ',
            PRESUMED_INCREASE_FORMULA,
            irIncrease
        ],
        [
            'irTotalBase',
            'Base presumida total IRPJ',
            'Base IRPJ (atividades + receitas financeiras integrais) + acréscimo da base das atividades',
            irTotalBase
        ],
        [
            'irBasic',
            'IRPJ básico presumido',
            'Soma do IRPJ normal de cada trimestre: base trimestral × 15%, arredondado a centavos (half-up).',
            presumedBasicIr
        ],
        [
            'irAdditional',
            'Adicional IRPJ presumido',
            'Soma do adicional de cada trimestre: máximo(0; base trimestral − R$ 60.000) × 10%, arredondado a centavos (half-up).',
            presumedAdditionalIr
        ],
        [
            'irTotal',
            'IRPJ total presumido',
            'IRPJ básico + adicional',
            presumedIr
        ],
        [
            'csBase',
            'Base CSLL sem acréscimo',
            `No trimestre, (receita da atividade após devoluções − CBS de débito − IBS de débito) × presunção de vendas (${percent(input.rates.csSales)}) e serviços (${percent(input.rates.csServices)}), mais receitas financeiras integrais. Premissa gerencial da Maximum.`,
            csBase
        ],
        [
            'csIncrease',
            'Acréscimo da base CSLL',
            PRESUMED_INCREASE_FORMULA,
            csIncrease
        ],
        [
            'csTotalBase',
            'Base presumida total CSLL',
            'Base CSLL sem acréscimo + acréscimo da base',
            csTotalBase
        ],
        [
            'csTotal',
            'CSLL presumida',
            'Soma da CSLL de cada trimestre: base trimestral × 9%, arredondada a centavos (half-up).',
            presumedCs
        ]
    ])add(`presumed.${id}`, 'Lucro Presumido', label, formula, value);
    add('presumed.irCoefficient', 'Lucro Presumido', 'Coeficiente médio IRPJ', PRESUMED_COEFFICIENT_FORMULA, presumedActivityCoefficient(presumedAssessment,'irpjActivityBase'), 'percent');
    add('presumed.csCoefficient', 'Lucro Presumido', 'Coeficiente médio CSLL', PRESUMED_COEFFICIENT_FORMULA, presumedActivityCoefficient(presumedAssessment,'csllActivityBase'), 'percent');
    for (const [id, label, formula, value] of [
        [
            'preTax',
            'Resultado antes de IRPJ/CSLL',
            'Receita menos custos, despesas, encargos e débitos das saídas, mais os créditos de CBS e IBS das compras da competência e o resultado financeiro.',
            actualPreTax
        ],
        [
            'base',
            'Base positiva estimada',
            'Soma das bases positivas trimestrais; cada trimestre acumula o resultado com sinal antes do mínimo zero. Estimativa gerencial sem ajustes fiscais ou compensações.',
            actualBase
        ],
        [
            'irBasic',
            'IRPJ básico do Real',
            'Soma do IRPJ normal trimestral: base positiva do trimestre × 15%, arredondada a centavos (half-up).',
            actualBasicIr
        ],
        [
            'irAdditional',
            'Adicional IRPJ do Real',
            'Soma do adicional de cada trimestre: máximo(0; base trimestral − R$ 60.000) × 10%, arredondado a centavos (half-up).',
            actualAdditionalIr
        ],
        [
            'irTotal',
            'IRPJ total do Real',
            'IRPJ básico + adicional',
            actualIr
        ],
        [
            'csTotal',
            'CSLL do Real',
            'Soma da CSLL trimestral: base positiva do trimestre × 9%, arredondada a centavos (half-up).',
            actualCs
        ]
    ])add(`actual.${id}`, 'Lucro Real', label, formula, value);
    const simpleStatus=simplesDiagnostic?.message;
    const simpleAvailable=simplesDiagnostic?.available??false;
    function regime(id, name) {
        const isSimple = id === 'pure' || id === 'hybrid';
        const isPure = id === 'pure';
        const outside = !isSimple || input.icmsOutside;
        const icmsPending=outside&&icmsProjection&&!icmsProjection.available;
        const hybridCreditPending = id === 'hybrid' && purchaseCreditPending;
        const incomeTaxPending=!isSimple&&!input.revenueContext&&!incomeTaxAssessment.regimes[id]?.available;
        const available = (!isSimple || simpleAvailable)&&!icmsPending&&!hybridCreditPending&&!incomeTaxPending;
        const status=hybridCreditPending?'Crédito de CBS/IBS pendente. '+icmsProjection.status:isSimple?simpleStatus:icmsPending?icmsProjection.status:incomeTaxPending?incomeTaxAssessment.regimes[id]?.reason:revenue===0?'Calculado com receita zero':revenue<0?'Calculado com receita negativa; confira os alertas':id==='presumed'?'Simulação sujeita ao enquadramento':'Disponível';
        const application=difalApplications[id];
        const cbs = id === 'hybrid' ? credits.hybridCbs : credits.cbs;
        const ibs = id === 'hybrid' ? credits.hybridIbs : credits.ibs;
        const dre = {
            services: annual.services,
            sales: annual.sales,
            revenue,
            das: -(id === 'pure' ? pureDas : id === 'hybrid' ? hybridDas : 0),
            cbsDebit: isPure ? 0 : -cbs.debit,
            ibsDebit: isPure ? 0 : -ibs.debit,
            icmsNet: outside ? -credits.icms.due : 0,
            iss: outside ? -(isPure ? pureAnnualIss : id==='hybrid' ? hybridAnnualIss : regularAnnualIss) : 0,
            difal: application.salesDifal ? -annualDifal : 0,
            ...(hasAnticipation ? {icmsAnticipation: application.purchaseAnticipation ? -annualAnticipation : 0} : {}),
            netRevenue: 0,
            cmvSimple: -annual.cmvSimple,
            cmvRegular: -annual.cmvRegular,
            cmv: -cmv,
            cbsUsed: isPure ? 0 : cbs.used,
            ibsUsed: isPure ? 0 : ibs.used,
            grossProfit: 0,
            salaries: -annual.salaries,
            benefits: -annual.benefits,
            payroll: -(isSimple ? simplePayroll : regularPayroll),
            personnel: 0,
            administrative: -annual.administrative,
            rent: -annual.rent,
            cards: -annual.cards,
            financialResult: annual.financialResult,
            financialIncome: (input.financialIncome??0)*MONTHS,
            financialExpenses: -(input.financialExpenses??0)*MONTHS,
            ebitda: 0,
            preTax: 0,
            irpj: -(id === 'presumed' ? presumedIr : id === 'actual' ? actualIr : 0),
            csll: -(id === 'presumed' ? presumedCs : id === 'actual' ? actualCs : 0),
            netProfit: 0,
            icmsUsed: outside ? credits.icms.used : 0,
            icmsBalance: outside ? credits.icms.balance : 0
        };
        dre.netRevenue = dre.revenue + dre.das + dre.cbsDebit + dre.ibsDebit + dre.icmsNet + dre.iss + (dre.difal ?? 0) + (dre.icmsAnticipation ?? 0);
        dre.grossProfit = dre.netRevenue + dre.cmv + dre.cbsUsed + dre.ibsUsed;
        dre.personnel = dre.salaries + dre.benefits + dre.payroll;
        dre.ebitda = dre.grossProfit + dre.personnel + dre.administrative + dre.rent + dre.cards;
        dre.preTax = dre.ebitda + dre.financialResult;
        dre.netProfit = dre.preTax + dre.irpj + dre.csll;
        const taxes = postedTaxes(dre);
        const formulas = {
            services: 'Serviços mensais × 12',
            sales: 'Vendas mensais × 12',
            revenue: 'Serviços anuais + vendas anuais',
            das: isPure ? '−DAS Puro' : id === 'hybrid' ? '−DAS residual Híbrido' : 'Zero: regime fora do Simples',
            cbsDebit: isPure ? 'Zero: CBS incluída no DAS' : '−Débito anual de CBS',
            ibsDebit: isPure ? 'Zero: IBS incluído no DAS' : '−Débito anual de IBS',
            icmsNet: outside ? '−(débito ICMS − crédito ICMS utilizado)' : 'Zero: ICMS incluído no DAS; sem crédito externo',
            iss: !outside ? 'Zero: ISS incluído no DAS' : !isSimple ? `−[${regularIssFormula}] × 12` : isPure ? '−(Serviços anuais − locações sem ISS) × alíquota de ISS' : '−((Serviços anuais − locações sem ISS) ÷ (1 + CBS efetiva + IBS efetivo)) × alíquota de ISS',
            difal: applyOutgoing && !application.salesDifal ? application.message : outgoingDescription,
            icmsAnticipation: !isSimple ? 'Zero: antecipação de ICMS aplicada somente ao Simples Puro e Híbrido.' : !application.purchaseAnticipation ? application.message : '−Antecipação mensal das compras interestaduais elegíveis × 12; premissa de 7,32%, deduzida uma única vez e sem crédito adicional.',
            netRevenue: 'Receita utilizada + linhas negativas de DAS, CBS, IBS, ICMS e ISS' + (hasAnticipation ? ' + antecipação de ICMS quando aplicável' : '') + (application.salesDifal?' + DIFAL das vendas elegíveis.':'. DIFAL de saída desativado.'),
            cmvSimple: '−Compras/CMV de optantes × 12',
            cmvRegular: '−Compras/CMV de não optantes × 12',
            cmv: 'CMV optantes + CMV não optantes (subtotal negativo)',
            cbsUsed: isPure ? 'Zero: sem crédito próprio de CBS no Simples Puro' : '+Crédito de CBS calculado sobre as compras líquidas por grupo fornecedor',
            ibsUsed: isPure ? 'Zero: sem crédito próprio de IBS no Simples Puro' : '+Crédito de IBS calculado sobre as compras líquidas por grupo fornecedor',
            grossProfit: 'Receita líquida + CMV total negativo + créditos de CBS e IBS das compras da competência',
            salaries: '−Salários mensais × 12',
            benefits: '−Benefícios mensais × 12',
            payroll: isSimple ? '−Encargos efetivos fora do DAS informados × 12' : '−Salários anuais × percentual de encargos LP/LR',
            personnel: 'Salários + benefícios + encargos (subtotal negativo)',
            administrative: '−Despesas administrativas × 12',
            rent: '−Aluguel mensal × 12',
            cards: '−Despesas com cartões × 12',
            financialResult: 'Receitas financeiras menos despesas financeiras, após o EBITDA.',
            financialIncome: 'Receitas financeiras mensais × 12; adicionadas integralmente à base de IRPJ/CSLL do Presumido.',
            financialExpenses: 'Despesas financeiras mensais × 12; deduzidas após o EBITDA.',
            ebitda: 'Lucro bruto menos outras despesas e encargos.',
            preTax: 'EBITDA + receitas financeiras − despesas financeiras',
            irpj: isSimple ? 'Zero: IRPJ já no DAS' : id === 'presumed' ? '−IRPJ total presumido' : '−IRPJ total sobre base positiva do Real',
            csll: isSimple ? 'Zero: CSLL já no DAS' : id === 'presumed' ? '−CSLL presumida' : '−CSLL sobre base positiva do Real',
            netProfit: 'Resultado antes de IRPJ/CSLL + IRPJ negativo + CSLL negativa',
            icmsUsed: outside ? 'Informativo: crédito já abatido no ICMS líquido; não somar ao resultado.' : 'Zero: ICMS no DAS, sem utilização externa',
            icmsBalance: outside ? 'Informativo: crédito ICMS excedente; não somar ao resultado.' : 'Zero: ICMS no DAS, sem crédito externo'
        };
        for (const key of Object.keys(dre)){
            dre[key] = available ? cleanZero(dre[key]) : 0;
            add(`dre.${id}.${key}`, `DRE · ${name}`, applyOutgoing&&key==='difal'?'DIFAL de saída':DRE_LABELS[key], available ? formulas[key] : `Indisponível: ${status}.`, dre[key]);
        }
        add(`difal.option.${id}`,`DIFAL · ${name}`,'Opção de DIFAL do cenário','A saída nas vendas é aplicável ao Lucro Presumido e ao Lucro Real.',!isSimple&&!outgoingDifalEligible?'Não aplicável':application.enabled?'Incluir':'Excluir','text');
        add(`difal.operations.${id}`,`DIFAL · ${name}`,'Operações de DIFAL selecionadas',applyOutgoing?'A seleção controla as operações aplicadas a cada cenário e preserva a origem.':'A seleção controla a antecipação das compras; o DIFAL de saída permanece desativado e a origem é preservada.',!isSimple&&!outgoingDifalEligible?'Não aplicável':DIFAL_OPERATIONS.filter(operation=>application.operations[operation]).map(operation=>operation==='entry'?'Entrada':'Saída').join(' e ')||'Nenhuma','text');
        add(`difal.status.${id}`,`DIFAL · ${name}`,'Aplicação do DIFAL e da antecipação',isSimple?(missingRbt12?'RBT12 desta competência não informada.':`RBT12 desta competência: ${currency(input.rbt12)}.`):'O DIFAL de saída do regime usa a decisão do Fiscal e as vendas elegíveis.',application.message,'text');
        const margin = available && revenue > 0 ? dre.netProfit / revenue : null;
        const totalTaxes = available ? cleanZero(taxes) : 0;
        const taxBurden = available && revenue > 0 ? totalTaxes / revenue : null;
        add(`summary.${id}.taxes`, `DRE · ${name}`, 'Tributos e encargos totais', 'DAS + débitos CBS/IBS + ICMS líquido + ISS + DIFAL estimado' + (hasAnticipation ? ' + antecipação de ICMS aplicável' : '') + ' + encargos + IRPJ + CSLL − créditos de CBS/IBS das compras. O crédito de ICMS já está no ICMS líquido.', totalTaxes);
        add(`summary.${id}.monthly`, `DRE · ${name}`, 'Resultado médio mensal', 'Resultado líquido anual ÷ 12', dre.netProfit / MONTHS);
        add(`summary.${id}.margin`, `DRE · ${name}`, 'Margem líquida', 'Resultado líquido ÷ receita; não aplicável sem receita ou em regime indisponível.', margin ?? 'Não aplicável', margin === null ? 'text' : 'percent');
        add(`summary.${id}.burden`, `DRE · ${name}`, 'Carga sobre receita', 'Tributos e encargos totais ÷ receita; não aplicável sem receita ou em regime indisponível.', taxBurden ?? 'Não aplicável', taxBurden === null ? 'text' : 'percent');
        return {
            id,
            name,
            available,
            status,
            annualProfit: dre.netProfit,
            monthlyProfit: dre.netProfit / MONTHS,
            margin,
            totalTaxes,
            taxBurden,
            difalApplication:application,
            dre
        };
    }
    const regimes = regimeSelection.selected.map(id=>regime(id,REGIME_LABELS[id]));
    const ranked = revenue > 0 ? regimes.filter((item)=>item.available).sort((a, b)=>b.annualProfit - a.annualProfit) : [];
    const bestRegimeId = ranked[0]?.id ?? null;
    const difference = ranked.length > 1 ? ranked[0].annualProfit - ranked[ranked.length - 1].annualProfit : 0;
    warn('model-period', 'info', 'Cenário de 2027/2028', `O ano selecionado é ${input.year}. As partilhas pertencem a 2027/2028. CBS de ${percent(input.rates.cbs)} e IBS de ${percent(input.rates.ibs)} são premissas deste cenário. A referência da Maximum antes das reduções é CBS ${percent(DEFAULT_RATES.cbs)} e IBS ${percent(DEFAULT_RATES.ibs)}. As premissas do cenário não confirmam alíquotas oficiais definitivas ou enquadramento fiscal.`);
    warn('icms-assumption', 'info',icmsProjection?'ICMS por natureza e UF':'Utilização da alíquota padrão de ICMS',icmsProjection?'Premissa gerencial: 18% nas operações internas e 12% nas interestaduais com UFs confirmadas. Devoluções de venda reduzem o débito; somente compras elegíveis compõem o crédito potencial. Serviços 8000 não geram crédito. A alíquota e a base efetivas da nota precisam de conferência; 12% não é alíquota universal.':`O padrão da simulação é 18% nas vendas e nas compras/CMV de não optantes; o cenário usa ${percent(input.rates.icms)}. A mesma taxa gera débito e crédito potencial somente com ICMS fora do DAS. Não representa alíquota única nacional. Créditos dependem das operações e documentos fiscais.`);
    if(icmsProjection?.salesAdjustmentCents)warn('icms-sales-adjustment','info','Ajuste de receita com a composição de UFs da origem','O ajuste manual altera a base bruta de vendas pela proporção das bases internas e interestaduais importadas, com arredondamento no total da competência. Sem ajuste, conserva o arredondamento por linha. Devoluções e créditos dos documentos permanecem preservados.');
    if(icmsProjection?.grossSalesFloorApplied)warn('icms-sales-base-floor','warning','Base de ICMS limitada a zero','O ajuste manual deixou a base bruta reconstruída de ICMS abaixo de zero. A base de vendas usa zero, com receita e ajuste integralmente preservados na DRE. A análise continua disponível para conferência.');
    if(icmsProjection?.debitFloorAdjustmentCents)warn('icms-return-debit-floor','warning','Devoluções superam o débito de ICMS','A fórmula de vendas menos devoluções ficou negativa. Para apuração, o débito desta competência é limitado a zero; o excedente não é somado ao crédito nem transferido automaticamente. Confira a memória de cálculo.');
    if(icmsProjection?.purchaseAdjustmentCents)warn('icms-purchase-adjustment','info','Crédito de ICMS vinculado aos documentos','O ajuste manual de compras modifica o custo, mas não cria ou exclui crédito fiscal das operações importadas. Para alterar naturezas, UFs ou crédito de origem, revise e reimporte os documentos.');
    if(icmsProjection&&!icmsProjection.available)warn('icms-operations-pending','warning','Apuração de ICMS exige conferência',icmsProjection.status+' Os regimes com ICMS fora do DAS dependem dessa apuração.'+(purchaseCreditPending?' O crédito de CBS/IBS do Híbrido também depende da UF das compras.':''));
    if(!input.revenueContext)warn('projection', 'info', 'Projeção gerencial de 12 meses', 'Um mês é repetido 12 vezes, com quatro estimativas trimestrais de IRPJ/CSLL e movimentos mensais de provisão. Compras/CMV simplificam o custo; não há controle de estoque, ajustes fiscais do Lucro Real ou compensação de prejuízos entre trimestres. A comparação permanece sujeita a enquadramento e premissas.');
    warn('credits-eligibility', 'info', 'Bases e percentuais creditáveis', 'O crédito usa o valor líquido de cada grupo de compras elegíveis e as taxas do fornecedor. É igual no Híbrido, Presumido e Real. Confira as taxas e os documentos. D − C negativo indica saldo credor gerencial, sem restituição automática.');
    if (regimeSelection.selected.includes('presumed')) warn('presumed-net-revenue', 'info', 'Receita para a presunção de IRPJ e CSLL',
      'No Lucro Presumido, a simulação aplica os percentuais de vendas e serviços à receita de cada atividade após devoluções, descontados os débitos de CBS e IBS das saídas. As receitas financeiras entram integralmente.');
    warn('presumed-eligibility', 'info', 'Lucro Presumido sujeito ao enquadramento', 'A opção exige verificar a receita bruta total do ano-calendário anterior, limitada a R$ 78 milhões ou ao limite proporcional quando aplicável, além das situações que obrigam o Lucro Real (Lei 9.718/1998, arts. 13 e 14). A receita do ano anterior não é coletada; RBT12 e projeção não a substituem. A apresentação dos cálculos não confirma elegibilidade.');
    if (input.rbt12 > PRESUMED_ELIGIBILITY_REFERENCE || revenueReference > PRESUMED_ELIGIBILITY_REFERENCE) {
        const causes = [
            input.rbt12 > PRESUMED_ELIGIBILITY_REFERENCE ? `RBT12 de ${currency(input.rbt12)}` : '',
            revenueReference > PRESUMED_ELIGIBILITY_REFERENCE ? `${input.revenueContext?'receita do período':'projeção anual'} de ${currency(revenueReference)}` : ''
        ].filter(Boolean).join(' e ');
        warn('presumed-limit-reference', 'warning', 'Revise a elegibilidade ao Lucro Presumido', `${causes} supera(m) a referência de R$ 78 milhões. Confira a receita bruta total do ano-calendário anterior, o limite proporcional e as demais hipóteses de obrigatoriedade do Lucro Real. O cálculo permanece disponível porque o modelo não coleta os dados necessários para decidir o enquadramento; esse resultado não comprova o direito à opção.`);
    }
    if (hasSimples && input.rbt12 > SUBLIMIT && input.rbt12 <= SIMPLES_LIMIT) {
        warn('sublimit', 'info', 'RBT12 na sexta faixa — sem bloqueio automático', 'A RBT12 define a faixa de cálculo, não comprova excesso do sublimite no ano-calendário. O cenário respeita a situação de ICMS/ISS informada; se dentro do DAS, as parcelas locais usam os coeficientes da quinta faixa. Confira RBA/RBAA e efeitos do excesso antes do uso fiscal.');
    }
    if (hasSimples&&!simpleAvailable) warn('simples-unavailable', 'warning', 'Simples: revisão necessária para calcular', `${simpleStatus} ${simplesDiagnostic.action}`);
    if (input.salesAnnex === 2 && input.salesRevenue > 0) warn('industry-ipi', 'warning', 'Indústria: revise o IPI antes de comparar', 'O IPI do Anexo II permanece no DAS do Puro e do Híbrido. Este modelo não inclui IPI fora do DAS nos regimes de Lucro Presumido e Real. A comparação industrial está incompleta sem essa avaliação.');
    if (input.serviceRevenue > 0) warn('service-annex', 'info', 'Anexo de serviços informado', 'A classificação III/IV/V depende da atividade e, quando aplicável, do fator R. O sistema usa a seleção informada e não determina CNAE ou enquadramento automaticamente.');
    if (input.serviceAnnex === 4 && input.serviceRevenue > 0 && input.extraPayroll === 0) warn('annex-iv-payroll', 'warning', 'Anexo IV com encargos fora do DAS zerados', 'O Anexo IV exige revisar a CPP fora do DAS. Informe os encargos efetivos, considerando eventual atividade mista; o modelo mantém o zero que foi explicitamente informado.');
    if (excessRevenue > 0) warn('presumption-increase', 'warning', 'Acréscimo dos coeficientes de presunção', 'O limite da receita bruta é de R$ 5 milhões por ano. A provisão usa R$ 1.250.000 de limite por trimestre, mais o saldo anterior conhecido. '+PRESUMED_INCREASE_FORMULA);
    if (revenue === 0) warn('zero-revenue', 'info', 'Receita zero aceita', 'A DRE continua calculando custos e despesas. Margem, carga sobre receita e ranking não são apresentados, pois não há receita para comparação.');
    if (annual.sales < 0) warn('negative-sales', 'warning', 'Devoluções ou ajustes superiores às vendas', 'O saldo de vendas de mercadorias após devoluções e ajustes está negativo e foi preservado na DRE. Tributos sobre faturamento usam suas bases não negativas. IRPJ/CSLL acumulam os valores com sinal dentro do trimestre e podem reverter provisões; isso não confirma restituição fiscal ou compensação entre trimestres.');
    if (revenue < 0) warn('negative-revenue', 'warning', 'Receita negativa aceita', 'A receita após devoluções e ajustes ficou negativa e foi preservada integralmente. A DRE continua calculando compras, custos e despesas. Margem, carga sobre receita e ranking ficam sem percentual ou classificação quando a receita não é positiva.');
    if (cmv > 0 && cmv > revenue) warn('purchases-above-revenue', 'warning', 'Compras superiores à receita', 'As compras/CMV superam a receita após devoluções e ajustes. Os valores permanecem na DRE e não impedem concluir a análise. Confira formação de estoque, período dos documentos e a classificação das operações.');
    const operatingCosts = cmv + annual.salaries + annual.benefits + annual.administrative + annual.rent + annual.cards;
    if (operatingCosts > 0 && operatingCosts > revenue) warn('costs-above-revenue', 'warning', 'Custos e despesas superiores à receita', 'A soma de compras/CMV e outras despesas supera a receita. O resultado negativo é mantido e a análise continua disponível, com os valores informados e as premissas do cenário.');
    if(applyOutgoing)warn('difal-estimate','info','DIFAL de saída gerencial',OUTGOING_DIFAL_ESTIMATE_MESSAGE);
    else warn('outgoing-difal-disabled', 'info', 'DIFAL de saída desativado', outgoingDescription+' Regra gerencial desta análise; não constitui determinação da incidência legal. A antecipação das compras permanece independente.');
    if (hasAnticipation) warn('icms-anticipation', 'info', 'DIFAL de entrada — antecipação de ICMS', missingRbt12?'Aplicação pendente no Simples porque a RBT12 não foi informada. A base e o valor dos documentos permanecem preservados para conferência.':anticipationBlocked ? 'Antecipação zerada nesta competência pela opção confirmada de ICMS fora do DAS. A RBT12 isoladamente não zera a entrada; a base importada permanece para conferência.' : 'Premissa gerencial de 7,32% sobre compras interestaduais elegíveis, somente no Simples Puro e Híbrido, com o cenário e a entrada selecionados. A dedução entra uma única vez na DRE e não gera crédito adicional.');
    if(!simpleAvailable){
      // Memory is also an export surface. Intermediate tax arithmetic from an
      // unsupported scenario must not look like a confirmed amount (or zero).
      for(const item of memory){
        const regimeAmount=/^(dre|summary)\.(pure|hybrid)\./.test(item.id);
        const simplesCalculation=item.id.startsWith('simples.')&&
          (missingRbt12?!['simples.revenueReference','simples.diagnostic','simples.action'].includes(item.id):
          !['simples.band','simples.revenueReference','simples.diagnostic','simples.action'].includes(item.id)&&!/^simples\.(sales|services)\.annex$/.test(item.id));
        if(regimeAmount||simplesCalculation||item.id.startsWith('hybrid.'))Object.assign(item,{unit:'text',value:'Conferência necessária',availability:'UNAVAILABLE',
          formula:`Sem valor confirmado para este cenário: ${simpleStatus}`});
      }
    }
    if(icmsProjection&&!icmsProjection.available){
      const pending=new Set(regimes.filter(regime=>!regime.available).map(regime=>regime.id));
      for(const item of memory){
        const id=/^(?:dre|summary)\.([^.]+)\./.exec(item.id)?.[1];
        const purchaseBaseUnknown = (purchaseIcmsPending && /^group\.regular\.(icmsExcluded|netBase)$/.test(item.id))
          || (purchaseCreditPending && /^group\.regular\.(cbs|ibs)$/.test(item.id));
        const regularDebitUnknown = icmsProjection.missingSalesMix || icmsProjection.source.sales.pendingLines || icmsProjection.source.salesReturns.pendingLines;
        const regularCreditUnknown = /^(cbs|ibs)\.(potential|used|due)$/.test(item.id) && purchaseCreditPending;
        const debitUnknown = regularDebitUnknown && (/^(cbs|ibs)\.(debit|due)$/.test(item.id)
          || /^(regular|hybrid)\.cbsIbs(Icms|SalesBase|ServicesBase|Base)$/.test(item.id) && (!item.id.startsWith('hybrid.') || input.icmsOutside));
        if(item.unit==='currency'&&(item.id.startsWith('icms.')||item.id.startsWith('actual.')||item.id.startsWith('presumed.')||purchaseBaseUnknown||regularCreditUnknown||debitUnknown||pending.has(id)))Object.assign(item,{unit:'text',value:'Conferência necessária',availability:'UNAVAILABLE',formula:icmsProjection.status});
      }
    }
    for(const id of ['presumed','actual'])if(!input.revenueContext&&incomeTaxAssessment.regimes[id]?.available===false){
      for(const item of memory)if(item.id.startsWith(`${id}.`)||item.id.startsWith(`dre.${id}.`)||item.id.startsWith(`summary.${id}.`))Object.assign(item,{unit:'text',value:'Conferência necessária',availability:'UNAVAILABLE',formula:incomeTaxAssessment.regimes[id].reason});
    }
    return {
        version: MODEL_VERSION,
        ...(rentalMonthly>0?{rentalIssPolicyVersion:RENTAL_ISS_POLICY_VERSION}:{}),
        ...(hasRegularRegime&&taxableServiceMonthly>0?{regularIssPolicyVersion:regularIssPolicy}:{}),
        incomeTaxAssessment,
        ...(applyOutgoing?{outgoingDifalRule:OUTGOING_DIFAL_RULE}:{}),
        outgoingDifalDisabled: !applyOutgoing,
        regimeSelection,
        ...(missingRbt12?{rbt12Source:'NOT_PROVIDED'}:{}),
        ...(simplesDiagnostic?{simplesDiagnostic}:{}),
        difalPolicy:parseDifalPolicy(difalPolicy),
        annualRevenue: revenue,
        regimes,
        credits,
        warnings,
        memory,
        bestRegimeId,
        difference: cleanZero(difference)
    };
}

export const SIMULATION_VALUE_FIELDS = Object.freeze(['serviceRevenue', 'salesRevenue', 'simplePurchases', 'regularPurchases', 'salaries', 'benefits', 'adminExpenses', 'rent', 'cardExpenses']);

/** Preserve blanks: an unavailable report value is not an explicitly entered zero. */
export function createEmptyDraft() {
  return { year: 2027, salesAnnex: 1, serviceAnnex: 3, values: Object.fromEntries(SIMULATION_VALUE_FIELDS.map(key => [key, null])) };
}

/** Original credit-base rules with the current versioned scenario rates. */
export function draftToInput(draft, difalProjection = null, anticipationProjection = null, revenueContext = null, icmsOperations = null) {
  try {
    const explicitRbt12 = Object.hasOwn(draft, 'rbt12');
    const hasDifalPolicy=Object.hasOwn(draft,'difalPolicy');
    const hasIcmsOutside=Object.hasOwn(draft,'icmsOutside');
    const hasRegimeSelection=Object.hasOwn(draft,'regimeSelection');
    const hasCbsIbsPercent=Object.hasOwn(draft,'cbsIbsPercent');
    const hasRental=Object.hasOwn(draft,'issExemptRentalRevenue');
    strictObject(draft, ['year','salesAnnex','serviceAnnex','values',...(explicitRbt12?['rbt12']:[]),...(hasDifalPolicy?['difalPolicy']:[]),...(hasIcmsOutside?['icmsOutside']:[]),...(hasRegimeSelection?['regimeSelection']:[]),...(hasCbsIbsPercent?['cbsIbsPercent']:[]),...(hasRental?['issExemptRentalRevenue']:[])]);
    const cbsIbsPercent=hasCbsIbsPercent?parseCbsIbsPercent(draft.cbsIbsPercent):100;
    const regimeSelection=hasRegimeSelection?parseRegimeSelection(draft.regimeSelection):undefined,needsRbt12=requiresSimplesReference(regimeSelection);
    if(hasIcmsOutside&&typeof draft.icmsOutside!=='boolean')failInput(['icmsOutside'],'Informe uma opção válida.');
    const difalPolicy=hasDifalPolicy?upgradeDifalPolicy(draft.difalPolicy):null;
    const applyOutgoing=hasOutgoingReference(difalProjection)&&difalPolicy?.outgoingChoice==='INCLUDE';
    if(difalPolicy&&!applyOutgoing)for(const id of DIFAL_REGIME_IDS)difalPolicy.operations[id].exit=false;
    checkChoices(draft);
    const financial=FINANCIAL_VALUE_FIELDS.filter(key=>Object.hasOwn(draft.values||{},key));
    strictObject(draft.values, [...SIMULATION_VALUE_FIELDS,...financial], ['values']);
    for(const key of financial)checkNumber(draft.values[key],VALUE_LIMIT,['values',key]);
    for (const key of SIMULATION_VALUE_FIELDS) {
      if(key==='salesRevenue')checkSalesNumber(draft.values[key],['values',key]);else checkNumber(draft.values[key], VALUE_LIMIT, ['values', key]);
    }
    const values = draft.values;
    if(hasRental){
      checkNumber(draft.issExemptRentalRevenue,VALUE_LIMIT,['issExemptRentalRevenue']);
      if(draft.issExemptRentalRevenue>values.serviceRevenue)failInput(['issExemptRentalRevenue'],'Locação não pode exceder a receita de serviços.');
    }
    if(explicitRbt12&&draft.rbt12!==null&&(needsRbt12||draft.rbt12!=null))checkNumber(draft.rbt12, VALUE_LIMIT, ['rbt12']);
    // Only the historical draft without a regime selection keeps its old estimate.
    // Current analyses preserve an omitted reference as null, never as zero.
    const rbt12 = needsRbt12 ? explicitRbt12 ? draft.rbt12 : hasRegimeSelection?null:positive(values.serviceRevenue + values.salesRevenue) * 12 : null;
    if(needsRbt12&&rbt12!==null)checkNumber(rbt12, VALUE_LIMIT, ['rbt12']);
    if (difalProjection !== null && (difalProjection.version !== 'DIFAL_DRE_V1' ||
        !Number.isSafeInteger(difalProjection.monthlyCents) || difalProjection.monthlyCents < 0 ||
        !Number.isSafeInteger(difalProjection.annualCents) || difalProjection.annualCents !== difalProjection.monthlyCents * MONTHS)) {
      throw new TypeError('Projeção do DIFAL inválida.');
    }
    if (anticipationProjection !== null) {
      if (typeof anticipationProjection !== 'object' || Array.isArray(anticipationProjection) || anticipationProjection.version !== ICMS_ANTICIPATION_VERSION ||
          !Number.isSafeInteger(anticipationProjection.monthlyCents) || anticipationProjection.monthlyCents < 0 ||
          !Number.isSafeInteger(anticipationProjection.annualCents) || anticipationProjection.annualCents !== anticipationProjection.monthlyCents * MONTHS) throw new TypeError('Projeção da antecipação de ICMS inválida.');
      for (const key of ['sourceBaseCents','sourceAmountCents','pendingLines','eligibleLines']) if (Object.hasOwn(anticipationProjection,key) && (!Number.isSafeInteger(anticipationProjection[key]) || anticipationProjection[key] < 0)) throw new TypeError('Referência da antecipação de ICMS inválida.');
      if (Object.hasOwn(anticipationProjection,'reportMonths') && (!Number.isInteger(anticipationProjection.reportMonths) || anticipationProjection.reportMonths < 1 || anticipationProjection.reportMonths > 12)) throw new TypeError('Competências da antecipação de ICMS inválidas.');
      if (Object.hasOwn(anticipationProjection,'ratePercent') && anticipationProjection.ratePercent !== 7.32) throw new TypeError('Percentual da antecipação de ICMS inválido.');
    }
    return taxInputSchema.parse({
      ...values, ...(hasRental?{issExemptRentalRevenue:draft.issExemptRentalRevenue}:{}), year: draft.year, salesAnnex: draft.salesAnnex, serviceAnnex: draft.serviceAnnex,
      ...(hasDifalPolicy?{difalPolicy}:{}),
      ...(hasRegimeSelection?{regimeSelection}:{}),
      ...(revenueContext===null?{}:{revenueContext:parseRevenueContext(revenueContext)}),
      ...(icmsOperations===null?{}:{icmsOperations:parseIcmsOperations(icmsOperations)}),
      ...(difalProjection === null ? {} : {difalMonthly: applyOutgoing?difalProjection.monthlyCents/100:0}),
      ...(anticipationProjection === null ? {} : {icmsAnticipation: {version: ICMS_ANTICIPATION_VERSION, monthlyCents: anticipationProjection.monthlyCents}}),
      simpleRegularPurchases: 0, extraPayroll: 0, icmsOutside: hasIcmsOutside?draft.icmsOutside:false,
      rbt12,
      // Round the rate, not tax amounts, to avoid floating-point artifacts in
      // the exact decimal income-tax calculation. Purchase credits remain tied
      // to the existing supplier assumptions below.
      rates: { ...DEFAULT_RATES, cbs:Math.round(DEFAULT_RATES.cbs*cbsIbsPercent*1e6)/1e8,
        ibs:Math.round(DEFAULT_RATES.ibs*cbsIbsPercent*1e6)/1e8 },
      credits: {
        simple: { base: values.simplePurchases, cbsRate: .015, ibsRate: .0002 },
        simpleRegular: { base: 0, cbsRate: DEFAULT_RATES.cbs, ibsRate: DEFAULT_RATES.ibs },
        regular: { base: values.regularPurchases, cbsRate: DEFAULT_RATES.cbs, ibsRate: DEFAULT_RATES.ibs },
      },
    });
  } catch { return null; }
}

/** Display-ready projection. Novas simulações usam a RBT12 informada/extraída; snapshots antigos mantêm a estimativa histórica. */
export function calculateSimulation(draft, difalProjection = null, anticipationProjection = null, revenueContext = null, icmsOperations = null, issRoundingCents = 0, companyCode = null) {
  const explicitRbt12 = Object.hasOwn(draft, 'rbt12');
  const input = draftToInput(draft, difalProjection, anticipationProjection, revenueContext,icmsOperations);
  if (!input) throw new TypeError('Preencha todos os campos com valores válidos. Informe 0 quando não houver valor.');
  if (issRoundingCents!==0 && (!revenueContext || ![-1,1].includes(issRoundingCents)))
    throw new TypeError('Conciliação mensal de ISS inválida.');
  const result = calculateTaxWithIssRounding(input,issRoundingCents,hasOutgoingReference(difalProjection),companyCode);
  const hasSimples=requiresSimplesReference(result.regimeSelection);
  if ((hasSimples||hasOutgoingReference(difalProjection))&&difalProjection !== null) {
    const sourceConfirmed=hasOutgoingReference(difalProjection);
    const description=sourceConfirmed?OUTGOING_DIFAL_ESTIMATE_MESSAGE:OUTGOING_DIFAL_MESSAGE;
    if(sourceConfirmed&&difalProjection.pendingLines>0)result.warnings.push({code:'difal-partial',severity:'warning',title:'DIFAL de saída parcial',detail:`${difalProjection.pendingLines} linha(s) aguardam confirmação da UF. O subtotal inclui somente as vendas confirmadas.`});
    result.memory.push(
      {id: 'difal.source', section: 'DIFAL de saída', label: sourceConfirmed?'Estimativa de saída do período antes da escolha':'DIFAL de saída do período', formula: description, value: sourceConfirmed?difalProjection.sourceAmountCents/100:0, unit: 'currency'},
      {id: 'difal.monthly', section: 'DIFAL de saída', label: sourceConfirmed?'Estimativa de saída mensal antes da escolha':'DIFAL de saída mensal', formula: description, value: sourceConfirmed?difalProjection.monthlyCents/100:0, unit: 'currency'}
    );
  }
  if (hasSimples&&anticipationProjection !== null) {
    if (Object.hasOwn(anticipationProjection,'sourceBaseCents')) result.memory.push({id:'icmsAnticipation.base',section:'Antecipação de ICMS',label:'Base de compras interestaduais importada',formula:'Compras elegíveis com UF do emitente e do fornecedor confirmadas e diferentes; ajustes manuais não alteram a origem.',value:anticipationProjection.sourceBaseCents/100,unit:'currency'});
    if (Object.hasOwn(anticipationProjection,'sourceAmountCents')) result.memory.push({id:'icmsAnticipation.source',section:'Antecipação de ICMS',label:'Antecipação de ICMS do período importado',formula:'Estimativa de 7,32% das compras interestaduais elegíveis, antes da aplicação das opções do cenário; CPF excluído na regra atual.',value:anticipationProjection.sourceAmountCents/100,unit:'currency'});
    result.memory.push({id:'icmsAnticipation.monthly',section:'Antecipação de ICMS',label:'Antecipação de ICMS mensal importada',formula:'Valor mensal confirmado da origem, antes da aplicação por regime; sem bloqueio automático pelo valor da RBT12.',value:anticipationProjection.monthlyCents/100,unit:'currency'});
    if (anticipationProjection.pendingLines > 0) result.warnings.push({code:'icms-anticipation-partial',severity:'warning',title:'Antecipação de ICMS parcial',detail:`${anticipationProjection.pendingLines} linhas aguardam confirmação da UF do emitente ou fornecedor. UFs ausentes não foram tratadas como compras interestaduais.`});
  }
  const rbt12 = result.memory.find(row => row.id === 'rbt12');
  if(rbt12&&input.rbt12===null){
    rbt12.label='RBT12 não informada';
    rbt12.formula='Referência opcional não informada. O Simples permanece sem cálculo confirmado; os demais regimes seguem suas próprias premissas.';
    result.warnings.push({code:'rbt12-not-provided',severity:'info',title:'RBT12 e extrato opcionais',detail:'Esta análise foi salva sem RBT12 ou PDF do PGDAS-D. Os cenários do Simples ficam pendentes de cálculo, sem usar zero ou estimar a receita histórica. Informe a referência se desejar calcular esses cenários.'});
  } else if (rbt12&&explicitRbt12) {
    rbt12.label = 'RBT12 do Simples Nacional';
    rbt12.formula = 'Receita bruta acumulada nos 12 meses anteriores ao período de apuração, informada manualmente ou extraída do Extrato do Simples Nacional.';
    result.warnings.push({ code: 'rbt12-source', severity: 'info', title: 'RBT12 informada', detail: 'A faixa do Simples usa a RBT12 fornecida para este cenário. Quando o valor veio do PDF, confira a conciliação exibida no leitor do extrato.' });
  } else if(rbt12) {
    rbt12.label = 'Receita estimada em 12 meses';
    rbt12.formula = 'Máximo(0; receita mensal de serviços + receita mensal de vendas) × 12. Compatibilidade com versões anteriores; não é a RBT12 efetiva.';
    result.warnings.push({ code: 'estimated-rbt12', severity: 'info', title: 'RBT12 estimada em versão anterior', detail: 'Este cenário não recebeu RBT12 explícita e usa a estimativa de receita mensal × 12, com mínimo zero para saldos negativos. Confira a RBT12 efetiva antes de usar o resultado fiscalmente.' });
  }
  return result;
}
