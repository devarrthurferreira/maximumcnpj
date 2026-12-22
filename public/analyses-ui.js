import {loadingMarkup,createLoadingScreen} from './ui-loading.js';
import {includesEntry,captureEntryInclusions,selectOutgoingDifal} from './analysis-difal-inclusion.js';
import {assessAnalysisDifal,savedDifalChoice} from './analysis-difal-assessment.js';
import {loadDocumentDifal} from './analysis-document-difal.js';
import {mountNavigation} from './navigation.js';
import {analysisRequest} from './analyses-api.js?fiscal=0.77.18-1m';
import {readFiscalDocument,uploadFiscalDocument} from './analysis-document-upload.js?fiscal=0.77.18-1m';
import {isReadyToFinalize} from './purchase-finalization.js';
import {normalizeUf,isOutgoingDifalCompany} from './difal.js';
import {defaultRegimeSelection,parseRegimeSelection,requiresSimplesReference,REGIME_SELECTION_VERSION} from './regime-selection.js';
import {defaultDifalPolicy,parseDifalPolicy} from './simulator-engine.js';
import {buildRbt12Schedule,buildSimulationRbt12Schedule} from './simulator-rbt12.js';
import {analysisDocumentStatus,analysisDocumentReadingMessage,loadAnalysisExtraction,retryAnalysisExtraction,uploadAnalysisExtraction} from './analyses-extrato.js';
import {accountingAverage,accountingAverageMonths,accountingAverageInputValues} from './analysis-accounting-average.js';
import {prepareSavedAccounting,verifiedPublication,dreGenerationAttempt} from './company-dre.js';
import {analysisGuidance,accountingSourceMonths,analysisPeriodFor,usesFixedAnalysisPeriod} from './analyses-guidance.js';
import {analysisMonthsForYear,isAnalysisMonth} from './analysis-period.js';
import {wizardStep,initialWizardStep,normalizeWizardStep} from './analyses-wizard.js';
import {createAnalysisModal,restoreAnalysisNotices} from './analyses-modal.js';
import {ACCOUNTING_FIELDS,ADJUSTMENT_FIELDS,esc,money,monthLabel,sectorName,analysisUrl,companyResults,
  renderNewAnalysis,renderNewCompanyContext,renderAnalysisList,renderAnalysisDetail,renderAnalysisVersions,
  renderAnalysisGuidance,renderAccountingAverageProjection,accountingAverageYear,renderAnalysisGeneration,renderWizardReview,
  renderDifalChoice,difalChoiceSummary,renderFiscalReports,renderFiscalReference,renderFiscalEvidence,renderAccountingSourceMonths,
  renderAnalysisPeriod,renderFiscalComposition,renderInlineRbt12} from './analyses-view.js?fiscal=0.77.18-1m';

const $=(selector,root=document)=>root.querySelector(selector);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const clone=value=>structuredClone(value);
const S={user:null,clients:null,analysis:null,sector:null,source:null,generation:null,generationError:'',reference:null,
  documentUploads:{},documentIssuerUf:null,documentUfEdited:false,documentStatus:null,pdfStatus:'',pdfBusy:false,busy:false,sequence:0,configDraft:null,fiscalDraft:null,accountingDraft:null,
  evidenceState:'idle',evidenceError:'',evidenceKey:null,
  metadataState:'idle',metadataKey:null,generationUnavailable:false,
  configDirty:false,fiscalDirty:false,accountingDirty:false,versionsOpen:false,versionsData:null,versionsLoading:false,
  generateRequest:null,newClient:'',newSearch:'',newSector:'',newYear:2027,newSelection:defaultRegimeSelection(),
  newChoiceIds:defaultRegimeSelection().selected,newExisting:null,newCheckingCompany:false,newCompanyError:'',companyCheckSequence:0,
  newDifalPolicy:defaultDifalPolicy(),newDifalChoice:null,fiscalDifalChoice:undefined,difalEnabledMemory:{new:null,analysis:null},
  deleting:false,deleteTarget:null,deleteTrigger:null,
  paste:{text:'',preview:null,error:'',replaceConfirmed:false,open:false,pending:false},detailOpen:{},
  accountingAverageRaw:null,accountingYearRaw:null,draftRevisions:{config:null,fiscal:null,accounting:null},
  modalKind:null,modalOpen:false,modalSteps:{},modalReturn:null};
let modal=null;
const activity=createLoadingScreen({id:'analysis-busy-screen',target:()=>document.querySelector('dialog[open] .analysis-wizard-frame')});
let busyMessage='Processando…';
let companyCheckController=null,evidenceTask=null,metadataTask=null,clientsTask=null,pdfTask=null,accountingSummaryFrame=0,metadataSequence=0;
let scheduleCache={reference:null,months:null,value:null};
const writable=()=>['admin','operator'].includes(S.user?.role);
const dirty=()=>S.configDirty||S.fiscalDirty||S.accountingDirty;
const hasPendingDocuments=()=>Object.values(S.documentUploads).some(upload=>upload.pending);
const hasLocalWork=()=>dirty()||S.paste.pending||hasPendingDocuments();
const apiPath=suffix=>'/api/v4/analyses'+(suffix||'');

function feedback(message,kind='') {
  const host=$('#analysis-feedback');host.textContent=message||'';host.hidden=!message;
  host.className='analysis-message'+(kind?' is-'+kind:'');
}
function clearError(){const host=$('#analysis-error');host.replaceChildren();host.hidden=true;}
function showError(error) {
  feedback('');
  const host=$('#analysis-error');host.replaceChildren();host.hidden=false;
  const conflict=error?.status===409&&error?.code==='ANALYSIS_CONFLICT';
  const missingGeneration=error?.code==='ANALYSIS_GENERATION_UNAVAILABLE'&&S.analysis;
  if(missingGeneration){
    cancelEvidence();cancelMetadata();S.generation=null;S.source=null;S.generationUnavailable=true;
    S.generationError=error.message;S.metadataState='error';S.metadataKey=evidenceKey(S.analysis);
    S.evidenceState='error';S.evidenceError=error.message;S.evidenceKey=evidenceKey(S.analysis);
    if(S.modalKind==='fiscal')S.modalSteps.fiscal='documents';
  }
  const message=document.createElement('p');
  message.textContent=conflict?'Este trabalho foi atualizado em outra aba ou por outra pessoa. Seus campos continuam nesta tela. Confira a versão salva antes de continuar.':error?.message||'Não foi possível concluir a operação. Tente novamente.';
  host.append(message);
  if(missingGeneration){
    const button=document.createElement('button');button.type='button';button.textContent='Conferir documentos fiscais';
    button.onclick=()=>openWizard('fiscal',{step:'documents'});host.append(button);
  }
  if(conflict){
    const button=document.createElement('button');button.type='button';button.textContent='Recarregar o trabalho salvo';
    button.onclick=async()=>{
      if(hasLocalWork()&&!confirm('Recarregar os dados salvos? As alterações e a colagem ainda não aplicadas nesta tela serão descartadas.'))return;
      S.configDirty=S.fiscalDirty=S.accountingDirty=false;
      await openAnalysis(S.analysis.id).catch(showError);
    };
    host.append(button);
  }
  host.scrollIntoView({block:'nearest',behavior:'instant'});
}
function markDirty(sector) {
  const changed=!S[sector+'Dirty'];
  S[sector+'Dirty']=true;S.generateRequest=null;
  const generate=$('#analysis-generate');if(generate)generate.disabled=true;
  feedback('');
  if(changed)refreshGuidance();
  else refreshDraftStatus();
}
function refreshDraftStatus() {
  const host=$('#analysis-draft-status');if(!host)return;
  if(S.modalKind==='new'){host.textContent='';return;}
  if(!writable()){host.textContent='Somente consulta';host.dataset.state='saved';return;}
  if(S.busy){host.textContent=busyMessage;host.dataset.state='pending';return;}
  const pending=S.modalKind==='accounting'&&S.paste.pending;
  const changed=S[S.modalKind+'Dirty'];
  host.textContent=pending?'Colagem aguardando aplicação':changed?'Alterações não salvas':S.modalKind==='config'?'Escolhas salvas':S.analysis?.[S.modalKind]?.revision>0&&S.analysis?.[S.modalKind]?.updatedAt?'Dados salvos':'Salve para continuar depois';
  host.dataset.state=pending||changed?'pending':'saved';
}
function setBusy(value,message='') {
  S.busy=value;$('#analyses-app').setAttribute('aria-busy',String(value&&!S.modalOpen));
  if(value){
    if(message)busyMessage=message;
    activity.show({title:busyMessage,detail:'Aguarde a confirmação. Não é necessário clicar novamente.'});
  }else{activity.hide();busyMessage='Processando…';}
  refreshDraftStatus();
  if(value){
    document.querySelectorAll('#analyses-app fieldset.analysis-fields,#analysis-new-form fieldset').forEach(field=>field.disabled=true);
    document.querySelectorAll('#analyses-app button').forEach(button=>button.disabled=true);
    if($('#analysis-accounting-paste'))$('#analysis-accounting-paste').disabled=true;
    if($('#analysis-paste-replace-confirm'))$('#analysis-paste-replace-confirm').disabled=true;
    if($('#analysis-company-search'))$('#analysis-company-search').disabled=true;
    feedback('');
  }
  if(modal&&S.modalKind)modal.sync(currentWizardState(),{busy:value||S.pdfBusy});
}

function currentWizardState() {
  const kind=S.modalKind,resume=kind==='new'&&!!S.newExisting;
  let step=normalizeWizardStep(kind,S.modalSteps[kind]);
  if(!step){
    step=initialWizardStep(kind,{resume,hasDocuments:!!(S.source?.monthlyReports?.length||S.analysis?.fiscal?.data?.generationId&&S.analysis?.readiness?.months?.length),hasMonths:!!S.accountingDraft?.months?.length}).id;
  }
  S.modalSteps[kind]=step;return wizardStep(kind,step,{resume});
}
function releaseWizard() {activity.park();modal?.dispose();modal=null;restoreAnalysisNotices();}
function wizardReturnTarget() {
  if(S.modalReturn?.isConnected)return S.modalReturn;
  if(S.modalKind==='new')return $('#analysis-resume-new');
  if(S.modalKind==='config')return $('#analysis-open-config');
  return document.querySelector(`[data-analysis-sector="${S.modalKind}"]`)||$('#analysis-open-config');
}
function syncWizardUrl() {
  if(!S.analysis)return;
  const url=new URL(location.href);url.searchParams.delete('step');url.searchParams.delete('resumed');
  if(S.modalOpen){
    if(['fiscal','accounting'].includes(S.modalKind)){url.searchParams.set('sector',S.modalKind);url.searchParams.delete('view');}
    else if(S.modalKind==='config'){url.searchParams.set('view','settings');url.searchParams.delete('sector');}
    url.searchParams.set('step',currentWizardState().id);
  }else{
    url.searchParams.delete('sector');if(url.searchParams.get('view')==='settings')url.searchParams.delete('view');
  }
  history.replaceState(null,'',url.pathname+url.search);
}
function newOptions() {
  return {kind:'new',modalKind:'new',clients:S.clients,clientId:S.newClient,search:S.newSearch,selection:S.newSelection,
    sector:S.newSector,year:S.newYear,canWrite:writable(),existingAnalysis:S.newExisting,
    checkingCompany:S.newCheckingCompany,companyCheckError:S.newCompanyError,
    difalPolicy:S.newDifalPolicy,difalChoice:S.newDifalChoice};
}
function refreshWizardReview() {
  const host=$('#analysis-wizard-review');
  if(host)host.innerHTML=renderWizardReview(S.modalKind==='new'?newOptions():detailOptions());
  if(S.modalKind==='accounting')refreshAccountingSummary();
}
function setWizardStep(step,{focus=true}={}) {
  if(!S.modalKind)return;
  const state=wizardStep(S.modalKind,step,{resume:S.modalKind==='new'&&!!S.newExisting});
  S.modalSteps[S.modalKind]=state.id;
  if(state.isLast)refreshWizardReview();
  modal?.sync(state,{focus});syncWizardUrl();
}
function revealWizardField(field) {
  if(!field)return;
  const panel=field.closest('[data-wizard-step]');
  if(panel&&$('#analysis-wizard')){
    S.modalOpen=true;
    S.modalSteps[S.modalKind]=panel.dataset.wizardStep;
    modal?.open(currentWizardState(),{focus:false});syncWizardUrl();
  }
  for(let parent=field.closest('details');parent;parent=parent.parentElement?.closest('details'))parent.open=true;
}
function validateWizardAdvance(state) {
  if(S.modalKind==='new'){
    captureNewChoices();
    if(state.id==='company'){
      if(!uuid(S.newClient)){$('#analysis-company-search')?.focus();throw new Error('Selecione a empresa encontrada na busca antes de continuar.');}
      if(S.newCheckingCompany)throw new Error('Aguarde a conferência da análise desta empresa.');
      if(S.newCompanyError)throw new Error('Tente novamente a conferência da empresa antes de continuar.');
    }
  }
}
async function advanceWizard() {
  if(S.busy||S.pdfBusy||!S.modalKind)return;
  try{
    clearError();const state=currentWizardState();if(!state.next)return;validateWizardAdvance(state);
    if(S.modalKind==='fiscal'&&state.id==='regimes'){
      captureAll();
      if(S.configDirty&&writable()){
        setBusy(true,'Salvando os regimes escolhidos…');
        const config=S.configDraft,priorFiscalRevision=S.analysis.fiscal.revision;
        const response=await analysisRequest(apiPath('/'+S.analysis.id+'/config?summary=1'),{method:'PATCH',body:{expectedConfigRevision:S.analysis.config.revision,year:config.year,regimeSelection:config.regimeSelection}});
        adoptConfigResponse(response.analysis,priorFiscalRevision);
        setBusy(false);S.modalSteps.fiscal=state.next;renderDetail();return;
      }
    }
    if(S.modalKind==='fiscal'&&state.id==='difal')validateDifalChoice('analysis',S.analysis.config.regimeSelection,captureFiscal().difalPolicy,{required:S.fiscalDifalChoice===null});
    setWizardStep(state.next);
  }catch(error){if(S.busy){setBusy(false);renderDetail();}showError(error);}
}
function closeWizard() {
  if(S.busy||S.pdfBusy||!S.modalOpen)return;
  // Keep the dialog and its raw inputs mounted. Closing/back never parses or saves a draft.
  S.modalOpen=false;modal?.close();syncWizardUrl();
}
function bindWizard() {
  const dialog=$('#analysis-wizard');if(!dialog||!S.modalKind)return;
  modal=createAnalysisModal({dialog,isBusy:()=>S.busy||S.pdfBusy||S.deleting,returnFocus:wizardReturnTarget,
    onNext:advanceWizard,onBack:()=>{const previous=currentWizardState().previous;if(previous)setWizardStep(previous);},
    onPrevious:step=>setWizardStep(step),onClose:closeWizard});
  modal.sync(currentWizardState());
  if(S.modalOpen)modal.open(currentWizardState());
  activity.relocate();
  refreshDraftStatus();
  dialog.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.isComposing||!event.target.matches('input:not([type=file])'))return;
    event.preventDefault();
    if(S.busy||S.pdfBusy)return;
    if(['analysis-new-month','analysis-new-source-year'].includes(event.target.id)){$('#analysis-add-month')?.click();return;}
    if(!event.target.matches('[type=checkbox],[type=radio]')&&!currentWizardState().isLast)advanceWizard();
  });
}
function openWizard(kind,{step=null}={}) {
  if(S.busy||S.pdfBusy)return false;
  try {
    clearError();feedback('');
    const same=S.modalKind===kind&&$('#analysis-wizard')?.dataset.wizardKind===kind;
    if(!same)captureAll();
    if(!document.activeElement?.closest('dialog'))S.modalReturn=document.activeElement;
    S.modalKind=kind;S.modalOpen=true;
    if(['fiscal','accounting'].includes(kind))S.sector=kind;
    if(step)S.modalSteps[kind]=wizardStep(kind,step).id;
    if(same){if(step)setWizardStep(step,{focus:false});modal.open(currentWizardState());}
    else renderDetail();
    if(kind==='fiscal'){void loadDocumentUf().catch(()=>{});void ensureEvidence();}
    syncWizardUrl();return true;
  }catch(error){showError(error);return false;}
}
function assertAnalysis(value) {
  if(!value||!uuid(value.id)||!uuid(value.clientId)||!value.config||!value.fiscal?.data||!value.accounting?.data||!value.readiness||
    ![value.revision,value.config?.revision,value.fiscal?.revision,value.accounting?.revision].every(revision=>Number.isSafeInteger(revision)&&revision>=0)||
    !Array.isArray(value.accounting?.data?.months)){
    throw new Error('A análise recebida está incompleta. Atualize a página para conferir o trabalho salvo.');
  }
  parseRegimeSelection(value.config.regimeSelection);
  return value;
}
function adoptAnalysis(value,{preserveDrafts=false}={}) {
  const record=assertAnalysis(value);
  // An older in-flight response must never roll back a sector already confirmed.
  if(S.analysis?.id===record.id&&record.revision<S.analysis.revision)return;
  if(S.analysis&&(S.analysis.id!==record.id||S.analysis.clientId!==record.clientId))throw new Error('A resposta não corresponde à empresa aberta. Atualize a análise.');
  if(evidenceTask&&S.analysis?.revision!==record.revision)cancelEvidence();
  if(S.analysis&&evidenceKey(S.analysis)!==evidenceKey(record)){
    cancelEvidence();S.evidenceState='idle';S.evidenceKey=null;S.evidenceError='';
    cancelMetadata();S.metadataState='idle';S.metadataKey=null;S.generationUnavailable=false;
    if(S.analysis.fiscal.data.generationId!==record.fiscal.data.generationId){S.generation=null;S.source=null;S.generationError='';}
  }
  S.analysis=record;
  if(!preserveDrafts||!S.configDirty){S.configDraft=clone(record.config);S.configDirty=false;S.draftRevisions.config=record.config.revision;}
  if(!preserveDrafts||!S.fiscalDirty){S.fiscalDraft=clone(record.fiscal.data);S.fiscalDifalChoice=savedDifalChoice(record.fiscal);S.fiscalDirty=false;S.draftRevisions.fiscal=record.fiscal.revision;}
  if(!preserveDrafts||!S.accountingDirty){
    S.accountingDraft=clone(record.accounting.data);S.accountingDirty=false;
    S.accountingAverageRaw=null;S.accountingYearRaw=null;S.draftRevisions.accounting=record.accounting.revision;
  }
  if(!S.fiscalDraft.difalPolicy)S.fiscalDraft.difalPolicy=defaultDifalPolicy();
}
function pagination(data) {
  const value=data?.pagination;
  if(!value||!Number.isInteger(value.page)||!Number.isInteger(value.total)||!Number.isInteger(value.totalPages))throw new Error('Não foi possível confirmar a lista. Atualize a página.');
  return value;
}

