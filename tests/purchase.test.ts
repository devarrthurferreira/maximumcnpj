import { calculateDifal, summarizeDifal, normalizeUf, DIFAL_VERSION, DIFAL_CPF_ONLY_VERSION, DIFAL_PREVIOUS_VERSION, DIFAL_ELIGIBLE_CFOPS } from '../src/difal.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { compactPurchaseLine, calculationVersion, exactCents, percentage, signedPercentage, reconciledPercentages, reconciledSignedPercentages, purchaseCsv, moneyText, MAX_LINE_CENTS, PURCHASE_MODE, SALES_MODE, isFinancialMode, financialKind, financialReportingStatus, reportPeriod, normalizeNatureCode, salesOperation } from '../src/purchase-domain.ts';
import { OPERATION_CATALOG_VERSION } from '../src/operation-catalog.ts';

const row = {document: '00.000.000/0001-91', name: 'Fornecedor sintético', serviceDate: '2026-08-15', quantity: '020.500000', grossCents: 1200, discountCents: 200, accessoryCents: 99999, freightCents: 100, abatementCents: 50, totalCents: 1050};
test('servidor conserva espécie das saídas e mantém ausentes as origens antigas',()=>{
  const line=compactPurchaseLine({...row,natureCode:'5102',recipientUf:'SP',documentSpecies:' NFC-e '},'NET_V2',SALES_MODE,{issuerUf:'MG',difalVersion:DIFAL_VERSION,operationVersion:OPERATION_CATALOG_VERSION});
  assert.equal(line.documentSpecies,'NFC-e');assert.equal(line.recipientUf,'SP');
  assert.equal(Object.hasOwn(compactPurchaseLine(row,'NET_V2',SALES_MODE),'documentSpecies'),false);
  assert.equal(Object.hasOwn(compactPurchaseLine({...row,documentSpecies:'NFC-e'},'NET_V2',PURCHASE_MODE),'documentSpecies'),false);
  assert.throws(()=>compactPurchaseLine({...row,documentSpecies:'x'.repeat(81)},'NET_V2',SALES_MODE),/Espécie/);
  const csv=purchaseCsv({mode:SALES_MODE,calculationVersion:'NET_V2',_id:'test',clientName:'Empresa',fileName:'vendas.csv'},[{...line,index:0}]);
  assert.match(csv,/Espécie \(D\)/);assert.match(csv,/NFC-e/);
});
test('Compras: valida componentes no servidor, centavos exatos e não multiplica P por Q', () => {
  const value = compactPurchaseLine({...row, status: 'OPTANTE', rawWorkbook: 'discard'});
  assert.equal(value.document, '00000000000191'); assert.equal(value.cnpj, '00000000000191'); assert.equal(value.documentKind, 'CNPJ');
  assert.equal(value.quantity, '20.5'); assert.equal(value.totalCents, 1050); assert.equal(value.valid, true);
  assert(!('status' in value)); assert(!('rawWorkbook' in value));
  for (const totalCents of [1.5, -1, '100', null, NaN, Infinity, MAX_LINE_CENTS + 1]) assert.throws(() => compactPurchaseLine({...row, totalCents}));
  for (const quantity of ['1,5', '-1', '1.0000001', '1e3', '', 1, null]) assert.throws(() => compactPurchaseLine({...row, quantity}));
  assert.throws(() => compactPurchaseLine({...row, name: ''}));
  assert.throws(() => compactPurchaseLine({...row, document: 123}));
});
test('Período fiscal usa a coluna H, inclui meses sem movimento no intervalo e bloqueia acima de 12 meses', () => {
  assert.deepEqual(reportPeriod(['2026-06-30','2026-08-01']), {startDate:'2026-06-30',endDate:'2026-08-01',startMonth:'2026-06',endMonth:'2026-08',months:3,observedMonths:2,missingMonths:['2026-07']});
  assert.throws(() => reportPeriod(['2025-08-01','2026-08-01']), /13 meses/);
  assert.throws(() => compactPurchaseLine({...row,serviceDate:'31/08/2026'}), /Data Escrituração/);
});

