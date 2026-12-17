import test from 'node:test';
import assert from 'node:assert/strict';
import {baselineMonth,calculateMonthlySimulation,monthlyProjection,monthlyDifal,monthlyAnticipation,MONTHLY_MODEL_VERSION} from '../public/simulator-monthly.js';
import {buildAnalysisPeriod,selectAnalysisPeriod,JAN_SEP_MODEL_VERSION} from '../public/analysis-period.js';
import {calculateSimulation,defaultDifalPolicy} from '../public/simulator-engine.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {buildDrePresentation,unifiedDreRows} from '../public/simulator-dre.js';
import {buildDreCsv} from '../public/simulator-dre-export.js';
import {buildRbt12Schedule} from '../public/simulator-rbt12.js';
const close=(a,b)=>assert(Math.abs(a-b)<1e-7,`${a} != ${b}`);
const make=(month,sales,purchases,services,difal)=>({sourceMonth:`2025-${String(month).padStart(2,'0')}`,month,salesLines:2,purchaseLines:1,
 fields:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:sales,purchasesOptantCents:0,purchasesNonOptantCents:purchases,serviceRevenueCents:services},
 difal:{version:'DIFAL_ESTIMATE_V2',ratePercent:10,issuerUf:'MG',amountCents:difal,baseCents:difal*10,eligibleLines:sales?1:0,pendingLines:0}});
const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:500000,values:{serviceRevenue:0,salesRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}};
const reports=[make(1,100001,50000,10003,10000),make(2,0,0,0,0),make(3,400009,100000,30007,40001)];

const openingRevenue=(month,totalCents)=>({month,period:`${month.slice(5)}/${month.slice(0,4)}`,internalCents:totalCents,externalCents:0,totalCents});
test('mês de atividade sem receita confirma faixa1 e preserva soma fiscal quando fonte2026 é cenário2027',()=>{
 const rows=[{...make(1,300000,0,0,0),sourceMonth:'2026-01'},{...make(2,500000,0,0,0),sourceMonth:'2026-02'}];
 const source={parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',pa:'03/2026',activityStartDate:'2025-12-12',
  priorRevenues:[openingRevenue('2025-12',0),openingRevenue('2026-01',300000),openingRevenue('2026-02',500000)]};
 const schedule=buildRbt12Schedule(source,rows.map(row=>row.sourceMonth));
 assert.deepEqual(schedule.rows.map(row=>row.rbt12Cents),[0,1800000]);
 assert.deepEqual(schedule.rows.map(row=>row.months),[1,2]);assert(schedule.rows.every(row=>row.referenceLagMonths===1));
 const before=structuredClone({rows,schedule});
 const result=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',schedule).result;
 assert.equal(result.simplesDiagnostic.available,true);assert.equal(result.regimes.find(row=>row.id==='pure').available,true);
 assert.deepEqual(result.monthlyResults.map(row=>row.result.regimes.find(regime=>regime.id==='pure').dre.das),[-120,-200]);
 assert.equal(result.regimes.find(row=>row.id==='pure').dre.das,-320);assert.equal(result.annualRevenue,8000);
 assert.match(result.monthlyResults[0].result.memory.find(item=>item.id==='rbt12').formula,/1 mês\(es\)/);
 assert.deepEqual({rows,schedule},before);
 const calendar=buildMonthlyDre(result,2027);
 assert.equal(calendar.months[0].sourceMonth,'2026-01');assert.equal(calendar.months[0].period,'2027-01');
 assert.equal(calendar.months[0].rbt12Cents,0);assert.equal(calendar.rbt12Schedule.activityStartDate,'2025-12-12');
});

test('dois primeiros PAs2027 mantêm receitas positivas reais e DAS da primeira faixa',()=>{
 const rows=[{...make(1,1000000,0,0,0),sourceMonth:'2027-01'},{...make(2,2000000,0,0,0),sourceMonth:'2027-02'}];
 const source={parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',pa:'03/2027',activityStartDate:'2027-01-31',
  priorRevenues:[openingRevenue('2027-01',1000000),openingRevenue('2027-02',2000000)]};
 const schedule=buildRbt12Schedule(source,rows.map(row=>row.sourceMonth));
 const result=calculateMonthlySimulation({...draft,year:2028},rows,rows.map(row=>baselineMonth(row)),'sales',schedule).result;
 assert.equal(result.simplesDiagnostic.available,true);assert.equal(result.annualRevenue,30000);
 assert.equal(result.regimes.find(row=>row.id==='pure').dre.das,-1200);
 for(const month of result.monthlyResults){
  assert.equal(month.result.memory.find(item=>item.id==='rbt12').unit,'text');
  assert.match(month.result.memory.find(item=>item.id==='rbt12').formula,/Primeira faixa nos dois primeiros meses/);
 }
 const calendar=buildMonthlyDre(result,2028);
 assert(calendar.rbt12Schedule.rows.every(row=>row.firstBand&&row.method==='STARTUP_FIRST_BAND'));
 assert.equal(calendar.regimes.find(row=>row.id==='pure').rows.find(row=>row.key==='das').annual,-1200);
});

