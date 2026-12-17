import {buildRevenueReconciliation,CUSTOMER_REVENUE_LABELS} from './revenue-reconciliation.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const money=cents=>(cents/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});

/** Present the server's reconciled report pair; absence is never a confirmed zero. */
export function renderRevenueReconciliation(value,{heading='Fechamento da receita',headingLevel=2,csvAction=false}={}){
  value=value==null?null:buildRevenueReconciliation({source:value});
  const valid=value?.available===true&&value.status==='AVAILABLE';
  const pending=!valid&&value?.status==='PENDING',state=valid?'available':pending?'pending':'unavailable';
  const titleLevel=headingLevel===3?3:2;
  const reason=valid?'Receita dos relatórios vinculados desta empresa, após as devoluções e antes dos tributos e dos ajustes da simulação.':
    typeof value?.reason==='string'&&value.reason.trim()?value.reason:value?.available===true?'Os valores da receita não estão conciliados. Atualize a situação dos relatórios para conferir.':'Não há um par confirmado de compras e vendas para demonstrar a receita e suas devoluções neste relatório.';
  return `<section class="card revenue-reconciliation${valid?'':' is-unavailable'}" data-revenue-reconciliation data-revenue-status="${state}" aria-label="${esc(heading)}"><header><div><div class="eyebrow">CONFERÊNCIA FINAL</div><h${titleLevel}>${esc(heading)}</h${titleLevel}></div><span class="revenue-reconciliation-state">${valid?'Valores conciliados':pending?'Aguardando relatórios':'Indisponível'}</span></header><dl class="revenue-reconciliation-values">${[
    ['grossRevenueCents','Receita bruta · vendas e serviços'],
    ['salesReturnsCents','(−) Devoluções de venda'],
    ['revenueAfterReturnsCents','(=) Receita após devoluções']
  ].map(([key,label])=>`<div${key==='revenueAfterReturnsCents'?' class="revenue-reconciliation-total"':''}><dt>${label}</dt><dd data-revenue-value="${key}">${valid?`${key==='salesReturnsCents'&&value[key]>0?'− ':''}${money(value[key])}`:'—'}</dd></div>`).join('')}</dl><p class="revenue-reconciliation-note" data-revenue-reason>${esc(reason)}</p>${valid?`<details class="revenue-reconciliation-details"><summary>Composição da receita bruta</summary><dl><div><dt>Vendas de mercadorias</dt><dd data-revenue-component="grossSalesCents">${money(value.grossSalesCents)}</dd></div><div><dt>Serviços</dt><dd data-revenue-component="serviceSalesCents">${money(value.serviceSalesCents)}</dd></div></dl><p>Somente vendas e serviços compõem a receita bruta. As devoluções de venda vêm do relatório de compras; devoluções de compra e outras operações ficam fora desta receita.</p></details>`:''}${csvAction?`<div class="revenue-reconciliation-actions"><button type="button" id="purchase-revenue-csv" ${valid?'':'disabled'}>Baixar fechamento CSV</button><p id="purchase-revenue-download-status" role="status" aria-live="polite"></p></div>`:''}</section>`;
}

const percentFormat = new Intl.NumberFormat('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2});
const customerPercent = value => value === null ? '—' : `${percentFormat.format(value)}%`;

function customerRow(label, group) {
  const values = [group.newTotalCents, -group.returnsCents, group.totalCents];
  const cells = values.map(value => `<td class="numeric">${money(value || 0)}</td>`).join('');
  return `<tr><th scope="row">${esc(label)}</th>${cells}<td class="numeric">${customerPercent(group.percent)}</td></tr>`;
}

export function renderSalesAudience(closing, {csvAction=false}={}) {
  const summary = closing?.customers;
  if (summary?.basis !== 'NEW_TOTAL_MINUS_SALES_RETURNS_V1') {
    const reason = closing?.reason || 'O saldo exige relatórios de entradas e saídas conciliados do mesmo período.';
    return `<section class="card" data-sales-audience="unavailable"><h2>Para quem sua empresa vende?</h2><p>${esc(reason)}</p></section>`;
  }
  const period = [closing.period.startMonth, closing.period.endMonth].map(month => month.split('-').reverse().join('/')).join(' a ');
  const rows = summary.groups.map(group => customerRow(CUSTOMER_REVENUE_LABELS[group.key], group)).join('');
  const total = customerRow('Total', {...summary, percent:summary.totalCents > 0 ? 100 : null});
  const months = summary.monthly.map(month => `<tr><th scope="row">${esc(month.sourceMonth.split('-').reverse().join('/'))}</th>${
    [month.newTotalCents, -month.returnsCents, month.totalCents].map(value => `<td class="numeric">${money(value || 0)}</td>`).join('')}</tr>`).join('');
  return `<section class="card purchase-section sales-audience" data-sales-audience="available">
    <h2>Para quem sua empresa vende?</h2><p>${esc(period)} · Novo total de todas as saídas menos as devoluções de venda registradas nas entradas.</p>
    <div class="purchase-table purchase-nature-table" tabindex="0" aria-label="Saldo de saídas por grupo"><table>
      <thead><tr><th>Grupo do documento</th><th>Novo total das saídas</th><th>(−) Devoluções de venda</th><th>Saldo após devoluções</th><th>Participação</th></tr></thead>
      <tbody>${rows}</tbody><tfoot>${total}</tfoot>
    </table></div><p class="hint mt">O Novo total inclui os descontos, o frete e os abatimentos de cada linha. A participação de cada grupo usa o saldo após devoluções do período.</p>
    ${closing.grossRevenueCents === 0 && summary.newTotalCents > 0 ? '<p class="warning info">Nenhum valor foi classificado como venda ou serviço de venda neste arquivo. Confira as naturezas antes de identificar compradores ou usar o saldo como receita.</p>' : ''}
    <details class="revenue-reconciliation-details"><summary>Conferir por competência</summary><div class="purchase-table"><table>
    <thead><tr><th>Mês</th><th>Novo total das saídas</th><th>(−) Devoluções de venda</th><th>Saldo após devoluções</th></tr></thead><tbody>${months}</tbody></table></div></details>
    ${csvAction?'<div class="revenue-reconciliation-actions"><button type="button" id="purchase-revenue-csv">Baixar fechamento CSV</button><p id="purchase-revenue-download-status" role="status" aria-live="polite"></p></div>':''}</section>`;
}
