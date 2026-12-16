import {localTaxAmount,serviceIssOutsideDas} from './simulator-cbs-ibs.js';
import {rational,decimal,add,sub,mul,div,compare,zero,positive,total,amount,exact,roundedCents} from './simulator-decimal.js';
/** Quarterly income-tax provisions. No historical snapshot is recalculated here. */
export const INCOME_TAX_ASSESSMENT_VERSION='INCOME_TAX_ASSESSMENT_V2';
export const INCOME_TAX_METHOD='QUARTERLY_CUMULATIVE_PROVISION';
export const INCOME_TAX_MODEL_VERSION='1.35.0-quarterly-income-tax-lc239-net-revenue-shared-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1';
export const JAN_SEP_INCOME_TAX_METHOD='JAN_SEP_CUMULATIVE_PROVISION';
const MONTHLY_LIMIT=20000,LIMIT=3*MONTHLY_LIMIT,LC_QUARTER=1250000,LC_ANNUAL=5000000;
const AMOUNT_KEYS=['irpjNormalCents','irpjAdditionalCents','irpjTotalCents','csllCents'];
const BASE_KEYS=['salesRevenue','serviceRevenue','revenue','preTax','irpjBaseWithoutIncrease','csllBaseWithoutIncrease','irpjIncrease','csllIncrease','irpjBase','csllBase','irpjAdditionalLimit','irpjBaseWithinLimit','irpjExcessBase'];
const DEFAULT_PRESUMPTIONS={irSales:.08,irServices:.32,csSales:.12,csServices:.32};
export const PRESUMPTION_INCREASE = 0.20;
const previousIncrease = 0.10;
const check=(condition,message)=>{if(!condition)throw new TypeError(message);};
export function incomeTaxRoundCents(value){return roundedCents(decimal(value));}
/** Exact monthly pre-tax arithmetic from captured input operands, not annual / 12. */
export function incomeTaxPreTaxExact(input,icmsDueCents,consumptionNet,issFromRegularBasis=null){
  const revenue=add(decimal(input.salesRevenue),decimal(input.serviceRevenue));
  const operating=total(['simplePurchases','regularPurchases','salaries','benefits','adminExpenses','rent','cardExpenses'].map(key=>decimal(input[key])));
  // Use the same monthly postings as the DRE, including separate rounding
  // of ICMS on sales and purchases when no per-document assessment is available.
  const icms=icmsDueCents===null?positive(sub(decimal(localTaxAmount(Math.max(0,input.salesRevenue),input.rates.icms)),
    decimal(localTaxAmount(input.regularPurchases,input.rates.icms)))):rational(BigInt(icmsDueCents),100n);
  const payroll=decimal(localTaxAmount(input.salaries,input.rates.payroll));
  const taxes=total([decimal(consumptionNet.cbs),decimal(consumptionNet.ibs),icms,issFromRegularBasis??serviceIssOutsideDas(input),payroll]);
  return exact(add(sub(sub(revenue,operating),taxes),sub(decimal(input.financialIncome??0),decimal(input.financialExpenses??0))));
}
const zeroTaxes=()=>Object.fromEntries(AMOUNT_KEYS.map(key=>[key,0]));
const sumTaxes=values=>Object.fromEntries(AMOUNT_KEYS.map(key=>{
  const result=values.reduce((sum,value)=>sum+value[key],0);check(Number.isSafeInteger(result),'Soma de tributos acima do limite seguro.');return [key,result];
}));
const subtractTaxes=(a,b)=>Object.fromEntries(AMOUNT_KEYS.map(key=>[key,a[key]-b[key]]));
const closure=(available,reason,taxes)=>({available,status:available?'CONFIRMED':'UNAVAILABLE',reason,taxes:available?{...taxes}:null});
function sums(inputs){
  return {
    sales:total(inputs.map(row=>decimal(row.salesRevenue))),
    services:total(inputs.map(row=>decimal(row.serviceRevenue))),
    presumedSales:total(inputs.map(row=>decimal(row.presumedSalesRevenue??row.cbsIbsSalesBase??row.salesRevenue))),
    presumedServices:total(inputs.map(row=>decimal(row.presumedServiceRevenue??row.cbsIbsServicesBase??row.serviceRevenue))),
    financialIncome:total(inputs.map(row=>decimal(row.financialIncome??0))),
    preTax:inputs.every(row=>row.actualAvailable!==false&&row.preTax!==null)?total(inputs.map(row=>decimal(row.preTaxExact??row.preTax))):null
  };
}
// Art. 15 of LC 239/2026 places the CSLL change inside Q1 of scenario year 2027.
// Allocate the quarter's excess proportionally to the monthly activity bases at each rate.
function csllUplift(inputs,year,rates){
  const csllByMonth=[],basesByRate=new Map();
  for(const row of inputs){
    const rate=year===2027&&row.month<3?previousIncrease:PRESUMPTION_INCREASE;
    csllByMonth.push({month:row.month,rate});
    const sales=decimal(row.presumedSalesRevenue??row.cbsIbsSalesBase??row.salesRevenue);
    const services=decimal(row.presumedServiceRevenue??row.cbsIbsServicesBase??row.serviceRevenue);
    const activityBase=add(mul(sales,decimal(rates.csSales)),mul(services,decimal(rates.csServices)));
    basesByRate.set(rate,add(basesByRate.get(rate)??zero(),activityBase));
  }
  const mixedNegative=basesByRate.size>1&&[...basesByRate.values()].some(base=>base.n<0n);
  return {csllByMonth,mixedNegative,weightedBase:total([...basesByRate].map(([rate,base])=>mul(base,decimal(rate))))};
}
function provisionFor(values,irBase,csBase,irIncrease,csIncrease,limit){
  const irTotal=add(irBase,irIncrease),csTotal=add(csBase,csIncrease),excessBase=positive(sub(irTotal,decimal(limit)));
  const irpjNormalCents=roundedCents(mul(irTotal,decimal('0.15'))),irpjAdditionalCents=roundedCents(mul(excessBase,decimal('0.1')));
  const provision={irpjNormalCents,irpjAdditionalCents,irpjTotalCents:irpjNormalCents+irpjAdditionalCents,csllCents:roundedCents(mul(csTotal,decimal('0.09')))};
  const bases={salesRevenue:amount(values.sales),serviceRevenue:amount(values.services),revenue:amount(add(values.sales,values.services)),preTax:values.preTax===null?null:amount(values.preTax),
    irpjBaseWithoutIncrease:amount(irBase),csllBaseWithoutIncrease:amount(csBase),irpjIncrease:amount(irIncrease),csllIncrease:amount(csIncrease),
    irpjBase:amount(irTotal),csllBase:amount(csTotal),irpjAdditionalLimit:limit,irpjBaseWithinLimit:amount(sub(irTotal,excessBase)),irpjExcessBase:amount(excessBase)};
  return {bases,provision,exactBases:{irpjBase:exact(irTotal),irpjExcessBase:exact(excessBase),csllBase:exact(csTotal),preTax:values.preTax===null?null:exact(values.preTax)}};
}

