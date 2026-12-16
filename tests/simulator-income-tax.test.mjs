import test from 'node:test';
import assert from 'node:assert/strict';
import {assessQuarterlyIncomeTaxes,incomeTaxRoundCents,incomeTaxPreTaxExact} from '../public/simulator-income-tax.js';
import {calculateTax,EXAMPLE_INPUT} from '../public/simulator-engine.js';
const month=(number,salesRevenue=0,serviceRevenue=0,preTax=0)=>({sourceMonth:`2025-${String(number).padStart(2,'0')}`,month:number,salesRevenue,serviceRevenue,preTax});
const assess=months=>assessQuarterlyIncomeTaxes({year:2027,months});
const taxes=(out,id='presumed')=>out.incomeTaxAssessment.regimes[id];
const sumMovements=(out,id,key)=>Object.values(out.monthlyAssessments).reduce((sum,entry)=>sum+entry.regimes[id].movement[key],0);

test('half-up is exact for decimal ties and rational bases, without rounding the base first',()=>{
  assert.equal(incomeTaxRoundCents('1.005'),101);assert.equal(incomeTaxRoundCents('-1.005'),-101);
  assert.equal(incomeTaxRoundCents({numerator:'1',denominator:'200'}),1);
  const out=assess([month(1,.42)]),a=taxes(out);
  assert.equal(a.bases.irpjBase,.0336);assert.equal(a.provision.irpjNormalCents,1);
  assert.equal(a.periods[0].exactBases.irpjBase.numerator,'21');assert.equal(a.periods[0].exactBases.irpjBase.denominator,'625');
});

test('a complete quarter rounds each component and monthly movements telescope exactly',()=>{
  const out=assess([month(1,400000),month(2,300000),month(3,100000)]),a=taxes(out);
  assert.equal(a.status,'CONFIRMED');assert.equal(a.closure.available,true);
  assert.deepEqual(a.provision,{irpjNormalCents:960000,irpjAdditionalCents:40000,irpjTotalCents:1000000,csllCents:864000});
  assert.deepEqual(Object.values(out.monthlyAssessments).map(entry=>entry.regimes.presumed.movement.irpjTotalCents),[480000,360000,160000]);
  for(const key of Object.keys(a.provision))assert.equal(sumMovements(out,'presumed',key),a.provision[key]);
  assert.equal(a.periods[0].sourceQuarter,'2025-Q1');assert.equal(a.periods[0].periodId,'2027-Q1');
});

test('seasonal monthly revenues use the quarter threshold rather than independent 20k thresholds',()=>{
  const out=assess([month(1,250000),month(2,300000),month(3,240000)]);
  assert.equal(taxes(out).bases.irpjBase,63200);assert.equal(taxes(out).provision.irpjAdditionalCents,32000);
  assert.deepEqual(Object.values(out.monthlyAssessments).map(entry=>entry.regimes.presumed.movement.irpjAdditionalCents),[0,0,32000]);
});

test('returns are signed within the quarter and reverse previously recognised presumed tax',()=>{
  const out=assess([month(1,600000),month(2,-200000),month(3,100000)]);
  assert.equal(taxes(out).bases.irpjBase,40000);assert.equal(taxes(out).provision.irpjNormalCents,600000);
  const feb=out.monthlyAssessments['2025-02'].regimes.presumed;
  assert.equal(feb.movement.irpjNormalCents,-240000);assert.equal(feb.movement.csllCents,-216000);
});

test('Lucro Real sums signed preTax before flooring and preserves normal/additional reversals',()=>{
  const out=assess([month(1,0,0,100000),month(2,0,0,-80000),month(3,0,0,-50000)]);
  const feb=out.monthlyAssessments['2025-02'].regimes.actual;
  assert.equal(feb.bases.preTax,20000);assert.equal(feb.provision.irpjTotalCents,300000);
  assert.deepEqual(feb.movement,{irpjNormalCents:-1200000,irpjAdditionalCents:-400000,irpjTotalCents:-1600000,csllCents:-720000});
  assert.equal(taxes(out,'actual').bases.preTax,-30000);assert.equal(taxes(out,'actual').provision.irpjTotalCents,0);
  assert.equal(sumMovements(out,'actual','irpjTotalCents'),0);
});

