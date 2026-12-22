import {requestTimeoutMs} from './dre-request-timing.js?fiscal=0.77.18-1m';
import {automaticFiscalRequest} from './fiscal-retry.js';
import {addCompanyDreButton} from './company-dre.js';
import {mountNavigation} from './navigation.js';
import {finalizeFinancialDocument,isReadyToFinalize} from './purchase-finalization.js';
import {requiresSimplesReference} from './regime-selection.js';
import {difalDirectionSelection} from './difal-policy.js';
import {renderRevenueReconciliation,renderSalesAudience,renderSalesKpiCards} from './revenue-reconciliation-view.js';
import {assertFiscalReportSize,FISCAL_REPORT_LIMIT_MIB,FISCAL_MAX_ROWS,formatCnpj,REPORTING_LABELS} from './domain.js?fiscal=0.77.18-1m';
import {assertMatchingPurchaseCompetences,assertAnalysisPurchaseCompetences} from './purchase-model.js?fiscal=0.77.18-1m';
import {estimatePayloadBytes,nextFiscalOffset} from './import-payload-size.js?fiscal=0.77.18-1m';
import {BRAZIL_UFS as brazilianUfs, calculateDifal, DIFAL_VERSION, DIFAL_OPT_IN_VERSION, DIFAL_CPF_CNPJ_VERSION, isDifalVersion, isOutgoingDifalCompany, isPendingDifal, normalizeUf, summarizeDifal} from './difal.js';
import {OPERATION_CATALOG_VERSION,isIssExemptRentalNature} from './operation-catalog.js';
import {PURCHASE_SELECTION_VERSION, selectPurchaseLine} from './purchase-selection.js';
import {ANTICIPATION_VERSION, ANTICIPATION_SERVICE_EXCLUSION_VERSION, ANTICIPATION_CPF_CNPJ_VERSION, ANTICIPATION_PREVIOUS_VERSION, isAnticipationVersion, calculateAnticipation, summarizeAnticipation} from './icms-anticipation.js';

const $ = q => document.querySelector(q);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const number = v => Number(v || 0).toLocaleString('pt-BR');
const money = v => (Number(v || 0) / 100).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
const percent = v => Number(v || 0).toLocaleString('pt-BR', {maximumFractionDigits:2}) + '%';
const date = v => v ? new Date(v).toLocaleString('pt-BR', {timeZone:'America/Sao_Paulo'}) : 'Não informada';
const jobLabels = {UPLOADING:'Importação incompleta', PROCESSING:'Consulta em andamento', COMPLETED:'Concluído', CANCELLED:'Cancelado'};
const kinds = {CPF:'CPF', INVALIDO:'Documento inválido', AUSENTE:'Documento ausente', CNO_OU_OUTRO:'CNO ou outro documento'};
const reportType = new URLSearchParams(location.search).get('type') || 'PURCHASES';
const guided = new URLSearchParams(location.search).get('guided') === '1';
const sales = reportType === 'SALES';
const labels = {ALL:'Todos os enquadramentos', ...REPORTING_LABELS, ...(sales ? {CPF:'CPF'} : {})};
const groupLabels = sales ? {OPTANTE:'Arquivo de vendas · Optantes SN',NAO_OPTANTE:'Arquivo de vendas · Não optantes SN',CPF:'Arquivo de vendas · CPFs'} : {OPTANTE:'Compras de empresas do Simples',NAO_OPTANTE:'Compras de empresas fora do Simples'};
function operationCells(row) {
  const rental=sales&&isIssExemptRentalNature(row.rawNatureCode);
  const code=rental ? row.rawNatureCode : row.natureCode;
  const label=rental ? 'Locação sem ISS' : operationLabels[row.natureOperation || row.operation];
  return `<td>${esc(code || 'Não informada')}<small>${esc(row.description || '')}</small></td><td>${esc(label || 'Não informada')}</td>`;
}
const operationLabels = {VENDA:'Vendas',COMPRAS:'Compras',SERVICO:'Vendas de serviços',SERVICO_VENDA:'Vendas de serviços',SERVICO_COMPRA:'Compras de serviços',DEVOLUCAO:'Devoluções',DEVOLUCAO_VENDA:'Devolução de venda',DEVOLUCAO_COMPRA:'Devolução de compra',OUTRAS:'Outras',NAO_CLASSIFICADA:'Não classificada',MISTAS:'Múltiplas'};
const groupingHelp = sales ? 'Vendas separadas em três grupos: optantes pelo Simples, não optantes e CPFs. CNPJs não confirmados, CNO e documentos inválidos ou ausentes entram em Não optantes. CPF tem seu próprio grupo. A composição da simulação segue a operação do catálogo; devoluções de venda vêm do relatório de compras.' : 'Compras consideradas incluem somente a operação COMPRAS da coluna D do catálogo e os serviços 8000, usando os quatro primeiros dígitos da natureza. Devoluções e outras operações ficam fora das compras. Nos dois grupos gerenciais, CPF, CNO, documentos inválidos ou ausentes e resultados não confirmados entram em fora do Simples.';
const reportName = sales ? 'Vendas' : 'Compras', reportLower = reportName.toLowerCase();
const party = sales ? 'comprador' : 'fornecedor', parties = sales ? 'compradores' : 'fornecedores';
const partyHeading = sales ? 'Comprador' : 'Razão social';
const S = {generation:null, generationDetails:null, analysis:null, resume:null, user:null, clients:[], company:'', issuerUf:'', worker:null, file:null, review:null, pending:null, busy:false, job:null, summary:null, historyPage:1, historyTotal:0, status:'ALL', page:1, total:0, view:'suppliers', seq:0, rowsSeq:0, jobsSeq:0, running:false, paused:true, timer:null};
const writable = () => ['admin','operator'].includes(S.user?.role);
const path = suffix => `/api/v4/${sales ? 'sales' : 'purchases'}${suffix || ''}`;

function error(e) { $('#purchase-error').textContent = e.message || String(e); }
function clearError() { $('#purchase-error').textContent = ''; }
function status(text) { if ($('#purchase-progress-text')) $('#purchase-progress-text').textContent = text; }
async function api(url, method = 'GET', data) {
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), requestTimeoutMs(url,method));
  try {
    const r = await fetch(url, {method, credentials:'same-origin', headers:method === 'GET' ? {} : {'Content-Type':'application/json'}, body:data === undefined ? undefined : JSON.stringify(data), signal:controller.signal});
    let d;
    try { d = await r.json(); } catch { throw Object.assign(new Error('O servidor não confirmou a resposta (HTTP '+r.status+').'),{status:r.status,code:r.ok?'RESPONSE_INVALID':undefined}); }
    if (!r.ok) {
      if (r.status === 401) throw new Error('Sua sessão expirou. Entre novamente pelo painel.');
      const failure=new Error(d.message || 'Não foi possível concluir a operação.');
      failure.status=r.status;failure.code=d.error;failure.resource=url;failure.retryable=d.retryable===true;failure.requestId=d.requestId;
      if(r.status>=500&&/^[a-f0-9-]{36}$/i.test(d.requestId||''))failure.message+=' Código da requisição: '+d.requestId+'.';
      throw failure;
    }
    return d;
  } catch (e) {
    if (e.name === 'AbortError') throw Object.assign(new Error('O servidor excedeu o tempo de resposta. Retome o mesmo relatório para continuar do progresso salvo.'),{code:'NETWORK_TIMEOUT',retryable:true});
    throw e;
  } finally { clearTimeout(timeout); }
}

