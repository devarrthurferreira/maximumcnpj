import {collection, scope, type Doc} from './store.ts';
import {exactCents, exactSignedCents, reconciledSignedPercentages} from './purchase-domain.ts';
import type {RevenueReconciliation, SalesKpiGroup, SalesKpiPeriod, SalesRevenueKpis} from '../public/revenue-reconciliation.js';

const fields = {OPTANTE:'salesOptantCents', NAO_OPTANTE:'salesNonOptantCents', CPF:'salesCpfCents'} as const;
type Key = keyof typeof fields;
export type DocumentMonth = {sourceMonth:string;groups:{key:string;newTotalCents:number;returnsCents:number;serviceCents:number}[]};
type Amounts = Omit<SalesKpiGroup,'percent'>;

function inCents(value:unknown):number|null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  return Number.isSafeInteger(cents) && Math.abs(value * 100 - cents) < 0.00001 ? cents : null;
}
function groupAmount(key:string, newTotalCents:number, returnsCents:number, totalCents:number):Amounts {
  return {key,newTotalCents,returnsCents,totalCents,adjustmentCents:exactSignedCents(totalCents - newTotalCents + returnsCents)};
}
function closeGroups(rows:Amounts[]):SalesKpiPeriod {
  const sum = (key:'newTotalCents'|'returnsCents'|'adjustmentCents'|'totalCents') => exactSignedCents(rows.reduce((v,g)=>v+g[key],0));
  const totalCents=sum('totalCents'), shares=reconciledSignedPercentages(rows.map(r=>r.totalCents),totalCents);
  return {newTotalCents:sum('newTotalCents'), returnsCents:sum('returnsCents'), adjustmentCents:sum('adjustmentCents'), totalCents,
    groups:rows.map((r,i)=>({...r,percent:totalCents>0?shares[i]:null}))};
}
function period(basis:SalesRevenueKpis['basis'], monthly:SalesRevenueKpis['monthly'], simulationId?:string):SalesRevenueKpis {
  const grouped=new Map<string,Amounts>();
  for (const month of monthly) for (const row of month.groups) {
    const prev=grouped.get(row.key);
    grouped.set(row.key,groupAmount(row.key,exactCents((prev?.newTotalCents??0)+row.newTotalCents),
      exactCents((prev?.returnsCents??0)+row.returnsCents),exactSignedCents((prev?.totalCents??0)+row.totalCents)));
  }
  return {basis,...(simulationId?{simulationId}:{}),...closeGroups([...grouped.values()]),monthly};
}

async function currentStatement(closing:RevenueReconciliation) {
  const analysis=await (await collection('analyses')).findOne(scope({clientId:closing.clientId,deletionStartedAt:{$exists:false}}),
    {projection:{currentSimulation:1}});
  const current=analysis?.currentSimulation;
  if (!analysis || typeof current?.id!=='string' || !Number.isSafeInteger(current.analysisRevision)) return null;
  return (await collection('simulations')).findOne(scope({_id:current.id,analysisId:analysis._id,analysisRevision:current.analysisRevision,
    generationId:closing.generationId,clientId:closing.clientId,analysisPublication:'PUBLISHED',deletedAt:{$exists:false},
    'source.sales.jobId':closing.salesJobId,'source.purchases.jobId':closing.purchaseJobId}),{projection:{
    annualRevenue:1,monthlyGroupsUnit:1,'analysisPeriod.includedMonths':1,'monthlyInputs.sourceMonth':1,'monthlyInputs.groups':1,
    'monthlyInputs.values.serviceRevenue':1,'monthlyDre.unit':1,'monthlyDre.months.sourceMonth':1,'monthlyDre.regimes.available':1,
    'monthlyDre.regimes.rows.key':1,'monthlyDre.regimes.rows.annual':1,'monthlyDre.regimes.rows.months':1,
    'source.operationAudit.grossSalesCents':1,'source.operationAudit.serviceSalesCents':1,'source.operationAudit.salesReturnsCents':1
  }});
}

