import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeIcmsOperations,parseIcmsOperations,projectIcmsOperations} from '../public/simulator-icms.js';
import {calculateTax,draftToInput,calculateSimulation} from '../public/simulator-engine.js';
import {baselineMonth,calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {buildDrePresentation} from '../public/simulator-dre.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {buildDreCsv} from '../public/simulator-dre-export.js';
import {renderDrePrintDocument} from '../public/simulator-dre-view.js';

const line=(natureCode,amount,recipientUf='MG',extra={})=>({natureCode,totalCents:Math.round(amount*100),recipientUf,creditGroup:'NAO_OPTANTE',...extra});
const input=()=>({sourceMonth:'2026-01',issuerUf:'MG',purchaseIssuerUf:'MG',
  sales:[line('5102',1000),line('6102',2000,'SP')],
  purchases:[line('1102',300),line('2102',500,'SP'),line('8000002',200),line('8000102',400,'SP'),line('1202',100),line('2202',200,'SP')]});
const fixture=()=>summarizeIcmsOperations(input());
const draft=()=>({year:2027,salesAnnex:1,serviceAnnex:3,rbt12:180000,values:{salesRevenue:2700,serviceRevenue:0,simplePurchases:0,regularPurchases:1400,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}});
const report=(source=fixture())=>({sourceMonth:source.sourceMonth,month:Number(source.sourceMonth.slice(5)),
  fields:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:source.sales.totalBaseCents-source.salesReturns.totalBaseCents,purchasesOptantCents:0,purchasesNonOptantCents:source.sourceRegularPurchasesCents,serviceRevenueCents:0},
  salesLines:2,purchaseLines:6,difal:null,icmsOperations:source});

test('NFC-e das saídas é interna com UF diferente ou ausente; demais operações mantêm suas regras',()=>{
  const data={...input(),sales:[line('5102',1000,'SP',{documentSpecies:'NFC-e'}),line('5102',200,'',{documentSpecies:'  nfce  '}),
    line('6102',500,'SP',{documentSpecies:'NFE'}),line('5102',100,'',{documentSpecies:'NFE'})],
    purchases:[line('2202',50,'SP',{documentSpecies:'NFC-e'}),line('2102',200,'SP',{documentSpecies:'NFC-e'})]};
  const source=summarizeIcmsOperations(data);
  assert.equal(source.sales.internalBaseCents,120000);assert.equal(source.sales.internalTaxCents,21600);
  assert.equal(source.sales.interstateBaseCents,50000);assert.equal(source.sales.interstateTaxCents,6000);
  assert.equal(source.sales.pendingLines,1,'Outra espécie sem UF não pode ser tratada como NFC-e.');
  assert.equal(source.salesReturns.interstateTaxCents,600,'Espécie das entradas não altera devolução.');
  assert.equal(source.purchases.interstateTaxCents,2400,'Espécie das entradas não altera crédito.');
  assert.equal(projectIcmsOperations(source,{salesRevenueCents:175000,regularPurchasesCents:20000}).available,false);
  const noIssuer=summarizeIcmsOperations({...data,issuerUf:'',purchaseIssuerUf:'',purchases:[],sales:[line('5102',10,'SP',{documentSpecies:'NFC-e'})]});
  assert.equal(noIssuer.sales.pendingLines,1,'A UF da empresa continua necessária.');
});

test('ICMS deduz devoluções por UF do débito e mantém serviços 8000 no custo',()=>{
  const original=input(),before=structuredClone(original),source=summarizeIcmsOperations(original);
  const result=projectIcmsOperations(source,{salesRevenueCents:270000,regularPurchasesCents:140000});
  assert.deepEqual(original,before);
  assert.equal(source.excludedServicePurchasesCents,60000);assert.equal(source.sourceRegularPurchasesCents,140000);
  assert.equal(source.purchases.totalBaseCents,80000);assert.equal(source.purchases.internalTaxCents,5400);assert.equal(source.purchases.interstateTaxCents,6000);
  assert.equal(source.salesReturns.totalBaseCents,30000);assert.equal(source.salesReturns.taxCents,4200);
  assert.deepEqual(Object.fromEntries(['grossDebitCents','returnDebitReductionCents','unflooredDebitCents','debitFloorAdjustmentCents','debitCents','purchaseCreditCents','potentialCents','usedCents','dueCents','balanceCents'].map(key=>[key,result[key]])),
    {grossDebitCents:42000,returnDebitReductionCents:4200,unflooredDebitCents:37800,debitFloorAdjustmentCents:0,debitCents:37800,purchaseCreditCents:11400,potentialCents:11400,usedCents:11400,dueCents:26400,balanceCents:0});
  assert.equal(result.available,true);assert.equal(2700-1400-result.dueCents/100,1036);
});

