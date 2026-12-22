import {requestTimeoutMs} from './dre-request-timing.js?fiscal=0.77.18-1m';
import {analysisRequest} from './analyses-api.js';
import {addCompanyDreButton} from './company-dre.js';
import {loadingMarkup} from './ui-loading.js';
import {monthlyProjection, monthlyDifal, baselineMonth, calculateMonthlySimulation, MONTHLY_MODEL_VERSION} from './simulator-monthly.js';
import {buildSimulationRbt12Schedule, reconcileSection22Extraction} from './simulator-rbt12.js';
import {renderOperationAudit,renderRbt12Schedule,renderAnticipationSource,buildDifalApplicationView,difalApplicationSummary,renderDifalAppliedSource,renderPartialDataNotice} from './simulator-source-view.js';
import {buildMonthlyDre,hasJanSepIncomeTax} from './simulator-calendar.js';
import {renderSection22,renderMonthlyDre,isSection22} from './simulator-extrato-view.js';
import {annualizeReports, projectScenario, projectDifal} from './simulator-projection.js';
import {renderProjectionCard} from './simulator-projection-view.js';
import {renderRevenueReconciliationEditor} from './simulator-revenue-view.js';
import {buildDrePresentation,dreReportMemory} from './simulator-dre.js';
import {filterDreVisibleRegimes,resolveDreVisibleRegimeIds} from './simulator-dre-visibility.js';
import {DRE_EXPANDABLE_GROUP_KEYS,renderAnnualDre,renderDreCompleteDetails,renderDrePrintCalendar,renderDrePrintDocument} from './simulator-dre-view.js';
import {buildDreCsv,buildDreExportPayload} from './simulator-dre-export.js';
import {buildDrePdfRequest,fetchDrePdf} from './simulator-dre-download.js';
import {mountNavigation} from './navigation.js';
import {renderSimulationCharts} from './simulation-charts.js';
import {OUTGOING_DIFAL_REGIMES,outgoingDifalRegimes,createEmptyDraft, calculateSimulation, defaultDifalPolicy, parseDifalPolicy, upgradeDifalPolicy, resolveDifalApplication, OUTGOING_DIFAL_MESSAGE, CALCULATOR_SOURCE_COMMIT, TAX_SOURCES, CBS_IBS_OPTIONS, regularIssPolicyForCompany, NET_SERVICES_ISS_POLICY_VERSION} from './simulator-engine.js';
import {JAN_SEP_POLICY,JAN_SEP_MODEL_VERSION,assertCompleteAnalysisPeriod} from './analysis-period.js';
import {selectAvailableRbt12Months} from './simulator-period-selection.js';
import {financialWarningDetail,renderFinancialAlerts,visibleSourceWarnings} from './financial-alerts-view.js';
import {DIFAL_OPT_IN_VERSION,normalizeUf} from './difal.js';
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const moneyFormatter = new Intl.NumberFormat('pt-BR', {style:'currency',currency:'BRL'});
const percentFormatter = new Intl.NumberFormat('pt-BR', {maximumFractionDigits:2});
const money = value => value == null || !Number.isFinite(Number(value)) ? '—' : moneyFormatter.format(Number(value));
const pct = value => value == null ? '—' : percentFormatter.format(value * 100) + '%';
const date = value => value ? new Date(value).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}) : '—';
const MONTH_NAMES=['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
const competenceLabel = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value||'') ? `${MONTH_NAMES[Number(value.slice(5))-1]} / ${value.slice(0,4)}` : String(value||'—');
const sumMoney = values => values.every(Number.isFinite)?values.reduce((total,value)=>total+Math.round(value*100),0)/100:null;
const IMPORTED = ['salesOptantCents','salesNonOptantCents','salesCpfCents','purchasesOptantCents','purchasesNonOptantCents'];
const MANUAL = ['serviceRevenue','salaries','benefits','adminExpenses','rent','cardExpenses','financialExpenses','financialIncome'];
const DIFAL_REGIMES=[['pure','Simples puro'],['hybrid','Simples híbrido']];
const REGULAR_DIFAL_OPTIONS=[['presumed','Lucro Presumido'],['actual','Lucro Real']];
const LEGACY_DIFAL_REGIMES=[...DIFAL_REGIMES,...REGULAR_DIFAL_OPTIONS];
const DIFAL_OPERATIONS=[['entry','DIFAL de entrada','Compras · antecipação de ICMS'],['exit','DIFAL de saída','Vendas interestaduais elegíveis']];
const S = {source:null,savedAccounting:null,accountingEdits:{},user:null,key:'',result:null,months:1,edited:false,snapshot:null,parentId:null,pending:null,saving:false,viewPeriod:'annual',dreReportPeriod:'complete',readonly:false,rbt12ExtractionId:null,rbt12Data:null,rbt12DocumentId:null,rbt12DocumentConfirmed:false,rbt12DocumentRetryable:false,rbt12Sequence:0,pdfOperation:null,pdfUrl:null,readingPdf:false,calendarRegime:null,projectionKind:'sales',guided:false,guidedStage:false,guidedResume:false,rbt12Mode:'NONE',serviceMigration:null,draftMigrationNotice:null,dreShowPercent:false,dreVisibleRegimeIds:null,dreMonthView:true,dreMonth:0,dreContext:null,expandedDreGroups:new Set(DRE_EXPANDABLE_GROUP_KEYS),detailStates:new Map(),monthlyInputs:[],entry:0};
let dreContextCache=null;
const drePdf={operation:null,status:'',error:false,snapshot:null,optionsKey:null};
const localTaxesOutside = () => S.readonly ? S.snapshot?.draft?.icmsOutside===true : $('#icms-outside')?.value==='outside';
const hasImportedServices = () => S.source?.revenueSplit?.version === 'SALES_SERVICES_V1' && Number.isSafeInteger(S.source.fields?.serviceRevenueCents);
const isImportedField = key => IMPORTED.includes(key) || (key === 'serviceRevenue' && hasImportedServices());
const actualMonths=()=>Array.isArray(S.source?.monthlyReports)&&(!S.readonly||S.snapshot?.result?.method==='REPORT_MONTHS_V1');
const fixedAnalysisPeriod=()=>S.source?.analysisPeriod?.version===JAN_SEP_POLICY;
// A compact Jan–Sep calendar may omit months; its selected index is not a month number.
const dreMonthNumber=()=>fixedAnalysisPeriod()?Number((S.result?.result?.analysisPeriod?.includedMonths||S.source.analysisPeriod.includedMonths)[S.dreMonth]?.slice(5)):S.dreMonth+1;
const sourceProjection=()=>actualMonths()?{...monthlyProjection(S.source.monthlyReports),...(fixedAnalysisPeriod()?{analysisPeriod:S.source.analysisPeriod}:{})}:annualizeReports(S.source.fields,S.months);
const outgoingEligible = () => S.source?.outgoingDifalEligible===true;
const difalProjection = () => S.readonly ? S.snapshot?.difalProjection || null : actualMonths()?monthlyDifal(S.source.monthlyReports,S.source.sales.jobId):projectDifal(S.source.sales.difal, S.months, S.source.sales.jobId, outgoingEligible());
function rbt12Schedule(){
  if(S.readonly)return S.snapshot?.rbt12Schedule||S.snapshot?.result?.rbt12Schedule||null;
  if(!actualMonths()||S.rbt12Mode==='MANUAL'||S.source.sourceKind==='ACCOUNTING_ONLY'||
    (S.rbt12Mode==='PDF'&&!S.rbt12Data))return null;
  return buildSimulationRbt12Schedule(S.rbt12Mode==='PDF'?S.rbt12Data:null,S.source.monthlyReports,S.source.analysisPeriod);
}
function referenceValue(row){
  if(!Number.isSafeInteger(row?.rbt12Cents))return '—';
  return money(row.rbt12Cents/100)+(row.status==='CONFIRMED'?'':' (estimativa)');
}
function difalSourceApplication(direction){
  const reports=actualMonths()?S.source.monthlyReports:[],row=S.readonly?reports.find(item=>item.month===dreMonthNumber()):reports[S.entry];
  const rbt12=S.readonly?null:value('rbt12'),schedule=S.readonly?null:rbt12Schedule();
  const rbt12ByMonth=Object.fromEntries(reports.map(item=>{const reference=schedule?.rows.find(entry=>entry.sourceMonth===item.sourceMonth);return [item.sourceMonth,S.rbt12Mode==='MANUAL'?rbt12:Number.isSafeInteger(reference?.rbt12Cents)?reference.rbt12Cents/100:null];}));
  const projection=direction==='exit'?difalProjection():null;
  return buildDifalApplicationView({direction,outgoingDifalEligible:outgoingEligible(),policy:S.difalPolicy,reports,row,rbt12ByMonth,rbt12,
    currentCents:projection?.monthlyCents??null,totalCents:projection?.annualCents??null,sourceEstimate:direction==='exit'?S.source.sales?.difal:null,icmsOutside:localTaxesOutside(),snapshot:S.readonly?S.snapshot:null,monthIndex:S.dreMonth});
}
function updateAnticipationSource(){
  const host=$('#simulator-anticipation');if(!host)return;
  const reports=S.source.monthlyReports,row=S.readonly?reports?.find(item=>item.month===dreMonthNumber()):reports?.[S.entry];
  const open=host.querySelector('[data-anticipation-disclosure],[data-anticipation-source-disclosure]')?.open||false,auditOpen=host.querySelector('[data-anticipation-audit]')?.open||false;
  const sourceHtml=renderAnticipationSource({reports,row,open,adjusted:S.readonly?S.edited:actualMonths()&&monthHasAdjustments(S.entry)});
  host.innerHTML=renderDifalAppliedSource({view:Array.isArray(reports)?difalSourceApplication('entry'):null,sourceHtml,auditOpen});
}
function updateRbt12Schedule(){
  const host=$('#rbt12-schedule');if(host)host.innerHTML=renderRbt12Schedule(rbt12Schedule());
}
function savedDifalPolicy(snapshot){
  const value=snapshot?.result?.outgoingDifalDisabled?snapshot.result.difalPolicy||snapshot?.draft?.difalPolicy:snapshot?.draft?.difalPolicy||snapshot?.result?.difalPolicy;
  if(!value)return null;
  try{return snapshot?.result?.outgoingDifalDisabled?editableDifalPolicy(value,snapshot.source?.outgoingDifalEligible===true):parseDifalPolicy(value);}catch{return null;}
}
function editableDifalPolicy(value,eligible=outgoingEligible()){
  const policy=upgradeDifalPolicy(value);
  if(!eligible||policy.outgoingChoice!=='INCLUDE'){
    for(const [id] of DIFAL_REGIMES)policy.operations[id].exit=false;
    if(!eligible){delete policy.outgoingChoice;delete policy.outgoingRegimes;}
  }
  return policy;
}
function outgoingSourcePreference(){
  const policy=S.source?.difalPolicy;
  return JSON.stringify([policy?.outgoingChoice??null,...outgoingDifalRegimes(policy)]);
}
function difalSelectionSummary(policy){
  const current=editableDifalPolicy(policy);
  return (outgoingEligible()?LEGACY_DIFAL_REGIMES:DIFAL_REGIMES).map(([id,name])=>`${name}: ${difalOperationSummary(current,id)}.`).join(' ')+(outgoingEligible()?'':' Saída desativada: R$ 0,00.');
}
function difalOperationSummary(policy,id){
  if(policy.outgoingRegimes&&OUTGOING_DIFAL_REGIMES.includes(id))return outgoingDifalRegimes(policy).includes(id)?'saída (vendas)':'não incluir';
  if(!policy.enabled[id])return policy.outgoingChoice==='INCLUDE'&&policy.operations?.[id]?.exit?'saída (vendas)':'não incluir';
  const operations=policy.operations?.[id];
  if(!operations)return ['pure','hybrid'].includes(id)?'entrada e saída':'saída (vendas)';
  return operations.entry&&operations.exit?'entrada e saída':operations.entry?'entrada (compras)':operations.exit?'saída (vendas)':'nenhuma operação selecionada';
}
function syncDifalControls(){
  if(S.readonly)return;
  for(const [id] of DIFAL_REGIMES){
    const input=$(`#difal-enabled-${id}`);if(input)input.checked=S.difalPolicy.enabled[id];
    for(const [operation] of DIFAL_OPERATIONS){
      const field=$(`#difal-${operation}-${id}`);if(!field)continue;
      field.checked=S.difalPolicy.operations[id][operation];field.disabled=operation==='exit'||!S.difalPolicy.enabled[id];
    }
  }
  for(const id of OUTGOING_DIFAL_REGIMES){
    const field=document.getElementById('difal-exit-'+id);
    if(field)field.checked=outgoingDifalRegimes(S.difalPolicy).includes(id);
  }
}
function difalOptions(snapshot=null){
  const readonly=!!snapshot,policy=readonly?savedDifalPolicy(snapshot):S.difalPolicy,initial=!readonly&&!!S.source.difalPolicy;
  const legacy=readonly&&policy?.version==='DIFAL_SCENARIOS_V1',chosen=readonly&&snapshot.draft?.regimeSelection?new Set(snapshot.result.regimes.map(row=>row.id)):null;
  const scoped=readonly?Array.isArray(policy?.outgoingRegimes):outgoingEligible();
  const regimes=(legacy||scoped?LEGACY_DIFAL_REGIMES:DIFAL_REGIMES).filter(([id])=>!chosen||chosen.has(id));
  if(readonly&&chosen&&!regimes.length)return '';
  const intro=readonly?'Escolhas registradas nesta versão. Os valores e os estados de aplicação permanecem como foram salvos.':outgoingEligible()?'Escolha o Lucro Presumido, o Lucro Real ou ambos para gerar o DIFAL das vendas elegíveis.':'Escolha a antecipação das compras no Simples puro, híbrido ou ambos. '+OUTGOING_DIFAL_MESSAGE;
  const controls=policy?`${legacy?'<p class="sim-help" data-difal-legacy-policy>Opções históricas: esta versão usava a regra anterior de DIFAL.</p>':''}<div class="sim-difal-options-grid">${regimes.map(([id,name])=>`<article class="sim-difal-option" data-difal-option="${id}">${readonly?`<h4>${name}</h4><strong class="sim-difal-choice">${policy.enabled[id]||outgoingDifalRegimes(policy).includes(id)||!scoped&&policy.outgoingChoice==='INCLUDE'&&policy.operations?.[id]?.exit?'Incluído por escolha':'Não incluído por escolha'}</strong><p class="sim-difal-scope">${esc(difalOperationSummary(policy,id))}</p>`:OUTGOING_DIFAL_REGIMES.includes(id)?`<h4>${name}</h4><label for="difal-exit-${id}"><input id="difal-exit-${id}" type="checkbox" data-difal-operation="exit" data-difal-operation-regime="${id}" aria-label="DIFAL de saída no ${name}" ${outgoingDifalRegimes(policy).includes(id)?'checked':''}><span>DIFAL de saída</span></label>`:`<label for="difal-enabled-${id}"><input id="difal-enabled-${id}" data-difal-regime="${id}" type="checkbox" aria-label="${outgoingEligible()?'Incluir DIFAL de entrada':'Incluir DIFAL'} no ${name}" ${policy.enabled[id]?'checked':''}><span>${name}${outgoingEligible()?' · inclusão da entrada':''}</span></label><fieldset class="sim-difal-operations"><legend>Onde incluir no ${name}?</legend>${DIFAL_OPERATIONS.map(([operation,label,description])=>`<label for="difal-${operation}-${id}"><input id="difal-${operation}-${id}" data-difal-operation="${operation}" data-difal-operation-regime="${id}" type="checkbox" aria-label="${label} no ${name}" ${policy.operations[id][operation]?'checked':''} ${(operation==='exit'||!policy.enabled[id])?'disabled':''}><span>${label}<small>${operation==='exit'?'Saída não se aplica ao Simples':description}</small></span></label>`).join('')}</fieldset>`}<p class="sim-difal-option-state" data-difal-state="${id}" role="status"></p></article>`).join('')}</div><p class="sim-help" id="difal-options-context"></p>${readonly?'':'<p class="sim-help">A antecipação das compras pode ser incluída no Simples puro e híbrido. A entrada segue a opção de ICMS da competência.</p>'}`:'<p class="sim-help" data-difal-legacy>Esta versão não registrava opções de DIFAL por regime. Consulte os valores preservados na DRE; o histórico não foi recalculado.</p>';
  return `<section id="sim-difal-options" class="sim-difal-options${readonly?' card is-readonly':''}${fixedAnalysisPeriod()?' is-fixed-period':''}" aria-labelledby="sim-difal-options-title"><h3 id="sim-difal-options-title">${fixedAnalysisPeriod()?'DIFAL · entrada e saída':'DIFAL nos cenários'}</h3><p class="sim-help">${intro}</p>${initial&&!fixedAnalysisPeriod()?`<p class="sim-difal-selection-summary" data-difal-selection-summary>${esc(difalSelectionSummary(policy))}</p><details class="sim-difal-review"><summary>Revisar DIFAL nos cenários</summary>${controls}</details>`:controls}</section>`;
}
function updateDifalOptions(){
  const host=$('#sim-difal-options');if(!host||host.querySelector('[data-difal-legacy]'))return;
  const selection=host.querySelector('[data-difal-selection-summary]');if(selection)selection.textContent=difalSelectionSummary(S.difalPolicy);
  if(!S.readonly)syncDifalControls();
  let sourceMonth,rbt12=null,regimes=null;
  if(S.readonly){
    const monthly=S.snapshot.result?.method==='REPORT_MONTHS_V1';
    const entry=monthly?S.snapshot.result.monthlyResults.find(row=>row.month===dreMonthNumber()):null;
    sourceMonth=entry?.sourceMonth;regimes=monthly?entry?.result?.regimes:S.snapshot.result?.regimes;
  }else{
    sourceMonth=actualMonths()?S.source.monthlyReports[S.entry]?.sourceMonth:null;
    const reference=sourceMonth&&S.rbt12Mode!=='MANUAL'?rbt12Schedule()?.rows.find(row=>row.sourceMonth===sourceMonth):null;
    rbt12=sourceMonth&&S.rbt12Mode!=='MANUAL'?(Number.isSafeInteger(reference?.rbt12Cents)?reference.rbt12Cents/100:null):value('rbt12');
  }
  host.querySelector('#difal-options-context').textContent=sourceMonth?`Aplicação em ${competenceLabel(sourceMonth)}${rbt12===null?'':` · RBT12 ${money(rbt12)}`}.`:(S.readonly?'Aplicação preservada desta versão.':'Aplicação conforme a RBT12 informada.');
  for(const option of host.querySelectorAll('[data-difal-option]')){
    const id=option.dataset.difalOption;
    const application=S.readonly?regimes?.find(row=>row.id===id)?.difalApplication:rbt12===null&&!OUTGOING_DIFAL_REGIMES.includes(id)?null:resolveDifalApplication({policy:S.difalPolicy,regimeId:id,rbt12,icmsOutside:localTaxesOutside(),outgoingDifalEligible:outgoingEligible()});
    const status=host.querySelector(`[data-difal-state="${id}"]`);
    status.textContent=application?.message||(S.readonly?'Estado de aplicação não registrado nesta competência.':'Informe a RBT12 para conferir a aplicação.');
    option.dataset.state=application?.reason||'UNAVAILABLE';
  }
}
function applyDifalPolicy(policy){
  try{S.difalPolicy=editableDifalPolicy(policy);}catch{S.difalPolicy=defaultDifalPolicy();}
  syncDifalControls();
}
function captureMonth(){if(!actualMonths()||S.readonly||!S.monthlyInputs[S.entry])return;const row=S.monthlyInputs[S.entry];row.groups=Object.fromEntries(IMPORTED.map(key=>[key,value(key)]));row.values=Object.fromEntries(MANUAL.map(key=>[key,value(key)]));}
function showMonth(){const row=S.monthlyInputs[S.entry];for(const key of IMPORTED)$('#'+key).value=typeof row.groups[key]==='number'?row.groups[key].toFixed(2):'';for(const key of MANUAL)$('#'+key).value=typeof row.values[key]==='number'?row.values[key].toFixed(2):key.startsWith('financial')?'0.00':'';const select=$('#report-competence');if(select)select.value=String(S.entry);}
function selectReportMonth(index){
  if(S.saving||index<0||index>=S.monthlyInputs.length)return;
  captureMonth();S.entry=index;showMonth();updateRevenue();saveDraft();
  // Browsing a different competence does not change or discard a saved result.
  if(S.result){S.dreMonth=fixedAnalysisPeriod()?Math.max(0,S.result.result.analysisPeriod.includedMonths.indexOf(S.source.monthlyReports[index].sourceMonth)):S.source.monthlyReports[index].month-1;renderResult();}
}
function monthWorkspace(){
  return `<div class="sim-month-workspace"><div class="sim-month-nav" role="group" aria-label="Navegação entre competências"><div class="sim-month-heading"><span class="eyebrow">CONFERÊNCIA MENSAL</span><label for="report-competence">Competência dos relatórios</label></div><div class="sim-month-switch"><button type="button" id="report-prev" aria-label="Competência anterior">←</button><select id="report-competence" aria-describedby="month-context">${S.source.monthlyReports.map((row,index)=>`<option value="${index}">${esc(competenceLabel(row.sourceMonth))}</option>`).join('')}</select><button type="button" id="report-next" aria-label="Próxima competência">→</button></div><span id="month-position" class="sim-month-position"></span></div><section class="sim-month-overview" aria-label="Resumo da competência"><div class="sim-month-context"><p id="month-context" role="status"></p><span id="month-adjustment-state" class="sim-state-badge"></span></div><div class="sim-month-metrics">${[['revenue','Receita utilizada'],['purchases','Compras'],['expenses','Despesas informadas'],['difal','DIFAL de saída']].map(([key,label])=>`<article><span>${label}</span><strong id="month-summary-${key}">—</strong></article>`).join('')}</div><div class="sim-month-footer"><p>Despesas são preenchidas em cada mês. ${fixedAnalysisPeriod()?`O consolidado soma os ${S.months} meses disponíveis entre janeiro e setembro.`:'O total anual soma as competências.'}</p><button type="button" id="restore-month">Restaurar receitas e compras deste mês</button></div></section>`;
}
function monthHasAdjustments(index){
  const entry=S.monthlyInputs[index],base=S.source.monthlyReports[index].fields;
  return IMPORTED.some(key=>entry.groups[key]===null||Math.round(entry.groups[key]*100)!==base[key])||entry.values.serviceRevenue===null||Math.round(entry.values.serviceRevenue*100)!==base.serviceRevenueCents;
}
function updateMonthWorkspace(){
  if(!actualMonths()||S.readonly)return;
  const entry=S.monthlyInputs[S.entry],report=S.source.monthlyReports[S.entry];
  const reference=rbt12Schedule()?.rows.find(row=>row.sourceMonth===entry.sourceMonth);
  const context=`Editando ${competenceLabel(entry.sourceMonth)}. Alterações valem somente para este mês.${reference?` RBT12 da competência: ${referenceValue(reference)}.`:''}`;
  if($('#month-context').textContent!==context)$('#month-context').textContent=context;
  $('#month-position').textContent=`${S.entry+1} de ${S.monthlyInputs.length}`;
  $('#report-prev').disabled=S.entry===0;$('#report-next').disabled=S.entry===S.monthlyInputs.length-1;
  $('#month-summary-revenue').textContent=money(sumMoney([...IMPORTED.slice(0,3).map(key=>entry.groups[key]),entry.values.serviceRevenue]));
  $('#month-summary-purchases').textContent=money(sumMoney(IMPORTED.slice(3).map(key=>entry.groups[key])));
  $('#month-summary-expenses').textContent=money(sumMoney(MANUAL.slice(1).map(key=>{const value=entry.values[key]===undefined&&key.startsWith('financial')?0:entry.values[key];return value===null?null:value*(key==='financialIncome'?-1:1);})));
  $('#month-summary-difal').textContent=difalApplicationSummary(difalSourceApplication('exit'));
  const adjusted=monthHasAdjustments(S.entry),badge=$('#month-adjustment-state');
  badge.textContent=adjusted?'Receitas ou compras ajustadas':'Receitas e compras do relatório';badge.classList.toggle('is-adjusted',adjusted);
  $('#restore-month').disabled=!adjusted;
  S.edited=S.monthlyInputs.some((_,index)=>monthHasAdjustments(index));
  document.querySelectorAll('.sim-month-workspace .sim-section-header').forEach(header=>{
    let label=header.querySelector('.sim-competence-tag');if(!label){label=document.createElement('span');label.className='sim-competence-tag';header.append(label);}
    label.textContent=competenceLabel(entry.sourceMonth);
  });
}
const servicesMigration = snapshot => !!snapshot && hasImportedServices() && snapshot.source?.revenueSplit?.version !== 'SALES_SERVICES_V1';
const canSave = () => ['admin','operator'].includes(S.user?.role);
const sourceUrl = () => '/simulator.html?'+new URLSearchParams({generation:S.source.generationId,client:S.source.clientId,...(S.parentId?{parent:S.parentId}:{})});
const documentUuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const rbt12SourceKey=()=>JSON.stringify([S.source.generationId,S.source.clientId,S.source.company.code||'',S.source.company.name||'',S.source.company.cnpj||'']);
const rbt12Context=()=>({sequence:S.rbt12Sequence,sourceKey:rbt12SourceKey(),clientId:S.source.clientId,documentId:S.rbt12DocumentId});
const currentRbt12=context=>context.sequence===S.rbt12Sequence&&context.sourceKey===rbt12SourceKey()&&context.documentId===S.rbt12DocumentId&&S.rbt12Mode==='PDF';
const fail = error => { $('#simulator-error').textContent = error.message || String(error); };
async function api(path, options={}) {
  const processingPdf=options.method?.toUpperCase()==='POST'&&path.split('?')[0]==='/api/simples';
  const controller = new AbortController(), timer = setTimeout(()=>controller.abort(),processingPdf?285000:requestTimeoutMs(path,options.method?.toUpperCase()));
  try {
    const response = await fetch(path,{credentials:'same-origin',...options,signal:controller.signal});
    const data = await response.json().catch(()=>null);
    if (!response.ok) throw Object.assign(new Error((data?.message || 'O servidor não conseguiu concluir a operação. Tente novamente.')+(data?.requestId?' Código: '+data.requestId+'.':'')),{status:response.status,code:data?.error});
    if(!data)throw new Error('O servidor retornou uma resposta incompleta. Tente novamente.');
    return data;
  } catch(error) { if(error.name === 'AbortError') {
    if(processingPdf)throw new Error('A leitura do PDF demorou a responder. Nenhuma RBT12 foi confirmada nesta tela. Verifique a leitura armazenada antes de reprocessar.');
    if(path.startsWith('/api/v4/simples-documents'))throw new Error(path.endsWith('/status')?'Não foi possível verificar a leitura armazenada a tempo. Tente verificar novamente.':path.endsWith('/process-urls')?'A preparação da leitura demorou a responder. O PDF original permanece armazenado; tente novamente.':'A preparação do envio do PDF demorou a responder. Tente enviar novamente.');
    if(path.startsWith('/api/simples'))throw new Error('Não foi possível recuperar a leitura do extrato a tempo. Tente novamente.');
    if(path.endsWith('/refresh'))throw new Error('A conferência da DRE demorou a responder. Tente novamente para retomar a mesma atualização.');
    throw new Error('O servidor demorou a responder. Tente salvar novamente para confirmar o mesmo registro.');
  } throw error; }
  finally { clearTimeout(timer); }
}
function moneyField(id, label, help, imported=false, readonly=false, signed=false) {
  return `<div class="sim-field${imported?' sim-field-imported':''}"><div class="sim-field-label"><label for="${id}">${label}${readonly?'':' *'}</label>${imported?'<span class="sim-field-origin" aria-hidden="true">Relatório</span>':id==='salesRevenue'?'<span class="sim-field-origin" aria-hidden="true">Calculado</span>':''}</div><div class="sim-money-control"><span aria-hidden="true">R$</span><input id="${id}" name="${id}" type="number" min="${signed?'-1000000000000':'0'}" max="1000000000000" step="0.01" inputmode="decimal" ${readonly?'readonly':'required'} placeholder="${id==='rbt12'?'Leia o PDF':'0,00'}" aria-describedby="${id}-help"></div><small id="${id}-help">${help}</small></div>`;
}
function section(number,title,subtitle,content,id) {
  return `<section class="card sim-section" id="${id}"><div class="sim-section-header"><span class="sim-number">${number}</span><div><h2>${title}</h2><p>${subtitle}</p></div></div>${content}</section>`;
}
function fixedPeriodNotice(){
  const period=S.source.analysisPeriod,count=period.includedMonths.length;
  return `<section class="card sim-fixed-period${period.complete?'':' is-pending'}" aria-label="Período fixo da análise"><div><span class="eyebrow">JANELA · JANEIRO A SETEMBRO</span><h2>Janeiro a setembro de ${esc(period.sourceYear)}</h2><p>${count} de 9 competências disponíveis nos relatórios. Outubro a dezembro ficam fora desta análise.</p></div><strong>${period.complete?`${count} ${count===1?'mês incluído':'meses incluídos'}`:'Documentos pendentes'}</strong><select id="period-months" hidden disabled aria-label="Meses do período fixo"><option value="${count}">${count} ${count===1?'mês':'meses'}</option></select><input id="period-confirm" type="checkbox" hidden disabled ${period.complete?'checked':''}><p id="period-explanation" class="sim-help">${period.complete?`O resultado soma somente ${count} ${count===1?'mês':'meses'}, sem projeção. ${period.missingMonths.length?'Fora do cálculo: '+period.missingMonths.map(competenceLabel).map(esc).join(', ')+'.':''}`:'Importe ao menos uma competência disponível nas entradas ou saídas.'}</p></section>`;
}
function display(prefill=null) {
  cancelDrePdf();
  S.readonly=false; S.result=null; S.snapshot=null; S.pending=null; S.rbt12Mode='NONE'; S.serviceMigration=servicesMigration(prefill)?{previousServices:Number(prefill.draft.values.serviceRevenue)||0}:null;S.draftMigrationNotice=null;clearRbt12();
  S.dreContext=null;dreContextCache=null;
  S.entry=0;S.monthlyInputs=[];
  S.difalPolicy=editableDifalPolicy(S.source.difalPolicy);
  const automaticPeriod=S.source.periodBasis==='COLUMN_H'&&Number.isInteger(S.source.reportMonths);
  if(automaticPeriod)S.months=S.source.reportMonths;
  if(fixedAnalysisPeriod())S.months=S.source.analysisPeriod.includedMonths.length;
  if(fixedAnalysisPeriod()&&!S.source.monthlyReports?.length){
    $('#simulator-app').innerHTML=`<section class="card sim-empty"><h1>${esc(S.source.company.name)}</h1><h2>Complete os documentos de janeiro a setembro</h2><p>Os relatórios atuais não confirmam competências disponíveis dentro do período fixo. Importe entradas e saídas para continuar.</p><a class="sim-back" href="/generations.html?id=${encodeURIComponent(S.source.generationId)}">Conferir relatórios →</a></section>${fixedPeriodNotice()}${sourceCard()}`;
    return;
  }
  const periodText=fixedAnalysisPeriod()?fixedPeriodNotice():automaticPeriod ? `<details class="card sim-source sim-period-details"><summary>Período confirmado · ${S.months} ${S.months===1?'mês':'meses'}<span>${esc(S.source.period.startMonth)} a ${esc(S.source.period.endMonth)}</span></summary><div class="sim-period"><label for="period-months">Meses nos relatórios<select id="period-months" disabled><option value="${S.months}">${S.months} ${S.months===1?'mês':'meses'}</option></select></label><label class="sim-confirm"><input id="period-confirm" type="checkbox" checked disabled>Confirmado pela coluna H. Compras e vendas podem ter dias diferentes na mesma competência.</label></div><p id="period-explanation" class="sim-help"></p></details>` :
    `<section class="card sim-source sim-period-manual"><h2>Confirme o período dos relatórios</h2><p class="sim-help">Informe quantos meses estão incluídos nos dois arquivos.</p><div class="sim-period"><label for="period-months">Meses nos relatórios<select id="period-months">${Array.from({length:12},(_,i)=>`<option value="${i+1}">${i+1} ${i?'meses':'mês'}</option>`).join('')}</select></label><label class="sim-confirm"><input id="period-confirm" type="checkbox" required>Compras e vendas correspondem ao mesmo período.</label></div><p id="period-explanation" class="sim-help"></p></section>`;
  $('#simulator-app').innerHTML = `<div id="simulator-intro">${hero(false)}</div><div class="sim-context">${sourceCard()}<div id="simulation-notices"></div></div>
    <form id="simulator-form"><fieldset id="simulation-fields"><p class="sim-form-guidance">Valores em reais (R$). Campos com * são obrigatórios; informe 0 quando não houver valor.</p><div id="simulator-projection"></div>${periodText}
    ${section('01','Extrato e cenário','RBT12 / PGDAS-D é opcional. Informe manualmente, importe o PDF ou continue sem essa referência.',`<div class="sim-pdf-grid"><div class="sim-field sim-pdf-upload"><label for="rbt12-pdf">Extrato ou declaração do Simples Nacional (PDF)</label><div class="sim-upload-controls"><input id="rbt12-pdf" type="file" accept="application/pdf,.pdf"><button type="button" id="rbt12-read">Ler RBT12</button></div><small id="rbt12-status" role="status" aria-live="polite">Selecione o extrato ou a declaração PGDAS-D em PDF para conferir a seção 2.2. Até 8 MiB.</small><div class="sim-pdf-actions"><button type="button" id="rbt12-view-original" hidden>Ver PDF original</button><button type="button" id="rbt12-view-searchable" hidden>Ver PDF pesquisável</button><button type="button" id="rbt12-reprocess" hidden>Ler novamente</button><button type="button" id="rbt12-check-status" hidden>Verificar leitura</button><a id="rbt12-download" hidden>Baixar PDF pesquisável</a></div></div>${moneyField('rbt12','RBT12 do PA · seção 2.2','Referência do PA do extrato. O cálculo mensal usa a janela de cada competência.',false,true)}</div><div id="rbt12-details"></div><div id="rbt12-schedule"></div><div class="sim-rbt12-mode"><div class="sim-rbt12-choices" role="group" aria-label="Origem opcional da RBT12"><button type="button" id="rbt12-none" aria-pressed="true">Não informar agora</button><button type="button" id="rbt12-manual" aria-pressed="false">Informar manualmente</button><button type="button" id="rbt12-use-pdf" aria-pressed="false">Importar PDF (opcional)</button></div><p class="sim-help" id="rbt12-omitted-notice">Você pode gerar e salvar sem RBT12 ou extrato. ${actualMonths()?'A estimativa gerencial do Simples usa as receitas disponíveis nos relatórios de vendas. Confira os meses faltantes.':'Sem relatórios por competência, informe uma referência para calcular o Simples.'}</p><div id="rbt12-manual-notice" hidden><p class="sim-help">Digite a RBT12 informada no PGDAS-D para a alíquota, já proporcionalizada quando aplicável ao início de atividade. Este campo não é o valor do DAS a pagar. O PDF não é necessário. O valor manual fica fixo nas competências deste cenário.</p><label class="sim-confirm" for="rbt12-manual-confirm"><input id="rbt12-manual-confirm" type="checkbox">Confirmo a RBT12 usada para a alíquota, incluindo a proporcionalização quando aplicável.</label></div></div><div class="sim-fields sim-scenario-fields"><div class="sim-field"><label for="cbs-ibs-percent">Redução da alíquota de CBS/IBS</label><select id="cbs-ibs-percent">${CBS_IBS_OPTIONS.map(({percent,label,effective})=>`<option value="${percent}">${label} · alíquota de ${effective.toFixed(2).replace('.',',')}%</option>`).join('')}</select><small>A alíquota selecionada entra no divisor da receita e no cálculo dos débitos. Para os créditos, o simulador desconta o ICMS da compra elegível e divide por 1 + CBS + IBS do grupo fornecedor.</small></div><div class="sim-field"><label for="simulation-year">Ano da simulação</label><select id="simulation-year"><option>2027</option><option>2028</option></select></div><div class="sim-field"><label for="sales-annex">Atividade das vendas</label><select id="sales-annex"><option value="1">Comércio · Anexo I</option><option value="2">Indústria · Anexo II</option></select></div><div class="sim-field"><label for="service-annex">Categoria dos serviços</label><select id="service-annex"><option value="3">Anexo III</option><option value="4">Anexo IV</option><option value="5">Anexo V</option></select></div></div><div class="sim-field sim-local-tax-choice"><label for="icms-outside">ICMS e ISS no cenário do Simples</label><select id="icms-outside" aria-describedby="icms-outside-help"><option value="inside">Dentro do DAS</option><option value="outside">Fora do DAS — situação já confirmada</option></select><small id="icms-outside-help">O limite geral de receita é R$ 4,8 milhões. O sublimite de R$ 3,6 milhões trata do ICMS/ISS e não significa exclusão automática do Simples. Escolha fora do DAS somente se essa situação já foi conferida para o período. A RBT12 não bloqueia o cálculo pelo sublimite. Na sexta faixa com ICMS/ISS dentro do DAS, as parcelas locais usam os coeficientes da quinta faixa; confirme RBA/RBAA antes do uso fiscal.</small></div>${difalOptions()}`,'sim-section-extrato')}
    ${actualMonths()?monthWorkspace():''}
    ${section('02','Vendas e serviços','Valores mensais após devoluções · confira os valores e os ajustes do cenário.',`<div class="sim-fields">${moneyField('serviceRevenue','Vendas de serviços',actualMonths()?'Serviços desta competência, separados das mercadorias.':hasImportedServices()?'Média mensal dos serviços do relatório. Serviços 9000 e a locação 9005002 entram aqui, sem repetir nos grupos de mercadorias.':'Informe o valor mensal. Use 0 se não houver.',hasImportedServices())}${moneyField('salesRevenue','Vendas após devoluções','Soma dos três grupos abaixo, já após devoluções e com os ajustes informados. Saldos negativos geram alerta e permitem continuar.',false,true,true)}</div><div class="sim-fields sales">${moneyField('salesOptantCents','Vendas a optantes SN · após devoluções','Informe o valor após devoluções. O grupo pode ficar abaixo de zero.',true,false,true)}${moneyField('salesNonOptantCents','Vendas a não optantes SN · após devoluções','Inclui não confirmados; exclui CPFs. Informe o valor após devoluções, inclusive quando negativo.',true,false,true)}${moneyField('salesCpfCents','Vendas a CPFs · após devoluções','Clientes identificados por CPF. Informe o valor após devoluções, inclusive quando negativo.',true,false,true)}</div><div id="simulator-revenue-reconciliation"></div><div id="simulator-difal"></div>${S.serviceMigration?`<div class="sim-note" id="sim-service-migration"><h3>Confira a separação de serviços nesta nova versão</h3><p>Os valores importados foram restaurados pela classificação atual. A receita de serviços agora fica separada das mercadorias. O valor mensal de serviços informado na versão anterior era <strong>${money(S.serviceMigration.previousServices)}</strong>; ele pode já estar incluído nas vendas antigas. Confira o campo Vendas de serviços antes de simular.</p>${S.serviceMigration.previousServices>0?'<label class="sim-confirm"><input id="service-migration-confirm" type="checkbox" required>Revisei os serviços importados e o valor anterior, sem duplicar receitas.</label>':''}</div>`:''}<div class="sim-totals"><article><span>Receita utilizada no mês</span><strong id="monthly-revenue">Preencha as receitas</strong></article><article><span>${actualMonths()?'Receita utilizada · soma das competências':'Receita utilizada · projeção anual'}</span><strong id="annual-revenue">Calculada automaticamente</strong></article></div><details class="sim-inline-help"><summary>Sobre a receita após devoluções</summary><p>${actualMonths()?'As receitas usam os valores de cada competência dos relatórios e podem ser ajustadas nesse mês.':'As receitas usam a média mensal dos relatórios e podem ser ajustadas.'} Os campos de vendas já estão após as devoluções de venda da fonte. Ao editar, informe o valor final após devoluções; o fechamento mostra a diferença como ajuste manual, sem novo abatimento. Serviços identificados ficam separados das vendas de mercadorias; incluem-se as naturezas iniciadas por 9000 e a locação 9005002 sem ISS. Confira serviços adicionais sem repetir valores já importados. ${actualMonths()?'O total é a soma dos meses importados.':'A projeção é (vendas + serviços) × 12.'} A RBT12 é composta separadamente, pela janela legal de receitas de cada competência e proporcionalizada conforme a data de abertura, quando aplicável.</p></details>`,'sim-section-revenue')}
    ${section('03','Compras','Valores mensais · preenchidos pelos relatórios e editáveis.',`<div class="sim-fields">${moneyField('purchasesOptantCents','Compras de empresas do Simples','Fornecedores optantes pelo Simples.',true)}${moneyField('purchasesNonOptantCents','Compras de empresas fora do Simples','Inclui não confirmados e outros documentos.',true)}</div><div id="simulator-anticipation"></div>`,'sim-section-purchases')}
    ${section('04','Despesas do mês','Informe os valores por mês. Use 0 quando não houver.',`<div class="sim-fields sim-expense-fields">${moneyField('salaries','Salários e pró-labore','Pagamentos à equipe e aos sócios.')}${moneyField('benefits','Benefícios e Encargos Pessoais','Transporte, alimentação e outros encargos informados.')}${moneyField('adminExpenses','Outras despesas da empresa','Água, energia, internet e similares. Informe o aluguel no campo próprio. A DRE agrupa os dois valores.')}${moneyField('rent','Aluguel','Valor mensal do imóvel.')}${moneyField('cardExpenses','Taxas de cartão','Total das taxas em reais.')}${moneyField('financialExpenses','Despesas financeiras','Juros e outras despesas financeiras; após o EBITDA.')}${moneyField('financialIncome','Receitas financeiras','Rendimentos financeiros; após o EBITDA.')}</div><p class="sim-help">Não repita uma mesma despesa em mais de um campo.</p>`,'sim-section-expenses')}
    ${actualMonths()?'</div>':''}<div class="sim-actions"><button class="primary" type="submit" id="generate-simulation">Gerar simulação</button><button id="restore-reports" type="button">${actualMonths()?'Restaurar receitas e compras de todos os meses':'Restaurar valores dos relatórios'}</button><small id="draft-status" role="status">Preencha os campos obrigatórios para comparar os cenários.</small></div></fieldset></form><div id="simulation-result"></div>`;
  if(!prefill&&S.savedAccounting?.managed&&canSave()){
    $('#generate-simulation').textContent='Calcular prévia';
    const host=$('.sim-actions');
    addCompanyDreButton(host,S.source.clientId,{analysisId:S.savedAccounting.analysisId,generationId:S.source.generationId,
      label:'Salvar Contábil e gerar DRE',saveAccounting:saveSimulatorAccounting,
      setBusy:value=>{$('#simulator-form').inert=value;}});
    const link=document.createElement('a');link.href='/analyses.html?'+new URLSearchParams({id:S.savedAccounting.analysisId,sector:'accounting'});
    link.textContent='Editar Contábil';host.append(link);
  }
  applyReports();
  if(actualMonths()){
    $('#report-competence').onchange=event=>selectReportMonth(Number(event.target.value));
    for(const [id,delta] of [['report-prev',-1],['report-next',1]])$('#'+id).onclick=()=>{selectReportMonth(S.entry+delta);if($('#'+id).disabled)$('#report-competence').focus({preventScroll:true});};
    $('#restore-month').onclick=()=>{captureMonth();S.monthlyInputs[S.entry]=baselineMonth(S.source.monthlyReports[S.entry],S.monthlyInputs[S.entry].values);showMonth();updateRevenue();invalidate();saveDraft();$('#report-competence').focus({preventScroll:true});};
  }
  $('#simulator-form').oninput = event => {
    if(S.saving||event.target.id==='report-competence')return;
    if(event.target.dataset.difalRegime)S.difalPolicy.enabled[event.target.dataset.difalRegime]=event.target.checked;
    if(event.target.dataset.difalOperation){
      const operation=event.target.dataset.difalOperation;
      const id=event.target.dataset.difalOperationRegime;
      if(operation==='exit'){
        if(!outgoingEligible()||!OUTGOING_DIFAL_REGIMES.includes(id))return;
        const selected=new Set(outgoingDifalRegimes(S.difalPolicy));
        if(event.target.checked)selected.add(id);else selected.delete(id);
        S.difalPolicy.outgoingRegimes=OUTGOING_DIFAL_REGIMES.filter(regime=>selected.has(regime));
        S.difalPolicy.outgoingChoice=selected.size?'INCLUDE':'EXCLUDE';
      }else S.difalPolicy.operations[id][operation]=event.target.checked;
    }
    if(S.savedAccounting?.managed&&actualMonths()&&MANUAL.slice(1).includes(event.target.id)){
      const month=S.monthlyInputs[S.entry].sourceMonth;
      (S.accountingEdits[month]??={})[event.target.id]=true;
    }
    if (isImportedField(event.target.id)) S.edited=true;
    if(event.target.id==='serviceRevenue'&&$('#service-migration-confirm'))$('#service-migration-confirm').checked=false;
    if(event.target.id==='rbt12'){if(S.rbt12Mode==='MANUAL')$('#rbt12-manual-confirm').checked=false;else clearRbt12();}
    updateRevenue(); invalidate(); saveDraft();
  };
  $('#period-months').onchange = () => {
    if(automaticPeriod)return;
    const months=Number($('#period-months').value);
    if(S.edited && !confirm('Recalcular os campos importados com o novo período? Os ajustes manuais nesses campos serão substituídos.')) { $('#period-months').value=String(S.months); return; }
    S.months=months; $('#period-confirm').checked=false; applyReports(); invalidate(); saveDraft();
  };
  $('#restore-reports').onclick = () => { if(!S.edited || confirm(hasImportedServices()?'Restaurar vendas, serviços e compras dos relatórios? As despesas serão mantidas.':'Restaurar os cinco campos importados? Serviços e despesas serão mantidos.')) { applyReports(); invalidate(); saveDraft(); } };
  $('#rbt12-read').onclick = () => void readRbt12Pdf();
  $('#rbt12-view-original').onclick = () => void viewStoredPdf('original');
  $('#rbt12-view-searchable').onclick = () => void viewStoredPdf('searchable');
  $('#rbt12-reprocess').onclick = () => void reprocessRbt12();
  $('#rbt12-check-status').onclick=()=>void restoreStoredRbt12();
  $('#rbt12-pdf').onchange = () => {setRbt12Mode('PDF');invalidate();saveDraft();if(S.guidedStage)void readRbt12Pdf();};
  $('#rbt12-none').onclick=()=>{if(S.rbt12Mode!=='NONE'){setRbt12Mode('NONE');invalidate();saveDraft();}};
  $('#rbt12-manual').onclick=()=>{if(S.rbt12Mode!=='MANUAL'){setRbt12Mode('MANUAL');invalidate();saveDraft();}$('#rbt12').focus();};
  $('#rbt12-use-pdf').onclick=()=>{if(S.rbt12Mode!=='PDF'){setRbt12Mode('PDF');invalidate();saveDraft();}$('#rbt12-pdf').focus();};
  $('#simulator-form').onsubmit = event => { event.preventDefault(); void simulate(); };
  setRbt12Mode('NONE');
  if(prefill) fillSnapshot(prefill);
  const restoredAccounting=restoreDraft();
  if(!prefill&&actualMonths()&&S.savedAccounting&&restoredAccounting!==accountingRevision()){
    const months=new Map(S.savedAccounting.months.map(row=>[row.sourceMonth,row]));
    for(const entry of S.monthlyInputs){
      const saved=months.get(entry.sourceMonth);
      for(const key of MANUAL.slice(1)){
        const cents=saved?.[key+'Cents'];
        if(Number.isSafeInteger(cents))entry.values[key]=cents/100;
        else if(cents===null)entry.values[key]=null;
        else if(S.savedAccounting.managed&&!saved)entry.values[key]=0;
      }
    }
    if(S.monthlyInputs.length)showMonth();
  }
  updateRevenue(); renderNotices();
  if(fixedAnalysisPeriod()&&!S.source.analysisPeriod.complete){$('#generate-simulation').disabled=true;$('#draft-status').textContent='Preenchimento salvo nesta aba. Importe ao menos uma competência disponível entre janeiro e setembro para gerar.';}
  if(S.rbt12DocumentId&&!S.rbt12Data)void restoreStoredRbt12();
  else if(S.rbt12ExtractionId&&!S.rbt12Data)void restoreRbt12();
  else if(!S.rbt12Data&&S.rbt12Mode==='PDF')clearRbt12();
  else if(S.rbt12Data&&S.rbt12ExtractionId===(S.rbt12Data.extractionId||S.rbt12Data.id))applyRbt12(S.rbt12Data);
  else if(S.rbt12Mode==='PDF')void restoreRbt12();
  if(S.guided)setupGuidedRbt12();
}
// One shared rule is used in browser, API, saved history and projection memory.
function applyReports() {
  if(actualMonths()){
    const previous=S.monthlyInputs;S.monthlyInputs=S.source.monthlyReports.map((row,index)=>baselineMonth(row,previous[index]?.values));showMonth();S.edited=false;
    $('#period-explanation').textContent=fixedAnalysisPeriod()?(S.source.analysisPeriod.complete?`Valores por competência pela coluna H. Consolidado Jan–Set = soma dos ${S.months} meses disponíveis. A RBT12 usa sua própria janela legal, com proporcionalização conforme a abertura.`:'Geração pendente: importe ao menos uma competência disponível entre janeiro e setembro nas entradas e saídas.'):'Valores de cada competência pela coluna H. Total anual = soma dos meses importados. Meses fora do período ficam sem dados.';updateRevenue();return;
  }
  const projection=sourceProjection();
  for(const key of IMPORTED) $('#'+key).value=(projection.monthlyGroupsCents[key]/100).toFixed(2);
  if(hasImportedServices())$('#serviceRevenue').value=(projection.monthlyGroupsCents.serviceRevenueCents/100).toFixed(2);
  S.edited=false;
  $('#period-explanation').textContent=`Média mensal = total importado ÷ ${S.months}. Projeção anual = média × 12. ${hasImportedServices()?'Serviços são separados das mercadorias na média dos relatórios.':'Serviços são informados por mês.'} Despesas são informadas por mês.`;
  updateRevenue();
}
function updateProjection() {
  const host=$('#simulator-projection');if(!host)return;
  const projection=S.readonly&&S.snapshot?.projection?S.snapshot.projection:sourceProjection();
  const open=host.querySelector('details')?.open ?? false;
  const focused=host.contains(document.activeElement)?document.activeElement?.dataset?.projectionKind:null;
  host.innerHTML=renderProjectionCard({projection,kind:S.projectionKind,period:S.source.period,
    selectedMonth:S.entry,confirmed:S.readonly||S.source.periodBasis==='COLUMN_H'||$('#period-confirm')?.checked===true,
    edited:S.edited,legacy:S.readonly&&!S.snapshot?.projection});
  host.querySelector('details').open=open;
  host.querySelectorAll('[data-projection-kind]').forEach(button=>button.onclick=()=>{S.projectionKind=button.dataset.projectionKind;updateProjection();});
  if(focused)host.querySelector(`[data-projection-kind="${focused}"]`)?.focus();
}

