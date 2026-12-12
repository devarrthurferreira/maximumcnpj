import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {buildDreSummary,buildDreEvolution} from '../public/simulator-dre-summary.js';
import {buildDrePresentation,unifiedDreRows,DRE_PRESENTATION_VERSION,dreDifalNotes,dreReportMemory} from '../public/simulator-dre.js';
import {calculateSimulation,calculateTax,draftToInput,defaultDifalPolicy} from '../public/simulator-engine.js';
import {annualizeReports,projectDifal} from '../public/simulator-projection.js';
import {buildMonthlyDre,dreRows} from '../public/simulator-calendar.js';
import {renderAnnualDre,renderCompleteMonthlyDre,renderDrePrintDocument} from '../public/simulator-dre-view.js';
import {baselineMonth,calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {buildDreCsv} from '../public/simulator-dre-export.js';
import {legacyOutgoingDreFixture,legacyWithoutOutgoingDreFixture} from './fixtures/dre-outgoing-legacy.mjs';

const near=(a,b)=>assert(Math.abs(a-b)<1e-7,`${a} != ${b}`);
const allRows=p=>[...p.sections.flatMap(section=>section.rows),...p.details.flatMap(section=>section.rows),...p.indicators,...(p.revenueReconciliation?.rows||[]),...(p.icmsReconciliation?.rows||[]),...(p.irpjReconciliation?.rows||[])];
const find=(p,key)=>allRows(p).find(row=>row.key===key);
function fixture(){
 const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:180000,values:{salesRevenue:12000,serviceRevenue:3000,simplePurchases:1000,regularPurchases:2000,salaries:300,benefits:10,adminExpenses:200,rent:100,cardExpenses:50}};
 const monthlyGroups={salesOptantCents:1000,salesNonOptantCents:3000,salesCpfCents:8000,purchasesOptantCents:1000,purchasesNonOptantCents:2000};
 const source={revenueSplit:{version:'SALES_SERVICES_V1'},fields:{salesOptantCents:300000,salesNonOptantCents:900000,salesCpfCents:2400000,purchasesOptantCents:300000,purchasesNonOptantCents:600000,serviceRevenueCents:600000}};
 const projection=annualizeReports(source.fields,3),difal=projectDifal({version:'DIFAL_ESTIMATE_V1',ratePercent:10,issuerUf:'MG',eligibleLines:3,baseCents:9000,amountCents:900,pendingLines:0},3,'synthetic-report');
 const result=calculateSimulation(draft,difal),engineInput=draftToInput(draft,difal);
 return {draft,result,engineInput,monthlyGroups,source,projection,reportMonths:3};
}
function freeze(value){if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;}

function checkExpenseMemory(report,original){
 const other=item=>!item.id.endsWith('.rent')&&!item.id.endsWith('.administrative');
 assert.deepEqual(report.filter(other),original.filter(other));
 assert(!report.some(item=>item.id.endsWith('.rent')));
 const grouped=report.filter(item=>item.id.endsWith('.administrative'));
 assert.equal(grouped.length,5); // Referência anual e os quatro regimes.
 for(const line of grouped){
  const administrative=original.find(item=>item.id===line.id);
  const rent=original.find(item=>item.id===line.id.replace(/\.administrative$/,'.rent'));
  assert.equal(line.label,'Outras despesas');
  near(line.value,administrative.value+rent.value);
 }
}

test('apresentação preserva linhas e resultados, sem mutar entradas ou recalcular tributos',()=>{
 const input=fixture(),before=structuredClone(input);freeze(input);
 const p=buildDrePresentation(input);assert.equal(p.version,DRE_PRESENTATION_VERSION);assert.equal(p.sections.length,5);
 for(const r of input.result.regimes)for(const [key] of dreRows(input.result)){
  if(key==='rent'){assert.equal(find(p,key),undefined);continue;}
  const captured=key==='administrative'?r.dre.administrative+r.dre.rent:r.dre[key];
  assert.equal(find(p,key).values[r.id],captured);
  const movement=input.result.incomeTaxAssessment.monthlyAssessments['2027-01'].regimes[r.id]?.movement;
  const expected=movement&&key==='irpj'?-movement.irpjTotalCents/100:movement&&key==='csll'?-movement.csllCents/100:
    movement&&key==='netProfit'?r.dre.preTax/12-(movement.irpjTotalCents+movement.csllCents)/100:captured/12;
  near(find(p,key).monthlyValues[r.id][0],expected);
 }
 for(const tax of ['cbs','ibs']){
  assert.deepEqual(p.details.find(group=>group.key===tax+'Credits').rows.map(row=>row.key),[tax+'.debit',tax+'.due']);
  for(const field of ['potential','used','balance'])assert.equal(find(p,tax+'.'+field),undefined);
  assert.equal(allRows(p).filter(item=>item.key===tax+'Used').length,1);
 }
 checkExpenseMemory(p.report.memory,input.result.memory);
 for(const row of allRows(p)){assert.equal(row.monthlyValues.actual.length,12);assert(Array.isArray(row.notes));assert(Array.isArray(row.sourceRefs));}
 assert.deepEqual(input,before);
});

test('DRE concilia antecipação de ICMS separada do DIFAL em anual, meses, subtotais e carga',()=>{
 const input=fixture(),baseline=structuredClone(input.result),projection={version:'ICMS_ANTICIPATION_DRE_V1',monthlyCents:73200,annualCents:878400};
 input.result=calculateSimulation(input.draft,{version:'DIFAL_DRE_V1',monthlyCents:300,annualCents:3600,sourceAmountCents:900,reportMonths:3,pendingLines:0},projection);
 input.calendar=buildMonthlyDre(input.result,2027);const before=structuredClone(input),p=buildDrePresentation(input);
 assert.equal(find(p,'icmsAnticipation').label,'− Antecipação de ICMS');assert.equal(find(p,'difal').label,'− DIFAL de saída — desativado');
 for(const regime of input.result.regimes){
  const amount=['pure','hybrid'].includes(regime.id)?-8784:0;
  assert.equal(find(p,'icmsAnticipation').values[regime.id],amount);
  assert(find(p,'icmsAnticipation').monthlyValues[regime.id].every(value=>value===amount/12));
  near(find(p,'revenueDeductions').values[regime.id],regime.dre.netRevenue-regime.dre.revenue);
  near(find(p,'totalTaxes').values[regime.id],regime.totalTaxes);
  const annual=input.result.incomeTaxAssessment.regimes[regime.id]?.movement;
  const monthly=input.result.incomeTaxAssessment.monthlyAssessments['2027-01'].regimes[regime.id]?.movement;
  const expected=annual?(regime.totalTaxes-(annual.irpjTotalCents+annual.csllCents)/100)/12+(monthly.irpjTotalCents+monthly.csllCents)/100:regime.totalTaxes/12;
  near(find(p,'totalTaxes').monthlyValues[regime.id][0],expected);
  assert.equal(buildDreSummary(p,{id:regime.id,mode:'annual'}).reconciled,true);
 }
 assert.deepEqual(input,before);assert.equal(find(buildDrePresentation({result:baseline}),'icmsAnticipation'),undefined);
});