test('comparativo Jan–Set negativo zera IRPJ e CSLL no Lucro Real, preservando Presumido',()=>{
  const values=[50000,20000,10000,-180000,-10000,-5000,-5000,-5000,-5000];
  const months=values.map((signed,index)=>month(index+1,100000,0,signed));
  const baseline=assess(months);
  assert(baseline.incomeTaxAssessment.regimes.actual.provision.irpjTotalCents>0);
  const adjusted=assessQuarterlyIncomeTaxes({year:2027,months,annualLossZeroForReal:true});
  assert.equal(adjusted.incomeTaxAssessment.realAnnualLossZero,'JAN_SEP_MANAGERIAL_V1');
  assert.equal(adjusted.incomeTaxAssessment.regimes.actual.bases.preTax,-130000);
  for(const field of ['irpjTotalCents','irpjNormalCents','irpjAdditionalCents','csllCents']){
    assert.equal(adjusted.incomeTaxAssessment.regimes.actual.provision[field],0);
    for(const entry of Object.values(adjusted.monthlyAssessments))assert.equal(entry.regimes.actual.movement[field],0);
    assert.equal(adjusted.incomeTaxAssessment.regimes.presumed.provision[field],
      baseline.incomeTaxAssessment.regimes.presumed.provision[field]);
  }
  const positive=assessQuarterlyIncomeTaxes({year:2027,months:[month(1,100000,0,10000)],annualLossZeroForReal:true});
  assert.equal(positive.incomeTaxAssessment.realAnnualLossZero,undefined);
  assert(positive.incomeTaxAssessment.regimes.actual.provision.irpjTotalCents>0);
});

test('regressão gerencial: resultado pré-IRPJ -29.522,86 não permite tributo positivo',()=>{
  const components=[12000,8000,-18000,-31522.86,0,0,0,0,0];
  const rows=components.map((value,index)=>month(index+1,100000,0,value));
  const assessment=assessQuarterlyIncomeTaxes({year:2027,months:rows,annualLossZeroForReal:true});
  const actual=assessment.incomeTaxAssessment.regimes.actual;
  assert.equal(actual.available,true);
  assert.equal(Math.round(actual.bases.preTax*100),-2952286);
  assert.equal(actual.provision.irpjNormalCents,0);
  assert.equal(actual.provision.irpjAdditionalCents,0);
  assert.equal(actual.provision.irpjTotalCents,0);
  assert.equal(actual.provision.csllCents,0);
  for(const item of Object.values(assessment.monthlyAssessments)){
    assert.equal(item.regimes.actual.movement.irpjTotalCents,0);
    assert.equal(item.regimes.actual.movement.csllCents,0);
  }
});

test('missing quarter months preserve a provision but never a confirmed closing or a smaller limit',()=>{
  const out=assess([month(1,1000000),month(3,100000)]),a=taxes(out);
  assert.equal(a.available,true);assert.equal(a.status,'PROVISIONAL');assert.equal(a.closure.available,false);assert.equal(a.closure.taxes,null);
  assert.deepEqual(a.periods[0].missingMonths,[2]);assert.equal(a.bases.irpjAdditionalLimit,60000);
  assert.equal(out.monthlyAssessments['2025-01'].regimes.presumed.provision.irpjAdditionalCents,200000);
  assert.equal(a.provision.irpjAdditionalCents,280000);
});

test('LC224 carries unused prior capacity using the scenario year and quarter activity composition',()=>{
  const values=[100000,100000,100000,1000000,500000,500000,1000000,1000000,0];
  const out=assess(values.map((value,index)=>month(index+1,value))),periods=taxes(out).periods;
  assert.equal(periods[0].lc224.carryOut,950000);assert.equal(periods[1].lc224.allowance,2200000);
  assert.equal(periods[1].lc224.excessRevenue,0);assert.equal(periods[2].lc224.allowance,1450000);
  assert.equal(periods[2].lc224.excessRevenue,550000);assert.equal(periods[2].bases.irpjIncrease,8800);
  assert.equal(periods[2].lc224.scenarioYear,2027);assert.equal(periods[2].sourceQuarter,'2025-Q3');
});

