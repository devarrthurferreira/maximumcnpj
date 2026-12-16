import test from 'node:test';
import assert from 'node:assert/strict';
import {drePdfFixture} from './fixtures/dre-pdf.mjs';
import {calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {buildDrePresentation} from '../public/simulator-dre.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {CBS_IBS_OPTIONS,draftToInput,type CbsIbsPercent} from '../public/simulator-engine.js';
import {defaultFiscalData,parseFiscalData} from '../src/analysis-contract.ts';
import {validateSimulationRequest} from '../src/simulation-history.ts';

const near=(actual:number,expected:number)=>assert.ok(Math.abs(actual-expected)<1e-6,`${actual} != ${expected}`);
const selection={version:'REGIME_SELECTION_V1' as const,selected:['presumed' as const,'actual' as const]};

test('a escolha Fiscal aceita as seis opções e preserva análises antigas',()=>{
  const fiscal=defaultFiscalData(selection);assert.equal(fiscal.cbsIbsPercent,100);
  const legacy={...fiscal};delete legacy.cbsIbsPercent;
  assert.equal(Object.hasOwn(parseFiscalData(legacy,selection),'cbsIbsPercent'),false);
  for(const percent of [100,70,60,40,30,0] as const)assert.equal(parseFiscalData({...fiscal,cbsIbsPercent:percent},selection).cbsIbsPercent,percent);
  assert.deepEqual(CBS_IBS_OPTIONS.map(({percent,label,effective})=>[percent,label,Number(effective.toFixed(2))]),[
    [100,'Sem redução',10.5],[0,'Redução de 100%',0],[30,'Redução de 70%',3.15],
    [40,'Redução de 60%',4.2],[60,'Redução de 40%',6.3],[70,'Redução de 30%',7.35]]);
  for(const invalid of [41,1,0.6,'60',null,NaN,{},-40])assert.throws(()=>parseFiscalData({...fiscal,cbsIbsPercent:invalid},selection));
});

test('percentual é validado e guardado no pedido sem mudar pedidos históricos',()=>{
  const saved=drePdfFixture();
  const request={simulationId:saved._id,generationId:saved.generationId,clientId:saved.clientId,reportMonths:saved.reportMonths,
    periodConfirmed:true,monthlyGroups:saved.monthlyGroups,draft:saved.draft,rbt12Source:'MANUAL',rbt12ManualConfirmed:true};
  const previous=validateSimulationRequest(request);
  assert.equal(Object.hasOwn(previous.draft,'cbsIbsPercent'),false);
  for(const percent of [100,70,60,40,30,0])assert.equal(validateSimulationRequest({...request,draft:{...request.draft,cbsIbsPercent:percent}}).draft.cbsIbsPercent,percent);
  for(const invalid of [50,'60',null,NaN]){
    assert.throws(()=>validateSimulationRequest({...request,draft:{...request.draft,cbsIbsPercent:invalid}}));
    assert.equal(draftToInput({...request.draft,cbsIbsPercent:invalid}),null);
  }
});

test('todas as reduções aplicam as alíquotas corretas a cada mês',()=>{
  const saved=drePdfFixture(),before=structuredClone(saved);
  const calculate=(percent?:CbsIbsPercent)=>calculateMonthlySimulation({...saved.draft,...(percent===undefined?{}:{cbsIbsPercent:percent})},
    saved.source.monthlyReports,saved.monthlyInputs,saved.source.sales.jobId,null,saved.analysisPeriod);
  const legacy=calculate(),base=calculate(100);
  assert.deepEqual(base.result,legacy.result);
  // Each saved choice represents the percentage of both nominal rates retained.
  for(const [percent,cbs,ibs,combined] of [[100,.104,.001,.105],[0,0,0,0],[30,.0312,.0003,.0315],
    [40,.0416,.0004,.042],[60,.0624,.0006,.063],[70,.0728,.0007,.0735]] as const){
    const computed=calculate(percent);
    const calendar=buildMonthlyDre(computed.result,saved.year,saved.rbt12Manual,saved.reportPeriod);
    const presentation=buildDrePresentation({...saved,...computed,calendar});
    near(presentation.taxStatement.taxRates.cbs,cbs);near(presentation.taxStatement.taxRates.ibs,ibs);near(presentation.taxStatement.taxRates.combined,combined);
    near(presentation.taxStatement.taxRates.reduction,1-percent/100);
    for(const [index,month] of computed.result.monthlyResults.entries()){
      const input=computed.engineInput.months[index].input;
      assert.equal(input.rates.cbs,cbs);assert.equal(input.rates.ibs,ibs);
      assert.deepEqual(input.credits,base.engineInput.months[index].input.credits);
      const result=month.result.regimes.find((regime:any)=>regime.id==='presumed');
      const original=base.result.monthlyResults[index].result.regimes.find((regime:any)=>regime.id==='presumed');
      const revenue=month.values.salesRevenue+month.values.serviceRevenue;
      const cents=(value:number)=>Math.round(value*100)/100;
      const serviceIss=cents((month.values.serviceRevenue-(input.issExemptRentalRevenue??0))*input.rates.iss);
      for(const id of ['presumed','actual']){
        near(month.result.regimes.find((regime:any)=>regime.id===id).dre.iss,-serviceIss);
        near(presentation.taxStatement.rows.find((row:any)=>row.key==='iss').monthlyValues[id][index],serviceIss);
      }
      const debitBase=Math.max(0,cents((revenue-month.result.credits.icms.debit)/(1+combined)-serviceIss));
      near(presentation.taxStatement.consumptionBase.monthlyValues.presumed[index],debitBase);
      near(result.dre.cbsDebit,-cents(debitBase*cbs));near(result.dre.ibsDebit,-cents(debitBase*ibs));
      near(result.dre.grossProfit,result.dre.netRevenue+result.dre.cmv+result.dre.cbsUsed+result.dre.ibsUsed);
      // A redução da receita não altera a alíquota de crédito do fornecedor.
      for(const tax of ['cbs','ibs'] as const){
        const credit=month.result.credits[tax];
        const expected=base.result.monthlyResults[index].result.credits[tax].potential;
        near(credit.potential,expected);near(credit.used,expected);
        near(credit.due,credit.debit-expected);
        if(percent===0){near(credit.debit,0);near(credit.due,-expected);}
        for(const regime of month.result.regimes)near(regime.dre[tax+'Used'],regime.id==='pure'?0:expected);
      }
      near(result.dre.payroll,original.dre.payroll);near(result.dre.benefits,original.dre.benefits);
    }
    const pure=computed.result.regimes.find((regime:any)=>regime.id==='pure');
    near(pure.dre.netProfit,base.result.regimes.find((regime:any)=>regime.id==='pure').dre.netProfit);
  }
  assert.deepEqual(saved,before);
});
