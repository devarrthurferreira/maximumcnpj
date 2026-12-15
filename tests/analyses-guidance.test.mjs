import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNTING_FIELDS,accountingSummary,analysisGuidance,accountingSourceMonths,analysisPeriodFor,scopedAccountingMonths} from '../public/analyses-guidance.js';
globalThis.document={querySelector:()=>({})};
const {renderAnalysisDetail,renderAnalysisList,renderAnalysisGeneration,renderAnalysisVersions,renderFiscalReference}=await import('../public/analyses-view.js');
delete globalThis.document;
import {JAN_SEP_POLICY,analysisMonthsForYear,buildAnalysisPeriod} from '../public/analysis-period.js';
import {buildRbt12Schedule} from '../public/simulator-rbt12.js';

const month=(sourceMonth,values)=>({sourceMonth,...Object.fromEntries(ACCOUNTING_FIELDS.map(([key],index)=>[key,index<5?values[index]:(values.some(Number.isSafeInteger)?0:null)]))});
const readyAnalysis=()=>({
  id:'analysis',fiscal:{status:'COMPLETE',data:{generationId:'generation'}},
  accounting:{status:'COMPLETE',data:{months:[month('2026-08',[0,0,0,0,0])]}},
  readiness:{ready:true,issues:[],months:['2026-08']},currentSimulation:null
});

test('a preferência pelo Real mantém a RBT12 opcional e avisa sobre a nova comparação dos quatro regimes',()=>{
 const analysis=readyAnalysis();
 analysis.config={year:2027,regimeSelection:{version:'REGIME_SELECTION_V1',selected:['actual']}};
 const fiscalDraft={...analysis.fiscal.data,rbt12Source:'NOT_REQUIRED',rbt12:null,rbt12ExtractionId:null,rbt12DocumentId:null};
 const options={analysis,fiscalDraft,canWrite:true,modalKind:'fiscal'};
 const html=renderAnalysisDetail(options);
 assert.match(html,/A nova DRE inclui os quatro regimes, mesmo os desmarcados aqui/);
 assert.match(html,/name="regime" value="actual" checked/);
 assert.doesNotMatch(html,/name="regime" value="(?:pure|hybrid)" checked/);
 for(const id of ['analysis-extrato-manual','analysis-extrato-pdf','analysis-inline-rbt12-pdf'])assert.ok(html.includes(`id="${id}"`));
 assert.match(html,/soma as receitas disponíveis nos relatórios de vendas/);
 assert.doesNotMatch(html,/ficam sem cálculo|compara somente os regimes selecionados/);
 const manual=renderAnalysisDetail({...options,fiscalDraft:{...fiscalDraft,rbt12Source:'MANUAL',rbt12:2000,rbt12ManualConfirmed:true}});
 assert.match(manual,/id="analysis-rbt12"[^>]*value="2000.00"/);
 assert.match(manual,/id="analysis-rbt12-confirm" checked/);
 assert.deepEqual(analysis.config.regimeSelection.selected,['actual']);
});

test('o extrato parcial mostra a soma disponível e as competências faltantes para a simulação',()=>{
 const reference={parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',extractionId:'synthetic-partial',pa:'02/2026',rbt12Cents:100000,
  priorRevenues:[{month:'2026-01',period:'01/2026',internalCents:100000,externalCents:0,totalCents:100000}]};
 const draft={rbt12Source:'SIMPLES_SECTION_22',rbt12ExtractionId:reference.extractionId};
 const html=renderFiscalReference({draft,reference,schedule:buildRbt12Schedule(reference,['2026-02'])});
 assert.match(html,/simulação gerencial soma apenas as receitas disponíveis/);
 assert.match(html,/Soma parcial de 1 de 12 meses/);
 assert.match(html,/Faltam:/);
 assert.match(html,/R\$\s*1.000,00/);
});