test('unknown prior history is null and blocks a materially uncertain LC224 increment',()=>{
  const out=assess([month(4,500000),month(5,300000),month(6,700000)]),a=taxes(out);
  assert.equal(a.available,false);assert.equal(a.provision,null);assert.equal(a.movement,null);assert.equal(a.closure.taxes,null);
  assert.equal(a.periods[0].lc224.carryIn,null);assert.equal(a.periods[0].lc224.allowance,null);
  assert.match(a.periods[0].reason,/Histórico.*incompleto/);
  const small=assess([month(4,100000),month(5,100000),month(6,100000)]);
  assert.equal(taxes(small).periods[0].lc224.carryIn,null);assert.equal(taxes(small).provision.irpjTotalCents,360000);
});

test('Jan–Set com seis meses estima só o Presumido e mantém o saldo desconhecido e o fechamento em aberto',()=>{
  const months=[4,5,6,7,8,9].map(n=>month(n,n<7?450000:300000,0,100000));
  const scenario=assessQuarterlyIncomeTaxes({year:2027,months,janSepCumulative:true});
  const lp=taxes(scenario),period=lp.periods[0],lc=period.lc224;
  assert.equal(lp.available,true);assert.equal(lp.complete,false);assert.equal(lp.status,'PROVISIONAL');
  assert.equal(lp.closure.taxes,null);assert.equal(period.complete,true);assert.equal(period.closure.available,false);
  assert.equal(lc.priorHistoryComplete,false);assert.deepEqual([lc.carryIn,lc.allowance,lc.carryOut],[null,null,null]);
  assert.deepEqual(lc.estimate,{method:'JAN_SEP_MINIMUM_CARRY_V1',minimumCarry:0,minimumAllowance:1250000});
  assert.equal(lc.excessRevenue,100000);assert.equal(period.bases.irpjIncrease,1600);assert.equal(period.bases.csllIncrease,2400);
  assert.equal(lp.bases.irpjAdditionalLimit,120000);
  assert.equal(lp.provision.irpjTotalCents,3340000);assert.equal(lp.provision.csllCents,2451600);
  for(const key of Object.keys(lp.provision))assert.equal(sumMovements(scenario,'presumed',key),lp.provision[key]);
  assert.deepEqual(taxes(scenario,'actual'),taxes(assessQuarterlyIncomeTaxes({year:2027,months,janSepCumulative:true,regimeIds:['actual']}),'actual'));
  assert.equal(taxes(assess(months)).available,false);
  const full=taxes(assessQuarterlyIncomeTaxes({year:2027,months:[month(1),month(2),month(3),...months],janSepCumulative:true}));
  assert.equal(full.closure.available,true);assert.equal(full.periods[1].lc224.excessRevenue,0);
  assert.equal(full.periods[1].lc224.estimate,undefined);
});

test('Jan–Set respeita o saldo mínimo de trimestres completos após a lacuna e mantém os bloqueios de base',()=>{
  const partial=months=>taxes(assessQuarterlyIncomeTaxes({year:2028,months,janSepCumulative:true}));
  const retained=partial([month(4,200000),month(5),month(6),month(7,1600000)]).periods[1].lc224;
  assert.equal(retained.estimate.minimumCarry,1050000);assert.equal(retained.excessRevenue,0);
  const gap=partial([month(1),month(2),month(3),month(4,200000),month(6),month(7,1600000.01)]).periods[2].lc224;
  assert.equal(gap.estimate.minimumCarry,0);assert.equal(gap.excessRevenue,350000.01);
  assert.equal(partial([month(4,1250000)]).periods[0].lc224.estimate,undefined);
  assert.equal(partial([{...month(4,1600000),presumedAvailable:false}]).available,false);
  assert.equal(partial([month(4,-100,1600000)]).available,false);
});

test('LC224 weighted activity coefficients use each quarter rather than the annual mix',()=>{
  const out=assess([month(1,500000),month(2,500000),month(3,0,500000)]),q=taxes(out).periods[0];
  assert.equal(q.lc224.excessRevenue,250000);assert.equal(q.bases.irpjBaseWithoutIncrease,240000);
  assert.equal(q.bases.irpjIncrease,8000);assert.equal(q.bases.csllIncrease,22000/3);
  assert.equal(q.provision.irpjNormalCents,3720000);assert.equal(q.provision.irpjAdditionalCents,1880000);
});