test('histórico parcial após a abertura usa a soma disponível sem extrapolação ou RBT12 fixa',()=>{
 const rows=[{...make(1,100000,0,0,0),sourceMonth:'2026-01'}];
 const source={parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',pa:'02/2026',activityStartDate:'2025-11-01',
  priorRevenues:[openingRevenue('2025-11',100000),openingRevenue('2026-01',100000)]};
 const schedule=buildRbt12Schedule(source,['2026-01']);
 assert.equal(schedule.complete,false);assert.deepEqual(schedule.rows[0].missingMonths,['2025-12']);
 const range={startMonth:'2026-01',endMonth:'2026-01',months:1};
 const period=buildAnalysisPeriod(range,range);
 const result=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',schedule,period).result;
 assert.equal(result.regimes.find(row=>row.id==='pure').available,true);
 assert.equal(result.regimes.find(row=>row.id==='hybrid').available,true);
 assert.equal(result.regimes.find(row=>row.id==='presumed').available,true);
 assert.equal(result.simplesDiagnostic.rbt12,1000);assert.equal(result.annualRevenue,1000);
 assert.match(result.warnings.find(w=>w.code==='rbt12-partial-coverage').detail,/12\/2025/);
});
test('movimentos tributários confirmados iguais a zero não capturam menos zero',()=>{
 const rows=[make(1,0,0,0,0)],result=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales').result;
 for(const id of ['presumed','actual'])for(const frame of [result,result.monthlyResults[0].result]){
  const d=frame.regimes.find(row=>row.id===id).dre;assert.equal(d.irpj,0);assert.equal(d.csll,0);
  assert.equal(Object.is(d.irpj,-0),false);assert.equal(Object.is(d.csll,-0),false);
 }
});
test('CBS de 10,4% fica capturada em cada competência e soma apenas os meses Jan–Set selecionados',()=>{
 const rows=[1,4,9].map(month=>make(month,1000000,300000,0,0));
 const range={startMonth:'2025-01',endMonth:'2025-09',months:9};
 const period=selectAnalysisPeriod(buildAnalysisPeriod(range,range),rows.map(row=>row.sourceMonth));
 const out=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',null,period);
 assert.equal(out.result.version,JAN_SEP_MODEL_VERSION);assert.notEqual(JAN_SEP_MODEL_VERSION,MONTHLY_MODEL_VERSION);
 assert.deepEqual(out.engineInput.months.map(row=>row.sourceMonth),['2025-01','2025-04','2025-09']);
 for(const month of out.engineInput.months){
  assert.equal(month.input.rates.cbs,.104);assert.equal(month.input.credits.regular.cbsRate,.104);
  assert.equal(month.input.credits.simpleRegular.cbsRate,.104);assert.equal(month.input.credits.simple.cbsRate,.015);
 }
 for(const month of out.result.monthlyResults){
  // Presumido e Real: (10.000 − 1.800) ÷ 1,105; o crédito de compras não reduz o débito sobre vendas.
  close(month.result.credits.cbs.debit,771.76);close(month.result.credits.cbs.used,231.53);close(month.result.credits.cbs.due,540.23);
  close(month.result.credits.ibs.debit,7.42);
  const base = id => month.result.memory.find(item => item.id === id).value;
  close(base('regular.cbsIbsBase'),7420.81);
  close(base('group.regular.netBase'),2226.24);
  close(base('hybrid.cbsIbsIcms'),203.97);
  close(base('hybrid.cbsIbsBase'),8865.19);
 }
 close(out.result.annualRevenue,30000);close(out.result.credits.cbs.debit,2315.28);
 close(out.result.credits.cbs.used,694.59);close(out.result.credits.cbs.due,1620.69);
 for(const regime of out.result.regimes){
  close(regime.dre.cbsDebit,regime.id==='pure'?0:regime.id==='hybrid'?-2765.94:-2315.28);close(regime.dre.cbsUsed,regime.id==='pure'?0:694.59);
 }
 const calendar=buildMonthlyDre(out.result,2027);
 assert.deepEqual(calendar.months.filter(row=>row.sourceMonth).map(row=>row.sourceMonth),['2025-01','2025-04','2025-09']);
});
test('sem débito nas saídas, a DRE mantém o crédito das compras no custo e na base acumulada do Real',()=>{
 const rows=[make(1,0,500000,1000000,0),make(2,0,100000,0,0)];
 const period=selectAnalysisPeriod(buildAnalysisPeriod({startMonth:'2025-01',endMonth:'2025-02',months:2},{startMonth:'2025-01',endMonth:'2025-02',months:2}),rows.map(row=>row.sourceMonth));
 const out=calculateMonthlySimulation({...draft,cbsIbsPercent:0},rows,rows.map(row=>baselineMonth(row)),'sales',null,period);
 const {result}=out;
 const calendar=buildMonthlyDre(result,2027);
 for(const regime of result.regimes){
   const dre=regime.dre;
   const pure=regime.id==='pure';
   close(dre.cbsUsed,pure?0:463.06);close(dre.ibsUsed,pure?0:4.45);
   close(dre.grossProfit,dre.netRevenue-6000+(pure?0:467.51));
   const captured=calendar.regimes.find(row=>row.id===regime.id).rows;
   assert(!captured.some(row=>/^(cbs|ibs)(Generated|Balance)$/.test(row.key)));
   for(const [key,amounts] of [['cbsUsed',[385.88,77.18]],['ibsUsed',[3.71,.74]]]){
     const cells=captured.find(row=>row.key===key);
     close(cells.annual,dre[key]);assert.deepEqual(cells.months,pure?[0,0]:amounts);
   }
 }
 const actual=result.regimes.find(row=>row.id==='actual');
 // R$ 10.000 de serviços − R$ 500 de ISS − R$ 6.000 de compras + R$ 467,51 de CBS/IBS.
 close(actual.dre.preTax,3967.51);close(actual.dre.irpj,-595.13);close(actual.dre.csll,-357.08);
 close(actual.totalTaxes,500-467.51+595.13+357.08);
 close(result.credits.cbs.potential,463.06);close(result.credits.ibs.potential,4.45);
 close(result.credits.cbs.due,-463.06);close(result.credits.ibs.due,-4.45);
});

test('as compras sem débito em agosto entram na soma gerencial e não alteram o lançamento de setembro',()=>{
 const rows=[make(8,0,500000,0,0),make(9,1105000,0,0,0)];
 const range={startMonth:'2025-08',endMonth:'2025-09',months:2};
 const {result}=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',null,buildAnalysisPeriod(range,range));
 const [aug,sep]=result.monthlyResults.map(month=>month.result);
 for(const key of ['cbs','ibs','hybridCbs','hybridIbs']){
   assert(aug.credits[key].potential>0 && sep.credits[key].debit>0);
   close(aug.credits[key].debit,0);
   close(sep.credits[key].potential,0);
   close(aug.credits[key].due,-aug.credits[key].potential);
   close(sep.credits[key].due,sep.credits[key].debit);
   close(result.credits[key].used,aug.credits[key].potential);
   close(result.credits[key].due,aug.credits[key].due+sep.credits[key].due);
 }
 for(const frame of [aug,sep,result])for(const {id,dre} of frame.regimes){
   const withCredits=frame!==sep && id!=='pure';
   close(dre.cbsUsed,withCredits?385.88:0);close(dre.ibsUsed,withCredits?3.71:0);
   close(dre.grossProfit,dre.netRevenue+dre.cmv+(withCredits?389.59:0));
 }
 // Setembro: (R$ 11.050 − R$ 1.989 de ICMS) ÷ 1,105 = R$ 8.200.
 const actual=result.regimes.find(row=>row.id==='actual');
 close(sep.credits.cbs.due,852.80);close(sep.credits.ibs.due,8.20);
 close(result.credits.cbs.due,466.92);close(result.credits.ibs.due,4.49);
 close(actual.dre.preTax,3589.59);close(actual.dre.irpj,-538.44);close(actual.dre.csll,-323.06);
 close(actual.dre.netProfit,2728.09);
});

test('sem RBT12 mantém cada competência, calcula LP/LR e deixa somente o Simples pendente',()=>{
 const rows=[make(1,100000,50000,0,10000),make(2,0,10000,0,0),make(3,-50000,20000,0,0)];
 const inputs=rows.map(row=>baselineMonth(row)),before=structuredClone({rows,inputs});
 const out=calculateMonthlySimulation({...draft,rbt12:null},rows,inputs,'sales');
 const reference=calculateMonthlySimulation(draft,rows,inputs,'sales');
 assert.deepEqual({rows,inputs},before);assert.equal(out.result.rbt12Source,'NOT_PROVIDED');
 assert.equal(out.engineInput.rbt12,null);assert(out.engineInput.months.every(row=>row.input.rbt12===null));
 assert.equal(out.result.simplesDiagnostic.rbt12,null);assert.equal(out.result.simplesDiagnostic.rbt12Min,null);assert.equal(out.result.simplesDiagnostic.rbt12Max,null);
 assert(out.result.simplesDiagnostic.months.every(row=>row.rbt12===null&&row.statusCode==='MISSING_RBT12'));
 assert.equal(out.result.memory.find(row=>row.id==='rbt12').value,'Não informada');
 assert(!out.result.warnings.some(row=>/RBT12 fixa informada|RBT12 estimada/.test(row.detail)));
 for(const id of ['presumed','actual'])assert.deepEqual(out.result.regimes.find(row=>row.id===id).dre,reference.result.regimes.find(row=>row.id===id).dre);
 const calendar=buildMonthlyDre(out.result,2027);
 assert.equal(calendar.rbt12Reference,null);assert.equal(calendar.rbt12Source,'NOT_PROVIDED');assert.equal(calendar.method,'REPORT_MONTHS_WITHOUT_RBT12');
 assert(calendar.months.filter(row=>row.sourceMonth).every(row=>row.rbt12Cents===null));
 for(const regime of calendar.regimes.filter(row=>['pure','hybrid'].includes(row.id)))assert(regime.rows.every(row=>row.annual===null&&row.months.every(value=>value===null)));
 assert.equal(out.result.annualRevenue,500);assert(out.result.warnings.some(row=>row.code==='negative-revenue'));
});

