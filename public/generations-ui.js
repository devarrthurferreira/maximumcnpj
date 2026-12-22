import {requestTimeoutMs} from './dre-request-timing.js?fiscal=0.77.18-1m';
import {addCompanyDreButton} from './company-dre.js';
import {mountNavigation,icon} from './navigation.js';
import {defaultDifalPolicy,parseDifalPolicy} from './simulator-engine.js';
import {difalDirectionSelection} from './difal-policy.js';
import {renderRevenueReconciliation,renderSalesRevenue} from './revenue-reconciliation-view.js';
const $=q=>document.querySelector(q),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const n=v=>Number(v||0).toLocaleString('pt-BR'),dt=v=>v?new Date(v).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'—';
const S={user:null,clients:[],selected:new Set(),generation:null,analysis:null,page:1,seq:0,busy:false,pendingId:null,pendingClientIds:null,reports:new Set(['PURCHASES','SALES']),pendingReports:null,difalPolicies:new Map(),difalExpanded:new Set(),pendingDifalPolicies:null,historyItems:[],historySearch:new URLSearchParams(location.search).get('search')?.trim().slice(0,100)||'',deleteTarget:null,deleteTrigger:null,deleting:false,revenueObserver:null};
const DIFAL_REGIMES=[['pure','Simples puro'],['hybrid','Simples híbrido']];
const DIFAL_OPERATIONS=[['entry','DIFAL de entrada','Compras · antecipação de ICMS'],['exit','DIFAL de saída','Desativado · R$ 0,00']];
function companyDifalPolicy(clientId){
 if(!S.difalPolicies.has(clientId))S.difalPolicies.set(clientId,defaultDifalPolicy());
 return S.difalPolicies.get(clientId);
}
function difalChoices(clientId=''){
 const prefix=clientId?`${esc(clientId)}-`:'';
 return `<section class="generation-difal-options" aria-labelledby="generation-difal-heading-${prefix}"><h2 id="generation-difal-heading-${prefix}">DIFAL nos cenários</h2><p>Deseja gerar DIFAL para o Simples puro, híbrido ou ambos? Escolha se deseja a antecipação de compras em cada cenário. A etapa Fiscal permite incluir as vendas elegíveis no Lucro Presumido e no Lucro Real. Para não incluir DIFAL, desmarque o cenário.</p><fieldset class="generation-difal-choices"><legend class="sr-only">Cenários com DIFAL</legend>${DIFAL_REGIMES.map(([id,name])=>`<article class="generation-difal-scenario"><label class="generation-difal-target" for="generation-difal-${prefix}${id}"><input type="checkbox" id="generation-difal-${prefix}${id}" data-generation-difal-client="${esc(clientId)}" data-generation-difal-regime="${id}" checked aria-label="Incluir DIFAL no ${name}"><strong>${name}</strong></label><fieldset class="generation-difal-operations"><legend>Onde incluir no ${name}?</legend>${DIFAL_OPERATIONS.map(([operation,label,description])=>`<label for="generation-difal-${operation}-${prefix}${id}"><input type="checkbox" id="generation-difal-${operation}-${prefix}${id}" data-generation-difal-client="${esc(clientId)}" data-generation-difal-operation-regime="${id}" data-generation-difal-operation="${operation}" ${operation==='entry'?'checked':'disabled'} aria-label="${label} no ${name}"><span><strong>${label}</strong><small>${description}</small></span></label>`).join('')}</fieldset></article>`).join('')}</fieldset><p class="generation-difal-note">Nesta simulação, somente o DIFAL de entrada pode ser incluído no Simples puro e híbrido. Não possui DIFAL de saída. Os valores ficam zerados nos meses com RBT12 a partir de R$ 3,6 milhões ou ICMS fora do DAS, mesmo com as opções marcadas. Você poderá revisar a escolha no simulador.</p></section>`;
}
function restoreCompanyDifal(){
 document.querySelectorAll('[data-generation-difal-regime]').forEach(input=>{
  const clientId=input.dataset.generationDifalClient||[...S.selected][0];
  input.checked=companyDifalPolicy(clientId).enabled[input.dataset.generationDifalRegime];input.disabled=S.busy||!!S.pendingId;
  input.onchange=()=>{if(S.busy||S.pendingId)return;companyDifalPolicy(clientId).enabled[input.dataset.generationDifalRegime]=input.checked;restoreCompanyDifal();};
 });
 document.querySelectorAll('[data-generation-difal-operation]').forEach(input=>{
  const clientId=input.dataset.generationDifalClient||[...S.selected][0],policy=companyDifalPolicy(clientId),regime=input.dataset.generationDifalOperationRegime,operation=input.dataset.generationDifalOperation;
  input.checked=operation==='entry'&&policy.operations[regime].entry;input.disabled=operation==='exit'||S.busy||!!S.pendingId||!policy.enabled[regime];
  input.onchange=()=>{if(operation==='exit'||S.busy||S.pendingId||!policy.enabled[regime])return;policy.operations[regime].entry=input.checked;};
 });
}
function drawMultipleDifal(){
 const host=$('#generation-company-difal');if(!host)return;
 host.hidden=!S.selected.size;
 host.innerHTML=S.selected.size?`<h2>DIFAL das empresas selecionadas</h2><p class="hint">Confira as opções de cada empresa antes de continuar. As escolhas ficam salvas nesta geração.</p>${[...S.selected].map(clientId=>{
  const company=S.clients.find(item=>item._id===clientId);
  return `<details class="generation-company-difal" data-company-difal="${esc(clientId)}" ${S.difalExpanded.has(clientId)?'open':''}><summary>${esc(company?.code||'—')} · ${esc(company?.name||'Empresa')}</summary>${difalChoices(clientId)}</details>`;
 }).join('')}`:'';
 host.querySelectorAll('[data-company-difal]').forEach(panel=>panel.ontoggle=()=>{panel.open?S.difalExpanded.add(panel.dataset.companyDifal):S.difalExpanded.delete(panel.dataset.companyDifal);});
 restoreCompanyDifal();
}
const writable=()=>['admin','operator'].includes(S.user?.role);
const errors=e=>{$('#generation-error').textContent=e.message||String(e);};
function clearError(){$('#generation-error').textContent='';}
async function api(path,method='GET',body){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),requestTimeoutMs(path,method));try{const r=await fetch(path,{method,credentials:'same-origin',headers:method==='GET'?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:controller.signal});const d=await r.json().catch(()=>null);if(!r.ok){const error=new Error(r.status===401?'Sua sessão expirou. Acesse o painel para entrar novamente.':d?.message||'Não foi possível concluir a operação.');error.status=r.status;throw error;}if(!d)throw new Error('O servidor retornou uma resposta incompleta. Tente novamente.');return d;}catch(e){if(e.name==='AbortError')throw new Error(method==='DELETE'?'O servidor demorou a confirmar a exclusão. Tente novamente para conferir o mesmo registro.':'O servidor demorou a responder. Tente novamente; o progresso salvo será preservado.');throw e;}finally{clearTimeout(timer);}}
function heading(title,description,eyebrow='GERAÇÃO · RELATÓRIOS'){$('#generation-heading').innerHTML=`<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${description}</p></div></div>`;}
function stepper(current){return `<div class="generation-steps" aria-label="Etapas da geração">${(S.analysis?['Empresa','Entradas e saídas','Conferir Fiscal','Gerar análise']:['Selecionar empresas','Ler compras e vendas','Conferir resultados','Abrir simulador']).map((x,i)=>`<div class="${i===current?'current':i<current?'complete':''}"><span>${i<current?'✓':i+1}</span>${x}</div>`).join('')}</div>`;}
function start(){
 if(new URLSearchParams(location.search).get('multiple')==='1'){startMultiple();return;}
 document.body.classList.add('generation-guided-start');
 heading('Nova geração','Escolha a empresa e os relatórios para começar.','RELATÓRIOS');
 $('#generation-app').innerHTML=`<section class="card generation-start-card"><div class="generation-start-step">01 · EMPRESA</div><h2>Qual empresa vamos analisar?</h2><p class="generation-field-help">Use o código do cadastro, a razão social ou o CNPJ.</p><label class="generation-search" for="generation-search">Número, nome ou CNPJ da empresa<input id="generation-search" type="search" placeholder="Buscar empresa…" autocomplete="off" aria-describedby="generation-found" aria-controls="generation-company-list" autofocus></label><p id="generation-found" class="hint" role="status" aria-live="polite"></p><div id="generation-company-list" class="generation-guided-companies"></div><div class="generation-start-links"><a href="/generations.html?view=history">Retomar pelo Histórico</a><a href="/generations.html?multiple=1">Selecionar várias empresas</a></div></section>
 <dialog id="generation-reports-dialog" class="generation-reports-dialog" aria-labelledby="generation-reports-heading" aria-describedby="generation-reports-description"><div class="generation-start-step">02 · OPÇÕES DA EMPRESA</div><p id="generation-reports-company" class="generation-reports-company"></p>${difalChoices()}<h2 id="generation-reports-heading">Quais relatórios serão incluídos?</h2><p id="generation-reports-description">Compras e vendas preenchem o simulador. Você também pode gerar somente um dos relatórios.</p><fieldset class="generation-report-choices"><legend class="sr-only">Relatórios da empresa</legend><label><input type="checkbox" data-guided-report value="PURCHASES" checked><span><strong>Compras</strong><small>Valores dentro e fora do Simples</small></span></label><label><input type="checkbox" data-guided-report value="SALES" checked><span><strong>Vendas</strong><small>Optantes, não optantes e CPFs</small></span></label></fieldset><p id="generation-reports-summary" class="generation-selection-summary" role="status" aria-live="polite"></p><p id="generation-reports-error" role="alert"></p><p id="generation-reports-status" role="status" aria-live="polite"></p><div class="generation-reports-actions"><button type="button" id="generation-reports-back">Trocar empresa</button><button type="button" id="generation-create" class="primary">Confirmar e continuar</button></div></dialog>`;
 $('#generation-search').oninput=drawStartCompanies;
 const dialog=$('#generation-reports-dialog');
 $('#generation-reports-back').onclick=()=>{if(S.busy)return;if(S.pendingId)location.href='/generations.html?view=history';else dialog.close();};
 dialog.addEventListener('cancel',event=>{if(S.busy||S.pendingId)event.preventDefault();});
 dialog.addEventListener('close',()=>{if(S.startTrigger?.isConnected)S.startTrigger.focus({preventScroll:true});});
 document.querySelectorAll('[data-guided-report]').forEach(input=>input.onchange=()=>{input.checked?S.reports.add(input.value):S.reports.delete(input.value);updateReportSelection();});
 $('#generation-create').onclick=()=>void createGuided();updateReportSelection();drawStartCompanies();$('#generation-search').focus();
}
function updateReportSelection(){
 const count=S.reports.size;
 $('#generation-create').disabled=!count||S.busy;
 $('#generation-reports-summary').textContent=count===2?'2 relatórios selecionados · compras e vendas liberam o simulador.':count===1?'1 relatório selecionado · você poderá concluí-lo sem gerar uma simulação.':'Selecione pelo menos um relatório para continuar.';
}
function resetPendingGeneration(){S.pendingId=null;S.pendingClientIds=null;S.pendingReports=null;S.pendingDifalPolicies=null;}
function isRejectedGeneration(error){return [400,404,422].includes(error.status);}
function drawStartCompanies(){
 const query=$('#generation-search').value.trim(),items=query?visibleCompanies():[],shown=items.slice(0,20);
 $('#generation-found').textContent=query?(items.length>20?`${n(items.length)} empresas encontradas. Refine a busca para ver as demais.`:`${n(items.length)} empresa(s) encontrada(s)`):'Busque uma empresa para ver os resultados.';
 $('#generation-company-list').innerHTML=shown.map(c=>`<button type="button" class="generation-company-pick" data-select-company="${esc(c._id)}"><span class="generation-company-code">${esc(c.code||'—')}</span><span><strong>${esc(c.name)}</strong><small>${esc(c.cnpj||'CNPJ não informado')}</small></span><span aria-hidden="true">→</span></button>`).join('')||(query?'<div class="generation-search-empty">Nenhuma empresa encontrada. Tente outro número, nome ou CNPJ.</div>':'<div class="generation-search-empty"><span aria-hidden="true">⌕</span><strong>Encontre sua empresa</strong><p>Os resultados aparecem enquanto você digita.</p></div>');
 document.querySelectorAll('[data-select-company]').forEach(button=>button.onclick=()=>{
  if(S.busy||S.pendingId)return;
  const company=S.clients.find(c=>c._id===button.dataset.selectCompany);if(!company)return;
  S.selected=new Set([company._id]);S.startTrigger=button;
  $('#generation-reports-company').textContent=`${company.code||'—'} · ${company.name}`;
  $('#generation-reports-error').textContent='';$('#generation-reports-status').textContent='';
  restoreCompanyDifal();$('#generation-reports-dialog').showModal();$('#generation-reports-dialog').scrollTop=0;$('#generation-difal-pure').focus({preventScroll:true});
 });
}
function firstReportUrl(generation){
 const company=generation.companies?.[0],client=company?.clientId||S.pendingClientIds?.[0]||[...S.selected][0];
 const type=(generation.requiredReports||S.pendingReports||[...S.reports]).includes('PURCHASES')?'PURCHASES':'SALES';
 return '/purchases.html?'+new URLSearchParams({generation:generation._id,client,guided:'1',...(type==='SALES'?{type}:{} )});
}
async function createGuided(){
 if(S.busy||!S.selected.size||!S.reports.size)return;
 S.busy=true;S.pendingId??=crypto.randomUUID();S.pendingClientIds??=[...S.selected];S.pendingReports??=['PURCHASES','SALES'].filter(type=>S.reports.has(type));
 S.pendingDifalPolicies??=S.pendingClientIds.map(clientId=>({clientId,difalPolicy:parseDifalPolicy(companyDifalPolicy(clientId))}));
 const button=$('#generation-create');button.disabled=true;button.textContent='Preparando…';$('#generation-reports-back').disabled=true;
 document.querySelectorAll('[data-guided-report],[data-generation-difal-regime],[data-generation-difal-operation]').forEach(input=>input.disabled=true);
 $('#generation-reports-error').textContent='';$('#generation-reports-status').textContent='Preparando o envio dos relatórios…';$('#generation-reports-dialog').setAttribute('aria-busy','true');
 try{
  const generation=await api('/api/v4/generations','POST',{generationId:S.pendingId,clientIds:S.pendingClientIds,requiredReports:S.pendingReports,companyDifalPolicies:S.pendingDifalPolicies});
  location.href=firstReportUrl(generation);
 }catch(error){
  $('#generation-reports-error').textContent=error.message;
  const rejected=isRejectedGeneration(error);
  if(rejected){resetPendingGeneration();document.querySelectorAll('[data-guided-report]').forEach(input=>input.disabled=false);}
  $('#generation-reports-status').textContent=rejected?'Revise os relatórios ou escolha outra empresa para continuar.':'Tente novamente para retomar a mesma geração.';
  button.disabled=false;button.textContent=rejected?'Confirmar e continuar':'Tentar novamente';
  $('#generation-reports-back').disabled=false;$('#generation-reports-back').textContent=rejected?'Trocar empresa':'Voltar ao Histórico';
 }
 finally{S.busy=false;restoreCompanyDifal();$('#generation-reports-dialog').setAttribute('aria-busy','false');}
}
function startMultiple(){
 heading('Tudo começa pelas empresas.','Selecione as empresas, leia os arquivos de compras e vendas e abra a simulação com os valores preenchidos.');
 $('#generation-app').innerHTML=stepper(0)+`<section class="card generation-selector"><div class="generation-section-title"><div><h2>Quais empresas vamos analisar?</h2><p class="hint mt">Busque pelo nome ou código e selecione até 50 empresas por geração.</p></div><span id="generation-selection-count" class="badge">0 selecionadas</span></div><label class="generation-search">Buscar empresas<input id="generation-search" type="search" placeholder="Digite código, nome ou CNPJ" autocomplete="off"></label><div class="generation-selection-actions"><button id="generation-select-visible">Selecionar resultados</button><button id="generation-clear">Limpar seleção</button><span id="generation-found" class="hint"></span></div><div id="generation-company-list" class="generation-company-list"></div><section id="generation-company-difal" class="generation-company-difal-list" hidden></section><fieldset class="generation-report-types"><legend>Quais relatórios serão incluídos?</legend><p class="hint">Para preencher o simulador, mantenha Compras e Vendas selecionados. Você também pode gerar um relatório isolado; a simulação será liberada após concluir os dois arquivos da mesma empresa.</p><div><label><input type="checkbox" data-report-choice value="PURCHASES" checked> Compras</label><label><input type="checkbox" data-report-choice value="SALES" checked> Vendas</label></div></fieldset><div class="generation-create-bar"><div><strong id="generation-selection-label">Selecione as empresas para continuar</strong><p class="hint mt">Depois, importe compras e vendas, confira os resultados e continue para o simulador. Seu progresso fica salvo no Histórico.</p></div><button id="generation-create" class="primary" disabled>Continuar com as empresas</button></div></section><div class="generation-footnote"><span>Compras disponível</span><span>Vendas disponível</span><a href="/generations.html?view=history">Retomar uma geração existente →</a></div>`;
 document.querySelectorAll('[data-report-choice]').forEach(input=>input.onchange=()=>{input.checked?S.reports.add(input.value):S.reports.delete(input.value);drawCompanies();});
 $('#generation-search').oninput=drawCompanies;$('#generation-select-visible').onclick=()=>{visibleCompanies().forEach(c=>{if(S.selected.size<50)S.selected.add(c._id);});if(S.selected.size&&!S.difalExpanded.size)S.difalExpanded.add([...S.selected][0]);if(visibleCompanies().length>50)$('#toast').textContent='Limite de 50 empresas por geração. Os primeiros resultados disponíveis foram selecionados.';drawCompanies();};$('#generation-clear').onclick=()=>{S.selected.clear();S.difalExpanded.clear();drawCompanies();};$('#generation-create').onclick=()=>create().catch(errors);drawCompanies();
}
const fold=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
function visibleCompanies(){const search=fold($('#generation-search').value.trim()),digits=/^[\d.\/\-\s]+$/.test(search)?search.replace(/\D/g,''):'';return S.clients.filter(c=>c.active!==false&&(fold(`${c.code} ${c.name} ${c.cnpj||''}`).includes(search)||(digits&&String(c.cnpj||'').replace(/\D/g,'').includes(digits))));}
function drawCompanies(){const items=visibleCompanies();$('#generation-company-list').innerHTML=items.length?items.map(c=>`<label class="generation-company-option ${S.selected.has(c._id)?'selected':''}"><input type="checkbox" value="${esc(c._id)}" ${S.selected.has(c._id)?'checked':''} ${S.busy||S.pendingId?'disabled':''}><span class="generation-company-code">${esc(c.code||'—')}</span><span><strong>${esc(c.name)}</strong><small>${esc(c.cnpj||'Código da empresa: '+(c.code||'não informado'))}</small></span></label>`).join(''):'<div class="purchase-empty"><h3>Nenhuma empresa encontrada</h3><p>Experimente outro nome ou código.</p></div>';
 $('#generation-found').textContent=`${n(items.length)} empresas encontradas`;$('#generation-selection-count').textContent=`${n(S.selected.size)} selecionada(s)`;$('#generation-selection-label').textContent=S.selected.size?`${n(S.selected.size)} empresa(s) pronta(s) para adicionar relatórios`:'Selecione as empresas para continuar';$('#generation-create').disabled=!S.selected.size||!S.reports.size||S.busy;document.querySelectorAll('[data-report-choice]').forEach(input=>input.disabled=S.busy||!!S.pendingId);
 $('#generation-company-list').querySelectorAll('input').forEach(c=>c.onchange=()=>{if(c.checked&&S.selected.size>=50){$('#toast').textContent='Selecione no máximo 50 empresas por geração.';}else{if(c.checked){S.selected.add(c.value);S.difalExpanded.add(c.value);}else{S.selected.delete(c.value);S.difalExpanded.delete(c.value);}}drawCompanies();});
 drawMultipleDifal();
}
async function create(){if(!S.selected.size||!S.reports.size||S.busy)return;S.busy=true;S.pendingId??=crypto.randomUUID();S.pendingClientIds??=[...S.selected];S.pendingReports??=['PURCHASES','SALES'].filter(type=>S.reports.has(type));S.pendingDifalPolicies??=S.pendingClientIds.map(clientId=>({clientId,difalPolicy:parseDifalPolicy(companyDifalPolicy(clientId))}));clearError();drawCompanies();$('#generation-create').textContent='Preparando geração…';$('#generation-search').disabled=true;$('#generation-select-visible').disabled=true;$('#generation-clear').disabled=true;
 try{const d=await api('/api/v4/generations','POST',{generationId:S.pendingId,clientIds:S.pendingClientIds,requiredReports:S.pendingReports,companyDifalPolicies:S.pendingDifalPolicies});resetPendingGeneration();location.href='/generations.html?id='+encodeURIComponent(d._id);}catch(error){if(isRejectedGeneration(error))resetPendingGeneration();throw error;}finally{S.busy=false;drawCompanies();$('#generation-create').textContent=S.pendingId?'Tentar novamente':'Continuar com as empresas';$('#generation-search').disabled=!!S.pendingId;$('#generation-select-visible').disabled=!!S.pendingId;$('#generation-clear').disabled=!!S.pendingId;}}
