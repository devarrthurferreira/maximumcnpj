import test from 'node:test';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {irpjQuarterlyFixture} from './fixtures/irpj-quarterly.mjs';
import {calculateSimulation,calculateTax,EXAMPLE_INPUT} from '../public/simulator-engine.js';
import {assessQuarterlyIncomeTaxes} from '../public/simulator-income-tax.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {reconcileIrpj} from '../public/irpj-reconciliation.js';
import {QUARTERLY_IRPJ_RECONCILIATION_KEYS,usesQuarterlyIncomeTax} from '../public/irpj-quarter-reconciliation.js';
import {buildDrePresentation,capturedDreRows,unifiedDreRows} from '../public/simulator-dre.js';
import {buildDreCsv} from '../public/simulator-dre-export.js';
import {renderAnnualDre,renderCompleteMonthlyDre,renderDreCompleteDetails,renderDrePrintDocument} from '../public/simulator-dre-view.js';

const record=(result,id)=>result.regimes.find(row=>row.id===id);
const row=(presentation,key)=>capturedDreRows(presentation).find(row=>row.key===key);
const frame=(result,sourceMonth,id)=>result.monthlyResults.find(entry=>entry.sourceMonth===sourceMonth).result.incomeTaxAssessment.regimes[id];
const presentation=saved=>buildDrePresentation({...saved,calendar:saved.monthlyDre});
const month=(number,salesRevenue=0,serviceRevenue=0,preTax=0)=>({sourceMonth:`2025-${String(number).padStart(2,'0')}`,month:number,salesRevenue,serviceRevenue,preTax});

// This minimal saved-result adapter isolates the proof of full-year metadata from
// the product's Jan–Sep import window. It never supplies defaults to the validator.
function capturedAssessment(inputs){
  const calculated=assessQuarterlyIncomeTaxes({year:2027,months:inputs});
  const regimes=container=>['presumed','actual'].map(id=>({id,available:true,dre:{irpj:container.regimes[id].movement===null?null:-container.regimes[id].movement.irpjTotalCents/100,
    csll:container.regimes[id].movement===null?null:-container.regimes[id].movement.csllCents/100}}));
  return {version:'1.20.0-quarterly-income-tax',incomeTaxAssessment:calculated.incomeTaxAssessment,regimes:regimes(calculated.incomeTaxAssessment),
    monthlyResults:inputs.map(input=>({sourceMonth:input.sourceMonth,month:input.month,result:{incomeTaxAssessment:calculated.monthlyAssessments[input.sourceMonth],
      regimes:regimes(calculated.monthlyAssessments[input.sourceMonth]).map(regime=>({...regime,dre:{...regime.dre,sales:input.salesRevenue,services:input.serviceRevenue,preTax:input.preTax}}))}}))};
}

