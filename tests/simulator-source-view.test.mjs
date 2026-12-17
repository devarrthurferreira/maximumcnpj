import test from 'node:test';
import assert from 'node:assert/strict';
import {renderOperationAudit,renderRbt12Schedule,renderAnticipationSource,buildDifalApplicationView,difalApplicationSummary,renderDifalAppliedSource,renderPartialDataNotice} from '../public/simulator-source-view.js';
import {difalDirectionSelection} from '../public/difal-policy.js';
import {defaultDifalPolicy,OUTGOING_DIFAL_MESSAGE} from '../public/simulator-engine.js';
import {legacyOutgoingDreFixture} from './fixtures/dre-outgoing-legacy.mjs';
import {renderSection22} from '../public/simulator-extrato-view.js';
import {buildRbt12Schedule,buildSimulationRbt12Schedule} from '../public/simulator-rbt12.js';
import {section22,section22Year2025} from './fixtures/section22.ts';
import {renderFinancialAlerts} from '../public/financial-alerts-view.js';

test('DRE parcial identifica o setor ausente e retoma seu preenchimento na mesma análise',()=>{
  for(const [sector,name] of [['fiscal','Fiscal'],['accounting','Contábil']]){
    const snapshot={analysisId:'same-analysis',clientId:'same-company',partialData:{status:'INCOMPLETE',missingSectors:[sector],warning:'Sem dados <confirmados>'}};
    const html=renderPartialDataNotice(snapshot);
    assert.match(html,new RegExp(`DRE sem ${name}`));
    assert(html.includes(`id=same-analysis&amp;sector=${sector}`));
    assert(html.includes('Sem dados &lt;confirmados&gt;'));
    assert.match(html,/gere a DRE novamente/);
  }
  assert.equal(renderPartialDataNotice({partialData:{status:'INCOMPLETE',missingSectors:['other']}}),'');
  assert.equal(renderPartialDataNotice({}),'');
});

test('DRE com Fiscal pendente informa uso dos documentos atuais e permite revisar sem apresentá-lo como ausente',()=>{
  const partialData={status:'INCOMPLETE',missingSectors:['fiscal'],fiscalDataUsed:true,warning:'Dados fiscais atuais usados <a conferir>'};
  const snapshot={analysisId:'same-analysis',clientId:'same-company',partialData},before=structuredClone(snapshot);
  const html=renderPartialDataNotice(snapshot);assert.match(html,/DRE com Fiscal pendente/);assert.doesNotMatch(html,/DRE sem Fiscal|Preencher Fiscal/);
  assert.match(html,/Revisar Fiscal/);assert.match(html,/Dados fiscais atuais usados &lt;a conferir&gt;/);assert(html.includes('id=same-analysis&amp;sector=fiscal'));
  const both=renderPartialDataNotice({...snapshot,partialData:{...partialData,missingSectors:['fiscal','accounting']}});
  assert.match(both,/DRE com Fiscal e Contábil pendentes/);assert.match(both,/Preencher Contábil/);assert.deepEqual(snapshot,before);
});

test('conferência distingue devoluções de compras não abatidas de devoluções de venda já consideradas',()=>{
  const audit={grossSalesCents:100000,serviceSalesCents:0,salesReturnsCents:7000,purchaseGoodsCents:40000,purchaseServicesCents:0,
    excludedSalesCents:4900,excludedPurchaseCents:7000,natures:[
      {side:'SALES',natureCode:'6202',operation:'DEVOLUCAO_COMPRA',lines:1,sourceCents:4900,salesCents:0,purchasesCents:0,salesReturnsCents:0,excludedCents:4900},
      {side:'PURCHASES',natureCode:'1202',operation:'DEVOLUCAO_VENDA',lines:1,sourceCents:7000,salesCents:0,purchasesCents:0,salesReturnsCents:7000,excludedCents:0}
    ]};
  const before=structuredClone(audit),html=renderOperationAudit(audit);
  assert.match(html,/data-purchase-returns-review>Devoluções de compras: R\$\s49,00/);
  assert.match(html,/ainda não abatem as compras utilizadas como custo/);
  assert.deepEqual(audit,before);
  assert.doesNotMatch(renderOperationAudit({...audit,natures:audit.natures.slice(1)}),/data-purchase-returns-review/);
});

test('alertas financeiros dos documentos ficam visíveis sem confirmação ou trava',()=>{
  const source={warnings:['Uma premissa geral','Conferência financeira · 2025-01: Devoluções superam vendas <sintéticas>.']},before=structuredClone(source);
  const html=renderFinancialAlerts({source});
  assert.match(html,/data-financial-alerts/);assert.match(html,/role="status"/);
  assert.match(html,/Você pode continuar a análise/);assert.match(html,/2025-01/);
  assert.match(html,/&lt;sintéticas&gt;/);assert.doesNotMatch(html,/<sintéticas>|Uma premissa geral|<details|<input|<button|disabled|required/);
  assert.deepEqual(source,before);
  assert.equal(renderFinancialAlerts(), '');
  assert.equal(renderFinancialAlerts({source:{warnings:['Outra premissa']}}), '');
});

