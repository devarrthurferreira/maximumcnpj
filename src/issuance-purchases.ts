import {normalizeUf} from './difal.ts';
import {classifyOperationNature,normalizeOperationNature} from './operation-catalog.ts';
import {calculateAnticipation,summarizeAnticipation,type AnticipationSummary} from './icms-anticipation.ts';
import {summarizeIcmsOperations,parseIcmsOperations,type IcmsOperations} from '../public/simulator-icms.js';

export const ISSUANCE_POLICY='FOUR_REGIMES_PURCHASE_ORIGIN_V1';
type Purchase={natureCode?:unknown;totalCents:number;document?:unknown;recipientUf?:unknown;creditGroup?:unknown};
type Basis={lines:number;baseCents:number};
export type PurchaseReview={
  version:typeof ISSUANCE_POLICY;
  original:{purchases:IcmsOperations['purchases'];anticipation:AnticipationSummary};
  imports:Basis; internal:Basis; interstate:Basis; unresolved:Basis;
};
type Month={icmsOperations:IcmsOperations;anticipation:AnticipationSummary;purchaseReview?:PurchaseReview};
const basis=():Basis=>({lines:0,baseCents:0});
function include(group:Basis,total:number){
  group.lines++;
  group.baseCents+=total;
  if(!Number.isSafeInteger(group.baseCents))throw new RangeError('Total de compras fora do limite seguro.');
}
const rounded=(total:number,bps:number)=>Number((BigInt(total)*BigInt(bps)+5000n)/10000n);

/** Derive a new comparison from the reconciled rows. Never write a state back to a document.
 * Keep the original aggregates for the Fiscal confirmation and for subsequent audits. */
export function reviewPurchases(month:Month,rows:readonly Purchase[]):void {
  const icms=month.icmsOperations, issuerUf=icms.purchaseIssuerUf;
  if(month.purchaseReview)throw new Error('Compras já conferidas nesta competência.');
  const changed=(r:Purchase)=>classifyOperationNature(r.natureCode)==='COMPRAS' &&
    (normalizeOperationNature(r.natureCode).startsWith('3')||!issuerUf||!normalizeUf(r.recipientUf));
  if(!rows.some(changed))return;
  const review:PurchaseReview={version:ISSUANCE_POLICY,original:{purchases:icms.purchases,anticipation:month.anticipation},
    imports:basis(),internal:basis(),interstate:basis(),unresolved:basis()};
  const domestic=rows.filter(r=>!changed(r));
  // Use the usual rules for all complete domestic documents, including per-line rounding.
  const purchases=summarizeIcmsOperations({sourceMonth:icms.sourceMonth,purchases:domestic,sales:[],issuerUf}).purchases;
  const anticipation=summarizeAnticipation(domestic,issuerUf);
  let omitted=0;
  for(const row of rows){
    if(!changed(row))continue;
    const code=normalizeOperationNature(row.natureCode),total=row.totalCents;
    const regular=row.creditGroup==='NAO_OPTANTE';
    const pending=calculateAnticipation({...row,issuerUf});
    if(code[0]==='3'||!issuerUf||!['1','2'].includes(code[0])){
      // Imported items are not domestic purchases, even if the file contains a Brazilian UF.
      // Without evidence, do not manufacture ICMS, remove costs or change the CBS/IBS group.
      if(regular)omitted+=total;
      include(code[0]==='3'?review.imports:review.unresolved,total);
      continue;
    }
    // Only the supplier UF is missing here. The CFOP determines the category, not a state.
    const interstate=code[0]==='2';
    if(!regular&&pending.reason!=='MISSING_RECIPIENT_UF')continue;
    include(interstate?review.interstate:review.internal,total);
    if(regular&&total>0){
      const rate=interstate?icms.interstateRatePercent:icms.internalRatePercent;
      const tax=rounded(total,rate*100);
      if(interstate){purchases.interstateBaseCents+=total;purchases.interstateTaxCents+=tax;}
      else {purchases.internalBaseCents+=total;purchases.internalTaxCents+=tax;}
      purchases.totalBaseCents+=total;purchases.taxCents+=tax;purchases.eligibleLines++;
    }
    // Reuse the eligibility check. CPF, invalid CNPJ and excluded services cannot gain anticipation.
    if(interstate&&pending.reason==='MISSING_RECIPIENT_UF'){
      anticipation.eligibleLines++;anticipation.baseCents+=total;
      anticipation.amountCents+=rounded(total,Math.round(anticipation.ratePercent*100));
    }
  }
  if(![review.imports,review.internal,review.interstate,review.unresolved].some(b=>b.lines))return;
  if(purchases.totalBaseCents+omitted!==icms.purchases.totalBaseCents||purchases.pendingLines!==0)
    throw new Error('A base das compras nacionais não concilia com os documentos.');
  month.icmsOperations=parseIcmsOperations({...icms,purchases});
  month.anticipation=anticipation;
  month.purchaseReview=review;
}

/** Fiscal confirmation is defined by the same imported evidence as before this release.
 * A new estimate must not invalidate a confirmed sector, or hide a changed document. */
export function fiscalEvidence<T extends Month>(month:T) {
  if(!month.purchaseReview)return month;
  const {purchaseReview, ...raw}=month;
  return {...raw,icmsOperations:{...month.icmsOperations,purchases:purchaseReview.original.purchases},
    anticipation:purchaseReview.original.anticipation};
}
