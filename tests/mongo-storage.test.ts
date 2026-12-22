import test from 'node:test';
import assert from 'node:assert/strict';
import {BSON,Long,type Db,type RunCommandOptions} from 'mongodb';
import {storageConfigs,importStorageConfigs,storageStats,rolloverPercent,measuredStorage,isStorageQuotaError,isAtlasConnection,DEFAULT_STORAGE_LIMIT} from '../src/mongo-connections.ts';
import {jobStorageSlot,jobStorageReservation,STORAGE_VERSION} from '../src/mongo-storage.ts';

const env={MONGODB_URI:'mongodb://127.0.0.1:27017',MONGODB_DB:'synthetic_primary'};
test('pool: one database remains compatible and extra database names inherit the primary',()=>{
  assert.deepEqual(storageConfigs(env),[{slot:1,uri:env.MONGODB_URI,database:'synthetic_primary',limitBytes:DEFAULT_STORAGE_LIMIT}]);
  const configs=storageConfigs({...env,MONGODB_URI_2:'mongodb://127.0.0.1:27018',MONGODB_URI_3:'mongodb://127.0.0.1:27019',MONGODB_DB_3:'synthetic_third',MONGODB_STORAGE_LIMIT_BYTES_2:'10000000'});
  assert.deepEqual(configs.map(({slot,database,limitBytes})=>({slot,database,limitBytes})),[
    {slot:1,database:'synthetic_primary',limitBytes:DEFAULT_STORAGE_LIMIT},{slot:2,database:'synthetic_primary',limitBytes:10000000},{slot:3,database:'synthetic_third',limitBytes:DEFAULT_STORAGE_LIMIT}]);
  assert.equal(rolloverPercent({}),85);assert.equal(rolloverPercent({MONGODB_ROLLOVER_PERCENT:'90'}),90);
});
test('pool: incomplete configuration, duplicate clusters and unsafe limits are rejected without exposing credentials',()=>{
  for(const addition of [
    {MONGODB_URI_3:'mongodb://127.0.0.1:27019'},
    {MONGODB_URI_2:'mongodb://example-user:example-password@127.0.0.1:27017/another_database'},
    {MONGODB_URI_2:'not-a-mongodb-uri'},
    {MONGODB_URI_2:'mongodb://127.0.0.1:27018',MONGODB_DB_2:'invalid/name'},
    {MONGODB_STORAGE_LIMIT_BYTES:'-1'}, {MONGODB_STORAGE_LIMIT_BYTES:'NaN'}, {MONGODB_STORAGE_LIMIT_BYTES:'0'}
  ])assert.throws(()=>storageConfigs({...env,...addition}),(error:any)=>error.code==='STORAGE_CONFIGURATION'&&!/example-password|example-user/.test(error.message));
  for(const [primary,secondary] of [
    ['mongodb://mongo.example','mongodb://mongo.example:27017/other'],
    ['mongodb://mongo.example:27017,replica.example:27017','mongodb://replica.example:27017,third.example:27017'],
    ['mongodb://[::1]','mongodb://[::1]:27017']
  ])assert.throws(()=>storageConfigs({...env,MONGODB_URI:primary,MONGODB_URI_2:secondary}),(error:any)=>error.code==='STORAGE_CONFIGURATION');
  for(const value of ['0','49','91','100','NaN'])assert.throws(()=>rolloverPercent({MONGODB_ROLLOVER_PERCENT:value}));
});
test('pool: a saved destination never silently falls back to the primary',()=>{
  assert.equal(jobStorageSlot({}),1);
  for(const slot of [1,2,3,4,5,6,7,8,9])assert.equal(jobStorageSlot({storageSlot:slot,storageVersion:STORAGE_VERSION}),slot);
  for(const data of [{storageSlot:2},{storageVersion:STORAGE_VERSION},{storageSlot:true,storageVersion:STORAGE_VERSION},{storageSlot:'7',storageVersion:STORAGE_VERSION},{storageSlot:8.5,storageVersion:STORAGE_VERSION},{storageSlot:10,storageVersion:STORAGE_VERSION},{storageSlot:2,storageVersion:'future'}]){
    assert.throws(()=>jobStorageSlot(data),(error:any)=>error.code==='STORAGE_ROUTE');
  }
});
test('pool: capacity counts uncompressed data and indexes, including every Atlas database',()=>{
  const config=storageConfigs({...env,MONGODB_STORAGE_LIMIT_BYTES:'1000'})[0];
  const atlas=measuredStorage(config,{atlasSize:700,totals:{dataSize:600,indexSize:100,storageSize:30}},'CLUSTER');
  assert.equal(atlas.usedBytes,700);assert.equal(atlas.remainingBytes,300);assert.equal(atlas.usedPercent,70);assert.equal(atlas.scope,'CLUSTER');
  const local=measuredStorage(config,{dataSize:600,indexSize:100,storageSize:30,totalSize:130},'DATABASE');
  assert.equal(local.usedBytes,700);assert.equal(local.scope,'DATABASE');
  assert.equal(measuredStorage(config,null,'CLUSTER').usedBytes,null);
  assert.equal(measuredStorage(config,{atlasSize:NaN},'CLUSTER').status,'UNAVAILABLE');
  assert.equal(measuredStorage(config,{dataSize:0,indexSize:0},'DATABASE').usedBytes,0);
  assert.equal(isAtlasConnection({...config,uri:'mongodb+srv://user:example@cluster.mongodb.net/'}),true);
  assert.equal(isAtlasConnection(config),false);
});
test('pool: cluster totals require safe complete byte counts',()=>{
  const config=storageConfigs(env)[0],totals={dataSize:600n,indexSize:100n};
  assert.equal(measuredStorage(config,{totals},'CLUSTER').usedBytes,700);
  assert.equal(measuredStorage(config,{atlasSize:0n},'CLUSTER').usedBytes,0);
  for(const stats of [{totals:{dataSize:0}}, {dataSize:0,indexSize:0},
    {atlasSize:-1,totals}, {atlasSize:null,totals}, {atlasSize:0,totals},
    {atlasSize:1.5}, {atlasSize:'0'}, {atlasSize:2n**60n},
    {totals:{dataSize:Number.MAX_SAFE_INTEGER,indexSize:1}}]){
    assert.equal(measuredStorage(config,stats,'CLUSTER').usedBytes,null);
  }
});
test('pool: requests the documented Atlas command and decodes BSON Int64 within a client deadline',async context=>{
  const config=storageConfigs(env)[0],wire=BSON.serialize({atlasSize:Long.fromNumber(700)});
  const timeout=context.mock.method(AbortSignal,'timeout');
  const command=context.mock.fn(async (request:object,options:RunCommandOptions)=>{
    assert.deepEqual(request,{atlasSize:1});
    assert(options.signal instanceof AbortSignal);
    assert.equal(options.useBigInt64,true);
    return BSON.deserialize(wire,options);
  });
  const stats=await storageStats(config,async ()=>({command}) as unknown as Db);
  assert.equal(command.mock.callCount(),1);
  assert.deepEqual(timeout.mock.calls.map(call=>call.arguments),[[4000]]);
  assert.equal(stats.scope,'CLUSTER');
  assert.equal(stats.usedBytes,700);
});
test('pool: a namespace denial can be measured in admin, while network failures never trigger that retry',async context=>{
  const config=storageConfigs(env)[0];
  const denied=Object.assign(new Error('Unauthorized'),{code:13});
  const adminCommand=context.mock.fn(async (_request:object,_options:RunCommandOptions)=>({atlasSize:1024n}));
  const admin=context.mock.fn((name:string)=>{assert.equal(name,'admin');return {command:adminCommand};});
  const application=context.mock.fn(async (_request:{dbStats?:number},_options:RunCommandOptions):Promise<object>=>{throw denied;});
  const connect=async ()=>({databaseName:config.database,command:application,client:{db:admin}}) as unknown as Db;
  const stats=await storageStats(config,connect);
  assert.equal(stats.usedBytes,1024);
  assert.equal(stats.scope,'CLUSTER');
  assert.deepEqual(adminCommand.mock.calls[0].arguments,application.mock.calls[0].arguments);
  application.mock.mockImplementation(async (request:{dbStats?:number})=>{
    if(request.dbStats)return {dataSize:1n,indexSize:2n};
    throw new Error('network timeout');
  });
  const partial=await storageStats(config,connect);
  assert.equal(partial.scope,'DATABASE');
  assert.equal(partial.usedBytes,3);
  assert.equal(admin.mock.callCount(),1);
});
test('pool: reservations include the temporary copy; quota is not inferred from code8000 or timeouts',()=>{
  assert(jobStorageReservation(1000)>1000*4096);
  assert.throws(()=>jobStorageReservation(0));assert.throws(()=>jobStorageReservation('1000'));
  assert.equal(isStorageQuotaError({code:8000,message:'bad auth : authentication failed'}),false);
  assert.equal(isStorageQuotaError({code:8000,message:'you are over your space quota, using 513 MB of 512 MB'}),true);
  assert.equal(isStorageQuotaError({name:'MongoNetworkTimeoutError',message:'connection timed out'}),false);
  assert.equal(isStorageQuotaError({writeErrors:[{code:8000,errmsg:'you are over your space quota'}]}),true);
});
test('pool: valid long UTF-8 descriptions are reserved by measured bytes and old clients get a conservative bound',()=>{
  const row={description:'漢'.repeat(2000)},bytes=Buffer.byteLength(JSON.stringify(row),'utf8')+1;
  assert(bytes>6000);
  const measured=jobStorageReservation(10000,bytes*10000),unmeasured=jobStorageReservation(10000);
  assert(measured>bytes*10000*2,'Both temporary and final copies must fit.');
  assert(unmeasured>measured,'A client without byte forecasting cannot receive a smaller reservation.');
  assert.throws(()=>jobStorageReservation(10,-1));assert.throws(()=>jobStorageReservation(10,'100'));
});