function issuerUfField() {
  return `<div class="purchase-issuer-field"><label for="purchase-issuer-uf">UF do estabelecimento ${sales ? 'emitente' : 'comprador'}</label><select id="purchase-issuer-uf" aria-describedby="purchase-issuer-help" disabled><option value="">Selecione a UF da empresa</option>${brazilianUfs.map(uf => `<option value="${uf}">${uf}</option>`).join('')}</select><p id="purchase-issuer-help" class="hint">Confira a UF da empresa selecionada. A UF do ${sales ? 'destinatário' : 'fornecedor'} vem da coluna J (Estado). ${sales?'A conferência da saída usa a UF do destinatário e a regra configurada para a empresa.':'Sem uma UF válida, compras potencialmente elegíveis ficam pendentes de cálculo.'}</p></div>`;
}
function bindIssuerUf() {
  if (!$('#purchase-issuer-uf')) return;
  $('#purchase-issuer-uf').onchange = () => {
    if (S.busy || S.pending || S.resume) { $('#purchase-issuer-uf').value = S.issuerUf; return; }
    S.issuerUf = normalizeUf($('#purchase-issuer-uf').value);
    if (S.review && !guided) {
      updateReviewEstimates(S.review);
      showReview(S.review);
    }
  };
}
function updateReviewEstimates(review) {
  if (sales) {
    const version = DIFAL_VERSION;
    review.previewRows = review.rows.slice(0,8).map(row => ({...row,difal:isDifalVersion(version)?calculateDifal({...row,issuerUf:S.issuerUf},version):null}));
    if(review.difal?.issuerUf!==S.issuerUf||review.difal?.version!==version) review.difal = isDifalVersion(version) ? summarizeDifal(review.rows, S.issuerUf, version) : null;
  } else {
    const version = S.resume ? S.resume.anticipationVersion : ANTICIPATION_VERSION;
    review.previewRows = review.rows.slice(0,8).map(row => ({...row,anticipation:isAnticipationVersion(version)?calculateAnticipation({...row,issuerUf:S.issuerUf},version):null}));
    if(review.anticipation?.issuerUf!==S.issuerUf||review.anticipation?.version!==version) review.anticipation = isAnticipationVersion(version) ? summarizeAnticipation(review.rows, S.issuerUf, version) : null;
  }
}
function reportDifalPolicy(preview=false) {
  const record=preview?S.resume:S.summary;
  if(record&&Object.hasOwn(record,'difalPolicy'))return record.difalPolicy;
  // A completed summary is authoritative, including the absence of a linked choice.
  if(!preview&&S.summary)return undefined;
  const job=preview?S.resume:S.job;
  if(!S.generation||S.generationDetails?._id!==S.generation)return undefined;
  if(job&&(job.clientId!==S.company||job.generationId!==S.generation))return undefined;
  const company=S.generationDetails.companies.find(company=>company.clientId===S.company);
  if(job){
    const ids=sales?[company?.salesJobId,company?.sales?._id,...(company?.salesJobIds||[])]:[company?.purchaseJobId,company?.purchase?._id,...(company?.purchaseJobIds||[])];
    if(!ids.includes(job._id))return undefined;
  }
  return company?.difalPolicy;
}
function reportTaxSelection(direction,preview=false){
  const policy=reportDifalPolicy(preview),selection=difalDirectionSelection(policy,direction);
  if(direction==='exit'&&selection&&policy?.outgoingChoice!=='INCLUDE')
    return {...selection,enabled:false,regimeIds:[],regimeNames:[],label:''};
  return selection;
}
function selectionSummary(selection){
  const options=selection.direction==='exit'?[['presumed','Lucro Presumido'],['actual','Lucro Real']]:[['pure','Simples puro'],['hybrid','Simples híbrido']];
  return options.map(([id,name])=>`${name}: ${selection.regimeIds.includes(id)?'incluído':'não incluído'}`).join(' · ');
}
const difalReasons = {OUTGOING_DISABLED:'DIFAL de saída desativado na regra desta análise',ELIGIBLE:'Venda interestadual elegível',NOT_SALE:'Operação não é venda de mercadoria',INELIGIBLE_NATURE:'Natureza não elegível',NOT_CPF:'Destinatário não identificado por CPF',NOT_CPF_OR_CNPJ:'Destinatário não identificado por CPF ou CNPJ válido',MISSING_ISSUER_UF:'UF do emitente ausente ou inválida',MISSING_RECIPIENT_UF:'UF do destinatário ausente ou inválida',SAME_UF:'Emitente e destinatário na mesma UF',INVALID_TOTAL:'Valor da venda inválido'};
const anticipationReasons = {CPF_EXCLUDED:'Fornecedor CPF excluído da antecipação na regra desta análise',NOT_CNPJ:'Fornecedor sem CNPJ válido; operação não elegível',ELIGIBLE:'Compra interestadual elegível',NOT_PURCHASE:'Natureza fora das operações de compra',SERVICE_PURCHASE_EXCLUDED:'Serviço de prefixo 8000 excluído da antecipação; valor preservado nas compras',NOT_CPF:'Fornecedor não identificado por CPF',NOT_CPF_OR_CNPJ:'Fornecedor não identificado por CPF ou CNPJ válido',MISSING_ISSUER_UF:'UF do estabelecimento comprador ausente ou inválida',MISSING_RECIPIENT_UF:'UF do fornecedor ausente ou inválida',SAME_UF:'Estabelecimento e fornecedor na mesma UF',INVALID_TOTAL:'Valor da compra inválido'};
function sourceTaxCell(result,origin,direction){
  if(!result)return 'Indisponível';
  if(direction==='exit'&&result.reason==='OUTGOING_DISABLED'&&result.amountCents===0)return `${money(0)}<small>Não possui DIFAL de saída nesta análise.</small>`;
  const pending=direction==='exit'?isPendingDifal(result):['MISSING_ISSUER_UF','MISSING_RECIPIENT_UF'].includes(result.reason),reasons=direction==='exit'?difalReasons:anticipationReasons;
  return `${pending?'Pendente':result.eligible?money(result.amountCents):'Não se aplica'}<small>${esc(reasons[result.reason]||'Cálculo indisponível')}</small>${origin==='DERIVED_FROM_SNAPSHOT'?'<small>Calculado dos dados salvos</small>':''}`;
}
function outgoingCompany(){
  return isOutgoingDifalCompany(S.clients.find(client=>client._id===S.company)?.code);
}
function selectedTaxCell(result,origin,direction,preview){
  if(direction==='exit'&&preview&&outgoingCompany())return '<span data-tax-cell-amount>A conferir após a leitura</span>';
  if(direction==='exit'&&(preview||S.summary?.outgoingDifalEligible!==true||S.summary?.difal?.version!==DIFAL_OPT_IN_VERSION))return result?.reason==='OUTGOING_DISABLED'&&result.amountCents===0
    ? `<span data-tax-cell-amount>${money(0)}</span><small data-tax-cell-scope>Saída desativada, inclusive nas vendas interestaduais para CPF.</small>`
    : '<span data-tax-cell-amount>Indisponível</span><small data-tax-cell-scope>Atualize o relatório para conferir a regra atual de saída.</small>';
  const selection=reportTaxSelection(direction,preview),raw=sourceTaxCell(result,origin,direction);
  if(!selection)return raw+'<small>Estimativa de origem · sem escolha de cenário</small>';
  const pending=result&&(direction==='exit'?isPendingDifal(result):['MISSING_ISSUER_UF','MISSING_RECIPIENT_UF'].includes(result.reason));
  const amount=!selection.enabled?money(0):!result?'Indisponível':pending?'Pendente':result.eligible?money(result.amountCents):'Não se aplica';
  return `<span data-tax-cell-amount>${amount}</span><small data-tax-cell-scope>${selection.enabled?'Selecionado em: '+esc(selection.label):'Não incluído por escolha'}</small><details class="purchase-tax-line-origin"><summary>Estimativa de origem</summary>${raw}</details>`;
}
function difalCell(result,origin,preview=false){return selectedTaxCell(result,origin,'exit',preview);}
function anticipationCell(result,origin,preview=false){return selectedTaxCell(result,origin,'entry',preview);}
function selectedTaxPanel(value,preview,origin,direction){
  const outgoing=direction==='exit',selection=reportTaxSelection(direction,preview),valid=outgoing?isDifalVersion(value?.version):isAnticipationVersion(value?.version);
  if(outgoing&&preview&&outgoingCompany())
    return '<section class="card purchase-difal" data-tax-direction="exit"><h2>DIFAL de saída</h2><p>O relatório concluído apresenta a estimativa das vendas de mercadorias para CPF de outra UF. A inclusão na DRE segue a escolha de cada regime.</p></section>';
  if(outgoing&&(S.summary?.outgoingDifalEligible!==true||value?.version!==DIFAL_OPT_IN_VERSION)){
    const confirmed=valid&&value?.version===DIFAL_VERSION&&['amountCents','baseCents','eligibleLines','pendingLines'].every(key=>value[key]===0);
    return `<section class="card purchase-difal is-excluded" data-tax-selection="disabled" data-tax-direction="exit" data-tax-reason="${confirmed?'OUTGOING_DISABLED':'UNAVAILABLE'}" aria-label="DIFAL sobre vendas" aria-live="polite"><div><h2>DIFAL de saída</h2><strong class="purchase-money" data-difal-amount>${confirmed?money(0):'Indisponível'}</strong></div><div>${confirmed?'<p data-difal-empty role="status">Não possui DIFAL de saída. Cálculo de saída desativado nesta análise, inclusive nas vendas interestaduais para CPF.</p><p>As vendas permanecem integralmente na receita. A antecipação de compras segue sua configuração independente.</p>':'<p>Indisponível neste histórico. Não foi possível conferir o resumo pela regra atual de saída. Atualize a leitura do relatório.</p>'}</div></section>`;
  }
  const title=outgoing?'DIFAL sobre vendas · 10%':'DIFAL de entrada — Antecipação de ICMS',directionName=outgoing?'saída':'entrada',amountKey=outgoing?'difal':'anticipation';
  const documents=outgoing?(value?.version===DIFAL_CPF_CNPJ_VERSION?'CPF ou CNPJ':'CPF'):(value?.version===ANTICIPATION_VERSION?'CNPJ válido (CPF excluído)':[ANTICIPATION_SERVICE_EXCLUSION_VERSION,ANTICIPATION_CPF_CNPJ_VERSION].includes(value?.version)?'CPF ou CNPJ':value?.version===ANTICIPATION_PREVIOUS_VERSION?'CPF':null);
  const sourceText=origin==='DERIVED_FROM_SNAPSHOT'?'Calculado a partir dos dados já salvos neste relatório.':'Estimativa registrada na importação deste relatório.';
  const unavailable=preview?'Cálculo indisponível nesta retomada. Conclua a importação para verificar o cálculo com os dados salvos.':outgoing?'Indisponível neste histórico: faltam dados salvos para calcular o DIFAL. Importe o relatório com documento, natureza, UF do emitente e UF do destinatário (coluna J).':'Indisponível neste histórico: faltam dados salvos para calcular a antecipação. Para calcular 7,32%, importe o relatório com CNPJ, natureza e UF do fornecedor (coluna J), além da UF do estabelecimento comprador.';
  const pending=valid&&value.pendingLines>0,sourceAmount=valid?(pending&&!value.eligibleLines?'Pendente':money(value.amountCents)):'Indisponível';
  const noSales=outgoing&&valid&&!pending&&value.baseCents===0;
  const noSalesNote=noSales?'<p data-difal-empty role="status">Não possui vendas elegíveis para CPF de outro estado. DIFAL de vendas: R$ 0,00.</p>':'';
  const anticipationNatures=[ANTICIPATION_VERSION,ANTICIPATION_SERVICE_EXCLUSION_VERSION].includes(value?.version)?'com naturezas classificadas como COMPRAS. Serviços de prefixo 8000, inclusive com sufixos, ficam fora da antecipação e permanecem nas compras consideradas.':'com naturezas de compras ou serviços 8000, conforme a regra histórica salva.';
  const sourceExplanation=outgoing?`Calculado sobre vendas interestaduais a destinatários identificados por ${documents}. 10% é uma alíquota média estimada; não representa necessariamente a alíquota legal da operação. Serviços não entram na base elegível.`:`${documents?'Calculada sobre compras interestaduais de fornecedores identificados por '+documents+', '+anticipationNatures:'Estimativa preservada com a regra deste histórico.'} Alíquota média estimada de 7,32%.`;
  const sourceDetails=valid?`${noSalesNote}<p>${outgoing?'Vendas':'Compras'} com ${documents||'regra histórica'}. ${number(value.eligibleLines)} linha(s) elegível(is).${pending?` ${number(value.pendingLines)} linha(s) pendente(s) por UF ausente ou inválida.${value.eligibleLines?' Valor parcial das linhas calculadas.':''}`:''}</p><p>Base elegível: <strong>${money(value.baseCents)}</strong> · UF ${outgoing?'do emitente':'do estabelecimento'}: <strong>${esc(value.issuerUf||'não informada')}</strong></p><p>${sourceExplanation} Base: Q − Y + AA − AB. Os totais importados permanecem preservados.</p><p class="hint">${preview?`A prévia recalcula ao mudar a UF ${outgoing?'do emitente':'do estabelecimento'}. Para corrigir documento, natureza ou UF ${outgoing?'do destinatário':'do fornecedor'}, selecione o arquivo atualizado.`:sourceText}</p>`:`<p>${unavailable}</p>`;
  if(!selection)return `<section class="card purchase-difal${outgoing?'':' purchase-anticipation'}" data-tax-selection="unconfigured" aria-label="DIFAL ${outgoing?'sobre vendas':'de entrada'}" aria-live="polite"><div><h2>${title}</h2><p>Estimativa de origem · sem escolha de cenário registrada</p>${valid?`<strong class="purchase-money" data-${amountKey}-amount>${sourceAmount}</strong>`:''}</div><div>${sourceDetails}<p class="hint">Este valor é uma estimativa do relatório. A inclusão na DRE depende da escolha de entrada e saída em cada cenário do Simples e dos bloqueios de cada competência.</p></div></section>`;
  const active=selection.enabled;
  return `<section class="card purchase-difal${outgoing?'':' purchase-anticipation'}${active?'':' is-excluded'}" data-tax-selection="${active?'enabled':'disabled'}" data-tax-direction="${direction}" aria-label="DIFAL ${outgoing?'sobre vendas':'de entrada'}" aria-live="polite"><div><h2>${active?title:`DIFAL de ${directionName} não incluído`}</h2><p>${active?'Valor selecionado · estimativa antes dos bloqueios do cenário':'Excluído por escolha desta empresa'}</p><strong class="purchase-money" data-${amountKey}-amount>${active?sourceAmount:money(0)}</strong><p data-tax-selection-summary>${esc(selectionSummary(selection))}</p>${active?noSalesNote:''}</div><div><p>${active?`DIFAL de ${directionName} selecionado em ${esc(selection.label)}. A DRE aplica a opção do regime e a situação confirmada do ICMS, sem bloquear a entrada pelo valor da RBT12.`:`O DIFAL de ${directionName} foi desmarcado nos cenários desta empresa e não será deduzido nessa direção. A escolha ${outgoing?'de entrada':'de saída'} continua independente.`}</p><details class="purchase-tax-origin" data-tax-origin><summary>Conferir estimativa de origem</summary><p>Referência do arquivo para auditoria; não altera a seleção dos cenários.</p>${valid?`<strong class="purchase-money" data-${amountKey}-raw-amount>${sourceAmount}</strong>`:''}${sourceDetails}</details></div></section>`;
}
function difalPanel(value,preview=false,origin){return sales?selectedTaxPanel(value,preview,origin,'exit'):'';}
function anticipationPanel(value,preview=false,origin){return sales?'':selectedTaxPanel(value,preview,origin,'entry');}

