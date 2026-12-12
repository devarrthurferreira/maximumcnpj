import {analysisMonthsForYear} from './analysis-period.js';

export const RBT12_SCHEDULE_VERSION='RBT12_MONTHLY_SECTION_22_V3';
export const REPORT_RBT12_VERSION='RBT12_REPORT_SALES_V1';
export const RBT12_SCHEDULE_VERSIONS=Object.freeze(['RBT12_MONTHLY_SECTION_22_V1','RBT12_MONTHLY_SECTION_22_V2',RBT12_SCHEDULE_VERSION,REPORT_RBT12_VERSION]);
const limit=100_000_000_000_000;
const validCents=value=>Number.isSafeInteger(value)&&value>=0&&value<=limit;
const check=(condition,message)=>{if(!condition)throw new TypeError(message);};
const monthNumber=month=>Number(month.slice(0,4))*12+Number(month.slice(5))-1;
const monthKey=number=>`${Math.floor(number/12)}-${String(number%12+1).padStart(2,'0')}`;
const validMonth=month=>typeof month==='string'&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(month);
const period=month=>`${month.slice(5)}/${month.slice(0,4)}`;
const extractionMonth=extraction=>`${extraction.pa.slice(3)}-${extraction.pa.slice(0,2)}`;
const hasNewBasis=extraction=>extraction.activityStartDate!=null||extraction.rbt12Basis?.method!==undefined||
  extraction.rbt12Basis?.annualizationFactor!==undefined||extraction.rbt12Basis?.rawTotalCents!==undefined;

/** The start date is evidence, never inferred from the first month with revenue. */
function activityStartDate(extraction,options={}){
  const read=value=>{
    if(value===undefined||value===null)return null;
    check(typeof value==='string'&&/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)&&Number(value.slice(0,4))>=1,
      'A data de início de atividade deve ser uma data válida no formato AAAA-MM-DD.');
    const date=new Date(`${value}T00:00:00Z`);
    check(Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value,
      'A data de início de atividade é inválida. Confira o extrato e o cadastro.');
    return value;
  };
  const extracted=read(extraction.activityStartDate),provided=read(options.activityStartDate);
  check(!extracted||!provided||extracted===provided,'A data de início de atividade informada diverge da data do extrato. Confira a origem antes de calcular.');
  const value=extracted||provided;
  check(!value||value.slice(0,7)<=extractionMonth(extraction),'O início de atividade é posterior ao PA do extrato. Confira a data e o documento.');
  return value;
}

/** Art. 22 changes with the source PA, independently of the simulation year. */
function referencePlan(sourceMonth,startDate,{legacy=false}={}){
  const pa=monthNumber(sourceMonth),start=startDate?monthNumber(startDate.slice(0,7)):null;
  check(start===null||pa>=start,`A competência ${sourceMonth} é anterior ao início de atividade ${startDate}. Confira a data e os relatórios.`);
  const referenceLagMonths=!legacy&&Number(sourceMonth.slice(0,4))>=2027?2:1;
  const age=start===null?null:pa-start+1;
  if(!legacy&&age!==null&&referenceLagMonths===2&&age<=2){
    return {method:'STARTUP_FIRST_BAND',expected:[],months:0,factor:0,firstBand:true,referenceLagMonths,section:'2.2'};
  }
  if(!legacy&&age===1&&referenceLagMonths===1){
    return {method:'STARTUP_FIRST_MONTH',expected:[sourceMonth],months:1,factor:12,firstBand:false,referenceLagMonths,section:'2.1'};
  }
  const end=pa-referenceLagMonths;
  const proportional=!legacy&&age!==null&&age<=12+referenceLagMonths-1;
  const first=proportional?start:end-11;
  const expected=Array.from({length:end-first+1},(_,index)=>monthKey(first+index));
  return {method:proportional?'STARTUP_AVERAGE':'ROLLING_12',expected,months:expected.length,
    factor:proportional?12/expected.length:1,firstBand:false,referenceLagMonths,section:'2.2'};
}

