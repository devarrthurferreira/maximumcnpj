/** Exports the presentation already prepared for the screen; never runs the calculator. */
import {unifiedDreRows,dreDifalNotes,dreReportCoverage,dreRegimeStatuses,dreReportMemory} from './simulator-dre.js';
import {buildDreExecutiveSummary,readDreValue} from './simulator-dre-summary.js';
import {filterDreVisibleRegimes} from './simulator-dre-visibility.js';
import {regimeMemoryApplies,regimeWarningApplies} from './regime-selection.js';
import {dreManagerialRbt12,dreRbt12Coverage,rbt12Method} from './simulator-dre-rbt12.js';
import {irpjRowLabel} from './simulator-irpj-display.js';

const BOM = '\uFEFF';
const MONTHS = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];

function textCell(value) {
  let text = String(value ?? '');
  // Quoting alone does not prevent Excel from evaluating a formula in a text cell.
  if (/^[\s\u0000-\u001f]*[=+\-\u2212@]/u.test(text) || /^[\t\r\n]/u.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function numberCell(value, percent = false) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return textCell('Não disponível');
  // Numbers are emitted separately from untrusted text, preserving legitimate negatives.
  const number = percent ? value * 100 : value;
  if (!Number.isFinite(number)) return textCell('Não disponível');
  return number.toLocaleString('pt-BR', {useGrouping:false, minimumFractionDigits:2, maximumFractionDigits:percent ? 6 : 2});
}

function rowContexts(presentation) {
  const contexts = new Map();
  // Display layers may clone rows to clarify their labels. Their stable keys,
  // rather than object identity, preserve each amount's accounting context.
  for (const section of presentation.sections || []) for (const row of section.rows || []) contexts.set(row.key, ['DRE',section.label]);
  for (const detail of presentation.details || []) for (const row of detail.rows || []) contexts.set(row.key, ['Detalhamento informativo',detail.label]);
  for (const row of presentation.indicators || []) contexts.set(row.key, ['Indicadores','Indicadores']);
  for (const row of presentation.revenueReconciliation?.rows || []) contexts.set(row.key, ['Conferência da receita',presentation.revenueReconciliation.label]);
  for (const row of presentation.icmsReconciliation?.rows || []) contexts.set(row.key, ['Apuração do crédito de ICMS',presentation.icmsReconciliation.label]);
  for (const section of presentation.statement?.sections || []) for (const row of section.rows || []) contexts.set(row.key, ['DRE',section.label]);
  for (const row of presentation.irpjReconciliation?.rows || []) contexts.set(row.key, ['Memória informativa do IRPJ',presentation.irpjReconciliation.label]);
  return contexts;
}

const availableFor=(regime,frame,month)=>frame==='monthly'&&Array.isArray(regime.monthlyAvailability)?regime.monthlyAvailability[month]===true:regime.available===true;
function valueFor(row, regime, frame, month) {
  if (!availableFor(regime,frame,month)) return null;
  if (frame === 'monthly') return row.monthlyValues?.[regime.id]?.[month] ?? null;
  if (frame === 'calendarAnnual') return row.calendarAnnualValues?.[regime.id] ?? null;
  return row.values?.[regime.id] ?? null;
}

function percentFor(row, regime, frame, month) {
  if (!availableFor(regime,frame,month) || row.unit !== 'currency') return null;
  if (frame === 'monthly') return row.monthlyPercentValues?.[regime.id]?.[month] ?? null;
  if (frame === 'calendarAnnual') return row.calendarAnnualPercentValues?.[regime.id] ?? null;
  return row.percentValues?.[regime.id] ?? null;
}

function rowNotes(row, regimes, monthly) {
  const notes = [...(row.notes || [])];
  if (row.informative) notes.push('Informativo: não somar novamente à DRE.');
  for (const regime of regimes) {
    const reason = monthly ? row.calendarReasonByRegime?.[regime.id] : row.reasonByRegime?.[regime.id];
    if (reason) notes.push(`${regime.name}: ${reason}`);
    else if (!regime.available) notes.push(`${regime.name}: ${regime.status||'cenário indisponível.'}`);
  }
  return [...new Set(notes)].join(' | ');
}

/** Preserve every captured field and attach only a separately versioned, derived view. */
export function buildDreExportPayload(payload, presentation) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('Simulação inválida para exportação.');
  return {...payload, drePresentation:presentation};
}