test('competências distintas, mês sem movimento e período parcial: nenhuma média nem extrapolação',()=>{
 const p=monthlyProjection(reports);assert.equal(p.version,'REPORT_MONTHS_V1');assert.equal(p.totals.sales.annualCents,540020);assert(!Object.hasOwn(p.totals.sales,'monthlyCents'));
 const inputs=reports.map(row=>baselineMonth(row));inputs[2].values.rent=20;
 const {result,projection,difalProjection}=calculateMonthlySimulation(draft,reports,inputs,'sales');
 assert.equal(difalProjection.annualCents,0);assert.deepEqual(difalProjection.months.map(row=>row.amountCents),[0,0,0]);
 close(result.annualRevenue,5400.20);assert.equal(projection.scenario.annual.revenueCents,540020);
 for(const regime of result.regimes){close(regime.dre.sales,5000.10);close(regime.dre.services,400.10);close(regime.dre.difal,0);close(regime.dre.cmvRegular,-1500);close(regime.dre.rent,-20);}
 assert.equal(result.memory.find(row=>row.id==='simplesLimit').value,4800000);assert.equal(result.memory.find(row=>row.id==='rbt12').value,500000);
 for(const month of result.monthlyResults){assert.equal(month.result.memory.find(row=>row.id==='simplesLimit').value,4800000);assert.equal(month.result.memory.find(row=>row.id==='months').value,1);}
 const calendar=buildMonthlyDre(result,2027,{source:'MANUAL',confirmed:true,rbt12Cents:50000000},{startMonth:'2025-01',endMonth:'2025-03',months:3});
 assert.equal(calendar.version,'DRE_CALENDAR_V3');assert.equal(calendar.months[0].sourceMonth,'2025-01');assert.equal(calendar.months[3].sourceMonth,null);
 const cells=calendar.regimes[0].rows.find(row=>row.key==='sales').months;
 close(cells[0],1000.01);assert.equal(cells[1],0);close(cells[2],4000.09);assert.equal(cells[3],null);
 const source={monthlyReports:reports,revenueSplit:{version:'SALES_SERVICES_V1'}};
 const presentation=buildDrePresentation({result,calendar,projection,source}),rows=unifiedDreRows(presentation);
 for(const key of ['salesCpfCents','serviceReport','cbs.due','irpjBasic','irpjAdditional']){
  const row=rows.find(row=>row.key===key);assert(row,key);const id=key.startsWith('irpj')?'actual':key.startsWith('cbs')?'hybrid':'pure';
  assert.equal(typeof row.monthlyValues[id][0],'number',`${key} missing month`);assert.equal(row.monthlyValues[id][3],null);
  close(row.values[id],row.monthlyValues[id].slice(0,3).reduce((a,b)=>a+b,0));
 }
 const csv=buildDreCsv({presentation,period:'monthly',year:2027});assert(csv.includes('valores por competência')||csv.includes('Valores por competência'));assert(csv.includes('1000,01'));assert(csv.includes('4000,09'));
});
test('tributos e DIFAL são calculados separadamente; ajuste em um mês não muda outro nem a base DIFAL',()=>{
 const inputs=reports.map(row=>baselineMonth(row)),original=structuredClone(reports);
 inputs[0].groups.salesCpfCents+=100;inputs[0].values.serviceRevenue+=20;
 const out=calculateMonthlySimulation(draft,reports,inputs,'sales');
 assert.equal(out.adjustments.length,2);assert(out.adjustments.every(row=>row.sourceMonth==='2025-01'));assert.deepEqual(reports,original);
 close(out.result.monthlyResults[2].result.annualRevenue,4300.16);
 for(const month of out.result.monthlyResults){
  const baseline=calculateSimulation({...draft,values:month.values});
  for(const regime of month.result.regimes){const before=baseline.regimes.find(row=>row.id===regime.id);const d=0;
   close(regime.dre.netRevenue,before.dre.netRevenue/12-d);close(regime.dre.preTax,before.dre.preTax/12-d);
  }
 }
 assert.equal(out.difalProjection.sourceAmountCents,0);
});
test('contrato mensal impede competências, entradas e DIFAL forjados; ausência permanece indisponível',()=>{
 const inputs=reports.map(row=>baselineMonth(row));
 assert.throws(()=>calculateMonthlySimulation(draft,reports,inputs.slice(1),'sales'));
 assert.throws(()=>calculateMonthlySimulation(draft,reports,[{...inputs[0],sourceMonth:'2025-04'},...inputs.slice(1)],'sales'));
 assert.throws(()=>calculateMonthlySimulation(draft,reports,[{...inputs[0],difal:0},...inputs.slice(1)],'sales'));
 assert.throws(()=>monthlyProjection([reports[0],reports[0]]));
 const bad=structuredClone(inputs);bad[0].groups.purchasesNonOptantCents=-10;assert.throws(()=>calculateMonthlySimulation(draft,reports,bad,'sales'),/valores válidos/);
 assert.equal(monthlyDifal([{...reports[0],difal:null}],'sales').annualCents,0);
});

test('devoluções superiores às saídas mantêm competência negativa, alertas e soma sem compensar tributos entre meses',()=>{
 const rows=[make(1,-200000,50000,0,0),make(2,100000,25000,0,0)],before=structuredClone(rows);
 const out=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales');
 assert.deepEqual(rows,before);assert.equal(out.projection.totals.sales.totalCents,-100000);
 assert.equal(out.projection.scenario.annual.revenueCents,-100000);assert.equal(out.result.annualRevenue,-1000);
 assert.equal(out.result.bestRegimeId,null);assert.equal(out.result.difference,0);
 assert.equal(out.result.monthlyResults[0].result.annualRevenue,-2000);
 assert.equal(out.engineInput.months[0].input.revenueContext.revenueCents,-100000);
 assert(out.result.regimes.every(row=>row.available&&row.margin===null&&row.taxBurden===null));
 for(const regime of out.result.regimes){
  close(regime.dre.revenue,-1000);close(regime.dre.cmv,-750);
  const months=out.result.monthlyResults.map(month=>month.result.regimes.find(row=>row.id===regime.id));
  close(regime.dre.netProfit,months.reduce((sum,row)=>sum+row.dre.netProfit,0));
  close(months[0].totalTaxes,regime.id==='pure'?0:-38.96);
  assert(months[1].totalTaxes>0);
  close(regime.totalTaxes,months[0].totalTaxes+months[1].totalTaxes);
 }
 assert.equal(out.result.monthlyResults[0].result.credits.cbs.debit,0);
 close(out.result.credits.cbs.debit,out.result.monthlyResults[1].result.credits.cbs.debit);
 const notice=out.result.warnings.find(row=>row.code==='negative-revenue');assert.match(notice.detail,/2025-01/);
 assert(!notice.detail.includes('2025-02'));
 const calendar=buildMonthlyDre(out.result,2027),presentation=buildDrePresentation({result:out.result,calendar,projection:out.projection,source:{monthlyReports:rows}});
 const csv=buildDreCsv({presentation,period:'monthly',year:2027});assert(csv.includes('-2000,00'));assert(csv.includes('-1000,00'));
});
test('doze competências com valores diferentes preservam centavos e soma exata de DIFAL',()=>{
 const months=Array.from({length:12},(_,i)=>make(i+1,100001+i*1000,20000+i*100,5+i,10000+i*100));
 const out=calculateMonthlySimulation(draft,months,months.map(row=>baselineMonth(row)),'sales');
 const calendar=buildMonthlyDre(out.result,2028);
 for(const regime of calendar.regimes)for(const row of regime.rows)close(row.annual,row.months.reduce((a,b)=>a+b,0));
 assert.equal(out.difalProjection.annualCents,0);assert.notEqual(out.result.monthlyResults[0].result.annualRevenue,out.result.monthlyResults[11].result.annualRevenue);
});
test('RBT12 móvel muda a alíquota sem bloquear a antecipação no patamar de 3,6 milhões',()=>{
 const history=Array.from({length:13},(_,i)=>({month:`${2024+Math.floor(i/12)}-${String(i%12+1).padStart(2,'0')}`,internalCents:i===0?29_000_000:30_000_000,externalCents:0,totalCents:i===0?29_000_000:30_000_000}));
 const extraction={pa:'02/2025',sourceSection:'2.2',parserVersion:'SIMPLES_SECTION_22_V2',priorRevenues:history.map(row=>({...row,period:row.month.slice(5)+'/'+row.month.slice(0,4)}))};
 const rows=[make(1,10000000,1000000,0,10000),make(2,10000000,1000000,0,10000)].map(row=>({...row,operationVersion:'NATURE_OPERATIONS_2026_10_V1',
   anticipation:{version:'ICMS_ANTICIPATION_V3',ratePercent:7.32,issuerUf:'MG',amountCents:73200,baseCents:1000000,eligibleLines:1,pendingLines:0}}));
 const schedule=buildRbt12Schedule(extraction,rows.map(row=>row.sourceMonth));
 const out=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',schedule);
 assert.deepEqual(out.engineInput.months.map(row=>row.input.rbt12),[3590000,3600000]);
 for(const id of ['pure','hybrid']){
  const months=out.result.monthlyResults.map(row=>row.result.regimes.find(r=>r.id===id));
  close(months[0].dre.icmsAnticipation,-732);close(months[1].dre.icmsAnticipation,-732);
  close(months[0].dre.difal,0);close(months[1].dre.difal,0);
  close(out.result.regimes.find(row=>row.id===id).dre.icmsAnticipation,-1464);
  assert.notEqual(months[0].dre.das,months[1].dre.das);
 }
 for(const id of ['presumed','actual'])close(out.result.regimes.find(row=>row.id===id).dre.icmsAnticipation,0);
 assert.equal(out.anticipationProjection.sourceAmountCents,146400);
 assert.equal(out.anticipationProjection.sourceVersion,'ICMS_ANTICIPATION_V3');
 assert.equal(out.difalProjection.sourceAmountCents,0);
 const pure=out.result.regimes.find(row=>row.id==='pure');
 assert.deepEqual(pure.difalApplication.months.map(row=>row.reason),['ENABLED','ENABLED']);
 assert.equal(Object.hasOwn(pure.difalApplication,'reason'),false);
 assert.match(out.result.memory.find(row=>row.id==='difal.status.pure').value,/2025-01: Incluído.*2025-02: Incluído/);
 close(out.result.memory.find(row=>row.id==='icmsAnticipation.base').value,20000);
 close(out.result.monthlyResults[0].result.memory.find(row=>row.id==='icmsAnticipation.source').value,732);
 assert(!out.result.memory.some(row=>row.id==='rbt12'));
 const partial=buildRbt12Schedule({...extraction,priorRevenues:extraction.priorRevenues.slice(1)},rows.map(row=>row.sourceMonth));
 const partialResult=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',partial);
 assert.deepEqual(partialResult.engineInput.months.map(row=>row.input.rbt12),[3300000,3600000]);
 assert.deepEqual(partialResult.rbt12Schedule.rows[0].missingMonths,['2024-01']);
 assert.throws(()=>calculateMonthlySimulation(draft,[rows[0],{...rows[1],anticipation:null}],rows.map(row=>baselineMonth(row)),'sales',schedule),/todas as competências/);
});

