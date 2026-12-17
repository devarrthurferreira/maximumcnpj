import {resolveDifalApplication,OUTGOING_DIFAL_MESSAGE} from './simulator-engine.js';
import {DIFAL_OPT_IN_VERSION} from './difal.js';
import {difalDirectionSelection} from './difal-policy.js';
import {RBT12_SCHEDULE_VERSIONS} from './simulator-rbt12.js';
import {managerialRbt12,rbt12Method} from './simulator-dre-rbt12.js';
import {resolveRegimeSelection} from './regime-selection.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=cents=>Number.isSafeInteger(cents)?(cents/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'—';
const month=value=>/^\d{4}-(0[1-9]|1[0-2])$/.test(value||'')?`${value.slice(5)}/${value.slice(0,4)}`:String(value||'—');
const operationLabels={VENDA:'Venda',COMPRAS:'Compra',DEVOLUCAO_VENDA:'Devolução de venda',DEVOLUCAO_COMPRA:'Devolução de compra',OUTRAS:'Outras operações',SERVICO_COMPRA:'Serviço de compra',SERVICO_VENDA:'Serviço de venda',NAO_CLASSIFICADA:'Não classificada'};
const appliedMoney=value=>typeof value==='number'&&Number.isFinite(value)?value.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'Indisponível';
const difalRegimes=[['pure','Simples puro'],['hybrid','Simples híbrido']];
const regularDifalRegimes=[['presumed','Lucro Presumido'],['actual','Lucro Real']];
const summed=values=>values.every(value=>typeof value==='number'&&Number.isFinite(value))?values.reduce((sum,value)=>sum+Math.round(value*100),0)/100:null;

export function renderPartialDataNotice(snapshot){
  const partial=snapshot?.partialData||snapshot?.source?.partialData;
  const sectors=[...new Set((partial?.missingSectors||[]).filter(sector=>['fiscal','accounting'].includes(sector)))];
  if(partial?.status!=='INCOMPLETE'||!sectors.length)return '';
  const names={fiscal:'Fiscal',accounting:'Contábil'},missing=sectors.map(sector=>names[sector]).join(' e ');
  const identity=snapshot.analysisId?{id:snapshot.analysisId}:{client:snapshot.clientId};
  const pendingFiscal=partial.fiscalDataUsed===true&&sectors.includes('fiscal');
  const title=pendingFiscal?sectors.length>1?'DRE com Fiscal e Contábil pendentes':'DRE com Fiscal pendente':`DRE sem ${missing}`;
  return `<section class="card sim-version-notice" data-partial-data="${sectors.join(' ')}" role="status"><h2>${title}</h2><p>${esc(partial.warning||(pendingFiscal?'Esta DRE usa os documentos e as opções fiscais atuais disponíveis, com o Fiscal pendente de reconfirmação.':`Esta DRE foi gerada sem os dados do ${missing}. O resultado usa somente o setor preenchido e precisa ser completado.`))}</p><p>${pendingFiscal?'Revise as pendências e conclua os setores':'Preencha o setor pendente'} e gere a DRE novamente para atualizar o resultado da empresa.</p><div class="sim-links">${sectors.map(sector=>`<a class="sim-edit-link" data-fill-missing-sector="${sector}" href="/analyses.html?${esc(new URLSearchParams({...identity,sector}))}">${pendingFiscal&&sector==='fiscal'?'Revisar':'Preencher'} ${names[sector]} →</a>`).join('')}</div></section>`;
}