function checkedRevenue(row,error){
  check(validMonth(row?.month)&&row.period===period(row.month)&&validCents(row.internalCents)&&validCents(row.externalCents)&&
    validCents(row.totalCents)&&row.totalCents===row.internalCents+row.externalCents,error);
  return {period:row.period,month:row.month,internalCents:row.internalCents,externalCents:row.externalCents,totalCents:row.totalCents};
}
function currentRevenue(extraction){
  if(extraction.currentRevenue===undefined||extraction.currentRevenue===null)return null;
  const error='A receita do próprio PA está incompleta ou inconsistente. Confira o quadro 2.1 do extrato.';
  const current=checkedRevenue(extraction.currentRevenue,error);
  check(current.month===extractionMonth(extraction),error);
  return current;
}
/** Round only the final proportionalized amount, keeping the monthly sum exact. */
function annualizedCents(raw,plan){
  if(plan.firstBand)return 0;
  const numerator=BigInt(raw)*(plan.method==='ROLLING_12'?1n:12n);
  const denominator=BigInt(plan.method==='ROLLING_12'?1:plan.months);
  const rounded=Number((numerator*2n+denominator)/(denominator*2n));
  check(validCents(rounded),'A receita proporcionalizada excede o limite da calculadora.');
  return rounded;
}

/** Preserve every explicit row of 2.2, including verified zero-revenue months. */
export function section22RevenueHistory(extraction,options={}){
  const error='O histórico de receitas do quadro 2.2 está incompleto ou inconsistente. Leia novamente o extrato.';
  check(extraction?.parserVersion==='SIMPLES_SECTION_22_V2'&&extraction.sourceSection==='2.2'&&
    typeof extraction.pa==='string'&&/^(0[1-9]|1[0-2])\/20\d{2}$/.test(extraction.pa),error);
  const pa=extractionMonth(extraction),start=activityStartDate(extraction,options);
  const source=extraction.priorRevenues===undefined?extraction.rbt12Window:extraction.priorRevenues;
  check(Array.isArray(source)&&source.length>=(start||options.allowPartial?0:12)&&source.length<=1200,error);
  const plan=referencePlan(pa,start,{legacy:!hasNewBasis(extraction)&&!options.activityStartDate});
  const used=new Set(plan.expected);
  let previous='';
  return source.map(value=>{
    const row=checkedRevenue(value,error);
    check(row.month>previous&&row.month<pa,error);
    check(!start||row.month>=start.slice(0,7)||row.totalCents===0,
      'O extrato contém receita anterior ao início de atividade. Confira a data e as competências antes de calcular.');
    previous=row.month;
    return {...row,usedInRbt12:used.has(row.month)};
  });
}

function composeReference(extraction,byMonth,sourceMonth,start,options={}){
  const plan=referencePlan(sourceMonth,start,options),current=currentRevenue(extraction);
  const source=new Map(byMonth);
  // Only the first operational month may read its own PA revenue from 2.1.
  if(plan.method==='STARTUP_FIRST_MONTH'&&current?.month===sourceMonth&&!source.has(sourceMonth))source.set(sourceMonth,current);
  const missingMonths=plan.expected.filter(month=>!source.has(month));
  const window=plan.expected.filter(month=>source.has(month)).map(month=>({...source.get(month),usedInRbt12:true}));
  const internalCents=window.reduce((total,row)=>total+(row.internalCents??0),0),externalCents=window.reduce((total,row)=>total+(row.externalCents??0),0);
  const total=window.reduce((sum,row)=>sum+row.totalCents,0);
  check(validCents(total),'A soma das receitas do quadro 2.2 excede o limite da calculadora.');
  const rbt12Cents=missingMonths.length?null:annualizedCents(total,plan);
  const revenueSourceSection=plan.method==='STARTUP_FIRST_MONTH'&&byMonth.has(sourceMonth)?'2.2':plan.section;
  return {plan,internalCents,externalCents,row:{sourceMonth,status:missingMonths.length?'MISSING_MONTHS':'CONFIRMED',rbt12Cents,
    startMonth:plan.expected[0]??null,endMonth:plan.expected.at(-1)??null,missingMonths,window,
    method:plan.method,months:plan.months,rawRevenueCents:missingMonths.length?null:total,factor:plan.factor,
    firstBand:plan.firstBand,referenceLagMonths:plan.referenceLagMonths,revenueSourceSection,...(start?{activityStartDate:start}:{})}};
}

