import {baselineMonth,calculateMonthlySimulation,MONTHLY_MODEL_VERSION} from '../public/simulator-monthly.js';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {presumedBaseEligibility,presumedTaxChange} from '../src/simulation-model-upgrade.ts';
import {buildRbt12Schedule} from '../public/simulator-rbt12.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {planReprocessing,reprocessedSimulationId,SERVICE_REVENUE_MIGRATION_REVISION} from '../src/simulation-reprocessing.ts';
import {annualizeReports,projectDifal,projectScenario} from '../public/simulator-projection.js';
import {calculateSimulation,draftToInput,MODEL_VERSION,defaultDifalPolicy,upgradeDifalPolicy} from '../public/simulator-engine.js';
import {buildMonthlyDre} from '../public/simulator-calendar.js';
import {buildAnalysisPeriod,JAN_SEP_POLICY,JAN_SEP_MODEL_VERSION} from '../public/analysis-period.js';
import {REPROCESS_VERSION} from '../public/simulation-reprocess-contract.js';
import {digest} from '../src/security.ts';
import {section22Year2025} from './fixtures/section22.ts';

function fixture(){
 const fields={salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:15000,purchasesOptantCents:0,purchasesNonOptantCents:1000};
 const source:any={generationId:'10000000-0000-4000-8000-000000000001',clientId:'10000000-0000-4000-8000-000000000002',company:{name:'Sintética',code:'1'},periodBasis:'MANUAL',period:null,fields,
  purchases:{jobId:'10000000-0000-4000-8000-000000000003',totalCents:1000},sales:{jobId:'10000000-0000-4000-8000-000000000004',totalCents:15000,difal:{version:'DIFAL_ESTIMATE_V1',ratePercent:10,issuerUf:'MG',eligibleLines:1,baseCents:10000,amountCents:1000,pendingLines:0}}};
 const original:any={_id:'10000000-0000-4000-8000-000000000005',generationId:source.generationId,clientId:source.clientId,title:'Cenário',source:structuredClone(source),reportMonths:1,periodConfirmed:true,monthlyGroupsUnit:'BRL',
  monthlyGroups:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:160,purchasesOptantCents:0,purchasesNonOptantCents:12},baselineMonthlyGroups:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:150,purchasesOptantCents:0,purchasesNonOptantCents:10},projection:annualizeReports(fields,1),
  draft:{year:2027,salesAnnex:1,serviceAnnex:3,rbt12:100000,values:{serviceRevenue:0,salesRevenue:160,simplePurchases:0,regularPurchases:12,salaries:1,benefits:2,adminExpenses:3,rent:4,cardExpenses:5}},
  rbt12Source:'MANUAL',rbt12Manual:{source:'MANUAL',confirmed:true,rbt12Cents:10000000,confirmedAt:'2026-10-10T12:00:00Z',confirmedBy:{id:'original-user',name:'Origem'}}};
 source.fields={...fields,salesCpfCents:10000,serviceRevenueCents:5000};source.revenueSplit={version:'SALES_SERVICES_V1'};
 Object.defineProperty(source,'monthlyReports',{enumerable:true,get(){const count=original.reportMonths,p=annualizeReports(source.fields,count);return Array.from({length:count},(_,index)=>({sourceMonth:`2025-${String(index+1).padStart(2,'0')}`,month:index+1,fields:Object.fromEntries(Object.entries(source.fields).map(([key,total])=>[key,index<count-1?p.monthlyGroupsCents[key]:Number(total)-p.monthlyGroupsCents[key]*(count-1)])),salesLines:2,purchaseLines:1,anticipation:{...anticipation,pendingLines:0},difal:source.sales.difal?{...source.sales.difal,amountCents:index<count-1?Math.floor(source.sales.difal.amountCents/count):source.sales.difal.amountCents-Math.floor(source.sales.difal.amountCents/count)*(count-1)}:null}));}});
 return {original,source};
}
const currentPolicy = (value:any) => {
  const policy=upgradeDifalPolicy(value);
  return {...policy,operations:{pure:{...policy.operations.pure,exit:false},hybrid:{...policy.operations.hybrid,exit:false}}};
};

const difalPolicy=(enabled:Record<string,boolean>={})=>({version:'DIFAL_SCENARIOS_V1',enabled:{pure:true,hybrid:true,presumed:true,actual:true,...enabled}});
const anticipation={version:'ICMS_ANTICIPATION_V3',ratePercent:7.32,issuerUf:'MG',eligibleLines:0,baseCents:0,amountCents:0,pendingLines:1};

test('excedente trimestral documentado não substitui o critério anual do lote da nova base',()=>{
  // Frozen quarterly and monthly assessments from release 0.63.2, for R$ 1,250,000.01 in March.
  const {draft,rows,result}=JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/lc239-cent-boundary-v20.json.gz',import.meta.url))).toString());
  const original={_id:'published',year:2027,draft,reportMonths:1,source:{monthlyReports:rows},modelVersion:result.version,result};
  const current=calculateMonthlySimulation(draft,rows,rows.map((row:any)=>baselineMonth(row)),'sales').result;
  const candidate={...original,modelVersion:current.version,result:current};
  assert.equal(presumedBaseEligibility(original),'outOfScope');
  assert.equal(presumedBaseEligibility({...original,source:{monthlyReports:[]}}),'unknown');
  assert.equal(result.incomeTaxAssessment.regimes.presumed.periods[0].lc224.excessRevenue,.01);
  assert.equal(presumedTaxChange(original,{...candidate,reportMonths:2}),'unknown');
});

