import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAnalysisPeriod,selectAnalysisPeriod} from '../public/analysis-period.js';
import {baselineMonth,calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {defaultDifalPolicy} from '../public/simulator-engine.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {buildDrePresentation,dreReportCoverage,unifiedDreRows} from '../public/simulator-dre.js';
import {buildDreExecutiveSummary,buildDreEvolution} from '../public/simulator-dre-summary.js';
import {renderAnnualDre,renderCompleteMonthlyDre,renderDreCompleteDetails,renderDrePrintDocument} from '../public/simulator-dre-view.js';
import {buildDreCsv} from '../public/simulator-dre-export.js';
import {buildDifalApplicationView} from '../public/simulator-source-view.js';
import {renderProjectionCard} from '../public/simulator-projection-view.js';
import {selectAvailableRbt12Months} from '../public/simulator-period-selection.js';
import {section22} from './fixtures/section22.ts';
import {summarizeDifal} from '../src/difal.ts';

const near=(actual,expected)=>assert(Math.abs(actual-expected)<1e-7,`${actual} != ${expected}`);
const sum=values=>values.reduce((total,value)=>total+value,0);
const row=(presentation,key)=>unifiedDreRows(presentation).find(item=>item.key===key);
const tax=(presentation,key)=>presentation.taxStatement.rows.find(item=>item.key===key);
const freeze=value=>{if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;};

function commercial(reports){
  const grossCents=sum(reports.map(report=>report.operationAudit.grossSalesCents+report.operationAudit.serviceSalesCents));
  const returnsCents=sum(reports.map(report=>report.operationAudit.salesReturnsCents)),totalCents=grossCents-returnsCents;
  const revenueGroup=(key,share)=>({key,grossCents:grossCents*share,returnsCents:returnsCents*share,totalCents:totalCents*share,percent:totalCents>0?share*100:null});
  const purchasesCents=reports.length*400000;
  return {version:'COMMERCIAL_COMPOSITION_V1',unit:'CENTS',sourceMonths:reports.map(report=>report.sourceMonth),
    revenue:{grossCents,returnsCents,totalCents,percentDenominatorCents:totalCents,
      byCustomerType:[revenueGroup('B2B',.5),revenueGroup('B2C',.5),revenueGroup('UNIDENTIFIED',0)],
      byTaxStatus:[revenueGroup('OPTANTE',.5),revenueGroup('NAO_OPTANTE',0),revenueGroup('CPF',.5),revenueGroup('NAO_CONFIRMADO',0),revenueGroup('OUTROS',0)]},
    purchases:{totalCents:purchasesCents,percentDenominatorCents:purchasesCents,
      byTaxStatus:[['OPTANTE',.25],['NAO_OPTANTE',.625],['CPF',.125],['NAO_CONFIRMADO',0],['OUTROS',0]].map(([key,share])=>({key,totalCents:purchasesCents*share,percent:share*100}))}};
}
function fixture({rbt12=3300000,rent=100,adjustment=0,legacy=false,selectedMonths=null,interstateCpfMonths=null,policy=null,difalVersion=undefined}={}){
  const imported={startMonth:'2026-01',endMonth:'2026-12',months:12},originalPeriod=buildAnalysisPeriod(imported,imported),analysisPeriod=selectedMonths?selectAnalysisPeriod(originalPeriod,selectedMonths):originalPeriod;
  const reports=analysisPeriod.includedMonths.map(sourceMonth=>{
    const month=Number(sourceMonth.slice(5)),gross=1000000+month*10000,services=200000,returns=50000+month*100;
    const report={sourceMonth:`2026-${String(month).padStart(2,'0')}`,month,operationVersion:'NATURE_OPERATIONS_2026_10_V1',
      operationAudit:{grossSalesCents:gross,serviceSalesCents:services,salesReturnsCents:returns},
      fields:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:gross-returns,serviceRevenueCents:services,purchasesOptantCents:100000,purchasesNonOptantCents:300000},
      difal:{version:'DIFAL_ESTIMATE_V2',ratePercent:10,issuerUf:'MG',amountCents:month*1000,baseCents:month*10000,eligibleLines:1,pendingLines:0},
      anticipation:{version:'ICMS_ANTICIPATION_V4',ratePercent:7.32,issuerUf:'MG',amountCents:month*732,baseCents:month*10000,eligibleLines:1,pendingLines:0}};
    if(interstateCpfMonths){
      report.fields.salesNonOptantCents=gross/2;report.fields.salesCpfCents=gross/2-returns;
      report.difal=summarizeDifal([
        {document:'11222333000181',natureCode:'6102',recipientUf:'SP',totalCents:gross/2},
        {document:'12345678901',natureCode:'5102',recipientUf:'MG',totalCents:gross/4},
        {document:'11144477735',natureCode:'5102',recipientUf:interstateCpfMonths.includes(month)?'SP':'MG',totalCents:gross/4},
        {document:'12345678901',natureCode:'9000',recipientUf:'SP',totalCents:services},
      ],'MG',difalVersion);
    }
    return report;
  });
  for(const report of reports)report.commercialComposition=commercial([report]);
  const difalPolicy=policy||defaultDifalPolicy();if(!policy){difalPolicy.operations.pure.exit=false;difalPolicy.operations.hybrid.entry=false;}
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12,difalPolicy,values:{salesRevenue:0,serviceRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}};
  const inputs=reports.map(report=>baselineMonth(report,{salaries:300,benefits:50,rent,cardExpenses:15}));inputs[0].groups.salesCpfCents+=adjustment;
  const calculation=calculateMonthlySimulation(draft,reports,inputs,'synthetic-sales',null,legacy?null:analysisPeriod);
  const source={monthlyReports:reports,revenueSplit:{version:'SALES_SERVICES_V1'},
    fields:Object.fromEntries(Object.keys(reports[0].fields).map(key=>[key,sum(reports.map(report=>report.fields[key]))])),
    operationAudit:Object.fromEntries(['grossSalesCents','serviceSalesCents','salesReturnsCents'].map(key=>[key,sum(reports.map(report=>report.operationAudit[key]))])),
    commercialComposition:commercial(reports),...(legacy?{}:{analysisPeriod})};
  const calendar=buildMonthlyDre(calculation.result,2027,{source:'MANUAL',confirmed:true,rbt12Cents:rbt12*100},{startMonth:analysisPeriod.startMonth,endMonth:analysisPeriod.endMonth,months:reports.length});
  const presentation=buildDrePresentation({...calculation,source,calendar,reportMonths:reports.length});
  return {...calculation,source,calendar,presentation,year:2027};
}