test('prefixos8000 e compras do Simples não geram crédito; devoluções reduzem o débito independentemente do comprador',()=>{
  const source=summarizeIcmsOperations({...input(),purchases:[
    ...['8000','8000002','8000102','8.000.999'].map(nature=>line(nature,100,'')),
    line('2102',200,'',{creditGroup:'OPTANTE'}),line('2202009',100,'SP',{creditGroup:'OPTANTE'}),line('1202',100,'MG',{creditGroup:undefined}),
    line('6202',500,'SP'),line('1901',600,'')
  ]});
  assert.equal(source.excludedServicePurchasesCents,40000);assert.equal(source.excludedSimplePurchasesCents,20000);
  assert.equal(source.purchases.totalBaseCents,0);assert.equal(source.purchases.pendingLines,0);
  assert.equal(source.salesReturns.taxCents,3000);assert.equal(source.salesReturns.totalBaseCents,20000);
  assert.equal(projectIcmsOperations(source,{salesRevenueCents:280000,regularPurchasesCents:40000}).available,true);
});

test('UF real define interna ou interestadual sem inferir geografia do prefixo da natureza',()=>{
  const source=summarizeIcmsOperations({...input(),sales:[line('6102',100,'MG'),line('5102',100,'sp')],
    purchases:[line('2102',100,'MG'),line('1102',100,'sp')]});
  assert.equal(source.sales.internalTaxCents,1800);assert.equal(source.sales.interstateTaxCents,1200);
  assert.equal(source.purchases.internalTaxCents,1800);assert.equal(source.purchases.interstateTaxCents,1200);
});

test('devolução integral não duplica benefício de ICMS e saldo excedente não aumenta resultado',()=>{
  const source=summarizeIcmsOperations({...input(),sales:[line('6102',1000,'SP')],purchases:[line('2202',200,'SP')]});
  const p=projectIcmsOperations(source,{salesRevenueCents:80000,regularPurchasesCents:0});
  assert.equal(p.grossDebitCents,12000);assert.equal(p.returnDebitReductionCents,2400);assert.equal(p.debitCents,9600);assert.equal(p.potentialCents,0);assert.equal(p.dueCents,9600);
  const complete=summarizeIcmsOperations({...input(),sales:[line('6102',1000,'SP')],purchases:[line('2202',1000,'SP'),line('2102',2000,'SP')]});
  const all=projectIcmsOperations(complete,{salesRevenueCents:0,regularPurchasesCents:200000});
  assert.equal(all.debitCents,0);assert.equal(all.usedCents,0);assert.equal(all.dueCents,0);assert.equal(all.balanceCents,24000);
});

test('crédito de compras excedente é limitado ao débito já reduzido pelas devoluções',()=>{
  const source=summarizeIcmsOperations({...input(),sales:[line('5102',1000)],purchases:[line('1202',200),line('1102',2000)]});
  const result=projectIcmsOperations(source,{salesRevenueCents:80000,regularPurchasesCents:200000});
  assert.equal(result.grossDebitCents,18000);
  assert.equal(result.returnDebitReductionCents,3600);
  assert.equal(result.debitCents,14400);
  assert.equal(result.potentialCents,36000);
  assert.equal(result.usedCents,14400);
  assert.equal(result.dueCents,0);
  assert.equal(result.balanceCents,21600);
});