test('lote exige receita documentada superior a R$ 5 milhões no ano e isola o tributo do Presumido',()=>{
  // Frozen output from release 0.64.0 for R$ 5,000,000.01 of actual March sales.
  const {draft,rows,result}=JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/presumed-net-threshold-v21.json.gz',import.meta.url))).toString());
  const original={year:2027,draft,reportMonths:1,source:{monthlyReports:rows},modelVersion:result.version,result};
  const simulate=(rows:any[])=>calculateMonthlySimulation(draft,rows,rows.map(row=>baselineMonth(row)),'sales').result;
  // The final snapshot before the debit-base change (release 0.66.3) uses the same source and draft.
  const archived=JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/presumed-net-threshold-1.27.json.gz',import.meta.url))).toString());
  const candidate={...original,modelVersion:archived.version,result:archived};
  const current=simulate(rows),newDebits={...original,modelVersion:current.version,result:current};
  assert.equal(presumedBaseEligibility(original),'eligible');
  assert.equal(presumedBaseEligibility(candidate),'current');
  assert.equal(presumedBaseEligibility(newDebits),'current');
  assert.equal(presumedTaxChange(candidate,newDebits),'unknown','Os novos débitos não reabrem o lote V22 para DREs com presunção líquida.');
  assert.equal(presumedTaxChange(original,newDebits),'unknown','A nova base de débito altera CBS/IBS além do IRPJ e da CSLL.');
  for(const version of ['1.26.0-quarterly-income-tax-lc239-net-revenue-v1',
    '1.27.0-quarterly-income-tax-available-months-lc239-net-revenue-hybrid-das-v1',
    '1.28.0-quarterly-income-tax-available-months-lc239-net-revenue-hybrid-das-local-tax-before-vat-v1',
    '1.29.0-quarterly-income-tax-lc239-net-revenue-generated-credits-v1',
    '1.29.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-v1',
    '1.30.0-quarterly-income-tax-lc239-net-revenue-generated-credits-cbs-ibs-10-5-v1',
    '1.30.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-v1',
    '1.31.0-quarterly-income-tax-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-v1',
    '1.31.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-v1',
    '1.32.0-quarterly-income-tax-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1',
    '1.32.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1',
    '1.33.0-quarterly-income-tax-lc239-net-revenue-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1']){
    const issued={...candidate,modelVersion:version,result:{...archived,version}};
    assert.equal(presumedBaseEligibility(issued),'current');
    assert.equal(presumedTaxChange(issued,newDebits),'unknown');
  }
  // From 1.33 a Jan–Sep snapshot must have cumulative provisions, even with a single source month.
  const march={startMonth:rows[0].sourceMonth,endMonth:rows[0].sourceMonth,months:1};
  const cumulative=calculateMonthlySimulation(draft,rows,rows.map((row:any)=>baselineMonth(row)),'sales',null,buildAnalysisPeriod(march,march)).result;
  const priorJanSep='1.33.0-quarterly-income-tax-available-months-lc239-net-revenue-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1';
  for(const version of [priorJanSep,JAN_SEP_MODEL_VERSION]){
    const issued={...candidate,modelVersion:version,result:{...cumulative,version}};
    assert.equal(presumedBaseEligibility(issued),'current');
    assert.equal(presumedTaxChange(issued,newDebits),'unknown');
  }
  assert.equal(presumedTaxChange(original,candidate),'changed');
  const upgraded=structuredClone(candidate);
  upgraded.modelVersion='1.32.0-quarterly-income-tax-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1';
  for(const frame of [upgraded.result,...upgraded.result.monthlyResults.map((month:any)=>month.result)]){
    frame.version=upgraded.modelVersion;
    for(const {dre} of frame.regimes){
      dre.cbsGenerated=dre.cbsUsed;
      dre.ibsGenerated=dre.ibsUsed;
    }
  }
  assert.equal(presumedTaxChange(original,upgraded),'changed','Um campo novo com o mesmo crédito reconhecido conserva a elegibilidade anterior.');
  upgraded.result.monthlyResults[0].result.regimes[0].dre.ibsGenerated+=0.01;
  assert.equal(presumedTaxChange(original,upgraded),'unknown','O lote de IRPJ/CSLL preserva a DRE se o crédito reconhecido variar em um centavo.');
  const exact=structuredClone(rows);exact[0].fields.salesCpfCents--;
  assert.equal(presumedBaseEligibility({...newDebits,source:{monthlyReports:exact},result:simulate(exact)}),'outOfScope');
  assert.equal(presumedBaseEligibility({...original,source:{monthlyReports:exact}}),'unknown','O faturamento deve conciliar com os documentos.');
  for(const frame of [result,result.monthlyResults[0].result]){
    const presumed=frame.regimes.find((regime:any)=>regime.id==='presumed');
    presumed.dre.netProfit+=10000;
    assert.equal(presumedTaxChange(original,candidate),'unknown','A variação do lucro deve corresponder ao IRPJ e à CSLL no mês e no consolidado.');
    presumed.dre.netProfit-=10000;
  }
  for(const key of ['cbsDebit','ibsDebit','iss','csll']){
    const other=structuredClone(archived);
    other.monthlyResults[0].result.regimes.find((regime:any)=>regime.id==='actual').dre[key]-=0.01;
    assert.equal(presumedTaxChange(original,{...candidate,result:other}),'unknown',`O lote não pode alterar ${key} do Lucro Real no mês.`);
  }
  // The V22 comparison also protects the DAS cell when an older report includes the hybrid regime.
  const hybridDraft={...draft,rbt12:600000,regimeSelection:{...draft.regimeSelection,selected:['hybrid','presumed','actual']}};
  const hybridResult=calculateMonthlySimulation(hybridDraft,rows,rows.map((row:any)=>baselineMonth(row)),'sales').result;
  const savedWithHybrid=structuredClone(original),proposedWithHybrid=structuredClone(candidate);
  for(const snapshot of [savedWithHybrid,proposedWithHybrid]){
    snapshot.draft=hybridDraft;
    for(const [index,frame] of [snapshot.result,...snapshot.result.monthlyResults.map((row:any)=>row.result)].entries()){
      const sourceFrame=index===0?hybridResult:hybridResult.monthlyResults[index-1].result;
      frame.regimes.unshift(structuredClone(sourceFrame.regimes.find(regime=>regime.id==='hybrid')));
    }
  }
  assert.equal(presumedTaxChange(savedWithHybrid,proposedWithHybrid),'changed');
  proposedWithHybrid.result.regimes.find((regime:any)=>regime.id==='hybrid').dre.das-=0.01;
  assert.equal(presumedTaxChange(savedWithHybrid,proposedWithHybrid),'unknown','O lote V22 não pode substituir o DAS do Híbrido.');
});