test('cartões da DRE mantêm prejuízo e valores sem destacar regime quando a receita não é positiva',()=>{
 const selectedMonths=['2026-01'],baseline=fixture({selectedMonths}).result.annualRevenue;
 for(const adjustment of [-baseline-50,-baseline,0]){
  const input=fixture({selectedMonths,adjustment}),before=structuredClone(input);
  for(const html of [renderAnnualDre(input),renderCompleteMonthlyDre({...input,regimeId:'actual',month:0})]){
   if(input.result.annualRevenue<=0){assert.doesNotMatch(html,/Maior resultado disponível|is-best/);assert.match(html,/Resultado líquido/);assert.match(html,/-R\$/);}
   else assert.match(html,/DRE - Consolidado/);
  }
  assert.deepEqual(input,before);
 }
});

test('prejuízo consolidado do Lucro Real zera IRPJ/CSLL na DRE, impostos e exportação sem perder os campos',()=>{
  const input=fixture({rent:45000}),before=structuredClone(input),actual=input.result.regimes.find(item=>item.id==='actual');
  assert.equal(actual.available,true);assert(actual.dre.preTax<0,'A fixture deve apresentar prejuízo antes dos tributos.');
  assert.equal(actual.dre.irpj,0);assert.equal(actual.dre.csll,0);
  near(actual.dre.netProfit,actual.dre.preTax);
  assert.equal(input.result.incomeTaxAssessment.method,'JAN_SEP_CUMULATIVE_PROVISION');
  assert.equal(input.result.incomeTaxAssessment.realAnnualLossZero,undefined);
  assert.equal(tax(input.presentation,'irpj').values.actual,0);
  assert.equal(tax(input.presentation,'csll').values.actual,0);
  near(row(input.presentation,'resultBeforeIncomeTaxes').values.actual,actual.dre.preTax);
  near(tax(input.presentation,'totalTaxes').values.actual,actual.totalTaxes);
  near(tax(input.presentation,'netProfit').values.actual,actual.dre.netProfit);
  const oldComponents=['das','icmsNet','cbsIbsNet','icmsAnticipation','difal','payroll','iss'];
  near(actual.totalTaxes,sum(oldComponents.map(key=>tax(input.presentation,key).values.actual)));
  for(const month of input.result.monthlyResults){
    const period=month.result.regimes.find(item=>item.id==='actual');
    assert.equal(period.dre.irpj,0);assert.equal(period.dre.csll,0);
  }
  const html=renderAnnualDre(input),csv=buildDreCsv({presentation:input.presentation,period:'annual',visibleRegimeIds:['actual']});
  assert.match(html,/data-dre-row="resultBeforeIncomeTaxes"/);
  assert.doesNotMatch(html,/data-dre-row="taxesDeduction"/);assert.match(html,/data-dre-row="ebitda"/);
  assert.match(html,/data-tax-row="irpj"/);
  assert.match(csv,/"IRPJ";"line";"BRL";0,00/);
  assert.deepEqual(input,before);
});

