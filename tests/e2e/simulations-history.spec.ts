import {test,expect} from '@playwright/test';
import {REPROCESS_VERSION} from '../../public/simulation-reprocess-contract.js';
const item={_id:'00000000-0000-4000-8000-000000000001',title:'Cenário com novas despesas',company:{code:'936',name:'EMPRESA DE TESTE'},year:2027,createdAt:'2026-09-30T16:00:00Z',createdBy:{id:'operator',name:'Equipe Teste'},annualRevenue:120000,bestRegimeId:'pure',bestRegimeName:'Simples Puro',bestAnnualProfit:50000,manuallyAdjusted:true,reportMonths:1};
async function session(page:any,user:any={_id:'operator',role:'operator',name:'Teste'}){
 await page.route('**/api/auth/session',(r:any)=>r.fulfill({json:{user}}));
 await page.route(/\/api\/v4\/simulations\/reprocess(?:\?.*)?$/,(r:any)=>r.fulfill({json:{version:REPROCESS_VERSION,total:0,counts:{queued:0,processing:0,ok:0,pending:0,failed:0},retryableFailed:0,inventoryComplete:true,hasMore:false,retryAfterMs:0,items:[],page:1,totalPages:1}}));
}
test('Simulation history searches, filters, paginates and exposes direct detail links on desktop/mobile',async({page},info)=>{
 await session(page);const queries:URLSearchParams[]=[];const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/v4/simulations?*',r=>{const params=new URL(r.request().url()).searchParams;queries.push(params);const filtered=!!params.get('search');return r.fulfill({json:{items:[{...item,year:Number(params.get('year')||2027)}],total:filtered?1:21,page:Number(params.get('page')),pageSize:20}});});
 await page.goto('/simulations.html');await expect(page.getByRole('heading',{name:'21 DREs salvas'})).toBeVisible();await expect(page.locator('[data-navigation="simulations"]')).toHaveAttribute('aria-current','page');
 await expect(page.getByRole('link',{name:'Abrir última DRE'})).toHaveAttribute('href','/simulator.html?simulation='+item._id+'&current=1');await expect(page.locator('.history-item')).toContainText('VALORES AJUSTADOS');
 await page.getByRole('button',{name:'Próxima',exact:true}).click();await expect(page.locator('.history-pager')).toContainText('Página 2 de 2');expect(queries.at(-1)?.get('page')).toBe('2');
 await page.getByLabel('Buscar simulações').fill('936');await page.getByRole('button',{name:'Buscar',exact:true}).click();await expect(page.getByRole('heading',{name:'1 DRE salva'})).toBeVisible();expect(queries.at(-1)?.get('search')).toBe('936');expect(queries.at(-1)?.get('page')).toBe('1');
 await page.getByLabel('Ano do cenário').selectOption('2028');await expect(page.locator('.history-tags')).toContainText('2028');expect(queries.at(-1)?.get('year')).toBe('2028');
 const desktop=info.outputPath('historico-simulacoes-desktop.png');await page.screenshot({path:desktop,fullPage:true});await info.attach('Histórico de simulações',{path:desktop,contentType:'image/png'});
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);const mobile=info.outputPath('historico-simulacoes-mobile.png');await page.screenshot({path:mobile,fullPage:true});await info.attach('Histórico mobile',{path:mobile,contentType:'image/png'});expect(errors).toEqual([]);
});
test('History handles empty data, escaped titles, server failure and session gate without showing stale items',async({page})=>{
 await session(page);let failure=true;
 await page.route('**/api/v4/simulations?*',r=>failure?r.fulfill({status:503,json:{message:'Falha temporária'}}):r.fulfill({json:{items:[],total:0,page:1,pageSize:20}}));
 await page.goto('/simulations.html');
 // The completed batch refreshes history once. Keep both reads failing until
 // its callback finishes, so the manual retry cannot race an automatic recovery.
 await expect(page.locator('#history-reprocess').getByRole('heading',{name:'Verificação concluída',exact:true})).toBeVisible();
 await expect(page.locator('#simulations-error')).toContainText('Falha temporária');
 const retry=page.getByRole('button',{name:'Tentar novamente',exact:true});await expect(retry).toBeVisible();
 failure=false;await retry.click();await expect(page.getByRole('heading',{name:'Seu histórico começa aqui.'})).toBeVisible();
 await page.route('**/api/v4/simulations?*',r=>r.fulfill({json:{items:[{...item,title:'<img src=x onerror=alert(1)>',company:{code:'936',name:'<script>bad</script>'},bestAnnualProfit:null,bestRegimeName:null}],total:1,page:1,pageSize:20}}));await page.reload();await expect(page.locator('.history-title')).toHaveText('<img src=x onerror=alert(1)>');await expect(page.locator('.history-title img')).toHaveCount(0);await expect(page.locator('.history-financials')).toContainText('Sem ranking neste cenário');
 await session(page,null);await page.reload();await expect(page.getByRole('heading',{name:'Entre para continuar'})).toBeVisible();await expect(page.locator('.history-item')).toHaveCount(0);
});
test('Cancelar exclusão não envia DELETE e devolve foco no desktop e celular',async({page},info)=>{
 await session(page);let deletes=0;
 await page.route('**/api/v4/simulations?*',r=>r.fulfill({json:{items:[item],total:1,page:1,pageSize:20}}));
 await page.route(/\/api\/v4\/simulations\/[a-f0-9-]{36}$/,r=>{if(r.request().method()==='DELETE')deletes++;return r.fulfill({json:{deleted:true,id:item._id}});});
 await page.goto('/simulations.html');
 const remove=page.locator(`button[data-delete-simulation="${item._id}"]`),dialog=page.getByRole('dialog',{name:/Excluir simulação/});
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:900});const previousUrl=page.url();await remove.click();expect(page.url()).toBe(previousUrl);
  await expect(dialog).toBeVisible();await expect(page.locator('#delete-simulation-cancel')).toBeFocused();
  await expect(page.locator('#delete-simulation-confirm')).toHaveText('Excluir definitivamente');
  await expect(page.locator('#delete-simulation-company')).toContainText(item.company.name);
  await expect(page.locator('#delete-simulation-title')).toHaveText(item.title);
  await expect(page.locator('#delete-simulation-year')).toContainText(String(item.year));
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  const shot=info.outputPath(`excluir-confirmacao-${width}.png`);await page.screenshot({path:shot});await info.attach(`Confirmação de exclusão ${width}`,{path:shot,contentType:'image/png'});
  if(width===1440)await page.locator('#delete-simulation-cancel').click();else await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();await expect(remove).toBeFocused();await expect(page.locator('.history-item')).toHaveCount(1);
 }
 expect(deletes).toBe(0);
});
test('Exclusão confirma somente o item escolhido, impede duplicação e permite repetir após falha',async({page})=>{
 await session(page,{_id:'admin',role:'admin',name:'Teste'});
 const other={...item,_id:'00000000-0000-4000-8000-000000000002',title:'Cenário preservado',company:{code:'937',name:'OUTRA EMPRESA'}};
 let items=[other,item];const deletions:string[]=[];let release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve);
 await page.route('**/api/v4/simulations?*',r=>r.fulfill({json:{items,total:items.length,page:1,pageSize:20}}));
 await page.route(/\/api\/v4\/simulations\/[a-f0-9-]{36}$/,async r=>{
  expect(r.request().method()).toBe('DELETE');deletions.push(new URL(r.request().url()).pathname);
  if(deletions.length===1){await gate;return r.fulfill({status:503,json:{message:'Falha temporária na exclusão. Tente novamente.'}});}
  items=[other];return r.fulfill({json:{deleted:true,id:item._id}});
 });
 await page.goto('/simulations.html');await page.locator(`[data-delete-simulation="${item._id}"]`).click();
 const dialog=page.getByRole('dialog',{name:/Excluir simulação/}),confirm=page.locator('#delete-simulation-confirm');
 const started=page.waitForRequest(r=>r.method()==='DELETE');await confirm.click();await started;
 try{
  await expect(confirm).toBeDisabled();await expect(page.locator('#delete-simulation-cancel')).toBeDisabled();
  await page.keyboard.press('Enter');await page.keyboard.press('Escape');await expect(dialog).toBeVisible();
  expect(deletions).toEqual([`/api/v4/simulations/${item._id}`]);
 }finally{release();}
 await expect(page.locator('#delete-simulation-error')).toContainText('Falha temporária');
 await expect(page.locator('.history-item')).toHaveCount(2);await expect(confirm).toBeEnabled();
 await confirm.click();await expect(dialog).toBeHidden();
 await expect(page.locator('.history-item')).toHaveCount(1);await expect(page.locator('.history-item')).toContainText(other.title);
 await expect(page.locator('#history-feedback')).toContainText('excluída');
 expect(deletions).toEqual([`/api/v4/simulations/${item._id}`,`/api/v4/simulations/${item._id}`]);
});
test('Excluir último item da página volta à página válida e conserva empresa, busca e ano',async({page})=>{
 await session(page);const clientId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';let deleted=false;const queries:URLSearchParams[]=[];
 const remaining=Array.from({length:20},(_,index)=>({...item,_id:`00000000-0000-4000-8000-${String(index+10).padStart(12,'0')}`,title:`Cenário preservado ${index+1}`,year:2028}));
 await page.route('**/api/v4/simulations?*',r=>{
  const params=new URL(r.request().url()).searchParams;queries.push(params);const pageNumber=Number(params.get('page'));
  return r.fulfill({json:{items:pageNumber===2?(deleted?[]:[{...item,year:2028}]):remaining,total:deleted?20:21,page:pageNumber,pageSize:20}});
 });
 await page.route(/\/api\/v4\/simulations\/[a-f0-9-]{36}$/,r=>{expect(r.request().method()).toBe('DELETE');expect(new URL(r.request().url()).pathname).toBe(`/api/v4/simulations/${item._id}`);deleted=true;return r.fulfill({json:{deleted:true,id:item._id}});});
 await page.goto(`/simulations.html?page=2&clientId=${clientId}&search=936&year=2028`);
 await expect(page.locator('.history-pager')).toContainText('Página 2 de 2');
 await page.locator(`[data-delete-simulation="${item._id}"]`).click();await page.locator('#delete-simulation-confirm').click();
 await expect(page.locator('.history-pager')).toContainText('Página 1 de 1');await expect(page.locator('.history-item')).toHaveCount(20);
 await expect(page.getByRole('heading',{name:'20 DREs salvas'})).toBeFocused();
 await expect(page.getByLabel('Buscar simulações')).toHaveValue('936');await expect(page.getByLabel('Ano do cenário')).toHaveValue('2028');
 const params=new URL(page.url()).searchParams;expect(Object.fromEntries(params)).toEqual({page:'1',clientId,search:'936',year:'2028'});
 expect(queries.at(-1)?.get('page')).toBe('1');
 expect(queries.every(q=>q.get('clientId')===clientId&&q.get('search')==='936'&&q.get('year')==='2028')).toBe(true);
});
test('Perfil de leitura pode rever simulações sem receber controles de exclusão',async({page})=>{
 await session(page,{_id:'viewer',role:'viewer',name:'Leitura'});let deletes=0;
 await page.route('**/api/v4/simulations?*',r=>r.fulfill({json:{items:[item],total:1,page:1,pageSize:20}}));
 await page.route(/\/api\/v4\/simulations\/[a-f0-9-]{36}$/,r=>{if(r.request().method()==='DELETE')deletes++;return r.fulfill({status:403,json:{message:'Sem permissão'}});});
 await page.goto('/simulations.html');await expect(page.getByRole('link',{name:'Abrir última DRE'})).toBeVisible();
 await expect(page.getByRole('link',{name:'Abrir última DRE'})).toHaveAttribute('href','/simulator.html?simulation='+item._id+'&current=1');
 await expect(page.locator('a[href*="historical=1"]')).toHaveCount(0);
 await expect(page.locator('[data-delete-simulation]')).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);expect(deletes).toBe(0);
});


