import {REGIME_IDS} from '../public/regime-selection.js';
export type OutgoingVerification={jobId:string;amountCents:number;regimes:('presumed'|'actual')[];currentId?:string|null};
interface Value {id:string;dre?:{difal?:number|null}}
interface Saved {_id?:string;source?:{sales?:{jobId?:string}};draft?:{difalPolicy?:{outgoingRegimes?:unknown}};result?:{regimes?:Value[];monthlyResults?:{result?:{regimes?:Value[]}}[]}}
/** Compare the stored monthly and consolidated cells to the trusted sales total, before changing the current publication. */
export function matchesOutgoingPublication(saved:Saved,check:OutgoingVerification){
  const ids=saved.draft?.difalPolicy?.outgoingRegimes;
  if(saved.source?.sales?.jobId!==check.jobId||!Array.isArray(ids)||ids.length!==check.regimes.length||check.regimes.some(id=>!ids.includes(id)))return false;
  const result=saved.result;
  return result?.regimes?.length===4&&!!result.monthlyResults?.length&&REGIME_IDS.every(id=>{
    const expected=check.regimes.some(key=>key===id)?-check.amountCents:0;
    const value=result.regimes!.find(row=>row.id===id)?.dre?.difal;
    const months=result.monthlyResults!.map(month=>month.result?.regimes?.find(row=>row.id===id)?.dre?.difal);
    return typeof value==='number'&&Math.round(value*100)===expected&&months.every(m=>typeof m==='number'&&Number.isFinite(m)&&m<=0)&&
      months.reduce<number>((total,m)=>total+Math.round(m!*100),0)===expected;
  });
}