test('captured presumption rates preserve explicit coefficients for an independent LP proof',()=>{
  const rates={irSales:.16,irServices:.08,csSales:.14,csServices:.18};
  const out=assessQuarterlyIncomeTaxes({year:2028,rates,months:[month(1,300000),month(2,0,200000),month(3)]});
  assert.deepEqual(out.incomeTaxAssessment.presumptionRates,rates);
  for(const frame of Object.values(out.monthlyAssessments))assert.deepEqual(frame.presumptionRates,rates);
  assert.equal(taxes(out).bases.irpjBase,64000);assert.equal(taxes(out).bases.csllBase,78000);
  assert.deepEqual(taxes(out).provision,{irpjNormalCents:960000,irpjAdditionalCents:40000,irpjTotalCents:1000000,csllCents:702000});
  rates.irSales=.99;assert.equal(out.incomeTaxAssessment.presumptionRates.irSales,.16);
});

test('year end below five million reverses earlier LC224 increases without rewriting earlier movements',()=>{
  const out=assess([700000,700000,600000,...Array(9).fill(100000)].map((value,index)=>month(index+1,value)));
  const march=out.monthlyAssessments['2025-03'].regimes.presumed,dec=out.monthlyAssessments['2025-12'].regimes.presumed;
  assert.equal(march.periods[0].lc224.excessRevenue,750000);assert.equal(dec.scope,'ANNUAL_ADJUSTMENT');
  assert.equal(dec.annualAdjustmentApplied,true);assert(dec.periods.every(period=>period.lc224.excessRevenue===0));
  assert.equal(dec.previousProvision.irpjTotalCents,sumMovements({monthlyAssessments:Object.fromEntries(Object.entries(out.monthlyAssessments).filter(([key])=>key!=='2025-12'))},'presumed','irpjTotalCents'));
  assert.equal(sumMovements(out,'presumed','irpjTotalCents'),taxes(out).provision.irpjTotalCents);
});

test('December reconciles a positive annual excess below the amounts already provisioned',()=>{
  const out=assess([1000000,1000000,1000000,...Array(9).fill(250000)].map((value,index)=>month(index+1,value)));
  const dec=out.monthlyAssessments['2025-12'].regimes.presumed;
  assert.equal(dec.scope,'ANNUAL_ADJUSTMENT');assert.equal(dec.closure.available,true);
  assert.deepEqual(dec.periods.map(period=>period.lc224.excessRevenue),[250000,0,0,0]);
  assert.equal(taxes(out).provision.irpjTotalCents,8200000);
  assert.equal(taxes(out).provision.csllCents,5706000);
  assert.equal(out.monthlyAssessments['2025-03'].regimes.presumed.periods[0].lc224.excessRevenue,1750000);
});

test('year end above earlier excesses uses only the residual excess in Q4',()=>{
  const out=assess(Array.from({length:12},(_,i)=>month(i+1,500000)));
  const periods=taxes(out).periods;
  assert.deepEqual(periods.map(period=>period.lc224.excessRevenue),[250000,250000,250000,250000]);
  assert.equal(taxes(out).bases.irpjIncrease,16000);assert.equal(taxes(out).provision.irpjTotalCents,10000000);
});

test('duplicate, inconsistent and multi-year source months are rejected; ordering is immaterial',()=>{
  assert.throws(()=>assess([month(1),month(1)]),/duplicadas/);
  assert.throws(()=>assess([{...month(1),month:2}]),/incoerentes/);
  assert.throws(()=>assess([{...month(1),sourceMonth:'2024-01'},month(2),month(3)]),/mesmo ano de origem/);
  const rows=[month(1,1),month(2,2),month(3,3)];assert.deepEqual(assess(rows),assess([...rows].reverse()));
});

test('missing actual base never becomes zero or a confirmed closed period',()=>{
  const out=assess([{...month(1),preTax:null,actualAvailable:false},month(2),month(3)]),a=taxes(out,'actual');
  assert.equal(a.available,false);assert.equal(a.bases,null);assert.equal(a.provision,null);assert.equal(a.closure.taxes,null);
  assert.equal(taxes(out).available,true);
});