test('opções DIFAL persistem por competência e anual soma somente deduções habilitadas sem alterar origem',()=>{
 const rows=reports.map(row=>({...row,anticipation:{version:'ICMS_ANTICIPATION_V3',ratePercent:7.32,issuerUf:'MG',amountCents:73200,baseCents:1000000,eligibleLines:1,pendingLines:0}}));
 const policy=defaultDifalPolicy();policy.enabled.hybrid=false;policy.enabled.actual=false;
 const selected={...draft,difalPolicy:policy},inputs=rows.map(row=>baselineMonth(row)),before=structuredClone({selected,rows,inputs});
 const out=calculateMonthlySimulation(selected,rows,inputs,'sales');
 assert.equal(out.result.version,MONTHLY_MODEL_VERSION);assert.deepEqual(out.result.difalPolicy,policy);
 for(const entry of out.engineInput.months)assert.deepEqual(entry.input.difalPolicy,policy);
 for(const id of ['hybrid','actual']){
  const regime=out.result.regimes.find(row=>row.id===id);assert.equal(regime.dre.difal,0);assert.equal(regime.dre.icmsAnticipation,0);
  assert(regime.difalApplication.months.every(row=>row.reason===(id==='hybrid'?'USER_EXCLUDED':'NOT_APPLICABLE')));
 }
 const pure=out.result.regimes.find(row=>row.id==='pure');close(pure.dre.difal,0);close(pure.dre.icmsAnticipation,-2196);
 for(const regime of out.result.regimes)for(const key of ['difal','icmsAnticipation','netProfit','irpj','csll'])close(regime.dre[key],out.result.monthlyResults.reduce((total,month)=>total+month.result.regimes.find(row=>row.id===regime.id).dre[key],0));
 assert.equal(out.difalProjection.sourceAmountCents,0);assert.equal(out.anticipationProjection.sourceAmountCents,219600);
 assert.deepEqual({selected,rows,inputs},before);
 const calendar=buildMonthlyDre(out.result,2027),presentation=buildDrePresentation({result:out.result,calendar,source:{monthlyReports:rows,revenueSplit:{version:'SALES_SERVICES_V1'}},projection:out.projection});
 const difal=unifiedDreRows(presentation).find(row=>row.key==='difal');assert.equal(difal.values.hybrid,0);assert.equal(difal.monthlyValues.hybrid[3],null);
});

test('entrada no Puro e saída no Híbrido seguem as competências, bloqueios e total anual sem cruzar direções',()=>{
 const rows=reports.map((row,index)=>({...row,anticipation:{version:'ICMS_ANTICIPATION_V3',ratePercent:7.32,issuerUf:'MG',amountCents:(index+1)*732,baseCents:(index+1)*10000,eligibleLines:1,pendingLines:0}}));
 const policy=defaultDifalPolicy();policy.operations.pure.exit=false;policy.operations.hybrid.entry=false;
 const schedule={version:'RBT12_MONTHLY_SECTION_22_V1',sourceSection:'2.2',rows:rows.map((row,index)=>({sourceMonth:row.sourceMonth,status:'CONFIRMED',rbt12Cents:index===2?360000000:359999999}))};
 const selected={...draft,difalPolicy:policy},inputs=rows.map(row=>baselineMonth(row)),before=structuredClone({selected,rows,inputs,schedule});
 const out=calculateMonthlySimulation(selected,rows,inputs,'sales',schedule),pure=out.result.regimes[0],hybrid=out.result.regimes[1];
 close(pure.dre.difal,0);close(pure.dre.icmsAnticipation,-43.92);close(hybrid.dre.difal,0);close(hybrid.dre.icmsAnticipation,0);
 assert.deepEqual(pure.difalApplication.operations,{entry:true,exit:false});assert.deepEqual(hybrid.difalApplication.operations,{entry:false,exit:false});
 assert.deepEqual(pure.difalApplication.months.map(row=>row.reason),['ENABLED','ENABLED','ENABLED']);
 for(const month of out.result.monthlyResults){
  assert.equal(month.result.regimes[0].dre.difal,0);assert.equal(month.result.regimes[1].dre.icmsAnticipation,0);
  for(const regime of month.result.regimes.slice(2)){assert.equal(regime.dre.difal,0);assert.equal(regime.dre.icmsAnticipation,0);}
 }
 for(const [id,expected]of [['pure','Entrada'],['hybrid','Nenhuma'],['presumed','Não aplicável'],['actual','Não aplicável']])assert.equal(out.result.memory.find(row=>row.id===`difal.operations.${id}`).value,expected);
 assert.equal(out.difalProjection.sourceAmountCents,0);assert.equal(out.anticipationProjection.sourceAmountCents,4392);
 assert.deepEqual({selected,rows,inputs,schedule},before);
 const withoutSource=calculateMonthlySimulation({...selected,difalPolicy:policy},rows.map(row=>({...row,difal:null})),inputs,'sales',schedule);
 assert.equal(withoutSource.difalProjection.annualCents,0);assert.equal(withoutSource.result.regimes[1].dre.difal,0,'Saída desativada não cria dedução, mesmo sem uma estimativa anterior.');
});

test('antecipação mensal preserva versão histórica explícita e impede misturar políticas',()=>{
 const summary={ratePercent:7.32,issuerUf:'MG',amountCents:732,baseCents:10000,eligibleLines:1,pendingLines:0};
 for(const version of ['ICMS_ANTICIPATION_V1','ICMS_ANTICIPATION_V2','ICMS_ANTICIPATION_V3','ICMS_ANTICIPATION_V4','ICMS_ANTICIPATION_V5']){
  const rows=[{sourceMonth:'2025-01',month:1,anticipation:{...summary,version}},{sourceMonth:'2025-02',month:2,anticipation:{...summary,version}}];
  assert.equal(monthlyAnticipation(rows).sourceVersion,version);
  assert.equal(monthlyAnticipation(rows).annualCents,1464);
  assert.throws(()=>monthlyAnticipation([rows[0],{...rows[1],anticipation:{...summary,version:version==='ICMS_ANTICIPATION_V1'?'ICMS_ANTICIPATION_V2':'ICMS_ANTICIPATION_V1'}}]),/inválida/);
 }
});

