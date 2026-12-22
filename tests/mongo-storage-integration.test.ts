import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {database,collection,scope,closeDatabase} from '../src/store.ts';
import {mongoDatabase,storageConfigs,storageStats} from '../src/mongo-connections.ts';
import {insertStoredJob,jobCollection,jobDatabase,jobStorageReservation,storagePoolStatus,storageDatabases,STORAGE_VERSION} from '../src/mongo-storage.ts';
import {resetLookupIndexes} from '../src/lookup-db.ts';
import {createLookup,uploadLookup} from '../src/lookup-jobs.ts';
import {SALES_MODE} from '../src/purchase-domain.ts';

const enabled=Boolean(process.env.MONGODB_URI&&process.env.MONGODB_TEST_URI_2&&process.env.MONGODB_TEST_URI_3);
test('three disposable MongoDB servers: sequential capacity, restart, identity and existing history', {skip:!enabled,timeout:120000},async t=>{
  const keys=['MONGODB_DB','MONGODB_URI_2','MONGODB_URI_3','MONGODB_DB_2','MONGODB_DB_3','MONGODB_STORAGE_LIMIT_BYTES','MONGODB_STORAGE_LIMIT_BYTES_2','MONGODB_STORAGE_LIMIT_BYTES_3','MONGODB_ROLLOVER_PERCENT','WORKSPACE_ID'] as const;
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  const name='maximum_pool_'+randomUUID().replaceAll('-','');
  Object.assign(process.env,{MONGODB_DB:name,MONGODB_DB_2:name,MONGODB_DB_3:name,
    MONGODB_URI_2:process.env.MONGODB_TEST_URI_2,MONGODB_URI_3:process.env.MONGODB_TEST_URI_3,
    MONGODB_STORAGE_LIMIT_BYTES:'100000000',MONGODB_STORAGE_LIMIT_BYTES_2:'100000000',MONGODB_STORAGE_LIMIT_BYTES_3:'100000000',MONGODB_ROLLOVER_PERCENT:'85',WORKSPACE_ID:'pool-test'});
  await closeDatabase();resetLookupIndexes();
  const fresh=()=>({_id:randomUUID(),...scope(),clientId:'synthetic-client',expectedRows:1,status:'UPLOADING',createdAt:new Date()});
  const primary=await database(),second=await mongoDatabase(2),third=await mongoDatabase(3);
  try{
    let first:any,secondJob:any,thirdJob:any;
    await t.test('first new payload stays in1 and immutable legacy data remains readable',async()=>{
      const legacy=fresh();await(await collection('lookupJobs')).insertOne(legacy);
      await(await jobCollection('purchaseLines',legacy)).insertOne({_id:'legacy-line',...scope(),jobId:legacy._id,totalCents:12345});
      first=await insertStoredJob(fresh());assert.equal(first.storageSlot,1);
      assert.equal((await(await jobCollection('purchaseLines',legacy._id)).findOne(scope({_id:'legacy-line'})))?.totalCents,12345);
      assert.equal((await(await collection('lookupJobs')).findOne({_id:legacy._id}))?.storageSlot,undefined);
    });
    await t.test('reservation and threshold advance1→2; reading the first source still uses1',async()=>{
      process.env.MONGODB_STORAGE_LIMIT_BYTES='1';
      secondJob=await insertStoredJob(fresh());assert.equal(secondJob.storageSlot,2);
      await(await jobCollection('purchaseLines',secondJob)).insertOne({_id:'second-line',...scope(),jobId:secondJob._id,totalCents:67890});
      assert.equal(await primary.collection('purchaseLines').countDocuments({_id:'second-line'}),0);
      assert.equal(await second.collection('purchaseLines').countDocuments({_id:'second-line'}),1);
      assert.equal(await jobDatabase(first),primary);
      assert.equal((await storagePoolStatus()).activeSlot,2);
    });
    await t.test('concurrent distinct imports cannot consume the same remaining reservation',async()=>{
      const config=storageConfigs()[1],stats=await storageStats(config),reservation=jobStorageReservation(1);
      assert.notEqual(stats.usedBytes,null);
      process.env.MONGODB_STORAGE_LIMIT_BYTES_2=String(Math.ceil((stats.usedBytes!+reservation*2.5)/.85));
      const allocated=await Promise.all([insertStoredJob(fresh()),insertStoredJob(fresh())]);
      assert.deepEqual(allocated.map(job=>job.storageSlot).sort(),[2,3]);
      assert.equal((await storagePoolStatus()).activeSlot,3);
    });
    await t.test('2→3 persists across closed connections; old values remain on their original destination',async()=>{
      process.env.MONGODB_STORAGE_LIMIT_BYTES_2='1';
      thirdJob=await insertStoredJob(fresh());assert.equal(thirdJob.storageSlot,3);
      await(await jobCollection('purchaseLines',thirdJob)).insertOne({_id:'third-line',...scope(),jobId:thirdJob._id,totalCents:24680});
      await closeDatabase();resetLookupIndexes();
      assert.equal((await(await jobCollection('purchaseLines',secondJob._id)).findOne(scope({_id:'second-line'})))?.totalCents,67890);
      assert.equal((await(await jobCollection('purchaseLines',thirdJob._id)).findOne(scope({_id:'third-line'})))?.totalCents,24680);
      process.env.MONGODB_STORAGE_LIMIT_BYTES='100000000';process.env.MONGODB_STORAGE_LIMIT_BYTES_2='100000000';
      assert.equal((await insertStoredJob(fresh())).storageSlot,1,'Capacity released in1 can serve a new job without moving older sources.');
      assert.equal((await(await jobCollection('purchaseLines',thirdJob._id)).findOne(scope({_id:'third-line'})))?.totalCents,24680);
      assert.deepEqual((await storagePoolStatus()).usedSlots,[1,2,3]);
    });
    await t.test('concurrent same-id inserts keep exactly one central route and do not clone identity',async()=>{
      const job=fresh(),results=await Promise.allSettled([insertStoredJob(job),insertStoredJob(job)]);
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      assert.equal(await(await collection('lookupJobs')).countDocuments({_id:job._id}),1);
      assert.equal(await(await mongoDatabase(2)).collection('lookupJobs').countDocuments({_id:job._id}),0);
      assert.equal(await(await mongoDatabase(3)).collection('lookupJobs').countDocuments({_id:job._id}),0);
    });
    await t.test('missing historical destination is an explicit error, never empty or primary data',async()=>{
      const uri=process.env.MONGODB_URI_3;delete process.env.MONGODB_URI_3;
      try{await assert.rejects(jobCollection('purchaseLines',thirdJob._id),(error:any)=>error.code==='STORAGE_NOT_CONFIGURED');
        await assert.rejects(storageDatabases({usedOnly:true}),(error:any)=>error.code==='STORAGE_NOT_CONFIGURED');}
      finally{process.env.MONGODB_URI_3=uri;}
    });
    await t.test('removing all secondary URIs after rollover cannot silently re-enable primary writes',async()=>{
      const secondUri=process.env.MONGODB_URI_2,thirdUri=process.env.MONGODB_URI_3,job=fresh();
      delete process.env.MONGODB_URI_2;delete process.env.MONGODB_URI_3;
      try{
        await assert.rejects(insertStoredJob(job),(error:any)=>error.code==='STORAGE_NOT_CONFIGURED');
        await assert.rejects(storagePoolStatus(),(error:any)=>error.code==='STORAGE_NOT_CONFIGURED');
        assert.equal(await(await collection('lookupJobs')).countDocuments({_id:job._id}),0);
      }finally{process.env.MONGODB_URI_2=secondUri;process.env.MONGODB_URI_3=thirdUri;}
    });
    await t.test('full pool rejects the new unit and preserves all existing sources',async()=>{
      process.env.MONGODB_STORAGE_LIMIT_BYTES='1';process.env.MONGODB_STORAGE_LIMIT_BYTES_2='1';process.env.MONGODB_STORAGE_LIMIT_BYTES_3='1';const job=fresh();
      await assert.rejects(insertStoredJob(job),(error:any)=>error.code==='STORAGE_POOL_FULL'&&
        /MiB/.test(error.message)&&/85%/.test(error.message)&&!error.message.includes('mongodb://'));
      const large={...fresh(),mode:SALES_MODE,expectedRows:120677,expectedPayloadBytes:50925694};
      await assert.rejects(insertStoredJob(large),(e:any)=>e.code==='STORAGE_POOL_FULL'&&e.message.includes('Atualize a página'));
      await assert.rejects(insertStoredJob({...large,expectedUniqueCnpjs:0}),(e:any)=>e.code==='STORAGE_POOL_FULL'&&e.message.includes('único banco'));
      assert.equal(await(await collection('lookupJobs')).countDocuments({_id:large._id}),0);
      assert.equal(await(await collection('lookupJobs')).countDocuments({_id:job._id}),0);
      assert.equal((await(await jobCollection('purchaseLines',thirdJob)).findOne(scope({_id:'third-line'})))?.totalCents,24680);
    });
    await t.test('an unavailable measurement only excludes that destination from a new sales import',async t=>{
      const actor={_id:'pool-operator',role:'operator',name:'Operador de teste',email:'pool@example.test'};
      const input={importId:randomUUID(),clientId:randomUUID(),fileName:'saidas-sinteticas.csv',expectedRows:1,issuerUf:'MG'};
      await(await collection('clients')).insertOne({_id:input.clientId,...scope(),active:true,code:'810',name:'Empresa sintética',uf:'MG'});
      const jobs=await collection('lookupJobs'), controls=await collection('storageControl');
      const routingFields={projection:{activeSlot:1,highestSlot:1,usedSlots:1}};
      const before=await controls.findOne({},routingFields);
      const savedSecond=process.env.MONGODB_STORAGE_LIMIT_BYTES_2,savedThird=process.env.MONGODB_STORAGE_LIMIT_BYTES_3;
      process.env.MONGODB_STORAGE_LIMIT_BYTES_2='100000000';
      const middle=await mongoDatabase(2);
      const denied=t.mock.method(middle,'command',async()=>{throw new Error('Measurement denied for this database');});
      try{
        // The other two measured servers are full. An unknown usage must never mean free space or a full pool.
        await assert.rejects(createLookup(actor,input,SALES_MODE),(error:any)=>error.code==='STORAGE_MEASUREMENT_UNAVAILABLE');
        assert.equal(await jobs.countDocuments({_id:input.importId}),0);
        assert.deepEqual(await controls.findOne({},routingFields),before);
        assert(denied.mock.callCount()>0);

        process.env.MONGODB_STORAGE_LIMIT_BYTES_3='100000000';
        const stored=await createLookup(actor,input,SALES_MODE);
        assert.equal(stored.storageSlot,3);
        assert.equal((await controls.findOne({},routingFields))?.activeSlot,3);

        denied.mock.restore();
        const retried=await createLookup(actor,input,SALES_MODE);
        assert.equal(retried.storageSlot,3);
        assert.equal(await jobs.countDocuments({_id:input.importId}),1);
        assert.equal((await(await jobCollection('purchaseLines',secondJob._id)).findOne(scope({_id:'second-line'})))?.totalCents,67890);
        assert.equal(await(await mongoDatabase(3)).collection('purchaseLines').countDocuments({_id:'second-line'}),0);
      }finally{
        process.env.MONGODB_STORAGE_LIMIT_BYTES_2=savedSecond;
        process.env.MONGODB_STORAGE_LIMIT_BYTES_3=savedThird;
      }
    });
    await t.test('local dbStats is labelled partial and uses logical BSON, never allocated compression',async()=>{
      const config=storageConfigs()[2],stats=await storageStats(config);
      assert.equal(stats.scope,'DATABASE');assert.equal(stats.status,'AVAILABLE');
      const raw=await(await mongoDatabase(3)).command({dbStats:1,scale:1});
      assert.equal(stats.usedBytes,raw.dataSize+raw.indexSize);
      assert(jobStorageReservation(1)>raw.dataSize);
    });
    await t.test('unavailable active server is not interpreted as empty or moved back to an old destination',async()=>{
      const saved=process.env.MONGODB_URI_3,job=fresh();
      process.env.MONGODB_URI_3='mongodb://127.0.0.1:27999';
      try{await assert.rejects(insertStoredJob(job),(error:any)=>error.code==='STORAGE_MEASUREMENT_UNAVAILABLE');
        assert.equal(await(await collection('lookupJobs')).countDocuments({_id:job._id}),0);}
      finally{process.env.MONGODB_URI_3=saved;}
    });
    await t.test('a malformed additional connection cannot block primary authentication or change stored data',async()=>{
      const saved=process.env.MONGODB_URI_3;process.env.MONGODB_URI_3='invalid-additional-uri';
      try{
        await closeDatabase();resetLookupIndexes();
        assert.equal(await(await collection('sessions')).countDocuments(scope()),0);
        assert.equal((await(await collection('lookupJobs')).findOne({_id:first._id}))?.storageSlot,1);
        await assert.rejects(insertStoredJob(fresh()),(error:any)=>error.code==='STORAGE_CONFIGURATION');
      }finally{process.env.MONGODB_URI_3=saved;}
    });
    await t.test('new sales go from 4 to 6 while a previously reserved sale stays on 5',{
      skip:![4,5,6].every(slot=>process.env[`MONGODB_TEST_URI_${slot}`])
    },async()=>{
      const extra=[4,5,6] as const;
      const settings=Object.fromEntries(extra.flatMap(slot=>[
        [`MONGODB_URI_${slot}`,process.env[`MONGODB_TEST_URI_${slot}`]!],
        [`MONGODB_DB_${slot}`,name],
        [`MONGODB_STORAGE_LIMIT_BYTES_${slot}`,slot===4?'1':'100000000']
      ]));
      const previousSettings=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
      Object.assign(process.env,settings);
      try{
        // Earlier subtests left 1–3 full. Both 5 and 6 have room.
        const actor={_id:'retirement-test',role:'operator',name:'Teste',email:'pool@example.test'};
        const input={importId:randomUUID(),clientId:randomUUID(),fileName:'saidas.csv',expectedRows:1,issuerUf:'MG'};
        await(await collection('clients')).insertOne({_id:input.clientId,...scope(),active:true,code:'T6',uf:'MG'});
        const historical={_id:input.importId,...scope(),...input,createdBy:actor._id,mode:SALES_MODE,
          status:'UPLOADING',storageVersion:STORAGE_VERSION,storageSlot:5};
        await(await collection('lookupJobs')).insertOne(historical);
        await(await jobCollection('purchaseLines',historical)).insertOne({_id:'old-row',...scope(),jobId:historical._id});
        await(await collection('storageControl')).updateOne({_id:'mongo-storage-pool-v1'},
          {$set:{activeSlot:5,highestSlot:5,usedSlots:[1,2,3,4,5]}});
        const pool=await storagePoolStatus();
        assert.equal(pool.activeSlot,null);
        assert.deepEqual(pool.slots.map(slot=>slot.slot),[1,2,3,4,6]);
        const next={...input,importId:randomUUID()};
        assert.equal((await createLookup(actor,next,SALES_MODE)).storageSlot,6);
        assert.equal((await createLookup(actor,next,SALES_MODE)).storageSlot,6);
        const row={document:'12345678900',name:'Cliente de teste',serviceDate:'2026-01-15',natureCode:'5102',description:'Venda sintética',
          recipientUf:'MG',quantity:'1',totalCents:10000,grossCents:10000,discountCents:0,freightCents:0,abatementCents:0,accessoryCents:0};
        const part={offset:0,rows:[row]};
        await uploadLookup(actor,next.importId,part);
        await uploadLookup(actor,next.importId,part);
        assert.equal(await(await mongoDatabase(6)).collection('lookupStage').countDocuments({jobId:next.importId}),1);
        assert.equal(await(await mongoDatabase(5)).collection('lookupStage').countDocuments({jobId:next.importId}),0);
        assert.equal((await createLookup(actor,input,SALES_MODE)).storageSlot,5);
        assert(await(await jobCollection('purchaseLines',historical._id)).findOne({_id:'old-row'}));
        assert.equal(await(await mongoDatabase(6)).collection('purchaseLines').countDocuments({_id:'old-row'}),0);
        delete process.env.MONGODB_URI_5;
        assert.equal((await insertStoredJob(fresh())).storageSlot,6);
        await assert.rejects(jobDatabase(historical),(error:any)=>error.code==='STORAGE_NOT_CONFIGURED');
      }finally{
        Object.assign(process.env,settings);
        try{for(const slot of extra)await(await mongoDatabase(slot)).dropDatabase();}
        finally{for(const [key,value] of Object.entries(previousSettings)){
          if(value===undefined)delete process.env[key];else process.env[key]=value;
        }}
      }
    });
  }finally{
    // Cleanup is restricted to uniquely named disposable databases created by this test.
    for(const slot of [1,2,3] as const)await(await mongoDatabase(slot)).dropDatabase();
    await closeDatabase();resetLookupIndexes();
    for(const key of keys){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}
  }
});