test('lote e modelos de receita líquida de IBS/CBS preservam as chaves de revisões anteriores',()=>{
  const workspace='ws',originalId='10000000-0000-4000-8000-000000000005';
  assert.equal(REPROCESS_VERSION,'PRESUMED_NET_REVENUE_2026_12_V22');
  assert.equal(MONTHLY_MODEL_VERSION,MODEL_VERSION);
  assert.equal(JAN_SEP_MODEL_VERSION,'1.35.0-quarterly-income-tax-available-months-lc239-net-revenue-shared-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1');
  for(const [revision,model] of [
    ['QUARTERLY_INCOME_TAX_2026_11_V15','1.20.0-quarterly-income-tax-available-months'],
    ['QUARTERLY_INCOME_TAX_2026_11_V16','1.20.1-quarterly-income-tax-available-months-loss-zero'],
    ['QUARTERLY_INCOME_TAX_2026_11_V17','1.21.0-quarterly-income-tax-available-months-financial'],
    ['ICMS_NFCE_INTERNA_2026_11_V19','1.23.0-quarterly-income-tax-available-months-nfce-interna'],
    ['CBS_IBS_BASE_2026_12_V20','1.24.0-quarterly-income-tax-available-months-cbs-ibs-base'],
    ['LC239_PRESUMED_INCOME_2026_12_V21','1.25.0-quarterly-income-tax-available-months-lc239-v1'],
    ['PRESUMED_NET_REVENUE_2026_12_V22','1.26.0-quarterly-income-tax-available-months-lc239-net-revenue-v1'],
    ['PRESUMED_NET_REVENUE_2026_12_V22','1.27.0-quarterly-income-tax-available-months-lc239-net-revenue-hybrid-das-v1'],
    ['PRESUMED_NET_REVENUE_2026_12_V22','1.28.0-quarterly-income-tax-available-months-lc239-net-revenue-hybrid-das-local-tax-before-vat-v1'],
    ['PRESUMED_NET_REVENUE_2026_12_V22','1.29.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-v1'],
    ['PRESUMED_NET_REVENUE_2026_12_V22','1.30.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-v1'],
    ['PRESUMED_NET_REVENUE_2026_12_V22','1.31.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-v1'],
    ['PRESUMED_NET_REVENUE_2026_12_V22','1.32.0-quarterly-income-tax-available-months-lc239-net-revenue-generated-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1'],
    ['PRESUMED_NET_REVENUE_2026_12_V22','1.33.0-quarterly-income-tax-available-months-lc239-net-revenue-used-credits-cbs-ibs-10-5-startup-cent-reconciliation-v1']
  ]){
    const old=digest(JSON.stringify([workspace,originalId,revision,model]));
    const priorId=`${old.slice(0,8)}-${old.slice(8,12)}-5${old.slice(13,16)}-a${old.slice(17,20)}-${old.slice(20,32)}`;
    assert.notEqual(reprocessedSimulationId(workspace,originalId,JAN_SEP_POLICY),priorId);
  }
  assert.notEqual(reprocessedSimulationId(workspace,originalId,JAN_SEP_POLICY),
    reprocessedSimulationId(workspace,originalId));
});