test('Jan–Set normal, additional and movement reconcile without summing monthly accumulations',()=>{
  const saved=irpjQuarterlyFixture(),before=structuredClone(saved),p=presentation(saved),checked=reconcileIrpj(saved.result,'presumed');
  assert.equal(p.irpjReconciliation.version,'IRPJ_RECONCILIATION_V2');
  assert.deepEqual(p.irpjReconciliation.rows.map(item=>item.key),QUARTERLY_IRPJ_RECONCILIATION_KEYS);
  assert.equal(checked.status,'PROVISIONAL');assert.equal(checked.closure.available,false);
  assert.deepEqual(Object.values(checked.values),[82102.1328,60000,60000,22102.1328,12315.32,2210.21,14525.53,0,14525.53]);
  assert.deepEqual(row(p,'irpjTotalAssessed').monthlyValues.presumed,[8262.77,14472.98,14525.53]);
  assert.deepEqual(row(p,'irpjCurrentMovement').monthlyValues.presumed,[8262.77,6210.21,52.55]);
  assert.deepEqual(row(p,'irpjBasic').monthlyValues.presumed,[-6157.66,-4926.13,-1231.53]);
  assert.deepEqual(row(p,'irpjAdditional').monthlyValues.presumed,[-2105.11,-1284.08,1178.98]);
  assert.deepEqual(row(p,'irpj').monthlyValues.presumed,[-8262.77,-6210.21,-52.55]);
  assert.deepEqual(row(p,'irpjAdditionalLimit').monthlyValues.presumed,[20000,40000,60000]);
  const keys=unifiedDreRows(p).map(item=>item.key);
  assert(keys.includes('irpj'),'O IRPJ está distribuído no resultado da DRE e no quadro de impostos.');
  const taxes=p.taxStatement.rows.filter(item=>item.key==='irpj');assert.equal(taxes.length,1);
  assert.deepEqual(taxes[0].monthlyValues.presumed,[8262.77,6210.21,52.55]);assert.equal(taxes[0].values.presumed,14525.53);
  for(const key of ['irpjBasic','irpjAdditional',...QUARTERLY_IRPJ_RECONCILIATION_KEYS])assert.equal(keys.filter(value=>value===key).length,1);
  assert.equal(keys.filter(value=>value==='taxesDeduction').length,0);
  assert.deepEqual(saved,before);
});

test('Real loss month reverses normal and additional provision without becoming a tax refund',()=>{
  const saved=irpjQuarterlyFixture(),p=presentation(saved);
  assert.deepEqual(saved.result.monthlyResults.map(entry=>Math.round(record(entry.result,'actual').dre.preTax*100)/100),[100000,-80000,0]);
  const feb=reconcileIrpj(saved.result,'actual',{sourceMonth:'2025-02'});
  assert.equal(feb.status,'PROVISIONAL');assert.equal(feb.closure.available,false);
  assert.deepEqual(feb.componentMovements,{normal:-12000,additional:-8000,total:-20000});
  assert.deepEqual([feb.values.irpjTaxBase,feb.values.irpjTotalAssessed,feb.values.irpjPreviousProvision,feb.values.irpjCurrentMovement],[20000,3000,23000,-20000]);
  assert.deepEqual(row(p,'irpj').monthlyValues.actual,[-23000,20000,0]);
  assert.deepEqual(row(p,'irpjTotalAssessed').monthlyValues.actual,[23000,3000,3000]);
  assert.equal(row(p,'irpjAdditional').monthlyValues.actual[1],8000);
  assert.equal(reconcileIrpj(saved.result,'actual').values.irpjTotalAssessed,3000);
  assert.equal(row(p,'totalTaxes').values.actual,record(saved.result,'actual').totalTaxes);
});

test('Lucro Real com base trimestral negativa ou nula não calcula IRPJ e CSLL novos',()=>{
  for(const preTax of [-85000,0]){
    const inputs=[month(1,150000,0,preTax),month(2,0,0,0),month(3,0,0,0)];
    const result=capturedAssessment(inputs),checked=reconcileIrpj(result,'actual'),quarter=result.incomeTaxAssessment.regimes.actual.periods[0];
    assert.equal(checked.available,true);assert.equal(checked.values.irpjTaxBase,0);
    assert.equal(checked.values.irpjNormalAssessed,0);assert.equal(checked.values.irpjAdditionalAssessed,0);
    assert.equal(checked.values.irpjTotalAssessed,0);
    assert.equal(quarter.provision.irpjTotalCents,0);assert.equal(quarter.provision.csllCents,0);
    for(const entry of result.monthlyResults){
      const taxes=record(entry.result,'actual').dre;
      assert.equal(Math.abs(taxes.irpj),0);assert.equal(Math.abs(taxes.csll),0);
    }
    assert.match(quarter.reason,/Sem base tributável positiva/);
  }
});

