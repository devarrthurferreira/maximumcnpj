import {add,amount,decimal,div,mul,roundedCents,sub} from './simulator-decimal.js';

/** Post the monthly tax once, in cents, using the original decimal operands. */
export function localTaxAmount(base, rate) {
  return roundedCents(mul(decimal(base), decimal(rate))) / 100;
}

/** Extract the price before CBS/IBS. Only the output-debit calculation deducts ICMS from sales. */
export function revenueBeforeConsumption(input, icms = 0) {
  const divisor = add(decimal(1), add(decimal(input.rates.cbs), decimal(input.rates.ibs)));
  return {
    sales: div(sub(decimal(input.salesRevenue), decimal(icms)), divisor),
    services: div(decimal(input.serviceRevenue), divisor)
  };
}

/** LP/LR use the taxable services shown on the statement. The hybrid supplies its own base. */
export function serviceIssOutsideDas(input, serviceBase = sub(decimal(input.serviceRevenue),decimal(input.issExemptRentalRevenue??0))) {
  return decimal(roundedCents(mul(serviceBase, decimal(input.rates.iss))) / 100);
}

/** Reconcile the management statement to the period's ISS. Allocate fractional
 * cents by largest remainder, with chronological ties, before computing VAT and profit. */
export function regularIssRounding(taxableCents, rate) {
  const {n,d}=decimal(rate);
  const parts=taxableCents.map((base,index)=>{
    const product=BigInt(base)*n;
    return {index,remainder:product%d};
  });
  const remainder=parts.reduce((total,part)=>total+part.remainder,0n);
  const count=Number((2n*remainder+d)/(2n*d));
  const adjustments=taxableCents.map(()=>0);
  parts.sort((a,b)=>a.remainder===b.remainder?a.index-b.index:a.remainder>b.remainder?-1:1);
  parts.forEach(({index,remainder},rank)=>{
    adjustments[index]=Number(rank<count)-Number(2n*remainder>=d);
  });
  return adjustments;
}

export function consumptionRevenue(input, icms, iss) {
  const revenue = revenueBeforeConsumption(input, icms);
  const sales = revenue.sales;
  const services = sub(revenue.services, decimal(iss));
  // Allocate the cent of rounding to services so the activities reconcile to
  // the single division of total revenue. Preserve returns for the quarter.
  const signedCents = roundedCents(add(sales, services));
  const salesCents = roundedCents(sales);
  const base = Math.max(0, signedCents) / 100;
  return {sales:salesCents/100, services:(signedCents-salesCents)/100, base,
    cbs:roundedCents(mul(decimal(base), decimal(input.rates.cbs))) / 100,
    ibs:roundedCents(mul(decimal(base), decimal(input.rates.ibs))) / 100};
}

/** Deduct only the monthly output debits actually recognized in the DRE. */
export function revenueAfterConsumptionDebits(input, basis) {
  const salesWeight = decimal(Math.max(0, basis.sales));
  const serviceWeight = decimal(Math.max(0, basis.services));
  const totalWeight = add(salesWeight, serviceWeight);
  // Allocate each rounded tax separately. Returns keep their sign in the
  // income-tax revenue, but a negative activity cannot receive an output debit.
  const salesShare = totalWeight.n > 0n ? div(salesWeight, totalWeight) : decimal(0);
  const salesDebitCents = roundedCents(mul(decimal(basis.cbs), salesShare))
    + roundedCents(mul(decimal(basis.ibs), salesShare));
  const serviceDebitCents = roundedCents(decimal(basis.cbs)) + roundedCents(decimal(basis.ibs)) - salesDebitCents;
  return {
    presumedSalesRevenue: amount(sub(decimal(input.salesRevenue), decimal(salesDebitCents / 100))),
    presumedServiceRevenue: amount(sub(decimal(input.serviceRevenue), decimal(serviceDebitCents / 100)))
  };
}

/**
 * The tax-inclusive price and ICMS belong to the purchase, never to the
 * buyer's sales regime. Apply each supplier group's own rates once.
 */
export function consumptionPurchase(group, purchases, purchaseIcms) {
  const allocated = purchases > 0 ? div(mul(decimal(purchaseIcms), decimal(group.base)), decimal(purchases)) : decimal(0);
  const excludedCents = Math.min(roundedCents(decimal(group.base)), roundedCents(allocated));
  const priceLessIcms = sub(decimal(group.base), decimal(excludedCents / 100));
  const divisor = add(decimal(1), add(decimal(group.cbsRate), decimal(group.ibsRate)));
  const base = Math.max(0, roundedCents(div(priceLessIcms, divisor))) / 100;
  return {icmsExcluded:excludedCents/100, base,
    cbs:roundedCents(mul(decimal(base), decimal(group.cbsRate))) / 100,
    ibs:roundedCents(mul(decimal(base), decimal(group.ibsRate))) / 100};
}