test('recálculo atualiza política e direções somente na versão vinculada, preservando o original',()=>{
 const {original,source}=fixture();
 assert.deepEqual(planReprocessing(original,source,'ws').input.draft.difalPolicy,defaultDifalPolicy());
 assert.equal(Object.hasOwn(original.draft,'difalPolicy'),false,'O original sem política permanece sem o campo.');
 original.source.difalPolicy={...defaultDifalPolicy(),enabled:{pure:false,hybrid:true,presumed:false,actual:false},
  operations:{pure:{entry:false,exit:false},hybrid:{entry:false,exit:true}}};
 assert.deepEqual(planReprocessing(original,source,'ws').input.draft.difalPolicy,currentPolicy(original.source.difalPolicy),'A revisão conserva entrada e desativa saída, sem modificar a política congelada.');

 original.draft.difalPolicy=difalPolicy({pure:false,presumed:false});
 const before=structuredClone(original),planned=planReprocessing(original,source,'ws');
 assert.deepEqual(planned.input.draft.difalPolicy,currentPolicy(before.draft.difalPolicy));assert.deepEqual(original,before);
 planned.input.draft.difalPolicy.enabled.hybrid=false;
 assert.equal(original.draft.difalPolicy.enabled.hybrid,true,'A revisão não compartilha o objeto de opções do original.');
 for(const invalid of [null,{...difalPolicy(),version:'UNKNOWN'},difalPolicy({pure:'false' as any}),{...difalPolicy(),extra:true}]){
  original.draft.difalPolicy=invalid;
  assert.throws(()=>planReprocessing(original,source,'ws'),(error:any)=>error.code==='REPROCESS_ADJUSTMENT');
 }
});

test('pendências de UF não bloqueiam a revisão; totais e identidade continuam obrigatórios',()=>{
 const {original,source}=fixture();
 original.draft.difalPolicy=difalPolicy({pure:false,hybrid:false,presumed:false,actual:false});
 source.sales.difal.pendingLines=1;
 const current={...source,monthlyReports:source.monthlyReports.map((row:any)=>({...row,anticipation:{...anticipation}}))};
 const before=structuredClone(original);
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'));
 assert.deepEqual(original,before);
 current.monthlyReports[0].difal=null;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'Uma estimativa excluída não exige dados de UF para seu valor.');
 original.draft.difalPolicy.enabled.presumed=true;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'Lucro Presumido legado não habilita DIFAL na revisão atual.');
 original.draft.difalPolicy.enabled.pure=true;
 assert.doesNotThrow(()=>planReprocessing(original,{...current,monthlyReports:current.monthlyReports.map((row:any)=>({...row,anticipation:{...row.anticipation,pendingLines:0}}))},'ws'),'Saída desativada dispensa a estimativa de saída.');
 original.draft.difalPolicy.enabled.pure=false;
 current.monthlyReports[0].difal={...source.sales.difal,pendingLines:0};
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'Lucro Presumido não aplica antecipação de compras.');
 original.draft.difalPolicy.enabled.pure=true;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'UF pendente não bloqueia a DRE.');
 original.draft.rbt12=3_600_000;original.rbt12Manual.rbt12Cents=360_000_000;
 original.draft.difalPolicy.enabled.presumed=false;original.draft.difalPolicy.enabled.hybrid=true;
 current.monthlyReports[0].difal.pendingLines=1;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'UF pendente não bloqueia a DRE.');
 original.draft.difalPolicy.enabled.actual=true;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'UF pendente não bloqueia a DRE.');
 current.purchases={...current.purchases,totalCents:999};
 original.draft.difalPolicy=difalPolicy({pure:false,hybrid:false,presumed:false,actual:false});
 assert.throws(()=>planReprocessing(original,current,'ws'),(error:any)=>error.code==='REPROCESS_SOURCE_TOTAL','Excluir o imposto não dispensa a conciliação das fontes.');
});

