import {unifiedDreRows,dreDifalNotes,dreReportCoverage,dreRegimeStatuses,dreReportMemory} from './simulator-dre.js';
import {readDreValue,buildDreSummary,buildDreExecutiveSummary,buildDreEvolution} from './simulator-dre-summary.js';
import {requiresSimplesReference} from './regime-selection.js';
import {renderCommercialComposition} from './simulator-commercial-view.js';
import {DRE_REGIME_OPTIONS,resolveDreVisibleRegimeIds,filterDreVisibleRegimes} from './simulator-dre-visibility.js';
import {dreManagerialRbt12,rbt12Method} from './simulator-dre-rbt12.js';
import {irpjIncludedInDas,irpjRowLabel} from './simulator-irpj-display.js';
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const moneyFormatter=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const percentFormatter=new Intl.NumberFormat('pt-BR',{maximumFractionDigits:2});
const money=value=>value==null||!Number.isFinite(value)?'—':moneyFormatter.format(value).replace(/\u00a0/g,' ');
const percent=value=>value==null||!Number.isFinite(value)?'—':percentFormatter.format(value*100)+'%';
const TOTALS=new Set(['revenue','netRevenue','grossProfit','preTax','totalTaxes','taxesDeduction','netProfit','revenueAfterReturns','revenueUsed']);
const annualColumn=regime=>({id:regime.id,label:regime.name,mode:'annual'});
const regimeScope=presentation=>presentation.regimes.length===4?'todos os regimes':presentation.regimes.length===1?'regime selecionado':'regimes selecionados';
const simplesApplies=(presentation,calendar)=>Array.isArray(presentation?.regimes)&&presentation.regimes.every(regime=>DRE_REGIME_OPTIONS.some(option=>option.id===regime.id))?presentation.regimes.some(regime=>['pure','hybrid'].includes(regime.id)):requiresSimplesReference(presentation?.regimeSelection??calendar?.regimeSelection);
const fixedPeriod=(presentation,calendar=null)=>presentation?.analysisPeriod?.version==='JAN_SEP_V1'||calendar?.analysisPeriod?.version==='JAN_SEP_V1';
const totalLabel=(presentation,calendar=null)=>fixedPeriod(presentation,calendar)?'Consolidado Jan–Set':'Total anual';
const actualCalendar=calendar=>['DRE_CALENDAR_V3','DRE_CALENDAR_V4'].includes(calendar?.version);
const reportIcon=kind=>`<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${kind==='download'?'<path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4"/>':'<path d="M7 8V3h10v5M7 17H4V8h16v9h-3M7 14h10v7H7z"/><path d="M16 11h1"/>'}</svg>`;
const irpjReason=(row,column)=>column.mode==='month'?row.monthlyReasonByRegime?.[column.id]?.[column.month]??row.calendarReasonByRegime?.[column.id]:
  (column.mode==='annual'?row.reasonByRegime:row.calendarReasonByRegime)?.[column.id];
