import test from 'node:test';
import assert from 'node:assert/strict';
import {amountCents, decimal, decodePurchaseCsv, openPurchaseCsv, parsePurchaseMatrix, fiscalDate} from '../public/purchase-parser.js';
import {OPERATION_CATALOG_VERSION} from '../public/operation-catalog.js';
import {DIFAL_VERSION, DIFAL_CPF_ONLY_VERSION, DIFAL_CPF_CNPJ_VERSION, DIFAL_CATALOG_VERSION} from '../public/difal.js';
import {ANTICIPATION_VERSION, ANTICIPATION_CPF_CNPJ_VERSION, ANTICIPATION_PREVIOUS_VERSION, ANTICIPATION_LEGACY_VERSION} from '../public/icms-anticipation.js';

const header = Array(28).fill('');
for (const [index,label] of [[0,'Documento'],[7,'Data Escrituração/Serviço'],[8,'Razão social'],[15,'Quantidade'],[16,'Valor Total'],[24,'Valor Desconto'],[25,'Valor Despesa Acessória'],[26,'Valor Frete'],[27,'Abatimento não Tributado']]) header[index] = label;
const row = (document, name, quantity, total, serviceDate='15/08/2026') => { const r = Array(28).fill(''); r[0] = document; r[7] = serviceDate; r[8] = name; r[15] = quantity; r[16] = total; return r; };

test('saídas conservam a espécie da coluna D somente quando o cabeçalho identifica a coluna', () => {
  const columns=[...header];columns[3]='Espécie';
  const nfce=row('12345678900','Cliente','1','100,00');nfce[3]='NFC-e';nfce[9]='SP';nfce[11]='5102';
  const nfe=row('12345678900','Cliente','1','20,00');nfe[3]='NFE';nfe[9]='SP';nfe[11]='6102';
  const sales=parsePurchaseMatrix([columns,nfce,nfe],0,{type:'SALES',issuerUf:'MG'});
  assert.deepEqual(sales.errors,[]);assert.equal(sales.rows[0].documentSpecies,'NFC-e');
  assert.equal(sales.rows[1].documentSpecies,'NFE');assert.equal(sales.rows[0].recipientUf,'SP');
  assert.equal(Object.hasOwn(parsePurchaseMatrix([header,nfce],0,{type:'SALES'}).rows[0],'documentSpecies'),false);
  assert.equal(Object.hasOwn(parsePurchaseMatrix([columns,nfce],0,{type:'PURCHASES'}).rows[0],'documentSpecies'),false);
  nfce[3]='[FORMULA_NAO_SUPORTADA]';assert.match(parsePurchaseMatrix([columns,nfce],0,{type:'SALES'}).errors[0].message,/Espécie/);
});

test('purchase parser keeps cents exact and accepts Brazilian formatting or numeric Excel cells', () => {
  assert.equal(amountCents('1.234,56'), 123456);
  assert.equal(amountCents('R$ 10,05'), 1005);
  assert.equal(amountCents('1.000'), 100000);
  assert.equal(amountCents(0.29), 29);
  assert.equal(amountCents('0,00'), 0);
  assert.equal(decimal('001,250000', 6, 'Quantidade'), '1.25');
  assert.equal(decimal(12.345678, 6, 'Quantidade'), '12.345678');
  for (const value of ['', '-1', '1,999', 'abc', Number.POSITIVE_INFINITY, 1.005, '1000000000,01']) assert.throws(() => amountCents(value));
});

test('coluna H aceita data brasileira, ISO e serial Excel e identifica de 1 a 12 meses', () => {
  assert.equal(fiscalDate('31/08/2026'), '2026-08-31');
  assert.equal(fiscalDate('2026-08-31T10:30:00'), '2026-08-31');
  assert.equal(fiscalDate(46265), '2026-08-31');
  assert.throws(() => fiscalDate('31/02/2026'), /inválida/);
  const twelve = parsePurchaseMatrix([header,row('11222333000181','A','1','1,00','01/09/2025'),row('11222333000181','A','1','1,00','31/08/2026')]);
  assert.deepEqual(twelve.period, {startDate:'2025-09-01',endDate:'2026-08-31',startMonth:'2025-09',endMonth:'2026-08',months:12,observedMonths:2,missingMonths:['2025-10','2025-11','2025-12','2026-01','2026-02','2026-03','2026-04','2026-05','2026-06','2026-07']});
  const thirteen = parsePurchaseMatrix([header,row('11222333000181','A','1','1,00','01/08/2025'),row('11222333000181','A','1','1,00','31/08/2026')]);
  assert.match(thirteen.errors.at(-1).message, /13 meses/);
});

test('purchase preview deduplicates valid CNPJs without discarding any purchase value or multiplying P', () => {
  const report = parsePurchaseMatrix([header,
    row('11.222.333/0001-81','Fornecedor A','2','100,10'),
    row('11222333000181','Fornecedor A','7','20,20'),
    row('123.456.789-00','Pessoa exemplo','1','50,00'),
    Array(17).fill('')]);
  assert.equal(report.uniqueCnpjs, 1);
  assert.equal(report.nonCnpjLines, 1);
  assert.equal(report.rows.length, 3);
  assert.equal(report.totalCents, 17030);
  assert.equal(report.rows[1].quantity, '7');
  assert.equal(report.rows[1].totalCents, 2020);
  assert.equal(report.ignored, 1);
  assert.equal(report.errors.length, 0);
});