test('revisão exige somente a evidência da direção selecionada para Puro ou Híbrido',()=>{
 const {original,source}=fixture();
 const current={...source,monthlyReports:source.monthlyReports.map((row:any)=>({...row,
  difal:{...row.difal,pendingLines:1},anticipation:{...anticipation,pendingLines:0}}))};
 original.draft.difalPolicy={...defaultDifalPolicy(),enabled:{pure:true,hybrid:false,presumed:false,actual:false},
  operations:{pure:{entry:true,exit:false},hybrid:{entry:false,exit:true}}};
 const originalBefore=structuredClone(original);
 const entryPlan=planReprocessing(original,current,'ws');
 assert.deepEqual(entryPlan.input.draft.difalPolicy,currentPolicy(original.draft.difalPolicy));
 assert.deepEqual(original,originalBefore);
 current.monthlyReports[0].difal=null;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'Somente entrada dispensa a estimativa de saída.');
 delete current.monthlyReports[0].anticipation;
 assert.throws(()=>planReprocessing(original,current,'ws'),(error:any)=>error.code==='ANTICIPATION_SOURCE_MISSING');
 current.monthlyReports[0].anticipation={...anticipation};
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'UF pendente não bloqueia a DRE.');
 original.draft.difalPolicy.enabled={pure:false,hybrid:true,presumed:false,actual:false};
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'Saída desativada não exige fonte de imposto.');
 current.monthlyReports[0].difal={...source.sales.difal,pendingLines:0};
 const exitPlan=planReprocessing(original,current,'ws');
 assert.deepEqual(exitPlan.input.draft.difalPolicy.operations,{pure:{entry:true,exit:false},hybrid:{entry:false,exit:false}});
 delete current.monthlyReports[0].anticipation;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'Somente saída dispensa a estimativa de entrada.');
 original.draft.difalPolicy.operations.hybrid.exit=false;
 current.monthlyReports[0].difal=null;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'Nenhuma direção selecionada dispensa ambas as estimativas.');
});

test('RBT12 móvel mantém a estimativa parcial com UF a conferir',()=>{
 const {original,source}=fixture();original.reportMonths=2;
 original.projection=annualizeReports(original.source.fields,2);
 original.baselineMonthlyGroups=Object.fromEntries(Object.entries(original.projection.monthlyGroupsCents).map(([key,value])=>[key,Number(value)/100]));
 original.monthlyGroups={...original.baselineMonthlyGroups};
 original.draft.values.salesRevenue=75;original.draft.values.regularPurchases=5;
 original.draft.difalPolicy=difalPolicy({presumed:false,actual:false});
 original.rbt12Source='SIMPLES_SECTION_22';delete original.rbt12Manual;
 const extraction=section22Year2025();
 extraction.priorRevenues=extraction.priorRevenues.map((row,index)=>({...row,internalCents:index===0?29_999_999:30_000_000,totalCents:index===0?29_999_999:30_000_000}));
 extraction.rbt12Window=extraction.priorRevenues.slice(11);
 extraction.rbt12Cents=extraction.rbt12CalculatedCents=360_000_000;
 extraction.rbt12Basis.internalCents=extraction.rbt12Basis.totalCents=360_000_000;
 original.draft.rbt12=3_600_000;original.rbt12Extraction={id:'10000000-0000-4000-8000-000000000006',...extraction};
 const current={...source,monthlyReports:source.monthlyReports.map((row:any,index:number)=>({...row,
  difal:{...row.difal,pendingLines:index},anticipation:{...anticipation,pendingLines:index}}))};
 const before=structuredClone(original);
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'UF pendente não bloqueia a DRE.');
 current.monthlyReports[1].anticipation.pendingLines=0;
 const planned=planReprocessing(original,current,'ws');
 assert.deepEqual(buildRbt12Schedule(planned.context.rbt12Extraction,current.monthlyReports.map((row:any)=>row.sourceMonth)).rows.map(row=>row.rbt12Cents),[359_999_999,360_000_000]);
 assert.deepEqual(original,before);
 current.monthlyReports[0].difal.pendingLines=1;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'UF de saída não impede a revisão com saída desativada.');
 current.monthlyReports[0].difal.pendingLines=0;current.monthlyReports[0].anticipation.pendingLines=1;
 assert.doesNotThrow(()=>planReprocessing(original,current,'ws'),'UF pendente não bloqueia a DRE.');
});