test('a memória gerencial mantém a provisão anterior ao mudar de trimestre e fecha somente com nove competências',()=>{
  const input=fixture(),memory=input.presentation.irpjReconciliation;
  assert.equal(memory.cumulativeJanSep,true);
  assert.match(input.calendar.rounding,/componente acumulado de janeiro a setembro/);
  for(const id of ['presumed','actual']){
    const values=key=>row(input.presentation,key).monthlyValues[id];
    assert.deepEqual(values('irpjAdditionalLimit'),[20000,40000,60000,80000,100000,120000,140000,160000,180000]);
    assert.deepEqual(values('irpjPreviousProvision'),[0,...values('irpjTotalAssessed').slice(0,-1)]);
    assert.equal(row(input.presentation,'irpjPreviousProvision').values[id],0);
    near(sum(values('irpjCurrentMovement')),tax(input.presentation,'irpj').values[id]);
    near(sum(tax(input.presentation,'csll').monthlyValues[id]),tax(input.presentation,'csll').values[id]);
    assert.equal(memory.frames[id].period.closed,true);
    assert.equal(memory.frames[id].period.scope,'PERIOD');
    assert(memory.frames[id].months.every((frame,i)=>frame.scope==='JAN_SEP'&&frame.closed===(i===8)));
  }
  const partial=fixture({selectedMonths:['2026-01','2026-04','2026-09']});
  assert.equal(partial.presentation.irpjReconciliation.frames.actual.period.closed,false);
  assert.deepEqual(row(partial.presentation,'irpjAdditionalLimit').monthlyValues.actual,[20000,40000,60000]);
  assert.match(renderAnnualDre(partial),/data-irpj-provisional/);
  const historical=fixture({legacy:true});
  assert.match(renderAnnualDre(historical),/CONFERÊNCIA DO IRPJ · TRIMESTRAL/);
  assert.match(buildDreCsv(historical),/IRPJ normal · 15% por trimestre/);
  assert.doesNotMatch(historical.calendar.rounding,/componente acumulado de janeiro a setembro/);
});

test('DRE V4 contém nove competências e conserva RBT12 própria, resultados e devoluções capturados',()=>{
  const input=fixture(),before=structuredClone(input);freeze(input);
  assert.equal(input.calendar.version,'DRE_CALENDAR_V4');assert.equal(input.calendar.months.length,9);
  assert.equal(input.calendar.months.at(-1).label,'Setembro');assert.equal(input.calendar.months.at(-1).sourceMonth,'2026-09');
  assert.equal(input.calendar.rbt12Reference.rbt12Cents,330000000);
  const coverage=dreReportCoverage(input.presentation);assert.equal(coverage.count,9);assert.equal(coverage.completePeriod,true);assert.equal(coverage.completeYear,false);
  for(const regime of input.result.regimes){
    assert.equal(regime.available,true,'RBT12 de R$ 3,3 milhões permanece calculável.');
    for(const item of input.calendar.regimes.find(item=>item.id===regime.id).rows){assert.equal(item.months.length,9);near(sum(item.months),item.annual);}
    near(row(input.presentation,'revenueSourceGross').values[regime.id],input.source.commercialComposition.revenue.grossCents/100);
    near(row(input.presentation,'revenueSalesReturns').values[regime.id],-input.source.commercialComposition.revenue.returnsCents/100);
    near(row(input.presentation,'revenue').values[regime.id],input.source.commercialComposition.revenue.totalCents/100);
  }
  assert.deepEqual(input,before);
});