function cell(row,column,{presentation,showPercent,highlightId}){
  const value=readDreValue(row,column),reason=column.mode==='month'?row.monthlyReasonByRegime?.[column.id]?.[column.month]??row.calendarReasonByRegime?.[column.id]:(column.mode==='annual'?row.reasonByRegime:row.calendarReasonByRegime)?.[column.id];
  const ratio=column.mode==='month'?row.monthlyPercentValues?.[column.id]?.[column.month]:column.mode==='calendarAnnual'?row.calendarAnnualPercentValues?.[column.id]:row.percentValues?.[column.id];
  const inDas=presentation?.statement?.layout!=='FINAL_TWO_PAGES_V1'&&irpjIncludedInDas(presentation,row,column);
  const amount=inDas?'<span class="dre-irpj-in-das" title="IRPJ incluído no DAS; sem parcela externa neste regime." aria-label="IRPJ incluído no DAS; sem parcela externa neste regime.">No DAS</span>':
    `<span class="dre-amount${value<0?' dre-negative':''}"${value===null&&reason?` title="${esc(reason)}" aria-label="${esc(reason)}"`:''}>${row.unit==='percent'?percent(value):money(value)}</span>`;
  return `<td class="${column.mode==='calendarAnnual'?'sim-year-total ':''}${column.id===highlightId&&column.mode==='annual'?'dre-active-column ':''}${row.key==='netProfit'?(value===null?'dre-unavailable-cell':value<0?'dre-loss-cell':''):''}">${amount}${!inDas&&showPercent&&row.unit!=='percent'?`<small class="dre-percent" aria-label="Percentual da receita utilizada">${percent(ratio)}</small>`:''}</td>`;
}
function tableRow(row,columns,options){
  const total=TOTALS.has(row.key),kind=row.kind||'line';
  const irpjComponent=['irpjBasic','irpjAdditional'].includes(row.key);
  const provisioned=options.presentation?.irpjReconciliation?.version==='IRPJ_RECONCILIATION_V2';
  const taxRow=options.rowContext==='taxes';
  const note=options.presentation?.statement?.layout==='FINAL_TWO_PAGES_V1'?'':row.key==='irpj'?`<small class="dre-irpj-total-note">${taxRow?'Normal e adicional incluídos; confira a memória abaixo.':provisioned?'No mês: provisão acumulada menos provisão anterior. Normal e adicional já incluídos.':'Normal e adicional já incluídos neste valor.'}</small>`:
    row.key==='taxesDeduction'&&row.informative?'<small class="dre-composition-label">Conferência · já deduzido nos grupos acima</small>':row.kind==='detail'&&!irpjComponent?'<small class="dre-composition-label">Composição</small>':'';
  const label=taxRow||options.presentation?.statement?.version==='DRE_STATEMENT_V1'&&options.rowContext==='dre'&&row.key==='irpj'?row.label:irpjRowLabel(row,options.presentation,columns.some(column=>column.mode==='month'));
  const denominator=taxRow&&row.unit==='percent'?row.key==='taxBurden'?'Total de impostos sobre a receita total utilizada':'Resultado sobre a receita total utilizada':null;
  return `${row.breakBefore?`<tr class="dre-indicator-spacer" aria-hidden="true"><td colspan="${columns.length+1}"></td></tr>`:''}<tr class="dre-row dre-${esc(kind)}${total?' total':''}${row.informative?' dre-informative':''}${irpjComponent?' dre-irpj-component':''}${['irpjTotalAssessed','irpjCurrentMovement'].includes(row.key)?' dre-irpj-assessed-total':''}" data-dre-row="${esc(row.key)}"${taxRow?' data-tax-row="'+esc(row.key)+'"':''}><th scope="row"${denominator?` aria-label="${esc(denominator)}"`:''}><span>${esc(label)}</span>${note}</th>${columns.map(column=>cell(row,column,options)).join('')}</tr>`;
}
function table({presentation,columns,showPercent,label='DRE comparativa com rolagem horizontal',className='',highlightId=null,rows=null,indicatorLabel='Indicador',indicatorNote='',rowContext='dre',disclosure=null}){
  const reconciliationKeys=new Set([...(presentation.revenueReconciliation?.rows||[]),...(presentation.icmsReconciliation?.rows||[]),...(presentation.irpjReconciliation?.rows||[])].map(row=>row.key));
  const displayed=rows||(presentation.taxStatement&&presentation.statement?.sections?
    presentation.statement.sections.flatMap(section=>section.rows||[]):unifiedDreRows(presentation).filter(row=>!reconciliationKeys.has(row.key)));
  const sections=new Map(!rows&&presentation.statement?.layout!=='FINAL_TWO_PAGES_V1'?(presentation.statement?.sections||[]).filter(section=>section.rows?.length).map(section=>[section.rows[0].key,section]):[]);
  const keys=new Set(displayed.map(row=>row.key)),expanded=new Set(disclosure?.expandedGroups||[]);
  const groups=new Map((disclosure?.groups||[]).filter(([key,children])=>keys.has(key)&&children.length).map(([key,children])=>[key,children.filter(child=>keys.has(child))]));
  const childGroups=new Map([...groups].flatMap(([key,children])=>children.map(child=>[child,key])));
  return `<div class="sim-table-wrap dre-table-wrap ${className}" tabindex="0" role="region" aria-label="${esc(label)}"><table><thead><tr><th scope="col">${esc(indicatorLabel)}${indicatorNote?`<small>${esc(indicatorNote)}</small>`:''}</th>${columns.map(column=>`<th scope="col"${column.id===highlightId&&column.mode==='annual'?' class="dre-active-column"':''}>${esc(column.label)}${column.year?`<small>${esc(column.year)}</small>`:''}</th>`).join('')}</tr></thead><tbody>${displayed.map(row=>{
    const section=sections.get(row.key);
    let rendered=tableRow(row,columns,{presentation,showPercent,highlightId,rowContext});
    const children=groups.get(row.key),parent=childGroups.get(row.key);
    if(children?.length){
      const open=expanded.has(row.key),ids=children.map(child=>`dre-child-${row.key}-${child}`);
      const button=`<button type="button" class="dre-summary-toggle" data-dre-group-toggle="${esc(row.key)}" aria-expanded="${open}" aria-controls="${ids.join(' ')}"><span aria-hidden="true" class="dre-summary-chevron">▸</span><span>${esc(row.label)}</span><span class="dre-summary-toggle-hint">${open?'Recolher':'Detalhar'}</span></button>`;
      rendered=rendered.replace(`<span>${esc(row.label)}</span>`,button);
    }
    if(parent)rendered=rendered.replace('<tr class="dre-row',`<tr id="dre-child-${esc(parent)}-${esc(row.key)}" data-dre-group-child="${esc(parent)}"${expanded.has(parent)?'':' hidden'} class="dre-summary-child dre-row`);
    return `${section?`<tr class="dre-section-row" data-dre-section="${esc(section.key)}"><th colspan="${columns.length+1}">${esc(section.label)}</th></tr>`:''}${rendered}`;
  }).join('')}</tbody></table></div>`;
}
function mobileRevenueReconciliation({rows,column,label,showPercent,total='Total anual'}){
  if(!column)return '';
  const monthly=column.mode==='month';
  return `<div class="dre-revenue-mobile" data-revenue-mobile><p class="revenue-reconciliation-mobile-title">${esc(label)}</p><dl>${rows.map(row=>{
    const value=readDreValue(row,column),annual=monthly?readDreValue(row,{id:column.id,mode:'calendarAnnual'}):null;
    const ratio=monthly?row.monthlyPercentValues?.[column.id]?.[column.month]:row.percentValues?.[column.id];
    return `<div data-revenue-mobile-row="${esc(row.key)}"${TOTALS.has(row.key)?' class="revenue-reconciliation-total"':''}><dt>${esc(row.label)}</dt><dd><strong data-revenue-mobile-value>${money(value)}</strong>${showPercent?`<small>${percent(ratio)} da receita utilizada</small>`:''}${monthly?`<small data-revenue-mobile-annual>${esc(total)}: ${money(annual)}</small>`:''}</dd></div>`;
  }).join('')}</dl><p class="revenue-reconciliation-mobile-help">Acompanhe o regime e o período selecionados acima.</p></div>`;
}
function revenueReconciliation({presentation,columns,showPercent,summaryColumn=null,summaryLabel=''}){
  const reconciliation=presentation.revenueReconciliation;
  if(!reconciliation?.rows?.length)return '';
  const reasons=new Set();
  for(const row of reconciliation.rows)for(const column of columns){
    if(readDreValue(row,column)!==null)continue;
    const reason=column.mode==='month'?row.monthlyReasonByRegime?.[column.id]?.[column.month]:(column.mode==='annual'?row.reasonByRegime:row.calendarReasonByRegime)?.[column.id];
    if(reason)reasons.add(reason);
  }
  return `<section class="dre-revenue-reconciliation${summaryColumn?' has-mobile-summary':''}" data-revenue-reconciliation="dre" aria-label="${esc(reconciliation.label)}"><header><span class="eyebrow">CONFERÊNCIA DA RECEITA</span><h3>${esc(reconciliation.label)}</h3><p>Da receita bruta da fonte ao valor utilizado nesta DRE.</p></header>${mobileRevenueReconciliation({rows:reconciliation.rows,column:summaryColumn,label:summaryLabel,showPercent,total:totalLabel(presentation)})}${table({presentation,columns,showPercent,rows:reconciliation.rows,label:'Fechamento da receita por cenário e período',className:'dre-revenue-table'})}${reasons.size?`<p class="revenue-reconciliation-unavailable" data-revenue-unavailable>${[...reasons].map(esc).join(' ')}</p>`:''}<p class="revenue-reconciliation-note">${esc(reconciliation.note)}</p></section>`;
}
function icmsReconciliation({presentation,columns,showPercent,summaryColumn=null,summaryLabel=''}){
  const reconciliation=presentation.icmsReconciliation;
  if(!reconciliation?.rows?.length)return '';
  const reasonsFor=(selectedColumns,identifyRegime=false)=>{
    const reasons=new Set();
    for(const row of reconciliation.rows)for(const column of selectedColumns){
      if(readDreValue(row,column)!==null)continue;
      const reason=column.mode==='month'?row.monthlyReasonByRegime?.[column.id]?.[column.month]:(column.mode==='annual'?row.reasonByRegime:row.calendarReasonByRegime)?.[column.id];
      const regime=presentation.regimes.find(item=>item.id===column.id)?.name||column.label||column.id;
      if(reason)reasons.add(identifyRegime?`${regime}: ${reason}`:reason);
    }
    return [...reasons];
  };
  const reasons=reasonsFor(columns,true),mobileReasons=summaryColumn?reasonsFor([summaryColumn]):[];
  const monthly=summaryColumn?.mode==='month';
  const mobile=summaryColumn?`<div class="dre-icms-mobile" data-icms-mobile><p class="dre-icms-mobile-title">${esc(summaryLabel)}</p><dl>${reconciliation.rows.map(row=>{
    const value=readDreValue(row,summaryColumn),annual=monthly?readDreValue(row,{id:summaryColumn.id,mode:'calendarAnnual'}):null;
    const ratio=monthly?row.monthlyPercentValues?.[summaryColumn.id]?.[summaryColumn.month]:row.percentValues?.[summaryColumn.id];
    return `<div data-icms-mobile-row="${esc(row.key)}"><dt>${esc(row.label)}</dt><dd><strong data-icms-mobile-value>${money(value)}</strong>${showPercent?`<small>${percent(ratio)} da receita utilizada</small>`:''}${monthly?`<small data-icms-mobile-annual>${totalLabel(presentation)}: ${money(annual)}</small>`:''}</dd></div>`;
  }).join('')}</dl>${mobileReasons.length?`<p class="dre-icms-unavailable" data-icms-unavailable="mobile">${mobileReasons.map(esc).join(' ')}</p>`:''}</div>`:'';
  return `<section class="dre-icms-reconciliation${summaryColumn?' has-mobile-summary':''}" data-icms-reconciliation="dre" aria-label="${esc(reconciliation.label)}"><header><span class="eyebrow">CONFERÊNCIA DO ICMS · INFORMATIVO</span><h3>${esc(reconciliation.label)}</h3><p>Débito, créditos e saldo do mesmo regime e período da DRE.</p></header>${mobile}${table({presentation,columns,showPercent,rows:reconciliation.rows,label:'Apuração do crédito de ICMS por cenário e período',className:'dre-icms-table'})}${reasons.length?`<p class="dre-icms-unavailable dre-icms-table-unavailable" data-icms-unavailable="table">${reasons.map(esc).join(' ')}</p>`:''}<p class="dre-icms-note">${esc(reconciliation.note)}</p></section>`;
}
function irpjReconciliation({presentation,columns,showPercent}){
  const reconciliation=presentation.irpjReconciliation;
  if(!['IRPJ_RECONCILIATION_V1','IRPJ_RECONCILIATION_V2'].includes(reconciliation?.version)||!reconciliation.rows?.length)return '';
  const provisioned=reconciliation.version==='IRPJ_RECONCILIATION_V2';
  const cumulative=reconciliation.cumulativeJanSep&&columns.some(column=>['presumed','actual'].includes(column.id));
  const title=cumulative?' · ACUMULADO JAN–SET':provisioned&&!reconciliation.cumulativeJanSep?' · TRIMESTRAL':'';
  const actualNote=cumulative&&columns.some(column=>column.id==='actual')?
    ' No Lucro Real, a base é a soma dos resultados antes dos tributos, incluindo prejuízos. Se o acumulado for zero ou negativo, IRPJ e CSLL acumulados ficam zerados.':'';
  const method=cumulative?`<p class="dre-irpj-method">${esc(reconciliation.note+actualNote)}</p>`:'';
  const reasons=new Set();
  for(const row of reconciliation.rows)for(const column of columns){
    if(readDreValue(row,column)!==null||irpjIncludedInDas(presentation,row,column))continue;
    const reason=irpjReason(row,column);
    if(reason){
      const regime=presentation.regimes.find(item=>item.id===column.id)?.name||column.label||column.id;
      reasons.add(`${regime}: ${reason}`);
    }
  }
  const includesDas=columns.some(column=>irpjIncludedInDas(presentation,{key:'irpj'},column));
  const presumptionNote=columns.some(column=>column.id==='presumed')?reconciliation.presumptionNote:null;
  const monthly=columns.some(column=>column.mode==='month');
  const states=new Set();
  let annualAdjustment=false;
  if(provisioned)for(const column of columns){
    const frames=reconciliation.frames?.[column.id],state=column.mode==='month'?frames?.months?.[column.month]:frames?.period;
    if(!state?.available)continue;
    const regime=presentation.regimes.find(item=>item.id===column.id)?.name||column.id;
    if(state.status==='PROVISIONAL')states.add(cumulative?state.reason||'Provisão parcial. Confira as competências incluídas.':`${regime}: provisão parcial; fechamento indisponível. ${state.reason}`);
    if(state.scope==='ANNUAL_ADJUSTMENT')annualAdjustment=true;
  }
  return `<section class="dre-irpj-reconciliation" data-irpj-reconciliation="dre" data-irpj-version="${esc(reconciliation.version)}" data-irpj-period="${monthly?'monthly':'annual'}" aria-label="${esc(reconciliation.label)}"><header><span class="eyebrow">CONFERÊNCIA DO IRPJ${title}</span><h3>${esc(reconciliation.label)}</h3></header>${method}${presumptionNote?`<p class="dre-irpj-method">${esc(presumptionNote)}</p>`:''}${annualAdjustment?'<p class="dre-irpj-method" data-irpj-annual-adjustment>Ajuste anual de presunção: as bases abrangem os trimestres recalculados; a provisão anterior reúne o valor já reconhecido até novembro.</p>':''}${table({presentation,columns,showPercent:false,rows:reconciliation.rows,label:'Base, limite e cálculo do IRPJ por regime e período',className:'dre-irpj-table',indicatorLabel:'Conferência do IRPJ'})}${includesDas?'<p class="dre-irpj-das-note">No DAS: o IRPJ já integra o Simples. Não há outra parcela a somar nesta DRE.</p>':''}${states.size?`<p class="dre-irpj-unavailable" data-irpj-provisional>${[...states].map(esc).join(' ')}</p>`:''}${reasons.size?`<p class="dre-irpj-unavailable" data-irpj-unavailable>${[...reasons].map(esc).join(' ')}</p>`:''}<p class="dre-irpj-note">${provisioned?'Normal + adicional = IRPJ acumulado. Acumulado − provisão anterior = movimento reconhecido na DRE. Movimento negativo é reversão de provisão; não é restituição automática.':'A base dentro do limite e a base excedente explicam a base do IRPJ. Somente o excedente recebe o adicional. Normal + adicional = IRPJ total apurado.'}</p></section>`;
}
function finalReconciliations(options){return options.presentation.taxStatement?revenueReconciliation(options):irpjReconciliation(options)+revenueReconciliation(options)+icmsReconciliation(options);}

function sharedCredits(presentation){
  return presentation.report?.modelVersion?.includes('shared-used-credits');
}
function consumptionBaseDetails(presentation,columns,showPercent){
  const row=presentation.taxStatement?.consumptionBase;
  if(!row||!columns.some(column=>column.id!=='pure'))return '';
  const details=presentation.taxStatement.consumptionDetails||[];
  const notes=[...row.notes];
  if(details.length)notes.push(sharedCredits(presentation)?
    'Por grupo de fornecedor, o crédito de cada tributo é (compras elegíveis − ICMS das compras) ÷ (1 + alíquotas de CBS e IBS do grupo) × alíquota do tributo. Os regimes que apuram CBS e IBS fora do DAS usam o mesmo crédito integral.':
    'O imposto do período é o débito menos o crédito utilizado. A simulação limita o crédito ao débito de cada tributo na competência.');
  if(columns.some(column=>column.id==='hybrid')&&presentation.taxStatement.hybridBasisNote)notes.push(presentation.taxStatement.hybridBasisNote);
  if(columns.some(column=>column.id==='presumed')&&presentation.taxStatement.presumedRevenueNote)notes.push(presentation.taxStatement.presumedRevenueNote);
  return `<section><h3>Base de cálculo de CBS/IBS</h3><p>${esc(notes.join(' '))}</p>${table({presentation,columns,showPercent,rows:[row,...details],label:'Base gerencial de CBS/IBS por regime'})}</section>`;
}
function actualExpensesWarning(presentation,columns,print=false){
  const warning=presentation.report?.warnings?.find(item=>item.code==='actual-expenses-zero');
  if(!warning||!columns.some(column=>column.id==='actual'))return '';
  return print?`<strong data-actual-expenses-warning>${esc(warning.detail)}</strong>`:
    `<p class="sim-difal-warning" data-actual-expenses-warning role="status">${esc(warning.detail)}</p>`;
}
function incomeTaxNote(presentation,columns){
  return columns.some(column=>['actual','presumed'].includes(column.id))?esc(presentation.taxStatement?.incomeTaxNote):'';
}
function managerialReference(presentation,sourceMonth=null,print=false){
  const reference=dreManagerialRbt12(presentation,sourceMonth);
  if(!reference)return '';
  const period=value=>esc(sourcePeriod(value));
  const amount=row=>row.firstBand?'1ª faixa do anexo':Number.isSafeInteger(row.rbt12Cents)?money(row.rbt12Cents/100):'Pendente';
  if(print){
    const detail=reference.rows.filter(row=>row.status!=='CONFIRMED').map(row=>
      `${period(row.sourceMonth)} · ${amount(row)}${row.status==='PARTIAL'?` (${esc(row.window.length)}/${esc(row.months)} meses)`:row.status==='CURRENT_MONTH'?' (próprio mês)':''}`);
    return `<span data-rbt12-managerial><strong>${esc(reference.notice)}</strong> ${detail.join(' · ')}</span>`;
  }
  const rows=reference.rows.map(row=>`<tr><th scope="row">${period(row.sourceMonth)}</th><td>${amount(row)}</td><td>${esc(rbt12Method(row))}</td><td>${row.missingMonths?.length?row.missingMonths.map(period).join(', '):'—'}</td></tr>`);
  return `<p class="sim-difal-warning" data-rbt12-managerial role="status">${esc(reference.notice)}</p>
    <details class="dre-rbt12-details"><summary>Conferir a RBT12 de cada competência · ${esc(reference.origin)}</summary>
    <div class="projection-table-wrap" role="region" aria-label="Referência gerencial do Simples Nacional" tabindex="0"><table><thead><tr><th scope="col">Mês</th><th scope="col">Base do Simples</th><th scope="col">Critério</th><th scope="col">Receitas ausentes</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></details>`;
}
/** A separate sibling statement; amounts and signs come directly from captured presentation rows. */
function taxStatement({presentation,columns,showPercent=false,sourceMonth=null,screen=false,year=null,controls=''}){
  const statement=presentation.taxStatement;
  if(statement?.version!=='DRE_TAX_STATEMENT_V1'||!statement.rows?.length)return actualExpensesWarning(presentation,columns);
  const monthly=columns.some(column=>column.mode==='month'),count=new Set(columns.map(column=>column.id)).size;
  const period=monthly?'Valores por competência':fixedPeriod(presentation)?'Consolidado Jan–Set':'Consolidado do período';
  const partialWarning=presentation.report?.warnings?.find(item=>item.code==='analysis-partial-sectors');
  const legend=sharedCredits(presentation)?
    '<strong>D = débito · C = crédito das compras.</strong> Em CBS/IBS, D − C negativo indica saldo credor. O total gerencial considera os sinais de cada linha.':
    '<strong>D = débito · C = crédito utilizado.</strong> Valores positivos indicam impostos devidos e negativos indicam estornos.';
  return `<section${screen?' id="tax-demonstrativo"':''} class="${screen?'card ':''}sim-dre dre-complete dre-tax-statement${screen?' dre-visual dre-fixed-complete':''}" data-tax-statement="${esc(statement.version)}" data-tax-period="${monthly?'monthly':'annual'}"${screen?` data-dre-visible-count="${count}" style="--dre-visible-count:${Math.max(1,count)};--dre-table-min-width:${260+count*165}px"`:''} aria-label="Impostos do período"><header class="dre-tax-heading"><div><span class="eyebrow">APURAÇÃO DOS TRIBUTOS</span><h2>${esc(statement.label||'Impostos')}</h2><p>${esc(period)}${year?' · cenário '+esc(year):''} · mesmos regimes da DRE</p></div></header>${controls}${statementRate(presentation,sourceMonth)}${partialWarning?`<p class="sim-difal-warning" data-partial-dre-warning role="status"><strong>${esc(partialWarning.title)}:</strong> ${esc(partialWarning.detail)}</p>`:''}${actualExpensesWarning(presentation,columns)}${fixedPeriod(presentation)?managerialReference(presentation,sourceMonth):''}<p class="dre-tax-legend">${legend} Percentuais sobre a receita total utilizada no mesmo regime e período. — indica indisponível. ${incomeTaxNote(presentation,columns)}</p>${table({presentation,columns,showPercent,rows:statement.rows,rowContext:'taxes',indicatorLabel:'Impostos',label:'Impostos por regime e período',className:'dre-tax-table'})}${`<details class="dre-tax-details"><summary>Conferir cálculo dos impostos e créditos</summary>${consumptionBaseDetails(presentation,columns,showPercent)}${irpjReconciliation({presentation,columns,showPercent})}${icmsReconciliation({presentation,columns,showPercent})}${appliedCredits(presentation,columns)}${screen?simplesDiagnostic(presentation,sourceMonth):''}</details>`}</section>`;
}
const percentControl=showPercent=>`<label class="dre-percent-control"><input id="dre-show-percent" type="checkbox" ${showPercent?'checked':''}>Mostrar % da receita</label>`;
function reportOptions(reportPeriod='complete',fixed=false){
  if(fixed)return `<div class="dre-export-options"><div class="dre-export-actions"><button type="button" id="download-dre-pdf" class="dre-export-primary" aria-describedby="dre-pdf-status">${reportIcon('download')}<span data-dre-pdf-label>Baixar PDF · 2 páginas</span></button><button type="button" id="export-dre-csv">${reportIcon('download')}Baixar DRE CSV</button><button type="button" id="print-dre">${reportIcon('print')}Imprimir</button></div><p id="dre-pdf-status" class="dre-pdf-status" role="status" aria-live="polite">Página 1: impostos e indicadores. Página 2: DRE consolidada.</p></div>`;
  return `<div class="dre-export-options"><label class="dre-report-control" for="dre-report-period">${fixed?'Relatório':'Conteúdo do relatório'}<select id="dre-report-period">${[['complete',fixed?'Completo · Jan–Set + mensal':'Completo · anual + mensal'],['annual',fixed?'Consolidado Jan–Set':'Somente anual'],['monthly','Somente mensal']].map(([value,label])=>`<option value="${value}"${value===reportPeriod?' selected':''}>${label}</option>`).join('')}</select>${fixed?'':'<small>PDF e CSV incluem a DRE completa dos regimes escolhidos.</small>'}</label><div class="dre-export-actions"><button type="button" id="download-dre-pdf" class="dre-export-primary" aria-describedby="dre-pdf-status">${reportIcon('download')}<span data-dre-pdf-label>Baixar PDF completo</span></button><button type="button" id="export-dre-csv">${reportIcon('download')}Baixar DRE CSV</button><button type="button" id="print-dre">${reportIcon('print')}Imprimir</button></div><p id="dre-pdf-status" class="dre-pdf-status" role="status" aria-live="polite" aria-atomic="true">PDF único com gráficos, comparativos e memória de cálculo da versão salva.</p></div>`;
}
function toolbar(showPercent,reportPeriod='complete',fixed=false){
  return `<div class="dre-toolbar">${percentControl(showPercent)}${reportOptions(reportPeriod,fixed)}</div>`;
}
function methodology({calendar,year,presentation}){
  const period=calendar?.reportPeriod;
  const rolling=calendar?.method==='REPORT_MONTHS_ROLLING_RBT12'&&calendar?.rbt12Schedule;
  const missing=(presentation?.rbt12Source??calendar?.rbt12Source)==='NOT_PROVIDED';
  return `<p class="dre-method-note">${fixedPeriod(presentation,calendar)?'Janela de janeiro a setembro: consolidado somente das '+(presentation?.months?.length??calendar?.months?.length??0)+' competências com dados, sem completar ou projetar meses ausentes. Os valores de origem são aplicados ao mesmo mês do cenário '+esc(year)+'.':actualCalendar(calendar)?'Valores de cada competência dos relatórios, associados ao mesmo mês do cenário '+esc(year)+'. Meses fora do período importado ficam sem dados. Total anual = soma das competências.':'Projeção de janeiro a dezembro de '+esc(year)+', sem lançamentos históricos.'} ${period?'Base dos relatórios: '+esc(period.startMonth)+' a '+esc(period.endMonth)+'. ':''}${!simplesApplies(presentation,calendar)?'':dreManagerialRbt12(presentation)?'O Simples usa as referências gerenciais indicadas por competência.':missing?'A RBT12 não foi informada. Os cenários do Simples permanecem sem cálculo.':rolling?'A referência de cada competência segue sua janela legal de receitas. O início de atividade confirmado aplica proporcionalização ou primeira faixa, conforme a regra da competência.':'A RBT12 permanece fixa no cenário.'} ${esc(calendar?.rounding||'Valores completos preservados; a soma dos meses exibidos pode diferir por centavos do total consolidado.')}</p>`;
}
function legend(){return '<p class="dre-legend">As linhas de composição detalham os valores já incluídos na DRE. Subtotais, créditos informativos e indicadores não devem ser somados novamente ao resultado. — indica informação indisponível ou não aplicável.</p>';}
function footnotes(presentation){
  const notes=[...new Set(unifiedDreRows(presentation).flatMap(row=>row.notes||[]))].filter(note=>note!=='Subtotal de conferência das linhas já incluídas no resultado; não somar novamente.');
  return notes.length?`<div class="dre-footnotes">${notes.map(note=>`<p>${esc(note)}</p>`).join('')}</div>`:'';
}
function difalNotes(presentation,sourceMonth=null){
  const notes=dreDifalNotes(presentation,{sourceMonth});
  return notes.length?`<div class="dre-difal-notes"><h3>DIFAL nos cenários</h3>${notes.map(note=>`<p>${esc(note)}</p>`).join('')}</div>`:'';
}
function referenceLine(calendar,sourceMonth=null,presentation=null){
  if(!simplesApplies(presentation,calendar))return '';
  if(dreManagerialRbt12(presentation,sourceMonth))return managerialReference(presentation,sourceMonth,true);
  if((presentation?.rbt12Source??calendar?.rbt12Source)==='NOT_PROVIDED')return '<p data-rbt12-source="NOT_PROVIDED">RBT12 não informada · os cenários do Simples não foram calculados.</p>';
  const schedule=calendar?.method==='REPORT_MONTHS_ROLLING_RBT12'?calendar.rbt12Schedule:null;
  if(schedule){
    const rows=sourceMonth?schedule.rows.filter(row=>row.sourceMonth===sourceMonth):schedule.rows;
    const describe=row=>{
      const firstBand=row.method==='STARTUP_FIRST_BAND';
      const value=row.status!=='CONFIRMED'?'Não disponível':firstBand?'1ª faixa do anexo':money(row.rbt12Cents/100);
      const method=firstBand?' · primeiros dois meses de atividade':row.method==='STARTUP_FIRST_MONTH'?
        ` · RBT12 proporcionalizada: receita do próprio PA × 12 (quadro ${esc(row.revenueSourceSection||'2.1')})`:
        row.method==='STARTUP_AVERAGE'?` · RBT12 proporcionalizada: soma ÷ ${esc(row.months)} × 12 (quadro 2.2)`:'';
      const window=sourceMonth&&!firstBand&&row.startMonth&&row.endMonth?' · receitas de '+esc(row.startMonth)+' a '+esc(row.endMonth):'';
      return `${esc(row.sourceMonth)}: ${value}${method}${window}`;
    };
    return `<p>RBT12 por competência · extrato PGDAS-D · PA ${esc(schedule.pa)}</p><p>${rows.map(describe).join(' · ')}</p>`;
  }
  const reference=calendar?.rbt12Reference;
  if(!reference)return '';
  const firstBand=reference.basis?.method==='STARTUP_FIRST_BAND';
  const origin=reference.source==='MANUAL'?'informada manualmente, sem validação por OCR':
    'PA '+esc(reference.pa)+(firstBand?' · primeira faixa por início de atividade':reference.basis?.section==='2.1'?
      ' · receita do próprio PA × 12, quadro 2.1':reference.basis?.method==='STARTUP_AVERAGE'?
      ' · RBT12 proporcionalizada, quadro 2.2':' · extrato, seção 2.2');
  return `<p>${firstBand?'Referência fixa do Simples':'RBT12 fixa'}: ${firstBand?'1ª faixa do anexo':money(reference.rbt12Cents/100)} · ${origin}</p>`;
}

const regimeAvailable=(regime,month=null)=>Number.isInteger(month)&&Array.isArray(regime.monthlyAvailability)?regime.monthlyAvailability[month]===true:regime.available;
function selectRegime(presentation,regimeId,month=null){return presentation.regimes.find(item=>item.id===regimeId)||presentation.regimes.find(item=>regimeAvailable(item,month))||presentation.regimes[0];}
function regimeControl(presentation,regime,annual=false,month=null){
  return `<label class="dre-regime-control" for="dre-regime">${fixedPeriod(presentation)?'Regime da DRE completa':annual?'Regime em destaque':'Regime tributário'}<select id="dre-regime">${presentation.regimes.map(item=>`<option value="${esc(item.id)}" ${item.id===regime.id?'selected':''}>${esc(item.name)}${regimeAvailable(item,month)?'':annual?fixedPeriod(presentation)?' · consolidado indisponível':' · total anual indisponível':' · indisponível nesta competência'}</option>`).join('')}</select></label>`;
}
function periodControl({monthly=false,calendar,year,months=[],selectedMonth=0}){
  const actual=actualCalendar(calendar),fixed=fixedPeriod(null,calendar),sourceMonth=calendar?.months?.[selectedMonth]?.sourceMonth;
  const description=monthly?(actual?(sourceMonth?`Valores de ${months[selectedMonth]?.label} / ${year}. Origem: ${months[selectedMonth]?.label} / ${sourceMonth.slice(0,4)}. Resumo e comparação usam esta competência.`:'Sem dados importados para esta competência. Escolha outro mês para consultar seus valores.'):'Projeção mensal da simulação salva. Resumo e comparação acompanham o mês selecionado.'):(fixed?`Consolidado de janeiro a setembro: soma exata das ${months.length||calendar?.months?.length||0} competências com dados.`:actual?'Total anual: soma das competências importadas.':'Total anual da simulação salva.');
  const periods=fixed?[['annual',`Jan–Set · ${months.length||calendar?.months?.length||0} ${(months.length||calendar?.months?.length)===1?'mês':'meses'}`,!monthly],['monthly','Mensal',monthly]]:[['monthly','Mensal',monthly],['annual','Anual',!monthly]];
  return `<div class="dre-period-panel${fixed?' is-fixed-period':''}${monthly?' is-monthly':''}"><div class="dre-period-field"><span id="dre-period-label"${fixed?' class="dre-sr-only"':''}>Visualizar DRE</span><div class="sim-period-toggle" role="group" aria-labelledby="dre-period-label">${periods.map(([value,label,pressed])=>`<button type="button" data-period="${value}" aria-pressed="${pressed}" aria-controls="dre-demonstrativo">${label}</button>`).join('')}</div></div>
    ${monthly?`<label class="dre-month-control" for="dre-month">Competência<select id="dre-month">${months.map((item,index)=>`<option value="${index}" ${index===selectedMonth?'selected':''}>${esc(item.label)} / ${esc(year)}${actual&&!calendar?.months?.[index]?.sourceMonth?' · sem dados':''}</option>`).join('')}</select></label>`:fixed?'':`<div class="dre-period-year"><span>Ano do cenário</span><strong>${esc(year)}</strong></div>`}
    <p id="dre-period-note" role="status"${fixed&&!monthly?' class="dre-sr-only"':''}>${esc(description)}</p></div>`;
}
function visualSummary(presentation,column,periodLabel,regime){
  const data=buildDreSummary(presentation,column),negative=data.result!==null&&data.result<0;
  const sourceRevenue=presentation.revenueReconciliation?.rows.find(row=>row.key==='revenueAfterReturns');
  const revenueDetail=readDreValue(sourceRevenue,column)!==null?'Vendas + serviços após devoluções e ajustes':'Valor preservado nesta DRE';
  const status=data.result===null?'Sem resultado disponível':negative?'Prejuízo estimado':data.result===0?'Resultado em equilíbrio':'Lucro estimado';
  const max=Math.max(1,...data.movements.map(row=>Math.abs(row.value||0)));
  const bars=data.reconciled?`<ol class="dre-flow-bars">${data.movements.map(row=>`<li class="dre-flow-${row.kind}${row.value<0?' is-negative':''}"><span class="dre-flow-label">${esc(row.label)}</span><span class="dre-flow-track" aria-hidden="true"><i style="width:${Math.abs(row.value)/max*50}%;left:${row.value<0?50-Math.abs(row.value)/max*50:50}%"></i></span><strong>${money(row.value)}</strong></li>`).join('')}</ol>`:`<p class="dre-visual-empty">${data.revenue===null&&data.result===null?'Sem dados suficientes para apresentar o gráfico deste período e regime.':'A composição está incompleta ou não concilia com o resultado salvo. Confira os valores na tabela.'}</p>`;
  return `<div class="dre-overview" aria-label="Resumo visual da DRE"><div class="dre-overview-heading"><span>LEITURA DO RESULTADO</span><p><strong>${esc(regime.name)}</strong> · ${esc(periodLabel)}</p></div>
    <div class="dre-summary-cards"><article><span>Receita utilizada</span><strong data-dre-summary="revenue">${money(data.revenue)}</strong><small>${revenueDetail}</small></article><article><span>Deduções líquidas</span><strong data-dre-summary="deductions">${money(data.deductions)}</strong><small>Custos, despesas e tributos após créditos</small></article><article class="dre-result-card${negative?' is-loss':''}${data.result===null?' is-unavailable':''}"><span>Resultado líquido</span><strong data-dre-summary="result">${money(data.result)}</strong><small>${status} · margem <b data-dre-summary="margin">${percent(data.margin)}</b></small></article></div>
    <figure class="dre-result-flow"><figcaption><strong>Da receita ao resultado</strong><span>Receita + movimentos da DRE = resultado líquido</span></figcaption>${bars}</figure></div>`;
}
function quickNavigation(){return `<nav class="dre-quick-nav" aria-label="Ir para uma linha da DRE">${[['services','Receitas'],['das','Tributos'],['cmvSimple','Compras'],['salaries','Despesas'],['netProfit','Resultado']].map(([key,label])=>`<button type="button" data-dre-jump="${key}">${label}</button>`).join('')}</nav>`;}
function monthlyEvolution(presentation,calendar,regimeId,month){
  const data=buildDreEvolution(presentation,calendar,regimeId,month);
  const context=data.available&&data.previous&&data.current?.sourceMonth&&data.previous.sourceMonth?`${data.current.label} / ${data.current.sourceMonth.slice(0,4)} em relação a ${data.previous.label} / ${data.previous.sourceMonth.slice(0,4)} (origem dos relatórios).`:data.reason;
  if(!data.available)return `<p class="dre-evolution-unavailable">${esc(data.reason)}</p>`;
  const change=metric=>metric.change===null?'—':metric.unit==='percent'?`${metric.change>0?'+':''}${(metric.change*100).toLocaleString('pt-BR',{maximumFractionDigits:2})} p.p.`:`${metric.change>0?'+':''}${money(metric.change)}`;
  const note=metric=>metric.reason|| (metric.unit==='percent'?'Diferença em pontos percentuais.':metric.ratio===null?'Variação em reais; base anterior zero ou negativa.':`${metric.ratio>0?'+':''}${percent(metric.ratio)} sobre o valor do mês anterior.`);
  return `<section class="dre-evolution" aria-label="Variação em relação ao mês anterior"><div class="dre-evolution-heading"><h3>O que mudou no mês</h3><p>${esc(context)}</p></div>
    <div class="dre-evolution-metrics">${data.metrics.map(metric=>`<article data-dre-change="${metric.key}"><span>${esc(metric.label)}</span><strong>${change(metric)}</strong><small>${esc(note(metric))}</small>${metric.key==='difal'&&!metric.reason?'<small>Variação do valor deduzido na DRE.</small>':''}</article>`).join('')}</div>
    ${data.reason&&context!==data.reason?`<p class="dre-evolution-unavailable">${esc(data.reason)}</p>`:''}</section>`;
}
function annualEvolution(presentation,calendar,regimeId,regimeName=null){
  const data=buildDreEvolution(presentation,calendar,regimeId);
  if(!data.available)return '';
  return `<details id="dre-evolution-year${regimeName?'-'+esc(regimeId):''}" class="dre-evolution-year"${regimeName?` data-state-key="dre-evolution-${esc(regimeId)}"`:''}><summary>Evolução por competência${regimeName?' · '+esc(regimeName):''} <span>${data.importedCount} de ${data.months.length} meses com dados importados</span></summary>
    <p>Valores do regime selecionado, iguais aos da DRE mensal. A margem usa a receita utilizada na DRE de cada mês. Meses ausentes permanecem sem dados.</p>
    <ol class="dre-evolution-months">${data.months.map((month,index)=>`<li data-dre-evolution-month="${index}" class="${!month.sourceMonth?'is-missing':''}"><h4>${esc(month.label)}</h4>${month.sourceMonth?`<small>Origem: ${esc(month.sourceMonth)}</small><dl><div><dt>Receita</dt><dd>${money(month.revenue)}</dd></div><div><dt>Resultado</dt><dd class="${month.netProfit<0?'is-loss':''}">${money(month.netProfit)}</dd></div><div><dt>Margem</dt><dd>${percent(month.netMargin)}</dd></div></dl>`:'<p>Sem dados importados</p>'}</li>`).join('')}</ol></details>`;
}
function readingNote(showPercent){return `<p class="dre-reading-note">R$ · valores negativos são deduções · composições detalham valores já incluídos · — indica indisponível.${showPercent?' Percentuais sobre a receita utilizada no mesmo período e regime.':''}</p>`;}
function contextFooter(presentation,calendar,year,sourceMonth=null){return `<footer class="dre-reading-footer"><h3>Referências deste demonstrativo</h3>${referenceLine(calendar,sourceMonth,presentation)}${difalNotes(presentation,sourceMonth)}${footnotes(presentation)}${calendar?methodology({calendar,year,presentation}):''}</footer>`;}
function coverageNote(presentation,{compact=false}={}){
  const coverage=dreReportCoverage(presentation);
  if(compact)return `<details class="dre-report-coverage is-compact${coverage.completePeriod===false?' needs-review':''}" data-report-coverage${coverage.completePeriod===false?' open':''}><summary><strong>${esc(coverage.label)}</strong><span>Conferir período</span></summary><p>${esc(coverage.detail)}</p></details>`;
  return `<div class="dre-report-coverage" data-report-coverage><strong>${esc(coverage.label)}</strong><p>${esc(coverage.detail)}</p></div>`;
}
function simplesDiagnostic(presentation,sourceMonth=null){
  if(!simplesApplies(presentation))return '';
  const annual=presentation.simplesDiagnostic;
  if(annual?.version!=='SIMPLES_DIAGNOSTIC_V1')return '';
  const diagnostic=sourceMonth?annual.months?.find(row=>row.sourceMonth===sourceMonth)||annual:annual;
  const rbt12=diagnostic.rbt12===null&&Number.isFinite(diagnostic.rbt12Min)&&Number.isFinite(diagnostic.rbt12Max)?`${money(diagnostic.rbt12Min)} a ${money(diagnostic.rbt12Max)}`:money(diagnostic.rbt12);
  return `<section class="dre-simples-diagnostic${diagnostic.available?' is-available':' needs-review'}" data-simples-diagnostic="${esc(diagnostic.statusCode)}" aria-label="Conferência do Simples Nacional"><header><div><span class="eyebrow">BASES E CONDIÇÕES DO CÁLCULO</span><h3>Simples Nacional${sourceMonth?' · '+esc(sourceMonth):''}</h3></div><strong class="dre-diagnostic-status">${diagnostic.available?'Cálculo disponível':'Conferência necessária'}</strong></header><p data-simples-message>${esc(diagnostic.message)}</p><dl><div><dt>${diagnostic.revenueBasis==='ACTUAL_REPORT_MONTHS'?'Receita das competências importadas':'Receita anual projetada'}</dt><dd>${money(diagnostic.revenueReference)}</dd></div><div><dt>RBT12 · referência das alíquotas</dt><dd>${rbt12}</dd></div><div><dt>Limite federal de referência</dt><dd>${money(diagnostic.federalLimit)}</dd></div><div><dt>Sublimite de ICMS/ISS</dt><dd>${money(diagnostic.sublimit)}</dd></div></dl>${diagnostic.action?`<p class="dre-diagnostic-action"><strong>Orientação para o cenário:</strong> ${esc(diagnostic.action)}</p>`:''}<p class="dre-diagnostic-note">A disponibilidade indica que o cenário pode ser calculado com as premissas informadas. Não confirma, por si só, a opção ou a permanência legal no Simples Nacional.</p>${diagnostic.assumptions?.length?`<ul class="dre-diagnostic-assumptions">${diagnostic.assumptions.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:''}</section>`;
}