test('Compras: CPF, inválido e ausência preservam valor sem virarem CNPJ ou negativa fiscal', () => {
  for (const [document, kind] of [['123.456.789-00', 'CPF'], ['', 'AUSENTE'], ['123', 'INVALIDO']]) {
    const value = compactPurchaseLine({...row, document});
    assert.equal(value.valid, false); assert.equal(value.cnpj, ''); assert.equal(value.documentKind, kind); assert.equal(value.totalCents, 1050);
  }
  assert.equal(percentage(10010, 40000), 25.03); assert.equal(percentage(0, 0), 0);
  assert.throws(() => exactCents(Number.MAX_SAFE_INTEGER + 1)); assert.throws(() => exactCents(-1));
});
test('Compras: CSV preserva componentes, P, total e fonte e neutraliza fórmula', () => {
  const csv = purchaseCsv({calculationVersion:'NET_V2',_id:'test',clientCode:'1',clientName:'Empresa',fileName:'arquivo.csv'}, [{...compactPurchaseLine({...row,name:'=DDE()'}),index:0,status:'OPTANTE'}]);
  assert(csv.startsWith('\uFEFF')); assert(csv.includes('"20.5";"12,00";"2,00";"999,99";"1,00";"0,50";"10,50"')); assert(csv.includes("'"+'=DDE()'));
  assert(!csv.includes('215,25'));
});

test('NET_V2 exige componentes, recalcula o total e não inclui Z; Q_V1 mantém snapshot antigo', () => {
  assert.equal(compactPurchaseLine(row).totalCents, 1050);
  for (const field of ['grossCents','discountCents','accessoryCents','freightCents','abatementCents']) {
    for (const invalid of [undefined, null, -1, 0.1, '1', Infinity, MAX_LINE_CENTS + 1]) assert.throws(() => compactPurchaseLine({...row,[field]:invalid}));
  }
  assert.throws(() => compactPurchaseLine({...row,totalCents:1049}), /divergente/);
  assert.throws(() => compactPurchaseLine({...row,discountCents:99999}), /negativo/);
  const legacy = compactPurchaseLine({document:row.document,name:row.name,quantity:row.quantity,totalCents:100}, 'Q_V1');
  assert.equal(legacy.totalCents,100); assert(!('grossCents' in legacy));
  const csv = purchaseCsv({_id:'legacy',clientName:'Empresa',fileName:'legado.csv'}, [{...legacy,index:0,status:'NAO_CONFIRMADO'}]);
  assert(csv.includes('"Q";"Q_V1";"NAO_OPTANTE";"NAO_CONFIRMADO"'));
  assert(csv.includes('"1,00";"";"";"";"";"1,00"'));
});