test('escolha de DIFAL e bloqueio ficam visíveis na DRE, CSV e impressão sem reinterpretar históricos',()=>{
 const input=fixture();input.draft.difalPolicy=defaultDifalPolicy();input.draft.difalPolicy.enabled.hybrid=false;
 input.draft.rbt12=3600000;input.draft.icmsOutside=true;
 input.result=calculateSimulation(input.draft,{version:'DIFAL_DRE_V1',monthlyCents:10000,annualCents:120000},
  {version:'ICMS_ANTICIPATION_DRE_V1',monthlyCents:73200,annualCents:878400});
 input.calendar=buildMonthlyDre(input.result,2027);
 const before=structuredClone(input);freeze(input);const p=buildDrePresentation(input);
 assert.deepEqual(p.difalPolicy,input.result.difalPolicy);assert.notEqual(p.difalPolicy,input.result.difalPolicy);
 assert.deepEqual(find(p,'difal').values,{pure:0,hybrid:0,presumed:0,actual:0});
 assert.equal(find(p,'icmsAnticipation').values.pure,0);
 const notes=dreDifalNotes(p);assert.equal(notes.length,4);
 assert.match(notes[0],/DIFAL: incluir.*Zerado automaticamente.*ICMS fora do DAS/);
 assert.match(notes[1],/DIFAL: excluir/);
 assert.match(notes[3],/DIFAL: não se aplica/);
 for(const output of [buildDreCsv({presentation:p}),renderAnnualDre({presentation:p,calendar:input.calendar,year:2027}),renderDrePrintDocument({presentation:p,calendar:input.calendar,year:2027})]){
  assert.match(output,/DIFAL nos cenários/);assert.match(output,/Zerado automaticamente/);assert.match(output,/DIFAL: não se aplica/);
 }
 assert.deepEqual(input,before);
 const legacy=legacyOutgoingDreFixture().result;delete legacy.difalPolicy;for(const regime of legacy.regimes)delete regime.difalApplication;
 const original=JSON.stringify(legacy),old=buildDrePresentation({result:legacy});
 assert.equal(Object.hasOwn(old,'difalPolicy'),false);assert.deepEqual(dreDifalNotes(old),[]);
 assert(!buildDreCsv({presentation:old}).includes('DIFAL nos cenários'));
 assert(!renderDrePrintDocument({presentation:old,year:2027}).includes('DIFAL nos cenários'));
 assert.equal(find(old,'difal').values.pure,-3780);assert.equal(JSON.stringify(legacy),original);
});

test('DRE, CSV e impressão mantêm entrada independente, saída desativada e valores históricos 1.17',()=>{
 const input=fixture(),policy=defaultDifalPolicy();policy.operations.pure.exit=false;policy.operations.hybrid.entry=false;
 input.draft.difalPolicy=policy;
 input.result=calculateSimulation(input.draft,{version:'DIFAL_DRE_V1',monthlyCents:10000,annualCents:120000},
  {version:'ICMS_ANTICIPATION_DRE_V1',monthlyCents:7320,annualCents:87840});
 input.calendar=buildMonthlyDre(input.result,2027);
 const before=structuredClone(input),p=buildDrePresentation(input);
 assert.deepEqual(find(p,'difal').values,{pure:0,hybrid:0,presumed:0,actual:0});
 assert.deepEqual(find(p,'icmsAnticipation').values,{pure:-878.4,hybrid:0,presumed:0,actual:0});
 for(const output of [dreDifalNotes(p).join('\n'),buildDreCsv({presentation:p}),renderAnnualDre({presentation:p,calendar:input.calendar,year:2027}),renderDrePrintDocument({presentation:p,calendar:input.calendar,year:2027})]){
  assert.match(output,/Seleção de entrada: incluir; seleção de saída: excluir/);
  assert.match(output,/Seleção de entrada: excluir; seleção de saída: excluir/);
  assert.match(output,/Lucro Presumido · DIFAL: não se aplica/);
 }
 assert.deepEqual(input,before);
 const historical=legacyOutgoingDreFixture().result;
 const captured=structuredClone(historical);freeze(historical);const old=buildDrePresentation({result:historical});
 assert.equal(find(old,'difal').values.pure,-3780);
 assert.equal(find(old,'difal').label,'− DIFAL sobre vendas (10%)');
 assert.match(dreDifalNotes(old)[0],/seleção de saída: incluir/);
 assert.deepEqual(old.difalPolicy,captured.difalPolicy);assert.deepEqual(historical,captured);
});

test('DRE e impressão distinguem RBT12 por competência da referência fixa legada',()=>{
 const input=fixture(),calendar=buildMonthlyDre(input.result,2027,{source:'MANUAL',confirmed:true,rbt12Cents:18000000});
 const fixed=buildDrePresentation({...input,calendar});
 assert.match(renderAnnualDre({presentation:fixed,calendar,year:2027}),/RBT12 fixa: R\$ 180.000,00/);
 calendar.version='DRE_CALENDAR_V3';calendar.method='REPORT_MONTHS_ROLLING_RBT12';
 calendar.rbt12Schedule={version:'RBT12_MONTHLY_SECTION_22_V1',source:'SIMPLES_SECTION_22',sourceSection:'2.2',pa:'02/2025',complete:true,rows:[
  {sourceMonth:'2025-01',status:'CONFIRMED',rbt12Cents:18000000,startMonth:'2024-01',endMonth:'2024-12',missingMonths:[],window:[]},
  {sourceMonth:'2025-02',status:'CONFIRMED',rbt12Cents:19000000,startMonth:'2024-02',endMonth:'2025-01',missingMonths:[],window:[]}]};
 calendar.months[0]={...calendar.months[0],sourceMonth:'2025-01',rbt12Cents:18000000};
 calendar.months[1]={...calendar.months[1],sourceMonth:'2025-02',rbt12Cents:19000000};
 const before=structuredClone(calendar),p=buildDrePresentation({...input,calendar});
 assert.deepEqual(p.rbt12Schedule,calendar.rbt12Schedule);assert.notEqual(p.rbt12Schedule,calendar.rbt12Schedule);
 assert.equal(p.months[1].rbt12Cents,19000000);
 for(const html of [renderAnnualDre({presentation:p,calendar,year:2027}),renderDrePrintDocument({presentation:p,calendar,year:2027,period:'monthly'})]){
  assert.match(html,/RBT12 por competência/);assert.match(html,/2025-01: R\$ 180.000,00/);assert.match(html,/2025-02: R\$ 190.000,00/);assert(!html.includes('RBT12 fixa'));
 }
 const monthly=renderCompleteMonthlyDre({presentation:p,calendar,year:2027,month:1});
 assert.match(monthly,/2025-02: R\$ 190.000,00 · receitas de 2024-02 a 2025-01/);assert.match(monthly,/referência de cada competência segue sua janela legal/);assert(!monthly.includes('RBT12 permanece fixa'));
 assert.deepEqual(calendar,before);
});

test('referências da DRE e impressão identificam primeira faixa e proporcionalização sem janela fictícia',()=>{
 const cases=[
  {method:'STARTUP_FIRST_BAND',sourceMonth:'2027-01',rbt12Cents:0,startMonth:null,endMonth:null,months:0,
   expected:/2027-01: 1ª faixa do anexo · primeiros dois meses de atividade/},
  {method:'STARTUP_FIRST_MONTH',sourceMonth:'2026-01',rbt12Cents:12000000,startMonth:'2026-01',endMonth:'2026-01',months:1,revenueSourceSection:'2.1',
   expected:/2026-01: R\$ 120.000,00 · RBT12 proporcionalizada: receita do próprio PA × 12 \(quadro 2.1\)/},
  {method:'STARTUP_AVERAGE',sourceMonth:'2026-01',rbt12Cents:12000000,startMonth:'2025-09',endMonth:'2025-12',months:4,
   expected:/2026-01: R\$ 120.000,00 · RBT12 proporcionalizada: soma ÷ 4 × 12 \(quadro 2.2\)/},
 ];
 for(const {expected,...reference} of cases){
  const input=fixture(),calendar=buildMonthlyDre(input.result,2027);
  calendar.version='DRE_CALENDAR_V3';calendar.method='REPORT_MONTHS_ROLLING_RBT12';
  calendar.rbt12Schedule={version:'RBT12_MONTHLY_SECTION_22_V2',source:'SIMPLES_SECTION_22',sourceSection:'2.2',pa:'02/2027',complete:true,
   rows:[{...reference,status:'CONFIRMED',missingMonths:[],window:[]}]};
  calendar.months[0]={...calendar.months[0],sourceMonth:reference.sourceMonth,rbt12Cents:reference.rbt12Cents};
  const before=structuredClone(calendar),p=buildDrePresentation({...input,calendar});
  for(const html of [renderCompleteMonthlyDre({presentation:p,calendar,year:2027,month:0}),
                    renderDrePrintDocument({presentation:p,calendar,year:2027,period:'monthly'})]){
   assert.match(html,expected);
   if(reference.method==='STARTUP_FIRST_BAND'){
    assert.doesNotMatch(html,/2027-01: R\$ 0,00/);
    assert.doesNotMatch(html,/receitas de null|receitas de  a /);
   }
  }
  assert.deepEqual(calendar,before);
 }
});