/** Amounts in BRL. Editing uses the selected source estimate; history reads saved DRE cells only. */
export function buildDifalApplicationView({direction,policy,reports=[],row=null,rbt12ByMonth={},rbt12=null,currentCents=null,totalCents=null,sourceEstimate=null,icmsOutside=false,outgoingDifalEligible=false,snapshot=null,monthIndex=0}) {
  if(!['entry','exit'].includes(direction))throw new TypeError('Direção do DIFAL inválida.');
  const field=direction==='exit'?'difal':'icmsAnticipation',sourceKey=direction==='exit'?'difal':'anticipation';
  const caption=direction==='exit'?'DIFAL de saída':'DIFAL de entrada';
  if(snapshot){
    const saved=snapshot.result;
    if(!Array.isArray(saved?.regimes))return null;
    const disabled=direction==='exit'&&saved.outgoingDifalDisabled===true&&snapshot.source?.outgoingDifalEligible!==true;
    const capturedSelection=saved.regimeSelection!==undefined?saved.regimeSelection:snapshot.draft?.regimeSelection!==undefined?snapshot.draft.regimeSelection:snapshot.engineInput?.regimeSelection;
    const selectedIds=capturedSelection===undefined?null:resolveRegimeSelection(capturedSelection).selected;
    const monthly=saved.method==='REPORT_MONTHS_V1',number=saved.analysisPeriod?.version==='JAN_SEP_V1'?Number(saved.analysisPeriod.includedMonths?.[monthIndex]?.slice(5)):monthIndex+1,selected=monthly?saved.monthlyResults?.find(item=>item.month===number):null;
    const capturedRegular=direction==='exit'&&Array.isArray(saved.difalPolicy?.outgoingRegimes);
    const relevant=capturedRegular?regularDifalRegimes:difalRegimes;
    if(selectedIds&&!selectedIds.some(id=>relevant.some(([key])=>key===id)))return {direction,caption,values:[],historical:true,notApplicable:true,outgoingDisabled:disabled,currentMonth:selected?.sourceMonth||row?.sourceMonth||null};
    if(!saved.regimes.some(regime=>Number.isFinite(regime.dre?.[field])))return null;
    const currentPolicy=snapshot.draft?.difalPolicy||saved.difalPolicy;
    const ids=(currentPolicy?.version==='DIFAL_SCENARIOS_V2'?relevant.map(([id])=>id):saved.regimes.map(regime=>regime.id))
      .filter(id=>!selectedIds||selectedIds.includes(id)&&saved.regimes.some(regime=>regime.id===id));
    const values=ids.map(id=>{
      const regime=saved.regimes.find(item=>item.id===id),periodValue=regime?.dre?.[field];
      const currentRegime=monthly?selected?.result?.regimes?.find(item=>item.id===id):regime;
      const calendar=snapshot.monthlyDre?.regimes?.find(item=>item.id===id)?.rows?.find(item=>item.key===field)?.months?.[monthIndex];
      const currentValue=monthly?currentRegime?.dre?.[field]:Number.isFinite(calendar)?calendar:Number.isFinite(periodValue)?periodValue/12:null;
      const application=currentRegime?.difalApplication;
      const savedCurrent=Number.isFinite(currentValue)?currentValue===0?0:-currentValue:null,savedTotal=Number.isFinite(periodValue)?periodValue===0?0:-periodValue:null;
      const selectedOperation=application?.operations?.[direction]??regime?.difalApplication?.operations?.[direction]??currentPolicy?.operations?.[id]?.[direction];
      const selectedRegime=application?.enabled??regime?.difalApplication?.enabled??currentPolicy?.enabled?.[id];
      const exclusionRecorded=selectedRegime===false||selectedOperation===false||!application?.blocked&&['USER_EXCLUDED','NO_OPERATIONS','NOT_APPLICABLE'].includes(application?.reason);
      const currentExcluded=savedCurrent===0&&exclusionRecorded,periodExcluded=savedTotal===0&&exclusionRecorded,excluded=currentExcluded&&periodExcluded;
      const currentPending=!currentExcluded&&!(disabled&&savedCurrent===0)&&currentRegime?.available===false,periodPending=!periodExcluded&&!(disabled&&savedTotal===0)&&regime?.available===false;
      const current=currentPending?null:savedCurrent,total=periodPending?null:savedTotal,pending=currentPending||periodPending;
      return {id,name:regime?.name||id,current,total,excluded,
        blocked:!!application?.blocked&&!excluded&&!disabled,pending,preview:false,message:disabled&&current===0&&total===0?OUTGOING_DIFAL_MESSAGE:excluded?`${caption} não incluído por escolha nesta versão.`:pending?(currentPending?currentRegime?.status:regime?.status)||'Cálculo pendente: o total do período não foi confirmado.':application?.message||'Valores preservados da versão salva.'};
    });
    const currentMonth=selected?.sourceMonth||row?.sourceMonth||null;
    // A new rule never rewrites a positive amount captured by an older engine.
    return {direction,caption,values,historical:true,currentMonth,
      outgoingDisabled:disabled&&values.every(item=>item.total===0&&(item.current===0||item.current===null))};
  }
  const parsedSelection=difalDirectionSelection(policy,direction);
  const disabled=direction==='exit'&&!outgoingDifalEligible;
  const excluded=direction==='exit'&&policy?.outgoingChoice!=='INCLUDE';
  const selection=disabled||excluded?{regimeIds:[],label:disabled?'Saída desativada':'Não incluir'}:parsedSelection;
  if(!selection)return null;
  const apply=(id,estimate,reference,eligibleSource)=>{
    if(disabled)return {value:0,excluded:false,blocked:false,pending:false,preview:false,message:OUTGOING_DIFAL_MESSAGE};
    if(!selection.regimeIds.includes(id))return {value:0,excluded:true,blocked:false,pending:false,preview:false,message:`${caption} não incluído por escolha.`};
    if(direction==='exit'&&(!eligibleSource||estimate?.version!==DIFAL_OPT_IN_VERSION))
      return {value:null,excluded:false,blocked:false,pending:true,preview:false,message:'Aguardando a estimativa das vendas elegíveis desta empresa.'};
    const known=direction==='exit'||typeof reference==='number'&&Number.isFinite(reference);
    const application=known?resolveDifalApplication({policy,regimeId:id,rbt12:reference??null,icmsOutside,outgoingDifalEligible}):null;
    if(application?.blocked||(direction==='exit'&&application?.salesDifal===false))return {value:0,excluded:false,blocked:true,pending:false,preview:false,message:application.message};
    const amount=estimate?.amountCents,pending=!!estimate?.pendingLines,onlyPending=pending&&!estimate.eligibleLines;
    return {value:Number.isSafeInteger(amount)&&!onlyPending?amount/100:null,excluded:false,blocked:false,pending,preview:!known,
      message:pending?'Estimativa parcial: confira as UFs pendentes.':!Number.isSafeInteger(amount)?'Estimativa de origem indisponível.':!known?'Prévia selecionada; confirme a RBT12 para aplicar os bloqueios.':`${caption} incluído neste cenário.`};
  };
  const values=(direction==='exit'&&outgoingDifalEligible?regularDifalRegimes:difalRegimes).map(([id,name])=>{
    const current=reports.length?row?apply(id,row[sourceKey],rbt12ByMonth[row.sourceMonth],row.outgoingDifalEligible===true):{value:null,message:'Mês sem dados importados.'}:apply(id,{...sourceEstimate,amountCents:currentCents},rbt12,outgoingDifalEligible);
    const period=reports.length?reports.map(item=>apply(id,item[sourceKey],rbt12ByMonth[item.sourceMonth],item.outgoingDifalEligible===true)):[apply(id,{...sourceEstimate,amountCents:totalCents},rbt12,outgoingDifalEligible)];
    return {id,name,...current,current:current.value,total:summed(period.map(item=>item.value)),pending:!!current.pending||period.some(item=>item.pending),preview:!!current.preview||period.some(item=>item.preview)};
  });
  const currentMonth=row?.sourceMonth||null;
  return {direction,caption,values,historical:false,selection,currentMonth,
    outgoingDisabled:disabled};
}

