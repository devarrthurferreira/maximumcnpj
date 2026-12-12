import {expectConsolidatedDre,readDreMonthlyCsv,dreMonthlyValues} from './dre-controls.ts';
import {MongoClient} from 'mongodb';
import {mockStatement,statementHistory,documentId} from './extrato-helper.ts';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import {test} from './isolated-auth-test.ts';
import { randomUUID } from 'node:crypto';

// This flow uses the running application and disposable MongoDB throughout.
// CPF-only reports finish locally. The Python extraction transport is mocked with a
// matching trusted synthetic record; all Node persistence and authentication remain real.
async function post(request: APIRequestContext, baseURL: string, path: string, data: unknown) {
  const response = await request.post(path, { data, headers: { Origin: new URL(baseURL).origin } });
  expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
  return response.json();
}

async function get(request: APIRequestContext, path: string) {
  const response = await request.get(path);
  expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
  return response.json();
}

async function signIn(request: APIRequestContext, baseURL: string) {
  expect(process.env.ADMIN_EMAIL, 'Run with the disposable MongoDB/seed environment').toBeTruthy();
  expect(process.env.ADMIN_PASSWORD, 'Run with the disposable MongoDB/seed environment').toBeTruthy();
  await post(request, baseURL, '/api/auth/login', {
    email: process.env.ADMIN_EMAIL,
    password: process.env.ADMIN_PASSWORD,
  });
  const session = await get(request, '/api/auth/session');
  expect(session.user.role).toBe('admin');
  expect(session.user.mustChangePassword).toBe(false);
}

async function generate(page: Page) {
  const saved = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/v4/simulations' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Gerar simulação', exact: true }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  const snapshot = await response.json();
  await expect(page.locator('#simulation-save-status')).toContainText('Simulação salva');
  await expect(page.locator('#saved-simulation-link')).toHaveAttribute('href', `/simulator.html?simulation=${snapshot._id}&current=1`);
  await expect(page.locator('[data-dre-visible-regime]:checked')).toHaveCount(4);
  await expect(page.locator('#dre-demonstrativo [data-dre-row="netProfit"] td')).toHaveCount(4);
  return snapshot;
}

function septemberStatement(){
  const original=statementHistory(),next={...original.rbt12Window[0],period:'08/2026',month:'2026-08',usedInRbt12:true};
  const priorRevenues=[...original.priorRevenues,next].map(row=>({...row,usedInRbt12:row.month>='2025-09'}));
  return {...original,pa:'09/2026',priorRevenues,rbt12Window:priorRevenues.slice(-12),
    rbt12Basis:{...original.rbt12Basis,startMonth:'2025-09',endMonth:'2026-08'}};
}
async function openCompleteDre(page:Page){
  await expect(page.locator('#dre-demonstrativo [data-dre-row="netProfit"]')).toBeVisible();
  await expect(page.locator('#dre-demonstrativo [data-dre-row="salaries"]')).toBeVisible();
}