function updateDifalSource() {
  const host=$('#simulator-difal');if(!host)return;
  const auditOpen=host.querySelector('[data-difal-audit]')?.open||false;
  renderDifalSource(host);
  host.innerHTML=renderDifalAppliedSource({view:difalSourceApplication('exit'),sourceHtml:host.innerHTML,auditOpen});
}
function renderDifalSource(host) {
  if(!outgoingEligible()&&(!S.readonly||S.snapshot?.result?.outgoingDifalDisabled===true)){
    const reports=S.source.monthlyReports||[],current=S.readonly?reports.find(item=>item.month===dreMonthNumber()):reports[S.entry];
    const open=host.querySelector('[data-difal-disclosure],[data-difal-source-disclosure]')?.open||false;
    host.innerHTML=`<section class="sim-difal-card" aria-labelledby="sim-difal-title"><header class="sim-difal-header"><div><span class="eyebrow">RELATÓRIO DE VENDAS / SAÍDAS</span><h3 id="sim-difal-title">DIFAL de saída</h3></div><span class="sim-state-badge">Desativado</span></header><p class="sim-difal-explanation" data-difal-empty data-difal-disabled>${OUTGOING_DIFAL_MESSAGE}</p><div class="sim-difal-metrics"><article><span>${current?esc(competenceLabel(current.sourceMonth)):'Valor mensal'}</span><strong data-difal-monthly>${money(0)}</strong><small>Saída desativada</small></article><article><span>Total do período</span><strong data-difal-annual data-difal-amount>${money(0)}</strong><small>${reports.length?`${reports.length} competências importadas`:'Período da análise'}</small></article></div>${reports.length?`<details data-difal-disclosure ${open?'open':''}><summary>Conferir DIFAL de todos os meses</summary><div class="projection-table-wrap"><table><thead><tr><th scope="col">Competência</th><th scope="col">DIFAL de saída</th></tr></thead><tbody>${reports.map(report=>`<tr><th scope="row">${esc(competenceLabel(report.sourceMonth))}</th><td>${money(0)}</td></tr>`).join('')}</tbody></table></div></details>`:''}<p class="sim-help">Regra gerencial desta análise. A antecipação das compras permanece independente.</p></section>`;return;
  }
  const difal=S.source.sales.difal;
  if(!S.readonly&&outgoingEligible()&&(actualMonths()?S.source.monthlyReports.some(row=>row.difal?.version!==DIFAL_OPT_IN_VERSION):difal?.version!==DIFAL_OPT_IN_VERSION)){
    host.innerHTML='<section class="sim-difal-card is-pending"><h3>DIFAL de saída</h3><p>Aguardando a estimativa das vendas elegíveis desta empresa. Confira a leitura do relatório de saídas.</p></section>';
    return;
  }
  if(actualMonths()){
    const projected=difalProjection(),reports=S.source.monthlyReports;
    const row=S.readonly?reports.find(item=>item.month===dreMonthNumber()):reports[S.entry],current=row?.difal;
    const open=host.querySelector('[data-difal-disclosure],[data-difal-source-disclosure]')?.open||false;
    if(!projected){host.innerHTML='<section class="sim-difal-card is-pending"><h3>DIFAL indisponível</h3><p>Reimporte as vendas com a UF do emitente e do destinatário para conferir a estimativa.</p></section>';return;}
    const adjusted=S.readonly?S.edited:monthHasAdjustments(S.entry);
    const noSales=projected.sourceVersion===DIFAL_OPT_IN_VERSION&&!!normalizeUf(projected.issuerUf)&&projected.pendingLines===0&&projected.eligibleLines===0&&projected.sourceBaseCents===0&&projected.sourceAmountCents===0;
    host.innerHTML=`<section class="sim-difal-card${projected.pendingLines?' is-pending':''}" aria-labelledby="sim-difal-title">
      <header class="sim-difal-header"><div><span class="eyebrow">RELATÓRIO DE VENDAS / SAÍDAS</span><h3 id="sim-difal-title">DIFAL por competência</h3></div><span class="sim-state-badge${projected.pendingLines?' is-adjusted':''}">${projected.pendingLines?'UFs pendentes':noSales?'Não possui DIFAL de vendas':'Estimativa gerencial · 10%'}</span></header>
      <div class="sim-difal-metrics"><article class="sim-difal-current"><span>${row?esc(competenceLabel(row.sourceMonth)):'Mês sem dados importados'}</span><strong data-difal-monthly>${!current?'—':current.pendingLines&&!current.eligibleLines?'Pendente':money(current.amountCents/100)}</strong><small>${current?.pendingLines?'Valor parcial · confira as UFs':'DIFAL do mês'}</small></article><article><span>Base elegível do mês</span><strong>${current?money(current.baseCents/100):'—'}</strong><small>${current?`${current.eligibleLines} ${current.eligibleLines===1?'linha elegível':'linhas elegíveis'} · emitente ${esc(current.issuerUf||'sem UF')}`:'Fora do período dos relatórios'}</small></article><article><span>Total do período importado</span><strong data-difal-annual data-difal-amount>${money(projected.annualCents/100)}</strong><small>Soma de ${reports.length} ${reports.length===1?'competência':'competências'}</small></article></div>
      <p class="sim-difal-explanation">10% sobre vendas interestaduais ${projected.sourceVersion==='DIFAL_ESTIMATE_V4'?'para CPF ou CNPJ válido':'para pessoa física (CPF)'}, conforme as naturezas de venda. A aplicação na DRE segue as opções de cada cenário e as regras de aplicação da competência; serviços ficam fora da base.</p>
      ${noSales?'<p class="sim-difal-explanation" data-difal-empty role="status">Não possui vendas elegíveis para CPF de outro estado no período. DIFAL de vendas: R$ 0,00.</p>':''}
      ${projected.pendingLines?`<p class="sim-difal-warning" data-difal-pending role="status">Estimativa parcial: ${projected.pendingLines} linhas aguardam UF. Confira e reimporte as vendas.</p>`:''}
      <details data-difal-disclosure ${open?'open':''}><summary>Conferir DIFAL de todos os meses<span aria-hidden="true">+</span></summary><div class="projection-table-wrap" role="region" aria-label="DIFAL de todas as competências" tabindex="0"><table><thead><tr><th scope="col">Competência</th><th scope="col">Base elegível</th><th scope="col">DIFAL estimado</th></tr></thead><tbody>${reports.map(item=>`<tr${item===row?' class="is-current"':''}><th scope="row">${esc(competenceLabel(item.sourceMonth))}${item===row?'<small>Selecionada</small>':''}</th><td>${money(item.difal.baseCents/100)}</td><td>${money(item.difal.amountCents/100)}${item.difal.pendingLines?' · parcial':''}</td></tr>`).join('')}</tbody></table></div></details>
      ${adjusted?'<p class="sim-difal-explanation" data-difal-adjusted>O DIFAL usa as linhas importadas. Para alterar sua base, corrija e reimporte as vendas.</p>':''}</section>`;return;
  }
  if(!difal){
    // Historic simulations remain as captured; an absent estimate never means zero.
    host.innerHTML=S.readonly?'':'<p class="sim-help">DIFAL indisponível neste relatório anterior. Reimporte as vendas com UF do emitente e do destinatário para obter a estimativa.</p>';
    return;
  }
  const original=S.readonly&&S.snapshot?.projection?S.snapshot.projection:sourceProjection();
  const adjusted=IMPORTED.slice(0,3).some(key=>{
    const current=S.readonly?S.snapshot.monthlyGroups[key]:value(key);
    return current===null||Math.round(current*100)!==original.monthlyGroupsCents[key];
  });
  const projected=difalProjection();
  const pending=Number(difal.pendingLines||0)>0;
  const noCalculatedLines=pending&&!difal.eligibleLines;
  const noSales=difal.version===DIFAL_OPT_IN_VERSION&&!!normalizeUf(difal.issuerUf)&&difal.pendingLines===0&&difal.eligibleLines===0&&difal.baseCents===0&&difal.amountCents===0;
  host.innerHTML=`<section class="sim-note" aria-labelledby="sim-difal-title"><h3 id="sim-difal-title">DIFAL estimado · relatório e DRE</h3>
    <div class="sim-detail-grid"><article><span>Total importado · ${esc(difal.ratePercent)}%</span><strong data-difal-amount>${noCalculatedLines?'Pendente':money(difal.amountCents/100)}</strong></article><article><span>Base das vendas elegíveis</span><strong>${money(difal.baseCents/100)}</strong></article><article><span>Vendas elegíveis no arquivo</span><strong>${esc(difal.eligibleLines)}</strong><small>UF do emitente: ${esc(difal.issuerUf||'não informada')}</small></article>${projected?`<article><span>DIFAL mensal na DRE</span><strong data-difal-monthly>${noCalculatedLines?'Pendente':money(projected.monthlyCents/100)}</strong><small>Total importado ÷ ${S.months} ${S.months===1?'mês':'meses'}</small></article><article><span>DIFAL anual na DRE</span><strong data-difal-annual>${noCalculatedLines?'Pendente':money(projected.annualCents/100)}</strong><small>Média mensal × 12</small></article>`:''}</div>
    <p>Alíquota média estimada de ${esc(difal.ratePercent)}%, que não corresponde necessariamente à alíquota legal de cada operação. ${projected?'A inclusão na DRE e nos tributos segue a escolha de cada regime e as regras de aplicação da competência. O total importado é dividido pelo período confirmado e projetado em 12 meses. Serviços, inclusive natureza 9000, não integram a base elegível.':'Esta versão histórica preserva o DIFAL como referência separada; seus tributos e resultados não foram recalculados.'}</p>
    ${noSales?'<p data-difal-empty role="status">Não possui vendas elegíveis para CPF de outro estado no período. DIFAL de vendas: R$ 0,00.</p>':''}
    ${pending?`<p data-difal-pending>Estimativa parcial: ${esc(difal.pendingLines)} ${difal.pendingLines===1?'linha depende':'linhas dependem'} de UF para verificar a aplicação do DIFAL. ${projected?'A DRE considera apenas as linhas calculadas e pode subestimar o valor. ':''}Confira e reimporte as vendas.</p>`:''}
    ${adjusted?'<p data-difal-adjusted role="status">As vendas mensais foram ajustadas. O DIFAL permanece vinculado às operações importadas; para atualizar sua base, valor ou elegibilidade, corrija e reimporte as vendas com os dados de cada operação.</p>':''}
  </section>`;
}