test('devoluções maiores que vendas não geram crédito, mas as compras mantêm o crédito de CBS/IBS',()=>{
  const source=summarizeIcmsOperations({...input(),sales:[line('6102',1000,'SP')],purchases:[line('2202',2500,'SP'),line('2102',2000,'SP')]}),before=structuredClone(source);
  const p=projectIcmsOperations(source,{salesRevenueCents:-150000,regularPurchasesCents:200000});
  assert.equal(p.available,true);assert.equal(p.grossSalesCents,100000);assert.equal(p.grossDebitCents,12000);
  assert.equal(p.returnDebitReductionCents,30000);assert.equal(p.unflooredDebitCents,-18000);assert.equal(p.debitFloorAdjustmentCents,18000);assert.equal(p.debitCents,0);assert.equal(p.purchaseCreditCents,24000);
  assert.equal(p.potentialCents,24000);assert.equal(p.usedCents,0);assert.equal(p.dueCents,0);assert.equal(p.balanceCents,24000);
  const row=report(source),out=calculateMonthlySimulation(draft(),[row],[baselineMonth(row)],'sales');
  assert.equal(out.result.annualRevenue,-1500);assert(out.result.regimes.every(row=>row.available));
  const regime=out.result.regimes.find(row=>row.id==='actual');
  assert.equal(regime.dre.revenue,-1500);assert.equal(regime.dre.cmv,-2000);
  // O ICMS das compras é R$ 240, mesmo sem ICMS a recolher. (2.000 − 240) ÷ 1,105 = 1.592,76.
  assert.equal(Math.round((out.result.credits.cbs.potential+out.result.credits.ibs.potential)*100),16724);
  assert.equal(regime.dre.grossProfit,-3332.76);
  assert.equal(regime.dre.netProfit,-3332.76);
  assert.equal(regime.dre.cbsUsed,165.65);
  assert.equal(regime.dre.ibsUsed,1.59);
  assert.equal(regime.totalTaxes,-167.24);
  assert.equal(regime.dre.icmsUsed,0);assert.equal(regime.dre.icmsBalance,240);
  assert(out.result.warnings.some(row=>row.code==='icms-return-debit-floor'));
  assert.deepEqual(source,before);
});

test('ajuste com base reconstruída negativa gera alerta e débito zero, sem alterar receita ou créditos da origem',()=>{
  const source=fixture(),d=draft();d.values.salesRevenue=-1000;
  const p=projectIcmsOperations(source,{salesRevenueCents:-100000,regularPurchasesCents:140000});
  assert.equal(p.available,true);assert.equal(p.unflooredGrossSalesCents,-70000);assert.equal(p.grossSalesFloorApplied,true);
  assert.equal(p.debitCents,0);assert.equal(p.usedCents,0);assert.equal(p.dueCents,0);assert.equal(p.balanceCents,p.potentialCents);
  const result=calculateSimulation(d,null,null,null,source);
  assert(result.regimes.every(row=>row.available));assert(result.warnings.some(row=>row.code==='icms-sales-base-floor'));
  assert(result.regimes.every(row=>row.dre.sales===-12000));
});

test('ajuste manual de vendas pondera as bases brutas e não altera crédito dos documentos',()=>{
  const source=fixture(),before=structuredClone(source);
  for(const [net,debit,due] of [[300000,42000,30600],[240000,33600,22200]]){
    const p=projectIcmsOperations(source,{salesRevenueCents:net,regularPurchasesCents:190000});
    assert.equal(p.debitCents,debit);assert.equal(p.dueCents,due);assert.equal(p.potentialCents,11400);assert.equal(p.purchaseAdjustmentCents,50000);
  }
  assert.deepEqual(source,before);
});

test('ajuste ponderado não amplifica o arredondamento de impostos em notas de um ou três centavos',()=>{
  for(const amount of [.01,.03]){
    const source=summarizeIcmsOperations({...input(),sales:[line('5102',amount)],purchases:[]});
    const before=projectIcmsOperations(source,{salesRevenueCents:Math.round(amount*100),regularPurchasesCents:0});
    assert.equal(before.debitCents,amount===.01?0:1);
    const adjusted=projectIcmsOperations(source,{salesRevenueCents:100000,regularPurchasesCents:0});
    assert.equal(adjusted.debitCents,18000);
  }
});

