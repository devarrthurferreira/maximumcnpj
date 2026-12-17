import test from 'node:test';
import assert from 'node:assert/strict';
import {selectOperationMonths,aggregateOperationAudit} from '../src/simulation-monthly-source.ts';
import {baselineMonth,calculateMonthlySimulation,monthlyProjection} from '../public/simulator-monthly.js';
import {DIFAL_OPT_IN_VERSION,DIFAL_VERSION} from '../src/difal.ts';
import {JAN_SEP_POLICY} from '../public/analysis-period.js';
import {buildSimulationRbt12Schedule} from '../public/simulator-rbt12.js';
import {OPERATION_CATALOG_VERSION} from '../src/operation-catalog.ts';
import {rentalIssRefreshPending,rentalIssVersionForSource,regularIssVersionForSource} from '../src/rental-iss-refresh.ts';
import {REGULAR_ISS_POLICY_VERSION,RENTAL_ISS_POLICY_VERSION} from '../public/simulator-engine.js';

const row=(natureCode:string,totalCents:number,extra:Record<string,unknown>={})=>({natureCode,totalCents,serviceDate:'2026-01-15',
  document:'12345678900',documentKind:'CPF',cnpj:'',valid:false,recipientUf:'SP',description:'Descrição não classifica operação',...extra});
const report=(rows:any[],statuses:Map<string,unknown>=new Map())=>({rows,statuses});

// The imported V1 classification is frozen. Only the managerial selection changes.
const importedSale=(natureCode:string,rawNatureCode:string,totalCents:number,serviceDate='2026-01-15')=>
  row(natureCode,totalCents,{rawNatureCode,serviceDate,natureOperation:'VENDA',operation:'VENDA',
    operationVersion:OPERATION_CATALOG_VERSION,documentSpecies:'NFE',balanceCents:totalCents});

test('somente a fonte autorizada fornece a referência de saída por competência, inclusive mês sem venda elegível',()=>{
  const sales=report([row('6108',12345),row('6108',55555,{documentSpecies:'NFC-e'}),row('6551',10000),
    row('6108',20000,{serviceDate:'2026-02-01',recipientUf:'MG'})]);
  const purchases=report([row('1102',100),row('1102',200,{serviceDate:'2026-02-01'})]);
  const normal=selectOperationMonths(purchases,sales,'MG')!;
  const optIn=selectOperationMonths(purchases,sales,'MG','MG',{outgoingDifalEligible:true})!;
  assert.deepEqual(normal.map(m=>[m.difal.version,m.difal.amountCents,m.outgoingDifalEligible]),
    [[DIFAL_VERSION,0,undefined],[DIFAL_VERSION,0,undefined]]);
  assert.deepEqual(optIn.map(m=>[m.difal.version,m.difal.amountCents,m.outgoingDifalEligible]),
    [[DIFAL_OPT_IN_VERSION,1235,true],[DIFAL_OPT_IN_VERSION,0,true]]);
});
test('imobilizado 5551, 001 e 002 fica fora da DRE e permanece no total original das saídas',()=>{
  const purchases=report([row('1102',1000),row('1202',500)]);
  const codes=['5551','5.551','5551.001','5551.002','5.551.001','5.551.002','5551001','5551002'];
  const sales=report([...codes.map(code=>importedSale('5551',code,10001)),
    importedSale('5102','5102',20000),row('9000',3000,{rawNatureCode:'9000'})]);
  const before=structuredClone(sales);
  const months=selectOperationMonths(purchases,sales,'MG','MG',{periodPolicy:JAN_SEP_POLICY})!;
  const [month]=months,audit=aggregateOperationAudit(months);
  assert.equal(month.salesLines,10);
  assert.equal(audit.reportSalesCents,103008);
  assert.equal(audit.reportSalesGrossCents,103008);
  assert.equal(audit.excludedSalesCents,80008);
  assert.equal(audit.unknownSalesLines,0);
  const assets=audit.natures.find(item=>item.side==='SALES'&&item.natureCode==='5551')!;
  assert.equal(assets.operation,'OUTRAS');
  assert.equal(assets.lines,8);
  assert.equal(assets.salesCents,0);
  assert.equal(assets.excludedCents,80008);
  assert.equal(month.fields.salesCpfCents,19500);
  assert.equal(month.fields.serviceRevenueCents,3000);
  assert.equal(month.icmsOperations.sales.totalBaseCents,20000);
  assert.equal(month.commercialComposition!.revenue.totalCents,22500);
  assert.equal(monthlyProjection(months).totals.sales.totalCents,22500);
  const schedule=buildSimulationRbt12Schedule(null,months);
  assert.equal(schedule.rows[0].rbt12Cents,22500);
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:null,
    values:{salesRevenue:0,serviceRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}};
  const calc=calculateMonthlySimulation(draft,months,[baselineMonth(month)],'synthetic-assets',schedule);
  assert.equal(calc.result.annualRevenue,225);
  for(const regime of calc.result.regimes.filter(item=>item.available)){
    assert.equal(regime.dre.sales,195);
    assert.equal(regime.dre.services,30);
    assert.equal(regime.dre.revenue,225);
  }
  assert.deepEqual(sales,before);
});