function value(id) { const input=$('#'+id); return input.value!=='' && input.validity.valid ? Number(input.value) : null; }
function salesTotal() { const amounts=IMPORTED.slice(0,3).map(value); return amounts.some(v=>v===null)?null:amounts.reduce((a,b)=>a+Math.round(b*100),0)/100; }
function updateRevenue() {
  const sales=salesTotal(), service=value('serviceRevenue');
  $('#salesRevenue').value=sales===null?'':sales.toFixed(2);
  const total=sales===null||service===null?null:Math.round((sales+service)*100)/100;
  $('#monthly-revenue').textContent=total===null?'Preencha as receitas':money(total);
  captureMonth();
  const revenueTotal=actualMonths()?sumMoney(S.monthlyInputs.flatMap(row=>[...IMPORTED.slice(0,3).map(key=>row.groups[key]),row.values.serviceRevenue])):total===null?null:total*12;
  $('#annual-revenue').textContent=revenueTotal===null?(actualMonths()?'Confira as receitas de todos os meses':'Calculada automaticamente'):money(revenueTotal);
  const reconciliation=$('#simulator-revenue-reconciliation');
  if(reconciliation)reconciliation.innerHTML=renderRevenueReconciliationEditor({source:S.source,sourceMonth:actualMonths()?S.source.monthlyReports[S.entry]?.sourceMonth:null,scenarioRevenueCents:total===null?null:Math.round(total*100),projected:!actualMonths()});
  updateMonthWorkspace(); updateProjection(); updateDifalSource(); updateAnticipationSource(); updateDifalOptions();
}
function invalidate() {
  cancelDrePdf();
  const hadResult=!!S.result;
  S.result=null; S.snapshot=null; S.pending=null;
  S.dreContext=null;dreContextCache=null;
  const host=$('#simulation-result');
  if(hadResult||host.querySelector('#simulation-changes-notice')){
    host.innerHTML='<section class="card sim-changes-notice" id="simulation-changes-notice" role="status"><h2>Valores alterados</h2><p>Gere a simulação novamente para atualizar a DRE. As versões já salvas permanecem no histórico.</p><button type="button" id="regenerate-simulation">Atualizar simulação</button></section>';
    $('#regenerate-simulation').onclick=()=>$('#simulator-form').requestSubmit();
  }else host.innerHTML='';
  $('#simulator-error').textContent=''; renderNotices();
}