test('memória anual não atribui a todo período a parcela a deduzir de uma única faixa',()=>{
 const rows=[make(1,1000000,100000,0,0),make(2,2000000,100000,0,0)];
 const schedule={version:'RBT12_MONTHLY_SECTION_22_V1',source:'SIMPLES_SECTION_22',sourceSection:'2.2',pa:'02/2026',complete:true,
  rows:rows.map((row,index)=>({sourceMonth:row.sourceMonth,status:'CONFIRMED',rbt12Cents:index?36000000:18000000}))};
 const out=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',schedule);
 const monthlyHybridDas = out.result.monthlyResults.map(({result})=>-result.regimes.find(regime=>regime.id==='hybrid').dre.das);
 const january = Math.round(10000 / 1.105 * .04 * .845 * 100) / 100;
 const february = Math.round(20000 / 1.105 * .0565 * .845 * 100) / 100;
 close(monthlyHybridDas[0],january);close(monthlyHybridDas[1],february);
 close(-out.result.regimes.find(regime=>regime.id==='hybrid').dre.das,january+february);
 for(const [id,expected] of [['simples.sales.deduction',[0,5940]],['simples.services.deduction',[0,9360]]]){
  assert.deepEqual(out.result.monthlyResults.map(row=>row.result.memory.find(item=>item.id===id).value),expected);
  assert.equal(out.result.memory.some(item=>item.id===id),false);
 }
 assert.equal(out.result.memory.find(item=>item.id==='sublimit').value,3600000);
 assert.equal(out.result.memory.find(item=>item.id==='simplesLimit').value,4800000);
 const equalSchedule=structuredClone(schedule);equalSchedule.rows[1].rbt12Cents=18000000;
 const sameBand=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',equalSchedule);
 assert.equal(sameBand.result.memory.find(item=>item.id==='simples.sales.deduction').value,0);
 const manual=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales');
 assert.equal(manual.result.memory.find(item=>item.id==='rbt12').value,draft.rbt12);
 assert.equal(manual.result.memory.find(item=>item.id==='simples.sales.deduction').value,13860);
});

test('R$ 3,3 milhões com sazonalidade mantém Simples e soma mensal sem criar excesso de receita',()=>{
 const revenues=[500000,300000,...Array(10).fill(250000)];
 const rows=revenues.map((revenue,index)=>make(index+1,revenue*100,0,0,0));
 const inputs=rows.map(row=>baselineMonth(row)),before=structuredClone({rows,inputs});
 const {result,engineInput}=calculateMonthlySimulation({...draft,rbt12:3300000},rows,inputs,'sales');
 assert.equal(result.annualRevenue,3300000);
 assert(result.regimes.every(regime=>regime.available));
 assert(result.monthlyResults.every(month=>month.result.regimes[0].available));
 // DAS mensal da quinta faixa sobre R$ 500 mil, R$ 300 mil e dez meses de R$ 250 mil.
 const pureDas = 58272.73 + 34963.64 + 10 * 29136.36;
 close(result.regimes[0].dre.das,-pureDas);close(result.regimes[0].dre.netProfit,3300000-pureDas);
 // O débito de CBS/IBS exclui a parcela de ICMS do DAS Híbrido calculada em cada base mensal.
 const hybridDas = 44561.50 + 26736.90 + 10 * 22280.75;
 close(result.regimes[1].dre.das,-hybridDas);
 close(result.regimes[1].dre.cbsDebit,-299614.26);close(result.regimes[1].dre.ibsDebit,-2880.90);
 close(result.regimes[1].dre.netProfit,3300000-hybridDas-299614.26-2880.90);
 close(result.regimes[2].dre.irpj,-38259.90);close(result.regimes[2].dre.csll,-32862.98);
 close(result.regimes[2].dre.netProfit,3300000-254682.37-2448.86-594000-38259.90-32862.98);
 const d=result.simplesDiagnostic;assert.equal(d.statusCode,'READY');assert.equal(d.available,true);
 assert.equal(d.revenueReference,3300000);assert.equal(d.revenueBasis,'ACTUAL_REPORT_MONTHS');assert.equal(d.completeYear,true);
 assert.equal(d.coveredMonths,12);assert.equal(d.eligibilityVerified,false);assert.equal(d.months.length,12);
 for(const month of result.monthlyResults){
  assert.equal(month.result.simplesDiagnostic.revenueReference,3300000);
  assert.equal(month.result.memory.find(item=>item.id==='simples.revenueReference').value,3300000);
  assert.equal(month.result.memory.find(item=>item.id==='presumed.excessRevenue').value,0);
  assert.equal(month.result.memory.find(item=>item.id==='presumed.irIncrease').value,0);
 }
 assert.equal(result.memory.find(item=>item.id==='simples.revenueReference').value,3300000);
 assert.equal(engineInput.months[0].input.revenueContext.revenueCents,330000000);
 assert(!result.warnings.some(item=>['projection','presumption-increase','simples-unavailable','sublimit'].includes(item.code)));
 for(const regime of result.regimes)for(const key of ['revenue','das','icmsNet','netProfit','irpj','csll'])
  close(regime.dre[key],result.monthlyResults.reduce((sum,month)=>sum+month.result.regimes.find(item=>item.id===regime.id).dre[key],0));
 assert.deepEqual({rows,inputs},before);
});

test('competências parciais e limites exatos não anualizam receita nem fabricam enquadramento',()=>{
 for(const total of [3300000,3599999.99,3600000,3600000.01,4799999.99,4800000,4800000.01]){
  const rows=[make(8,Math.round(total*100),0,0,0)];
  const {result}=calculateMonthlySimulation({...draft,rbt12:3300000},rows,rows.map(row=>baselineMonth(row)),'sales');
  const expected=total<=4800000;
  assert.equal(result.regimes[0].available,expected);assert.equal(result.simplesDiagnostic.available,expected);
  assert.equal(result.simplesDiagnostic.revenueReference,total);assert.equal(result.simplesDiagnostic.completeYear,false);
  assert.equal(result.simplesDiagnostic.coveredMonths,1);assert.equal(result.simplesDiagnostic.eligibilityVerified,false);
  assert.equal(result.simplesDiagnostic.statusCode,expected?'READY':'REVENUE_REVIEW_REQUIRED');
  assert(result.simplesDiagnostic.assumptions.some(item=>/não cobre um ano-calendário completo/.test(item)));
 }
 const acrossYears=Array.from({length:12},(_,index)=>({...make(index+1,10000,0,0,0),sourceMonth:`${index<6?'2026':'2025'}-${String(index+1).padStart(2,'0')}`}));
 assert.throws(()=>calculateMonthlySimulation(draft,acrossYears,acrossYears.map(row=>baselineMonth(row)),'sales'),/mesmo ano de origem/);
});

