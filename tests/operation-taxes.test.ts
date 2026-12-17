import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OPERATION_CATALOG_GROUPS} from '../src/operation-catalog.ts';
import {calculateDifal,summarizeDifal,DIFAL_VERSION,DIFAL_OPT_IN_VERSION,outgoingDifalReferenceVersion,DIFAL_CPF_ONLY_VERSION,DIFAL_CPF_CNPJ_VERSION,DIFAL_CATALOG_VERSION} from '../src/difal.ts';
import {calculateAnticipation,summarizeAnticipation,ANTICIPATION_VERSION,ANTICIPATION_SERVICE_EXCLUSION_VERSION,ANTICIPATION_CPF_CNPJ_VERSION,ANTICIPATION_PREVIOUS_VERSION,ANTICIPATION_LEGACY_VERSION} from '../src/icms-anticipation.ts';

const sale={totalCents:100_005,document:'12345678901',issuerUf:'MG',recipientUf:'SP'};
const historicalDifal = (input: Parameters<typeof calculateDifal>[0], version: Parameters<typeof calculateDifal>[1] = DIFAL_CPF_ONLY_VERSION) => calculateDifal(input, version);
test('DIFAL V5 usa catálogo VENDA e UF real; e preserva regras V1/V2/V3/V4',()=>{
  for(const nature of OPERATION_CATALOG_GROUPS.VENDA)assert.deepEqual(historicalDifal({...sale,natureCode:nature+'002',description:'Texto não altera catálogo'}),
    {eligible:true,baseCents:100_005,amountCents:10_001,reason:'ELIGIBLE'});
  assert.equal(historicalDifal({...sale,natureCode:'5405'}).eligible,true);
  assert.equal(historicalDifal({...sale,natureCode:'5405',description:'Venda'},'DIFAL_ESTIMATE_V2').eligible,false);
  assert.equal(historicalDifal({...sale,natureCode:'5102'},'DIFAL_ESTIMATE_V1').eligible,false);
  assert.equal(historicalDifal({...sale,natureCode:'5102'},'DIFAL_ESTIMATE_V2').eligible,true);
  for(const code of ['9000002','8000102','6949','1202','6202','9999'])assert.equal(historicalDifal({...sale,natureCode:code,description:'Venda'}).eligible,false);
  assert.equal(historicalDifal({...sale,natureCode:'6102',recipientUf:'MG'}).reason,'SAME_UF');
  assert.equal(historicalDifal({...sale,natureCode:'6102',document:'12345678000199'}).reason,'NOT_CPF');
  assert.equal(summarizeDifal([{...sale,natureCode:'6102',recipientUf:''}],'MG',DIFAL_CPF_ONLY_VERSION).pendingLines,1);
});
test('referência exclusiva da empresa 856 conserva V6 e apura por venda interestadual a CPF',()=>{
  for(const code of ['856',856])assert.equal(outgoingDifalReferenceVersion(code),DIFAL_OPT_IN_VERSION);
  for(const code of [undefined,null,'0856','856 - METALUM','857'])assert.equal(outgoingDifalReferenceVersion(code),DIFAL_VERSION);
  const row={...sale,natureCode:'6.108.001',totalCents:15_005};
  assert.equal(calculateDifal(row).reason,'OUTGOING_DISABLED');
  assert.deepEqual(calculateDifal(row,DIFAL_OPT_IN_VERSION),{eligible:true,baseCents:15_005,amountCents:1501,reason:'ELIGIBLE'});
  for(const exception of [{recipientUf:'MG'},{document:'11222333000181'},{documentSpecies:'NFC-e'},
    ...['9000','6202','6949','5551.001','6551','6353','5933'].map(natureCode=>({natureCode}))]){
    assert.equal(calculateDifal({...row,...exception},DIFAL_OPT_IN_VERSION).eligible,false);
  }
  const data=[row,row,{...row,recipientUf:''}];
  assert.deepEqual(summarizeDifal(data,'MG',DIFAL_OPT_IN_VERSION),{version:DIFAL_OPT_IN_VERSION,ratePercent:10,issuerUf:'MG',
    eligibleLines:2,baseCents:30_010,amountCents:3002,pendingLines:1});
});
test('antecipação V5 usa somente COMPRAS, 7,32% por linha e pendências explícitas',()=>{
  const purchase={...sale,document:'11222333000181'};
  for(const nature of OPERATION_CATALOG_GROUPS.COMPRAS)assert.deepEqual(calculateAnticipation({...purchase,natureCode:nature}),
    {eligible:true,baseCents:100_005,amountCents:7320,reason:'ELIGIBLE'});
  for(const natureCode of ['1202','2202','6202','5102','9000','1949','9999'])assert.equal(calculateAnticipation({...purchase,natureCode}).reason,'NOT_PURCHASE');
  assert.equal(calculateAnticipation({...purchase,natureCode:'2102',recipientUf:'MG'}).reason,'SAME_UF');
  assert.equal(calculateAnticipation({...purchase,natureCode:'1102',totalCents:1250}).amountCents,92);
  assert.equal(calculateAnticipation({...purchase,natureCode:'1102',totalCents:NaN}).reason,'INVALID_TOTAL');
  const summary=summarizeAnticipation([{...purchase,natureCode:'1102'},{...purchase,natureCode:'8000102',recipientUf:''},{...purchase,natureCode:'2102',recipientUf:''},{...purchase,natureCode:'1202'}],'MG');
  assert.equal(summary.eligibleLines,1);assert.equal(summary.pendingLines,1);assert.equal(summary.amountCents,7320);
});

