import {isDeepStrictEqual} from 'node:util';
import {assessQuarterlyIncomeTaxes} from '../public/simulator-income-tax.js';
import {collection,scope} from './store.ts';
import type {Doc} from './store.ts';
import {digest} from './security.ts';
import {reconcileQuarterlyIrpj} from '../public/irpj-quarter-reconciliation.js';
import {JAN_SEP_MODEL_VERSION} from '../public/analysis-period.js';
import {MONTHLY_MODEL_VERSION} from '../public/simulator-monthly.js';
import {REPROCESS_VERSION} from '../public/simulation-reprocess-contract.js';

const oldModels=new Set(['1.24.0-quarterly-income-tax-cbs-ibs-base','1.24.0-quarterly-income-tax-available-months-cbs-ibs-base',
  '1.25.0-quarterly-income-tax-lc239-v1','1.25.0-quarterly-income-tax-available-months-lc239-v1']);
// The V22 batch considers a saved DRE current as soon as it uses the net-revenue presumption.
// Later changes to hybrid DAS, consumption tax debits or reference rates do not reopen that migration.
const netPresumptionModels=new Set<string>([
  '1.26.0-quarterly-income-tax-lc239-net-revenue-v1','1.26.0-quarterly-income-tax-available-months-lc239-net-revenue-v1',
  '1.27.0-quarterly-income-tax-lc239-net-revenue-hybrid-das-v1','1.27.0-quarterly-income-tax-available-months-lc239-net-revenue-hybrid-das-v1',
  '1.28.0-quarterly-income-tax-lc239-net-revenue-hybrid-das-local-tax-before-vat-v1','1.28.0-quarterly-income-tax-available-months-lc239-net-revenue-hybrid-das-local-tax-before-vat-v1',
  '1.29.0-quarterly-income-tax-lc239-net-revenue-generated-credits-v1','1.29.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-v1',
  '1.30.0-quarterly-income-tax-lc239-net-revenue-generated-credits-cbs-ibs-10-5-v1','1.30.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-v1',
  '1.31.0-quarterly-income-tax-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-v1','1.31.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-v1',
  '1.32.0-quarterly-income-tax-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1','1.32.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1',
  '1.33.0-quarterly-income-tax-lc239-net-revenue-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1','1.33.0-quarterly-income-tax-available-months-lc239-net-revenue-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1',
  '1.34.0-quarterly-income-tax-lc239-net-revenue-shared-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1','1.34.0-quarterly-income-tax-available-months-lc239-net-revenue-shared-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1',
  MONTHLY_MODEL_VERSION,JAN_SEP_MODEL_VERSION
]);
const batchId=(version:string)=>'simulation-reprocessing:'+digest(JSON.stringify([scope().workspaceId,version]));

/** Pending snapshots may live under their original ID or under the last batch's replacement. */
export async function priorPendingSnapshotReasons(ids:string[]):Promise<Map<string,string>>{
  const reasons=new Map<string,string>();
  if(!ids.length)return reasons;
  const prior=await(await collection('simulationReprocessItems')).find(scope({status:'PENDING',batchId:{$ne:batchId(REPROCESS_VERSION)},$and:[
    {$or:[{batchId:{$in:[batchId('CBS_IBS_BASE_2026_12_V20'),batchId('LC239_PRESUMED_INCOME_2026_12_V21')]}},{completeOnly:true}]},
    {$or:[{originalId:{$in:ids}},{childId:{$in:ids}}]}]})).sort({updatedAt:-1,_id:1}).project({originalId:1,childId:1,message:1}).toArray();
  const wanted=new Set(ids);
  for(const row of prior)for(const id of [row.originalId,row.childId]){
    if(wanted.has(id)&&!reasons.has(id))reasons.set(id,typeof row.message==='string'?row.message.trim():'');
  }
  return reasons;
}
export async function priorPendingSnapshotIds(ids:string[]):Promise<Set<string>>{
  return new Set((await priorPendingSnapshotReasons(ids)).keys());
}

function taxFrames(snapshot:Doc){
  const result=snapshot.result,root=result?.incomeTaxAssessment;
  // Reconcile the saved DRE against its own quarterly parameters and all its monthly movements.
  // This same verifier is used in the DRE. It validates historical and current rules separately.
  const reports=snapshot.source?.monthlyReports;
  const months=snapshot.analysisPeriod?.includedMonths??(Array.isArray(reports)?reports.map((row:any)=>row?.sourceMonth):null);
  if(!Array.isArray(months)||!months.length||!Number.isInteger(snapshot.reportMonths)||snapshot.reportMonths!==months.length||
     root?.basis!=='ACTUAL_REPORT_MONTHS'||root.scenarioYear!==snapshot.year||
     !reconcileQuarterlyIrpj(result,'presumed',{expectedSourceMonths:months,expectedCount:snapshot.reportMonths}).available)return null;
  return [root,...result.monthlyResults.map((row:any)=>row.result.incomeTaxAssessment)];
}