test('sexta faixa usa escolha local explícita e conserva motivo de cada competência no consolidado',()=>{
 const rows=[make(1,50000000,0,0,0),make(2,30000000,0,0,0),make(3,25000000,0,0,0)];
 const schedule={version:'RBT12_MONTHLY_SECTION_22_V1',sourceSection:'2.2',rows:rows.map((row,index)=>({sourceMonth:row.sourceMonth,status:'CONFIRMED',rbt12Cents:[330000000,400000000,490000000][index]}))};
 const inputs=rows.map(row=>baselineMonth(row));
 const out=calculateMonthlySimulation({...draft,icmsOutside:false},rows,inputs,'sales',schedule);
 assert.deepEqual(out.result.simplesDiagnostic.months.map(item=>item.statusCode),['READY','READY','RATE_TABLE_EXCEEDED']);
 assert.equal(out.result.simplesDiagnostic.rbt12,null);assert.equal(out.result.simplesDiagnostic.rbt12Min,3300000);
 assert.equal(out.result.simplesDiagnostic.rbt12Max,4900000);assert.equal(out.result.simplesDiagnostic.statusCode,'MULTIPLE_MONTH_STATUSES');
 assert.equal(out.result.regimes[0].available,false);assert.equal(out.result.regimes[0].margin,null);
 assert.doesNotMatch(out.result.regimes[0].status,/2025-02/);assert.match(out.result.regimes[0].status,/2025-03/);
 const warnings=out.result.warnings.filter(item=>item.code==='simples-unavailable');
 assert(!warnings.some(item=>item.detail.includes('2025-02')));
 assert(warnings.some(item=>item.detail.includes('2025-03')&&item.detail.includes('4.800.000')));
 const full=Array.from({length:12},(_,index)=>make(index+1,[500000,300000,...Array(10).fill(250000)][index]*100,0,0,0));
 const outside=calculateMonthlySimulation({...draft,rbt12:4800000,icmsOutside:true},full,full.map(row=>baselineMonth(row)),'sales');
 assert(outside.result.regimes[0].available);close(outside.result.regimes[0].dre.das,-363825);
 close(outside.result.regimes[0].dre.icmsNet,-594000);close(outside.result.regimes[0].dre.netProfit,2342175);
 const hybridDas = 32915.36 + 19749.22 + 10 * 16457.68;
 close(outside.result.regimes[1].dre.das,-hybridDas);
 close(outside.result.regimes[1].dre.netProfit,3300000-hybridDas-254682.37-2448.86-594000);
 assert.equal(outside.result.memory.find(item=>item.id==='outside').value,'Sim');assert.equal(outside.engineInput.icmsOutside,true);
 assert(outside.result.monthlyResults.every(month=>month.result.simplesDiagnostic.icmsOutside===true));
});

test('LC224 usa composição trimestral e reconcilia a redução anual em dezembro',()=>{
 const rows=[1000000,1000000,...Array(10).fill(400000)].map((revenue,index)=>make(index+1,revenue*100,0,0,0));
 for(const mixed of [false,true]){
  const selected=structuredClone(rows);
  if(mixed){selected[0].fields.serviceRevenueCents=selected[0].fields.salesCpfCents;selected[0].fields.salesCpfCents=0;}
  const janSep=selected.slice(0,9),{result}=calculateMonthlySimulation({...draft,rbt12:3300000},janSep,janSep.map(row=>baselineMonth(row)),'sales');
  const value=id=>result.memory.find(item=>item.id===`presumed.${id}`).value;
  close(value('excessRevenue'),1150000);close(value('irIncrease'),mixed?37810.64691:16966.29868);close(value('csIncrease'),mixed?23500.362680833332:14845.511345);
  close(result.regimes[2].dre.irpj,mixed?-134349.03:-74761.38);close(result.regimes[2].dre.csll,mixed?-66171.81:-49136.81);
  const januaryIss = 1000000 * .05;
  close(result.regimes[2].dre.netProfit,mixed?4800000-382188.25-3674.87-684000-januaryIss-134349.03-66171.81:4800000-370447.07-3561.97-864000-74761.38-49136.81);
  assert(result.warnings.some(item=>item.code==='presumption-increase'&&/trimestre/.test(item.detail)));
  const annual=calculateMonthlySimulation({...draft,rbt12:3300000},selected,selected.map(row=>baselineMonth(row)),'sales').result;
  const revised=annual.monthlyResults[11].result.incomeTaxAssessment.regimes.presumed;
  assert.equal(annual.regimes[2].available,true);
  assert.equal(revised.scope,'ANNUAL_ADJUSTMENT');
  assert.deepEqual(revised.periods.map(period=>period.lc224.excessRevenue),[1000000,0,0,0]);
  close(annual.memory.find(item=>item.id==='presumed.excessRevenue').value,1000000);
 }
});

test('devolução mensal reduz a base acumulada e reverte provisões dentro do trimestre',()=>{
 const revenues=[6000000,-500000,3000000],rows=revenues.map((revenue,index)=>make(index+1,revenue*100,0,0,0));
 const {result,engineInput}=calculateMonthlySimulation({...draft,rbt12:3300000},rows,rows.map(row=>baselineMonth(row)),'sales');
 assert.equal(result.annualRevenue,8500000);
 const context=engineInput.months[0].input.revenueContext;
 assert.equal(context.revenueCents,850000000);assert.equal(context.positiveRevenueCents,900000000);
 const excess=result.monthlyResults.map(row=>row.result.memory.find(item=>item.id==='presumed.excessRevenue').value);
 assert.deepEqual(excess,[4750000,4250000,7250000]);
 close(result.memory.find(item=>item.id==='presumed.excessRevenue').value,7250000);
 const negative=result.monthlyResults[1].result.regimes.find(row=>row.id==='presumed');
 assert.equal(negative.available,true);assert.equal(negative.dre.revenue,-500000);
 assert.equal(negative.dre.irpj,11964.58);assert.equal(negative.dre.csll,5930.44);close(negative.dre.netProfit,-482104.98);
 close(result.memory.find(item=>item.id==='presumed.irIncrease').value,106429.76854588235);
 close(result.memory.find(item=>item.id==='presumed.csIncrease').value,108135.65093294118);
 close(result.regimes[2].dre.irpj,-176582.10);close(result.regimes[2].dre.csll,-93958.53);
});

test('mês inicial sem receita não atribui receita zero ao consolidado dos meses seguintes',()=>{
 const rows=[make(1,0,0,0,0),make(2,10000000,0,0,0)];
 const {result}=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales');
 assert.equal(result.annualRevenue,100000);assert(result.regimes.every(item=>item.available));
 for(const regime of result.regimes)assert.doesNotMatch(regime.status,/receita zero/);
 assert.equal(result.simplesDiagnostic.available,true);assert.equal(result.simplesDiagnostic.rbt12,draft.rbt12);
 assert.deepEqual(result.simplesDiagnostic.months.map(item=>item.statusCode),['ZERO_REVENUE','READY']);
});

test('memória anual não confirma valores parciais ou tributos de meses Simples pendentes',()=>{
 const rows=[make(1,10000000,0,0,0),make(2,10000000,0,0,0)];
 for(const rbt12s of [[330000000,490000000],[490000000,330000000]]){
  const schedule={version:'RBT12_MONTHLY_SECTION_22_V1',source:'SIMPLES_SECTION_22',sourceSection:'2.2',rows:rows.map((row,index)=>({sourceMonth:row.sourceMonth,status:'CONFIRMED',rbt12Cents:rbt12s[index]}))};
  const {result}=calculateMonthlySimulation({...draft,icmsOutside:false},rows,rows.map(row=>baselineMonth(row)),'sales',schedule);
  assert.equal(result.regimes[0].available,false);assert.equal(result.annualRevenue,200000);
  const pendingIndex=rbt12s.findIndex(value=>value>480000000),confirmedIndex=1-pendingIndex;
  for(const id of ['dre.pure.revenue','dre.pure.netProfit','summary.pure.taxes','dre.hybrid.das','summary.hybrid.taxes','simples.pureDas','simples.hybridDas','simples.salesDas','simples.cbsRemoved']){
    const item=result.memory.find(item=>item.id===id);assert(item,id);
    assert.equal(item.unit,'text',id);assert.equal(item.availability,'UNAVAILABLE',id);assert.equal(item.value,'Conferência necessária');
    assert(item.formula.includes(rows[pendingIndex].sourceMonth));assert.match(item.formula,/4.800.000/);
    const confirmed=result.monthlyResults[confirmedIndex].result.memory.find(item=>item.id===id);
    assert.equal(confirmed.unit,'currency',id);assert.equal(typeof confirmed.value,'number',id);
    const pending=result.monthlyResults[pendingIndex].result.memory.find(item=>item.id===id);
    assert.equal(pending.unit,'text',id);assert.equal(pending.availability,'UNAVAILABLE');
  }
  assert.equal(result.memory.find(item=>item.id==='annual.revenue').value,200000);
  assert.equal(result.memory.find(item=>item.id==='simples.revenueReference').value,200000);
  assert.equal(typeof result.memory.find(item=>item.id==='dre.presumed.netProfit').value,'number');
  const presentation=buildDrePresentation({result,calendar:buildMonthlyDre(result,2027),projection:monthlyProjection(rows),source:{monthlyReports:rows}});
  const csv=buildDreCsv({presentation,period:'complete',year:2027});
  assert.match(csv,/Conferência necessária/);
  assert(!csv.includes('20338,33'));assert(!csv.includes('15577,65'));
  assert(result.memory.every(item=>typeof item.value!=='number'||Number.isFinite(item.value)));
 }
});