test('5551.003, 6551 e 7551 continuam como vendas mesmo quando há 5551 excluído na mesma competência',()=>{
  const feb='2026-02-15';
  const purchases=report([row('1102',100),row('1102',200,{serviceDate:feb})]);
  const sales=report([importedSale('5551','5551.003',1000),importedSale('5551','5551.001',2000),
    importedSale('6551','6551',3000),importedSale('7551','7551',4000),importedSale('5551','5551.002',5000,feb)]);
  const months=selectOperationMonths(purchases,sales,'MG')!;
  assert.deepEqual(months.map(m=>m.fields.salesCpfCents),[8000,0]);
  assert.deepEqual(months.map(m=>m.fields.serviceRevenueCents),[0,0]);
  const audit=aggregateOperationAudit(months);
  assert.equal(audit.reportSalesCents,15000);
  assert.equal(audit.excludedSalesCents,7000);
  assert.equal(audit.grossSalesCents,8000);
  const split=audit.natures.filter(item=>item.side==='SALES'&&item.natureCode==='5551');
  assert.equal(split.length,2);
  assert.equal(split.find(item=>item.operation==='OUTRAS')!.excludedCents,7000);
  assert.equal(split.find(item=>item.operation==='VENDA')!.salesCents,1000);
});

test('espécie da saída chega ao ICMS e sinaliza vendas antigas sem identificar NFC-e',()=>{
  const sales=report([row('5102',10000,{documentSpecies:'NFC-e'}),row('6102',20000,{documentSpecies:'NFE'}),row('5102',3000)]);
  const purchases=report([row('1102',100,{recipientUf:'MG'})]);
  const month=selectOperationMonths(purchases,sales,'MG')![0];
  assert.deepEqual(month.salesSpecies,{version:'SALES_SPECIES_V1',nfceLines:1,nfceBaseCents:10000,missingLines:1,missingBaseCents:3000});
  assert.equal(month.icmsOperations.sales.internalTaxCents,1800);
  assert.equal(month.icmsOperations.sales.interstateTaxCents,2760);
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:100000,values:{salesRevenue:0,serviceRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}};
  const calculated=calculateMonthlySimulation(draft,[month],[baselineMonth(month)],'synthetic-sales');
  assert.equal(calculated.result.credits.icms.debit,45.60);
  assert.equal(calculated.result.warnings.some(item=>item.code==='sales-species-missing'),false);
  assert.equal(calculated.result.memory.find(item=>item.id==='icms.nfceSales')!.value,100);
  assert.equal(sales.rows[0].recipientUf,'SP');
});

