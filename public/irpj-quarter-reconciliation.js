/** Audit captured provisions. Never replace a saved tax with a new calculation. */
export const QUARTERLY_IRPJ_RECONCILIATION_VERSION='IRPJ_RECONCILIATION_V2';
export const QUARTERLY_IRPJ_RECONCILIATION_KEYS=Object.freeze([
  'irpjTaxBase','irpjAdditionalLimit','irpjBaseWithinLimit','irpjExcessBase',
  'irpjNormalAssessed','irpjAdditionalAssessed','irpjTotalAssessed','irpjPreviousProvision','irpjCurrentMovement'
]);
const TAX_KEYS=['irpjNormalCents','irpjAdditionalCents','irpjTotalCents','csllCents'];
const RATE_KEYS=['irSales','irServices','csSales','csServices'];
const LEGACY_ACTIVITY_BASIS='CBS_IBS_BY_ACTIVITY';
const NET_ACTIVITY_BASIS='REVENUE_LESS_CBS_IBS_DEBITS';
const GROSS_ACTIVITY_KEYS=['salesRevenue','serviceRevenue'];
const LEGACY_ACTIVITY_KEYS=['cbsIbsSalesBase','cbsIbsServicesBase'];
const NET_ACTIVITY_KEYS=['presumedSalesRevenue','presumedServiceRevenue'];
const BASE_KEYS=['irpjBase','csllBase','irpjAdditionalLimit','irpjBaseWithinLimit','irpjExcessBase'];
const JAN_SEP_METHOD='JAN_SEP_CUMULATIVE_PROVISION';
const QUARTERLY_METHOD='QUARTERLY_CUMULATIVE_PROVISION';
const EMPTY='A apuração do IRPJ está ausente ou incompleta nesta versão.';
const INVALID='A apuração do IRPJ não concilia com as bases, provisões ou movimentos salvos.';
const PERIOD='As competências e os trimestres do IRPJ estão ausentes, duplicados ou divergem do período salvo.';
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const close=(a,b)=>finite(a)&&finite(b)&&Math.abs(a-b)<=Math.max(1e-7,8*Number.EPSILON*Math.max(Math.abs(a),Math.abs(b)));
const same=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((value,index)=>value===b[index]);
const sourceMonth=value=>typeof value==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const unique=(rows,key,value)=>{const matches=Array.isArray(rows)?rows.filter(row=>row?.[key]===value):[];return matches.length===1?matches[0]:null;};
const unavailable=(reason=EMPTY,status='UNAVAILABLE')=>({available:false,status,reason,version:QUARTERLY_IRPJ_RECONCILIATION_VERSION,
  values:Object.fromEntries(QUARTERLY_IRPJ_RECONCILIATION_KEYS.map(key=>[key,null])),componentMovements:null});
const zero=()=>Object.fromEntries(TAX_KEYS.map(key=>[key,0]));
const amounts=(value,signed=false)=>value&&TAX_KEYS.every(key=>Number.isSafeInteger(value[key])&&(signed||value[key]>=0))&&
  value.irpjTotalCents===value.irpjNormalCents+value.irpjAdditionalCents;
const equalAmounts=(a,b)=>amounts(a,true)&&amounts(b,true)&&TAX_KEYS.every(key=>a[key]===b[key]);
const sumAmounts=values=>Object.fromEntries(TAX_KEYS.map(key=>[key,values.reduce((total,value)=>total+value[key],0)]));

export function usesQuarterlyIncomeTax(result){
  return !!result&&(Object.hasOwn(result,'incomeTaxAssessment')||
    [result.modelVersion,result.version].some(value=>String(value||'').includes('quarterly-income-tax'))||
    result.monthlyResults?.some(row=>Object.hasOwn(row?.result||{},'incomeTaxAssessment'))===true);
}