test('Histórico diferencia competências, projeção legada e revisão sem alterar os totais salvos',async({page})=>{
 await session(page,{_id:'viewer',role:'viewer',name:'Leitura'});
 const projectedId=item._id,originalId='00000000-0000-4000-8000-000000000004',childId='00000000-0000-4000-8000-000000000002',unknownId='00000000-0000-4000-8000-000000000003';
 const analysisId='00000000-0000-4000-8000-000000000005';
 // One latest publication per company. A replaced parent is not a second result.
 const items=[
  {...item,calculationMethod:'AVERAGE_X12_V2',annualRevenue:120000},
  {...item,_id:childId,title:'Revisão por competência',calculationMethod:'REPORT_MONTHS_V1',reportMonths:3,reportPeriod:{startMonth:'2025-01',endMonth:'2025-03',months:3},annualRevenue:91234.56,bestAnnualProfit:1234.56,parentSimulationId:originalId,parentSimulationDeleted:true,currentAnalysisId:analysisId,reprocessing:{version:'REPORT_MONTHS_2026_10_V1',originalId,completedAt:'2026-10-22T12:00:00Z'}},
  {...item,_id:unknownId,title:'Histórico sem identificação do método',calculationMethod:null,annualRevenue:12345.67,parentSimulationId:'00000000-0000-4000-8000-000000000009',parentSimulationDeleted:true}
 ].map((saved,index)=>({...saved,clientId:'11111111-1111-4111-8111-11111111111'+index,
   company:{code:String(936+index),name:'Empresa de teste '+index},updatedSimulationId:null}));
 const methods:string[]=[];
 await page.route('**/api/v4/simulations?*',r=>{methods.push(r.request().method());return r.fulfill({json:{items,total:3,page:1,pageSize:20}});});
 await page.goto('/simulations.html');
 const projected=page.locator(`[data-simulation-id="${projectedId}"]`),child=page.locator(`[data-simulation-id="${childId}"]`),unknown=page.locator(`[data-simulation-id="${unknownId}"]`);
 await expect(page.locator('.history-item')).toHaveCount(3);
 await expect(page.locator('.history-summary dd').nth(1)).toHaveText('3');
 await expect(projected).toContainText('Receita anual projetada');await expect(projected).toContainText('Referência mensal × 12');
 await expect(projected.getByRole('link',{name:'Abrir última DRE'})).toHaveAttribute('href',`/simulator.html?simulation=${projectedId}&current=1`);
 await expect(page.locator(`[data-simulation-id="${originalId}"],a[href*="${originalId}"],a[href*="historical=1"]`)).toHaveCount(0);
 await expect(child).toContainText('POR COMPETÊNCIA');await expect(child).toContainText('REVISÃO AUTOMÁTICA');
 await expect(child).toContainText('Receita do período');await expect(child).toContainText('Soma de 3 competências · sem média');
 await expect(child).toContainText('01/2025 a 03/2025');await expect(child).toContainText('91.234,56');await expect(child).toContainText('1.234,56');
 await expect(child).not.toContainText('× 12');await expect(child.getByRole('link',{name:'Abrir última DRE'})).toHaveAttribute('href',`/simulator.html?simulation=${childId}&current=1&analysis=${analysisId}`);
 await expect(unknown).toContainText('Receita registrada');await expect(unknown).toContainText('Conforme simulação salva');await expect(unknown).toContainText('12.345,67');
 await expect(unknown).not.toContainText('× 12');await expect(unknown.getByRole('link',{name:'Abrir última DRE'})).toHaveAttribute('href',`/simulator.html?simulation=${unknownId}&current=1`);await expect(unknown.getByRole('link',{name:'Ver versão anterior'})).toHaveCount(0);
 await page.setViewportSize({width:320,height:800});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 expect(methods.every(method=>method==='GET')).toBe(true);await expect(page.locator('[data-delete-simulation]')).toHaveCount(0);
});