function validateAllMonths(sourceMonths=null) {
  if(!actualMonths())return true;
  captureMonth();
  for(let index=0;index<S.monthlyInputs.length;index++){
    const row=S.monthlyInputs[index];
    if(sourceMonths&&!sourceMonths.includes(row.sourceMonth))continue;
    const field=[...IMPORTED,...MANUAL].find(key=>{
      const amount=IMPORTED.includes(key)?row.groups[key]:row.values[key];
      return !Number.isFinite(amount)||Math.abs(amount)>1e12||(!IMPORTED.slice(0,3).includes(key)&&amount<0)||amount!==Math.round(amount*100)/100;
    });
    if(!field)continue;
    selectReportMonth(index);
    const input=$('#'+field),label=$(`label[for="${field}"]`).textContent.replace(/\s*\*$/,'');
    fail(new Error(`Confira ${label} em ${competenceLabel(row.sourceMonth)}. Preencha o valor com até duas casas decimais; use 0 quando não houver movimento.`));
    input.focus();input.reportValidity();return false;
  }
  return true;
}
function draft() {
  const d=createEmptyDraft(); d.cbsIbsPercent=Number($('#cbs-ibs-percent').value); d.year=Number($('#simulation-year').value);d.salesAnnex=Number($('#sales-annex').value);d.serviceAnnex=Number($('#service-annex').value);
  MANUAL.forEach(key=>d.values[key]=value(key));
  d.rbt12=S.rbt12Mode==='NONE'?null:value('rbt12');d.icmsOutside=localTaxesOutside();
  d.difalPolicy=parseDifalPolicy(S.difalPolicy);
  d.values.salesRevenue=salesTotal();d.values.simplePurchases=value('purchasesOptantCents');d.values.regularPurchases=value('purchasesNonOptantCents');
  return d;
}
async function saveSimulatorAccounting(analysis){
  if(analysis.accounting.revision!==S.savedAccounting.revision){
    throw new Error('Outra pessoa atualizou o Contábil. Reabra o simulador para conferir os valores antes de gerar.');
  }
  captureMonth();
  const months=new Map(analysis.accounting.data.months.map(row=>[row.sourceMonth,{...row}]));
  let changed=false;
  const keys=MANUAL.slice(1);
  for(const input of S.monthlyInputs){
    const edited=S.accountingEdits[input.sourceMonth];
    if(!edited)continue;
    const row=months.get(input.sourceMonth)||{sourceMonth:input.sourceMonth,...Object.fromEntries(keys.map(key=>[key+'Cents',null]))};
    for(const key of keys){
      if(edited[key]!==true)continue;
      const value=input.values[key],cents=value===null?null:Math.round(value*100);
      if(cents!==null&&(!Number.isSafeInteger(cents)||cents<0))throw new Error('Confira as despesas de '+competenceLabel(input.sourceMonth)+'.');
      if(row[key+'Cents']!==cents){row[key+'Cents']=cents;changed=true;}
    }
    months.set(input.sourceMonth,row);
  }
  if(!changed)return analysis;
  const data={months:[...months.values()].sort((a,b)=>a.sourceMonth.localeCompare(b.sourceMonth))};
  const used=data.months.filter(row=>row.sourceMonth.startsWith(S.source.analysisPeriod?.sourceYear+'-')||!S.source.analysisPeriod)
    .filter(row=>Number(row.sourceMonth.slice(5))<=9&&keys.some(key=>Number.isSafeInteger(row[key+'Cents'])));
  const complete=used.length>0&&used.every(row=>keys.every(key=>Number.isSafeInteger(row[key+'Cents'])));
  const result=await analysisRequest('/api/v4/analyses/'+analysis.id+'/accounting',{method:'PATCH',body:{
    expectedConfigRevision:analysis.config.revision,expectedSectorRevision:analysis.accounting.revision,complete,data}});
  const saved=result.analysis;
  if(saved?.id!==analysis.id||saved.clientId!==analysis.clientId||saved.accounting.revision!==analysis.accounting.revision+1||
     complete&&saved.accounting.status!=='COMPLETE')throw new Error('O salvamento do Contábil não foi confirmado.');
  S.savedAccounting={...S.savedAccounting,revision:saved.accounting.revision,status:saved.accounting.status,months:saved.accounting.data.months};
  S.accountingEdits={};saveDraft();return saved;
}

function accountingRevision(){
  return S.savedAccounting?S.savedAccounting.analysisId+':'+S.savedAccounting.revision:null;
}
function excludesAssetSales() {
  return S.source.operationAudit?.natures?.some(row=>row.side==='SALES'&&row.natureCode==='5551'&&row.operation==='OUTRAS')??false;
}
function includesRental9005002() {
  return S.source.operationAudit?.natures?.some(row=>row.side==='SALES'&&row.natureCode==='9005'&&row.operation==='SERVICO_VENDA')??false;
}
function saveDraft() {
  captureMonth();
  const data={accountingEdits:S.accountingEdits,accountingRevision:accountingRevision(),cbsIbsPercent:Number($('#cbs-ibs-percent').value),icmsOutside:localTaxesOutside(),difalPolicy:parseDifalPolicy(S.difalPolicy),monthlyInputs:actualMonths()?S.monthlyInputs:undefined,entry:S.entry,projectionVersion:actualMonths()?'REPORT_MONTHS_V1':hasImportedServices()?'AVERAGE_X12_V2':'AVERAGE_X12_V1',operationVersion:S.source.operationVersion||null,excludesAssetSales:excludesAssetSales(),includesRental9005002:includesRental9005002(),revenueSplitVersion:S.source.revenueSplit?.version||null,serviceMigrationConfirmed:$('#service-migration-confirm')?.checked===true,months:S.months,edited:S.edited,confirmed:$('#period-confirm').checked,rbt12ExtractionId:S.rbt12ExtractionId,rbt12Document:S.rbt12DocumentId?{documentId:S.rbt12DocumentId,sourceKey:rbt12SourceKey()}:null,rbt12Mode:S.rbt12Mode,rbt12ManualConfirmed:S.rbt12Mode==='MANUAL'&&$('#rbt12-manual-confirm').checked,fields:Object.fromEntries([...IMPORTED,...MANUAL,'rbt12'].map(key=>{const field=$('#'+key);return [key,field.value!==''&&field.validity.valid?Number(field.value).toFixed(2):field.value];})),year:$('#simulation-year').value,salesAnnex:$('#sales-annex').value,serviceAnnex:$('#service-annex').value};
  if(outgoingEligible())data.outgoingSourcePreference=outgoingSourcePreference();
  try { sessionStorage.setItem(S.key,JSON.stringify(data)); $('#draft-status').textContent='Rascunho salvo nesta aba. Após alterar valores, gere a simulação novamente.'; }
  catch { $('#draft-status').textContent='Não foi possível guardar o rascunho nesta aba. Mantenha a página aberta até concluir.'; }
}
function restoreDraft() {
  try {
    const data=JSON.parse(sessionStorage.getItem(S.key)||'null'); if(!data || !Number.isInteger(data.months) || data.months<1 || data.months>12) return;
    if(Object.hasOwn(data,'difalPolicy')){
      const restored=editableDifalPolicy(data.difalPolicy);
      if(outgoingEligible()&&data.outgoingSourcePreference!==outgoingSourcePreference()){
        const current=editableDifalPolicy(S.source.difalPolicy);
        if(current.outgoingChoice)restored.outgoingChoice=current.outgoingChoice;
        else delete restored.outgoingChoice;
        if(current.outgoingRegimes)restored.outgoingRegimes=[...current.outgoingRegimes];
        else delete restored.outgoingRegimes;
        for(const [id] of DIFAL_REGIMES)restored.operations[id].exit=current.operations[id].exit;
      }
      applyDifalPolicy(restored);
    }
    if(CBS_IBS_OPTIONS.some(option=>option.percent===data.cbsIbsPercent))$('#cbs-ibs-percent').value=String(data.cbsIbsPercent);
    $('#icms-outside').value=data.icmsOutside===true?'outside':'inside';
    if(S.source.periodBasis!=='COLUMN_H')S.months=data.months; $('#period-months').value=String(S.months);applyReports();
    const matchingMonths=data.months===S.months;
    const matchingMonthly=!actualMonths()||data.projectionVersion==='REPORT_MONTHS_V1';
    const matchingOperations=(data.operationVersion||null)===(S.source.operationVersion||null)&&Boolean(data.excludesAssetSales)===excludesAssetSales()&&Boolean(data.includesRental9005002)===includesRental9005002();
    if(actualMonths()&&!matchingMonthly){for(const entry of S.monthlyInputs)for(const key of MANUAL.slice(1))if(/^\d+(\.\d{1,2})?$/.test(data.fields?.[key]||''))entry.values[key]=Number(data.fields[key]);showMonth();}
    if(actualMonths()&&matchingMonthly&&data.monthlyInputs?.length===S.source.monthlyReports.length&&data.monthlyInputs.every((row,index)=>row.sourceMonth===S.source.monthlyReports[index].sourceMonth)){
      if(matchingOperations)S.monthlyInputs=data.monthlyInputs;
      else for(let index=0;index<S.monthlyInputs.length;index++)for(const key of MANUAL.slice(1))if(Number.isFinite(data.monthlyInputs[index].values?.[key]))S.monthlyInputs[index].values[key]=data.monthlyInputs[index].values[key];
      S.entry=Number.isInteger(data.entry)&&data.entry>=0&&data.entry<S.monthlyInputs.length?data.entry:0;showMonth();
    }
    const matchingRevenueSplit=matchingMonthly&&matchingOperations&&(data.revenueSplitVersion||null)===(S.source.revenueSplit?.version||null);
    if(!matchingOperations)S.draftMigrationNotice='As regras de naturezas foram atualizadas. As receitas e compras do rascunho foram restauradas pelos relatórios e pelo cadastro atual; as despesas foram preservadas. Confira as devoluções de venda e os serviços antes de simular.';
    else if(!matchingRevenueSplit)S.draftMigrationNotice=`O rascunho anterior usava receitas sem a separação atual. Os campos importados foram preenchidos novamente; as despesas foram preservadas. Serviços no rascunho anterior: ${money(Number(data.fields?.serviceRevenue)||0)} por mês. Confira esse valor antes de simular.`;
    if($('#service-migration-confirm'))$('#service-migration-confirm').checked=matchingRevenueSplit&&data.serviceMigrationConfirmed===true;
    for(const key of [...IMPORTED,...MANUAL,'rbt12']) { if(actualMonths()&&key!=='rbt12')continue; if(isImportedField(key)&&(!matchingMonths||!matchingRevenueSplit))continue; const v=data.fields?.[key]; const signed=IMPORTED.slice(0,3).includes(key), pattern=signed?/^-?\d+(\.\d{1,2})?$/:/^\d+(\.\d{1,2})?$/; if(typeof v==='string' && (v==='' || pattern.test(v))) $('#'+key).value=v; }
    if(data.rbt12Mode==='NONE')setRbt12Mode('NONE');
    else if(data.rbt12Mode==='MANUAL'&&!data.rbt12ExtractionId){setRbt12Mode('MANUAL',{preserveValue:true});$('#rbt12-manual-confirm').checked=data.rbt12ManualConfirmed===true;}
    else {
      setRbt12Mode('PDF',{preserveValue:true});
      clearRbt12();
      const matchingDocument=data.rbt12Document?.sourceKey===rbt12SourceKey()&&documentUuid(data.rbt12Document?.documentId);
      if((!data.rbt12Document||matchingDocument)&&documentUuid(data.rbt12ExtractionId))S.rbt12ExtractionId=data.rbt12ExtractionId;
      if(matchingDocument)S.rbt12DocumentId=data.rbt12Document.documentId;
    }
    for(const [key,id,choices] of [['year','simulation-year',['2027','2028']],['salesAnnex','sales-annex',['1','2']],['serviceAnnex','service-annex',['3','4','5']]]) if(choices.includes(data[key])) $('#'+id).value=data[key];
    S.edited=matchingMonths&&matchingRevenueSplit&&data.edited===true;$('#period-confirm').checked=S.source.periodBasis==='COLUMN_H'||data.confirmed===true;$('#draft-status').textContent='Rascunho desta empresa restaurado. Confira os campos antes de gerar.';
    if(actualMonths()&&matchingMonthly&&data.monthlyInputs?.length===S.monthlyInputs.length&&
       data.monthlyInputs.every((row,index)=>row.sourceMonth===S.monthlyInputs[index].sourceMonth)){
      if(data.accountingRevision===accountingRevision())S.accountingEdits=data.accountingEdits||{};
      return data.accountingRevision;
    }
  } catch { /* Invalid/unavailable local drafts never prevent using verified report totals. */ }
}