export function difalApplicationSummary(view,period='current') {
  if(view?.outgoingDisabled&&view?.notApplicable)return appliedMoney(0);
  if(view?.notApplicable)return 'Não aplicável aos regimes selecionados';
  if(!view?.values?.length)return 'Indisponível';
  const values=view.values.map(row=>row[period]);
  if(values.every(value=>value===null)&&view.values.some(row=>row.pending))return 'Pendente';
  return values.every(value=>Object.is(value,values[0])||value===values[0])?appliedMoney(values[0]):'Por cenário';
}

/** The collapsed source remains auditable, but is never presented as the applied amount. */
export function renderDifalAppliedSource({view,sourceHtml='',auditOpen=false}) {
  if(!view)return sourceHtml;
  const exit=view.direction==='exit',prefix=exit?'difal':'anticipation';
  const disabled=exit&&view.outgoingDisabled;
  const audit=sourceHtml.replaceAll(`data-${prefix}-`, `data-${prefix}-source-`).replaceAll(exit?'sim-difal-title':'sim-anticipation-title',exit?'sim-difal-source-title':'sim-anticipation-source-title');
  if(view.notApplicable&&disabled)return `<section class="sim-difal-card sim-difal-application" data-difal-application-direction="exit" aria-labelledby="sim-difal-title"><header class="sim-difal-header"><h3 id="sim-difal-title">DIFAL de saída — vendas</h3><span class="sim-state-badge" data-difal-application-status>Desativado</span></header><p class="sim-difal-explanation" data-difal-empty data-difal-disabled>${OUTGOING_DIFAL_MESSAGE}</p><strong data-difal-monthly data-difal-annual data-difal-amount>${appliedMoney(0)}</strong></section>`;
  if(view.notApplicable)return `<section class="sim-difal-card sim-difal-application is-not-applicable" data-difal-application-direction="${view.direction}" aria-labelledby="sim-${prefix}-title"><header class="sim-difal-header"><div><span class="eyebrow">REGIMES DESTA ANÁLISE</span><h3 id="sim-${prefix}-title">${view.caption}${exit?' — vendas':' — antecipação de compras'}</h3></div><span class="sim-state-badge" data-difal-application-status>Não aplicável</span></header><p class="sim-difal-explanation" data-difal-not-applicable>Não aplicável aos regimes selecionados.</p>${audit?`<details class="sim-difal-source-audit" data-${prefix}-audit ${auditOpen?'open':''}><summary>Conferir estimativa original do relatório <span aria-hidden="true">+</span></summary><p class="sim-help">A origem permanece disponível para conferência. As estimativas abaixo não são valores aplicados aos regimes desta análise.</p>${audit}</details>`:''}</section>`;
  if(view.values.every(row=>row.current===null&&row.total===null&&!row.pending&&!row.excluded))return sourceHtml;
  const allExcluded=view.values.every(row=>row.excluded),blocked=view.values.some(row=>row.blocked),pending=view.values.some(row=>row.pending),preview=view.values.some(row=>row.preview);
  const status=disabled?'Desativado':allExcluded?'Não incluído':view.historical?'Valores da versão salva':blocked?'Bloqueio por competência':pending?'Estimativa parcial':preview?'Prévia selecionada':'Aplicação por cenário';
  const emptySales=disabled?`<p class="sim-difal-explanation" data-difal-empty data-difal-disabled role="status">${OUTGOING_DIFAL_MESSAGE}</p>`:'';
  return `<section class="sim-difal-card sim-difal-application${allExcluded?' is-excluded':''}" data-difal-application-direction="${view.direction}" aria-labelledby="sim-${prefix}-title"><header class="sim-difal-header"><div><span class="eyebrow">${view.historical?'APLICAÇÃO SALVA NA DRE':'ESCOLHA DESTA SIMULAÇÃO'}</span><h3 id="sim-${prefix}-title">${view.caption}${exit?' — vendas':' — antecipação de compras'}</h3></div><span class="sim-state-badge" data-difal-application-status>${status}</span></header><div class="sim-difal-metrics"><article class="sim-difal-current"><span>${view.currentMonth?esc(month(view.currentMonth)):'Valor mensal por cenário'}</span><strong data-${prefix}-monthly>${difalApplicationSummary(view)}</strong><small>${allExcluded?'Sem valor aplicado aos cenários abaixo':'Aplicação conforme cada cenário abaixo'}</small></article><article><span>Total do período por cenário</span><strong data-${prefix}-${exit?'annual':'total'}${exit?' data-difal-amount':''}>${difalApplicationSummary(view,'total')}</strong><small>Os cenários são alternativas; seus valores não são somados.</small></article><article><span>Seleção</span><strong class="sim-difal-selection-label">${allExcluded?'Não incluir':view.historical?'Conforme a versão salva':view.selection?.label||'Não incluir'}</strong><small>${view.historical?'O histórico conserva os valores originalmente salvos.':'Entrada e saída são independentes.'}</small></article></div>${emptySales}<div class="sim-difal-applied-regimes">${view.values.map(item=>`<article data-${prefix}-applied-regime="${esc(item.id)}"><h4>${esc(item.name)}</h4><dl><div><dt>Mês</dt><dd data-${prefix}-applied-month>${appliedMoney(item.current)}</dd></div><div><dt>Período</dt><dd data-${prefix}-applied-total>${appliedMoney(item.total)}</dd></div></dl><p>${esc(item.message)}</p></article>`).join('')}</div><p class="sim-difal-explanation">${allExcluded?`${view.caption} desativado. Nenhum valor desta direção é incluído nos cenários acima.`:view.historical?'Esta apresentação lê os valores salvos da DRE e não recalcula impostos.':'A prévia considera as opções selecionadas e os bloqueios conhecidos de cada competência.'}</p>${audit?`<details class="sim-difal-source-audit" data-${prefix}-audit ${auditOpen?'open':''}><summary>Conferir estimativa original do relatório <span aria-hidden="true">+</span></summary><p class="sim-help">Valores brutos de origem, antes das escolhas dos cenários. Estes valores não substituem a aplicação mostrada acima.</p>${audit}</details>`:''}</section>`;
}