/** Reconcile the captured PA and preserve the evidence needed by earlier PAs. */
export function reconcileSection22Extraction(extraction){
  const error='A seção 2.2 está incompleta ou inconsistente. Leia novamente o extrato.';
  const priorRevenues=section22RevenueHistory(extraction),byMonth=new Map(priorRevenues.map(row=>[row.month,row]));
  const start=activityStartDate(extraction),current=currentRevenue(extraction),modern=hasNewBasis(extraction);
  const {plan,internalCents,externalCents,row}=composeReference(extraction,byMonth,extractionMonth(extraction),start,{legacy:!modern});
  check(row.status==='CONFIRMED'&&Array.isArray(extraction.rbt12Window)&&extraction.rbt12Window.length===row.window.length,error);
  const rbt12Window=row.window.map((prior,index)=>{
    const value=extraction.rbt12Window[index];
    check(value?.month===prior.month&&value.period===prior.period&&value.internalCents===prior.internalCents&&
      value.externalCents===prior.externalCents&&value.totalCents===prior.totalCents,error);
    return {...prior};
  });
  const totalCents=row.rbt12Cents,basis=extraction.rbt12Basis;
  check(validCents(extraction.rbt12Cents)&&extraction.rbt12Cents===totalCents,error);
  check(basis?.section===plan.section&&basis.months===plan.months&&basis.startMonth===row.startMonth&&basis.endMonth===row.endMonth&&
    basis.internalCents===internalCents&&basis.externalCents===externalCents&&basis.totalCents===totalCents,error);
  if(modern){
    check(basis.method===plan.method&&basis.rawTotalCents===row.rawRevenueCents&&basis.annualizationFactor===plan.factor,error);
    check(basis.activityStartDate===undefined||basis.activityStartDate===start,error);
    check(basis.referenceLagMonths===undefined||basis.referenceLagMonths===plan.referenceLagMonths,error);
  }
  check(extraction.rbt12CalculatedCents===undefined||extraction.rbt12CalculatedCents===totalCents,error);
  check(extraction.rbt12Reconciled===undefined||extraction.rbt12Reconciled===true,error);
  return {priorRevenues,rbt12Window,rbt12Cents:totalCents,...(start?{activityStartDate:start}:{}),...(current?{currentRevenue:current}:{}),
    rbt12Basis:{section:plan.section,months:plan.months,startMonth:row.startMonth,endMonth:row.endMonth,internalCents,externalCents,totalCents,
      ...(modern?{method:plan.method,rawTotalCents:row.rawRevenueCents,annualizationFactor:plan.factor,referenceLagMonths:plan.referenceLagMonths,
        ...(start?{activityStartDate:start}:{})}:{})}};
}

/** Build each PA's legal window; pre-opening months are never missing history. */
export function buildRbt12Schedule(extraction,sourceMonths,options={}){
  const history=section22RevenueHistory(extraction,{...options,allowPartial:true}),byMonth=new Map(history.map(row=>[row.month,row])),start=activityStartDate(extraction,options);
  check(Array.isArray(sourceMonths)&&sourceMonths.length>=1&&sourceMonths.length<=12&&
    sourceMonths.every(validMonth)&&new Set(sourceMonths).size===sourceMonths.length,'As competências da RBT12 mensal são inválidas ou duplicadas.');
  const rows=sourceMonths.map(sourceMonth=>availableReference(composeReference(extraction,byMonth,sourceMonth,start).row));
  return {version:RBT12_SCHEDULE_VERSION,source:'SIMPLES_SECTION_22',sourceSection:'2.2',pa:extraction.pa,
    ...(start?{activityStartDate:start}:{}),complete:rows.every(row=>row.status==='CONFIRMED'),rows};
}

/** The source year identifies the legal PAs, not the reform-scenario year. */
export function buildJanSepRbt12Schedule(extraction,sourceYear,options={}){
  return buildRbt12Schedule(extraction,analysisMonthsForYear(sourceYear),options);
}

/** Only the comparison may use partial sums. Reconciliation of the original PDF
 * still requires every month, matching totals and a consistent extraction. */
function availableReference(row){
  if(row.status!=='MISSING_MONTHS'||!row.window.length)return row;
  const total=row.window.reduce((sum,entry)=>sum+entry.totalCents,0);
  return {...row,status:'PARTIAL',rbt12Cents:total,rawRevenueCents:total,factor:1};
}