const statusLabel=g=>g.status==='COMPLETED'?'Concluída':`${n(g.completedCount)} de ${n(g.companyCount)} empresas concluídas`;
const trashIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6"/></svg>';
const deleteButton=g=>writable()&&!S.analysis?`<button type="button" class="generation-delete" data-delete-generation="${esc(g._id)}" aria-label="Excluir geração definitivamente">${trashIcon}Excluir</button>`:'';
function historyRow(g){
 const companies=g.companies||[];
 const shown=g.matchingClientIds?companies.filter(company=>g.matchingClientIds.includes(company.clientId)):companies.slice(0,2);
 const names=shown.map(c=>esc((c.code||'—')+' · '+c.name)).join(' · ')||'Geração de relatórios';
 const remaining=g.companyCount-shown.length;
 return `<article class="generation-history-row" data-generation-id="${esc(g._id)}">
   <a class="generation-history-item" href="/generations.html?id=${encodeURIComponent(g._id)}">
     <div class="generation-history-icon ${g.status==='COMPLETED'?'is-complete':''}" aria-hidden="true">${icon(g.status==='COMPLETED'?'report':'history')}</div>
     <div><strong>${names}${remaining>0?' e mais '+n(remaining):''}</strong>
       <small>${dt(g.createdAt)} · ${n(g.companyCount)} empresa(s) · ${requiredReports(g).map(type=>reportLabels[type]).join(' + ')}</small>
       <span class="generation-state ${g.status==='COMPLETED'?'complete':''}">${statusLabel(g)}</span></div>
     <span aria-hidden="true">→</span></a>${deleteButton(g)}</article>`;
}
function sectorReportUrl(search){
 return '/analyses.html?'+new URLSearchParams({view:'preenchimento',...(search?{search}:{})});
}
function mountHistory(){
 heading('Central de relatórios','Encontre os documentos de cada empresa, acompanhe as leituras e abra os relatórios para conferência.','RELATÓRIOS · HISTÓRICO COMPLETO');
 $('.crumb').textContent='Maximum CNPJ / Relatórios';
 $('#generation-app').innerHTML=`<nav class="generation-history-tabs" aria-label="Tipos de histórico">
   <span class="active" aria-current="page">Relatórios fiscais</span><a id="history-sector-link" href="${esc(sectorReportUrl(S.historySearch))}">Preenchimento por setor</a>
   <a href="/simulations.html">Versões salvas</a><a href="/purchases.html">Compras anteriores</a><a href="/purchases.html?type=SALES">Vendas anteriores</a><a href="/#history">Consultas anteriores</a></nav>
   <form id="generation-history-search" class="generation-history-search" role="search" aria-label="Empresas nos relatórios">
     <label for="history-company">Pesquisar empresa<input id="history-company" type="search" maxlength="100" placeholder="Nome, código ou CNPJ" value="${esc(S.historySearch)}"></label>
     <button class="primary" type="submit">Buscar</button><button id="history-clear" type="button">Limpar</button></form>
   <div id="generation-history-results"></div>`;
 const input=$('#history-company');
 input.oninput=()=>{$('#history-sector-link').href=sectorReportUrl(input.value.trim());};
 $('#generation-history-search').onsubmit=event=>{
   event.preventDefault();S.historySearch=input.value.trim();history(1).catch(errors);
 };
 $('#history-clear').onclick=()=>{input.value='';S.historySearch='';$('#history-sector-link').href=sectorReportUrl('');input.focus();history(1).catch(errors);};
}
async function history(page=1,focusAfter=false){
 clearError();document.body.classList.add('generation-history-page');S.revenueObserver?.disconnect();
 if(!$('#generation-history-search'))mountHistory();
 const results=$('#generation-history-results'),ticket=++S.seq,search=S.historySearch;
 const params=new URLSearchParams({page,...(search?{search}:{})});
 window.history.replaceState(null,'','/generations.html?view=history&'+params);
 results.innerHTML='<div class="initial" role="status">Carregando suas gerações…</div>';
 let d;
 try{d=await api('/api/v4/generations?'+params);}
 catch(error){
   if(ticket!==S.seq)return;
   errors(error);results.innerHTML='<button type="button">Tentar novamente</button>';
   results.querySelector('button').onclick=()=>history(page,focusAfter).catch(errors);return;
 }
 if(ticket!==S.seq)return;
 const totalPages=Math.max(1,Math.ceil(d.total/(d.pageSize||20)));
 if(page>totalPages)return history(totalPages,focusAfter);
 S.page=page;S.historyItems=d.items;
 const empty=search?`<div class="purchase-empty"><h3>Nenhuma geração encontrada para esta empresa</h3>
   <p>Confira o nome, o código ou o CNPJ. Empresas sem geração também aparecem no preenchimento por setor.</p>
   <a class="report-links" href="${esc(sectorReportUrl(search))}">Consultar preenchimento por setor →</a></div>`:
   '<div class="purchase-empty"><h3>O histórico começa na primeira geração</h3><p>Selecione suas empresas e adicione os relatórios de compras e vendas.</p><a class="report-links" href="/generations.html">Iniciar agora →</a></div>';
 results.innerHTML=`<dl class="generation-history-summary" aria-label="Resumo dos relatórios">
   <div><dt>${search?'Gerações encontradas':'Gerações no histórico'}</dt><dd>${n(d.total)}</dd><small>${search?'Na pesquisa por empresa':'Todos os registros salvos'}</small></div>
   <div><dt>Concluídas nesta página</dt><dd>${n(d.items.filter(g=>g.status==='COMPLETED').length)}</dd><small>Disponíveis para conferência</small></div>
   <div><dt>Em preparação nesta página</dt><dd>${n(d.items.filter(g=>g.status!=='COMPLETED').length)}</dd><small>Retome de onde parou</small></div></dl>
   <section class="card generation-history-panel"><div class="generation-section-title"><div><h2 id="generation-history-title" tabindex="-1">Gerações salvas</h2>
   <p class="hint mt" role="status">${search?esc(search)+' · '+n(d.total)+' no histórico · ':''}Mais recentes primeiro · ${n(d.items.length)} nesta página</p></div>
   ${writable()?'<a class="primary report-links" href="/generations.html">Iniciar geração</a>':''}</div>
   ${d.items.length?`<div class="generation-history-list">${d.items.map(historyRow).join('')}</div>`:empty}
   <div class="pagination"><button id="generation-prev" ${page<=1?'disabled':''}>Anterior</button><span>${page} / ${totalPages}</span>
   <button id="generation-next" ${page>=totalPages?'disabled':''}>Próxima</button></div></section>`;
 $('#generation-prev').onclick=()=>history(page-1).catch(errors);$('#generation-next').onclick=()=>history(page+1).catch(errors);
 results.querySelectorAll('[data-delete-generation]').forEach(button=>button.onclick=()=>openDelete(S.historyItems.find(g=>g._id===button.dataset.deleteGeneration),button));
 if(focusAfter)$('#generation-history-title').focus({preventScroll:true});
}
function setupDelete(){
 const dialog=$('#delete-generation-dialog');
 $('#delete-generation-cancel').onclick=()=>{if(!S.deleting)dialog.close();};
 $('#delete-generation-confirm').onclick=()=>void confirmDelete();
 dialog.addEventListener('cancel',event=>{if(S.deleting)event.preventDefault();});
 dialog.addEventListener('close',()=>{S.deleteTarget=null;if(S.deleteTrigger?.isConnected)S.deleteTrigger.focus({preventScroll:true});S.deleteTrigger=null;});
}
function openDelete(g,trigger){
 if(!g||!writable()||S.deleting)return;S.deleteTarget=g;S.deleteTrigger=trigger;
 $('#delete-generation-target').textContent=g.companies.map(c=>(c.code||'—')+' · '+c.name).join('\n')+'\nCriada em '+dt(g.createdAt);
 $('#delete-generation-error').textContent='';$('#delete-generation-status').textContent='';
 $('#delete-generation-dialog').showModal();$('#delete-generation-cancel').focus();
}
function setDeleting(value){
 S.deleting=value;$('#delete-generation-confirm').disabled=value;$('#delete-generation-cancel').disabled=value;
 $('#delete-generation-confirm').textContent=value?'Excluindo…':'Excluir definitivamente';
 $('#delete-generation-dialog').setAttribute('aria-busy',String(value));
}
async function confirmDelete(){
 const g=S.deleteTarget;if(!g||S.deleting||!writable())return;
 setDeleting(true);$('#delete-generation-error').textContent='';$('#delete-generation-status').textContent='Excluindo a geração e seus relatórios…';
 try{const result=await api('/api/v4/generations/'+encodeURIComponent(g._id),'DELETE',{});if(result.deleted!==true||result.id!==g._id)throw new Error('A exclusão não foi confirmada. Tente novamente.');}
 catch(error){$('#delete-generation-error').textContent=error.message;$('#delete-generation-status').textContent='';return;}
 finally{setDeleting(false);}
 $('#delete-generation-dialog').close();S.generation=null;$('#generation-feedback').textContent='Geração e relatórios vinculados excluídos definitivamente.';
 try{await history(S.page,true);}catch(error){errors(error);$('#generation-app').innerHTML='<section class="card"><p>A exclusão foi concluída. Atualize para carregar o histórico.</p><button type="button" id="generation-history-retry">Atualizar histórico</button></section>';$('#generation-history-retry').onclick=()=>history(S.page,true).catch(errors);}
}
const reportLabels={PURCHASES:'Compras',SALES:'Vendas'};
const requiredReports=g=>g.requiredReports||['PURCHASES'];
function reportUrl(g,c,type){const jobId=type==='SALES'?c.salesJobId:c.purchaseJobId;return '/purchases.html?'+new URLSearchParams({generation:g._id,client:c.clientId,...(requiredReports(g).includes(type)?{guided:'1'}:{}),...(type==='SALES'?{type}:{}),...(jobId?{job:jobId}:{}),...(S.analysis?.clientId===c.clientId?{analysis:S.analysis.id}:{})});}
async function detail(id){clearError();document.body.classList.remove('generation-history-page');S.revenueObserver?.disconnect();const ticket=++S.seq;heading(S.analysis?'Relatórios fiscais da análise':'Uma geração. Todas as empresas.',S.analysis?'Confira os documentos desta empresa e volte ao Fiscal para concluir o setor. A análise depende também do trabalho Contábil.':'1. Importe compras. 2. Importe vendas. 3. Confira os valores. O botão do simulador aparece abaixo de cada empresa quando as duas leituras terminarem.');$('#generation-app').innerHTML='<div class="initial">Conferindo relatórios da geração…</div>';S.generation=null;let g;
 try{g=await api('/api/v4/generations/'+encodeURIComponent(id));}catch(error){
  if(ticket!==S.seq)return;
  if(error.status!==404)throw error;
  errors(error);heading('Relatórios indisponíveis','Este link aponta para uma geração que não está disponível.');
  $('#generation-app').innerHTML=`<section class="card stack" id="generation-unavailable"><h2>Retome o trabalho pela empresa</h2><p>${S.analysis?'As informações já salvas na análise continuam preservadas. Volte ao Fiscal para preparar uma nova importação de entradas e saídas.':'Abra o histórico para escolher uma geração disponível.'}</p>${S.analysis?`<a class="report-links primary" href="${analysisReturnUrl()}&step=documents">Voltar ao Fiscal da empresa</a>`:''}<a class="report-links" href="/generations.html?view=history">Abrir histórico de relatórios</a><button type="button" id="generation-retry-unavailable">Conferir novamente</button></section>`;
  $('#generation-retry-unavailable').onclick=()=>detail(id).catch(errors);return;
 }
 if(ticket!==S.seq)return;S.generation=g;
 const complete=g.status==='COMPLETED',parts=Math.max(1,Math.ceil(g.companyCount/10));
 $('#generation-app').innerHTML=`<div class="generation-back"><a href="${S.analysis?analysisReturnUrl():'/generations.html?view=history'}">${S.analysis?'← Voltar ao Fiscal da análise':'← Histórico de gerações'}</a><div class="generation-toolbar"><button id="generation-refresh">Atualizar situação</button>${deleteButton(g)}</div></div>${stepper(complete?2:1)}<section class="card generation-progress-card"><div><div class="eyebrow">${complete?'PRONTO PARA CONFERIR':'PROGRESSO SALVO'}</div><h2>${complete?(S.analysis?'Os relatórios fiscais estão concluídos.':'Sua geração está completa.') :`${n(g.completedCount)} de ${n(g.companyCount)} empresas concluídas`}</h2><p class="hint mt">${dt(g.createdAt)} · ${requiredReports(g).map(type=>reportLabels[type]).join(' + ')} · ${n(g.missingCount)} pendente(s) · ${n(g.inProgressCount)} em andamento</p></div><div class="generation-progress"><strong>${n(g.completedCount)}<span> / ${n(g.companyCount)}</span></strong><progress aria-label="Empresas concluídas" value="${g.completedCount}" max="${g.companyCount}"></progress></div></section><div class="generation-cards">${g.companies.map(c=>companyCard(g,c)).join('')}</div><section class="card generation-download"><div><div class="eyebrow">${S.analysis?'RELATÓRIOS DE ORIGEM':'RELATÓRIO FINAL'}</div><h2>${complete?(S.analysis?'Baixar os relatórios fiscais':'Os cálculos, do início ao total.'):'Adicione os relatórios para concluir.'}</h2><p class="hint mt">O PDF inclui ${requiredReports(g).map(type=>reportLabels[type].toLowerCase()).join(' e ')} de cada empresa, com composição dos valores e percentuais por enquadramento. Compras e vendas são apresentadas separadamente.</p>${parts>1?`<p class="hint mt">${n(g.companyCount)} empresas divididas em ${parts} partes de até 10 empresas. Baixe todas as partes para obter a geração completa.</p>`:''}</div><div class="generation-download-actions">${parts>1?`<label>Parte do relatório<select id="generation-pdf-part">${Array.from({length:parts},(_,i)=>`<option value="${i+1}">${i+1} / ${parts}</option>`).join('')}</select></label>`:''}<button id="generation-download" class="primary" ${complete?'':'disabled'}>Baixar relatório completo PDF</button><p id="generation-download-status" class="hint" role="status">${complete?'Gerado em Python a partir dos resultados salvos.':'Disponível quando todos os relatórios selecionados estiverem concluídos.'}</p></div></section><p class="hint generation-identity">Identificação da geração: ${esc(g._id)}</p>`;
 if(writable())for(const company of g.companies){
   if(company.purchase?.status==='COMPLETED'&&company.sales?.status==='COMPLETED'){
     const host=[...document.querySelectorAll('[data-simulator-client]')].find(el=>el.dataset.simulatorClient===company.clientId);
     if(host)addCompanyDreButton(host,company.clientId,{analysisId:S.analysis?.clientId===company.clientId?S.analysis.id:null,generationId:g._id,difalPolicy:company.difalPolicy});
   }
 }
 const remove=$('[data-delete-generation]');if(remove)remove.onclick=()=>openDelete(g,remove);$('#generation-refresh').onclick=()=>detail(id).catch(errors);$('#generation-download').onclick=()=>download().catch(errors);loadRevenueClosings(g,ticket);
}
function reportSlot(g,c,type){
 const job=type==='SALES'?c.sales:c.purchase,complete=job?.status==='COMPLETED',cancelled=['CANCELLED','INVALID'].includes(job?.status),uploading=job?.status==='UPLOADING',processing=job?.status==='PROCESSING',required=requiredReports(g).includes(type),label=reportLabels[type];
 const button=complete?`Conferir ${label.toLowerCase()}`:processing?'Retomar consulta':uploading?'Completar importação':cancelled?'Adicionar novo relatório':required?'Adicionar relatório':`Adicionar ${label.toLowerCase()}`;
 return `<div class="generation-report-slot ${required?'':'optional'}" data-report-slot="${type}"><div><strong>${type==='PURCHASES'?'01':'02'} · ${label}${required?'':' <span class="badge">Opcional</span>'}</strong><p>${job?esc(job.fileName):required?`Selecione e leia o arquivo de ${label.toLowerCase()} desta empresa.`:`Ao adicionar ${label.toLowerCase()}, este tipo será incluído para todas as empresas desta geração.`}</p>${processing?`<small>${n(job.received)} de ${n(job.summary?.unique)} CNPJs consultados</small>`:uploading?`<small>${n(job.uploaded)} de ${n(job.expectedRows)} linhas salvas</small>`:complete?'<small>Resultados disponíveis para conferência</small>':''}</div>${job||writable()?`<a class="report-links ${complete||!required?'':'primary'}" href="${reportUrl(g,c,type)}">${button}</a>`:'<span class="hint">Aguardando importação</span>'}</div>`;
}
function companyCard(g,c){
 const complete=c.status==='COMPLETED';
 return `<article class="card generation-company-card"><div class="generation-company-title"><span class="generation-company-code">${esc(c.code||'—')}</span><div><h2>${esc(c.name)}</h2><span class="generation-state ${complete?'complete':''}">${complete?'Concluída':c.status==='IN_PROGRESS'?'Em andamento':'Relatório pendente'}</span></div></div>${companyTaxSelection(c)}${['PURCHASES','SALES'].map(type=>reportSlot(g,c,type)).join('')}${simulatorSlot(g,c)}${companyRevenueClosing(g,c)}</article>`;
}
function companyTaxSelection(company){
 if(!Object.hasOwn(company,'difalPolicy'))return '';
 return `<section class="generation-tax-selection" aria-label="DIFAL escolhido para esta empresa"><strong>DIFAL escolhido para esta empresa</strong>${[['entry','Entrada · compras'],['exit','Saída · vendas']].map(([direction,label])=>{
  const selected=difalDirectionSelection(company.difalPolicy,direction);
  return `<p data-generation-tax-direction="${direction}"><span>${label}:</span> ${direction==='exit'?'A inclusão no Lucro Presumido ou no Lucro Real é definida na etapa Fiscal.':selected.enabled?esc(selected.regimeNames.join(' e ')):'não incluir'}</p>`;
 }).join('')}<small>A DRE também verifica os bloqueios de cada competência.</small></section>`;
}
function companyRevenueClosing(g,company){
 const ready=company.purchase?.status==='COMPLETED'&&company.sales?.status==='COMPLETED';
 const both=requiredReports(g).includes('PURCHASES')&&requiredReports(g).includes('SALES');
 const pending={version:'REVENUE_RECONCILIATION_V1',status:both?'PENDING':'UNAVAILABLE',available:false,reason:!both?'O fechamento da receita exige compras e vendas da mesma empresa. Esta geração selecionou somente '+requiredReports(g).map(type=>reportLabels[type].toLowerCase()).join(' e ')+'.':ready?'Conferindo a receita e as devoluções dos relatórios desta empresa…':'Conclua os relatórios de compras e vendas desta empresa para conferir a receita após as devoluções.'};
 return `<div class="generation-revenue-slot" data-generation-revenue-client="${esc(company.clientId)}">${renderRevenueReconciliation(pending,{headingLevel:3})}</div>`;
}
function loadRevenueClosings(g,ticket){
 if(!requiredReports(g).includes('PURCHASES')||!requiredReports(g).includes('SALES'))return;
 const ready=g.companies.filter(company=>company.purchase?.status==='COMPLETED'&&company.sales?.status==='COMPLETED');
 const load=async host=>{
  const company=ready.find(item=>item.clientId===host.dataset.generationRevenueClient);if(!company)return;
  let value;
  try{
   value=await api(`/api/v4/generations/${encodeURIComponent(g._id)}/revenue?${new URLSearchParams({clientId:company.clientId})}`);
   if(value?.available&&(value.generationId!==g._id||value.clientId!==company.clientId||value.purchaseJobId!==company.purchase._id||value.salesJobId!==company.sales._id))throw new Error('O fechamento recebido não corresponde aos relatórios desta empresa. Atualize a situação da geração.');
  }catch(cause){value={version:'REVENUE_RECONCILIATION_V1',status:'UNAVAILABLE',available:false,reason:cause.message||'Não foi possível conferir a receita. Atualize a situação da geração para tentar novamente.'};}
  if(ticket!==S.seq||!host.isConnected)return;
  host.innerHTML=renderSalesRevenue(value)+renderRevenueReconciliation(value,{headingLevel:3,
    heading:value.publishedServiceRevenue?'Conferência das naturezas dos documentos':'Fechamento da receita'});
 };
 const hosts=[...document.querySelectorAll('[data-generation-revenue-client]')].filter(host=>ready.some(company=>company.clientId===host.dataset.generationRevenueClient));
 if(!hosts.length)return;
 if(!('IntersectionObserver' in window)){for(const host of hosts)void load(host);return;}
 const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);void load(entry.target);}},{rootMargin:'200px'});
 S.revenueObserver=observer;for(const host of hosts)observer.observe(host);
}
function simulatorSlot(g,c){
 const ready=c.purchase?.status==='COMPLETED'&&c.sales?.status==='COMPLETED',done=[c.purchase,c.sales].filter(job=>job?.status==='COMPLETED').length;
 if(S.analysis?.clientId===c.clientId)return `<div class="generation-simulator ${ready?'ready':''}" data-simulator-client="${esc(c.clientId)}"><div><strong>03 · Concluir o Fiscal</strong><p>${ready?'Entradas e saídas concluídas. Volte à análise para conferir os documentos e concluir o setor Fiscal.':`${done} de 2 relatórios concluídos. Você pode retomar o trabalho na análise desta empresa.`}</p></div><a class="primary report-links" href="${analysisReturnUrl()}">Voltar para o Fiscal <span aria-hidden="true">→</span></a></div>`;
 const href='/simulator.html?'+new URLSearchParams({generation:g._id,client:c.clientId,guided:'1',step:'extrato'});
 return `<div class="generation-simulator ${ready?'ready':''}" data-simulator-client="${esc(c.clientId)}"><div><strong>03 · Confira e simule</strong><p>${ready?'Compras e vendas lidas. Vendas de mercadorias, serviços identificados e compras serão preenchidos separadamente com os resultados desta empresa.':`${done} de 2 relatórios concluídos. Finalize compras e vendas desta empresa para preencher as receitas e compras automaticamente.`}</p></div>${ready?`<a class="primary report-links" href="${href}">Ir para o simulador <span aria-hidden="true">→</span></a>`:'<button class="primary" disabled>Ir para o simulador</button>'}</div>`;
}
const analysisReturnUrl=()=>'/analyses.html?'+new URLSearchParams({id:S.analysis.id,sector:'fiscal'});
async function loadAnalysisContext(query,generationId){
 const id=query.get('analysis');if(!id)return;
 if(!generationId||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))throw new Error('Abra os relatórios pelo setor Fiscal da análise.');
 const linked=(await api('/api/v4/analyses/'+encodeURIComponent(id))).analysis;
 if(linked?.id!==id||linked.fiscal?.data?.generationId!==generationId||(query.get('client')&&query.get('client')!==linked.clientId))throw new Error('Estes relatórios não correspondem à empresa e à análise selecionadas.');
 S.analysis=linked;mountNavigation(S.user,'analyses');
}
async function download(){const button=$('#generation-download');button.disabled=true;clearError();$('#generation-download-status').textContent='Gerando relatório em Python…';const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),requestTimeoutMs('/api/reports','POST'));try{const part=Number($('#generation-pdf-part')?.value||1),r=await fetch('/api/reports',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'generation-pdf',generationId:S.generation._id,part}),signal:controller.signal});if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d?.message||'Não foi possível gerar o PDF. Atualize a situação da geração e tente novamente.');}const filename=r.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1]||`maximum-geracao-${S.generation._id}-parte-${part}.pdf`;const url=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);$('#generation-download-status').textContent=`Relatório baixado · parte ${part} de ${Math.max(1,Math.ceil(S.generation.companyCount/10))}.`;}catch(e){$('#generation-download-status').textContent='Relatório não gerado. Tente novamente.';if(e.name==='AbortError')throw new Error('A geração do PDF excedeu o tempo de resposta. Tente novamente.');throw e;}finally{clearTimeout(timer);button.disabled=false;}}
async function boot(){try{S.user=(await api('/api/auth/session')).user;const query=new URLSearchParams(location.search),id=query.get('id'),isHistory=query.get('view')==='history'||!!id;mountNavigation(S.user,isHistory||!writable()?'history':'start');if(!S.user||S.user.mustChangePassword){heading('Acesse sua central.','Use sua conta Maximum para continuar.');$('#generation-app').innerHTML=`<section class="card stack"><h2>${S.user?.mustChangePassword?'Redefina sua senha para continuar':'Entre para continuar'}</h2><p>${S.user?.mustChangePassword?'Altere sua senha inicial no painel antes de acessar empresas e relatórios.':'As gerações usam a mesma conta e sessão do painel.'}</p><a class="report-links" href="/">Acessar painel</a></section>`;return;}setupDelete();await loadAnalysisContext(query,id);if(id){if(!/^[a-f0-9-]{36}$/i.test(id))throw new Error('Identificação da geração inválida.');await detail(id);}else if(isHistory||!writable())await history(Math.max(1,Math.min(100000,Math.floor(Number(query.get('page')))||1)));else{S.clients=(await api('/api/v4/clients')).items;start();}}catch(e){errors(e);if($('#generation-app .initial'))$('#generation-app').innerHTML='<section class="card"><p>Não foi possível carregar esta página.</p><a class="report-links" href="/generations.html?view=history">Abrir histórico</a></section>';}}
boot();