test('resumo concilia lucro e tributos; créditos informativos não criam segunda dedução',()=>{
  const input=fixture();
  for(const regime of input.result.regimes)for(const column of [{id:regime.id,mode:'annual'},{id:regime.id,mode:'month',month:0},{id:regime.id,mode:'month',month:8}]){
    const summary=buildDreExecutiveSummary(input.presentation,column),captured=column.mode==='annual'?regime:input.result.monthlyResults[column.month].result.regimes.find(item=>item.id===regime.id);
    assert.equal(summary.reconciled,true);near(summary.result,captured.dre.netProfit);near(summary.taxes,captured.totalTaxes);
    near(summary.creditsApplied,captured.dre.cbsUsed+captured.dre.ibsUsed+captured.dre.icmsUsed);
    near(sum(summary.rows.filter(item=>['revenue','revenueDeductions','cmvNetCredits','operatingExpenses','incomeTaxes'].includes(item.key)).map(item=>item.value)),summary.result);
  }
  assert(buildDreExecutiveSummary(input.presentation,{id:'actual',mode:'annual'}).creditsApplied>0);
  for(const key of ['cbs.potential','cbs.used','ibs.potential','ibs.used'])assert.equal(row(input.presentation,key),undefined);
  assert.equal(tax(input.presentation,'difal').values.pure,0);assert.equal(tax(input.presentation,'icmsAnticipation').values.hybrid,0);
});

test('CNPJ interestadual e CPF no mesmo estado mantêm saída zero de janeiro a setembro, sem apagar entrada ou reintroduzir DIFAL por ajuste manual',()=>{
  const exitOff=defaultDifalPolicy(),entryOff=defaultDifalPolicy();
  for(const id of ['pure','hybrid']){exitOff.operations[id].exit=false;entryOff.operations[id].entry=false;}
  for(const adjustment of [0,123.45]){
    const input=fixture({interstateCpfMonths:[],policy:defaultDifalPolicy(),adjustment});
    const disabled=fixture({interstateCpfMonths:[],policy:exitOff,adjustment});
    const withoutEntry=fixture({interstateCpfMonths:[],policy:entryOff,adjustment});
    const before=structuredClone(input);freeze(input);
    assert.equal(input.calendar.months.length,9);
    assert.equal(input.difalProjection.annualCents,0);
    for(const report of input.source.monthlyReports){
      assert.equal(report.difal.version,'DIFAL_ESTIMATE_V6');assert.equal(report.difal.eligibleLines,0);
      assert.equal(report.difal.pendingLines,0);assert.equal(report.difal.amountCents,0);
      assert(report.fields.salesNonOptantCents>0&&report.fields.salesCpfCents>0);
    }
    for(const regime of input.result.regimes){
      const off=disabled.result.regimes.find(item=>item.id===regime.id),noEntry=withoutEntry.result.regimes.find(item=>item.id===regime.id);
      near(regime.dre.difal,0);near(regime.totalTaxes,off.totalTaxes);near(regime.dre.netProfit,off.dre.netProfit);
      const expectedEntry=['pure','hybrid'].includes(regime.id)?sum(input.source.monthlyReports.map(report=>report.anticipation.amountCents))/100:0;
      near(regime.dre.icmsAnticipation,-expectedEntry);
      near(regime.totalTaxes-noEntry.totalTaxes,expectedEntry);near(noEntry.dre.netProfit-regime.dre.netProfit,expectedEntry);
      for(let index=0;index<9;index++){
        const captured=input.result.monthlyResults[index].result.regimes.find(item=>item.id===regime.id);
        near(captured.dre.difal,0);near(tax(input.presentation,'difal').monthlyValues[regime.id][index],0);
        const summary=buildDreExecutiveSummary(input.presentation,{id:regime.id,mode:'month',month:index});
        assert.equal(summary.reconciled,true);near(summary.taxes,captured.totalTaxes);near(summary.result,captured.dre.netProfit);
      }
      near(sum(input.result.monthlyResults.map(item=>item.result.regimes.find(item=>item.id===regime.id).totalTaxes)),regime.totalTaxes);
      near(sum(input.result.monthlyResults.map(item=>item.result.regimes.find(item=>item.id===regime.id).dre.netProfit)),regime.dre.netProfit);
    }
    // The assessed tax label is shared by the consolidated and monthly tables.
    const csv=buildDreCsv({...input,period:'complete'}),label='"DIFAL"';
    const lines=csv.split('\r\n').map(line=>line.split(';'));
    const monthly=lines.filter(cells=>cells[3]===label),consolidated=lines.filter(cells=>cells[2]===label);
    assert.equal(monthly.length,4);assert.equal(consolidated.length,1);
    for(const cells of monthly)for(const value of cells.slice(6,16))near(Number(value.replace(',','.')),0);
    for(const value of consolidated[0].slice(5,9))near(Number(value.replace(',','.')),0);
    const html=renderDrePrintDocument({...input,period:'complete'});
    const rows=[...html.matchAll(/data-tax-row="difal"[^>]*>([\s\S]*?)<\/tr>/g)];
    assert.equal(rows.length,1,'A primeira página mantém o DIFAL consolidado.');
    const values=rows.flatMap(match=>[...match[1].matchAll(/R\$\s([\d.,]+)/g)].map(value=>Number(value[1].replace(/\./g,'').replace(',','.'))));
    assert.equal(values.length,4);assert(values.every(value=>value===0));
    assert.deepEqual(input,before);
  }
});