function rational(value){
  if(!value||typeof value.numerator!=='string'||typeof value.denominator!=='string'||
     !/^-?\d{1,128}$/.test(value.numerator)||!/^\d{1,128}$/.test(value.denominator))return null;
  const numerator=BigInt(value.numerator),denominator=BigInt(value.denominator);
  return denominator>0n?{numerator,denominator}:null;
}
function exactTax(exact,rate){
  return roundedTax(rational(exact),rate);
}
function roundedTax(value,rate){
  if(!value||value.numerator<0n)return null;
  // Bases are reais. Multiplying by 15, 10 or 9 gives the corresponding tax in cents.
  const numerator=value.numerator*BigInt(rate),rounded=(2n*numerator+value.denominator)/(2n*value.denominator);
  const cents=Number(rounded);
  return Number.isSafeInteger(cents)?cents:null;
}
function exactMatches(exact,value){
  const parsed=rational(exact);
  return !!parsed&&close(Number(parsed.numerator)/Number(parsed.denominator),value);
}
function numberRational(value){
  if(!finite(value))return null;
  const match=/^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if(!match)return null;
  const exponent=Number(match[4]||0)-(match[3]?.length||0);
  if(Math.abs(exponent)>128)return null;
  let numerator=BigInt((match[1]||'')+match[2]+(match[3]||'')),denominator=1n;
  if(exponent<0)denominator=10n**BigInt(-exponent);else numerator*=10n**BigInt(exponent);
  return {numerator,denominator};
}
const equalRational=(a,b)=>!!a&&!!b&&a.numerator*b.denominator===b.numerator*a.denominator;
const addRational=(a,b)=>({numerator:a.numerator*b.denominator+b.numerator*a.denominator,denominator:a.denominator*b.denominator});
const subtractRational=(a,b)=>addRational(a,{numerator:-b.numerator,denominator:b.denominator});
const rationalAmount=value=>Number(value.numerator)/Number(value.denominator);
const multiplyRational=(a,b)=>({numerator:a.numerator*b.numerator,denominator:a.denominator*b.denominator});
const positiveRational=value=>value.numerator>0n?value:{numerator:0n,denominator:1n};
// Independently check the saved transition schedule before reproducing either increase.
function csllUpliftBands(period,context){
  const schedule=period.lc224?.upliftRates;
  if(schedule?.irpj!==0.2||!Array.isArray(schedule.csllByMonth)||schedule.csllByMonth.length!==period.inputs.length)return null;
  const bands=new Map();
  for(const [index,row] of period.inputs.entries()){
    const expected=context.year===2027&&row.month<3?0.1:0.2;
    const captured=schedule.csllByMonth[index];
    if(captured?.month!==row.month||captured.rate!==expected)return null;
    const sales=numberRational(row[context.activityKeys[0]]);
    const services=numberRational(row[context.activityKeys[1]]);
    const activity=addRational(multiplyRational(sales,numberRational(context.rates.csSales)),multiplyRational(services,numberRational(context.rates.csServices)));
    bands.set(expected,bands.has(expected)?addRational(bands.get(expected),activity):activity);
  }
  return bands;
}
// Independently apportion each posted monthly debit in cents before checking the
// captured presumption revenue. Purchase credits never enter either activity.
function verifyNetRevenue(captured,values,dre,divisor){
  const signedAmounts=[values.cbsIbsSalesBase,values.cbsIbsServicesBase,-dre.cbsDebit/divisor,-dre.ibsDebit/divisor];
  if(!finite(dre.cbsDebit)||!finite(dre.ibsDebit)||dre.cbsDebit>0||dre.ibsDebit>0)return false;
  const cents=signedAmounts.map(value=>Math.round(value*100));
  if(cents.some((n,i)=>!Number.isSafeInteger(n)||!close(n/100,signedAmounts[i])))return false;
  const [sales,services,cbs,ibs]=cents.map(n=>BigInt(Math.max(0,n)));
  const total=sales+services;
  if(total===0n&&(cbs!==0n||ibs!==0n))return false;
  const salesShare=debit=>total===0n?0n:(2n*debit*sales+total)/(2n*total);
  const salesDebit=salesShare(cbs)+salesShare(ibs);
  const expected=[values.sales-Number(salesDebit)/100,values.services-Number(cbs+ibs-salesDebit)/100];
  const memoryIds=['presumed.salesRevenueAfterDebits','presumed.serviceRevenueAfterDebits'];
  for(const [i,key] of NET_ACTIVITY_KEYS.entries()){
    const entry=unique(captured.memory,'id',memoryIds[i]);
    if(entry?.unit!=='currency'||entry.availability==='UNAVAILABLE'||!finite(entry.value)||!close(expected[i],entry.value/divisor))return false;
    values[key]=entry.value/divisor;
  }
  return true;
}
function closureMatches(closure,complete,provision){
  return !!closure&&typeof closure.available==='boolean'&&(!closure.available||complete)&&
    closure.status===(closure.available?'CONFIRMED':'UNAVAILABLE')&&
    (closure.available?equalAmounts(closure.taxes,provision):closure.taxes===null);
}
function containerMatches(container,frame,months,year,basis,rates,method){
  return container?.version==='INCOME_TAX_ASSESSMENT_V2'&&container.method===method&&
    container.rounding==='HALF_UP_COMPONENT_CENTS'&&container.frame===frame&&container.scenarioYear===year&&
    container.basis===basis&&same(container.sourceMonths,months)&&container.regimes&&typeof container.regimes==='object'&&
    RATE_KEYS.every(key=>finite(container.presumptionRates?.[key])&&container.presumptionRates[key]>=0&&container.presumptionRates[key]<=1&&container.presumptionRates[key]===rates?.[key]);
}

