import {test as base,expect,type Page,type APIRequestContext} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {MongoClient,type Db} from 'mongodb';
import {hashPassword} from '../../src/security.ts';
import {readDreMonthlyCsv} from './dre-controls.ts';

type Credentials={id:string;email:string;password:string};
type Accounts={db:Db;workspaceId:string;accounting:Credentials;fiscal:Credentials};
const test=base.extend<{analysisAccounts:Accounts}>({
  analysisAccounts:async({},use)=>{
    expect(process.env.MONGODB_URI,'Use somente MongoDB descartável').toBeTruthy();
    const mongo=new MongoClient(process.env.MONGODB_URI!);await mongo.connect();
    const db=mongo.db(process.env.MONGODB_DB),workspaceId=process.env.WORKSPACE_ID||'maximum';
    const credentials=(sector:string)=>({id:randomUUID(),email:`analysis-${sector}-${randomUUID()}@example.test`,password:`Synthetic-analysis-${randomUUID()}`});
    const accounting=credentials('accounting'),fiscal=credentials('fiscal');
    try{
      for(const [account,role,name] of [[accounting,'admin','Contábil sintético'],[fiscal,'operator','Fiscal sintético']] as const){
        await db.collection<any>('users').insertOne({_id:account.id,workspaceId,email:account.email,name,role,active:true,
          mustChangePassword:false,passwordHash:await hashPassword(account.password),createdAt:new Date()});
      }
      await use({db,workspaceId,accounting,fiscal});
    }finally{
      await db.collection('sessions').deleteMany({workspaceId,userId:{$in:[accounting.id,fiscal.id]}});
      await db.collection<any>('users').deleteMany({workspaceId,_id:{$in:[accounting.id,fiscal.id]}});
      await mongo.close();
    }
  }
});