test('avisos de origem históricos preservam outros itens da mesma competência',()=>{
  const species='3 venda(s) sem espécie registrada na coluna D. NFC-e não pode ser identificada nessas linhas; reimporte as saídas para conferir o ICMS.';
  const suffix='São alertas para conferência e não impedem continuar a análise.';
  const source={warnings:[`Conferência financeira · 2025-01: ${species} ${suffix}`,
    `Conferência financeira · 2025-02: ${species} Devoluções superam as vendas. ${suffix}`]};
  const before=structuredClone(source);
  const view=renderFinancialAlerts({source});
  assert.doesNotMatch(view,/2025-01|espécie|reimporte/);
  assert.match(view,/2025-02: Devoluções superam as vendas/);
  assert.deepEqual(source,before);
});

test('alertas do resultado usam o cenário salvo e incluem despesas superiores à receita',()=>{
  const source={warnings:['Conferência financeira · 2025-01: Saldo negativo nos documentos.']};
  const costs={code:'costs-above-revenue',title:'Custos acima da receita',detail:'2025-01: As despesas superam a receita.'};
  const result={warnings:[costs,costs,{code:'negative-revenue',title:'Receita negativa aceita',detail:'2025-02: Receita negativa.'},
    {code:'icms-sales-base-floor',title:'Base de débito limitada a zero',detail:'Ajuste manual preservado.'},
    {code:'other',title:'Premissa geral',detail:'Fora dos alertas financeiros.'}]},before=structuredClone(result);
  const html=renderFinancialAlerts({source,result});
  assert.match(html,/data-financial-alert-code="costs-above-revenue"/);
  assert.equal((html.match(/2025-01/g)||[]).length,1);assert.match(html,/2025-02/);
  assert.match(html,/data-financial-alert-code="icms-sales-base-floor"/);
  assert.doesNotMatch(html,/Saldo negativo nos documentos|Fora dos alertas financeiros/);
  assert.equal(renderFinancialAlerts({source,result:{warnings:[]}}),'','Um ajuste que corrige o cenário não reutiliza um alerta antigo da fonte.');
  assert.deepEqual(result,before);
});
import {renderRevenueReconciliationEditor} from '../public/simulator-revenue-view.js';

function editorRevenueSource(){
  return {monthlyReports:[{sourceMonth:'2025-01',operationVersion:'NATURE_OPERATIONS_2026_10_V1',
    operationAudit:{grossSalesCents:100000,serviceSalesCents:20000,salesReturnsCents:15000},
    fields:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:85000,serviceRevenueCents:20000}}]};
}

test('editor mostra receita após devoluções e ajuste em separado sem alterar a fonte',()=>{
  const source=editorRevenueSource(),before=structuredClone(source);
  for(const [used,adjusted] of [[105000,'R$ 0,00'],[115000,'R$ 100,00'],[95000,'-R$ 100,00']]){
    const html=renderRevenueReconciliationEditor({source,sourceMonth:'2025-01',scenarioRevenueCents:used});
    assert.match(html,/data-revenue-status="AVAILABLE"/);
    assert(html.includes('data-revenue-value="grossRevenueCents">R$ 1.200,00'));
    assert(html.includes('data-revenue-value="salesReturnsCents">-R$ 150,00'));
    assert(html.includes('data-revenue-value="revenueAfterReturnsCents">R$ 1.050,00'));
    assert(html.includes(`data-revenue-value="manualAdjustmentCents">${adjusted}`));
    assert(html.includes(`data-revenue-value="usedRevenueCents">${(used/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ')}`));
    assert.match(html,/informe as vendas após devoluções/);assert.match(html,/nenhuma devolução será descontada novamente/);assert(!html.includes('<details'));
  }
  assert.deepEqual(source,before);
});

test('editor distingue devolução zero confirmada de origem indisponível e projeção antiga',()=>{
  const source=editorRevenueSource();source.monthlyReports[0].operationAudit.salesReturnsCents=0;source.monthlyReports[0].fields.salesCpfCents=100000;
  const zero=renderRevenueReconciliationEditor({source,sourceMonth:'2025-01',scenarioRevenueCents:120000});
  assert(zero.includes('data-revenue-value="salesReturnsCents">R$ 0,00'));
  for(const input of [{source:null},{source,sourceMonth:'2025-02'},{source,projected:true}]){
    const html=renderRevenueReconciliationEditor({...input,scenarioRevenueCents:120000});
    assert.match(html,/data-revenue-status="UNAVAILABLE"/);
    assert(html.includes('data-revenue-value="grossRevenueCents">—'));
    assert(html.includes('data-revenue-value="salesReturnsCents">—'));
    assert(html.includes('data-revenue-value="manualAdjustmentCents">—'));
    assert(html.includes('data-revenue-value="usedRevenueCents">R$ 1.200,00'));
    assert.match(html,/data-revenue-unavailable/);assert(!html.includes('R$ 0,00'));
  }
});

test('reconciliation presents sales returns separately and does not include them in purchases',()=>{
  const html=renderOperationAudit({grossSalesCents:1_000_000,serviceSalesCents:50_000,salesReturnsCents:100_000,purchaseGoodsCents:300_000,purchaseServicesCents:20_000,excludedSalesCents:90_000,excludedPurchaseCents:10_000,unknownSalesLines:1,unknownPurchaseLines:0,
    natures:[{side:'PURCHASES',natureCode:'1202',operation:'DEVOLUCAO_VENDA',lines:1,sourceCents:100_000,salesCents:0,purchasesCents:0,salesReturnsCents:100_000,excludedCents:0}]});
  assert.match(html,/coluna D \(OPERAÇÃO\)/);
  assert.match(html,/Receita considerada · vendas \+ serviços − devoluções<\/span><strong>R\$\s9\.500,00/);
  assert.match(html,/Compras consideradas · compras \+ serviços<\/span><strong>R\$\s3\.200,00/);
  assert.match(html,/1 linhas de vendas e 0 linhas de compras/);
  assert.match(html,/Devolução de venda/);
  assert.equal(renderOperationAudit(null),'');
});