function periodProof(period,id,context){
  if(!period||period.regimeId!==id||!Number.isInteger(period.quarter)||period.quarter<1||period.quarter>4||
     period.periodId!==`${context.year}-Q${period.quarter}`)return PERIOD;
  const expected=[period.quarter*3-2,period.quarter*3-1,period.quarter*3];
  const observed=period.observedMonths,sources=period.sourceMonths;
  if(!same(period.expectedMonths,expected)||!Array.isArray(observed)||observed.length<1||
     observed.some((month,index)=>!expected.includes(month)||(index>0&&observed[index-1]>=month))||
     period.throughMonth!==observed.at(-1)||!Array.isArray(sources)||sources.length!==observed.length||
     sources.some((month,index)=>!sourceMonth(month)||Number(month.slice(5))!==observed[index]||!context.months.includes(month))||
     new Set(sources).size!==sources.length||!same(period.missingMonths,expected.filter(month=>!observed.includes(month)))||
     period.complete!==(observed.length===3))return PERIOD;
  const capturedSources=context.months.filter(value=>expected.includes(Number(value.slice(5)))&&Number(value.slice(5))<=period.throughMonth).sort();
  if(!same(sources,capturedSources))return PERIOD;
  if(period.sourceQuarter!==`${sources[0].slice(0,4)}-Q${period.quarter}`&&
     !(context.basis==='UNIFORM_PROJECTION'&&period.sourceQuarter===null))return PERIOD;
  if(period.available!==true)return period.reason||EMPTY;
  if(period.status!==(period.closure?.available?'CONFIRMED':'PROVISIONAL')||!amounts(period.provision)||
     !closureMatches(period.closure,period.complete,period.provision))return INVALID;
  const bases=period.bases;
  if(!bases||BASE_KEYS.some(key=>!finite(bases[key])||bases[key]<0)||bases.irpjAdditionalLimit!==60000||
     !close(bases.irpjBaseWithinLimit,Math.min(bases.irpjBase,60000))||
     !close(bases.irpjExcessBase,Math.max(0,bases.irpjBase-60000))||
     !close(bases.irpjBase,bases.irpjBaseWithinLimit+bases.irpjExcessBase))return INVALID;
  if(!['irpjBase','irpjExcessBase','csllBase'].every(key=>exactMatches(period.exactBases?.[key],bases[key]))||
     exactTax(period.exactBases.irpjBase,15)!==period.provision.irpjNormalCents||
     exactTax(period.exactBases.irpjExcessBase,10)!==period.provision.irpjAdditionalCents||
     exactTax(period.exactBases.csllBase,9)!==period.provision.csllCents)return INVALID;
  if(!equalRational(positiveRational(addRational(rational(period.exactBases.irpjBase),{numerator:-60000n,denominator:1n})),rational(period.exactBases.irpjExcessBase)))return INVALID;
  if(!Array.isArray(period.inputs)||period.inputs.length!==sources.length)return PERIOD;
  let grossRevenue={numerator:0n,denominator:1n};
  let signedPreTax={numerator:0n,denominator:1n},sales={numerator:0n,denominator:1n},services={numerator:0n,denominator:1n};
  for(const [index,input] of period.inputs.entries()){
    if(input?.sourceMonth!==sources[index]||input.month!==observed[index]||
       !finite(input.salesRevenue)||!finite(input.serviceRevenue))return PERIOD;
    const financial=context.financial(input.sourceMonth,id);
    if(!financial||!close(input.salesRevenue,financial.sales)||!close(input.serviceRevenue,financial.services)||
       !close(input.financialIncome??0,financial.financialIncome??0)||(id==='actual'&&!close(input.preTax,financial.preTax)))return INVALID;
    grossRevenue=addRational(grossRevenue,addRational(numberRational(input.salesRevenue),numberRational(input.serviceRevenue)));
    const activityKeys=id==='presumed'?context.activityKeys:GROSS_ACTIVITY_KEYS;
    if(activityKeys!==GROSS_ACTIVITY_KEYS&&(input.presumedAvailable===false||activityKeys.some(key=>!close(input[key],financial[key]))))return INVALID;
    sales=addRational(sales,numberRational(input[activityKeys[0]]));
    services=addRational(services,numberRational(input[activityKeys[1]]));
    if(id==='actual'){
      const exact=input.preTaxExact===undefined?numberRational(input.preTax):rational(input.preTaxExact);
      const exactValue=exact?Number(exact.numerator)/Number(exact.denominator):null;
      // This link alone tolerates cancellation in the captured floating-point DRE.
      // Bases and tax cents below still reconcile against the exact rational value.
      const operandTolerance=Math.max(1e-7,32*Number.EPSILON*Math.max(Math.abs(input.salesRevenue),Math.abs(input.serviceRevenue),Math.abs(input.preTax),Math.abs(exactValue)));
      if(!exact||!finite(input.preTax)||!finite(exactValue)||Math.abs(exactValue-input.preTax)>operandTolerance)return INVALID;
      signedPreTax=addRational(signedPreTax,exact);
    }
  }
  if(id==='actual'){
    const positiveBase=context.realAnnualLossZero||signedPreTax.numerator<0n?{numerator:0n,denominator:1n}:signedPreTax;
    if(!equalRational(signedPreTax,rational(period.exactBases.preTax))||
       !equalRational(positiveBase,rational(period.exactBases.irpjBase))||
       !equalRational(positiveBase,rational(period.exactBases.csllBase))||
       !exactMatches(period.exactBases.preTax,bases.preTax))return INVALID;
  }else{
    const lc=period.lc224,revenue=grossRevenue;
    const hasExact=context.lc239&&lc?.exactExcessRevenue!==undefined;
    if(hasExact&&!exactMatches(lc.exactExcessRevenue,lc.excessRevenue))return INVALID;
    const excess=hasExact?rational(lc.exactExcessRevenue):numberRational(lc?.excessRevenue);
    if(!excess||excess.numerator<0n||(excess.numerator>0n&&revenue.numerator<=0n))return INVALID;
    const bands=context.lc239?csllUpliftBands(period,context):null;
    if(context.lc239?!bands:period.lc224?.upliftRates!==undefined)return INVALID;
    if(excess.numerator>0n&&bands?.size>1&&[...bands.values()].some(base=>base.numerator<0n))return INVALID;
    for(const [baseKey,salesRate,serviceRate,plainKey,increaseKey] of [
      ['irpjBase','irSales','irServices','irpjBaseWithoutIncrease','irpjIncrease'],
      ['csllBase','csSales','csServices','csllBaseWithoutIncrease','csllIncrease']]){
      let plain=positiveRational(addRational(multiplyRational(sales,numberRational(context.rates[salesRate])),multiplyRational(services,numberRational(context.rates[serviceRate]))));
      let uplift=multiplyRational(plain,numberRational(context.lc239?0.2:0.1));
      if(context.lc239&&baseKey==='csllBase'){
        uplift={numerator:0n,denominator:1n};
        for(const [rate,base] of bands)uplift=addRational(uplift,multiplyRational(positiveRational(base),numberRational(rate)));
      }
      if(context.lc239&&baseKey==='csllBase'){
        const mixedNegative=bands.size>1&&[...bands.values()].some(base=>base.numerator<0n);
        const recorded=period.lc224.upliftRates.csllEffective;
        if(plain.numerator<=0n||mixedNegative){
          if(recorded!==null)return INVALID;
        }else if(!close(recorded,Number(uplift.numerator*plain.denominator)/Number(uplift.denominator*plain.numerator)))return INVALID;
      }
      const increase=excess.numerator===0n?{numerator:0n,denominator:1n}:
        multiplyRational(multiplyRational(excess,uplift),{numerator:revenue.denominator,denominator:revenue.numerator});
      for(const item of period.inputs){
        const financial=numberRational(item.financialIncome??0);
        if(!financial||financial.numerator<0n)return INVALID;
        plain=addRational(plain,financial);
      }
      if(!equalRational(addRational(plain,increase),rational(period.exactBases[baseKey]))||
         !close(Number(plain.numerator)/Number(plain.denominator),bases[plainKey])||
         !close(Number(increase.numerator)/Number(increase.denominator),bases[increaseKey]))return INVALID;
    }
  }
  return null;
}