async function clients(){
  if(S.clients)return S.clients;
  // Reopening the Fiscal while the catalog is pending shares the same read.
  // A failed read is released so the next explicit action can try again.
  if(!clientsTask)clientsTask=analysisRequest('/api/v4/clients').then(response=>{
    if(!Array.isArray(response.items))throw new Error('Não foi possível carregar as empresas.');
    S.clients=response.items;return S.clients;
  }).finally(()=>{clientsTask=null;});
  return clientsTask;
}

async function openList() {
  const query=new URLSearchParams(location.search),search=(query.get('search')||'').trim(),page=Math.max(1,Math.min(100000,Number(query.get('page'))||1));
  const response=await analysisRequest(apiPath('?'+new URLSearchParams({page:String(page),summary:'1',...(search?{search}:{})})));
  if(!Array.isArray(response.items))throw new Error('Não foi possível carregar as análises.');
  const items=response.items.map(assertAnalysis);
  $('#analyses-app').innerHTML=renderAnalysisList({items,pagination:pagination(response),search,canWrite:writable(),canCleanup:S.user?.role==='admin'});
  $('#analysis-search-form').onsubmit=event=>{event.preventDefault();location.href='/analyses.html?'+new URLSearchParams({view:'list',search:$('#analysis-search').value.trim()});};
  document.querySelectorAll('[data-analysis-page]').forEach(button=>button.onclick=()=>{location.href='/analyses.html?'+new URLSearchParams({view:'list',page:button.dataset.analysisPage,...(search?{search}:{})});});
  bindDeleteAnalysis(items);
  if($('#analysis-cleanup-versions'))$('#analysis-cleanup-versions').onclick=()=>void cleanupVersions();
  if(query.get('deleted')==='1')feedback('Análise excluída. Você já pode iniciar uma nova análise para esta empresa. O cadastro e os documentos fiscais existentes foram preservados.');
}