test('compras seleciona pelo catálogo da natureza, exclui devoluções e conserva o total original', () => {
  const input = ['2102001','1202001','6202002','2949001','8000102','9999001'].map((nature,index) => {
    const value = row('11222333000181','Fornecedor sintético','99',`${index + 1}00,00`);
    value[11] = nature;
    value[14] = index === 0 ? 'Devolução na descrição do produto' : 'Compra na descrição do produto';
    return value;
  });
  input[0][24] = '10,00'; input[0][25] = '999,00'; input[0][26] = '5,00'; input[0][27] = '2,00';
  const parsed = parsePurchaseMatrix([header,...input]);
  assert.deepEqual(parsed.errors,[]);
  assert.equal(parsed.totalCents,209300);
  assert.equal(parsed.rows.length,6);
  const selection = parsed.purchaseSelection;
  assert.equal(selection.available,true);
  assert.equal(selection.origin,'PREVIEW');
  assert.equal(selection.reportTotalCents,209300);
  assert.equal(selection.totals.totalCents,59300);
  assert.equal(selection.totals.lines,2);
  assert.equal(selection.excludedTotalCents,150000);
  assert.equal(selection.excludedLines,4);
  assert.equal(selection.components.totalCents,59300);
  assert.equal(selection.components.accessoryCents,99900);
  assert.equal(selection.totals.totalCents + selection.excludedTotalCents,parsed.totalCents);
});

test('compras sem natureza não apresenta seleção indisponível como zero e vendas não ganha novo filtro', () => {
  const input = row('11222333000181','Fornecedor sintético','1','100,00');
  const missing = parsePurchaseMatrix([header,input]);
  assert.equal(missing.purchaseSelection.available,false);
  assert.equal(missing.purchaseSelection.totals,null);
  input[11] = '2102001';
  const legacy = parsePurchaseMatrix([header,input],0,{operationVersion:null});
  assert.equal(legacy.purchaseSelection.available,false);
  const sales = parsePurchaseMatrix([header,input],0,{type:'SALES'});
  assert.equal(Object.hasOwn(sales,'purchaseSelection'),false);
  assert.equal(sales.totalCents,10000);
});

test('purchase preview blocks missing names/amounts, formulas and excessive quantities', () => {
  const report = parsePurchaseMatrix([header,
    row('11222333000181','','1','1,00'),
    row('11222333000181','Exemplo','1',''),
    row('11222333000181','Exemplo','[FORMULA_NAO_SUPORTADA]','1'),
    row('11222333000181','Exemplo','1000000000','1')]);
  assert.deepEqual(report.errors.map(e => e.line), [2,3,4,5]);
  assert.match(report.errors[0].message, /Razão social/);
  assert.equal(report.rows.length, 0);
  assert.throws(() => parsePurchaseMatrix([['wrong','header']]));
});

test('CSV detection decodes Portuguese cp1252 and UTF-8, and retains quoted separators', () => {
  const csv = [header, row('11222333000181','Razão; Comércio','1','1,50')].map(r => r.map(v => '"' + v.replaceAll('"','""') + '"').join(';')).join('\r\n');
  const windows = decodePurchaseCsv(Buffer.from(csv,'latin1'));
  assert.equal(windows.encoding, 'windows-1252');
  assert.equal(windows.matrix[1][8], 'Razão; Comércio');
  assert.equal(parsePurchaseMatrix(windows.matrix).totalCents, 150);
  const utf8 = decodePurchaseCsv(Buffer.from('\uFEFF' + csv));
  assert.equal(utf8.encoding, 'utf-8');
  assert.equal(utf8.matrix[0][0], 'Documento');
});

test('NET_V2 aplica Q-Y+AA-AB, preserva Z informativa e denuncia total negativo', () => {
  const input = row('11222333000181','Fornecedor','10','100,00');
  input[24]='12,50'; input[25]='300,00'; input[26]='2,10'; input[27]='0,60';
  const parsed = parsePurchaseMatrix([header,input]);
  assert.equal(parsed.errors.length,0); assert.equal(parsed.totalCents,8900);
  assert.deepEqual(parsed.components,{grossCents:10000,discountCents:1250,accessoryCents:30000,freightCents:210,abatementCents:60,totalCents:8900});
  assert.equal(parsed.rows[0].quantity,'10'); assert.equal(parsed.formula,'Q - Y + AA - AB');
  input[24]='102,00'; assert.match(parsePurchaseMatrix([header,input]).errors[0].message,/negativo/);
  input[24]='[FORMULA_NAO_SUPORTADA]'; assert.match(parsePurchaseMatrix([header,input]).errors[0].message,/fórmulas/);
  const oldHeader = header.slice(0,17), oldRow = input.slice(0,17);
  assert.throws(() => parsePurchaseMatrix([oldHeader,oldRow]), /AB/);
  const legacy = parsePurchaseMatrix([oldHeader,oldRow],0,{calculationVersion:'Q_V1'});
  assert.equal(legacy.totalCents,10000); assert.equal(legacy.components,null); assert(!('grossCents' in legacy.rows[0]));
});

