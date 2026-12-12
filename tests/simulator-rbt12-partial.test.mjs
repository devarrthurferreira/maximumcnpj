import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAnalysisPeriod} from '../public/analysis-period.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {baselineMonth,calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {buildRbt12Schedule,buildSimulationRbt12Schedule,reconcileSection22Extraction} from '../public/simulator-rbt12.js';
import {section22} from './fixtures/section22.ts';

// Histórico sintético de junho/2025 a agosto/2026. Julho/2025 foi declarado sem
// movimento. Fevereiro a maio/2025, em contraste, não aparecem no extrato.
const revenueCents=[
  1_800_000,0,1_600_000,6_000_000,6_000_000,6_000_000,6_000_000,
  6_000_000,7_000_000,7_500_000,8_000_000,7_800_125,14_000_000,14_500_000,8_200_050
];
const expectedCents=[33_400_000,40_400_000,47_900_000,55_900_000,63_700_125,75_900_125,90_400_125,97_000_175];
const range={startMonth:'2026-02',endMonth:'2026-09',months:8};
const period=buildAnalysisPeriod(range,range);
const reports=period.includedMonths.map((sourceMonth,i)=>({
  sourceMonth,month:i+2,salesLines:1,purchaseLines:1,
  fields:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:revenueCents[8+i]??9_000_000,
    serviceRevenueCents:0,purchasesOptantCents:0,purchasesNonOptantCents:2_000_000}
}));

function extraction(){
  const priorRevenues=revenueCents.map((totalCents,i)=>{
    const date=new Date(Date.UTC(2025,5+i,1)).toISOString().slice(0,7);
    return {month:date,period:date.slice(5)+'/'+date.slice(0,4),internalCents:totalCents,
      externalCents:0,totalCents,usedInRbt12:i>=3};
  });
  const source=section22(expectedCents.at(-1));
  return {...source,pa:'09/2026',priorRevenues,rbt12Window:priorRevenues.slice(3),
    rbt12Basis:{...source.rbt12Basis,startMonth:'2025-09',endMonth:'2026-08'}};
}

function calculate(schedule){
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:970001.75};
  const inputs=reports.map(row=>baselineMonth(row,{rent:2000,adminExpenses:500}));
  return calculateMonthlySimulation(draft,reports,inputs,'sales',schedule,period).result;
}
const regime=(result,id)=>result.regimes.find(entry=>entry.id===id);

test('Fev–Set: usa a soma de 8 a 11 competências, mostra as faltantes e preserva as quatro janelas completas',()=>{
  const source=extraction(),original=structuredClone(source);
  assert.equal(reconcileSection22Extraction(source).rbt12Cents,97_000_175);
  const schedule=buildSimulationRbt12Schedule(source,reports,period);
  assert.equal(schedule.complete,false);
  assert.deepEqual(schedule.rows.map(row=>row.rbt12Cents),expectedCents);
  assert.deepEqual(schedule.rows.map(row=>row.window.length),[8,9,10,11,12,12,12,12]);
  const missing=['2025-02','2025-03','2025-04','2025-05'];
  for(const [i,row] of schedule.rows.entries()){
    assert.equal(row.status,i<4?'PARTIAL':'CONFIRMED');
    assert.equal(row.sourceMonth,reports[i].sourceMonth);
    assert.deepEqual(row.missingMonths,missing.slice(i));
    assert.equal(row.window.reduce((sum,item)=>sum+item.totalCents,0),row.rbt12Cents);
    assert.ok(row.window.every(item=>item.month<row.sourceMonth));
  }
  assert.equal(schedule.rows[0].window.find(row=>row.month==='2025-07').totalCents,0);
  assert.deepEqual(source,original);
});

