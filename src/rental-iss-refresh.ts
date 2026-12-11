import {RENTAL_ISS_POLICY_VERSION} from '../public/simulator-engine.js';

type RentalMonth={issExemptRentalCents?:number};
type RentalSource={monthlyReports?:readonly RentalMonth[]|null}|null|undefined;
type CurrentResult={rentalIssPolicyVersion?:string}|null|undefined;

/** Source-based, conservative: an old 9000-only source cannot prove an ISS-exempt rental. */
export function rentalIssVersionForSource(source:RentalSource):string|null {
  return source?.monthlyReports?.some(row=>typeof row.issExemptRentalCents==='number'&&Number.isSafeInteger(row.issExemptRentalCents)&&row.issExemptRentalCents>0)
    ?RENTAL_ISS_POLICY_VERSION:null;
}

/** Never mark unrelated companies stale or infer an exemption from truncated nature codes. */
export function rentalIssRefreshPending(current:CurrentResult,source:RentalSource):boolean {
  return !!current&&rentalIssVersionForSource(source)!==null&&current.rentalIssPolicyVersion!==RENTAL_ISS_POLICY_VERSION;
}