async function cleanupVersions() {
  if(S.busy||S.deleting||S.user?.role!=='admin')return;
  const button=$('#analysis-cleanup-versions');
  let preview;
  try{
    clearError();button.disabled=true;button.setAttribute('aria-busy','true');
    preview=await analysisRequest(apiPath('/cleanup-versions'));
    if(![preview.companies,preview.obsolete,preview.groups,preview.review].every(value=>Number.isSafeInteger(value)&&value>=0)||
        !/^[a-f0-9]{64}$/.test(preview.token))throw new Error('Não foi possível confirmar as versões disponíveis.');
  }catch(error){showError(error);return;}
  finally{button.disabled=false;button.removeAttribute('aria-busy');}
  if(!button.isConnected||S.busy||S.deleting)return;
  const review=preview.review?' Há '+preview.review+' empresa(s) para revisão sem remoção automática.':'';
  const details=Array.isArray(preview.details)?preview.details:[];
  const descriptions=details.map(row=>{
    const date=row.latestAt?new Date(row.latestAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'sem data';
    return 'Empresa '+row.companyCode+' · '+row.versions+' versões · '+(row.reason?'Preservar todas. '+row.reason:'Remover '+(row.versions-1)+' e manter a de '+date+'.');
  });
  const showDetails=()=>{
    if(!descriptions.length)return;
    const list=document.createElement('ul');
    for(const text of descriptions){const item=document.createElement('li');item.textContent=text;list.append(item);}
    $('#analysis-feedback').append(list);
  };
  if(!preview.obsolete){
    feedback('Conferência de '+preview.companies+' empresa(s) concluída. Nenhuma versão duplicada elegível.'+review,preview.review?'warning':'');
    showDetails();return;
  }
  if(!confirm('Remover permanentemente '+preview.obsolete+' DRE(s) anterior(es) de '+preview.groups+' empresa(s)? A última publicação do mesmo período, os dados no Fiscal e no Contábil e as importações serão preservados.'+review+
    (descriptions.length?'\n\n'+descriptions.slice(0,10).join('\n')+(descriptions.length>10?'\nCancele para visualizar a lista completa.':''):''))){
    feedback('Prévia da limpeza. Nenhuma versão foi removida.'+review,'info');showDetails();return;
  }
  let result,error;
  try {
    clearError();setBusy(true,'Limpando as versões antigas e preservando os dados atuais…');
    result=await analysisRequest(apiPath('/cleanup-versions'),{method:'POST',body:{confirmed:true,token:preview.token}});
    if(![result.companies,result.removed,result.removedRevisions].every(value=>Number.isSafeInteger(value)&&value>=0)||!Array.isArray(result.failed))throw new Error('O resultado da limpeza não foi confirmado. Tente novamente para conferir as versões restantes.');
  }catch(caught){error=caught;}
  finally{setBusy(false);}
  try{await openList();}catch(caught){showError(caught);return;}
  if(error){showError(error);return;}
  feedback(`Limpeza conferida em ${result.companies} empresa(s): ${result.removed} DRE(s) antiga(s) removida(s). O histórico do Fiscal e do Contábil foi preservado.${result.failed.length?` Há ${result.failed.length} empresa(s) pendente(s); tente novamente para concluir.`:''}`,result.failed.length?'warning':'');
}

function setDeleteBusy(value) {
  S.deleting=value;
  const dialog=$('#analysis-delete-dialog');if(!dialog)return;
  dialog.setAttribute('aria-busy',String(value));
  $('#analyses-app').setAttribute('aria-busy',String(value));
  dialog.querySelectorAll('button').forEach(button=>button.disabled=value);
  $('#analysis-delete-confirm').textContent=value?'Excluindo…':'Excluir análise';
}
function bindDeleteAnalysis(items=[]) {
  const dialog=$('#analysis-delete-dialog');
  if(!dialog||!writable())return;
  const records=new Map(items.map(record=>[record.id,record]));
  document.querySelectorAll('[data-delete-analysis]').forEach(trigger=>trigger.onclick=()=>{
    if(S.busy||S.pdfBusy||S.deleting||dialog.open)return;
    const id=trigger.dataset.deleteAnalysis,record=S.analysis?.id===id?S.analysis:records.get(id);
    if(!record||S.analysis&&S.analysis.id!==record.id)return;
    S.deleteTarget={id:record.id,clientId:record.clientId,revision:record.revision,fromList:!S.analysis};S.deleteTrigger=trigger;
    $('#analysis-delete-company').textContent=record.company?.name||'Empresa';
    $('#analysis-delete-cnpj').textContent=record.company?.cnpj||'CNPJ não informado';
    $('#analysis-delete-context').textContent=(record.company?.code?'Código '+record.company.code+' · ':'')+'Cenário '+record.config.year;
    $('#analysis-delete-error').replaceChildren();$('#analysis-delete-status').textContent='';
    dialog.showModal();$('#analysis-delete-cancel').focus();
  });
  $('#analysis-delete-cancel').onclick=()=>{if(!S.deleting)dialog.close();};
  $('#analysis-delete-confirm').onclick=()=>void confirmDeleteAnalysis();
  dialog.addEventListener('cancel',event=>{if(S.deleting)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    S.deleteTarget=null;
    if(S.deleteTrigger?.isConnected)S.deleteTrigger.focus({preventScroll:true});
    S.deleteTrigger=null;
  });
  dialog.addEventListener('keydown',event=>{
    if(event.key!=='Tab')return;
    const controls=[...dialog.querySelectorAll('button:not(:disabled)')].filter(button=>button.getClientRects().length);
    if(!controls.length){event.preventDefault();return;}
    const first=controls[0],last=controls.at(-1);
    if(event.shiftKey&&(document.activeElement===first||!dialog.contains(document.activeElement))){event.preventDefault();last.focus();}
    else if(!event.shiftKey&&(document.activeElement===last||!dialog.contains(document.activeElement))){event.preventDefault();first.focus();}
  });
}
async function confirmDeleteAnalysis() {
  const target=S.deleteTarget,dialog=$('#analysis-delete-dialog');
  if(!target||!dialog?.open||S.deleting||S.busy||S.pdfBusy||!writable()||(!target.fromList&&S.analysis?.id!==target.id)||(target.fromList&&S.analysis))return;
  setDeleteBusy(true);$('#analysis-delete-error').replaceChildren();$('#analysis-delete-status').textContent='Excluindo os dados e as versões desta análise…';
  try {
    const response=await analysisRequest(apiPath('/'+target.id),{method:'DELETE',body:{expectedRevision:target.revision,confirmed:true}});
    if(response.deleted!==true||response.id!==target.id||response.clientId!==target.clientId)throw new Error('O servidor não confirmou a exclusão desta análise. Tente novamente para conferir o mesmo registro.');
    S.sequence++;cancelEvidence();cancelMetadata();S.analysis=null;S.configDraft=S.fiscalDraft=S.accountingDraft=null;
    S.configDirty=S.fiscalDirty=S.accountingDirty=false;S.paste.pending=false;S.generateRequest=null;
    S.modalOpen=false;S.modalKind=null;releaseWizard();setDeleteBusy(false);dialog.close();
    location.href='/analyses.html?deleted=1';
  } catch(error){
    const host=$('#analysis-delete-error');host.textContent=error?.message||'Não foi possível confirmar a exclusão. Tente novamente.';
    if(error?.status===409&&error?.code==='ANALYSIS_CONFLICT'){
      host.textContent='A análise foi atualizada por outra pessoa ou aba. Confira os dados salvos antes de confirmar uma nova exclusão.';
      const reload=document.createElement('button');reload.type='button';reload.id='analysis-delete-reload';reload.textContent='Conferir trabalho atualizado';
      reload.onclick=async()=>{
        if(S.deleting)return;
        if(hasLocalWork()&&!confirm('Recarregar o trabalho salvo? Os campos e a colagem ainda não salvos nesta página serão descartados.'))return;
        dialog.close();S.configDirty=S.fiscalDirty=S.accountingDirty=false;S.paste.pending=false;
        try{
          if(target.fromList){
            const controls=[...document.querySelectorAll('#analyses-app button')].map(button=>[button,button.disabled]);
            setBusy(true,'Atualizando a lista de análises…');
            try{
              await openList();feedback('Lista atualizada. Confirme a análise que deseja excluir.','info');
              document.querySelector(`[data-delete-analysis="${target.id}"]`)?.focus({preventScroll:true});
            }finally{
              setBusy(false);for(const [button,disabled] of controls)if(button.isConnected)button.disabled=disabled;
            }
          }else await openAnalysis(target.id);
        }catch(reloadError){showError(reloadError);}
      };
      host.append(document.createElement('br'),reload);
    }
    $('#analysis-delete-status').textContent='';
    setDeleteBusy(false);$('#analysis-delete-cancel').focus();
  }
}

function selectionFrom(form) {
  const selected=[...form.querySelectorAll('input[name=regime]:checked')].map(input=>input.value);
  // Clearing every optional regime still requests the automatic Simples comparison.
  if(!selected.length)selected.push('pure','hybrid');
  return parseRegimeSelection({version:REGIME_SELECTION_VERSION,selected});
}
function difalSelection(prefix) {
  return prefix==='new'?{version:REGIME_SELECTION_VERSION,selected:S.newChoiceIds}:S.analysis.config.regimeSelection;
}
function selectedDifalRegimes(selection) {return selection.selected.filter(id=>id==='pure'||id==='hybrid');}
function difalChoice(policy,selection) {return selectedDifalRegimes(selection).some(id=>includesEntry(policy,id))?'yes':'no';}
function captureDifalPolicy(prefix,base) {
  const panel=$('#'+prefix+'-difal-panel');
  let policy=clone(base||defaultDifalPolicy());
  if(prefix!=='analysis'||!isOutgoingDifalCompany(S.analysis?.company?.code)){
    delete policy.outgoingChoice;delete policy.outgoingRegimes;
    for(const id of ['pure','hybrid'])policy.operations[id].exit=false;
  }
  if(!panel)return parseDifalPolicy(policy);
  policy=captureEntryInclusions(policy,[...panel.querySelectorAll('[data-difal-include]')].map(input=>[input.dataset.difalInclude,input.checked]));
  return parseDifalPolicy(policy);
}
function refreshDifalControls(prefix,policy,selection,choice=difalChoice(policy,selection)) {
  const panel=$('#'+prefix+'-difal-panel');if(!panel)return;
  const canChoose=panel.dataset.evidenceReady==='true';
  panel.querySelector('.analysis-difal-question').disabled=!canChoose;
  panel.querySelectorAll('[data-difal-choice]').forEach(input=>input.checked=input.value===choice);
  panel.querySelectorAll('[data-difal-include]').forEach(input=>{
    input.checked=includesEntry(policy,input.dataset.difalInclude);input.disabled=!canChoose||choice!=='yes';
  });
  const details=$('#'+prefix+'-difal-details');if(details)details.hidden=!canChoose||choice!=='yes';
  const summary=$('#'+prefix+'-difal-summary');if(summary)summary.textContent=difalChoiceSummary(selection,policy,choice);
}
function changeDifal(prefix,input) {
  const selection=difalSelection(prefix),selected=selectedDifalRegimes(selection);
  const before=clone(prefix==='new'?S.newDifalPolicy:S.fiscalDraft.difalPolicy),policy=captureDifalPolicy(prefix,before);
  let choice;
  if(input.matches('[data-difal-choice]')){
    choice=input.value;
    if(choice==='no'){
      if(selected.some(id=>before.enabled[id]))S.difalEnabledMemory[prefix]=clone(before);
      policy.enabled.pure=policy.enabled.hybrid=false;
    }else if(!selected.some(id=>includesEntry(policy,id))){
      const memory=S.difalEnabledMemory[prefix],restore=memory&&selected.some(id=>includesEntry(memory,id));
      selected.forEach(id=>{const include=restore?includesEntry(memory,id):true;policy.enabled[id]=include;policy.operations[id].entry=include;});
    }
  }else{
    choice=difalChoice(policy,selection);
    if(choice==='no'){
      if(selected.some(id=>before.enabled[id]))S.difalEnabledMemory[prefix]=clone(before);
    }
  }
  if(prefix==='new'){S.newDifalPolicy=policy;S.newDifalChoice=choice;}
  else {S.fiscalDraft.difalPolicy=policy;S.fiscalDifalChoice=choice;S.fiscalDraft.difalChoice=choice;}
  refreshDifalControls(prefix,policy,selection,choice);
  if(prefix==='analysis')refreshDocumentUploads();
  if(input.matches('[data-difal-choice]')&&choice==='yes'){
    const details=$('#'+prefix+'-difal-details');if(details)details.open=true;
  }
}
function refreshNewDifal() {
  const host=$('#analysis-new-difal');if(!host)return;
  const selection=difalSelection('new'),key=JSON.stringify([selection.selected,!!S.newExisting]);
  if(host.dataset.selection===key)return;
  const open=$('#new-difal-details')?.open;
  if(S.newDifalChoice!==null&&selectedDifalRegimes(selection).length)S.newDifalChoice=difalChoice(S.newDifalPolicy,selection);
  host.hidden=!!S.newExisting||!selectedDifalRegimes(selection).length;
  host.innerHTML=host.hidden?'':renderDifalChoice(selection,S.newDifalPolicy,{prefix:'new',choice:S.newDifalChoice});
  host.dataset.selection=key;
  refreshDifalControls('new',S.newDifalPolicy,selection,S.newDifalChoice);
  if(open&&$('#new-difal-details'))$('#new-difal-details').open=true;
}
function validateDifalChoice(prefix,selection,policy,{required=false}={}) {
  if(!selectedDifalRegimes(selection).length)return;
  if(prefix==='analysis'){
    const entry=assessAnalysisDifal(detailOptions()).entry;
    if(['none','partial','pending'].includes(entry.state))return; // UF pendente não impede concluir; preserve a política e o valor parcial.
    if(entry.state!=='available'){
      const field=$('#analysis-difal-documents');revealWizardField(field);field?.focus();
      throw new Error('Confira a leitura do relatório de entradas antes de concluir o DIFAL. Dados pendentes não equivalem a zero.');
    }
  }
  if(required&&!['yes','no'].includes(prefix==='new'?S.newDifalChoice:S.fiscalDifalChoice)){
    const field=$('#'+prefix+'-difal-yes');revealWizardField(field);field?.focus();
    throw new Error('Confira o valor identificado e escolha Sim ou Não para incluí-lo na DRE.');
  }
  if(difalChoice(policy,selection)==='yes'&&!selectedDifalRegimes(selection).some(id=>policy.enabled[id]&&policy.operations[id].entry)){
    const details=$('#'+prefix+'-difal-details');if(details){details.hidden=false;details.open=true;}
    const field=$('#'+prefix+'-difal-panel [data-analysis-difal-operation]:not(:disabled)');revealWizardField(field);field?.focus();
    throw new Error('Escolha entrada para incluir a antecipação de compras, ou marque Não para excluir a entrada.');
  }
}
function bindCompanyResults() {
  document.querySelectorAll('[data-analysis-client]').forEach(button=>button.onclick=()=>{
    if(S.busy)return;
    if(S.newClient===button.dataset.analysisClient&&S.newCheckingCompany)return;
    captureNewChoices();
    S.newClient=button.dataset.analysisClient;$('#analysis-new-client').value=S.newClient;
    S.newExisting=null;S.newCompanyError='';refreshCompanies();void checkNewCompany({advance:true});
  });
}
function captureNewChoices() {
  const form=$('#analysis-new-form');if(!form)return;
  S.newSector=form.querySelector('input[name=sector]:checked')?.value||'';
  if(!S.newExisting){
    if(form.querySelector('input[name=regime]'))S.newChoiceIds=[...form.querySelectorAll('input[name=regime]:checked')].map(input=>input.value);
    if($('#analysis-new-year'))S.newYear=Number($('#analysis-new-year').value);
    if($('#new-difal-panel')){
      S.newDifalPolicy=captureDifalPolicy('new',S.newDifalPolicy);
      S.newDifalChoice=$('#new-difal-panel [data-difal-choice]:checked')?.value||null;
    }
  }
}
function refreshNewCompanyState() {
  const host=$('#analysis-new-company-context');if(!host)return;
  host.innerHTML=renderNewCompanyContext({existingAnalysis:S.newExisting,checkingCompany:S.newCheckingCompany,companyCheckError:S.newCompanyError});
  const config=$('#analysis-new-config');
  if(config){config.hidden=!!S.newExisting;config.disabled=S.busy||!writable()||S.newCheckingCompany||!!S.newExisting||!!S.newCompanyError;}
  const chosen=S.newExisting?.config.regimeSelection.selected||S.newChoiceIds;
  document.querySelectorAll('#analysis-new-form input[name=regime]').forEach(input=>input.checked=chosen.includes(input.value));
  if($('#analysis-new-year'))$('#analysis-new-year').value=String(S.newExisting?.config.year||S.newYear);
  refreshNewDifal();
  const button=$('#analysis-open-company');button.disabled=S.busy||!writable()||!uuid(S.newClient)||S.newCheckingCompany||!!S.newCompanyError;
  $('#analysis-company-search').disabled=S.busy;
  button.textContent=S.newCheckingCompany?'Conferindo empresa…':['fiscal','accounting'].includes(S.newSector)?`${S.newExisting?'Continuar':'Começar'} no ${sectorName(S.newSector)}`:S.newExisting?'Continuar análise':'Começar análise';
  if($('#analysis-company-retry'))$('#analysis-company-retry').onclick=()=>void checkNewCompany({advance:true});
  if(modal&&S.modalKind==='new'){modal.sync(currentWizardState());if(currentWizardState().isLast)refreshWizardReview();}
}
async function checkNewCompany({advance=false}={}) {
  companyCheckController?.abort();
  const controller=new AbortController();companyCheckController=controller;
  const clientId=S.newClient,ticket=++S.companyCheckSequence;
  if(!uuid(clientId))return;
  clearError();
  S.newExisting=null;S.newCheckingCompany=true;S.newCompanyError='';refreshNewCompanyState();
  try {
    const response=await analysisRequest(apiPath('?'+new URLSearchParams({clientId,page:'1',summary:'1'})),{signal:controller.signal});
    if(ticket!==S.companyCheckSequence||S.newClient!==clientId)return;
    if(!Array.isArray(response.items))throw new Error('Não foi possível conferir a análise desta empresa. Tente novamente.');
    if(response.items.some(item=>item.clientId!==clientId))throw new Error('A resposta não corresponde à empresa escolhida. Selecione a empresa novamente.');
    const found=response.items[0];S.newExisting=found?assertAnalysis(found):null;
  } catch(error){if(ticket===S.companyCheckSequence&&S.newClient===clientId)S.newCompanyError=error.message;}
  finally{if(companyCheckController===controller)companyCheckController=null;if(ticket===S.companyCheckSequence&&S.newClient===clientId){
    S.newCheckingCompany=false;clearError();refreshNewCompanyState();
    if(advance&&!S.newCompanyError&&S.modalOpen&&S.modalKind==='new')setWizardStep('sector');
  }}
}
function refreshCompanies() {
  const results=companyResults(S.clients||[],S.newClient,S.newSearch);
  $('#analysis-company-results').innerHTML=results.html;
  $('#analysis-company-count').textContent=results.count?`${results.count} empresa(s) encontrada(s)${results.count>20?' · refine a busca para ver as demais':''}`:S.newSearch?'Nenhuma empresa encontrada.':'Busque uma empresa para começar.';
  bindCompanyResults();
}
async function openNew(clientId='') {
  await clients();
  const requestedSector=new URLSearchParams(location.search).get('sector');
  if(['fiscal','accounting'].includes(requestedSector))S.newSector=requestedSector;
  if(clientId){
    const company=S.clients.find(item=>item._id===clientId);
    if(!company)throw new Error('A empresa não foi encontrada no cadastro disponível. Volte à carteira e selecione outra empresa.');
    S.newClient=clientId;S.newSearch=company.code||company.name;
  }
  releaseWizard();S.modalKind='new';S.modalOpen=true;
  $('#analyses-app').innerHTML=renderNewAnalysis(newOptions());
  if(!writable())feedback('Seu acesso permite consultar análises existentes. Um operador pode iniciar o trabalho desta empresa.','info');
  $('#analysis-company-search').oninput=event=>{
    if(S.busy)return;
    companyCheckController?.abort();companyCheckController=null;
    captureNewChoices();S.newSearch=event.target.value;S.newClient='';S.newExisting=null;S.newCompanyError='';
    S.newCheckingCompany=false;S.companyCheckSequence++;$('#analysis-new-client').value='';refreshCompanies();refreshNewCompanyState();
  };
  $('#analysis-new-form').onchange=event=>{
    if(event.target.matches('[data-difal-choice],[data-analysis-difal-enabled],[data-analysis-difal-operation]'))changeDifal('new',event.target);
    captureNewChoices();refreshNewCompanyState();
  };bindCompanyResults();refreshNewCompanyState();
  $('#analysis-new-form').onsubmit=async event=>{
    event.preventDefault();if(S.busy||!writable())return;
    if(!currentWizardState().isLast){advanceWizard();return;}
    try {
      clearError();const form=event.currentTarget;
      if(!uuid(S.newClient))throw new Error('Selecione a empresa na busca antes de continuar.');
      if(S.newCheckingCompany||S.newCompanyError)throw new Error('Conclua a conferência da empresa antes de continuar.');
      captureNewChoices();
      const selection=S.newExisting?.config.regimeSelection||S.newSelection,year=S.newExisting?.config.year||S.newYear;
      if(!S.newExisting)S.newSelection=selection;
      if(!['fiscal','accounting'].includes(S.newSector)){
        const field=form.querySelector('input[name=sector]');revealWizardField(field);field?.focus();
        throw new Error('Escolha o setor Fiscal ou Contábil para começar.');
      }
      if(![2027,2028].includes(year))throw new Error('Escolha um ano válido para o cenário.');

      const clientId=S.newClient,sector=S.newSector;
      const difalPolicy=clone(S.newDifalPolicy);
      if(!requiresSimplesReference(selection))difalPolicy.enabled.pure=difalPolicy.enabled.hybrid=false;
      setBusy(true,'Abrindo a análise desta empresa…');
      const response=await analysisRequest(apiPath('?summary=1'),{method:'POST',body:{clientId,year,regimeSelection:selection,...(!S.newExisting?{difalPolicy:parseDifalPolicy(difalPolicy),difalChoice:null}:{})}});
      const record=assertAnalysis(response.analysis);
      if(record.clientId!==clientId)throw new Error('A análise retornada não corresponde à empresa selecionada.');
      // The authenticated open response already has the analysis and revisions
      // for this company. Keep it in memory only for this transition.
      setBusy(false);
      history.replaceState(null,'',analysisUrl(record.id,sector)+(response.created?'&created=1':'&resumed=1'));
      await openAnalysis(record.id,{record});
    } catch(error){if(S.busy){setBusy(false);await openNew().catch(showError);}showError(error);}
  };
  $('#analysis-resume-new').onclick=()=>{S.modalReturn=$('#analysis-resume-new');S.modalOpen=true;modal.open(currentWizardState());};
  bindWizard();
  if(clientId&&!S.newExisting&&!S.newCheckingCompany)await checkNewCompany({advance:true});
}

async function openCompany(clientId) {
  if(!uuid(clientId))throw new Error('Selecione uma empresa válida para abrir a análise.');
  const query=new URLSearchParams(location.search),requestedSector=query.get('sector');
  const sector=['fiscal','accounting'].includes(requestedSector)?requestedSector:null;
  const response=await analysisRequest(apiPath('?'+new URLSearchParams({clientId,page:'1',summary:'1'})));
  if(!Array.isArray(response.items)||response.items.some(item=>item.clientId!==clientId))throw new Error('Não foi possível conferir a análise desta empresa.');
  let found=response.items[0],created=false;
  // An explicit company-sector button already identifies both choices. The server
  // atomically creates or resumes the one analysis; a concurrent existing record
  // keeps its configuration and data unchanged.
  if(!found&&sector&&writable()){
    const opened=await analysisRequest(apiPath('?summary=1'),{method:'POST',body:{clientId,year:2027,regimeSelection:defaultRegimeSelection()}});
    found=assertAnalysis(opened.analysis);created=opened.created===true;
    if(found.clientId!==clientId)throw new Error('A análise retornada não corresponde à empresa selecionada.');
  }
  if(found){
    const target=new URL(analysisUrl(found.id,sector||undefined,query.get('view')==='versions'?'versions':undefined),location.origin);
    if(created)target.searchParams.set('created','1');
    if(query.get('entry')==='company'){
      target.searchParams.set('entry','company');
      if(sector==='fiscal')target.searchParams.set('step','documents');
    }
    history.replaceState(null,'',target.pathname+target.search);
    await openAnalysis(found.id,{record:found});
  } else await openNew(clientId);
}

function currentContext(id,sequence){return S.analysis?.id===id&&S.sequence===sequence;}
function evidenceKey(record) {
  return JSON.stringify([record.id,record.revision,record.config.revision,record.fiscal.revision]);
}
function cancelEvidence() {
  if(!evidenceTask)return;
  evidenceTask.controller.abort();evidenceTask=null;
  if(S.evidenceState==='loading')S.evidenceState='idle';
}
function cancelMetadata() {
  metadataTask?.controller.abort();metadataTask=null;
}
const difalCacheScope=()=>JSON.stringify([S.user?.workspaceId||'',S.user?._id||'']);
function readGenerationDifal(record,generation,{force=false}={}) {
  const id=record.id,sequence=S.sequence,key=evidenceKey(record),cacheScope=difalCacheScope();
  const active=()=>currentContext(id,sequence)&&evidenceKey(S.analysis)===key&&S.generation===generation&&
    generation?._id===record.fiscal.data.generationId&&difalCacheScope()===cacheScope;
  if(!active())return;
  // Run only when adopting a generation or a completed upload, never from rendering.
  void loadDocumentDifal(generation,{clientId:record.clientId,companyCode:record.company?.code,request:analysisRequest,force,cacheScope,onUpdate:()=>{
    if(active())refreshEvidence();
  }});
}
function generationMetadata(record,{force=false,forceDifal=false}={}) {
  const key=evidenceKey(record),id=record.id,generationId=record.fiscal.data.generationId,sequence=S.sequence;
  if(!generationId)return Promise.resolve(null);
  if(metadataTask?.key===key)return metadataTask.promise;
  if(!force&&S.metadataKey===key&&S.metadataState==='ready')return Promise.resolve(S.generation);
  if(!force&&S.metadataKey===key&&S.metadataState==='error')return Promise.reject(Object.assign(new Error(S.generationError),{status:S.generationUnavailable?404:0}));
  cancelMetadata();const controller=new AbortController(),task={key,controller,promise:null};metadataTask=task;
  metadataSequence++;
  S.metadataState='loading';S.metadataKey=key;S.generationError='';S.generationUnavailable=false;refreshAccountingSources();
  task.promise=analysisRequest('/api/v4/generations/'+encodeURIComponent(generationId),{signal:controller.signal}).then(generation=>{
    if(generation._id!==generationId||!generation.companies?.some(company=>company.clientId===record.clientId))throw new Error('Os relatórios não correspondem à empresa desta análise. Confira o vínculo antes de continuar.');
    if(currentContext(id,sequence)&&evidenceKey(S.analysis)===key){
      S.generation=generation;S.metadataState='ready';
      readGenerationDifal(record,generation,{force:forceDifal});
    }
    return generation;
  }).catch(error=>{
    if(!controller.signal.aborted&&currentContext(id,sequence)&&evidenceKey(S.analysis)===key){
      S.metadataState='error';S.generation=null;S.generationUnavailable=error.status===404;
      S.generationError=S.generationUnavailable?'Os documentos fiscais vinculados não estão disponíveis. Prepare uma nova importação para continuar.':error.message||'Não foi possível conferir os relatórios vinculados.';
    }
    throw error;
  }).finally(()=>{
    if(metadataTask===task)metadataTask=null;
    if(currentContext(id,sequence)&&evidenceKey(S.analysis)===key)refreshAccountingSources();
  });return task.promise;
}
function bindAccountingSourceActions() {
  const retry=$('#analysis-retry-accounting-months');if(retry)retry.onclick=()=>void generationMetadata(S.analysis,{force:true}).catch(()=>{});
}
function refreshAccountingSources() {
  refreshPeriodViews();
  const host=$('#analysis-accounting-source-months');
  if(host&&S.analysis){host.innerHTML=renderAccountingSourceMonths(detailOptions());bindAccountingSourceActions();}
  scheduleAccountingSummary();
}

function ensureAccountingMetadata() {
  if(S.analysis?.fiscal.data.generationId&&(usesFixedAnalysisPeriod(S.analysis)?!analysisPeriodFor(S.analysis,S.source,S.generation):!expectedAccountingMonths().length))void generationMetadata(S.analysis).catch(()=>{});
}
function refreshPeriodViews() {
  if(!S.analysis)return;
  const options=detailOptions(),html=renderAnalysisPeriod(options),compactHtml=renderAnalysisPeriod(options,{compact:true});
  for(const id of ['analysis-overview-period','analysis-fiscal-period','analysis-accounting-period']){
    const host=$('#'+id);if(!host)continue;
    const open=host.querySelector('.analysis-period-details')?.open;
    host.innerHTML=id==='analysis-overview-period'?html:compactHtml;
    if(open&&host.querySelector('.analysis-period-details'))host.querySelector('.analysis-period-details').open=true;
  }
  const field=$('#analysis-new-source-year'),period=analysisPeriodFor(S.analysis,S.source,S.generation);
  if(field&&period){field.value=String(period.sourceYear);field.readOnly=true;}
  if($('#analysis-accounting-form'))scheduleAccountingSummary();
}
function refreshEvidence() {
  refreshDifalAssessment();
  const status=$('#analysis-fiscal-evidence');if(status)status.innerHTML=renderFiscalEvidence(detailOptions());
  const retry=$('#analysis-retry-evidence');if(retry)retry.onclick=()=>void ensureEvidence({force:true});
  const replace=$('#analysis-replace-missing-documents');if(replace)replace.onclick=()=>void prepareImport();
  const reports=$('#analysis-fiscal-documents-view');if(reports)reports.innerHTML=renderFiscalReports(detailOptions());
  const composition=$('#analysis-commercial-composition');if(composition)composition.innerHTML=renderFiscalComposition(detailOptions());
  bindFiscalDocumentActions();
  const reference=$('#analysis-fiscal-reference');
  if(reference)reference.innerHTML=renderFiscalReference({...detailOptions(),draft:S.fiscalDraft});
  const searchable=$('#analysis-searchable-pdf');if(searchable)searchable.hidden=!(S.reference&&S.reference.searchableStored!==false);
  const pdfStatus=$('#analysis-pdf-status');if(pdfStatus&&!S.pdfBusy)pdfStatus.textContent=S.pdfStatus||
    (S.reference?'Leitura confirmada e salva no Fiscal. Confira a seção 2.2 abaixo.':S.fiscalDraft.rbt12DocumentId?'Há um PDF vinculado. Confira a leitura ou tente novamente.':'Nenhum extrato confirmado nesta análise.');
  const inlineReference=$('#analysis-inline-rbt12-view');
  if(inlineReference&&!S.pdfBusy){inlineReference.innerHTML=renderInlineRbt12(detailOptions());bindInlineRbt12();}
  bindAnalysisActions(status||document);
  const adjustment=$('#analysis-adjustment-source-action');
  if(adjustment){
    adjustment.hidden=!S.source?.monthlyReports?.length;
    if($('#analysis-edit-adjustments'))$('#analysis-edit-adjustments').onclick=editFiscalAdjustments;
  }
  refreshAccountingSources();
}
async function ensureEvidence({force=false}={}) {
  if(!S.analysis||S.modalKind!=='fiscal'||!S.modalOpen)return;
  const record=S.analysis,id=record.id,sequence=S.sequence,key=evidenceKey(record),fiscal=record.fiscal.data;
  // Closing or switching a modal does not start another server reconciliation.
  if(evidenceTask?.key===key)return evidenceTask.promise;
  if(!force&&S.evidenceKey===key&&['ready','error'].includes(S.evidenceState))return;
  cancelEvidence();
  const controller=new AbortController(),task={key,controller,promise:null};evidenceTask=task;
  S.evidenceKey=key;S.evidenceState='loading';S.evidenceError='';refreshEvidence();
  task.promise=(async()=>{
    const sourceRead=analysisRequest(apiPath('/'+id+'?includeSource=1'),{signal:controller.signal});
    const generationRead=generationMetadata(record,{force});
    const generationSequence=metadataSequence;
    const referenceRead=fiscal.rbt12Source==='SIMPLES_SECTION_22'&&fiscal.rbt12ExtractionId?
      S.reference?.extractionId===fiscal.rbt12ExtractionId&&S.reference?.documentId===fiscal.rbt12DocumentId?Promise.resolve(S.reference):
        loadAnalysisExtraction({clientId:record.clientId,documentId:fiscal.rbt12DocumentId,extractionId:fiscal.rbt12ExtractionId,cnpj:record.company.cnpj,signal:controller.signal}):Promise.resolve(null);
    const active=()=>!controller.signal.aborted&&evidenceTask===task&&
      currentContext(id,sequence)&&evidenceKey(S.analysis)===key&&S.modalKind==='fiscal'&&S.modalOpen;
    // The lighter generation metadata can show Entradas and Saídas as completed
    // immediately, independently of the slower reconciliation and PDF reading.
    const reportUpdated=()=>{if(active())refreshEvidence();};
    void generationRead.then(reportUpdated,reportUpdated);
    // A confirmed extrato becomes visible as soon as it arrives; it must not
    // hold the report badges hostage or silently invalidate their success.
    void referenceRead.then(reference=>{
      if(active()&&reference&&S.fiscalDraft.rbt12Source==='SIMPLES_SECTION_22'&&
         S.fiscalDraft.rbt12ExtractionId===fiscal.rbt12ExtractionId&&
         S.fiscalDraft.rbt12DocumentId===fiscal.rbt12DocumentId){S.reference=reference;S.pdfStatus='';refreshEvidence();}
    },error=>{if(active()){S.pdfStatus=error.message||'Não foi possível confirmar a leitura do extrato.';refreshEvidence();}});
    const reads=await Promise.allSettled([sourceRead,generationRead,referenceRead]);
    if(controller.signal.aborted||evidenceTask!==task||!currentContext(id,sequence)||evidenceKey(S.analysis)!==key)return;
    let error='',generationUnavailable=false;
    if(reads[0].status==='fulfilled'){
      try{
        const data=reads[0].value,checked=assertAnalysis(data.analysis);
        if(checked.id!==id||checked.clientId!==record.clientId||evidenceKey(checked)!==key)throw new Error('Os dados salvos foram atualizados durante a conferência. Reabra a análise para consultar a versão atual; os campos desta tela continuam preservados.');
        if(data.source&&(data.source.generationId!==fiscal.generationId||data.source.clientId!==record.clientId))throw new Error('A fonte recebida não corresponde à empresa e aos documentos desta análise.');
        S.source=data.source||null;
        // A late check never advances a saved revision underneath an edited form.
        if(S.analysis.revision===record.revision&&checked.revision===record.revision)adoptAnalysis(checked,{preserveDrafts:true});
        if(data.sourceError&&fiscal.generationId){
          error=data.sourceError.message||'Não foi possível conferir os documentos fiscais vinculados.';
          generationUnavailable=data.sourceError.code==='ANALYSIS_GENERATION_UNAVAILABLE';
        }
      }catch(failure){error=failure.message;}
    }else error=reads[0].reason?.message||'Não foi possível conferir os documentos fiscais.';
    if(generationSequence===metadataSequence&&reads[1].status==='fulfilled'){
      const generation=reads[1].value;
      if(generation&&(generation._id!==fiscal.generationId||!generation.companies?.some(company=>company.clientId===record.clientId)))S.generationError='Os relatórios não correspondem à empresa desta análise. Confira o vínculo antes de continuar.';
    }else if(generationSequence===metadataSequence)S.generationError=reads[1].reason?.status===404?'Os documentos fiscais vinculados não estão disponíveis. Confira os relatórios ou prepare uma nova importação.':reads[1].reason?.message||'Não foi possível conferir os relatórios vinculados.';
    const usesReference=S.fiscalDraft.rbt12Source==='SIMPLES_SECTION_22'&&S.fiscalDraft.rbt12ExtractionId===fiscal.rbt12ExtractionId&&S.fiscalDraft.rbt12DocumentId===fiscal.rbt12DocumentId;
    if(reads[2].status==='fulfilled'){
      const reference=reads[2].value;
      if(reference&&usesReference){if(S.reference!==reference)S.pdfStatus='';S.reference=reference;}
    }else if(usesReference)S.pdfStatus=reads[2].reason?.message||'Não foi possível confirmar a leitura do extrato. Verifique o PDF vinculado.';
    // O erro do PDF pertence ao campo RBT12; não transforma entradas/saídas já concluídas em documentos com erro.
    if(generationSequence===metadataSequence&&(generationUnavailable||reads[1].status==='rejected'&&reads[1].reason?.status===404)){
      S.generation=null;S.source=null;S.generationUnavailable=true;
      if(generationUnavailable)S.generationError=error;
      S.metadataState='error';S.metadataKey=key;
    }
    S.evidenceError=S.generationError||error;
    S.evidenceState=S.evidenceError?'error':'ready';
    evidenceTask=null;refreshEvidence();refreshGuidance();
  })().catch(error=>{
    if(controller.signal.aborted||evidenceTask!==task||!currentContext(id,sequence))return;
    evidenceTask=null;S.evidenceState='error';S.evidenceError=error.message||'Não foi possível conferir os documentos fiscais.';refreshEvidence();
  });
  return task.promise;
}
async function openAnalysis(id,{record=null}={}) {
  if(!uuid(id))throw new Error('A identificação da análise é inválida. Abra a empresa pela carteira.');
  cancelPdfTask();
  const sequence=++S.sequence;
  cancelEvidence();cancelMetadata();
  releaseWizard();
  $('#analyses-app').innerHTML='<div class="initial">'+loadingMarkup({title:'Abrindo a análise…',detail:'Buscando os dados salvos desta empresa.'})+'</div>';
  // The company entry route already received this authenticated summary in the
  // same action. Reuse it once; explicit reloads still read the current record.
  const opened=assertAnalysis(record||(await analysisRequest(apiPath('/'+encodeURIComponent(id)+'?summary=1'))).analysis);
  if(sequence!==S.sequence)return;
  if(opened.id!==id)throw new Error('A resposta não corresponde à análise selecionada. Abra a empresa pela carteira.');
  S.analysis=null;adoptAnalysis(opened);S.generateRequest=null;
  S.difalEnabledMemory.analysis=null;
  S.paste={text:'',preview:null,error:'',replaceConfirmed:false,open:false,pending:false};S.detailOpen={};
  S.accountingAverageRaw=null;S.accountingYearRaw=null;
  S.modalSteps={};S.modalReturn=null;
  S.generation=null;S.source=null;S.generationError='';S.reference=null;S.documentStatus=null;S.pdfStatus='';
  S.documentUploads={};S.documentIssuerUf=null;S.documentUfEdited=false;
  S.evidenceState='idle';S.evidenceError='';S.evidenceKey=null;
  S.metadataState='idle';S.metadataKey=null;S.generationUnavailable=false;
  const query=new URLSearchParams(location.search),sector=query.get('sector');
  S.fiscalDifalChoice=savedDifalChoice(S.analysis.fiscal);
  S.sector=['fiscal','accounting'].includes(sector)?sector:null;S.versionsOpen=query.get('view')==='versions';S.versionsData=null;
  S.modalKind=query.get('view')==='settings'?'config':S.sector;
  S.modalOpen=!!S.modalKind;
  if(S.modalKind){const step=normalizeWizardStep(S.modalKind,query.get('step'));if(step)S.modalSteps[S.modalKind]=step;}
  clearError();renderDetail();
  if(query.get('resumed')==='1')feedback('Esta empresa já tinha uma análise. Retomamos o trabalho e preservamos os regimes e dados já salvos.','info');
  if(S.versionsOpen){await loadVersions(1);$('#analysis-versions')?.scrollIntoView({block:'start',behavior:'instant'});}
  else if(query.get('view')==='review')$('#analysis-generation')?.scrollIntoView({block:'start',behavior:'instant'});
}

function schedule() {
  const period=S.analysis&&analysisPeriodFor(S.analysis,S.source,S.generation);
  if(!S.reference||!period?.sourceYear)return null;
  const months=period.availableMonths||period.includedMonths||[],key=months.join(',');
  if(!months.length)return null;
  if(scheduleCache.reference===S.reference&&scheduleCache.months===key&&scheduleCache.source===S.source)return scheduleCache.value;
  const reports=S.source?.monthlyReports;
  let value=null;
  try{
    value=reports?.length===months.length&&reports.every((row,index)=>row.sourceMonth===months[index])
      ?buildSimulationRbt12Schedule(S.reference,reports,period)
      :buildRbt12Schedule(S.reference,months);
  }catch{}
  scheduleCache={reference:S.reference,source:S.source,months:key,value};return value;
}
function detailOptions() {
  return {analysis:S.analysis,sector:S.sector,modalKind:S.modalKind,configDraft:S.configDraft,
    fiscalDraft:S.fiscalDraft,fiscalDifalChoice:S.fiscalDifalChoice,accountingDraft:S.accountingDraft,accountingAverageRaw:S.accountingAverageRaw,accountingYearRaw:S.accountingYearRaw,source:S.source,generation:S.generation,
    evidenceState:S.evidenceState,evidenceError:S.evidenceError,
    metadataState:S.metadataState,generationUnavailable:S.generationUnavailable,
    generationError:S.generationError,reference:S.reference,schedule:schedule(),documentStatus:S.documentStatus,
    documentUploads:S.documentUploads,documentIssuerUf:S.documentIssuerUf,pdfStatus:S.pdfStatus,pdfBusy:S.pdfBusy,canWrite:writable(),configDirty:S.configDirty,
    fiscalDirty:S.fiscalDirty,accountingDirty:S.accountingDirty,pastePending:S.paste.pending,dirty:dirty(),versionsOpen:S.versionsOpen};
}
function bindAnalysisActions(root=document) {
  root.querySelectorAll('[data-analysis-action]').forEach(button=>button.onclick=()=>void handleAnalysisAction(button.dataset.analysisAction));
  root.querySelectorAll('[data-analysis-sector]').forEach(link=>link.onclick=event=>{
    if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();switchSector(link.dataset.analysisSector);
  });
}
function refreshGuidance() {
  if(!S.analysis||!$('#analysis-guidance'))return;
  const options=detailOptions(),guidance=analysisGuidance(S.analysis,options);
  $('#analysis-guidance').innerHTML=renderAnalysisGuidance(options);
  document.querySelectorAll('[data-analysis-sector-status]').forEach(host=>{
    const status=guidance.sectors[host.dataset.analysisSectorStatus];
    if(status)host.innerHTML=`<span class="analysis-tag is-${status.kind}">${esc(status.label)}</span>`;
  });
  document.querySelectorAll('[data-analysis-sector-card]').forEach(card=>{
    card.classList.toggle('is-complete',guidance.sectors[card.dataset.analysisSectorCard]?.complete===true);
  });
  const issuesOpen=$('#analysis-pending-issues')?.open;
  if($('#analysis-generation'))$('#analysis-generation').outerHTML=renderAnalysisGeneration(options);
  if(issuesOpen!==undefined&&$('#analysis-pending-issues'))$('#analysis-pending-issues').open=issuesOpen;
  if($('#analysis-generate'))$('#analysis-generate').onclick=()=>void generate();
  document.querySelectorAll('.analysis-wizard-form button:is([value="complete"],[value="generate"])').forEach(button=>button.disabled=S.configDirty||S.busy||!writable());
  bindAnalysisActions();
  refreshDraftStatus();
}
function focusSection(selector) {
  const target=$(selector);if(!target)return;
  revealWizardField(target);
  for(let parent=target.closest('details');parent;parent=parent.parentElement?.closest('details'))parent.open=true;
  target.scrollIntoView({block:'start',behavior:'instant'});
  const field=target.matches('input,select,textarea,button,a')?target:target.querySelector('input:not(:disabled),select:not(:disabled),textarea:not(:disabled),button:not(:disabled)');
  field?.focus({preventScroll:true});
}
function switchSector(sector) {
  return ['fiscal','accounting'].includes(sector)&&openWizard(sector);
}
async function handleAnalysisAction(action) {
  if(S.busy||S.pdfBusy)return;
  try {
    clearError();
    if(action==='config'){openWizard('config',{step:'choices'});return;}
    if(['fiscal','accounting'].includes(action)){
      if(switchSector(action)&&action==='accounting'&&S.paste.pending){
        setWizardStep('values');
        $('#analysis-accounting-paste-panel').open=true;focusSection('#analysis-accounting-paste-panel');
      }
      return;
    }
    if(action==='save-fiscal'||action==='save-accounting'){
      const sector=action.slice(5);if(switchSector(sector))await saveSector(sector,false);return;
    }
    if(action==='accounting-months'){
      if(!openWizard('accounting',{step:'values'}))return;
      focusSection('[data-accounting-average]');
      return;
    }
    if(action==='reference'){
      if(openWizard('fiscal',{step:'rbt12'}))focusSection('.analysis-extrato');return;
    }
    if(action==='import'){
      openWizard('fiscal',{step:'documents'});return;
    }
    if(action==='generate'){await generate();return;}
    if(action==='result'&&uuid(S.analysis.currentSimulation?.id))location.href='/simulator.html?'+new URLSearchParams({simulation:S.analysis.currentSimulation.id,current:'1',analysis:S.analysis.id});
  } catch(error){showError(error);}
}
function renderDetail() {
  if(!S.analysis)return;
  if(accountingSummaryFrame){cancelAnimationFrame(accountingSummaryFrame);accountingSummaryFrame=0;}
  S.versionsOpen=$('#analysis-versions')?.open??S.versionsOpen;
  document.querySelectorAll('#analyses-app details[id]').forEach(detail=>S.detailOpen[detail.id]=detail.open);
  S.paste.open=$('#analysis-accounting-paste-panel')?.open??S.paste.open;
  releaseWizard();
  $('#analyses-app').innerHTML=renderAnalysisDetail(detailOptions());
  document.querySelectorAll('#analyses-app details[id]').forEach(detail=>{if(Object.hasOwn(S.detailOpen,detail.id))detail.open=S.detailOpen[detail.id];});
  if($('#analysis-config-form')){
    $('#analysis-config-form').oninput=()=>{markDirty('config');};
    $('#analysis-config-form').onsubmit=event=>{event.preventDefault();if(!currentWizardState().isLast){advanceWizard();return;}void saveConfig();};
  }
  $('#analysis-versions').ontoggle=()=>{S.versionsOpen=$('#analysis-versions').open;if(S.versionsOpen&&!S.versionsData&&!S.versionsLoading)void loadVersions(1);};
  if(S.versionsData)showVersions();
  if($('#analysis-generate'))$('#analysis-generate').onclick=()=>void generate();
  bindAnalysisActions();
  bindDeleteAnalysis();
  if($('#analysis-fiscal-form'))bindFiscal();
  if($('#analysis-accounting-form'))bindAccounting();
  bindWizard();
  if($('#analysis-accounting-tools')&&(S.paste.pending||!S.accountingDraft.months.length))$('#analysis-accounting-tools').open=true;
  if(S.busy)setBusy(true);
  if(S.modalOpen&&S.modalKind==='fiscal'){void loadDocumentUf().catch(()=>{});void ensureEvidence();}
  if(S.modalOpen&&S.modalKind==='accounting')ensureAccountingMetadata();
}

function readNumber(input,{cents=false,signed=false,label='o valor'}={}) {
  if(!input)return null;
  const raw=input.value.trim();
  if(input.validity.badInput||!input.validity.valid||raw&&!new RegExp(`^${signed?'-?':''}\\d+(?:\\.\\d{1,2})?$`).test(raw)){
    revealWizardField(input);input.focus();
    throw new Error(`Confira ${label}. Informe um valor ${signed?'':'não negativo '}com até duas casas decimais.`);
  }
  if(raw==='')return null;
  const negative=raw.startsWith('-'),[whole,fraction='']=raw.replace(/^-/,'').split('.');
  const amount=(Number(whole)*100+Number(fraction.padEnd(2,'0')))*(negative?-1:1);
  if(!Number.isSafeInteger(amount)||Math.abs(amount)>100000000000000){revealWizardField(input);input.focus();throw new Error(`Confira ${label}. O valor está fora do limite aceito.`);}
  return cents?amount:amount/100;
}
function captureFiscal() {
  if(!$('#analysis-fiscal-form'))return clone(S.fiscalDraft);
  const result=clone(S.fiscalDraft);
  const cbsIbsChoice=$('#analysis-fiscal-form input[name="cbsIbsPercent"]:checked');
  if(cbsIbsChoice)result.cbsIbsPercent=Number(cbsIbsChoice.value);
  result.salesAnnex=Number($('#analysis-sales-annex')?.value||result.salesAnnex);
  result.serviceAnnex=Number($('#analysis-service-annex')?.value||result.serviceAnnex);
  if($('#analysis-icms-outside'))result.icmsOutside=$('#analysis-icms-outside').value==='outside';
  result.difalPolicy=captureDifalPolicy('analysis',result.difalPolicy);
  if(S.fiscalDifalChoice!==undefined)result.difalChoice=S.fiscalDifalChoice;
  if(result.rbt12Source==='MANUAL'){
    result.rbt12=readNumber($('#analysis-rbt12'),{label:'a RBT12'});result.rbt12ManualConfirmed=$('#analysis-rbt12-confirm')?.checked===true;
    result.rbt12ExtractionId=null;result.rbt12DocumentId=null;
  }else if(result.rbt12Source==='NOT_REQUIRED'||result.rbt12Source==='NOT_PROVIDED'){
    result.rbt12Source='NOT_PROVIDED';result.rbt12=null;result.rbt12ExtractionId=null;result.rbt12DocumentId=null;result.rbt12ManualConfirmed=false;
  }
  if(Array.isArray(result.monthlyOverrides))result.monthlyOverrides=result.monthlyOverrides.map(row=>{
    const host=document.querySelector(`[data-fiscal-month="${row.sourceMonth}"]`);if(!host)return row;
    const groups=Object.fromEntries(ADJUSTMENT_FIELDS.map(([key,label],index)=>[key,readNumber(host.querySelector(`[data-fiscal-field="${key}"]`),{signed:index<3,label:label+' em '+monthLabel(row.sourceMonth)})]));
    return {sourceMonth:row.sourceMonth,groups,serviceRevenue:readNumber(host.querySelector('[data-fiscal-field=serviceRevenue]'),{label:'a receita de serviços em '+monthLabel(row.sourceMonth)})};
  });
  S.fiscalDraft=result;return clone(result);
}
function captureAccounting({saving=false}={}) {
  if(!$('#analysis-accounting-form'))return clone(S.accountingDraft);
  // Merely opening/closing a legacy analysis does not convert its saved months.
  if(!S.accountingDirty&&(!saving||S.accountingDraft.months.length))return clone(S.accountingDraft);
  const year=Number($('#analysis-new-source-year').value);
  if(!Number.isInteger(year)||year<2000||year>2099){
    $('#analysis-new-source-year').focus();throw new Error('Informe o ano dos documentos entre 2000 e 2099.');
  }
  const values=Object.fromEntries(ACCOUNTING_FIELDS.map(([key,label])=>[key,readNumber(
    document.querySelector(`[data-accounting-average="${key}"]`),{cents:true,label:'a média mensal de '+label})]));
  const next={months:accountingAverageMonths(values,year),monthlyAverage:{version:'MONTHLY_AVERAGE_V1',values}};
  S.accountingDraft=next;
  return clone(S.accountingDraft);
}

function captureConfig(){
  if($('#analysis-fiscal-form')){
    const config={...S.configDraft,year:Number($('#analysis-fiscal-year').value),regimeSelection:selectionFrom($('#analysis-fiscal-form'))};
    S.configDirty=config.year!==S.analysis.config.year||JSON.stringify(config.regimeSelection)!==JSON.stringify(S.analysis.config.regimeSelection);
    S.configDraft=config;
  }
  if($('#analysis-config-form'))S.configDraft={...S.configDraft,year:Number($('#analysis-config-year').value),regimeSelection:selectionFrom($('#analysis-config-form'))};
  return S.configDraft;
}
function captureAll(){captureConfig();if($('#analysis-fiscal-form'))captureFiscal();if($('#analysis-accounting-form'))captureAccounting();}

function adoptConfigResponse(value,priorFiscalRevision) {
  const saved=assertAnalysis(value);
  if(saved.id!==S.analysis.id||saved.clientId!==S.analysis.clientId||saved.config.revision!==(S.draftRevisions.config??S.analysis.config.revision)+1){
    throw new Error('A atualização dos regimes ainda não foi confirmada. Seus campos continuam nesta tela.');
  }
  if(S.fiscalDirty&&S.draftRevisions.fiscal===priorFiscalRevision&&saved.fiscal.revision===priorFiscalRevision+1){
    S.draftRevisions.fiscal=saved.fiscal.revision;
  }
  S.configDirty=false;adoptAnalysis(saved,{preserveDrafts:true});
}

async function saveConfig() {
  if(S.busy||!writable())return;
  try {
    clearError();captureAll();const config=S.configDraft,priorFiscalRevision=S.analysis.fiscal.revision;
    if(config.year===S.analysis.config.year&&JSON.stringify(config.regimeSelection)===JSON.stringify(S.analysis.config.regimeSelection)){
      S.configDirty=false;S.modalOpen=false;renderDetail();feedback('As escolhas da análise já estão salvas.');wizardReturnTarget()?.focus();return;
    }
    setBusy(true,'Salvando os regimes e o ano desta análise…');
    const response=await analysisRequest(apiPath('/'+S.analysis.id+'/config?summary=1'),{method:'PATCH',body:{expectedConfigRevision:S.analysis.config.revision,year:config.year,regimeSelection:config.regimeSelection}});
    adoptConfigResponse(response.analysis,priorFiscalRevision);S.generateRequest=null;
    S.modalOpen=false;
    feedback('Escolhas salvas. Confira os setores antes de atualizar a DRE.');
  } catch(error){showError(error);}
  finally{if(S.busy){setBusy(false);renderDetail();if(!S.modalOpen)wizardReturnTarget()?.focus();}}
}

async function patchSector(sector,data,complete) {
  const id=S.analysis.id,sequence=S.sequence,revision=S.draftRevisions[sector]??S.analysis[sector].revision;
  const response=await analysisRequest(apiPath('/'+id+'/'+sector+'?summary=1'),{method:'PATCH',body:{
    expectedSectorRevision:revision,expectedConfigRevision:S.draftRevisions.config??S.analysis.config.revision,complete,data}});
  const saved=assertAnalysis(response.analysis);
  if(!currentContext(id,sequence)||saved.id!==id||saved.clientId!==S.analysis.clientId||saved[sector].revision<=revision||
     saved.revision<S.analysis.revision||complete&&saved[sector].status!=='COMPLETE'){
    throw new Error('O salvamento ainda não foi confirmado. Seus valores permanecem nesta tela. Confira a análise salva antes de continuar.');
  }
  S[sector+'Dirty']=false;adoptAnalysis(saved,{preserveDrafts:true});S.generateRequest=null;
  return S.analysis;
}

async function saveSector(sector,complete,generateAfter=false) {
  if(S.busy||!writable())return;
  try {
    clearError();
    if(complete&&sector==='accounting'&&S.paste.pending){
      focusSection('#analysis-accounting-paste-panel');
      throw new Error('Confira e aplique a colagem ou use Limpar colagem antes de concluir o Contábil.');
    }
    captureConfig();const data=sector==='fiscal'?captureFiscal():captureAccounting({saving:true});
    if(sector==='accounting'&&S.accountingDirty&&!S.analysis.accounting.data.monthlyAverage&&data.monthlyAverage&&
       S.analysis.accounting.data.months.some(row=>ACCOUNTING_FIELDS.some(([key])=>Number.isSafeInteger(row[key])))&&
       !confirm('Aplicar as médias editadas aos nove meses de janeiro a setembro? Os lançamentos por competência serão substituídos pelas médias.'))return;
    if(S.configDirty)throw new Error('Na etapa Regimes, clique em Continuar para salvar as escolhas antes de salvar o setor.');
    const difalUfPending=complete&&sector==='fiscal'&&['partial','pending'].includes(assessAnalysisDifal(detailOptions()).entry.state);
    if(complete&&sector==='fiscal')validateDifalChoice('analysis',S.analysis.config.regimeSelection,data.difalPolicy,{required:S.fiscalDifalChoice===null});
    if(complete&&sector==='accounting'&&data.monthlyAverage){
      const values=data.monthlyAverage.values;
      const missing=ACCOUNTING_FIELDS.find(([key])=>values[key]===null);
      if(missing){
        const field=document.querySelector(`[data-accounting-average="${missing[0]}"]`);revealWizardField(field);field?.focus();
        throw new Error(`Informe a média mensal de ${missing[1]}. Use zero somente quando não houver essa despesa.`);
      }
    }
    setBusy(true,`${complete?'Concluindo':'Salvando'} o trabalho ${sectorName(sector)}…`);
    if(!generateAfter||S[sector+'Dirty']||S.analysis[sector].status!=='COMPLETE'){
      await patchSector(sector,data,complete);
    }
    if(complete){S.modalOpen=false;if(sector==='accounting')collapseAccountingTools();}
    if(generateAfter){setBusy(false);renderDetail();await generate({sector,revision:S.analysis[sector].revision});return;}
    feedback(complete&&difalUfPending?'Fiscal concluído. Atenção: existem linhas com UF pendente no DIFAL de entrada. Confira o relatório; a DRE usa o CFOP para estimar compras nacionais quando aplicável, conforme a política vigente.':complete?`${sectorName(sector)} concluído. ${hasLocalWork()?'Há preenchimentos locais que ainda precisam ser conferidos e salvos.':S.analysis.readiness.ready?'Os dois setores estão prontos para gerar a DRE.':S.analysis.readiness.partial?.allowed?'Você já pode gerar a DRE com aviso do setor pendente ou completar o outro setor.':'Acompanhe abaixo o que ainda falta para gerar.'}`:`Trabalho ${sectorName(sector)} salvo. Você pode continuar depois nesta mesma análise.`,difalUfPending?'warning':'');
  } catch(error){
    if(sector==='fiscal'&&String(error.code||'').startsWith('RBT12_'))S.modalSteps.fiscal='rbt12';
    if(sector==='fiscal'&&['ANALYSIS_FISCAL_INCOMPLETE','SIMULATOR_INCOMPLETE','ANALYSIS_GENERATION_UNAVAILABLE'].includes(error.code))S.modalSteps.fiscal='documents';
    if(sector==='accounting'&&error.code==='ACCOUNTING_MONTHS_MISMATCH'){
      S.modalSteps.accounting='values';S.detailOpen['analysis-accounting-tools']=true;
      if($('#analysis-accounting-tools'))$('#analysis-accounting-tools').open=true;
    }
    showError(error);
  }
  finally{if(S.busy){setBusy(false);renderDetail();if(!S.modalOpen)wizardReturnTarget()?.focus();}}
}

function editFiscalAdjustments() {
  try{
    if(!S.source?.monthlyReports?.length)throw new Error('Confira os documentos fiscais antes de editar os valores por competência.');
    captureAll();S.fiscalDraft.monthlyOverrides=S.source.monthlyReports.map(row=>({sourceMonth:row.sourceMonth,
      groups:Object.fromEntries(ADJUSTMENT_FIELDS.map(([key])=>[key,row.fields[key]/100])),serviceRevenue:row.fields.serviceRevenueCents/100}));
    markDirty('fiscal');renderDetail();$('#analysis-fiscal-adjustments').open=true;
  }catch(error){showError(error);}
}
function refreshDifalAssessment() {
  const host=$('#analysis-difal-view');if(!host||!S.analysis)return;
  const active=document.activeElement?.id,open=$('#analysis-difal-details')?.open;
  const assessment=assessAnalysisDifal(detailOptions());
  const reading=S.metadataState==='loading'||Object.values(assessment).some(item=>item.state==='reading');
  host.innerHTML=renderDifalChoice(S.analysis.config.regimeSelection,S.fiscalDraft.difalPolicy,
    {choice:S.fiscalDifalChoice,assessment,reading,companyCode:S.analysis.company?.code})||'<p>Os regimes selecionados não utilizam antecipação de entrada.</p>';
  refreshDifalControls('analysis',S.fiscalDraft.difalPolicy,S.analysis.config.regimeSelection,S.fiscalDifalChoice);
  if(open&&$('#analysis-difal-details')&&!$('#analysis-difal-details').hidden)$('#analysis-difal-details').open=true;
  const documents=$('#analysis-difal-documents');if(documents)documents.onclick=()=>setWizardStep('documents');
  const retry=$('#analysis-difal-retry');if(retry){retry.disabled=S.busy||reading;retry.textContent=reading?'Conferindo…':'Atualizar leitura';retry.onclick=()=>void retryDifalEvidence();}
  if(active&&host.contains(document.getElementById(active)))document.getElementById(active)?.focus({preventScroll:true});
}
async function retryDifalEvidence() {
  if(!S.analysis||S.busy||S.metadataState==='loading')return;
  const record=S.analysis,sequence=S.sequence,key=evidenceKey(record);
  // Recheck only the linked reports and their tax estimates. Existing source
  // reconciliation errors and RBT12 fields keep their independent state.
  const pending=generationMetadata(record,{force:true,forceDifal:true});
  refreshDifalAssessment();
  try {await pending;}catch{}
  if(currentContext(record.id,sequence)&&evidenceKey(S.analysis)===key)refreshEvidence();
}
function bindFiscal() {
  refreshDifalAssessment();
  refreshDifalControls('analysis',S.fiscalDraft.difalPolicy,S.analysis.config.regimeSelection,S.fiscalDifalChoice===undefined?difalChoice(S.fiscalDraft.difalPolicy,S.analysis.config.regimeSelection):S.fiscalDifalChoice);
  $('#analysis-fiscal-form').oninput=event=>{
    if(event.target.name==='regime'||event.target.id==='analysis-fiscal-year'){markDirty('config');return;}
    if(event.target.matches('[data-outgoing-difal-choice]')&&isOutgoingDifalCompany(S.analysis.company?.code)){
      S.fiscalDraft.difalPolicy=selectOutgoingDifal(S.fiscalDraft.difalPolicy,event.target.value?event.target.value.split(','):[]);
    }
    if(event.target.matches('[data-difal-choice],[data-analysis-difal-enabled],[data-analysis-difal-operation]'))changeDifal('analysis',event.target);
    markDirty('fiscal');
    if(event.target.id==='analysis-rbt12'&&$('#analysis-rbt12-confirm'))$('#analysis-rbt12-confirm').checked=false;
  };
  $('#analysis-fiscal-form').onsubmit=event=>{event.preventDefault();const intent=event.submitter?.value;void saveSector('fiscal',intent==='complete'||intent==='generate',intent==='generate');};
  bindFiscalDocumentActions();bindInlineRbt12();
  for(const [id,mode] of [['analysis-extrato-none','NOT_PROVIDED'],['analysis-extrato-pdf','SIMPLES_SECTION_22'],['analysis-extrato-manual','MANUAL']])if($('#'+id))$('#'+id).onclick=()=>{
    if(S.busy||S.pdfBusy||!writable())return;
    const previous=S.fiscalDraft;
    // Choosing another source explicitly discards the current reference, including
    // an unfinished manual value. Other fiscal fields retain their validation.
    S.fiscalDraft={...previous,rbt12Source:mode};
    try{captureAll();S.fiscalDraft.rbt12=null;S.fiscalDraft.rbt12ExtractionId=null;S.fiscalDraft.rbt12ManualConfirmed=false;if(mode!=='SIMPLES_SECTION_22')S.fiscalDraft.rbt12DocumentId=null;S.reference=null;S.pdfStatus='';S.documentStatus=null;markDirty('fiscal');renderDetail();$('#analysis-rbt12')?.focus();}catch(error){S.fiscalDraft=previous;showError(error);}
  };
  if($('#analysis-rbt12-pdf'))$('#analysis-rbt12-pdf').onchange=event=>{const file=event.target.files?.[0];if(file)void readPdf(file);};
  if($('#analysis-read-selected-pdf'))$('#analysis-read-selected-pdf').onclick=()=>{const file=$('#analysis-rbt12-pdf').files?.[0];if(file)void readPdf(file);else showError(new Error('Selecione o extrato em PDF antes de iniciar a leitura.'));};
  if($('#analysis-extrato-status'))$('#analysis-extrato-status').onclick=()=>void checkPdf();
  if($('#analysis-extrato-retry'))$('#analysis-extrato-retry').onclick=()=>void retryPdf();
  if($('#analysis-edit-adjustments'))$('#analysis-edit-adjustments').onclick=editFiscalAdjustments;
  if($('#analysis-retry-evidence'))$('#analysis-retry-evidence').onclick=()=>void ensureEvidence({force:true});
  if($('#analysis-replace-missing-documents'))$('#analysis-replace-missing-documents').onclick=()=>void prepareImport();
  if($('#analysis-clear-adjustments'))$('#analysis-clear-adjustments').onclick=()=>{
    if(!confirm('Usar os valores dos relatórios em todas as competências? Os ajustes ainda não salvos nesta análise serão retirados. A última DRE salva permanece disponível até você atualizar o resultado.'))return;
    try{captureAll();S.fiscalDraft.monthlyOverrides=null;markDirty('fiscal');renderDetail();$('#analysis-fiscal-adjustments').open=true;}catch(error){showError(error);}
  };
}

function refreshDocumentUploads() {
  refreshDifalAssessment();
  const reports=$('#analysis-fiscal-documents-view');if(!reports)return;
  reports.innerHTML=renderFiscalReports(detailOptions());bindFiscalDocumentActions();
}
async function loadDocumentUf() {
  const id=S.analysis?.id,sequence=S.sequence;if(!id||S.documentIssuerUf!==null)return;
  const items=await clients();
  if(currentContext(id,sequence)&&!S.documentUfEdited&&S.documentIssuerUf===null){
    S.documentIssuerUf=normalizeUf(items.find(item=>item._id===S.analysis.clientId)?.uf);
    refreshDocumentUploads();
  }
}
function bindFiscalDocumentActions() {
  const blocked=()=>S.busy||S.pdfBusy||S.deleting||!writable();
  const start=$('#analysis-start-import');if(start){start.onclick=()=>void prepareImport();start.disabled=blocked()||hasPendingDocuments();}
  const uf=$('[data-analysis-document-uf]');if(uf){
    uf.disabled=blocked()||hasPendingDocuments();
    uf.onchange=()=>{if(blocked()||hasPendingDocuments())return;S.documentIssuerUf=normalizeUf(uf.value);S.documentUfEdited=true;};
  }
  document.querySelectorAll('[data-analysis-add-document]').forEach(button=>{
    const type=button.dataset.analysisAddDocument;
    button.disabled=blocked();
    // Open in the click's user activation; no network round trip before the chooser.
    button.onclick=()=>{if(!blocked())$(`[data-analysis-document-file="${type}"]`)?.click();};
  });
  document.querySelectorAll('[data-analysis-document-file]').forEach(input=>{
    input.disabled=blocked();
    input.onchange=()=>{const file=input.files?.[0];input.value='';if(file)void addFiscalDocument(input.dataset.analysisDocumentFile,file);};
  });
  document.querySelectorAll('[data-analysis-document-drop]').forEach(card=>{
    card.ondragover=event=>{event.preventDefault();if(!blocked())card.classList.add('is-dragging');};
    card.ondragleave=()=>card.classList.remove('is-dragging');
    card.ondrop=event=>{
      event.preventDefault();card.classList.remove('is-dragging');if(blocked())return;
      const type=card.dataset.analysisDocumentDrop,files=event.dataTransfer?.files;
      if(files?.length!==1){S.documentUploads[type]={error:'Adicione um arquivo por vez neste cartão.'};refreshDocumentUploads();return;}
      void addFiscalDocument(type,files[0]);
    };
  });
  document.querySelectorAll('[data-analysis-document-retry]').forEach(button=>{
    button.disabled=blocked();button.onclick=()=>void addFiscalDocument(button.dataset.analysisDocumentRetry,null,{retry:true});
  });
}
async function inlineDocumentGeneration(type,state) {
  if(S.analysis.fiscal.data.generationId){
    try { return await generationMetadata(S.analysis,{force:true}); }
    catch(error){if(error.status!==404)throw error;}
    if(!confirm('Os documentos anteriores estão indisponíveis. Preparar novos relatórios para esta análise? A última DRE salva e os dados preenchidos continuarão disponíveis.'))return null;
  }
  if(S.fiscalDirty)await patchSector('fiscal',S.fiscalDraft,false);
  const response=await analysisRequest(apiPath('/'+S.analysis.id+'/fiscal/import?summary=1'),{method:'POST',body:{expectedSectorRevision:S.analysis.fiscal.revision,expectedConfigRevision:S.analysis.config.revision}});
  adoptAnalysis(response.analysis,{preserveDrafts:true});
  if(!uuid(response.generationId)||S.analysis.fiscal.data.generationId!==response.generationId)throw new Error('Não foi possível confirmar os documentos preparados. Atualize a análise antes de continuar.');
  S.documentUploads={[type]:state};
  return generationMetadata(S.analysis,{force:true});
}
async function addFiscalDocument(type,file,{retry=false}={}) {
  if(S.busy||S.pdfBusy||S.deleting||!writable()||!['PURCHASES','SALES'].includes(type))return;
  const prior=S.documentUploads[type];
  if(prior?.pending&&!retry)return;
  const state=retry&&prior?prior:{fileName:file?.name||'',status:'reading',progress:'',error:'',pending:null};
  S.documentUploads[type]=state;
  try {
    clearError();captureAll();
    if(S.configDirty)throw new Error('Salve as escolhas de regimes e ano antes de adicionar os documentos.');
    setBusy(true,`Lendo o relatório de ${type==='SALES'?'saídas':'entradas'}…`);state.error='';state.status='reading';refreshDocumentUploads();
    await loadDocumentUf();
    // The generation lookup is read-only. Validate the file before preparing the first import.
    let generation;
    if(S.analysis.fiscal.data.generationId){
      try{generation=await generationMetadata(S.analysis,{force:true});}catch(error){if(error.status!==404)throw error;}
    }
    const company=generation?.companies.find(item=>item.clientId===S.analysis.clientId);
    let resume=type==='SALES'?company?.sales:company?.purchase;
    if(resume&&['CANCELLED','INVALID'].includes(resume.status))resume=null;
    if(resume?.status==='COMPLETED'&&!state.pending)throw new Error('Este documento já foi adicionado. Use Conferir relatório para abri-lo.');
    if(file&&isReadyToFinalize(resume)&&file.name!==resume.fileName)throw new Error('Já existe um arquivo enviado neste cartão. Use Retomar leitura para concluir esse documento.');
    const progress=message=>{state.progress=message;activity.update({title:message,detail:state.fileName||'Conferindo o documento desta empresa.'});refreshDocumentUploads();};
    if(!state.pending&&resume?.status!=='PROCESSING'&&!isReadyToFinalize(resume)){
      if(!resume&&!normalizeUf(S.documentIssuerUf))throw new Error('Selecione a UF da empresa e adicione o arquivo novamente.');
      state.review=await readFiscalDocument(file,{type,companyCode:S.analysis.company.code,issuerUf:S.documentIssuerUf,resume,onProgress:progress});
      state.file=file;state.fileName=file.name;state.repairs=state.review.repairs||[];
    }
    state.status='preparing';progress('Preparando o envio…');
    if(!generation&&hasPendingDocuments())throw new Error('Os documentos deste envio não estão disponíveis. Atualize a análise para conferir o progresso salvo.');
    if(!generation)generation=await inlineDocumentGeneration(type,state);
    S.documentUploads[type]=state;
    if(!generation){state.status='';state.progress='Envio não iniciado.';return;}
    // Keep a pending attempt tied to its original source even if another tab changed the analysis.
    if(state.pending&&state.pending.generationId!==generation._id)throw new Error('Os documentos vinculados mudaram. Atualize a análise antes de retomar o envio.');
    if(S.fiscalDirty)await patchSector('fiscal',S.fiscalDraft,false);
    if(S.analysis.fiscal.data.generationId!==generation._id)throw new Error('Os documentos da análise mudaram. Atualize antes de continuar.');
    // The previous page checked this on navigation. Inline uploads must also
    // reject a generation replaced by another tab before writing any document.
    const latest=assertAnalysis((await analysisRequest(apiPath('/'+S.analysis.id+'?summary=1'))).analysis);
    if(latest.id!==S.analysis.id||latest.clientId!==S.analysis.clientId||latest.fiscal.data.generationId!==generation._id||
       latest.fiscal.revision!==S.analysis.fiscal.revision||latest.config.revision!==S.analysis.config.revision){
      throw Object.assign(new Error('A análise foi atualizada em outra aba. Confira o trabalho salvo antes de enviar o documento.'),{status:409,code:'ANALYSIS_CONFLICT'});
    }
    cancelEvidence();S.source=null;S.evidenceState='idle';S.evidenceKey=null;S.evidenceError='';
    state.status='uploading';
    const job=await uploadFiscalDocument({file:state.file,review:state.review,type,generationId:generation._id,clientId:S.analysis.clientId,issuerUf:S.documentIssuerUf,resume,pending:state.pending,
      onPending:pending=>{state.pending=pending;},onProgress:progress});
    state.status='completed';state.fileName=job.fileName;state.file=null;state.review=null;
    const freshCompany=generation.companies.find(item=>item.clientId===S.analysis.clientId),key=type==='SALES'?'sales':'purchase';
    freshCompany[key]=job;freshCompany[key+'JobId']=job._id;S.generation=generation;
    S.metadataState='ready';S.metadataKey=evidenceKey(S.analysis);
    readGenerationDifal(S.analysis,generation);
    feedback(`${type==='SALES'?'Saídas':'Entradas'} adicionadas. Você pode continuar nesta tela.`,'success');
  } catch(error){state.status='error';state.error=error.message||'Não foi possível enviar o documento. Tente novamente.';state.progress=state.pending?.job?'Seu progresso foi salvo. Tente novamente para continuar o mesmo documento.':
      state.pending?'O arquivo continua nesta aba para uma nova tentativa.':'';
    if(error.code==='ANALYSIS_CONFLICT')showError(error);
  } finally {
    if(S.busy){setBusy(false);renderDetail();}else refreshDocumentUploads();
  }
}
function documentImportUrl(generationId,type,company=null) {
  const job=type==='SALES'?company?.sales:company?.purchase;
  const jobId=(type==='SALES'?company?.salesJobId:company?.purchaseJobId)||job?._id;
  return '/purchases.html?'+new URLSearchParams({generation:generationId,client:S.analysis.clientId,guided:'1',analysis:S.analysis.id,type,...(jobId?{job:jobId}:{})});
}
async function prepareImport({type='PURCHASES',reuse=false}={}) {
  if(S.busy||S.pdfBusy||S.deleting||!writable()||hasPendingDocuments())return;
  try {
    clearError();captureAll();
    // Importing must precede, not depend on, the choice to include detected DIFAL.
    if(S.paste.pending)throw new Error('Há uma colagem do Contábil ainda não aplicada. Confira e aplique os dados ou use Limpar colagem antes de abrir a importação fiscal.');
    if(S.accountingDirty)throw new Error('Salve o trabalho Contábil antes de abrir a importação fiscal. As despesas ainda não salvas continuam nesta tela.');
    if(S.configDirty)throw new Error('Salve as escolhas da análise antes de preparar os documentos fiscais.');
    if(!['PURCHASES','SALES'].includes(type))throw new Error('Escolha o documento de entradas ou de saídas.');
    setBusy(true,'Preparando o envio do documento desta empresa…');
    // A card action resumes the current import. Only a confirmed missing source
    // may fall through to explicit replacement; network failures never create one.
    if(reuse&&S.analysis.fiscal.data.generationId){
      let generation;
      try{generation=await generationMetadata(S.analysis,{force:true});}
      catch(error){if(error.status!==404)throw error;}
      if(generation){
        const company=generation.companies.find(item=>item.clientId===S.analysis.clientId);
        if(S.fiscalDirty)await patchSector('fiscal',S.fiscalDraft,false);
        if(S.analysis.fiscal.data.generationId!==generation._id)throw new Error('Os documentos da análise mudaram. Atualize antes de continuar.');
        setBusy(false);location.href=documentImportUrl(generation._id,type,company);return;
      }
    }
    if(S.analysis.fiscal.data.generationId&&!confirm('Preparar novos relatórios de entradas e saídas? A análise passará a aguardar os novos arquivos; os dados do Contábil, a última DRE salva e os relatórios anteriores continuarão disponíveis.'))return;
    if(S.fiscalDirty)await patchSector('fiscal',S.fiscalDraft,false);
    const response=await analysisRequest(apiPath('/'+S.analysis.id+'/fiscal/import?summary=1'),{method:'POST',body:{expectedSectorRevision:S.analysis.fiscal.revision,expectedConfigRevision:S.analysis.config.revision}});
    adoptAnalysis(response.analysis);S.documentUploads={};
    if(!uuid(response.generationId)||S.analysis.fiscal.data.generationId!==response.generationId)throw new Error('Não foi possível confirmar os relatórios preparados. Atualize a análise antes de continuar.');
    setBusy(false);location.href=documentImportUrl(response.generationId,type);
  } catch(error){showError(error);}
  finally{if(S.busy){setBusy(false);renderDetail();}}
}

function bindInlineRbt12() {
  const input=$('#analysis-inline-rbt12-pdf'),button=$('#analysis-add-rbt12-document');
  if(input){input.disabled=S.busy||S.pdfBusy||!writable();input.onchange=event=>{const file=event.target.files?.[0];event.target.value='';if(file)void readPdf(file);};}
  if(button){button.disabled=S.busy||S.pdfBusy||!writable();button.onclick=()=>{if(!S.busy&&!S.pdfBusy&&writable())input?.click();};}
  const options=$('#analysis-inline-rbt12-view');if(options)bindAnalysisActions(options);
}
function pdfProgress(message){
  if(S.pdfBusy&&S.busy)activity.update({title:message,detail:'Extrato do Simples · aguarde a confirmação.'});
  S.pdfStatus=message;
  for(const id of ['analysis-pdf-status','analysis-inline-pdf-status']){const host=$('#'+id);if(host)host.textContent=message;}
}
function beginPdfTask(){
  const task={analysisId:S.analysis.id,sequence:S.sequence,clientId:S.analysis.clientId,cnpj:S.analysis.company.cnpj,
    documentId:S.fiscalDraft.rbt12DocumentId,controller:new AbortController()};
  pdfTask=task;return task;
}
function currentPdfTask(task){return pdfTask===task&&!task.controller.signal.aborted&&currentContext(task.analysisId,task.sequence);}
function assertPdfTask(task){if(!currentPdfTask(task))throw new DOMException('Operação cancelada.','AbortError');}
function cancelPdfTask(){
  if(!pdfTask)return;
  const task=pdfTask;pdfTask=null;task.controller.abort();S.pdfBusy=false;
  if(S.busy)setBusy(false);
}
function finishPdfTask(task){
  if(!task||pdfTask!==task)return;
  pdfTask=null;S.pdfBusy=false;
  if(currentContext(task.analysisId,task.sequence)&&S.busy){setBusy(false);renderDetail();}
}
function pdfContext(task){return {clientId:task.clientId,cnpj:task.cnpj,documentId:task.documentId,signal:task.controller.signal,
  onProgress:message=>{if(currentPdfTask(task))pdfProgress(message);}};}
async function savePdfReference(reference,task) {
  assertPdfTask(task);
  S.reference=reference;S.fiscalDraft={...S.fiscalDraft,rbt12Source:'SIMPLES_SECTION_22',rbt12ExtractionId:reference.extractionId,
    rbt12DocumentId:reference.documentId||S.fiscalDraft.rbt12DocumentId,rbt12:reference.rbt12Cents/100,rbt12ManualConfirmed:false};
  S.fiscalDirty=true;await patchSector('fiscal',S.fiscalDraft,false);
  assertPdfTask(task);
  pdfProgress('Leitura confirmada e salva no Fiscal. Confira a seção 2.2 antes de concluir o setor.');
}
async function readPdf(file) {
  if(S.busy||!writable())return;
  let task;
  try {
    clearError();captureAll();if(S.configDirty)throw new Error('Salve os regimes da análise antes de adicionar o extrato.');
    task=beginPdfTask();
    S.pdfBusy=true;setBusy(true,'Armazenando e lendo o extrato desta empresa…');
    const reference=await uploadAnalysisExtraction({...pdfContext(task),file,onStored:async documentId=>{
      assertPdfTask(task);task.documentId=documentId;
      S.reference=null;S.documentStatus=null;S.fiscalDraft={...S.fiscalDraft,rbt12Source:'SIMPLES_SECTION_22',rbt12DocumentId:documentId,
        rbt12ExtractionId:null,rbt12:null,rbt12ManualConfirmed:false};S.fiscalDirty=true;
      await patchSector('fiscal',S.fiscalDraft,false);
      assertPdfTask(task);
    }});
    assertPdfTask(task);
    pdfProgress('Seção 2.2 lida. Salvando a referência RBT12 no Fiscal…');
    await savePdfReference(reference,task);feedback('Extrato lido e vinculado à análise. O Fiscal ainda precisa ser concluído.');
  } catch(error){
    if(task&&!currentPdfTask(task))return;
    if(error.documentId)S.fiscalDraft.rbt12DocumentId=error.documentId;
    if(error.documentStatus)S.documentStatus=error.documentStatus;
    pdfProgress((error.message||'A leitura não foi confirmada.')+(S.fiscalDraft.rbt12DocumentId?' O PDF vinculado pode ser conferido ou lido novamente.':''));
    showError(error);
  } finally{finishPdfTask(task);}
}
async function checkPdf() {
  if(S.busy)return;
  let task;
  try {
    clearError();captureAll();task=beginPdfTask();S.pdfBusy=true;setBusy(true,'Conferindo a leitura do documento armazenado…');
    const context=pdfContext(task),status=await analysisDocumentStatus(context);assertPdfTask(task);S.documentStatus=status;
    if(status.status==='READY'&&!status.error&&!status.lastError&&uuid(status.extractionId)){
      const reference=await loadAnalysisExtraction({...context,extractionId:status.extractionId});
      assertPdfTask(task);
      if(writable())await savePdfReference(reference,task);else{S.reference=reference;pdfProgress('Leitura do documento armazenado confirmada.');}
      feedback('Leitura do PDF recuperada.');
    }else {
      S.reference=null;
      pdfProgress(analysisDocumentReadingMessage(status));
      feedback('A seção 2.2 ainda precisa ser confirmada.','info');
    }
  } catch(error){if(task&&!currentPdfTask(task))return;pdfProgress(error.message);showError(error);}
  finally{finishPdfTask(task);}
}
async function retryPdf() {
  if(S.busy||!writable())return;
  let task;
  try {
    clearError();captureAll();if(S.configDirty)throw new Error('Salve os regimes da análise antes de ler o extrato novamente.');
    task=beginPdfTask();
    S.pdfBusy=true;setBusy(true,'Retomando a leitura do PDF armazenado…');
    S.reference=null;S.fiscalDraft.rbt12ExtractionId=null;S.fiscalDraft.rbt12=null;S.fiscalDraft.rbt12ManualConfirmed=false;
    S.fiscalDraft.rbt12Source='SIMPLES_SECTION_22';S.fiscalDirty=true;await patchSector('fiscal',S.fiscalDraft,false);
    assertPdfTask(task);
    const reference=await retryAnalysisExtraction(pdfContext(task));await savePdfReference(reference,task);
    feedback('Nova leitura do extrato confirmada e salva. Confira os dados antes de concluir o Fiscal.');
  } catch(error){if(task&&!currentPdfTask(task))return;if(error.documentStatus)S.documentStatus=error.documentStatus;pdfProgress(error.message);showError(error);}
  finally{finishPdfTask(task);}
}

function expectedAccountingMonths() {
  const expected=accountingSourceMonths(S.analysis,S.source,S.generation,S.accountingDraft.months);
  if(expected.length||!usesFixedAnalysisPeriod(S.analysis))return expected;
  const years=[...new Set(S.accountingDraft.months.filter(row=>isAnalysisMonth(row.sourceMonth)).map(row=>Number(row.sourceMonth.slice(0,4))))];
  return years.length===1?analysisMonthsForYear(years[0]):[];
}
function refreshAccountingSummary() {
  const host=$('#analysis-accounting-summary');if(!host)return;
  const open=$('#analysis-average-months')?.open??S.detailOpen['analysis-average-months'];
  host.innerHTML=renderAccountingAverageProjection(detailOptions());
  if($('#analysis-average-months'))$('#analysis-average-months').open=!!open;
  const year=accountingAverageYear(detailOptions()),values=accountingAverageInputValues(S.accountingAverageRaw,accountingAverage(S.accountingDraft,year).values);
  for(const [key] of ACCOUNTING_FIELDS){
    const total=document.querySelector(`[data-average-period-total="${key}"]`);
    if(total)total.textContent=values[key]===null?'Informe o valor mensal':money(values[key]*9/100)+' em 9 meses';
  }
}
function scheduleAccountingSummary() {
  if(accountingSummaryFrame||!$('#analysis-accounting-summary'))return;
  accountingSummaryFrame=requestAnimationFrame(()=>{accountingSummaryFrame=0;refreshAccountingSummary();});
}

function collapseAccountingTools() {
  const panel=$('#analysis-average-months');if(panel)panel.open=false;
  S.detailOpen['analysis-average-months']=false;
}
function bindAccounting() {
  bindAccountingSourceActions();
  const form=$('#analysis-accounting-form');
  form.oninput=event=>{
    if(event.target.matches('[data-accounting-average]')){
      S.accountingAverageRaw??={};
      S.accountingAverageRaw[event.target.dataset.accountingAverage]=event.target.value;
      // Keep the literal input immediately; metadata/other-sector responses may rerender.
      markDirty('accounting');scheduleAccountingSummary();
    }else if(event.target.id==='analysis-new-source-year'){
      S.accountingYearRaw=event.target.value;markDirty('accounting');scheduleAccountingSummary();
    }
  };
  form.onsubmit=event=>{event.preventDefault();const intent=event.submitter?.value;void saveSector('accounting',intent==='complete'||intent==='generate',intent==='generate');};
  const zero=$('#analysis-zero-empty');
  if(zero)zero.onclick=()=>{
    if(S.busy||!writable())return;
    const empty=[...form.querySelectorAll('[data-accounting-average]')].filter(input=>input.value===''&&!input.validity.badInput);
    if(!empty.length)return feedback('Não há médias mensais em branco.','info');
    if(!confirm(`Preencher ${empty.length} média(s) mensal(is) com R$ 0,00? Use zero somente nas contas sem despesa. Os valores serão aplicados aos nove meses ao salvar.`))return;
    S.accountingAverageRaw??={};
    for(const input of empty){input.value='0.00';S.accountingAverageRaw[input.dataset.accountingAverage]='0.00';}
    markDirty('accounting');refreshAccountingSummary();
  };
}

async function generate(savedSector) {
  if(S.busy||!writable())return;
  const id=S.analysis.id,sequence=S.sequence;
  try {
    clearError();
    if(S.paste.pending)throw new Error('Confira e aplique a colagem do Contábil ou use Limpar colagem antes de gerar.');
    if(hasLocalWork())throw new Error('Salve as alterações antes de gerar.');
    // An older background read must never replace the explicit verification
    // while an update is being confirmed, even at the same analysis revision.
    cancelEvidence();
    setBusy(true,'Conferindo os dados disponíveis antes de gerar…');
    // prepare-dre checks the full source and expected revision itself. For a
    // saved draft, don't perform that same expensive check in a preceding GET.
    const directPreparation=S.analysis.readiness.canCompleteAccounting===true&&S.analysis.accounting.status==='DRAFT';
    let saved=directPreparation?await prepareSavedAccounting(S.analysis):assertAnalysis((await analysisRequest(apiPath('/'+id))).analysis);
    if(!currentContext(id,sequence))return;
    if(hasLocalWork())throw new Error('Salve os preenchimentos pendentes antes de gerar. Seus valores continuam nesta tela.');
    if(savedSector&&saved[savedSector.sector].revision!==savedSector.revision)throw new Error('O setor foi alterado após o salvamento. Confira os valores atualizados antes de gerar.');
    if(saved.id!==id||saved.clientId!==S.analysis.clientId||saved.revision<S.analysis.revision)throw new Error('A conferência não corresponde à análise atual. Confira os dados e tente novamente.');
    if(!directPreparation)saved=await prepareSavedAccounting(saved);
    if(!currentContext(id,sequence)||hasLocalWork())return;
    adoptAnalysis(saved,{preserveDrafts:true});
    const guidance=analysisGuidance(S.analysis,detailOptions());
    // An explicit update is a calculation request, even when the revision was not edited.
    if(!guidance.canGenerate&&!guidance.currentResult)throw new Error('Confira os dados disponíveis e as pendências indicadas antes de gerar.');
    const attempt=dreGenerationAttempt(saved,guidance,S.generateRequest);
    if(guidance.partialGeneration&&attempt!==S.generateRequest&&!confirm(guidance.generationConfirmation)){S.generateRequest=null;return;}
    S.generateRequest=attempt;
    setBusy(true,guidance.partialGeneration?'Gerando a DRE com os dados disponíveis…':'Recalculando os quatro regimes com os dados salvos do Fiscal e do Contábil…');
    const response=await analysisRequest(apiPath('/'+id+'/generate?summary=1'),{method:'POST',body:attempt.body});
    if(!currentContext(id,sequence))return;
    adoptAnalysis(verifiedPublication(response,saved));
    S.generateRequest=null;S.versionsData=null;
    setBusy(false);location.href='/simulator.html?'+new URLSearchParams({simulation:response.simulation._id,current:'1',analysis:id});
  } catch(error){
    if(!currentContext(id,sequence))return;
    if(error.status===409||error.status===422)S.generateRequest=null;
    showError(error);
  }
  finally{if(S.busy&&currentContext(id,sequence)){setBusy(false);renderDetail();}}
}

function showVersions() {
  if(!S.versionsData||!$('#analysis-version-list'))return;
  $('#analysis-version-list').innerHTML=renderAnalysisVersions({...S.versionsData,currentId:S.analysis.currentSimulation?.id,analysisId:S.analysis.id});
  document.querySelectorAll('[data-versions-page]').forEach(button=>button.onclick=()=>void loadVersions(Number(button.dataset.versionsPage)));
}
async function loadVersions(page) {
  if(S.versionsLoading||!S.analysis)return;
  const id=S.analysis.id,sequence=S.sequence;S.versionsLoading=true;
  try {
    $('#analysis-version-list').innerHTML=loadingMarkup({title:'Carregando a última DRE…',detail:'Buscando o último resultado salvo desta empresa.',compact:true});
    const response=await analysisRequest(apiPath('/'+id+'/versions?'+new URLSearchParams({page:String(page)})));
    if(!currentContext(id,sequence))return;
    if(!Array.isArray(response.items))throw new Error('Não foi possível confirmar a última DRE salva.');
    S.versionsData={items:response.items,pagination:pagination(response)};showVersions();
  } catch(error){if(currentContext(id,sequence)&&$('#analysis-version-list')){
    $('#analysis-version-list').innerHTML=`<p class="analysis-note">${esc(error.message)}</p><button type="button" id="analysis-retry-versions">Tentar novamente</button>`;
    $('#analysis-retry-versions').onclick=()=>void loadVersions(page);
  }}finally{S.versionsLoading=false;}
}

async function boot() {
  $('#analyses-app').innerHTML='<div class="initial">'+loadingMarkup({title:'Carregando suas análises…',detail:'Conferindo seu acesso e o trabalho salvo.'})+'</div>';
  try {
    const session=await analysisRequest('/api/auth/session');S.user=session.user;
    const query=new URLSearchParams(location.search),id=query.get('id'),clientId=query.get('client');
    const progress=!id&&query.get('view')==='preenchimento';
    mountNavigation(S.user,progress?'history':'analyses');
    if(!S.user||S.user.mustChangePassword){
      $('#analyses-app').innerHTML=`<section class="analysis-empty"><h1>${S.user?.mustChangePassword?'Redefina sua senha para continuar':'Entre para acessar as análises'}</h1><p>Use a conta da equipe Maximum para consultar empresas, documentos e resultados.</p><a class="analysis-button primary" href="/">Acessar painel</a></section>`;return;
    }
    if(id)await openAnalysis(id);
    else if(progress){
      document.title='Preenchimento por setor · Maximum CNPJ';
      document.querySelector('.crumb strong').textContent='Relatórios';
      const {openSectorReport}=await import('./analysis-sector-report.js');
      await openSectorReport($('#analyses-app'),writable());
    }
    else if(query.get('view')==='new')await openNew(clientId||'');
    else if(clientId)await openCompany(clientId);
    else if(!writable()||query.get('view')==='list'||query.has('search')||query.has('page')||query.has('deleted'))await openList();
    else await openNew();
  } catch(error){
    showError(error);
    if($('#analyses-app .initial'))$('#analyses-app').innerHTML=error?.status===404?
      '<section class="analysis-empty"><h2>Análise não encontrada</h2><p>Este trabalho pode ter sido excluído. Abra a carteira para consultar as análises disponíveis ou iniciar uma nova.</p><a class="analysis-button primary" href="/analyses.html">Ver análises</a></section>':
      '<section class="analysis-empty"><h2>Não foi possível abrir as análises</h2><p>Confira sua sessão e tente novamente.</p><a class="analysis-button" href="/analyses.html">Tentar novamente</a><a href="/">Acessar painel</a></section>';
  }
}
window.addEventListener('beforeunload',event=>{if(hasLocalWork()||S.busy||S.pdfBusy||S.deleting){event.preventDefault();event.returnValue='';}});
window.addEventListener('pagehide',()=>pdfTask?.controller.abort());
boot();