test('histórico com prejuízo acumulado do Real usa IRPJ zero e mantém prova mensal e memória',()=>{
  const values=[50000,20000,10000,-180000,-10000,-5000,-5000,-5000,-5000];
  const months=values.map((v,index)=>month(index+1,100000,0,v));
  const resultTax=assessQuarterlyIncomeTaxes({year:2027,months,annualLossZeroForReal:true});
  const regimeRows=container=>['presumed','actual'].map(id=>{
    const assessed=container.regimes[id],movement=assessed.movement;
    return {id,available:assessed.available,dre:{irpj:movement?-movement.irpjTotalCents/100:null,
      csll:movement?-movement.csllCents/100:null}};
  });
  const result={version:'1.32.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1',analysisPeriod:{version:'JAN_SEP_V1'},
    incomeTaxAssessment:resultTax.incomeTaxAssessment,regimes:regimeRows(resultTax.incomeTaxAssessment),
    monthlyResults:months.map(m=>({sourceMonth:m.sourceMonth,month:m.month,
      result:{incomeTaxAssessment:resultTax.monthlyAssessments[m.sourceMonth],
        regimes:regimeRows(resultTax.monthlyAssessments[m.sourceMonth]).map(r=>({...r,dre:{...r.dre,
          sales:m.salesRevenue,services:m.serviceRevenue,preTax:m.preTax}}))}}))};
  const checked=reconcileIrpj(result,'actual');
  assert.equal(checked.available,true,checked.reason);assert.equal(checked.values.irpjTotalAssessed,0);
  assert.equal(Math.abs(result.regimes.find(row=>row.id==='actual').dre.irpj),0);
  for(const m of months){
    const monthChecked=reconcileIrpj(result,'actual',{sourceMonth:m.sourceMonth});
    assert.equal(monthChecked.available,true,monthChecked.reason);
    assert.equal(monthChecked.values.irpjCurrentMovement,0);
  }
  const tampered=structuredClone(result);delete tampered.incomeTaxAssessment.realAnnualLossZero;
  assert.equal(reconcileIrpj(tampered,'actual').available,false);
});

test('Jan–Set counts only captured months when calculating the cumulative limit',()=>{
  const saved=irpjQuarterlyFixture({sales:[1000000,100000],rents:[],months:[1,3]}),p=presentation(saved);
  const checked=reconcileIrpj(saved.result,'presumed');
  assert.equal(checked.available,true);assert.equal(checked.status,'PROVISIONAL');assert.equal(checked.closure.taxes,null);
  assert.equal(checked.values.irpjAdditionalLimit,40000);assert.equal(checked.values.irpjAdditionalAssessed,4114.32);
  assert.deepEqual(p.months.map(value=>value.sourceMonth),['2025-01','2025-03']);
  assert.equal(row(p,'irpjTaxBase').monthlyValues.presumed.length,2);
  const jan=reconcileIrpj(saved.result,'presumed',{sourceMonth:'2025-01'});
  assert.equal(jan.values.irpjAdditionalLimit,20000);assert.equal(jan.values.irpjAdditionalAssessed,5376.65);
  assert.equal(reconcileIrpj(saved.result,'presumed',{sourceMonth:'2025-02'}).available,false);
  assert.match(p.irpjReconciliation.frames.presumed.period.reason,/2 de 9/);
});