test('resumo fiscal distingue primeira faixa legal da referência monetária do primeiro mês',()=>{
 const base={parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',extractionId:'synthetic-reference',cnpjBasico:'12345678',
  companyName:'EMPRESA SINTÉTICA',pa:'01/2027',activityStartDate:'2027-01-31',rbt12Cents:0,priorRevenues:[],rbt12Window:[],
  rbt12Basis:{section:'2.2',method:'STARTUP_FIRST_BAND',months:0,startMonth:null,endMonth:null,internalCents:0,externalCents:0,
   rawTotalCents:0,totalCents:0,annualizationFactor:0,referenceLagMonths:2}};
 const draft={rbt12Source:'SIMPLES_SECTION_22',rbt12ExtractionId:base.extractionId};
 const firstBand=renderFiscalReference({draft,reference:base}).split('<details>')[0];
 assert.match(firstBand,/INÍCIO DE ATIVIDADE · PA 01\/2027/);
 assert.match(firstBand,/<strong>1ª faixa do anexo<\/strong>/);assert.doesNotMatch(firstBand,/<strong>R\$/);
 const currentRevenue={month:'2026-01',period:'01/2026',internalCents:1000000,externalCents:0,totalCents:1000000};
 const first={...base,pa:'01/2026',activityStartDate:'2026-01-31',rbt12Cents:12000000,currentRevenue,rbt12Window:[currentRevenue],
  rbt12Basis:{section:'2.1',method:'STARTUP_FIRST_MONTH',months:1,startMonth:'2026-01',endMonth:'2026-01',internalCents:1000000,
   externalCents:0,rawTotalCents:1000000,totalCents:12000000,annualizationFactor:12,referenceLagMonths:1}};
 const firstMonth=renderFiscalReference({draft,reference:first}).split('<details>')[0];
 assert.match(firstMonth,/QUADRO 2.1 · PRIMEIRO MÊS · PA 01\/2026/);
 assert.match(firstMonth,/<strong>R\$\s*120.000,00<\/strong>/);
});

test('resultado atual não é contado como uma análise pronta para gerar novamente',()=>{
  const analysis=readyAnalysis();
  assert.equal(analysisGuidance(analysis).state,'ready');
  assert.equal(analysisGuidance(analysis).primaryAction.action,'generate');
  analysis.currentSimulation={id:'saved-result',stale:false,legacy:false};
  const current=analysisGuidance(analysis);
  assert.equal(current.state,'current');assert.equal(current.label,'Resultado atual');assert.equal(current.canGenerate,false);
  assert.equal(current.confirmedCount,2);assert.equal(current.primaryAction.action,'result');
  assert.equal(current.primaryAction.href,'/simulator.html?simulation=saved-result&current=1&analysis=analysis');
  analysis.currentSimulation.stale=true;
  const stale=analysisGuidance(analysis);
  assert.equal(stale.state,'ready');assert.equal(stale.canGenerate,true);assert.equal(stale.primaryAction.label,'Atualizar DRE');
});

test('a DRE vigente mantém leitura e atualização explícita separadas',()=>{
  const analysis=readyAnalysis();analysis.currentSimulation={id:'saved-result',stale:false,legacy:false};
  const html=renderAnalysisGeneration({analysis,canWrite:true});
  const button=html.match(/<button[^>]*id="analysis-generate"[^>]*>[^<]*<\/button>/)?.[0];
  assert.match(button,/Atualizar e salvar DRE/);assert.doesNotMatch(button,/disabled|hidden/);
  assert.match(html,/Ver DRE atual/);
  assert.doesNotMatch(renderAnalysisGeneration({analysis,canWrite:false}),/id="analysis-generate"/);
});

test('resumo salvo com resultado corrente mantém ação disponível para conferir os documentos antes de atualizar',()=>{
  const analysis=readyAnalysis();analysis.readiness.verification='SAVED';analysis.currentSimulation={id:'saved-result',stale:false,legacy:false};
  const guidance=analysisGuidance(analysis);assert.equal(guidance.currentResult,true);assert.equal(guidance.canGenerate,false);
  const html=renderAnalysisGeneration({analysis,canWrite:true}),button=html.match(/<button[^>]*id="analysis-generate"[^>]*>[^<]*<\/button>/)?.[0];
  assert.match(button,/Conferir e atualizar DRE/);assert.doesNotMatch(button,/disabled|hidden/);
  const dirty=renderAnalysisGeneration({analysis,canWrite:true,fiscalDirty:true});assert.match(dirty,/id="analysis-generate" disabled/);
  assert.doesNotMatch(renderAnalysisGeneration({analysis,canWrite:false}),/id="analysis-generate"/);
});