test('vendas reduz natureza aos 4 primeiros dígitos e devolução sempre abate o saldo', () => {
  const service = row('11222333000181','Comprador','','100,00');
  service[11]='900001'; service[14]='Venda de serviços';
  const serviceReport = parsePurchaseMatrix([header,service],0,{type:'SALES'});
  assert.equal(serviceReport.errors.length,0);
  assert.equal(serviceReport.rows[0].natureCode,'9000');
  assert.equal(serviceReport.rows[0].operation,'SERVICO');
  assert.equal(serviceReport.rows[0].balanceCents,10000);

  const returned = row('11222333000181','Comprador','','100,00');
  returned[11]='520201'; returned[14]='Mercadoria devolvida';
  const returnReport = parsePurchaseMatrix([header,returned],0,{type:'SALES'});
  assert.equal(returnReport.rows[0].natureCode,'5202');
  assert.equal(returnReport.rows[0].operation,'DEVOLUCAO');
  assert.equal(returnReport.rows[0].balanceCents,-10000);
  assert.equal(returnReport.balanceCents,-10000);

  const other = row('11222333000181','Comprador','','10,00');
  other[11]='521399'; other[14]='Ajuste';
  const otherReport = parsePurchaseMatrix([header,other],0,{type:'SALES'});
  assert.equal(otherReport.rows[0].natureCode,'5213');
  assert.equal(otherReport.rows[0].operation,'OUTRAS');
  assert.equal(otherReport.rows[0].balanceCents,1000);
});

test('vendas importadas reconhecem todos os sufixos de 9000 como serviços e mantêm os totais', () => {
  const services = ['9000', '900000', '900001', '90001234', '9.000.01'].map((nature, index) => {
    const value = row('12345678900', 'Pessoa sintética', '', '100,01');
    value[9] = 'SP'; value[11] = nature; value[14] = index ? 'Venda de mercadoria' : '';
    return value;
  });
  const parsed = parsePurchaseMatrix([header, ...services], 0, {type: 'SALES', issuerUf: 'MG'});
  assert.deepEqual(parsed.errors, []);
  assert(parsed.rows.every(value => value.natureCode === '9000' && value.operation === 'SERVICO'));
  assert.equal(parsed.operations.SERVICO.lines, 5); assert.equal(parsed.operations.SERVICO.totalCents, 50005);
  assert.equal(parsed.balanceCents, 50005); assert.equal(parsed.totalCents, 50005);
  assert.equal(parsed.difal.eligibleLines, 0); assert.equal(parsed.difal.amountCents, 0);
});

test('vendas rejeita colunas deslocadas mesmo com mesma largura do cabeçalho', () => {
  const salesHeader = [...header,'Código','Chave',''];
  const normal = [...row('11222333000181','Comprador','1','100,00'),'936','chave',''];
  assert.equal(parsePurchaseMatrix([salesHeader,normal],0,{type:'SALES'}).totalCents,10000);
  const shifted = [...normal]; shifted[15] = 'Kit'; shifted[16] = '1'; shifted[30] = 'chave';
  assert.match(parsePurchaseMatrix([salesHeader,shifted],0,{type:'SALES'}).errors[0].message,/desalinhadas/);
  shifted[30]=''; assert.match(parsePurchaseMatrix([salesHeader,shifted],0,{type:'SALES'}).errors[0].message,/Quantidade/);
  const sparseHeader = [...header]; sparseHeader[15]=''; const sparse = row('11222333000181','Comprador','','100,00');
  assert.equal(parsePurchaseMatrix([sparseHeader,sparse],0,{type:'SALES'}).rows[0].quantity,'0');
});

test('vendas usa comprador A/I, admite P vazio, reduz natureza aos 4 primeiros dígitos e calcula Q-Y+AA-AB sem Z', () => {
  const input = row('11222333000181','Comprador sintético','','100,00');
  input[11]='900001'; input[14]='Venda de serviços';
  input[24]='20,10'; input[25]='999,99'; input[26]='2,20'; input[27]='0,50';
  const result = parsePurchaseMatrix([header,input], 0, {type:'SALES'});
  assert.equal(result.errors.length, 0); assert.equal(result.reportType,'SALES');
  assert.equal(result.totalCents, 8160); assert.equal(result.components.accessoryCents, 99999);
  assert.equal(result.rows[0].document, '11222333000181'); assert.equal(result.rows[0].name, 'Comprador sintético');
  assert.equal(result.rows[0].natureCode, '9000'); assert.equal(result.rows[0].operation, 'SERVICO');
  assert.equal(result.rows[0].quantity, '0');
  assert.equal(parsePurchaseMatrix([header,input]).errors.length, 1);
  input[8]=''; assert.match(parsePurchaseMatrix([header,input],0,{type:'SALES'}).errors[0].message,/Comprador/);
  assert.throws(() => parsePurchaseMatrix([header,input],0,{type:'SALES',calculationVersion:'Q_V1'}), /fórmula/);
});