test('CPF de outra UF e estimativas V5 positivas permanecem com saída zero em todas as competências, preservando a entrada',()=>{
 for(const difalVersion of [undefined,'DIFAL_ESTIMATE_V5']){
  const input=fixture({interstateCpfMonths:[3,9],policy:defaultDifalPolicy(),difalVersion}),zero=fixture({interstateCpfMonths:[],policy:defaultDifalPolicy()});
  const expectedMonths=Array(9).fill(0),expectedTotal=0;
  if(difalVersion)assert.equal(input.source.monthlyReports.filter(report=>report.difal.amountCents>0).length,2,'A fonte antiga positiva continua preservada.');
  assert.equal(input.difalProjection.eligibleLines,0);near(input.difalProjection.annualCents/100,expectedTotal);
  for(const regime of input.result.regimes){
    const affected=['pure','hybrid'].includes(regime.id),baseline=zero.result.regimes.find(item=>item.id===regime.id),expected=affected?expectedTotal:0;
    near(regime.dre.difal,-expected);near(regime.dre.icmsAnticipation,baseline.dre.icmsAnticipation);
    near(regime.totalTaxes-baseline.totalTaxes,expected);near(baseline.dre.netProfit-regime.dre.netProfit,expected);
    near(tax(input.presentation,'difal').values[regime.id],expected);
    for(let index=0;index<9;index++){
      const actual=input.result.monthlyResults[index].result.regimes.find(item=>item.id===regime.id),previous=zero.result.monthlyResults[index].result.regimes.find(item=>item.id===regime.id);
      const monthAmount=affected?expectedMonths[index]:0;
      near(actual.dre.difal,-monthAmount);near(actual.totalTaxes-previous.totalTaxes,monthAmount);
      near(previous.dre.netProfit-actual.dre.netProfit,monthAmount);near(actual.dre.icmsAnticipation,previous.dre.icmsAnticipation);
      near(tax(input.presentation,'difal').monthlyValues[regime.id][index],monthAmount);
    }
  }
 }
});

test('Jan–Set coloca Impostos após as ações de relatório e mostra IRPJ sem o rodapé extenso',()=>{
  const input=fixture(),before=structuredClone(input),p=input.presentation,html=renderAnnualDre(input);
  const reportPosition=html.indexOf('id="download-dre-pdf"'),taxPosition=html.indexOf('id="tax-demonstrativo"'),
    followUpPosition=html.indexOf('data-revenue-reconciliation="dre"');
  assert(taxPosition>=0&&reportPosition>taxPosition&&html.indexOf('id="dre-demonstrativo"')>reportPosition&&followUpPosition>taxPosition);
  assert.match(html,/APURAÇÃO DOS TRIBUTOS/);assert.match(html,/data-tax-row="irpj"/);
  const captured=p.sections.flatMap(section=>section.rows).find(item=>item.key==='irpj'),assessed=tax(p,'irpj');
  const normal=row(p,'irpjBasic'),additional=row(p,'irpjAdditional');
  for(const id of ['pure','hybrid','presumed','actual']){
    near(assessed.values[id],-captured.values[id]);
    if(Number.isFinite(normal?.values?.[id])&&Number.isFinite(additional?.values?.[id]))
      near(assessed.values[id],-(normal.values[id]+additional.values[id]));
  }
  for(const phrase of ['Referências deste demonstrativo','DIFAL nos cenários',
    'RBT12 por competência · extrato','Movimento da parcela normal:',
    'Janela de janeiro a setembro:','PDF, CSV e impressão incluem'])assert(!html.includes(phrase),phrase);
  const print=renderDrePrintDocument({...input,period:'annual'});
  assert(!print.includes('RBT12 por competência · extrato'));
  assert(!print.includes('DIFAL nos cenários'));
  assert.deepEqual(input,before);
});