test('Simulação persistida preserva o extrato e os lançamentos ao reabrir e mantém somente a última DRE', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const origin = baseURL!;
  const browserErrors: string[] = [];
  page.on('pageerror', error => browserErrors.push(error.message));
  await signIn(page.request, origin);

  const code = String(Number.parseInt(randomUUID().replaceAll('-', '').slice(0, 12), 16));
  const companyName = `Empresa sintética persistência ${code}`;
  const catalog = await post(page.request, origin, '/api/v4/clients/import', {
    rows: [{ code, name: companyName }],
  });
  expect(catalog.success).toBe(1);
  const clientId = catalog.items[0].id;
  const generationId = randomUUID();
  await post(page.request, origin, '/api/v4/generations', {
    generationId, clientIds: [clientId], requiredReports: ['PURCHASES', 'SALES'],
  });

  const jobIds: Record<string, string> = {};
  for (const [kind, totalCents] of [['purchases', 450_000], ['sales', 1_200_000]] as const) {
    const attached = await post(page.request, origin, `/api/v4/generations/${generationId}/${kind}`, {
      clientId, importId: randomUUID(), fileName: `${code}-${kind}.csv`, expectedRows: 3,
    });
    jobIds[kind] = attached.job._id;
    await post(page.request, origin, `/api/v4/${kind}/${attached.job._id}/rows`, {
      offset: 0,
      rows: [{
        document: '12345678900', name: 'Sem movimento em janeiro', serviceDate: '2026-01-15', quantity: '1',
        natureCode: kind === 'sales' ? '5102' : '1102', description: 'Competência confirmada', recipientUf: 'SP',
        grossCents: 0, discountCents: 0, accessoryCents: 0, freightCents: 0, abatementCents: 0, totalCents: 0,
      },{
        document: '12345678900', name: 'Pessoa sintética', serviceDate: '2026-08-15', quantity: '1',
        natureCode: kind === 'sales' ? '5102' : '1102', description: 'Operação sintética', recipientUf: 'SP',
        grossCents: totalCents + 2_000, discountCents: 2_500, accessoryCents: 999,
        freightCents: 800, abatementCents: 300, totalCents,
      },{
        document: '12345678900', name: 'Sem movimento em setembro', serviceDate: '2026-09-15', quantity: '1',
        natureCode: kind === 'sales' ? '5102' : '1102', description: 'Competência confirmada', recipientUf: 'SP',
        grossCents: 0, discountCents: 0, accessoryCents: 0, freightCents: 0, abatementCents: 0, totalCents: 0,
      }],
    });
    const completed = await post(page.request, origin, `/api/v4/${kind}/${attached.job._id}/finalize`, {});
    expect(completed.status).toBe('COMPLETED');
    expect(completed.summary.unique).toBe(0);
  }

  await page.goto(`/simulator.html?generation=${generationId}&client=${clientId}`);
  await page.locator('#report-competence').selectOption('7');
  await expect(page.locator('#salesCpfCents')).toHaveValue('12000.00');
  await expect(page.locator('#purchasesNonOptantCents')).toHaveValue('4500.00');
  await expect(page.locator('#period-months')).toBeDisabled();
  await expect(page.locator('#period-months')).toHaveValue('9');
  await expect(page.locator('#period-confirm')).toBeChecked();
  await expect(page.locator('#salesRevenue')).toHaveValue('12000.00');
  await expect(page.locator('#purchasesNonOptantCents')).toHaveValue('4500.00');
  const extractionId=randomUUID(),statement=septemberStatement();
  const mongo=new MongoClient(process.env.MONGODB_URI!);
  try{await mongo.connect();await mongo.db(process.env.MONGODB_DB).collection('simplesExtractions').insertOne({
    _id:extractionId as any,clientId,workspaceId:process.env.WORKSPACE_ID||'maximum',parserVersion:'SIMPLES_SECTION_22_V2',fileName:'sintetico.pdf',fileSha256:'synthetic',result:statement
  });}finally{await mongo.close();}
  await mockStatement(page,15000000,extractionId);
  await page.route('**/api/simples?*',route=>route.fulfill({json:{extractionId,documentId,clientId,originalStored:true,searchableStored:true,fileName:'sintetico.pdf',...statement}}));
  await page.locator('#rbt12-pdf').setInputFiles({name:'sintetico.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-synthetic-transport-only')});
  await page.locator('#rbt12-read').click();await expect(page.locator('#rbt12')).toHaveValue('150000.00');
  const manual = { serviceRevenue: 1250.50, salaries: 900, benefits: 150, adminExpenses: 99.95, rent: 800, cardExpenses: 60 };
  for (const [id, value] of Object.entries(manual)) await page.locator(`#${id}`).fill(String(value));
  await page.locator('#simulation-year').selectOption('2028');
  await page.locator('#sales-annex').selectOption('2');
  await page.locator('#service-annex').selectOption('5');

  const first = await generate(page);
  expect(first).toMatchObject({
    generationId, clientId, company: { code, name: companyName },
    reportMonths: 9, analysisPeriod:{version:'JAN_SEP_V1',complete:true},periodBasis: 'COLUMN_H', periodConfirmed: true, monthlyGroupsUnit: 'BRL', parentSimulationId: null,
    monthlyGroups: { salesOptantCents: 0, salesNonOptantCents: 0, salesCpfCents: 12000, purchasesOptantCents: 0, purchasesNonOptantCents: 4500 },
    draft: { year: 2028, salesAnnex: 2, serviceAnnex: 5, rbt12: 150000, values: { ...manual, salesRevenue: 12000, simplePurchases: 0, regularPurchases: 4500 } },
    source: { purchases: { jobId: jobIds.purchases, totalCents: 450_000 }, sales: { jobId: jobIds.sales, totalCents: 1_200_000 } },
    result: { annualRevenue: 13_250.50 },
  });
  expect(first.result.regimes).toHaveLength(4);
  expect(first.rbt12Schedule.complete).toBe(true);expect(first.rbt12Schedule.rows).toHaveLength(9);
  expect(first.rbt12Schedule.rows[7]).toMatchObject({sourceMonth:'2026-08',rbt12Cents:15000000,startMonth:'2025-08',endMonth:'2026-07'});
  expect(first.rbt12Schedule.rows[8]).toMatchObject({sourceMonth:'2026-09',rbt12Cents:15000000,startMonth:'2025-09',endMonth:'2026-08'});
  expect(first.result.monthlyResults[0].engineInput.rbt12).toBe(150000);
  expect(first.monthlyDre.months).toHaveLength(9);expect(first.monthlyDre.rbt12Reference.rbt12Cents).toBe(15000000);
  expect(first.result.memory.length).toBeGreaterThan(0);
  expect(first.createdAt).toBeTruthy();
  expect(first.createdBy.id).toBeTruthy();
  expect(first.modelVersion).toBe(first.result.version);
  const original = await get(page.request, `/api/v4/simulations/${first._id}`);
  expect(original).toEqual(first);
  await openCompleteDre(page);
  // Compare cells consistently: innerText adds table separators and CSS uppercase,
  // while Playwright's default toHaveText reads the underlying textContent.
  const originalDre = await page.locator('.sim-dre tbody tr > *').allTextContents();
  await expectConsolidatedDre(page);
  // Missing issuer UF blocks the August purchase credit in all three regimes
  // that settle CBS/IBS outside the DAS, despite a complete RBT12 schedule.
  expect(first.result.monthlyResults[7]).toMatchObject({sourceMonth:'2026-08',result:{regimes:[
    {id:'pure',available:true,dre:{revenue:13_250.50}},
    {id:'hybrid',available:false,status:expect.stringMatching(/Crédito de CBS\/IBS pendente.*ICMS pendente:.*sem UF confirmada/)},
    {id:'presumed',available:false,status:expect.stringMatching(/Receita para a presunção indisponível.*CBS e IBS/)},
    {id:'actual',available:false,status:expect.stringMatching(/Resultado antes de IRPJ\/CSLL indisponível/)},
  ]}});
  // September resumes Simples independently. Presumido and Real still depend
  // on the incomplete August base for their cumulative Jan–Sep provision.
  const monthlyCsv=await readDreMonthlyCsv(page);
  for(const regime of ['Simples Puro','Simples Híbrido','Lucro Presumido','Lucro Real']){
    const values=dreMonthlyValues(monthlyCsv,regime,'Receita Total utilizada');
    const august=regime==='Simples Puro'?'13250,50':'Não disponível';
    const september=regime.startsWith('Simples')?'0,00':'Não disponível';
    expect(values).toEqual([...Array(7).fill('0,00'),august,september,august]);
  }
  await expectConsolidatedDre(page);


  // A new context has no cookies or sessionStorage from the original tab.
  // Reopening through history must therefore fetch the immutable server snapshot.
  const fresh = await browser.newContext({ baseURL: origin });
  try {
    await signIn(fresh.request, origin);
    const reopened = await fresh.newPage();
    reopened.on('pageerror', error => browserErrors.push(error.message));
    await reopened.goto('/simulations.html');
    await reopened.locator('#simulation-search').fill(code);
    await reopened.locator('#history-filters').getByRole('button', { name: 'Buscar', exact: true }).click();
    const permalink = `/simulator.html?simulation=${first._id}&current=1`;
    const historyLink = reopened.locator(`#history-results a[href^="${permalink}"]`);
    await expect(reopened.locator('#history-results')).toContainText(companyName);
    await expect(historyLink).toBeVisible();
    await historyLink.click();
    await expect(reopened.locator('#simulation-snapshot')).toBeVisible();
    await expect(reopened).toHaveURL(origin+permalink);
    await expect(reopened.locator('#simulator-form')).toHaveCount(0);
    await expect(reopened.locator('#simulation-snapshot .sim-captured-details')).toContainText('RBT12 de referência do PA 09/2026: R$ 150.000,00');
    const august=reopened.locator('#simulation-snapshot table tbody tr').filter({hasText:'2026-08'});
    await expect(august).toContainText('12.000,00');await expect(august).toContainText('1.250,50');
    await expect(reopened.locator('.sim-snapshot-meta')).toContainText('2028 · Vendas: Anexo II');
    await expect(reopened.locator('.sim-snapshot-meta')).toContainText('Serviços: Anexo V');
    await openCompleteDre(reopened);await expect(reopened.locator('.sim-dre tbody tr > *')).toHaveText(originalDre);
    expect(await get(fresh.request, `/api/v4/simulations/${first._id}`)).toEqual(original);

    await reopened.locator('#create-version').click();
    await expect(reopened.locator('#simulator-form')).toBeVisible();
    await expect(reopened.locator('#period-months')).toHaveValue('9');
    await expect(reopened.locator('#period-months')).toBeDisabled();
    await reopened.locator('#report-competence').selectOption('7');
    await expect(reopened.locator('#serviceRevenue')).toHaveValue('1250.50');
    await expect(reopened.locator('#purchasesNonOptantCents')).toHaveValue('4500.00');
    await expect(reopened.locator('#sales-annex')).toHaveValue('2');
    await expect(reopened.locator('#service-annex')).toHaveValue('5');
    await expect(reopened.locator('#simulation-year')).toHaveValue('2028');
    await expect(reopened.locator('#period-confirm')).toBeChecked();
    await expect(reopened.locator('#period-confirm')).toBeDisabled();
    await expect(reopened.locator('#rbt12')).toHaveValue('150000.00');
    await reopened.locator('#serviceRevenue').fill('1750.50');
    const second = await generate(reopened);
    expect(second._id).not.toBe(first._id);
    expect(second.parentSimulationId).toBe(first._id);
    expect(second.draft.values.serviceRevenue).toBe(1750.50);
    expect(second.result.annualRevenue).toBe(13_750.50);
    expect(second.source).toEqual(first.source);
    expect(second.result.regimes).not.toEqual(first.result.regimes);
    expect(second.rbt12Schedule).toEqual(first.rbt12Schedule);
    // The legacy form is now linked to the company's analysis. Publishing
    // replaces the prior snapshot while preserving the source documents.
    const secondUrl=`/simulator.html?simulation=${second._id}&current=1`;
    const latest=await get(fresh.request,`/api/v4/simulations/${second._id}`);
    expect(latest).toEqual({...second,parentSimulationDeleted:true});
    const secondDre=await reopened.locator('.sim-dre tbody tr > *').allTextContents();
    expect(secondDre).not.toEqual(originalDre);
    expect((await fresh.request.get(`/api/v4/simulations/${first._id}`)).status()).toBe(404);
    const history=await get(fresh.request,`/api/v4/simulations?clientId=${clientId}`);
    expect(history.total).toBe(1);
    expect(history.items.map((item:{_id:string})=>item._id)).toEqual([second._id]);
    await reopened.goto(secondUrl);
    await expect(reopened.locator('#simulation-snapshot')).toBeVisible();
    await openCompleteDre(reopened);
    await expect(reopened.locator('.sim-dre tbody tr > *')).toHaveText(secondDre);

    // Removing the imports leaves the latest DRE, its source and the PDF extraction intact.
    const generationDb=new MongoClient(process.env.MONGODB_URI!);
    try{
      await generationDb.connect();const db=generationDb.db(process.env.MONGODB_DB),workspaceId=process.env.WORKSPACE_ID||'maximum';
      const ids=Object.values(jobIds),chunks=ids.map(id=>`lookup:${id}:0`);
      expect(await db.collection('simulations').countDocuments({clientId,workspaceId})).toBe(1);
      expect(await db.collection('simulations').findOne({_id:first._id,workspaceId})).toBeNull();
      expect(await db.collection('simulations').countDocuments({_id:second._id,workspaceId})).toBe(1);
      expect(await db.collection<any>('lookupJobs').countDocuments({_id:{$in:ids},workspaceId})).toBe(2);
      expect(await db.collection('purchaseLines').countDocuments({jobId:{$in:ids},workspaceId})).toBe(6);
      expect(await db.collection<any>('chunks').countDocuments({_id:{$in:chunks},workspaceId})).toBe(2);
      await reopened.goto('/generations.html?view=history');await reopened.locator(`button[data-delete-generation="${generationId}"]`).click();
      await expect(reopened.locator('#delete-generation-target')).toContainText(companyName);
      const deletingGeneration=reopened.waitForResponse(response=>new URL(response.url()).pathname===`/api/v4/generations/${generationId}`&&response.request().method()==='DELETE');
      await reopened.locator('#delete-generation-confirm').click();
      const generationDeleted=await deletingGeneration;expect(generationDeleted.ok(),await generationDeleted.text()).toBe(true);
      expect(await generationDeleted.json()).toEqual({deleted:true,id:generationId});
      await expect(reopened.locator(`[data-generation-id="${generationId}"]`)).toHaveCount(0);
      expect((await fresh.request.get(`/api/v4/generations/${generationId}`)).status()).toBe(404);
      expect(await db.collection<any>('generations').countDocuments({_id:generationId,workspaceId})).toBe(0);
      expect(await db.collection<any>('lookupJobs').countDocuments({_id:{$in:ids},workspaceId})).toBe(0);
      for(const collection of ['purchaseLines','lookupStage','lookupItems'])expect(await db.collection(collection).countDocuments({jobId:{$in:ids},workspaceId})).toBe(0);
      expect(await db.collection<any>('chunks').countDocuments({_id:{$in:chunks},workspaceId})).toBe(0);
      expect(await db.collection<any>('clients').countDocuments({_id:clientId,workspaceId})).toBe(1);
      expect(await db.collection<any>('simplesExtractions').countDocuments({_id:extractionId,workspaceId})).toBe(1);
      expect(await get(fresh.request,`/api/v4/simulations/${second._id}`)).toEqual(latest);
      await reopened.goto(secondUrl);await openCompleteDre(reopened);await expect(reopened.locator('.sim-dre tbody tr > *')).toHaveText(secondDre);
    }finally{await generationDb.close();}

    // Deleting that DRE explicitly cannot revive its superseded parent.
    await reopened.goto(`/simulations.html?clientId=${clientId}`);
    await expect(reopened.locator(`#history-results a[href^="${secondUrl}"]`)).toBeVisible();
    await expect(reopened.locator(`#history-results a[href^="${permalink}"]`)).toHaveCount(0);
    await reopened.locator(`[data-delete-simulation="${second._id}"]`).click();
    await expect(reopened.locator('#delete-simulation-company')).toContainText(companyName);
    const deletion=reopened.waitForResponse(response=>new URL(response.url()).pathname===`/api/v4/simulations/${second._id}`&&response.request().method()==='DELETE');
    await reopened.locator('#delete-simulation-confirm').click();
    const deleted=await deletion;expect(deleted.ok(),await deleted.text()).toBe(true);
    expect(await deleted.json()).toEqual({deleted:true,id:second._id});
    await expect(reopened.locator(`[data-delete-simulation="${second._id}"]`)).toHaveCount(0);
    expect((await fresh.request.get(`/api/v4/simulations/${second._id}`)).status()).toBe(404);
    const afterDelete=await get(fresh.request,`/api/v4/simulations?clientId=${clientId}`);
    expect(afterDelete.total).toBe(0);expect(afterDelete.items).toEqual([]);
    const deletionDb=new MongoClient(process.env.MONGODB_URI!);
    try{
      await deletionDb.connect();const db=deletionDb.db(process.env.MONGODB_DB),workspaceId=process.env.WORKSPACE_ID||'maximum';
      expect(await db.collection('simulations').countDocuments({clientId,workspaceId})).toBe(0);
      expect(await db.collection('simplesExtractions').countDocuments({_id:extractionId as any,workspaceId})).toBe(1);
    }finally{await deletionDb.close();}
    expect(browserErrors).toEqual([]);
  } finally {
    await fresh.close();
  }
});