test('UF de compra pendente afeta os créditos do Híbrido e os regimes de ICMS fora do DAS',()=>{
  const source=summarizeIcmsOperations({...input(),purchases:[line('2102',500,'')]}),d=draft();
  const result=calculateSimulation(d,null,null,null,source);
  assert.equal(result.regimes.find(row=>row.id==='pure').available,true);
  assert.equal(result.memory.find(row=>row.id==='group.regular.netBase').availability,'UNAVAILABLE');
  assert.equal(result.memory.find(row=>row.id==='hybrid.cbsIbsBase').unit,'currency','A UF da compra não altera a receita do Híbrido');
  for(const id of ['hybrid','presumed','actual']){
    const row=result.regimes.find(row=>row.id===id);assert.equal(row.available,false);assert.match(row.status,/sem UF/);
    assert.equal(row.margin,null);
  }
  assert.equal(result.memory.find(row=>row.id==='icms.potential').unit,'text');
  assert(result.warnings.some(row=>row.code==='icms-operations-pending'));
  assert.equal(result.simplesDiagnostic.available,true);
  const salesOnly=summarizeIcmsOperations({...input(),sales:[line('6102',3000,'')]});
  const salesPending=calculateSimulation(d,null,null,null,salesOnly);
  assert.equal(salesPending.regimes.find(row=>row.id==='hybrid').available,true,'O Híbrido usa a partilha do DAS quando só falta a UF da venda.');
  assert.equal(salesPending.memory.find(row=>row.id==='hybrid.cbsIbsBase').unit,'currency');
  assert.equal(salesPending.memory.find(row=>row.id==='regular.cbsIbsBase').availability,'UNAVAILABLE');
  assert.equal(salesPending.incomeTaxAssessment.regimes.presumed.available,false);
  d.icmsOutside=true;
  const outside=calculateSimulation(d,null,null,null,source);
  assert(outside.regimes.every(row=>!row.available));
  assert.equal(outside.simplesDiagnostic.available,false);assert.equal(outside.simplesDiagnostic.statusCode,'ICMS_OPERATIONS_PENDING');
  const empty=summarizeIcmsOperations({...input(),sales:[],purchases:[]});
  assert.equal(projectIcmsOperations(empty,{salesRevenueCents:10000,regularPurchasesCents:0}).missingSalesMix,true);
  assert.equal(projectIcmsOperations(empty,{salesRevenueCents:0,regularPurchasesCents:0}).available,true);
});

test('motor abate ICMS uma vez e mantém todos os custos8000',()=>{
  const raw=draftToInput(draft(),null,null,null,fixture());
  raw.rates.cbs=0;raw.rates.ibs=0;
  for(const group of Object.values(raw.credits)){group.cbsRate=0;group.ibsRate=0;}
  const result=calculateTax(raw),presumed=result.regimes.find(row=>row.id==='presumed');
  assert.equal(result.credits.icms.debit/12,378);assert.equal(result.credits.icms.potential/12,114);
  assert.equal(presumed.dre.cmv/12,-1400);assert.equal(presumed.dre.icmsNet/12,-264);assert.equal(presumed.dre.preTax/12,1036);
  assert.equal(presumed.dre.icmsUsed/12,114);
  assert.equal(result.memory.find(row=>row.id==='icms.purchaseCredit').value/12,114);
  assert.equal(result.memory.find(row=>row.id==='icms.returnDebitReduction').value/12,42);
  assert.equal(result.memory.find(row=>row.id==='icms.salesGrossDebit').value/12,420);
  assert.equal(result.memory.find(row=>row.id==='icms.debitBeforeFloor').value/12,378);
  assert.equal(result.memory.find(row=>row.id==='icms.returnCredit'),undefined);
  assert.equal(result.memory.find(row=>row.id==='icms.excludedServices').value/12,600);
});