test('DRE completa aparece imediatamente e preserva todas as contas de janeiro a setembro',()=>{
  const input=fixture(),html=renderAnnualDre(input);
  assert.match(html,/DRE completa/);assert.doesNotMatch(html,/DRE resumida/);assert.equal((html.match(/data-dre-visible-regime=/g)||[]).length,4);
  assert.match(html,/data-dre-row="revenue"/);assert.match(html,/data-dre-row="netProfit"/);
  assert.doesNotMatch(html,/data-simulation-lazy="dre"|data-simulation-detail="dre"/);
  for(const key of ['services','das','cmvSimple','salaries','benefits','administrative','cards','cbsIbsNet','totalTaxes','taxBurden','netProfit','netMargin'])assert.match(html,new RegExp(`data-dre-row="${key}"`));
  assert.doesNotMatch(html,/data-dre-row="rent"/);
  assert.match(html.match(/data-dre-row="administrative">([\s\S]*?)<\/tr>/)[1],/-R\$ 900,00/);
  assert.match(html,/Créditos de CBS, IBS e ICMS/);assert.match(html,/B2B · CNPJ/);assert.match(html,/B2C · CPF/);
  const monthly=renderCompleteMonthlyDre({...input,month:8,regimeId:'pure'});
  assert.match(monthly,/data-dre-row="salaries"/);assert.doesNotMatch(monthly,/data-simulation-lazy="dre"/);
  assert.equal(monthly,html,'A tela permanece consolidada mesmo com uma seleção mensal antiga.');
  const selectedRegimes=renderCompleteMonthlyDre({...input,month:8,visibleRegimeIds:['pure','actual']});
  const salaryCells=selectedRegimes.match(/data-dre-row="salaries">([\s\S]*?)<\/tr>/)?.[1];
  assert.equal((salaryCells.match(/<td /g)||[]).length,2);assert.match(salaryCells,/-R\$ 2\.700,00/);
  assert.doesNotMatch(monthly,/id="dre-display-period"/);assert.match(monthly,/data-dre-period="annual"/);
  assert.match(monthly,/id="download-dre-pdf"/);
  const detail=renderDreCompleteDetails({...input,monthly:true,month:8,monthView:false,regimeId:'pure'});
  assert.match(detail,/Créditos de CBS, IBS e ICMS/);assert.match(detail,/não somar novamente/);
  const revenue=detail.match(/data-dre-row="revenue">([\s\S]*?)<\/tr>/)?.[1];
  assert.equal((revenue.match(/<td /g)||[]).length,4);assert.doesNotMatch(detail,/data-dre-month-view/);
  assert.match(detail.match(/data-dre-row="salaries">([\s\S]*?)<\/tr>/)?.[1],/-R\$ 300,00/,'O relatório mensal conserva somente a despesa da competência.');
  assert.match(detail,/data-dre-row="icmsAnticipation"/);
  const evolution=buildDreEvolution(input.presentation,input.calendar,'actual',8);assert.equal(evolution.months.length,9);assert.equal(evolution.current.sourceMonth,'2026-09');
});

test('CSV e impressão completos usam nove meses, detalham tudo e preservam percentuais comerciais',()=>{
  const input=fixture(),csv=buildDreCsv({...input,period:'complete'}),html=renderDrePrintDocument({...input,period:'complete'});
  const header=csv.split('\r\n').find(line=>line.startsWith('"Regime";"Escopo";'));
  assert(header);assert.equal(header.split(';').length,18);assert.match(header,/Setembro/);assert.doesNotMatch(header,/Outubro|Novembro|Dezembro/);
  assert.match(csv,/DRE resumida · consolidado de janeiro a setembro/);assert.match(csv,/Consolidado Jan–Set \/ indicador do período/);
  assert.match(csv,/"Compras por fornecedor";"Fora do Simples";22500,00;62,50;36000,00/);
  assert.doesNotMatch(csv,/;6250,000000;/);assert.match(csv,/"Créditos de CBS, IBS e ICMS · informativo"/);
  assert.equal((html.match(/class="dre-final-page"/g)||[]).length,2);
  assert.equal((html.match(/data-dre-row="revenue"/g)||[]).length,1);
  assert.equal((html.match(/data-icms-reconciliation="dre"/g)||[]).length,0);
  assert.match(html,/DRE - Consolidado/);assert.match(html,/Jan–Set/);
  assert.doesNotMatch(html,/DRE anual consolidada|Janeiro a dezembro do cenário/);
});