test('V4 exclui todo prefixo 8000 sem base nem pendência; V1/V2/V3 mantêm serviços históricos',()=>{
  const natures=['8000','8000002','8000102','8000999999','8.000.102',8000102];
  for(const natureCode of natures) {
    for(const document of [sale.document,'11222333000181','12ABC34501DE35','123456789012','']) {
      for(const [issuerUf,recipientUf] of [['MG','SP'],['MG',''],['','SP'],['','']]) {
        const input={...sale,natureCode,document,issuerUf,recipientUf},before={...input};
        assert.deepEqual(calculateAnticipation(input),{eligible:false,baseCents:0,amountCents:0,reason:'SERVICE_PURCHASE_EXCLUDED'});
        const summary=summarizeAnticipation([input],issuerUf);
        assert.equal(summary.baseCents,0);assert.equal(summary.amountCents,0);assert.equal(summary.pendingLines,0);assert.equal(summary.eligibleLines,0);
        assert.deepEqual(input,before);
      }
    }
    for(const version of [ANTICIPATION_LEGACY_VERSION,ANTICIPATION_PREVIOUS_VERSION,ANTICIPATION_CPF_CNPJ_VERSION]) {
      assert.deepEqual(calculateAnticipation({...sale,natureCode},version),{eligible:true,baseCents:100005,amountCents:7320,reason:'ELIGIBLE'});
      assert.equal(calculateAnticipation({...sale,natureCode,recipientUf:''},version).reason,'MISSING_RECIPIENT_UF');
    }
    assert.equal(calculateAnticipation({...sale,natureCode,document:'11222333000181'},ANTICIPATION_CPF_CNPJ_VERSION).amountCents,7320);
    assert.equal(calculateAnticipation({...sale,natureCode,document:'11222333000182'},ANTICIPATION_CPF_CNPJ_VERSION).reason,'NOT_CPF_OR_CNPJ');
  }
});

test('antecipação V2 calcula somente CPF; V1 explícita preserva PJ e ausências históricas',()=>{
  for(const document of ['00000000000191','123456789012','','ABC',undefined]){
    assert.equal(calculateAnticipation({...sale,natureCode:'1102',document},ANTICIPATION_PREVIOUS_VERSION).reason,'NOT_CPF');
    assert.equal(calculateAnticipation({...sale,natureCode:'1102',document,issuerUf:'',recipientUf:''},ANTICIPATION_PREVIOUS_VERSION).reason,'NOT_CPF');
    assert.equal(calculateAnticipation({...sale,natureCode:'1102',document},ANTICIPATION_LEGACY_VERSION).eligible,true);
  }
  assert.equal(calculateAnticipation({...sale,natureCode:'1102',document:'123.456.789-01'},ANTICIPATION_PREVIOUS_VERSION).eligible,true);
  assert.equal(summarizeAnticipation([{...sale,natureCode:'1102',document:'00000000000191',recipientUf:''}],'MG',ANTICIPATION_PREVIOUS_VERSION).pendingLines,0);
  assert.equal(summarizeAnticipation([{...sale,natureCode:'1102'}],'MG').version,ANTICIPATION_VERSION);
  assert.equal(summarizeAnticipation([{...sale,natureCode:'1102'}],'MG',ANTICIPATION_LEGACY_VERSION).version,ANTICIPATION_LEGACY_VERSION);
});


