import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {database, collection, scope, closeDatabase} from '../src/store.ts';
import {resetLookupIndexes} from '../src/lookup-db.ts';
import {importCatalog, setServiceRecipients} from '../src/lookup-catalog.ts';
import {applyServiceRecipientDeclaration} from '../src/sales-revenue-kpis.ts';
import {createGeneration, attachGenerationPurchase, attachGenerationSale} from '../src/generation-store.ts';
import {uploadLookup, finalizeLookup} from '../src/lookup-jobs.ts';
import {purchaseSummary, purchaseExport, generationRevenue, revenueExport, reconciledPurchaseData} from '../src/purchase-store.ts';
import {reportRevenueReconciliation} from '../src/report-revenue.ts';
import {routePurchases} from '../src/purchase-http.ts';
import {routeGenerations} from '../src/generation-http.ts';
import {SALES_MODE, PURCHASE_MODE} from '../src/purchase-domain.ts';

test('MongoDB: fechamento bruto menos devoluções usa par exato, preserva arquivos e exporta separado', {skip:!process.env.MONGODB_URI,timeout:120000}, async()=>{
  const oldDb=process.env.MONGODB_DB, oldWorkspace=process.env.WORKSPACE_ID;
  const testDb='max_revenue_'+randomUUID().replaceAll('-','');
  process.env.MONGODB_DB=testDb;process.env.WORKSPACE_ID='revenue_synthetic';resetLookupIndexes();
  const actor={_id:'tester',role:'admin',name:'Teste sintético',email:'test@example.test'};
  const row=(natureCode:string,totalCents:number,serviceDate='2026-08-15')=>({document:'12345678900',name:'Parceiro sintético',quantity:'1',
    natureCode,description:'Descrição preservada',serviceDate,recipientUf:'SP',grossCents:totalCents+1000,discountCents:1100,
    accessoryCents:99000,freightCents:200,abatementCents:100,totalCents});
  try {
    const catalog=await importCatalog(actor,[{code:'986',name:'Empresa sintética A',uf:'MG'},{code:'987',name:'Empresa sintética B',uf:'SP'}]);
    const clientId=catalog.items[0].id, otherClient=catalog.items[1].id;
    const generation=await createGeneration(actor,{generationId:randomUUID(),clientIds:[clientId,otherClient],requiredReports:['PURCHASES','SALES']});
    const purchases=[row('2102',40000),row('1202',15000),row('2102',5000,'2026-09-25'),row('1202',25000,'2026-09-25')];
    const sales=[row('6102',90000),row('5551.003',10000),row('5551',3000),row('5551.001',4000),row('5551.002',5000),row('9000102',20000),row('6202',10000),row('5901',5000),row('6102',100000,'2026-09-02')];
    const purchase=(await attachGenerationPurchase(actor,generation._id,{clientId,importId:randomUUID(),fileName:'compras.csv',expectedRows:purchases.length,issuerUf:'MG'})).job;
    await uploadLookup(actor,purchase._id,{offset:0,rows:purchases});await finalizeLookup(actor,purchase._id);
    const pending=(await purchaseSummary(purchase._id)).revenueReconciliation;
    assert.equal(pending.status,'PENDING');assert.equal(Object.hasOwn(pending,'salesReturnsCents'),false);
    const sale=(await attachGenerationSale(actor,generation._id,{clientId,importId:randomUUID(),fileName:'vendas.csv',expectedRows:sales.length,issuerUf:'MG'})).job;
    await uploadLookup(actor,sale._id,{offset:0,rows:sales});await finalizeLookup(actor,sale._id);
    const jobs=await collection('lookupJobs'),gens=await collection('generations'),lines=await collection('purchaseLines');
    const beforeJobs=await jobs.find(scope({_id:{$in:[purchase._id,sale._id]}})).sort({_id:1}).toArray();
    const beforeLines=await lines.find(scope({jobId:{$in:[purchase._id,sale._id]}})).sort({_id:1}).toArray();
    const summary=await purchaseSummary(sale._id,true,SALES_MODE),closing=summary.revenueReconciliation;
    assert.equal(summary.totals.totalCents,227000);assert.equal(summary.components?.totalCents,247000);
    assert.equal(closing.available,true);assert.equal(closing.version,'REVENUE_RECONCILIATION_V1');
    assert.equal(closing.grossSalesCents,200000);assert.equal(closing.serviceSalesCents,20000);
    assert.equal(closing.grossRevenueCents,220000);assert.equal(closing.salesReturnsCents,40000);assert.equal(closing.revenueAfterReturnsCents,180000);
    assert.deepEqual(closing.monthly.map(month=>month.revenueAfterReturnsCents),[105000,75000]);
    assert.deepEqual([closing.generationId,closing.clientId,closing.purchaseJobId,closing.salesJobId],[generation._id,clientId,purchase._id,sale._id]);
    assert.deepEqual((await purchaseSummary(purchase._id)).revenueReconciliation,closing);
    assert.deepEqual(await generationRevenue(generation._id,clientId),closing);
    assert.deepEqual(await routeGenerations(actor,'GET',new URL(`https://local/api/v4/generations/${generation._id}/revenue?clientId=${clientId}`),{}),closing);
    const fromRoute=await routePurchases(actor,'GET',new URL(`https://local/api/v4/sales/${sale._id}/summary?clientId=${otherClient}`),{});
    assert.deepEqual((fromRoute as any).revenueReconciliation,closing);
    assert.deepEqual(closing.customers?.groups.map(row => [row.key, row.newTotalCents, row.returnsCents, row.totalCents]),
      [['OPTANTE',0,0,0],['NAO_OPTANTE',0,0,0],['CPF',247000,40000,207000]]);
    const simulations = await collection('simulations'), publishedId = randomUUID();
    const published = scope({_id:publishedId, clientId, generationId:generation._id, analysisPublication:'PUBLISHED',
      analysisPeriod:{includedMonths:['2026-08','2026-09']}, annualRevenue:2000,
      source:{purchases:{jobId:purchase._id},sales:{jobId:sale._id},operationAudit:{grossSalesCents:200000,serviceSalesCents:20000,salesReturnsCents:40000}}});
    await simulations.insertOne(published as any);
    const adjusted = (await purchaseSummary(sale._id,true,SALES_MODE)).revenueReconciliation.customers!;
    assert.deepEqual(adjusted, closing.customers);
    assert.equal(adjusted.basis,'NEW_TOTAL_MINUS_SALES_RETURNS_V1');
    assert.equal(adjusted.newTotalCents,summary.components!.totalCents);
    assert.deepEqual(adjusted.monthly.map(row => [row.sourceMonth,row.newTotalCents,row.returnsCents,row.totalCents]),
      [['2026-08',147000,15000,132000],['2026-09',100000,25000,75000]]);
    assert.deepEqual(adjusted.groups.map(row => row.percent),[0,0,100]);
    assert((await revenueExport(sale._id,SALES_MODE)).content.includes('"Total das saídas após devoluções";2470,00;-400,00;2070,00;100,00'));
    // The active statement selects August only and records approved adjustments by customer group.
    const aId=randomUUID(), analysisColl=await collection('analyses');
    await analysisColl.insertOne(scope({_id:aId,clientId,currentSimulation:{id:publishedId,analysisRevision:2}}) as any);
    const groupInputs={salesOptantCents:-8,salesNonOptantCents:12.30,salesCpfCents:1055.71};
    const rows=[{key:'services',annual:200,months:[200]},{key:'revenue',annual:1260.01,months:[1260.01]}];
    await simulations.updateOne(scope({_id:publishedId}),{$set:{analysisId:aId,analysisRevision:2,annualRevenue:1260.01,
      'analysisPeriod.includedMonths':['2026-08'],monthlyGroupsUnit:'BRL',monthlyInputs:[{sourceMonth:'2026-08',groups:groupInputs,values:{serviceRevenue:200}}],
      monthlyDre:{unit:'BRL',months:[{sourceMonth:'2026-08'}],regimes:[{available:true,rows}]},
      'source.operationAudit':{grossSalesCents:100000,serviceSalesCents:20000,salesReturnsCents:15000}}});
    const selected=(await purchaseSummary(sale._id,true,SALES_MODE)).revenueReconciliation.revenueKpis!;
    assert.equal(selected.basis,'PUBLISHED_DRE');assert.deepEqual(selected.monthly.map(m=>m.sourceMonth),['2026-08']);
    assert.deepEqual([selected.newTotalCents,selected.returnsCents,selected.adjustmentCents,selected.totalCents],[120000,15000,21001,126001]);
    assert.deepEqual(selected.groups.map(g=>[g.key,g.totalCents]),[['OPTANTE',-800],['NAO_OPTANTE',1230],['CPF',125571]]);
    assert.equal(selected.groups.reduce((sum,g)=>sum+Math.round(g.percent!*100),0),10000);
    await simulations.updateOne(scope({_id:publishedId}),{$set:{'source.sales.jobId':randomUUID()}});
    const fallback=(await purchaseSummary(sale._id,true,SALES_MODE)).revenueReconciliation.revenueKpis!;
    assert.equal(fallback.basis,'DOCUMENT_REVENUE');assert.equal(fallback.totalCents,180000);
    await analysisColl.deleteOne(scope({_id:aId}));
    await simulations.deleteOne(scope({_id:publishedId}));
    const csv=await revenueExport(sale._id,SALES_MODE);
    assert(csv.content.includes('"Receita bruta (vendas + serviços)";2200,00'));
    assert(csv.content.includes('"Receita após devoluções";1800,00'));
    assert(csv.content.includes('"(-) Devoluções de venda no relatório de compras";-400,00'));
    assert(csv.content.includes('"2026-08";1000,00;200,00;1200,00;-150,00;1050,00'));
    assert(!csv.content.includes("'-150,00"));assert(!csv.content.includes("'-400,00"));
    assert.equal(csv.content.match(/"Receita após devoluções";/g)?.length,1);
    const routeCsv=await routePurchases(actor,'POST',new URL(`https://local/api/v4/sales/${sale._id}/revenue-csv`),{clientId:otherClient,salesReturnsCents:0});
    assert.deepEqual(routeCsv,csv);
    const originalCsv=await purchaseExport(sale._id,'ALL',1,SALES_MODE);
    assert.equal(originalCsv.content.trim().split('\r\n').length,sales.length+1);
    assert(!originalCsv.content.includes('Fechamento da receita'));
    for (const code of ['5551.001','5551.002','5551.003']) assert(originalCsv.content.includes('"'+code+'"'));
    assert.deepEqual(await jobs.find(scope({_id:{$in:[purchase._id,sale._id]}})).sort({_id:1}).toArray(),beforeJobs);
    assert.deepEqual(await lines.find(scope({jobId:{$in:[purchase._id,sale._id]}})).sort({_id:1}).toArray(),beforeLines);
    await jobs.updateOne(scope({_id:sale._id}),{$set:{clientName:'=HYPERLINK("https://example.test")'}});
    const escaped=await revenueExport(sale._id,SALES_MODE);
    assert(escaped.content.includes('"Empresa";"\'=HYPERLINK(""https://example.test"")"'));
    assert(escaped.content.includes('"(-) Devoluções de venda no relatório de compras";-400,00'));
    await jobs.updateOne(scope({_id:sale._id}),{$set:{clientName:summary.job.clientName}});
    // Frozen legacy recheck: a lineage alone is not a recorded purchases/sales pair.
    const {generationId:oldGeneration,...oldSale}=beforeJobs.find(job=>job._id===sale._id)!;
    const repeated={...oldSale,_id:randomUUID(),repeatedFrom:sale._id};
    await jobs.insertOne(repeated);
    await lines.insertMany(beforeLines.filter(line=>line.jobId===sale._id).map(line=>({...line,_id:`${repeated._id}:${line.index}`,jobId:repeated._id})));
    assert.equal((await purchaseSummary(repeated._id,true,SALES_MODE)).revenueReconciliation.status,'UNAVAILABLE');
    assert.equal((await generationRevenue(generation._id,otherClient)).status,'PENDING');

    // An old completed report can be viewed without borrowing the current pair.
    const current=await gens.findOne(scope({_id:generation._id})),replacement=randomUUID();
    await gens.updateOne(scope({_id:generation._id}),{$set:{'companies.0.salesJobId':replacement},$push:{'companies.0.salesJobIds':replacement}});
    assert.equal((await purchaseSummary(sale._id,true,SALES_MODE)).revenueReconciliation.status,'UNAVAILABLE');
    await gens.replaceOne(scope({_id:generation._id}),current!);
    await jobs.updateOne(scope({_id:purchase._id}),{$set:{clientId:otherClient}});
    await assert.rejects(purchaseSummary(sale._id,true,SALES_MODE),(error:any)=>error.code==='GENERATION_INCONSISTENT');
    await jobs.updateOne(scope({_id:purchase._id}),{$set:{clientId}});
    await gens.updateOne(scope({_id:generation._id}),{$push:{'companies.1.purchaseJobIds':purchase._id}});
    await assert.rejects(generationRevenue(generation._id,clientId),(error:any)=>error.code==='GENERATION_INCONSISTENT');
    await gens.replaceOne(scope({_id:generation._id}),current!);
    await assert.rejects(reportRevenueReconciliation({rows:[],statuses:new Map(),summary:{...summary,job:{...summary.job,workspaceId:'foreign'}}},(id,mode)=>reconciledPurchaseData(id,true,mode)),
      (error:any)=>error.code==='GENERATION_INCONSISTENT');

    // Legacy missing evidence is not confirmed as zero and never mutates the import.
    await jobs.updateOne(scope({_id:purchase._id}),{$unset:{operationVersion:'',anticipationVersion:'',reportPeriod:''}});
    await lines.updateMany(scope({jobId:purchase._id}),{$unset:{natureCode:'',serviceDate:''}});
    const legacy=(await purchaseSummary(sale._id,true,SALES_MODE)).revenueReconciliation;
    assert.equal(legacy.available,false);assert.equal(Object.hasOwn(legacy,'salesReturnsCents'),false);
  } finally {
    const disposable=await database();assert.equal(disposable.databaseName,testDb);await disposable.dropDatabase();await closeDatabase();resetLookupIndexes();
    if(oldDb===undefined)delete process.env.MONGODB_DB;else process.env.MONGODB_DB=oldDb;
    if(oldWorkspace===undefined)delete process.env.WORKSPACE_ID;else process.env.WORKSPACE_ID=oldWorkspace;
  }
});