test('ajustes da DRE não alteram a composição documental nem escondem prejuízo ou pendências',()=>{
  const adjusted=fixture({adjustment:100}),html=renderAnnualDre(adjusted);
  near(row(adjusted.presentation,'revenueManualAdjustment').values.actual,100);
  assert.match(html,/data-dre-row="revenueManualAdjustment"/);assert.match(html,/ajustes manuais estão refletidos na DRE/);
  assert.equal(adjusted.presentation.commercialComposition.revenue.totalCents,adjusted.source.commercialComposition.revenue.totalCents);
  const loss=renderAnnualDre(fixture({rent:20000}));assert.match(loss,/Resultado líquido/);assert.match(loss,/-R\$/);
  const pending=fixture({rbt12:4900000});assert.equal(buildDreExecutiveSummary(pending.presentation,{id:'pure',mode:'annual'}).result,null);
  const pendingHtml=renderAnnualDre(pending);assert.match(pendingHtml,/—/);assert.doesNotMatch(pendingHtml,/NaN|Infinity/);
});

test('histórico sem contrato Jan–Set conserva calendário de doze meses e DRE completa inicial',()=>{
  const input=fixture({legacy:true});assert.equal(input.calendar.version,'DRE_CALENDAR_V3');assert.equal(input.calendar.months.length,12);
  assert.equal(input.presentation.analysisPeriod,undefined);
  const html=renderAnnualDre(input);assert.match(html,/DRE anual/);assert.match(html,/data-dre-row="revenue"/);assert.doesNotMatch(html,/data-simulation-lazy="dre"/);
  const header=buildDreCsv({...input,period:'monthly'}).split('\r\n').find(line=>line.startsWith('"Regime";"Escopo";'));
  assert.match(header,/Dezembro/);assert.equal(header.split(';').length,21);
});


test('competências parciais e não consecutivas preservam número, valor, DIFAL e cobertura na tela e exportação',()=>{
  const input=fixture({selectedMonths:['2026-03','2026-05','2026-09']}),before=structuredClone(input);freeze(input);
  assert.deepEqual(input.calendar.months.map(item=>item.number),[3,5,9]);
  assert.deepEqual(input.calendar.months.map(item=>item.label),['Março','Maio','Setembro']);
  assert.equal(input.calendar.months.length,3);assert.equal(input.presentation.months.length,3);
  const coverage=dreReportCoverage(input.presentation);assert.equal(coverage.count,3);assert.equal(coverage.completePeriod,true);assert.equal(coverage.fullCoverage,false);
  assert.deepEqual(coverage.omittedMonths,['2026-01','2026-02','2026-04','2026-06','2026-07','2026-08']);
  for(const regime of input.result.regimes){
    const calendar=input.calendar.regimes.find(item=>item.id===regime.id);
    for(const item of calendar.rows){assert.equal(item.months.length,3);near(sum(item.months),item.annual);}
    for(let month=0;month<3;month++){
      const captured=input.result.monthlyResults[month].result.regimes.find(item=>item.id===regime.id);
      const summary=buildDreExecutiveSummary(input.presentation,{id:regime.id,mode:'month',month});
      assert.equal(summary.reconciled,true);near(summary.result,captured.dre.netProfit);
      near(row(input.presentation,'revenueSourceGross').monthlyValues[regime.id][month],input.source.monthlyReports[month].commercialComposition.revenue.grossCents/100);
    }
  }
  const html=renderCompleteMonthlyDre({...input,month:1,regimeId:'pure'});
  assert.doesNotMatch(html,/id="dre-display-period"/);assert.match(html,/data-dre-period="annual"/);
  const annual=renderAnnualDre(input);assert.match(annual,/Janeiro a setembro · 3 de 9 competências/);assert.match(annual,/Não incluídas nesta versão: 2026-01, 2026-02, 2026-04, 2026-06, 2026-07, 2026-08/);
  assert.equal(html,annual);
  const monthly=renderDreCompleteDetails({...input,monthly:true,month:1});
  const revenue=monthly.match(/data-dre-row="revenue">([\s\S]*?)<\/tr>/)?.[1];
  const capturedMay=input.result.monthlyResults[1].result.regimes.find(regime=>regime.id==='pure').dre.revenue;
  assert.equal((revenue.match(/<td /g)||[]).length,4);assert(revenue.includes(capturedMay.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})));
  const csv=buildDreCsv({...input,period:'complete'});
  const header=csv.split('\r\n').find(line=>line.startsWith('"Regime";"Escopo";'));
  assert.equal(header.split(';').length,12);assert.match(header,/Março.*Maio.*Setembro/);assert.doesNotMatch(header,/Janeiro|Fevereiro|Abril|Outubro/);
  assert.match(csv,/consolidado de 3 competências confirmadas/);
  const print=renderDrePrintDocument({...input,period:'complete'});assert.match(print,/3 de 9 competências/);assert.doesNotMatch(print,/nove meses|nove competências/);
  const evolution=buildDreEvolution(input.presentation,input.calendar,'actual',1);
  assert.equal(evolution.current.sourceMonth,'2026-05');assert.equal(evolution.previous.sourceMonth,'2026-03');
  assert.equal(evolution.metrics[0].change,null);assert.match(evolution.reason,/não são consecutivas/);
  const snapshot={result:input.result,monthlyDre:input.calendar};
  const difal=buildDifalApplicationView({direction:'entry',snapshot,monthIndex:1});
  assert.equal(difal.currentMonth,'2026-05');near(difal.values.find(item=>item.id==='pure').current,-input.result.monthlyResults[1].result.regimes.find(item=>item.id==='pure').dre.icmsAnticipation);
  const projection=renderProjectionCard({projection:input.projection});assert.match(projection,/3 competências disponíveis/);assert.doesNotMatch(projection,/complete janeiro a setembro|impedem a geração/);
  assert.deepEqual(input,before);
});