test('mês Simples disponível continua consultável quando outra competência impede o total anual',()=>{
 const {draft}=fixture(),reports=[1,2].map(month=>({month,sourceMonth:`2025-0${month}`,salesLines:1,purchaseLines:1,
  fields:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:1_000_000,serviceRevenueCents:0,purchasesOptantCents:100_000,purchasesNonOptantCents:0},
  difal:{version:'DIFAL_ESTIMATE_V2',ratePercent:10,issuerUf:'MG',amountCents:10000,baseCents:100000,eligibleLines:1,pendingLines:0},
  anticipation:{version:'ICMS_ANTICIPATION_V1',ratePercent:7.32,issuerUf:'MG',amountCents:7320,baseCents:100000,eligibleLines:1,pendingLines:0}}));
 const schedule={version:'RBT12_MONTHLY_SECTION_22_V1',source:'SIMPLES_SECTION_22',sourceSection:'2.2',pa:'02/2026',complete:true,
  rows:reports.map((row,index)=>({sourceMonth:row.sourceMonth,status:'CONFIRMED',rbt12Cents:index?490000001:18000000,startMonth:`2024-0${index+1}`,endMonth:index?'2025-01':'2024-12',missingMonths:[],window:[]}))};
 const out=calculateMonthlySimulation(draft,reports,reports.map(row=>baselineMonth(row)),'source',schedule),calendar=buildMonthlyDre(out.result,2027),source={monthlyReports:reports};
 const input={result:out.result,calendar,source},before=structuredClone(input),p=buildDrePresentation(input);
 const notes=dreDifalNotes(p);assert.match(notes[0],/2025-01, 2025-02: Incluído:/);
 const januaryNotes=dreDifalNotes(p,{sourceMonth:'2025-01'});assert(!januaryNotes[0].includes('Zerado automaticamente'));
 assert.match(dreDifalNotes(p,{sourceMonth:'2025-02'})[0],/Incluído:/);
 assert.match(dreDifalNotes(p,{sourceMonth:'2025-03'})[0],/Sem decisão registrada/);
 assert.notEqual(p.regimes[0].difalApplication,input.result.regimes[0].difalApplication);
 const captured=out.result.monthlyResults[0].result.regimes.find(row=>row.id==='pure');
 assert.equal(out.result.regimes[0].available,false);assert.equal(calendar.regimes[0].available,false);
 assert.equal(calendar.regimes[0].rows.find(row=>row.key==='netProfit').annual,null);
 assert.equal(calendar.regimes[0].rows.find(row=>row.key==='netProfit').months[0],captured.dre.netProfit);
 assert.deepEqual(p.regimes[0].monthlyAvailability,[true,...Array(11).fill(false)]);
 for(const key of ['revenue','netRevenue','icmsAnticipation','netProfit','totalTaxes']){
  const row=find(p,key);assert.equal(row.values.pure,null,key);assert.equal(row.calendarAnnualValues.pure,null,key);
  near(row.monthlyValues.pure[0],key==='totalTaxes'?captured.totalTaxes:captured.dre[key]);assert(row.monthlyValues.pure.slice(1).every(value=>value===null));
 }
 assert.equal(buildDreSummary(p,{id:'pure',mode:'month',month:0}).reconciled,true);
 assert.equal(buildDreSummary(p,{id:'pure',mode:'annual'}).result,null);
 assert.equal(buildDreSummary(p,{id:'pure',mode:'month',month:1}).result,null);
 assert.equal(buildDreEvolution(p,calendar,'pure',0).months[0].netProfit,captured.dre.netProfit);
 assert.match(buildDreEvolution(p,calendar,'pure',1).reason,/indisponível na competência selecionada/);
 const monthly=renderCompleteMonthlyDre({presentation:p,calendar,year:2027,regimeId:'pure',month:0});
 assert.match(monthly,/<option value="pure" selected>Simples Puro<\/option>/);
 const expanded=renderCompleteMonthlyDre({presentation:p,calendar,year:2027,regimeId:'pure',month:0,monthView:false});
 assert(expanded.includes('data-dre-row="icmsAnticipation"'));assert.match(expanded,/>-R\$ 73,20<|>R\$ -73,20<|>R\$\s*73,20</);
 assert.match(renderAnnualDre({presentation:p,calendar,year:2027,regimeId:'pure'}),/Simples Puro · total anual indisponível/);
 const csv=buildDreCsv({presentation:p,period:'monthly'}),row=csv.split('\r\n').find(line=>line.startsWith('"Simples Puro"')&&line.includes('"Resultado líquido"')).split(';');
 assert.equal(row[6],captured.dre.netProfit.toLocaleString('pt-BR',{useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:2}));assert.equal(row[7],'"Não disponível"');assert.equal(row[18],'"Não disponível"');
 const noCalendar=buildDrePresentation({result:out.result,source});assert.equal(find(noCalendar,'netProfit').monthlyValues.pure[0],captured.dre.netProfit);
 const invalidCalendar=buildDrePresentation({...input,calendar:{...calendar,version:'UNKNOWN'}});assert(find(invalidCalendar,'netProfit').monthlyValues.pure.every(value=>value===null));
 const missingRegime=structuredClone(out.result);missingRegime.monthlyResults[0].result.regimes=missingRegime.monthlyResults[0].result.regimes.filter(row=>row.id!=='pure');
 assert.equal(find(buildDrePresentation({result:missingRegime,calendar,source}),'netProfit').monthlyValues.pure[0],null);
 assert.deepEqual(input,before);
});

test('subtotais conciliam uma única vez CMV, pessoal, créditos, DIFAL e tributos sobre o lucro',()=>{
 const input=fixture(),p=buildDrePresentation(input);
 assert.equal(find(p,'grossMargin'),undefined);
 for(const r of input.result.regimes){const d=r.dre;
  near(find(p,'revenueDeductions').values[r.id],d.netRevenue-d.revenue);
  near(find(p,'cmvNetCredits').values[r.id],d.cmv+d.cbsUsed+d.ibsUsed);
  near(find(p,'operatingExpenses').values[r.id],d.personnel+d.administrative+d.rent+d.cards);
  near(find(p,'incomeTaxes').values[r.id],d.irpj+d.csll);
  near(find(p,'totalTaxes').values[r.id],r.totalTaxes);
  near(find(p,'cmvBurden').values[r.id],-d.cmv/d.revenue);
  near(find(p,'grossProfit').values[r.id],d.grossProfit);
  assert.equal(find(p,'netMargin').values[r.id],r.margin);
  assert.equal(find(p,'taxBurden').values[r.id],r.taxBurden);
 }
 const broken=structuredClone(input);broken.result.regimes[3].dre.personnel+=1;
 assert.equal(find(buildDrePresentation(broken),'operatingExpenses').values.actual,null);
});

test('composição usa grupos efetivos e base congelada de serviços, com ajustes assinados',()=>{
 const input=fixture(),p=buildDrePresentation(input);
 for(const r of input.result.regimes){
  near(['salesOptantCents','salesNonOptantCents','salesCpfCents'].reduce((sum,key)=>sum+find(p,key).values[r.id],0),r.dre.sales);
  assert.equal(find(p,'serviceReport').values[r.id],24000);assert.equal(find(p,'serviceAdjustment').values[r.id],12000);
 }
 input.draft.values.serviceRevenue=1000;input.result=calculateSimulation(input.draft);
 assert.equal(find(buildDrePresentation(input),'serviceAdjustment').values.actual,-12000);
 input.monthlyGroups.salesCpfCents+=1;
 assert.equal(find(buildDrePresentation(input),'salesCpfCents').values.actual,null);
 delete input.source.revenueSplit;
 assert.equal(find(buildDrePresentation(input),'serviceReport').values.actual,null);
});