async function post(request:APIRequestContext,baseURL:string,path:string,data:unknown){
  const response=await request.post(path,{data,headers:{Origin:new URL(baseURL).origin}});
  expect(response.ok(),`${path}: ${await response.text()}`).toBe(true);return response.json();
}
async function get(request:APIRequestContext,path:string){
  const response=await request.get(path);expect(response.ok(),`${path}: ${await response.text()}`).toBe(true);return response.json();
}
async function signIn(request:APIRequestContext,baseURL:string,{email,password}:Credentials){
  await post(request,baseURL,'/api/auth/login',{email,password});
}
type WizardKind='new'|'fiscal'|'accounting'|'config';
const wizardSteps:Record<WizardKind,string[]>={
  new:['company','sector'],fiscal:['regimes','rbt12','documents','cbs-ibs','difal'],accounting:['values'],config:['choices']
};
async function wizardStep(page:Page,kind:WizardKind,step:string){
  const wizard=page.locator('#analysis-wizard'),steps=wizardSteps[kind];
  await expect(wizard).toBeVisible();await expect(wizard).toHaveAttribute('data-wizard-kind',kind);
  expect(steps).toContain(step);
  for(let attempt=0;attempt<steps.length;attempt++){
    const current=await wizard.getAttribute('data-wizard-step');expect(steps).toContain(current);
    if(current===step)return;
    await page.locator(steps.indexOf(current!)>steps.indexOf(step)?'#analysis-wizard-back':'#analysis-wizard-next').click();
    await expect(wizard).not.toHaveAttribute('data-wizard-step',current!);
  }
  await expect(wizard).toHaveAttribute('data-wizard-step',step);
}
async function closeWizard(page:Page){
  if(await page.locator('#analysis-wizard').isVisible()){
    await page.locator('#analysis-wizard-close').click();await expect(page.locator('#analysis-wizard')).not.toBeVisible();
  }
}
async function openSector(page:Page,sector:'fiscal'|'accounting',step?:string){
  const wizard=page.locator('#analysis-wizard'),opener=page.locator('[data-analysis-sector="'+sector+'"]').first();
  await expect(opener).toBeAttached();
  if(await wizard.isVisible()){
    const current=await wizard.getAttribute('data-wizard-kind');
    if(current!==sector){
      if(current==='fiscal'||current==='accounting')await wizard.locator('[data-analysis-sector="'+sector+'"]').click();
      else{await closeWizard(page);await opener.click();}
    }
  }else{
    await opener.click();
  }
  await expect(wizard).toBeVisible();await expect(wizard).toHaveAttribute('data-wizard-kind',sector);
  if(step)await wizardStep(page,sector,step);
}
async function openConfig(page:Page){
  await expect(page.locator('#analysis-open-config')).toBeAttached();
  await closeWizard(page);await page.locator('#analysis-open-config').click();await wizardStep(page,'config','choices');
}
async function saveConfig(page:Page){
  await wizardStep(page,'config','choices');await page.locator('#analysis-save-config').click();
  await expect(page.locator('#analysis-feedback')).toContainText('Escolhas salvas');
  await expect(page.locator('#analysis-wizard')).not.toBeVisible();
}
async function company(request:APIRequestContext,baseURL:string){
  const code=String(Number.parseInt(randomUUID().replaceAll('-','').slice(0,11),16));
  const created=await post(request,baseURL,'/api/v4/clients/import',{rows:[{code,name:`Empresa sintética análise ${code}`,uf:'MG'}]});
  return {id:created.items[0].id,code};
}
async function saveSector(page:Page,id:string,sector:'fiscal'|'accounting',complete=true){
  await openSector(page,sector,complete?(sector==='fiscal'?'difal':'values'):undefined);
  const saving=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/v4/analyses/${id}/${sector}`&&response.request().method()==='PATCH');
  await page.locator('#analysis-wizard button[value="'+(complete?'complete':'save')+'"]').click();
  const response=await saving;expect(response.ok(),await response.text()).toBe(true);
  const result=await response.json();await expect(page.locator('#analyses-app')).toHaveAttribute('aria-busy','false');
  if(complete)await expect(page.locator('#analysis-wizard')).not.toBeVisible();
  else await expect(page.locator('#analysis-wizard')).toBeVisible();
  return result.analysis;
}
async function generate(page:Page,id:string,from:'analysis'|'accounting'|'first'='analysis'){
  if(from!=='accounting')await closeWizard(page);
  const button=page.locator(from==='accounting'?'#analysis-accounting-form button[value="generate"]':'#analysis-generate');
  await expect(button).toBeEnabled();
  const saving=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/v4/analyses/${id}/generate`&&response.request().method()==='POST');
  await button.click();const response=await saving;
  if(from==='first')expect(response.request().postDataJSON()).not.toHaveProperty('refreshRegimes');
  if(from==='accounting')expect(response.request().postDataJSON().refreshRegimes).toBe(true);
  expect(response.status()).toBe(200);
  // Navigation can discard the Chromium response body; verify the persisted GET
  // opened by the application, rather than racing against that navigation.
  await expect(page.locator('#simulation-snapshot')).toBeVisible();
  const simulationId=new URL(page.url()).searchParams.get('simulation');expect(simulationId).toBeTruthy();
  return get(page.request,`/api/v4/simulations/${simulationId}`);
}
async function printComparison(page:Page,path:string){
  // The application calls print only once both letterhead images are decoded.
  await page.evaluate(()=>{window.print=()=>{document.documentElement.dataset.printReady='yes';};});
  await page.locator('#print-dre').click();
  await expect(page.locator('html')).toHaveAttribute('data-print-ready','yes');
  await expect(page.locator('#dre-print-document .dre-final-page')).toHaveCount(2);
  await page.pdf({path,format:'A4',landscape:true,printBackground:true,preferCSSPageSize:true});
}
function report(name:string,kind:'purchases'|'sales'){
  const header=Array(28).fill('');
  for(const [column,label] of [[0,'CNPJ / CPF / CNO'],[7,'Data Escrituração/Serviço'],[8,'Razão Social'],[9,'Estado'],[11,'Natureza'],[14,'Descrição'],[15,'Quantidade'],[16,'Valor Total'],[24,'Valor Desconto'],[25,'Valor Despesa Acessória'],[26,'Valor Frete'],[27,'Abatimento não Tributado']] as const)header[column]=label;
  const rows=Array.from({length:12},(_,index)=>index+1).map(month=>{
    const row=Array(28).fill('');row[0]='123.456.789-00';row[7]=`15/${String(month).padStart(2,'0')}/2025`;row[8]='Pessoa sintética';row[9]='MG';
    row[11]=kind==='sales'?'5102001':'1102001';row[14]='Operação sintética por competência';row[15]='1';
    // October–December deliberately carry large amounts; the new analysis must exclude them.
    row[16]=((kind==='sales'?1000:200)*(month<=2?month:month>=10?100:0)).toFixed(2).replace('.',',');
    for(const column of [24,25,26,27])row[column]='0,00';return row;
  });
  return {name,mimeType:'text/csv',buffer:Buffer.from([header,...rows].map(row=>row.join(';')).join('\r\n'),'latin1')};
}