test('Compras preservam natureza e UF; catálogo é rederivado no servidor sem alterar Q-Y+AA-AB', () => {
  const context = {issuerUf:'MG', operationVersion:OPERATION_CATALOG_VERSION};
  for (const [natureCode, natureOperation] of [['1202001','DEVOLUCAO_VENDA'],['2102001','COMPRAS'],['8000','SERVICO_COMPRA'],['8000002','SERVICO_COMPRA'],['8000102','SERVICO_COMPRA'],['2214','OUTRAS'],['9999','NAO_CLASSIFICADA']]) {
    const result = compactPurchaseLine({...row,natureCode,description:'Venda de serviço e devolução',recipientUf:' sp ',natureOperation:'VENDA',operationVersion:'FORGED',operation:'DEVOLUCAO',balanceCents:-1050}, 'NET_V2', PURCHASE_MODE, context);
    assert.equal(result.natureCode,natureCode.slice(0,4)); assert.equal(result.natureOperation,natureOperation);
    assert.equal(result.operationVersion,OPERATION_CATALOG_VERSION); assert.equal(result.recipientUf,'SP');
    assert.equal(result.totalCents,1050); assert.equal(result.balanceCents,undefined); assert.equal(result.operation,undefined); assert.equal(result.difal,undefined);
  }
  const missing = compactPurchaseLine(row, 'NET_V2', PURCHASE_MODE, context);
  assert.equal(missing.natureCode,''); assert.equal(missing.natureOperation,'NAO_CLASSIFICADA'); assert.equal(missing.recipientUf,'');
  assert.throws(()=>compactPurchaseLine(row,'NET_V2',PURCHASE_MODE,{operationVersion:'UNKNOWN'}),/catálogo/);
  assert.throws(()=>compactPurchaseLine({...row,description:'x'.repeat(2001)},'NET_V2',PURCHASE_MODE,context),/limite/);
  const returned = compactPurchaseLine({...row,natureCode:'1202001',description:'Devolução de venda',recipientUf:'RJ'},'NET_V2',PURCHASE_MODE,context);
  const csv = purchaseCsv({mode:PURCHASE_MODE,calculationVersion:'NET_V2',_id:'catalog',clientName:'Empresa',fileName:'compras.csv'},[{...returned,index:0,status:'NAO_OPTANTE'}]);
  assert(csv.includes('"1202";"Devolução de venda";"DEVOLUCAO_VENDA"'));
  assert(csv.includes('"RJ"'));assert(csv.includes('Indisponível — reimporte as compras'));assert(csv.includes('"NATURE_OPERATIONS_2026_10_V1"')); assert(csv.includes('"10,50";"10,50"'));
});

test('Retomada de compras sem versão de catálogo preserva o payload histórico', () => {
  const legacyContext = {issuerUf:undefined,difalVersion:undefined};
  const legacy = compactPurchaseLine({...row,natureCode:'1202001',description:'Devolução',recipientUf:'SP',operationVersion:OPERATION_CATALOG_VERSION,natureOperation:'DEVOLUCAO_VENDA'},'NET_V2',PURCHASE_MODE,legacyContext);
  for (const key of ['natureCode','description','recipientUf','natureOperation','operationVersion']) assert.equal(key in legacy,false);
  const historic = compactPurchaseLine({...row,natureCode:'8000'},'Q_V1');
  assert.equal(historic.operationVersion,undefined); assert.equal(historic.natureCode,undefined);
});