/**
 * Semicolon-separated CSV with a UTF-8 BOM for Brazilian Excel.
 * The DRE and assessed taxes use separate tables, matching their screen blocks.
 * Annual view compares regimes in columns. Monthly view identifies each regime in
 * a column and retains the captured months plus the captured period total.
 */
export function buildDreCsv({presentation, period = 'annual', company = {}, year, showPercent = false,visibleRegimeIds}) {
  if (!presentation || !Array.isArray(presentation.regimes) || !Array.isArray(presentation.sections)) {
    throw new TypeError('DRE inválida para exportação.');
  }
  if (!['annual','monthly','complete'].includes(period)) throw new TypeError('Período da DRE inválido.');
  if(Array.isArray(visibleRegimeIds)){
    presentation=filterDreVisibleRegimes(presentation,visibleRegimeIds);
    const selection={version:'REGIME_SELECTION_V1',selected:presentation.regimes.map(regime=>regime.id)};
    if(!selection.selected.length)throw new TypeError('Não há regimes capturados para exportar.');
    const outgoing=!!presentation?.difalPolicy?.outgoingRegimes?.some(id=>selection.selected.includes(id));
    if(presentation.report)presentation={...presentation,report:{...presentation.report,
      memory:(presentation.report.memory||[]).filter(item=>regimeMemoryApplies(item.id,selection,false,outgoing)),
      warnings:(presentation.report.warnings||[]).filter(item=>regimeWarningApplies(item.code,selection,outgoing))}};
  }
  const lines = [];
  const textLine = cells => lines.push(cells.map(textCell).join(';'));
  const monthly = period === 'monthly',complete=period==='complete';
  const fixed=presentation.analysisPeriod?.version==='JAN_SEP_V1',monthCount=fixed?(presentation.months?.length||0):12;
  const regimes = presentation.regimes;
  const management=dreManagerialRbt12(presentation);
  const simplesVisible=regimes.some(regime=>['pure','hybrid'].includes(regime.id));
  const sharedCredits=presentation.report?.modelVersion?.includes('shared-used-credits');
  const regimeScope=regimes.length===4?'todos os regimes':regimes.length===1?'regime selecionado':'regimes selecionados';
  const rows = unifiedDreRows(presentation);
  const taxRows=presentation.taxStatement?.version==='DRE_TAX_STATEMENT_V1'?presentation.taxStatement.rows:[];
  const contexts = rowContexts(presentation);
  if(regimes.some(regime=>regime.id!=='pure')&&presentation.taxStatement?.consumptionDetails?.length){
    for(const detail of [presentation.taxStatement.consumptionBase,...presentation.taxStatement.consumptionDetails]){
      contexts.set(detail.key,['Conferência de CBS/IBS','Débito e créditos']);
      rows.push(detail);
    }
  }
  textLine(['DRE completa', complete?`Relatório completo · ${fixed?'DRE Jan–Set e mensal':'DRE anual e mensal'} · ${regimeScope}`:monthly ? `Mensal · janeiro a ${fixed?'setembro':'dezembro'} · ${regimeScope}` : `${fixed?'Consolidado Jan–Set':'Anual'} · ${regimeScope}`]);
  textLine(['Empresa', company.name || '', 'Código', company.code || '', 'CNPJ', company.cnpj || '']);
  textLine(['Ano do cenário', year ?? presentation.year ?? presentation.calendarYear ?? '', 'Versão da apresentação', presentation.version || '']);
  textLine(['Unidades', 'Valores monetários em BRL (R$); percentuais em %.']);
  textLine(['Critério',fixed?`Janela de janeiro a setembro: consolidado de ${monthCount} competências confirmadas, sem zerar ou projetar os meses ausentes.${dreRbt12Coverage(presentation)}`:presentation.method==='REPORT_MONTHS_V1'?'Valores por competência dos relatórios. Total anual é a soma dos meses importados; meses fora do período sem dados.':'Valores da simulação preservados. Projeção mensal, não lançamentos históricos.']);
  if(presentation.statement?.version==='DRE_STATEMENT_V1'){
    textLine(['Critério da DRE',presentation.statement.note]);
    if(taxRows.length){
      textLine(['Critério do bloco Impostos',presentation.taxStatement.note]);
      if(regimes.some(regime=>regime.id==='hybrid')&&presentation.taxStatement.hybridBasisNote)
        textLine(['Base de CBS/IBS no Híbrido',presentation.taxStatement.hybridBasisNote]);
      if(presentation.regimes.some(regime=>regime.id==='presumed')&&presentation.taxStatement.presumedRevenueNote)
        textLine(['Base de IRPJ e CSLL no Lucro Presumido',presentation.taxStatement.presumedRevenueNote]);
    }
    const rates=presentation.statement.taxRates;
    const percentage=value=>typeof value==='number'&&Number.isFinite(value)?(value*100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})+'%':'Não disponível';
    textLine(['CBS/IBS · alíquotas capturadas',`CBS ${percentage(rates.cbs)} + IBS ${percentage(rates.ibs)} = CBS/IBS ${percentage(rates.combined)}`,
      sharedCredits?'Alíquotas de saída. O crédito integral das compras usa as alíquotas de cada grupo de fornecedor e independe do débito de venda.':
        'Premissas do cenário fora do DAS. O valor apurado considera os créditos efetivamente utilizados, sem segunda dedução.']);
    if(Number.isFinite(rates.reduction))textLine(['Redução aplicada às alíquotas de saída',percentage(rates.reduction)]);
    if(rates.combined===null)for(const rate of rates.monthly||[])textLine(['CBS/IBS por competência',rate.sourceMonth,`CBS ${percentage(rate.cbs)} + IBS ${percentage(rate.ibs)} = CBS/IBS ${percentage(rate.combined)}`]);
  }
  const provisionedIrpj=presentation.irpjReconciliation?.version==='IRPJ_RECONCILIATION_V2';
  textLine(['Arredondamento', provisionedIrpj?'IRPJ e CSLL: bases sem arredondamento intermediário; provisões fechadas por componente em centavos (metade para cima). Movimentos mensais são diferenças dessas provisões. Demais valores preservam a precisão capturada.':`Exibição com duas casas decimais; a soma dos meses exibidos pode diferir por centavos do ${fixed?'consolidado Jan–Set':'total anual'} preservado.`]);
  const coverage=dreReportCoverage(presentation);
  textLine(['Cobertura dos relatórios',coverage.label,coverage.detail]);
  if(coverage.actual)textLine(['Competências de origem',coverage.sourceMonths.join(', ')]);
  if(fixed)textLine(['Competências excluídas do período fixo',(presentation.analysisPeriod.excludedMonths||[]).join(', ')||'Nenhuma']);
  if(simplesVisible&&presentation.rbt12Source==='NOT_PROVIDED')textLine(['Referência de RBT12','Não informada nesta versão','Os cenários do Simples não foram calculados.']);
  if(management){
    textLine(['RBT12 gerencial',management.origin,management.notice]);
    textLine(['Competência de origem','Base do Simples (R$)','Critério','Receitas ausentes']);
    for(const row of management.rows){
      const amount=row.firstBand?textCell('1ª faixa do anexo'):numberCell(Number.isSafeInteger(row.rbt12Cents)?row.rbt12Cents/100:null);
      lines.push([textCell(row.sourceMonth),amount,textCell(rbt12Method(row)),textCell((row.missingMonths||[]).join(', '))].join(';'));
    }
  }
  for(const status of dreRegimeStatuses(presentation)){
    textLine(['Situação do regime',status.name,status.available?'Cálculo disponível':'Conferência necessária',status.status]);
    for(const group of status.months)textLine(['Situação por competência',status.name,group.months.join(', '),group.status]);
  }
  const diagnostic=presentation.simplesDiagnostic;
  if(simplesVisible&&diagnostic?.version==='SIMPLES_DIAGNOSTIC_V1'){
    textLine(['Simples Nacional',diagnostic.message,'Ação',diagnostic.action]);
    textLine(['Simples · critério',diagnostic.revenueBasis==='ACTUAL_REPORT_MONTHS'?'Receita real das competências importadas':'Receita anual da projeção salva','O cálculo não confirma a opção ou permanência legal no regime.']);
    for(const [label,value] of [['Receita de referência',diagnostic.revenueReference],['RBT12',diagnostic.rbt12],['Menor RBT12',diagnostic.rbt12Min],['Maior RBT12',diagnostic.rbt12Max],['Limite federal',diagnostic.federalLimit],['Sublimite de ICMS/ISS',diagnostic.sublimit]]){
      if(value!==undefined)lines.push([textCell('Simples · bases'),textCell(label),numberCell(value)].join(';'));
    }
    for(const item of diagnostic.assumptions||[])textLine(['Simples · premissa',item]);
  }
  for(const note of dreDifalNotes(presentation))textLine(['DIFAL nos cenários',note]);
  if (showPercent) textLine(['Análise vertical', presentation.percentBasis || 'Receita utilizada na simulação, no mesmo período e regime']);
  if (presentation.revenueReconciliation?.note) textLine(['Fechamento da receita',presentation.revenueReconciliation.note]);
  if (presentation.icmsReconciliation?.note) textLine(['Critério do crédito de ICMS',presentation.icmsReconciliation.note]);
  if (presentation.irpjReconciliation?.note) textLine(['Critério do IRPJ',presentation.irpjReconciliation.note]);
  if(provisionedIrpj){
    textLine(['Ponte do IRPJ','Normal + adicional = provisão acumulada. Provisão acumulada − provisão anterior = movimento na DRE. A memória não deve ser somada novamente.']);
    for(const regime of regimes){
      const frames=presentation.irpjReconciliation.frames?.[regime.id];
      if(frames?.period?.available)textLine(['Fechamento do IRPJ',regime.name,frames.period.closed?'Períodos confirmados':presentation.irpjReconciliation.cumulativeJanSep?'Provisão parcial de janeiro a setembro':'Provisão parcial; fechamento indisponível',frames.period.reason]);
      for(const [index,state] of (frames?.months||[]).entries())if(state.available&&state.status==='PROVISIONAL')textLine([
        'Provisão mensal do IRPJ',regime.name,presentation.months?.[index]?.sourceMonth||presentation.months?.[index]?.period||MONTHS[index],state.reason]);
    }
  }
  lines.push('');

  if(fixed&&!monthly){
    textLine(['DRE resumida · consolidado de janeiro a setembro']);
    textLine(['Indicador',...regimes.map(regime=>regime.name)]);
    const summaries=regimes.map(regime=>buildDreExecutiveSummary(presentation,{id:regime.id,mode:'annual'}));
    for(const item of summaries[0]?.rows||[]){
      if(item.key==='revenueManualAdjustment'&&summaries.every(summary=>summary.rows.find(row=>row.key===item.key)?.value===0))continue;
      lines.push([textCell(item.label),...summaries.map(summary=>numberCell(summary.rows.find(row=>row.key===item.key)?.value))].join(';'));
    }
    lines.push([textCell('Impostos e encargos totais · indicador'),...summaries.map(summary=>numberCell(summary.taxes))].join(';'));
    lines.push([textCell('Margem líquida · %'),...summaries.map(summary=>numberCell(summary.margin,true))].join(';'));
    lines.push([textCell(sharedCredits?'Créditos de CBS, IBS e ICMS · informativo':'Créditos tributários utilizados · informativo'),...regimes.map(regime=>numberCell(readDreValue(presentation.appliedCredits,{id:regime.id,mode:'annual'})))].join(';'));
    textLine(['Créditos tributários',sharedCredits?'Crédito integral de CBS e IBS das compras e crédito de ICMS utilizado. O ICMS pode variar entre regimes.':'Valores de CBS, IBS e ICMS que reduziram os impostos a recolher no período.']);
    lines.push('');
  }
  const composition=fixed?presentation.commercialComposition:null;
  if(composition?.version==='COMMERCIAL_COMPOSITION_V1'){
    const labels={B2B:'B2B · empresas',B2C:'B2C · CPF',UNIDENTIFIED:'Tipo de cliente não identificado',OPTANTE:'Optantes do Simples',NAO_OPTANTE:'Fora do Simples',CPF:'CPF',NAO_CONFIRMADO:'Situação não confirmada',OUTROS:'Outros documentos'};
    textLine(['Composição dos documentos · janeiro a setembro','Valores das fontes após devoluções; percentuais sobre a receita ou as compras do período. Ajustes manuais estão na DRE e não redistribuem clientes ou fornecedores.']);
    for(const [scope,entries,denominator] of [['Receita por cliente',composition.revenue.byCustomerType,composition.revenue.percentDenominatorCents],['Receita por situação tributária',composition.revenue.byTaxStatus,composition.revenue.percentDenominatorCents],['Compras por fornecedor',composition.purchases.byTaxStatus,composition.purchases.percentDenominatorCents]]){
      textLine([scope,'Composição','Valor (BRL)','Percentual (%)','Base do percentual (BRL)']);
      for(const item of entries)lines.push([textCell(scope),textCell(labels[item.key]||item.key),numberCell(item.totalCents/100),numberCell(item.percent===null?null:item.percent/100,true),numberCell(denominator/100)].join(';'));
    }
    lines.push('');
  }

  const prefix = (row,monthlyFrame=false,taxBlock=false) => [...(taxBlock?['Impostos','Impostos']:(contexts.get(row.key) || ['DRE',''])), taxBlock?row.label:irpjRowLabel(row,presentation,monthlyFrame), row.kind || 'line', row.unit === 'percent' ? '%' : 'BRL'];
  const annualTable=(tableRows=rows,taxBlock=false)=>{
    if(taxBlock){lines.push('');textLine(['Impostos · consolidado de janeiro a setembro']);}
    else if(complete)textLine([fixed?'Demonstrativo consolidado · janeiro a setembro':'Demonstrativo anual consolidado']);
    textLine(['Escopo','Seção','Indicador','Tipo','Unidade', ...regimes.flatMap(regime => showPercent ? [regime.name, `${regime.name} · % da receita`] : [regime.name]), 'Observações','Referências']);
    for (const row of tableRows) {
      const cells = prefix(row,false,taxBlock).map(textCell);
      for (const regime of regimes) {
        cells.push(numberCell(valueFor(row, regime, 'annual'), row.unit === 'percent'));
        if (showPercent) cells.push(row.unit === 'currency' ? numberCell(percentFor(row, regime, 'annual'), true) : textCell(''));
      }
      cells.push(textCell(rowNotes(row, regimes, false)), textCell((row.sourceRefs || []).join(' | ')));
      lines.push(cells.join(';'));
    }
  };
  const monthlyTable=(tableRows=rows,taxBlock=false)=>{
    if(taxBlock){lines.push('');textLine([`Impostos · por competência · ${regimeScope}`]);}
    else if(complete){lines.push('');textLine([`Demonstrativos mensais · ${regimeScope}`]);}
    const months = Array.from({length:monthCount}, (_, index) => presentation.months?.[index]?.label || MONTHS[index]);
    const columns = [...months, fixed?'Consolidado Jan–Set / indicador do período':'Total anual / indicador anual'];
    textLine(['Regime','Escopo','Seção','Indicador','Tipo','Unidade', ...columns.flatMap(label => showPercent ? [label, `${label} · % da receita`] : [label]), 'Observações','Referências']);
    for (const regime of regimes) {
      for (const row of tableRows) {
        const cells = [regime.name,...prefix(row,true,taxBlock)].map(textCell);
        for (let index = 0; index <= monthCount; index++) {
          const frame = index === monthCount ? 'calendarAnnual' : 'monthly';
          cells.push(numberCell(valueFor(row, regime, frame, index), row.unit === 'percent'));
          if (showPercent) cells.push(row.unit === 'currency' ? numberCell(percentFor(row, regime, frame, index), true) : textCell(''));
        }
        cells.push(textCell(rowNotes(row, [regime], true)), textCell((row.sourceRefs || []).join(' | ')));
        lines.push(cells.join(';'));
      }
    }
  };
  if(!monthly){annualTable();if(taxRows.length)annualTable(taxRows,true);}
  if(monthly||complete){monthlyTable();if(taxRows.length)monthlyTable(taxRows,true);}
  const report=presentation.report;
  if(report){
    lines.push('');textLine(['Premissas e referências do cálculo','Versão do motor',report.modelVersion||'Não registrada']);
    // Keep one captured explanation per competence, including the months missing
    // from its window. Concatenating the year can exceed the CSV reader's cell limit.
    const byMonth=value=>management&&typeof value==='string'?value.split(/ (?=\d{4}-\d{2}(?::| · ))/):[value];
    for(const warning of report.warnings||[]){
      const details=warning.code==='rbt12-partial-coverage'?byMonth(warning.detail):[warning.detail];
      for(const detail of details)textLine(['Premissa / aviso',warning.title,detail]);
    }
    const entries=dreReportMemory(presentation);
    if(entries.length){
      textLine(['Memória consolidada','Seção','Item','Fórmula','Valor','Unidade']);
      for(const item of entries){
        const values=['rbt12.schedule','simples.diagnostic'].includes(item.id)?byMonth(item.value):[item.value];
        for(const value of values)lines.push([textCell('Memória'),textCell(item.section),textCell(item.label),textCell(item.formula),
          typeof value==='number'?numberCell(value,item.unit==='percent'):textCell(value),textCell(item.unit==='percent'?'%':item.unit==='currency'?'BRL':item.unit)].join(';'));
      }
    }
    for(const source of report.sources||[])textLine(['Referência normativa',source.label,source.url]);
  }
  return BOM + lines.join('\r\n') + '\r\n';
}
