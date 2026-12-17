import {need,integer} from './security.ts';
import {rateLimit,workspace} from './store.ts';
import type {LookupActor} from './lookup-db.ts';
import {analysisHistory,openAnalysis,getAnalysis,updateAnalysisConfig,updateAnalysisSector,importAnalysisGeneration,prepareAnalysisDre,generateAnalysis,analysisVersions,deleteAnalysis,sectorProgress} from './analysis-store.ts';
import {outgoingInventory,inspectOutgoing,publishOutgoing} from './outgoing-difal-batch.ts';
import {cleanupSavedVersions,previewSavedVersions} from './simulation-retention-admin.ts';

export async function routeAnalyses(actor:LookupActor,method:string,url:URL,input:unknown){
  const path=url.pathname.replace('/api/v4/analyses','');
  if(method==='GET')await rateLimit(`analysis-read:${workspace()}:${actor._id}`,120,1);
  const page=()=>integer(url.searchParams.get('page')||1,1,100000);
  const options={summary:url.searchParams.get('summary')==='1'};
  if(path==='/outgoing-difal'&&method==='GET')return outgoingInventory(actor,url.searchParams.get('after'));
  if(path==='/outgoing-difal/check'&&method==='POST')return inspectOutgoing(actor,input);
  if(path==='/outgoing-difal/generate'&&method==='POST')return publishOutgoing(actor,input);
  if(path==='/sector-progress'&&method==='GET')return sectorProgress(url.searchParams.get('after'));
  if(path==='/cleanup-versions'&&method==='GET')return previewSavedVersions(actor);
  if(path==='/cleanup-versions'&&method==='POST')return cleanupSavedVersions(actor,input);
  if(!path && method==='GET')return analysisHistory(page(),{clientId:url.searchParams.get('clientId')||undefined,search:url.searchParams.get('search')||undefined},options);
  if(!path && method==='POST')return openAnalysis(actor,input,options);
  const match=path.match(/^\/([a-f0-9-]{36})(?:\/(config|fiscal|accounting|fiscal\/import|prepare-dre|generate|versions))?$/);
  if(match){const id=match[1],action=match[2];
    if(!action && method==='GET'){
      const includeSource=url.searchParams.get('includeSource')==='1';
      need(!options.summary||!includeSource,'Abra o resumo ou confira os documentos fiscais em uma leitura completa.');
      return getAnalysis(id,{...options,includeSource});
    }
    if(!action && method==='DELETE')return deleteAnalysis(actor,id,input);
    if(action==='config' && method==='PATCH')return updateAnalysisConfig(actor,id,input,options);
    if((action==='fiscal'||action==='accounting') && method==='PATCH')return updateAnalysisSector(actor,id,action,input,options);
    if(action==='fiscal/import' && method==='POST')return importAnalysisGeneration(actor,id,input,options);
    if(action==='prepare-dre' && method==='POST')return prepareAnalysisDre(actor,id,input);
    if(action==='generate' && method==='POST')return generateAnalysis(actor,id,input,options);
    if(action==='versions' && method==='GET')return analysisVersions(id,page());
  }
  need(false,'Rota de análise não encontrada.',404,'NOT_FOUND');
}