test('Fiscal alterado após confirmar gera nova DRE com aviso e valores reais após confirmação',async({page,baseURL,analysisAccounts})=>{
  test.setTimeout(150_000);page.setDefaultTimeout(15_000);
  const {db,workspaceId,accounting}=analysisAccounts,errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await signIn(page.request,baseURL!,accounting);const client=await company(page.request,baseURL!);
  const opened=await post(page.request,baseURL!,'/api/v4/analyses',{clientId:client.id,year:2027,
    regimeSelection:{version:'REGIME_SELECTION_V1',selected:['presumed','actual']}}),id=opened.analysis.id;
  await page.goto(`/analyses.html?id=${id}&sector=fiscal`);await importInBrowser(page,client.code);await saveSector(page,id,'fiscal');
  await fillAverage(page,'2025',[100,50,0,20,0,0,0]);await saveSector(page,id,'accounting');
  const first=await generate(page,id);expect(first.result.annualRevenue).toBe(3000);
  const prior=await db.collection<any>('analyses').findOne({_id:id,workspaceId});
  const job=await db.collection<any>('lookupJobs').findOne({_id:first.source.sales.jobId,workspaceId});
  expect(job?.completedAt).toBeTruthy();
  await db.collection<any>('lookupJobs').updateOne({_id:job!._id,workspaceId},{$set:{completedAt:new Date(job!.completedAt.getTime()+1000)}});
  const summary=(await get(page.request,`/api/v4/analyses/${id}?summary=1`)).analysis;
  expect(summary.readiness.ready).toBe(true);
  let generatedPosts=0;
  page.on('request',request=>{if(new URL(request.url()).pathname===`/api/v4/analyses/${id}/generate`&&request.method()==='POST')generatedPosts++;});
  await page.goto(`/analyses.html?id=${id}`);await expect(page.locator('#analysis-generate')).toBeEnabled();
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:900});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  }
  await page.setViewportSize({width:1440,height:900});
  page.once('dialog',async dialog=>{expect(dialog.message()).toContain('pendente de reconfirmação');await dialog.dismiss();});
  await page.locator('#analysis-generate').click();expect(generatedPosts).toBe(0);
  await expect(page.locator('#analysis-generation')).toContainText('Fiscal está pendente de reconfirmação');
  page.once('dialog',async dialog=>{expect(dialog.message()).toContain('opções fiscais atuais');await dialog.accept();});
  const pending=await generate(page,id);
  expect(generatedPosts).toBe(1);expect(pending._id).not.toBe(first._id);
  expect(pending.partialData).toMatchObject({status:'INCOMPLETE',missingSectors:['fiscal'],fiscalDataUsed:true});
  expect(pending.result.annualRevenue).toBe(3000);
  expect(pending.result.regimes.every((regime:any)=>regime.dre.salaries===-900)).toBe(true);
  await expect(page.locator('[data-partial-data="fiscal"]')).toContainText('DRE com Fiscal pendente');
  await expect(page.locator('[data-partial-data="fiscal"]')).toContainText('opções fiscais atuais');
  expect((await page.request.get(`/api/v4/simulations/${first._id}`)).status()).toBe(404);
  const after=await db.collection<any>('analyses').findOne({_id:id,workspaceId});
  expect(after?.revision).toBe(prior?.revision);expect(after?.fiscal).toEqual(prior?.fiscal);expect(after?.accounting).toEqual(prior?.accounting);
  expect(errors).toEqual([]);
});
async function importInBrowser(page:Page,code:string){
  await openSector(page,'fiscal','documents');
  const analysisUrl=page.url();
  for(const kind of ['purchases','sales'] as const){
    const type=kind==='sales'?'SALES':'PURCHASES';
    await expect(page.locator('[data-analysis-document-uf]')).toHaveValue('MG');
    await page.locator(`[data-analysis-document-file="${type}"]`).setInputFiles(report(`${code}-${kind}.csv`,kind));
    await expect(page.locator(`[data-analysis-document="${type}"]`)).toContainText('Leitura concluída');
    await expect(page.locator(`[data-analysis-document-error="${type}"]`)).toHaveCount(0);
    await expect(page).toHaveURL(analysisUrl);
  }
  await openSector(page,'fiscal','rbt12');
}
async function openDetails(page:Page,id:string){
  const detail=page.locator('#'+id);await expect(detail).toBeAttached();
  if(await detail.getAttribute('open')===null)await detail.locator(':scope > summary').click();
  await expect(detail).toHaveJSProperty('open',true);
}
async function fillAverage(page:Page,year:string,values:(number|null)[]){
  await openSector(page,'accounting','values');
  const sourceYear=page.locator('#analysis-new-source-year');
  if(await sourceYear.getAttribute('readonly')===null)await sourceYear.fill(year);
  else await expect(sourceYear).toHaveValue(year);
  const keys=['salariesCents','rentCents','cardExpensesCents','benefitsCents','adminExpensesCents','financialExpensesCents','financialIncomeCents'];
  for(let i=0;i<keys.length;i++)if(values[i]!==null)await page.locator(`[data-accounting-average="${keys[i]}"]`).fill(String(values[i]??0));
}