const exportHeader = [...header, 'Codigo Empresa', 'Chave Lancamento', ''];
['Estado','Contribuinte ICMS','Natureza','Classificação Fiscal','Produto'].forEach((name,i) => exportHeader[i+9]=name);
['Descrição','Quantidade','Valor Total','CST ICMS','Base Cálculo ICMS','Alíquota ICMS','Valor ICMS','Valor IPI',
  'Valor ISS','Valor Substituição Tributária','Valor Desconto','Valor Despesa Acessória','Valor Frete',
  'Abatimento não Tributado','Codigo Empresa','Chave Lancamento'].forEach((name, i) => exportHeader[i + 14] = name);
const recoveryOptions = {type:'SALES', sourceFormat:'CSV', delimiter:';', recoverDescriptionSeparators:true, companyCode:'936'};
function exportRow() {
  const values = [...row('11222333000181', 'Comprador sintético', '2', '100,00'), '936', '403', ''];
  values[9]='SP'; values[10]='Não'; values[11]='5102002'; values[12]='3922.20.00'; values[13]='42';
  values[14]='Descrição sintética'; values[17]='102';
  for (let i = 18; i < 28; i++) values[i]='0';
  values[24]='20,10'; values[25]='999,99'; values[26]='2,20'; values[27]='0,50';
  return values;
}
const splitDescription = (values, fragments = ['Tamanho:10M']) => [...values.slice(0,15), ...fragments, ...values.slice(15)];
const encodeCsv = rows => rows.map(values => values.map(value => '"' + String(value).replaceAll('"','""') + '"').join(';')).join('\r\n');

test('known CSV recovery only rejoins descriptive fragments and preserves exact financial values', () => {
  const original = exportRow(), broken = splitDescription(original); broken.pop();
  const matrix = [exportHeader, broken], unchanged = structuredClone(matrix);
  const report = parsePurchaseMatrix(matrix, 0, recoveryOptions);
  assert.deepEqual(matrix, unchanged);
  assert.equal(report.errors.length, 0); assert.equal(report.rows.length, 1); assert.equal(report.repairedCount, 1);
  assert.deepEqual(report.repairs, [{line:2, descriptionSeparators:1,
    reason:'Separadores extras da descrição (O) recompostos; colunas P a AD realinhadas com os valores originais.'}]);
  const aligned = parsePurchaseMatrix([exportHeader, original],0,{type:'SALES'}).rows[0];
  assert.equal(report.rows[0].description, 'Descrição sintética;Tamanho:10M');
  assert.deepEqual({...report.rows[0], description:aligned.description}, aligned);
  assert.equal(report.totalCents, 8160); assert.equal(report.components.accessoryCents, 99999);
  assert.equal(report.rows[0].document, original[0]); assert.equal(report.rows[0].name, original[8]);
  const multiple = parsePurchaseMatrix([exportHeader, splitDescription(original, ['Cor:Azul','Tamanho:10M','Kit:2'])],0,recoveryOptions);
  assert.equal(multiple.errors.length,0); assert.equal(multiple.repairs[0].descriptionSeparators,3);
  assert.equal(multiple.rows[0].description, 'Descrição sintética;Cor:Azul;Tamanho:10M;Kit:2');
  assert.deepEqual({...multiple.rows[0], description:report.rows[0].description}, report.rows[0]);
});

test('CSV recovery uses trustworthy company anchors and leaves correctly quoted descriptions unchanged', () => {
  const original=exportRow(); original[14]='Descrição; Cor:Azul; Tamanho:10M';
  const decoded=decodePurchaseCsv(Buffer.from(encodeCsv([exportHeader, original])));
  const quoted=parsePurchaseMatrix(decoded.matrix,0,{...recoveryOptions,...decoded});
  assert.equal(decoded.delimiter,';'); assert.deepEqual(decoded.sourceLines,[1,2]);
  assert.equal(quoted.errors.length,0); assert.equal(quoted.repairedCount,0);
  assert.equal(quoted.totalCents,8160);
  const normal=exportRow(), broken=splitDescription(normal);
  const implicit={...recoveryOptions}; delete implicit.companyCode;
  assert.equal(parsePurchaseMatrix([exportHeader,normal,broken],0,implicit).repairedCount,1);
  assert.equal(parsePurchaseMatrix([exportHeader,broken],0,implicit).errors.length,1);
  const other=exportRow(); other[28]='937';
  assert.equal(parsePurchaseMatrix([exportHeader,normal,other,broken],0,implicit).errors.length,1);
  assert.equal(parsePurchaseMatrix([exportHeader,broken],0,{...recoveryOptions,companyCode:'937'}).errors.length,1);
});