function executiveCards(presentation,columns,summaries){
  const ranked=summaries.filter(summary=>summary.reconciled&&summary.revenue>0&&summary.result!==null).map(summary=>summary.result);
  const highest=ranked.length?Math.max(...ranked):null;
  return `<div class="dre-regime-results" style="--dre-regime-count:${Math.max(1,columns.length)}" aria-label="Impostos e lucro por regime">${columns.map((column,index)=>{
    const regime=presentation.regimes.find(item=>item.id===column.id),summary=summaries[index],negative=summary.result!==null&&summary.result<0;
    const best=ranked.length>1&&summary.reconciled&&summary.revenue>0&&summary.result===highest;
    const available=summary.result!==null,formattedProfit=money(summary.result);
    return `<article class="dre-regime-result${negative?' is-loss':''}${available?'':' is-unavailable'}${best?' is-best':''}${formattedProfit.length>18?' has-long-amount':''}" data-dre-regime-result="${esc(column.id)}" style="--dre-profit-characters:${Math.max(8,formattedProfit.length)}"><header><h3>${esc(regime.name)}</h3>${best?'<span>Maior resultado disponível</span>':''}</header><span class="dre-result-caption">${!available?'Resultado indisponível':negative?'Prejuízo estimado':summary.result===0?'Resultado em equilíbrio':'Lucro estimado'}</span><strong data-dre-regime-profit>${formattedProfit}</strong><dl><div><dt>Impostos e encargos</dt><dd data-dre-regime-taxes>${money(summary.taxes)}</dd></div></dl>${!available?`<p>${esc(column.mode==='month'?regime.monthlyStatuses?.[column.month]||regime.status:regime.status)}</p>`:!summary.reconciled?'<p>A composição exige conferência na DRE completa.</p>':''}</article>`;
  }).join('')}</div>`;
}
function executiveTable(presentation,columns,summaries,showPercent){
  const rows=(summaries[0]?.rows||[]).filter(item=>item.key!=='revenueManualAdjustment'||summaries.some(summary=>summary.rows.find(row=>row.key===item.key)?.value!==0));
  return `<p class="dre-table-scroll-note">Deslize a tabela para comparar os regimes <span aria-hidden="true">→</span></p><div class="sim-table-wrap dre-table-wrap dre-executive-table" tabindex="0" role="region" aria-label="DRE resumida comparativa com rolagem horizontal"><table><thead><tr><th scope="col">DRE resumida</th>${columns.map(column=>`<th scope="col">${esc(column.label)}</th>`).join('')}</tr></thead><tbody>${rows.map(item=>`<tr class="dre-row dre-summary-${item.kind}${['subtotal','result'].includes(item.kind)?' total':''}" data-dre-summary-row="${esc(item.key)}"><th scope="row">${esc(item.label)}</th>${columns.map(column=>cell(item.row,column,{showPercent})).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function appliedCredits(presentation,columns){
  if(!presentation.appliedCredits)return '';
  const title=sharedCredits(presentation)?'Créditos de CBS, IBS e ICMS':'Créditos tributários utilizados';
  const note=sharedCredits(presentation)?'Inclui o crédito integral de CBS e IBS das compras e o crédito de ICMS utilizado em cada regime. O ICMS pode variar entre regimes.':'Valores de CBS, IBS e ICMS que reduziram os impostos a recolher no período.';
  return `<section class="dre-applied-credits" aria-label="${title}"><div><h3>${title}</h3><p>${note} Valor informativo, não somar novamente ao resultado.</p></div><dl>${columns.map(column=>`<div><dt>${esc(column.label)}</dt><dd>${money(readDreValue(presentation.appliedCredits,column))}</dd></div>`).join('')}</dl></section>`;
}
function compactDifal(presentation){
  const policy=presentation.difalPolicy;
  if(policy?.version!=='DIFAL_SCENARIOS_V2')return '';
  const scoped=Array.isArray(policy.outgoingRegimes);
  const regimes=presentation.regimes.filter(regime=>scoped||['pure','hybrid'].includes(regime.id));
  return regimes.length?`<div class="dre-difal-choices" aria-label="Escolhas de DIFAL da análise"><strong>DIFAL escolhido</strong>${regimes.map(regime=>`<span>${esc(regime.name)}: entrada <b>${policy.enabled[regime.id]&&policy.operations?.[regime.id]?.entry?'sim':'não'}</b> · saída <b>${(scoped?policy.outgoingChoice==='INCLUDE'&&policy.outgoingRegimes.includes(regime.id):(Object.hasOwn(policy,'outgoingChoice')?policy.outgoingChoice==='INCLUDE':policy.enabled[regime.id])&&policy.operations?.[regime.id]?.exit)?'sim':'não'}</b></span>`).join('')}<small>A aplicação efetiva segue as condições de cada competência.</small></div>`:'';
}
function commercialAdjustments(presentation,composition,columns){
  const rows=unifiedDreRows(presentation),adjustment=rows.find(row=>row.key==='revenueManualAdjustment'),purchases=rows.find(row=>row.key==='cmv');
  const adjusted=columns.some(column=>{
    const revenue=readDreValue(adjustment,column),cost=readDreValue(purchases,column);
    return (revenue!==null&&Math.abs(revenue)>.005)||(cost!==null&&Number.isSafeInteger(composition?.purchases?.totalCents)&&Math.abs(-cost-composition.purchases.totalCents/100)>.005);
  });
  return adjusted?'<p class="dre-commercial-adjustments" role="note">A composição acima pertence aos documentos. Os ajustes manuais estão refletidos na DRE e não redistribuem os valores entre clientes ou fornecedores.</p>':'';
}
const sourcePeriod=value=>String(value).split('-').reverse().join('/');
function pendingRegimes(shown,print=false){
  return dreRegimeStatuses(shown).filter(regime=>!regime.available).map(regime=>{
    const first=regime.months.find(group=>!group.available);
    const month=first?.months[0],reason=first?.status||regime.status;
    const title=regime.name+(month?' · Primeira pendência em '+sourcePeriod(month):' · Cálculo pendente');
    const detail=print&&reason.length>180?'Confira os motivos por competência na análise.':reason;
    if(print)return `<strong>${esc(title)}</strong> ${esc(detail)}`;
    return `<p class="sim-difal-warning" data-dre-pending-regime="${esc(regime.id)}" role="status"><strong>${esc(title)}</strong><br>${esc(detail)}</p>`;
  }).join(print?' · ':'');
}
function presumedHistoryWarning(shown,print=false){
  const warning=shown.report?.warnings?.find(item=>item.code==='presumed-partial-history');
  if(!warning||!shown.regimes.some(regime=>regime.id==='presumed'))return '';
  if(print)return '<strong data-presumed-partial-history>Lucro Presumido · Estimativa gerencial. O limite trimestral não inclui saldo anterior desconhecido.</strong>';
  return `<p class="sim-difal-warning" data-presumed-partial-history role="status"><strong>${esc(warning.title)}</strong><br>${esc(warning.detail)}</p>`;
}
function statementControls(presentation,shown){
  const selected=new Set(shown.regimes.map(regime=>regime.id)),last=selected.size===1;
  const coverage=dreReportCoverage(shown);
  const months=Number.isInteger(coverage.count)?` · ${coverage.count} de 9 competências`:'';
  const omitted=coverage.omittedMonths?.length?` Meses fora do cálculo · ${coverage.omittedMonths.map(sourcePeriod).join(', ')}.`:'';
  const completed=shown.regimes.filter(regime=>regime.available===true).length;
  const count=presentation.regimes.length,unavailable=selected.size-completed;
  const summary=unavailable?
    `${selected.size} de ${count} ${count===1?'coluna':'colunas'} · ${completed} ${completed===1?'cálculo concluído':'cálculos concluídos'} e ${unavailable} ${unavailable===1?'pendente':'pendentes'}`:
    `${selected.size} de ${count} ${count===1?'regime gerado':'regimes gerados'}`;
  return `<div class="dre-statement-controls"><fieldset class="dre-regime-visibility" aria-describedby="dre-regime-visibility-help"><legend>Regimes dos impostos e da DRE</legend><p id="dre-regime-visibility-help">Marque os regimes que deseja comparar nos impostos e na DRE. Mantenha pelo menos um visível.</p><div class="dre-regime-options">${DRE_REGIME_OPTIONS.map(option=>{
    const generated=presentation.regimes.find(regime=>regime.id===option.id),checked=selected.has(option.id),pending=checked&&generated&&!regimeAvailable(generated);
    const disabled=!generated||(checked&&last);
    const state=!generated?'Não gerado nesta versão':pending?'Cálculo pendente':checked?'Visível':'Oculto';
    return `<label class="dre-regime-option${checked?' is-selected':''}${!generated?' is-missing':''}${pending?' is-pending':''}"><input type="checkbox" data-dre-visible-regime="${option.id}" value="${option.id}"${checked?' checked':''}${disabled?' disabled':''}${checked&&last?' title="Mantenha pelo menos um regime visível"':''}><span><strong>${option.name}</strong><small>${state}</small></span></label>`;
  }).join('')}</div></fieldset><p id="dre-display-status" class="dre-display-status" role="status" aria-live="polite">Exibindo ${summary} · Consolidado de janeiro a setembro${months}.${esc(omitted)}</p></div>`;
}
function statementRate(presentation,sourceMonth=null){
  const captured=presentation.taxStatement?.taxRates??presentation.statement?.taxRates;
  const rates=sourceMonth?captured?.monthly?.find(row=>row.sourceMonth===sourceMonth):captured;
  if(!rates||![rates.cbs,rates.ibs,rates.combined].every(Number.isFinite))return '';
  const rate=value=>(value*100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})+'%';
  const reduction=Number.isFinite(rates.reduction)?(rates.reduction===0?'Sem redução':`Redução de ${(rates.reduction*100).toLocaleString('pt-BR')}%`):'';
  return `<p class="dre-statement-rate" data-dre-combined-rate><span>CBS/IBS · parâmetro do cenário</span><strong>${rate(rates.combined)}</strong><small>CBS ${rate(rates.cbs)} + IBS ${rate(rates.ibs)}${reduction?' · '+reduction:''}</small></p>`;
}
function visibleEvolution(presentation,calendar,monthly,month){
  return `<div class="dre-visible-evolution">${presentation.regimes.map(regime=>monthly?`<details class="dre-regime-evolution" data-state-key="dre-evolution-${esc(regime.id)}"><summary>Evolução por competência · ${esc(regime.name)}</summary>${monthlyEvolution(presentation,calendar,regime.id,month)}</details>`:annualEvolution(presentation,calendar,regime.id,regime.name)).join('')}</div>`;
}
const DRE_GROUPS=[
  ['revenue',['services','sales']],
  ['revenueTaxes',['das','icmsDebit','cbsIbsDebit','iss','difal']],
  ['costsWithAnticipation',['cmvSimple','cmvRegular','icmsAnticipation','cbsIbsCredit','icmsCredit']],
  ['operatingExpensesWithPayroll',['salaries','benefits','payroll','rent','cards','administrative']],
  ['resultBeforeIncomeTaxes',['irpj','csll']]
];
export const DRE_EXPANDABLE_GROUP_KEYS=Object.freeze(DRE_GROUPS.map(([key])=>key));
function finalPrintDocument(presentation,company,year){
  const columns=presentation.regimes.map(annualColumn);
  const letterhead='<img class="dre-print-letterhead" src="/img/maximum-letterhead.png" alt="" aria-hidden="true">';
  const header=`<header class="dre-final-identification"><h1>Simulador Reforma Tributária</h1><h2>${esc(company.name||'Empresa')}</h2><p>${company.code?'Código '+esc(company.code)+' · ':''}${company.cnpj?'CNPJ '+esc(company.cnpj)+' · ':''}Jan–Set / ${esc(presentation.analysisPeriod.sourceYear)} · Cenário ${esc(year)}</p></header>`;
  const partialWarning=presentation.report?.warnings?.find(item=>item.code==='analysis-partial-sectors');
  return `<section id="dre-print-document" class="sim-dre dre-complete dre-print-document dre-final-print">
    <section class="dre-final-page">
      ${letterhead}${header}<h2>Impostos e indicadores</h2>${statementRate(presentation)}
      ${table({presentation,columns,showPercent:false,rows:presentation.taxStatement.rows,rowContext:'taxes',indicatorLabel:'Impostos'})}
      <p class="dre-final-note">${esc(presentation.taxStatement.note)} ${incomeTaxNote(presentation,columns)} ${actualExpensesWarning(presentation,columns,true)} ${columns.some(column=>column.id==='hybrid')?esc(presentation.taxStatement.hybridBasisNote):''} ${esc(dreReportCoverage(presentation).label)} ${managerialReference(presentation,null,true)} ${pendingRegimes(presentation,true)} ${presumedHistoryWarning(presentation,true)} ${partialWarning?`<span data-partial-dre-warning>${esc(partialWarning.title)}: ${esc(partialWarning.detail)}</span>`:''}</p>
      <aside class="dre-revenue-formation">
        <h3>Observações sobre a formação da receita</h3>
        <p>Nos cenários em que a CBS e o IBS são apurados por fora, a simulação mantém o preço final cobrado do cliente. Para encontrar o valor do produto antes desses tributos, utiliza as alíquotas efetivas de venda, já consideradas as reduções do cenário. Essa composição pode alterar as margens e o resultado da DRE.</p>
      </aside>
      <footer>1 / 2</footer>
    </section>
    <section class="dre-final-page">
      ${letterhead}${header}<p>DEMONSTRAÇÃO DO RESULTADO</p><h2>DRE - Consolidado</h2>
      ${table({presentation,columns,showPercent:false,indicatorLabel:'Valores em R$'})}
      <p class="dre-final-note">${esc(presentation.statement.note)} — indica indisponível. ${esc(dreReportCoverage(presentation).label)}</p>
      <footer>2 / 2</footer>
    </section>
  </section>`;
}
/** January–September always opens the complete statement, using captured cells only. */
function renderJanSepDre({presentation,calendar,year,showPercent=false,reportPeriod='complete',visibleRegimeIds,expandedDreGroups=DRE_EXPANDABLE_GROUP_KEYS}){
  const visible=resolveDreVisibleRegimeIds(presentation,visibleRegimeIds),shown=filterDreVisibleRegimes(presentation,visible);
  const columns=shown.regimes.map(annualColumn);
  const composition=shown.commercialComposition,baseLabel=`Jan–Set / ${presentation.analysisPeriod.sourceYear}`;
  const controls=`${statementControls(presentation,shown)}${pendingRegimes(shown)}${presumedHistoryWarning(shown)}<div class="dre-toolbar dre-report-toolbar">${percentControl(showPercent)}${reportOptions('annual',true)}</div>`;
  return `${taxStatement({presentation:shown,columns,showPercent,screen:true,year,controls})}
    <section class="card sim-dre dre-complete dre-visual dre-fixed-complete" id="dre-demonstrativo" data-dre-visible-count="${visible.length}" data-dre-period="annual" style="--dre-visible-count:${visible.length};--dre-table-min-width:${260+visible.length*165}px"><div class="dre-heading"><div><span class="eyebrow">DEMONSTRAÇÃO DO RESULTADO</span><h2>DRE - Consolidado</h2><p>${esc(baseLabel)}</p></div></div>
    <p class="dre-reading-note">Valores em R$. Deduções negativas e créditos positivos. Percentuais sobre a receita bruta (serviços + vendas) do mesmo período. — indica indisponível. Abra ou recolha os títulos para conferir seus itens.</p>
    ${table({presentation:shown,columns,showPercent,label:'DRE completa por regime',indicatorLabel:'DRE - Consolidado',disclosure:{groups:DRE_GROUPS,expandedGroups:expandedDreGroups}})}
    <p class="dre-reading-note">${esc(shown.statement.note)}</p>${coverageNote(presentation,{compact:true})}</section>
    <details class="card dre-follow-up"><summary>Conferências e evolução do cenário</summary>${finalReconciliations({presentation:shown,columns,showPercent})}
    ${composition?renderCommercialComposition(composition,{periodLabel:`${presentation.analysisPeriod.startMonth} a ${presentation.analysisPeriod.endMonth}`,title:'Composição dos documentos',compact:true})+commercialAdjustments(shown,composition,columns):''}
    ${visibleEvolution(shown,calendar,false,0)}</details>`;
}
/** Shared complete detail renderer retained for previously opened views and reports. */
export function renderDreCompleteDetails({presentation,calendar,year,regimeId,showPercent=false,monthly=false,monthView=true,month=0,visibleRegimeIds}){
  if(fixedPeriod(presentation,calendar)){
    const shown=filterDreVisibleRegimes(presentation,visibleRegimeIds),months=shown.months||calendar?.months||[],selectedMonth=Math.max(0,Math.min(months.length-1,Number(month)||0));
    const columns=shown.regimes.map(regime=>monthly?{id:regime.id,label:regime.name,mode:'month',month:selectedMonth}:annualColumn(regime));
    const sourceMonth=monthly?calendar?.months?.[selectedMonth]?.sourceMonth||months[selectedMonth]?.sourceMonth:null;
    return `${table({presentation:shown,columns,showPercent,label:monthly?'DRE mensal por regime':'DRE completa por regime'})}${shown.taxStatement?'':appliedCredits(shown,columns)}${finalReconciliations({presentation:shown,columns,showPercent})}${taxStatement({presentation:shown,columns,showPercent,sourceMonth,year})}`;
  }
  const context=monthly?monthlyContext({presentation,calendar,year,regimeId,monthView,month}):null;
  const regime=context?.regime||selectRegime(presentation,regimeId),columns=context?.columns||presentation.regimes.map(annualColumn);
  const sourceMonth=monthly?calendar.months[context.selectedMonth]?.sourceMonth:null;
  const summaryColumn=monthly?{id:regime.id,mode:'month',month:context.selectedMonth}:annualColumn(regime);
  const summaryLabel=`${regime.name} · ${monthly?context.months[context.selectedMonth]?.label:totalLabel(presentation)} / ${year}`;
  const comparisonColumns=presentation.regimes.map(item=>monthly?{id:item.id,label:item.name,mode:'month',month:context.selectedMonth}:annualColumn(item));
  return `${coverageNote(presentation)}${compactDifal(presentation)}${presentation.taxStatement?'':appliedCredits(presentation,comparisonColumns)}${simplesDiagnostic(presentation,sourceMonth)}${monthly?monthlyEvolution(presentation,calendar,regime.id,context.selectedMonth):annualEvolution(presentation,calendar,regime.id)}
    ${monthly?`<div class="dre-calendar-controls"><div role="group" aria-label="Visualização do calendário"><button type="button" data-dre-month-view="single" aria-pressed="${monthView}">Um mês por vez</button><button type="button" data-dre-month-view="all" aria-pressed="${!monthView}">${context.months.length} meses</button></div></div>`:''}
    ${quickNavigation()}${readingNote(showPercent)}${table({presentation,columns,showPercent,highlightId:regime.id,className:monthly?'dre-calendar-screen':'',label:monthly?'DRE mensal completa de janeiro a setembro':'DRE completa por regime'})}
    ${contextFooter(presentation,calendar,year,sourceMonth)}${finalReconciliations({presentation,columns,showPercent,summaryColumn,summaryLabel})}${taxStatement({presentation,columns,showPercent,sourceMonth,year})}`;
}
export function renderAnnualDre({presentation,calendar,year,regimeId,showPercent=false,reportPeriod='complete',visibleRegimeIds,expandedDreGroups}){
  if(fixedPeriod(presentation,calendar))return renderJanSepDre({presentation,calendar,year,showPercent,reportPeriod,visibleRegimeIds,expandedDreGroups});
  const columns=presentation.regimes.map(annualColumn),regime=selectRegime(presentation,regimeId);
  return `<section class="card sim-dre dre-complete dre-visual" id="dre-demonstrativo"><div class="dre-heading"><div><span class="eyebrow">DEMONSTRAÇÃO DO RESULTADO</span><h2>DRE anual</h2><p>Consolidado de ${esc(year)} · ${presentation.method==='REPORT_MONTHS_V1'?'soma das competências importadas':'projeção anual salva'}</p></div>${regimeControl(presentation,regime,true)}</div>
  ${periodControl({calendar,year})}
  ${coverageNote(presentation)}${simplesDiagnostic(presentation)}
  ${visualSummary(presentation,annualColumn(regime),'Total anual · '+year,regime)}
  ${annualEvolution(presentation,calendar,regime.id)}
  <div class="dre-table-heading"><div><h3>Demonstrativo completo</h3><p>${presentation.regimes.length===1?'Regime selecionado para esta análise.':presentation.regimes.length===4?'Todos os regimes lado a lado. A coluna do regime selecionado fica em destaque.':'Regimes selecionados lado a lado. A coluna do regime em destaque acompanha o resumo.'}</p></div>${toolbar(showPercent,reportPeriod)}</div>
  ${quickNavigation()}${readingNote(showPercent)}${table({presentation,columns,showPercent,highlightId:regime.id})}${contextFooter(presentation,calendar,year)}${finalReconciliations({presentation,columns,showPercent,summaryColumn:annualColumn(regime),summaryLabel:`${regime.name} · Total anual / ${year}`})}</section>${taxStatement({presentation,columns,showPercent,screen:true,year})}`;
}
function monthlyContext({presentation,calendar,year,regimeId,monthView=false,month=0}){
  const months=presentation.months||calendar?.months||[];
  const selectedMonth=Math.max(0,Math.min(months.length-1,Number(month)||0));
  const regime=selectRegime(presentation,regimeId,selectedMonth);
  const columns=months.flatMap((item,index)=>!monthView||index===selectedMonth?[{id:regime.id,label:item.label,year,mode:'month',month:index}]:[]);
  columns.push({id:regime.id,label:totalLabel(presentation,calendar),mode:'calendarAnnual'});
  return {regime,months,columns,selectedMonth};
}
export function renderCompleteMonthlyDre({presentation,calendar,year,regimeId,showPercent=false,monthView=true,month=0,reportPeriod='complete',visibleRegimeIds}){
  if(fixedPeriod(presentation,calendar))return renderJanSepDre({presentation,calendar,year,showPercent,reportPeriod,visibleRegimeIds});
  const {regime,months,columns,selectedMonth}=monthlyContext({presentation,calendar,year,regimeId,monthView,month});
  const selected=months[selectedMonth],summaryColumn={id:regime.id,mode:'month',month:selectedMonth};
  return `<section class="card sim-dre sim-calendar dre-complete dre-visual${monthView?' dre-single-month':''}" id="dre-demonstrativo"><div class="dre-heading"><div><span class="eyebrow">DEMONSTRAÇÃO DO RESULTADO</span><h2>DRE mensal</h2><p>Cenário ${esc(year)} · ${calendar?.version==='DRE_CALENDAR_V3'?'valores por competência dos relatórios':'projeção pela média mensal salva'}</p></div>${regimeControl(presentation,regime,false,selectedMonth)}</div>
  ${periodControl({monthly:true,calendar,year,months,selectedMonth})}
  ${coverageNote(presentation)}${calendar?.version==='DRE_CALENDAR_V3'&&!calendar?.months?.[selectedMonth]?.sourceMonth?'':simplesDiagnostic(presentation,calendar?.months?.[selectedMonth]?.sourceMonth)}
  ${visualSummary(presentation,summaryColumn,selected?.label+' / '+year,regime)}
  ${monthlyEvolution(presentation,calendar,regime.id,selectedMonth)}
  <div class="dre-table-heading"><div><h3>Demonstrativo completo</h3><p>${monthView?'Mês selecionado e total anual.':'Janeiro a dezembro e total anual.'} Apuração do crédito de ICMS ao final.</p></div>${toolbar(showPercent,reportPeriod)}</div>
  <div class="dre-calendar-controls"><div role="group" aria-label="Visualização do calendário"><button type="button" data-dre-month-view="single" aria-pressed="${monthView}">Um mês por vez</button><button type="button" data-dre-month-view="all" aria-pressed="${!monthView}">12 meses</button></div></div>
  ${quickNavigation()}${readingNote(showPercent)}${table({presentation,columns,showPercent,className:'dre-calendar-screen',label:monthView?'DRE do mês selecionado e total anual':'DRE de janeiro a dezembro com coluna Indicador fixa'})}
  ${contextFooter(presentation,calendar,year,monthView?calendar?.months?.[selectedMonth]?.sourceMonth:null)}${finalReconciliations({presentation,columns,showPercent,summaryColumn,summaryLabel:`${regime.name} · ${selected?.label} / ${year}`})}</section>${taxStatement({presentation,columns,showPercent,sourceMonth:calendar?.months?.[selectedMonth]?.sourceMonth,screen:true,year})}`;
}
/** Printing includes every captured month of the versioned analysis period. */
export function renderDrePrintCalendar({presentation,calendar,year,regimeId,showPercent=false}){
  year=calendar?.year??year;
  const {regime,columns}=monthlyContext({presentation,calendar,year,regimeId});
  return `<div class="dre-print-calendar"><h3>${esc(regime.name)} · Janeiro a ${fixedPeriod(presentation,calendar)?'setembro':'dezembro'} de ${esc(year)}</h3>${table({presentation,columns,showPercent,label:'DRE mensal completa'})}${finalReconciliations({presentation,columns,showPercent})}${taxStatement({presentation,columns,showPercent,year})}</div>`;
}
/** Temporary standalone print document; reads the same presentation as the screen. */
export function renderDrePrintDocument({presentation,calendar,year,regimeId,showPercent=false,period='annual',company={},visibleRegimeIds}){
  if(fixedPeriod(presentation,calendar))return finalPrintDocument(filterDreVisibleRegimes(presentation,visibleRegimeIds),company,year);
  if(!['annual','monthly','complete'].includes(period))throw new TypeError('Conteúdo do relatório inválido.');
  if(visibleRegimeIds!==undefined)presentation=filterDreVisibleRegimes(presentation,visibleRegimeIds);
  const monthly=period==='monthly',complete=period==='complete',columns=presentation.regimes.map(annualColumn),fixed=fixedPeriod(presentation,calendar);
  const regimeLabel=presentation.regimes.map(regime=>regime.name).join(' · ');
  const modelWarning=presentation.report?.warnings?.find(item=>item.code==='model-period');
  const annual=monthly?'':`<h2 class="dre-print-part-heading" data-report-part="annual">${fixed?'DRE consolidada · janeiro a setembro':'DRE anual consolidada'} · ${regimeScope(presentation)}</h2>${table({presentation,columns,showPercent,label:fixed?'DRE consolidada completa de janeiro a setembro':'DRE anual completa',className:'dre-print-annual-table'})}${finalReconciliations({presentation,columns,showPercent})}${taxStatement({presentation,columns,showPercent,year})}`;
  const monthlies=period==='annual'?'':presentation.regimes.map((regime,index)=>{
    const context=monthlyContext({presentation,calendar,year:calendar?.year??year,regimeId:regime.id});
    context.columns=context.columns.map(column=>column.mode==='month'?{...column,year:calendar?.months?.[column.month]?.sourceMonth?`Origem: ${calendar.months[column.month].sourceMonth}`:presentation.method==='REPORT_MONTHS_V1'?'Sem dados importados':String(calendar?.year??year)}:column);
    return `<section class="dre-report-monthly-part${index===0?' is-first':''}" data-report-part="monthly" data-report-regime="${esc(regime.id)}"><h2>${esc(regime.name)} · DRE mensal</h2><p>Janeiro a ${fixed?'setembro':'dezembro'} do cenário ${esc(calendar?.year??year)} e ${fixed?`consolidado das ${context.months.length} competências com dados`:'total anual'}. ${presentation.method==='REPORT_MONTHS_V1'?'A origem de cada competência aparece no cabeçalho; meses ausentes permanecem sem dados.':'Valores mensais da projeção salva.'}</p>${table({presentation,columns:context.columns,showPercent,label:`DRE mensal completa · ${regime.name}`,className:'dre-print-monthly-table',indicatorLabel:`Indicador · ${regime.name}`,indicatorNote:`Cenário ${calendar?.year??year}`})}${finalReconciliations({presentation,columns:context.columns,showPercent})}${taxStatement({presentation,columns:context.columns,showPercent,year})}</section>`;
  }).join('');
  const reportLabel=monthly?'DRE mensal · '+regimeScope(presentation):complete?fixed?'Relatório completo · Jan–Set e mensal':'Relatório completo · DRE anual e mensal':fixed?'Consolidado de janeiro a setembro':presentation.regimes.length===1?'Demonstrativo anual':'Comparação anual';
  const executive=fixed&&!monthly?`${executiveTable(presentation,columns,columns.map(column=>buildDreExecutiveSummary(presentation,column)),showPercent)}${presentation.taxStatement?'':appliedCredits(presentation,columns)}`:'';
  const commercial=fixed&&presentation.commercialComposition?renderCommercialComposition(presentation.commercialComposition,{periodLabel:`${presentation.analysisPeriod.startMonth} a ${presentation.analysisPeriod.endMonth}`,title:'Composição dos documentos · janeiro a setembro'})+commercialAdjustments(presentation,presentation.commercialComposition,columns):'';
  return `<section id="dre-print-document" class="sim-dre dre-complete dre-print-document ${monthly?'dre-print-monthly':complete?'dre-print-complete':'dre-print-annual'}"><header class="dre-print-identification"><div class="eyebrow">MAXIMUM CNPJ · RELATÓRIO DA SIMULAÇÃO</div><h1>Demonstração do Resultado</h1><h2>${esc(company.name||'Empresa')}</h2><p>${company.code?'Código '+esc(company.code)+' · ':''}${company.cnpj?'CNPJ '+esc(company.cnpj)+' · ':''}Cenário ${esc(year)} · ${esc(reportLabel)}</p><p>${esc(regimeLabel)}</p>${modelWarning?`<p class="dre-report-model-warning"><strong>${esc(modelWarning.title)}:</strong> ${esc(modelWarning.detail)}</p>`:''}${fixed?'':referenceLine(calendar,null,presentation)}</header>${coverageNote(presentation)}${monthly?'':printSummary(presentation)}${executive}${commercial}${simplesDiagnostic(presentation)}${legend()}${showPercent?'<p class="dre-denominator">Percentuais sobre a receita utilizada no mesmo regime e período; sem receita positiva, o percentual não se aplica.</p>':''}${annual}${monthlies}${printAppendix(presentation,calendar,year)}</section>`;
}

function printSummary(presentation){
  const rows=[...unifiedDreRows(presentation),...(presentation.taxStatement?.rows||[])],find=key=>rows.find(row=>row.key===key);
  return `<div class="dre-print-summary" style="--dre-regime-count:${Math.max(1,presentation.regimes.length)}" aria-label="Resumo ${fixedPeriod(presentation)?'de janeiro a setembro':'anual'} por regime">${presentation.regimes.map(regime=>{
    const column=annualColumn(regime);
    return `<article><h3>${esc(regime.name)}</h3><p>${esc(regime.status||(regime.available?'Cálculo disponível':'Conferência necessária'))}</p><dl>${[['revenue','Receita utilizada'],['netProfit','Resultado líquido'],['totalTaxes','Tributos e encargos'],['netMargin','Margem líquida']].map(([key,label])=>`<div><dt>${label}</dt><dd>${key==='netMargin'?percent(readDreValue(find(key),column)):money(readDreValue(find(key),column))}</dd></div>`).join('')}</dl></article>`;
  }).join('')}</div>`;
}
function printAppendix(presentation,calendar,year){
  const statuses=dreRegimeStatuses(presentation),report=presentation.report;
  const memory=dreReportMemory(presentation);
  const amount=item=>typeof item.value!=='number'?esc(item.value):item.unit==='currency'?money(item.value):item.unit==='percent'?percent(item.value):Number.isFinite(item.value)?esc(item.value.toLocaleString('pt-BR',{maximumFractionDigits:8})):'—';
  const sources=(report?.sources||[]).map(source=>`<li><strong>${esc(source.label)}</strong><br>${/^https?:\/\//i.test(source.url)?`<a href="${esc(source.url)}">${esc(source.url)}</a>`:esc(source.url)}</li>`).join('');
  return `<section class="dre-report-appendix" data-report-part="references"><h2>Conferências, premissas e memória do cenário</h2><p>Versão do cálculo: ${esc(report?.modelVersion||'não registrada')}. A leitura deste relatório preserva os resultados da versão salva.</p><div class="dre-report-statuses"><h3>Situação dos regimes</h3>${statuses.map(status=>`<article data-report-status="${esc(status.id)}"><h4>${esc(status.name)} · ${status.available?'cálculo disponível':'conferência necessária'}</h4><p>${esc(status.status)}</p>${status.months.map(group=>`<p><strong>${esc(group.months.join(', '))}:</strong> ${esc(group.status)}</p>`).join('')}</article>`).join('')}</div>${fixedPeriod(presentation,calendar)?'':difalNotes(presentation)+footnotes(presentation)+methodology({calendar,year,presentation})}${report?.warnings?.length?`<div class="dre-report-warnings"><h3>Premissas e observações do cálculo</h3>${report.warnings.map(warning=>`<article data-report-warning="${esc(warning.code)}"><h4>${esc(warning.title)}</h4><p>${esc(warning.detail)}</p></article>`).join('')}</div>`:''}${memory.length?`<div class="dre-report-memory"><h3>Memória consolidada de cálculo</h3><p>Fórmulas e valores capturados para o período. As linhas da DRE e seus subtotais já estão apresentados nos demonstrativos e não são repetidos nesta memória.</p><table><thead><tr><th scope="col">Seção / item</th><th scope="col">Fórmula e premissa</th><th scope="col">Valor</th></tr></thead><tbody>${memory.map(item=>`<tr data-report-memory="${esc(item.id)}"><th scope="row"><small>${esc(item.section)}</small>${esc(item.label)}</th><td>${esc(item.formula)}</td><td>${amount(item)}</td></tr>`).join('')}</tbody></table></div>`:''}${sources?`<div class="dre-report-sources"><h3>Referências normativas da versão</h3><ul>${sources}</ul></div>`:''}</section>`;
}