test('DIFAL histórico V5 inclui CPF; entrada atual V5 exclui CPF e V4 permanece reproduzível',()=>{
  for(const document of ['123.456.789-01','00.000.000/0001-91','12.abc.345/01de-35']) {
    const cpf=/^\d{11}$/.test(document.replace(/[./\-]/g,''));
    for(const status of ['OPTANTE','NAO_OPTANTE','NAO_CONFIRMADO',undefined]) {
      assert.equal(historicalDifal({...sale,natureCode:'5405002',document,status}).amountCents,cpf?10001:0);
      assert.equal(historicalDifal({...sale,natureCode:'5405002',document,status},DIFAL_CPF_CNPJ_VERSION).amountCents,10001);
      assert.equal(calculateAnticipation({...sale,natureCode:'2102002',document,status}).amountCents,cpf?0:7320);
    }
    assert.equal(historicalDifal({...sale,natureCode:'6102',document,recipientUf:''}).reason,cpf?'MISSING_RECIPIENT_UF':'NOT_CPF');
    assert.equal(calculateAnticipation({...sale,natureCode:'1102',document,issuerUf:''}).reason,cpf?'CPF_EXCLUDED':'MISSING_ISSUER_UF');
  }
  for(const document of ['00000000000192','12ABC34501DE36','123456789012','ABC','',undefined]) {
    assert.equal(historicalDifal({...sale,natureCode:'6102',document}).reason,'NOT_CPF');
    assert.equal(calculateAnticipation({...sale,natureCode:'1102',document}).reason,'NOT_CNPJ');
  }
  for(const version of ['DIFAL_ESTIMATE_V1','DIFAL_ESTIMATE_V2',DIFAL_CATALOG_VERSION] as const) {
    assert.equal(historicalDifal({...sale,natureCode:'6102',document:'00000000000191'},version).reason,'NOT_CPF');
  }
  assert.equal(historicalDifal({...sale,natureCode:'5405',description:'Remessa'},DIFAL_CATALOG_VERSION).eligible,true);
  const zero=summarizeDifal([{...sale,natureCode:'6102',document:'00000000000191',recipientUf:''},{...sale,natureCode:'6102',recipientUf:'MG'}],'MG');
  assert.deepEqual(zero,{version:DIFAL_VERSION,ratePercent:10,issuerUf:'MG',eligibleLines:0,baseCents:0,amountCents:0,pendingLines:0});
  assert.equal(summarizeAnticipation([{...sale,natureCode:'1102',document:'00000000000191'}],'MG').version,ANTICIPATION_VERSION);
});

test('Node e Python concordam na saída desativada atual e nas cinco versões históricas',()=>{
  const cases=[];
  for(const version of [DIFAL_VERSION,DIFAL_CPF_ONLY_VERSION,DIFAL_CPF_CNPJ_VERSION,DIFAL_CATALOG_VERSION,'DIFAL_ESTIMATE_V2','DIFAL_ESTIMATE_V1'] as const)
    for(const natureCode of ['6102','5102001','5405','9000','8000','6202'])
      for(const document of ['12345678901','123.456.789-01','11222333000181','12ABC34501DE35','11222333000182','123456789012',''])
        for(const [issuerUf,recipientUf] of [['MG','SP'],['MG',''],['','SP'],['MG','MG']])
          cases.push({input:{...sale,natureCode,document:version==='DIFAL_ESTIMATE_V1'||version==='DIFAL_ESTIMATE_V2'?document.replace(/[./\-]/g,''):document,issuerUf,recipientUf,operation:'VENDA'},version});
  const directory=mkdtempSync(join(tmpdir(),'maximum-difal-parity-')),fixture=join(directory,'cases.json');
  try {
    writeFileSync(fixture,JSON.stringify(cases.map(({input,version})=>({input,version,expected:calculateDifal(input,version)}))));
    const source='import json,sys\nfrom reporting.difal import calculate_difal\nwith open(sys.argv[1]) as source: cases=json.load(source)\nfor case in cases:\n actual=calculate_difal(case["input"],case["input"]["issuerUf"],case["version"])\n assert actual==case["expected"], (case,actual)\nprint(len(cases))';
    const count=Number(execFileSync('python',['-c',source,fixture],{encoding:'utf8',timeout:15000}));
    assert.equal(count,cases.length);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('Node e Python concordam na antecipação atual e em todas as versões históricas',()=>{
  const cases=[];
  for(const version of [ANTICIPATION_VERSION,ANTICIPATION_SERVICE_EXCLUSION_VERSION,ANTICIPATION_CPF_CNPJ_VERSION,ANTICIPATION_PREVIOUS_VERSION,ANTICIPATION_LEGACY_VERSION])
    for(const natureCode of ['2102','1102001','8000','8000002','8000102','8.000.102','1202','6202'])
      for(const document of ['12345678901','11222333000181','12ABC34501DE35','11222333000182','123456789012',''])
        for(const [issuerUf,recipientUf] of [['MG','SP'],['MG',''],['','SP'],['MG','MG']])
          cases.push({input:{...sale,natureCode,document,issuerUf,recipientUf},version});
  const directory=mkdtempSync(join(tmpdir(),'maximum-anticipation-parity-')),fixture=join(directory,'cases.json');
  try {
    writeFileSync(fixture,JSON.stringify(cases.map(({input,version})=>({input,version,expected:calculateAnticipation(input,version)}))));
    const source='import json,sys\nfrom reporting.anticipation import calculate_anticipation\nwith open(sys.argv[1]) as source: cases=json.load(source)\nfor case in cases:\n actual=calculate_anticipation(case["input"],case["input"]["issuerUf"],case["version"])\n assert actual==case["expected"], (case,actual)\nprint(len(cases))';
    const count=Number(execFileSync('python',['-c',source,fixture],{encoding:'utf8',timeout:15000}));
    assert.equal(count,cases.length);
  } finally {rmSync(directory,{recursive:true,force:true});}
});