// The final annual excess can be smaller than the amounts provisionally recognised.
function annualExcessMatches(periods){
  const zero=numberRational(0),subtract=(a,b)=>addRational(a,{numerator:-b.numerator,denominator:b.denominator});
  const quarterLimit=numberRational(1250000);
  let gross=zero,carry=zero;
  const original=[];
  for(const period of periods){
    const revenue=period.inputs.reduce((sum,row)=>addRational(sum,addRational(numberRational(row.salesRevenue),numberRational(row.serviceRevenue))),zero);
    gross=addRational(gross,revenue);
    const allowance=addRational(quarterLimit,carry),excess=positiveRational(subtract(revenue,allowance));
    if(period.lc224.annualAdjustmentApplied!==true||!close(Number(excess.numerator)/Number(excess.denominator),period.lc224.originalExcessRevenue))return false;
    original.push(excess);
    carry=positiveRational(subtract(allowance,positiveRational(revenue)));
  }
  const annual=positiveRational(subtract(gross,numberRational(5000000))),prior=original.slice(0,3).reduce(addRational,zero);
  const residual=subtract(annual,prior);
  return periods.every((period,index)=>{
    let expected=index===3?positiveRational(residual):original[index];
    if(index<3&&residual.numerator<0n){
      expected=multiplyRational(multiplyRational(annual,original[index]),{numerator:prior.denominator,denominator:prior.numerator});
    }
    const saved=period.lc224.exactExcessRevenue===undefined?numberRational(period.lc224.excessRevenue):rational(period.lc224.exactExcessRevenue);
    return equalRational(saved,expected);
  });
}

