import {routeGenerations} from '../src/generation-http.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {digest} from '../src/security.ts';
import {Collection} from 'mongodb';
import {collection,scope,database,closeDatabase} from '../src/store.ts';
import {resetLookupIndexes} from '../src/lookup-db.ts';
import {importCatalog} from '../src/lookup-catalog.ts';
import {attachGenerationPurchase,attachGenerationSale} from '../src/generation-store.ts';
import {uploadLookup,finalizeLookup,processLookup} from '../src/lookup-jobs.ts';
import {openAnalysis,getAnalysis,prepareAnalysisDre,updateAnalysisSector,importAnalysisGeneration,generateAnalysis,analysisVersions} from '../src/analysis-store.ts';
import {getSimulation} from '../src/simulation-history.ts';
import {refreshSimulation,reprocessSimulations,simulationReprocessingStatus} from '../src/simulation-reprocessing.ts';

const code=(value:string)=>(error:any)=>error.code===value;
const row=(sourceMonth:string,salariesCents=10000)=>({sourceMonth,salariesCents,rentCents:0,cardExpensesCents:0,benefitsCents:5000,adminExpensesCents:0,financialExpensesCents:0,financialIncomeCents:0});
test('MongoDB DRE parcial: confirmação, fontes ausentes, dados preservados e última versão',
  {skip:!process.env.MONGODB_URI,timeout:120000},async t=>{
  const oldDb=process.env.MONGODB_DB,oldWs=process.env.WORKSPACE_ID;
  process.env.MONGODB_DB='maximum_partial_'+randomUUID().replaceAll('-','');process.env.WORKSPACE_ID='partial_test';resetLookupIndexes();
  const actor={_id:'operator',role:'operator',name:'Operador sintético',email:'partial@example.test'};
  const admin={...actor,role:'admin'},selection={version:'REGIME_SELECTION_V1',selected:['presumed','actual']};
  let item:any,accountingOnly:any,fullSnapshot:any;
  const patch=async(kind:'fiscal'|'accounting',data:any,complete=true)=>{
    item=(await updateAnalysisSector(actor,item.id,kind,{expectedSectorRevision:item[kind].revision,expectedConfigRevision:item.config.revision,complete,data})).analysis;
  };
  const generate=(missing?:string[])=>generateAnalysis(actor,item.id,{requestId:randomUUID(),expectedRevision:item.revision,...(missing?{confirmedMissingSectors:missing}:{})});
  async function fiscalReports(salesCents=100000){
    const imported=await importAnalysisGeneration(actor,item.id,{expectedSectorRevision:item.fiscal.revision,expectedConfigRevision:item.config.revision});item=imported.analysis;
    for(const [attach,nature,amount] of [[attachGenerationPurchase,'1102',20000],[attachGenerationSale,'5102',salesCents]] as const){
      const {job}=await attach(actor,imported.generationId,{clientId:item.clientId,importId:randomUUID(),fileName:`${nature}.csv`,expectedRows:2});
      await uploadLookup(actor,job._id,{offset:0,rows:['2026-01','2026-03'].map(sourceMonth=>({document:'12345678900',name:'Pessoa sintética',recipientUf:'MG',
        serviceDate:sourceMonth+'-15',natureCode:nature,quantity:'1',totalCents:amount,grossCents:amount,discountCents:0,accessoryCents:0,freightCents:0,abatementCents:0}))});
      await finalizeLookup(actor,job._id);await processLookup(actor,job._id,(async()=>{throw new Error('CPF sintético não consulta provedor.');}) as typeof fetch);
    }
    await patch('fiscal',item.fiscal.data);
  }
  // The frozen outputs were calculated by release 0.63.2 (2dc94f8): R$3m of sales
  // in January and March, R$200 purchases in each, and R$123 salary / R$50 benefits per month.
  async function publishedV20(){
    await fiscalReports(300000000);
    await patch('accounting',{months:['2026-01','2026-02','2026-03'].map(month=>row(month,12300))});
    const current=(await generate()).simulation;
    const archived=JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/lc239-batch-v20.json.gz',import.meta.url))).toString());
    assert.equal(archived.result.annualRevenue,current.result.annualRevenue);
    const originalId=randomUUID(),simulations=await collection('simulations'),analyses=await collection('analyses');
    const stored=await simulations.findOne(scope({_id:current._id}));
    assert.ok(stored);
    await simulations.insertOne({...stored,...archived,_id:originalId});
    await analyses.updateOne(scope({_id:item.id}),{$set:{'currentSimulation.id':originalId,'currentSimulation.modelVersion':archived.modelVersion,'lastGeneration.simulationId':originalId}});
    await simulations.deleteOne(scope({_id:current._id}));
    return getSimulation(originalId);
  }
  try{
    const imported=await importCatalog(admin,[{code:'99801',name:'Empresa Contábil primeiro',uf:'MG'},{code:'99802',name:'Empresa Fiscal primeiro',uf:'MG'}]);
    const [clientId,otherId]=imported.items.map((value:any)=>value.id);
    item=(await openAnalysis(actor,{clientId,year:2027,regimeSelection:selection})).analysis;
    await t.test('nenhum setor concluído bloqueia geração mesmo com confirmação forjada',async()=>{
      assert.equal(item.readiness.partial.allowed,false);await assert.rejects(generate(['fiscal']),code('ANALYSIS_NOT_READY'));
    });
    await t.test('Contábil concluído gera todas as linhas com aviso e sem inventar fontes fiscais',async()=>{
      await patch('accounting',{months:[row('2026-01'),row('2026-03',20000)]});
      assert.deepEqual(item.readiness.partial,{allowed:true,missingSectors:['fiscal']});
      await assert.rejects(generate(),code('ANALYSIS_NOT_READY'));await assert.rejects(generate(['accounting']),code('ANALYSIS_NOT_READY'));
      const generated=await generate(['fiscal']);item=generated.analysis;accountingOnly=generated.simulation;
      assert.equal(item.currentSimulation.stale,false);assert.equal(item.fiscal.status,'DRAFT');assert.equal(item.fiscal.data.generationId,null);
      assert.equal(accountingOnly.generationId,null);assert.equal(accountingOnly.source.sourceKind,'ACCOUNTING_ONLY');
      assert.equal(accountingOnly.source.purchases.jobId,null);assert.equal(accountingOnly.source.sales.jobId,null);
      assert.deepEqual(accountingOnly.analysisPeriod.includedMonths,['2026-01','2026-03']);
      assert.deepEqual(accountingOnly.partialData.missingSectors,['fiscal']);
      assert.ok(accountingOnly.result.warnings.some((value:any)=>value.code==='analysis-partial-sectors'));
      assert.equal(accountingOnly.rbt12Schedule,undefined,'As linhas de apoio do Contábil não são um histórico de vendas.');
      assert.deepEqual(accountingOnly.result.regimes.map((regime:any)=>[regime.id,regime.available]),
        [['pure',false],['hybrid',false],['presumed',true],['actual',true]]);
      assert.equal(accountingOnly.result.simplesDiagnostic.statusCode,'MISSING_RBT12');
      for(const regime of accountingOnly.result.regimes){
        assert.equal(regime.dre.revenue,0);
        if(regime.available){assert.equal(regime.dre.salaries,-300);assert.equal(regime.dre.benefits,-100);}
      }
      assert.equal(await(await collection('generations')).countDocuments(scope({clientId})),0);
      assert.equal(await(await collection('lookupJobs')).countDocuments(scope({clientId})),0);
      assert.deepEqual((await getSimulation(accountingOnly._id)).partialData,accountingOnly.partialData);
      assert.equal((await getAnalysis(item.id)).analysis.currentSimulation!.stale,false);
      assert.equal((await refreshSimulation(actor,accountingOnly._id,{})).simulation._id,accountingOnly._id);
      const reprocessing=await reprocessSimulations(actor,{});assert.equal(reprocessing.total,0,'Sem fontes fiscais, a DRE parcial não entra na fila de recálculo fiscal.');
    });
    await t.test('preencher Fiscal depois preserva Contábil e substitui a DRE parcial',async()=>{
      const accounting=structuredClone(item.accounting.data);await fiscalReports();
      assert.equal(item.readiness.ready,true);assert.deepEqual(item.accounting.data,accounting);
      const opened=await refreshSimulation(actor,accountingOnly._id,{});
      assert.equal(opened.simulation._id,accountingOnly._id);assert.equal(opened.updated,false);
      const updated=await refreshSimulation(actor,accountingOnly._id,{mode:'recalculate'});
      fullSnapshot=updated.simulation;
      const full=await generate();item=full.analysis;
      assert.equal(full.simulation._id,fullSnapshot._id);assert.equal(full.reused,true);
      assert.equal(updated.updated,true);assert.equal(fullSnapshot.result.regimes[0].dre.salaries,-300);
      assert.equal(full.simulation.partialData,undefined);assert.equal(full.simulation.result.annualRevenue,2000);
      assert.deepEqual(item.accounting.data,accounting);assert.equal((await analysisVersions(item.id,1)).pagination.total,1);
      await assert.rejects(getSimulation(accountingOnly._id),code('NOT_FOUND'));
    });
    await t.test('opções fiscais alteradas na mesma revisão permitem gerar com aviso e valores fiscais atuais, sem reconfirmar o setor',async()=>{
      const revision=item.revision,confirmation=structuredClone(item.fiscal.confirmation),accounting=structuredClone(item.accounting.data);
      await(await collection('analyses')).updateOne(scope({_id:item.id}),{$set:{'fiscal.data.cbsIbsPercent':60}});
      const summary=(await getAnalysis(item.id,{summary:true})).analysis;
      assert.equal(summary.readiness.ready,true,'O resumo não compara os arquivos: a geração precisa da conferência completa.');
      item=(await getAnalysis(item.id)).analysis;
      assert.equal(item.revision,revision);assert.equal(item.readiness.ready,false);assert.equal(item.currentSimulation.stale,true);
      assert.ok(item.readiness.issues.some((issue:any)=>issue.code==='FISCAL_SOURCE_CHANGED'));
      assert.deepEqual(item.readiness.partial,{allowed:true,missingSectors:['fiscal'],fiscalDataUsed:true});
      await assert.rejects(generate(),code('ANALYSIS_NOT_READY'));
      await assert.rejects(generate(['accounting']),code('ANALYSIS_NOT_READY'));
      const generated=await generate(['fiscal']);item=generated.analysis;
      assert.notEqual(generated.simulation._id,fullSnapshot._id,'O ID distingue a fonte e a confirmação pendente, mesmo sem nova revisão editável.');
      assert.equal(generated.simulation.result.annualRevenue,2000);assert.equal(generated.simulation.draft.cbsIbsPercent,60);
      assert.equal(generated.simulation.partialData.fiscalDataUsed,true);assert.deepEqual(generated.simulation.partialData.missingSectors,['fiscal']);
      assert.match(generated.simulation.partialData.warning,/documentos e as opções fiscais atuais disponíveis/);
      assert.doesNotMatch(generated.simulation.partialData.warning,/consideradas zero|considerados zero/);
      assert.equal(generated.simulation.analysisEvidence.fiscal.status,'PENDING_CONFIRMATION');
      assert.equal(generated.simulation.source.partialData.fiscalDataUsed,true);
      assert.equal(generated.simulation.result.regimes[0].dre.salaries,-300);
      assert.deepEqual(item.accounting.data,accounting);assert.deepEqual(item.fiscal.confirmation,confirmation);assert.equal(item.fiscal.status,'COMPLETE');
      assert.equal(item.currentSimulation.stale,false);assert.equal((await getAnalysis(item.id)).analysis.currentSimulation!.stale,false);
      const repeated=await generate(['fiscal']);assert.equal(repeated.simulation._id,generated.simulation._id);assert.equal(repeated.reused,true);
      await assert.rejects(getSimulation(fullSnapshot._id),code('NOT_FOUND'));
      assert.equal((await analysisVersions(item.id,1)).pagination.total,1);
    });
    await t.test('Fiscal legível salvo em rascunho mantém receitas e compras na DRE com pendência',async()=>{
      await patch('fiscal',item.fiscal.data,false);
      assert.deepEqual(item.readiness.partial,{allowed:true,missingSectors:['fiscal'],fiscalDataUsed:true});
      const generated=await generate(['fiscal']);item=generated.analysis;
      assert.equal(generated.simulation.result.annualRevenue,2000);assert.equal(generated.simulation.source.purchases.totalCents,40000);
      assert.equal(generated.simulation.partialData.fiscalDataUsed,true);assert.equal(item.fiscal.status,'DRAFT');assert.equal(item.fiscal.confirmation,null);
    });
    await t.test('DRE e simulador preservam valores diferentes por competência',async()=>{
      item=(await openAnalysis(actor,{clientId:otherId,year:2027,regimeSelection:selection})).analysis;
      const accounting={months:[row('2026-01',999999),row('2026-03',5000)]};
      await patch('accounting',accounting,false);await fiscalReports();
      assert.equal(item.readiness.partial.allowed,false);
      await assert.rejects(generate(['accounting']),code('ANALYSIS_NOT_READY'));
      await patch('fiscal',item.fiscal.data,false);
      await assert.rejects(generate(['fiscal','accounting']),code('ANALYSIS_NOT_READY'));
      await patch('fiscal',item.fiscal.data);
      const rev=item.revision;
      await assert.rejects(prepareAnalysisDre(actor,item.id,{expectedRevision:rev-1}),code('ANALYSIS_CONFLICT'));
      item=(await prepareAnalysisDre(actor,item.id,{expectedRevision:rev})).analysis;
      assert.equal(item.accounting.status,'COMPLETE');assert.deepEqual(item.accounting.data,accounting);
      const source:any=await routeGenerations(actor,'GET',new URL('https://test/api/v4/generations/'+item.fiscal.data.generationId+
        '/simulator?periodPolicy=JAN_SEP_V1&includeAccounting=1&clientId='+otherId),{});
      assert.deepEqual(source.savedAccounting.months,accounting.months);
      assert.equal(source.savedAccounting.analysisId,item.id);
      const generated=await generate();
      assert.deepEqual(generated.simulation.monthlyInputs.map((r:any)=>[r.sourceMonth,r.values.salaries]),
        [['2026-01',9999.99],['2026-02',0],['2026-03',50]]);
      assert.deepEqual((await getAnalysis(item.id)).analysis.accounting.data,accounting);
      const changed={months:[row('2026-01',12345),row('2026-03',67890)]};
      await patch('accounting',changed,false);
      const opened=await refreshSimulation(actor,generated.simulation._id,{});
      assert.equal(opened.simulation._id,generated.simulation._id);assert.equal(opened.updated,false);
      const refreshed=await refreshSimulation(actor,generated.simulation._id,{mode:'recalculate'});
      assert.equal(refreshed.updated,true);assert.equal(refreshed.simulation.analysisId,item.id);
      assert.deepEqual(refreshed.simulation.monthlyInputs.map((r:any)=>r.values.salaries),[123.45,0,678.90]);
      assert.equal(refreshed.simulation.result.annualRevenue,2000);
      item=(await getAnalysis(item.id)).analysis;assert.equal(item.accounting.status,'COMPLETE');
      assert.deepEqual(item.accounting.data,changed);
      assert.equal((await refreshSimulation(actor,refreshed.simulation._id,{})).updated,false);
      await patch('accounting',{months:[{...row('2026-01',90000),rentCents:null}]},false);
      assert.equal((await refreshSimulation(actor,refreshed.simulation._id,{})).updated,false);
      await assert.rejects(refreshSimulation(actor,refreshed.simulation._id,{mode:'recalculate'}),code('ANALYSIS_NOT_READY'));
      assert.equal((await getAnalysis(item.id)).analysis.accounting.data.months[0].rentCents,null);
      assert.equal(await(await collection('simulations')).countDocuments(scope({clientId})),1);
    });
    await t.test('Contábil sem lançamento permite a emissão parcial explícita',async()=>{
      await patch('accounting',{months:[]},false);await patch('fiscal',item.fiscal.data,false);
      assert.deepEqual(item.readiness.partial,{allowed:true,missingSectors:['fiscal','accounting'],fiscalDataUsed:true});
      await assert.rejects(generate(['fiscal']),code('ANALYSIS_NOT_READY'));
      const generated=await generate(['fiscal','accounting']);item=generated.analysis;
      assert.deepEqual(generated.simulation.partialData.missingSectors,['fiscal','accounting']);
      await patch('fiscal',item.fiscal.data);
    });
    await t.test('Fiscal marcado concluído com origem inválida não autoriza ignorar erro na fonte',async()=>{
      await(await collection('generations')).deleteOne(scope({_id:item.fiscal.data.generationId}));
      const read=(await getAnalysis(item.id)).analysis;assert.equal(read.readiness.partial.allowed,false);
      await assert.rejects(generate(['accounting']),code('ANALYSIS_NOT_READY'));
    });
    await t.test('o lote preserva a DRE emitida sem Contábil mesmo se os dois setores estão concluídos hoje',async()=>{
      process.env.WORKSPACE_ID='partial_original';
      const catalog=await importCatalog(admin,[{code:'99803',name:'DRE originalmente parcial',uf:'MG'}]);
      item=(await openAnalysis(actor,{clientId:catalog.items[0].id,year:2027,regimeSelection:selection})).analysis;
      await fiscalReports();
      const partial=(await generate(['accounting'])).simulation;
      assert.deepEqual(partial.partialData.missingSectors,['accounting']);
      await patch('accounting',{months:['2026-01','2026-02','2026-03'].map(month=>row(month))});
      assert.equal(item.readiness.ready,true);
      const analyses=await collection('analyses'),simulations=await collection('simulations');
      const before=await analyses.findOne(scope({_id:item.id})),snapshot=await simulations.findOne(scope({_id:partial._id}));
      const batch=await reprocessSimulations(actor,{});
      assert.equal(batch.total,1);
      assert.deepEqual(batch.items.map(({originalId,status,code,childId}:any)=>({originalId,status,code,childId})),
        [{originalId:partial._id,status:'PENDING',code:'REPROCESS_INCOMPLETE',childId:null}]);
      assert.deepEqual(await simulations.findOne(scope({_id:partial._id})),snapshot);
      assert.equal(await simulations.countDocuments(scope({clientId:item.clientId})),1);
      assert.deepEqual(await analyses.findOne(scope({_id:item.id})),before);
    });
    await t.test('a execução verifica a confirmação fiscal novamente se a origem mudou depois do inventário',async t=>{
      process.env.WORKSPACE_ID='partial_execution';
      const catalog=await importCatalog(admin,[{code:'99804',name:'Setor pendente após inventário',uf:'MG'}]);
      item=(await openAnalysis(actor,{clientId:catalog.items[0].id,year:2027,regimeSelection:selection})).analysis;
      const full=await publishedV20();
      assert.equal(full.partialData,undefined);
      const analyses=await collection('analyses'),simulations=await collection('simulations');
      const snapshot=await simulations.findOne(scope({_id:full._id}));
      const claim=Collection.prototype.findOneAndUpdate;
      let changed=false,analysisAfterEdit:any;
      const mock=t.mock.method(Collection.prototype,'findOneAndUpdate',async function(this:Collection,filter:any,update:any,options:any){
        if(!changed && this.collectionName==='simulationReprocessItems' && filter.status==='QUEUED'){
          assert.ok(await this.findOne({...filter,originalId:full._id}),'O item completo precisa ter sido aceito no inventário.');
          await analyses.updateOne(scope({_id:item.id}),{$set:{'fiscal.data.cbsIbsPercent':60}});
          analysisAfterEdit=await analyses.findOne(scope({_id:item.id}));
          changed=true;
        }
        return claim.call(this,filter,update,options);
      });
      try{
        const batch=await reprocessSimulations(actor,{});
        assert.equal(changed,true);
        const current=(await getAnalysis(item.id)).analysis;
        assert.equal(current.fiscal.status,'COMPLETE');
        assert.ok(current.readiness.issues.some((issue:any)=>issue.code==='FISCAL_SOURCE_CHANGED'));
        assert.equal(batch.items[0].originalId,full._id);
        assert.equal(batch.items[0].code,'REPROCESS_INCOMPLETE');
        assert.equal(batch.items[0].status,'PENDING');
        assert.equal(batch.items[0].childId,null);
        assert.deepEqual(await simulations.findOne(scope({_id:full._id})),snapshot);
        assert.equal(await simulations.countDocuments(scope({clientId:item.clientId})),1);
        assert.deepEqual(await analyses.findOne(scope({_id:item.id})),analysisAfterEdit);
      }finally{mock.mock.restore();}
    });
    await t.test('o lote conserva a DRE completa quando o Contábil deixou uma competência fiscal em aberto',async()=>{
      process.env.WORKSPACE_ID='partial_competence';
      const catalog=await importCatalog(admin,[{code:'99806',name:'Competência contábil ausente',uf:'MG'}]);
      item=(await openAnalysis(actor,{clientId:catalog.items[0].id,year:2027,regimeSelection:selection})).analysis;
      const original=await publishedV20();
      await patch('accounting',{months:[row('2026-01')]});
      assert.equal(item.fiscal.status,'COMPLETE');
      assert.equal(item.accounting.status,'COMPLETE');
      const batch=await reprocessSimulations(actor,{});
      assert.equal(batch.items[0].code,'PRESUMED_EVIDENCE_MISSING');
      assert.equal(batch.items[0].childId,null);
      assert.equal((await getAnalysis(item.id)).analysis.currentSimulation!.id,original._id);
      assert.deepEqual((await getSimulation(original._id)).result,original.result);
      assert.equal(await(await collection('simulations')).countDocuments(scope({clientId:item.clientId})),1);
    });
    await t.test('o lote retoma a conferência após a liberação da análise e preserva a DRE com novos débitos e a parcial',async()=>{
      process.env.WORKSPACE_ID='complete_replacement';
      const catalog=await importCatalog(admin,[{code:'99805',name:'DRE completa elegível',uf:'MG'},{code:'99807',name:'DRE parcial preservada',uf:'MG'}]);
      item=(await openAnalysis(actor,{clientId:catalog.items[1].id,year:2027,regimeSelection:selection})).analysis;
      await fiscalReports();
      const partial=(await generate(['accounting'])).simulation;
      const analyses=await collection('analyses'),simulations=await collection('simulations'),receipts=await collection('simulationReprocessItems');
      const protectedDre=await simulations.findOne(scope({_id:partial._id}));
      const protectedAnalysis=await analyses.findOne(scope({_id:partial.analysisId}));
      item=(await openAnalysis(actor,{clientId:catalog.items[0].id,year:2027,regimeSelection:selection})).analysis;
      const original=await publishedV20();
      assert.equal(original.partialData,undefined);
      assert.equal(item.readiness.ready,true);
      const earlier=scope({_id:randomUUID(),batchId:'simulation-reprocessing:'+digest(JSON.stringify([scope().workspaceId,'LC239_PRESUMED_INCOME_2026_12_V21'])),
        originalId:original._id,childId:null,completeOnly:true,status:'OK',code:'LC239_UNCHANGED'});
      await receipts.insertOne(earlier);
      const leaseOwner='outro-processamento',leaseUntil=new Date(Date.now()+60000);
      await analyses.updateOne(scope({_id:item.id}),{$set:{leaseOwner,leaseUntil}});
      const deferred=await reprocessSimulations(actor,{});
      assert.deepEqual(deferred.counts,{queued:1,processing:0,ok:0,pending:1,failed:0});
      assert.equal(deferred.hasMore,true);
      const waiting=await receipts.findOne(scope({originalId:original._id,status:'QUEUED'}));
      assert.equal(waiting?.code,'REPROCESS_BUSY');
      assert.equal(waiting?.childId,null);
      assert.ok(waiting?.retryAt instanceof Date && waiting.retryAt>=leaseUntil);
      const pending=await receipts.findOne(scope({originalId:partial._id}));
      assert.equal(pending?.code,'REPROCESS_INCOMPLETE');
      await reprocessSimulations(actor,{});
      assert.deepEqual(await receipts.findOne(scope({_id:waiting!._id})),waiting,'Chamadas antes do prazo preservam a tentativa agendada.');
      await analyses.updateOne(scope({_id:item.id,leaseOwner}),{$unset:{leaseOwner:'',leaseUntil:''}});
      await receipts.updateOne(scope({originalId:original._id,status:'QUEUED'}),{$set:{retryAt:new Date(0)}});
      const batch=await reprocessSimulations(actor,{});
      assert.deepEqual(batch.counts,{queued:0,processing:0,ok:0,pending:2,failed:0});
      const finished=batch.hasMore?await reprocessSimulations(actor,{}):batch;
      assert.equal(finished.hasMore,false);
      assert.deepEqual(finished.counts,batch.counts);
      const checked=batch.items.find(entry=>entry.originalId===original._id)!;
      assert.equal(checked.code,'PRESUMED_EVIDENCE_MISSING');
      assert.equal(checked.childId,null,'O lote V22 não publica os novos débitos de CBS e IBS.');
      assert.deepEqual(await receipts.findOne(scope({_id:earlier._id})),earlier);
      assert.equal(batch.impact.updated,0);
      assert.deepEqual(await receipts.findOne(scope({originalId:partial._id})),pending);
      assert.deepEqual(await simulations.findOne(scope({_id:partial._id})),protectedDre);
      assert.deepEqual(await analyses.findOne(scope({_id:partial.analysisId})),protectedAnalysis);
      assert.equal((await getAnalysis(item.id)).analysis.currentSimulation!.id,original._id);
      const opened=await refreshSimulation(actor,original._id,{});
      assert.equal(opened.updated,false);
      assert.deepEqual(opened.simulation,original);
      assert.equal(await simulations.countDocuments(scope({clientId:item.clientId})),1);
      assert.deepEqual((await reprocessSimulations(actor,{})).counts,batch.counts);
    });
    await t.test('pendências dos lotes V20 e V21 preservam a original e a filha disponível',async()=>{
      process.env.WORKSPACE_ID='lc239_previous_pending';
      const clients=await importCatalog(admin,['original','filha'].map((kind,index)=>({code:String(99911+index),name:'Pendência da '+kind,uf:'MG'})));
      const previousBatches=['CBS_IBS_BASE_2026_12_V20','LC239_PRESUMED_INCOME_2026_12_V21'].map(version=>'simulation-reprocessing:'+digest(JSON.stringify([scope().workspaceId,version])));
      const simulations=await collection('simulations'),receipts=await collection('simulationReprocessItems'),analyses=await collection('analyses');
      const reasons=new Map<string,string>();
      for(const [index,client] of clients.items.entries()){
        item=(await openAnalysis(actor,{clientId:client.id,year:2027,regimeSelection:selection})).analysis;
        const saved=await publishedV20();
        const message=index===0?'Fiscal aguardando conferência da empresa original.':'A versão recalculada tem competências incompletas.';
        reasons.set(saved._id,message);
        const originalId=index===0?saved._id:randomUUID(),childId=index===0?null:saved._id;
        await receipts.insertOne(scope({_id:randomUUID(),batchId:previousBatches[index],originalId,childId,status:'PENDING',code:'REPROCESS_INCOMPLETE',message}));
      }
      const originals=await simulations.find(scope()).sort({_id:1}).toArray();
      const priorItems=await receipts.find(scope({batchId:{$in:previousBatches}})).sort({_id:1}).toArray();
      const before=await analyses.find(scope()).sort({_id:1}).toArray();
      const batch=await reprocessSimulations(actor,{});
      assert.equal(batch.hasMore,false);
      assert.deepEqual(batch.counts,{queued:0,processing:0,ok:0,pending:2,failed:0});
      assert.deepEqual(batch.items.map(row=>row.originalId).sort(),[...reasons.keys()].sort());
      for(const entry of batch.items){
        assert.equal(entry.code,'REPROCESS_PREVIOUS_PENDING');
        assert.equal(entry.message,reasons.get(entry.originalId));
        assert.equal((await getSimulation(entry.originalId))._id,entry.originalId);
        assert.equal(entry.childId,null);
      }
      assert.deepEqual(await receipts.find(scope({batchId:{$in:previousBatches}})).sort({_id:1}).toArray(),priorItems);
      assert.deepEqual(await simulations.find(scope()).sort({_id:1}).toArray(),originals);
      assert.deepEqual(await analyses.find(scope()).sort({_id:1}).toArray(),before);
    });
    await t.test('abrir a DRE mantém o documento publicado inclusive quando o novo modelo mudaria o imposto',async()=>{
      process.env.WORKSPACE_ID='open_lc239';
      const catalog=await importCatalog(admin,[{code:'99910',name:'Abrir DRE do Lucro Presumido',uf:'MG'}]);
      item=(await openAnalysis(actor,{clientId:catalog.items[0].id,year:2027,regimeSelection:selection})).analysis;
      const original=await publishedV20();
      const receipts=await collection('simulationReprocessItems'),analyses=await collection('analyses'),simulations=await collection('simulations');
      const before=await analyses.findOne(scope({_id:item.id})),frozen=await simulations.findOne(scope({_id:original._id}));
      const batchId='simulation-reprocessing:'+digest(JSON.stringify([scope().workspaceId,'CBS_IBS_BASE_2026_12_V20']));
      for(const receipt of [{originalId:original._id},{originalId:randomUUID(),childId:original._id}]){
        const id=randomUUID();
        await receipts.insertOne(scope({_id:id,batchId,status:'PENDING',...receipt}));
        const opened=await refreshSimulation(actor,original._id,{});
        assert.equal(opened.updated,false);assert.equal(opened.simulation._id,original._id);
        assert.deepEqual(await analyses.findOne(scope({_id:item.id})),before);
        assert.deepEqual(await simulations.findOne(scope({_id:original._id})),frozen);
        assert.equal(await simulations.countDocuments(scope({clientId:item.clientId})),1);
        await receipts.deleteOne(scope({_id:id}));
      }
      const opened=await refreshSimulation(actor,original._id,{});
      assert.equal(opened.updated,false);
      assert.deepEqual(opened.simulation,original);
      assert.deepEqual(await analyses.findOne(scope({_id:item.id})),before);
      assert.deepEqual(await simulations.findOne(scope({_id:original._id})),frozen);
      assert.equal(await simulations.countDocuments(scope({clientId:item.clientId})),1);
    });
    await t.test('concilia os OK antigos pela filha publicada e conserva os valores e vínculos de cada DRE',async()=>{
      process.env.WORKSPACE_ID='reconcile_published';
      const receipts=await collection('simulationReprocessItems'),simulations=await collection('simulations'),analyses=await collection('analyses');
      const catalog=await importCatalog(admin,['parcial','cobertura','completa'].map((kind,index)=>({
        code:String(99900+index),name:'Conciliação '+kind,uf:'MG'
      })));
      const originalIds:string[]=[],children:string[]=[];
      for(const client of catalog.items){
        item=(await openAnalysis(actor,{clientId:client.id,year:2027,regimeSelection:selection})).analysis;
        await fiscalReports();
        const months=['2026-01','2026-02','2026-03'];
        await patch('accounting',{months:months.map(month=>row(month))});
        originalIds.push((await generate()).simulation._id);
        await patch('accounting',{months:months.map(month=>row(month,24900))});
        children.push((await generate()).simulation._id);
      }
      const initial=await reprocessSimulations(actor,{});
      assert.equal(initial.counts.ok,3);
      for(const [index,childId] of children.entries()){
        await receipts.updateOne(scope({originalId:childId}),{$set:{originalId:originalIds[index],childId,code:'UPDATED'}});
      }
      assert.equal(await simulations.countDocuments(scope({_id:{$in:originalIds}})),0,'As originais já deram lugar às filhas.');
      // Reproduce the records from the previous release, which stored an OK
      // receipt even when the published DRE identified provisional values.
      await simulations.updateOne(scope({_id:children[0]}),{$set:{partialData:{status:'INCOMPLETE',missingSectors:['accounting']}}});
      await simulations.updateOne(scope({_id:children[1]}),{$push:{'result.warnings':{code:'partial-fiscal-coverage',severity:'warning'}}});
      await receipts.updateMany(scope({}),{$unset:{completeLedgerReview:''}});
      const savedDres=await simulations.find(scope()).sort({_id:1}).toArray();
      const savedAnalyses=await analyses.find(scope()).sort({_id:1}).toArray();
      const beforeRead=await receipts.find(scope()).sort({_id:1}).toArray();
      const before=await simulationReprocessingStatus();
      assert.equal(before.counts.ok,3);
      assert.equal(before.hasMore,true,'O histórico pode retomar a conferência dos sucessos da versão anterior.');
      assert.deepEqual(await receipts.find(scope()).sort({_id:1}).toArray(),beforeRead,'Consultar o lote não altera os registros.');
      const corrected=await reprocessSimulations(actor,{});
      assert.deepEqual(corrected.counts,{queued:0,processing:0,ok:1,pending:2,failed:0});
      assert.equal(corrected.hasMore,false);
      for(const id of originalIds.slice(0,2)){
        const receipt=corrected.items.find(entry=>entry.originalId===id)!;
        assert.equal(receipt.status,'PENDING');
        assert.equal(receipt.code,'REPROCESS_INCOMPLETE');
        assert.equal(receipt.originalAvailable,false);
        assert.equal(receipt.childId,before.items.find(entry=>entry.originalId===id)!.childId);
      }
      assert.deepEqual(corrected.items.find(entry=>entry.originalId===originalIds[2]),
        before.items.find(entry=>entry.originalId===originalIds[2]),'O sucesso válido continua exatamente como foi publicado.');
      const reviewed=await receipts.find(scope()).sort({_id:1}).toArray();
      const repeat=await reprocessSimulations(actor,{});
      assert.deepEqual(repeat.items,corrected.items);
      assert.deepEqual(await receipts.find(scope()).sort({_id:1}).toArray(),reviewed);
      assert.deepEqual(await simulations.find(scope()).sort({_id:1}).toArray(),savedDres);
      assert.deepEqual(await analyses.find(scope()).sort({_id:1}).toArray(),savedAnalyses);
    });
    await t.test('DRE sem Contábil de abril a setembro recalcula o Presumido com histórico parcial ao atualizar e salvar',async()=>{
      process.env.WORKSPACE_ID='partial_presumed_apr_sep';
      const catalog=await importCatalog(admin,[{code:'99921',name:'Comércio sintético a partir de abril',uf:'MG'}]);
      item=(await openAnalysis(actor,{clientId:catalog.items[0].id,year:2027,regimeSelection:selection})).analysis;
      const linked=await importAnalysisGeneration(actor,item.id,{expectedSectorRevision:item.fiscal.revision,expectedConfigRevision:item.config.revision});
      item=linked.analysis;
      const months=['2026-04','2026-05','2026-06','2026-07','2026-08','2026-09'];
      for(const [attach,natureCode] of [[attachGenerationPurchase,'1102'],[attachGenerationSale,'5102']] as const){
        const {job}=await attach(actor,linked.generationId,{clientId:item.clientId,importId:randomUUID(),fileName:natureCode+'.csv',expectedRows:months.length});
        await uploadLookup(actor,job._id,{offset:0,rows:months.map((month,index)=>{
          const totalCents=natureCode==='1102'?15000000:index<3?45000000:25000000;
          return {document:'12345678900',name:'Pessoa sintética',recipientUf:'MG',serviceDate:month+'-15',natureCode,
            quantity:'1',totalCents,grossCents:totalCents,discountCents:0,accessoryCents:0,freightCents:0,abatementCents:0};
        })});
        await finalizeLookup(actor,job._id);
        await processLookup(actor,job._id,(async()=>{throw new Error('CPF sintético não consulta provedor.');}) as typeof fetch);
      }
      await patch('fiscal',item.fiscal.data);
      const {config,fiscal,accounting}=structuredClone(item);
      assert.deepEqual(item.readiness.partial,{allowed:true,missingSectors:['accounting']});
      await assert.rejects(generate(),code('ANALYSIS_NOT_READY'));
      const original=await generate(['accounting']);
      const checkSnapshot=(snapshot:any)=>{
        assert.deepEqual(snapshot.analysisPeriod.includedMonths,months);
        assert.deepEqual(snapshot.partialData.missingSectors,['accounting']);
        const {result}=snapshot;
        assert.deepEqual(result.regimes.map((r:any)=>[r.id,r.available]),[['pure',true],['hybrid',true],['presumed',true],['actual',true]]);
        assert.ok(result.warnings.some((w:any)=>w.code==='presumed-partial-history'&&w.severity==='warning'));
        assert.ok(result.warnings.some((w:any)=>w.code==='analysis-partial-sectors'));
        const presumed=result.incomeTaxAssessment.regimes.presumed;
        assert.equal(presumed.status,'PROVISIONAL');
        assert.equal(presumed.closure.available,false);
        assert.equal(presumed.closure.taxes,null);
        const quarter=presumed.periods[0];
        assert.equal(quarter.quarter,2);
        assert.equal(quarter.lc224.carryIn,null);
        assert.equal(quarter.lc224.excessRevenue,100000);
        assert.equal(quarter.closure.available,false);
        const dre=result.regimes.find((r:any)=>r.id==='presumed').dre;
        assert.ok(dre.irpj<0&&dre.csll<0);
        for(const month of result.monthlyResults)assert.ok(month.result.regimes.every((r:any)=>r.available));
      };
      checkSnapshot(original.simulation);
      // Reproduce a saved pending column on the same revision, without changing the fiscal reports.
      const simulations=await collection('simulations');
      const saved=await simulations.updateOne(scope({_id:original.simulation._id,'result.regimes.id':'presumed'}),
        {$set:{'result.regimes.$.available':false,'result.regimes.$.status':'Histórico dos trimestres anteriores incompleto'}});
      assert.equal(saved.modifiedCount,1);
      const refresh=()=>generateAnalysis(actor,item.id,{requestId:randomUUID(),expectedRevision:item.revision,confirmedMissingSectors:['accounting'],refreshRegimes:true});
      const refreshed=await refresh();
      assert.notEqual(refreshed.simulation._id,original.simulation._id);
      const snapshot=await getSimulation(refreshed.simulation._id);
      checkSnapshot(snapshot);
      assert.deepEqual(snapshot.result,original.simulation.result);
      assert.deepEqual(snapshot.monthlyDre,original.simulation.monthlyDre);
      assert.equal((await refresh()).simulation._id,snapshot._id);
      const after=(await getAnalysis(item.id)).analysis;
      assert.deepEqual(after.config,config);
      assert.deepEqual(after.fiscal.data,fiscal.data);
      assert.deepEqual(after.accounting.data,accounting.data);
      assert.equal(after.accounting.status,'DRAFT');
      assert.equal(after.currentSimulation!.id,snapshot._id);
      assert.equal(await simulations.countDocuments(scope({clientId:item.clientId})),1);
    });
  }finally{
    await(await database()).dropDatabase();await closeDatabase();resetLookupIndexes();
    if(oldDb===undefined)delete process.env.MONGODB_DB;else process.env.MONGODB_DB=oldDb;
    if(oldWs===undefined)delete process.env.WORKSPACE_ID;else process.env.WORKSPACE_ID=oldWs;
  }
});