const expandedSlots=[1,2,3,4,5,6,7,8,9] as const;
test('novos lotes avançam do 6 até o 9 sem alterar os destinos após reconexão',{
  skip:!enabled||!expandedSlots.slice(3).every(slot=>process.env[`MONGODB_TEST_URI_${slot}`]),timeout:120000
},async()=>{
  const name='maximum_expanded_'+randomUUID().replaceAll('-','');
  const settings:Record<string,string>={WORKSPACE_ID:'expanded-pool-test',MONGODB_ROLLOVER_PERCENT:'85'};
  for(const slot of expandedSlots){
    const suffix=slot===1?'':`_${slot}`;
    if(slot!==1)settings[`MONGODB_URI${suffix}`]=process.env[`MONGODB_TEST_URI${suffix}`]!;
    settings[`MONGODB_DB${suffix}`]=name;
    settings[`MONGODB_STORAGE_LIMIT_BYTES${suffix}`]=slot<5?'1':'100000000';
  }
  const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
  await closeDatabase();
  Object.assign(process.env,settings);
  const fresh=()=>({_id:randomUUID(),...scope(),expectedRows:1,status:'UPLOADING'});
  try{
    const ids=new Map<number,string>();
    for(const slot of [6,7,8,9] as const){
      const job=await insertStoredJob(fresh());
      assert.equal(job.storageSlot,slot);
      ids.set(slot,job._id);
      await(await jobCollection('purchaseLines',job)).insertOne({_id:'same-id',...scope(),jobId:job._id,slot});
      process.env[`MONGODB_STORAGE_LIMIT_BYTES_${slot}`]='1';
    }
    await assert.rejects(insertStoredJob(fresh()),(error:any)=>error.code==='STORAGE_POOL_FULL');
    await closeDatabase();
    const status=await storagePoolStatus();
    assert.equal(status.activeSlot,9);
    assert.deepEqual(status.slots.map(s=>s.slot),[1,2,3,4,6,7,8,9]);
    assert.deepEqual((await storageDatabases({usedOnly:true})).map(s=>s.slot),[1,6,7,8,9]);
    for(const [slot,id] of ids){
      assert.equal((await(await jobCollection('purchaseLines',id)).findOne(scope({_id:'same-id'})))?.slot,slot);
    }
    delete process.env.MONGODB_URI_9;
    await assert.rejects(storagePoolStatus(),(error:any)=>error.code==='STORAGE_NOT_CONFIGURED');
    await assert.rejects(jobDatabase(ids.get(9)!),(error:any)=>error.code==='STORAGE_NOT_CONFIGURED');
  }finally{
    Object.assign(process.env,settings);
    try{for(const slot of expandedSlots)await(await mongoDatabase(slot)).dropDatabase();}
    finally{
      await closeDatabase();
      for(const [key,value] of Object.entries(previous)){
        if(value===undefined)delete process.env[key];else process.env[key]=value;
      }
    }
  }
});
