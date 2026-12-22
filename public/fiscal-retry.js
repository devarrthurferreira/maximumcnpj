// Only wrap operations with stable import IDs, offsets, or server-side checkpoints.
export function automaticFiscalRequest(request, progress, {signal, active=()=>true, sleep=delay}={}) {
  return async (...args)=>{
    let retries=0, throttled=0;
    for(;;){
      if(signal?.aborted || !active()) throw new DOMException('Operação interrompida.','AbortError');
      try { return await request(...args); }
      catch(e){
        if(signal?.aborted || !active() || e.name==='AbortError') throw e;
        const limited=e.status===429 || e.code==='RATE_LIMIT';
        const temporary=['DATABASE_TIMEOUT','DATABASE_UNAVAILABLE','JOB_BUSY','GENERATION_BUSY','STORAGE_BUSY','NETWORK_TIMEOUT','NETWORK_ERROR','RESPONSE_INVALID','STORAGE_MEASUREMENT_UNAVAILABLE'].includes(e.code) ||
          e.retryable===true || (!e.code && [408,502,503,504].includes(e.status)) ||
          (e instanceof TypeError && /fetch|network|load failed/i.test(e.message));
        if(limited ? ++throttled>17 : (!temporary || ++retries>10)) throw e;
        const seconds=limited ? 60 : Math.min(30,2**retries);
        progress((limited?'Limite temporário de gravação.':'Aguardando confirmação do servidor.')+
          ' Nova tentativa automática em '+seconds+' s. Mantenha esta aba aberta.');
        await sleep(seconds*1000,signal);
      }
    }
  };
}
function delay(ms,signal){
  return new Promise((resolve,reject)=>{
    const cancel=()=>{clearTimeout(timer);reject(new DOMException('Operação interrompida.','AbortError'));};
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',cancel);resolve();},ms);
    if(signal?.aborted)cancel();
    else signal?.addEventListener('abort',cancel,{once:true});
  });
}