test('Jan–Set mantém a provisão do mês anterior entre trimestres e fecha só na nona competência',()=>{
  for(const [rent,base,irpj,csll] of [[50000,16787.38,251811,151086],[90000,0,0,0]]){
    const {result}=irpjQuarterlyFixture({sales:Array(9).fill(10000),rents:[0,0,0,rent]});
    assert.equal(result.incomeTaxAssessment.method,'JAN_SEP_CUMULATIVE_PROVISION');
    assert.equal(result.incomeTaxAssessment.realAnnualLossZero,undefined);
    for(const id of ['actual','presumed']){
      const checked=reconcileIrpj(result,id);
      assert.equal(checked.available,true,checked.reason);
      assert.equal(checked.scope,'PERIOD');assert.equal(checked.status,'CONFIRMED');
      assert.equal(checked.values.irpjTaxBase,id==='actual'?base:6638.9904);
      assert.equal(checked.values.irpjAdditionalLimit,180000);
      assert.equal(checked.closure.taxes.irpjTotalCents,id==='actual'?irpj:99585);
      assert.equal(checked.closure.taxes.csllCents,id==='actual'?csll:89626);
      let prior=0;
      for(const {sourceMonth,month} of result.monthlyResults){
        const current=reconcileIrpj(result,id,{sourceMonth});
        assert.equal(current.available,true,current.reason);assert.equal(current.scope,'JAN_SEP');
        assert.equal(current.complete,month===9);assert.equal(current.closure.available,month===9);
        assert.equal(current.values.irpjAdditionalLimit,20000*month);
        assert.equal(current.values.irpjPreviousProvision,prior);
        prior=current.values.irpjTotalAssessed;
      }
      assert.equal(prior,checked.values.irpjCurrentMovement);
    }
    const april=reconcileIrpj(result,'actual',{sourceMonth:'2025-04'});
    assert.equal(april.values.irpjPreviousProvision,3339.37);
    assert.equal(april.values.irpjCurrentMovement,-3339.37);
    assert.deepEqual(result.incomeTaxAssessment.regimes.actual.periods.map(p=>p.provision.irpjTotalCents),[333937,0,333937]);
  }
});

test('Presumido deduz devoluções entre trimestres e preserva os acréscimos exatos na base acumulada',()=>{
  const {result}=irpjQuarterlyFixture({sales:[500000,500000,500000,-100000,0,0,400000,400000,400000],rents:[]});
  const checked=reconcileIrpj(result,'presumed');
  assert.equal(checked.available,true,checked.reason);
  assert.equal(checked.values.irpjTaxBase,194857.92024);
  assert.deepEqual(checked.closure.taxes,{irpjNormalCents:2922869,irpjAdditionalCents:148579,irpjTotalCents:3071448,csllCents:2613984});
  assert.equal(reconcileIrpj(result,'presumed',{sourceMonth:'2025-04'}).values.irpjCurrentMovement,-4000);
});

test('Jan–Set recusa troca de método, períodos omitidos, encerramento antecipado e saldos adulterados',()=>{
  const {result}=irpjQuarterlyFixture({sales:[100000,100000,100000,100000],rents:[]});
  const april=r=>frame(r,'2025-04','actual');
  const mutations=[
    r=>{delete r.analysisPeriod;},
    r=>{r.analysisPeriod.includedMonths.shift();},
    r=>{r.incomeTaxAssessment.method='QUARTERLY_CUMULATIVE_PROVISION';},
    r=>{r.monthlyResults[3].result.incomeTaxAssessment.method='QUARTERLY_CUMULATIVE_PROVISION';},
    r=>{r.incomeTaxAssessment.realAnnualLossZero='JAN_SEP_MANAGERIAL_V1';},
    r=>{april(r).scope='QUARTER';},
    r=>{april(r).annualAdjustmentApplied=true;},
    r=>{april(r).periods.shift();},
    r=>{april(r).bases.preTax+=1;},
    r=>{april(r).bases.irpjAdditionalLimit=60000;},
    r=>{r.incomeTaxAssessment.regimes.actual.bases.irpjBase-=.01;},
    r=>{r.incomeTaxAssessment.regimes.actual.bases.salesRevenue-=.01;},
    r=>{const a=april(r);a.complete=true;a.status='CONFIRMED';a.closure={available:true,status:'CONFIRMED',taxes:a.provision};}
  ];
  for(const [index,mutate] of mutations.entries()){
    const changed=structuredClone(result);mutate(changed);
    assert.equal(reconcileIrpj(changed,'actual').available,false,`mutation ${index}`);
  }
  // A locally balanced movement must still tie to the preceding quarter's final month.
  const changed=structuredClone(result),a=april(changed);
  a.previousProvision.csllCents++;a.movement.csllCents--;
  record(changed.monthlyResults[3].result,'actual').dre.csll+=.01;
  assert.equal(reconcileIrpj(changed,'actual',{sourceMonth:'2025-04'}).available,false);
  assert.equal(reconcileIrpj(changed,'actual').available,false);
});