test('créditos por regime só aparecem nos regimes aplicáveis e nunca aumentam o lucro novamente',()=>{
 const input=fixture(),p=buildDrePresentation(input);
 assert.equal(find(p,'cbs.due').values.pure,null);assert.match(find(p,'cbs.due').reasonByRegime.pure,/DAS/);
 assert.equal(find(p,'icms.used').values.hybrid,null);
 for(const id of ['hybrid','presumed','actual'])for(const tax of ['cbs','ibs']){
  const key=id==='hybrid'?(tax==='cbs'?'hybridCbs':'hybridIbs'):tax;
  near(find(p,tax+'.due').values[id],input.result.credits[key].due);
  near(find(p,tax+'Used').values[id],input.result.credits[key].used);
 }
 near(find(p,'icms.used').values.actual,input.result.regimes[3].dre.icmsUsed);
 const outside={...input.engineInput,icmsOutside:true,salesRevenue:1000,regularPurchases:5000};
 outside.credits={...outside.credits,regular:{...outside.credits.regular,base:5000}};
 const result=calculateTax(outside),q=buildDrePresentation({result,engineInput:outside});
 assert.equal(result.regimes[0].dre.icmsNet,0);
 assert(find(q,'icms.used').values.pure>0,'ICMS líquido zero não significa ausência de crédito.');
 assert(find(q,'icms.balance').values.pure>0);
 assert.equal(find(q,'icms.used').informative,true);
 const broken=structuredClone(input);broken.result.credits.cbs.used+=1;
 assert.equal(find(buildDrePresentation(broken),'cbs.due').values.actual,null);
});

test('IRPJ normal/adicional usa somente captura trimestral única, válida e conciliada',()=>{
 const input=fixture(),engine={...input.engineInput,salesRevenue:120000,serviceRevenue:60000,rbt12:2160000};
 const result=calculateTax(engine),p=buildDrePresentation({result,engineInput:engine});
 for(const id of ['presumed','actual']){
  near(find(p,'irpjBasic').values[id]+find(p,'irpjAdditional').values[id],result.regimes.find(r=>r.id===id).dre.irpj);
  assert(find(p,'irpjAdditional').values[id]<0);
 }
 assert.equal(find(p,'irpjBasic').values.pure,null);
 for(const mutate of [
  r=>{delete r.incomeTaxAssessment;},
  r=>{r.incomeTaxAssessment.regimes.actual.periods.push(structuredClone(r.incomeTaxAssessment.regimes.actual.periods[0]));},
  r=>{r.incomeTaxAssessment.regimes.actual.periods[0].exactBases.irpjBase.denominator='0';},
  r=>{r.incomeTaxAssessment.regimes.actual.provision.irpjNormalCents+=1;},
 ]){const broken=structuredClone(result);mutate(broken);const q=buildDrePresentation({result:broken});assert.equal(find(q,'irpjBasic').values.actual,null);assert.equal(find(q,'irpj').values.actual,broken.regimes[3].dre.irpj);}
});

test('captura V1 conserva parcelas e limites mensais históricos sem receber provisões V2',()=>{
 const legacy=JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/irpj-monthly-v1.json.gz',import.meta.url))).toString('utf8'));
 const input=legacy.snapshots['[[87500],[1],[],null]'];
 const before=structuredClone(input);freeze(input);
 const p=buildDrePresentation(input);
 assert.equal(p.irpjReconciliation.version,'IRPJ_RECONCILIATION_V1');assert.equal(p.irpjReconciliation.rows.length,7);
 for(const id of ['presumed','actual']){
  const saved=input.result.regimes.find(regime=>regime.id===id),entry=(result,suffix)=>result.memory.find(row=>row.id===`${id}.${suffix}`).value;
  near(find(p,'irpj').values[id],saved.dre.irpj);
  near(find(p,'irpjBasic').values[id],-entry(input.result,'irBasic'));
  near(find(p,'irpjAdditional').values[id],-entry(input.result,'irAdditional'));
  for(const month of input.result.monthlyResults){
   near(find(p,'irpjBasic').monthlyValues[id][month.month-1],-entry(month.result,'irBasic'));
   near(find(p,'irpjAdditional').monthlyValues[id][month.month-1],-entry(month.result,'irAdditional'));
   assert.equal(find(p,'irpjAdditionalLimit').monthlyValues[id][month.month-1],20000);
  }
 }
 assert.deepEqual(input,before);
 const broken=structuredClone(input);broken.result.memory.find(row=>row.id==='actual.irBasic').value+=.01;
 const invalid=buildDrePresentation(broken);
 assert.equal(find(invalid,'irpjBasic').values.actual,null);
 assert.equal(find(invalid,'irpj').values.actual,broken.result.regimes.find(regime=>regime.id==='actual').dre.irpj);
});

test('legado sem DIFAL ou detalhes conserva totais e usa indisponível, sem zeros fabricados',()=>{
 const {result}=legacyWithoutOutgoingDreFixture();delete result.memory;delete result.credits;
 const p=buildDrePresentation({result});assert.equal(find(p,'difal'),undefined);
 for(const key of ['serviceReport','serviceAdjustment','salesCpfCents','irpjBasic','cbs.due'])assert.equal(find(p,key).values.actual,null,key);
 assert.equal(find(p,'revenue').values.actual,result.regimes[3].dre.revenue);
 assert.notEqual(find(p,'revenueDeductions').values.actual,null);
});

test('receita zero, regime indisponível e campos ausentes não produzem percentuais ou detalhes indevidos',()=>{
 const input=fixture();input.draft.values.salesRevenue=0;input.draft.values.serviceRevenue=0;
 const zero=buildDrePresentation({result:calculateSimulation(input.draft)});
 for(const row of zero.indicators.filter(row=>row.unit==='percent'))assert.equal(row.values.actual,null);
 assert.equal(find(zero,'netProfit').percentValues.actual,null);assert(find(zero,'netProfit').values.actual<0);
 const unavailable=structuredClone(input.result);unavailable.regimes[0].available=false;
 const p=buildDrePresentation({...input,result:unavailable});for(const row of allRows(p))assert.equal(row.values.pure,null,row.key);
 delete unavailable.regimes[3].dre.cards;
 const broken=buildDrePresentation({result:unavailable});assert.equal(find(broken,'cards').values.actual,null);assert.equal(find(broken,'operatingExpenses').values.actual,null);
});

test('calendário salvo mantém meses e anuais distintos, subtotais derivados só usam linhas congeladas',()=>{
 const input=fixture(),calendar=buildMonthlyDre(input.result,2027);
 const saved=calendar.regimes.find(r=>r.id==='actual'),by=key=>saved.rows.find(row=>row.key===key);
 // Synthetic saved schedule intentionally differs from the annual comparison.
 for(const key of ['services','revenue','netRevenue','grossProfit','ebitda','preTax','netProfit']){
  by(key).months[0]+=100;by(key).annual+=100;
 }
 const before=structuredClone(calendar),p=buildDrePresentation({...input,calendar});
 assert.equal(find(p,'services').values.actual,input.result.regimes[3].dre.services);
 assert.equal(find(p,'services').monthlyValues.actual[0],by('services').months[0]);
 assert.equal(find(p,'services').calendarAnnualValues.actual,by('services').annual);
 near(find(p,'operatingExpenses').monthlyValues.actual[0],by('preTax').months[0]-by('grossProfit').months[0]);
 assert.equal(find(p,'serviceReport').monthlyValues.actual[0],null);assert.equal(find(p,'serviceReport').calendarAnnualValues.actual,null);
 assert.equal(find(p,'serviceReport').values.actual,24000);
 near(find(p,'cards').monthlyPercentValues.actual[0],by('cards').months[0]/by('revenue').months[0]);
 near(find(p,'netMargin').monthlyValues.actual[0],by('netProfit').months[0]/by('revenue').months[0]);
 assert.deepEqual(calendar,before);
});