function hero(readonly) {
  const company=S.source.company,managed=readonly&&documentUuid(S.snapshot?.analysisId);
  const back=managed?'/analyses.html?'+new URLSearchParams({id:S.snapshot.analysisId}):'/generations.html?id='+encodeURIComponent(S.source.generationId);
  if(readonly){
    const snapshot=S.snapshot,history=managed?back+'&view=versions':'/simulations.html?clientId='+encodeURIComponent(S.source.clientId);
    const action=canSave()?(managed?`<a class="sim-edit-link" id="edit-analysis" href="${esc(back)}" aria-label="Editar dados da análise">Editar dados</a>`:'<button type="button" class="sim-edit-link" id="create-version">Criar nova versão</button>'):'';
    return `<nav class="sim-top-links" aria-label="Navegação da análise"><a class="sim-back" ${managed?'data-analysis-return aria-label="Voltar para a análise da empresa"':''} href="${esc(back)}">← ${managed?'Empresa':'Relatórios'}</a><div class="sim-saved-actions"><a class="sim-back" href="${esc(history)}" aria-label="Última versão disponível">Última versão</a>${action}</div></nav>
      <header class="sim-saved-header"><div class="sim-hero sim-hero-saved"><div class="sim-saved-identity"><h1>Simulador Reforma Tributária</h1><h2>${esc(company.name)}</h2><p class="sim-company-details">${company.code?`<span>Código ${esc(company.code)}</span>`:''}${company.cnpj?`<span>CNPJ ${esc(company.cnpj)}</span>`:''}</p></div></div><p class="sim-version-strip">Versão salva em ${date(snapshot.createdAt)} · ${esc(snapshot.createdBy?.name||'Usuário')}</p></header>`;
  }
  return `<div class="sim-top-links"><a class="sim-back" href="${esc(back)}">← Relatórios</a><a class="sim-back" href="/simulations.html?clientId=${encodeURIComponent(S.source.clientId)}">Histórico de versões →</a></div>
    <div class="sim-hero"><div><div class="eyebrow">${S.parentId?'NOVA VERSÃO':'PLANEJAMENTO TRIBUTÁRIO'}</div><h1>Simulador Reforma Tributária</h1><p><strong>${esc(company.name)}</strong>${company.code?` <span class="sim-company-code">· ${esc(company.code)}</span>`:''}</p></div><span class="sim-hero-caption">${actualMonths()?'Valores por competência · total pela soma dos meses':'Confira os valores e compare os regimes.'}</span></div>
    <nav class="sim-step-track" aria-label="Seções do simulador"><a href="#sim-section-extrato">01 · RBT12 opcional</a><a href="#sim-section-revenue">02 · Faturamento</a><a href="#sim-section-purchases">03 · Compras</a><a href="#sim-section-expenses">04 · Despesas</a></nav>`;
}
function sourceCard() {
  const d=S.source;
  if(d.sourceKind==='ACCOUNTING_ONLY')return '';
  return `<details class="card sim-source sim-report-details"><summary><span>Relatórios de origem</span><span class="sim-source-caption">Compras e vendas <span aria-hidden="true">⌄</span></span></summary><div class="sim-source-grid">${[['purchases','Compras'],['sales','Vendas']].map(([key,label])=>`<article><div class="eyebrow">${label.toUpperCase()} · TOTAL DO ARQUIVO</div><strong>${money(d[key].totalCents/100)}</strong><p>${esc(d[key].fileName)}</p><small>Concluído em ${date(d[key].completedAt)}<br>Fórmula: ${esc(d[key].formula)} · versão ${esc(d[key].calculationVersion)}</small><a href="/purchases.html?${new URLSearchParams({job:d[key].jobId,...(key==='sales'?{type:'SALES'}:{}),generation:d.generationId,client:d.clientId})}">Conferir linhas de ${label.toLowerCase()} →</a></article>`).join('')}</div>${renderOperationAudit(d.importedOperationAudit||d.operationAudit)}${classificationDetails()}</details>`;
}
function setRbt12Mode(mode,{preserveValue=false}={}) {
  const previous=preserveValue?$('#rbt12').value:'';
  clearRbt12();S.rbt12Mode=mode;
  const manual=mode==='MANUAL',pdf=mode==='PDF',input=$('#rbt12');
  input.readOnly=!manual;input.required=manual;input.placeholder=manual?'Informe a RBT12':'Leia o PDF';input.value=previous;
  $('label[for="rbt12"]').textContent=manual?'RBT12 informada no PGDAS-D (R$) *':'RBT12 do PA · seção 2.2';
  $('#rbt12-help').textContent=manual?'RBT12 para a alíquota, já proporcionalizada se aplicável. O valor manual é fixo para as competências deste cenário.':'Referência do PA do extrato. O cálculo mensal usa a janela de cada competência.';
  $('.sim-pdf-grid').hidden=!manual&&!pdf;$('.sim-pdf-upload').hidden=!pdf;$('#rbt12-manual-notice').hidden=!manual;
  $('#rbt12-omitted-notice').hidden=manual||pdf;
  for(const [id,choice] of [['rbt12-none','NONE'],['rbt12-manual','MANUAL'],['rbt12-use-pdf','PDF']])$('#'+id).setAttribute('aria-pressed',String(mode===choice));
  $('#rbt12-manual-confirm').checked=false;$('#rbt12-manual-confirm').required=manual;
  updateRbt12Schedule();
  updateGuidedRbt12();
}
function setupGuidedRbt12() {
  S.guidedStage=true;
  const preferredMode=S.rbt12Mode;
  $('#simulator-intro').insertAdjacentHTML('afterend',`<section class="card sim-guided-rbt12" id="guided-rbt12-stage" aria-labelledby="guided-rbt12-title"><div class="eyebrow">COMPRAS E VENDAS CONCLUÍDAS</div><h2 id="guided-rbt12-title" tabindex="-1">RBT12 / PGDAS-D · opcional</h2><p>Você pode continuar sem extrato ou RBT12, informar a referência manualmente ou importar a seção 2.2 do PDF.</p>${S.source.difalPolicy?`<p class="sim-guided-difal-summary" data-guided-difal-summary><strong>DIFAL dos cenários</strong> ${esc(difalSelectionSummary(S.difalPolicy))} Você poderá revisar essas opções nos dados da simulação.</p>`:''}<div id="guided-rbt12-reader"></div><div class="sim-guided-actions"><button type="button" id="guided-rbt12-none">Continuar sem RBT12</button><button type="button" id="guided-rbt12-skip">Informar manualmente</button><button type="button" class="primary" id="guided-rbt12-continue" disabled>Continuar com a RBT12 do PDF</button></div><p class="sim-guided-note">Sem o extrato ou a RBT12 manual, a comparação usa as receitas disponíveis nos relatórios de vendas e indica os meses faltantes.</p></section>`);
  const reader=$('#guided-rbt12-reader');
  for(const selector of ['.sim-pdf-grid','#rbt12-details','#rbt12-schedule'])reader.append($(selector));
  if(S.rbt12Mode==='MANUAL'){
    // A previous manual draft remains available if the user chooses to continue without a PDF.
    S.manualDraft={value:$('#rbt12').value,valid:value('rbt12')!==null,confirmed:$('#rbt12-manual-confirm').checked};
  }
  if(preferredMode!=='PDF')setRbt12Mode('PDF');
  $('#simulator-form').hidden=true;$('.sim-context').hidden=true;$('.sim-step-track').hidden=true;
  $('#rbt12-pdf').insertAdjacentHTML('beforebegin','<span class="sim-guided-placeholder" aria-hidden="true">Adicione o extrato ou a declaração em PDF<br><small>A leitura começa ao selecionar o arquivo · até 8 MiB</small></span>');
  $('#guided-rbt12-continue').onclick=()=>{if(!S.readingPdf&&isSection22(S.rbt12Data)&&S.rbt12ExtractionId)finishGuidedRbt12('PDF');};
  $('#guided-rbt12-skip').onclick=()=>{if(!S.readingPdf)finishGuidedRbt12('MANUAL');};
  $('#guided-rbt12-none').onclick=()=>{if(!S.readingPdf)finishGuidedRbt12('NONE');};
  updateGuidedRbt12();$('#guided-rbt12-title').focus({preventScroll:true});
  if(S.guidedResume){
    if(S.manualDraft?.valid&&S.manualDraft.confirmed)finishGuidedRbt12('MANUAL');
    else if(preferredMode==='NONE')finishGuidedRbt12('NONE');
    else if(isSection22(S.rbt12Data)&&S.rbt12ExtractionId)finishGuidedRbt12('PDF');
  }
}
function updateGuidedRbt12() {
  if(!S.guidedStage)return;
  const valid=isSection22(S.rbt12Data)&&S.rbt12ExtractionId===(S.rbt12Data.extractionId||S.rbt12Data.id);
  $('#guided-rbt12-continue').disabled=S.readingPdf||!valid;
  $('#guided-rbt12-skip').disabled=S.readingPdf;
  $('#guided-rbt12-none').disabled=S.readingPdf;
  $('#guided-rbt12-continue').textContent=S.readingPdf?'Lendo a seção 2.2…':'Continuar com a RBT12 do PDF';
  $('#rbt12-read').hidden=S.readingPdf||valid||!$('#rbt12-pdf')?.files?.length;
  $('#rbt12-read').textContent='Tentar ler novamente';
  $('#guided-rbt12-stage').setAttribute('aria-busy',String(S.readingPdf));
}
function finishGuidedRbt12(referenceMode) {
  S.guidedStage=false;S.guidedResume=false;
  const section=$('#sim-section-extrato'),mode=$('.sim-rbt12-mode');
  for(const selector of ['.sim-pdf-grid','#rbt12-details','#rbt12-schedule'])section.insertBefore($(selector),mode);
  $('.sim-guided-placeholder')?.remove();$('#guided-rbt12-stage').remove();
  $('#simulator-form').hidden=false;$('.sim-context').hidden=false;$('.sim-step-track').hidden=false;
  $('#rbt12-read').hidden=false;$('#rbt12-read').textContent='Ler RBT12';
  if(referenceMode==='MANUAL'){
    setRbt12Mode('MANUAL');
    if(S.manualDraft){$('#rbt12').value=S.manualDraft.value;$('#rbt12-manual-confirm').checked=S.manualDraft.confirmed;}
  }
  else if(referenceMode==='NONE')setRbt12Mode('NONE');
  S.manualDraft=null;saveDraft();renderNotices();
  updateDifalOptions();
  const params=new URLSearchParams(location.search);params.set('step','dados');history.replaceState(null,'','/simulator.html?'+params);
  const form=$('#simulator-form');
  (form.querySelector('input:invalid')||$('#generate-simulation')).focus();
}
function rbt12Reference() {
  if(S.snapshot)return S.snapshot.rbt12Extraction||S.snapshot.rbt12Manual||null;
  if(S.rbt12Mode==='MANUAL')return value('rbt12')===null?null:{source:'MANUAL',confirmed:$('#rbt12-manual-confirm').checked,rbt12Cents:Math.round(value('rbt12')*100)};
  return S.rbt12Data;
}
function clearRbt12(keepDocument=false) {
  S.rbt12Sequence++;S.rbt12ExtractionId=null;S.rbt12Data=null;if(!keepDocument){S.rbt12DocumentId=null;S.rbt12DocumentConfirmed=false;S.rbt12DocumentRetryable=false;}
  if(S.pdfUrl)URL.revokeObjectURL(S.pdfUrl);S.pdfUrl=null;
  if($('#rbt12'))$('#rbt12').value='';
  if($('#rbt12-download'))$('#rbt12-download').hidden=true;
  for(const id of ['rbt12-view-original','rbt12-view-searchable','rbt12-reprocess','rbt12-check-status'])if($('#'+id))$('#'+id).hidden=true;
  if($('#rbt12-details'))$('#rbt12-details').innerHTML='';
  if($('#rbt12-schedule'))$('#rbt12-schedule').innerHTML='';
  if($('label[for="rbt12"]')&&S.rbt12Mode!=='MANUAL')$('label[for="rbt12"]').textContent='RBT12 do PA · seção 2.2';
  if($('#rbt12-status'))$('#rbt12-status').textContent='Selecione o extrato ou a declaração PGDAS-D em PDF para conferir a seção 2.2. Até 8 MiB.';
  updateGuidedRbt12();
  if($('#simulator-form')&&S.difalPolicy)updateDifalOptions();
}
function setReadingPdf(reading) {
  S.readingPdf=reading;
  for(const id of ['rbt12-pdf','rbt12-read','rbt12-reprocess','rbt12-check-status','generate-simulation'])if($('#'+id))$('#'+id).disabled=reading;
  for(const id of ['rbt12-none','rbt12-manual','rbt12-use-pdf'])if($('#'+id))$('#'+id).disabled=reading;
  updateGuidedRbt12();
}
function applyRbt12(data) {
  if(!(data?.extractionId||data?.id))throw new Error('Leitura incompleta da seção 2.2. Leia novamente o extrato.');
  data={...data,...reconcileSection22Extraction(data)};
  S.rbt12ExtractionId=data.extractionId||data.id;S.rbt12Data=data;S.rbt12DocumentId=data.documentId||null;S.rbt12DocumentConfirmed=!!S.rbt12DocumentId;S.rbt12DocumentRetryable=!!S.rbt12DocumentId;
  $('#rbt12').value=(data.rbt12Cents/100).toFixed(2);
  $('label[for="rbt12"]').textContent=`RBT12 do PA ${data.pa}`;
  $('#rbt12-details').innerHTML=renderSection22(data);
  updateRbt12Schedule();
  if(actualMonths()&&S.monthlyInputs.length)updateMonthWorkspace();
  updateDifalOptions();
  const historyCount=Array.isArray(data.priorRevenues)?data.priorRevenues.length:data.rbt12Window.length;
  $('#rbt12-status').textContent=`Seção 2.2 conferida · PA ${data.pa}. ${historyCount} receitas mensais disponíveis; confira a composição da RBT12 de cada competência abaixo.`;
  const searchableLabel=data.searchablePdfScope==='SELECTED_PAGES'?'PDF com seção 2.2 pesquisável':'PDF pesquisável';
  $('#rbt12-view-searchable').textContent='Ver '+searchableLabel;
  $('#rbt12-download').textContent='Baixar '+searchableLabel;
  if(data.searchablePdfBase64) {
    const bytes=Uint8Array.from(atob(data.searchablePdfBase64),c=>c.charCodeAt(0));
    if(S.pdfUrl)URL.revokeObjectURL(S.pdfUrl);
    S.pdfUrl=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
    const link=$('#rbt12-download');link.href=S.pdfUrl;link.download='extrato-simples-pesquisavel.pdf';link.hidden=false;
    delete S.rbt12Data.searchablePdfBase64;
  }
  for(const id of ['rbt12-view-original','rbt12-view-searchable','rbt12-reprocess','rbt12-check-status'])$('#'+id).hidden=true;
  if(S.rbt12DocumentId){
    $('#rbt12-view-original').hidden=false;
    $('#rbt12-view-searchable').hidden=data.searchableStored===false;
    $('#rbt12-reprocess').hidden=false;
  }
  if(data.downloadNotice)$('#rbt12-status').textContent+=' '+data.downloadNotice;
  updateGuidedRbt12();
}
function validateRestoredRbt12(data,context,extractionId){
  if(data.clientId!==context.clientId||(data.extractionId||data.id)!==extractionId||(context.documentId&&data.documentId!==context.documentId))throw new Error('A leitura recuperada não corresponde ao PDF e à empresa selecionados. Nenhuma RBT12 foi aplicada.');
  const registered=String(S.source.company.cnpj||'').replace(/[^A-Z0-9]/gi,'').toUpperCase();
  if(registered&&registered.slice(0,8)!==data.cnpjBasico)throw new Error('O CNPJ básico do extrato não corresponde à empresa selecionada. Nenhuma RBT12 foi aplicada.');
}
function storedRbt12Actions(){
  $('#rbt12-check-status').hidden=!S.rbt12DocumentId;
  $('#rbt12-view-original').hidden=!S.rbt12DocumentConfirmed;
  $('#rbt12-reprocess').hidden=!S.rbt12DocumentRetryable;
}
async function restoreRbt12() {
  const id=S.rbt12ExtractionId,context=rbt12Context();
  S.rbt12Data=null;$('#rbt12').value='';
  try {
    const data=await api('/api/simples?'+new URLSearchParams({extractionId:id,clientId:context.clientId}));
    if(!currentRbt12(context)||S.rbt12ExtractionId!==id)return;
    validateRestoredRbt12(data,context,id);applyRbt12(data);saveDraft();
    if(S.guidedResume&&S.guidedStage)finishGuidedRbt12('PDF');
  }catch(error){if(currentRbt12(context)&&S.rbt12ExtractionId===id){clearRbt12(!!context.documentId);saveDraft();storedRbt12Actions();$('#rbt12-status').textContent=error.message;}}
}
async function restoreStoredRbt12(){
  if(!S.rbt12DocumentId||S.readingPdf)return;
  clearRbt12(true);invalidate();saveDraft();
  const context=rbt12Context(),status=$('#rbt12-status');
  $('#rbt12-check-status').hidden=false;$('#rbt12-check-status').disabled=true;status.textContent='Verificando o PDF armazenado desta empresa…';
  try{
    const document=await api('/api/v4/simples-documents/'+encodeURIComponent(context.documentId)+'/status');
    if(!currentRbt12(context))return;
    if(document.documentId!==context.documentId||document.clientId!==context.clientId){
      S.rbt12DocumentConfirmed=false;S.rbt12DocumentRetryable=false;storedRbt12Actions();
      throw new Error('O documento armazenado não corresponde à empresa selecionada. Nenhuma RBT12 foi aplicada.');
    }
    S.rbt12DocumentConfirmed=document.originalStored===true;
    S.rbt12DocumentRetryable=document.retryable===true;
    if(document.status==='READY'&&!document.error&&!document.lastError&&documentUuid(document.extractionId)){
      const data=await api('/api/simples?'+new URLSearchParams({extractionId:document.extractionId,clientId:context.clientId}));
      if(!currentRbt12(context))return;
      validateRestoredRbt12(data,context,document.extractionId);applyRbt12(data);invalidate();saveDraft();
      status.textContent+=' Leitura recuperada sem reenviar o PDF.';
      if(S.guidedResume&&S.guidedStage)finishGuidedRbt12('PDF');
      return;
    }
    storedRbt12Actions();
    if(document.status==='PROCESSING')status.textContent='A leitura do PDF armazenado ainda está em andamento. Use Verificar leitura para consultar novamente; nenhum novo OCR foi iniciado.';
    else if(S.rbt12DocumentConfirmed)status.textContent='O PDF original está armazenado. '+((document.error||document.lastError)?.message? (document.error||document.lastError).message+' ':'')+(document.hasReadyExtraction?'A tentativa mais recente não confirmou uma nova leitura; a leitura anterior foi preservada no servidor e não foi aplicada nesta tela. ':'')+'Use Ler novamente para tentar a leitura sem reenviar o arquivo.';
    else if(S.rbt12DocumentRetryable)status.textContent='O envio anterior foi registrado, mas o servidor ainda não confirmou o arquivo. Use Ler novamente para tentar a leitura do mesmo PDF sem reenviar.';
    else status.textContent='O envio do PDF ainda não foi confirmado no servidor. Verifique novamente ou selecione o arquivo para reenviar.';
    saveDraft();
  }catch(error){
    if(!currentRbt12(context))return;
    storedRbt12Actions();status.textContent=error.message||'Não foi possível verificar o PDF armazenado. Tente novamente.';
  }finally{if(currentRbt12(context))$('#rbt12-check-status').disabled=false;}
}
async function processStoredRbt12(urls,context) {
  if(urls.documentId!==context.documentId)throw new Error('A preparação da leitura não corresponde ao PDF selecionado.');
  const data=await api('/api/simples?'+new URLSearchParams({clientId:context.clientId}),{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({documentId:urls.documentId,attemptId:urls.attemptId,originalGetUrl:urls.originalGetUrl,searchablePutUrl:urls.searchablePutUrl})
  });
  if(!currentRbt12(context))return null;
  if(data.documentId!==context.documentId||(data.clientId&&data.clientId!==context.clientId))throw new Error('A leitura não corresponde ao PDF e à empresa selecionados.');
  applyRbt12(data);invalidate();saveDraft();return data;
}
async function viewStoredPdf(kind) {
  if(!S.rbt12DocumentId||!S.rbt12DocumentConfirmed)return;
  const url='/api/v4/simples-documents/'+encodeURIComponent(S.rbt12DocumentId)+'/file?'+new URLSearchParams({kind});
  window.open(url,'_blank','noopener,noreferrer');
}
async function reprocessRbt12() {
  if(!S.rbt12DocumentId||!S.rbt12DocumentRetryable||S.readingPdf||S.saving)return;
  clearRbt12(true);invalidate();saveDraft();
  const context=rbt12Context(),status=$('#rbt12-status'),operation={};S.pdfOperation=operation;
  try{
    setReadingPdf(true);status.textContent='Lendo novamente a seção 2.2 do PDF armazenado…';
    const urls=await api('/api/v4/simples-documents/'+encodeURIComponent(context.documentId)+'/process-urls',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    if(!currentRbt12(context))return;
    await processStoredRbt12(urls,context);
  }catch(error){if(currentRbt12(context)){clearRbt12(true);saveDraft();storedRbt12Actions();status.textContent=error.message||'Não foi possível reprocessar a leitura.';fail(error);}}
  finally{if(S.pdfOperation===operation){S.pdfOperation=null;setReadingPdf(false);}}
}
async function readRbt12Pdf() {
  if(S.readingPdf||S.saving)return;
  const file=$('#rbt12-pdf')?.files?.[0],status=$('#rbt12-status');
  clearRbt12();invalidate();saveDraft();
  const context=rbt12Context();
  if(!file){status.textContent='Selecione o extrato ou a declaração PGDAS-D em PDF.';return;}
  if(file.size>8*1024*1024){status.textContent='O extrato pode ter até 8 MiB neste fluxo.';return;}
  const operation={};S.pdfOperation=operation;
  try{
    setReadingPdf(true);status.textContent='Preparando o envio do PDF…';
    const started=await api('/api/v4/simples-documents',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({clientId:context.clientId,fileName:file.name,sizeBytes:file.size})});
    if(!currentRbt12(context))return;
    status.textContent='Armazenando o PDF original com segurança…';
    const uploaded=await fetch(started.originalPutUrl,{method:'PUT',headers:{'Content-Type':'application/pdf'},body:file,signal:AbortSignal.timeout(55000)});
    if(!uploaded.ok)throw new Error('Não foi possível armazenar o PDF original. Tente novamente.');
    if(!currentRbt12(context)||$('#rbt12-pdf')?.files?.[0]!==file)return;
    S.rbt12DocumentId=started.documentId;S.rbt12DocumentConfirmed=true;S.rbt12DocumentRetryable=true;context.documentId=started.documentId;saveDraft();
    status.textContent='PDF armazenado. Lendo a seção 2.2…';
    await processStoredRbt12(started,context);
  }catch(error){
    if(!currentRbt12(context))return;
    clearRbt12(Boolean(S.rbt12DocumentId));saveDraft();storedRbt12Actions();
    status.textContent=(error.name==='TimeoutError'?'O envio do PDF demorou a responder. Tente enviar novamente.':error.message||'Não foi possível confirmar a seção 2.2.')+(S.rbt12DocumentId?' O arquivo original ficou armazenado; você pode verificar a leitura ou usar Ler novamente sem reenviar.':'');
    fail(error);
  }finally{if(S.pdfOperation===operation){S.pdfOperation=null;setReadingPdf(false);}}
}
window.addEventListener('pagehide',()=>{if(S.pdfUrl)URL.revokeObjectURL(S.pdfUrl);});
// Print every financial disclosure, preserving the reader’s choices after printing.
const printDetails=[];
window.addEventListener('beforeprint',()=>{
  if(document.body.classList.contains('dre-print-only'))return;
  materializeResultDetails();
  if(S.result)setDrePrintPage(S.viewPeriod);
  if(S.result && $('#simulator-form')) {
    const context=document.createElement('section');context.id='simulation-print-context';
    for(const selector of ['#simulator-projection','.sim-period-details','#simulator-difal','#simulator-anticipation','#rbt12-details','#rbt12-schedule']) {
      const source=$('#simulator-form '+selector);if(!source||!source.textContent.trim())continue;
      const copy=source.cloneNode(true);copy.removeAttribute('id');
      copy.querySelectorAll('[id]').forEach(node=>node.removeAttribute('id'));
      copy.querySelectorAll('.sim-difal-source-audit').forEach(detail=>detail.remove());
      copy.querySelectorAll('details').forEach(detail=>detail.open=true);
      if(copy.matches('details'))copy.open=true;
      context.append(copy);
    }
    $('#simulation-result').before(context);
  }
  const calendarHost=$('.sim-calendar');
  if(calendarHost&&S.dreContext&&!calendarHost.querySelector('.dre-print-calendar'))calendarHost.querySelector('.dre-calendar-screen').insertAdjacentHTML('afterend',renderDrePrintCalendar({...S.dreContext,regimeId:S.calendarRegime,showPercent:S.dreShowPercent}));
  document.querySelectorAll('#simulator-app details:not([open])').forEach(detail=>{
    if(detail.closest('.sim-difal-source-audit'))return;
    printDetails.push(detail);detail.open=true;
  });
});
window.addEventListener('afterprint',()=>{for(const detail of printDetails.splice(0))detail.open=false;$('#simulation-print-context')?.remove();$('.dre-print-calendar')?.remove();clearDrePrint();});

let drePrintFocus=null;
function setDrePrintPage(period){
  $('#dre-print-page-style')?.remove();
  const style=document.createElement('style');style.id='dre-print-page-style';
  style.textContent=fixedAnalysisPeriod()?'@page { size: A4 portrait; margin: 0; }':`@page { size: ${period==='annual'?'A4':'A3'} landscape; margin: 12mm; }`;
  document.head.append(style);
}
function clearDrePrint(){
  $('#dre-print-document')?.remove();$('#dre-print-page-style')?.remove();document.body.classList.remove('dre-print-only');
  if(drePrintFocus?.isConnected)drePrintFocus.focus({preventScroll:true});drePrintFocus=null;
}
async function printDre(){
  if(!S.result||!S.dreContext)return;
  clearDrePrint();drePrintFocus=document.activeElement;
  document.body.insertAdjacentHTML('beforeend',renderDrePrintDocument({...S.dreContext,...dreVisibilityOptions(),company:S.source.company,regimeId:S.calendarRegime,showPercent:S.dreShowPercent,period:S.dreReportPeriod}));
  document.querySelectorAll('#dre-print-document details').forEach(detail=>{detail.open=true;});
  document.body.classList.add('dre-print-only');setDrePrintPage(S.dreReportPeriod);
  const documentToPrint=$('#dre-print-document');
  try{
    await Promise.all([...documentToPrint.querySelectorAll('.dre-print-letterhead')].map(image=>image.decode().catch(()=>{throw new Error('Não foi possível carregar o timbrado para impressão.');})));
    if(documentToPrint.isConnected)window.print();
  }catch(error){if(documentToPrint.isConnected){clearDrePrint();fail(error);}}
}