test('o histórico trimestral incompleto preserva o limite original de R$ 60 mil',()=>{
  const result=capturedAssessment([month(1,1000000),month(3,100000)]);
  const checked=reconcileIrpj(result,'presumed');
  assert.equal(checked.available,true,checked.reason);
  assert.equal(checked.values.irpjAdditionalLimit,60000);
  assert.equal(checked.values.irpjAdditionalAssessed,2800);
  assert.equal(checked.status,'PROVISIONAL');
});

test('a complete fourth quarter can retain a valid provision while annual closure is unavailable',()=>{
  const result=capturedAssessment([month(10,100000),month(11,100000),month(12,100000)]);
  const checked=reconcileIrpj(result,'presumed',{sourceMonth:'2025-12'});
  assert.equal(checked.available,true);assert.equal(checked.complete,true);assert.equal(checked.status,'PROVISIONAL');
  assert.equal(checked.closure.available,false);assert.match(checked.reason,/anual incompleto/);
  assert.equal(checked.values.irpjCurrentMovement,1200);
});

test('unknown LC224 carry is unavailable; the known Real provision remains independently valid',()=>{
  const result=capturedAssessment([month(4,1400000,0,10000)]);
  const presumed=reconcileIrpj(result,'presumed',{sourceMonth:'2025-04'}),actual=reconcileIrpj(result,'actual');
  assert.equal(presumed.available,false);assert.match(presumed.reason,/Histórico dos trimestres anteriores incompleto/);
  assert(Object.values(presumed.values).every(value=>value===null));
  assert.equal(actual.available,true);assert.equal(actual.status,'PROVISIONAL');assert.equal(actual.values.irpjNormalAssessed,1500);
});

test('Jan–Set parcial só aceita o saldo demonstrado e a estimativa sem fechamento',()=>{
  const saved=irpjQuarterlyFixture({months:[4,5,6,7],sales:[100000,100000,0,1600000],rents:[]});
  const checked=reconcileIrpj(saved.result,'presumed');
  assert.equal(checked.available,true,checked.reason);assert.equal(checked.status,'PROVISIONAL');
  for(const change of [
    lc=>{lc.estimate.minimumCarry=0;},lc=>{lc.estimate.minimumAllowance+=.01;},
    lc=>{lc.carryIn=0;},lc=>{delete lc.estimate;}
  ]){
    const copy=structuredClone(saved.result);
    change(copy.incomeTaxAssessment.regimes.presumed.periods[1].lc224);
    assert.equal(reconcileIrpj(copy,'presumed').available,false);
    assert.equal(reconcileIrpj(copy,'actual').available,true);
  }
});

test('December explains the captured annual LC224 reversal with the nine-row bridge',()=>{
  const inputs=Array.from({length:12},(_,index)=>month(index+1,index===0?2000000:0));
  const result=capturedAssessment(inputs),dec=reconcileIrpj(result,'presumed',{sourceMonth:'2025-12'}),annual=reconcileIrpj(result,'presumed');
  assert.equal(dec.available,true);assert.equal(dec.scope,'ANNUAL_ADJUSTMENT');assert.equal(dec.closure.available,true);
  assert.equal(dec.values.irpjPreviousProvision,37000);assert.equal(dec.values.irpjTotalAssessed,34000);assert.equal(dec.values.irpjCurrentMovement,-3000);
  assert.deepEqual(dec.componentMovements,{normal:-1800,additional:-1200,total:-3000});
  assert.equal(annual.values.irpjTotalAssessed,34000);assert.equal(annual.values.irpjPreviousProvision,0);assert.equal(annual.values.irpjCurrentMovement,34000);
});