test('calendário incompleto, duplicado ou desconhecido não é reconstruído por média silenciosamente',()=>{
 const input=fixture();
 for(const mutate of [
  c=>{c.version='UNKNOWN';},
  c=>{c.regimes[3].rows=c.regimes[3].rows.filter(row=>row.key!=='sales');},
  c=>{c.regimes[3].rows.push(structuredClone(c.regimes[3].rows.find(row=>row.key==='sales')));},
  c=>{c.regimes[3].rows.find(row=>row.key==='sales').months[0]=null;},
 ]){
  const calendar=buildMonthlyDre(input.result,2027);mutate(calendar);
  const p=buildDrePresentation({...input,calendar});assert.equal(find(p,'sales').monthlyValues.actual[0],null);
  assert.equal(find(p,'sales').values.actual,input.result.regimes[3].dre.sales);
 }
});

test('avaliação vertical preserva sinais e percentuais já fracionários sem dividir novamente por 12',()=>{
 const input=fixture(),p=buildDrePresentation(input);
 assert(find(p,'cards').percentValues.actual<0);
 near(find(p,'cards').percentValues.actual,find(p,'cards').monthlyPercentValues.actual[0]);
 near(find(p,'netMargin').values.actual,find(p,'netProfit').values.actual/find(p,'revenue').values.actual);
 near(find(p,'netMargin').monthlyValues.actual[0],find(p,'netProfit').monthlyValues.actual[0]/find(p,'revenue').monthlyValues.actual[0]);
 assert.equal(find(p,'netMargin').percentValues.actual,find(p,'netMargin').values.actual);
});

test('DRE única inclui cada linha uma vez, composição junto ao total e indicadores após o resultado',()=>{
 const input=fixture(),p=buildDrePresentation({...input,calendar:buildMonthlyDre(input.result,2027)}),before=structuredClone(p);
 freeze(p);const rows=unifiedDreRows(p),keys=rows.map(row=>row.key);
 assert.equal(rows.length,allRows(p).length);assert.equal(new Set(keys).size,rows.length);
 assert.deepEqual(rows.filter(row=>row.kind!=='detail'&&row.kind!=='indicator').map(row=>row.key),[...p.sections.flatMap(section=>section.rows.map(row=>row.key)),...p.revenueReconciliation.rows.map(row=>row.key)]);
 for(const group of p.details){const parent=keys.indexOf(group.parentKey);assert(parent>=0);assert.deepEqual(keys.slice(parent+1,parent+1+group.rows.length),group.rows.map(row=>row.key));}
 const closing=[...p.indicators,...p.revenueReconciliation.rows,...p.icmsReconciliation.rows,...p.irpjReconciliation.rows];
 assert.deepEqual(rows.slice(-closing.length),closing);
 assert.equal(keys[keys.length-closing.length-1],'netProfit');
 for(const row of rows){
  const captured=find(p,row.key);
  if(['irpj','irpjBasic','irpjAdditional'].includes(row.key)){
   for(const key of ['values','monthlyValues','calendarAnnualValues','percentValues','monthlyPercentValues','reasonByRegime'])
    assert.equal(row[key],captured[key],'O rótulo do IRPJ preserva os valores e motivos capturados.');
  }else assert.equal(row,captured,'A ordenação não copia nem transforma os valores anuais ou mensais.');
 }
 assert.deepEqual(p,before);
});

test('DRE única mantém legado, detalhes indisponíveis e extensões sem repetir chaves',()=>{
 const p=buildDrePresentation({result:legacyWithoutOutgoingDreFixture().result});
 p.details.push(p.details[0]);
 const extension={...p.details[0].rows[0],key:'extraDetail',parentKey:'missingParent'};
 p.details.push({key:'extension',label:'Extensão',parentKey:'missingParent',rows:[extension]});
 const rows=unifiedDreRows(p),keys=rows.map(row=>row.key);
 assert.equal(keys.includes('difal'),false);assert.equal(keys.filter(key=>key==='salesCpfCents').length,1);
 assert.equal(rows.find(row=>row.key==='serviceReport').values.actual,null);
 assert.equal(rows.find(row=>row.key==='extraDetail'),extension);
 assert.equal(new Set(keys).size,keys.length);
 const closing=[...p.indicators,...p.revenueReconciliation.rows,...p.icmsReconciliation.rows,...p.irpjReconciliation.rows];
 assert.deepEqual(rows.slice(-closing.length),closing);
});


test('resumo visual usa exatamente o quadro selecionado e não altera a apresentação',()=>{
 const input=fixture(),calendar=buildMonthlyDre(input.result,2027),p=buildDrePresentation({...input,calendar});
 const before=structuredClone(p);freeze(p);
 for(const id of ['pure','hybrid','presumed','actual'])for(const mode of ['annual','calendarAnnual','month']){
  const column={id,mode,month:0},summary=buildDreSummary(p,column),row=find(p,'netProfit');
  assert.equal(summary.result,mode==='month'?row.monthlyValues[id][0]:mode==='calendarAnnual'?row.calendarAnnualValues[id]:row.values[id]);
  assert.equal(summary.reconciled,true);near(summary.revenue-summary.deductions,summary.result);
  assert.equal(summary.movements.length,7);
 }
 assert.deepEqual(p,before);
});

test('resumo visual distingue total anual salvo, prejuízo, zero e indisponibilidade',()=>{
 const input=fixture(),calendar=buildMonthlyDre(input.result,2027);
 const saved=calendar.regimes[3];for(const key of ['services','revenue','netRevenue','grossProfit','ebitda','preTax','netProfit'])saved.rows.find(row=>row.key===key).annual+=50;
 const p=buildDrePresentation({...input,calendar}),annual=buildDreSummary(p,{id:'actual',mode:'annual'}),captured=buildDreSummary(p,{id:'actual',mode:'calendarAnnual'});
 assert.equal(captured.revenue,annual.revenue+50);assert.equal(captured.result,annual.result+50);assert(captured.reconciled);
 input.draft.values.salesRevenue=0;input.draft.values.serviceRevenue=0;
 const loss=buildDreSummary(buildDrePresentation({result:calculateSimulation(input.draft)}),{id:'actual',mode:'annual'});
 assert.equal(loss.revenue,0);assert(loss.result<0);assert.equal(loss.margin,null);assert(loss.reconciled);
 input.result.regimes[0].available=false;
 const absent=buildDreSummary(buildDrePresentation(input),{id:'pure',mode:'annual'});
 assert.equal(absent.revenue,null);assert.equal(absent.result,null);assert.equal(absent.deductions,null);assert.equal(absent.reconciled,false);
});

test('composição divergente ou incompleta preserva o resultado e impede gráfico enganoso',()=>{
 const p=buildDrePresentation(fixture());find(p,'netProfit').values.actual+=1;
 const broken=buildDreSummary(p,{id:'actual',mode:'annual'});
 assert.equal(broken.complete,true);assert.equal(broken.reconciled,false);assert.equal(broken.deductions,null);
 assert.equal(broken.result,find(p,'netProfit').values.actual);
 find(p,'operatingExpenses').values.actual=null;
 assert.equal(buildDreSummary(p,{id:'actual',mode:'annual'}).complete,false);
 find(p,'revenue').monthlyValues.actual[1]=null;
 assert.equal(buildDreSummary(p,{id:'actual',mode:'month',month:1}).revenue,null);
});