test('compras e serviços 8000 entram uma vez no custo de cada grupo do Simples',()=>{
  const optant={document:'00000000000191',cnpj:'00000000000191',documentKind:'CNPJ',valid:true,recipientUf:'MG'};
  const regular={document:'11222333000181',cnpj:'11222333000181',documentKind:'CNPJ',valid:true,recipientUf:'MG'};
  const statuses=new Map([['00000000000191','OPTANTE'],['11222333000181','NAO_OPTANTE']]);
  const purchases=report([row('1102',4000,optant),row('8000002',6000,optant),row('2102',5000,regular),
    row('8000102',7000,regular),row('1202',2000,optant)],statuses);
  const sales=report([row('5102',100000,optant)],statuses),before=structuredClone({purchases,sales});
  const month=selectOperationMonths(purchases,sales,'MG')![0];
  assert.equal(month.fields.purchasesOptantCents,10000);
  assert.equal(month.fields.purchasesNonOptantCents,12000);
  assert.equal(month.operationAudit.purchaseGoodsCents,9000);
  assert.equal(month.operationAudit.purchaseServicesCents,13000);
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:100000,
    values:{salesRevenue:0,serviceRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}};
  const calculated=calculateMonthlySimulation(draft,[month],[baselineMonth(month)],'synthetic-sales');
  for(const regime of calculated.result.regimes.filter(item=>item.available)){
    assert.equal(regime.dre.cmvSimple,-100);
    assert.equal(regime.dre.cmvRegular,-120);
  }
  assert.deepEqual({purchases,sales},before);
});

test('catálogo seleciona receita e compras, devolução de venda vem somente de compras e conserva auditoria dos relatórios',()=>{
  const purchases=report([row('1102009',40000),row('8000002',10000),row('1202999',5000),row('1901',9000),
    row('2102',3000,{recipientUf:''}),row('1102',5000,{recipientUf:'MG'}),
    row('8000102',10001,{serviceDate:'2026-02-15'}),row('8888',500,{serviceDate:'2026-02-15'})]);
  const sales=report([row('5103009',100000,{operation:'OUTRAS'}),row('900001',20000),row('6202',9000,{balanceCents:-9000}),
    row('5901',7000,{description:'VENDA'}),row('7777',1000,{description:'VENDA'}),row('6102',20000,{serviceDate:'2026-02-28'})]);
  const before=structuredClone({purchases,sales});
  const months=selectOperationMonths(purchases,sales,'MG')!;
  assert.equal(months.length,2);assert(months.every(month=>month.operationVersion===OPERATION_CATALOG_VERSION));
  assert.deepEqual(months[0].fields,{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:95000,purchasesOptantCents:0,purchasesNonOptantCents:58000,serviceRevenueCents:20000});
  assert.equal(months[1].fields.purchasesNonOptantCents,10001);
  assert.deepEqual(months[0].anticipation,{version:'ICMS_ANTICIPATION_V5',ratePercent:7.32,issuerUf:'MG',eligibleLines:0,baseCents:0,amountCents:0,pendingLines:0});
  assert.equal(months[1].anticipation.amountCents,0);assert.equal(months[1].anticipation.pendingLines,0);
  assert.equal(months[0].difal.amountCents,0,'A saída está desativada sem alterar a seleção de receita pelo catálogo.');
  assert.equal(months[0].difal.eligibleLines,0);
  const audit=aggregateOperationAudit(months),projection=monthlyProjection(months);
  assert.equal(projection.totals.sales.totalCents,135000);assert.equal(projection.totals.purchases.totalCents,68001);
  assert.equal(audit.reportSalesCents,139000);assert.equal(audit.reportSalesGrossCents,157000);assert.equal(audit.reportSalesBalanceAdjustmentCents,-18000);
  assert.equal(audit.reportPurchasesCents,82501);assert.equal(audit.salesReturnsCents,5000);
  assert.equal(audit.excludedSalesCents,17000);assert.equal(audit.excludedPurchaseCents,9500);
  assert.equal(audit.unknownSalesLines,1);assert.equal(audit.unknownPurchaseLines,1);
  assert.equal(audit.natures.find(item=>item.side==='SALES'&&item.natureCode==='6202')!.excludedCents,9000);
  assert.equal(audit.natures.find(item=>item.side==='PURCHASES'&&item.natureCode==='1202')!.salesReturnsCents,5000);
  assert.equal(audit.natures.find(item=>item.natureCode==='8000')!.purchasesCents,20001);
  assert.deepEqual({purchases,sales},before,'Seleção não altera linhas ou enquadramentos congelados.');
});