test('December proves the proportional annual reduction against the saved monthly movements',()=>{
  const result=capturedAssessment(Array.from({length:12},(_,index)=>month(index+1,index===0?2000000:index===3?2000000:index===6?1500000:0)));
  const dec=reconcileIrpj(result,'presumed',{sourceMonth:'2025-12'});
  assert.equal(dec.available,true,dec.reason);
  assert.equal(dec.scope,'ANNUAL_ADJUSTMENT');
  assert.equal(dec.values.irpjTotalAssessed,94000.02);
  assert.equal(dec.values.irpjCurrentMovement,-4999.98);
  assert.equal(dec.componentMovements.total,-4999.98);
  const q1=frame(result,'2025-12','presumed').periods[0];
  q1.lc224.exactExcessRevenue.numerator='1';
  assert.equal(reconcileIrpj(result,'presumed',{sourceMonth:'2025-12'}).available,false);
});

test('uniform projection reads each quarterly movement instead of dividing annual tax by twelve',()=>{
  const seed=irpjQuarterlyFixture(),draft={...seed.draft,values:{...seed.draft.values,serviceRevenue:87500,rent:45150}};
  const result=calculateSimulation(draft),calendar=buildMonthlyDre(result,2027),p=buildDrePresentation({result,draft,calendar});
  // R$ 4.375 de ISS e R$ 7.855,10 de CBS/IBS deixam R$ 79.644,90 para a presunção.
  assert.equal(reconcileIrpj(result,'presumed').values.irpjTotalAssessed,52459.12);
  assert.equal(reconcileIrpj(result,'presumed',{sourceMonth:'2027-02'}).values.irpjCurrentMovement,3822.95);
  assert.equal(reconcileIrpj(result,'presumed',{sourceMonth:'2027-03'}).values.irpjCurrentMovement,5468.87);
  assert.deepEqual(row(p,'irpj').monthlyValues.presumed.slice(0,3),[-3822.96,-3822.95,-5468.87]);
  assert.deepEqual(row(p,'irpjTotalAssessed').monthlyValues.presumed.slice(0,3),[3822.96,7645.91,13114.78]);
  assert.notEqual(row(p,'irpj').monthlyValues.presumed[1],row(p,'irpj').values.presumed/12);
});

test('captured custom presumption coefficients are proved without using presentation defaults',()=>{
  const input=structuredClone(EXAMPLE_INPUT);input.rates.irSales=.12;input.rates.irServices=.2;
  const result=calculateTax(input),checked=reconcileIrpj(result,'presumed');
  assert.equal(checked.available,true);
  const broken=structuredClone(result);broken.incomeTaxAssessment.presumptionRates.irSales=.08;
  assert.equal(reconcileIrpj(broken,'presumed').available,false);
});

test('exact bases survive large-operand cancellation while tax cents stay exact',()=>{
  const input=structuredClone(EXAMPLE_INPUT);
  for(const key of ['serviceRevenue','simplePurchases','simpleRegularPurchases','salaries','benefits','adminExpenses','rent','cardExpenses','extraPayroll'])input[key]=0;
  for(const group of Object.values(input.credits))group.base=0;
  for(const key of ['cbs','ibs','icms','iss','payroll'])input.rates[key]=0;
  input.salesRevenue=10000000000.7;input.regularPurchases=10000000000.4;
  const result=calculateTax(input),checked=reconcileIrpj(result,'actual');
  assert.equal(checked.available,true);assert.equal(checked.values.irpjNormalAssessed,.56);
});