test('Relatórios de doze meses geram Jan–Set, nove despesas e composição comercial com histórico compartilhado',async({page,browser,baseURL,analysisAccounts},info)=>{
  test.setTimeout(180_000);page.setDefaultTimeout(15_000);
  const {db,workspaceId,accounting,fiscal}=analysisAccounts,errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await signIn(page.request,baseURL!,accounting);const client=await company(page.request,baseURL!);
  await page.goto('/analyses.html?view=new');await page.locator('#analysis-company-search').fill(client.code);
  await page.locator(`[data-analysis-client="${client.id}"]`).click();
  await expect(page.locator('#analysis-wizard')).toHaveAttribute('data-wizard-step','sector');
  await page.locator('input[name="sector"][value="accounting"]').check();
  await page.screenshot({path:info.outputPath('analysis-setup-desktop.png'),fullPage:true});
  await page.locator('#analysis-open-company').click();await openSector(page,'accounting','values');
  const id=new URL(page.url()).searchParams.get('id')!;expect(id).toBeTruthy();
  await openConfig(page);
  await page.locator('#analysis-config-form input[name="regime"][value="pure"]').uncheck();
  await page.locator('#analysis-config-form input[name="regime"][value="hybrid"]').uncheck();
  await saveConfig(page);await openSector(page,'accounting','values');
  await expect(page.locator('#analysis-generate')).toBeDisabled();
  await fillAverage(page,'2026',[100,50,10,20,null]);
  await page.locator('#analysis-wizard button[value="complete"]').click();
  await expect(page.locator('#analysis-error')).toContainText('Use zero somente');
  await expect(page.locator('#analysis-wizard')).toHaveAttribute('data-wizard-step','values');
  await expect(page.locator('[data-accounting-average="salariesCents"]')).toHaveValue('100');
  await page.locator('[data-accounting-average="adminExpensesCents"]').fill('0');
  // Keep the provisional 2026 year; Fiscal below identifies 2025 and retains the saved average.
  let analysis=await saveSector(page,id,'accounting');
  expect(analysis.accounting.status).toBe('COMPLETE');expect(analysis.fiscal.status).toBe('DRAFT');expect(analysis.readiness.ready).toBe(false);
  expect(analysis.periodPolicy).toBe('JAN_SEP_V1');
  expect(analysis.accounting.data.monthlyAverage).toMatchObject({version:'MONTHLY_AVERAGE_V1',values:{salariesCents:10000}});
  expect(analysis.accounting.data.months[0].sourceMonth).toBe('2026-01');
  expect(analysis.accounting.data.months.map((row:any)=>row.salariesCents)).toEqual(Array(9).fill(10000));
  await page.screenshot({path:info.outputPath('analysis-overview-desktop.png'),fullPage:true});
  await openSector(page,'accounting','values');
  await page.screenshot({path:info.outputPath('analysis-accounting-desktop.png'),fullPage:true});

  const fiscalContext=await browser.newContext({baseURL});
  try{
    await signIn(fiscalContext.request,baseURL!,fiscal);const fiscalPage=await fiscalContext.newPage();
    fiscalPage.on('pageerror',error=>errors.push(error.message));const requests:string[]=[];
    fiscalPage.on('request',request=>{const path=new URL(request.url()).pathname;if(path.includes('simples'))requests.push(path);});
    await fiscalPage.goto(`/analyses.html?id=${id}&sector=fiscal`);
    await openSector(fiscalPage,'fiscal','documents');
    await expect(fiscalPage.locator('#analysis-rbt12-pdf,#analysis-rbt12')).toHaveCount(0);
    await importInBrowser(fiscalPage,client.code);
    await expect(fiscalPage.locator('#analysis-rbt12-pdf,#analysis-rbt12')).toHaveCount(0);
    await openSector(fiscalPage,'fiscal','documents');
    await fiscalPage.screenshot({path:info.outputPath('analysis-fiscal-desktop.png'),fullPage:true});
    analysis=await saveSector(fiscalPage,id,'fiscal');expect(analysis.readiness.ready).toBe(true);
    expect(analysis.accounting.updatedBy.id).toBe(accounting.id);expect(analysis.fiscal.updatedBy.id).toBe(fiscal.id);
    const first=await generate(fiscalPage,id,'first');
    expect(first.analysisId).toBe(id);expect(first.rbt12Source).toBe('NOT_PROVIDED');expect(first.rbt12Extraction).toBeNull();
    expect(first.draft.rbt12).toBeNull();expect(first.rbt12Schedule.source).toBe('REPORT_SALES');
    expect(analysis.config.regimeSelection.selected).toEqual(['presumed','actual']);
    expect(first.result.regimes.map((row:any)=>row.id)).toEqual(['pure','hybrid','presumed','actual']);expect(first.result.annualRevenue).toBe(3000);
    expect(first.reportMonths).toBe(9);
    expect(first.source.analysisPeriod).toMatchObject({version:'JAN_SEP_V1',sourceYear:2025,months:9,complete:true,
      excludedMonths:['2025-10','2025-11','2025-12'],missingMonths:[]});
    expect(first.source.monthlyReports.map((row:any)=>row.sourceMonth)).toEqual(Array.from({length:9},(_,index)=>'2025-0'+(index+1)));
    expect(first.source.commercialComposition.revenue).toMatchObject({grossCents:300000,returnsCents:0,totalCents:300000,percentDenominatorCents:300000});
    expect(first.source.commercialComposition.revenue.byCustomerType.find((row:any)=>row.key==='B2C')).toMatchObject({totalCents:300000,percent:100});
    expect(first.source.commercialComposition.purchases.totalCents).toBe(60000);
    expect(first.source.commercialComposition.purchases.byTaxStatus.find((row:any)=>row.key==='CPF')).toMatchObject({totalCents:60000,percent:100});
    expect(first.monthlyInputs.map((row:any)=>row.values)).toEqual(Array.from({length:9},()=>
      ({serviceRevenue:0,salaries:100,rent:50,cardExpenses:10,benefits:20,adminExpenses:0,financialExpenses:0,financialIncome:0})));
    const storedAccounting=await db.collection<any>('analyses').findOne({_id:id,workspaceId});
    expect(storedAccounting?.accounting.data.months[0].sourceMonth).toBe('2026-01');
    expect(storedAccounting?.accounting.data.months.map((row:any)=>row.salariesCents)).toEqual(Array(9).fill(10000));
    await expect(fiscalPage.locator('#dre-demonstrativo table thead th:not(:first-child)')).toHaveCount(4);
    await expect(fiscalPage.locator('#dre-demonstrativo [data-dre-row="revenue"] td')).toHaveCount(4);
    await expect(fiscalPage.locator('#dre-demonstrativo [data-dre-row="revenue"] td').first()).toHaveText('R$ 3.000,00');
    await expect(fiscalPage.locator('[data-commercial-side="revenue"] [data-commercial-total]')).toHaveText('R$ 3.000,00');
    await expect(fiscalPage.locator('[data-commercial-side="purchases"] [data-commercial-total]')).toHaveText('R$ 600,00');
    await expect(fiscalPage.locator('[data-commercial-side="purchases"] [data-commercial-group="CPF"] [data-commercial-percent]')).toHaveText('100,00%');
    expect(requests).toEqual([]);
    expect(await db.collection('analyses').countDocuments({workspaceId,clientId:client.id})).toBe(1);
    const jobIds=[first.source.purchases.jobId,first.source.sales.jobId];
    const frozenRows=await db.collection('purchaseLines').find({workspaceId,jobId:{$in:jobIds}}).sort({jobId:1,index:1}).toArray();
    expect(frozenRows).toHaveLength(24);

    const rows=await readDreMonthlyCsv(fiscalPage);
    expect(rows.some(row=>row[0]==='Lucro Presumido')).toBe(true);expect(rows.some(row=>row[0]==='Lucro Real')).toBe(true);
    for(const label of ['Simples Puro','Simples Híbrido'])expect(rows.some(row=>row[0]===label)).toBe(true);
    expect(rows.flat().some(cell=>cell.includes('Consolidado Jan–Set'))).toBe(true);
    const monthlyHeader=rows.find(row=>row[0]==='Regime'&&row[3]==='Indicador');
    expect(monthlyHeader).toBeTruthy();
    expect(monthlyHeader!.slice(6,15)).toEqual(['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro']);
    expect(monthlyHeader!.slice(15)).toEqual(['Consolidado Jan–Set / indicador do período','Observações','Referências']);
    await printComparison(fiscalPage,info.outputPath('analysis-four-regimes-complete.pdf'));

    // A new login resumes shared costs; publication keeps only the latest DRE.
    await page.goto(`/analyses.html?id=${id}&sector=accounting`);
    await openSector(page,'accounting','values');
    await expect(page.locator('[data-accounting-average="salariesCents"]')).toHaveValue('100.00');

    await page.locator('[data-accounting-average="salariesCents"]').fill('150');
    analysis=await saveSector(page,id,'accounting',false);
    expect(analysis.currentSimulation).toMatchObject({id:first._id,stale:true});await expect(page.locator('#analysis-generate')).toBeEnabled();
    expect(analysis.readiness).toMatchObject({canCompleteAccounting:true,partial:{allowed:false,missingSectors:[]}});
    expect(await get(page.request,`/api/v4/simulations/${first._id}`)).toEqual(first);
    await saveSector(page,id,'accounting');const second=await generate(page,id);
    expect(second._id).not.toBe(first._id);expect(second.parentSimulationId).toBe(first._id);expect(second.monthlyInputs[0].values.salaries).toBe(150);
    expect((await page.request.get(`/api/v4/simulations/${first._id}`)).status()).toBe(404);
    expect(await db.collection('purchaseLines').find({workspaceId,jobId:{$in:jobIds}}).sort({jobId:1,index:1}).toArray()).toEqual(frozenRows);
    await page.locator('#edit-analysis').click();await openConfig(page);
    await expect(page.locator('#analysis-settings')).toContainText('A nova DRE inclui os quatro regimes');
    await page.locator('#analysis-config-form input[name="regime"][value="presumed"]').uncheck();
    await saveConfig(page);
    await page.goto(`/analyses.html?id=${id}&sector=fiscal`);await saveSector(page,id,'fiscal');
    await page.goto(`/analyses.html?id=${id}&sector=accounting`);await saveSector(page,id,'accounting');
    const single=await generate(page,id);expect(single.result.regimes.map((row:any)=>row.id)).toEqual(['pure','hybrid','presumed','actual']);
    await expect(page.locator('#dre-demonstrativo table thead th:not(:first-child)')).toHaveCount(4);
    await expect(page.locator('#dre-display-status')).toContainText('4 de 4 regimes gerados');
    await page.locator('[data-dre-visible-regime="presumed"]').click();
    await expect(page.locator('#dre-display-status')).toContainText('3 de 4 regimes gerados');
    expect((await get(page.request,`/api/v4/analyses/${id}`)).analysis.config.regimeSelection.selected).toEqual(['actual']);
    expect((await get(page.request,`/api/v4/simulations/${single._id}`)).result.regimes).toEqual(single.result.regimes);
    await expect(page.locator('#dre-demonstrativo [data-dre-row="revenue"] td')).toHaveCount(3);
    await printComparison(page,info.outputPath('analysis-three-regimes-complete.pdf'));

    // Saving from the accounting form must refresh all regimes, including the hidden one.
    await page.goto(`/analyses.html?id=${id}&sector=accounting`);
    await openSector(page,'accounting','values');
    const salaries=page.locator('[data-accounting-average="salariesCents"]');
    await expect(salaries).toHaveValue('150.00');
    await salaries.fill('175');
    const updated=await generate(page,id,'accounting');
    expect(updated._id).not.toBe(single._id);
    expect(updated.parentSimulationId).toBe(single._id);
    expect(updated.analysisRevision).toBeGreaterThan(single.analysisRevision);
    expect(updated.result.regimes.map((row:any)=>row.id)).toEqual(['pure','hybrid','presumed','actual']);
    expect(updated.monthlyInputs.map((row:any)=>row.values.salaries)).toEqual(Array(9).fill(175));
    for(const [index,regime] of updated.result.regimes.entries()){
      expect(regime.available).toBe(true);
      expect(single.result.regimes[index].dre.salaries).toBe(-1350);
      expect(regime.dre.salaries).toBe(-1575);
      expect(regime.dre.netProfit).toBeLessThan(single.result.regimes[index].dre.netProfit);
      expect(updated.result.monthlyResults.map((month:any)=>month.result.regimes[index].dre.salaries)).toEqual(Array(9).fill(-175));
    }
    const money=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
    const verifyUpdated=async()=>{
      await expect(page.locator('#dre-display-status')).toContainText('4 de 4 regimes gerados');
      expect(new URL(page.url()).searchParams.get('simulation')).toBe(updated._id);
      for(const key of ['salaries','netProfit']){
        const cells=page.locator(`#dre-demonstrativo [data-dre-row="${key}"] td .dre-amount`);
        await expect(cells).toHaveText(updated.result.regimes.map((row:any)=>money.format(row.dre[key])));
      }
    };
    await verifyUpdated();
    await page.reload();
    await verifyUpdated();
    expect((await get(page.request,`/api/v4/simulations/${updated._id}`)).result.regimes).toEqual(updated.result.regimes);
    expect((await get(page.request,`/api/v4/analyses/${id}`)).analysis.config.regimeSelection.selected).toEqual(['actual']);

    // A second explicit request must reach the server even without changes to the form.
    await page.goto(`/analyses.html?id=${id}&sector=accounting`);
    await openSector(page,'accounting','values');
    await expect(salaries).toHaveValue('175.00');
    const verified=await generate(page,id,'accounting');
    expect(verified.result.regimes).toEqual(updated.result.regimes);
    expect(verified.monthlyInputs).toEqual(updated.monthlyInputs);
    await expect(page.locator('#dre-display-status')).toContainText('4 de 4 regimes gerados');
    await page.goto(`/analyses.html?id=${id}&view=versions`);
    await expect(page.locator('[data-analysis-version]')).toHaveCount(1);
    await expect(page.locator(`[data-analysis-version="${verified._id}"]`)).toContainText('Última DRE salva');
    const versions=await get(page.request,`/api/v4/analyses/${id}/versions`);expect(versions.items.filter((row:any)=>row.current)).toHaveLength(1);
    expect(await db.collection('analyses').countDocuments({workspaceId,clientId:client.id})).toBe(1);
    for(const width of [390,320]){
      await page.setViewportSize({width,height:960});await page.goto(`/analyses.html?id=${id}&sector=accounting`);
      await openSector(page,'accounting','values');
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      await page.screenshot({path:info.outputPath(`analysis-accounting-${width}.png`),fullPage:true});
    }
    expect(errors).toEqual([]);
  }finally{await fiscalContext.close();}
});