// Prove actual revenue with the fiscal reports and the reconciled quarterly inputs from the same source year.
function documentedRevenueCents(snapshot:Doc,root:any):number|null{
  const reports=snapshot.source?.monthlyReports;
  const inputs=root.regimes.presumed.periods.flatMap((period:any)=>period.inputs);
  if(!Array.isArray(reports)||reports.length!==root.sourceMonths.length||inputs.length!==reports.length)return null;
  let total=0;
  for(const month of root.sourceMonths){
    const matching=reports.filter((row:any)=>row?.sourceMonth===month);
    const captured=inputs.find((row:any)=>row.sourceMonth===month);
    if(matching.length!==1||!captured)return null;
    const fields=matching[0].fields;
    if(!fields||!['salesOptantCents','salesNonOptantCents','salesCpfCents','serviceRevenueCents'].every(key=>Number.isSafeInteger(fields[key])))return null;
    const sales=fields.salesOptantCents+fields.salesNonOptantCents+fields.salesCpfCents;
    if(Math.round(captured.salesRevenue*100)!==sales||Math.round(captured.serviceRevenue*100)!==fields.serviceRevenueCents)return null;
    total+=sales+fields.serviceRevenueCents;
    if(!Number.isSafeInteger(total))return null;
  }
  return total;
}

export function presumedBaseEligibility(snapshot:Doc):'eligible'|'outOfScope'|'current'|'unknown'{
  const result=snapshot.result;
  if(![2027,2028].includes(snapshot.year)||!result||snapshot.modelVersion!==result.version||
     !(oldModels.has(snapshot.modelVersion)||netPresumptionModels.has(snapshot.modelVersion))||!Array.isArray(result.regimes)||!result.regimes.length)return 'unknown';
  if(!result.regimes.some((regime:any)=>regime?.id==='presumed')){
    const selection=snapshot.draft?.regimeSelection?.selected;
    return Array.isArray(selection)&&!selection.includes('presumed')&&selection.length===result.regimes.length&&
      result.regimes.every((regime:any)=>selection.includes(regime?.id))?'outOfScope':'unknown';
  }
  const frames=taxFrames(snapshot);
  if(!frames)return 'unknown';
  const cents=documentedRevenueCents(snapshot,frames[0]);
  if(cents===null)return 'unknown';
  if(cents<=500_000_000)return 'outOfScope';
  return netPresumptionModels.has(snapshot.modelVersion)?'current':'eligible';
}

// A replacement may change only the presumed income taxes and the resulting net profit.
// Compare the consolidated and each monthly DRE, including every other selected regime.
function unchangedDreLines(before:any,after:any){
  const rows=(result:any)=>[result,...result.monthlyResults.map((row:any)=>row.result)].map(frame=>frame.regimes.map((regime:any)=>{
    const dre={...regime.dre};
    // Normalize the amount recognized in purchases across both credit policies.
    if (!frame.version?.includes('generated-credits')) {
      dre.cbsGenerated = dre.cbsUsed;
      dre.ibsGenerated = dre.ibsUsed;
    }
    if(regime.id==='presumed'){
      const {irpj,csll,netProfit}=dre;
      if(![irpj,csll,netProfit].every(Number.isFinite))return null;
      // Keep any piece of the net profit movement that is not explained by the two signed tax lines.
      dre.netProfit=Math.round(netProfit*100)-Math.round(irpj*100)-Math.round(csll*100);
      delete dre.irpj;
      delete dre.csll;
    }
    const amounts=Object.fromEntries(Object.entries(dre).map(([key,value])=>[key,
      typeof value==='number'&&!(regime.id==='presumed'&&key==='netProfit')?Math.round(value*100):value]));
    return {id:regime.id,available:regime.available,dre:amounts};
  }));
  const captured=rows(before),proposed=rows(after);
  return captured.every(frame=>frame.every(Boolean))&&isDeepStrictEqual(captured,proposed);
}
const taxAmounts=(frame:any)=>{
  const taxes=frame.regimes.presumed;
  return {months:frame.sourceMonths,movement:taxes.movement,provision:taxes.provision,
    periods:taxes.periods.map((period:any)=>({id:period.periodId,provision:period.provision}))};
};
export function presumedTaxChange(original:Doc,candidate:Doc):'changed'|'unchanged'|'unknown'{
  if(!oldModels.has(original.modelVersion)||!netPresumptionModels.has(candidate.modelVersion)||candidate.result?.version!==candidate.modelVersion||
     candidate.result?.incomeTaxAssessment?.presumedRevenueBasis!=='REVENUE_LESS_CBS_IBS_DEBITS')return 'unknown';
  const before=taxFrames(original),after=taxFrames(candidate);
  if(!before||!after||!isDeepStrictEqual(before[0].sourceMonths,after[0].sourceMonths)||
     !isDeepStrictEqual(before[0].presumptionRates,after[0].presumptionRates)||
     !unchangedDreLines(original.result,candidate.result))return 'unknown';
  const published=before.map(taxAmounts),proposed=after.map(taxAmounts);
  if(isDeepStrictEqual(published,proposed))return 'unchanged';
  if(before[0].presumptionIncreasePolicy!=='LC239_2026'){
    // For a V20 original, isolate the new activity basis from the intervening LC 239 coefficient change.
    const comparison=assessQuarterlyIncomeTaxes({year:before[0].scenarioYear,rates:before[0].presumptionRates,regimeIds:['presumed'],
      months:before[0].regimes.presumed.periods.flatMap((period:any)=>period.inputs)});
    const baseline=[comparison.incomeTaxAssessment,...before.slice(1).map(frame=>comparison.monthlyAssessments[frame.sourceMonths[0]])];
    if(isDeepStrictEqual(baseline.map(taxAmounts),proposed))return 'unchanged';
  }
  return 'changed';
}