test('the Real base comes from exact monthly operands at half-cent boundaries, without annual/12 drift',()=>{
  const input=structuredClone(EXAMPLE_INPUT);
  for(const key of ['serviceRevenue','salesRevenue','simplePurchases','regularPurchases','simpleRegularPurchases','salaries','benefits','adminExpenses','rent','cardExpenses','extraPayroll'])input[key]=0;
  for(const group of Object.values(input.credits))group.base=0;
  Object.assign(input.rates,{cbs:0,ibs:0,icms:0,iss:0,payroll:0});input.salesRevenue=.7;input.regularPurchases=.4;
  const exact=incomeTaxPreTaxExact(input,null,{cbs:0,ibs:0});assert.deepEqual(exact,{numerator:'3',denominator:'10'});
  const out=calculateTax(input),jan=out.incomeTaxAssessment.monthlyAssessments['2027-01'].regimes.actual;
  assert.equal(jan.provision.irpjNormalCents,5);assert.equal(jan.periods[0].bases.preTax,.3);
  assert.equal(out.incomeTaxAssessment.regimes.actual.provision.irpjNormalCents,56);
  assert.equal(out.incomeTaxAssessment.regimes.actual.periods[0].exactBases.preTax.numerator,'9');
  input.salesRevenue=10000000000.7;input.regularPurchases=10000000000.4;
  const large=calculateTax(input);
  assert.equal(large.incomeTaxAssessment.regimes.actual.provision.irpjNormalCents,56);
  assert.deepEqual(large.incomeTaxAssessment.regimes.actual.periods[0].exactBases.preTax,{numerator:'9',denominator:'10'});
});

test('o contrato histórico mantém a base de CBS/IBS por atividade e o limite sobre a receita bruta',()=>{
  const inputs=[{...month(1,1000000,500000),cbsIbsSalesBase:720000,cbsIbsServicesBase:430000,financialIncome:800}];
  const out=assess(inputs),period=taxes(out).periods[0];
  assert.equal(out.incomeTaxAssessment.presumedRevenueBasis,'CBS_IBS_BY_ACTIVITY');
  assert.equal(period.lc224.excessRevenue,250000);
  assert.equal(period.bases.irpjBaseWithoutIncrease,196000);
  assert.equal(period.bases.csllBaseWithoutIncrease,224800);
  assert.equal(period.bases.irpjIncrease,195200/30);
  assert.equal(period.bases.csllIncrease,224000/60);
  assert.throws(()=>assess([...inputs,month(2)]),/Base CBS/);
  const pending=assess([{...inputs[0],presumedAvailable:false}]);
  assert.equal(taxes(pending).provision,null);
  assert.equal(taxes(pending,'actual').available,true);
});


test('a presunção após os débitos mantém o limite na receita bruta e acrescenta financeiras após a presunção', () => {
  const input = {...month(1, 1000000, 500000), presumedSalesRevenue:920000, presumedServiceRevenue:450000, financialIncome:800};
  const out = assess([input]);
  const quarter = taxes(out).periods[0];
  assert.equal(out.incomeTaxAssessment.presumedRevenueBasis, 'REVENUE_LESS_CBS_IBS_DEBITS');
  assert.equal(quarter.bases.revenue, 1500000);
  assert.equal(quarter.lc224.excessRevenue, 250000);
  assert.equal(quarter.bases.irpjBaseWithoutIncrease, 218400);
  assert.equal(quarter.bases.csllBaseWithoutIncrease, 255200);
  assert.equal(quarter.bases.irpjIncrease, 217600 / 30);
  assert.equal(quarter.bases.csllIncrease, 254400 / 60);
  assert.throws(() => assess([input, month(2)]), /por atividade inválida/);
  const pending = assess([{...input, presumedAvailable:false}]);
  assert.equal(taxes(pending).provision, null);
  assert.equal(taxes(pending, 'actual').available, true);
});