test('ambiguous shifts, unknown headers, incomplete numeric suffixes and workbooks stay blocked', () => {
  const normal=exportRow(), broken=splitDescription(normal);
  const unknown=[...exportHeader]; unknown[14]='Observações';
  const altered=[...exportHeader]; altered[18]='Outra base';
  const reports = [
    parsePurchaseMatrix([exportHeader,broken],0,{type:'SALES'}),
    parsePurchaseMatrix([exportHeader,broken],0,{...recoveryOptions,sourceFormat:'XLSX'}),
    parsePurchaseMatrix([exportHeader,broken],0,{...recoveryOptions,delimiter:','}),
    parsePurchaseMatrix([exportHeader,broken],0,{...recoveryOptions,recoverDescriptionSeparators:false}),
    parsePurchaseMatrix([unknown,broken],0,recoveryOptions),
    parsePurchaseMatrix([altered,broken],0,recoveryOptions),
  ];
  for (const fragment of ['123','R$ 10,00','','-10','2026-09-29']) reports.push(parsePurchaseMatrix([exportHeader,splitDescription(normal,[fragment])],0,recoveryOptions));
  for (const column of [15,16,17,18,19,20,21,22,23,24,25,26,27,28,29]) {
    const invalid=exportRow(); invalid[column]='';
    reports.push(parsePurchaseMatrix([exportHeader,splitDescription(invalid)],0,recoveryOptions));
    invalid[column]='texto';
    reports.push(parsePurchaseMatrix([exportHeader,splitDescription(invalid)],0,recoveryOptions));
  }
  const earlierSplit=[...normal.slice(0,9),'Complemento do nome',...normal.slice(9)];
  reports.push(parsePurchaseMatrix([exportHeader,earlierSplit],0,recoveryOptions));
  const missing=splitDescription(normal); missing.splice(20,1);
  reports.push(parsePurchaseMatrix([exportHeader,missing],0,recoveryOptions));
  const negative=exportRow(); negative[24]='999,99';
  reports.push(parsePurchaseMatrix([exportHeader,splitDescription(negative)],0,recoveryOptions));
  for (const report of reports) {
    assert.equal(report.rows.length,0); assert.equal(report.errors.length,1); assert.equal(report.repairs.length,0); assert.equal(report.totalCents,0);
  }
});

test('CSV diagnostics keep physical line numbers across blank and quoted multiline records', () => {
  const normal=exportRow(); normal[14]='Descrição\r\ncom quebra';
  const broken=splitDescription(exportRow()), invalid=splitDescription(exportRow(),['123']);
  const text=[encodeCsv([exportHeader]),'',encodeCsv([normal]),encodeCsv([broken]),encodeCsv([invalid])].join('\r\n');
  const decoded=decodePurchaseCsv(Buffer.from(text));
  assert.deepEqual(decoded.sourceLines,[1,3,5,6]);
  const parsed=parsePurchaseMatrix(decoded.matrix,0,{...recoveryOptions,...decoded});
  assert.equal(parsed.rows.length,2); assert.equal(parsed.repairs[0].line,5); assert.equal(parsed.errors[0].line,6);
  assert.equal(parsed.totalCents,16320);
});


test('DIFAL preview preserves sale totals and displays outgoing disabled; explicit historical rules remain reproducible', () => {
  const sale = (document, uf, nature, description, value) => {
    const input = row(document,'Comprador sintético','',''+value);
    input[9]=uf; input[11]=nature; input[14]=description;
    return input;
  };
  const eligible = sale('123.456.789-00',' sp ','610801','Camiseta','150,00');
  const inputs = [eligible,
    sale('11222333000181','SP','6108','Venda de mercadoria','150,00'),
    sale('123.456.789-00','MG','6108','Venda de mercadoria','150,00'),
    sale('123.456.789-00','SP','9000','Prestação de serviço','150,00'),
    sale('123.456.789-00','SP','6108','Venda de mercadoria','1000,00'),
    sale('123.456.789-00','SP','6949','Remessa de mercadoria','150,00'),
    sale('12.abc.345/01de-35','SP','6108','Venda de mercadoria','150,00'),
    sale('11222333000182','SP','6108','Venda de mercadoria','150,00')];
  const report=parsePurchaseMatrix([header,...inputs],0,{type:'SALES',issuerUf:'MG'});
  assert.equal(report.errors.length,0);
  assert.equal(report.rows[0].recipientUf,'SP');
  assert.equal(report.rows[0].operation,'VENDA');
  assert.deepEqual(report.rows.map(row=>row.difal.amountCents),Array(8).fill(0));
  assert.deepEqual(report.rows.map(row=>row.difal.eligible),Array(8).fill(false));
  assert(report.rows.every(row=>row.difal.reason==='OUTGOING_DISABLED'));
  assert.equal(report.difal.amountCents,0);
  assert.equal(report.difal.baseCents,0);
  assert.equal(report.difal.eligibleLines,0);
  assert.equal(report.difal.pendingLines,0);
  const v5=parsePurchaseMatrix([header,...inputs],0,{type:'SALES',issuerUf:'MG',difalVersion:DIFAL_CPF_ONLY_VERSION});
  assert.equal(v5.difal.amountCents,11500);assert.equal(v5.difal.eligibleLines,2);
  const v4=parsePurchaseMatrix([header,...inputs],0,{type:'SALES',issuerUf:'MG',difalVersion:DIFAL_CPF_CNPJ_VERSION});
  assert.equal(v4.difal.amountCents,14500);assert.equal(v4.difal.eligibleLines,4);
  const historical=parsePurchaseMatrix([header,...inputs],0,{type:'SALES',issuerUf:'MG',difalVersion:DIFAL_CATALOG_VERSION});
  assert.equal(historical.difal.amountCents,11500);assert.equal(historical.rows[1].difal.reason,'NOT_CPF');assert.equal(historical.rows[6].difal.reason,'NOT_CPF');
  const changedUf=parsePurchaseMatrix([header,eligible],0,{type:'SALES',issuerUf:'SP'});
  assert.equal(changedUf.difal.amountCents,0);
  eligible[16]='1000,00';
  assert.equal(parsePurchaseMatrix([header,eligible],0,{type:'SALES',issuerUf:'MG'}).rows[0].difal.amountCents,0);
  eligible[24]='100,00'; eligible[26]='20,00'; eligible[27]='10,00'; eligible[25]='900,00';
  const adjusted=parsePurchaseMatrix([header,eligible],0,{type:'SALES',issuerUf:'MG'});
  assert.equal(adjusted.rows[0].totalCents,91000);
  assert.equal(adjusted.rows[0].difal.baseCents,0);
  assert.equal(adjusted.rows[0].difal.amountCents,0);
  assert.equal(adjusted.components.accessoryCents,90000);
});