const analysisReturnUrl=()=>'/analyses.html?'+new URLSearchParams({id:S.analysis.id,sector:'fiscal'});
function urlParams(extra = {}) { return new URLSearchParams({...(sales ? {type:'SALES'} : {}), ...(S.generation ? {generation:S.generation} : {}), client:S.company, ...(guided ? {guided:'1'} : {}), ...(S.analysis?{analysis:S.analysis.id}:{}), ...extra}); }
function guidedShell() {
  document.body.classList.add('purchases-guided');
  $('#purchase-app').innerHTML = `<div class="generation-back"><a href="${S.analysis?analysisReturnUrl():'/generations.html?id='+encodeURIComponent(S.generation)}">${S.analysis?'← Voltar ao Fiscal da análise':'← Voltar à geração'}</a><span>Progresso salvo automaticamente</span></div><div id="purchase-flow"></div>
    <div hidden><select id="purchase-company"><option value=""></option>${S.clients.map(c => `<option value="${esc(c._id)}">${esc(c.name)}</option>`).join('')}</select><div id="purchase-history-list"></div><button id="purchase-history-prev"></button><span id="purchase-history-page"></span><button id="purchase-history-next"></button></div>
    ${writable() ? `<section id="purchase-import" class="card purchase-guided-import" aria-labelledby="purchase-import-title"><span class="purchase-guided-icon" aria-hidden="true">${sales ? '↗' : '↙'}</span><div class="eyebrow">RELATÓRIO DE ${reportName.toUpperCase()}</div><h2 id="purchase-import-title">Adicione o arquivo de ${reportLower}</h2><p id="purchase-guided-company"></p>${issuerUfField()}<label class="purchase-dropzone" id="purchase-dropzone"><input type="file" id="purchase-file" accept=".csv,.xlsx,.xls" disabled><span class="purchase-upload-icon" aria-hidden="true">↑</span><strong id="purchase-file-label">Clique para selecionar ou arraste o arquivo aqui</strong><span>CSV, XLSX ou XLS · até ${FISCAL_REPORT_LIMIT_MIB} MiB e ${number(FISCAL_MAX_ROWS)} linhas</span></label><p class="hint">A leitura e a consulta começam automaticamente. Relatórios grandes podem levar mais tempo para leitura e processamento.</p><select id="purchase-encoding" hidden><option value="auto">Automática</option></select><div id="purchase-file-preview"></div><div id="purchase-review"></div><p id="purchase-progress-text" class="purchase-status" role="status" aria-live="polite"></p></section>` : '<p class="warning info">Seu acesso permite consultar os relatórios existentes.</p>'}
    <div id="purchase-report-view"></div><div id="purchase-next-step" aria-live="polite"></div>`;
  if (!writable()) return;
  bindIssuerUf();
  $('#purchase-file').onchange = () => openFile().catch(error);
  const dropzone = $('#purchase-dropzone');
  for (const name of ['dragenter','dragover']) dropzone.addEventListener(name, e => { e.preventDefault(); if (!S.busy && !S.pending) dropzone.classList.add('dragging'); });
  for (const name of ['dragleave','drop']) dropzone.addEventListener(name, e => { e.preventDefault(); dropzone.classList.remove('dragging'); });
  dropzone.addEventListener('drop', e => {
    if (S.busy || S.pending || !S.company) return;
    if (e.dataTransfer.files.length !== 1) { error(new Error('Adicione um relatório por vez.')); return; }
    $('#purchase-file').files = e.dataTransfer.files; openFile().catch(error);
  });
}
function shell() {
  if (guided) { guidedShell(); return; }
  $('#purchase-app').innerHTML = `
    ${S.generation ? `<div class="generation-back"><a href="${S.analysis?analysisReturnUrl():'/generations.html?id='+encodeURIComponent(S.generation)}">${S.analysis?'← Voltar ao Fiscal da análise':'← Voltar à geração e às outras empresas'}</a><span class="badge">Progresso salvo no Histórico</span></div>` : '<div class="generation-back"><a href="/generations.html?view=history">← Histórico de gerações</a><a href="/generations.html?multiple=1">Iniciar geração com várias empresas →</a></div>'}
    <div id="purchase-flow"></div><div class="purchase-types" role="group" aria-label="Tipo de relatório"><button type="button" data-report-type="PURCHASES" aria-pressed="${!sales}">Compras <span aria-hidden="true">↙</span></button><button type="button" data-report-type="SALES" aria-pressed="${sales}">Vendas <span aria-hidden="true">↗</span></button></div>
    <section id="purchase-company-card" class="card stack"><h2 class="purchase-step"><span>1</span> Selecione a empresa</h2><label>Empresa responsável (Código / ID)<select id="purchase-company"><option value="">Escolha uma empresa cadastrada</option>${S.clients.map(c => `<option value="${esc(c._id)}">${esc(c.code || 'Sem código')} · ${esc(c.name)}${c.active ? '' : ' (inativa)'}</option>`).join('')}</select></label><p class="hint">O relatório ficará vinculado somente à empresa escolhida. Seus cadastros atuais continuam disponíveis.</p>${S.clients.length ? '' : '<p>Nenhuma empresa cadastrada. <a href="/#clients">Cadastre ou importe suas empresas no painel</a> para continuar.</p>'}</section>
    ${writable() ? `<section id="purchase-import" class="card stack purchase-section"><h2 class="purchase-step"><span>2</span> Importe o relatório de ${reportLower}</h2>${issuerUfField()}<div class="purchase-grid"><label>Arquivo de ${reportLower} (.csv, .xlsx ou .xls)<input type="file" id="purchase-file" accept=".csv,.xlsx,.xls" disabled></label><label>Codificação do CSV<select id="purchase-encoding" disabled><option value="auto">Detectar automaticamente</option><option value="windows-1252">Windows-1252 (Excel em português)</option><option value="utf-8">UTF-8</option></select></label></div><p class="hint">Até ${FISCAL_REPORT_LIMIT_MIB} MiB e ${number(FISCAL_MAX_ROWS)} linhas. Relatórios grandes podem levar mais tempo para leitura e processamento. O arquivo original fica no navegador; somente os campos abaixo são importados.</p><div class="purchase-map"><div><strong>A</strong>CNPJ do ${party}<small>CPF e demais documentos incluídos</small></div><div><strong>I</strong>${partyHeading}<small>Nome informado no relatório</small></div>${sales?'<div><strong>D</strong>Espécie do documento<small>NFC-e é considerada venda interna no ICMS</small></div>':''}<div><strong>J</strong>UF do ${sales ? 'destinatário' : 'fornecedor'}<small>Estado usado no cálculo interestadual</small></div><div><strong>L</strong>Natureza / CFOP<small>Primeiros 4 dígitos; operação conforme coluna D do catálogo</small></div><div><strong>O</strong>Descrição<small>Preservada para conferência</small></div><div><strong>P</strong>Quantidade<small>${sales ? 'Opcional no relatório de vendas' : 'Preservada por linha'}</small></div><div><strong>Q</strong>Valor Total<small>Valor bruto em reais</small></div><div><strong>Y</strong>Desconto<small>Subtrair do valor</small></div><div><strong>Z</strong>Despesa acessória<small>Somente informativa</small></div><div><strong>AA</strong>Frete<small>Somar ao valor</small></div><div><strong>AB</strong>Abatimento não tributado<small>Subtrair do valor</small></div></div><p class="hint">Novo total = Q − Y + AA − AB. A despesa acessória (Z) fica registrada para conferência e não entra nesta conta. A quantidade (P) não multiplica o valor. Documentos repetidos somam os valores e contam uma vez entre ${parties}.</p><div id="purchase-file-preview"></div><div id="purchase-review"></div><p id="purchase-progress-text" class="purchase-status" role="status" aria-live="polite"></p></section>` : '<div class="warning info purchase-readonly">Seu acesso permite consultar e baixar os relatórios existentes.</div>'}
    <div id="purchase-report-view"></div><div id="purchase-next-step" aria-live="polite"></div><section class="card purchase-history" ${S.generation ? 'hidden' : ''}><div class="card-header"><h2>Histórico de ${reportLower} da empresa</h2><p>Abra um relatório concluído ou retome uma consulta em andamento.</p></div><div id="purchase-history-list" class="purchase-empty"><p>Selecione uma empresa para ver o histórico.</p></div><div class="pagination"><button id="purchase-history-prev" disabled>Anterior</button><span id="purchase-history-page"></span><button id="purchase-history-next" disabled>Próxima</button></div></section>`;
  document.querySelectorAll('[data-report-type]').forEach(button => button.onclick = () => switchReportType(button.dataset.reportType).catch(error));
  $('#purchase-company').onchange = companyChanged;
  $('#purchase-history-prev').onclick = () => loadHistory(S.historyPage - 1).catch(error);
  $('#purchase-history-next').onclick = () => loadHistory(S.historyPage + 1).catch(error);
  if (writable()) {
    bindIssuerUf();
    $('#purchase-file').onchange = () => openFile().catch(error);
    $('#purchase-encoding').onchange = () => { if (S.file) openFile().catch(error); };
  }
}

function renderFlow() {
  const container = $('#purchase-flow');
  if (!container || !S.generation) return;
  const company = S.generationDetails?.companies.find(c => c.clientId === S.company);
  const purchaseDone = company?.purchase?.status === 'COMPLETED' || (!sales && S.job?.status === 'COMPLETED');
  const salesDone = company?.sales?.status === 'COMPLETED' || (sales && S.job?.status === 'COMPLETED');
  const required = S.generationDetails?.requiredReports || ['PURCHASES','SALES'];
  const steps = S.analysis ? [{label:'Empresa',done:!!S.company},{label:'Entradas',done:purchaseDone,current:!sales},{label:'Saídas',done:salesDone,current:sales},{label:'Concluir Fiscal',done:false,current:purchaseDone&&salesDone}] : guided ? [{label:'Empresa',done:!!S.company},...(required.includes('PURCHASES') ? [{label:'Compras',done:purchaseDone,current:!sales}] : []),...(required.includes('SALES') ? [{label:'Vendas',done:salesDone,current:sales}] : []),...(required.length === 2 ? [{label:'Extrato e simulador',done:false,current:purchaseDone && salesDone}] : [])] : [{label:'Empresa selecionada',done:!!S.company},{label:'Ler compras',done:purchaseDone,current:!sales},{label:'Ler vendas',done:salesDone,current:sales},{label:'Conferir e simular',done:false,current:purchaseDone && salesDone}];
  container.innerHTML = `<div class="generation-steps" aria-label="Etapas da simulação">${steps.map((step,i) => `<div class="${step.done ? 'complete' : step.current ? 'current' : ''}"${step.current && !step.done ? ' aria-current="step"' : ''}><span>${step.done ? '✓' : i + 1}</span>${step.label}</div>`).join('')}</div>`;
}
async function renderNextStep(seq) {
  if (!S.generation || S.job?.status !== 'COMPLETED') return;
  const companyId = S.company;
  $('#purchase-next-step').innerHTML = '<section class="card purchase-section"><p>Conferindo compras e vendas para liberar o simulador…</p></section>';
  try {
    const generation = await api('/api/v4/generations/' + encodeURIComponent(S.generation));
    if (seq !== S.seq || companyId !== S.company) return;
    const company = generation.companies.find(c => c.clientId === companyId);
    if (!company) throw new Error('A empresa não pertence mais a esta geração. Abra o Histórico para conferir.');
    S.generationDetails = generation; renderFlow();
    if (guided) { renderGuidedNext(generation, company); return; }
    const ready = company.purchase?.status === 'COMPLETED' && company.sales?.status === 'COMPLETED';
    if(S.analysis&&ready){renderGuidedNext(generation,company);return;}
    const nextType = company.purchase?.status === 'COMPLETED' ? 'SALES' : 'PURCHASES';
    const nextJob = nextType === 'SALES' ? company.sales : company.purchase;
    const nextJobId = nextType === 'SALES' ? company.salesJobId : company.purchaseJobId;
    const nextName = nextType === 'SALES' ? 'vendas' : 'compras';
    const params = new URLSearchParams({generation:S.generation,client:companyId,...(nextType === 'SALES' ? {type:'SALES'} : {}),...(nextJobId ? {job:nextJobId} : {}),...(S.analysis?{analysis:S.analysis.id}:{})});
    $('#purchase-next-step').innerHTML = `<section class="card generation-simulator purchase-section ${ready ? 'ready' : ''}"><div><div class="eyebrow">${ready ? 'OS DOIS RELATÓRIOS ESTÃO PRONTOS' : 'PRÓXIMO PASSO'}</div><h2>${ready ? 'Agora, simule com os valores desta empresa.' : `Continue com o relatório de ${nextName}.`}</h2><p>${ready ? 'Vendas de mercadorias, serviços identificados e compras serão preenchidos separadamente no simulador. Confira o período, os serviços e complete as despesas.' : `O relatório de ${reportLower} foi concluído. ${nextJob?.status === 'PROCESSING' ? 'Retome a consulta' : 'Selecione e confira o arquivo'} de ${nextName} da mesma empresa para liberar a simulação.`}</p><a href="/generations.html?id=${encodeURIComponent(S.generation)}">Conferir todos os relatórios da geração</a></div>${ready ? `<a class="primary report-links" href="/simulator.html?${new URLSearchParams({generation:S.generation,client:companyId})}">Ir para o simulador <span aria-hidden="true">→</span></a>` : writable() ? `<a class="primary report-links" href="/purchases.html?${params}">Continuar: ${nextJob?.status === 'PROCESSING' ? 'consultar' : nextJob?.status === 'UPLOADING' ? 'retomar' : 'importar'} ${nextName} <span aria-hidden="true">→</span></a>` : '<p class="hint">Aguardando a conclusão do outro relatório.</p>'}</section>`;
    if(ready&&writable())addCompanyDreButton($('#purchase-next-step section'),companyId,{generationId:S.generation,difalPolicy:company.difalPolicy});
  } catch (e) {
    if (seq !== S.seq || companyId !== S.company) return;
    $('#purchase-next-step').innerHTML = `<section class="card purchase-section"><p>${esc(e.message)}</p><a class="report-links" href="/generations.html?id=${encodeURIComponent(S.generation)}">Conferir situação na geração</a></section>`;
  }
}

function renderGuidedNext(generation, company) {
  const required = generation.requiredReports || ['PURCHASES','SALES'];
  const slot = (item, type) => type === 'SALES' ? {job:item.sales, id:item.salesJobId} : {job:item.purchase, id:item.purchaseJobId};
  const unfinished = required.find(type => slot(company, type).job?.status !== 'COMPLETED');
  let href, label, title, description;
  if (unfinished) {
    const next = slot(company, unfinished), name = unfinished === 'SALES' ? 'vendas' : 'compras';
    href = '/purchases.html?' + new URLSearchParams({generation:S.generation,client:S.company,type:unfinished,guided:'1',...(next.id ? {job:next.id} : {}),...(S.analysis?{analysis:S.analysis.id}:{})});
    label = `Continuar: ${name}`; title = `${reportName} concluídas.`;
    description = `Agora, adicione o relatório de ${name} desta empresa.`;
  } else if (company.purchase?.status === 'COMPLETED' && company.sales?.status === 'COMPLETED') {
    if(S.analysis){
      href=analysisReturnUrl();label='Voltar para o Fiscal';title='Entradas e saídas prontas.';
      description=requiresSimplesReference(S.analysis.config.regimeSelection)?'Volte à análise para conferir o extrato e concluir o setor Fiscal. O trabalho Contábil continua salvo na mesma empresa.':'Volte à análise para conferir os documentos e concluir o setor Fiscal. O trabalho Contábil continua salvo na mesma empresa.';
    }else{
      href = '/simulator.html?' + new URLSearchParams({generation:S.generation,client:S.company,guided:'1',step:'extrato'});
      label = 'Continuar para o extrato'; title = 'Compras e vendas prontas.';
      description = 'No próximo passo, adicione o extrato do Simples Nacional para preencher a RBT12.';
    }
  } else {
    const nextCompany = generation.companies.find(item => item.clientId !== S.company && required.some(type => slot(item,type).job?.status !== 'COMPLETED'));
    if (nextCompany) {
      const type = required.find(type => slot(nextCompany,type).job?.status !== 'COMPLETED'), next = slot(nextCompany,type);
      href = '/purchases.html?' + new URLSearchParams({generation:S.generation,client:nextCompany.clientId,type,guided:'1',...(next.id ? {job:next.id} : {})});
      label = 'Continuar para a próxima empresa'; title = 'Relatórios desta empresa prontos.'; description = `${nextCompany.code || 'Sem código'} · ${nextCompany.name}`;
    } else {
      href = '/generations.html?id=' + encodeURIComponent(S.generation); label = 'Concluir e ver geração'; title = 'Relatórios concluídos.';
      description = 'Os relatórios selecionados estão salvos. O simulador fica disponível quando a empresa tiver compras e vendas.';
    }
  }
  if (S.summary && unconfirmedCount(S.summary) > 0) {
    title = 'Consulta salva com pendências.';
    description = 'Confira os CNPJs sem confirmação antes de usar os grupos no relatório ou na simulação. ' + description;
  }
  $('#purchase-next-step').innerHTML = `<section class="card purchase-guided-next"><div><h2>${esc(title)}</h2><p>${esc(description)}</p></div><a data-guided-continue class="primary report-links" href="${esc(href)}">${esc(label)} <span aria-hidden="true">→</span></a></section>`;
  if(writable()&&company.purchase?.status==='COMPLETED'&&company.sales?.status==='COMPLETED'){
    addCompanyDreButton($('#purchase-next-step section'),company.clientId,{analysisId:S.analysis?.id,generationId:generation._id,difalPolicy:company.difalPolicy});
  }
}