/** Show the captured source reconciliation, independently of manual scenario adjustments. */
export function renderOperationAudit(audit) {
  if(!audit)return '';
  const rental=audit.natures?.find(row=>row.side==='SALES'&&row.natureCode==='9005'&&row.operation==='SERVICO_VENDA');
  const assetSales=audit.natures?.find(row=>row.side==='SALES'&&row.natureCode==='5551'&&row.operation==='OUTRAS');
  const returnRows=Array.isArray(audit.natures)?audit.natures.filter(row=>row.side==='SALES'&&row.operation==='DEVOLUCAO_COMPRA'):[];
  const purchaseReturns=returnRows.every(row=>Number.isSafeInteger(row.excludedCents)&&row.excludedCents>=0)?returnRows.reduce((sum,row)=>sum+row.excludedCents,0):null;
  const revenue=Number.isSafeInteger(audit.grossSalesCents)&&Number.isSafeInteger(audit.serviceSalesCents)&&Number.isSafeInteger(audit.salesReturnsCents)?audit.grossSalesCents+audit.serviceSalesCents-audit.salesReturnsCents:null;
  const purchases=Number.isSafeInteger(audit.purchaseGoodsCents)&&Number.isSafeInteger(audit.purchaseServicesCents)?audit.purchaseGoodsCents+audit.purchaseServicesCents:null;
  return `<details class="sim-inline-help sim-operation-audit"><summary>Conferir naturezas e valores considerados</summary><p class="sim-help">A classificação usa a coluna D (OPERAÇÃO) do cadastro de naturezas e os quatro primeiros dígitos de cada código dos relatórios.</p><div class="sim-detail-grid">${[
    ['Vendas classificadas',audit.grossSalesCents],[rental?'Serviços e locações':'Serviços de venda · 9000',audit.serviceSalesCents],['Devoluções de venda no relatório de compras',audit.salesReturnsCents],['Receita considerada · vendas + serviços − devoluções',revenue],['Compras classificadas',audit.purchaseGoodsCents],['Serviços de compra · 8000',audit.purchaseServicesCents],['Compras consideradas · compras + serviços',purchases],['Operações excluídas do relatório de vendas',audit.excludedSalesCents],['Operações excluídas do relatório de compras',audit.excludedPurchaseCents]
  ].map(([label,cents])=>`<article><span>${label}</span><strong>${money(cents)}</strong></article>`).join('')}</div><p class="sim-help">Devoluções de venda reduzem a receita e não integram as compras consideradas. Estes valores conferem os relatórios de origem; ajustes manuais do cenário são apresentados separadamente.</p>
    ${rental?`<p class="sim-help">Locação 9005002 · ${money(rental.salesCents)} incluídos na receita de serviços sem ISS.</p>`:''}
    ${assetSales?`<p class="sim-help">Venda de ativo imobilizado (5551, 5551.001 ou 5551.002) · ${money(assetSales.excludedCents)} fora da receita de vendas e serviços. A saída permanece no total do arquivo.</p>`:''}
    ${Number.isSafeInteger(purchaseReturns)&&purchaseReturns>0?`<p class="sim-difal-warning" role="status" data-purchase-returns-review>Devoluções de compras: ${money(purchaseReturns)}. Não entram na receita e ainda não abatem as compras utilizadas como custo neste modelo. Concilie as notas originais, o custo e os estornos de crédito antes de validar o resultado.</p>`:''}
    ${audit.unknownSalesLines||audit.unknownPurchaseLines?`<p class="sim-difal-warning" role="status">Naturezas não classificadas: ${esc(audit.unknownSalesLines||0)} linhas de vendas e ${esc(audit.unknownPurchaseLines||0)} linhas de compras. Os valores dessas linhas foram excluídos; confira o cadastro e os relatórios.</p>`:''}
    ${Array.isArray(audit.natures)&&audit.natures.length?`<div class="projection-table-wrap" role="region" aria-label="Conferência por natureza de operação" tabindex="0"><table><thead><tr><th scope="col">Relatório</th><th scope="col">Natureza</th><th scope="col">Operação</th><th scope="col">Linhas</th><th scope="col">Valor de origem</th><th scope="col">Vendas</th><th scope="col">Compras</th><th scope="col">Devoluções de venda</th><th scope="col">Excluído</th></tr></thead><tbody>${audit.natures.map(row=>`<tr><td>${row.side==='SALES'?'Vendas':'Compras'}</td><th scope="row">${esc(row.natureCode)}</th><td>${esc(operationLabels[row.operation]||row.operation)}</td><td>${esc(row.lines)}</td><td>${money(row.sourceCents)}</td><td>${money(row.salesCents)}</td><td>${money(row.purchasesCents)}</td><td>${money(row.salesReturnsCents)}</td><td>${money(row.excludedCents)}</td></tr>`).join('')}</tbody></table></div>`:''}</details>`;
}

