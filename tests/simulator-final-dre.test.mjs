import test from 'node:test';
import assert from 'node:assert/strict';
import {drePdfFixture} from './fixtures/dre-pdf.mjs';
import {calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {buildDrePresentation,dreReportMemory} from '../public/simulator-dre.js';
import {buildDreCsv} from '../public/simulator-dre-export.js';
import {renderAnnualDre,renderDrePrintDocument} from '../public/simulator-dre-view.js';
import {reconcileIrpj} from '../public/irpj-reconciliation.js';
import {parseAccountingData,accountingForYear} from '../src/analysis-contract.ts';

const near=(a,b)=>assert(Math.abs(a-b)<1e-6,`${a} != ${b}`);
function scenario(income=0,expense=0){
  const saved=drePdfFixture();
  for(const month of saved.monthlyInputs)Object.assign(month.values,{financialIncome:income,financialExpenses:expense});
  Object.assign(saved,calculateMonthlySimulation(saved.draft,saved.source.monthlyReports,saved.monthlyInputs,saved.source.sales.jobId,null,saved.analysisPeriod));
  saved.monthlyDre=buildMonthlyDre(saved.result,saved.year,saved.rbt12Manual);
  return saved;
}
test('financial entries persist after EBITDA and affect Real and Presumed bases exactly once',()=>{
  const original=scenario(),saved=scenario(1500,600),before=structuredClone(saved);
  for(const regime of saved.result.regimes){
    const old=original.result.regimes.find(row=>row.id===regime.id),d=regime.dre;
    near(d.ebitda,old.dre.ebitda);near(d.financialResult,8100);near(d.preTax,old.dre.preTax+8100);
    near(d.netProfit,d.preTax+d.irpj+d.csll);
    if(regime.id==='presumed'){
      const bases=saved.result.incomeTaxAssessment.regimes.presumed.bases,oldBases=original.result.incomeTaxAssessment.regimes.presumed.bases;
      near(bases.irpjBase,oldBases.irpjBase+13500);near(bases.csllBase,oldBases.csllBase+13500);
    }
  }
  for(const id of ['presumed','actual'])assert.equal(reconcileIrpj(saved.result,id).available,true,id);
  const expensesOnly=scenario(0,600);
  near(expensesOnly.result.regimes.find(row=>row.id==='presumed').dre.irpj,original.result.regimes.find(row=>row.id==='presumed').dre.irpj);
  assert.deepEqual(saved,before);
});
test('final statement reconciles gross debits, used credits, EBITDA and final taxes in every regime and month',()=>{
  const saved=scenario(1500,600),p=buildDrePresentation({...saved,calendar:saved.monthlyDre});
  const rows=p.statement.sections.flatMap(section=>section.rows),keys=rows.map(row=>row.key);
  assert.equal(rows.find(row=>row.key==='costsWithAnticipation').label,'Compras e Serviços');
  assert.deepEqual(keys,['revenue','services','sales','revenueTaxes','das','icmsDebit','cbsIbsDebit','iss','difal','netRevenueAfterTaxes',
    'costsWithAnticipation','cmvSimple','cmvRegular','icmsAnticipation','cbsIbsCredit','icmsCredit','grossAfterCosts',
    'operatingExpensesWithPayroll','salaries','benefits','payroll','rent','cards','administrative','ebitda','financialResult',
    'resultBeforeIncomeTaxes','irpj','csll','netProfit']);
  for(const regime of p.regimes)for(const month of [null,...p.months.map((_,i)=>i)]){
    const get=key=>{const row=rows.find(row=>row.key===key);return month===null?row.values[regime.id]:row.monthlyValues[regime.id][month];};
    near(get('revenue'),get('services')+get('sales'));
    near(get('revenueTaxes'),['das','icmsDebit','cbsIbsDebit','iss','difal'].reduce((sum,key)=>sum+get(key),0));
    near(get('netRevenueAfterTaxes'),get('revenue')+get('revenueTaxes'));
    near(get('costsWithAnticipation'),['cmvSimple','cmvRegular','icmsAnticipation','cbsIbsCredit','icmsCredit'].reduce((sum,key)=>sum+get(key),0));
    near(get('grossAfterCosts'),get('netRevenueAfterTaxes')+get('costsWithAnticipation'));
    near(get('ebitda'),get('grossAfterCosts')+get('operatingExpensesWithPayroll'));
    near(get('resultBeforeIncomeTaxes'),get('ebitda')+get('financialResult'));
    near(get('netProfit'),get('resultBeforeIncomeTaxes')+get('irpj')+get('csll'));
    const ebitdaMargin=p.taxStatement.rows.find(row=>row.key==='ebitdaMargin');
    const margin=month===null?ebitdaMargin.values[regime.id]:ebitdaMargin.monthlyValues[regime.id][month];
    near(margin,get('ebitda')/get('revenue'));
  }
});
test('screen order is taxes with regime controls and detailed DRE; print stays on two consolidated pages',()=>{
  const saved=scenario(),p=buildDrePresentation({...saved,calendar:saved.monthlyDre});
  const options={presentation:p,calendar:saved.monthlyDre,year:saved.year,company:saved.company,visibleRegimeIds:['pure','actual']};
  const html=renderAnnualDre(options);
  assert(html.indexOf('id="tax-demonstrativo"')<html.indexOf('id="dre-demonstrativo"'));
  assert(!html.includes('id="dre-summary"'));
  assert(html.indexOf('data-dre-visible-regime=')>html.indexOf('id="tax-demonstrativo"'));
  assert(html.indexOf('data-dre-visible-regime=')<html.indexOf('id="dre-demonstrativo"'));
  for(const key of ['revenue','revenueTaxes','costsWithAnticipation','operatingExpensesWithPayroll','resultBeforeIncomeTaxes'])assert.match(html,new RegExp(`data-dre-group-toggle="${key}" aria-expanded="true"`));
  for(const [parent,key] of [['revenue','services'],['revenue','sales'],['revenueTaxes','icmsDebit'],['costsWithAnticipation','cbsIbsCredit'],['operatingExpensesWithPayroll','payroll'],['resultBeforeIncomeTaxes','irpj']]){
    assert.match(html,new RegExp(`id="dre-child-${parent}-${key}" data-dre-group-child="${parent}" class=`));
  }
  const collapsed=renderAnnualDre({...options,expandedDreGroups:['revenue']});
  assert.match(collapsed,/data-dre-group-toggle="revenue" aria-expanded="true"/);
  assert.match(collapsed,/id="dre-child-revenueTaxes-icmsDebit" data-dre-group-child="revenueTaxes" hidden/);
  assert.match(html,/dre-indicator-spacer/);assert.match(html,/Baixar PDF · 2 páginas/);
  for(const period of ['complete','annual','monthly']){
    const printed=renderDrePrintDocument({...options,period});
    assert.equal((printed.match(/class="dre-final-page"/g)||[]).length,2);
    assert(!printed.includes('Lucro Presumido'));assert(!printed.includes('dre-report-monthly-part'));
    assert(!printed.includes('taxesDeduction'));assert.match(printed,/Simulador Reforma Tributária/);
    assert(!printed.includes('Resumo dos resultados'));
    assert(printed.indexOf('Impostos e indicadores')<printed.indexOf('DRE - Consolidado'));
    assert.match(printed,/Receitas de serviços/);assert.match(printed,/Receita de vendas/);
  }
});
test('DRE, impressão e CSV exibem os novos nomes também ao abrir uma versão salva',()=>{
  const saved=drePdfFixture();
  const formula=saved.result.memory.find(row=>row.id==='dre.presumed.ebitda');
  formula.formula='Lucro bruto menos despesas operacionais e encargos.';
  saved.result.warnings.push({code:'costs-above-revenue',title:'Custos e despesas superiores à receita',
    detail:'A soma de compras/CMV e despesas operacionais supera a receita.'});
  const before=structuredClone(saved);
  const presentation=buildDrePresentation({...saved,calendar:saved.monthlyDre});
  const options={presentation,calendar:saved.monthlyDre,year:saved.year,company:saved.company};
  for(const document of [renderAnnualDre(options),renderDrePrintDocument(options),buildDreCsv(options)]){
    assert.match(document,/Lucro bruto/);
    assert.doesNotMatch(document,/Margem bruta/i);
    assert.match(document,/Outras despesas/);
    assert.doesNotMatch(document,/Margem de contribuição|despesas operacionais/i);
  }
  assert.match(dreReportMemory(presentation,{includeDre:true}).find(row=>row.id===formula.id).formula,/outras despesas/);
  assert.deepEqual(saved,before);
  for(const [basis,note] of [
    ['REVENUE_LESS_CBS_IBS_DEBITS','menos os débitos de CBS e IBS'],
    ['CBS_IBS_BY_ACTIVITY','sobre a base de CBS/IBS de cada atividade']
  ]){
    saved.result.incomeTaxAssessment.presumedRevenueBasis=basis;
    const presentation=buildDrePresentation({...saved,calendar:saved.monthlyDre});
    const document={...options,presentation};
    for(const content of [renderAnnualDre(document),buildDreCsv(document)]){
      assert(content.includes(note));
    }
    assert(!renderDrePrintDocument(document).includes(note));
  }
});
test('a conferência do débito de CBS e IBS exibe a ordem de cálculo capturada na competência',()=>{
  const saved=drePdfFixture();
  const original=saved.result.monthlyResults[0].result.memory.find(entry=>entry.id==='regular.cbsIbsBase').formula;
  const legacy='Por competência, máximo(0; receita total ÷ (1 + CBS efetiva + IBS efetivo) − ICMS − ISS).';
  assert.notEqual(original,legacy);
  const screen=visibleRegimeIds=>renderAnnualDre({
    presentation:buildDrePresentation({...saved,calendar:saved.monthlyDre}),
    calendar:saved.monthlyDre,year:saved.year,visibleRegimeIds
  });
  for(const regime of ['hybrid','presumed','actual']){
    assert(screen([regime]).includes(original));
  }
  assert(!screen(['pure']).includes(original));
  for(const entry of saved.result.memory.filter(item=>item.id.endsWith('.cbsIbsBase'))){
    entry.formula='Soma dos valores calculados separadamente em cada competência importada.';
  }
  for(const month of saved.result.monthlyResults){
    for(const entry of month.result.memory.filter(item=>item.id.endsWith('.cbsIbsBase')))entry.formula=legacy;
  }
  const historical=screen(['presumed','actual']);
  assert(historical.includes(legacy));
  assert(!historical.includes(original));
});

test('DRE e impressão omitem a nota sobre a base do DAS Híbrido e a memória preserva o valor',()=>{
  const saved=drePdfFixture(),capture=saved.result.memory.find(item=>item.id==='hybrid.dasBase');
  assert.match(capture.formula,/receita após devoluções ÷ \(1 \+ CBS efetiva \+ IBS efetivo\)/);
  const options={calendar:saved.monthlyDre,year:saved.year,company:saved.company};
  const documents=visibleRegimeIds=>{
    const presentation=buildDrePresentation({...saved,calendar:saved.monthlyDre});
    const params={...options,presentation,visibleRegimeIds};
    return [renderAnnualDre(params),renderDrePrintDocument(params),buildDreCsv(params)];
  };
  const value=capture.value.toLocaleString('pt-BR',{useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:2});
  const [screen,printed,csv]=documents(['hybrid']);
  for(const text of [screen,printed]){
    assert(!text.includes('A base do DAS do Simples Híbrido no período'));
    assert(!text.includes(capture.formula));
    assert(text.includes('Simples Híbrido'));
  }
  assert(csv.includes(capture.formula));
  assert(!csv.includes('Base do DAS do Simples Híbrido no período'));
  const memoryRow=csv.split('\r\n').find(line=>line.includes(capture.formula));
  assert(memoryRow?.includes(value));
  for(const text of documents(['pure']))assert(!text.includes(capture.formula));
  saved.result.memory=saved.result.memory.filter(item=>item.id!==capture.id);
  for(const text of documents(['hybrid']))assert(!text.includes('DAS do Simples Híbrido no período'));
});

test('somente a parcela de IPI do regime visível aparece na memória industrial',()=>{
  const saved=drePdfFixture();
  saved.draft.salesAnnex=2;
  Object.assign(saved,calculateMonthlySimulation(saved.draft,saved.source.monthlyReports,saved.monthlyInputs,saved.source.sales.jobId,null,saved.analysisPeriod));
  const presentation=buildDrePresentation({...saved,calendar:buildMonthlyDre(saved.result,saved.year,saved.rbt12Manual)});
  const csv=()=>buildDreCsv({presentation,visibleRegimeIds:['hybrid']});
  assert(csv().includes('IPI incluído no DAS Híbrido do Anexo II'));
  assert(!csv().includes('IPI incluído no DAS do Simples Puro'));
  presentation.report.memory=presentation.report.memory.filter(item=>!item.id.startsWith('hybrid.das')&&item.id!=='hybrid.ipiIncluded');
  presentation.report.memory.find(item=>item.id==='simples.ipiIncluded').label='IPI incluído no DAS do Anexo II';
  assert(csv().includes('IPI incluído no DAS do Anexo II'));
});

test('DRE e impressão mantêm o aviso de setor ausente junto aos resultados',()=>{
  const saved=scenario();
  saved.result.warnings.push({code:'analysis-partial-sectors',title:'DRE sem Fiscal',detail:'Os valores fiscais não foram confirmados.'});
  const presentation=buildDrePresentation({...saved,calendar:saved.monthlyDre});
  const options={presentation,calendar:saved.monthlyDre,year:saved.year,company:saved.company};
  for(const html of [renderAnnualDre(options),renderDrePrintDocument(options)]){
    assert.match(html,/data-partial-dre-warning/);
    assert.match(html,/DRE sem Fiscal/);
    assert.match(html,/Os valores fiscais não foram confirmados/);
  }
});
test('accounting preserves historical fields while accepting explicit financial accounts and rejecting invalid values',()=>{
  const legacy={months:[{sourceMonth:'2025-01',salariesCents:10000,rentCents:0,cardExpensesCents:0,benefitsCents:0,adminExpensesCents:0}]};
  const before=structuredClone(legacy),normalized=accountingForYear(legacy);
  assert.equal(normalized.months[0].financialIncomeCents,0);assert.deepEqual(legacy,before);
  const next=structuredClone(normalized);Object.assign(next.months[0],{financialIncomeCents:150000,financialExpensesCents:60000});
  assert.deepEqual(parseAccountingData(next,true),next);
  for(const bad of [-1,NaN,Infinity,'100',1.25,null]){
    const invalid=structuredClone(next);invalid.months[0].financialIncomeCents=bad;
    assert.throws(()=>parseAccountingData(invalid,true));
  }
});

test('financial income reduces net accounting expenses and never changes operating EBITDA totals',async()=>{
  const {accountingSummary}=await import('../public/analyses-guidance.js');
  const {accountingAveragePreview}=await import('../public/analysis-accounting-average.js');
  const {parseAccountingPaste}=await import('../public/analysis-accounting-import.js');
  const values={salariesCents:10000,rentCents:0,cardExpensesCents:0,benefitsCents:0,adminExpensesCents:0,financialIncomeCents:15000,financialExpensesCents:6000};
  near(accountingSummary([{sourceMonth:'2025-01',...values}]).totalCents,1000);
  near(accountingAveragePreview(values,2025).totalCents,9000);
  const paste=parseAccountingPaste('01/2025;100;0;0;0;0;60;150');
  assert.deepEqual(paste.months,[{sourceMonth:'2025-01',...values}]);near(paste.totalCents,1000);
  const saved=scenario(0,200000),real=saved.result.regimes.find(row=>row.id==='actual');
  assert(real.dre.ebitda>0);assert(real.dre.preTax<0);assert.equal(real.dre.irpj,0);assert.equal(real.dre.csll,0);
});

test('monthly snapshot retains financial inputs for reopening and recomputation',()=>{
  const saved=scenario(1500,600);
  assert(saved.monthlyInputs.every(row=>row.values.financialIncome===1500&&row.values.financialExpenses===600));
  const again=calculateMonthlySimulation(saved.draft,saved.source.monthlyReports,saved.monthlyInputs,saved.source.sales.jobId,null,saved.analysisPeriod);
  for(const regime of saved.result.regimes){
    const repeat=again.result.regimes.find(item=>item.id===regime.id);
    near(repeat.dre.preTax,regime.dre.preTax);near(repeat.dre.netProfit,regime.dre.netProfit);
  }
});
