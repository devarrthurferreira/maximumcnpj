import {buildMonthlyDre} from './simulator-calendar.js';
import {reconcileSection22Extraction} from './simulator-rbt12.js';
import {buildDrePresentation} from './simulator-dre.js';
import {renderCompleteMonthlyDre} from './simulator-dre-view.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>v==null?'—':Number(v).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
export function isSection22(data) {
  try { reconcileSection22Extraction(data);return true; } catch { return false; }
}
export function statementProcessingSummary(data) {
  if(data.extractionScope==='SECTION_22'||data.searchablePdfScope==='SELECTED_PAGES') {
    const pages=Array.isArray(data.processedPageNumbers)&&data.processedPageNumbers.length?' (páginas '+data.processedPageNumbers.join(', ')+')':'';
    return `Leitura da identificação e da seção 2.2: ${data.processedPages??'—'} de ${data.pageCount??'—'} páginas analisadas${pages}. `+
      (data.searchablePdfScope==='SELECTED_PAGES'?'O PDF mantém todas as páginas; as demais foram preservadas sem OCR adicional.':'O PDF completo está pesquisável.');
  }
  return `${data.ocrUsed?'OCR das páginas digitalizadas':'Texto nativo do PDF'} · ${data.processedPages||data.pageCount||'—'} página(s) processada(s).`;
}
export function renderSection22(data) {
  if(!data)return '';
  if(!isSection22(data))return '<p class="sim-extrato-warning" role="status">Não foi possível conferir esta leitura salva do quadro 2.2. Leia novamente o extrato ao criar uma nova versão. Os valores da DRE histórica permanecem preservados.</p>';
  const history=Array.isArray(data.priorRevenues)?data.priorRevenues:data.rbt12Window,basis=data.rbt12Basis||{};
  const proportional=['STARTUP_FIRST_MONTH','STARTUP_AVERAGE'].includes(basis.method),firstBand=basis.method==='STARTUP_FIRST_BAND';
  const caption=firstBand?'Primeira faixa do anexo · primeiros dois meses de atividade':basis.method==='STARTUP_FIRST_MONTH'?'Receita do próprio PA × 12':proportional?`Soma de ${basis.months} mês(es) de atividade ÷ ${basis.months} × 12`:'Soma das 12 receitas mensais da janela legal';
  const opening=data.activityStartDate?`<p class="sim-help" data-extrato-activity-start><strong>Data de abertura: ${esc(data.activityStartDate.split('-').reverse().join('/'))}.</strong> Identificada no documento. O cálculo dispensa meses anteriores à abertura e proporcionaliza a RBT12 conforme a Resolução CGSN 140/2018, art. 22.</p>`:'';
  return `<div class="sim-extrato-review"><section class="sim-extrato-monthly" aria-labelledby="section22-history-title">
    <header class="sim-extrato-monthly-heading"><div><h3 id="section22-history-title">Receitas mensais do quadro 2.2</h3><p>${history.length} receitas mensais extraídas${history.length?` · ${esc(history[0].period)} a ${esc(history.at(-1).period)}`:' · início de atividade sem histórico anterior'}</p></div><span>Valores de cada mês</span></header>
    <p class="sim-extrato-company"><strong>${esc(data.companyName||'Empresa do extrato')}</strong><small>CNPJ básico ${esc(data.cnpjBasico)}</small></p>${opening}
    <p class="sim-help">Cada linha mostra a receita daquele mês, somando os mercados interno e externo. A RBT12 de cada competência usa a janela legal e a proporcionalização por início de atividade, quando aplicável. A anualização altera a referência da alíquota; as receitas efetivas da DRE permanecem mensais.</p>
    <div class="sim-extrato-table-wrap sim-extrato-history" data-section22-history tabindex="0" role="region" aria-label="Todas as receitas mensais extraídas do quadro 2.2"><table><thead><tr><th>Competência</th><th>Receita mensal total</th><th>Mercado interno</th><th>Mercado externo</th></tr></thead><tbody>
    ${history.map(row=>`<tr data-section22-month="${esc(row.month)}"${row.month.endsWith('-01')?' class="sim-extrato-year-start"':''}><th scope="row">${esc(row.period)}</th><td class="sim-extrato-month-total">${money(row.totalCents/100)}</td><td>${money(row.internalCents/100)}</td><td>${money(row.externalCents/100)}</td></tr>`).join('')}
    </tbody></table></div><p class="sim-help">${esc(statementProcessingSummary(data))} Confira as receitas com o PDF original.</p></section>
    <details class="sim-extrato-details sim-extrato-pa"><summary><span>RBT12 de referência do PA ${esc(data.pa)}<small>${esc(caption)}</small></span><strong>${firstBand?'1ª faixa do anexo':money(data.rbt12Cents/100)}</strong></summary>
    <div class="sim-extrato-content"><p class="sim-help">Esta é a referência do PA do extrato. Outra competência usa sua própria janela, conforme a data de abertura e a legislação vigente. ${basis.section==='2.1'?'No primeiro mês de atividade, a receita do próprio PA é conferida no quadro 2.1 e multiplicada por 12.':'O valor acumulado do quadro 2.1, o DAS e a projeção da DRE não substituem as receitas mensais desta composição.'}</p>
    <div class="sim-extrato-table-wrap" tabindex="0" role="region" aria-label="Receitas que compõem a RBT12 do PA"><table><thead><tr><th>Competência</th><th>Mercado interno</th><th>Mercado externo</th><th>Receita mensal total</th></tr></thead><tbody>
    ${data.rbt12Window.map(row=>`<tr><th scope="row">${esc(row.period)}</th><td>${money(row.internalCents/100)}</td><td>${money(row.externalCents/100)}</td><td>${money(row.totalCents/100)}</td></tr>`).join('')}
    </tbody><tfoot><tr><th scope="row">Soma das receitas efetivas · ${basis.months??12} mês(es)</th><td>${money(basis.internalCents/100)}</td><td>${money(basis.externalCents/100)}</td><td>${money((basis.rawTotalCents??data.rbt12Cents)/100)}</td></tr>${proportional?`<tr><th scope="row" colspan="3">RBT12 proporcionalizada · ${esc(caption)}</th><td>${money(data.rbt12Cents/100)}</td></tr>`:''}</tfoot></table></div></div></details>
    ${(data.warnings||[]).map(w=>`<p class="sim-extrato-warning" role="note">${esc(w)}</p>`).join('')}</div>`;
}
export function renderMonthlyDre({result,year,reference,period,regimeId,calendar,presentation,showPercent=false,monthView=true,month=0,reportPeriod='complete',visibleRegimeIds}) {
  const data=['DRE_CALENDAR_V1','DRE_CALENDAR_V2','DRE_CALENDAR_V3','DRE_CALENDAR_V4'].includes(calendar?.version)?calendar:buildMonthlyDre(result,year,reference,period);
  return renderCompleteMonthlyDre({presentation:presentation||buildDrePresentation({result,calendar:data}),calendar:data,year:data.year,regimeId,showPercent,monthView,month,reportPeriod,visibleRegimeIds});
}