test('alterações locais retiram a confirmação do setor e priorizam salvar antes de gerar',()=>{
  const analysis=readyAnalysis();analysis.currentSimulation={id:'saved-result',stale:false};
  const fiscal=analysisGuidance(analysis,{sector:'accounting',fiscalDirty:true});
  assert.equal(fiscal.state,'working');assert.equal(fiscal.confirmedCount,1);assert.equal(fiscal.sectors.fiscal.complete,false);
  assert.equal(fiscal.sectors.accounting.complete,true);assert.equal(fiscal.primaryAction.action,'save-fiscal');assert.equal(fiscal.canGenerate,false);
  const both=analysisGuidance(analysis,{sector:'accounting',fiscalDirty:true,accountingDirty:true});
  assert.equal(both.confirmedCount,0);assert.equal(both.primaryAction.action,'save-accounting');
  const config=analysisGuidance(analysis,{sector:'accounting',configDirty:true,accountingDirty:true});
  assert.equal(config.primaryAction.action,'config');assert.equal(config.confirmedCount,0);assert.equal(config.currentResult,false);
  assert.equal(analysis.fiscal.status,'COMPLETE');assert.equal(analysis.currentSimulation.stale,false);
});

test('colagem ainda não aplicada bloqueia geração sem alterar a confirmação dos dados salvos',()=>{
  const analysis=readyAnalysis();analysis.currentSimulation={id:'saved-result',stale:false};
  const before=structuredClone(analysis),guidance=analysisGuidance(analysis,{sector:'fiscal',pastePending:true});
  assert.equal(guidance.state,'working');assert.equal(guidance.hasUnsavedChanges,true);assert.equal(guidance.canGenerate,false);
  assert.equal(guidance.currentResult,false);assert.equal(guidance.confirmedCount,2);
  assert.equal(guidance.primaryAction.action,'accounting');assert.equal(guidance.primaryAction.label,'Conferir colagem do Contábil');
  assert.equal(guidance.issues[0].code,'UNSAVED_ACCOUNTING_PASTE');assert.equal(guidance.sectors.accounting.dirty,false);
  assert.deepEqual(analysis,before);
});

test('a orientação mantém o bloqueio do servidor e encaminha pendências concretas ao setor correto',()=>{
  const analysis=readyAnalysis();analysis.fiscal.status='DRAFT';analysis.fiscal.data.generationId=null;
  analysis.readiness={ready:false,issues:[
    {code:'FISCAL_NOT_CONFIRMED',sector:'fiscal',message:'Conclua o Fiscal.'},
    {code:'ANALYSIS_FISCAL_INCOMPLETE',sector:'fiscal',message:'Importe as entradas e saídas.'},
    {code:'ACCOUNTING_MONTHS_MISMATCH',sector:'accounting',message:'Confira as competências.'}
  ]};
  const initial=analysisGuidance(analysis);
  assert.equal(initial.primaryAction.action,'import');assert.equal(initial.primaryAction.label,'Adicionar entradas e saídas');
  assert.deepEqual(initial.issues.map(issue=>issue.code),['ANALYSIS_FISCAL_INCOMPLETE','ACCOUNTING_MONTHS_MISMATCH']);
  assert.equal(analysisGuidance(analysis,{sector:'accounting'}).primaryAction.action,'accounting-months');
  analysis.fiscal.data.generationId='generation';analysis.readiness.issues=[{code:'SIMULATOR_INCOMPLETE',sector:'fiscal',message:'Conclua as leituras.'}];
  assert.equal(analysisGuidance(analysis).primaryAction.label,'Retomar documentos fiscais');
  analysis.readiness.issues=[{code:'ANALYSIS_GENERATION_UNAVAILABLE',sector:'fiscal',message:'Prepare uma nova importação.'}];
  assert.equal(analysisGuidance(analysis).primaryAction.action,'import');
  assert.equal(analysisGuidance(analysis).primaryAction.label,'Preparar nova importação');
  analysis.readiness.issues=[{code:'RBT12_MONTHS_MISSING',sector:'fiscal',message:'O extrato não cobre agosto.'}];
  assert.equal(analysisGuidance(analysis).primaryAction.action,'reference');
  analysis.fiscal.status='COMPLETE';analysis.readiness.issues=[];
  assert.equal(analysisGuidance(analysis).state,'working');assert.equal(analysisGuidance(analysis).canGenerate,false);
});