test('Vendas: comprador CLIENTE, natureza com 4 dígitos, quantidade opcional e mesma fórmula sem Z', () => {
  const sales = compactPurchaseLine({...row, quantity:undefined, kind:'FORNECEDOR', natureCode:'900001', description:'Venda de serviços'}, 'NET_V2', SALES_MODE);
  assert.equal(sales.kind, 'CLIENTE'); assert.equal(sales.quantity, '0'); assert.equal(sales.totalCents, 1050);
  assert.equal(sales.natureCode, '9000'); assert.equal(sales.operation, 'SERVICO');
  assert.equal(normalizeNatureCode(' 52.0201 '), '5202'); assert.equal(salesOperation('900001', ''), 'SERVICO');
  const returned = compactPurchaseLine({...row, natureCode:'520201', description:'Devolução'}, 'NET_V2', SALES_MODE);
  assert.equal(returned.natureCode,'5202'); assert.equal(returned.operation,'DEVOLUCAO'); assert.equal(returned.balanceCents,-1050);
  assert.equal(moneyText(-1050), '-10,50');
  assert.equal(compactPurchaseLine({...row, quantity:''}, 'NET_V2', SALES_MODE).quantity, '0');
  assert.equal(compactPurchaseLine({...row, quantity:'2.50'}, 'NET_V2', SALES_MODE).quantity, '2.5');
  assert.throws(() => compactPurchaseLine({...row, quantity:'Kit'}, 'NET_V2', SALES_MODE), /Quantidade/);
  assert.throws(() => compactPurchaseLine({...row, quantity:undefined}), /Quantidade/);
  assert.throws(() => compactPurchaseLine(row, 'Q_V1', SALES_MODE), /fórmula/);
  assert.throws(() => calculationVersion({mode:SALES_MODE}), /fórmula/);
  assert.throws(() => calculationVersion({mode:SALES_MODE,calculationVersion:'Q_V1'}), /fórmula/);
  assert.equal(calculationVersion({mode:SALES_MODE,calculationVersion:'NET_V2'}), 'NET_V2');
  assert(isFinancialMode(SALES_MODE)); assert(isFinancialMode(PURCHASE_MODE)); assert(!isFinancialMode('SALES'));
  assert.equal(financialKind(SALES_MODE), 'CLIENTE'); assert.equal(financialKind(PURCHASE_MODE), 'FORNECEDOR');
  const csv = purchaseCsv({mode:SALES_MODE,calculationVersion:'NET_V2',_id:'sales',clientName:'Empresa',fileName:'vendas.csv'}, [{...sales,index:0,status:'NAO_CONFIRMADO'}]);
  assert(csv.includes('Comprador (I)')); assert(csv.includes('Quantidade (P) — opcional'));
  assert(csv.includes('"10,50";"10,50";"Q - Y + AA - AB";"NET_V2";"NAO_OPTANTE";"NAO_CONFIRMADO"'));
  const returnCsv = purchaseCsv({mode:SALES_MODE,calculationVersion:'NET_V2',_id:'return',clientName:'Empresa',fileName:'vendas.csv'}, [{...returned,index:0,status:'NAO_CONFIRMADO'}]);
  assert(returnCsv.includes('"5202";"Devolução";"DEVOLUCAO_COMPRA"'));
  assert(returnCsv.includes('"10,50";"\'-10,50";"Q - Y + AA - AB"'));
});

test('Naturezas 9000 classificam vendas de serviços pelos quatro primeiros dígitos, sem depender da descrição', () => {
  for (const natureCode of ['9000', '900000', '900001', '90001234', '9.000.01']) {
    for (const description of ['', 'Venda de mercadoria', 'Devolução', 'Remessa']) {
      const service = compactPurchaseLine({...row, natureCode, description, operation: 'VENDA', balanceCents: -row.totalCents}, 'NET_V2', SALES_MODE,
        {issuerUf: 'MG', difalVersion: DIFAL_VERSION});
      assert.equal(service.natureCode, '9000'); assert.equal(service.operation, 'SERVICO');
      assert.equal(service.balanceCents, row.totalCents);
      assert.equal(service.difal?.reason, 'OUTGOING_DISABLED'); assert.equal(service.difal?.amountCents, 0);
    }
  }
});

test('Classificação gerencial: somente CNPJ com OPTANTE explícito é Simples; demais valores preservam a fonte', () => {
  const cnpj = compactPurchaseLine(row);
  assert.equal(financialReportingStatus({...cnpj,status:'OPTANTE'}),'OPTANTE');
  for (const status of ['NAO_OPTANTE','NAO_CONFIRMADO','NON_CNPJ','',undefined,null,'OTHER']) {
    assert.equal(financialReportingStatus({...cnpj,status}),'NAO_OPTANTE');
  }
  for (const document of ['12345678900','123456789012','abc-123','']) {
    const nonCnpj = compactPurchaseLine({...row,document});
    assert.equal(financialReportingStatus({...nonCnpj,status:'NON_CNPJ'}),'NAO_OPTANTE');
    assert.equal(financialReportingStatus({...nonCnpj,status:'OPTANTE'}),'NAO_OPTANTE');
    const csv = purchaseCsv({mode:PURCHASE_MODE,calculationVersion:'NET_V2',_id:'snapshot',clientName:'Empresa',fileName:'arquivo.csv'}, [{...nonCnpj,index:0,status:'NON_CNPJ'}]);
    assert(csv.includes('"NAO_OPTANTE";"NON_CNPJ"')); assert(csv.includes('"Não consultado"'));
  }
});