test('devoluções mantêm CPF e enquadramento consultado, sem converter ausência fiscal em negativa',()=>{
  const optant={document:'00000000000191',cnpj:'00000000000191',documentKind:'CNPJ',valid:true};
  const pending={document:'11222333000181',cnpj:'11222333000181',documentKind:'CNPJ',valid:true};
  const statuses=new Map([['00000000000191','OPTANTE'],['11222333000181','NAO_CONFIRMADO']]);
  const purchases=report([row('1202',3000,optant),row('2202',2000,pending),row('8000',1000,pending)],statuses);
  const sales=report([row('5102',20000,optant),row('5102',10000),row('5102',5000,pending)],statuses);
  const month=selectOperationMonths(purchases,sales,'MG')![0];
  assert.equal(month.fields.salesOptantCents,17000);assert.equal(month.fields.salesNonOptantCents,3000);
  assert.equal(month.fields.salesCpfCents,10000);assert.equal(month.fields.purchasesNonOptantCents,1000);
  assert.equal(month.anticipation.amountCents,0);assert.equal(month.anticipation.eligibleLines,0);
  assert.equal(month.difal.amountCents,0);assert.equal(month.difal.eligibleLines,0);
  assert.equal(statuses.get('11222333000181'),'NAO_CONFIRMADO');
  assert.throws(()=>selectOperationMonths({...purchases,statuses:new Map()},sales,'MG'),(error:any)=>error.code==='SIMULATION_MONTHS');
});

test('CPF fica excluído e CNPJ pode gerar antecipação ou pendência de UF; custos conservados',()=>{
  const purchases=report([
    row('2102',10000),row('8000102',20000,{document:'123.456.789-00',recipientUf:''}),
    row('2102',30000,{document:'00000000000191',cnpj:'00000000000191',documentKind:'CNPJ',valid:true,recipientUf:''}),
    ...['123456789012','','12345'].map(document=>row('2102',1000,{document,documentKind:'INVALID',recipientUf:''})),
    row('2102',2000,{recipientUf:''}),row('2102',4000,{recipientUf:'MG'}),row('2202',500)
  ],new Map([['00000000000191','OPTANTE']]));
  const month=selectOperationMonths(purchases,report([row('6102',100000)]),'MG')![0];
  assert.equal(month.fields.purchasesOptantCents+month.fields.purchasesNonOptantCents,69000);
  assert.equal(month.fields.salesCpfCents,99500);
  assert.deepEqual(month.anticipation,{version:'ICMS_ANTICIPATION_V5',ratePercent:7.32,issuerUf:'MG',eligibleLines:0,baseCents:0,amountCents:0,pendingLines:1});
  assert.equal(month.difal.amountCents,0);
});

test('natureza ausente bloqueia cálculo novo; UFs ausentes afetam somente impostos ativos',()=>{
  for(const nature of ['',undefined,'12']){
    const purchases=report([row('1102',1000,{natureCode:nature})]);
    assert.throws(()=>selectOperationMonths(purchases,report([row('5102',10000)]),'MG'),(error:any)=>error.status===409&&error.code==='SIMULATION_OPERATIONS');
  }
  const month=selectOperationMonths(report([row('1102',1000)]),report([row('5102',10000)]))![0];
  assert.equal(month.anticipation.pendingLines,0);assert.equal(month.anticipation.amountCents,0);
  assert.equal(month.difal.pendingLines,0);assert.equal(month.difal.amountCents,0);
});