test('DIFAL V6 has no outgoing UF pending; historical V5 and purchases preserve their evidence', () => {
  const input=row('123.456.789-00','Comprador sintético','1','150,00');
  input[9]='SP'; input[11]='6108'; input[14]='Venda de mercadoria';
  const missingIssuer=parsePurchaseMatrix([header,input],0,{type:'SALES'});
  assert.equal(missingIssuer.difal.pendingLines,0);
  assert.equal(missingIssuer.rows[0].difal.reason,'OUTGOING_DISABLED');
  assert.equal(parsePurchaseMatrix([header,input],0,{type:'SALES',difalVersion:DIFAL_CPF_ONLY_VERSION}).difal.pendingLines,1);
  input[9]='XX';
  const missingRecipient=parsePurchaseMatrix([header,input],0,{type:'SALES',issuerUf:'MG'});
  assert.equal(missingRecipient.rows[0].recipientUf,'');
  assert.equal(missingRecipient.rows[0].difal.reason,'OUTGOING_DISABLED');
  assert.equal(missingRecipient.difal.pendingLines,0);
  assert.equal(parsePurchaseMatrix([header,input],0,{type:'SALES',issuerUf:'MG',difalVersion:DIFAL_CPF_ONLY_VERSION}).difal.pendingLines,1);
  const purchase=parsePurchaseMatrix([header,input]);
  for (const key of ['difal','operation']) assert.equal(key in purchase.rows[0],false);
  assert.equal(purchase.rows[0].natureCode,'6108'); assert.equal(purchase.rows[0].natureOperation,'VENDA');
  assert.equal(purchase.rows[0].recipientUf,''); assert.equal(purchase.rows[0].operationVersion,OPERATION_CATALOG_VERSION);
  assert.equal('difal' in purchase,false);
});

test('compras usam catálogo e primeiros quatro dígitos sem mudar total ou inferir pela descrição', () => {
  const inputs = ['2102001','1202001','8000','8000002','8000102','2214','9999'].map(code=>{
    const input=row('11222333000181','Fornecedor','1','100,00');
    input[9]=' sp '; input[11]=code; input[14]='Venda e devolução de serviço';
    input[24]='10,00'; input[25]='900,00'; input[26]='2,00'; input[27]='1,00';
    return input;
  });
  const parsed=parsePurchaseMatrix([header,...inputs]);
  assert.deepEqual(parsed.errors,[]);
  assert.deepEqual(parsed.rows.map(value=>value.natureCode),['2102','1202','8000','8000','8000','2214','9999']);
  assert.deepEqual(parsed.rows.map(value=>value.natureOperation),['COMPRAS','DEVOLUCAO_VENDA','SERVICO_COMPRA','SERVICO_COMPRA','SERVICO_COMPRA','OUTRAS','NAO_CLASSIFICADA']);
  assert(parsed.rows.every(value=>value.operationVersion===OPERATION_CATALOG_VERSION&&value.recipientUf==='SP'&&value.totalCents===9100));
  assert.equal(parsed.totalCents,63700); assert.equal(parsed.balanceCents,63700);
  const historic=parsePurchaseMatrix([header,...inputs],0,{operationVersion:null});
  for (const value of historic.rows) for (const key of ['natureCode','description','recipientUf','natureOperation','operationVersion']) assert.equal(key in value,false);
  assert.equal(historic.totalCents,63700);
  assert.throws(()=>parsePurchaseMatrix([header,...inputs],0,{operationVersion:'UNKNOWN'}),/catálogo/);
});