test('a DRE vigente de serviços fornece o total por competência e preserva o saldo dos documentos', {skip:!process.env.MONGODB_URI}, async()=>{
  const originalDb=process.env.MONGODB_DB, originalWorkspace=process.env.WORKSPACE_ID;
  const disposable='revenue_services_'+randomUUID().replaceAll('-','');
  process.env.MONGODB_DB=disposable;process.env.WORKSPACE_ID='service_statement_test';resetLookupIndexes();
  const actor={_id:'tester',role:'admin',name:'Teste',email:'test@example.test'};
  const row=(natureCode:string,totalCents:number,serviceDate:string)=>({document:'12345678900',name:'Documento sintético',quantity:'1',
    natureCode,description:'Lançamento sintético',serviceDate,grossCents:totalCents,discountCents:0,
    accessoryCents:0,freightCents:0,abatementCents:0,totalCents});
  try {
    const catalog=await importCatalog(actor,[{code:'998',name:'Serviços sintéticos',uf:'MG'}]);
    const clientId=catalog.items[0].id;
    const gen=await createGeneration(actor,{generationId:randomUUID(),clientIds:[clientId],requiredReports:['PURCHASES','SALES']});
    const docs=[row('8000',5000,'2026-08-08'),row('8000',3000,'2026-09-01')];
    const incoming=[row('2102',5000,'2026-08-08'),row('1202',700,'2026-09-01')];
    const input={clientId,expectedRows:2,issuerUf:'MG'};
    const sale=(await attachGenerationSale(actor,gen._id,{...input,importId:randomUUID(),fileName:'saidas.csv'})).job;
    const purchase=(await attachGenerationPurchase(actor,gen._id,{...input,importId:randomUUID(),fileName:'entradas.csv'})).job;
    for (const [job,rows] of [[sale,docs],[purchase,incoming]] as const) {
      await uploadLookup(actor,job._id,{offset:0,rows});await finalizeLookup(actor,job._id);
    }
    const months=['2026-08','2026-09'], analysisId=randomUUID(), id=randomUUID();
    const statements=await collection('simulations'), analyses=await collection('analyses');
    const rows=['services','revenue'].map(key=>({key,annual:1000.01,months:[321.12,678.89]}));
    const saved=scope({_id:id,analysisId,analysisRevision:3,analysisPublication:'PUBLISHED',clientId,generationId:gen._id,
      analysisPeriod:{includedMonths:months},annualRevenue:1000.01,monthlyDre:{unit:'BRL',months:months.map(sourceMonth=>({sourceMonth})),
        regimes:[{available:true,rows},{available:true,rows}]},source:{purchases:{jobId:purchase._id},sales:{jobId:sale._id},
          operationAudit:{grossSalesCents:0,serviceSalesCents:0,salesReturnsCents:700}}});
    await statements.insertOne(saved as any);
    const closing=async()=>(await purchaseSummary(sale._id,true,SALES_MODE)).revenueReconciliation;
    assert.equal((await closing()).publishedServiceRevenue,undefined);
    await analyses.insertOne(scope({_id:analysisId,clientId,currentSimulation:{id,analysisRevision:3}}) as any);
    const actual=await closing();
    assert.deepEqual(actual.publishedServiceRevenue,{simulationId:id,totalCents:100001,onlyNature8000:true,
      monthly:[{sourceMonth:'2026-08',totalCents:32112},{sourceMonth:'2026-09',totalCents:67889}]});
    assert.equal(actual.customers?.totalCents,7300);assert.equal(actual.salesReturnsCents,700);
    assert.equal((await generationRevenue(gen._id,clientId)).publishedServiceRevenue?.totalCents,100001);
    const csv=(await revenueExport(sale._id,SALES_MODE)).content;
    assert(csv.includes('"Receita de serviços da DRE publicada";1000,01'));assert(csv.includes('"2026-08";321,12'));
    const other=(await importCatalog(actor,[{code:'997',name:'Outra empresa sintética',uf:'MG'}])).items[0].id;
    await assert.rejects(setServiceRecipients({...actor,role:'viewer'},clientId,{group:'CPF'}),(err:any)=>err.code==='FORBIDDEN');
    await setServiceRecipients(actor,other,{group:'CPF'});
    assert.deepEqual((await closing()).revenueKpis,actual.revenueKpis);
    await setServiceRecipients(actor,clientId,{group:'CPF'});
    const confirmed=await closing(), kpis=confirmed.revenueKpis!;
    assert.deepEqual(confirmed.customers,actual.customers);
    assert.deepEqual(confirmed.publishedServiceRevenue,{...actual.publishedServiceRevenue,recipientGroup:'CPF'});
    assert.equal(kpis.totalCents,100001);assert.equal(kpis.declaredServiceRecipient,'CPF');
    assert.deepEqual(kpis.groups.map(g=>[g.key,g.totalCents,g.percent]),[['OPTANTE',0,0],['NAO_OPTANTE',0,0],['CPF',100001,100]]);
    assert.deepEqual(kpis.monthly.map(m=>m.groups.find(g=>g.key==='CPF')!.totalCents),[32112,67889]);
    assert.equal((await generationRevenue(gen._id,clientId)).publishedServiceRevenue?.recipientGroup,'CPF');
    const updatedCsv=(await revenueExport(sale._id,SALES_MODE)).content;
    assert(updatedCsv.includes('Pessoas físicas (CPF) · 100,00%'));assert(!updatedCsv.includes('Tomadores sem identificação'));
    // Mixed services retain the amounts already attributed to customers in the documents.
    const groups=[
      {key:'OPTANTE',newTotalCents:400,returnsCents:20,totalCents:380,adjustmentCents:0,percent:38},
      {key:'CPF',newTotalCents:220,returnsCents:0,totalCents:220,adjustmentCents:0,percent:22},
      {key:'UNIDENTIFIED',newTotalCents:0,returnsCents:0,totalCents:400,adjustmentCents:400,percent:40}];
    const totals={groups,newTotalCents:620,returnsCents:20,totalCents:1000,adjustmentCents:400};
    const mixed=await applyServiceRecipientDeclaration(clientId,{...totals,basis:'PUBLISHED_DRE',simulationId:id,monthly:[{...totals,sourceMonth:months[0]}]});
    assert.deepEqual(mixed.groups,[groups[0],{...groups[1],totalCents:620,adjustmentCents:400,percent:62}]);
    await setServiceRecipients(actor,clientId,{group:'UNIDENTIFIED'});
    assert.deepEqual((await closing()).revenueKpis,actual.revenueKpis);
    await statements.updateOne(scope({_id:id}),{$set:{'monthlyDre.regimes.1.rows.1.months':[321.11,678.90]}});
    assert.equal((await closing()).publishedServiceRevenue,undefined);
    await statements.replaceOne(scope({_id:id}),saved as any);
    await statements.updateOne(scope({_id:id}),{$set:{'source.purchases.jobId':randomUUID()}});
    assert.equal((await closing()).publishedServiceRevenue,undefined);
  } finally {
    const db=await database();assert.equal(db.databaseName,disposable);await db.dropDatabase();await closeDatabase();resetLookupIndexes();
    if(originalDb===undefined)delete process.env.MONGODB_DB;else process.env.MONGODB_DB=originalDb;
    if(originalWorkspace===undefined)delete process.env.WORKSPACE_ID;else process.env.WORKSPACE_ID=originalWorkspace;
  }
});
