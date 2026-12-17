import { getGeneration } from './generation-store.ts';
import { reconciledPurchaseData } from './purchase-store.ts';
import { PURCHASE_MODE, SALES_MODE, exactCents, exactSignedCents, type ReportPeriod } from './purchase-domain.ts';
import { AppError, need } from './security.ts';
import {monthlyProjection, monthlyDifal, MONTHLY_FIELDS} from '../public/simulator-monthly.js';
import {monthlyReportSource, aggregateOperationAudit, type OperationMonthlyReport, type NatureAudit} from './simulation-monthly-source.ts';
import {OPERATION_CATALOG_VERSION} from './operation-catalog.ts';
import { sameReportCompetences } from './report-competence.ts';
import {JAN_SEP_POLICY,buildAnalysisPeriod,selectAnalysisPeriod} from '../public/analysis-period.js';
import {aggregateCommercialComposition} from './simulation-commercial-composition.ts';

type FinancialSummary = Awaited<ReturnType<typeof reconciledPurchaseData>>['summary'];
const FINANCIAL_WARNING_PREFIX='Conferência financeira · ';
const formatCents=(value:number)=>(value/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
/** Financial inequalities are review notes, never a reason to discard a reconciled source. */
export function financialSourceWarnings(reports:readonly OperationMonthlyReport[]):string[]{
  return reports.flatMap(row=>{
    const fields=row.fields,groups=[fields.salesOptantCents,fields.salesNonOptantCents,fields.salesCpfCents];
    const sales=exactSignedCents(groups.reduce((sum,value)=>sum+value,0));
    const revenue=exactSignedCents(sales+fields.serviceRevenueCents);
    const purchases=exactCents(fields.purchasesOptantCents+fields.purchasesNonOptantCents);
    const notes:string[]=[];
    const review=row.purchaseReview;
    if(review?.imports.lines)notes.push(`${review.imports.lines} entrada(s) do exterior de ${formatCents(review.imports.baseCents)} permanecem no custo, sem estimativa de crédito de ICMS de importação ou antecipação nacional. Confira os documentos.`);
    if(review&&(review.internal.lines||review.interstate.lines))notes.push(`UF do fornecedor ausente em ${review.internal.lines+review.interstate.lines} compra(s). Estimativa por CFOP para ICMS e antecipação quando aplicáveis. Confira a coluna J.`);
    if(review?.unresolved.lines)notes.push(`${review.unresolved.lines} compra(s) sem dados suficientes para estimar ICMS. Custos preservados. Confira as UFs dos estabelecimentos.`);
    const returnNatures: NatureAudit[]=row.operationAudit?.natures||[];
    const rental=returnNatures.find(nature=>nature.side==='SALES'&&nature.natureCode==='9005'&&nature.operation==='SERVICO_VENDA');
    if(rental)notes.push(`Locação 9005002 de ${formatCents(rental.salesCents)} incluída na receita de serviços sem ISS.`);
    if(returnNatures.some(nature=>nature.side==='SALES'&&nature.natureCode==='9005'&&nature.operation==='NAO_CLASSIFICADA'))
      notes.push('Confira as saídas 9005 não classificadas. Se o arquivo salvo perdeu o sufixo de 9005002, reimporte as vendas com a natureza completa.');
    const assetSales=returnNatures.find(nature=>nature.side==='SALES'&&nature.natureCode==='5551'&&nature.operation==='OUTRAS');
    if(assetSales)notes.push(`Venda de ativo imobilizado (CFOP 5551, 5551.001 ou 5551.002) de ${formatCents(assetSales.excludedCents)} fora da receita de vendas e serviços. O valor permanece no relatório de saídas.`);
    const purchaseReturns=exactCents(returnNatures
      .filter(nature=>nature.side==='SALES'&&nature.operation==='DEVOLUCAO_COMPRA')
      .reduce((sum,nature)=>sum+nature.excludedCents,0));
    if(purchaseReturns>0)notes.push(`Devoluções de compras de ${formatCents(purchaseReturns)} não entram na receita e ainda não abatem as compras utilizadas como custo neste modelo. Concilie as notas originais, o custo e eventuais estornos de crédito; ajustes manuais de compras não criam nem estornam créditos documentais.`);
    if(sales<0)notes.push(`As devoluções superam as vendas de mercadorias; saldo de ${formatCents(sales)} preservado.`);
    else if(groups.some(value=>value<0))notes.push('Há grupo de clientes com saldo negativo após devoluções; os valores foram preservados.');
    if(revenue<0)notes.push(`A receita total após devoluções é ${formatCents(revenue)}; o saldo negativo permanece na DRE.`);
    if(purchases>0&&purchases>revenue)notes.push(`Compras de ${formatCents(purchases)} superam a receita após devoluções de ${formatCents(revenue)}.`);
    return notes.length?[`${FINANCIAL_WARNING_PREFIX}${row.sourceMonth}: ${notes.join(' ')} São alertas para conferência e não impedem continuar a análise.`]:[];
  });
}

function sourceMetadata(summary: FinancialSummary) {
  return {jobId: summary.job._id, fileName: summary.job.fileName, totalCents: summary.totals.totalCents,
    formula: summary.formula, calculationVersion: summary.calculationVersion, completedAt: summary.job.completedAt, period: summary.period || null,
    ...(summary.job.mode === SALES_MODE ? {servicesTotalCents: summary.servicesTotalCents, operationTotals: summary.operationTotals} : {}),
    ...(summary.job.mode === SALES_MODE && summary.difal ? {difal: summary.difal} : {})};
}

/** Only reconciled server snapshots can prefill a simulator; the browser never supplies totals. */
export async function generationSimulator(id: string, clientId: string, options:{periodPolicy?:typeof JAN_SEP_POLICY;legacyComparison?:boolean}={}) {
  need(options.periodPolicy===undefined||options.periodPolicy===JAN_SEP_POLICY,'Política de período desconhecida.');
  need(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(clientId), 'Selecione a empresa para gerar o simulador.');
  const generation = await getGeneration(id);
  const company = generation.companies.find((company: any) => company.clientId === clientId);
  need(company, 'Esta empresa não pertence à geração.', 409, 'GENERATION_CLIENT');
  need(company.purchase && company.sales && company.purchase.status === 'COMPLETED' && company.sales.status === 'COMPLETED',
    'Conclua a leitura e a consulta de compras e vendas desta empresa para abrir o simulador.', 409, 'SIMULATOR_INCOMPLETE');
  need(company.purchase.calculationVersion === 'NET_V2' && company.sales.calculationVersion === 'NET_V2',
    'Reimporte compras e vendas com a fórmula Q - Y + AA - AB antes de abrir o simulador. O relatório antigo usa outra base.', 409, 'SIMULATOR_VERSION');
  const [entries, exits] = await Promise.all([
    reconciledPurchaseData(company.purchaseJobId, true, PURCHASE_MODE),
    reconciledPurchaseData(company.salesJobId, true, SALES_MODE)
  ]);
  const purchases=entries.summary, sales=exits.summary;
  for (const [summary, linkedId] of [[purchases, company.purchaseJobId], [sales, company.salesJobId]] as const) {
    need(summary.job._id === linkedId && summary.job.clientId === clientId && summary.job.generationId === id &&
      summary.calculationVersion === 'NET_V2' && summary.job.completedAt,
    'Os relatórios não correspondem à empresa e à geração selecionadas.', 409, 'SIMULATOR_INCONSISTENT');
  }
  const analysisPeriod=options.periodPolicy===JAN_SEP_POLICY?(()=>{
    try{return buildAnalysisPeriod(purchases.period,sales.period,{includeSingleReportMonths:true});}
    catch(error){throw new AppError(409,'ANALYSIS_PERIOD',error instanceof Error?error.message:'Confira o ano e a cobertura de janeiro a setembro dos relatórios.');}
  })():null;
  const importedMonthlyReports = await monthlyReportSource(purchases, sales, undefined, undefined, {...options,reviewPurchases:!options.legacyComparison},[entries, exits]);
  need(importedMonthlyReports, 'Os relatórios não conservam as competências da coluna H. Reimporte compras e vendas para aplicar as naturezas por mês; o histórico permanece disponível.',409,'SIMULATION_MONTHS');
  const importedOperationAudit=aggregateOperationAudit(importedMonthlyReports);
  need(importedOperationAudit.reportSalesCents===sales.totals.totalCents&&importedOperationAudit.reportPurchasesCents===purchases.totals.totalCents,
    'A seleção das naturezas diverge dos relatórios conciliados.',409,'SIMULATOR_INCONSISTENT');
  const included=analysisPeriod?new Set(analysisPeriod.includedMonths):null;
  const monthlyReports=included?importedMonthlyReports.filter(row=>included.has(row.sourceMonth)):importedMonthlyReports;
  const projection = monthlyReports.length?monthlyProjection(monthlyReports):null;
  if(projection&&analysisPeriod)projection.analysisPeriod=analysisPeriod;
  const fields = (projection?.annualGroupsCents||Object.fromEntries(MONTHLY_FIELDS.map(key=>[key,0]))) as OperationMonthlyReport['fields'];
  const operationAudit = aggregateOperationAudit(monthlyReports);
  const salesNetCents = exactSignedCents(fields.salesOptantCents + fields.salesNonOptantCents + fields.salesCpfCents);
  const purchaseOther = purchases.reportingGroups.find(group => group.status === 'NAO_OPTANTE')!;
  const saleOther = sales.reportingGroups.find(group => group.status === 'NAO_OPTANTE')!;
  const classification = {
    purchases: {unconfirmedCount: purchaseOther.unconfirmedCount, unconfirmedCents: purchaseOther.unconfirmedCents,
      nonCnpjCount: purchaseOther.nonCnpjCount, nonCnpjCents: purchaseOther.nonCnpjCents},
    sales: {unconfirmedCount: saleOther.unconfirmedCount, unconfirmedCents: saleOther.unconfirmedCents,
      otherDocumentsCount: saleOther.nonCnpjCount, otherDocumentsCents: saleOther.nonCnpjCents}
  };
  let period:ReportPeriod|null = null, reportMonths:number|null = null, periodBasis = 'MANUAL';
  if(analysisPeriod){
    period={startDate:`${analysisPeriod.startMonth}-01`,endDate:new Date(Date.UTC(Number(analysisPeriod.endMonth.slice(0,4)),Number(analysisPeriod.endMonth.slice(5)),0)).toISOString().slice(0,10),startMonth:analysisPeriod.startMonth,endMonth:analysisPeriod.endMonth,
      months:analysisPeriod.months,observedMonths:analysisPeriod.includedMonths.length,missingMonths:[...analysisPeriod.missingMonths]};
    reportMonths=analysisPeriod.months;periodBasis='COLUMN_H';
  } else if (purchases.period && sales.period) {
    // Compare independent reports by competence; exact snapshot/date reconciliation remains in purchaseSummary.
    need(sameReportCompetences(purchases.period, sales.period),
      `Compras e vendas cobrem competências diferentes pela coluna H (${purchases.period.startMonth} a ${purchases.period.endMonth} vs. ${sales.period.startMonth} a ${sales.period.endMonth}). Use arquivos com o mesmo mês/ano inicial e final. Diferenças de dias no mesmo mês são permitidas.`, 409, 'SIMULATOR_PERIOD');
    period = purchases.period; reportMonths = period.months; periodBasis = 'COLUMN_H';
  }
  const warnings = [
    analysisPeriod?`Período fixo: janeiro a setembro de ${analysisPeriod.sourceYear}. Cobertura das entradas ou saídas: ${analysisPeriod.includedMonths.length}/9 competências. ${analysisPeriod.complete?'Os valores são a soma das competências disponíveis; meses sem cobertura de ambos permanecem fora.':'Nenhuma competência disponível.'} Meses não incluídos: ${analysisPeriod.missingMonths.join(', ')||'nenhum'}.`:
      period ? `Período identificado automaticamente pela coluna H: ${period.startMonth} a ${period.endMonth} (${period.months} ${period.months === 1 ? 'mês' : 'meses'}). Compras e vendas têm as mesmas competências; dias sem movimento não alteram o período mensal.` :
      'Histórico anterior sem período fiscal persistido: confirme manualmente quantos meses os dois arquivos representam.',
    'O enquadramento é o observado na consulta, sem comprovação retroativa para a data de cada nota. Não confirmados permanecem identificados na fonte.',
    ...financialSourceWarnings(monthlyReports)
  ];
  if(analysisPeriod?.coverageMode==='ANY_REPORT')warnings.push(`Cobertura fiscal parcial: entradas sem cobertura em ${analysisPeriod.purchasesMissingMonths?.join(', ')||'nenhum mês'}; saídas sem cobertura em ${analysisPeriod.salesMissingMonths?.join(', ')||'nenhum mês'}. A DRE usa somente os valores disponíveis; zero no lado ausente é premissa provisória, não confirmação de ausência de movimento. Confira os arquivos.`);
  if(analysisPeriod?.excludedMonths.length)warnings.push(`Competências fora do período, preservadas nos relatórios originais e excluídas do cálculo: ${analysisPeriod.excludedMonths.join(', ')}.`);
  if ((purchases.period && !sales.period) || (!purchases.period && sales.period)) warnings.push('Somente um dos relatórios possui período automático. Para preservar compatibilidade histórica, confirme o período manualmente.');
  if (classification.purchases.unconfirmedCount || classification.sales.unconfirmedCount) {
    warnings.push('Há CNPJs não confirmados: seus valores estão em Não optantes, conforme a regra gerencial, e não equivalem a uma negativa fiscal.');
  }
  if (classification.purchases.nonCnpjCount) warnings.push(analysisPeriod?'A composição de compras separa CPF e outros documentos. O motor preserva o agrupamento gerencial de documentos não consultáveis, com os subtotais identificados para conferência.':'As compras de CPF e outros documentos não consultáveis estão em Compras de empresas fora do Simples, com subtotal disponível para conferência.');
  if (classification.sales.otherDocumentsCount) warnings.push('As vendas com CNO, documentos inválidos ou ausentes estão em Vendas Não Optantes SN. Vendas identificadas como CPF têm campo próprio.');
  warnings.push('Receita: vendas e serviços do catálogo e locação 9005002, menos devoluções de venda identificadas no relatório de compras. Compras: somente operações de compra e serviços de natureza 8000. A classificação usa os quatro primeiros dígitos; a base monetária permanece Q - Y + AA - AB.');
  if (operationAudit.salesReturnsCents) warnings.push('As devoluções de venda do relatório de compras foram abatidas da receita na competência da coluna H, preservando o enquadramento consultado de cada documento.');
  if (operationAudit.excludedSalesCents || operationAudit.excludedPurchaseCents) warnings.push('Operações fora das naturezas elegíveis foram excluídas das bases do cenário e permanecem detalhadas na conferência por natureza, junto aos totais originais dos relatórios.');
  if (operationAudit.unknownSalesLines || operationAudit.unknownPurchaseLines) warnings.push(`${operationAudit.unknownSalesLines + operationAudit.unknownPurchaseLines} linhas possuem natureza não cadastrada. Esses valores não entraram nas bases; revise as naturezas indicadas na conferência.`);
  const anticipationPending=monthlyReports.reduce((sum,row)=>sum+row.anticipation.pendingLines,0);
  if (anticipationPending) warnings.push(`${anticipationPending} compras elegíveis não possuem UF suficiente para confirmar a antecipação de ICMS; nenhum endereço foi presumido.`);
  warnings.push('ICMS: NFC-e das saídas são internas; demais operações elegíveis usam 18% na mesma UF e 12% entre UFs diferentes. Serviços 8000 não geram crédito. Devoluções de venda reduzem o débito.');
  const icmsPending=monthlyReports.reduce((total,row)=>total+row.icmsOperations.sales.pendingLines+row.icmsOperations.purchases.pendingLines+row.icmsOperations.salesReturns.pendingLines,0);
  if(icmsPending)warnings.push(`${icmsPending} operações elegíveis de ICMS dependem de UF confirmada. Os cenários com ICMS fora do DAS aguardam essa conferência.`);
  if (fields.serviceRevenueCents > 0) warnings.push('Vendas de serviços foram separadas das mercadorias e preenchem a receita de serviços pela competência de cada linha, sem duplicar o faturamento. Naturezas iniciadas por 9000 são serviços, independentemente do sufixo.');
  const rentalUnverified=monthlyReports.reduce((count,row)=>count+(row.unverifiedRentalNatureLines??0),0);
  if(rentalUnverified>0)warnings.push(`Conferência de ISS para locações: ${rentalUnverified} linhas de serviços foram importadas em formato antigo, com natureza reduzida a 9000. O código completo não foi preservado, portanto não é possível distinguir locações 90005, 90005.001 e 90005.002 de serviços tributados. Reimporte o relatório original de vendas para confirmar a natureza e atualizar a DRE sem presumir isenção.`);
  const salesPending=monthlyReports.reduce((count,row)=>count+(row.difal?.pendingLines??0),0);
  if(salesPending)warnings.push(`${salesPending} vendas a CPF dependem da UF do emitente ou destinatário para concluir a estimativa de DIFAL de saída.`);
  const difal = monthlyReports.length?monthlyDifal(monthlyReports, sales.job._id):null;
  const selectedSalesTotalCents=exactSignedCents(salesNetCents+fields.serviceRevenueCents);
  const selectedPurchasesTotalCents=exactCents(fields.purchasesOptantCents+fields.purchasesNonOptantCents);
  return {projection, monthlyReports, ...(monthlyReports[0]?.outgoingDifalEligible?{outgoingDifalEligible:true as const}:{}), operationVersion:OPERATION_CATALOG_VERSION, operationAudit, revenueSplit: {version: 'SALES_SERVICES_V1'}, generationId: id, clientId, company: {name: company.name, code: company.code || sales.outgoingDifalCompanyCode || null}, periodBasis, reportMonths, period,
    ...(analysisPeriod?{analysisPeriod,periodPolicy:JAN_SEP_POLICY,importedOperationAudit,
      importedPeriods:{purchases:purchases.period,sales:sales.period},
      commercialComposition:monthlyReports.length?aggregateCommercialComposition(monthlyReports.map(row=>row.commercialComposition!)):null}:{}),
    // This optional preference seeds a new draft; it does not change source amounts or historical drafts.
    ...(company.difalPolicy ? {difalPolicy: company.difalPolicy} : {}),
    purchases: {...sourceMetadata(purchases),selectedTotalCents:selectedPurchasesTotalCents},
    sales: {...sourceMetadata(sales),selectedTotalCents:selectedSalesTotalCents,difal:difal?{...monthlyReports[0].difal,amountCents:difal.sourceAmountCents,baseCents:difal.sourceBaseCents,eligibleLines:difal.eligibleLines,pendingLines:difal.pendingLines}:null},
    fields, classification, warnings};
}

/** Narrow all financial evidence together; no missing accounting month becomes zero. */
export function selectAnalysisSourceMonths(source:Awaited<ReturnType<typeof generationSimulator>>,months:string[]){
  need(source.analysisPeriod,'A origem não identifica a janela de janeiro a setembro.',422,'ANALYSIS_PERIOD_INCOMPLETE');
  const analysisPeriod=selectAnalysisPeriod(source.analysisPeriod,months);
  const monthlyReports=source.monthlyReports.filter(row=>analysisPeriod.includedMonths.includes(row.sourceMonth));
  const projection=monthlyProjection(monthlyReports);projection.analysisPeriod=analysisPeriod;
  const fields=projection.annualGroupsCents as OperationMonthlyReport['fields'];
  const difal=monthlyDifal(monthlyReports,source.sales.jobId);
  const period={startDate:`${analysisPeriod.startMonth}-01`,endDate:new Date(Date.UTC(Number(analysisPeriod.endMonth.slice(0,4)),Number(analysisPeriod.endMonth.slice(5)),0)).toISOString().slice(0,10),startMonth:analysisPeriod.startMonth,
    endMonth:analysisPeriod.endMonth,months:analysisPeriod.months,observedMonths:analysisPeriod.months,missingMonths:[...analysisPeriod.missingMonths]};
  return {...source,analysisPeriod,monthlyReports,projection,fields,period,reportMonths:analysisPeriod.months,
    operationAudit:aggregateOperationAudit(monthlyReports),commercialComposition:aggregateCommercialComposition(monthlyReports.map(row=>row.commercialComposition!)),
    purchases:{...source.purchases,selectedTotalCents:exactCents(fields.purchasesOptantCents+fields.purchasesNonOptantCents)},
    sales:{...source.sales,selectedTotalCents:exactSignedCents(fields.salesOptantCents+fields.salesNonOptantCents+fields.salesCpfCents+fields.serviceRevenueCents),
      difal:difal?{...monthlyReports[0].difal,amountCents:difal.sourceAmountCents,baseCents:difal.sourceBaseCents,eligibleLines:difal.eligibleLines,pendingLines:difal.pendingLines}:null},
    warnings:[...source.warnings.filter(warning=>!warning.startsWith(FINANCIAL_WARNING_PREFIX)),...financialSourceWarnings(monthlyReports),`Consolidado de ${months.length} competências: ${analysisPeriod.includedMonths.join(', ')}. Não incluídas: ${analysisPeriod.missingMonths.join(', ')||'nenhuma'}. Nenhum mês ausente foi preenchido com zero.`]};
}