test('mensal e anual somam créditos por competência e preservam fonte e ajustes',()=>{
  const jan=report(),feb=report({...fixture(),sourceMonth:'2026-02'}),reports=[jan,feb],before=structuredClone(reports);
  const computed=calculateMonthlySimulation(draft(),reports,reports.map(row=>baselineMonth(row)),'sales');
  assert.equal(computed.result.credits.icms.debit,756);assert.equal(computed.result.credits.icms.potential,228);assert.equal(computed.result.credits.icms.due,528);
  assert.equal(computed.result.memory.find(row=>row.id==='icms.purchaseCredit').value,228);
  assert.equal(computed.result.memory.find(row=>row.id==='icms.returnDebitReduction').value,84);
  assert.equal(computed.result.monthlyResults[0].result.regimes.find(row=>row.id==='presumed').dre.icmsNet,-264);
  // Em cada competência, R$ 3.000 de vendas menos R$ 300 de devoluções.
  // ICMS da saída após devoluções = 420 − 42; crédito de compra de 114 não reduz essa exclusão.
  for(const month of computed.result.monthlyResults){
    assert.equal(month.result.memory.find(item=>item.id==='regular.cbsIbsBase').value,2101.36);
    // R$ 1.400 de compras − R$ 114 de ICMS das operações internas e interestaduais, divididos por 1,105.
    assert.equal(month.result.memory.find(item=>item.id==='group.regular.netBase').value,1163.80);
    for(const {id,dre} of month.result.regimes){
      assert.equal(dre.cbsUsed,id==='pure'?0:121.04);
      assert.equal(dre.ibsUsed,id==='pure'?0:1.16);
    }
    for(const regime of month.result.regimes.filter(item=>item.id==='presumed'||item.id==='actual')){
      assert.equal(regime.dre.cbsDebit,-218.54);
      assert.equal(regime.dre.ibsDebit,-2.10);
    }
  }
  assert.deepEqual(reports,before);
  const bad=structuredClone(reports);bad[1].icmsOperations.sourceMonth='2026-03';
  assert.throws(()=>calculateMonthlySimulation(draft(),bad,bad.map(row=>baselineMonth(row)),'sales'),/composição de ICMS/);
  const mixed=structuredClone(reports);delete mixed[1].icmsOperations;
  assert.throws(()=>calculateMonthlySimulation(draft(),mixed,mixed.map(row=>baselineMonth(row)),'sales'),/Composição de ICMS/);
});

test('conferência e exportações mostram devolução no débito, somente compras no crédito e mantêm o líquido',()=>{
  const source=fixture(),d=draft(),engineInput=draftToInput(d,null,null,null,source),result=calculateTax(engineInput);
  const p=buildDrePresentation({result,engineInput,calendar:buildMonthlyDre(result,2027)});
  const row=key=>p.icmsReconciliation.rows.find(item=>item.key===key);
  assert.deepEqual(p.icmsReconciliation.rows.map(item=>item.key),['icms.debit','icms.salesGrossDebit','icms.returnDebitReduction','icms.potential','icms.purchaseCredit','icms.used','icms.due','icms.balance']);
  assert.equal(row('icms.salesGrossDebit').monthlyValues.actual[0],420);
  assert.equal(row('icms.returnDebitReduction').monthlyValues.actual[0],-42);
  assert.equal(row('icms.debit').monthlyValues.actual[0],378);
  assert.equal(row('icms.purchaseCredit').monthlyValues.actual[0],114);
  assert.equal(row('icms.potential').monthlyValues.actual[0],114);
  assert.equal(row('icms.due').monthlyValues.actual[0],264);
  assert.equal(row('icms.returnCredit'),undefined);
  const csv=buildDreCsv({presentation:p,period:'complete',year:2027});
  const html=renderDrePrintDocument({presentation:p,period:'complete',year:2027});
  assert.match(csv,/Devoluções deduzidas do ICMS débito/);
  assert.match(html,/data-dre-row="icms.returnDebitReduction"/);
  assert.doesNotMatch(html,/data-dre-row="icms.returnCredit"/);
});

test('consolidado soma o mínimo zero por competência e informa o ajuste por excesso de devoluções',()=>{
  const jan=report(),feb=report(summarizeIcmsOperations({...input(),sourceMonth:'2026-02',sales:[line('6102',1000,'SP')],purchases:[line('2202',2500,'SP'),line('2102',2000,'SP')]}));
  const reports=[jan,feb],computed=calculateMonthlySimulation(draft(),reports,reports.map(row=>baselineMonth(row)),'sales');
  const result=computed.result,p=buildDrePresentation({result,engineInput:computed.engineInput,calendar:buildMonthlyDre(result,2027)});
  const row=key=>p.icmsReconciliation.rows.find(item=>item.key===key);
  assert.equal(row('icms.salesGrossDebit').values.actual,540);
  assert.equal(row('icms.returnDebitReduction').values.actual,-342);
  assert.equal(row('icms.debitFloorAdjustment').values.actual,180);
  assert.equal(row('icms.debit').values.actual,378);
  assert.equal(row('icms.purchaseCredit').values.actual,354);
  assert.equal(row('icms.used').values.actual,114);
  assert.equal(row('icms.due').values.actual,264);
  assert.equal(row('icms.balance').values.actual,240);
});