function evolutionFixture(){
 const values={revenue:[100,150,0],netProfit:[-20,10,-5],netMargin:[-.2,10/150,null],difal:[-10,-15,0]};
 const presentation={method:'REPORT_MONTHS_V1',regimes:[{id:'actual',available:true}],sections:[{rows:Object.entries(values).map(([key,months])=>({key,monthlyValues:{actual:[...months,...Array(9).fill(null)]}}))}]};
 const calendar={version:'DRE_CALENDAR_V3',months:Array.from({length:12},(_,i)=>({label:String(i+1),sourceMonth:i<3?`2025-0${i+1}`:null}))};
 return {presentation,calendar};
}
test('evolução lê meses congelados, calcula pontos percentuais e mantém DIFAL como dedução sem alterar células',()=>{
 const {presentation,calendar}=evolutionFixture(),before=structuredClone({presentation,calendar});freeze(presentation);freeze(calendar);
 const data=buildDreEvolution(presentation,calendar,'actual',1),metric=key=>data.metrics.find(row=>row.key===key);
 assert.equal(data.importedCount,3);assert.equal(data.reason,'');assert.equal(data.months[3].revenue,null);
 assert.equal(metric('revenue').change,50);assert.equal(metric('revenue').ratio,.5);
 assert.equal(metric('netProfit').change,30);assert.equal(metric('netProfit').ratio,null,'Prejuízo anterior não é denominador de crescimento percentual.');
 near(metric('netMargin').change,10/150+.2);assert.equal(metric('netMargin').ratio,null);
 assert.equal(metric('difal').value,15);assert.equal(metric('difal').previous,10);assert.equal(metric('difal').change,5);
 assert.equal(data.months[1].difal,-15);assert.deepEqual({presentation,calendar},before);
});
test('evolução não compara projeção pela média, meses ausentes, janeiro ou origens não consecutivas',()=>{
 const {presentation,calendar}=evolutionFixture();
 assert.match(buildDreEvolution(presentation,calendar,'actual',0).reason,/fora deste calendário/);
 const missing=buildDreEvolution(presentation,calendar,'actual',3);assert.match(missing.reason,/Sem dados importados/);assert(missing.metrics.every(row=>row.change===null));
 calendar.months[0].sourceMonth=null;
 assert.match(buildDreEvolution(presentation,calendar,'actual',1).reason,/imediatamente anterior/);
 calendar.months[0].sourceMonth='2024-01';assert.match(buildDreEvolution(presentation,calendar,'actual',1).reason,/não são consecutivas/);
 delete presentation.method;assert.equal(buildDreEvolution(presentation,calendar,'actual',1).available,false);
 presentation.method='REPORT_MONTHS_V1';calendar.version='DRE_CALENDAR_V2';assert.equal(buildDreEvolution(presentation,calendar,'actual',1).available,false);
});
test('evolução distingue receita zero e DIFAL zero de ausentes e respeita regime indisponível',()=>{
 const {presentation,calendar}=evolutionFixture();
 const data=buildDreEvolution(presentation,calendar,'actual',2),metric=key=>data.metrics.find(row=>row.key===key);
 assert.equal(metric('revenue').value,0);assert.equal(metric('revenue').change,-150);assert.equal(metric('revenue').ratio,-1);
 assert.equal(metric('difal').value,0);assert.equal(metric('difal').change,-15);assert.equal(metric('netMargin').change,null);
 presentation.sections[0].rows= presentation.sections[0].rows.filter(row=>row.key!=='difal');
 assert(!buildDreEvolution(presentation,calendar,'actual',2).metrics.some(row=>row.key==='difal'));
 presentation.regimes[0].available=false;
 const unavailable=buildDreEvolution(presentation,calendar,'actual',1);assert.match(unavailable.reason,/indisponível/);assert(unavailable.metrics.every(row=>row.change===null&&row.value===null));
});

function revenueReturnsFixture(adjustment=0){
 const {draft}=fixture();
 const reports=[[100000,20000,15000],[80000,20000,25000]].map(([gross,services,returns],index)=>({
  sourceMonth:`2025-0${index+1}`,month:index+1,operationVersion:'NATURE_OPERATIONS_2026_10_V1',
  operationAudit:{grossSalesCents:gross,serviceSalesCents:services,salesReturnsCents:returns},
  fields:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:gross-returns,serviceRevenueCents:services,purchasesOptantCents:0,purchasesNonOptantCents:30000}
 }));
 const source={monthlyReports:reports,fields:Object.fromEntries(Object.keys(reports[0].fields).map(key=>[key,reports.reduce((sum,row)=>sum+row.fields[key],0)])),
  operationAudit:{grossSalesCents:180000,serviceSalesCents:40000,salesReturnsCents:40000},sales:{jobId:'saved-sales',selectedTotalCents:180000},purchases:{jobId:'saved-purchases'}};
 const inputs=reports.map(row=>baselineMonth(row));inputs[0].groups.salesCpfCents+=adjustment;
 const calculation=calculateMonthlySimulation(draft,reports,inputs,'saved-sales');
 return {result:calculation.result,source,calendar:buildMonthlyDre(calculation.result,2027),draft};
}

test('fechamento expõe bruto menos devoluções uma vez, com competências distintas e tributos preservados',()=>{
 const input=revenueReturnsFixture(),before=structuredClone(input);freeze(input);
 const p=buildDrePresentation(input),keys=['revenueSourceGross','revenueSalesReturns','revenueAfterReturns','revenueManualAdjustment','revenueUsed'];
 assert.deepEqual(p.revenueReconciliation.rows.map(row=>row.key),keys);
 for(const regime of input.result.regimes){
  assert.deepEqual(keys.map(key=>find(p,key).values[regime.id]),[2200,-400,1800,0,1800]);
  assert.deepEqual(keys.map(key=>find(p,key).monthlyValues[regime.id][0]),[1200,-150,1050,0,1050]);
  assert.deepEqual(keys.map(key=>find(p,key).monthlyValues[regime.id][1]),[1000,-250,750,0,750]);
  assert.deepEqual(keys.map(key=>find(p,key).calendarAnnualValues[regime.id]),[2200,-400,1800,0,1800]);
  for(const key of keys)assert(find(p,key).monthlyValues[regime.id].slice(2).every(value=>value===null),'Mês fora do período continua sem dados.');
  assert.equal(find(p,'revenue').values[regime.id],1800);
  near(find(p,'netMargin').values[regime.id],regime.dre.netProfit/1800);
  near(find(p,'taxBurden').values[regime.id],regime.totalTaxes/1800);
  assert.equal(buildDreSummary(p,{id:regime.id,mode:'annual'}).reconciled,true);
 }
 assert.equal(find(p,'revenue').label,'Receita total utilizada');assert.equal(find(p,'netRevenue').label,'Receita após deduções tributárias');
 assert.match(p.percentBasis,/Receita utilizada/);assert.deepEqual(input,before);
});

test('ajuste de receita fica separado da fonte em cada mês, com a devolução já abatida',()=>{
 for(const adjustment of [100,-100]){
  const input=revenueReturnsFixture(adjustment),before=structuredClone(input);freeze(input);
  const p=buildDrePresentation(input);
  for(const regime of input.result.regimes){
   assert.equal(find(p,'revenueSourceGross').values[regime.id],2200);
   assert.equal(find(p,'revenueSalesReturns').values[regime.id],-400);
   assert.equal(find(p,'revenueAfterReturns').values[regime.id],1800);
   assert.equal(find(p,'revenueManualAdjustment').values[regime.id],adjustment);
   assert.equal(find(p,'revenueManualAdjustment').monthlyValues[regime.id][0],adjustment);
   assert.equal(find(p,'revenueManualAdjustment').monthlyValues[regime.id][1],0);
   assert.equal(find(p,'revenueUsed').values[regime.id],1800+adjustment);
   assert.equal(find(p,'revenueUsed').monthlyValues[regime.id][0],1050+adjustment);
   assert.equal(find(p,'revenueUsed').monthlyValues[regime.id][1],750);
  }
  assert.deepEqual(input,before);
 }
});