test('pool: seis clusters em sequência, com limites e nomes independentes',()=>{
 const extra=Object.fromEntries([2,3,4,5,6].flatMap(slot=>[[`MONGODB_URI_${slot}`,`mongodb://127.0.0.1:${27016+slot}`],[`MONGODB_DB_${slot}`,`synthetic_${slot}`]]));
 const configs=storageConfigs({...env,...extra,MONGODB_STORAGE_LIMIT_BYTES_6:'10000000'});
 assert.deepEqual(configs.map(c=>c.slot),[1,2,3,4,5,6]);assert.equal(configs[5].database,'synthetic_6');assert.equal(configs[5].limitBytes,10000000);
 for(const historicalUri of [extra.MONGODB_URI_5,'']){
   const configured={...env,...extra,MONGODB_URI_5:historicalUri};
   assert.deepEqual(importStorageConfigs(configured).map(c=>c.slot),[1,2,3,4,6]);
 }
 assert.throws(()=>storageConfigs({...env,...extra,MONGODB_URI_4:''}),/MongoDB 4/);
 assert.throws(()=>storageConfigs({...env,...extra,MONGODB_URI_6:extra.MONGODB_URI_5}),/clusters diferentes/);
});

test('pool: destinos 7 a 9 são opcionais, sequenciais e independentes do histórico no 5',()=>{
  const base={...env,...Object.fromEntries([2,3,4,6].map(slot=>[`MONGODB_URI_${slot}`,`mongodb://mongo${slot}.test`]))};
  const extra:NodeJS.ProcessEnv={MONGODB_DB_8:'synthetic_eighth',MONGODB_STORAGE_LIMIT_BYTES_9:'20000000'};
  for(const slot of [7,8,9]){
    extra[`MONGODB_URI_${slot}`]=`mongodb+srv://cluster${slot}.test/`;
    const slots=[1,2,3,4,6,7,8,9].filter(id=>id<=slot);
    for(const historical of ['', 'mongodb://mongo5.test']){
      const configured={...base,...extra,MONGODB_URI_5:historical};
      assert.deepEqual(importStorageConfigs(configured).map(c=>c.slot),slots);
      assert.equal(storageConfigs(configured).some(c=>c.slot===5),Boolean(historical));
    }
    assert.throws(()=>storageConfigs({...base,...extra,[`MONGODB_URI_${slot-1}`]:''}),/Configure o MongoDB/);
    assert.throws(()=>storageConfigs({...base,...extra,[`MONGODB_URI_${slot}`]:'mongodb://mongo6.test'}),/clusters diferentes/);
  }
  assert.deepEqual(importStorageConfigs({...base,...extra}).slice(-3).map(c=>[c.slot,c.database,c.limitBytes]),[
    [7,env.MONGODB_DB,DEFAULT_STORAGE_LIMIT],[8,'synthetic_eighth',DEFAULT_STORAGE_LIMIT],[9,env.MONGODB_DB,20000000]
  ]);
});