test('antecipação de compras usa 7,32% para CNPJ interestadual, exclui CPF e preserva versões', () => {
  const purchase=(document='123.456.789-00',uf='SP',nature='2102001')=>{
    const input=row(document,'Fornecedor sintético','1','150,00'); input[9]=uf; input[11]=nature;
    input[24]='10,00'; input[25]='900,00'; input[26]='2,00'; input[27]='1,00'; return input;
  };
  const inputs=[purchase(),purchase('11222333000181'),purchase('123456789012'),purchase(''),purchase('12345678900','MG'),
    purchase('12345678900','','2102'),purchase('12345678900','SP','1202'),purchase('12345678900','SP','8000102'),purchase('12.abc.345/01de-35'),purchase('11222333000182')];
  const report=parsePurchaseMatrix([header,...inputs],0,{issuerUf:'MG'});
  assert.deepEqual(report.errors,[]);
  assert.deepEqual(report.rows.map(value=>value.anticipation.reason),['CPF_EXCLUDED','ELIGIBLE','NOT_CNPJ','NOT_CNPJ','CPF_EXCLUDED','CPF_EXCLUDED','NOT_PURCHASE','SERVICE_PURCHASE_EXCLUDED','ELIGIBLE','NOT_CNPJ']);
  assert.equal(report.rows[0].totalCents,14100); assert.equal(report.rows[0].anticipation.amountCents,0);
  assert.equal(report.totalCents,141000); assert.equal(report.components.accessoryCents,900000);
  assert.deepEqual(report.anticipation,{version:ANTICIPATION_VERSION,ratePercent:7.32,issuerUf:'MG',eligibleLines:2,baseCents:28200,amountCents:2064,pendingLines:0});
  for(const nature of ['8000','8000002','8000102','8.000.102']) {
    const service=parsePurchaseMatrix([header,purchase('12345678900','',nature)],0,{});
    assert.equal(service.rows[0].anticipation.reason,'SERVICE_PURCHASE_EXCLUDED');
    assert.equal(service.anticipation.pendingLines,0);assert.equal(service.anticipation.baseCents,0);
    assert.equal(service.rows[0].totalCents,14100);assert.equal(service.rows[0].natureOperation,'SERVICO_COMPRA');
  }
  const missing=parsePurchaseMatrix([header,purchase()],0,{});
  assert.equal(missing.anticipation.pendingLines,0); assert.equal(missing.rows[0].anticipation.reason,'CPF_EXCLUDED');
  assert.equal(parsePurchaseMatrix([header,purchase('11222333000181')]).anticipation.pendingLines,1);
  assert.equal(parsePurchaseMatrix([header,purchase('11222333000182')]).anticipation.pendingLines,0);
  const cpfOnly=parsePurchaseMatrix([header,purchase('11222333000181')],0,{issuerUf:'MG',anticipationVersion:ANTICIPATION_PREVIOUS_VERSION});
  assert.equal(cpfOnly.anticipation.amountCents,0);assert.equal(cpfOnly.rows[0].anticipation.reason,'NOT_CPF');
  const historical=parsePurchaseMatrix([header,purchase('11222333000181')],0,{issuerUf:'MG',anticipationVersion:ANTICIPATION_LEGACY_VERSION});
  assert.equal(historical.rows[0].anticipation.amountCents,1032); assert.equal(historical.anticipation.version,ANTICIPATION_LEGACY_VERSION);
  const v3Service=parsePurchaseMatrix([header,purchase('11222333000181','SP','8000102')],0,{issuerUf:'MG',anticipationVersion:ANTICIPATION_CPF_CNPJ_VERSION});
  assert.equal(v3Service.rows[0].anticipation.amountCents,1032);assert.equal(v3Service.anticipation.version,ANTICIPATION_CPF_CNPJ_VERSION);
  const legacy=parsePurchaseMatrix([header,purchase()],0,{issuerUf:'MG',anticipationVersion:null});
  assert.equal(legacy.anticipation,null); assert.equal('anticipation' in legacy.rows[0],false);
  const legacyCatalog=parsePurchaseMatrix([header,purchase()],0,{issuerUf:'MG',operationVersion:null});
  assert.equal(legacyCatalog.anticipation,null); assert.equal('anticipation' in legacyCatalog.rows[0],false);
  assert.equal('anticipation' in parsePurchaseMatrix([header,purchase()],0,{type:'SALES'}),false);
  assert.throws(()=>parsePurchaseMatrix([header,purchase()],0,{anticipationVersion:'UNKNOWN'}),/antecipação/);
});


test('legacy resumed sales preserve the original classification and upload fields', () => {
  const input=row('123.456.789-00','Comprador sintético','','150,00');
  input[9]='SP'; input[11]='6108'; input[14]='Camiseta';
  const parsed=parsePurchaseMatrix([header,input],0,{type:'SALES',issuerUf:'MG',difalVersion:null});
  assert.equal(parsed.rows[0].operation,'OUTRAS');
  assert.equal('recipientUf' in parsed.rows[0],false);
  assert.equal('difal' in parsed.rows[0],false);
  assert.equal(parsed.difal,null);
});