export function renderRbt12Schedule(schedule) {
  if(!Array.isArray(schedule?.rows)||!RBT12_SCHEDULE_VERSIONS.includes(schedule.version))return '';
  const management=managerialRbt12(schedule);
  const sales=schedule.source==='REPORT_SALES';
  const estimated=row=>management&&['PARTIAL','CURRENT_MONTH'].includes(row.status);
  const amount=row=>row.status==='CONFIRMED'&&row.firstBand?'1ª faixa do anexo':
    (row.status==='CONFIRMED'||estimated(row))&&Number.isSafeInteger(row.rbt12Cents)?money(row.rbt12Cents):'Pendente';
  const date=schedule.activityStartDate||schedule.rows.find(row=>row.activityStartDate)?.activityStartDate;
  const opening=date?`<p class="sim-help" data-rbt12-activity-start><strong>Abertura da empresa: ${esc(date.split('-').reverse().join('/'))}.</strong> Os meses anteriores à abertura não são exigidos. Meses de atividade com receita declarada zero integram a média.</p>`:'';
  const summary=schedule.rows.map(row=>{
    const missing=row.missingMonths||[];
    const gap=missing.length?'Faltam: '+missing.map(value=>esc(month(value))).join(', '):row.status==='MISSING_MONTHS'?'Confira a competência e a data de abertura.':'';
    const detail=estimated(row)?'<small>Referência gerencial</small>':'';
    const range=row.firstBand?'Primeiros dois meses de atividade':row.startMonth&&row.endMonth?`${esc(month(row.startMonth))} a ${esc(month(row.endMonth))}`:'—';
    return `<tr><th scope="row">${esc(month(row.sourceMonth))}</th><td><strong>${amount(row)}</strong>${detail}</td><td>${range}${gap?`<small>${gap}</small>`:''}</td><td>${esc(rbt12Method(row))}</td></tr>`;
  }).join('');
  const compositions=schedule.rows.filter(row=>Array.isArray(row.window)&&row.window.length).map(row=>{
    const ownMonth=row.status==='CURRENT_MONTH'||row.method==='STARTUP_FIRST_MONTH';
    const startup=row.status==='CONFIRMED'&&row.method?.startsWith('STARTUP_');
    const range=ownMonth?`Receita de ${esc(month(row.sourceMonth))}.`:`Receitas de ${esc(month(row.startMonth))} a ${esc(month(row.endMonth))}.`;
    const explanation=ownMonth?'':` O mês ${esc(month(row.sourceMonth))} não entra na própria RBT12.`;
    const revenues=row.window.map(item=>`<tr><th scope="row">${esc(month(item.month))}</th>${sales?'':`<td>${money(item.internalCents)}</td><td>${money(item.externalCents)}</td>`}<td>${money(item.totalCents)}</td></tr>`).join('');
    return `<details class="sim-inline-help" data-rbt12-window="${esc(row.sourceMonth)}"><summary>Conferir ${esc(month(row.sourceMonth))} · ${row.window.length} ${row.window.length===1?'receita mensal':'receitas mensais'}</summary>
      <p class="sim-help">${range} ${esc(rbt12Method(row))}.${explanation}</p>
      <div class="sim-extrato-table-wrap" role="region" aria-label="Composição da RBT12 de ${esc(month(row.sourceMonth))}" tabindex="0"><table><thead><tr><th scope="col">Mês da receita</th>${sales?'':'<th scope="col">Mercado interno</th><th scope="col">Mercado externo</th>'}<th scope="col">Receita mensal total</th></tr></thead><tbody>${revenues}</tbody><tfoot>
      ${startup?`<tr><th scope="row" colspan="${sales?1:3}">Soma das receitas efetivas · ${esc(row.months)} mês(es)</th><td>${money(row.rawRevenueCents)}</td></tr>`:''}
      <tr><th scope="row" colspan="${sales?1:3}">${estimated(row)?'Referência gerencial de':'RBT12 usada em'} ${esc(month(row.sourceMonth))}${startup?' · proporcionalizada':''}</th><td>${amount(row)}</td></tr></tfoot></table></div></details>`;
  }).join('');
  const explanation=management?`<p class="sim-difal-warning" role="status" data-rbt12-managerial>${esc(management.notice)} Uma receita ausente não é tratada como zero.</p>`:
    '<p class="sim-help">A janela e a proporcionalização seguem o início de atividade e a regra vigente para a competência, conforme a Resolução CGSN 140/2018, art. 22. A receita de um mês e a RBT12 usada para a alíquota são valores diferentes. As competências são as dos relatórios de origem; o ano do cenário não desloca esse histórico.</p>';
  return `<details class="sim-extrato-details sim-rbt12-schedule" open><summary><span>RBT12 usada em cada competência<small>${schedule.complete?'Janelas completas':'Histórico incompleto'}</small></span></summary><div class="sim-extrato-content">${explanation}${opening}
    <div class="projection-table-wrap" role="region" aria-label="RBT12 por competência dos relatórios" tabindex="0"><table><thead><tr><th scope="col">Mês</th><th scope="col">RBT12 para a alíquota</th><th scope="col">Janela de receitas</th><th scope="col">Cálculo</th></tr></thead><tbody>${summary}</tbody></table></div>
    ${schedule.complete||management?'':'<p class="sim-difal-warning" role="status">Confira as receitas faltantes nos meses de atividade e a data de abertura. Uma receita ausente não é tratada como zero. O valor acumulado do quadro 2.1 não substitui o histórico; a receita do próprio PA só é usada quando a regra do primeiro mês exige.</p>'}${compositions}</div></details>`;
}