function activityBase(values,salesRate,serviceRate){
  return positive(add(mul(values.presumedSales,decimal(salesRate)),mul(values.presumedServices,decimal(serviceRate))));
}
// A missing quarter can consume all prior capacity. Only consecutive, complete
// quarters after that gap establish a lower bound for the managerial comparison.
function minimumCarryBefore(quarter,previousPeriods){
  let floor=zero();
  for(let q=1;q<quarter;q++){
    const previous=previousPeriods.get(q);
    if(!previous?.complete||!previous.available){floor=zero();continue;}
    const {sales,services}=sums(previous.inputs);
    floor=positive(sub(add(floor,decimal(LC_QUARTER)),positive(add(sales,services))));
  }
  return floor;
}
function periodFor(regimeId,quarter,inputs,year,rates,previousPeriods,overrideExcess=null,managerialRealLossZero=false,janSepCumulative=false){
  const expectedMonths=[quarter*3-2,quarter*3-1,quarter*3],observedMonths=inputs.map(row=>row.month),missingMonths=expectedMonths.filter(month=>!observedMonths.includes(month));
  const complete=missingMonths.length===0,throughMonth=observedMonths.at(-1),sourceMonths=inputs.map(row=>row.sourceMonth);
  const sourceYears=[...new Set(sourceMonths.map(value=>value.slice(0,4)))];
  const period={regimeId,quarter,periodId:`${year}-Q${quarter}`,sourceQuarter:sourceYears.length===1?`${sourceYears[0]}-Q${quarter}`:null,throughMonth,expectedMonths,observedMonths,missingMonths,sourceMonths,inputs:inputs.map(row=>({...row,...(row.preTaxExact?{preTaxExact:{...row.preTaxExact}}:{})})),complete,
    available:false,status:'UNAVAILABLE',reason:'',bases:null,exactBases:null,provision:null,closure:null,lc224:null};
  const pending=reason=>({...period,reason,closure:closure(false,reason,null)});
  if(regimeId==='presumed'&&inputs.some(row=>row.presumedAvailable===false))return pending('Receita para a presunção indisponível. Confira os débitos de CBS e IBS da competência.');
  const values=sums(inputs),revenue=add(values.sales,values.services);
  let irBase,csBase,irIncrease=zero(),csIncrease=zero(),lc224=null;
  if(regimeId==='actual'){
    if(values.preTax===null)return pending('Resultado antes de IRPJ/CSLL indisponível em uma ou mais competências do trimestre.');
    // Never assess IRPJ or CSLL on a non-positive taxable quarter.
    // A negative monthly tax movement is only a reversal of a prior provision.
    const taxableResult=managerialRealLossZero?zero():positive(values.preTax);
    irBase=taxableResult;csBase=taxableResult;
  }else{
    // LC 224 thresholds and the proportion exceeding them use gross activity revenue.
    // Signed monthly activity values are accumulated before the non-negative
    // quarterly tax base is applied. A return month can reverse a provision.
    irBase=activityBase(values,rates.irSales,rates.irServices);
    csBase=activityBase(values,rates.csSales,rates.csServices);
    const csUplift=csllUplift(inputs,year,rates);
    const priorHistoryComplete=Array.from({length:quarter-1},(_,index)=>previousPeriods.get(index+1)).every(row=>row?.complete&&row.available&&row.lc224?.carryOut!==null);
    const carryIn=quarter===1?zero():priorHistoryComplete?decimal(previousPeriods.get(quarter-1).lc224.carryOut):null;
    const allowance=carryIn===null?null:add(decimal(LC_QUARTER),carryIn);
    let excess=overrideExcess,estimate=null;
    if(excess===null){
      if(allowance!==null)excess=positive(sub(revenue,allowance));
      else if(compare(revenue,decimal(LC_QUARTER))<=0)excess=zero();
      else if(janSepCumulative){
        // Never record the unknown carry as zero or close a quarter from this estimate.
        const minimumCarry=minimumCarryBefore(quarter,previousPeriods);
        const minimumAllowance=add(decimal(LC_QUARTER),minimumCarry);
        estimate={method:'JAN_SEP_MINIMUM_CARRY_V1',minimumCarry:amount(minimumCarry),minimumAllowance:amount(minimumAllowance)};
        excess=positive(sub(revenue,minimumAllowance));
      }
    }
    lc224={applicable:year>=2026,scenarioYear:year,quarterLimit:LC_QUARTER,annualLimit:LC_ANNUAL,priorHistoryComplete,
      upliftRates:{irpj:PRESUMPTION_INCREASE,csllByMonth:csUplift.csllByMonth,
        csllEffective:csBase.n>0n&&!csUplift.mixedNegative?amount(div(csUplift.weightedBase,csBase)):null},
      carryIn:carryIn===null?null:amount(carryIn),allowance:allowance===null?null:amount(allowance),excessRevenue:excess===null?null:amount(excess),
      exactExcessRevenue:excess===null?null:exact(excess),
      carryOut:allowance===null?null:amount(positive(sub(allowance,positive(revenue)))),annualAdjustmentApplied:overrideExcess!==null,
      ...(estimate?{estimate}:{})};
    lc224.irpjActivityBase=amount(irBase);
    lc224.csllActivityBase=amount(csBase);
    period.lc224=lc224;
    if(excess===null)return pending('Histórico dos trimestres anteriores incompleto: saldo do limite da LC 224/2025 não determinado.');
    if(excess.n>0n&&(values.presumedSales.n<0n||values.presumedServices.n<0n||revenue.n<=0n))return pending('Receita líquida negativa por atividade exige conferência antes de repartir o excedente da LC 224/2025.');
    if(excess.n>0n){
      if(csUplift.mixedNegative)return pending('A base das atividades em uma das faixas de vigência da CSLL é negativa. Confira as devoluções para repartir o excedente do trimestre.');
      const excessShare=div(excess,revenue);
      irIncrease=mul(excessShare,mul(irBase,decimal(PRESUMPTION_INCREASE)));
      csIncrease=mul(excessShare,positive(csUplift.weightedBase));
    }
  }
  if(regimeId==='presumed'){irBase=add(irBase,values.financialIncome);csBase=add(csBase,values.financialIncome);}
  const {bases,exactBases,provision}=provisionFor(values,irBase,csBase,irIncrease,csIncrease,LIMIT);
  const reason=complete?(regimeId==='actual'?(managerialRealLossZero?'Comparação gerencial Jan–Set com prejuízo acumulado: IRPJ e CSLL projetados em zero, sem cancelar tributos trimestrais legalmente devidos.':values.preTax.n<=0n?'Sem base tributável positiva no trimestre: IRPJ e CSLL devidos são zero. Uma provisão mensal anterior pode ser estornada.':'Estimativa gerencial trimestral; não inclui ajustes fiscais, estoques ou compensação de prejuízos.'):'Trimestre completo calculado com os dados e as premissas capturados.'):
    `Provisão cumulativa somente das competências conhecidas; faltam ${missingMonths.map(value=>String(value).padStart(2,'0')).join(', ')} para concluir o trimestre. O limite do adicional permanece R$ 60.000.`;
  // In Q4 a missing earlier quarter also prevents the statutory annual review.
  const closeAvailable=complete&&!lc224?.estimate&&!(regimeId==='presumed'&&quarter===4&&!lc224.priorHistoryComplete);
  const closeReason=lc224?.estimate?'Lucro Presumido estimado com histórico parcial. Apenas o saldo mínimo demonstrável foi considerado. Confira os meses ausentes antes do fechamento.':
    closeAvailable?reason:complete?'Histórico anual incompleto: ajuste de encerramento da LC 224/2025 indisponível.':reason;
  return {...period,available:true,status:closeAvailable?'CONFIRMED':'PROVISIONAL',reason:closeReason,bases,
    exactBases,
    provision,closure:closure(closeAvailable,closeReason,provision),lc224};
}
function aggregate(periods,previousProvision,scope,forceReason=''){
  const available=periods.length>0&&periods.every(period=>period.available)&&previousProvision!==null&&!forceReason;
  const complete=periods.length>0&&periods.every(period=>period.complete);
  const allClosed=available&&periods.every(period=>period.closure.available);
  const reason=forceReason||(!available?periods.find(period=>!period.available)?.reason||'Provisão anterior indisponível.':allClosed?
    'Soma dos períodos trimestrais capturados e conciliados; cada componente foi arredondado a centavos em seu próprio período.':
    'Provisão com as competências conhecidas; fechamento incompleto indisponível. '+[...new Set(periods.filter(period=>!period.closure.available).map(period=>period.reason))].join(' '));
  const provision=available?sumTaxes(periods.map(period=>period.provision)):null;
  const bases=available?Object.fromEntries(BASE_KEYS.map(key=>[key,periods.some(period=>period.bases[key]===null)?null:periods.reduce((sum,period)=>sum+period.bases[key],0)])):null;
  return {available,status:!available?'UNAVAILABLE':allClosed?'CONFIRMED':'PROVISIONAL',reason,scope,complete,periods,bases,provision,
    previousProvision:available?{...previousProvision}:null,movement:available?subtractTaxes(provision,previousProvision):null,
    closure:closure(allClosed,reason,provision),annualAdjustmentApplied:periods.some(period=>period.lc224?.annualAdjustmentApplied)};
}
// Jan–Sep is one managerial window. Keep the captured quarters for the
// presumption uplifts, but never sum their tax provisions or their profit floors.
function cumulativeAssessment(periods,previousProvision,scope,rates){
  const inputs=periods.flatMap(period=>period.inputs),complete=inputs.length===9;
  const available=previousProvision!==null&&periods.every(period=>period.available);
  const reason=!available?periods.find(period=>!period.available)?.reason||'Provisão anterior indisponível.':
    periods.some(period=>period.lc224?.estimate)?`Lucro Presumido estimado com ${inputs.length} de 9 competências. O saldo de limite dos trimestres anteriores é incerto. Confira os meses ausentes.`:
    complete?'Simulação gerencial acumulada de janeiro a setembro.':
      'Simulação gerencial parcial com '+inputs.length+' de 9 competências. Confira a cobertura antes de utilizar o resultado.';
  let bases=null,provision=null;
  if(available){
    const values=sums(inputs);
    let irBase,csBase,irIncrease=zero(),csIncrease=zero();
    if(periods[0].regimeId==='actual'){
      irBase=csBase=positive(values.preTax);
    }else{
      irBase=add(activityBase(values,rates.irSales,rates.irServices),values.financialIncome);
      csBase=add(activityBase(values,rates.csSales,rates.csServices),values.financialIncome);
      // Recover each exact quarterly uplift before any tax is rounded. A return
      // in a later quarter also reduces the ordinary accumulated presumption.
      for(const period of periods){
        const part=sums(period.inputs);
        const increase=(key,salesRate,serviceRate)=>sub(decimal(period.exactBases[key]),
          add(activityBase(part,salesRate,serviceRate),part.financialIncome));
        irIncrease=add(irIncrease,increase('irpjBase',rates.irSales,rates.irServices));
        csIncrease=add(csIncrease,increase('csllBase',rates.csSales,rates.csServices));
      }
    }
    ({bases,provision}=provisionFor(values,irBase,csBase,irIncrease,csIncrease,inputs.length*MONTHLY_LIMIT));
  }
  const closed=available&&complete;
  return {available,status:!available?'UNAVAILABLE':closed?'CONFIRMED':'PROVISIONAL',reason,scope,complete,periods,bases,provision,
    previousProvision:available?{...previousProvision}:null,movement:available?subtractTaxes(provision,previousProvision):null,
    closure:closure(closed,reason,provision),annualAdjustmentApplied:false};
}