test('missing new capture, altered amounts and broken monthly bridges never fall back to V1',()=>{
  const saved=irpjQuarterlyFixture();
  const corruptions=[
    result=>{delete result.incomeTaxAssessment;for(const entry of result.monthlyResults)delete entry.result.incomeTaxAssessment;},
    result=>{frame(result,'2025-02','actual').previousProvision.irpjNormalCents+=1;},
    result=>{frame(result,'2025-03','presumed').periods[0].exactBases.irpjBase.numerator='1';},
    result=>{frame(result,'2025-03','actual').periods[0].inputs[1].preTaxExact={numerator:'80000',denominator:'1'};},
    result=>{result.monthlyResults[1].sourceMonth='2025-01';},
    result=>{result.monthlyResults[0].result.incomeTaxAssessment.presumptionRates.irSales=.07;},
    result=>{delete frame(result,'2025-03','presumed').periods[0].sourceQuarter;},
    result=>{result.monthlyResults[0].result.memory.find(entry=>entry.id==='presumed.salesRevenueAfterDebits').value+=1;},
    result=>{record(result.monthlyResults[0].result,'presumed').dre.cbsDebit+=.01;},
    result=>{delete result.incomeTaxAssessment.regimes.presumed.periods[0].inputs[0].presumedServiceRevenue;},
    result=>{for(const c of [result.incomeTaxAssessment,...result.monthlyResults.map(e=>e.result.incomeTaxAssessment)])c.presumedRevenueBasis='CBS_IBS_BY_ACTIVITY';},
    result=>{result.monthlyResults[1].result.regimes=result.monthlyResults[1].result.regimes.filter(item=>item.id!=='presumed');},
    result=>{result.monthlyResults[1].result.regimes.push(structuredClone(record(result.monthlyResults[1].result,'presumed')));}
  ];
  for(const [index,mutate] of corruptions.entries()){
    const result=structuredClone(saved.result);mutate(result);const before=structuredClone(result);
    assert.equal(usesQuarterlyIncomeTax(result),true);
    assert.equal(reconcileIrpj(result,index===1||index===3?'actual':'presumed').available,false,`corruption ${index}`);
    assert.deepEqual(result,before);
  }
});

test('coherent but unsupported presumed bases cannot certify an invented tax',()=>{
  const result=capturedAssessment([month(1,1000000)]);
  for(const container of [result.incomeTaxAssessment,result.monthlyResults[0].result.incomeTaxAssessment]){
    const assessment=container.regimes.presumed,period=assessment.periods[0];
    for(const bases of [assessment.bases,period.bases])Object.assign(bases,{irpjBase:90000,irpjBaseWithoutIncrease:90000,irpjExcessBase:30000});
    period.exactBases.irpjBase={numerator:'90000',denominator:'1'};period.exactBases.irpjExcessBase={numerator:'30000',denominator:'1'};
    for(const amounts of [assessment.provision,assessment.movement,period.provision])Object.assign(amounts,{irpjNormalCents:1350000,irpjAdditionalCents:300000,irpjTotalCents:1650000});
  }
  record(result,'presumed').dre.irpj=-16500;record(result.monthlyResults[0].result,'presumed').dre.irpj=-16500;
  assert.equal(reconcileIrpj(result,'presumed').available,false);
});

test('a March period cannot silently drop a captured February or replace the final quarter with an earlier accumulation',()=>{
  const saved=irpjQuarterlyFixture(),result=structuredClone(saved.result),march=frame(result,'2025-03','presumed'),period=march.periods[0];
  period.observedMonths=[1,3];period.sourceMonths=['2025-01','2025-03'];period.inputs.splice(1,1);period.missingMonths=[2];
  for(const item of [period,march]){item.complete=false;item.status='PROVISIONAL';item.closure={available:false,status:'UNAVAILABLE',reason:'Fevereiro ausente',taxes:null};}
  assert.equal(reconcileIrpj(result,'presumed',{sourceMonth:'2025-03'}).available,false);
  const earlier=structuredClone(saved.result);earlier.incomeTaxAssessment.regimes.presumed.periods=[structuredClone(frame(earlier,'2025-02','presumed').periods[0])];
  assert.equal(reconcileIrpj(earlier,'presumed').available,false);
});