test('Vendas: CPF tem grupo próprio sem alterar situação fiscal nem agrupar outros documentos como CPF', () => {
  const cpf = compactPurchaseLine({...row, document:'12345678900'}, 'NET_V2', SALES_MODE);
  assert.equal(financialReportingStatus({...cpf, status:'NON_CNPJ'}, SALES_MODE), 'CPF');
  assert.equal(financialReportingStatus({...cpf, status:'NON_CNPJ'}, PURCHASE_MODE), 'NAO_OPTANTE');
  for (const document of ['123456789012', 'abc', '']) {
    assert.equal(financialReportingStatus({...compactPurchaseLine({...row, document}, 'NET_V2', SALES_MODE),status:'NON_CNPJ'}, SALES_MODE), 'NAO_OPTANTE');
  }
  const csv = purchaseCsv({mode:SALES_MODE, calculationVersion:'NET_V2',_id:'cpf-sales', clientName:'Empresa',fileName:'vendas.csv'}, [{...cpf,index:0,status:'NON_CNPJ'}]);
  assert(csv.includes('"CPF";"NON_CNPJ"')); assert(csv.includes('"Não consultado"'));
});

test('Três percentuais de vendas conciliam 100% sem grupo negativo, inclusive empates e base zero', () => {
  assert.deepEqual(reconciledPercentages([1,1,1], 3), [33.34,33.33,33.33]);
  assert.deepEqual(reconciledPercentages([10001,0,9999], 20000), [50.01,0,49.99]);
  assert.deepEqual(reconciledPercentages([0,0,0], 0), [0,0,0]);
  assert.deepEqual(reconciledPercentages([0,0,3], 3), [0,0,100]);
  assert.deepEqual(reconciledPercentages([10010,29990,3000], 43000), [23.28,69.74,6.98]);
  assert.throws(() => reconciledPercentages([1,2,3], 5));
  assert.throws(() => reconciledPercentages([1,-1,3], 3));
  assert.throws(() => reconciledPercentages([0.5,0.5,0], 1));
});

test('Percentuais líquidos coincidem com o PDF, inclusive devoluções, empates e total zero', () => {
  assert.equal(signedPercentage(10010, 40000), 25.03);
  assert.equal(signedPercentage(-10010, 40000), -25.03);
  assert.equal(signedPercentage(10010, -40000), -25.03);
  assert.deepEqual(reconciledSignedPercentages([1, 1, 1], 3), [33.34, 33.33, 33.33]);
  assert.deepEqual(reconciledSignedPercentages([-10010, 45000, 5010], 40000), [-25.02, 112.5, 12.52]);
  assert.deepEqual(reconciledSignedPercentages([-1, -1, -1], -3), [33.34, 33.33, 33.33]);
  assert.deepEqual(reconciledSignedPercentages([1, 31, 0], 32), [3.13, 96.87, 0]);
  assert.deepEqual(reconciledSignedPercentages([-1, 33, 0], 32), [-3.12, 103.12, 0]);
  assert.deepEqual(reconciledSignedPercentages([-100, 100, 0], 0), [0, 0, 0]);
  assert.deepEqual(reconciledSignedPercentages([0, 0, 0], 0), [0, 0, 0]);
  assert.throws(() => reconciledSignedPercentages([1, 2, 3], 5));
  assert.throws(() => reconciledSignedPercentages([0.5, 0.5, 0], 1));
  assert.throws(() => signedPercentage(NaN, 0));
});