test('Saída desativada conserva receita; entrada com CNPJ exclui CPF, arredonda por linha e usa UFs próprias',()=>{
  const numeric={document:'00.000.000/0001-91',cnpj:'00000000000191',documentKind:'CNPJ',valid:true};
  const alpha={document:'12.abc.345/01de-35',cnpj:'12ABC34501DE35',documentKind:'CNPJ',valid:true};
  const statuses=new Map([['00000000000191','OPTANTE'],['12ABC34501DE35','NAO_CONFIRMADO']]);
  const purchases=report([row('2102',10000),row('2102',20000,numeric),row('8000102',30000,alpha),row('2102',7,alpha),row('2102',7,alpha),
    row('2102',1000,{...numeric,recipientUf:'MG'}),row('2202',5000,numeric)],statuses);
  const sales=report([row('6102',10000),row('5103',20000,numeric),row('6102',30000,alpha),
    row('6102',1000,{...numeric,recipientUf:'MG'}),row('9000',5000,alpha)],statuses);
  const month=selectOperationMonths(purchases,sales,'MG')![0];
  assert.deepEqual(month.anticipation,{version:'ICMS_ANTICIPATION_V5',ratePercent:7.32,issuerUf:'MG',eligibleLines:3,baseCents:20014,amountCents:1466,pendingLines:0});
  assert.equal(month.fields.purchasesOptantCents+month.fields.purchasesNonOptantCents,61014,'Serviço 8000 continua nos custos de compras.');
  assert.deepEqual(month.difal,{version:'DIFAL_ESTIMATE_V6',ratePercent:10,issuerUf:'MG',eligibleLines:0,baseCents:0,amountCents:0,pendingLines:0});
  assert.equal(month.fields.salesOptantCents,16000,'Devolução reduz a receita, sem entrar na base do imposto de compras.');
  assert.equal(statuses.get('12ABC34501DE35'),'NAO_CONFIRMADO','Elegibilidade documental não modifica o enquadramento capturado.');
  const pending=selectOperationMonths(purchases,sales,'MG','')![0];
  assert.equal(pending.anticipation.pendingLines,4);assert.equal(pending.anticipation.amountCents,0);
  assert.equal(pending.difal.amountCents,0);
});


test('locação 90005, 90005.001 e 90005.002 não sofre ISS, mas segue na receita de serviços',()=>{
  const purchases=report([row('1102',100)]);
  const sales=report([row('9000',10000),row('90005',20000),row('90005.001',30000),row('90005.002',40000)]);
  const month=selectOperationMonths(purchases,sales,'MG')![0];
  assert.equal(month.fields.serviceRevenueCents,100000);
  assert.equal(month.issExemptRentalCents,90000);
  assert.equal(rentalIssVersionForSource({monthlyReports:[month]}),RENTAL_ISS_POLICY_VERSION);
  assert.equal(rentalIssRefreshPending({rentalIssPolicyVersion:'OLD'}, {monthlyReports:[month]}),true);
  assert.equal(rentalIssRefreshPending({rentalIssPolicyVersion:RENTAL_ISS_POLICY_VERSION}, {monthlyReports:[month]}),false);
  assert.equal(rentalIssRefreshPending({rentalIssPolicyVersion:'OLD'}, {monthlyReports:[{issExemptRentalCents:0}]}),false);
  assert.equal(rentalIssRefreshPending({rentalIssPolicyVersion:'OLD'}, {monthlyReports:[{}]}),false);
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:100000,
    values:{salesRevenue:0,serviceRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}};
  const calc=calculateMonthlySimulation(draft,[month],[baselineMonth(month)],'rental-nature');
  assert.equal(calc.result.annualRevenue,1000);
  assert.equal(calc.result.rentalIssPolicyVersion,RENTAL_ISS_POLICY_VERSION);
  assert.equal(calc.result.monthlyResults[0].engineInput.issExemptRentalRevenue,900);
  for(const regime of calc.result.regimes.filter(x=>x.available))assert.equal(regime.dre.services,1000);
  const tooLow=baselineMonth(month);tooLow.values.serviceRevenue=500;
  assert.throws(()=>calculateMonthlySimulation(draft,[month],[tooLow],'rental-nature'),/locação/);
});