test('fechamento fica aberto ao final de cada DRE e antes das referências no relatório',()=>{
 const input=revenueReturnsFixture(100),p=buildDrePresentation(input),keys=p.revenueReconciliation.rows.map(row=>row.key);
 for(const html of [renderAnnualDre({presentation:p,calendar:input.calendar,year:2027}),
  renderCompleteMonthlyDre({presentation:p,calendar:input.calendar,year:2027,regimeId:'pure',month:1}),
  renderDrePrintDocument({presentation:p,calendar:input.calendar,year:2027,period:'annual'})]){
  assert.equal((html.match(/data-revenue-reconciliation="dre"/g)||[]).length,1);
  const closing=html.slice(html.indexOf('data-revenue-reconciliation="dre"'));
  assert(!closing.includes('<details'));assert.match(closing,/<h3>Fechamento da receita<\/h3>/);
  assert(html.indexOf('data-revenue-reconciliation="dre"')>html.indexOf('data-dre-row="totalTaxes"'));
  for(const key of keys)assert.equal((html.match(new RegExp(`data-dre-row="${key}"`,'g'))||[]).length,1);
  assert.match(closing,/já estão abatidas/);assert.match(closing,/não altera nem deduz novamente/);
  assert.doesNotMatch(html,/Percentuais sobre a receita bruta/);
 }
 const monthlyPrint=renderDrePrintDocument({presentation:p,calendar:input.calendar,year:2027,period:'monthly',regimeId:'pure'});
 assert.equal((monthlyPrint.match(/data-revenue-reconciliation="dre"/g)||[]).length,4);
 for(const key of keys)assert.equal((monthlyPrint.match(new RegExp(`data-dre-row="${key}"`,'g'))||[]).length,4);
 assert(monthlyPrint.lastIndexOf('data-revenue-reconciliation="dre"')<monthlyPrint.indexOf('data-report-part="references"'));
 const annual=buildDreCsv({presentation:p}),lines=annual.trim().split('\r\n');
 const closing=lines.filter(line=>line.startsWith('"Conferência da receita"'));
 assert.equal(closing.length,5);assert(lines.indexOf(closing[4])<lines.findIndex(line=>line.startsWith('"Premissas e referências do cálculo"')));
 assert.match(closing[0],/;2200,00;2200,00;2200,00;2200,00;/);
 assert.match(closing[1],/;-400,00;-400,00;-400,00;-400,00;/);
 assert.match(closing[2],/;1800,00;1800,00;1800,00;1800,00;/);
 assert.match(closing[3],/;100,00;100,00;100,00;100,00;/);
 assert.match(closing[4],/;1900,00;1900,00;1900,00;1900,00;/);
 const monthly=buildDreCsv({presentation:p,period:'monthly'}).split('\r\n').filter(line=>line.startsWith('"Simples Puro";"Conferência da receita"'));
 assert.equal(monthly.length,5);assert.match(monthly[1],/;-150,00;-250,00;"Não disponível"/);assert.match(monthly[4],/;1150,00;750,00;"Não disponível"/);
});

test('ICMS fora do DAS nas competências usa a escolha capturada e mostra créditos conciliados no anual',()=>{
 const source=revenueReturnsFixture(),draft={...source.draft,icmsOutside:true};
 const computed=calculateMonthlySimulation(draft,source.source.monthlyReports,source.source.monthlyReports.map(row=>baselineMonth(row)),'saved-sales');
 const input={...source,...computed,calendar:buildMonthlyDre(computed.result,2027)},before=structuredClone(input);
 const p=buildDrePresentation(input);
 for(const id of ['pure','hybrid']){
  near(find(p,'icms.debit').values[id],computed.result.credits.icms.debit);
  near(find(p,'icms.used').values[id],computed.result.credits.icms.used);
  near(find(p,'icms.debit').monthlyValues[id][0],computed.result.monthlyResults[0].result.credits.icms.debit);
 }
 assert.deepEqual(input,before);
 const inconsistent=structuredClone(input);inconsistent.result.monthlyResults[1].engineInput.icmsOutside=false;
 const checked=buildDrePresentation(inconsistent);
 assert.equal(find(checked,'icms.debit').values.pure,null);
 assert.equal(find(checked,'icms.debit').monthlyValues.pure[1],null);
 assert.notEqual(find(checked,'icms.debit').monthlyValues.pure[0],null);
});

test('legado ou fonte divergente não inventa bruto, devolução zero ou ajuste; receita salva continua intacta',()=>{
 for(const change of [input=>delete input.source,input=>delete input.source.monthlyReports[0].operationAudit,
  input=>input.source.monthlyReports[0].operationAudit.salesReturnsCents++,input=>input.source.monthlyReports.pop()]){
  const input=revenueReturnsFixture();change(input);const before=structuredClone(input);freeze(input);
  const p=buildDrePresentation(input);
  for(const key of ['revenueSourceGross','revenueSalesReturns','revenueAfterReturns','revenueManualAdjustment']){
   assert.equal(find(p,key).values.pure,null);assert(find(p,key).reasonByRegime.pure);
  }
  assert.equal(find(p,'revenueUsed').values.pure,1800);assert.equal(find(p,'revenueUsed').monthlyValues.pure[0],1050);
  assert.deepEqual(input,before);
 }
 const legacy=fixture(),before=structuredClone(legacy),p=buildDrePresentation(legacy);
 assert.equal(find(p,'revenueSourceGross').values.pure,null);assert.match(find(p,'revenueSourceGross').reasonByRegime.pure,/projeção histórica/);
 assert.equal(find(p,'revenueUsed').values.pure,legacy.result.regimes[0].dre.revenue);assert.deepEqual(legacy,before);
 const html=renderAnnualDre({presentation:p,year:2027});assert.match(html,/Valor preservado nesta DRE/);assert(!html.includes('Vendas + serviços após devoluções e ajustes'));
});

test('calendário divergente preserva a célula salva sem atribuir a diferença a ajuste manual',()=>{
 const input=revenueReturnsFixture(),saved=input.calendar.regimes[0].rows.find(row=>row.key==='revenue');
 saved.months[0]=1075;saved.annual=1825;
 const before=structuredClone(input);freeze(input);const p=buildDrePresentation(input);
 assert.equal(find(p,'revenueUsed').values.pure,1800);
 assert.equal(find(p,'revenueUsed').calendarAnnualValues.pure,1825);
 assert.equal(find(p,'revenueUsed').monthlyValues.pure[0],1075);
 assert.equal(find(p,'revenueManualAdjustment').calendarAnnualValues.pure,null);
 assert.equal(find(p,'revenueManualAdjustment').monthlyValues.pure[0],null);
 assert.match(find(p,'revenueManualAdjustment').monthlyReasonByRegime.pure[0],/não concilia/);
 assert.equal(find(p,'revenueManualAdjustment').monthlyValues.pure[1],0);assert.deepEqual(input,before);
});

test('fechamento móvel usa o regime e a competência selecionados, conservando a tabela de impressão',()=>{
 const input=revenueReturnsFixture(100),p=buildDrePresentation(input);
 const annual=renderAnnualDre({presentation:p,calendar:input.calendar,year:2027,regimeId:'actual'});
 const month=renderCompleteMonthlyDre({presentation:p,calendar:input.calendar,year:2027,regimeId:'hybrid',month:1});
 assert.match(annual,/Lucro Real · Total anual \/ 2027/);
 const value=(html,key)=>html.split(`data-revenue-mobile-row="${key}"`)[1].split('</dd>')[0];
 assert.match(value(annual,'revenueSourceGross'),/data-revenue-mobile-value>R\$ 2.200,00/);
 assert.match(value(annual,'revenueManualAdjustment'),/data-revenue-mobile-value>R\$ 100,00/);
 assert.match(value(annual,'revenueUsed'),/data-revenue-mobile-value>R\$ 1.900,00/);
 assert.match(month,/Simples Híbrido · Fevereiro \/ 2027/);
 assert.match(value(month,'revenueSourceGross'),/data-revenue-mobile-value>R\$ 1.000,00/);
 assert.match(value(month,'revenueSalesReturns'),/data-revenue-mobile-value>-R\$ 250,00/);
 assert.match(value(month,'revenueUsed'),/data-revenue-mobile-value>R\$ 750,00/);
 assert.match(value(month,'revenueUsed'),/data-revenue-mobile-annual>Total anual: R\$ 1.900,00/);
 const print=renderDrePrintDocument({presentation:p,calendar:input.calendar,year:2027,period:'monthly',regimeId:'hybrid'});
 assert(!print.includes('data-revenue-mobile'));assert(print.includes('data-dre-row="revenueSourceGross"'));assert(print.includes('R$ 2.200,00'));
});