test('incomplete RBT12 window is explicitly pending and never displayed as zero',()=>{
  const html=renderRbt12Schedule({version:'RBT12_MONTHLY_SECTION_22_V1',complete:false,rows:[
    {sourceMonth:'2025-01',status:'CONFIRMED',rbt12Cents:7_800_000,startMonth:'2024-01',endMonth:'2024-12',missingMonths:[]},
    {sourceMonth:'2025-02',status:'MISSING_MONTHS',rbt12Cents:null,startMonth:'2024-02',endMonth:'2025-01',missingMonths:['2024-02']}
  ]});
  assert.match(html,/R\$\s78\.000,00/);assert.match(html,/Faltam: 02\/2024/);assert.doesNotMatch(html,/R\$\s0,00/);
  assert.match(html,/Uma receita ausente não é tratada como zero/);
  assert.equal(renderRbt12Schedule(null),'');
});

test('RBT12 composition exposes exactly twelve saved monthly revenues, including smaller and external amounts',()=>{
  const extraction=section22Year2025();
  Object.assign(extraction.priorRevenues[0],{internalCents:9,externalCents:11,totalCents:20});
  Object.assign(extraction.priorRevenues[1],{internalCents:1234567,externalCents:0,totalCents:1234567});
  const schedule=buildRbt12Schedule(extraction,['2025-01','2025-02']),before=structuredClone(schedule);
  const html=renderRbt12Schedule(schedule);
  assert.match(html,/sim-rbt12-schedule" open/);assert.match(html,/receita de um mês e a RBT12 usada para a alíquota são valores diferentes/);
  const january=html.split('data-rbt12-window="2025-01"')[1].split('data-rbt12-window="2025-02"')[0];
  assert.match(january,/Conferir 01\/2025 · 12 receitas mensais/);
  assert.match(january,/R\$\s0,09/);assert.match(january,/R\$\s0,11/);assert.match(january,/R\$\s0,20/);assert.match(january,/R\$\s12\.345,67/);
  assert.equal((january.match(/<tr><th scope="row">/g)||[]).length,12);
  assert.match(january,/O mês 01\/2025 não entra na própria RBT12/);
  const annual=(schedule.rows[0].rbt12Cents/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
  assert(january.includes(annual));assert.deepEqual(schedule,before);
});

test('anticipation shows source estimate distinctly from the amount applied by regime and sublimit',()=>{
  const reports=[{sourceMonth:'2025-01',anticipation:{version:'ICMS_ANTICIPATION_V4',issuerUf:'MG',baseCents:320_000,amountCents:23424,eligibleLines:2,pendingLines:0}},
    {sourceMonth:'2025-02',anticipation:{version:'ICMS_ANTICIPATION_V4',issuerUf:'MG',baseCents:0,amountCents:0,eligibleLines:0,pendingLines:1}}];
  const html=renderAnticipationSource({reports,row:reports[1],adjusted:true});
  assert.match(html,/data-anticipation-monthly>Pendente/);assert.match(html,/Estimativa do período importado/);
  assert.match(html,/R\$\s234,24/);assert.match(html,/Simples puro e híbrido/);assert.match(html,/RBT12 isolada não bloqueia/);
  assert.match(html,/Estimativa parcial: 1 linhas aguardam UF/);assert.match(html,/data-anticipation-adjusted/);
  assert.match(html,/compras interestaduais com CPF ou CNPJ válido/);
  assert.match(html,/Somente operações COMPRAS integram a base/);assert.match(html,/prefixo 8000, inclusive com sufixos, ficam fora da antecipação e permanecem nos custos/);
  const v3=renderAnticipationSource({reports:reports.map(row=>({...row,anticipation:{...row.anticipation,version:'ICMS_ANTICIPATION_V3'}}))});
  assert.match(v3,/regra histórica inclui naturezas classificadas como compras ou serviços 8000/);assert.match(v3,/CPF ou CNPJ válido/);
  const cpf=renderAnticipationSource({reports:reports.map(row=>({...row,anticipation:{...row.anticipation,version:'ICMS_ANTICIPATION_V2'}}))});
  assert.match(cpf,/compras interestaduais com CPF\./);assert.doesNotMatch(cpf,/CPF ou CNPJ/);
  const legacy=renderAnticipationSource({reports:reports.map(row=>({...row,anticipation:{...row.anticipation,version:'ICMS_ANTICIPATION_V1'}}))});
  assert.match(legacy,/regra histórica salva/);assert.doesNotMatch(legacy,/compras interestaduais com CPF/);
  assert.equal(renderAnticipationSource({reports:[{sourceMonth:'2025-01'}]}),'');
});

test('full section 2.2 history remains inspectable alongside the PA window',()=>{
  const extraction={...section22Year2025(),companyName:'Empresa <teste>'},before=structuredClone(extraction);
  const html=renderSection22(extraction);
  assert.match(html,/23 receitas mensais extraídas/);assert.match(html,/01\/2024/);assert.match(html,/11\/2025/);
  assert.match(html,/Receitas mensais do quadro 2.2/);assert.match(html,/RBT12 de referência do PA 12\/2025/);
  assert(html.indexOf('data-section22-history')<html.indexOf('sim-extrato-pa'));
  assert.equal((html.match(/data-section22-month=/g)||[]).length,23);
  assert.match(html,/Empresa &lt;teste&gt;/);assert.doesNotMatch(html,/<teste>/);
  assert.equal((html.match(/<th scope="row">/g)||[]).length,36);
  assert.deepEqual(extraction,before);
  const legacy={...extraction};delete legacy.priorRevenues;
  assert.match(renderSection22(legacy),/12 receitas mensais extraídas/);
  assert.match(renderSection22({...extraction,rbt12Cents:extraction.rbt12Cents+1}),/Não foi possível conferir esta leitura salva/);
  assert.equal(renderSection22(null),'');
});

test('conferência de início de atividade mostra abertura, meses reais e RBT12 anualizada sem confundir a soma',()=>{
  const history=[0,100000,200000].map((totalCents,index)=>({month:`2026-${String(8+index).padStart(2,'0')}`,
    period:`${String(8+index).padStart(2,'0')}/2026`,internalCents:totalCents,externalCents:0,totalCents,usedInRbt12:true}));
  const extraction={parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',pa:'11/2026',cnpjBasico:'12345678',
    activityStartDate:'2026-08-15',priorRevenues:history,rbt12Window:history,rbt12Cents:1200000,
    rbt12Basis:{section:'2.2',method:'STARTUP_AVERAGE',months:3,startMonth:'2026-08',endMonth:'2026-10',
      internalCents:300000,externalCents:0,rawTotalCents:300000,totalCents:1200000,annualizationFactor:4,referenceLagMonths:1}};
  const schedule=buildRbt12Schedule(extraction,['2026-09','2026-11']),before=structuredClone(extraction);
  const html=renderSection22(extraction)+renderRbt12Schedule(schedule);
  assert.match(html,/15\/08\/2026/);assert.match(html,/soma ÷ 3 × 12/);
  assert.match(html,/R\$\s3\.000,00/);assert.match(html,/R\$\s12\.000,00/);
  assert.match(html,/meses anteriores à abertura não são exigidos/);
  assert.match(html,/receita declarada zero integram a média/);
  assert.doesNotMatch(html,/Histórico incompleto|Faltam:/);assert.deepEqual(extraction,before);
});

test('primeira faixa de 2027 pode ser exibida sem histórico anterior e sem rótulo de faturamento fictício',()=>{
  const extraction={parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',pa:'03/2027',cnpjBasico:'12345678',
    activityStartDate:'2027-03-02',priorRevenues:[],rbt12Window:[],rbt12Cents:0,
    rbt12Basis:{section:'2.2',method:'STARTUP_FIRST_BAND',months:0,startMonth:null,endMonth:null,
      internalCents:0,externalCents:0,rawTotalCents:0,totalCents:0,annualizationFactor:0,referenceLagMonths:2}};
  const html=renderSection22(extraction)+renderRbt12Schedule(buildRbt12Schedule(extraction,['2027-03']));
  assert.match(html,/1ª faixa do anexo/);assert.match(html,/sem histórico anterior/);
  assert.doesNotMatch(html,/Não foi possível|Faltam:|NaN|undefined/);
});

const difalReports=()=>[1,2].map(month=>({sourceMonth:`2025-0${month}`,month,
  difal:{amountCents:10000*month,eligibleLines:1,pendingLines:0},
  anticipation:{amountCents:3660*month,eligibleLines:1,pendingLines:0}}));
const entryOnlyPolicy=()=>{const policy=defaultDifalPolicy();policy.operations.pure.exit=false;policy.operations.hybrid.exit=false;return policy;};
const sourceView=(direction,policy,reports=difalReports(),extra={})=>buildDifalApplicationView({direction,policy,reports,row:reports[0],rbt12ByMonth:{'2025-01':100000,'2025-02':100000},...extra});

test('direction selection distinguishes absent policy from invalid policy and keeps scenarios independent',()=>{
  assert.equal(difalDirectionSelection(undefined,'exit'),null);
  assert.throws(()=>difalDirectionSelection(null,'exit'));
  assert.throws(()=>difalDirectionSelection(defaultDifalPolicy(),'other'));
  const policy=entryOnlyPolicy();policy.enabled.pure=false;
  assert.deepEqual(difalDirectionSelection(policy,'exit').regimeIds,[]);
  assert.deepEqual(difalDirectionSelection(policy,'entry').regimeIds,['hybrid']);
  const legacy={version:'DIFAL_SCENARIOS_V1',enabled:{pure:false,hybrid:true,presumed:true,actual:true}},before=structuredClone(legacy);
  assert.deepEqual(difalDirectionSelection(legacy,'exit').regimeIds,['hybrid']);
  assert.deepEqual(difalDirectionSelection(legacy,'entry').regimeIds,['hybrid']);
  assert.deepEqual(legacy,before);
});

test('saída permanece desativada com opções antigas marcadas, entrada positiva e origem preservada na auditoria',()=>{
  const policy=defaultDifalPolicy(),reports=difalReports();for(const id of ['pure','hybrid'])policy.operations[id].exit=true;
  const before=structuredClone({policy,reports}),exit=sourceView('exit',policy,reports),entry=sourceView('entry',policy,reports);
  assert.deepEqual(exit.values.map(row=>[row.current,row.total]),[[0,0],[0,0]]);
  assert.deepEqual(entry.values.map(row=>[row.current,row.total]),[[36.6,109.8],[36.6,109.8]]);
  const html=renderDifalAppliedSource({view:exit,sourceHtml:'<strong data-difal-monthly>R$ 100,00</strong><strong data-difal-amount>R$ 300,00</strong>'});
  const [applied,audit]=html.split('<details class="sim-difal-source-audit"');
  assert.match(applied,/data-difal-application-status>Desativado/);assert(applied.includes(OUTGOING_DIFAL_MESSAGE));
  assert.doesNotMatch(applied,/100,00|300,00|Não possui vendas/);
  assert.match(audit,/data-difal-source-monthly>R\$ 100,00/);assert.match(audit,/data-difal-source-amount>R\$ 300,00/);
  assert.deepEqual({policy,reports},before);
});

test('escolhas continuam distinguindo a entrada por regime sem permitir reativar a saída',()=>{
  const policy=defaultDifalPolicy();policy.operations.pure.exit=true;policy.operations.hybrid.entry=false;policy.operations.hybrid.exit=true;
  const exit=sourceView('exit',policy),entry=sourceView('entry',policy);
  assert.deepEqual(exit.values.map(row=>[row.current,row.total]),[[0,0],[0,0]]);
  assert.deepEqual(entry.values.map(row=>[row.current,row.total]),[[36.6,109.8],[0,0]]);
  assert.match(difalApplicationSummary(exit),/R\$\s0,00/);assert.equal(difalApplicationSummary(entry),'Por cenário');
  assert.match(renderDifalAppliedSource({view:exit}),/Saída desativada/);
});

test('saída desativada independe de UF, CPF, estimativa antiga ou falta de estimativa, sem afirmar ausência de vendas',()=>{
  const estimates=[undefined,{version:'DIFAL_ESTIMATE_V5',issuerUf:'MG',amountCents:10000,baseCents:100000,eligibleLines:1,pendingLines:0},
    {version:'DIFAL_ESTIMATE_V5',issuerUf:'',amountCents:0,baseCents:0,eligibleLines:0,pendingLines:2},
    {version:'DIFAL_ESTIMATE_V6',issuerUf:'',amountCents:0,baseCents:0,eligibleLines:0,pendingLines:0}];
  for(const estimate of estimates){
    const reports=difalReports();for(const row of reports)row.difal=estimate;
    const before=structuredClone(reports),view=sourceView('exit',defaultDifalPolicy(),reports),html=renderDifalAppliedSource({view});
    assert.deepEqual(view.values.map(row=>[row.current,row.total,row.pending]),[[0,0,false],[0,0,false]]);
    assert(html.includes(OUTGOING_DIFAL_MESSAGE));assert.doesNotMatch(html,/Não possui vendas|10%|UFs pendentes/);
    assert.deepEqual(reports,before);
  }
});

test('saída opcional usa a fonte da empresa e o aceite de cada regime independentemente da entrada',()=>{
  const policy=defaultDifalPolicy(),reports=difalReports();
  for(const report of reports){
    report.outgoingDifalEligible=true;
    report.difal.version='DIFAL_ESTIMATE_V7';
  }
  policy.enabled.pure=false;
  policy.operations.pure.exit=true;
  const view=()=>sourceView('exit',policy,reports,{outgoingDifalEligible:true});
  const totals=()=>view().values.map(row=>row.total);
  assert.deepEqual(totals(),[0,0],'uma opção de direção antiga não autoriza gerar');
  policy.outgoingChoice='INCLUDE';policy.outgoingRegimes=['presumed'];
  assert.deepEqual(totals(),[300,0]);
  assert.deepEqual(difalDirectionSelection(policy,'exit').regimeIds,['presumed']);
  assert.deepEqual(sourceView('entry',policy,reports).values.map(row=>row.total),[0,109.8]);
  assert.deepEqual(sourceView('exit',policy,reports).values.map(row=>row.total),[0,0],'outra empresa permanece sem saída');
  const html=renderDifalAppliedSource({view:view()});
  assert.match(html,/300,00/);assert.doesNotMatch(html,/data-difal-disabled/);
  assert.deepEqual(sourceView('exit',policy,reports,{outgoingDifalEligible:true,icmsOutside:true}).values.map(row=>row.total),[300,0]);
  reports[1].difal={...reports[1].difal,eligibleLines:0,amountCents:0,pendingLines:1};
  assert.equal(totals()[0],null,'uma UF ausente não vira zero confirmado');
  reports[1].difal.version='DIFAL_ESTIMATE_V6';
  assert.equal(totals()[0],null,'a origem desativada não confirma a estimativa');
  policy.outgoingChoice='EXCLUDE';policy.outgoingRegimes=[];
  assert.deepEqual(totals(),[0,0]);
});

test('histórico real 1.17 mantém saída positiva; marcador de versão nova só explica células capturadas zeradas',()=>{
  const historical=legacyOutgoingDreFixture(),before=structuredClone(historical),policy=defaultDifalPolicy();
  const old=sourceView('exit',policy,[],{snapshot:historical});
  assert(old.values.every(row=>row.current>0&&row.total===3780));assert(!old.outgoingDisabled);
  assert.doesNotMatch(renderDifalAppliedSource({view:old}),/data-difal-disabled/);assert.deepEqual(historical,before);
  const regimes=['pure','hybrid'].map(id=>({id,name:id,available:false,dre:{difal:0}}));
  const snapshot={result:{outgoingDifalDisabled:true,regimes},monthlyDre:{regimes:regimes.map(row=>({id:row.id,rows:[{key:'difal',months:[0]}]}))}};
  const saved=sourceView('exit',policy,[],{snapshot});
  assert(saved.values.every(row=>row.current===0&&row.total===0&&!row.pending));
  assert(renderDifalAppliedSource({view:saved}).includes(OUTGOING_DIFAL_MESSAGE));
  snapshot.result.regimes[0].dre.difal=-100;
  assert(!sourceView('exit',policy,[],{snapshot}).outgoingDisabled,'Uma célula capturada positiva nunca é sobrescrita pela apresentação.');
});

test('RBT12 não bloqueia entrada, somente a escolha de ICMS fora do DAS; saída segue zero e mês ausente não ganha dados',()=>{
  const reports=difalReports(),policy=defaultDifalPolicy();
  for(const outside of [false,true]){
    const extra={row:reports[1],rbt12ByMonth:{'2025-01':100000,'2025-02':3600000},icmsOutside:outside};
    const exit=sourceView('exit',policy,reports,extra),entry=sourceView('entry',policy,reports,extra);
    assert(exit.values.every(row=>row.current===0&&row.total===0&&!row.blocked));
    assert(entry.values.every(row=>row.current===(outside?0:73.2)&&row.total===(outside?0:109.8)&&row.blocked===outside));
  }
  const missing=sourceView('exit',policy,reports,{row:null});
  assert(missing.values.every(row=>row.current===null&&row.total===0));assert.equal(difalApplicationSummary(missing),'Indisponível');
});

test('histórico com regime parcialmente calculado não apresenta a soma parcial de DIFAL como total confirmado',()=>{
  const policy=defaultDifalPolicy();for(const id of ['pure','hybrid'])policy.operations[id].exit=true;
  const regimes=['pure','hybrid'].map(id=>({id,name:id,available:false,status:'Conferir fevereiro',dre:{difal:-100,icmsAnticipation:-36.6},difalApplication:{enabled:true,operations:policy.operations[id]}}));
  const first=regimes.map(row=>({...row,available:true,status:'Disponível',difalApplication:{...row.difalApplication,reason:'ENABLED'}}));
  const second=regimes.map(row=>({...row,dre:{difal:0,icmsAnticipation:0},difalApplication:{...row.difalApplication,blocked:true,reason:'SUBLIMIT'}}));
  const snapshot={draft:{difalPolicy:policy},result:{method:'REPORT_MONTHS_V1',regimes,monthlyResults:[{month:1,sourceMonth:'2025-01',result:{regimes:first}},{month:2,sourceMonth:'2025-02',result:{regimes:second}}]}};
  const original=structuredClone(snapshot);
  for(const direction of ['entry','exit']){
    const available=sourceView(direction,policy,difalReports(),{snapshot});
    assert(available.values.every(row=>row.current>0&&row.total===null&&row.pending));
    const pending=sourceView(direction,policy,difalReports(),{snapshot,monthIndex:1});
    assert(pending.values.every(row=>row.current===null&&row.total===null&&row.pending));
    const html=renderDifalAppliedSource({view:pending,sourceHtml:'<strong>Estimativa original R$ 999,00</strong>'});
    assert.match(html,/Conferir fevereiro/);
    assert.doesNotMatch(html.split('<details class="sim-difal-source-audit"')[0],/999,00/);
  }
  assert.deepEqual(snapshot,original);
  for(const row of [...regimes,...first,...second]){row.dre.difal=0;row.difalApplication.operations.exit=false;}
  const excluded=sourceView('exit',policy,difalReports(),{snapshot,monthIndex:1});
  assert(excluded.values.every(row=>row.current===0&&row.total===0&&row.excluded&&!row.pending));
  const absent=sourceView('exit',policy,difalReports(),{snapshot,monthIndex:2});
  assert(absent.values.every(row=>row.current===null&&row.total===0&&!row.excluded&&!row.pending));
  assert.equal(difalApplicationSummary(absent),'Indisponível');
  assert.match(difalApplicationSummary(absent,'total'),/R\$\s0,00/);
  assert(original.result.regimes.every(row=>row.dre.difal===-100));
});

test('antecipação sem fonte ou totalmente pendente continua indisponível, sem fabricar zero',()=>{
  const reports=difalReports();for(const row of reports)delete row.anticipation;
  assert.equal(difalApplicationSummary(sourceView('entry',defaultDifalPolicy(),reports)),'Indisponível');
  for(const row of reports)row.anticipation={amountCents:0,eligibleLines:0,pendingLines:1};
  const pending=sourceView('entry',defaultDifalPolicy(),reports);
  assert.equal(difalApplicationSummary(pending),'Pendente');assert.equal(difalApplicationSummary(pending,'total'),'Pendente');
  const policy=defaultDifalPolicy();policy.enabled.pure=false;policy.enabled.hybrid=false;
  const off=sourceView('entry',policy,reports);assert(off.values.every(row=>row.current===0&&row.excluded&&!row.pending));
});

test('saved entry-only display reads directional choices and frozen DRE amounts without recalculating',()=>{
  const policy=entryOnlyPolicy(),reports=difalReports();
  const regimes=['pure','hybrid'].map(id=>({id,name:id,dre:{difal:0,icmsAnticipation:-109.8},difalApplication:{enabled:true,operations:policy.operations[id]}}));
  const current=regimes.map(regime=>({...regime,dre:{difal:0,icmsAnticipation:-36.6},difalApplication:{...regime.difalApplication,reason:'ENABLED',blocked:false,message:'Incluído: entrada. Saída não selecionada.'}}));
  const snapshot={draft:{difalPolicy:policy},result:{method:'REPORT_MONTHS_V1',regimes,monthlyResults:[{month:1,sourceMonth:'2025-01',result:{regimes:current}}]}};
  const before=structuredClone(snapshot);reports[0].difal.amountCents=999999;reports[0].anticipation.amountCents=888888;
  const exit=sourceView('exit',defaultDifalPolicy(),reports,{snapshot,rbt12ByMonth:{'2025-01':4000000}});
  const entry=sourceView('entry',defaultDifalPolicy(),reports,{snapshot,rbt12ByMonth:{'2025-01':4000000}});
  assert(exit.values.every(row=>row.excluded));assert.match(renderDifalAppliedSource({view:exit}),/data-difal-application-status>Não incluído/);
  assert.deepEqual(entry.values.map(row=>[row.current,row.total]),[[36.6,109.8],[36.6,109.8]]);
  assert.deepEqual(snapshot,before);
  const absent=sourceView('exit',policy,reports,{snapshot,monthIndex:2});
  assert.deepEqual(absent.values.map(row=>[row.current,row.total,row.excluded]),[[null,0,false],[null,0,false]]);
  for(const row of current)row.difalApplication={...row.difalApplication,reason:'SUBLIMIT',blocked:true};
  const stillOff=sourceView('exit',policy,reports,{snapshot});assert(stillOff.values.every(row=>!row.blocked&&row.excluded));
  for(const id of ['pure','hybrid'])policy.operations[id].exit=true;
  const blocked=sourceView('exit',policy,reports,{snapshot});assert(blocked.values.every(row=>row.blocked&&!row.excluded));
});

test('legacy historical values including other regimes and captured calendar cells remain unchanged',()=>{
  const legacy={version:'DIFAL_SCENARIOS_V1',enabled:{pure:true,hybrid:true,presumed:true,actual:true}};
  const regimes=['pure','hybrid','presumed','actual'].map((id,index)=>({id,name:id,dre:{difal:-(index+1)*120}}));
  const snapshot={draft:{difalPolicy:legacy},result:{regimes},monthlyDre:{regimes:[{id:'pure',rows:[{key:'difal',months:[-999]}]}]}};
  const before=structuredClone(snapshot),view=sourceView('exit',entryOnlyPolicy(),difalReports(),{snapshot});
  assert.deepEqual(view.values.map(row=>[row.id,row.current,row.total]),[['pure',999,120],['hybrid',20,240],['presumed',30,360],['actual',40,480]]);
  assert.deepEqual(snapshot,before);assert(view.historical);assert.equal(difalApplicationSummary(view),'Por cenário');
  delete snapshot.draft.difalPolicy;
  assert.equal(sourceView('exit',entryOnlyPolicy(),difalReports(),{snapshot}).values.length,4);
  for(const regime of snapshot.result.regimes)delete regime.dre.difal;
  assert.equal(sourceView('exit',defaultDifalPolicy(),difalReports(),{snapshot}),null);
});

test('seleção sem Simples informa não aplicável e mantém a estimativa bruta apenas na auditoria',()=>{
  for(const selected of [['presumed'],['actual'],['presumed','actual']]){
    const regimeSelection={version:'REGIME_SELECTION_V1',selected};
    const regimes=selected.map(id=>({id,name:id,available:true,dre:{difal:0,icmsAnticipation:0}}));
    const snapshot={draft:{regimeSelection,difalPolicy:defaultDifalPolicy()},result:{regimeSelection,method:'REPORT_MONTHS_V1',regimes,
      monthlyResults:[{month:1,sourceMonth:'2025-01',result:{regimes}}]}};
    const before=structuredClone(snapshot),reports=difalReports(),sourceBefore=structuredClone(reports);
    for(const direction of ['entry','exit']){
      const prefix=direction==='exit'?'difal':'anticipation',view=sourceView(direction,defaultDifalPolicy(),reports,{snapshot});
      assert.deepEqual(view.values,[]);assert.equal(view.notApplicable,true);assert(view.historical);
      assert.equal(difalApplicationSummary(view),'Não aplicável aos regimes selecionados');
      assert.equal(difalApplicationSummary(view,'total'),'Não aplicável aos regimes selecionados');
      const sourceHtml=`<section id="sim-${prefix}-title"><strong data-${prefix}-monthly>R$ 999,99</strong><strong data-${prefix}-total>R$ 2.999,97</strong></section>`;
      const html=renderDifalAppliedSource({view,sourceHtml}),[display,audit]=html.split('<details class="sim-difal-source-audit"');
      assert.match(display,/Não aplicável aos regimes selecionados/);assert.doesNotMatch(display,/999,99|2\.999,97|R\$/);
      assert.doesNotMatch(html,/-applied-regime=|-applied-month>|-applied-total>/);
      assert(audit.includes(`data-${prefix}-source-monthly>R$ 999,99`));assert(audit.includes(`data-${prefix}-source-total>R$ 2.999,97`));
      assert.doesNotMatch(audit.split('>')[0],/open/);
      assert.match(renderDifalAppliedSource({view,sourceHtml,auditOpen:true}),new RegExp(`data-${prefix}-audit open`));
      assert.doesNotMatch(renderDifalAppliedSource({view}),/<details|Indisponível|R\$/);
    }
    assert.deepEqual(snapshot,before);assert.deepEqual(reports,sourceBefore);
  }
});

test('somente Puro escolhido apresenta suas células salvas sem criar cartão Híbrido nem reapurar DIFAL',()=>{
  const regimeSelection={version:'REGIME_SELECTION_V1',selected:['pure']},policy=defaultDifalPolicy();
  const make=(id,difal,icmsAnticipation)=>({id,name:id==='pure'?'Simples Puro':'Simples Híbrido',available:true,dre:{difal,icmsAnticipation},
    difalApplication:{enabled:true,operations:{entry:true,exit:true},reason:'ENABLED',blocked:false,message:'Decisão capturada.'}});
  const regimes=[make('pure',-123.45,-67.89),make('hybrid',-8888,-7777)];
  const snapshot={draft:{regimeSelection,difalPolicy:policy},result:{method:'REPORT_MONTHS_V1',regimes,
    monthlyResults:[{month:1,sourceMonth:'2025-01',result:{regimes:[make('pure',-23.45,-7.89),make('hybrid',-888,-777)]}}]}};
  const before=structuredClone(snapshot),reports=difalReports();
  for(const [direction,current,total] of [['exit',23.45,123.45],['entry',7.89,67.89]]){
    const view=sourceView(direction,entryOnlyPolicy(),reports,{snapshot,rbt12ByMonth:{'2025-01':9_000_000}});
    assert.deepEqual(view.values.map(row=>[row.id,row.current,row.total]),[['pure',current,total]]);
    assert.equal(view.notApplicable,undefined);
    const html=renderDifalAppliedSource({view});
    assert.match(html,/-applied-regime="pure"/);assert.doesNotMatch(html,/-applied-regime="hybrid"|Simples Híbrido|8888|7777/);
  }
  assert.deepEqual(snapshot,before);
});

test('seleção capturada no resultado prevalece na leitura e a ausência mantém comportamento V2 legado',()=>{
  const policy=defaultDifalPolicy(),regimes=['pure','hybrid','actual'].map(id=>({id,name:id,dre:{difal:-120}}));
  const snapshot={draft:{difalPolicy:policy},result:{regimeSelection:{version:'REGIME_SELECTION_V1',selected:['actual']},regimes}};
  assert.equal(sourceView('exit',policy,difalReports(),{snapshot}).notApplicable,true);
  delete snapshot.result.regimeSelection;
  assert.deepEqual(sourceView('exit',policy,difalReports(),{snapshot}).values.map(row=>row.id),['pure','hybrid']);
  snapshot.engineInput={regimeSelection:{version:'REGIME_SELECTION_V1',selected:['pure']}};
  assert.deepEqual(sourceView('exit',policy,difalReports(),{snapshot}).values.map(row=>row.id),['pure']);
});

test('referência parcial do extrato mostra a soma disponível, meses faltantes e método por competência',()=>{
  const schedule=buildRbt12Schedule(section22(),['2026-01','2026-08']),before=structuredClone(schedule);
  const html=renderRbt12Schedule(schedule);
  assert.match(html,/Histórico incompleto/);
  assert.match(html,/Soma parcial de 5 de 12 meses, sem anualizar/);
  assert.match(html,/Faltam: 01\/2025, 02\/2025, 03\/2025, 04\/2025, 05\/2025, 06\/2025, 07\/2025/);
  assert.match(html,/R\$\s62\.500,00/);
  assert.match(html,/R\$\s150\.000,00/);
  assert.match(html,/Mercado interno/);
  assert.match(html,/data-rbt12-managerial/);
  assert.doesNotMatch(html,/Pendente/);
  assert.deepEqual(schedule,before);
});

test('relatórios sem extrato distinguem mês sem base, receita do mês, janela parcial e zero informado',()=>{
  const reports=[0,0,12345,9].map((salesCpfCents,index)=>({sourceMonth:`2026-0${index+1}`,
    fields:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents,serviceRevenueCents:0}}));
  const schedule=buildSimulationRbt12Schedule(null,reports,{salesMissingMonths:['2026-01']});
  const html=renderRbt12Schedule(schedule);
  assert.match(html,/01\/2026<\/th><td><strong>Pendente/);
  assert.match(html,/02\/2026<\/th><td><strong>R\$\s0,00/);
  assert.match(html,/Receita do próprio mês, sem anualizar/);
  assert.match(html,/Soma parcial de 2 de 12 meses, sem anualizar/);
  assert.match(html,/04\/2026<\/th><td><strong>R\$\s123,45/);
  assert.doesNotMatch(html,/Mercado interno|Mercado externo|NaN|undefined/);
});
