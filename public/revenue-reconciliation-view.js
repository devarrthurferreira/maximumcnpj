import {buildRevenueReconciliation,CUSTOMER_REVENUE_LABELS} from './revenue-reconciliation.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const money=cents=>(cents/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});

/** Present the server's reconciled report pair; absence is never a confirmed zero. */
export function renderRevenueReconciliation(value,{heading='Fechamento da receita',headingLevel=2,csvAction=false}={}){
  const documentsOnly=Boolean(value?.publishedServiceRevenue);
  value=value==null?null:buildRevenueReconciliation({source:value});
  const valid=value?.available===true&&value.status==='AVAILABLE';
  const pending=!valid&&value?.status==='PENDING',state=valid?'available':pending?'pending':'unavailable';
  const titleLevel=headingLevel===3?3:2;
  const reason=valid?(documentsOnly?'Esta conferência mostra as naturezas de venda dos arquivos importados. A receita de serviços consta na DRE publicada.':'Receita dos relatórios vinculados desta empresa, após as devoluções e antes dos tributos e dos ajustes da simulação.'):
    typeof value?.reason==='string'&&value.reason.trim()?value.reason:value?.available===true?'Os valores da receita não estão conciliados. Atualize a situação dos relatórios para conferir.':'Não há um par confirmado de compras e vendas para demonstrar a receita e suas devoluções neste relatório.';
  return `<section class="card revenue-reconciliation${valid?'':' is-unavailable'}" data-revenue-reconciliation data-revenue-status="${state}" aria-label="${esc(heading)}"><header><div><div class="eyebrow">CONFERÊNCIA FINAL</div><h${titleLevel}>${esc(heading)}</h${titleLevel}></div><span class="revenue-reconciliation-state">${valid?'Valores conciliados':pending?'Aguardando relatórios':'Indisponível'}</span></header><dl class="revenue-reconciliation-values">${[
    ['grossRevenueCents',documentsOnly?'Vendas e serviços classificados nos documentos':'Receita bruta · vendas e serviços'],
    ['salesReturnsCents','(−) Devoluções de venda'],
    ['revenueAfterReturnsCents',documentsOnly?'(=) Saldo das vendas classificadas nos documentos':'(=) Receita após devoluções']
  ].map(([key,label])=>`<div${key==='revenueAfterReturnsCents'?' class="revenue-reconciliation-total"':''}><dt>${label}</dt><dd data-revenue-value="${key}">${valid?`${key==='salesReturnsCents'&&value[key]>0?'− ':''}${money(value[key])}`:'—'}</dd></div>`).join('')}</dl><p class="revenue-reconciliation-note" data-revenue-reason>${esc(reason)}</p>${valid?`<details class="revenue-reconciliation-details"><summary>Composição da receita bruta</summary><dl><div><dt>Vendas de mercadorias</dt><dd data-revenue-component="grossSalesCents">${money(value.grossSalesCents)}</dd></div><div><dt>Serviços</dt><dd data-revenue-component="serviceSalesCents">${money(value.serviceSalesCents)}</dd></div></dl><p>Somente vendas e serviços compõem a receita bruta. As devoluções de venda vêm do relatório de compras; devoluções de compra e outras operações ficam fora desta receita.</p></details>`:''}${csvAction?`<div class="revenue-reconciliation-actions"><button type="button" id="purchase-revenue-csv" ${valid?'':'disabled'}>Baixar fechamento CSV</button><p id="purchase-revenue-download-status" role="status" aria-live="polite"></p></div>`:''}</section>`;
}