const difalSale = {totalCents: 15000, natureCode: '6108', description: 'Camiseta', document: '123.456.789-00', issuerUf: 'MG', recipientUf: 'SP'};
const historicalDifal = (input: Parameters<typeof calculateDifal>[0], version: Parameters<typeof calculateDifal>[1] = DIFAL_CPF_ONLY_VERSION) => calculateDifal(input, version);
const historicalSummary = (rows: Parameters<typeof summarizeDifal>[0], issuerUf: unknown) => summarizeDifal(rows, issuerUf, DIFAL_CPF_ONLY_VERSION);
test('DIFAL V6 desativa saída mesmo para CPF interestadual e preserva os R$ 17.431,97 históricos de V5', () => {
  const source={...difalSale,totalCents:17431970},before=structuredClone(source);
  assert.deepEqual(calculateDifal(source,DIFAL_CPF_ONLY_VERSION),{eligible:true,baseCents:17431970,amountCents:1743197,reason:'ELIGIBLE'});
  for(const document of [source.document,'00000000000191','','123'])for(const issuerUf of ['MG',''])for(const recipientUf of ['SP','MG','']) {
    const input={...source,document,issuerUf,recipientUf};
    assert.deepEqual(calculateDifal(input),{eligible:false,baseCents:0,amountCents:0,reason:'OUTGOING_DISABLED'});
    assert.deepEqual(summarizeDifal([input],issuerUf),{version:DIFAL_VERSION,ratePercent:10,issuerUf,baseCents:0,amountCents:0,eligibleLines:0,pendingLines:0});
  }
  const current=compactPurchaseLine({...row,...source,grossCents:17431970,discountCents:0,freightCents:0,abatementCents:0},'NET_V2',SALES_MODE,{issuerUf:'MG',difalVersion:DIFAL_VERSION});
  assert.equal(current.totalCents,17431970);assert.equal(current.balanceCents,17431970);assert.equal(current.operation,'VENDA');
  assert.equal(current.difal?.reason,'OUTGOING_DISABLED');assert.equal(current.difal?.amountCents,0);
  assert.deepEqual(source,before);
  assert.equal(calculateDifal({...source,totalCents:NaN}).reason,'INVALID_TOTAL');
});
test('DIFAL V5 histórico: cenários de venda CPF interestadual, exclusões e recálculo sem alterar componentes', () => {
  assert.deepEqual(historicalDifal(difalSale), {eligible: true, baseCents: 15000, amountCents: 1500, reason: 'ELIGIBLE'});
  for (const [change, reason] of [
    [{document: '00.000.000/0001-92'}, 'NOT_CPF'], [{recipientUf: 'MG'}, 'SAME_UF'],
    [{natureCode: '9000', description: 'Prestação de serviços'}, 'NOT_SALE'],
    [{natureCode: '6202', description: 'Venda'}, 'NOT_SALE'],
    [{natureCode: '6949', description: 'Venda'}, 'NOT_SALE'], [{natureCode: '5108'}, 'NOT_SALE'],
    [{operation: 'OUTRAS'}, 'NOT_SALE'],
    [{document: ''}, 'NOT_CPF'], [{document: '123456789012'}, 'NOT_CPF']
  ] as const) {
    assert.deepEqual(historicalDifal({...difalSale, ...change}), {eligible: false, baseCents: 0, amountCents: 0, reason});
  }
  assert.equal(historicalDifal({...difalSale, description: 'Venda de kit para conserto'}).eligible, true);
  for (const description of ['Venda de serviços','Remessa de mercadoria para venda','Devolução']) {
    assert.equal(historicalDifal({...difalSale,description}).eligible,true);
    assert.equal(historicalDifal({...difalSale,description},DIFAL_PREVIOUS_VERSION).reason,'NOT_SALE');
  }
  assert.equal(historicalDifal({...difalSale, totalCents: 100000}).amountCents, 10000);
  assert.equal(historicalDifal({...difalSale, totalCents: 999}).amountCents, 100);
  assert.equal(historicalDifal({...difalSale, totalCents: 5}).amountCents, 1);
  assert.equal(historicalDifal({...difalSale, totalCents: 4}).amountCents, 0);
  assert.equal(historicalDifal({...difalSale, totalCents: 0}).amountCents, 0);
  assert.equal(historicalDifal({...difalSale, totalCents: 1.5}).reason, 'INVALID_TOTAL');
  for (const natureCode of DIFAL_ELIGIBLE_CFOPS) assert.equal(historicalDifal({...difalSale, natureCode, description: ''}).eligible, true);
  const source = {...row, ...difalSale, grossCents: 16000, discountCents: 1000, freightCents: 0, abatementCents: 0, recipientUf: ' sp ', difal: {amountCents: 999999}, operation: 'SERVICO'};
  const compact = compactPurchaseLine(source, 'NET_V2', SALES_MODE, {issuerUf: 'mg', difalVersion: DIFAL_CPF_ONLY_VERSION});
  assert.equal(compact.difal?.amountCents, 1500); assert.equal(compact.operation, 'VENDA'); assert.equal(compact.recipientUf, 'SP');
  assert.equal(compact.totalCents, 15000); assert.equal(compact.grossCents, 16000); assert.equal(compact.discountCents, 1000); assert.equal(compact.accessoryCents, row.accessoryCents);
  assert.equal(compactPurchaseLine({...source, grossCents: 101000, totalCents: 100000}, 'NET_V2', SALES_MODE, {issuerUf: 'MG', difalVersion: DIFAL_CPF_ONLY_VERSION}).difal?.amountCents, 10000);
  const purchase = compactPurchaseLine(source);
  assert.equal(purchase.difal, undefined); assert.equal(purchase.recipientUf, 'SP');
});
test('DIFAL V5 histórico: pendências de UF, contexto legado e soma dos centavos por venda', () => {
  assert.equal(normalizeUf(' mg '), 'MG'); assert.equal(normalizeUf('XX'), '');
  assert.equal(historicalDifal({...difalSale, issuerUf: ''}).reason, 'MISSING_ISSUER_UF');
  assert.equal(historicalDifal({...difalSale, recipientUf: 'XX'}).reason, 'MISSING_RECIPIENT_UF');
  const result = historicalSummary([difalSale, {...difalSale, totalCents: 100000}, {...difalSale, recipientUf: ''}, {...difalSale, document: '00000000000191'}], 'MG');
  assert.deepEqual(result, {version: DIFAL_CPF_ONLY_VERSION, ratePercent: 10, issuerUf: 'MG', eligibleLines: 2, baseCents: 115000, amountCents: 11500, pendingLines: 1});
  assert.equal(historicalSummary([{...difalSale, totalCents: 5}, {...difalSale, totalCents: 5}], 'MG').amountCents, 2);
  const source = {...row, natureCode: '6108', description: 'Camiseta', recipientUf: 'SP'};
  const legacy = compactPurchaseLine(source, 'NET_V2', SALES_MODE, {issuerUf: undefined, difalVersion: undefined});
  assert.equal(legacy.operation, 'OUTRAS'); assert.equal(legacy.difal, undefined); assert.equal(legacy.recipientUf, undefined);
  const csv = purchaseCsv({mode: SALES_MODE, calculationVersion: 'NET_V2', difalVersion: DIFAL_CPF_ONLY_VERSION, issuerUf: 'MG', _id: 'difal', clientName: 'Empresa', fileName: 'vendas.csv'}, [{...compactPurchaseLine({...row, ...difalSale, grossCents: 15000, discountCents: 0, freightCents: 0, abatementCents: 0}, 'NET_V2', SALES_MODE, {issuerUf: 'MG', difalVersion: DIFAL_CPF_ONLY_VERSION}), index: 0}]);
  assert(csv.includes(`"MG";"SP";"10";"150,00";"15,00";"ELIGIBLE";"${DIFAL_CPF_ONLY_VERSION}"`));
});