test('uma única competência em setembro mantém total igual ao mês, sem nove colunas artificiais',()=>{
  const input=fixture({selectedMonths:['2026-09']});
  assert.equal(input.calendar.months.length,1);assert.equal(input.calendar.months[0].number,9);
  for(const regime of input.result.regimes){
    near(row(input.presentation,'netProfit').monthlyValues[regime.id][0],row(input.presentation,'netProfit').values[regime.id]);
  }
  const html=renderAnnualDre(input);assert.match(html,/Janeiro a setembro · 1 de 9 competências/);
  const header=buildDreCsv({...input,period:'monthly'}).split('\r\n').find(line=>line.startsWith('"Regime";"Escopo";'));
  assert.equal(header.split(';').length,10);assert.match(header,/Setembro/);assert.doesNotMatch(header,/Janeiro|Agosto|Outubro/);
});


test('simulador avulso preserva as competências fiscais com cobertura parcial da seção 2.2 e conserva os dados editáveis',()=>{
  const input=fixture(),source={...input.source,period:{startMonth:'2026-01',endMonth:'2026-09',months:9},reportMonths:9,purchases:{jobId:'p',selectedTotalCents:3600000},sales:{jobId:'s',selectedTotalCents:999999999}},
    monthlyInputs=source.monthlyReports.map(report=>baselineMonth(report,{salaries:300,rent:100})),before=structuredClone({source,monthlyInputs});
  const selected=selectAvailableRbt12Months(source,monthlyInputs,section22());
  assert.deepEqual(selected.source,source);assert.deepEqual(selected.monthlyInputs,monthlyInputs);
  assert.equal(selected.schedule.complete,false);assert.deepEqual(selected.omittedMonths,[]);
  assert.deepEqual(selected.schedule.rows.filter(row=>row.status==='CONFIRMED').map(row=>row.sourceMonth),['2026-08']);
  assert.deepEqual({source,monthlyInputs},before);
  const legacy={...source,analysisPeriod:undefined},standalone=selectAvailableRbt12Months(legacy,monthlyInputs,section22());
  assert.deepEqual(standalone.schedule,selected.schedule);
  assert.equal(standalone.schedule.rows[0].status,'PARTIAL');
  assert.equal(standalone.schedule.rows[0].rbt12Cents,6250000);
  assert.deepEqual(standalone.omittedMonths,[]);
  const one=fixture({selectedMonths:['2026-01']}).source;assert.deepEqual(selectAvailableRbt12Months(one,monthlyInputs.slice(0,1),section22()).source.analysisPeriod.includedMonths,['2026-01']);
});
