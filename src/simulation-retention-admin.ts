import {collection,scope,type Doc} from './store.ts';
import {digest,need} from './security.ts';
import {cleanupAnalysisVersions,openAnalysis} from './analysis-store.ts';
import {incompleteSnapshot,partialSnapshotFields} from './analysis-partial.ts';
import {resolveRegimeSelection} from '../public/regime-selection.js';
import type {LookupActor} from './lookup-db.ts';

function admin(actor:LookupActor){
  need(actor.role==='admin','Somente a Diretoria pode limpar todas as versões salvas.',403,'FORBIDDEN');
}

const active=()=>scope({deletedAt:{$exists:false}});
function signature(row:Doc){
  if(![2027,2028].includes(row.year))return null;
  const months=row.analysisPeriod?.includedMonths;
  const validMonth=(month:unknown)=>typeof month==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  if(Array.isArray(months)&&months.length&&months.every(validMonth))return JSON.stringify([row.year,months]);
  const period=row.reportPeriod;
  if(!validMonth(period?.startMonth)||!validMonth(period?.endMonth)||period.endMonth<period.startMonth)return null;
  return JSON.stringify([row.year,period.startMonth,period.endMonth,period.missingMonths??[]]);
}

/** No adoption, writes or fiscal recalculation during preview. Only open companies with real duplicates. */
async function planVersions(actor:LookupActor){
  admin(actor);
  const snapshots=await collection('simulations');
  const groups=await snapshots.aggregate([
    {$match:active()},{$group:{_id:'$clientId',count:{$sum:1},pending:{$sum:{$cond:[{$eq:['$analysisPublication','PENDING']},1,0]}}}}
  ],{maxTimeMS:20000}).toArray();
  const duplicates=groups.filter(row=>row.count-row.pending>1&&typeof row._id==='string').map(row=>row._id);
  const candidates: {clientId:string;analysis?:Doc;latest:Doc;ids:string[]}[]=[];
  const failed:{clientId:string;code:string}[]=[];
  const details:{companyCode:string;versions:number;latestAt:Date|null;reason:string|null}[]=[];
  if(duplicates.length){
    const [linked,versions]=await Promise.all([
      (await collection('analyses')).find(scope({clientId:{$in:duplicates}})).project<Doc>({_id:1,clientId:1,activated:1,'company.code':1,'currentSimulation.id':1,deletionStartedAt:1,config:1}).toArray(),
      snapshots.find({...active(),clientId:{$in:duplicates}}).project<Doc>({_id:1,clientId:1,createdAt:1,year:1,analysisId:1,analysisRevision:1,
        analysisPublication:1,'company.code':1,'analysisPeriod.includedMonths':1,reportPeriod:1,reportMonths:1,'draft.regimeSelection':1,...partialSnapshotFields})
        .sort({clientId:1,createdAt:-1,_id:-1}).maxTimeMS(20000).toArray()
    ]);
    const known=new Map(linked.map(row=>[row.clientId,row]));
    const byClient=new Map<string,Doc[]>();
    for(const row of versions){
      const group=byClient.get(row.clientId)??[];group.push(row);byClient.set(row.clientId,group);
    }
    for(const [clientId,rows] of byClient){
      if(rows.length<2)continue;
      const analysis=known.get(clientId),latest=rows[0];
      // A pending publish, a newer non-promoted child, conflicting periods or an incomplete
      // replacement of a complete result need review. Do not switch the active pointer.
      let reason:string|null=null;
      if(analysis?.deletionStartedAt)reason='Exclusão de análise em andamento.';
      else if(rows.some(row=>row.analysisPublication==='PENDING'))reason='Publicação em andamento.';
      else if(rows.some(row=>!signature(row)))reason='Sem período comprovado em todas as versões.';
      else if(rows.some(row=>signature(row)!==signature(latest)))reason='Anos ou competências diferentes.';
      else if(rows.some(row=>!(row.createdAt instanceof Date))||
        (!analysis?.activated&&latest.createdAt.getTime()===rows[1].createdAt.getTime()))reason='Data insuficiente para escolher a versão mais recente.';
      else if(rows.some(row=>row.analysisId&&row.analysisId!==analysis?._id))reason='Vínculo com outra análise.';
      else if(rows.some(row=>(row.analysisRevision??-1)>(latest.analysisRevision??-1))||
        (analysis?.activated&&analysis.currentSimulation?.id!==latest._id))reason='A última versão não corresponde à revisão ou publicação atual.';
      else if(incompleteSnapshot(latest)&&rows.some(row=>!incompleteSnapshot(row)))reason='A última DRE é parcial e existe uma anterior completa.';
      details.push({companyCode:String(analysis?.company?.code||latest.company?.code||'sem código').slice(0,40),
        versions:rows.length,latestAt:latest.createdAt instanceof Date?latest.createdAt:null,reason});
      if(reason){
        failed.push({clientId,code:'RETENTION_REVIEW'});continue;
      }
      candidates.push({clientId,analysis,latest,ids:rows.map(row=>row._id)});
    }
  }
  const token=digest(JSON.stringify([scope().workspaceId,candidates.map(item=>item.ids)]));
  return {companies:groups.filter(row=>row.count>row.pending).length,candidates,failed,token,details};
}

export async function previewSavedVersions(actor:LookupActor){
  const {companies,candidates,failed,token,details}=await planVersions(actor);
  return {companies,groups:candidates.length,obsolete:candidates.reduce((n,item)=>n+item.ids.length-1,0),review:failed.length,token,details};
}

/** Explicit workspace migration. Never activate or alter companies without duplicates. */
export async function cleanupSavedVersions(actor:LookupActor,input:unknown){
  admin(actor);
  need(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).every(key=>key==='confirmed'||key==='token')&&(input as any).confirmed===true,
    'Confirme a limpeza das versões antigas. Os dados atuais serão preservados.',400,'RETENTION_CONFIRMATION');
  const plan=await planVersions(actor);
  need(!Object.hasOwn(input,'token')||(input as any).token===plan.token,'As DREs mudaram. Confira novamente as quantidades antes de limpar.',409,'RETENTION_CHANGED');
  const result={companies:plan.companies,removed:0,removedRevisions:0,failed:plan.failed};
  for(const {clientId,analysis,latest,ids} of plan.candidates){
    try{
      let id=analysis?._id;
      if(!analysis?.activated){
        // Read and preserve the latest monthly inputs. Pruning is a separate, checked step.
        const opened=await openAnalysis(actor,{clientId,year:analysis?.config?.year??(latest.year===2028?2028:2027),
          regimeSelection:resolveRegimeSelection(analysis?.config?.regimeSelection??latest.draft?.regimeSelection)}, {summary:true});
        id=opened.analysis.id;
      }
      need(id,'Análise indisponível para a limpeza.',409,'RETENTION_CHANGED');
      const cleaned=await cleanupAnalysisVersions(actor,id,ids);
      result.removed+=cleaned.removed;
    }catch(error:any){result.failed.push({clientId,code:typeof error?.code==='string'?error.code:'RETENTION_FAILED'});}
  }
  return result;
}