test('Versões parciais mostram meses efetivos e limpar filtros remove também o vínculo da empresa',async({page})=>{
 await session(page,{_id:'viewer',role:'viewer',name:'Leitura'});
 const clientId='cccccccc-cccc-4ccc-8ccc-cccccccccccc',queries:URLSearchParams[]=[];
 await page.route('**/api/v4/simulations?*',route=>{
  queries.push(new URL(route.request().url()).searchParams);
  return route.fulfill({json:{items:[{...item,clientId,calculationMethod:'REPORT_MONTHS_V1',reportMonths:3,bestAnnualProfit:-1234.56,analysisPeriod:{includedMonths:['2025-01','2025-03','2025-09']}}],total:1,page:1,pageSize:20}});
 });
 await page.goto(`/simulations.html?clientId=${clientId}&search=936&year=2028`);
 await expect(page.locator('.history-coverage')).toContainText('Jan/2025');
 await expect(page.locator('.history-coverage')).toContainText('Mar/2025');
 await expect(page.locator('.history-coverage')).toContainText('Set/2025');
 await expect(page.locator('.history-coverage')).not.toContainText('Fev/2025');
 await expect(page.locator('.history-coverage')).toContainText('3 de até 9 competências');
 await expect(page.locator('.history-summary')).toContainText('Empresas nesta página');
 await expect(page.locator('.history-financials .negative')).toContainText('1.234,56');
 await page.getByRole('button',{name:'Limpar',exact:true}).click();
 await expect(page.getByLabel('Buscar simulações')).toHaveValue('');
 await expect(page.getByLabel('Ano do cenário')).toHaveValue('');
 await expect(page.locator('.history-context')).toHaveCount(0);
 await expect.poll(()=>Object.fromEntries(queries.at(-1)!)).toEqual({page:'1'});
 await page.setViewportSize({width:320,height:700});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