test('competência sem devolução não apresenta zero negativo na conferência ou no CSV',()=>{
  const jan=report(),feb=report(summarizeIcmsOperations({...input(),sourceMonth:'2026-02',purchases:[]}));
  const reports=[jan,feb],computed=calculateMonthlySimulation(draft(),reports,reports.map(row=>baselineMonth(row)),'sales');
  const result=computed.result,p=buildDrePresentation({result,engineInput:computed.engineInput,calendar:buildMonthlyDre(result,2027)});
  const row=p.icmsReconciliation.rows.find(item=>item.key==='icms.returnDebitReduction');
  assert.equal(Object.is(row.monthlyValues.actual[1],-0),false);
  assert.equal(row.monthlyValues.actual[1],0);
  const csv=buildDreCsv({presentation:p,period:'complete',year:2027});
  const detail=csv.split('\r\n').find(line=>line.includes('Lucro Real')&&line.includes('Devoluções deduzidas do ICMS débito'));
  assert(detail);
  assert(!detail.includes('-0,00'));
});

test('composição pendente em um mês não produz total anual confirmado nem memória fiscal numérica',()=>{
  const jan=report(),source=summarizeIcmsOperations({...input(),sourceMonth:'2026-02',purchases:[line('2102',500,'')]}),feb=report(source);
  for(const reports of [[jan,feb],[feb,jan]]){
    const computed=calculateMonthlySimulation(draft(),reports,reports.map(row=>baselineMonth(row)),'sales');
    assert.equal(computed.result.regimes.find(row=>row.id==='presumed').available,false);
    assert.equal(computed.result.memory.find(row=>row.id==='icms.potential').unit,'text');
    assert.match(computed.result.memory.find(row=>row.id==='icms.potential').formula,/ICMS pendente/);
  }
});

test('contratos de crédito são estritos e não podem ser injetados no rascunho',()=>{
  const source=fixture();
  for(const mutate of [s=>s.interstateRatePercent=18,s=>s.version='OTHER',s=>s.sales.totalBaseCents++,s=>s.purchases.taxCents++,s=>s.issuerUf='XX',s=>s.untrusted=1,
    s=>{s.issuerUf='';s.purchaseIssuerUf='';},s=>s.sales.eligibleLines=0,
    s=>{s.sales.internalTaxCents=s.sales.internalBaseCents;s.sales.taxCents=s.sales.internalTaxCents+s.sales.interstateTaxCents;}]){
    const invalid=structuredClone(source);mutate(invalid);assert.throws(()=>parseIcmsOperations(invalid));
  }
  assert.equal(draftToInput({...draft(),icmsOperations:source}),null);
  assert.equal(draftToInput(draft(),null,null,null,{...source,interstateRatePercent:7}),null);
  const raw=draftToInput(draft(),null,null,null,source);raw.rates.icms=.2;
  assert.throws(()=>calculateTax(raw),/diverge/);
});

test('saldo zerado em mês só com devolução não cria venda sem UF',()=>{
  const source=summarizeIcmsOperations({...input(),sales:[],purchases:[line('1202',25),line('1102',100)]});
  const project=salesRevenueCents=>projectIcmsOperations(source,{salesRevenueCents,regularPurchasesCents:10000});
  const zero=project(0);
  assert.equal(zero.available,true);
  assert.equal(zero.grossSalesCents,0);
  assert.equal(zero.debitCents,0);
  assert.equal(zero.returnDebitReductionCents,450);
  assert.equal(zero.purchaseCreditCents,1800);
  assert.equal(project(1).available,false);
  assert.equal(project(-2500).available,true);
});