test('5102 conserva receita e competências com saída zero; V5 e retomada V1 permanecem reproduzíveis', () => {
  const inputs = Array.from({length:12}, (_, month) => {
    const input = row('123.456.789-00','Comprador sintético','1','100,00');
    input[7]=`15/${String(month+1).padStart(2,'0')}/2025`;
    input[9]='RJ'; input[11]=month%2?'5102090':'5102001'; input[14]='REGATA SINTÉTICA';
    input[24]='10,00'; input[25]='900,00'; input[26]='5,00'; input[27]='1,00';
    return input;
  });
  const current = parsePurchaseMatrix([header,...inputs,inputs[0]],0,{type:'SALES',issuerUf:'MG'});
  assert.deepEqual(current.errors,[]); assert.equal(current.period.months,12); assert.equal(current.period.observedMonths,12);
  assert.equal(current.difal.version,DIFAL_VERSION); assert.equal(current.difal.eligibleLines,0);
  assert.equal(current.difal.baseCents,0); assert.equal(current.difal.amountCents,0);
  assert(current.rows.every(row=>row.operation==='VENDA' && row.difal.amountCents===0));
  assert.equal(current.totalCents,13*9400);
  const v5=parsePurchaseMatrix([header,...inputs,inputs[0]],0,{type:'SALES',issuerUf:'MG',difalVersion:DIFAL_CPF_ONLY_VERSION});
  assert.equal(v5.difal.amountCents,13*940);assert.equal(v5.difal.eligibleLines,13);
  const legacy = parsePurchaseMatrix([header,...inputs],0,{type:'SALES',issuerUf:'MG',difalVersion:'DIFAL_ESTIMATE_V1'});
  assert.equal(legacy.totalCents,12*9400); assert.equal(legacy.difal.amountCents,0);
  assert(legacy.rows.every(row=>row.operation==='OUTRAS'));
  assert.throws(()=>parsePurchaseMatrix([header,...inputs],0,{type:'SALES',difalVersion:'UNKNOWN'}));
});

test('relatório fiscal de 1.000.000 de linhas preserva a última e recusa o excedente', () => {
  const input = row('12345678900','Fornecedor sintético','1','1,00');
  const last = row('11222333000181','Fornecedor final','1','1,01');
  const matrix = [header, ...Array(999_999).fill(input),last];
  const report = parsePurchaseMatrix(matrix, 0, {type:'PURCHASES',uploadOnly:true});
  assert.equal(report.errors.length, 0);
  assert.equal(report.rows.length, 1_000_000);
  assert.equal(report.totalCents, 100_000_001);
  assert.equal(report.rows.at(-1).totalCents,101);
  assert.equal(report.uniqueCnpjs,1);
  report.rows.length=0;
  matrix.push(input);
  assert.throws(() => parsePurchaseMatrix(matrix, 0, {type:'PURCHASES',uploadOnly:true}), /1[.]000[.]000/);
});

test('leitura incremental de CSV não perde linhas depois das 21 da prévia nem altera campos',()=>{
  const input=row('12345678900','Fornecedor;\r\n sintético','1','10,01');
  input[11]='5102001';input[9]='SP';
  const matrix=[header,...Array(35).fill(input),row('11222333000181','Último','1','2,10')];
  const csv=matrix.map(r=>r.map(v=>'"'+v+'"').join(';')).join('\r\n\r\n');
  const file=openPurchaseCsv(Buffer.from(csv,'latin1'));
  const full=parsePurchaseMatrix(matrix,0,{type:'SALES',issuerUf:'MG'});
  const review=parsePurchaseMatrix(matrix.slice(0,21),0,{type:'SALES',issuerUf:'MG',records:file.records,uploadOnly:true});
  assert.deepEqual(review,{...full,rows:full.rows.map(({difal,...row})=>row)});
  assert.equal(file.encoding,'windows-1252');
  const records=Array.from(file.records());
  assert.equal(records.at(-1).sourceLine,108);
});

test('importador não perde o código completo 90005 e as subnaturezas de locação',()=>{
  const rows=['90005','90005.001','90005.002','90005.003','9000'].map(code=>{
    const input=row('12345678900','Locatário','1','100,00'); input[11]=code; input[9]='MG';return input;
  });
  const result=parsePurchaseMatrix([header,...rows],0,{type:'SALES',issuerUf:'MG',operationVersion:OPERATION_CATALOG_VERSION});
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.rows.map(r=>r.rawNatureCode),['90005','90005.001','90005.002','90005.003','9000']);
  assert(result.rows.every(r=>r.natureCode==='9000'));
});

test('prévia distingue 9005002 em célula numérica ou textual de outras saídas 9005',()=>{
  const rows=[9005002,'9005.002','9.005.002','9005','9005.003'].map(code=>{
    const input=row('12345678900','Locatário','1','100,00');input[11]=code;input[9]='MG';return input;
  });
  const result=parsePurchaseMatrix([header,...rows],0,{type:'SALES',issuerUf:'MG',operationVersion:OPERATION_CATALOG_VERSION});
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.rows.map(r=>r.rawNatureCode),['9005002','9005.002','9.005.002','9005','9005.003']);
  assert(result.rows.every(r=>r.natureCode==='9005'));
  assert.deepEqual(result.rows.map(r=>r.operation),['SERVICO','SERVICO','SERVICO','OUTRAS','OUTRAS']);
  assert.deepEqual(result.rows.map(r=>r.natureOperation),['SERVICO_VENDA','SERVICO_VENDA','SERVICO_VENDA','NAO_CLASSIFICADA','NAO_CLASSIFICADA']);
});

test('Uma leitura CSV mantém linhas físicas com campos multilinha e linhas vazias',()=>{
  const csv='a;b\r\n\r\n"dois\r\ncampos";x\r\n;\nfinal;y';
  const parsed=decodePurchaseCsv(new TextEncoder().encode(csv).buffer);
  assert.deepEqual(parsed.sourceLines,[1,3,6]);
  assert.equal(parsed.matrix[1][0],'dois\r\ncampos');
});
