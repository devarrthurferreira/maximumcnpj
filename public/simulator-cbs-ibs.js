import {add,amount,decimal,div,mul,roundedCents,sub} from './simulator-decimal.js';

/** Multiply the captured decimal operands without injecting a binary rounding digit. */
export function localTaxAmount(base, rate) {
  return amount(mul(decimal(base), decimal(rate)));
}

/** One competence, at the fixed total price used for the Maximum scenario. */
export function consumptionRevenue(input, icms, iss) {
  const divisor = add(decimal(1), add(decimal(input.rates.cbs), decimal(input.rates.ibs)));
  const sales = sub(div(decimal(input.salesRevenue), divisor), decimal(icms));
  const services = sub(div(decimal(input.serviceRevenue), divisor), decimal(iss));
  // Allocate the cent of rounding to services so the activities reconcile to
  // the single division of total revenue. Preserve returns for the quarter.
  const signedCents = roundedCents(add(sales, services));
  const salesCents = roundedCents(sales);
  const base = Math.max(0, signedCents) / 100;
  return {sales:salesCents/100, services:(signedCents-salesCents)/100, base,
    cbs:roundedCents(mul(decimal(base), decimal(input.rates.cbs))) / 100,
    ibs:roundedCents(mul(decimal(base), decimal(input.rates.ibs))) / 100};
}

/** Allocate the ICMS of this supplier group only to its eligible proportion. */
export function consumptionPurchase(group, purchases, purchaseIcms) {
  const allocated = purchases > 0 ? div(mul(decimal(purchaseIcms), decimal(group.base)), decimal(purchases)) : decimal(0);
  const excludedCents = Math.min(roundedCents(decimal(group.base)), roundedCents(allocated));
  const base = Math.max(0, roundedCents(decimal(group.base)) - excludedCents) / 100;
  return {icmsExcluded:excludedCents/100, base,
    cbs:roundedCents(mul(decimal(base), decimal(group.cbsRate))) / 100,
    ibs:roundedCents(mul(decimal(base), decimal(group.ibsRate))) / 100};
}