// In the Jan–Sep simulation, the quarterly evidence supplies the signed inputs
// and the LC 224 increases. Its individual tax provisions are not amounts due.
function accumulatedAmountsMatch(assessment,id,context){
  const {periods,bases,provision}=assessment;
  const inputs=periods.flatMap(period=>period.inputs);
  const sumField=(rows,key)=>rows.reduce((total,row)=>addRational(total,numberRational(row[key]??0)),numberRational(0));
  const sales=sumField(inputs,'salesRevenue'),services=sumField(inputs,'serviceRevenue');
  const limit=20000*inputs.length;
  if(!bases||!close(bases.salesRevenue,rationalAmount(sales))||!close(bases.serviceRevenue,rationalAmount(services))||
     !close(bases.revenue,rationalAmount(addRational(sales,services)))||bases.irpjAdditionalLimit!==limit)return false;
  let ir,cs;
  if(id==='actual'){
    const signed=periods.reduce((sum,period)=>addRational(sum,rational(period.exactBases.preTax)),numberRational(0));
    ir=cs=positiveRational(signed);
    if(!close(bases.preTax,rationalAmount(signed))||!close(bases.irpjBaseWithoutIncrease,rationalAmount(ir))||
       !close(bases.csllBaseWithoutIncrease,rationalAmount(cs))||bases.irpjIncrease!==0||bases.csllIncrease!==0)return false;
  }else{
    for(const [tax,salesRate,servicesRate] of [['irpj','irSales','irServices'],['csll','csSales','csServices']]){
      const plain=rows=>addRational(positiveRational(addRational(
        multiplyRational(sumField(rows,context.activityKeys[0]),numberRational(context.rates[salesRate])),
        multiplyRational(sumField(rows,context.activityKeys[1]),numberRational(context.rates[servicesRate])))),
        sumField(rows,'financialIncome'));
      // Subtract each quarter's own floor and financial income before applying
      // the single floor for the cumulative activity. Keep the exact increase.
      const increase=periods.reduce((sum,period)=>addRational(sum,subtractRational(
        rational(period.exactBases[tax+'Base']),plain(period.inputs))),numberRational(0));
      const base=plain(inputs);
      if(!close(bases[tax+'BaseWithoutIncrease'],rationalAmount(base))||
         !close(bases[tax+'Increase'],rationalAmount(increase)))return false;
      if(tax==='irpj')ir=addRational(base,increase);
      else cs=addRational(base,increase);
    }
  }
  const excess=positiveRational(subtractRational(ir,numberRational(limit)));
  return close(bases.irpjBase,rationalAmount(ir))&&close(bases.csllBase,rationalAmount(cs))&&
    close(bases.irpjBaseWithinLimit,Math.min(rationalAmount(ir),limit))&&close(bases.irpjExcessBase,rationalAmount(excess))&&
    provision.irpjNormalCents===roundedTax(ir,15)&&provision.irpjAdditionalCents===roundedTax(excess,10)&&
    provision.csllCents===roundedTax(cs,9);
}

// Reconcile a provisional limit independently of the income tax engine.
// An unknown balance must not be persisted as a confirmed carry or closure.
function partialLimitsMatch(periods){
  const limit=numberRational(1250000),none=numberRational(0);
  let carry=none,previous=0,gap=false;
  for(const period of periods){
    if(previous+1!==period.quarter){gap=true;carry=none;}
    const revenue=period.inputs.reduce((total,input)=>addRational(total,
      addRational(numberRational(input.salesRevenue),numberRational(input.serviceRevenue))),none);
    const lc=period.lc224,allowance=addRational(limit,carry);
    if(gap&&subtractRational(revenue,limit).numerator>0n){
      if(lc.estimate?.method!=='JAN_SEP_MINIMUM_CARRY_V1'||lc.priorHistoryComplete!==false||
         lc.carryIn!==null||lc.carryOut!==null||lc.allowance!==null||period.closure.available||
         !close(lc.estimate.minimumCarry,rationalAmount(carry))||!close(lc.estimate.minimumAllowance,rationalAmount(allowance))||
         !equalRational(rational(lc.exactExcessRevenue),positiveRational(subtractRational(revenue,allowance))))return false;
    }else if(lc.estimate!==undefined)return false;
    previous=period.quarter;
    if(!period.complete)gap=true;
    carry=period.complete?positiveRational(subtractRational(allowance,positiveRational(revenue))):none;
  }
  return true;
}