// The LC 224 increment uses each quarter's coefficient. A report covering several
// quarters also shows the ratio for the whole period as an informational average.
export function presumedActivityCoefficient(assessment,activityBase){
  if(!assessment?.available||assessment.bases.revenue<=0)return 0;
  return assessment.periods.reduce((sum,period)=>sum+period.lc224[activityBase],0)/assessment.bases.revenue;
}
export const PRESUMED_COEFFICIENT_FORMULA='Base presumida das atividades, sem receitas financeiras e sem acréscimo, dividida pela receita bruta de vendas e serviços. No consolidado, a razão é informativa. Cada trimestre aplica seu próprio coeficiente.';
export const PRESUMED_EXCESS_FORMULA='Limite de R$ 1.250.000 por trimestre, acrescido do saldo anterior conhecido. No encerramento com doze competências, o limite anual é de R$ 5 milhões. Se o excedente anual for menor que a soma dos excedentes já provisionados, o simulador o distribui na proporção desses excedentes e ajusta a diferença em dezembro.';
export const PRESUMED_INCREASE_FORMULA='A fração da receita bruta trimestral acima do limite incide sobre as bases presumidas das atividades, sem receitas financeiras. O acréscimo relativo é de 20% para o IRPJ. Na CSLL, é de 10% em janeiro e fevereiro de 2027 e de 20% a partir de março de 2027. No trimestre de transição, o simulador reparte o excedente proporcionalmente às bases das atividades por competência.';
function annualReview(periods,year,rates){
  const original=[1,2,3,4].map(quarter=>periods.get(quarter));
  if(original.some(period=>!period?.available||!period.complete))return null;
  const annualRevenue=total(original.flatMap(period=>period.inputs).map(row=>add(decimal(row.salesRevenue),decimal(row.serviceRevenue))));
  const annualExcess=positive(sub(annualRevenue,decimal(LC_ANNUAL)));
  const priorExcess=original.slice(0,3).map(period=>decimal(period.lc224.exactExcessRevenue));
  const priorSum=total(priorExcess);
  // IN RFB 2.305/2025, art. 15, § 5º: apportion the smaller annual excess to the
  // quarters that previously exceeded the allowance, before rounding their tax components.
  const priorShare=compare(annualExcess,priorSum)<0?div(annualExcess,priorSum):decimal(1);
  const adjustedExcess=priorExcess.map(excess=>mul(excess,priorShare));
  adjustedExcess.push(positive(sub(annualExcess,priorSum)));
  const revised=new Map();
  for(const [index,period] of original.entries()){
    const review=periodFor('presumed',index+1,period.inputs,year,rates,revised,adjustedExcess[index]);
    review.lc224.originalExcessRevenue=period.lc224.excessRevenue;
    revised.set(index+1,review);
  }
  return [...revised.values()];
}
/**
 * Monthly DRE tax = cumulative liability of this window - the provision
 * already recognised. On December's LC224 review the bridge spans the year.
 */