test('5102 histórico V5 usa CPF e UFs reais, conserva exclusões e a regra histórica V1', () => {
  for (const natureCode of ['5102', '5102001', '5102090', '5.102.001']) {
    const sale = {...difalSale, natureCode, description: 'LEGGING SINTÉTICA'};
    assert.equal(historicalDifal(sale).amountCents, 1500);
    assert.equal(historicalDifal(sale, 'DIFAL_ESTIMATE_V1').amountCents, 0);
    assert.equal(salesOperation(natureCode, sale.description, true, 'DIFAL_ESTIMATE_V1'), 'OUTRAS');
    for (const [change, reason] of [
      [{recipientUf:'MG'}, 'SAME_UF'], [{recipientUf:''}, 'MISSING_RECIPIENT_UF'],
      [{issuerUf:''}, 'MISSING_ISSUER_UF'], [{document:'00000000000192'}, 'NOT_CPF'],
      [{natureCode:'900001'}, 'NOT_SALE'], [{natureCode:'6202001'}, 'NOT_SALE'],
      [{natureCode:'5949'}, 'NOT_SALE']
    ] as const) assert.equal(historicalDifal({...sale,...change}).reason, reason);
    assert.equal(historicalDifal({...sale,description:'Remessa para venda'}).eligible,true);
    assert.equal(historicalDifal({...sale,description:'Remessa para venda'},DIFAL_PREVIOUS_VERSION).reason,'NOT_SALE');
  }
});


