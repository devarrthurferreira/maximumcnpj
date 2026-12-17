import {collection,scope,type Doc} from './store.ts';
import {analysisId,analysisObject,analysisRevision} from './analysis-contract.ts';
import {admin,type LookupActor} from './lookup-db.ts';
import {SALES_MODE} from './purchase-domain.ts';
import {currentSalesDocumentDifal} from './purchase-store.ts';
import {DIFAL_OPT_IN_VERSION} from './difal.ts';
import {need} from './security.ts';
import {generateAnalysis,getAnalysis,updateAnalysisSector} from './analysis-store.ts';
import {getSimulation} from './simulation-history.ts';
import {outgoingDifalRegimes,upgradeDifalPolicy} from '../public/simulator-engine.js';
import {matchesOutgoingPublication,type OutgoingVerification} from './outgoing-difal-verification.ts';

const columns={clientId:1,company:1,revision:1,'fiscal.data.generationId':1,'fiscal.data.difalPolicy':1,'currentSimulation.id':1};
const active={deletionStartedAt:{$exists:false}};

/** Prefer the report linked by Fiscal. A standalone report is evidence to review, never a replacement for that link. */
export async function outgoingInventory(actor:LookupActor,after:string|null){
  admin(actor);
  const limit=100;
  const clients=await (await collection('clients')).find(scope(after?{_id:{$gt:analysisId(after)}}:{})).project<Doc>({name:1,code:1}).sort({_id:1}).limit(limit+1).toArray();
  const page=clients.slice(0,limit),clientIds=page.map(row=>row._id);
  const [work,reports]=await Promise.all([
    (await collection('analyses')).find(scope({clientId:{$in:clientIds},...active})).project<Doc>(columns).toArray(),
    (await collection('lookupJobs')).aggregate<Doc>([{$match:scope({clientId:{$in:clientIds},mode:SALES_MODE,status:'COMPLETED',...active})},
      {$sort:{completedAt:-1,_id:-1}},{$group:{_id:'$clientId',jobId:{$first:'$_id'}}}]).toArray()
  ]);
  const byClient=new Map(work.map(row=>[row.clientId,row])),latest=new Map(reports.map(row=>[row._id,row.jobId]));
  const ids=work.map(row=>row.fiscal?.data?.generationId).filter(Boolean);
  const generations=await (await collection('generations')).find(scope({_id:{$in:ids},...active})).project<Doc>({'companies.clientId':1,'companies.salesJobId':1}).toArray();
  const byId=new Map(generations.map(row=>[row._id,row]));
  return {after:clients.length>limit?page.at(-1)!._id:null,items:page.map(client=>{
    const analysis=byClient.get(client._id),generationId=analysis?.fiscal?.data?.generationId??null;
    const linked=generationId?byId.get(generationId)?.companies?.find((c:any)=>c.clientId===client._id)?.salesJobId:null;
    return {clientId:client._id,code:client.code??'',name:client.name,analysisId:analysis?._id??null,revision:analysis?.revision??null,
      currentId:analysis?.currentSimulation?.id??null,generationId,jobId:generationId?(linked??null):(latest.get(client._id)??null)};
  })};
}

export async function inspectOutgoing(actor:LookupActor,input:unknown){
  admin(actor);analysisObject(input,['clientId','jobId']);
  const clientId=analysisId(input.clientId),jobId=analysisId(input.jobId);
  const result=await currentSalesDocumentDifal(jobId),tax=result.difal;
  need(result.clientId===clientId&&result.outgoingDifalEligible&&tax?.version===DIFAL_OPT_IN_VERSION,
    'Não foi possível confirmar a origem das vendas desta empresa.',409,'DIFAL_SOURCE_MISSING');
  return {generationId:result.generationId??null,amountCents:tax.amountCents,eligibleLines:tax.eligibleLines,pendingLines:tax.pendingLines};
}

