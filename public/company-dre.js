import {analysisRequest} from './analyses-api.js';
import {analysisGuidance} from './analyses-guidance.js';
import {defaultRegimeSelection} from './regime-selection.js';

const base='/api/v4/analyses';
const uuid=value=>typeof value==='string'&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);

function verifyCompany(analysis,clientId,analysisId){
  if(!uuid(analysis?.id)||analysis.clientId!==clientId||(analysisId&&analysis.id!==analysisId)){
    throw new Error('Não foi possível confirmar a análise desta empresa. Atualize a página.');
  }
  return analysis;
}

export async function prepareSavedAccounting(analysis){
  if(!analysis.readiness?.canCompleteAccounting)return analysis;
  const response=await analysisRequest(base+'/'+analysis.id+'/prepare-dre',{method:'POST',body:{expectedRevision:analysis.revision}});
  const saved=verifyCompany(response.analysis,analysis.clientId,analysis.id);
  if(saved.revision!==analysis.revision&&!(saved.revision===analysis.revision+1&&saved.accounting?.status==='COMPLETE')){
    throw new Error('A conferência do Contábil não corresponde à revisão solicitada. Reabra a análise antes de gerar.');
  }
  return saved;
}

// Retry an unconfirmed write only for the same company, publication and
// confirmed inputs. The local key is never sent to the server.
export function dreGenerationAttempt(analysis,guidance,previous){
  const missing=guidance.partialGeneration?guidance.missingSectors:[];
  const current=analysis.currentSimulation;
  const key=JSON.stringify([analysis.clientId,analysis.id,analysis.revision,current?.id,current?.stale,missing,guidance.fiscalDataUsed]);
  if(previous?.key===key&&current?.stale!==true)return previous;
  return {key,body:{requestId:crypto.randomUUID(),expectedRevision:analysis.revision,
    ...(current?.id?{refreshRegimes:true}:{}),...(missing.length?{confirmedMissingSectors:missing}:{})}};
}

// Check the publication receipt before changing the screen or following its link.
export function verifiedPublication(result,expected){
  const saved=verifyCompany(result?.analysis,expected.clientId,expected.id);
  const simulation=result.simulation,current=saved.currentSimulation;
  if(!uuid(simulation?._id)||current?.id!==simulation._id||saved.revision!==expected.revision||
    current.analysisRevision!==expected.revision||
    (simulation.analysisId!==undefined&&simulation.analysisId!==expected.id)||
    (simulation.clientId!==undefined&&simulation.clientId!==expected.clientId)){
    throw new Error('A geração da DRE ainda não foi confirmada. Confira a última versão salva desta empresa.');
  }
  return saved;
}

export function addCompanyDreButton(host,clientId,{analysisId,generationId,difalPolicy,label='Gerar DRE',saveAccounting,setBusy}={}){
  const button=document.createElement('button'),status=document.createElement('span');
  button.type='button';button.className='report-links';button.textContent=label;
  status.setAttribute('role','status');host.append(button,status);
  let request=null;
  button.onclick=async()=>{
    if(button.disabled)return;
    button.disabled=true;setBusy?.(true);status.textContent='Conferindo os dados salvos…';
    try{
      let id=analysisId,summary=null;
      if(!id){
        const list=await analysisRequest(base+'?'+new URLSearchParams({clientId,summary:'1'}));
        if(!Array.isArray(list.items)||list.items.length>1)throw new Error('Não foi possível identificar a análise da empresa.');
        let current=list.items[0];
        if(!current){
          const opened=await analysisRequest(base+'?summary=1',{method:'POST',body:{clientId,year:2027,regimeSelection:defaultRegimeSelection(),difalChoice:null,...(difalPolicy?{difalPolicy}:{})}});
          current=opened.analysis;
        }
        summary=verifyCompany(current,clientId);
        id=summary.id;
      }
      const path=base+'/'+encodeURIComponent(id);
      // A new fiscal link is checked by revision on PATCH, then verified in full.
      // Avoid loading the same empty fiscal slot again just before attaching it.
      const attach=summary&&generationId&&summary.fiscal?.data&&!summary.fiscal.data.generationId;
      let analysis=attach?summary:verifyCompany((await analysisRequest(path)).analysis,clientId,id);
      const editor=(sector)=>'/analyses.html?'+new URLSearchParams({id,sector});
      if(generationId&&analysis.fiscal.data.generationId&&analysis.fiscal.data.generationId!==generationId){
        if(saveAccounting){
          status.replaceChildren('O Fiscal mudou desde a abertura do simulador. ');
          const link=document.createElement('a');link.href=editor('fiscal');link.textContent='Conferir a análise atual';status.append(link);return;
        }
        status.textContent='Usando os relatórios fiscais atuais desta empresa…';
      }else if(generationId&&!analysis.fiscal.data.generationId){
        const fiscal=analysis.fiscal;
        // Attach only to an empty slot. A concurrent import changes the sector revision.
        await analysisRequest(path+'/fiscal?summary=1',{method:'PATCH',body:{expectedSectorRevision:fiscal.revision,
          expectedConfigRevision:analysis.config.revision,complete:false,data:{...fiscal.data,generationId,monthlyOverrides:null}}});
        analysis=verifyCompany((await analysisRequest(path)).analysis,clientId,id);
        if(analysis.fiscal.data.generationId!==generationId)throw new Error('O vínculo dos relatórios foi alterado. Confira a empresa novamente.');
      }
      if(saveAccounting){
        analysis=verifyCompany(await saveAccounting(analysis),clientId,id);
        if(generationId&&analysis.fiscal.data.generationId!==generationId)throw new Error('Os relatórios da empresa foram alterados. Reabra o simulador antes de gerar.');
      }
      analysis=await prepareSavedAccounting(analysis);
      const guidance=analysisGuidance(analysis);
      if(!guidance.canGenerate&&!guidance.currentResult){
        location.assign(editor(guidance.issues.some(issue=>issue.sector==='accounting')?'accounting':'fiscal'));return;
      }
      if(guidance.partialGeneration&&!confirm(guidance.generationConfirmation)){status.textContent='Geração cancelada.';return;}
      request=dreGenerationAttempt(analysis,guidance,request);
      status.textContent='Gerando a DRE…';
      const result=await analysisRequest(path+'/generate?summary=1',{method:'POST',body:request.body});
      const simulation=verifiedPublication(result,analysis).currentSimulation.id;
      location.assign('/simulator.html?'+new URLSearchParams({simulation,current:'1',analysis:id}));
    }catch(error){if(error.status===409||error.status===422)request=null;status.textContent=error.message;}
    finally{setBusy?.(false);button.disabled=false;}
  };
}