test('LC 239 applies the scenario-month rate only to the quarter excess, including 2028 projections',()=>{
  for (const [year, csRates] of [[2027, [.1,.1,.2]], [2028, [.2,.2,.2]]]) {
    for (const [index, csRate] of csRates.entries()) {
      const months = [1,2,3].map((number,i) => month(number, i===index ? 1500000 : 0, 0, 30000));
      const out = assessQuarterlyIncomeTaxes({year, months});
      const quarter = taxes(out).periods[0];
      assert.equal(out.incomeTaxAssessment.presumptionIncreasePolicy, 'LC239_2026');
      assert.deepEqual(quarter.lc224.upliftRates, {
        irpj: .2, csllEffective: csRate, csllByMonth: csRates.map((rate,i) => ({month:i+1,rate}))
      });
      assert.equal(quarter.bases.irpjIncrease, 4000);
      assert.equal(quarter.bases.csllIncrease, 250000 * .12 * csRate);
      assert.equal(quarter.lc224.excessRevenue, 250000);
      for (const key of ['csllCents','irpjTotalCents']) {
        assert.equal(sumMovements(out,'presumed',key), quarter.provision[key]);
      }
      assert.equal(taxes(out,'actual').bases.irpjBase, 90000);
      assert.equal(taxes(out,'actual').bases.csllBase, 90000);
    }
  }
});

test('the annual R$5 million boundary reverses the quarterly increases in full',()=>{
  const months = [2000000,0,0,...Array(8).fill(300000),600000].map((sales,index) => month(index+1,sales));
  const out = assess(months);
  assert.equal(out.monthlyAssessments['2025-03'].regimes.presumed.bases.irpjIncrease, 12000);
  const annual = taxes(out);
  assert.equal(annual.bases.revenue, 5000000);
  assert.equal(annual.bases.irpjIncrease, 0);
  assert.equal(annual.bases.csllIncrease, 0);
  assert.equal(annual.closure.available, true);
  assert.equal(annual.provision.csllCents, sumMovements(out,'presumed','csllCents'));
});

test('an unresolved return between CSLL effective dates is pending only when it affects the excess',()=>{
  const months = [month(1,-500000), month(2), month(3,2000000)];
  const mixed = assess(months);
  assert.equal(taxes(mixed).available, false);
  assert.equal(taxes(mixed).provision, null);
  assert.equal(taxes(mixed,'actual').available, true);
  assert.equal(taxes(assess([month(1,-500000),month(2),month(3,1000000)])).available, true);
  const sameRate = taxes(assessQuarterlyIncomeTaxes({year:2028, months}));
  assert.equal(sameRate.available, true);
  assert.equal(sameRate.bases.csllIncrease, 6000);
});


test('a positive year-end excess is split by the earlier excesses at full precision across rates',()=>{
  const revenue = [1550000,0,0,1850000,0,0,1000000,0,0,700000,0,0];
  const out = assess(revenue.map((value,index)=>month(index+1,value)));
  const annual = taxes(out);
  assert.equal(annual.closure.available, true);
  assert.deepEqual(annual.periods.slice(0,2).map(p=>p.lc224.exactExcessRevenue), [
    {numerator:'100000',denominator:'3'}, {numerator:'200000',denominator:'3'}
  ]);
  assert.equal(annual.bases.irpjIncrease, 1600);
  assert.equal(annual.bases.csllIncrease, 2000);
  assert.equal(annual.provision.irpjTotalCents, 7880000);
  assert.equal(annual.provision.csllCents, 5526000);
  assert.equal(out.monthlyAssessments['2025-03'].regimes.presumed.periods[0].lc224.excessRevenue, 300000);
  assert.equal(out.monthlyAssessments['2025-06'].regimes.presumed.periods[0].lc224.excessRevenue, 600000);
  for (const key of ['csllCents','irpjTotalCents']) {
    assert.equal(annual.provision[key], sumMovements(out,'presumed',key));
  }
});

const janSep=months=>assessQuarterlyIncomeTaxes({year:2028,months,janSepCumulative:true});
const nineMonths=(sales,profit)=>Array.from({length:9},(_,index)=>month(index+1,sales[index]??0,0,profit[index]??0));

