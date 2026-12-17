const base='/api/v4/analyses/outgoing-difal';
const money=cents=>(cents/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const post=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const link=id=>'/simulator.html?'+new URLSearchParams({simulation:id,current:'1'});

export function mountOutgoingBatch(host,user,api){
  if(user.role!=='admin')return;
  host.innerHTML='<details class="history-item"><summary><strong>DIFAL de saída por empresa</strong></summary><p>Confira as vendas de janeiro a setembro. A geração publica os quatro regimes e respeita a opção “Não gerar”.</p><div class="history-item-actions"><button type="button" data-scan>Conferir vendas das empresas</button><button type="button" data-backup disabled>Baixar DREs anteriores</button><button type="button" data-publish disabled>Gerar quatro regimes das empresas elegíveis</button></div><p data-progress role="status"></p><ul data-results></ul></details>';
  const get=key=>host.querySelector('[data-'+key+']'),rows=get('results');
  const request=(url,options)=>api(url,undefined,options);
  let candidates=[],busy=false;
  const buttons=running=>{
    busy=running;get('scan').disabled=running;get('backup').disabled=running||!candidates.some(row=>row.currentId&&!row.done);
    get('publish').disabled=running||!candidates.some(row=>!row.done);
  };
  const message=value=>{get('progress').textContent=value;};
  function show(row,description,id){
    let line=row.line;
    if(!line){line=document.createElement('li');row.line=line;rows.append(line);}
    line.textContent=row.code+' · '+row.name+' — '+description;
    if(id){const anchor=document.createElement('a');anchor.href=link(id);anchor.textContent='Abrir DRE';line.append(' · ',anchor);}
  }
  async function workers(items,count,callback){
    let index=0;
    await Promise.all(Array.from({length:Math.min(count,items.length)},async()=>{while(index<items.length)await callback(items[index++]);}));
  }
  get('scan').onclick=async()=>{
    if(busy)return;buttons(true);candidates=[];rows.replaceChildren();
    let after=null,total=0,without=0,checked=0,zero=0,pending=0;
    const withSales=[];
    try{
      do {
        const page=await request(base+(after?'?after='+encodeURIComponent(after):''));
        for(const row of page.items){
          total++;
          if(row.jobId)withSales.push(row);
          else if(row.generationId){pending++;show(row,'Relatório de saídas vinculado indisponível.');}
          else without++;
        }
        after=page.after;message(total+' cadastros lidos.');
      }while(after);
      await workers(withSales,3,async row=>{
        try{
          const evidence=await request(base+'/check',post({clientId:row.clientId,jobId:row.jobId}));
          const linked=!!row.analysisId&&!!row.generationId&&row.generationId===evidence.generationId;
          Object.assign(row,{amountCents:evidence.amountCents,pendingLines:evidence.pendingLines,linked});
          if(evidence.amountCents>0){
            const detail=money(evidence.amountCents)+' em '+evidence.eligibleLines+' venda(s)'+(evidence.pendingLines?' · '+evidence.pendingLines+' linha(s) com UF pendente':'');
            if(row.linked){candidates.push(row);show(row,detail);}
            else{pending++;show(row,detail+' · É preciso vincular o relatório à análise fiscal.');}
          }else if(evidence.pendingLines){pending++;show(row,evidence.pendingLines+' venda(s) com UF pendente.');}
          else zero++;
        }catch(error){pending++;show(row,error.message);}
        checked++;message('Relatórios conferidos '+checked+' de '+withSales.length+'.');
      });
      message(total+' cadastros · '+without+' sem relatório · '+zero+' sem DIFAL de saída · '+pending+' a conferir · '+candidates.length+' empresa(s) elegível(is).');
    }catch(error){message(error.message);}finally{buttons(false);}
  };
  get('backup').onclick=async()=>{
    if(busy)return;buttons(true);
    try{
      const snapshots=[];
      for(const row of candidates.filter(row=>row.currentId&&!row.done)){
        const previous=await request('/api/v4/simulations/'+encodeURIComponent(row.currentId));
        if(previous._id!==row.currentId||previous.clientId!==row.clientId)throw new Error('A versão da empresa '+row.code+' mudou. Confira o lote novamente.');
        snapshots.push(JSON.stringify(previous)+'\n');message(snapshots.length+' DRE(s) copiadas.');
      }
      const blob=await new Response(new Blob(snapshots).stream().pipeThrough(new CompressionStream('gzip'))).blob();
      const url=URL.createObjectURL(blob),a=document.createElement('a');
      a.href=url;a.download='DREs_DIFAL_Saida_Originais.jsonl.gz';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),5000);message(snapshots.length+' DRE(s) anteriores disponíveis na cópia.');
    }catch(error){message(error.message);}finally{buttons(false);}
  };
  get('publish').onclick=async()=>{
    if(busy)return;buttons(true);
    const selected=candidates.filter(row=>!row.done);
    let processed=0;
    try{
      await workers(selected,2,async row=>{
        row.requestId??=crypto.randomUUID();
        try{
          const result=await request(base+'/generate',post({clientId:row.clientId,analysisId:row.analysisId,jobId:row.jobId,
            currentId:row.currentId,expectedRevision:row.revision,amountCents:row.amountCents,requestId:row.requestId}));
          row.done=true;
          const allocation=result.regimes.length?result.regimes.map(id=>id==='presumed'?'Lucro Presumido':'Lucro Real').join(' e '):'Não gerar';
          show(row,(result.published?'Publicada':'Conferida')+' · '+money(result.regimes.length?result.amountCents:0)+' · '+allocation+
            (result.partial.length?' · pendência já registrada em '+result.partial.join(', '):'')+(row.pendingLines?' · '+row.pendingLines+' linha(s) com UF pendente':''),result.simulationId);
        }catch(error){show(row,'Publicação pendente · '+error.message);}
        processed++;message(processed+' de '+selected.length+' processada(s).');
      });
      message(candidates.filter(row=>row.done).length+' de '+candidates.length+' empresa(s) com os quatro regimes conferidos e publicados.');
    }finally{buttons(false);}
  };
}
