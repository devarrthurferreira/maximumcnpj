import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAnalysisPeriod} from '../public/analysis-period.js';
import {baselineMonth,calculateMonthlySimulation} from '../public/simulator-monthly.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {buildDrePresentation} from '../public/simulator-dre.js';
import {summarizeIcmsOperations} from '../public/simulator-icms.js';
import {drePdfFixture} from './fixtures/dre-pdf.mjs';

// Test the amounts a reader can actually add, independently of the engine's
// rounding helpers. Currency formatting uses the same precision as the screen.
const formatter=new Intl.NumberFormat('pt-BR',{useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:2});
function cents(value){
  assert(Number.isFinite(value),'An available statement must expose the amount');
  return Number(formatter.format(value).replace(',',''))||0;
}
const sum=values=>values.reduce((a,b)=>a+b,0);

function checkStatement(saved){
  const calendar=buildMonthlyDre(saved.result,2027);
  const p=buildDrePresentation({...saved,calendar});
  const taxes=p.taxStatement.rows;
  const components=taxes.slice(0,taxes.findIndex(row=>row.key==='totalTaxes'));
  const rows=p.statement.sections.flatMap(section=>section.rows);
  assert(!rows.some(row=>row.key==='rent'));
  for(const {id,available} of p.regimes){
    assert(available);
    for(const row of [...taxes,...rows].filter(row=>row.unit==='currency')){
      assert.equal(cents(row.values[id]),sum(row.monthlyValues[id].map(cents)),id+' '+row.key);
    }
    for(const month of [null,...p.months.keys()]){
      const read=row=>cents(month===null?row.values[id]:row.monthlyValues[id][month]);
      const tax=key=>read(taxes.find(row=>row.key===key));
      const get=key=>read(rows.find(row=>row.key===key));
      const result=month===null?saved.result:saved.result.monthlyResults[month].result;
      const {dre,totalTaxes}=result.regimes.find(regime=>regime.id===id);
      assert.equal(tax('totalTaxes'),sum(components.map(read)));
      assert.equal(tax('totalTaxes'),cents(totalTaxes));
      assert.equal(get('cbsIbsCredit'),cents(dre.cbsUsed)+cents(dre.ibsUsed));
      const {cbs,ibs}=result.credits;
      assert.equal(get('cbsIbsCredit'),id==='pure'?0:cents(cbs.potential)+cents(ibs.potential));
      assert.equal(tax('cbsIbsNet'),-get('cbsIbsDebit')-get('cbsIbsCredit')||0);
      assert.equal(get('administrative'),cents(dre.administrative)+cents(dre.rent));
      assert.equal(get('grossAfterCosts'),cents(dre.grossProfit));
      assert.equal(tax('icmsNet'),-get('icmsDebit')-get('icmsCredit')||0);
      for(const section of p.statement.sections.filter(section=>['deductions','costs','expenses'].includes(section.key))){
        assert.equal(read(section.rows[0]),sum(section.rows.filter(row=>row.kind==='line').map(read)));
      }
      assert.equal(get('netRevenueAfterTaxes'),get('revenue')+get('revenueTaxes'));
      assert.equal(get('grossAfterCosts'),get('netRevenueAfterTaxes')+get('costsWithAnticipation'));
      assert.equal(get('ebitda'),get('grossAfterCosts')+get('operatingExpensesWithPayroll'));
      assert.equal(get('resultBeforeIncomeTaxes'),get('ebitda')+get('financialResult'));
      assert.equal(get('netProfit'),get('resultBeforeIncomeTaxes')+get('irpj')+get('csll'));
    }
  }
}

test('o total de impostos e o EBITDA fecham com as parcelas de ISS e INSS lançadas em centavos',()=>{
  const period={startMonth:'2026-01',endMonth:'2026-01',months:1};
  const line=(natureCode,totalCents)=>({natureCode,totalCents,recipientUf:'MG',creditGroup:'NAO_OPTANTE'});
  const report={sourceMonth:period.startMonth,month:1,salesLines:1,purchaseLines:1,
    fields:{salesOptantCents:0,salesNonOptantCents:10000002,salesCpfCents:0,serviceRevenueCents:2000002,
      purchasesOptantCents:0,purchasesNonOptantCents:1000001},
    anticipation:{version:'ICMS_ANTICIPATION_V4',ratePercent:7.32,issuerUf:'MG',amountCents:0,baseCents:0,eligibleLines:0,pendingLines:0},
    icmsOperations:summarizeIcmsOperations({sourceMonth:period.startMonth,issuerUf:'MG',
      sales:[line('5102',10000002)],purchases:[line('1102',1000001)]})};
  const draft={year:2027,salesAnnex:1,serviceAnnex:3,rbt12:180000,values:{}};
  const calculate=()=>calculateMonthlySimulation(draft,[report],[baselineMonth(report,{salaries:10500.02})],
    'synthetic-precision',null,buildAnalysisPeriod(period,period));
  const saved=calculate();
  const presumed=saved.result.regimes.find(row=>row.id==='presumed');
  assert.equal(presumed.dre.iss,-1000);
  assert.equal(presumed.dre.cbsDebit,-9496);
  assert.equal(presumed.dre.ibsDebit,-91.31);
  assert.equal(presumed.dre.payroll,-2919.01);
  assert.equal(presumed.dre.ebitda,70572.88);
  assert.equal(presumed.totalTaxes,32427.59);
  assert.equal(saved.result.incomeTaxAssessment.regimes.actual.bases.irpjBase,70572.88);
  checkStatement(saved);
  // In the manual-rate fallback, round ICMS debit and credit separately.
  delete report.icmsOperations;
  report.fields.salesNonOptantCents=10000003;
  report.fields.purchasesNonOptantCents=1000002;
  draft.icmsOutside=true;
  const manual=calculate();
  assert.equal(manual.result.credits.icms.due,16200.01);
  checkStatement(manual);
});

test('o consolidado soma as nove competências exibidas mesmo quando o crédito das compras supera o débito',()=>{
  const ordinary=drePdfFixture();
  assert.equal(ordinary.result.regimes.find(row=>row.id==='pure').dre.das,-235117.18);
  checkStatement(ordinary);
  checkStatement(drePdfFixture({variant:'purchases-above-revenue'}));
});