function assessmentProof(assessment,id,context,{month=null}={}){
  if(!assessment||typeof assessment.available!=='boolean')return {error:EMPTY};
  if(!assessment.available)return {error:assessment.reason||EMPTY};
  const periods=assessment.periods;
  if(!Array.isArray(periods)||!periods.length||new Set(periods.map(period=>period?.quarter)).size!==periods.length)return {error:PERIOD};
  if(context.accumulated){
    const covered=context.months.filter(key=>month===null||Number(key.slice(5))<=month);
    if(assessment.scope!==(month===null?'PERIOD':'JAN_SEP')||
       !same(periods.flatMap(period=>period?.sourceMonths),covered))return {error:PERIOD};
  }else if(month!==null){
    if(assessment.scope==='QUARTER'){
      if(periods.length!==1||periods[0].quarter!==Math.ceil(month/3)||periods[0].throughMonth!==month)return {error:PERIOD};
    }else if(assessment.scope!=='ANNUAL_ADJUSTMENT'||month!==12||periods.length!==4)return {error:PERIOD};
  }else if(assessment.scope!=='PERIOD')return {error:PERIOD};
  if(!context.accumulated&&(month===null||assessment.scope==='ANNUAL_ADJUSTMENT')){
    const capturedQuarters=[...new Set(context.months.map(value=>Math.ceil(Number(value.slice(5))/3)))].sort();
    if(!same(periods.map(period=>period.quarter),capturedQuarters)||periods.some(period=>
      period.throughMonth!==Math.max(...context.months.map(value=>Number(value.slice(5))).filter(value=>Math.ceil(value/3)===period.quarter))))return {error:PERIOD};
  }
  for(const period of periods){const error=periodProof(period,id,context);if(error)return {error};}
  if(id==='presumed'&&context.accumulated&&context.lc239&&!partialLimitsMatch(periods))return {error:INVALID};
  const complete=(!context.accumulated||periods.length===3)&&periods.every(period=>period.complete);
  if(context.lc239&&id==='presumed'&&complete&&periods.length===4&&!annualExcessMatches(periods))return {error:INVALID};
  if(assessment.complete!==complete||assessment.status!==(assessment.closure?.available?'CONFIRMED':'PROVISIONAL')||
     !amounts(assessment.provision)||!amounts(assessment.previousProvision)||!amounts(assessment.movement,true)||
     !closureMatches(assessment.closure,complete,assessment.provision))return {error:INVALID};
  if(context.accumulated){
    if(assessment.annualAdjustmentApplied!==false||assessment.closure.available!==complete||
       !accumulatedAmountsMatch(assessment,id,context))return {error:INVALID};
  }else{
    if(!equalAmounts(sumAmounts(periods.map(period=>period.provision)),assessment.provision))return {error:INVALID};
    for(const key of BASE_KEYS){
      if(!close(assessment.bases?.[key],periods.reduce((total,period)=>total+period.bases[key],0)))return {error:INVALID};
    }
  }
  if(TAX_KEYS.some(key=>assessment.movement[key]!==assessment.provision[key]-assessment.previousProvision[key])||
     (month===null&&!equalAmounts(assessment.previousProvision,zero())))return {error:INVALID};
  return {assessment};
}

