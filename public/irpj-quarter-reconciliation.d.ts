import type {IncomeTaxAssessment,IncomeTaxClosure} from './simulator-income-tax.js';

export const QUARTERLY_IRPJ_RECONCILIATION_VERSION:'IRPJ_RECONCILIATION_V2';
export const QUARTERLY_IRPJ_RECONCILIATION_KEYS:readonly [
  'irpjTaxBase','irpjAdditionalLimit','irpjBaseWithinLimit','irpjExcessBase',
  'irpjNormalAssessed','irpjAdditionalAssessed','irpjTotalAssessed','irpjPreviousProvision','irpjCurrentMovement'
];
type ReconciliationValues<T> = Record<typeof QUARTERLY_IRPJ_RECONCILIATION_KEYS[number],T>;
export type IrpjReconciliation = {
  reason:string;version:typeof QUARTERLY_IRPJ_RECONCILIATION_VERSION;
} & ({
  available:false;status:'INCLUDED_IN_DAS'|'UNAVAILABLE';values:ReconciliationValues<null>;componentMovements:null;
} | {
  available:true;status:'CONFIRMED'|'PROVISIONAL';scope:IncomeTaxAssessment['scope'];complete:boolean;
  closure:IncomeTaxClosure;values:ReconciliationValues<number>;componentMovements:{normal:number;additional:number;total:number};
});
export function usesQuarterlyIncomeTax(result:unknown):boolean;
export function reconcileQuarterlyIrpj(result:unknown,regime:string,options?:{
  sourceMonth?:string|null;expectedSourceMonths?:string[]|null;expectedCount?:number|null
}):IrpjReconciliation;