test('memória completa mantém itens anuais e normaliza rótulos legados sem confirmar valores de regime pendente',()=>{
 const input=fixture(),pending=input.result.regimes.find(regime=>regime.id==='pure');
 pending.available=false;pending.status='Uma competência exige conferência da RBT12.';
 const saved=id=>input.result.memory.find(item=>item.id===id);
 Object.assign(saved('simples.pureDas'),{value:98765.43,unit:'currency'});
 Object.assign(saved('dre.pure.revenue'),{label:'Receita bruta total',value:123456.78,unit:'currency'});
 Object.assign(saved('dre.actual.revenue'),{label:'Receita bruta total'});
 Object.assign(saved('dre.actual.netRevenue'),{label:'Receita líquida'});
 Object.assign(saved('summary.pure.margin'),{value:0.42,unit:'percent'});
 const before=structuredClone(input);freeze(input);
 const presentation=buildDrePresentation(input),complete=dreReportMemory(presentation,{includeDre:true}),reported=dreReportMemory(presentation);
 assert.deepEqual(complete.map(item=>item.id),input.result.memory.filter(item=>!item.id.endsWith('.rent')).map(item=>item.id));
 for(const id of ['simples.pureDas','dre.pure.revenue','summary.pure.taxes','summary.pure.margin']){
  const item=complete.find(row=>row.id===id);assert.equal(item.unit,'text');assert.match(item.value,/Não disponível/);
 }
 assert.equal(complete.find(row=>row.id==='dre.pure.revenue').label,'Receita total utilizada');
 assert.equal(complete.find(row=>row.id==='dre.actual.revenue').label,'Receita total utilizada');
 assert.equal(complete.find(row=>row.id==='dre.actual.netRevenue').label,'Receita após deduções tributárias');
 assert.equal(complete.find(row=>row.id==='dre.actual.revenue').value,saved('dre.actual.revenue').value);
 assert.equal(complete.find(row=>row.id==='simples.sales.deduction').value,saved('simples.sales.deduction').value);
 assert(!reported.some(row=>/^(?:dre|summary)\./.test(row.id)));
 assert.equal(reported.find(row=>row.id==='simples.pureDas').unit,'text');
 assert.deepEqual(input,before);checkExpenseMemory(presentation.report.memory,input.result.memory);
});

test('apuração de ICMS aparece uma vez no fechamento, antes da memória do IRPJ, sem duplicar crédito',()=>{
 const dre=Object.fromEntries(dreRows(fixture().result).map(([key])=>[key,0]));
 Object.assign(dre,{sales:2700,revenue:2700,icmsNet:-264,netRevenue:2436,cmvRegular:-1400,cmv:-1400,grossProfit:1036,ebitda:1036,preTax:1036,netProfit:1036,icmsUsed:156,icmsBalance:0});
 const result={version:'histórico sintético',annualRevenue:2700,credits:{icms:{debit:420,potential:156,used:156,due:264,balance:0}},memory:[],
  regimes:[{id:'actual',name:'Lucro Real',available:true,dre,annualProfit:1036,totalTaxes:264,margin:1036/2700,taxBurden:264/2700}]};
 const input={result,calendar:buildMonthlyDre(result,2027)},before=structuredClone(input);freeze(input);
 const p=buildDrePresentation(input),keys=['icms.debit','icms.potential','icms.used','icms.due','icms.balance'];
 assert.equal(p.icmsReconciliation.label,'Apuração do crédito de ICMS');
 assert.deepEqual(p.icmsReconciliation.rows.map(row=>row.key),keys);
 assert(!p.details.some(group=>group.key==='icmsCredits'));
 assert.deepEqual(unifiedDreRows(p).slice(-5-p.irpjReconciliation.rows.length),[...p.icmsReconciliation.rows,...p.irpjReconciliation.rows]);
 assert.equal(find(p,'icmsNet').values.actual,-264);assert.equal(find(p,'netRevenue').values.actual,2436);
 assert.equal(find(p,'netProfit').values.actual,1036);assert.equal(find(p,'totalTaxes').values.actual,264);
 const summary=buildDreSummary(p,{id:'actual',mode:'annual'});assert.equal(summary.result,1036);assert.equal(summary.reconciled,true);
 assert.deepEqual(p.icmsReconciliation.rows.map(row=>row.values.actual),[420,156,156,264,0]);
 for(const row of p.icmsReconciliation.rows){assert.equal(row.informative,true);near(row.monthlyValues.actual[0],row.values.actual/12);}
 for(const html of [renderAnnualDre({presentation:p,year:2027}),renderCompleteMonthlyDre({presentation:p,calendar:input.calendar,year:2027,regimeId:'actual',month:0})]){
  const position=html.indexOf('data-icms-reconciliation="dre"');assert(position>html.indexOf('data-revenue-reconciliation="dre"'));assert(position>html.indexOf('data-dre-row="netProfit"'));
  assert.equal((html.match(/data-icms-reconciliation="dre"/g)||[]).length,1);
  assert(!html.slice(0,position).includes('data-dre-row="icms.potential"'));
  for(const key of keys)assert.equal((html.match(new RegExp(`data-dre-row="${key}"`,'g'))||[]).length,1);
  assert.match(html,/já está abatido na linha “− ICMS líquido fora do DAS”/);
 }
 for(const [period,count] of [['annual',1],['monthly',1],['complete',2]]){
  const html=renderDrePrintDocument({presentation:p,calendar:input.calendar,year:2027,period});
  assert.equal((html.match(/data-icms-reconciliation="dre"/g)||[]).length,count);
  for(const key of keys)assert.equal((html.match(new RegExp(`data-dre-row="${key}"`,'g'))||[]).length,count);
  assert(!html.includes('data-icms-mobile'));
 }
 assert.deepEqual(input,before);
});

test('quadro final de ICMS conserva ausência e divergência em vez de exibir crédito zero',()=>{
 const input=fixture();delete input.result.credits.icms;
 const before=structuredClone(input);freeze(input);
 const p=buildDrePresentation(input);
 for(const row of p.icmsReconciliation.rows){assert.equal(row.values.actual,null);assert.match(row.reasonByRegime.actual,/não está disponível ou não concilia/);}
 assert.equal(find(p,'icmsNet').values.actual,input.result.regimes.find(row=>row.id==='actual').dre.icmsNet);
 const html=renderAnnualDre({presentation:p,year:2027}),credit=html.slice(html.indexOf('data-icms-reconciliation="dre"'));
 assert.match(credit,/data-icms-unavailable/);assert(!credit.includes('R$ 0,00'));
 assert.deepEqual(input,before);
});

test('origem do crédito de ICMS exige compras e devoluções capturadas e conciliadas com o potencial',()=>{
 const input=fixture(),potential=input.result.credits.icms.potential;
 input.result.memory.push({id:'icms.purchaseCredit',section:'Apuração de ICMS',label:'Compras elegíveis',formula:'Memória capturada',value:potential*.75,unit:'currency'},
  {id:'icms.returnCredit',section:'Apuração de ICMS',label:'Devoluções de venda',formula:'Memória capturada',value:potential*.25,unit:'currency'});
 input.calendar=buildMonthlyDre(input.result,2027);
 const before=structuredClone(input),p=buildDrePresentation(input);
 assert.deepEqual(p.icmsReconciliation.rows.map(row=>row.key),['icms.debit','icms.potential','icms.purchaseCredit','icms.returnCredit','icms.used','icms.due','icms.balance']);
 near(find(p,'icms.purchaseCredit').values.actual+find(p,'icms.returnCredit').values.actual,potential);
 near(find(p,'icms.purchaseCredit').monthlyValues.actual[0],potential*.75/12);
 near(find(p,'icms.returnCredit').calendarAnnualValues.actual,potential*.25);
 assert.equal(find(p,'icms.purchaseCredit').values.pure,null);
 for(const change of [data=>data.result.memory.splice(data.result.memory.findIndex(row=>row.id==='icms.returnCredit'),1),
  data=>data.result.memory.find(row=>row.id==='icms.returnCredit').value++,
  data=>data.result.memory.push({...data.result.memory.find(row=>row.id==='icms.purchaseCredit')})]){
  const broken=structuredClone(input);change(broken);const checked=buildDrePresentation(broken);
  assert.equal(checked.icmsReconciliation.rows.length,5);assert.equal(find(checked,'icms.potential').values.actual,potential);
 }
 const zero=structuredClone(input);zero.result.memory.find(row=>row.id==='icms.purchaseCredit').value=potential;zero.result.memory.find(row=>row.id==='icms.returnCredit').value=0;
 assert.equal(find(buildDrePresentation(zero),'icms.returnCredit').values.actual,0);
 assert.deepEqual(input,before);
});