test('migração preserva deltas e despesas em centavos, separa serviço e não modifica original',()=>{
 const {original,source}=fixture(),before=structuredClone(original),p=planReprocessing(original,source,'ws');
 assert.equal(p.input.monthlyGroups.salesCpfCents,110);assert.equal(p.input.monthlyGroups.purchasesNonOptantCents,12);
 assert.equal(p.input.draft.values.serviceRevenue,50);assert.equal(p.input.draft.values.salesRevenue,110);assert.equal(p.input.draft.values.salaries,1);
 assert.deepEqual(p.context.rbt12Manual,original.rbt12Manual);assert.equal(p.context.rbt12Manual.confirmedBy.id,'original-user');
 assert.equal(p.input.parentSimulationId,original._id);assert.equal(p.alreadyCurrent,false);assert.deepEqual(original,before);
 assert.equal(p.input.simulationId,reprocessedSimulationId('ws',original._id));assert.notEqual(p.input.simulationId,reprocessedSimulationId('other',original._id));
});
test('serviços manuais legados complementam a base importada uma única vez, sem alterar a unidade mensal',()=>{
 for(const months of [1,12])for(const manual of [0,0.03,25,2500.37,30004.44]){
  const {original,source}=fixture(),oldProjection=annualizeReports(original.source.fields,months);
  original.reportMonths=months;original.projection=oldProjection;
  original.baselineMonthlyGroups=Object.fromEntries(Object.entries(oldProjection.monthlyGroupsCents).map(([field,cents])=>[field,Number(cents)/100]));
  original.monthlyGroups={...original.baselineMonthlyGroups,
   salesCpfCents:(oldProjection.monthlyGroupsCents.salesCpfCents+1000)/100,
   purchasesNonOptantCents:(oldProjection.monthlyGroupsCents.purchasesNonOptantCents+200)/100};
  original.draft.values={...original.draft.values,serviceRevenue:manual,salesRevenue:original.monthlyGroups.salesCpfCents,
   regularPurchases:original.monthlyGroups.purchasesNonOptantCents};
  const before=structuredClone(original),p=planReprocessing(original,source,'ws');
  const expected=annualizeReports(source.fields,months),manualCents=Math.round(manual*100);
  assert.equal(Math.round(p.input.draft.values.serviceRevenue*100),expected.monthlyGroupsCents.serviceRevenueCents!+manualCents);
  assert.equal(Math.round(p.input.draft.values.salesRevenue*100),expected.monthlyGroupsCents.salesCpfCents+1000);
  assert.equal(Math.round(p.input.draft.values.serviceRevenue*100)+Math.round(p.input.draft.values.salesRevenue*100),
   Math.round(original.draft.values.serviceRevenue*100)+Math.round(original.draft.values.salesRevenue*100),'A reclassificação preserva a receita combinada, inclusive quando o manual é menor que a base importada.');
  assert.deepEqual(p.context.serviceRevenueMigration,{revision:SERVICE_REVENUE_MIGRATION_REVISION,policy:'ADDITIONAL_TO_REPORT',unit:'CENTS',
   sourceJobId:source.sales.jobId,reportMonths:months,sourceServiceTotalCents:5000,reportMonthlyServiceCents:expected.monthlyGroupsCents.serviceRevenueCents,
   priorMonthlyServiceCents:manualCents,appliedMonthlyServiceCents:expected.monthlyGroupsCents.serviceRevenueCents!+manualCents,
   warning:'Os serviços manuais antigos foram preservados como receita mensal adicional aos serviços do relatório, conforme a orientação do formulário original.'});
  assert.equal(p.input.monthlyInputs.length,months);
  const actualTotal=p.input.monthlyInputs.reduce((sum,row)=>sum+Math.round(row.values.serviceRevenue*100),0);
  assert.equal(actualTotal,source.fields.serviceRevenueCents+manualCents*months);
  assert.deepEqual(original,before);
 }
});
test('cenário já separado mantém o delta de serviços, inclusive ajuste abaixo da base importada',()=>{
 const {original,source}=fixture();original.source=structuredClone(source);
 original.projection=annualizeReports(source.fields,1);original.baselineServiceRevenue=50;
 original.baselineMonthlyGroups.salesCpfCents=100;original.monthlyGroups.salesCpfCents=110;
 original.draft.values.salesRevenue=110;original.draft.values.serviceRevenue=25;
 const p=planReprocessing(original,source,'ws');assert.equal(p.input.draft.values.serviceRevenue,25);
 assert.equal(p.context.serviceRevenueMigration,null);
 original.baselineServiceRevenue=49;
 assert.throws(()=>planReprocessing(original,source,'ws'),(e:any)=>e.code==='REPROCESS_BASELINE');
});
test('contrato de serviços parcial ou desconhecido não é tratado como receita adicional legada',()=>{
 for(const change of [
  (o:any)=>{o.source.revenueSplit={version:'UNKNOWN'};},
  (o:any)=>{o.source.revenueSplit=null;},
  (o:any)=>{o.source.fields.serviceRevenueCents=5000;},
  (o:any)=>{o.source.fields.serviceRevenueCents=0;},
  (o:any)=>{o.baselineServiceRevenue=0;},
  (o:any)=>{o.projection.monthlyGroupsCents.serviceRevenueCents=0;},
 ]){const {original,source}=fixture();change(original);assert.throws(()=>planReprocessing(original,source,'ws'),(e:any)=>e.code==='REPROCESS_SERVICES');}
 const {original,source}=fixture();original.baselineServiceRevenue=null;original.draft.values.serviceRevenue=25;
 assert.equal(planReprocessing(original,source,'ws').input.draft.values.serviceRevenue,75,'Base de serviços nula equivale à ausência no contrato legado.');
});
test('recálculo conserva ajustes de vendas negativos, admite devoluções superiores e emite alertas',()=>{
 for(const priorSales of [0,-25]){
  const {original,source}=fixture();
  original.monthlyGroups.salesCpfCents=priorSales;original.draft.values.salesRevenue=priorSales;
  const before=structuredClone(original),planned=planReprocessing(original,source,'ws');
  assert.equal(planned.input.draft.values.salesRevenue,priorSales-50);
  assert.equal(planned.input.draft.values.serviceRevenue,50);
  const calculated=calculateMonthlySimulation(planned.input.draft,source.monthlyReports,planned.input.monthlyInputs,source.sales.jobId);
  assert.equal(calculated.result.annualRevenue,priorSales);
  assert(calculated.result.warnings.some(warning=>warning.code==='negative-sales'));
  assert(calculated.result.warnings.some(warning=>warning.code==='purchases-above-revenue'));
  assert.equal(calculated.result.warnings.some(warning=>warning.code==='negative-revenue'),priorSales<0);
  assert(calculated.result.regimes.filter(regime=>regime.available).every(regime=>regime.dre.revenue===priorSales&&regime.margin===null));
  assert.deepEqual(original,before);
 }
});