test('120.677 linhas medidas cabem em 512 MiB sem sacrificar a margem, incluindo CPF ou CNPJ repetido',()=>{
  const rows=120677,bytes=50925694,budget=Math.floor(.85*DEFAULT_STORAGE_LIMIT);
  assert(jobStorageReservation(rows,bytes)>budget,'A aba anterior não informa o número de CNPJs.');
  const cpf=jobStorageReservation(rows,bytes,0),single=jobStorageReservation(rows,bytes,1);
  assert(cpf>bytes*2);
  assert(cpf<single&&single<budget);
  assert(jobStorageReservation(rows,bytes,10000)<budget);
  assert(jobStorageReservation(rows,bytes,rows)>budget,'A reserva cresce com os documentos efetivamente consultáveis.');
  assert(jobStorageReservation(rows,bytes*5,0)>budget);
  assert(jobStorageReservation(rows,undefined,0)>budget,'Contar CNPJs não dispensa medir o arquivo.');
  assert(jobStorageReservation(rows,bytes,1,true)<single,'Reconsulta copia somente o BSON definitivo.');
  for(const value of [-1,0.5,rows+1,'0',null,false,NaN,Infinity]){
    assert.throws(()=>jobStorageReservation(rows,bytes,value),(e:any)=>e.code==='VALIDATION');
  }
});

test('reserva compacta mede o conteúdo e a quantidade de CNPJs do milhão de linhas',()=>{
  const capacity=Math.floor(DEFAULT_STORAGE_LIMIT*.85),bytes=407000004;
  const amount=jobStorageReservation(1_000_000,bytes,1,false,true);
  assert(amount<capacity&&amount>0);
  assert(jobStorageReservation(1_000_000,bytes,100000,false,true)>capacity);
  assert(jobStorageReservation(1_000_000,bytes,1)>capacity);
  assert(jobStorageReservation(1_000_000,bytes,1,true,true)>bytes);
  assert.throws(()=>jobStorageReservation(1_000_000,bytes,1_000_001,false,true));
});