test('Jan–Set uses one signed window for both regimes and does not restart the limit in April',()=>{
  const months=nineMonths([1000000],[200000,0,0,-150000,0,0,0,0,50000]);
  const result=janSep(months);
  assert.equal(result.incomeTaxAssessment.method,'JAN_SEP_CUMULATIVE_PROVISION');
  assert.equal(taxes(result,'actual').bases.irpjBase,100000);
  assert.deepEqual(taxes(result,'actual').provision,{irpjNormalCents:1500000,irpjAdditionalCents:0,irpjTotalCents:1500000,csllCents:900000});
  assert.deepEqual(taxes(result).provision,{irpjNormalCents:1200000,irpjAdditionalCents:0,irpjTotalCents:1200000,csllCents:1080000});
  const byMonth=Object.values(result.monthlyAssessments);
  assert.equal(byMonth[0].regimes.actual.provision.irpjTotalCents,4800000);
  assert.equal(byMonth[3].regimes.actual.movement.irpjTotalCents,-3650000);
  for(const id of ['actual','presumed']){
    const totals=taxes(result,id);
    assert.equal(totals.status,'CONFIRMED');
    assert.equal(totals.bases.irpjAdditionalLimit,180000);
    for(const key of Object.keys(totals.provision))assert.equal(sumMovements(result,id,key),totals.provision[key]);
    for(const [index,row] of byMonth.entries()){
      const current=row.regimes[id];
      assert.equal(current.bases.irpjAdditionalLimit,(index+1)*20000);
      assert.equal(current.closure.available,index===8);
      if(index)assert.deepEqual(current.previousProvision,byMonth[index-1].regimes[id].provision);
    }
  }
  assert.equal(taxes(assess(months),'actual').provision.irpjTotalCents,5150000,'A simulação trimestral mantém a regra original.');
});

test('o prejuízo posterior reverte somente a provisão acumulada e não reescreve os meses anteriores',()=>{
  const r=janSep(nineMonths([300000],[120000,0,0,0,0,0,0,-130000]));
  const start=janSep([month(1,300000,0,120000)]);
  assert.deepEqual(r.monthlyAssessments['2025-01'],start.monthlyAssessments['2025-01']);
  const a=taxes(r,'actual');
  assert.equal(a.bases.preTax,-10000);
  assert.equal(a.bases.irpjBase,0);
  assert.equal(a.bases.csllBase,0);
  assert.equal(a.provision.irpjTotalCents,0);
  assert.equal(a.provision.csllCents,0);
  assert.equal(sumMovements(r,'actual','irpjTotalCents'),0);
  assert.equal(sumMovements(r,'actual','csllCents'),0);
  assert.equal(taxes(r).provision.irpjTotalCents,360000);
});

test('a presunção acumulada mantém os acréscimos por atividade e as receitas financeiras uma única vez',()=>{
  const months=nineMonths([1500000,0,0,750000,0,0,500000],[]);
  months[3].financialIncome=1000;
  const a=taxes(janSep(months));
  assert.equal(a.bases.irpjIncrease,4000);
  assert.equal(a.bases.irpjBase,225000);
  assert.equal(a.bases.csllIncrease,6000);
  assert.equal(a.bases.csllBase,337000);
  assert.equal(a.provision.irpjTotalCents,3825000);
  assert.equal(a.provision.csllCents,3033000);
  months[3].salesRevenue=-50000;
  assert.equal(taxes(janSep(months)).bases.irpjBase,161000);
});

test('o acumulado usa centavos sobre as bases totais e marca lacunas sem preencher meses ausentes',()=>{
  const r=janSep([month(1,.42,0,.04),month(4,.42,0,.04),month(9,.42,0,.04)]);
  const a=taxes(r);
  assert.equal(a.status,'PROVISIONAL');
  assert.equal(a.closure.available,false);
  assert.equal(a.bases.irpjAdditionalLimit,60000);
  assert.equal(a.provision.irpjTotalCents,2);
  assert.equal(taxes(r,'actual').provision.irpjTotalCents,2);
  assert.throws(()=>janSep([month(10,1000)]),/janeiro a setembro/);
  assert.throws(()=>assessQuarterlyIncomeTaxes({year:2027,months:[month(1)],janSepCumulative:true,annualLossZeroForReal:true}),/janeiro a setembro/);
});