test('Simples Puro e Híbrido fecham o DAS mensal e consolidado com a referência parcial de cada competência',()=>{
  const schedule=buildSimulationRbt12Schedule(extraction(),reports,period);
  const result=calculate(schedule),calendar=buildMonthlyDre(result,2027);
  assert.equal(result.simplesDiagnostic.available,true);
  assert.deepEqual(result.monthlyResults.map(row=>row.engineInput.rbt12),expectedCents.map(value=>value/100));
  assert.deepEqual(calendar.months.map(month=>month.rbt12Cents),expectedCents);
  // Anexo I, faixas 2 a 4. O Híbrido aplica a alíquota efetiva à venda
  // dividida por 1,105 e retém 84,5% da partilha. Arredondamento por mês.
  const das={
    pure:[386509,455198,528518,547613,1025385,1121659,673311,754237],
    hybrid:[295566,348093,404161,418763,784118,857739,514885,576770]
  };
  for(const [id,cents] of Object.entries(das)){
    const monthly=cents.map(value=>-value/100),annual=-cents.reduce((sum,value)=>sum+value,0)/100;
    assert.equal(regime(result,id).available,true);
    assert.deepEqual(result.monthlyResults.map(row=>regime(row.result,id).dre.das),monthly);
    assert.equal(regime(result,id).dre.das,annual);
    const calendarDas=regime(calendar,id).rows.find(row=>row.key==='das');
    assert.deepEqual(calendarDas.months,monthly);
    assert.equal(calendarDas.annual,annual);
  }
  // A troca da referência do Simples não altera nenhuma linha dos dois lucros.
  const fixed=calculate(null);
  for(const id of ['presumed','actual']){
    assert.deepEqual(regime(result,id).dre,regime(fixed,id).dre);
    assert.deepEqual(result.monthlyResults.map(row=>regime(row.result,id).dre),
      fixed.monthlyResults.map(row=>regime(row.result,id).dre));
  }
});

test('Zero explícito no único mês disponível é distinto de uma janela sem histórico',()=>{
  const source=extraction();
  source.priorRevenues=source.priorRevenues.filter(row=>row.month==='2025-07');
  const [empty,known]=buildRbt12Schedule(source,['2025-07','2025-08']).rows;
  assert.equal(empty.status,'MISSING_MONTHS');
  assert.equal(empty.rbt12Cents,null);
  assert.equal(known.status,'PARTIAL');
  assert.equal(known.rbt12Cents,0);
  assert.equal(known.missingMonths.length,11);
  assert.ok(!known.missingMonths.includes('2025-07'));
  // Estimar para comparação não autoriza marcar um extrato inválido como conciliado.
  assert.throws(()=>reconcileSection22Extraction(source),TypeError);
});

test('A estimativa rejeita valor adulterado e mês faltante omitido da memória',()=>{
  const schedule=buildSimulationRbt12Schedule(extraction(),reports,period);
  for(const mutate of [row=>row.rbt12Cents++,row=>row.missingMonths.pop(),row=>row.window.push({...row.window[0]})]){
    const invalid=structuredClone(schedule);
    mutate(invalid.rows[0]);
    assert.throws(()=>calculate(invalid),TypeError);
  }
});


test('Sem PDF, apenas receitas do relatório de saídas com cobertura entram na estimativa, nunca vendas futuras',()=>{
  const partial=buildSimulationRbt12Schedule(null,reports,{salesMissingMonths:['2026-02','2026-04']});
  const [feb,mar,apr,may]=partial.rows;
  assert.equal(feb.status,'MISSING_MONTHS');
  assert.equal(feb.rbt12Cents,null);
  assert.equal(mar.status,'CURRENT_MONTH');
  assert.equal(mar.rbt12Cents,reports[1].fields.salesCpfCents);
  assert.equal(mar.window.length,0);
  assert.deepEqual(apr.window.map(row=>row.month),['2026-03']);
  assert.equal(apr.rbt12Cents,mar.rbt12Cents);
  assert.equal(may.status,'PARTIAL');
  assert.ok(may.missingMonths.includes('2026-04'));
  assert.equal(may.rbt12Cents,mar.rbt12Cents);
  const zero=structuredClone(reports);
  zero[0].fields.salesCpfCents=0;
  const rows=buildSimulationRbt12Schedule(null,zero,period).rows;
  assert.equal(rows[1].window.length,1);
  assert.equal(rows[1].rbt12Cents,0);
  assert.equal(rows[1].status,'PARTIAL');
  assert.throws(()=>buildSimulationRbt12Schedule(null,[reports[0],reports[0]],{salesMissingMonths:['2026-02']}),TypeError);
});