test('totais/baseline divergentes, compras negativas e período trocado não recebem OK',()=>{
 for(const [code,change]of[
  ['REPROCESS_INPUT_TOTAL',(o:any,s:any)=>o.draft.values.salesRevenue=159],
  ['REPROCESS_BASELINE',(o:any,s:any)=>o.baselineMonthlyGroups.salesCpfCents=149],
  ['REPROCESS_ADJUSTMENT',(o:any,s:any)=>{o.monthlyGroups.purchasesNonOptantCents=0;o.draft.values.regularPurchases=0;s.fields.purchasesNonOptantCents=500;}],
  ['REPROCESS_PERIOD',(o:any,s:any)=>{o.reportPeriod={startMonth:'2026-01',endMonth:'2026-01',months:1};s.period={startMonth:'2026-02',endMonth:'2026-02',months:1};}],
  ['RBT12_REQUIRED',(o:any,s:any)=>delete o.rbt12Manual.confirmedBy],
 ]as const){const {original,source}=fixture();change(original,source);assert.throws(()=>planReprocessing(original,source,'ws'),(e:any)=>e.code===code,code);}
});
test('extrato congelado validado é reutilizado sem OCR ou confirmação manual inventada',()=>{
 const {original,source}=fixture();original.rbt12Source='SIMPLES_SECTION_22';delete original.rbt12Manual;
 original.rbt12Extraction={id:'10000000-0000-4000-8000-000000000006',...section22Year2025()};original.draft.rbt12=210000;
 const p=planReprocessing(original,source,'ws');assert.equal(p.input.rbt12ExtractionId,original.rbt12Extraction.id);assert.equal(p.context.rbt12Manual,null);
 assert.equal(p.context.rbt12Extraction.priorRevenues.length,23);
 const schedule=buildRbt12Schedule(p.context.rbt12Extraction,source.monthlyReports.map((row:any)=>row.sourceMonth));
 const computed=calculateMonthlySimulation(p.input.draft,source.monthlyReports,p.input.monthlyInputs,source.sales.jobId,schedule);
 assert.equal(computed.engineInput.months[0].input.rbt12,78000);assert.equal(p.input.draft.rbt12,210000);
 original.rbt12Extraction.rbt12Window[0].totalCents++;assert.throws(()=>planReprocessing(original,source,'ws'),(e:any)=>e.code==='RBT12_EXTRACTION');
});
test('recálculo preserva ausência explícita de RBT12 e rejeita valor ou extrato misturado à opção',()=>{
 const {original,source}=fixture();original.rbt12Source='NOT_PROVIDED';original.draft.rbt12=null;delete original.rbt12Manual;
 original.draft.regimeSelection={version:'REGIME_SELECTION_V1',selected:['pure','hybrid','presumed','actual']};
 const before=structuredClone(original),planned=planReprocessing(original,source,'ws');
 assert.equal(planned.input.rbt12Source,'NOT_PROVIDED');assert.equal(planned.input.draft.rbt12,null);
 assert.equal(planned.context.rbt12Extraction,null);assert.equal(planned.context.rbt12Manual,null);
 const computed=calculateMonthlySimulation(planned.input.draft,source.monthlyReports,planned.input.monthlyInputs,source.sales.jobId);
 assert.deepEqual(computed.result.regimes.map(row=>[row.id,row.available]),[['pure',false],['hybrid',false],['presumed',true],['actual',true]]);
 assert(computed.engineInput.months.every(row=>row.input.rbt12===null));assert.deepEqual(original,before);
 for(const change of [
  (value:any)=>value.draft.rbt12=0,(value:any)=>delete value.draft.rbt12,
  (value:any)=>value.rbt12Extraction={id:'extraction'},(value:any)=>value.rbt12Manual={source:'MANUAL'},
  (value:any)=>value.rbt12Schedule={rows:[]}
 ]){const altered=structuredClone(original);change(altered);assert.throws(()=>planReprocessing(altered,source,'ws'),(error:any)=>error.code==='RBT12_SOURCE');}
 const legacy=structuredClone(original);delete legacy.rbt12Source;delete legacy.draft.rbt12;
 assert.throws(()=>planReprocessing(legacy,source,'ws'),(error:any)=>error.code==='RBT12_REQUIRED',
  'Um histórico antigo sem origem explícita não vira uma simulação sem RBT12 automaticamente.');
});
test('recálculo usa as receitas disponíveis sem completar o histórico ou modificar o snapshot',()=>{
 const {original,source}=fixture();original.rbt12Source='SIMPLES_SECTION_22';delete original.rbt12Manual;original.draft.rbt12=210000;
 original.rbt12Extraction={id:'10000000-0000-4000-8000-000000000006',...section22Year2025()};
 original.rbt12Extraction.priorRevenues.splice(0,1);const before=structuredClone(original);
 const planned=planReprocessing(original,source,'ws');
 const schedule=buildRbt12Schedule(planned.context.rbt12Extraction,['2025-01']);
 assert.equal(schedule.rows[0].status,'PARTIAL');
 assert.equal(schedule.rows[0].rbt12Cents,7700000);
 assert.deepEqual(schedule.rows[0].missingMonths,['2024-01']);
 assert.deepEqual(original,before);
});
test('regra atual exige resultado, motor, projeção e calendário reconciliados, não apenas versão',()=>{
 const {original,source}=fixture();const p=planReprocessing(original,source,'ws');
 const computed=calculateMonthlySimulation(p.input.draft,source.monthlyReports,p.input.monthlyInputs,source.sales.jobId);
 const current:any={...original,source,modelVersion:MONTHLY_MODEL_VERSION,draft:p.input.draft,monthlyGroups:p.input.monthlyGroups,monthlyInputs:p.input.monthlyInputs,
  baselineMonthlyGroups:{...original.baselineMonthlyGroups,salesCpfCents:100},baselineServiceRevenue:50,...computed,
  monthlyDre:buildMonthlyDre(computed.result,2027,original.rbt12Manual)};
 assert.equal(planReprocessing(current,source,'ws').alreadyCurrent,true);
 current.result.regimes[0].dre.netProfit++;assert.equal(planReprocessing(current,source,'ws').alreadyCurrent,false);
});
test('regeneração mantém a redução fiscal e reaplica as referências novas sem mudar a DRE congelada',()=>{
 const {original,source}=fixture();
 original.draft.cbsIbsPercent=40; // Redução de 60%.
 original.engineInput={months:[{input:{rates:{cbs:.0452,ibs:.0004}}}]};
 const captured=structuredClone(original),planned=planReprocessing(original,source,'ws');
 assert.equal(planned.alreadyCurrent,false);
 assert.equal(planned.input.draft.cbsIbsPercent,40);
 const regenerated=calculateMonthlySimulation(planned.input.draft,source.monthlyReports,planned.input.monthlyInputs,source.sales.jobId);
 assert.equal(regenerated.engineInput.months[0].input.rates.cbs,.0416);
 assert.equal(regenerated.engineInput.months[0].input.rates.ibs,.0004);
 assert.equal(regenerated.engineInput.months[0].input.credits.regular.cbsRate,.104);
 assert.equal(regenerated.engineInput.months[0].input.credits.regular.ibsRate,.001);
 assert.deepEqual(original,captured);
});
test('saldo reconstruído diferente é aceito somente com total original auditado',()=>{
 const {original,source}=fixture();source.fields.salesCpfCents=8000;source.sales.totalCents=13000;
 assert.throws(()=>planReprocessing(original,source,'ws'),(e:any)=>e.code==='REPROCESS_SOURCE_TOTAL');
 source.reprocessingSource={originalSalesTotalCents:15000};assert.equal(planReprocessing(original,source,'ws').input.monthlyGroups.salesCpfCents,90);
});

