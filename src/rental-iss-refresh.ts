import {regularIssPolicyForCompany,RENTAL_ISS_POLICY_VERSION} from '../public/simulator-engine.js';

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

type ServiceMonth=RentalMonth & {sourceMonth:string;fields:{serviceRevenueCents:number}};
type ServiceOverride={sourceMonth:string;serviceRevenue:number};

/** Only selected months with taxable services need a new calculation key.
 * An explicit zero override takes precedence over the source report. */
export function regularIssVersionForSource(reports:readonly ServiceMonth[],overrides?:readonly ServiceOverride[]|null,companyCode?:string|null):string|null {
  const adjusted=new Map(overrides?.map(row=>[row.sourceMonth,Math.round(row.serviceRevenue*100)]));
  return reports.some(row=>(adjusted.get(row.sourceMonth)??row.fields.serviceRevenueCents)>(row.issExemptRentalCents??0))
    ?regularIssPolicyForCompany(companyCode):null;
}