test('RBT12 parcial mantém receita de todos os meses Jan–Set disponíveis',()=>{
 const range={startMonth:'2025-01',endMonth:'2025-03',months:3},period=buildAnalysisPeriod(range,range);
 const rows=reports,inputs=rows.map(row=>baselineMonth(row));
 const schedule={version:'RBT12_MONTHLY_SECTION_22_V1',source:'SIMPLES_SECTION_22',sourceSection:'2.2',pa:'03/2025',complete:false,rows:rows.map((row,index)=>({sourceMonth:row.sourceMonth,status:index===0?'MISSING_MONTHS':'CONFIRMED',rbt12Cents:index===0?null:50000000,missingMonths:index===0?['2024-01']:[],window:[]}))};
 const out=calculateMonthlySimulation(draft,rows,inputs,'sales',schedule,period);
 assert.equal(out.result.monthlyResults.length,3);close(out.result.annualRevenue,5400.20);
 assert.equal(out.engineInput.months[0].input.rbt12,null);assert.equal(out.engineInput.months[1].input.rbt12,500000);
 assert(out.result.warnings.some(row=>row.code==='rbt12-partial-coverage'));assert.equal(out.result.monthlyResults[0].result.regimes.find(row=>row.id==='pure').available,false);
});

test('o coeficiente LC 224 usa receita bruta e exclui as financeiras na projeção e em cada competência',()=>{
 const rows=[1,2,3].map(month=>make(month,100000000,0,50000000,0));
 const inputs=rows.map(row=>baselineMonth(row,{financialIncome:50000}));
 const monthly=calculateMonthlySimulation(draft,rows,inputs,'sales').result;
 const uniform=calculateSimulation({...draft,values:{...draft.values,salesRevenue:1000000,serviceRevenue:500000,financialIncome:50000}},null,null,monthly.monthlyResults[0].engineInput.revenueContext);
 const monthlyFrame=monthly.monthlyResults[2].result;
 const get=(result,id)=>result.memory.find(item=>item.id===id);
 const salesBase=get(monthlyFrame,'presumed.salesRevenueAfterDebits').value;
 const servicesBase=get(monthlyFrame,'presumed.serviceRevenueAfterDebits').value;
 for(const [tax,salesRate] of [['ir',.08],['cs',.12]]){
  const ratio=(salesBase*salesRate+servicesBase*.32)/1500000;
  for(const frame of [monthlyFrame,monthly,uniform]){
   const coefficient=get(frame,`presumed.${tax}Coefficient`);
   close(coefficient.value,ratio);
   assert.match(coefficient.formula,/receita bruta de vendas e serviços/i);
   assert.match(coefficient.formula,/sem receitas financeiras/i);
   const months = frame===uniform ? 12 : 3;
   const uplift = tax==='ir' ? .2 : (.1*2 + .2*(months-2))/months;
   close(get(frame,`presumed.${tax}Increase`).value,get(frame,'presumed.excessRevenue').value*ratio*uplift);
  }
 }
 for(const id of ['regular','hybrid'])for(const key of ['Base','SalesBase','ServicesBase','Icms','Iss']){
  const memoryId=`${id}.cbsIbs${key}`;
  assert.equal(get(monthlyFrame,memoryId).formula,get(uniform,memoryId).formula);
  close(get(monthlyFrame,memoryId).value,get(uniform,memoryId).value/12);
 }
});

test('CBS/IBS fecha por competência, redução e tributo em operações mistas, locações e devoluções',()=>{
 const rows=[{...make(1,1105000,110000,552500,0),issExemptRentalCents:110500},
   make(2,-110500,500000,0,0),make(3,1000000,1000,0,0)];
 const period=buildAnalysisPeriod({startMonth:'2025-01',endMonth:'2025-03',months:3},{startMonth:'2025-01',endMonth:'2025-03',months:3});
 const cents=x=>Math.round(x*100);
 for(const year of [2027,2028])for(const cbsIbsPercent of [100,70,60,40,30,0])for(const icmsOutside of [true,false]){
  const {result}=calculateMonthlySimulation({...draft,year,cbsIbsPercent,icmsOutside},rows,rows.map(row=>baselineMonth(row)),'sales',null,period);
  const totals={hybrid:0,presumed:0,actual:0};
  for(const frame of [...result.monthlyResults.map(month=>month.result),result]){
   const [pure,hybrid,presumed,actual]=frame.regimes;
   assert(frame.regimes.every(regime=>regime.available));
   assert.equal(pure.dre.cbsDebit+pure.dre.ibsDebit+pure.dre.cbsUsed+pure.dre.ibsUsed,0);
   const iss=frame===result||frame===result.monthlyResults[0].result?221:0;
   close(presumed.dre.iss,-iss);
   close(actual.dre.iss,-iss);
   for(const field of ['cbsDebit','ibsDebit','cbsUsed','ibsUsed']){
    assert.equal(cents(presumed.dre[field]),cents(actual.dre[field]));
    if((icmsOutside&&hybrid.dre.iss===presumed.dre.iss)||field.endsWith('Used'))assert.equal(cents(hybrid.dre[field]),cents(presumed.dre[field]));
   }
   for(const [tax,key] of [['cbs','hybridCbs'],['ibs','hybridIbs']]){
    if(icmsOutside&&hybrid.dre.iss===presumed.dre.iss)assert.deepEqual(frame.credits[key],frame.credits[tax]);
    close(frame.credits[key].potential,frame.credits[tax].potential);
    for(const [regime,credit] of [[hybrid,frame.credits[key]],[presumed,frame.credits[tax]],[actual,frame.credits[tax]]]){
     const {debit,used,potential,due}=credit;
     assert(!Object.hasOwn(credit,'balance'));
     close(-regime.dre[tax+'Debit'],debit);
     close(regime.dre[tax+'Used'],used);
     assert.equal(cents(debit)-cents(used),cents(due));
     assert.equal(cents(used),cents(potential));
     assert(used>=0 && debit>=0);
     if(frame===result.monthlyResults[1].result)assert(due<0);
    }
   }
   for(const {id,dre,totalTaxes} of [hybrid,presumed,actual]){
    const {cbs,ibs,hybridCbs,hybridIbs}=frame.credits;
    const net=id==='hybrid'?cents(hybridCbs.due)+cents(hybridIbs.due):cents(cbs.due)+cents(ibs.due);
    if(frame===result)assert.equal(net,totals[id]);else totals[id]+=net;
    close(net/100,-dre.cbsDebit-dre.ibsDebit-dre.cbsUsed-dre.ibsUsed);
    close(totalTaxes,net/100-dre.das-dre.icmsNet-dre.iss-dre.payroll-dre.irpj-dre.csll);
    close(dre.grossProfit,dre.netRevenue+dre.cmv+dre.cbsUsed+dre.ibsUsed);
   }
  }
  if(cbsIbsPercent===100){
   const first=result.monthlyResults[0].result;
   const value=id=>first.memory.find(item=>item.id===id).value;
   // RBT12 de R$ 500 mil. A locação não compõe a base do ISS.
   close(value('regular.cbsIbsIss'),221);
   close(value('regular.cbsIbsBase'),12979);
   close(value('hybrid.cbsIbsIcms'),icmsOutside?1989:225.39);
   close(value('hybrid.cbsIbsIss'),icmsOutside?200:129.64);
   close(value('hybrid.cbsIbsBase'),icmsOutside?13000:14666.39);
  }
 }
});