export async function publishOutgoing(actor:LookupActor,input:unknown){
  admin(actor);analysisObject(input,['clientId','analysisId','jobId','currentId','expectedRevision','requestId','amountCents']);
  const clientId=analysisId(input.clientId),id=analysisId(input.analysisId),jobId=analysisId(input.jobId),requestId=analysisId(input.requestId);
  const originalId=input.currentId===null?null:analysisId(input.currentId),revision=analysisRevision(input.expectedRevision);
  const checked=await inspectOutgoing(actor,{clientId,jobId});
  need(checked.amountCents>0&&checked.amountCents===input.amountCents,'A estimativa das vendas mudou. Confira o lote novamente.',409,'DIFAL_SOURCE_CHANGED');
  const {analysis}=await getAnalysis(id,{summary:true});
  const generationId=analysis.fiscal.data.generationId;
  need(analysis.clientId===clientId&&generationId&&generationId===checked.generationId,'As vendas conferidas precisam pertencer à geração atual do Fiscal.',409,'DIFAL_SOURCE_CHANGED');
  const linked=await(await collection('generations')).findOne(scope({_id:generationId,...active,companies:{$elemMatch:{clientId,salesJobId:jobId}}}),{projection:{_id:1}});
  need(linked,'O Fiscal vinculou outro relatório de vendas. Confira o lote novamente.',409,'DIFAL_SOURCE_CHANGED');
  const fiscal=analysis.fiscal,policy=upgradeDifalPolicy(fiscal.data.difalPolicy);
  const regimes=policy.outgoingChoice==='EXCLUDE'?[]:policy.outgoingChoice==='INCLUDE'?[...outgoingDifalRegimes(policy)]:['presumed','actual'] as const;
  const verification:OutgoingVerification={jobId,amountCents:checked.amountCents,regimes:[...regimes],currentId:originalId};
  const currentId=analysis.currentSimulation?.id??null;
  const prior=currentId?await getSimulation(currentId):null;
  if(prior&&prior.analysisRevision===analysis.revision&&matchesOutgoingPublication(prior,verification))
    return {simulationId:currentId,published:false,regimes,amountCents:checked.amountCents,partial:prior.partialData?.missingSectors??[]};
  need(currentId===originalId&&analysis.revision===revision,'A DRE ou os dados da análise mudaram. Confira novamente antes de gerar.',409,'ANALYSIS_CONFLICT');
  let expected=revision;
  if(fiscal.data.difalPolicy.version!=='DIFAL_SCENARIOS_V2'||!Array.isArray(fiscal.data.difalPolicy.outgoingRegimes)){
    policy.outgoingChoice=regimes.length?'INCLUDE':'EXCLUDE';policy.outgoingRegimes=[...regimes];
    for(const key of ['pure','hybrid'] as const)policy.operations[key].exit=false;
    const changed=await updateAnalysisSector(actor,id,'fiscal',{expectedSectorRevision:fiscal.revision,expectedConfigRevision:analysis.config.revision,
      complete:fiscal.status==='COMPLETE',data:{...fiscal.data,difalPolicy:policy}},{summary:true},revision);
    expected=changed.analysis.revision;
  }
  // Reuse only previously acknowledged pending sectors. Never silently approve a new missing sector.
  const missing=prior?.partialData?.missingSectors;
  const prepared=await getAnalysis(id,{includeSource:true});
  const pending=prepared.analysis.readiness.ready?[]:prepared.analysis.readiness.partial.missingSectors;
  need(!pending.length||pending.every((sector:string)=>Array.isArray(missing)&&missing.includes(sector)),
    prepared.analysis.readiness.issues.map((issue:{message:string})=>issue.message).join(' ')||'Confira as pendências do Fiscal e do Contábil.',422,'ANALYSIS_NOT_READY');
  const generated=await generateAnalysis(actor,id,{requestId,expectedRevision:expected,refreshRegimes:true,...(pending.length?{confirmedMissingSectors:pending}:{})},{summary:true,verifyOutgoing:verification});
  const saved=await getSimulation(generated.simulation._id);
  need(generated.analysis.currentSimulation?.id===saved._id&&matchesOutgoingPublication(saved,verification),'A publicação precisa de nova conferência.',409,'DIFAL_CONFERENCE');
  return {simulationId:saved._id,published:saved._id!==currentId,regimes,amountCents:checked.amountCents,partial:saved.partialData?.missingSectors??[]};
}