test('subtotal preenchido preserva centavos e distingue campos vazios de zero informado',()=>{
  const input=[month('2026-08',[123456,0,null,null,null])],before=structuredClone(input);
  const summary=accountingSummary(input);
  assert.equal(summary.enteredCents,123456);assert.equal(summary.totalCents,null);assert.equal(summary.complete,false);
  assert.equal(summary.filledFields,4);assert.equal(summary.missingFields,3);assert.equal(summary.completeMonths,0);
  assert.equal(summary.rows[0].enteredCents,123456);assert.equal(summary.rows[0].totalCents,null);
  assert.equal(summary.categories.find(item=>item.key==='rentCents').totalCents,0);
  assert.equal(summary.categories.find(item=>item.key==='cardExpensesCents').enteredCents,null);
  assert.deepEqual(input,before);
});

test('competência ausente é descartada sem inventar despesa zero nem bloquear mês preenchido',()=>{
  const summary=accountingSummary([month('2026-08',[0,0,0,0,0])],['2026-08','2026-09']);
  assert.equal(summary.enteredCents,0);assert.equal(summary.totalCents,0);assert.equal(summary.complete,true);
  assert.equal(summary.completeMonths,1);assert.equal(summary.monthCount,2);assert.equal(summary.missingFields,0);
  assert.deepEqual(summary.excludedMonths,['2026-09']);assert.deepEqual(summary.includedMonths,['2026-08']);
  assert.deepEqual(summary.missingMonths,['2026-09']);
  assert.equal(summary.rows[1].present,false);assert.equal(summary.rows[1].enteredCents,null);assert.equal(summary.rows[1].filledFields,0);
  assert.deepEqual(summary.categories[0].missingMonths,[]);assert.equal(summary.categories[0].totalCents,0);
});

test('nenhuma competência ou nenhum valor não é apresentado como um total zero confirmado',()=>{
  const empty=accountingSummary([]);
  assert.equal(empty.complete,false);assert.equal(empty.enteredCents,null);assert.equal(empty.totalCents,null);assert.equal(empty.monthCount,0);
  const blank=accountingSummary([month('2026-08',[null,null,null,null,null])]);
  assert.equal(blank.enteredCents,null);assert.equal(blank.filledFields,0);assert.equal(blank.missingFields,0);assert.deepEqual(blank.excludedMonths,['2026-08']);assert.equal(blank.complete,false);
  assert.equal(blank.categories.every(category=>category.enteredCents===null),true);
});

test('total completo exige cobertura exata e soma os valores de cada competência sem médias',()=>{
  const input=[month('2026-08',[10001,20000,300,400,0]),month('2026-09',[25000,30000,700,900,50])];
  const summary=accountingSummary(input,['2026-08','2026-09']);
  assert.equal(summary.complete,true);assert.equal(summary.totalCents,87351);assert.equal(summary.missingFields,0);
  assert.equal(summary.completeMonths,2);assert.equal(summary.categories[0].totalCents,35001);
  assert.deepEqual(summary.rows.map(row=>row.totalCents),[30701,56650]);
  const mismatched=accountingSummary(input,['2026-08']);
  assert.equal(mismatched.complete,false);assert.equal(mismatched.totalCents,null);assert.equal(mismatched.enteredCents,87351);
  assert.deepEqual(mismatched.extraMonths,['2026-09']);
});