const percentFormat = new Intl.NumberFormat('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2});
const customerPercent = value => value === null ? '—' : `${percentFormat.format(value)}%`;

function customerRow(label, group) {
  const values = [group.newTotalCents, -group.returnsCents, group.totalCents];
  const cells = values.map(value => `<td class="numeric">${money(value || 0)}</td>`).join('');
  return `<tr><th scope="row">${esc(label)}</th>${cells}<td class="numeric">${customerPercent(group.percent)}</td></tr>`;
}

const monthLabel = month => month.split('-').reverse().join('/');

export function renderPublishedServiceRevenue(closing) {
  const statement = closing?.publishedServiceRevenue;
  if (!statement) return '';
  const period = [statement.monthly[0].sourceMonth, statement.monthly.at(-1).sourceMonth].map(monthLabel).join(' a ');
  const rows = statement.monthly.map(row => `<tr><th scope="row">${esc(monthLabel(row.sourceMonth))}</th><td class="numeric">${money(row.totalCents)}</td></tr>`).join('');
  const recipients = statement.recipientGroup === 'CPF'
    ? '<strong>Pessoas físicas (CPF) · 100,00%.</strong> Classificação dos tomadores confirmada para esta empresa.'
    : '<strong>Tomadores sem identificação na origem · 100,00%.</strong> A DRE informa a receita por mês. Os documentos disponíveis não identificam os tomadores desses serviços.';
  return `<section class="published-service-revenue" data-published-service-revenue aria-label="Receita de serviços da DRE publicada">
    <header><div><h3>Receita de serviços da DRE publicada</h3><p>${esc(period)}</p></div>
    <strong data-published-revenue-total>${money(statement.totalCents)}</strong></header>
    <p>${recipients}</p>
    <table aria-label="Receita de serviços por competência"><thead><tr><th>Competência</th><th class="numeric">Receita de serviços</th></tr></thead>
    <tbody>${rows}</tbody><tfoot><tr><th scope="row">Total do período</th><td class="numeric">${money(statement.totalCents)}</td></tr></tfoot></table>
    <a href="/simulator.html?simulation=${encodeURIComponent(statement.simulationId)}">Abrir DRE publicada</a></section>`;
}

const kpiLabels = {...CUSTOMER_REVENUE_LABELS, NAO_OPTANTE:'Não optantes e demais documentos sem CPF', UNIDENTIFIED:'Tomadores sem identificação'};
const kpiLabel = key => kpiLabels[key];
const kpiPeriod = kpis => [kpis.monthly[0].sourceMonth, kpis.monthly.at(-1).sourceMonth].map(monthLabel).join(' a ');

export function renderSalesRevenue(closing) {
  if (closing?.publishedServiceRevenue) return renderPublishedServiceRevenue(closing);
  const k = closing?.revenueKpis;
  if (!k) return '';
  const published = k.basis === 'PUBLISHED_DRE';
  const row = (label,group) => `<tr><th scope="row">${esc(label)}</th>${[group.newTotalCents,-group.returnsCents,group.adjustmentCents,group.totalCents]
    .map(v=>`<td class="numeric">${money(v||0)}</td>`).join('')}</tr>`;
  const headers = '<th>Novo total de vendas e serviços</th><th>(−) Devoluções</th><th>Ajustes da DRE</th><th>Receita considerada</th>';
  return `<section class="published-service-revenue" data-revenue-kpis="${esc(k.basis)}">
    <header><div><h3>${published?'Receita bruta da DRE publicada':'Receita de vendas e serviços nos documentos'}</h3><p>${esc(kpiPeriod(k))}</p></div>
    <strong data-sales-kpi-total>${money(k.totalCents)}</strong></header>
    <p>O arquivo completo cobre ${esc([closing.period.startMonth,closing.period.endMonth].map(monthLabel).join(' a '))}. A tabela considera vendas e serviços, devoluções de venda e os ajustes do período indicado.</p>
    ${k.declaredServiceRecipient==='CPF'?'<p>A receita de serviços sem identificação individual foi atribuída a pessoas físicas (CPF) por confirmação para esta empresa.</p>':''}
    <div class="purchase-table"><table aria-label="Receita por grupo de clientes"><thead><tr><th>Grupo</th>${headers}</tr></thead>
    <tbody>${k.groups.map(g=>row(kpiLabel(g.key),g)).join('')}</tbody><tfoot>${row('Total',k)}</tfoot></table></div>
    <details class="revenue-reconciliation-details"><summary>Conferir a receita por competência</summary><div class="purchase-table"><table>
    <thead><tr><th>Competência</th>${headers}</tr></thead><tbody>${k.monthly.map(m=>row(monthLabel(m.sourceMonth),m)).join('')}</tbody></table></div></details>
    ${published?`<a href="/simulator.html?simulation=${encodeURIComponent(k.simulationId)}">Abrir DRE publicada</a>`:''}</section>`;
}

const countFormat = new Intl.NumberFormat('pt-BR');

function fileGroupCounts(report, key) {
  const period = report?.revenueReconciliation?.period;
  const group = report?.reportingGroups?.find(item => item.status === key);
  if (!period || !group || !Number.isSafeInteger(group.count) || !Number.isSafeInteger(group.lines)) return '';
  const months = [period.startMonth, period.endMonth].map(monthLabel).join(' a ');
  const share = Number.isFinite(group.countPercent) ? ` · ${customerPercent(group.countPercent)} dos documentos únicos` : '';
  const notes = [];
  if (key === 'NAO_OPTANTE') {
    if (Number.isSafeInteger(group.unconfirmedCount) && Number.isSafeInteger(group.unconfirmedCents)) notes.push(`Enquadramentos não confirmados no arquivo · ${countFormat.format(group.unconfirmedCount)} · ${money(group.unconfirmedCents)}`);
    if (Number.isSafeInteger(group.nonCnpjCents)) notes.push(`Demais documentos sem CPF no arquivo · ${money(group.nonCnpjCents)}`);
  }
  return `<small data-sales-file-counts><b>Arquivo completo · ${esc(months)}</b><br>${countFormat.format(group.count)} ${group.count===1?'documento':'documentos'}${share}<br>${countFormat.format(group.lines)} ${group.lines===1?'linha':'linhas'}${notes.map(note=>`<br>${note}`).join('')}</small>`;
}

export function renderSalesKpiCards(kpis,interactive=false,report=null) {
  const published=kpis.basis==='PUBLISHED_DRE';
  return `<div class="purchase-cards purchase-cards-sales" data-sales-kpi-cards aria-label="Indicadores de receita por grupo">${kpis.groups.map(g=>{
    const declaredServices=g.key==='CPF' && report?.revenueReconciliation?.publishedServiceRevenue?.recipientGroup==='CPF';
    const canFilter=interactive && g.key!=='UNIDENTIFIED' && !declaredServices;
    const tag=canFilter?'button':'article';
    return `<${tag} class="purchase-group" data-sales-kpi="${esc(g.key)}"${canFilter?` data-status="${esc(g.key)}" aria-pressed="false" title="Consultar documentos deste grupo no arquivo"`:''}>
      <span>${esc(kpiLabel(g.key))}</span><strong>${money(g.totalCents)}</strong>
      <span class="purchase-bar" aria-hidden="true"><span style="width:${Math.min(100,Math.max(0,g.percent??0))}%"></span></span>
      <small>${customerPercent(g.percent)} da receita ${published?'da DRE':'dos documentos'}<br>${esc(kpiPeriod(kpis))}</small>${declaredServices?'<small>Tomadores classificados como pessoas físicas por confirmação para esta empresa.</small>':''}${fileGroupCounts(report,g.key)}</${tag}>`;
  }).join('')}</div>`;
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
  const statement = closing.publishedServiceRevenue;
  const documents = `<p>${esc(period)} · Novo total de todas as saídas menos as devoluções de venda registradas nas entradas.</p>
    <div class="purchase-table purchase-nature-table" tabindex="0" aria-label="Saldo de saídas por grupo"><table>
      <thead><tr><th>Grupo do documento</th><th>Novo total das saídas</th><th>(−) Devoluções de venda</th><th>Saldo após devoluções</th><th>Participação</th></tr></thead>
      <tbody>${rows}</tbody><tfoot>${total}</tfoot>
    </table></div><p class="hint mt">O Novo total inclui os descontos, o frete e os abatimentos de cada linha. A participação de cada grupo usa o saldo após devoluções do período.</p>
    ${!statement && closing.grossRevenueCents === 0 && summary.newTotalCents > 0 ? '<p class="warning info">Nenhum valor foi classificado como venda ou serviço de venda neste arquivo. Confira as naturezas antes de identificar compradores ou usar o saldo como receita.</p>' : ''}
    <details class="revenue-reconciliation-details"><summary>Conferir por competência</summary><div class="purchase-table"><table>
    <thead><tr><th>Mês</th><th>Novo total das saídas</th><th>(−) Devoluções de venda</th><th>Saldo após devoluções</th></tr></thead><tbody>${months}</tbody></table></div></details>`;
  const fileNote = statement?.onlyNature8000 ? 'Todas as linhas importadas como saídas têm natureza 8000 (compras de serviços).' :
    'O arquivo de saídas não traz valores classificados como vendas ou serviços de venda.';
  return `<section class="card purchase-section sales-audience" data-sales-audience="available">
    <h2>Para quem sua empresa vende?</h2>${renderSalesRevenue(closing)}
    ${statement ? `<p class="sales-source-note">${fileNote} O saldo desses documentos é ${money(summary.totalCents)} após devoluções e fica fora da receita de serviços acima.</p>
      <details class="revenue-reconciliation-details"><summary>Conferir documentos do arquivo de saídas</summary>${documents}</details>` : closing.revenueKpis ? `<details class="revenue-reconciliation-details"><summary>Conferir o arquivo completo de saídas · ${money(summary.totalCents)} após devoluções</summary>${documents}</details>` : documents}
    ${csvAction?'<div class="revenue-reconciliation-actions"><button type="button" id="purchase-revenue-csv">Baixar fechamento CSV</button><p id="purchase-revenue-download-status" role="status" aria-live="polite"></p></div>':''}</section>`;
}