test('CSV, display and print label provision and movement, preserving signs, selection and the total exactly once',()=>{
  const saved=irpjQuarterlyFixture(),p=presentation(saved),before=structuredClone(p);
  const csv=buildDreCsv({presentation:p,period:'complete',visibleRegimeIds:['actual']});
  assert.equal(csv.split('\r\n').filter(line=>line.startsWith('"Memória informativa do IRPJ";')).length,9);
  assert(csv.includes('"Movimento de IRPJ no mês";"detail";"BRL";23000,00;-20000,00;0,00;3000,00;'));
  assert(!csv.includes("'-20000,00"));assert(csv.includes('"Provisão mensal do IRPJ";"Lucro Real";"2025-02";'));
  const options={presentation:p,calendar:saved.monthlyDre,year:2027,visibleRegimeIds:['actual'],showPercent:true};
  for(const html of [renderAnnualDre(options),renderCompleteMonthlyDre({...options,month:1})]){
    assert.equal((html.match(/data-irpj-reconciliation="dre"/g)||[]).length,1);
    assert.match(html,/data-irpj-version="IRPJ_RECONCILIATION_V2"/);
    for(const key of QUARTERLY_IRPJ_RECONCILIATION_KEYS)assert.equal((html.match(new RegExp(`data-dre-row="${key}"`,'g'))||[]).length,1,key);
    const panel=html.slice(html.indexOf('data-irpj-reconciliation="dre"'));
    assert(!panel.slice(0,panel.indexOf('</section>')).includes('class="dre-percent"'));
    assert.match(html,/provisão anterior/i);assert.match(html,/não é restituição automática/);
  }
  const screen=renderCompleteMonthlyDre({...options,month:1});
  assert.equal(screen,renderAnnualDre(options));assert.doesNotMatch(screen,/id="dre-display-period"/);
  const monthly=renderDreCompleteDetails({...options,monthly:true,month:1});
  assert.match(monthly,/data-irpj-provisional/);assert.match(monthly,/Movimento de IRPJ no mês/);assert.match(monthly,/-R\$ 20\.000,00/);
  const monthlyIrpj=monthly.match(/data-tax-row="irpj"[^>]*>([\s\S]*?)<\/tr>/)?.[1];
  assert.match(monthlyIrpj,/-R\$ 20\.000,00/,'O quadro de impostos mantém o estorno negativo no relatório mensal.');
  assert.deepEqual(p,before);
});


test('the saved LC 224 quarterly provision keeps its original 10% increase',()=>{
  const file = new URL('./fixtures/irpj-lc224-v2.json.gz',import.meta.url);
  const {quarter:result,annual} = JSON.parse(gunzipSync(readFileSync(file)));
  const checked = reconcileIrpj(result,'presumed');
  assert.equal(checked.available,true,checked.reason);
  assert.equal(checked.values.irpjTaxBase,244000);
  assert.equal(checked.values.irpjTotalAssessed,55000);
  assert.equal(result.incomeTaxAssessment.regimes.presumed.provision.csllCents,2562000);
  const previousDecember = reconcileIrpj(annual,'presumed',{sourceMonth:'2025-12'});
  assert.equal(previousDecember.available,false);
  assert.match(previousDecember.reason,/rateio/);
});

test('the independent IRPJ proof rejects an altered CSLL schedule or an omitted current policy',()=>{
  const {result} = irpjQuarterlyFixture({sales:[556500,556500,556500],rents:[]});
  const checked = reconcileIrpj(result,'presumed');
  assert.equal(checked.available,true,checked.reason);
  assert.equal(checked.values.irpjTotalAssessed,26335.55);
  for (const corrupt of [
    r=>{r.incomeTaxAssessment.regimes.presumed.periods[0].lc224.upliftRates.csllByMonth[1].rate=.2;},
    r=>{delete r.incomeTaxAssessment.presumptionIncreasePolicy;}
  ]) {
    const altered = structuredClone(result);
    corrupt(altered);
    assert.equal(reconcileIrpj(altered,'presumed').available,false);
  }
});