test('relatório legado 9000 sem código completo sinaliza reimportação antes de isentar ISS',()=>{
  const purchases=report([row('1102',100)]);
  const sales=report([row('9000',10000),row('9000',20000,{rawNatureCode:'90005.001',issExemptRental:true})]);
  const month=selectOperationMonths(purchases,sales,'MG')![0];
  assert.equal(month.fields.serviceRevenueCents,30000);
  assert.equal(month.issExemptRentalCents,20000);
  assert.equal(month.unverifiedRentalNatureLines,1);
  assert.equal(rentalIssVersionForSource({monthlyReports:[month]}),RENTAL_ISS_POLICY_VERSION);
});

import {fiscalEvidence,ISSUANCE_POLICY} from '../src/issuance-purchases.ts';
import {issuanceRegimeSelection} from '../public/regime-selection.js';

const fiscalPurchase=(nature:string,cents:number,uf='')=>row(nature,cents,{
  document:'11222333000181',cnpj:'11222333000181',valid:true,documentKind:'CNPJ',recipientUf:uf});
function comparisonFixture(lines:any[],purchaseUf='MG',status='NAO_OPTANTE'){
  const purchases=report(lines,new Map([['11222333000181',status]]));
  const frozen=structuredClone(purchases);
  const sales=report([row('5102',110500,{recipientUf:'MG',documentSpecies:'NFE'})]);
  const original=selectOperationMonths(purchases,sales,'MG',purchaseUf)![0];
  const month=selectOperationMonths(purchases,sales,'MG',purchaseUf,{reviewPurchases:true})![0];
  assert.deepEqual(fiscalEvidence(month),original,'A nova regra deve preservar a evidência da confirmação fiscal');
  assert.deepEqual(purchases,frozen,'A origem é somente leitura');
  assert.deepEqual(month.fields,original.fields);
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:120000,regimeSelection:issuanceRegimeSelection({version:'REGIME_SELECTION_V1',selected:['pure']}),
    values:{salesRevenue:0,serviceRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0,financialIncome:0,financialExpenses:0}};
  const {result}=calculateMonthlySimulation(draft,[month],[baselineMonth(month)],'synthetic-document');
  assert.deepEqual(result.regimes.map((item:any)=>item.id),['pure','hybrid','presumed','actual']);
  for(const regime of result.regimes){
    assert.equal(regime.available,true,regime.status);
    assert.equal(Math.round(-regime.dre.cmv*100),month.fields.purchasesOptantCents+month.fields.purchasesNonOptantCents);
  }
  for(const key of ['cbsUsed','ibsUsed'])assert.equal(new Set(result.regimes.slice(1).map((r:any)=>r.dre[key])).size,1);
  return {month,original,warnings:result.warnings.map((w:any)=>w.code)};
}

test('emissão distingue CFOP 1 e 2 sem inventar UF e arredonda o ICMS e a antecipação por lançamento',()=>{
  const {original,month,warnings}=comparisonFixture([fiscalPurchase('1102',10000),fiscalPurchase('2352',7),fiscalPurchase('2102',7),fiscalPurchase('2102',1000,'MG')]);
  assert.equal(original.icmsOperations.purchases.pendingLines,3);
  assert.equal(month.purchaseReview?.version,ISSUANCE_POLICY);
  assert.equal(month.icmsOperations.purchases.pendingLines,0);
  assert.equal(month.icmsOperations.purchases.internalBaseCents,11000);
  assert.equal(month.icmsOperations.purchases.interstateBaseCents,14);
  assert.equal(month.icmsOperations.purchases.taxCents,1982);
  assert.equal(month.anticipation.amountCents,2);
  assert.equal(month.anticipation.pendingLines,0);
  assert(warnings.includes('icms-purchase-estimate'));
  assert(!warnings.includes('icms-operations-pending'));
});