test('Naturezas completas de locação são preservadas e ISS só é isento em 90005 e duas subnaturezas',()=>{
  const context={issuerUf:'MG',difalVersion:DIFAL_VERSION,operationVersion:OPERATION_CATALOG_VERSION};
  for(const original of ['90005','90005.001','90005.002']){
    const line=compactPurchaseLine({...row,natureCode:'9000',rawNatureCode:original},'NET_V2',SALES_MODE,context);
    assert.equal(line.natureCode,'9000');
    assert.equal(line.rawNatureCode,original);
    assert.equal(line.issExemptRental,true);
    assert.equal(line.totalCents,1050);
  }
  for(const original of ['9000','90001','90005.003','90006']){
    const line=compactPurchaseLine({...row,natureCode:'9000',rawNatureCode:original},'NET_V2',SALES_MODE,context);
    assert.equal(line.issExemptRental,false);
  }
  assert.throws(()=>compactPurchaseLine({...row,natureCode:'5102',rawNatureCode:'90005'},'NET_V2',SALES_MODE,context),/divergente/);
});

test('importação da locação 9005002 usa evidência da coluna L e mantém o código completo no CSV',()=>{
  const context={issuerUf:'MG',difalVersion:DIFAL_VERSION,operationVersion:OPERATION_CATALOG_VERSION};
  const line=compactPurchaseLine({...row,natureCode:'9005',rawNatureCode:'9005002',issExemptRental:false},'NET_V2',SALES_MODE,context);
  assert.equal(line.natureCode,'9005');
  assert.deepEqual(compactPurchaseLine({...row,rawNatureCode:'9005002'},'NET_V2',SALES_MODE,context),line);
  assert.equal(line.rawNatureCode,'9005002');
  assert.equal(line.natureOperation,'SERVICO_VENDA');
  assert.equal(line.operation,'SERVICO');
  assert.equal(line.issExemptRental,true);
  const csv=purchaseCsv({mode:SALES_MODE,calculationVersion:'NET_V2',_id:'test',clientName:'Empresa',fileName:'vendas.csv'},[{...line,index:0}]);
  assert.match(csv,/9005002.*SERVICO_VENDA/);
  const wrong=compactPurchaseLine({...row,natureCode:'9005',rawNatureCode:'9005001',issExemptRental:true},'NET_V2',SALES_MODE,context);
  assert.equal(wrong.issExemptRental,false);
  assert.equal(wrong.natureOperation,'NAO_CLASSIFICADA');
});