test('revisão de cenário mensal preserva meses distintos mesmo quando o último foi selecionado no formulário',()=>{
 const f=fixture(),fields={...f.source.fields,salesCpfCents:12000,serviceRevenueCents:6000,purchasesNonOptantCents:1200};
 const monthlyReports=[10000,2000].map((sales,index)=>({sourceMonth:`2026-0${index+1}`,month:index+1,salesLines:2,purchaseLines:1,anticipation:{...anticipation,pendingLines:0},
  fields:{...fields,salesCpfCents:sales,serviceRevenueCents:sales/2,purchasesNonOptantCents:sales/10},difal:{...f.source.sales.difal,amountCents:sales/10,baseCents:sales}}));
 const source={...f.source,fields,monthlyReports,purchases:{...f.source.purchases,totalCents:1200},sales:{...f.source.sales,totalCents:18000}};
 const inputs=monthlyReports.map(row=>({sourceMonth:row.sourceMonth,groups:{salesOptantCents:0,salesNonOptantCents:0,salesCpfCents:row.fields.salesCpfCents/100,purchasesOptantCents:0,purchasesNonOptantCents:row.fields.purchasesNonOptantCents/100},values:{serviceRevenue:row.fields.serviceRevenueCents/100,salaries:1,benefits:2,adminExpenses:3,rent:4,cardExpenses:5}}));
 const draft={...f.original.draft,difalPolicy:defaultDifalPolicy(),values:{...inputs[1].values,salesRevenue:20,simplePurchases:0,regularPurchases:2}};
 const computed=calculateMonthlySimulation(draft,monthlyReports,inputs,source.sales.jobId);
 const original={...f.original,source,reportMonths:2,draft,monthlyGroups:inputs[1].groups,baselineMonthlyGroups:inputs[0].groups,baselineServiceRevenue:50,...computed,
  monthlyDre:buildMonthlyDre(computed.result,2027,f.original.rbt12Manual)};
 assert.equal(planReprocessing(original,source,'ws').alreadyCurrent,true);
 const bad=structuredClone(original);bad.monthlyDre.regimes[0].rows[0].months[0]++;
 assert.equal(planReprocessing(bad,source,'ws').alreadyCurrent,false);
});