const fiscalMetadata=(purchasesEnd='2026-09',salesEnd='2026-12')=>({
  _id:'generation',companies:[{clientId:'client',purchaseJobId:'purchase',salesJobId:'sales',
    purchase:{_id:'purchase',clientId:'client',generationId:'generation',status:'COMPLETED',mode:'PURCHASES_V1',reportPeriod:{startMonth:'2026-01',endMonth:purchasesEnd,months:Number(purchasesEnd.slice(5))}},
    sales:{_id:'sales',clientId:'client',generationId:'generation',status:'COMPLETED',mode:'SALES_V1',reportPeriod:{startMonth:'2026-01',endMonth:salesEnd,months:Number(salesEnd.slice(5))}}
  }]
});
const fixedAnalysis=()=>({...readyAnalysis(),clientId:'client',periodPolicy:JAN_SEP_POLICY,readiness:{ready:false,issues:[]}});

test('períodos originais diferentes podem orientar os mesmos nove meses sem confirmar valores',()=>{
  const analysis=fixedAnalysis(),metadata=fiscalMetadata(),before=structuredClone(analysis);
  assert.deepEqual(accountingSourceMonths(analysis,null,metadata),analysisMonthsForYear(2026));
  const period=analysisPeriodFor(analysis,null,metadata);
  assert.equal(period.complete,true);assert.deepEqual(period.excludedMonths,['2026-10','2026-11','2026-12']);
  assert.equal(analysisGuidance(analysis).canGenerate,false);assert.deepEqual(analysis,before);
});

test('cobertura parcial sugere nove campos mas confirma apenas os meses disponíveis',()=>{
  const analysis=fixedAnalysis(),metadata=fiscalMetadata('2026-09','2026-03');
  const period=analysisPeriodFor(analysis,null,metadata);
  assert.equal(period.complete,true);assert.equal(period.includedMonths.length,9);assert.equal(period.missingMonths.length,0);
  assert.deepEqual(period.salesMissingMonths,['2026-04','2026-05','2026-06','2026-07','2026-08','2026-09']);
  assert.deepEqual(accountingSourceMonths(analysis,null,metadata),analysisMonthsForYear(2026));
  assert.equal(accountingSummary([],accountingSourceMonths(analysis,null,metadata)).missingFields,0);
});

test('metadados de outra empresa ou leitura incompleta não definem o período',()=>{
  const analysis=fixedAnalysis(),metadata=fiscalMetadata();
  metadata.companies[0].sales.clientId='another';
  assert.equal(analysisPeriodFor(analysis,null,metadata),null);
  metadata.companies[0].sales.clientId='client';metadata.companies[0].sales.status='PROCESSING';
  assert.equal(analysisPeriodFor(analysis,null,metadata),null);
});

test('resumo contábil de nove meses ignora Q4 e outro ano sem apagar dados salvos',()=>{
  const analysis=fixedAnalysis(),metadata=fiscalMetadata();
  const rows=[...analysisMonthsForYear(2026).map(sourceMonth=>month(sourceMonth,[100,0,0,0,0])),month('2026-10',[999999,null,null,null,null]),month('2025-02',[888888,0,0,0,0])];
  const before=structuredClone(rows),selected=scopedAccountingMonths(analysis,rows,null,metadata);
  const summary=accountingSummary(selected,analysisMonthsForYear(2026));
  assert.equal(summary.complete,true);assert.equal(summary.totalCents,900);assert.equal(selected.length,9);assert.deepEqual(rows,before);
  assert.equal(scopedAccountingMonths(readyAnalysis(),rows),rows);
});