export function assessQuarterlyIncomeTaxes({year,months,rates=DEFAULT_PRESUMPTIONS,regimeIds=['presumed','actual'],basis='ACTUAL_REPORT_MONTHS',annualLossZeroForReal=false,janSepCumulative=false}){
  check([2027,2028].includes(year),'Ano do cenário inválido para a apuração trimestral.');
  check(Array.isArray(months)&&months.length>=1&&months.length<=12,'Competências inválidas para a apuração trimestral.');
  check(['ACTUAL_REPORT_MONTHS','UNIFORM_PROJECTION'].includes(basis),'Origem da apuração trimestral inválida.');
  check(typeof annualLossZeroForReal==='boolean'&&(!annualLossZeroForReal||basis==='ACTUAL_REPORT_MONTHS'),'Regra de prejuízo do Lucro Real inválida para este período.');
  check(Array.isArray(regimeIds)&&new Set(regimeIds).size===regimeIds.length&&regimeIds.every(id=>['presumed','actual'].includes(id)),'Regimes de IRPJ/CSLL inválidos.');
  for(const key of Object.keys(DEFAULT_PRESUMPTIONS))check(typeof rates[key]==='number'&&Number.isFinite(rates[key])&&rates[key]>=0&&rates[key]<=1,'Coeficiente de presunção inválido.');
  const seen=new Set(),sourceSeen=new Set(),sourceYears=new Set();
  const adjustedRevenue=months.some(row=>row&&(Object.hasOwn(row,'cbsIbsSalesBase')||Object.hasOwn(row,'cbsIbsServicesBase')));
  const netRevenue=months.some(row=>row&&(Object.hasOwn(row,'presumedSalesRevenue')||Object.hasOwn(row,'presumedServiceRevenue')));
  check(!(netRevenue&&adjustedRevenue),'Use uma única regra de receita para todas as competências da presunção.');
  const ordered=months.map(row=>{
    check(row&&/^\d{4}-(0[1-9]|1[0-2])$/.test(row.sourceMonth)&&row.month===Number(row.sourceMonth.slice(5))&&!seen.has(row.month)&&!sourceSeen.has(row.sourceMonth),'Competências fiscais ausentes, incoerentes ou duplicadas.');
    seen.add(row.month);sourceSeen.add(row.sourceMonth);sourceYears.add(row.sourceMonth.slice(0,4));
    for(const key of ['salesRevenue','serviceRevenue'])check(typeof row[key]==='number'&&Number.isFinite(row[key])&&Math.abs(row[key])<=1e12,'Receita fiscal inválida.');
    if(netRevenue)for(const key of ['presumedSalesRevenue','presumedServiceRevenue'])check(Number.isFinite(row[key])&&Math.abs(row[key])<=1e12,'Receita após os débitos de CBS e IBS por atividade inválida.');
    if(adjustedRevenue)for(const key of ['cbsIbsSalesBase','cbsIbsServicesBase'])check(Number.isFinite(row[key])&&Math.abs(row[key])<=1e12,'Base CBS/IBS por atividade inválida.');
    check(row.financialIncome===undefined||typeof row.financialIncome==='number'&&Number.isFinite(row.financialIncome)&&row.financialIncome>=0&&row.financialIncome<=1e12,'Receita financeira inválida.');
    check(row.serviceRevenue>=0,'Receita de serviços inválida.');
    check(row.actualAvailable===false&&row.preTax===null||typeof row.preTax==='number'&&Number.isFinite(row.preTax)&&Math.abs(row.preTax)<=1e13,'Resultado antes dos tributos inválido.');
    if(row.preTaxExact!=null){
      const exactValue=amount(decimal(row.preTaxExact));
      const operandMagnitude=Math.max(Math.abs(row.salesRevenue),Math.abs(row.serviceRevenue),Math.abs(exactValue),Math.abs(row.preTax??0));
      check(row.preTax!==null&&Math.abs(exactValue-row.preTax)<=Math.max(1e-7,32*Number.EPSILON*operandMagnitude),'Base decimal de IRPJ/CSLL não corresponde ao resultado capturado.');
    }
    return {...row,...(row.preTaxExact?{preTaxExact:{...row.preTaxExact}}:{}),actualAvailable:row.actualAvailable!==false};
  }).sort((a,b)=>a.month-b.month);
  check(sourceYears.size===1,'As competências de IRPJ/CSLL precisam pertencer ao mesmo ano de origem.');
  check(typeof janSepCumulative==='boolean'&&(!janSepCumulative||
    (basis==='ACTUAL_REPORT_MONTHS'&&!annualLossZeroForReal&&ordered.every(row=>row.month<=9))),
    'Acumulado gerencial restrito às competências de janeiro a setembro.');
  // Only for an evidenced Jan–Set managerial loss, never for legal quarterly debts.
  const signedYear=annualLossZeroForReal&&regimeIds.includes('actual')&&ordered.every(row=>row.actualAvailable!==false&&row.preTax!==null)?
    total(ordered.map(row=>decimal(row.preTaxExact??row.preTax))):null;
  const realAnnualLossZero=signedYear!==null&&signedYear.n<=0n;
  const baseContainer={version:INCOME_TAX_ASSESSMENT_VERSION,method:janSepCumulative?JAN_SEP_INCOME_TAX_METHOD:INCOME_TAX_METHOD,scenarioYear:year,rounding:'HALF_UP_COMPONENT_CENTS',basis,
    ...(regimeIds.includes('presumed')?{presumptionIncreasePolicy:'LC239_2026'}:{}),
    ...(netRevenue?{presumedRevenueBasis:'REVENUE_LESS_CBS_IBS_DEBITS'}:adjustedRevenue?{presumedRevenueBasis:'CBS_IBS_BY_ACTIVITY'}:{}),
    ...(realAnnualLossZero?{realAnnualLossZero:'JAN_SEP_MANAGERIAL_V1'}:{}),
    presumptionRates:Object.fromEntries(Object.keys(DEFAULT_PRESUMPTIONS).map(key=>[key,rates[key]]))};
  const monthlyAssessments=Object.fromEntries(ordered.map(row=>[row.sourceMonth,{...baseContainer,frame:'MONTH',sourceMonths:[row.sourceMonth],regimes:{}}]));
  const consolidated={...baseContainer,frame:'CONSOLIDATED',sourceMonths:ordered.map(row=>row.sourceMonth),regimes:{}};
  for(const regimeId of regimeIds){
    const periods=new Map(),groups=new Map(),previousByQuarter=new Map(),movements=[];
    let annualPeriods=null,previousCumulative=zeroTaxes();
    for(const row of ordered){
      const quarter=Math.ceil(row.month/3),inputs=groups.get(quarter)||[];inputs.push(row);groups.set(quarter,inputs);
      const period=periodFor(regimeId,quarter,inputs,year,rates,periods,null,realAnnualLossZero&&regimeId==='actual',janSepCumulative);
      periods.set(quarter,period);
      let assessment;
      const review=regimeId==='presumed'&&row.month===12?annualReview(periods,year,rates):null;
      if(janSepCumulative){
        assessment=cumulativeAssessment([...periods.values()],previousCumulative,'JAN_SEP',rates);
        previousCumulative=assessment.provision;
      }else if(review){
        const previous=movements.every(value=>value!==null)?sumTaxes(movements):null;
        assessment=aggregate(review,previous,'ANNUAL_ADJUSTMENT');annualPeriods=review;
      }else{
        const previous=previousByQuarter.has(quarter)?previousByQuarter.get(quarter):zeroTaxes();
        assessment=aggregate([period],previous,'QUARTER');
      }
      previousByQuarter.set(quarter,period.provision);
      monthlyAssessments[row.sourceMonth].regimes[regimeId]=assessment;
      movements.push(assessment.movement);
    }
    const closingPeriods=annualPeriods||[...periods.values()];
    const failed=movements.some(value=>value===null)?'Uma ou mais competências não têm movimento de IRPJ/CSLL conciliável; o total do período não está confirmado.':'';
    const assessment=janSepCumulative?cumulativeAssessment(closingPeriods,failed?null:zeroTaxes(),'PERIOD',rates):
      aggregate(closingPeriods,zeroTaxes(),'PERIOD',failed);
    if(assessment.available){
      const movementSum=sumTaxes(movements);
      check(AMOUNT_KEYS.every(key=>movementSum[key]===assessment.provision[key]),'Movimentos mensais não conciliam com a apuração do período.');
      assessment.movement=movementSum;
    }
    consolidated.regimes[regimeId]=assessment;
  }
  return {incomeTaxAssessment:consolidated,monthlyAssessments};
}
