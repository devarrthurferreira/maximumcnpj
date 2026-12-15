const FINANCIAL_CODES=new Set(['negative-sales','negative-revenue','purchases-above-revenue','costs-above-revenue','icms-sales-base-floor','icms-purchase-review','icms-purchase-estimate','icms-purchase-unresolved']);
const SOURCE_PREFIX='Conferência financeira · ';
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

// Older snapshots combine several financial notices in one string per month.
export function visibleSourceWarnings(warnings=[]) {
  const missingSpecies=/\d+ venda\(s\) sem espécie registrada na coluna D\. NFC-e não pode ser identificada nessas linhas; reimporte as saídas para conferir o ICMS\. /;
  return warnings.flatMap(detail=>{
    if(typeof detail!=='string'||!detail.startsWith(SOURCE_PREFIX)||!missingSpecies.test(detail))return [detail];
    const cleaned=detail.replace(missingSpecies,'');
    return /^Conferência financeira · \d{4}-\d{2}: São alertas para conferência e não impedem continuar a análise\.$/.test(cleaned)?[]:[cleaned];
  });
}

/** Update the label embedded in saved cost warnings without changing the saved explanation. */
export function financialWarningDetail(warning) {
  return warning.code==='costs-above-revenue'&&typeof warning.detail==='string'
    ? warning.detail.replaceAll('despesas operacionais','outras despesas') : warning.detail;
}

/** Show financial differences without requiring acknowledgement or disabling actions. */
export function renderFinancialAlerts({source=null,result=null}={}) {
  const warnings=result?((result.warnings||[]).filter(warning=>FINANCIAL_CODES.has(warning.code))):
    visibleSourceWarnings(source?.warnings).filter(detail=>typeof detail==='string'&&detail.startsWith(SOURCE_PREFIX))
      .map(detail=>({code:'source',title:'Documentos importados',detail:detail.slice(SOURCE_PREFIX.length)}));
  const unique=[...new Map(warnings.map(warning=>[warning.detail,warning])).values()];
  if(!unique.length)return '';
  return `<aside class="financial-alerts" data-financial-alerts role="status" aria-label="Alertas financeiros"><h3>Valores para conferência</h3><p>Você pode continuar a análise. Os valores e eventuais saldos negativos serão preservados.</p><ul>${unique.map(warning=>`<li data-financial-alert-code="${esc(warning.code)}"><strong>${esc(warning.title)}</strong><span>${esc(financialWarningDetail(warning))}</span></li>`).join('')}</ul></aside>`;
}