function drePdfOptions(){
  if(!S.result||!S.snapshot||S.pending||S.saving||S.snapshot.result!==S.result.result)return null;
  const visible=dreVisibilityOptions().visibleRegimeIds;
  try{return buildDrePdfRequest({simulationId:S.snapshot._id,period:S.dreReportPeriod,...(visible?{regimeIds:visible}:{regimeId:S.calendarRegime}),showPercent:S.dreShowPercent});}
  catch{return null;}
}
function currentDrePdf(operation){
  const options=drePdfOptions();
  return drePdf.operation===operation&&S.snapshot===operation.snapshot&&S.result===operation.result&&options&&JSON.stringify(options)===operation.optionsKey;
}
function cancelDrePdf(message=''){
  const operation=drePdf.operation;drePdf.operation=null;
  operation?.controller.abort();drePdf.status=message;drePdf.error=false;
}
function renderDrePdfStatus(){
  const button=$('#download-dre-pdf'),status=$('#dre-pdf-status');
  if(!button||!status)return;
  const options=drePdfOptions(),key=options?JSON.stringify(options):null;
  if(drePdf.operation&&!currentDrePdf(drePdf.operation))cancelDrePdf('As opções ou os dados mudaram. Gere o PDF novamente.');
  else if(drePdf.snapshot!==S.snapshot||drePdf.optionsKey!==key){drePdf.status='';drePdf.error=false;}
  drePdf.snapshot=S.snapshot;drePdf.optionsKey=key;
  button.disabled=!!drePdf.operation||!options;
  button.setAttribute('aria-busy',String(!!drePdf.operation));
  const label=button.querySelector('[data-dre-pdf-label]');
  if(label)label.textContent=fixedAnalysisPeriod()&&!drePdf.operation?'Baixar PDF · 2 páginas':drePdf.operation?'Gerando PDF…':S.dreReportPeriod==='complete'?'Baixar PDF completo':S.dreReportPeriod==='monthly'?'Baixar PDF mensal':'Baixar PDF consolidado';
  status.dataset.state=drePdf.error?'error':drePdf.operation?'loading':'ready';
  status.textContent=drePdf.operation?'Gerando impostos e DRE consolidada…':
    S.saving?'Aguarde o salvamento da simulação para baixar o PDF.':
    !options?(S.pending?'Confirme o salvamento da simulação acima para baixar o PDF.':'Abra uma versão salva no histórico para baixar o PDF completo.'):
    drePdf.status||(fixedAnalysisPeriod()?'PDF de 2 páginas: impostos e indicadores; DRE consolidada.':'PDF da versão salva.');
}
async function downloadDrePdf(){
  const options=drePdfOptions();
  if(!options||drePdf.operation)return;
  const operation={controller:new AbortController(),snapshot:S.snapshot,result:S.result,optionsKey:JSON.stringify(options),timedOut:false};
  drePdf.operation=operation;drePdf.status='';drePdf.error=false;renderDrePdfStatus();
  const timer=setTimeout(()=>{operation.timedOut=true;operation.controller.abort();},requestTimeoutMs('/api/reports','POST'));
  try{
    const {blob,filename}=await fetchDrePdf(options,{signal:operation.controller.signal});
    // A later edit, save or report choice must never download the previous response.
    if(!currentDrePdf(operation))return;
    const url=URL.createObjectURL(blob),anchor=document.createElement('a');
    anchor.href=url;anchor.download=filename;document.body.append(anchor);anchor.click();anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),5000);
    drePdf.status=`PDF baixado: ${filename}`;
  }catch(error){
    if(!currentDrePdf(operation))return;
    drePdf.error=true;drePdf.status=operation.timedOut?'A geração do PDF demorou a responder. Clique novamente para tentar baixar.':error.message||'Não foi possível gerar o PDF. Clique novamente para tentar baixar.';
  }finally{
    clearTimeout(timer);
    if(drePdf.operation===operation){drePdf.operation=null;renderDrePdfStatus();}
  }
}
window.addEventListener('pagehide',()=>cancelDrePdf());