test('emissão separa importações com ou sem UF nacional sem duplicar o custo ou presumir ICMS',()=>{
  const {month,warnings}=comparisonFixture([fiscalPurchase('3101',17000),fiscalPurchase('3128',11000,'RJ'),
    row('3128',5000,{recipientUf:'MG'}),fiscalPurchase('1101',900,'MG'),fiscalPurchase('8000',2550)]);
  assert.deepEqual(month.purchaseReview?.imports,{lines:3,baseCents:33000});
  assert.equal(month.icmsOperations.purchases.totalBaseCents,900);
  assert.equal(month.icmsOperations.purchases.taxCents,162);
  assert.equal(month.icmsOperations.sourceRegularPurchasesCents,36450);
  assert.equal(month.anticipation.amountCents,0);
  assert(warnings.includes('icms-purchase-review'));
  assert(!warnings.includes('icms-purchase-estimate'));
});

test('mantém os critérios de optante, CPF e serviços e destaca o que não puder estimar',()=>{
  const optant=comparisonFixture([fiscalPurchase('2102',10000)],'MG','OPTANTE').month;
  assert.equal(optant.anticipation.amountCents,732);
  assert.equal(optant.icmsOperations.purchases.taxCents,0);
  const other=comparisonFixture([row('2102',10000,{recipientUf:''}),fiscalPurchase('8000',9000)]);
  assert.equal(other.month.anticipation.amountCents,0);
  assert.equal(other.month.icmsOperations.purchases.taxCents,1200);
  const unresolved=comparisonFixture([fiscalPurchase('2102',10000,'SP')],'');
  assert(unresolved.warnings.includes('icms-purchase-unresolved'));
  assert.equal(unresolved.month.icmsOperations.purchases.taxCents,0);
  assert.equal(unresolved.month.anticipation.amountCents,0);
  const valid=comparisonFixture([fiscalPurchase('2102',10000,'RJ')]);
  assert.deepEqual(valid.month,valid.original);
  assert(!valid.warnings.some((code:string)=>code.startsWith('icms-purchase-')));
});

test('9005002 recupera a receita original sem elevar o ISS nos quatro regimes',()=>{
  const purchases=report([row('1102',0)]);
  const service=row('9000',3373202,{rawNatureCode:'9000.001',issExemptRental:false});
  const rental=row('9005',13518596,{rawNatureCode:'9005002',operation:'OUTRAS',natureOperation:'NAO_CLASSIFICADA',issExemptRental:false});
  const options={periodPolicy:JAN_SEP_POLICY};
  const mixed=report([service,rental]),before=structuredClone(mixed);
  const legacy=selectOperationMonths(purchases,mixed,'MG','MG',{...options,legacyRentalSales:true})![0];
  assert.equal(legacy.fields.serviceRevenueCents,3373202);
  assert.equal(legacy.operationAudit.excludedSalesCents,13518596);
  assert.equal(legacy.commercialComposition!.revenue.totalCents,3373202);
  const [month]=selectOperationMonths(purchases,mixed,'MG','MG',options)!;
  assert.deepEqual(mixed,before);
  assert.equal(month.fields.serviceRevenueCents,16891798);
  assert.equal(month.issExemptRentalCents,13518596);
  assert.equal(month.operationAudit.excludedSalesCents,0);
  assert.equal(month.operationAudit.reportSalesCents,16891798);
  assert.equal(month.operationAudit.serviceSalesCents,16891798);
  assert.equal(month.icmsOperations.sales.totalBaseCents,0);
  assert.equal(month.commercialComposition!.revenue.totalCents,16891798);
  assert.equal(buildSimulationRbt12Schedule(null,[month]).rows[0].rbt12Cents,16891798);
  const fresh=selectOperationMonths(purchases,report([service,row('9005',13518596,{rawNatureCode:'9005.002',issExemptRental:true})]),'MG','MG',options)![0];
  assert.deepEqual(fresh,month);
  const onlyRental=selectOperationMonths(purchases,report([row('9005002',13518596)]),'MG','MG',options)![0];
  for(const icmsOutside of [false,true]){
    const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:100000,icmsOutside,
      values:{salesRevenue:0,serviceRevenue:0,simplePurchases:0,regularPurchases:0,salaries:0,benefits:0,adminExpenses:0,rent:0,cardExpenses:0}};
    const run=(reportMonth:typeof month)=>calculateMonthlySimulation(draft,[reportMonth],[baselineMonth(reportMonth)],'synthetic-rental').result;
    const result=run(month),control=run(legacy),pureRental=run(onlyRental);
    assert.equal(result.annualRevenue,168917.98);
    assert.equal(result.monthlyResults[0].engineInput.issExemptRentalRevenue,135185.96);
    assert.deepEqual(result.regimes.map(item=>item.id),['pure','hybrid','presumed','actual']);
    for(const [index,regime] of result.regimes.entries()){
      assert.equal(regime.available,true);
      assert.equal(regime.dre.services,168917.98);
      assert.equal(regime.dre.revenue,168917.98);
      assert.equal(regime.dre.iss,control.regimes[index].dre.iss);
      assert.equal(pureRental.regimes[index].dre.iss,0);
      if(regime.id!=='pure')assert.ok(regime.dre.cbsDebit<control.regimes[index].dre.cbsDebit);
    }
  }
});