/** Explicit metadata proves which monthly values were captured; a missing frame is never projected. */
export function reconcileQuarterlyIrpj(result,id,{sourceMonth:selected=null,expectedSourceMonths=null,expectedCount=null}={}){
  const root=result?.incomeTaxAssessment;
  if(!root)return unavailable();
  const year=root.scenarioYear,basis=root.basis,months=root.sourceMonths,rates=root.presumptionRates;
  const version=String(result.version),accumulated=version.includes('available-months')&&version.includes('used-credits');
  const method=accumulated?JAN_SEP_METHOD:QUARTERLY_METHOD;
  if(![2027,2028].includes(year)||!['ACTUAL_REPORT_MONTHS','UNIFORM_PROJECTION'].includes(basis)||
     !Array.isArray(months)||!months.length||months.length>12||months.some(value=>!sourceMonth(value))||
     new Set(months).size!==months.length||new Set(months.map(value=>value.slice(0,4))).size!==1||
     !containerMatches(root,'CONSOLIDATED',months,year,basis,rates,method))return unavailable(PERIOD);
  if(accumulated&&(basis!=='ACTUAL_REPORT_MONTHS'||root.realAnnualLossZero!==undefined||
     result.analysisPeriod?.version!=='JAN_SEP_V1'||!same(result.analysisPeriod.includedMonths,months)||
     months.some((value,index)=>Number(value.slice(5))>9||(index>0&&months[index-1]>=value))))return unavailable(PERIOD);
  if(expectedCount!==null&&expectedCount!==undefined&&expectedCount!==months.length)return unavailable(PERIOD);
  if(expectedSourceMonths!==null&&expectedSourceMonths!==undefined&&
     (!Array.isArray(expectedSourceMonths)||!same([...expectedSourceMonths].sort(),[...months].sort())))return unavailable(PERIOD);
  const entries=basis==='ACTUAL_REPORT_MONTHS'?result.monthlyResults:
    Object.entries(root.monthlyAssessments||{}).map(([key,value])=>({sourceMonth:key,month:Number(key.slice(5)),assessment:value}));
  if(!Array.isArray(entries)||entries.length!==months.length||
     new Set(entries.map(entry=>entry?.sourceMonth)).size!==entries.length||
     entries.some(entry=>!months.includes(entry?.sourceMonth)||entry.month!==Number(entry.sourceMonth.slice(5))))return unavailable(PERIOD);
  const entryByMonth=new Map(entries.map(entry=>[entry.sourceMonth,entry]));
  for(const entry of entries){
    if(!containerMatches(entry.assessment??entry.result?.incomeTaxAssessment,'MONTH',[entry.sourceMonth],year,basis,rates,method))return unavailable(PERIOD);
  }
  if(selected!==null&&!entryByMonth.has(selected))return unavailable(PERIOD);
  const selectedEntry=selected===null?null:entryByMonth.get(selected);
  const regime=unique(selectedEntry?.result?.regimes??result?.regimes,'id',id);
  if(!regime)return unavailable();
  if(regime.available!==true)return unavailable(regime.status||EMPTY);
  if(['pure','hybrid'].includes(id))return regime.dre?.irpj===0?
    unavailable('IRPJ incluído no DAS; sem parcela externa neste regime.','INCLUDED_IN_DAS'):unavailable(INVALID);
  if(!['presumed','actual'].includes(id))return unavailable();
  const lc239=root.presumptionIncreasePolicy==='LC239_2026';
  const currentModel=String(result.version).includes('lc239');
  if((root.presumptionIncreasePolicy!==undefined&&!lc239)||(currentModel&&Object.hasOwn(root.regimes,'presumed')&&!lc239))return unavailable(INVALID);
  const revenueBasis=root.presumedRevenueBasis;
  if(revenueBasis!==undefined&&revenueBasis!==LEGACY_ACTIVITY_BASIS&&revenueBasis!==NET_ACTIVITY_BASIS)return unavailable(INVALID);
  if(id==='presumed'){
    if(version.includes('net-revenue')&&revenueBasis!==NET_ACTIVITY_BASIS)return unavailable(INVALID);
    if(!version.includes('net-revenue')&&(currentModel||version.includes('cbs-ibs-base'))&&revenueBasis!==LEGACY_ACTIVITY_BASIS)return unavailable(INVALID);
  }
  const activityKeys=revenueBasis===NET_ACTIVITY_BASIS?NET_ACTIVITY_KEYS:revenueBasis===LEGACY_ACTIVITY_BASIS?LEGACY_ACTIVITY_KEYS:GROSS_ACTIVITY_KEYS;
  const realAnnualLossZero=root.realAnnualLossZero==='JAN_SEP_MANAGERIAL_V1';
  if(root.realAnnualLossZero!==undefined&&!realAnnualLossZero)return unavailable(INVALID);
  if(realAnnualLossZero){
    if(basis!=='ACTUAL_REPORT_MONTHS'||result.analysisPeriod?.version!=='JAN_SEP_V1')return unavailable(INVALID);
    const signed=entries.map(entry=>unique(entry.result?.regimes,'id','actual')?.dre?.preTax);
    if(!signed.every(finite)||signed.reduce((total,value)=>total+value,0)>1e-7)return unavailable(INVALID);
  }
  for(const entry of entries){
    const monthly=entry.assessment??entry.result?.incomeTaxAssessment;
    if(monthly?.presumptionIncreasePolicy!==root.presumptionIncreasePolicy||monthly?.presumedRevenueBasis!==root.presumedRevenueBasis||(monthly?.realAnnualLossZero??null)!==(root.realAnnualLossZero??null))return unavailable(PERIOD);
  }
  const context={year,basis,months,rates,realAnnualLossZero,activityKeys,lc239,accumulated,financial:(key,regimeId)=>{
    const monthly=basis==='ACTUAL_REPORT_MONTHS',captured=monthly?entryByMonth.get(key)?.result:result,divisor=monthly?1:12;
    const regime=unique(captured?.regimes,'id',regimeId);
    if(regime?.available!==true||!regime.dre)return null;
    const dre=regime.dre,values={sales:dre.sales/divisor,services:dre.services/divisor,preTax:dre.preTax/divisor,financialIncome:(dre.financialIncome??0)/divisor};
    if(regimeId==='presumed'&&activityKeys!==GROSS_ACTIVITY_KEYS){
      for(const key of LEGACY_ACTIVITY_KEYS){
        const entry=unique(captured.memory,'id',`regular.${key}`);
        if(entry?.unit!=='currency'||!finite(entry.value)||entry.availability==='UNAVAILABLE')return null;
        values[key]=entry.value/divisor;
      }
      if(activityKeys===NET_ACTIVITY_KEYS&&!verifyNetRevenue(captured,values,dre,divisor))return null;
    }
    return values;
  }};
  const checked=new Map();
  function checkMonth(key){
    if(checked.has(key))return checked.get(key);
    const entry=entryByMonth.get(key),container=entry.assessment??entry.result?.incomeTaxAssessment;
    const proof=assessmentProof(container.regimes[id],id,context,{month:entry.month});
    if(proof.error){checked.set(key,proof);return proof;}
    const assessment=proof.assessment,prior=entries.filter(item=>item.month<entry.month&&
      (accumulated||assessment.scope==='ANNUAL_ADJUSTMENT'||Math.ceil(item.month/3)===Math.ceil(entry.month/3))).sort((a,b)=>a.month-b.month);
    let expected=zero();
    if(assessment.scope==='ANNUAL_ADJUSTMENT'){
      const proofs=prior.map(item=>checkMonth(item.sourceMonth));
      const failed=proofs.find(item=>item.error);
      if(failed){checked.set(key,failed);return failed;}
      expected=sumAmounts(proofs.map(item=>item.assessment.movement));
    }else if(prior.length){
      const previous=checkMonth(prior.at(-1).sourceMonth);
      if(previous.error){checked.set(key,previous);return previous;}
      expected=previous.assessment.provision;
    }
    const financial=entry.result?unique(entry.result.regimes,'id',id):null;
    if(!equalAmounts(expected,assessment.previousProvision)||
       (basis==='ACTUAL_REPORT_MONTHS'&&(!financial||financial.available!==true||!close(-assessment.movement.irpjTotalCents/100,financial.dre?.irpj)||
        !close(-assessment.movement.csllCents/100,financial.dre?.csll)))){
      const failed={error:INVALID};checked.set(key,failed);return failed;
    }
    checked.set(key,proof);return proof;
  }
  let proof;
  if(selected!==null)proof=checkMonth(selected);
  else{
    proof=assessmentProof(root.regimes[id],id,context);
    if(!proof.error){
      const monthly=entries.map(entry=>checkMonth(entry.sourceMonth)),failed=monthly.find(item=>item.error);
      if(failed)proof=failed;
      else if(!equalAmounts(sumAmounts(monthly.map(item=>item.assessment.movement)),proof.assessment.movement)||
        !close(-proof.assessment.movement.irpjTotalCents/100,regime.dre?.irpj)||
        !close(-proof.assessment.movement.csllCents/100,regime.dre?.csll))proof={error:INVALID};
    }
  }
  if(proof.error)return unavailable(proof.error);
  const assessment=proof.assessment,bases=assessment.bases,tax=assessment.provision,movement=assessment.movement;
  return {available:true,status:assessment.status,reason:assessment.reason||'',version:QUARTERLY_IRPJ_RECONCILIATION_VERSION,
    scope:assessment.scope,complete:assessment.complete,closure:assessment.closure,
    componentMovements:{normal:movement.irpjNormalCents/100,additional:movement.irpjAdditionalCents/100,total:movement.irpjTotalCents/100},
    values:{irpjTaxBase:bases.irpjBase,irpjAdditionalLimit:bases.irpjAdditionalLimit,irpjBaseWithinLimit:bases.irpjBaseWithinLimit,
      irpjExcessBase:bases.irpjExcessBase,irpjNormalAssessed:tax.irpjNormalCents/100,irpjAdditionalAssessed:tax.irpjAdditionalCents/100,
      irpjTotalAssessed:tax.irpjTotalCents/100,irpjPreviousProvision:assessment.previousProvision.irpjTotalCents/100,irpjCurrentMovement:movement.irpjTotalCents/100}};
}
