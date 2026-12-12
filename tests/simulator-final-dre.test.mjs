import test from 'node:test';
import assert from 'node:assert/strict';
import {drePdfFixture} from './fixtures/dre-pdf.mjs';
import {baselineMonth,calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {buildAnalysisPeriod} from '../public/analysis-period.js';
import {buildDreExecutiveSummary} from '../public/simulator-dre-summary.js';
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
test('resumo e CSV conciliam a receita ou despesa financeira com o resultado líquido',()=>{
  for(const [income,expense] of [[1500,600],[600,1500]]){
    const saved=scenario(income,expense),presentation=buildDrePresentation({...saved,calendar:saved.monthlyDre});
    for(const {id} of presentation.regimes)for(const frame of [{mode:'annual'},{mode:'month',month:0}]){
      const {rows,result}=buildDreExecutiveSummary(presentation,{id,...frame});
      const financial=rows.filter(row=>row.key==='financialResult');
      assert.equal(financial.length,1);
      near(financial[0].value,(income-expense)*(frame.mode==='annual'?9:1));
      near(rows.filter(row=>row.key==='revenue'||row.kind==='line').reduce((sum,row)=>sum+row.value,0),result);
    }
    const summary=buildDreCsv({presentation}).split('DRE resumida')[1].split('Impostos e encargos totais')[0];
    assert(summary.includes('"Despesas/Receitas financeiras"'+(';' + (income-expense)*9 + ',00').repeat(4)));
  }
});
function oneMonth({purchases=20000000,icmsOutside=false}={}){
  const imported={startMonth:'2026-01',endMonth:'2026-01',months:1};
  const reports=[{sourceMonth:'2026-01',month:1,salesLines:1,purchaseLines:1,fields:{
    salesOptantCents:0,salesNonOptantCents:10002300,salesCpfCents:0,serviceRevenueCents:0,
    purchasesOptantCents:0,purchasesNonOptantCents:purchases}}];
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:180000,icmsOutside,values:{
    salesRevenue:0,serviceRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}};
  const sim=calculateMonthlySimulation(draft,reports,reports.map(row=>baselineMonth(row)),'zero-credit',null,buildAnalysisPeriod(imported,imported));
  return {...sim,source:{monthlyReports:reports}};
}
test('CBS/IBS preserva o crédito comum e o sinal de D − C na tela, no calendário e no CSV',()=>{
  const sim=oneMonth(),calendar=buildMonthlyDre(sim.result,2027);
  const presentation=buildDrePresentation({...sim,calendar});
  const net=presentation.taxStatement.rows.find(row=>row.key==='cbsIbsNet');
  const detail=Object.fromEntries(presentation.taxStatement.consumptionDetails.map(row=>[row.key,row.values]));
  const csv=buildDreCsv({presentation,period:'complete'});
  assert(csv.includes('"Conferência de CBS/IBS";"Débito e créditos";"Crédito das compras (C)"'));
  assert(!buildDreCsv({presentation,visibleRegimeIds:['pure']}).includes('Conferência de CBS/IBS'));
  for(const id of ['hybrid','presumed','actual']){
    const dre=sim.result.regimes.find(row=>row.id===id).dre;
    // (200.000 − 36.000) ÷ 1,105 = 148.416,29. CBS e IBS têm lançamentos próprios.
    assert.equal(dre.cbsUsed,15435.29);
    assert.equal(dre.ibsUsed,148.42);
    assert.equal(detail.consumptionUsed[id],15583.71);
    assert.equal(detail.consumptionDebit[id],id==='hybrid'?9387.47:7793.65);
    assert.equal(net.values[id],id==='hybrid'?-6196.24:-7790.06);
    near(detail.consumptionUsed[id],dre.cbsUsed+dre.ibsUsed);
    near(dre.grossProfit,dre.netRevenue+dre.cmv+detail.consumptionUsed[id]);
    assert.equal(net.calendarAnnualValues[id],net.values[id]);
    assert.equal(net.monthlyValues[id][0],net.values[id]);
  }
  const html=renderAnnualDre({presentation,calendar,year:2027});
  assert.deepEqual(Object.keys(detail),['consumptionDebit','consumptionUsed']);
  for(const output of [html,csv,renderDrePrintDocument({presentation,calendar,year:2027})]){
    assert.match(output,/CBS\/IBS Crédito \(C\)/);
    assert.doesNotMatch(output,/crédito não utilizado|saldo credor potencial de (CBS|IBS)|consumptionBalance|cbsIbsBalance/i);
  }
  assert.match(html,/D = débito · C = crédito das compras/);
  assert.match(csv,/"CBS\/IBS \(D − C\)";"line";"BRL";0,00;-6196,24;-7790,06;-7790,06;/);
});
test('bases iguais de entrada e saída fecham em zero exato sem centavo negativo',()=>{
  const sim=oneMonth({purchases:10002300,icmsOutside:true}),calendar=buildMonthlyDre(sim.result,2027);
  const presentation=buildDrePresentation({...sim,calendar}),html=renderAnnualDre({presentation,calendar,year:2027});
  const net=presentation.taxStatement.rows.find(row=>row.key==='cbsIbsNet');
  for(const id of ['pure','hybrid','presumed','actual']){
    assert.equal(net.values[id],0);
    assert.equal(net.calendarAnnualValues[id],0);
    assert.equal(net.monthlyValues[id][0],0);
  }
  assert.doesNotMatch(html.match(/data-tax-row="cbsIbsNet".*?<\/tr>/)[0],/-R\$ 0,00/);
  assert.match(buildDreCsv({presentation}),/"CBS\/IBS \(D − C\)";"line";"BRL";0,00;0,00;0,00;0,00;/);
});
test('históricos preservam o custo gerado na 1.32 e o crédito limitado ao débito na 1.33',()=>{
  for(const generated of [false,true]){
    const saved=oneMonth();
    // Valores capturados pelas versões anteriores na mesma compra sintética de R$ 200 mil.
    for(const result of [saved.result,saved.result.monthlyResults[0].result]){
      result.version=result.version.replace('1.35.0',generated?'1.32.0':'1.33.0')
        .replace('shared-used-credits',generated?'generated-credits':'used-credits');
      for(const tax of ['cbs','ibs','hybridCbs','hybridIbs']){
        const credit=result.credits[tax];
        credit.potential=tax.toLowerCase().endsWith('cbs')?17056:164;
        credit.used=credit.debit;
        credit.due=0;
        if(generated){
          credit.balance=credit.potential-credit.used;
          result.memory.push({id:tax+'.balance',section:'Apuração',label:'Crédito não utilizado',
            formula:'Memória original',value:credit.balance,unit:'currency'});
        }
      }
      for(const regime of result.regimes){
        const {id,dre}=regime;
        if(generated){
          dre.cbsGenerated=id==='pure'?0:17056;
          dre.ibsGenerated=id==='pure'?0:164;
        }
        const originalCredit=dre.cbsUsed+dre.ibsUsed;
        dre.cbsUsed=-dre.cbsDebit;
        dre.ibsUsed=-dre.ibsDebit;
        const restoredCredit=dre.cbsUsed+dre.ibsUsed;
        const difference=(generated?dre.cbsGenerated+dre.ibsGenerated:restoredCredit)-originalCredit;
        for(const field of ['grossProfit','ebitda','preTax','netProfit'])dre[field]+=difference;
        regime.totalTaxes+=originalCredit-restoredCredit;
      }
    }
    const calendar=buildMonthlyDre(saved.result,2027),before=structuredClone(saved);
    const presentation=buildDrePresentation({...saved,calendar});
    const rows=presentation.statement.sections.flatMap(section=>section.rows);
    const credits=rows.find(row=>row.key==='cbsIbsCredit');
    const used=presentation.taxStatement.consumptionDetails.find(row=>row.key==='consumptionUsed');
    for(const id of ['hybrid','presumed','actual']){
      const applied=id==='hybrid'?9387.47:7793.65;
      near(credits.values[id],generated?17220:applied);
      near(credits.monthlyValues[id][0],credits.values[id]);
      near(used.values[id],applied);
      assert.equal(presentation.taxStatement.rows.find(row=>row.key==='cbsIbsNet').values[id],0);
    }
    near(rows.find(row=>row.key==='grossAfterCosts').values.actual,generated?-90550.65:-99977);
    const options={presentation,calendar,year:2027};
    for(const doc of [renderAnnualDre(options),renderDrePrintDocument(options),buildDreCsv(options)]){
      if(generated){
        assert.match(doc,/Crédito da emissão original/);
        assert.match(doc,/Gere uma nova DRE/);
      }else assert.match(doc,/CBS\/IBS Crédito utilizado \(C\)/);
      assert.doesNotMatch(doc,/Crédito não utilizado|consumptionBalance|cbsIbsBalance/i);
    }
    assert(dreReportMemory(presentation,{includeDre:true}).filter(item=>item.id.endsWith('.balance')).every(item=>item.id==='icms.balance'));
    assert.deepEqual(saved,before);
  }
});
test('a memória de CBS/IBS acompanha a base capturada de cada regime na tela e no CSV',()=>{
  const saved=drePdfFixture(),presentation=buildDrePresentation({...saved,calendar:saved.monthlyDre});
  const {consumptionBase,rows,consumptionDetails}=presentation.taxStatement;
  assert.notEqual(consumptionBase.values.hybrid,consumptionBase.values.presumed);
  const net=rows.find(row=>row.key==='cbsIbsNet');
  for(const id of ['hybrid','presumed','actual']){
    const get=key=>consumptionDetails.find(row=>row.key===key).values[id];
    near(net.values[id],get('consumptionDebit')-get('consumptionUsed'));
    const credit=presentation.statement.sections.flatMap(section=>section.rows).find(row=>row.key==='cbsIbsCredit');
    assert.equal(get('consumptionUsed'),credit.values[id]);
  }
  const documents=visibleRegimeIds=>{
    const options={presentation,calendar:saved.monthlyDre,year:saved.year,visibleRegimeIds};
    return [renderAnnualDre(options),buildDreCsv(options)];
  };
  for(const doc of documents(['hybrid']))assert.match(doc,/partilha pode resultar em uma base diferente/);
  for(const doc of documents(['pure']))assert.doesNotMatch(doc,/partilha pode resultar em uma base diferente/);
  for(const tax of ['cbs','ibs']){
    const item=dreReportMemory(presentation).find(item=>item.id===tax+'.due');
    assert.equal(item.label,tax.toUpperCase()+' (D − C)');
    near(item.value,saved.result.credits[tax].debit-saved.result.credits[tax].used);
  }
  const settlement=/"(?:CBS|IBS) \(D − C\)"/;
  assert.doesNotMatch(documents(['pure'])[1],settlement);
  assert.doesNotMatch(documents(['hybrid'])[1],settlement);
  assert.match(documents(['presumed'])[1],settlement);
});
test('final statement reconciles gross debits, used credits, EBITDA and final taxes in every regime and month',()=>{
  const saved=scenario(1500,600),p=buildDrePresentation({...saved,calendar:saved.monthlyDre});
  const rows=p.statement.sections.flatMap(section=>section.rows),keys=rows.map(row=>row.key);
  assert.equal(rows.find(row=>row.key==='costsWithAnticipation').label,'Compras e Serviços');
  assert.deepEqual(keys,['revenue','services','sales','revenueTaxes','das','icmsDebit','cbsIbsDebit','iss','difal','netRevenueAfterTaxes',
    'costsWithAnticipation','cmvSimple','cmvRegular','icmsAnticipation','cbsIbsCredit','icmsCredit','grossAfterCosts',
    'operatingExpensesWithPayroll','salaries','benefits','payroll','cards','administrative','ebitda','financialResult',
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