async function switchReportType(type) {
  if (type === reportType || S.busy || S.pending) return;
  const params = new URLSearchParams({...(type === 'SALES' ? {type} : {}), ...(S.company ? {client:S.company} : {})});
  if(S.analysis)params.set('analysis',S.analysis.id);
  if (S.generation) {
    const generation = await api('/api/v4/generations/' + encodeURIComponent(S.generation));
    const company = generation.companies.find(c => c.clientId === S.company);
    const jobId = type === 'SALES' ? company?.salesJobId : company?.purchaseJobId;
    params.set('generation', S.generation); if (jobId) params.set('job', jobId);
  }
  location.href = '/purchases.html?' + params;
}

function stopProcessing() { S.paused = true; clearTimeout(S.timer); }
function resetPreview() {
  S.worker?.terminate(); S.worker = null; S.review = null; S.file = null;
  if ($('#purchase-file')) $('#purchase-file').value = '';
  if ($('#purchase-file-preview')) $('#purchase-file-preview').innerHTML = '';
  if ($('#purchase-review')) $('#purchase-review').innerHTML = '';
  status('');
}
function setBusy(busy) {
  S.busy = busy;
  $('#purchase-company').disabled = !!S.generation || busy || !!S.pending;
  for (const selector of ['#purchase-file','#purchase-encoding','#purchase-sheet','#purchase-header','#purchase-validate']) {
    if ($(selector)) $(selector).disabled = busy || !!S.pending || !S.company;
  }
  if ($('#purchase-issuer-uf')) $('#purchase-issuer-uf').disabled = busy || !!S.pending || !!S.resume || !S.company;
  document.querySelectorAll('[data-open-purchase], [data-report-type], #purchase-finalize, #purchase-cancel').forEach(b => b.disabled = busy || !!S.pending);
}
async function companyChanged() {
  if (S.busy || S.pending) { $('#purchase-company').value = S.company; return; }
  stopProcessing(); S.seq++; S.rowsSeq++; S.company = $('#purchase-company').value; S.job = null; S.summary = null; S.resume = null;
  S.issuerUf = normalizeUf(S.clients.find(item => item._id === S.company)?.uf);
  if ($('#purchase-issuer-uf')) $('#purchase-issuer-uf').value = S.issuerUf;
  clearError(); resetPreview(); $('#purchase-report-view').innerHTML = ''; $('#purchase-next-step').innerHTML = ''; renderFlow(); setBusy(false);
  if ($('#purchase-import')) $('#purchase-import').hidden = false;
  if (guided && $('#purchase-guided-company')) {
    const company = S.clients.find(item => item._id === S.company);
    $('#purchase-guided-company').textContent = company ? `${company.code || 'Sem código'} · ${company.name}` : '';
  }
  if (!S.company) {
    S.jobsSeq++; $('#purchase-history-list').innerHTML = '<div class="purchase-empty"><p>Selecione uma empresa para ver o histórico.</p></div>';
    $('#purchase-history-prev').disabled = true; $('#purchase-history-next').disabled = true; $('#purchase-history-page').textContent = ''; return;
  }
  history.replaceState(null, '', '/purchases.html?' + urlParams());
  await loadHistory(1).catch(error);
}
async function loadHistory(page = 1) {
  if (!S.company || S.generation) return;
  const seq = ++S.jobsSeq, company = S.company;
  $('#purchase-history-list').innerHTML = '<p>Carregando relatórios…</p>';
  const d = await api(path('?' + new URLSearchParams({clientId:company, page})));
  if (seq !== S.jobsSeq || company !== S.company) return;
  S.historyPage = page; S.historyTotal = d.total;
  $('#purchase-history-list').innerHTML = d.items.length ? `<div class="purchase-table"><table><thead><tr><th>Relatório</th><th>Importado em</th><th>Situação</th><th>Linhas</th><th></th></tr></thead><tbody>${d.items.map(j => `<tr><td>${esc(j.fileName)}<small>${esc(j.clientCode || 'Sem código')} · ${esc(j.clientName)}</small></td><td>${date(j.createdAt)}</td><td>${esc(jobLabels[j.status] || j.status)}</td><td>${number(j.summary?.lines ?? j.uploaded)} / ${number(j.expectedRows)}</td><td><button data-open-purchase="${esc(j._id)}" ${S.busy || S.pending ? 'disabled' : ''}>${j.status === 'COMPLETED' ? 'Ver relatório' : 'Abrir'}</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="purchase-empty"><h3>A primeira análise começa aqui</h3><p>Importe o relatório de ${reportLower} desta empresa para ver os ${parties} e seus valores por enquadramento.</p></div>`;
  const size = d.pageSize || 30;
  $('#purchase-history-page').textContent = `${page} / ${Math.max(1, Math.ceil(d.total / size))}`;
  $('#purchase-history-prev').disabled = page <= 1; $('#purchase-history-next').disabled = page * size >= d.total;
  document.querySelectorAll('[data-open-purchase]').forEach(b => b.onclick = () => openJob(b.dataset.openPurchase).catch(error));
}

async function openFile() {
  if (!S.company || S.pending || S.busy || !writable()) return;
  const file = $('#purchase-file').files[0];
  if (!file) return;
  if (guided) $('#purchase-file').value = ''; // Allow selecting the same file again after a recoverable read error.
  clearError(); S.worker?.terminate(); S.review = null; S.file = file;
  $('#purchase-file-preview').innerHTML = '<p>Lendo o relatório no navegador… Relatórios grandes podem levar mais tempo para leitura e processamento.</p>'; $('#purchase-review').innerHTML = ''; status('');
  assertFiscalReportSize(file.size);
  if (guided) { setBusy(true); $('#purchase-file-label').textContent = file.name; }
  S.worker = new Worker('/purchase-import-worker.js?fiscal=0.77.18-1m');
  const worker = S.worker;
  let received = [];
  function failBatch() {
    worker.terminate();
    S.worker = null;
    setBusy(false);
    $('#purchase-file-preview').innerHTML = '';
    error(new Error('Leitura incompleta. Selecione o arquivo novamente.'));
  }
  worker.onerror = () => { if (S.worker === worker) { setBusy(false); error(new Error('O leitor da planilha não iniciou. Recarregue a página e tente novamente.')); } };
  worker.onmessage = ({data:d}) => {
    if (S.worker !== worker) return;
    if (d.type === 'progress') { status(number(d.count)+' linhas conferidas…'); return; }
    if (d.type === 'error') { setBusy(false); received = []; if (guided) $('#purchase-file-preview').innerHTML = ''; error(new Error(d.message)); status('Não foi possível validar o relatório. Corrija o arquivo e tente novamente.'); return; }
    if (d.type === 'sheets') {
      $('#purchase-file-preview').innerHTML = `<div class="purchase-grid"><label>Aba do arquivo<select id="purchase-sheet">${d.sheets.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label><label>Linha do cabeçalho<select id="purchase-header"></select></label></div><p id="purchase-file-info" class="hint mt"></p><div id="purchase-source-preview" class="purchase-preview"></div><button id="purchase-validate" class="mt">Conferir colunas e valores</button>`;
      $('#purchase-sheet').onchange = () => { S.review = null; $('#purchase-review').innerHTML = ''; worker.postMessage({action:'sheet', name:$('#purchase-sheet').value}); };
      $('#purchase-header').onchange = () => { S.review = null; $('#purchase-review').innerHTML = ''; };
      $('#purchase-validate').onclick = () => {
        clearError(); received = []; S.review = null; $('#purchase-review').innerHTML = ''; setBusy(true);
        status('Conferindo documentos, quantidades e valores…'); worker.postMessage({action:'validate', reportType, issuerUf:S.issuerUf, difalVersion:S.resume ? S.resume.difalVersion || null : DIFAL_VERSION,operationVersion:S.resume ? S.resume.operationVersion || null : OPERATION_CATALOG_VERSION,anticipationVersion:S.resume ? S.resume.anticipationVersion || null : ANTICIPATION_VERSION, companyCode:S.clients.find(c => c._id === S.company)?.code, header:Number($('#purchase-header').value), calculationVersion:S.resume?.calculationVersion || (S.resume ? 'Q_V1' : 'NET_V2')}); };
      worker.postMessage({action:'sheet', name:d.sheets[0]});
    }
    if (d.type === 'preview') {
      $('#purchase-header').innerHTML = d.rows.map((r,i) => `<option value="${i}">Linha ${i + 1} · ${esc(String(r[0] || 'Sem título').slice(0,65))}</option>`).join('');
      $('#purchase-file-info').textContent = `${file.name} · ${number(d.total)} linhas lidas${d.encoding ? ' · ' + d.encoding.toUpperCase() : ''}. Confira o cabeçalho e os campos abaixo.`;
      $('#purchase-source-preview').innerHTML = `<table><thead><tr><th>Linha</th><th>A · Documento</th><th>H · Data Escrituração/Serviço</th><th>I · ${partyHeading}</th><th>J · Estado do ${sales ? 'destinatário' : 'fornecedor'}</th><th>L · Natureza</th><th>P · Quantidade</th><th>Q · Valor Total</th><th>Y · Desconto</th><th>Z · Despesa</th><th>AA · Frete</th><th>AB · Abatimento</th></tr></thead><tbody>${d.rows.slice(0,7).map((r,i) => `<tr><td>${i + 1}</td><td>${esc(r[0])}</td><td>${esc(r[7])}</td><td>${esc(r[8])}</td><td>${esc(r[9])}</td><td>${esc(r[11])}</td><td>${esc(r[15])}</td><td>${esc(r[16])}</td><td>${esc(r[24])}</td><td>${esc(r[25])}</td><td>${esc(r[26])}</td><td>${esc(r[27])}</td></tr>`).join('')}</tbody></table>`;
      const code = file.name.match(/^(\d+)[\s_-]/)?.[1]?.replace(/^0+(?=\d)/, ''), company = S.clients.find(c => c._id === S.company);
      if (code && company?.code !== code) status(`Atenção: o arquivo começa com o código ${code}, mas a empresa selecionada tem código ${company?.code || 'não informado'}. Confira a responsável antes de importar.`);
    }
    if (d.type === 'rowBatch') {
      if (!Array.isArray(d.batch) || d.offset !== received.length ||
          received.length + d.batch.length > FISCAL_MAX_ROWS) return failBatch();
      for (const row of d.batch) received.push(row);
      return;
    }
    if (d.type === 'validated') {
      if (d.rowCount !== received.length) return failBatch();
      d.rows = received;
      received = [];
      if (guided) {
        worker.terminate();
        S.worker = null;
      } else {
        setBusy(false);
        updateReviewEstimates(d);
      }
      showReview(d);
    }
  };
  let buffer;
  try { buffer = await file.arrayBuffer(); } catch { if (guided) setBusy(false); throw new Error('Não foi possível abrir o arquivo. Selecione-o novamente.'); }
  if (S.worker !== worker) return;
  worker.postMessage({action:'open', name:file.name, encoding:$('#purchase-encoding').value, buffer,...(guided ? {automatic:true,reportType,issuerUf:S.issuerUf,difalVersion:S.resume ? S.resume.difalVersion || null : DIFAL_VERSION,operationVersion:S.resume ? S.resume.operationVersion || null : OPERATION_CATALOG_VERSION,anticipationVersion:S.resume ? S.resume.anticipationVersion || null : ANTICIPATION_VERSION,companyCode:S.clients.find(c => c._id === S.company)?.code,calculationVersion:S.resume?.calculationVersion || (S.resume ? 'Q_V1' : 'NET_V2')} : {})}, [buffer]);
}
function showReview(review) {
  if (guided) { showGuidedReview(review).catch(e => { setBusy(false); error(e); }); return; }
  S.review = review; status('');
  const company = S.clients.find(c => c._id === S.company);
  const repairs = Array.isArray(review.repairs) ? review.repairs : [];
  const repairNotice = repairs.length ? `<div class="warning info purchase-repairs"><strong>${number(review.repairedCount ?? repairs.length)} linha(s) alinhada(s) automaticamente</strong><p>Separadores dentro da descrição foram reconhecidos. Os valores originais foram preservados; a despesa acessória (Z) continua fora da fórmula.</p><p>Linhas: ${repairs.map(item => number(item.line)).join(', ')}.</p></div>` : '';
  if (review.errors.length || !review.rows.length) {
    $('#purchase-review').innerHTML = `<div class="warning purchase-validation"><h3>Revise o arquivo antes de importar</h3>${repairNotice}<p>${number(review.errors.length)} linha(s) com pendências. Nenhuma linha foi enviada.</p>${review.errors.length ? `<ul>${review.errors.slice(0,20).map(e => `<li>Linha ${number(e.line)}: ${esc(e.message)}</li>`).join('')}</ul>${review.errors.length > 20 ? '<p>Exibindo as primeiras 20 pendências. Corrija o arquivo e valide novamente.</p>' : ''}` : '<p>Não há linhas de dados após o cabeçalho selecionado.</p>'}</div>`;
    return;
  }
  const periodNotice = review.period ? `<div class="warning info purchase-validation"><strong>Período identificado pela coluna H: ${esc(review.period.startMonth)} a ${esc(review.period.endMonth)} · ${number(review.period.months)} ${review.period.months===1?'mês':'meses'}</strong><p>Primeira data: ${esc(review.period.startDate)} · última data: ${esc(review.period.endDate)}.${review.period.missingMonths?.length ? ' Meses sem lançamentos dentro do intervalo: '+review.period.missingMonths.map(esc).join(', ')+'.' : ' Todos os meses do intervalo possuem ao menos um lançamento.'}</p></div>` : '';
  $('#purchase-review').innerHTML = `<div class="purchase-section"><h2>Confira antes de importar</h2>${repairNotice}${periodNotice}${purchaseSelectionAudit(review, true)}${difalPanel(review.difal, true)}${anticipationPanel(review.anticipation, true)}<p class="hint mt">Empresa: <strong>${esc(company?.code || 'Sem código')} · ${esc(company?.name)}</strong></p><div class="import-totals">${[[`Linhas de ${reportLower}`, review.rows.length], ['CNPJs únicos', review.uniqueCnpjs], ['Linhas sem CNPJ válido', review.nonCnpjLines]].map(([l,v]) => `<div><b>${number(v)}</b><span>${l}</span></div>`).join('')}<div><b>${money(review.totalCents)}</b><span>${sales ? '' : 'Total original · '}${review.calculationVersion === 'Q_V1' ? 'Soma de Q · regra original' : 'Q − Y + AA − AB'}</span></div>${sales ? `<div><b>${money(review.balanceCents)}</b><span>Saldo das operações do relatório</span></div>` : ''}</div><div class="warning info purchase-validation">${groupingHelp} ${sales ? 'Todos os valores participam dos percentuais.' : 'Os percentuais usam somente as compras consideradas.'} Somente CNPJs válidos são consultados na API. O retorno original fica preservado nos detalhes.</div><div class="purchase-preview"><table><thead><tr><th>Documento</th><th>${partyHeading}</th><th>Quantidade</th><th>Q · Valor bruto</th><th>Y · Desconto</th><th>AA · Frete</th><th>AB · Abatimento</th><th>Natureza / CFOP</th><th>Operação</th><th>${review.calculationVersion === 'Q_V1' ? 'Total Q · original' : sales ? 'Novo total' : 'Valor original'}</th>${sales ? '' : '<th>Valor considerado nas compras</th>'}${sales ? '<th>Saldo</th><th>UF destinatário</th><th>DIFAL de saída</th>' : '<th>UF fornecedor</th><th>DIFAL de entrada — Antecipação de ICMS · 7,32%</th>'}</tr></thead><tbody>${review.previewRows.map(r => `<tr><td>${esc(r.document || 'Ausente')}</td><td>${esc(r.name || 'Não informada')}</td><td>${esc(r.quantity)}</td><td>${money(r.grossCents ?? r.totalCents)}</td><td>${review.calculationVersion === 'Q_V1' ? '—' : money(r.discountCents)}</td><td>${review.calculationVersion === 'Q_V1' ? '—' : money(r.freightCents)}</td><td>${review.calculationVersion === 'Q_V1' ? '—' : money(r.abatementCents)}</td>${operationCells(r)}<td>${money(r.totalCents)}</td>${sales ? '' : `<td>${consideredCell({purchaseSelection:selectPurchaseLine(r, !!selectedPurchases(review))})}</td>`}${sales ? `<td>${money(r.balanceCents)}</td><td>${esc(r.recipientUf || 'Não informada')}</td><td>${difalCell(review.difal ? r.difal : null, undefined, true)}</td>` : `<td>${esc(r.recipientUf || 'Não informada')}</td><td>${anticipationCell(review.anticipation ? r.anticipation : null, undefined, true)}</td>`}</tr>`).join('')}</tbody></table></div><button id="purchase-confirm" class="primary mt">Confirmar empresa e consultar ${number(review.uniqueCnpjs)} CNPJs</button></div>`;
  $('#purchase-confirm').onclick = () => upload().catch(error);
}

async function showGuidedReview(review) {
  S.review = review; $('#purchase-file-preview').innerHTML = ''; status('');
  if (review.errors.length || !review.rows.length) {
    setBusy(false);
    $('#purchase-review').innerHTML = `<div class="warning purchase-validation"><h3>Não foi possível importar este arquivo</h3><p>Nenhuma linha foi enviada. Corrija as pendências e selecione o arquivo novamente.</p>${review.errors.length ? `<ul>${review.errors.slice(0,20).map(item => `<li>Linha ${number(item.line)}: ${esc(item.message)}</li>`).join('')}</ul>${review.errors.length > 20 ? `<p>${number(review.errors.length)} pendências no total; exibindo as primeiras 20.</p>` : ''}` : '<p>O relatório não contém linhas de dados.</p>'}</div>`;
    return;
  }
  const generation = await automaticFiscalRequest(api,status)('/api/v4/generations/' + encodeURIComponent(S.generation));
  const company = generation.companies.find(item => item.clientId === S.company);
  if (!company) throw new Error('A empresa não pertence mais a esta geração. Abra o Histórico para conferir.');
  const other = sales ? company.purchase : company.sales;
  if (other?.status === 'COMPLETED') (S.analysis?assertAnalysisPurchaseCompetences:assertMatchingPurchaseCompetences)(review.period, other.reportPeriod);
  S.generationDetails = generation;
  setBusy(false);
  const repairs = review.repairedCount || 0;
  $('#purchase-review').innerHTML = `${purchaseSelectionAudit(review, true)}${difalPanel(review.difal, true)}${anticipationPanel(review.anticipation, true)}${repairs ? `<p class="hint purchase-repairs">${number(repairs)} linha(s) alinhada(s) automaticamente, preservando os valores originais.</p>` : ''}<button id="purchase-confirm" class="primary" hidden>Tentar novamente</button>`;
  $('#purchase-confirm').onclick = () => upload().catch(error);
  status('Arquivo reconhecido. Importando e iniciando a consulta…');
  upload().catch(error);
}

async function upload() {
  if (!S.review || S.review.errors.length || S.busy || !writable()) return;
  clearError(); stopProcessing(); S.seq++; S.rowsSeq++;
  if (S.resume && (S.file.name !== S.resume.fileName || S.review.rows.length !== S.resume.expectedRows)) throw new Error('Para retomar, selecione o mesmo arquivo, com o mesmo nome e número de linhas. Para substituir os dados, cancele este relatório primeiro.');
  S.pending ??= {importId:S.resume?._id || crypto.randomUUID(), clientId:S.company, fileName:S.file.name, issuerUf:S.resume ? S.resume.issuerUf : S.issuerUf, expectedPayloadBytes:S.review.uploadBytes,
    expectedUniqueCnpjs:S.review.uniqueCnpjs ?? undefined, rows:S.review.uploadBytes ? S.review.rows : S.review.rows.map(({difal,anticipation,...row}) => row), offset:0};
  const pending = S.pending, button = $('#purchase-confirm');
  setBusy(true); button.disabled = true; button.hidden = true;
  const request = automaticFiscalRequest(api, message=>status(number(pending.offset)+' de '+number(pending.rows.length)+' linhas confirmadas. '+message));
  status('Preparando o envio de '+number(pending.rows.length)+' linhas…');
  try {
    pending.expectedPayloadBytes ??= estimatePayloadBytes(pending.rows);
    const attached=await request(S.generation ? `/api/v4/generations/${S.generation}/${sales ? 'sales' : 'purchases'}` : path(), 'POST', {importId:pending.importId, clientId:pending.clientId, fileName:pending.fileName, expectedRows:pending.rows.length, expectedPayloadBytes:pending.expectedPayloadBytes,
      expectedUniqueCnpjs:pending.expectedUniqueCnpjs, type:reportType, issuerUf:pending.issuerUf});
    while (pending.offset < pending.rows.length) {
      const nextOffset = nextFiscalOffset(pending.rows,pending.offset,attached?.job ?? attached);
      const d = await request(path(`/${pending.importId}/rows`), 'POST', {offset:pending.offset, rows:pending.rows.slice(pending.offset,nextOffset)});
      if (!Number.isInteger(d.uploaded) || d.uploaded < nextOffset) throw new Error('O servidor não confirmou a quantidade de linhas enviada.');
      pending.offset = nextOffset;
      status(`${number(pending.offset)} / ${number(pending.rows.length)} linhas enviadas…`);
    }
    const initial=attached?.job ?? attached;
    const uploaded=initial?.status==='UPLOADING' && initial.expectedRows===pending.offset
      ? {...initial,uploaded:pending.offset}
      : await request(path('/'+pending.importId));
    if(uploaded?._id!==pending.importId || uploaded.clientId!==pending.clientId || uploaded.mode!==reportType+'_V1' ||
       (S.generation && uploaded.generationId!==S.generation)) throw new Error('O relatório recebido não corresponde à empresa e ao documento selecionados.');
    const saved=await finalizeFinancialDocument(uploaded,{request,onProgress:status});
    if(!['PROCESSING','COMPLETED'].includes(saved.status))throw new Error('O servidor não confirmou a conclusão do envio.');
    S.pending = null; S.resume = null; setBusy(false); button.disabled = true; button.textContent = 'Relatório importado';
    status('Relatório salvo. Consultando os CNPJs únicos…');
    await openJob(pending.importId, true, saved);
    if(!guided) await loadHistory(1);
  } catch (e) {
    button.hidden = true;
    if (!S.pending) {
      status('Relatório salvo. Falha ao abrir o resultado: '+e.message);
    } else {
      status('Envio interrompido · '+number(pending.offset)+' de '+number(pending.rows.length)+' linhas confirmadas. '+e.message);
      button.textContent = 'Tentar novamente'; button.disabled = false; button.hidden = false;
    }
    throw e;
  } finally { setBusy(false); }
}

async function openJob(id, auto = false, loadedJob = null) {
  if (S.busy || S.pending) return;
  stopProcessing(); const seq = ++S.seq; S.rowsSeq++; clearError();
  $('#purchase-report-view').innerHTML = `<div class="initial">Carregando relatório de ${reportLower}…</div>`;
  const job = loadedJob?._id === id ? loadedJob : await api(path('/' + encodeURIComponent(id)));
  if (seq !== S.seq) return;
  if (job.clientId !== S.company) throw new Error('Este relatório pertence a outra empresa. Selecione a empresa correspondente.');
  if (S.generation && job.generationId !== S.generation) throw new Error('Este relatório não pertence à geração selecionada.');
  S.job = job; S.resume = job.status === 'UPLOADING' ? job : null; S.summary = null; S.page = 1; S.status = 'ALL'; S.view = 'suppliers';
  if (S.resume) { S.issuerUf = normalizeUf(job.issuerUf); if ($('#purchase-issuer-uf')) $('#purchase-issuer-uf').value = S.issuerUf; }
  setBusy(false);
  history.replaceState(null, '', '/purchases.html?' + urlParams({job:job._id}));
  await renderJob(seq);
  if (auto && isReadyToFinalize(S.job)&&writable()) { await resumeFinalization();return; }
  if (auto && S.job.status === 'PROCESSING') { S.paused = false; scheduleProcess(seq); }
}
function jobTitle(job) {
  return `<div class="purchase-view-title purchase-section"><div class="eyebrow">RELATÓRIO DE ${reportName.toUpperCase()}</div><h2>${esc(job.clientCode || 'Sem código')} · ${esc(job.clientName)}</h2><p class="purchase-file">${esc(job.fileName)}</p><p class="hint purchase-meta">Importado em ${date(job.createdAt)}${job.completedAt ? ' · Concluído em ' + date(job.completedAt) : ''}<br>Identificação da consulta: ${esc(job._id)}</p></div>`;
}
async function renderJob(seq = S.seq) {
  const job = S.job;
  $('#purchase-next-step').innerHTML = ''; renderFlow();
  if ($('#purchase-import')) $('#purchase-import').hidden = !!S.generation && ['PROCESSING','COMPLETED'].includes(job.status);
  if (job.status === 'COMPLETED') {
    const summary = await api(path(`/${job._id}/summary`));
    if (seq !== S.seq) return;
    S.summary = summary; renderSummary(); if (!guided) await loadRows(1); await renderNextStep(seq); return;
  }
  if(isReadyToFinalize(job)){
    $('#purchase-report-view').innerHTML=`${jobTitle(job)}<section class="card purchase-guided-message"><h2>Concluir a leitura do documento</h2><p>As ${number(job.uploaded)} linhas já foram enviadas. Retome a finalização sem selecionar o arquivo novamente.</p>${writable()?`<div class="row wrap"><button id="purchase-finalize" class="primary">Retomar leitura</button><button id="purchase-cancel" class="${guided?'':'danger'}">${guided?'Trocar arquivo':'Cancelar relatório'}</button></div>`:''}<p id="purchase-finalize-status" class="purchase-status" role="status"></p></section>`;
    if($('#purchase-import'))$('#purchase-import').hidden=true;
    if($('#purchase-finalize'))$('#purchase-finalize').onclick=()=>void resumeFinalization();
    if(guided)wireGuidedCancel();else wireCancel(job);
    return;
  }
  if (guided) { renderGuidedJob(seq); return; }
  $('#purchase-report-view').innerHTML = `${jobTitle(job)}<section class="card stack"><div class="purchase-split"><h2>${esc(jobLabels[job.status] || job.status)}</h2><span class="badge">${number(job.uploaded)} linhas importadas</span></div>${job.status === 'PROCESSING' ? `<p data-processing-count>${number(job.received)} / ${number(job.summary?.unique)} CNPJs com consulta concluída.</p><progress class="purchase-progress" value="${Number(job.received || 0)}" max="${Math.max(1, Number(job.summary?.unique || 0))}"></progress><p class="hint">Mantenha esta tela aberta para consultar. Você pode pausar e voltar ao histórico para retomar. Cada CNPJ válido é consultado uma vez neste relatório.</p>${writable() ? '<div class="row wrap"><button id="purchase-process" class="primary">Consultar / retomar</button><button id="purchase-pause">Pausar nesta tela</button></div>' : ''}<p id="purchase-process-status" class="hint" role="status"></p>` : job.status === 'UPLOADING' ? `<p>Selecione novamente o arquivo <strong>${esc(job.fileName)}</strong> na área de importação e confira as colunas. As partes já salvas serão verificadas; somente as pendências serão adicionadas.</p><p class="hint">${job.calculationVersion === 'NET_V2' ? 'Esta importação usa Q − Y + AA − AB.' : 'Este histórico usa a regra original Q. Para aplicar a regra nova, cancele este relatório e importe novamente.'}</p>` : '<p>Este relatório foi cancelado. Os registros concluídos foram preservados no histórico; ele não gera indicadores finais.</p>'}${!['COMPLETED','CANCELLED'].includes(job.status) && writable() ? '<button id="purchase-cancel" class="danger">Cancelar relatório</button>' : ''}</section>`;
  if ($('#purchase-process')) $('#purchase-process').onclick = () => { S.paused = false; clearError(); process(seq); };
  if ($('#purchase-pause')) $('#purchase-pause').onclick = () => { stopProcessing(); $('#purchase-process-status').textContent = 'Pausado nesta tela. Uma chamada já iniciada pode terminar; o progresso fica salvo.'; };
  wireCancel(job);
}
function wireCancel(job) {
  if ($('#purchase-cancel')) $('#purchase-cancel').onclick = async () => {
    if (S.busy || S.pending || !confirm('Cancelar este relatório? Os registros já salvos ficam no histórico, sem emitir indicadores finais.')) return;
    stopProcessing();
    try { await api(path(`/${job._id}/cancel`), 'POST', {}); await openJob(job._id); await loadHistory(S.historyPage); } catch (e) { error(e); }
  };
}
async function resumeFinalization() {
  if(S.busy||S.pending||!writable()||!isReadyToFinalize(S.job))return;
  const job=S.job;setBusy(true);clearError();
  try {
    await finalizeFinancialDocument(job,{request:automaticFiscalRequest(api,status),onProgress:message=>{status(message);if($('#purchase-finalize-status'))$('#purchase-finalize-status').textContent=message;}});
    S.resume=null;setBusy(false);await openJob(job._id,true);
  }catch(e){error(e);}
  finally{setBusy(false);if($('#purchase-finalize'))$('#purchase-finalize').disabled=false;}
}
function renderGuidedJob(seq) {
  const job = S.job;
  if (job.status === 'UPLOADING') {
    $('#purchase-report-view').innerHTML = `<section class="card purchase-guided-message"><h2>Retome este relatório</h2><p>Selecione o mesmo arquivo <strong>${esc(job.fileName)}</strong>. O envio continuará do progresso salvo.</p>${writable() ? '<button id="purchase-cancel" class="mt">Trocar arquivo</button>' : ''}</section>`;
    wireGuidedCancel();
    return;
  }
  if (job.status !== 'PROCESSING') {
    $('#purchase-report-view').innerHTML = `<section class="card purchase-guided-message"><h2>${esc(jobLabels[job.status] || job.status)}</h2><p>Adicione outro arquivo para substituir este relatório.</p></section>`;
    return;
  }
  $('#purchase-report-view').innerHTML = `<section class="card purchase-guided-processing"><div class="eyebrow">RELATÓRIO DE ${reportName.toUpperCase()}</div><h2>Consultando os CNPJs</h2><p>${esc(job.fileName)}</p><progress class="purchase-progress" value="${Number(job.received || 0)}" max="${Math.max(1,Number(job.summary?.unique || 0))}"></progress><strong data-processing-count>${number(job.received)} de ${number(job.summary?.unique)} concluídos</strong><p class="hint">Mantenha esta tela aberta. O progresso fica salvo no Histórico.</p>${writable() ? '<div class="purchase-guided-controls"><button id="purchase-process">Retomar consulta</button><button id="purchase-pause">Pausar</button><button id="purchase-cancel">Trocar arquivo</button></div>' : ''}<p id="purchase-process-status" class="purchase-status" role="status"></p></section>`;
  if ($('#purchase-process')) {
    $('#purchase-process').disabled = !S.paused || S.running;
    $('#purchase-process').onclick = () => { S.paused = false; clearError(); process(seq); };
    $('#purchase-pause').onclick = () => { stopProcessing(); $('#purchase-process').disabled = S.running; $('#purchase-process-status').textContent = 'Consulta pausada. Você pode retomá-la quando quiser.'; };
  }
  wireGuidedCancel();
}
function wireGuidedCancel() {
  const button = $('#purchase-cancel');
  if (!button) return;
  button.onclick = async () => {
    if (S.busy || S.pending || !confirm('Cancelar este relatório para escolher outro arquivo? O progresso atual ficará cancelado no histórico.')) return;
    stopProcessing(); button.disabled = true;
    try { await api(path(`/${S.job._id}/cancel`), 'POST', {}); resetPreview(); await openJob(S.job._id); } catch (e) { button.disabled = false; error(e); }
  };
}
function scheduleProcess(seq) {
  clearTimeout(S.timer);
  if (!S.paused && S.job?.status === 'PROCESSING' && seq === S.seq && writable()) {
    const delay = Number.isFinite(S.job.nextPollMs) && S.job.nextPollMs >= 0 ? S.job.nextPollMs : 1200;
    S.timer = setTimeout(() => process(seq), delay);
  }
}
async function process(seq) {
  if (seq !== S.seq || S.paused || !writable()) return;
  if (S.running) return;
  clearTimeout(S.timer);
  S.running = true; if ($('#purchase-process')) $('#purchase-process').disabled = true;
  if ($('#purchase-process-status')) $('#purchase-process-status').textContent = 'Consultando a fonte. Aguarde…';
  try {
    const id = S.job._id, result = await automaticFiscalRequest(api,message=>{const el=$('#purchase-process-status');if(el)el.textContent=message;},{active:()=>seq===S.seq&&!S.paused})(path(`/${id}/process`), 'POST', {});
    if (seq !== S.seq) return;
    // /process already returns the persisted job. Read again only for an older/incomplete response.
    const job = result?._id === id && result.clientId === S.company && result.summary && result.status
      ? result : await api(path(`/${id}`));
    if (seq !== S.seq) return;
    S.job = job;
    if (job.status === 'PROCESSING') updateProcessingCount();
    else await renderJob(seq);
    if (job.status === 'COMPLETED') { stopProcessing(); await loadHistory(1); }
  } catch (e) { if (seq === S.seq && !S.paused) { stopProcessing(); error(e); } }
  finally {
    S.running = false;
    if ($('#purchase-process')) $('#purchase-process').disabled = false;
    // Switching reports while this request finishes must resume only the current, unpaused report.
    scheduleProcess(S.seq);
  }
}

function updateProcessingCount() {
  const job = S.job, counter = $('#purchase-report-view [data-processing-count]'), progress = $('#purchase-report-view .purchase-progress');
  if (!job || !counter || !progress) return;
  counter.textContent = guided
    ? `${number(job.received)} de ${number(job.summary?.unique)} concluídos`
    : `${number(job.received)} / ${number(job.summary?.unique)} CNPJs com consulta concluída.`;
  progress.max = Math.max(1, Number(job.summary?.unique || 0));
  progress.value = Number(job.received || 0);
}
window.addEventListener('lookup-progress-updated', ({detail}) => {
  const completed = detail?.metrics?.completed;
  if (S.job?.status !== 'PROCESSING' || detail?.job?._id !== S.job._id || !Number.isInteger(completed) || completed < 0 || completed > S.job.summary?.unique) return;
  // The read-only progress panel can receive completed items while a batch is still running.
  S.job.received = Math.max(S.job.received || 0, completed);
  updateProcessingCount();
});

function reportingGroups(m) {
  return m.reportingGroups || [];
}
function selectedPurchases(m) {
  const selection = m.purchaseSelection;
  return selection?.version === PURCHASE_SELECTION_VERSION && selection.available === true && selection.totals ? selection : null;
}
function financialView(m) { return sales ? m : selectedPurchases(m); }
function purchaseHero(m) {
  const view = financialView(m), t = view?.totals;
  return `<section class="card purchase-hero"><div><h2>${sales ? 'Total original do arquivo de vendas' : 'Compras consideradas'}</h2><strong class="purchase-money" data-purchase-considered-total>${t ? money(t.totalCents) : 'Indisponível'}</strong><p>${t ? `${number(t.lines)} linhas${sales ? '' : ' consideradas'} · ${m.calculationVersion === 'NET_V2' ? 'Q − Y + AA − AB' : 'soma de Q · regra original'}` : 'Faltam naturezas salvas para separar as compras.'}</p>${sales?'<p>Inclui todas as operações do arquivo. A receita após as devoluções aparece no fechamento ao final.</p>':''}</div><div class="purchase-stat"><h2>${sales ? 'Documentos no relatório' : 'Documentos nas compras consideradas'}</h2><strong class="purchase-money">${t ? number(t.uniqueDocuments) : '—'}</strong><p>${t ? `${number(t.uniqueCnpjs)} CNPJs válidos · ${number(t.nonCnpjDocumentCount)} demais documentos` : 'O arquivo original permanece disponível para conferência.'}</p></div></section>`;
}
function purchaseSelectionAudit(m, preview = false) {
  if (sales) return '';
  const selection = selectedPurchases(m), original = m.purchaseSelection?.reportTotalCents ?? m.totals?.totalCents ?? m.totalCents;
  if (!selection) return `<section class="card purchase-selection-audit" aria-label="Conferência das naturezas"><h2>Compras por natureza indisponíveis</h2><p>Faltam naturezas válidas para separar todas as linhas. ${preview ? 'Confira a coluna L (Natureza) do arquivo.' : 'Importe o arquivo com a coluna L (Natureza) para calcular as compras consideradas.'}</p><p>Total original do arquivo: <strong data-purchase-original-total>${money(original)}</strong>. Os valores originais estão preservados; os grupos e percentuais de compras não são apresentados como zero.</p></section>`;
  return `<section class="card purchase-selection-audit" aria-label="Conferência das naturezas"><div class="eyebrow">CONFERÊNCIA DAS NATUREZAS</div><h2>Do arquivo às compras consideradas</h2><p>Somente a operação COMPRAS da coluna D do catálogo e os serviços 8000 entram no total. A natureza usa os quatro primeiros dígitos da coluna L do relatório. Devoluções e outras operações ficam excluídas.</p><div class="purchase-selection-totals"><div><span>Total original do arquivo</span><strong data-purchase-original-total>${money(selection.reportTotalCents)}</strong><small>${number(selection.reportLines)} linhas importadas</small></div><div><span>Excluído das compras</span><strong data-purchase-excluded-total>${money(selection.excludedTotalCents)}</strong><small>${number(selection.excludedLines)} linhas de outras operações</small></div><div><span>Compras consideradas</span><strong data-purchase-selection-total>${money(selection.totals.totalCents)}</strong><small>${number(selection.totals.lines)} linhas de COMPRAS e serviços 8000</small></div></div><p class="hint">Total original − excluído = compras consideradas. Devoluções de venda são usadas no abatimento da receita, sem compor o total de compras. ${preview ? 'O enquadramento dos CNPJs será consultado após a importação.' : 'A seleção é calculada a partir dos dados salvos; o arquivo e o histórico original permanecem preservados.'}</p><details class="purchase-source-details"><summary>Conferir valores por natureza</summary><p class="hint purchase-nature-scroll">Deslize a tabela para conferir todos os valores.</p><div class="purchase-table purchase-nature-table"><table><thead><tr><th>Natureza</th><th>Operação do catálogo</th><th>Critério</th><th>Linhas</th><th class="numeric">Valor original</th><th class="numeric">Valor considerado</th></tr></thead><tbody>${(selection.natureTotals || []).map(item => `<tr><td>${esc(item.natureCode || 'Não informada')}</td><td>${esc(operationLabels[item.operation] || 'Não classificada')}</td><td>${item.eligible ? 'Incluída' : 'Excluída'}${item.operation === 'SERVICO_COMPRA' ? '<small>Exceção de serviços 8000</small>' : ''}</td><td>${number(item.lines)}</td><td class="numeric">${money(item.totalCents)}</td><td class="numeric">${money(item.consideredCents)}</td></tr>`).join('')}</tbody></table></div></details></section>`;
}
function financialGroups(m, interactive = false) {
  if (sales && m.revenueReconciliation?.revenueKpis) return renderSalesKpiCards(m.revenueReconciliation.revenueKpis, interactive, m);
  const view = financialView(m);
  if (!view) return '';
  const tag = interactive ? 'button' : 'article';
  return `<div class="purchase-cards ${sales ? 'purchase-cards-sales' : 'purchase-cards-purchases'}" role="group" aria-label="Resultados por enquadramento">${reportingGroups(view).map(g => `<${tag} class="purchase-group" data-status="${esc(g.status)}"${interactive ? ' aria-pressed="false"' : ''}><span>${esc(groupLabels[g.status] || labels[g.status])}</span><strong>${money(g.totalCents)}</strong><span class="purchase-bar" aria-hidden="true"><span style="width:${Math.min(100, Math.max(0, Number(g.valuePercent || 0)))}%"></span></span><small><b>${percent(g.valuePercent)}</b> ${sales ? 'do saldo original do arquivo' : 'das compras consideradas'}<br><b>${number(g.count)} documentos · ${percent(g.countPercent)}</b> ${sales ? 'dos documentos únicos' : 'dos documentos considerados'}<br>${number(g.lines)} linhas ${sales ? 'do arquivo' : 'consideradas'}${g.status === 'NAO_OPTANTE' ? `<br>Inclui ${number(g.unconfirmedCount)} não confirmado(s) · ${money(g.unconfirmedCents)}<br>${sales ? 'Demais documentos (sem CPF)' : 'CPF e demais documentos'}: ${money((view.excluded || []).filter(e => !sales || e.documentKind !== 'CPF').reduce((sum,e) => sum + Number(e.totalCents || 0), 0))}` : ''}</small></${tag}>`).join('')}</div>`;
}
function financialPercentages(m) {
  const k = sales && m.revenueReconciliation?.revenueKpis;
  if (k) return `<section class="card"><h2>Como ler os percentuais</h2><p class="hint purchase-meta">A participação de cada grupo usa sua receita após devoluções e ajustes dividida pela receita do período de ${money(k.totalCents)}. Quando as devoluções superam as vendas do grupo, o saldo e a participação podem ser negativos.</p></section>`;
  const view = financialView(m);
  if (!view) return '';
  const t = view.totals;
  return `<section class="card"><h2>Como ler os percentuais</h2><p class="hint purchase-meta">Documentos: quantidade do grupo ÷ ${number(t.uniqueDocuments)} documentos únicos ${sales ? 'do arquivo' : 'nas compras consideradas'}.<br>Valores: soma do grupo ÷ ${money(t.totalCents)} ${sales ? 'do saldo original do arquivo de vendas' : 'das compras consideradas'}.${!sales && !t.totalCents ? '<br>Não há valor de compras considerado neste arquivo; os percentuais são zero.' : ''}</p><p class="hint purchase-meta">Documentos repetidos contam uma vez; ${sales ? 'todas as linhas' : 'somente as linhas de COMPRAS e serviços 8000'} entram no valor. Cada linha sem documento conta como um registro próprio. ${groupingHelp}</p><details class="purchase-source-details"><summary>Detalhes dos documentos e da classificação</summary><p class="hint mt">${number(t.nonCnpjLines)} linhas ${sales ? '' : 'consideradas '}com CPF, CNO, documento inválido ou ausente participam dos valores e percentuais. ${sales ? 'CPFs ficam em seu próprio grupo; os demais entram em Não optante.' : 'Todos entram no grupo fora do Simples.'} Esses documentos não são enviados à API de CNPJ.</p><p class="hint mt">${view.excluded?.length ? view.excluded.map(e => `${esc(kinds[e.documentKind] || e.documentKind)}: ${number(e.lines)} linhas · ${money(e.totalCents)}`).join('<br>') : 'Todos os documentos considerados são CNPJs consultáveis.'}</p><p class="hint mt">Resultados não confirmados também integram Não optante. A classificação e o motivo originais da fonte continuam nos detalhes de cada registro.</p></details></section>`;
}
function consideredCell(row) {
  const value = row.purchaseSelection;
  if (!value?.available || !Number.isSafeInteger(value.consideredCents)) return 'Indisponível<small>Natureza não disponível para seleção</small>';
  const label = value.reason === 'MIXED_OPERATIONS' ? `${number(value.selectedLines)} linha(s) considerada(s) · operações mistas` : value.eligible ? value.operation === 'SERVICO_COMPRA' ? 'Incluída · serviço 8000' : 'Incluída · COMPRAS' : 'Excluída das compras';
  return `${money(value.consideredCents)}<small>${esc(label)}</small>`;
}
function unconfirmedCount(m) {
  return Number(m.groups?.find(group => group.status === 'NAO_CONFIRMADO')?.count
    ?? reportingGroups(m).find(group => group.status === 'NAO_OPTANTE')?.unconfirmedCount ?? 0);
}
function lookupWarning(m) {
  const count = unconfirmedCount(m);
  if (!count) return '';
  return `<section class="warning purchase-lookup-warning" role="status"><strong>Consulta encerrada com pendências</strong><p>${number(count)} de ${number(m.totals.uniqueCnpjs)} CNPJ(s) sem enquadramento confirmado.${count === m.totals.uniqueCnpjs ? ' Nenhum CNPJ teve o enquadramento confirmado.' : ''} Os valores importados estão preservados, mas o grupo gerencial Não optante inclui essas pendências e não comprova que estejam fora do Simples.</p><p>Confira os motivos e a opção de nova consulta no acompanhamento dos CNPJs abaixo.</p></section>`;
}
function composition(m) {
  if (!m.components) return '<div class="warning info">Histórico com a regra original: soma da coluna Q. Os valores deste relatório foram preservados. Para aplicar Q − Y + AA − AB, inicie uma nova geração e importe o arquivo novamente.</div>';
  const c = m.components;
  return `<section class="card purchase-calculation"><div class="eyebrow">MEMÓRIA DE CÁLCULO</div><h2>${sales ? 'Composição dos valores das linhas' : 'Composição do total original do arquivo'}</h2><div class="purchase-equation">Q <span>−</span> Y <span>+</span> AA <span>−</span> AB <span>=</span> Novo total</div><div class="purchase-components">${[['Q · Valor bruto',c.grossCents],['− Y · Desconto',c.discountCents],['+ AA · Frete',c.freightCents],['− AB · Abatimento não tributado',c.abatementCents],['= Novo total',c.totalCents]].map(([label,value])=>`<div><span>${label}</span><strong>${money(value)}</strong></div>`).join('')}</div><p class="hint mt">Z · Despesa acessória: ${money(c.accessoryCents)} — informativa, não participa da fórmula. A quantidade (P) é preservada e não multiplica o total.</p>${sales?'<p class="hint mt">Esta composição soma os valores das linhas antes do sinal de cada operação. O saldo original do arquivo e a receita após devoluções têm seus próprios fechamentos.</p>':''}</section>`;
}
function operationSummary(m) {
  if (!sales || !m.operationTotals?.length) return '';
  const order=['VENDA','SERVICO','DEVOLUCAO','OUTRAS'];
  const items=order.map(key=>m.operationTotals.find(item=>item.operation===key) || {operation:key,lines:0,totalCents:0,balanceCents:0});
  const rule = m.job?.operationVersion === OPERATION_CATALOG_VERSION ? 'As naturezas usam os quatro primeiros dígitos e a operação da coluna D do catálogo. A descrição não muda a classificação. A simulação abate da receita as devoluções de venda registradas nas compras.' : 'Histórico com a classificação original: os saldos e sinais das operações foram preservados.';
  return `<section class="card purchase-section"><div class="card-header"><h2>Operações do relatório</h2><p>${rule}</p></div><div class="purchase-cards purchase-cards-sales">${items.map(item=>`<article class="purchase-operation-card"><span>${esc(operationLabels[item.operation])}</span><strong>${money(item.balanceCents)}</strong><small>${number(item.lines)} linhas<br>Valor importado: ${money(item.totalCents)}</small></article>`).join('')}</div></section>`;
}
function renderSummary() {
  const m = S.summary;
  if (guided) { renderGuidedSummary(m); return; }
  $('#purchase-report-view').innerHTML = `${jobTitle(S.job)}${lookupWarning(m)}${S.job.repeatedFrom ? '<p class="warning info">Este relatório foi criado por uma nova consulta dos CNPJs. Os valores importados foram preservados; o relatório e a geração anteriores continuam no histórico com seus resultados originais.</p>' : ''}
    ${sales?renderSalesAudience(m.revenueReconciliation,{csvAction:!guided}):''}${purchaseHero(m)}${purchaseSelectionAudit(m)}
    ${difalPanel(m.difal, false, m.difalOrigin)}${anticipationPanel(m.anticipation, false, m.anticipationOrigin)}${operationSummary(m)}${financialGroups(m, true)}
    ${composition(m)}${financialPercentages(m)}
    <section class="card purchase-section"><div class="purchase-split"><div><h2>Relatório e arquivos</h2><p class="hint mt">Resumo completo em PDF e linhas detalhadas em CSV, com quantidade e valor.</p></div><div class="purchase-view-actions"><button id="purchase-pdf" class="primary">Baixar resumo PDF</button><button id="purchase-print">Imprimir resumo</button></div></div><p id="purchase-download-status" class="purchase-status" role="status"></p><p class="purchase-print-note">Resumo financeiro completo. A relação detalhada de linhas está disponível no CSV do relatório.</p></section>
    <section class="card purchase-section" id="purchase-results"><div class="card-header"><h2>Explore os ${parties} e valores</h2><p>${sales ? 'Compare os documentos agrupados ou confira cada linha do arquivo importado.' : 'Todas as linhas originais ficam disponíveis para conferência. O valor considerado inclui somente COMPRAS e serviços 8000; operações excluídas mostram zero nessa coluna.'}</p></div><div class="purchase-toolbar"><label>Enquadramento<select id="purchase-status-filter">${Object.entries(labels).map(([key,label]) => `<option value="${key}" ${key === S.status ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label><label>Visualização<select id="purchase-view-filter"><option value="suppliers">Documentos agrupados</option><option value="lines">Linhas do relatório</option></select></label></div><div id="purchase-result-list"></div><div class="pagination"><button id="purchase-prev">Anterior</button><span id="purchase-page"></span><button id="purchase-next">Próxima</button></div><div class="purchase-controls mt"><label>Parte do CSV (linhas do grupo)<select id="purchase-csv-part"></select></label><button id="purchase-csv">Baixar CSV das linhas</button></div><p id="purchase-csv-note" class="hint mt"></p></section>
    <div class="warning info purchase-disclosure">${groupingHelp} A fonte e o resultado original de cada CNPJ são preservados no acompanhamento; esse agrupamento não comprova uma situação fiscal.</div>${renderRevenueReconciliation(m.revenueReconciliation,{heading:m.revenueReconciliation?.publishedServiceRevenue?'Conferência das naturezas dos documentos':sales?'Fechamento da receita fiscal por natureza':'Fechamento da receita',csvAction:!sales||!m.revenueReconciliation?.customers})}`;
  document.querySelectorAll('.purchase-group[data-status]').forEach(b => b.onclick = () => filterStatus(b.dataset.status));
  $('#purchase-status-filter').onchange = () => filterStatus($('#purchase-status-filter').value);
  $('#purchase-view-filter').onchange = () => { S.view = $('#purchase-view-filter').value; loadRows(1).catch(error); };
  $('#purchase-prev').onclick = () => loadRows(S.page - 1).catch(error);
  $('#purchase-next').onclick = () => loadRows(S.page + 1).catch(error);
  $('#purchase-pdf').onclick = () => downloadPdf().catch(error);
  $('#purchase-csv').onclick = () => downloadCsv().catch(error);
  $('#purchase-revenue-csv').onclick = () => downloadRevenueCsv().catch(error);
  $('#purchase-print').onclick = () => window.print();
  updateCsvParts();
}
function renderGuidedSummary(m) {
  const hasUnconfirmed = unconfirmedCount(m) > 0;
  $('#purchase-report-view').innerHTML = `<section class="purchase-guided-summary" aria-labelledby="purchase-summary-title"><div class="purchase-guided-summary-title"><span class="${hasUnconfirmed ? 'purchase-guided-warning' : 'purchase-guided-success'}" aria-hidden="true">${hasUnconfirmed ? '!' : '✓'}</span><div><div class="eyebrow">${hasUnconfirmed ? 'CONSULTA ENCERRADA COM PENDÊNCIAS' : 'CONSULTA CONCLUÍDA'}</div><h2 id="purchase-summary-title">Resumo de ${reportLower}</h2><p>${esc(S.job.clientCode || 'Sem código')} · ${esc(S.job.clientName)}</p></div></div>${lookupWarning(m)}${sales?renderSalesAudience(m.revenueReconciliation,{csvAction:!guided}):''}${purchaseHero(m)}${purchaseSelectionAudit(m)}${difalPanel(m.difal, false, m.difalOrigin)}${anticipationPanel(m.anticipation, false, m.anticipationOrigin)}${operationSummary(m)}${composition(m)}${financialGroups(m)}<p class="hint purchase-guided-note">${sales ? 'CPF aparece separado nas vendas. ' : ''}Não confirmados integram o grupo gerencial Não optante; isso não confirma exclusão do Simples. Documentos repetidos contam uma vez; seus valores são somados.</p><a class="purchase-guided-detail" href="/purchases.html?${new URLSearchParams({...(S.generation ? {generation:S.generation} : {}),client:S.company,type:reportType,job:S.job._id})}">Ver relatório completo e baixar arquivos</a>${renderRevenueReconciliation(m.revenueReconciliation,{heading:m.revenueReconciliation?.publishedServiceRevenue?'Conferência das naturezas dos documentos':sales?'Fechamento da receita fiscal por natureza':'Fechamento da receita'})}</section>`;
}
function filterStatus(value) {
  S.status = value; $('#purchase-status-filter').value = value;
  document.querySelectorAll('.purchase-group[data-status]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.status === value)));
  updateCsvParts(); loadRows(1).catch(error);
}
function groupLines() {
  if (S.status === 'ALL') return S.summary.totals.lines;
  return reportingGroups(S.summary).find(g => g.status === S.status)?.lines || 0;
}
function updateCsvParts() {
  const lines = groupLines(), parts = Math.max(1, Math.ceil(lines / 2000));
  $('#purchase-csv-part').innerHTML = Array.from({length:parts}, (_,i) => `<option value="${i + 1}">${i + 1} / ${parts}</option>`).join('');
  $('#purchase-csv-note').textContent = `${number(lines)} linhas originais neste grupo${sales ? '' : ', incluindo operações excluídas das compras'}. CSV em partes de até 2.000 linhas; baixe todas as ${parts} parte(s) para obter a relação completa. O PDF sempre contém o resumo completo da empresa e da consulta.`;
  $('#purchase-csv').disabled = !lines;
}
async function loadRows(page) {
  const ticket = ++S.rowsSeq, seq = S.seq, view = S.view;
  $('#purchase-result-list').innerHTML = '<p>Carregando resultados…</p>'; $('#purchase-prev').disabled = true; $('#purchase-next').disabled = true;
  const d = await api(path(`/${S.job._id}/${view === 'lines' ? 'lines' : 'results'}?` + new URLSearchParams({page, status:S.status})));
  if (seq !== S.seq || ticket !== S.rowsSeq) return;
  S.page = page; S.total = d.total;
  $('#purchase-result-list').innerHTML = d.items.length ? `<div class="purchase-table"><table><thead><tr><th>Documento</th><th>${partyHeading}</th><th>Enquadramento</th>${view === 'lines' ? `${sales ? '<th>Espécie (D)</th>' : ''}<th>Natureza / CFOP</th><th>Operação</th>` : sales ? '<th>Operação</th>' : ''}<th>${view === 'lines' ? 'Quantidade (P)' : 'Linhas'}</th><th class="numeric">${sales ? 'Saldo da operação' : 'Valor original'}</th>${sales ? '' : '<th class="numeric">Valor considerado nas compras</th>'}${view === 'lines' ? sales ? '<th>UF destinatário</th><th>DIFAL de saída</th>' : '<th>UF fornecedor</th><th>DIFAL de entrada — Antecipação de ICMS · 7,32%</th>' : ''}<th>Consultado em</th></tr></thead><tbody>${d.items.map(r => `<tr><td>${esc(r.cnpj ? formatCnpj(r.cnpj) : r.document || 'Ausente')}<small>${esc(kinds[r.documentKind] || '')}</small></td><td>${esc(r.submittedName || r.name || 'Não informada')}<small>${r.details?.name ? 'API: ' + esc(r.details.name) : ''}</small></td><td>${esc(labels[r.reportingStatus || (sales && r.documentKind === 'CPF' ? 'CPF' : r.status === 'OPTANTE' ? 'OPTANTE' : 'NAO_OPTANTE')])}<small>${r.status === 'NAO_CONFIRMADO' ? 'Origem: não confirmado. ' : ''}${esc(r.reason || '')}</small></td>${view === 'lines' ? `${sales?`<td>${esc(r.documentSpecies || 'Não informada')}</td>`:''}${operationCells(r)}` : sales ? `<td>${esc(operationLabels[r.operation] || 'Outras')}</td>` : ''}<td class="purchase-quantity">${view === 'lines' ? esc(r.quantity ?? '—') : number(r.occurrences ?? 1)}</td><td class="numeric">${money(r.reportingCents ?? r.totalCents)}</td>${sales ? '' : `<td class="numeric" data-purchase-considered-cell>${consideredCell(r)}</td>`}${view === 'lines' ? `<td>${esc(r.recipientUf || 'Não informada')}</td><td>${sales ? difalCell(r.difal, r.difalOrigin) : anticipationCell(r.anticipation, r.anticipationOrigin)}</td>` : ''}<td>${r.documentKind === 'CNPJ' || r.cnpj ? date(r.checkedAt) : 'Não se aplica'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="purchase-empty"><h3>Nenhum resultado neste grupo</h3><p>Selecione outro enquadramento para ver os demais dados do relatório.</p></div>';
  const parts = Math.max(1, Math.ceil(d.total / (d.pageSize || 100)));
  $('#purchase-page').textContent = `${page} / ${parts} · ${number(d.total)} ${view === 'lines' ? 'linhas' : 'registros'}`;
  $('#purchase-prev').disabled = page <= 1; $('#purchase-next').disabled = page >= parts;
}
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function downloadPdf() {
  const button = $('#purchase-pdf'), seq = S.seq;
  button.disabled = true; clearError(); $('#purchase-download-status').textContent = 'Gerando o resumo em PDF…';
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), requestTimeoutMs('/api/reports','POST'));
  try {
    const r = await fetch('/api/reports', {method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'pdf', jobId:S.job._id, clientId:S.job.clientId, layout:'summary', status:'ALL', kind:'ALL', part:1}), signal:controller.signal});
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.message || 'Não foi possível gerar o PDF. Confira a função de relatórios.'); }
    const name = r.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] || `maximum_${reportLower}_${S.job._id}.pdf`;
    saveBlob(await r.blob(), name); if (seq === S.seq) $('#purchase-download-status').textContent = 'Resumo PDF gerado com os totais completos.';
  } catch (e) {
    if (seq === S.seq) $('#purchase-download-status').textContent = 'PDF não gerado. Você pode tentar novamente.';
    if (e.name === 'AbortError') throw new Error('A geração do PDF excedeu o tempo de resposta. Tente novamente.');
    throw e;
  } finally { clearTimeout(timeout); button.disabled = false; }
}
async function downloadCsv() {
  const button = $('#purchase-csv'), seq = S.seq; button.disabled = true; clearError();
  try {
    const d = await api(path(`/${S.job._id}/csv`), 'POST', {part:Number($('#purchase-csv-part').value), status:S.status});
    saveBlob(new Blob([d.content], {type:d.mimeType || 'text/csv;charset=utf-8'}), d.fileName);
    if (seq === S.seq) $('#purchase-download-status').textContent = `CSV gerado: parte ${d.part} de ${d.parts}.`;
  } finally { button.disabled = false; }
}
async function downloadRevenueCsv() {
  const button=$('#purchase-revenue-csv'),seq=S.seq;
  button.disabled=true;clearError();$('#purchase-revenue-download-status').textContent='Preparando o fechamento da receita…';
  try {
    const data=await api(path(`/${S.job._id}/revenue-csv`),'POST',{});
    saveBlob(new Blob([data.content],{type:data.mimeType||'text/csv;charset=utf-8'}),data.fileName);
    if(seq===S.seq)$('#purchase-revenue-download-status').textContent='Fechamento da receita exportado.';
  } catch(cause) {
    if(seq===S.seq)$('#purchase-revenue-download-status').textContent='Não foi possível exportar o fechamento. Tente novamente.';
    throw cause;
  } finally {button.disabled=false;}
}
async function boot() {
  try {
    if (!['PURCHASES','SALES'].includes(reportType)) throw new Error('Tipo de relatório inválido. Selecione Compras ou Vendas na geração.');
    document.title = `${reportName} · Maximum CNPJ`;
    $('.crumb').textContent = `Maximum CNPJ / ${reportName}`;
    $('.page-heading .eyebrow').textContent = `${reportName.toUpperCase()} · SIMPLES NACIONAL`;
    $('.page-heading h1').textContent = guided ? `Vamos ler suas ${reportLower}.` : sales ? 'Para quem sua empresa vende?' : 'De quem sua empresa compra?';
    $('.page-heading p').textContent = guided ? 'Um arquivo por etapa, com os resultados organizados para você.' : `Selecione uma empresa e descubra a participação de cada enquadramento nas suas ${reportLower}.`;
    S.user = (await api('/api/auth/session')).user;
    if (!S.user || S.user.mustChangePassword) {
      $('#purchase-app').innerHTML = `<section class="card stack"><h2>${S.user?.mustChangePassword ? 'Redefina sua senha para continuar' : 'Entre para continuar'}</h2><p>${S.user?.mustChangePassword ? 'A senha inicial precisa ser alterada antes de consultar empresas e relatórios.' : `O módulo de ${reportLower} usa a mesma conta e sessão do painel.`}</p><a href="/" class="report-links">Acessar painel</a></section>`; return;
    }
    const query = new URLSearchParams(location.search), jobId = query.get('job'), client = query.get('client');
    S.generation = query.get('generation');
    if (S.generation && !/^[a-f0-9-]{36}$/i.test(S.generation)) throw new Error('Identificação da geração inválida.');
    if (guided && (!S.generation || !client)) throw new Error('Selecione a empresa em Iniciar para abrir esta etapa.');
    const analysisId=query.get('analysis');
    if(analysisId){
      if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(analysisId)||!client||!S.generation)throw new Error('Abra os documentos pelo setor Fiscal da análise.');
      const linked=(await api('/api/v4/analyses/'+encodeURIComponent(analysisId))).analysis;
      if(linked?.id!==analysisId||linked.clientId!==client||linked.fiscal?.data?.generationId!==S.generation)throw new Error('Estes documentos não correspondem à empresa e à análise selecionadas. Volte ao setor Fiscal.');
      S.analysis=linked;
    }
    mountNavigation(S.user,S.generation ? 'start' : 'history');
    S.clients = (await api('/api/v4/clients')).items; shell();
    let selected = client, loadedJob = null;
    if (jobId && /^[a-f0-9-]{36}$/i.test(jobId)) {
      const job = await api(path('/' + encodeURIComponent(jobId)));
      if (guided && job.clientId !== client) throw new Error('Este relatório não pertence à empresa selecionada.');
      selected = job.clientId; if (S.generation && job.generationId !== S.generation) throw new Error('Este relatório não pertence à geração selecionada.');
      loadedJob = job;
    }
    if (S.generation) {
      const generation = await api('/api/v4/generations/' + encodeURIComponent(S.generation));
      S.generationDetails = generation;
      if (!generation.companies.some(c => c.clientId === selected)) throw new Error('A empresa não pertence a esta geração. Abra a geração pelo Histórico.');
      if (guided && !(generation.requiredReports || ['PURCHASES']).includes(reportType)) throw new Error('Este tipo de relatório não foi selecionado nesta geração. Abra a geração para incluí-lo.');
      if (writable() && !(generation.requiredReports || ['PURCHASES']).includes(reportType)) {
        $('#purchase-import').insertAdjacentHTML('afterbegin', `<div class="warning info">Ao confirmar esta importação, ${reportLower} será incluído para todas as empresas desta geração. O PDF completo ficará disponível quando todos os relatórios estiverem concluídos.</div>`);
      }
    }
    if (selected && S.clients.some(c => c._id === selected)) {
      $('#purchase-company').value = selected; await companyChanged();
      const linkedCompany = S.generationDetails?.companies.find(item => item.clientId === selected);
      const currentJob = jobId || (guided ? sales ? linkedCompany?.salesJobId : linkedCompany?.purchaseJobId : null);
      if (currentJob && /^[a-f0-9-]{36}$/i.test(currentJob)) await openJob(currentJob, writable() && (guided || query.get('auto') === '1'), loadedJob);
    }
  } catch (e) {
    error(e);
    if(e.status===404&&/^\/api\/v4\/(?:generations|purchases|sales)\//.test(e.resource||'')){
      $('#purchase-app').innerHTML=`<section class="card stack" id="purchase-unavailable"><h2>Relatórios indisponíveis</h2><p>Este link aponta para uma geração ou um relatório que não está disponível. ${S.analysis?'Volte ao Fiscal desta empresa para preparar uma nova importação de entradas e saídas.':'Abra o histórico para escolher um relatório disponível.'}</p>${S.analysis?`<a class="report-links primary" href="/analyses.html?${new URLSearchParams({id:S.analysis.id,sector:'fiscal',step:'documents'})}">Voltar ao Fiscal da empresa</a>`:''}<a class="report-links" href="/generations.html?view=history">Abrir histórico de relatórios</a></section>`;
    }
  }
}
// Expand financial details while printing, preserving the separate source audit.
const printDetails=[];
window.addEventListener('beforeprint',()=>{
  document.querySelectorAll('#purchase-report-view details:not([open]):not(.purchase-tax-origin):not(.purchase-tax-line-origin)').forEach(detail=>{
    printDetails.push(detail);detail.open=true;
  });
});
window.addEventListener('afterprint',()=>{for(const detail of printDetails.splice(0))detail.open=false;});
window.addEventListener('beforeunload', e => { if (S.busy || S.pending) { e.preventDefault(); e.returnValue = ''; } });
boot();