/** Only actual sales-report months are evidence. Never use accounting placeholders,
 * dates without sales coverage, scenario overrides, or a future month's revenue. */
export function buildSimulationRbt12Schedule(extraction,reports,analysisPeriod){
  const unavailable=new Set(analysisPeriod?.salesMissingMonths||[]);
  const byMonth=new Map(),seen=new Set();
  for(const {sourceMonth:month,fields} of reports){
    check(validMonth(month)&&!seen.has(month),'Competência inválida ou duplicada para a RBT12.');
    seen.add(month);
    if(unavailable.has(month))continue;
    const values=[fields.salesOptantCents,fields.salesNonOptantCents,fields.salesCpfCents,fields.serviceRevenueCents];
    check(values.every(Number.isSafeInteger),'Receitas inválidas para a composição da RBT12.');
    const totalCents=values.reduce((sum,value)=>sum+value,0);
    if(totalCents<0)continue;
    check(validCents(totalCents),'Receita acima do limite da RBT12.');
    byMonth.set(month,{period:period(month),month,totalCents});
  }
  const months=reports.map(row=>row.sourceMonth);
  const schedule=extraction?buildRbt12Schedule(extraction,months):{
    version:REPORT_RBT12_VERSION,source:'REPORT_SALES',sourceSection:null,complete:false,
    rows:months.map(month=>{
      const row=availableReference(composeReference({},byMonth,month,null).row);
      return {...row,revenueSourceSection:null};
    })
  };
  for(const row of schedule.rows){
    if(row.status!=='MISSING_MONTHS'||!byMonth.has(row.sourceMonth))continue;
    const current=byMonth.get(row.sourceMonth).totalCents;
    Object.assign(row,{status:'CURRENT_MONTH',rbt12Cents:current,rawRevenueCents:current,factor:1,revenueSourceSection:null});
  }
  return schedule;
}

/** New estimates must reconcile to the exact window, with absent months kept
 * separate from explicit zeroes. Older schedules retain their original contract. */
export function validScheduleRow(schedule,row){
  const modern=[RBT12_SCHEDULE_VERSION,REPORT_RBT12_VERSION].includes(schedule.version);
  if(!modern)return row.status==='CONFIRMED'?validCents(row.rbt12Cents):
    row.status==='MISSING_MONTHS'&&row.rbt12Cents===null&&Array.isArray(row.missingMonths)&&row.missingMonths.length>0;
  if(!Array.isArray(row.window)||!Array.isArray(row.missingMonths))return false;
  const plan=referencePlan(row.sourceMonth,schedule.activityStartDate);
  const known=new Set(row.window.map(entry=>entry.month));
  const missing=plan.expected.filter(month=>!known.has(month));
  if(row.months!==plan.months||row.method!==plan.method||row.startMonth!==(plan.expected[0]??null)||
     row.endMonth!==(plan.expected.at(-1)??null)||known.size!==row.window.length||
     missing.length+known.size!==plan.months||JSON.stringify(missing)!==JSON.stringify(row.missingMonths)||
     !row.window.every(entry=>validCents(entry.totalCents)))return false;
  const total=row.window.reduce((sum,entry)=>sum+entry.totalCents,0);
  if(!missing.length)return row.status==='CONFIRMED'&&validCents(total)&&row.rbt12Cents===annualizedCents(total,plan);
  if(schedule.complete)return false;
  if(!known.size&&row.status==='MISSING_MONTHS')return row.rbt12Cents===null;
  return row.factor===1&&validCents(row.rbt12Cents)&&row.rbt12Cents===row.rawRevenueCents&&
    (known.size?row.status==='PARTIAL'&&total===row.rbt12Cents:row.status==='CURRENT_MONTH');
}

export function describeRbt12Estimate(row){
  const missing=row.missingMonths.map(period).join(', ');
  if(row.status==='MISSING_MONTHS')return `Sem receita disponível para a referência. Faltam ${missing}.`;
  const amount=(row.rbt12Cents/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
  const basis=row.status==='CURRENT_MONTH'?'receita da própria competência, sem histórico anterior':
    `soma de ${row.window.length} de ${row.months} meses da janela`;
  return `Estimativa gerencial de ${amount} pela ${basis}. Faltam ${missing}.`;
}