export function renderAnticipationSource({reports,row,open=false,adjusted=false}) {
  if(!Array.isArray(reports)||!reports.some(item=>item.anticipation))return '';
  const available=reports.every(item=>item.anticipation),current=row?.anticipation;
  const total=available?reports.reduce((sum,item)=>sum+item.anticipation.amountCents,0):null;
  const pending=reports.reduce((sum,item)=>sum+(item.anticipation?.pendingLines||0),0);
  const cpfOnly=available&&reports.every(item=>item.anticipation.version==='ICMS_ANTICIPATION_V2');
  const cpfOrCnpj=available&&reports.every(item=>['ICMS_ANTICIPATION_V3','ICMS_ANTICIPATION_V4'].includes(item.anticipation.version));
  const cnpjOnly=available&&reports.every(item=>item.anticipation.version==='ICMS_ANTICIPATION_V5');
  const policy=cnpjOnly?'com CNPJ válido; CPF excluído':cpfOrCnpj?'com CPF ou CNPJ válido':cpfOnly?'com CPF':'conforme a regra histórica salva';
  const excludesServices=available&&reports.every(item=>['ICMS_ANTICIPATION_V4','ICMS_ANTICIPATION_V5'].includes(item.anticipation.version));
  const includesServices=available&&reports.every(item=>['ICMS_ANTICIPATION_V1','ICMS_ANTICIPATION_V2','ICMS_ANTICIPATION_V3'].includes(item.anticipation.version));
  const naturePolicy=excludesServices?'Somente operações COMPRAS integram a base. Serviços de prefixo 8000, inclusive com sufixos, ficam fora da antecipação e permanecem nos custos de compras.':includesServices?'A regra histórica inclui naturezas classificadas como compras ou serviços 8000.':'A base segue a versão de cada competência. A versão atual exclui serviços de prefixo 8000 da antecipação e preserva seus custos de compras.';
  return `<section class="sim-difal-card${pending?' is-pending':''}" aria-labelledby="sim-anticipation-title"><header class="sim-difal-header"><div><span class="eyebrow">RELATÓRIO DE COMPRAS / ENTRADAS</span><h3 id="sim-anticipation-title">DIFAL de entrada — Antecipação de ICMS</h3></div><span class="sim-state-badge${pending?' is-adjusted':''}">${pending?'UFs pendentes':'Estimativa gerencial · 7,32%'}</span></header><div class="sim-difal-metrics"><article class="sim-difal-current"><span>${row?esc(month(row.sourceMonth)):'Mês sem dados importados'}</span><strong data-anticipation-monthly>${current?.pendingLines&&!current.eligibleLines?'Pendente':money(current?.amountCents)}</strong><small>Estimativa da base do mês · antes das opções do cenário</small></article><article><span>Compras interestaduais elegíveis</span><strong>${money(current?.baseCents)}</strong><small>${current?`${esc(current.eligibleLines)} linhas · emitente ${esc(current.issuerUf||'sem UF')}`:'Sem base disponível nesta competência'}</small></article><article><span>Estimativa do período importado</span><strong data-anticipation-total>${money(total)}</strong><small>O valor aplicado é conferido na DRE de cada mês</small></article></div><p class="sim-difal-explanation">7,32% sobre compras interestaduais ${policy}. ${naturePolicy} Na DRE atual, a antecipação incide apenas no Simples puro e híbrido, quando selecionada e com ICMS dentro do DAS. A RBT12 isolada não bloqueia a entrada. Versões históricas preservam suas regras.</p>${pending?`<p class="sim-difal-warning" data-anticipation-pending role="status">Estimativa parcial: ${esc(pending)} linhas aguardam UF. Confira e reimporte as compras.</p>`:''}<details data-anticipation-disclosure ${open?'open':''}><summary>Conferir antecipação de todos os meses<span aria-hidden="true">+</span></summary><div class="projection-table-wrap" role="region" aria-label="Antecipação de ICMS das competências" tabindex="0"><table><thead><tr><th scope="col">Competência</th><th scope="col">Base elegível</th><th scope="col">Estimativa de origem</th></tr></thead><tbody>${reports.map(item=>`<tr${item===row?' class="is-current"':''}><th scope="row">${esc(month(item.sourceMonth))}</th><td>${money(item.anticipation?.baseCents)}</td><td>${money(item.anticipation?.amountCents)}${item.anticipation?.pendingLines?' · parcial':''}</td></tr>`).join('')}</tbody></table></div></details>${adjusted?'<p class="sim-difal-explanation" data-anticipation-adjusted>A antecipação usa as linhas importadas. Para alterar sua base, corrija e reimporte as compras.</p>':''}</section>`;
}