function classificationDetails() {
  if(!S.source.classification)return '';
  const c=S.source.classification;
  return `<h3>${fixedAnalysisPeriod()?'Classificação dos arquivos completos':'Subtotais preservados na classificação'}</h3><div class="sim-detail-grid">${[
    ['Compras · CNPJs não confirmados',c.purchases?.unconfirmedCount,c.purchases?.unconfirmedCents],
    ['Compras · CPF e outros documentos',c.purchases?.nonCnpjCount,c.purchases?.nonCnpjCents],
    ['Vendas · CNPJs não confirmados',c.sales?.unconfirmedCount,c.sales?.unconfirmedCents],
    ['Vendas · outros documentos, exceto CPF',c.sales?.otherDocumentsCount,c.sales?.otherDocumentsCents],
  ].map(([label,count,cents])=>`<article><span>${label}</span><strong>${money(cents==null?null:cents/100)}</strong><small>${count==null?'Contagem não disponível':esc(count)+' registros'} · incluídos em Não optantes</small></article>`).join('')}</div>`;
}
function renderNotices() {
  const manual=S.snapshot?.rbt12Source==='MANUAL'||(!S.readonly&&S.rbt12Mode==='MANUAL');
  const returnsInDebit=!S.readonly||(S.result?.result?.memory||[]).some(item=>item.id==='icms.returnDebitReduction');
  const notices=[...(S.draftMigrationNotice?[{title:'Rascunho atualizado para as regras atuais',detail:S.draftMigrationNotice}]:[]),...(manual?[{title:'RBT12 informada manualmente',detail:'A RBT12 foi informada pelo usuário e não foi validada pelo OCR do extrato. Confira a janela legal e a proporcionalização de início de atividade, quando aplicável.'}]:[]),...visibleSourceWarnings(S.source.warnings).map(detail=>({title:'Conferência dos relatórios',detail})),{title:'Classificação de vendas e créditos',detail:'Os três grupos de vendas após devoluções e a receita de serviços compõem a receita utilizada. O fechamento separa a fonte e os ajustes manuais sem descontar devoluções novamente. Serviços identificados são separados para evitar duplicação. A classificação do comprador não cria uma alíquota diferente neste modelo. ' + (returnsInDebit?'No ICMS, devoluções de venda reduzem o débito, e apenas compras elegíveis compõem o crédito. ':'No ICMS, a versão histórica apresenta créditos de compras e de devoluções. ') + 'Serviços 8000 permanecem no custo e não geram crédito. O crédito utilizado já reduz o ICMS líquido e aparece para conferência ao final da DRE. Confira o direito ao crédito nos documentos fiscais.'},...(S.result?.result.warnings||[]).filter(item=>item.code!=='sales-species-missing')];
  const unique=[...new Map(notices.map(w=>[w.detail,w])).values()];
  const host=$('#simulation-notices'); if(!host)return;
  const open=host.querySelector('details')?.open ?? false;
  host.innerHTML=renderFinancialAlerts({source:S.source,result:S.result?.result})+`<details class="sim-notices" ${open?'open':''}><summary><span>${unique.length} ${unique.length===1?'aviso':'avisos'} e premissas</span><span class="sim-notices-toggle">Detalhes <span aria-hidden="true">⌄</span></span></summary><div class="sim-notices-content">${unique.map(w=>`<article><strong>${esc(w.title)}</strong><p>${esc(financialWarningDetail(w))}</p></article>`).join('')}</div></details>`;
}
function fillSnapshot(snapshot) {
  const policy=savedDifalPolicy(snapshot);if(policy)applyDifalPolicy(policy);
  S.months=S.source.periodBasis==='COLUMN_H'?S.source.reportMonths:snapshot.reportMonths; $('#period-months').value=String(S.months); applyReports();
  if(actualMonths()){
    const split=snapshot.source?.revenueSplit?.version==='SALES_SERVICES_V1';
    const monthlyHistory=fixedAnalysisPeriod()&&snapshot.result?.method==='REPORT_MONTHS_V1';
    const oldRows=monthlyHistory?new Map((snapshot.source.monthlyReports||[]).map(row=>[row.sourceMonth,row])):null;
    const oldInputs=monthlyHistory?new Map((snapshot.monthlyInputs||[]).map(row=>[row.sourceMonth,row])):null;
    const oldBase=snapshot.baselineMonthlyGroups||Object.fromEntries(IMPORTED.map(key=>[key,(snapshot.projection?.monthlyGroupsCents?.[key]??NaN)/100]));
    S.monthlyInputs=S.source.monthlyReports.map((report,index)=>{
      const oldRow=monthlyHistory?oldRows.get(report.sourceMonth):snapshot.source.monthlyReports?.[index],oldInput=monthlyHistory?oldInputs.get(report.sourceMonth):snapshot.monthlyInputs?.[index];
      const entry=baselineMonth(report,monthlyHistory?{}:snapshot.draft.values);
      if(oldRow?.sourceMonth===report.sourceMonth&&oldInput?.sourceMonth===report.sourceMonth){
        for(const key of IMPORTED)entry.groups[key]=(report.fields[key]+Math.round(oldInput.groups[key]*100)-oldRow.fields[key])/100;
        entry.values={...oldInput.values,serviceRevenue:(report.fields.serviceRevenueCents+Math.round(oldInput.values.serviceRevenue*100)-oldRow.fields.serviceRevenueCents)/100};
      }else if(!monthlyHistory){
        for(const key of IMPORTED)if(Number.isFinite(oldBase[key]))entry.groups[key]=(report.fields[key]+Math.round(snapshot.monthlyGroups[key]*100)-Math.round(oldBase[key]*100))/100;
        const base=split?snapshot.baselineServiceRevenue??snapshot.projection?.monthlyGroupsCents?.serviceRevenueCents/100:0;
        if(Number.isFinite(base))entry.values.serviceRevenue=(report.fields.serviceRevenueCents+Math.round(snapshot.draft.values.serviceRevenue*100)-Math.round(base*100))/100;
      }
      return entry;
    });
    S.draftMigrationNotice=monthlyHistory?'Janeiro a setembro: ajustes e despesas foram preservados nas competências de origem correspondentes. Confira as despesas de meses que não existiam na versão anterior.':'Valores por competência dos relatórios. Ajustes e despesas anteriores foram preservados; confira cada mês antes de salvar.';showMonth();
  }
  if(!actualMonths()&&!S.serviceMigration)for(const key of IMPORTED) $('#'+key).value=Number(snapshot.monthlyGroups[key]).toFixed(2);
  for(const key of MANUAL)if(!actualMonths()&&(key!=='serviceRevenue'||!S.serviceMigration))$('#'+key).value=Number(snapshot.draft.values[key]??0).toFixed(2);
  if(snapshot.rbt12Source==='MANUAL'&&Number.isFinite(snapshot.draft.rbt12)) {setRbt12Mode('MANUAL');$('#rbt12').value=Number(snapshot.draft.rbt12).toFixed(2);}
  else if(isSection22(snapshot.rbt12Extraction)){setRbt12Mode('PDF');applyRbt12(snapshot.rbt12Extraction);}
  else if(['NOT_PROVIDED','NOT_REQUIRED'].includes(snapshot.rbt12Source))setRbt12Mode('NONE');
  else setRbt12Mode('PDF');
  $('#icms-outside').value=snapshot.draft.icmsOutside===true?'outside':'inside';
  $('#cbs-ibs-percent').value=String(CBS_IBS_OPTIONS.some(option=>option.percent===snapshot.draft.cbsIbsPercent)?snapshot.draft.cbsIbsPercent:100);
  $('#simulation-year').value=String(snapshot.draft.year);$('#sales-annex').value=String(snapshot.draft.salesAnnex);$('#service-annex').value=String(snapshot.draft.serviceAnnex);
  $('#period-confirm').checked=S.source.periodBasis==='COLUMN_H'; S.edited=S.serviceMigration?false:snapshot.manuallyAdjusted;
  $('#draft-status').textContent=S.source.periodBasis==='COLUMN_H'?'Valores copiados da versão salva. O período continua vinculado à coluna H; gere uma nova versão quando terminar.':'Valores copiados da versão salva. Confirme o período e gere uma nova versão; o registro anterior permanece disponível.';
}
function setSaving(value) {
  S.saving=value;
  const fieldset=$('#simulation-fields'); if(fieldset)fieldset.disabled=value;
  const button=$('#generate-simulation'); if(button)button.textContent=value?'Salvando simulação…':'Gerar simulação';
  renderDrePdfStatus();
}
async function simulate() {
  if(S.saving||S.readingPdf)return;
  if(fixedAnalysisPeriod()){
    try{assertCompleteAnalysisPeriod(S.source.analysisPeriod,S.source.monthlyReports);}
    catch(error){fail(error);return;}
  }
  const manual=S.rbt12Mode==='MANUAL',pdf=S.rbt12Mode==='PDF';
  if(manual&&(value('rbt12')===null||!$('#rbt12-manual-confirm').checked)){fail(new Error('Informe e confirme a RBT12 manual ou escolha Não informar agora para continuar sem essa referência.'));(value('rbt12')===null?$('#rbt12'):$('#rbt12-manual-confirm')).focus();return;}
  if(pdf&&(!isSection22(S.rbt12Data)||!S.rbt12ExtractionId||S.rbt12ExtractionId!==(S.rbt12Data.extractionId||S.rbt12Data.id)||Math.round(value('rbt12')*100)!==S.rbt12Data.rbt12Cents)){fail(new Error('Leia a seção 2.2 do PDF, informe a RBT12 manualmente ou escolha Não informar agora.'));$('#rbt12-pdf').focus();return;}
  try {
    $('#simulator-error').textContent='';
    captureMonth();
    const selected=actualMonths()&&pdf&&fixedAnalysisPeriod()?selectAvailableRbt12Months(S.source,S.monthlyInputs,S.rbt12Data):{source:S.source,monthlyInputs:S.monthlyInputs,schedule:rbt12Schedule(),omittedMonths:[]};
    const schedule=selected.schedule,calculationSource=selected.source,calculationInputs=selected.monthlyInputs;
    if(selected.omittedMonths.length&&selected.omittedMonths.includes(S.source.monthlyReports[S.entry]?.sourceMonth)){
      selectReportMonth(S.source.monthlyReports.findIndex(row=>row.sourceMonth===calculationInputs[0].sourceMonth));
    }
    if(!$('#simulator-form').reportValidity()||!validateAllMonths(calculationSource.analysisPeriod?.includedMonths||null))return;
    if(schedule&&!schedule.complete)$('#draft-status').textContent='Simples Nacional com histórico parcial. Confira as receitas disponíveis e as competências faltantes na tabela da RBT12.';
    const input=draft(),groups=Object.fromEntries(IMPORTED.map(key=>[key,value(key)])),computed=actualMonths()?calculateMonthlySimulation(input,calculationSource.monthlyReports,calculationInputs,calculationSource.sales.jobId,schedule,calculationSource.analysisPeriod,calculationSource.company?.code):null;
    const difal=computed?.difalProjection||difalProjection(),result=computed?.result||calculateSimulation(input,difal,null,null,null,0,calculationSource.company?.code);
    S.result={input,result,source:calculationSource,monthlyInputs:calculationInputs,difalProjection:difal,rbt12Schedule:computed?.rbt12Schedule||result.rbt12Schedule||null,anticipationProjection:computed?.anticipationProjection||null,monthlyGroups:groups,projection:computed?.projection||{...annualizeReports(S.source.fields,S.months),scenario:projectScenario(groups,input.values)}};S.snapshot=null;S.saveError=null;S.viewPeriod='annual';if(actualMonths())S.dreMonth=fixedAnalysisPeriod()?Math.max(0,result.analysisPeriod.includedMonths.indexOf(S.source.monthlyReports[S.entry].sourceMonth)):S.source.monthlyReports[S.entry].month-1;saveDraft();
    S.pending=canSave()&&!S.savedAccounting?.managed?{simulationId:crypto.randomUUID(),generationId:S.source.generationId,clientId:S.source.clientId,reportMonths:calculationSource.reportMonths||S.months,periodConfirmed:true,...(fixedAnalysisPeriod()?{periodPolicy:JAN_SEP_POLICY}:{}),monthlyGroups:groups,draft:input,...(actualMonths()?{monthlyInputs:calculationInputs}:{}),...(manual?{rbt12Source:'MANUAL',rbt12ManualConfirmed:true}:pdf?{rbt12Source:'SIMPLES_SECTION_22',rbt12ExtractionId:S.rbt12ExtractionId}:{rbt12Source:'NOT_PROVIDED'}),...(S.parentId?{parentSimulationId:S.parentId}:{})}:null;
    renderResult();renderNotices();
    $('#results-top').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});
    if(S.pending)await persist();
  } catch(error) {fail(error);}
}
async function persist() {
  if(S.saving||!S.pending)return;
  const request=S.pending;setSaving(true);renderSaveStatus();
  try {
    const snapshot=await api('/api/v4/simulations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});
    if(S.pending!==request)return;
    S.snapshot=snapshot;S.edited=snapshot.manuallyAdjusted;S.result={input:snapshot.draft,result:snapshot.result,monthlyGroups:snapshot.monthlyGroups,projection:snapshot.projection,difalProjection:snapshot.difalProjection,rbt12Schedule:snapshot.rbt12Schedule||snapshot.result?.rbt12Schedule||null,anticipationProjection:snapshot.anticipationProjection||null};S.pending=null;
    $('#simulator-intro').innerHTML=hero(false);
    const sourceDetails=$('.sim-report-details'),sourceOpen=sourceDetails.open;sourceDetails.outerHTML=sourceCard();$('.sim-report-details').open=sourceOpen;
    updateDifalSource();updateAnticipationSource();renderResult();renderNotices();
  } catch(error) {
    if(S.pending===request)S.saveError=error.message||String(error);
  } finally {setSaving(false);renderSaveStatus();}
}
function renderSaveStatus() {
  const host=$('#simulation-save-status');if(!host)return;
  host.hidden=S.readonly;
  if(S.readonly){host.replaceChildren();return;}
  if(S.snapshot)host.innerHTML=`<span class="sim-save-dot" aria-hidden="true"></span><span>Simulação salva no histórico · ${date(S.snapshot.createdAt)}</span><a id="saved-simulation-link" href="/simulator.html?simulation=${encodeURIComponent(S.snapshot._id)}&current=1">Abrir versão salva →</a>`;
  else if(S.saving)host.innerHTML='<span class="sim-save-dot pending" aria-hidden="true"></span><span>Salvando simulação no histórico…</span>';
  else if(!canSave())host.innerHTML='<span>Prévia local. Seu perfil permite consultar o histórico; salvar versões exige acesso de operador.</span>';
  else if(S.savedAccounting?.managed)host.textContent='Prévia desta tela. Salvar Contábil e gerar DRE usa as despesas editadas e o Fiscal salvo da empresa.';
  else if(S.pending) {host.innerHTML=`<span>O salvamento não foi confirmado. ${esc(S.saveError||'Tente novamente.')}</span><button type="button" id="retry-save">Tentar salvar novamente</button>`;$('#retry-save').onclick=()=>void persist();}
}
function dreContext() {
  // View controls do not change a captured result. Reuse its complete presentation
  // until generation, persistence or an edit replaces the authoritative inputs.
  if(dreContextCache?.result===S.result&&dreContextCache.snapshot===S.snapshot&&dreContextCache.source===S.source&&dreContextCache.months===S.months)return dreContextCache.value;
  const result=S.result.result,year=S.result.input.year,source=S.snapshot?.source||S.result.source||S.source;
  const calendar=['DRE_CALENDAR_V1','DRE_CALENDAR_V2','DRE_CALENDAR_V3','DRE_CALENDAR_V4'].includes(S.snapshot?.monthlyDre?.version)?S.snapshot.monthlyDre:buildMonthlyDre(result,year,rbt12Reference(),source.period);
  const presentation=buildDrePresentation({result,calendar,monthlyGroups:S.result.monthlyGroups,projection:S.result.projection,source,reportMonths:source.reportMonths||S.months,engineInput:S.snapshot?.engineInput,reprocessing:S.snapshot?.reprocessing,taxSources:S.snapshot?S.snapshot.taxSources:TAX_SOURCES});
  const value={presentation,calendar,year};
  dreContextCache={result:S.result,snapshot:S.snapshot,source:S.source,months:S.months,value};
  return value;
}
function dreVisibilityOptions(){
  return S.dreContext?.presentation?.analysisPeriod?.version===JAN_SEP_POLICY?{visibleRegimeIds:resolveDreVisibleRegimeIds(S.dreContext.presentation,S.dreVisibleRegimeIds)}:{};
}
function renderResult() {
  if(!S.result)return;
  document.querySelectorAll('#simulation-result details').forEach(el=>S.detailStates.set(el.dataset.stateKey||el.className,el.open));
  S.dreContext=dreContext();
  if(S.dreContext.presentation.analysisPeriod?.version===JAN_SEP_POLICY){S.viewPeriod='annual';S.dreReportPeriod='annual';}
  const visibilityOptions=dreVisibilityOptions();
  if(visibilityOptions.visibleRegimeIds)S.dreVisibleRegimeIds=visibilityOptions.visibleRegimeIds;
  const {input}=S.result,actual=S.result.result.method==='REPORT_MONTHS_V1',fixed=S.result.result.analysisPeriod?.version===JAN_SEP_POLICY,monthly=S.viewPeriod==='monthly',divisor=monthly&&!actual?12:1;
  const entry=actual&&monthly?S.result.result.monthlyResults.find(row=>row.month===dreMonthNumber()):null;
  const result=actual&&monthly?(entry?.result||{annualRevenue:null,regimes:[],bestRegimeId:null,difference:0}):S.result.result;
  const best=result.regimes.find(r=>r.id===result.bestRegimeId);
  const single=S.result.result.regimes.length===1;
  const periodDescription=actual&&monthly?`${MONTH_NAMES[dreMonthNumber()-1]} / ${input.year}`:monthly?`Por mês · ${input.year}`:`${fixed?'Consolidado Jan–Set':'Total anual'} · ${input.year}`;
  $('#simulation-result').innerHTML=`<section class="sim-result${S.readonly?' sim-result-saved':''}" id="results-top">${S.readonly?'':`<div class="sim-result-head"><div><div class="eyebrow">PAINEL DA SIMULAÇÃO · ${input.year}</div><h2>${single?'Resultado do regime':'Comparação dos regimes'}</h2><p class="sim-help">${fixed?esc(periodDescription):`Valores ${monthly?'mensais':'anuais'} de ${input.year}`} · ${S.edited?'cenário com ajustes manuais':actual?'valores por competência':'média dos relatórios'}.</p></div><div class="sim-result-actions"><button id="export-simulation" type="button">Exportar simulação</button></div></div>`}
    <div id="simulation-save-status" class="sim-save-status" role="status" aria-live="polite"></div>
    ${monthly?renderMonthlyDre({...S.dreContext,...visibilityOptions,result,reference:rbt12Reference(),period:S.source.period,regimeId:S.calendarRegime,showPercent:S.dreShowPercent,monthView:S.dreMonthView,month:S.dreMonth,reportPeriod:S.dreReportPeriod}):renderAnnualDre({...S.dreContext,...visibilityOptions,regimeId:S.calendarRegime,showPercent:S.dreShowPercent,reportPeriod:S.dreReportPeriod,expandedDreGroups:[...S.expandedDreGroups]})}${fixed?'':`<details class="card sim-comparison-details"><summary>${single?'Resultado do regime selecionado':'Comparar resultados entre regimes'}<span>Margens, tributos e estimativas</span></summary><div class="sim-kpis"><article><span>Receita utilizada ${monthly?'no mês':'no ano'}</span><strong>${money(result.annualRevenue===null?null:result.annualRevenue/divisor)}</strong><small>${actual?(monthly?periodDescription:'Soma das competências importadas'):monthly?'Média mensal usada na projeção':'Receita mensal × 12'}</small></article><article><span>${single?'Resultado estimado':'Maior resultado estimado'}</span><strong class="${best?.annualProfit<0?'sim-negative':''}">${best?money(best.annualProfit/divisor):'Sem ranking'}</strong><small>${best?esc(best.name):result.annualRevenue===null?'Sem dados nesta competência':result.annualRevenue===0?'Sem receita neste cenário':result.annualRevenue<0?'Receita negativa; confira os alertas':'Há pendências de cálculo neste período'}</small></article><article><span>${single?'Regimes da análise':'Diferença entre os cenários'}</span><strong>${single?'1':best?money(result.difference/divisor):'—'}</strong><small>${single?esc(S.result.result.regimes[0].name):'Maior menos menor resultado disponível'}</small></article></div>
    <div class="sim-subheading"><h3>${single?'Regime selecionado':'Comparação por regime'}</h3><span>${esc(periodDescription)}</span></div><div class="sim-regimes">${result.regimes.map(r=>`<article class="sim-regime ${r.id===result.bestRegimeId?'best':''}"><span class="sim-badge">${!r.available?'REVISÃO NECESSÁRIA':single?'REGIME SELECIONADO':r.id===result.bestRegimeId?'MAIOR RESULTADO ESTIMADO':'CENÁRIO COMPARATIVO'}</span><h3>${esc(r.name)}</h3><strong class="${r.annualProfit<0&&r.available?'sim-negative':''}">${r.available?money(r.annualProfit/divisor):'Indisponível'}</strong><p>Resultado líquido ${monthly?'por mês':'por ano'}</p>${r.available?`<dl class="sim-regime-metrics"><div><dt>Tributos e encargos</dt><dd>${money(r.totalTaxes/divisor)}</dd></div><div><dt>Margem líquida</dt><dd>${pct(r.margin)}</dd></div><div><dt>Carga sobre receita utilizada</dt><dd>${pct(r.taxBurden)}</dd></div></dl>`:`<p>${esc(r.status)}</p>`}</article>`).join('')}</div>
    </details>`}<details class="card sim-charts-details" data-simulation-detail="charts"><summary>Gráficos<span>Resultados, tributos, receitas e despesas</span></summary><div data-simulation-lazy="charts"></div></details>
    ${memoryDetails()}${S.readonly?'<div class="sim-result-file"><span>Dados completos desta versão</span><button id="export-simulation" type="button">Exportar simulação</button></div>':''}
    </section>`;
  document.querySelectorAll('#simulation-result details').forEach(el=>{const key=el.dataset.stateKey||el.className;if(S.detailStates.has(key))el.open=S.detailStates.get(key);});
  bindResultDetails();
  $('#export-simulation').onclick=exportSimulation;
  $('#export-dre-csv').onclick=exportDre;
  $('#download-dre-pdf').onclick=()=>void downloadDrePdf();
  $('#print-dre').onclick=()=>void printDre();
  const reportPeriod=$('#dre-report-period');if(reportPeriod)reportPeriod.onchange=()=>{S.dreReportPeriod=reportPeriod.value;renderDrePdfStatus();};
  const percentControl=$('#dre-show-percent');if(percentControl)percentControl.onchange=event=>{S.dreShowPercent=event.target.checked;renderResult();$('#dre-show-percent').focus({preventScroll:true});};
  bindDreDetailControls();
  const monthSelect=$('#dre-month');if(monthSelect)monthSelect.onchange=()=>{S.dreMonth=Number(monthSelect.value);renderResult();if(S.readonly){updateDifalSource();updateAnticipationSource();updateDifalOptions();}$('#dre-month').focus({preventScroll:true});};
  document.querySelectorAll('[data-period]').forEach(button=>button.onclick=()=>{S.viewPeriod=button.dataset.period;renderResult();document.querySelector(`[data-period="${S.viewPeriod}"]`)?.focus({preventScroll:true});});
  const regimeSelect=$('#dre-regime');if(regimeSelect)regimeSelect.onchange=()=>{S.calendarRegime=regimeSelect.value;renderResult();$('#dre-regime').focus({preventScroll:true});};
  document.querySelectorAll('#dre-demonstrativo [data-dre-group-toggle]').forEach(button=>button.onclick=()=>{
    const key=button.dataset.dreGroupToggle,open=button.getAttribute('aria-expanded')!=='true';
    if(open)S.expandedDreGroups.add(key);else S.expandedDreGroups.delete(key);
    button.setAttribute('aria-expanded',String(open));
    button.querySelector('.dre-summary-toggle-hint').textContent=open?'Recolher':'Detalhar';
    document.querySelectorAll(`#dre-demonstrativo [data-dre-group-child="${key}"]`).forEach(row=>{row.hidden=!open;});
  });
  document.querySelectorAll('[data-dre-visible-regime]').forEach(control=>control.onchange=()=>{
    const id=control.dataset.dreVisibleRegime,generated=S.dreContext.presentation.regimes.some(regime=>regime.id===id);
    if(!generated)return;
    const visible=resolveDreVisibleRegimeIds(S.dreContext.presentation,S.dreVisibleRegimeIds);
    const selected=control.checked?[...visible,id]:visible.filter(value=>value!==id);
    S.dreVisibleRegimeIds=resolveDreVisibleRegimeIds(S.dreContext.presentation,selected);
    if(dreContextCache)delete dreContextCache.memoryHtml;
    renderResult();
    document.querySelector(`[data-dre-visible-regime="${id}"]`)?.focus({preventScroll:true});
  });
  renderSaveStatus();
  renderDrePdfStatus();
}
function formatMemory(row) {
  if(typeof row.value!=='number')return esc(row.value);
  if(row.unit==='percent')return pct(row.value);
  if(row.unit==='currency')return money(row.value);
  return esc(row.value.toLocaleString('pt-BR',{maximumFractionDigits:6}));
}
function visibleCalculationMemory() {
  const presentation=S.dreContext.presentation,ids=dreVisibilityOptions().visibleRegimeIds;
  return dreReportMemory(ids?filterDreVisibleRegimes(presentation,ids):presentation,{includeDre:true});
}
function memoryDetails() {
  const memory=visibleCalculationMemory();
  return `<details class="card sim-memory" data-simulation-detail="memory"><summary>Memória de cálculo completa · ${memory.length} itens</summary><div data-simulation-lazy="memory"></div></details>`;
}
function materializeResultDetail(detail) {
  if(!detail.isConnected)return;
  const host=detail.querySelector('[data-simulation-lazy]');
  if(!S.result||!host||host.dataset.loaded==='true')return;
  if(host.dataset.simulationLazy==='charts'){
    const {input,monthlyGroups}=S.result,actual=S.result.result.method==='REPORT_MONTHS_V1',monthly=S.viewPeriod==='monthly';
    const entry=actual&&monthly?S.result.result.monthlyResults.find(row=>row.month===dreMonthNumber()):null;
    const result=actual&&monthly?(entry?.result||{annualRevenue:null,regimes:[],bestRegimeId:null,difference:0}):S.result.result;
    host.innerHTML=renderSimulationCharts({input,result,monthlyGroups,period:S.viewPeriod,actualMonths:actual,analysisPeriod:S.result.result.analysisPeriod,monthlyEntries:actual?(monthly?(entry?[entry]:[]):S.result.result.monthlyResults):null});
  }else if(host.dataset.simulationLazy==='memory'){
    host.innerHTML=memoryContent();
  }else if(host.dataset.simulationLazy==='dre'){
    host.innerHTML=renderDreCompleteDetails({...S.dreContext,...dreVisibilityOptions(),regimeId:S.calendarRegime,showPercent:S.dreShowPercent,monthly:S.viewPeriod==='monthly',monthView:S.dreMonthView,month:S.dreMonth});
    host.querySelectorAll('details').forEach(el=>{const key=el.dataset.stateKey||el.className;if(S.detailStates.has(key))el.open=S.detailStates.get(key);});
    bindDreDetailControls(host);
  }
  host.dataset.loaded='true';
}
function materializeResultDetails() {
  document.querySelectorAll('#simulation-result [data-simulation-detail]').forEach(materializeResultDetail);
}
function bindResultDetails() {
  for(const detail of document.querySelectorAll('#simulation-result [data-simulation-detail]')){
    detail.addEventListener('toggle',()=>{if(detail.open)materializeResultDetail(detail);});
    if(detail.open)materializeResultDetail(detail);
  }
}
function bindDreDetailControls(root=document){
  root.querySelectorAll('[data-dre-month-view]').forEach(button=>button.onclick=()=>{S.dreMonthView=button.dataset.dreMonthView==='single';renderResult();document.querySelector(`[data-dre-month-view="${S.dreMonthView?'single':'all'}"]`)?.focus({preventScroll:true});});
  root.querySelectorAll('[data-dre-jump]').forEach(button=>button.onclick=()=>{
    const row=$('#dre-demonstrativo')?.querySelector(`[data-dre-row="${button.dataset.dreJump}"]`)||$('#tax-demonstrativo')?.querySelector(`[data-dre-row="${button.dataset.dreJump}"]`);
    if(row){row.tabIndex=-1;row.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});row.focus({preventScroll:true});}
  });
}
function memoryContent() {
  if(dreContextCache?.memoryHtml!==undefined)return dreContextCache.memoryHtml;
  const result=S.result.result,snapshot=S.snapshot;
  const memory=visibleCalculationMemory();
  const sections=new Map();
  for(const row of memory){if(!sections.has(row.section))sections.set(row.section,[]);sections.get(row.section).push(row);}
  const sources=snapshot?(snapshot.taxSources||[]):TAX_SOURCES;
  const engine=snapshot?.engineInput?.version==='REPORT_MONTHS_V1'?snapshot.engineInput.months[0]?.input:snapshot?.engineInput;
  const referenceCaption=result.rbt12Schedule?.source==='REPORT_SALES'?'RBT12 gerencial com as receitas disponíveis nos relatórios de vendas.':snapshot?.rbt12Source==='NOT_REQUIRED'?'Regimes selecionados sem exigência de extrato ou RBT12 do Simples.':snapshot?.rbt12Source==='NOT_PROVIDED'?'RBT12 não informada. Os cenários do Simples permanecem sem cálculo nesta versão.':engine?`Anexo de vendas ${esc(engine.salesAnnex)} · serviços ${esc(engine.serviceAnnex)} · ${snapshot?.engineInput?.version==='REPORT_MONTHS_V1'?'RBT12 da primeira competência':'referência de receita 12 meses'} ${money(engine.rbt12)}`:'';
  const html=`<p class="sim-help">Modelo ${esc(snapshot?.modelVersion||result.version)} · ${hasJanSepIncomeTax(result)?'IRPJ e CSLL acumulados de janeiro a setembro':result.method==='REPORT_MONTHS_V1'?'soma dos cálculos por competência':'memória original anual'}. A troca entre Mensal e ${fixedAnalysisPeriod()?'Jan–Set':'Anual'} altera a apresentação do painel e da DRE; as fórmulas abaixo conservam suas unidades originais.</p><div class="sim-links">${sources.map(s=>`<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.label)}</a>`).join('')}</div>${engine?`<div class="sim-engine-premises"><h3>Parâmetros capturados nesta versão</h3><p class="sim-help">${referenceCaption}</p><div class="sim-detail-grid">${Object.entries(engine.rates||{}).map(([key,val])=>`<article><span>${esc({cbs:'CBS',ibs:'IBS',icms:'ICMS',iss:'ISS',payroll:'Encargos sobre folha',irSales:'Presunção de IRPJ · vendas',csSales:'Presunção de CSLL · vendas',irServices:'Presunção de IRPJ · serviços',csServices:'Presunção de CSLL · serviços'}[key]||key)}</span><strong>${pct(val)}</strong></article>`).join('')}</div></div>`:''}
    ${[...sections].map(([section,rows])=>`<section class="sim-memory-section"><h3>${esc(section)}</h3><div class="sim-memory-items">${rows.map(row=>`<article data-memory-id="${esc(row.id)}"><div><strong>${esc(row.label)}</strong><p>${esc(row.formula)}</p></div><span>${formatMemory(row)}</span></article>`).join('')}</div></section>`).join('')}`;
  if(dreContextCache)dreContextCache.memoryHtml=html;
  return html;
}
function capturedFields(snapshot) {
  const d=snapshot.draft,simples=snapshot.rbt12Source!=='NOT_REQUIRED',managed=documentUuid(snapshot.analysisId);
  const analysisUrl='/analyses.html?'+new URLSearchParams(managed?{id:snapshot.analysisId}:{client:snapshot.clientId});
  const fields=[...(simples?[['RBT12 do Simples Nacional',d.rbt12 ?? snapshot.engineInput?.rbt12]]:[]),['Receita de serviços',d.values.serviceRevenue],['Receita de vendas utilizada · total',d.values.salesRevenue],['Vendas utilizadas · Optantes SN',snapshot.monthlyGroups.salesOptantCents],['Vendas utilizadas · Não optantes SN',snapshot.monthlyGroups.salesNonOptantCents],['Vendas utilizadas · CPFs',snapshot.monthlyGroups.salesCpfCents],['Compras de empresas do Simples Nacional',d.values.simplePurchases],['Compras de empresas fora do Simples',d.values.regularPurchases],['Salários e pró-labore',d.values.salaries],['Benefícios e Encargos Pessoais',d.values.benefits],['Outras despesas da empresa',d.values.adminExpenses],['Aluguel',d.values.rent],['Taxas de cartão',d.values.cardExpenses],['Despesas financeiras',d.values.financialExpenses??0],['Receitas financeiras',d.values.financialIncome??0]];
  const frozenSchedule=snapshot.rbt12Schedule||snapshot.result?.rbt12Schedule;
  const reference=frozenSchedule?.source==='REPORT_SALES'?'Simples Nacional com referência gerencial dos relatórios de vendas.':simples?`${frozenSchedule?'RBT12 de referência do PA '+esc(frozenSchedule.pa):'RBT12'}: ${money(d.rbt12)}`:'Extrato e RBT12 do Simples não são exigidos para os regimes desta versão.';
  const monthlyTable=snapshot.result?.method==='REPORT_MONTHS_V1'?`<p>${reference}</p><div class="projection-table-wrap"><table><thead><tr><th>Competência</th><th>Vendas</th><th>Serviços</th><th>Compras SN</th><th>Compras fora SN</th><th>Despesas líquidas</th>${frozenSchedule?'<th>RBT12 da competência</th>':''}</tr></thead><tbody>${snapshot.monthlyInputs.map(row=>`<tr><th>${esc(row.sourceMonth)}</th><td>${money(IMPORTED.slice(0,3).reduce((sum,key)=>sum+row.groups[key],0))}</td><td>${money(row.values.serviceRevenue)}</td><td>${money(row.groups.purchasesOptantCents)}</td><td>${money(row.groups.purchasesNonOptantCents)}</td><td>${money(MANUAL.slice(1).reduce((sum,key)=>sum+(row.values[key]??0)*(key==='financialIncome'?-1:1),0))}</td>${frozenSchedule?`<td>${referenceValue(frozenSchedule.rows.find(item=>item.sourceMonth===row.sourceMonth))}</td>`:''}</tr>`).join('')}</tbody></table></div>`:null;
  const selection=d.regimeSelection?`<span>Regimes selecionados: ${snapshot.result.regimes.map(row=>esc(row.name)).join(' · ')}</span>`:'';
  const settings=simples?`<span>${d.year} · Vendas: Anexo ${d.salesAnnex===1?'I':'II'}</span><span>Serviços: Anexo ${{3:'III',4:'IV',5:'V'}[d.serviceAnnex]}</span><span>ICMS/ISS no Simples: ${d.icmsOutside===true?'fora do DAS':'dentro do DAS'}</span>`:`<span>Cenário ${d.year}</span>`;
  const referenceLabel=frozenSchedule?.source==='REPORT_SALES'?'RBT12 gerencial por competência':simples?`RBT12: ${snapshot.rbt12Source==='SIMPLES_SECTION_22'?'Extrato · seção 2.2':snapshot.rbt12Source==='SIMPLES_PDF'?'Extrato · leitura anterior':snapshot.rbt12Source==='MANUAL'?'informada manualmente':snapshot.rbt12Source==='NOT_PROVIDED'?'não informada · opcional':'estimativa histórica'}`:'Extrato do Simples: não exigido';
  return `<section class="card sim-snapshot" id="simulation-snapshot"><details class="sim-captured-details"><summary>Dados usados no cálculo <span>Valores mensais${simples?' · exceto RBT12':''}</span></summary><h2>${esc(snapshot.title||'Simulação de '+S.source.company.name)}</h2>${!managed?`<p><a class="sim-back" data-analysis-return href="${esc(analysisUrl)}">Retomar empresa com Fiscal e Contábil →</a></p>`:''}
    ${snapshot.parentSimulationId?'<p class="sim-help">Apenas a última versão da empresa fica disponível.</p>':''}
    <div class="sim-snapshot-meta">${selection}${settings}<span>${snapshot.reportMonths} ${snapshot.reportMonths===1?'competência':'competências'} ${snapshot.source?.sourceKind==='ACCOUNTING_ONLY'?'do Contábil · Fiscal pendente':snapshot.periodBasis==='COLUMN_H'?'nos arquivos · coluna H':'no período confirmado'}</span><span>${referenceLabel}</span><span>${snapshot.manuallyAdjusted?'Valores importados ajustados':'Valores dos relatórios preservados'}</span></div>${monthlyTable||`<div class="sim-detail-grid">${fields.map(([label,val])=>`<article><span>${label}</span><strong>${money(val)}</strong></article>`).join('')}</div>`}${snapshot.adjustments?.length?`<details class="sim-adjustments"><summary>${snapshot.adjustments.length} ajustes em relação aos relatórios</summary><div class="sim-memory-items">${snapshot.adjustments.map(a=>`<article><div><strong>${a.sourceMonth?esc(a.sourceMonth)+' · ':''}${esc(fieldLabel(a.field))}</strong><p>Valor mensal dos relatórios: ${money(a.reportMonthlyValue)}</p></div><span>Simulado: ${money(a.simulatedMonthlyValue)}</span></article>`).join('')}</div></details>`:''}<p class="sim-help sim-record-id">Registro ${esc(snapshot._id)} · Modelo ${esc(snapshot.modelVersion)} · Base de cálculo ${esc(snapshot.calculatorSourceCommit)}</p></details></section>`;
}
function fieldLabel(key) { return {serviceRevenue:'Vendas de serviços',serviceRevenueCents:'Vendas de serviços',salesOptantCents:'Vendas Optantes SN',salesNonOptantCents:'Vendas Não Optantes SN',salesCpfCents:'Vendas de CPFs',purchasesOptantCents:'Compras e serviços (do Simples)',purchasesNonOptantCents:'Compras e serviços (fora do Simples)'}[key]||key; }
function showSnapshot(snapshot) {
  cancelDrePdf();
  if(S.snapshot?._id!==snapshot._id)S.dreVisibleRegimeIds=null;
  if(snapshot.result?.method==='REPORT_MONTHS_V1'){S.entry=0;S.viewPeriod='annual';S.dreMonth=snapshot.result.analysisPeriod?.version===JAN_SEP_POLICY?0:snapshot.source.monthlyReports[0].month-1;}
  S.snapshot=snapshot;S.source=snapshot.source;S.months=snapshot.reportMonths;S.edited=snapshot.manuallyAdjusted;S.readonly=true;S.pending=null;S.result={input:snapshot.draft,result:snapshot.result,monthlyGroups:snapshot.monthlyGroups,projection:snapshot.projection,difalProjection:snapshot.difalProjection,rbt12Schedule:snapshot.rbt12Schedule||snapshot.result?.rbt12Schedule||null,anticipationProjection:snapshot.anticipationProjection||null};
  const accountingOnly=S.source.sourceKind==='ACCOUNTING_ONLY';
  $('#simulator-app').innerHTML=`<div id="simulator-intro">${hero(true)}</div>${renderPartialDataNotice(snapshot)}<div id="simulation-result"></div>${capturedFields(snapshot)}${accountingOnly?'':`<h2 class="sim-evidence-title">Conferência dos relatórios de origem</h2>${difalOptions(snapshot)}<div id="simulator-projection"></div><div id="simulator-revenue-reconciliation"></div><div id="simulator-difal"></div><div id="simulator-anticipation"></div>${renderSection22(snapshot.rbt12Extraction)}<div id="rbt12-schedule">${renderRbt12Schedule(snapshot.rbt12Schedule||snapshot.result?.rbt12Schedule)}</div>${sourceCard()}`}<div id="simulation-notices"></div>`;
  updateProjection();updateDifalSource();updateAnticipationSource();updateDifalOptions();renderNotices();renderResult();
  const expectedIssPolicy=regularIssPolicyForCompany(snapshot.company?.code??snapshot.source?.company?.code);
  if(documentUuid(snapshot.analysisId)&&currentSnapshotModel(snapshot)&&
      snapshot.result.regularIssPolicyVersion!==expectedIssPolicy&&
      snapshot.result.regimes.some(row=>['presumed','actual'].includes(row.id)&&row.dre?.iss<0)){
    const notice=document.createElement('section');
    notice.className='card sim-version-notice';
    const detail=expectedIssPolicy===NET_SERVICES_ISS_POLICY_VERSION
      ? 'Para esta empresa, o ISS abatido da base de CBS/IBS no Presumido e no Real é calculado sobre os serviços tributáveis após a retirada de CBS e IBS.'
      : 'No Lucro Presumido e no Lucro Real, a nova regra aplica a alíquota diretamente aos serviços tributáveis.';
    notice.innerHTML=`<p role="status"><strong>ISS calculado pela regra anterior.</strong> Esta DRE conserva os valores da emissão. ${detail} Para substituir a publicação, confira a análise e selecione “Atualizar e salvar DRE”.</p><a class="sim-back" href="/analyses.html?${new URLSearchParams({id:snapshot.analysisId})}">Conferir análise da empresa →</a>`;
    $('#simulator-intro').after(notice);
  }
  if(documentUuid(snapshot.analysisId)&&snapshot.result?.analysisPeriod?.missingMonths?.length){
    const notice=document.createElement('section');notice.className='card sim-version-notice';notice.innerHTML=`<p><strong>Competências desta versão salva.</strong> Para recuperar meses que não foram incluídos pelas regras anteriores, gere novamente com os relatórios atuais da empresa. O histórico não é preenchido artificialmente.</p><a class="sim-back" href="/analyses.html?${new URLSearchParams({id:snapshot.analysisId})}">Atualizar competências na análise →</a>`;$('#simulator-intro').after(notice);
  }
  const button=$('#create-version');if(button)button.onclick=()=>void openSnapshotVersion(snapshot);
}
function currentSnapshotModel(snapshot) {
  const expected=snapshot.source?.analysisPeriod?.version===JAN_SEP_POLICY?JAN_SEP_MODEL_VERSION:MONTHLY_MODEL_VERSION;
  return snapshot.modelVersion===expected&&snapshot.result?.version===expected;
}
function snapshotUrl(id,historical=false,analysisId=null) {
  return '/simulator.html?'+new URLSearchParams({simulation:id,[historical?'historical':'current']:'1',...(!historical&&documentUuid(analysisId)?{analysis:analysisId}:{})});
}
function snapshotNotice(snapshot,{historical=false,updated=false,originalId=null}={}) {
  if(!historical&&!updated&&currentSnapshotModel(snapshot))return;
  const actual=snapshot.result?.regimes?.find(regime=>regime.id==='actual'&&regime.available===true);
  const legacyLoss=historical&&snapshot.source?.analysisPeriod?.version===JAN_SEP_POLICY &&
    Number.isFinite(actual?.dre?.preTax)&&actual.dre.preTax<=0 &&
    (actual.dre.irpj<0||actual.dre.csll<0);
  const lossHelp=legacyLoss?' Nesta versão histórica, a coluna Lucro Real contém IRPJ/CSLL de períodos anteriores apesar do resultado gerencial acumulado negativo. Abra a DRE atual para ver a comparação recalculada, sem alterar o registro original.':'';
  const notice=document.createElement('section');notice.className='card sim-version-notice';notice.dataset.simulationRevision=updated?'updated':'historical';
  notice.innerHTML=updated?`<p role="status"><strong>DRE atualizada.</strong> O DIFAL de saída, os impostos e o resultado correspondem à regra atual. A versão anterior continua no histórico.</p><a class="sim-back" href="${esc(snapshotUrl(originalId,true))}">Consultar versão anterior →</a>`:
    `<p><strong>${historical?'Versão histórica.':'Esta DRE foi salva com uma regra anterior.'}</strong> Os valores abaixo correspondem à data em que esta versão foi gerada.${esc(lossHelp)}</p><a class="sim-back" data-current-simulation href="${esc(snapshotUrl(snapshot._id))}">Conferir DRE com a regra atual →</a>`;
  $('#simulator-intro').after(notice);
}
function refreshFailure(snapshot,error) {
  const historical=snapshotUrl(snapshot._id,true);
  // The already authorized saved version is useful even when recalculation fails.
  // Never bypass authentication, authorization or an explicit deletion response.
  if(![401,403,404].includes(error?.status)&&snapshot?.result){
    showSnapshot(snapshot);
    const notice=document.createElement('section');notice.className='card sim-version-notice';notice.dataset.simulationRefresh='fallback';
    notice.innerHTML=`<h2>DRE disponível · conferência recomendada</h2><p role="status">${esc(error.message||String(error))}</p><p>Exibindo os valores da última versão salva, sem alterações. A atualização automática não foi concluída; confira os relatórios para atualizar os resultados.</p><div class="sim-links">${canSave()?'<button type="button" id="retry-current-simulation">Tentar atualizar DRE</button>':''}${documentUuid(snapshot.analysisId)?`<a class="sim-back" href="/analyses.html?${new URLSearchParams({id:snapshot.analysisId})}">Abrir análise da empresa →</a>`:''}</div>`;
    $('#simulator-intro').after(notice);$('#retry-current-simulation')?.addEventListener('click',()=>void openSavedSnapshot(snapshot,{current:true}));return;
  }
  $('#simulator-app').innerHTML=`<section class="card sim-empty" data-simulation-refresh="failed"><h2>A DRE atual ainda precisa de conferência</h2><p role="alert">${esc(error.message||String(error))}</p><p>A versão salva permanece disponível no histórico. O resultado atualizado será exibido depois da conferência dos relatórios.</p><div class="sim-links">${canSave()?'<button type="button" id="retry-current-simulation">Tentar atualizar DRE</button>':''}${documentUuid(snapshot.analysisId)?`<a class="sim-back" href="/analyses.html?${new URLSearchParams({id:snapshot.analysisId})}">Abrir análise da empresa →</a>`:''}<a class="sim-back" href="${esc(historical)}">Consultar versão histórica →</a></div></section>`;
  $('#retry-current-simulation')?.addEventListener('click',()=>void openSavedSnapshot(snapshot,{current:true}));
}
async function openSavedSnapshot(snapshot,{current=false,historical=false}={}) {
  // Explicit history keeps its captured values. Opening the company's current DRE
  // verifies/revises only this saved calculation, not the workspace-wide batch.
  const verify=!historical&&current;
  if(!verify){showSnapshot(snapshot);snapshotNotice(snapshot,{historical});return;}
  if(!canSave()){
    try{
      if(documentUuid(snapshot.analysisId)){
        const {analysis}=await api('/api/v4/analyses/'+snapshot.analysisId);
        const latest=analysis?.currentSimulation;
        if(analysis?.id!==snapshot.analysisId||analysis.clientId!==snapshot.clientId||!documentUuid(latest?.id)||latest.stale||latest.analysisRevision!==analysis.revision)
          throw new Error('A DRE atual precisa ser gerada com os dados salvos dos setores. Abra a análise da empresa para conferir.');
        const next=latest.id===snapshot._id?snapshot:await api('/api/v4/simulations/'+latest.id);
        if(next.analysisId!==snapshot.analysisId||next.clientId!==snapshot.clientId||next.analysisRevision!==analysis.revision||!currentSnapshotModel(next))
          throw new Error('Um administrador ou operador precisa gerar a DRE na análise da empresa para aplicar as regras atuais.');
        history.replaceState(null,'',snapshotUrl(next._id,false,next.analysisId));showSnapshot(next);return;
      }
      showSnapshot(snapshot);snapshotNotice(snapshot,{historical:true});return;
    }catch(error){refreshFailure(snapshot,error);return;}
  }
  $('#simulator-app').innerHTML='<div data-simulation-refresh="loading">'+loadingMarkup({title:'Conferindo a DRE atual',detail:'Conferindo a versão salva desta empresa.'})+'</div>';
  try{
    const response=snapshot.verifiedPublicationId===snapshot._id&&documentUuid(snapshot.analysisId)
      ? {simulation:snapshot,updated:false,originalId:snapshot._id,openStatus:'SAVED'}
      : await api('/api/v4/simulations/'+snapshot._id+'/refresh',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    if(response.openStatus==='SAVED'){
      const next=response.simulation;
      if(response.originalId!==snapshot._id||response.updated!==false||!documentUuid(next?._id)||next.clientId!==snapshot.clientId||
          (next._id!==snapshot._id&&(!documentUuid(next.analysisId)||(snapshot.analysisId&&snapshot.analysisId!==next.analysisId)))){
        throw new Error('A última DRE salva não corresponde à empresa selecionada.');
      }
      history.replaceState(null,'',snapshotUrl(next._id,false,next.analysisId));showSnapshot(next);
      if(!currentSnapshotModel(next)&&documentUuid(next.analysisId)){
        const notice=document.createElement('section');
        notice.className='card sim-version-notice';
        notice.dataset.simulationRevision='historical';
        notice.innerHTML=`<p role="status"><strong>Esta DRE usa regras anteriores.</strong> Os valores são os da emissão salva. Para conferir as regras atuais de CBS/IBS, IRPJ e CSLL, revise os dados na análise e gere uma nova DRE. A nova publicação substitui a anterior.</p><a class="sim-back" href="/analyses.html?${new URLSearchParams({id:next.analysisId})}">Abrir análise da empresa →</a>`;
        $('#simulator-intro').after(notice);
      }
      return;
    }
    if(response.analysisId){
      const id=response.analysisId,revision=response.analysisRevision,next=response.simulation;
      if(response.originalId!==snapshot._id||!documentUuid(id)||(snapshot.analysisId&&snapshot.analysisId!==id)||!Number.isSafeInteger(revision))
        throw new Error('Não foi possível confirmar a análise da empresa.');
      if(!documentUuid(next?._id)||next.clientId!==snapshot.clientId||next.analysisId!==id||next.analysisRevision!==revision||!currentSnapshotModel(next))
        throw new Error('A DRE recebida não corresponde aos setores atuais da empresa.');
      history.replaceState(null,'',snapshotUrl(next._id,false,id));showSnapshot(next);return;
    }
    const next=response.simulation;
    if(response.originalId!==snapshot._id||typeof response.updated!=='boolean'||!documentUuid(next?._id)||
      next.clientId!==snapshot.clientId||next.generationId!==snapshot.generationId||
      next.source?.sales?.jobId!==snapshot.source?.sales?.jobId||next.source?.purchases?.jobId!==snapshot.source?.purchases?.jobId||
      !currentSnapshotModel(next)||(response.updated?next._id===snapshot._id||next.parentSimulationId!==snapshot._id:next._id!==snapshot._id)){
      throw new Error('O servidor não confirmou uma versão atualizada desta empresa. Tente novamente.');
    }
    history.replaceState(null,'',snapshotUrl(next._id));
    showSnapshot(next);snapshotNotice(next,{updated:response.updated,originalId:snapshot._id});
  }catch(error){refreshFailure(snapshot,error);}
}
async function openSnapshotVersion(snapshot) {
  const button=$('#create-version');if(button)button.disabled=true;
  try {
    const {savedAccounting,...current}=await api(`/api/v4/generations/${snapshot.generationId}/simulator?${new URLSearchParams({clientId:snapshot.clientId,periodPolicy:JAN_SEP_POLICY,includeAccounting:'1'})}`);
    if(current.generationId!==snapshot.generationId||current.clientId!==snapshot.clientId)throw new Error('A origem atual não corresponde à empresa desta simulação.');
    S.source=current;S.savedAccounting=savedAccounting;S.accountingEdits={};S.parentId=savedAccounting?.managed?null:snapshot._id;S.key=`maximum-simulator:copy:${S.user._id}:${snapshot._id}${fixedAnalysisPeriod()?':'+JAN_SEP_POLICY:''}`;
    history.replaceState(null,'',sourceUrl());display(savedAccounting?.managed?null:snapshot);
    $('#simulator-app').scrollIntoView({block:'start',behavior:'instant'});
  } catch(error) {
    fail(new Error('Não foi possível conferir os relatórios para criar uma nova versão. A simulação salva foi preservada. '+(error.message||String(error))));
    if(button)button.disabled=false;
  }
}

function exportSimulation() {
  if(!S.result)return;
  const payload=S.snapshot||{...(actualMonths()?{monthlyInputs:S.result.monthlyInputs||S.monthlyInputs}:{}),saved:false,generatedAt:new Date().toISOString(),calculatorSourceCommit:CALCULATOR_SOURCE_COMMIT,source:S.result.source||S.source,reportMonths:S.result.source?.reportMonths||S.months,manuallyAdjusted:S.edited,monthlyGroups:S.result.monthlyGroups,monthlyGroupsUnit:'BRL',projection:S.result.projection,difalProjection:S.result.difalProjection,anticipationProjection:S.result.anticipationProjection,rbt12Schedule:S.result.rbt12Schedule,rbt12Source:S.rbt12Mode==='MANUAL'?'MANUAL':S.rbt12Mode==='NONE'?'NOT_PROVIDED':'SIMPLES_SECTION_22',rbt12Extraction:S.rbt12Data,...(S.rbt12Mode==='MANUAL'?{rbt12Manual:{source:'MANUAL',confirmed:$('#rbt12-manual-confirm').checked,rbt12Cents:Math.round(value('rbt12')*100)}}:{}),monthlyDre:buildMonthlyDre(S.result.result,S.result.input.year,rbt12Reference(),(S.result.source||S.source).period),draft:S.result.input,result:S.result.result};
  const url=URL.createObjectURL(new Blob([JSON.stringify(buildDreExportPayload(payload,S.dreContext.presentation),null,2)],{type:'application/json;charset=utf-8'}));
  const anchor=document.createElement('a');anchor.href=url;anchor.download=`simulacao-${String(S.source.company.code||'empresa').replace(/[^\w-]/g,'_')}-${S.result.input.year}.json`;document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function exportDre() {
  if(!S.result||!S.dreContext)return;
  const period=fixedAnalysisPeriod()?'complete':S.dreReportPeriod;
  const csv=buildDreCsv({...S.dreContext,...dreVisibilityOptions(),company:S.source.company,period,showPercent:S.dreShowPercent});
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const anchor=document.createElement('a');anchor.href=url;anchor.download=`dre-${String(S.source.company.code||'empresa').replace(/[^\w-]/g,'_')}-${S.result.input.year}-${period==='monthly'?'mensal':period==='complete'?'completo':'anual'}.csv`;document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
async function boot() {
  $('#simulator-app').innerHTML=loadingMarkup({title:'Carregando a DRE…',detail:'Buscando os relatórios e conferindo seu acesso.'});
  try {
    S.user=(await api('/api/auth/session')).user;mountNavigation(S.user,'simulations');
    if(!S.user||S.user.mustChangePassword){$('#simulator-app').innerHTML=`<section class="card sim-empty"><h2>${S.user?.mustChangePassword?'Redefina sua senha para continuar':'Entre para continuar'}</h2><p>Use sua conta Maximum para acessar os relatórios e o simulador.</p><a class="sim-back" href="/">Acessar painel →</a></section>`;return;}
    const params=new URLSearchParams(location.search),simulation=params.get('simulation'),generation=params.get('generation'),client=params.get('client'),uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
    if(simulation){
      if(!uuid.test(simulation))throw new Error('Identificação da simulação inválida.');
      const historical=params.get('historical')==='1',analysisId=params.get('analysis');
      let saved;
      const verify=params.get('current')==='1'&&!historical&&canSave()?'?current=1':'';
      try{
        saved=await api('/api/v4/simulations/'+simulation+verify);
        if(saved._id!==simulation)throw new Error('A versão recebida não corresponde à DRE selecionada.');
      }
      catch(error){
        if(error.status!==404||historical||!documentUuid(analysisId))throw error;
        const {analysis}=await api('/api/v4/analyses/'+analysisId+'?summary=1');
        if(analysis?.id!==analysisId||!documentUuid(analysis.currentSimulation?.id)||analysis.currentSimulation.id===simulation)throw error;
        saved=await api('/api/v4/simulations/'+analysis.currentSimulation.id+verify);
        if(saved.clientId!==analysis.clientId||saved._id!==analysis.currentSimulation.id)throw new Error('A versão salva não corresponde à empresa.');
      }
      if(analysisId&&saved.analysisId&&analysisId!==saved.analysisId)throw new Error('A DRE não pertence à análise selecionada.');
      await openSavedSnapshot(saved,{current:params.get('current')==='1',historical});return;
    }
    const analysis=params.get('analysis');
    if(analysis){if(!uuid.test(analysis))throw new Error('Identificação da análise inválida.');location.replace('/analyses.html?'+new URLSearchParams({id:analysis,sector:'fiscal'}));return;}
    if(!generation||!client){$('#simulator-app').innerHTML='<section class="card sim-empty"><h1>Seu próximo cenário começa aqui.</h1><p>Selecione a empresa e importe compras e vendas para começar ou reabra uma simulação salva.</p><div class="sim-links"><a class="sim-back" href="/analyses.html?view=new">Nova análise →</a><a class="sim-back" href="/simulations.html">Ver simulações salvas →</a></div></section>';return;}
    if(!uuid.test(generation)||!uuid.test(client))throw new Error('Identificação da geração ou empresa inválida.');
    const parent=params.get('parent');
    if(parent){
      if(!uuid.test(parent))throw new Error('Identificação da versão de origem inválida.');
      const snapshot=await api('/api/v4/simulations/'+parent);
      if(snapshot.generationId!==generation||snapshot.clientId!==client)throw new Error('A versão de origem pertence a outra empresa ou geração.');
      showSnapshot(snapshot);await openSnapshotVersion(snapshot);return;
    }
    S.guided=params.get('guided')==='1';S.guidedResume=params.get('step')==='dados';
    const {savedAccounting,...source}=await api(`/api/v4/generations/${generation}/simulator?${new URLSearchParams({clientId:client,periodPolicy:JAN_SEP_POLICY,includeAccounting:'1'})}`);
    if(source.clientId!==client||source.generationId!==generation)throw new Error('Os relatórios recebidos não correspondem à empresa e à geração selecionadas.');
    S.savedAccounting=savedAccounting;S.accountingEdits={};S.source=source;
    S.key=`maximum-simulator:v1:${S.user._id}:${generation}:${client}:${S.source.purchases.jobId}:${S.source.sales.jobId}${fixedAnalysisPeriod()?':'+JAN_SEP_POLICY:''}`;
    display();
  } catch(error) {fail(error);$('#simulator-app').innerHTML='<section class="card sim-empty"><h2>Não foi possível abrir o simulador.</h2><p>Confira o acesso e os relatórios da empresa ou tente abrir a versão salva novamente.</p><div class="sim-links"><a class="sim-back" href="/simulations.html">Simulações salvas →</a><a class="sim-back" href="/generations.html?view=history">Conferir relatórios →</a></div></section>';}
}
boot();