test('período reconciliado prevalece sobre metadados e o ano não é o ano do cenário',()=>{
  const analysis=fixedAnalysis();analysis.config={year:2028};
  const period=buildAnalysisPeriod({startMonth:'2025-01',endMonth:'2025-09',months:9},{startMonth:'2025-01',endMonth:'2025-09',months:9});
  const source={analysisPeriod:period};
  assert.equal(analysisPeriodFor(analysis,source,fiscalMetadata()).sourceYear,2025);
  assert.deepEqual(accountingSourceMonths(analysis,source,fiscalMetadata()),analysisMonthsForYear(2025));
});

test('ano preparado no rascunho prevalece sobre despesas antigas quando o Fiscal ainda não definiu o ano',()=>{
  const analysis=fixedAnalysis();analysis.accounting.data.months=[month('2025-01',[100,0,0,0,0])];
  const draft=analysisMonthsForYear(2026).map(sourceMonth=>month(sourceMonth,[200,0,0,0,0]));
  assert.deepEqual(accountingSourceMonths(analysis,null,null,draft),analysisMonthsForYear(2026));
  assert.deepEqual(accountingSourceMonths(analysis,null,null,[]),[]);
  assert.deepEqual(accountingSourceMonths(analysis,null,null),analysisMonthsForYear(2025));
});


test('meses vazios da grade não bloqueiam o relatório de meses completos e zeros contam como preenchimento',()=>{
  const rows=analysisMonthsForYear(2026).map(id=>month(id,[null,null,null,null,null]));
  rows[1]=month('2026-02',[10001,0,20,0,0]);rows[7]=month('2026-08',[0,0,0,0,0]);
  const result=accountingSummary(rows,analysisMonthsForYear(2026));
  assert.equal(result.complete,true);assert.equal(result.totalCents,10021);assert.equal(result.completeMonths,2);
  assert.equal(result.excludedMonths.length,7);assert.deepEqual(result.includedMonths,['2026-02','2026-08']);
  rows[4]=month('2026-05',[10,null,null,null,null]);
  const partial=accountingSummary(rows,analysisMonthsForYear(2026));
  assert.equal(partial.complete,false);assert.equal(partial.missingFields,4);assert.equal(partial.totalCents,null);
});


test('DRE com um setor exige autorização parcial do servidor e mantém alerta do setor ausente',()=>{
  for(const missing of ['fiscal','accounting']){
    const analysis=readyAnalysis();analysis[missing].status='DRAFT';
    analysis.readiness={ready:false,issues:[{code:missing.toUpperCase()+'_NOT_CONFIRMED',sector:missing,message:'Setor ainda não concluído.'}],partial:{allowed:true,missingSectors:[missing]}};
    const before=structuredClone(analysis),guidance=analysisGuidance(analysis);
    assert.equal(guidance.canGenerate,true);assert.equal(guidance.partialGeneration,true);
    assert.deepEqual(guidance.missingSectors,[missing]);assert.match(guidance.generationWarning,new RegExp(missing==='fiscal'?'Fiscal':'Contábil'));
    assert.match(guidance.generationWarning,/incompleta/);assert.equal(guidance.primaryAction.action,'generate');
    const html=renderAnalysisGeneration({analysis,canWrite:true});
    assert.match(html,/Gerar DRE com aviso/);assert.match(html,/Completar análise/);assert.doesNotMatch(html,/id="analysis-generate" disabled/);
    assert.equal(analysisGuidance(analysis,{accountingDirty:true}).canGenerate,false);
    analysis.readiness.partial.allowed=false;assert.equal(analysisGuidance(analysis).canGenerate,false);
    analysis.readiness.partial.allowed=true;assert.deepEqual(analysis,before);
  }
});

test('metadados parciais inválidos ou ausentes nunca liberam a geração no navegador',()=>{
  for(const partial of [undefined,{allowed:false,missingSectors:['fiscal']},{allowed:true,missingSectors:[]},{allowed:true,missingSectors:['fiscal','accounting']},{allowed:true,missingSectors:['fiscal','fiscal'],fiscalDataUsed:true},{allowed:true,missingSectors:['unknown']}]){
    const analysis=readyAnalysis();analysis.readiness={ready:false,issues:[],partial};
    assert.equal(analysisGuidance(analysis).canGenerate,false);
  }
});