test('PDF escolhido exige leitura confirmada, trocar regimes preserva a referência e conflito mantém campos digitados',async({page,browser,baseURL,analysisAccounts})=>{
  test.setTimeout(120_000);
  await signIn(page.request,baseURL!,analysisAccounts.accounting);const client=await company(page.request,baseURL!);
  let analysis=(await post(page.request,baseURL!,'/api/v4/analyses',{clientId:client.id,year:2027,regimeSelection:{version:'REGIME_SELECTION_V1',selected:['pure','hybrid']}})).analysis;
  const id=analysis.id;await page.goto(`/analyses.html?id=${id}&sector=fiscal`);await importInBrowser(page,client.code);
  await expect(page.locator('#analysis-extrato-none')).toHaveAttribute('aria-pressed','true');
  await page.locator('#analysis-extrato-pdf').click();
  await expect(page.locator('#analysis-rbt12-pdf')).toBeVisible();
  await wizardStep(page,'fiscal','difal');
  const incomplete=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/v4/analyses/${id}/fiscal`&&response.request().method()==='PATCH');
  await page.locator('#analysis-wizard button[value="complete"]').click();expect((await incomplete).ok()).toBe(false);
  await expect(page.locator('#analysis-wizard')).toHaveAttribute('data-wizard-step','rbt12');
  await expect(page.locator('#analysis-error')).toBeVisible();await page.locator('#analysis-extrato-manual').click();
  await page.locator('#analysis-rbt12').fill('100000');await page.locator('#analysis-rbt12-confirm').check();
  analysis=await saveSector(page,id,'fiscal');expect(analysis.fiscal.data).toMatchObject({rbt12Source:'MANUAL',rbt12:100000,rbt12ManualConfirmed:true,rbt12DocumentId:null});
  await openConfig(page);
  await page.locator('#analysis-config-form input[name="regime"][value="pure"]').uncheck();
  await page.locator('#analysis-config-form input[name="regime"][value="hybrid"]').uncheck();
  await page.locator('#analysis-config-form input[name="regime"][value="actual"]').check();
  await saveConfig(page);await openSector(page,'fiscal','documents');
  await expect(page.locator('#analysis-rbt12')).toHaveValue('100000.00');
  analysis=await saveSector(page,id,'fiscal');expect(analysis.fiscal.data).toMatchObject({rbt12Source:'MANUAL',rbt12:100000,rbt12DocumentId:null,rbt12ExtractionId:null,rbt12ManualConfirmed:true});
  expect(analysis.config.regimeSelection.selected).toEqual(['actual']);

  await page.goto(`/analyses.html?id=${id}&sector=accounting`);
  await fillAverage(page,'2025',[100,0,0,0,0]);
  await saveSector(page,id,'accounting');
  const context=await browser.newContext({baseURL});
  try{
    await signIn(context.request,baseURL!,analysisAccounts.fiscal);const concurrent=await context.newPage();
    await concurrent.goto(`/analyses.html?id=${id}&sector=accounting`);
    await openSector(concurrent,'accounting','values');
    await expect(concurrent.locator('[data-accounting-average="salariesCents"]')).toHaveValue('100.00');

    await concurrent.locator('[data-accounting-average="salariesCents"]').fill('222');
    await openSector(page,'accounting','values');

    await page.locator('[data-accounting-average="salariesCents"]').fill('111');await saveSector(page,id,'accounting');
    await wizardStep(concurrent,'accounting','values');
    const conflict=concurrent.waitForResponse(response=>new URL(response.url()).pathname===`/api/v4/analyses/${id}/accounting`&&response.request().method()==='PATCH');
    await concurrent.locator('#analysis-wizard button[value="complete"]').click();expect((await conflict).status()).toBe(409);
    await expect(concurrent.locator('#analysis-wizard #analysis-error')).toContainText('Seus campos continuam nesta tela');
    await wizardStep(concurrent,'accounting','values');
    await expect(concurrent.locator('[data-accounting-average="salariesCents"]')).toHaveValue('222');
    expect((await get(page.request,`/api/v4/analyses/${id}`)).analysis.accounting.data.months[0].salariesCents).toBe(11100);
    concurrent.on('dialog',dialog=>dialog.accept());await concurrent.getByRole('button',{name:'Recarregar o trabalho salvo'}).click();
    await expect(concurrent.locator('[data-accounting-average="salariesCents"]')).toHaveValue('111.00');
    const saved=await generate(concurrent,id);expect(saved.result.regimes.map((row:any)=>row.id)).toEqual(['pure','hybrid','presumed','actual']);expect(saved.rbt12Source).toBe('MANUAL');
  }finally{await context.close();}
});

test('Análise conclui e exporta sem RBT12 ou PDF; informar PGDAS-D manualmente cria nova versão sem alterar a anterior',async({page,baseURL,analysisAccounts},info)=>{
  test.setTimeout(150_000);page.setDefaultTimeout(15_000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await signIn(page.request,baseURL!,analysisAccounts.accounting);const client=await company(page.request,baseURL!);
  let analysis=(await post(page.request,baseURL!,'/api/v4/analyses',{clientId:client.id,year:2027,
    regimeSelection:{version:'REGIME_SELECTION_V1',selected:['pure','hybrid','presumed','actual']}})).analysis;
  const id=analysis.id;await page.goto(`/analyses.html?id=${id}&sector=fiscal`);await importInBrowser(page,client.code);
  await expect(page.locator('#analysis-extrato-none')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('[data-rbt12-not-provided]')).toContainText('Você pode concluir a análise sem RBT12 ou extrato');
  await expect(page.locator('#analysis-rbt12-pdf,#analysis-rbt12')).toHaveCount(0);
  // A selected but unfinished manual entry can be explicitly abandoned.
  await page.locator('#analysis-extrato-manual').click();await page.locator('#analysis-rbt12').fill('-1');
  await page.locator('#analysis-extrato-none').click();await expect(page.locator('#analysis-extrato-none')).toHaveAttribute('aria-pressed','true');
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:900});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.screenshot({path:info.outputPath(`analysis-rbt12-optional-${width}.png`),fullPage:true});
  }
  await page.setViewportSize({width:1440,height:1000});
  analysis=await saveSector(page,id,'fiscal');
  expect(analysis.fiscal.data).toMatchObject({rbt12Source:'NOT_PROVIDED',rbt12:null,rbt12DocumentId:null,rbt12ExtractionId:null,rbt12ManualConfirmed:false});
  expect(analysis.fiscal.status).toBe('COMPLETE');
  await fillAverage(page,'2025',[0,0,0,0,0]);
  analysis=await saveSector(page,id,'accounting');expect(analysis.readiness.ready).toBe(true);
  const first=await generate(page,id);
  expect(first.rbt12Source).toBe('NOT_PROVIDED');expect(first.draft.rbt12).toBeNull();
  expect(first.rbt12Extraction).toBeNull();expect(first.rbt12Manual).toBeUndefined();
  expect(first.rbt12Schedule.source).toBe('REPORT_SALES');
  expect(first.result.regimes.filter((row:any)=>row.available).map((row:any)=>row.id)).toEqual(['pure','hybrid','presumed','actual']);
  expect(first.result.simplesDiagnostic).toMatchObject({available:true,rbt12Min:1000,rbt12Max:3000});
  expect(first.result.monthlyResults.map((month:any)=>month.engineInput.rbt12)).toEqual([1000,1000,...Array(7).fill(3000)]);
  await expect(page.locator('#dre-demonstrativo [data-dre-row=netProfit]')).toBeVisible();
  await expect(page.locator('#tax-demonstrativo [data-rbt12-managerial]')).toContainText('relatórios de vendas');
  await page.locator('#tax-demonstrativo .dre-tax-details > summary').filter({hasText:'Conferir cálculo dos impostos'}).click();
  await expect(page.locator('#tax-demonstrativo [data-simples-diagnostic]')).toContainText('Cálculo disponível');
  await expect(page.locator('#simulation-snapshot')).toContainText('RBT12 gerencial');
  await expect(page.locator('#simulation-result')).not.toContainText('NaN');
  const downloading=page.waitForEvent('download');await page.locator('#export-dre-csv').click();
  const download=await downloading,stream=await download.createReadStream();let csv='';for await(const chunk of stream!)csv+=chunk;
  expect(csv).toContain('RBT12 gerencial');expect(csv).toContain('Relatórios de vendas');expect(csv).not.toContain('Os cenários do Simples não foram calculados');
  expect(csv).not.toContain('RBT12 fixa: 0');
  await page.screenshot({path:info.outputPath('analysis-without-rbt12-result.png'),fullPage:true});
  await page.reload();await expect(page.locator('#dre-demonstrativo [data-dre-row=netProfit]')).toBeVisible();
  await expect(page.locator('#tax-demonstrativo [data-rbt12-managerial]')).toContainText('relatórios de vendas');
  await page.locator('#tax-demonstrativo .dre-tax-details > summary').filter({hasText:'Conferir cálculo dos impostos'}).click();
  await expect(page.locator('#tax-demonstrativo [data-simples-diagnostic]')).toContainText('Cálculo disponível');
  expect(await get(page.request,`/api/v4/simulations/${first._id}`)).toEqual(first);

  await page.goto(`/analyses.html?id=${id}&sector=fiscal`);await openSector(page,'fiscal','rbt12');
  await expect(page.locator('#analysis-extrato-none')).toHaveAttribute('aria-pressed','true');
  await page.locator('#analysis-extrato-manual').click();await expect(page.locator('#analysis-rbt12-pdf')).toHaveCount(0);
  await expect(page.locator('label[for="analysis-rbt12"]')).toContainText('PGDAS-D');
  await page.locator('#analysis-rbt12').fill('150000');await page.locator('#analysis-rbt12-confirm').check();
  await saveSector(page,id,'fiscal');const second=await generate(page,id);
  expect(second.rbt12Source).toBe('MANUAL');expect(second.draft.rbt12).toBe(150000);expect(second.rbt12Extraction).toBeNull();
  expect(second.result.regimes.every((row:any)=>row.available)).toBe(true);
  expect(second.parentSimulationId).toBe(first._id);expect(second._id).not.toBe(first._id);
  expect((await page.request.get(`/api/v4/simulations/${first._id}`)).status()).toBe(404);
  expect(errors).toEqual([]);
});