test('ISS gerencial concilia o percentual do período, sem incluir vendas ou locações',()=>{
 const range={startMonth:'2025-01',endMonth:'2025-03',months:3};
 const period=buildAnalysisPeriod(range,range);
 // Serviços tributáveis de R$ 0,00, R$ 1.000,09 e R$ 2.000,08.
 // A soma das parcelas avulsas daria 150,00. O maior resto de centavo é o de fevereiro.
 const rows=[make(1,500000,0,0,0),{...make(2,0,0,150009,0),issExemptRentalCents:50000},make(3,0,0,220000,0)];
 const inputs=rows.map(row=>baselineMonth(row));
 inputs[2].values.serviceRevenue=2000.08;
 for(const cbsIbsPercent of [100,40,0]){
  const {result,projection}=calculateMonthlySimulation({...draft,cbsIbsPercent},rows,inputs,'sales',null,period);
  assert.equal(result.regularIssPolicyVersion,'ISS_TAXABLE_SERVICES_V1');
  assert.equal(result.memory.find(entry=>entry.id==='regular.cbsIbsIss').value,150.01);
  const calendar=buildMonthlyDre(result,2027);
  const presentation=buildDrePresentation({result,projection,calendar,source:{monthlyReports:rows}});
  const iss=presentation.statement.sections.flatMap(section=>section.rows).find(row=>row.key==='iss');
  for(const id of ['presumed','actual']){
   const dre=result.regimes.find(regime=>regime.id===id).dre;
   assert.equal(dre.iss,-150.01);
   assert.equal(iss.values[id],-150.01);
   assert.deepEqual(iss.monthlyValues[id],[0,-50.01,-100]);
   const months=result.monthlyResults.map(row=>row.result.regimes.find(regime=>regime.id===id).dre);
   for(const key of ['iss','cbsDebit','ibsDebit','netRevenue','preTax','irpj','csll','netProfit']){
    close(dre[key],months.reduce((sum,m)=>sum+m[key],0));
   }
  }
  assert.match(buildDreCsv({presentation,period:'monthly',year:2027}),/-150,01/);
  assert.equal(iss.values.hybrid,0);
  assert.equal(iss.values.pure,0);
 }
});

test('a 852 deduz ISS dos serviços líquidos na base de CBS/IBS e lança o ISS sobre o bruto',()=>{
  const rows=[
    {...make(1,0,0,110500,0),issExemptRentalCents:110500},
    {...make(2,0,0,1215500,0),issExemptRentalCents:110500}
  ];
  const range={startMonth:'2025-01',endMonth:'2025-02',months:2};
  const inputs=rows.map(row=>baselineMonth(row));
  const run=code=>calculateMonthlySimulation(draft,rows,inputs,'sales',null,buildAnalysisPeriod(range,range),code).result;
  const original=run('851'),adjusted=run('852');
  assert.equal(original.regularIssPolicyVersion,'ISS_TAXABLE_SERVICES_V1');
  assert.equal(adjusted.regularIssPolicyVersion,'ISS_CBS_IBS_NET_SERVICES_V1');
  assert.deepEqual(run(null),original);
  for(const id of ['pure','hybrid']){
    assert.deepEqual(adjusted.regimes.find(r=>r.id===id),original.regimes.find(r=>r.id===id));
  }
  for(const id of ['presumed','actual']){
    const dre=adjusted.regimes.find(r=>r.id===id).dre;
    assert.equal(dre.iss,-552.50);
    assert.equal(dre.cbsDebit+dre.ibsDebit,-1207.50);
    const comparison=original.regimes.find(r=>r.id===id).dre;
    assert.equal(comparison.iss,dre.iss);
    assert.equal(comparison.cbsDebit+comparison.ibsDebit,-1201.99);
  }
  const excluded=adjusted.memory.find(m=>m.id==='regular.cbsIbsIss');
  assert.equal(excluded.value,500);
  assert.match(excluded.formula,/÷ \(1 \+ CBS efetiva \+ IBS efetivo\)/);
  assert.equal(adjusted.memory.find(m=>m.id==='regular.cbsIbsBase').value,11500);
});

test('dois meios centavos de ISS fecham em um único centavo no consolidado',()=>{
 const range={startMonth:'2025-01',endMonth:'2025-03',months:3};
 const rows=[make(1,0,0,100010,0),make(2,0,0,200010,0),make(3,0,0,0,0)];
 const {result}=calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales',null,buildAnalysisPeriod(range,range));
 for(const id of ['presumed','actual']){
  assert.equal(result.regimes.find(regime=>regime.id===id).dre.iss,-150.01);
  assert.deepEqual(result.monthlyResults.map(row=>row.result.regimes.find(regime=>regime.id===id).dre.iss),[-50.01,-100,0]);
 }
});

test('DIFAL de saída por competência exige referência atual e escolha separada da entrada',()=>{
  const rows=reports.map(row=>({...row,outgoingDifalEligible:true,difal:{...row.difal,version:'DIFAL_ESTIMATE_V7'},
    anticipation:{version:'ICMS_ANTICIPATION_V5',ratePercent:7.32,issuerUf:'MG',amountCents:732,baseCents:10000,eligibleLines:1,pendingLines:0}}));
  const policy=defaultDifalPolicy();
  policy.enabled.hybrid=false;
  policy.operations.hybrid.exit=true;
  const inputs=rows.map(row=>baselineMonth(row));
  const run=(p,source=rows,extra={})=>calculateMonthlySimulation({...draft,...extra,difalPolicy:p},source,inputs,'sales');
  const off=run({...policy,outgoingChoice:'EXCLUDE'});
  const on=run({...policy,outgoingChoice:'INCLUDE'});
  const presumed=on.result.regimes.find(r=>r.id==='presumed'),reference=off.result.regimes.find(r=>r.id==='presumed');
  assert.equal(on.difalProjection.sourceAmountCents,50001);
  assert.deepEqual(on.result.monthlyResults.map(month=>month.result.regimes.find(r=>r.id==='presumed').dre.difal),[-100,0,-400.01]);
  close(presumed.dre.difal,-500.01);close(presumed.dre.netRevenue,reference.dre.netRevenue-500.01);
  close(presumed.annualProfit,reference.annualProfit-500.01);close(presumed.totalTaxes,reference.totalTaxes+500.01);
  assert.equal(presumed.dre.icmsAnticipation,0);
  assert.equal(on.result.regimes.find(r=>r.id==='pure').dre.icmsAnticipation,-21.96);
  assert(on.result.regimes.filter(r=>['pure','hybrid'].includes(r.id)).every(r=>r.dre.difal===0));
  const calendar=buildMonthlyDre(on.result,2027),presentation=buildDrePresentation({result:on.result,calendar,source:{monthlyReports:rows},projection:on.projection});
  const outgoing=unifiedDreRows(presentation).find(row=>row.key==='difal');
  assert.equal(outgoing.values.presumed,-500.01);
  assert.deepEqual(outgoing.monthlyValues.presumed.slice(0,3),[-100,0,-400.01]);
  assert.match(buildDreCsv({presentation}),/-500,01/);
  const include={...policy,outgoingChoice:'INCLUDE'};
  const otherCompany=rows.map(({outgoingDifalEligible,...row})=>row);
  for(const comparison of [off,run(policy),run(include,otherCompany),run(include,reports)]){
    assert(comparison.result.regimes.every(regime=>regime.dre.difal===0));
  }
  for(const extra of [{icmsOutside:true},{rbt12:null},{}]){
    const modes=run(include,rows,extra).result.regimes;
    for(const r of modes)close(r.dre.difal,['presumed','actual'].includes(r.id)?-500.01:0);
  }
  const onlyActual=run({...policy,outgoingChoice:'INCLUDE',outgoingRegimes:['actual']});
  for(const r of onlyActual.result.regimes)close(r.dre.difal,r.id==='actual'?-500.01:0);
  close(onlyActual.result.regimes.find(r=>r.id==='actual').dre.preTax,off.result.regimes.find(r=>r.id==='actual').dre.preTax-500.01);
  assert.throws(()=>run(include,rows.map(row=>({...row,difal:null}))),/origem/);
  const partial=run(include,rows.map((row,i)=>i?row:{...row,difal:{...row.difal,pendingLines:1}}));
  assert(partial.result.warnings.some(w=>w.code==='difal-partial'));
  close(partial.result.regimes.find(r=>r.id==='presumed').dre.difal,-500.01);
});