test('código 9005 incompleto e vizinhos não autorizam isenção por texto ou marcador',()=>{
  const purchases=report([row('1102',0),row('9005',100,{rawNatureCode:'9005002',issExemptRental:false})]);
  const sales=report([row('9005',100,{description:'LOCAÇÃO'}),row('9005',200,{rawNatureCode:'9005.003'})]);
  const [month]=selectOperationMonths(purchases,sales,'MG')!;
  assert.equal(month.fields.serviceRevenueCents,0);
  assert.equal(month.issExemptRentalCents,0);
  assert.equal(month.operationAudit.excludedSalesCents,300);
  assert.equal(month.operationAudit.excludedPurchaseCents,100);
  assert.throws(()=>selectOperationMonths(purchases,report([row('9005',100,{issExemptRental:true})]),'MG'),/locação/);
  assert.throws(()=>selectOperationMonths(purchases,report([row('9000',100,{rawNatureCode:'9005002'})]),'MG'),/diverge/);
});


test('versão do ISS regular considera somente serviços tributáveis depois dos ajustes do Fiscal',()=>{
  const month={sourceMonth:'2026-02',fields:{serviceRevenueCents:10100},issExemptRentalCents:10000};
  const rental={...month,fields:{serviceRevenueCents:10000}};
  const sales={...month,fields:{serviceRevenueCents:0},issExemptRentalCents:0};
  const override=(serviceRevenue:number)=>[{sourceMonth:month.sourceMonth,serviceRevenue}];
  assert.equal(regularIssVersionForSource([month]),REGULAR_ISS_POLICY_VERSION);
  assert.equal(regularIssVersionForSource([month],null,'852'),'ISS_CBS_IBS_NET_SERVICES_V1');
  assert.equal(regularIssVersionForSource([month],override(100),'852'),null);
  assert.equal(regularIssVersionForSource([month],null,'856'),REGULAR_ISS_POLICY_VERSION);
  assert.equal(regularIssVersionForSource([rental]),null);
  assert.equal(regularIssVersionForSource([sales]),null);
  assert.equal(regularIssVersionForSource([month],override(100)),null);
  assert.equal(regularIssVersionForSource([rental],override(100.01)),REGULAR_ISS_POLICY_VERSION);
  assert.equal(regularIssVersionForSource([sales],override(0.01)),REGULAR_ISS_POLICY_VERSION);
  assert.equal(regularIssVersionForSource([{...month,issExemptRentalCents:0}],override(0)),null);
});
