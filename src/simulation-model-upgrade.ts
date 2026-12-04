import {isDeepStrictEqual} from 'node:util';
import {collection,scope} from './store.ts';
import type {Doc} from './store.ts';
import {digest} from './security.ts';
import {reconcileQuarterlyIrpj} from '../public/irpj-quarter-reconciliation.js';
import {JAN_SEP_MODEL_VERSION} from '../public/analysis-period.js';
import {MONTHLY_MODEL_VERSION} from '../public/simulator-monthly.js';
import {REPROCESS_VERSION} from '../public/simulation-reprocess-contract.js';

const oldModels=new Set(['1.24.0-quarterly-income-tax-cbs-ibs-base','1.24.0-quarterly-income-tax-available-months-cbs-ibs-base']);
const newModels=new Set<string>([MONTHLY_MODEL_VERSION,JAN_SEP_MODEL_VERSION]);
const batchId=(version:string)=>'simulation-reprocessing:'+digest(JSON.stringify([scope().workspaceId,version]));

/** Pending snapshots may live under their original ID or under the last batch's replacement. */
export async function priorPendingSnapshotReasons(ids:string[]):Promise<Map<string,string>>{
  const reasons=new Map<string,string>();
  if(!ids.length)return reasons;
  const prior=await(await collection('simulationReprocessItems')).find(scope({status:'PENDING',batchId:{$ne:batchId(REPROCESS_VERSION)},$and:[
    {$or:[{batchId:batchId('CBS_IBS_BASE_2026_12_V20')},{completeOnly:true}]},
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

export function lc239SnapshotEligibility(snapshot:Doc):'affected'|'unaffected'|'unknown'{
  const result=snapshot.result;
  if(![2027,2028].includes(snapshot.year)||!result||snapshot.modelVersion!==result.version||
     !(oldModels.has(snapshot.modelVersion)||newModels.has(snapshot.modelVersion))||!Array.isArray(result.regimes)||!result.regimes.length)return 'unknown';
  if(!result.regimes.some((regime:any)=>regime?.id==='presumed')){
    const selection=snapshot.draft?.regimeSelection?.selected;
    return Array.isArray(selection)&&!selection.includes('presumed')&&selection.length===result.regimes.length&&
      result.regimes.every((regime:any)=>selection.includes(regime?.id))?'unaffected':'unknown';
  }
  const frames=taxFrames(snapshot);
  if(!frames)return 'unknown';
  if(newModels.has(snapshot.modelVersion))return 'unaffected';
  return frames.some(frame=>frame.regimes.presumed.periods.some((period:any)=>period.lc224.excessRevenue>0))?'affected':'unaffected';
}

// Compare the published and candidate tax amounts, including monthly movements and quarterly
// provisions after an annual adjustment. A newer model label or fractional pre-rounding delta is insufficient.
export function lc239TaxChange(original:Doc,candidate:Doc):'changed'|'unchanged'|'unknown'{
  if(!oldModels.has(original.modelVersion)||!newModels.has(candidate.modelVersion)||candidate.result?.version!==candidate.modelVersion||
     candidate.result?.incomeTaxAssessment?.presumptionIncreasePolicy!=='LC239_2026')return 'unknown';
  const before=taxFrames(original),after=taxFrames(candidate);
  if(!before||!after||!isDeepStrictEqual(before[0].sourceMonths,after[0].sourceMonths))return 'unknown';
  const amounts=(frame:any)=>{
    const taxes=frame.regimes.presumed;
    return {months:frame.sourceMonths,movement:taxes.movement,provision:taxes.provision,
      periods:taxes.periods.map((period:any)=>({id:period.periodId,provision:period.provision}))};
  };
  return isDeepStrictEqual(before.map(amounts),after.map(amounts))?'unchanged':'changed';
}
