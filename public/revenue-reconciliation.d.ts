import type {AnalysisPeriod} from './analysis-period.js';
export const REVENUE_RECONCILIATION_VERSION: 'REVENUE_RECONCILIATION_V1';
export const CUSTOMER_REVENUE_LABELS:Readonly<Record<string,string>>;
export type CustomerRevenueGroup = {key:string;newTotalCents:number;returnsCents:number;totalCents:number;percent:number|null};
export type SalesAudiencePeriod = {newTotalCents:number;returnsCents:number;totalCents:number;groups:CustomerRevenueGroup[]};
export type PublishedServiceRevenue = {simulationId:string;totalCents:number;onlyNature8000:boolean;monthly:{sourceMonth:string;totalCents:number}[]};
export type RevenueMonth = {sourceMonth:string;grossSalesCents:number;serviceSalesCents:number;salesReturnsCents:number;grossRevenueCents:number;revenueAfterReturnsCents:number};
export type RevenueMetadata = {analysisPeriod?:AnalysisPeriod;generationId?:string;clientId?:string;purchaseJobId?:string;salesJobId?:string};
export type RevenueReconciliation = RevenueMetadata & {
  version:typeof REVENUE_RECONCILIATION_VERSION; status:'AVAILABLE'|'PENDING'|'UNAVAILABLE'; available:boolean; reason:string|null;
  period?:{startMonth:string;endMonth:string;months:number};monthly:RevenueMonth[];
  grossSalesCents?:number;serviceSalesCents?:number;grossRevenueCents?:number;salesReturnsCents?:number;revenueAfterReturnsCents?:number;
  customers?:SalesAudiencePeriod & {basis:'NEW_TOTAL_MINUS_SALES_RETURNS_V1';monthly:(SalesAudiencePeriod & {sourceMonth:string})[]};
  publishedServiceRevenue?:PublishedServiceRevenue;
  manualAdjustmentCents?:number;usedRevenueCents?:number;
};
export function unavailableRevenueReconciliation(reason:string,data?:RevenueMetadata,status?:string):RevenueReconciliation;
export function reconcileRevenueMonths(rows:({sourceMonth:string;grossSalesCents:number;serviceSalesCents:number;salesReturnsCents:number}&Partial<RevenueMonth>)[],data?:RevenueMetadata):RevenueReconciliation;
export function buildRevenueReconciliation(options?:{source?:any;sourceMonth?:string|null;scenarioRevenueCents?:number|null}):RevenueReconciliation;