test('Fiscal concluído mas desatualizado permite gerar com dados atuais e aviso de reconfirmação autorizado pelo servidor',()=>{
  const analysis=readyAnalysis();analysis.readiness={ready:false,issues:[{code:'FISCAL_SOURCE_CHANGED',sector:'fiscal',message:'Os arquivos ou as opções fiscais mudaram após a confirmação.'}],partial:{allowed:true,missingSectors:['fiscal'],fiscalDataUsed:true}};
  const before=structuredClone(analysis),guidance=analysisGuidance(analysis);
  assert.equal(guidance.canGenerate,true);assert.equal(guidance.fiscalDataUsed,true);assert.equal(guidance.confirmedCount,1);
  assert.equal(guidance.label,'DRE com Fiscal pendente');assert.match(guidance.generationWarning,/documentos e as opções fiscais atuais/);
  assert.match(guidance.generationWarning,/reconfirmação/);assert.match(guidance.generationConfirmation,/essas pendências/);
  assert.doesNotMatch(guidance.generationWarning,/somente os dados do Contábil|consideradas zero/);
  const html=renderAnalysisGeneration({analysis,canWrite:true});assert.match(html,/Gerar DRE com aviso/);assert.doesNotMatch(html,/id="analysis-generate" disabled/);
  assert.equal(analysisGuidance(analysis,{fiscalDirty:true}).canGenerate,false);assert.deepEqual(analysis,before);
});

test('Fiscal atual disponível e Contábil pendente identificam ambos sem descartar valores fiscais',()=>{
  const analysis=readyAnalysis();analysis.accounting.status='DRAFT';
  analysis.readiness={ready:false,issues:[{code:'FISCAL_SOURCE_CHANGED',sector:'fiscal'},{code:'ACCOUNTING_NOT_CONFIRMED',sector:'accounting'}],partial:{allowed:true,missingSectors:['fiscal','accounting'],fiscalDataUsed:true}};
  const guidance=analysisGuidance(analysis);assert.equal(guidance.canGenerate,true);assert.deepEqual(guidance.missingSectors,['fiscal','accounting']);
  assert.equal(guidance.label,'DRE com setores pendentes');assert.match(guidance.generationWarning,/documentos e as opções fiscais atuais/);
  assert.match(guidance.generationWarning,/Contábil também está pendente/);assert.match(guidance.generationWarning,/despesas serão consideradas zero/);
  assert.doesNotMatch(guidance.generationWarning,/somente os dados do undefined/);
});

test('cards mostram a situação e abrem diretamente cada setor da mesma análise',()=>{
  const analysis=readyAnalysis();analysis.company={name:'Empresa teste',code:'123'};analysis.config={year:2027};
  analysis.fiscal.status='DRAFT';analysis.readiness={ready:false,issues:[{sector:'fiscal',code:'FISCAL_NOT_CONFIRMED'}]};
  const html=renderAnalysisList({items:[analysis],pagination:{page:1,totalPages:1,total:1},search:'',canWrite:true});
  assert.match(html,/data-analysis-card-sector="fiscal"/);assert.match(html,/Preencher Fiscal/);assert.match(html,/Revisar dados/);
  assert.match(html,/href="\/analyses.html\?id=analysis&sector=fiscal"/);assert.match(html,/href="\/analyses.html\?id=analysis&sector=accounting"/);
  assert.match(html,/Conferido/);
});

test('consulta da DRE apresenta somente a última versão e não oferece paginação antiga',()=>{
  const html=renderAnalysisVersions({items:[{id:'old',title:'Antiga'},{id:'latest',title:'Atual'}],currentId:'latest',pagination:{page:1,totalPages:2}});
  assert.match(html,/data-analysis-version="latest"/);assert.doesNotMatch(html,/data-analysis-version="old"/);
  assert.match(html,/Última DRE salva/);assert.doesNotMatch(html,/data-versions-page/);
});