function publishedBreakdown(s:Doc, docs:DocumentMonth[]):SalesRevenueKpis|null {
  const cal=s.monthlyDre, months=s.analysisPeriod?.includedMonths;
  if (!Array.isArray(months)||!months.length||!Array.isArray(cal?.months)||cal.unit!=='BRL'||
      !Array.isArray(cal.regimes)||cal.months.length!==months.length) return null;
  const selected=docs.filter(m=>months.includes(m.sourceMonth));
  if (selected.length!==months.length||!selected.every((m,i)=>m.sourceMonth===months[i]&&m.sourceMonth===cal.months[i]?.sourceMonth)) return null;
  const source=s.source?.operationAudit, docGroups=selected.flatMap(m=>m.groups);
  const services=docGroups.reduce((v,g)=>v+g.serviceCents,0), gross=docGroups.reduce((v,g)=>v+g.newTotalCents,0);
  if (!source || gross-services!==source.grossSalesCents || services!==source.serviceSalesCents ||
      docGroups.reduce((v,g)=>v+g.returnsCents,0)!==source.salesReturnsCents) return null;
  const checks=cal.regimes.filter((r:any)=>r?.available===true);
  const annual=inCents(s.annualRevenue);
  if (!checks.length||annual===null) return null;
  const expected:Record<string,number[]>={};
  for(const regime of checks) for(const key of ['revenue','services']) {
    const rows=Array.isArray(regime.rows)?regime.rows.filter((r:any)=>r?.key===key):[];
    if(rows.length!==1||!Array.isArray(rows[0].months)||rows[0].months.length!==months.length)return null;
    const amounts:(number|null)[]=rows[0].months.map(inCents);
    if(!amounts.every((v):v is number=>v!==null)||inCents(rows[0].annual)!==amounts.reduce((a,b)=>a+b,0)||
      expected[key]?.some((v,i)=>v!==amounts[i]))return null;
    expected[key]=amounts;
  }
  if(expected.revenue.reduce((a,b)=>a+b,0)!==annual)return null;
  const legacyServices=s.monthlyInputs==null&&gross===0&&expected.revenue.every((v,i)=>v===expected.services[i]);
  if(!legacyServices&&(s.monthlyGroupsUnit!=='BRL'||!Array.isArray(s.monthlyInputs)||s.monthlyInputs.length!==months.length))return null;
  const monthly:SalesRevenueKpis['monthly']=[];
  for(const [i,doc] of selected.entries()){
    const input=s.monthlyInputs?.[i],service=expected.services[i];
    if(service<0||(!legacyServices&&(input?.sourceMonth!==doc.sourceMonth||inCents(input.values?.serviceRevenue)!==service)))return null;
    const captured=doc.groups.reduce((v,g)=>v+g.serviceCents,0);
    // A reduced service override cannot identify which documents were removed.
    const distribute=captured<=service;
    const amounts:Amounts[]=[];
    for(const g of doc.groups){
      const goods=legacyServices?0:inCents(input.groups?.[fields[g.key as Key]]);
      if(goods===null)return null;
      amounts.push(groupAmount(g.key,g.newTotalCents,g.returnsCents,exactSignedCents(goods+(distribute?g.serviceCents:0))));
    }
    const unassigned=service-(distribute?captured:0);
    if(unassigned)amounts.push(groupAmount('UNIDENTIFIED',0,0,unassigned));
    const closed=closeGroups(amounts);
    if(closed.totalCents!==expected.revenue[i])return null;
    monthly.push({sourceMonth:doc.sourceMonth,...closed});
  }
  return period('PUBLISHED_DRE',monthly,s._id);
}

export async function salesRevenueKpis(closing:RevenueReconciliation, docs:DocumentMonth[]) {
  const snapshot=await currentStatement(closing);
  const published=snapshot&&publishedBreakdown(snapshot,docs);
  if(published)return published;
  return period('DOCUMENT_REVENUE',docs.map(m=>({sourceMonth:m.sourceMonth,...closeGroups(m.groups.map(g=>
    groupAmount(g.key,g.newTotalCents,g.returnsCents,exactSignedCents(g.newTotalCents-g.returnsCents))))})));
}

/** Attribute only the service remainder that could not be assigned from the documents. */
export async function applyServiceRecipientDeclaration(clientId:string, kpis:SalesRevenueKpis):Promise<SalesRevenueKpis> {
  if (kpis.basis!=='PUBLISHED_DRE' || !kpis.groups.some(g=>g.key==='UNIDENTIFIED')) return kpis;
  const company = await (await collection('clients')).findOne(scope({_id:clientId, 'serviceRecipientDeclaration.group':'CPF'}), {projection:{_id:1}});
  if (!company) return kpis;
  const monthly = kpis.monthly.map(month => {
    const remainder = month.groups.find(g=>g.key==='UNIDENTIFIED');
    if (!remainder) return month;
    const groups = month.groups.filter(g=>g.key!=='UNIDENTIFIED').map(group => group.key==='CPF'
      ? groupAmount('CPF',group.newTotalCents,group.returnsCents,exactSignedCents(group.totalCents+remainder.totalCents))
      : group);
    return {sourceMonth:month.sourceMonth, ...closeGroups(groups)};
  });
  return {...period(kpis.basis,monthly,kpis.simulationId), declaredServiceRecipient:'CPF'};
}
