import {test,expect,type Page,type Locator,type TestInfo} from '@playwright/test';
import {irpjQuarterlyFixture} from '../fixtures/irpj-quarterly.mjs';
import {buildDrePresentation} from '../../public/simulator-dre.js';
import {showDreRegimes} from './dre-controls.ts';
import {irpjRowLabel} from '../../public/simulator-irpj-display.js';

const memoryKeys=['irpjTaxBase','irpjAdditionalLimit','irpjBaseWithinLimit','irpjExcessBase',
  'irpjNormalAssessed','irpjAdditionalAssessed','irpjTotalAssessed','irpjPreviousProvision','irpjCurrentMovement'];
const money=(value:number)=>value.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ');
const numeric=(value:number)=>value.toLocaleString('pt-BR',{useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:2});

async function open(page:Page,saved:any){
  await page.route('**/api/**',route=>route.fulfill({status:404,json:{message:'Rota fora do cenário sintético.'}}));
  await page.route('**/api/auth/session',route=>route.fulfill({json:{user:{_id:'synthetic',role:'viewer',name:'Conferência sintética de IRPJ'}}}));
  await page.route('**/api/v4/simulations/'+saved._id,route=>route.fulfill({json:saved}));
  await page.goto('/simulator.html?simulation='+saved._id);
  await expect(page.locator('#dre-display-period')).toHaveCount(0);
  await expect(page.locator('#dre-demonstrativo')).toHaveAttribute('data-dre-period','annual');
  await expect(page.locator('#tax-demonstrativo')).toHaveAttribute('data-tax-period','annual');
}
async function downloadText(page:Page,selector:string){
  const pending=page.waitForEvent('download');await page.locator(selector).click();
  const stream=await (await pending).createReadStream();let content='';
  for await(const chunk of stream!)content+=chunk;
  return content;
}
async function captureIrpj(page:Page,table:Locator,panel:Locator,info:TestInfo,name:string){
  const style='.simulator-clean .topbar, .simulator-clean > .skip{visibility:hidden!important}';
  for(const [suffix,locator] of [['impostos',table],['memoria',panel],['dre',page.locator('#dre-demonstrativo > .dre-table-wrap')]] as const){
    const path=info.outputPath(name+'-'+suffix+'.png');
    await locator.screenshot({path,style});await info.attach(name+' · '+suffix,{path,contentType:'image/png'});
  }
}

test('Presumido com histórico parcial exibe a estimativa nas duas tabelas e na exportação',async({page})=>{
  const saved=irpjQuarterlyFixture({months:[4,5,6,7,8,9],sales:[450000,450000,450000,300000,300000,300000],rents:[]});
  await open(page,saved);
  const taxes=page.locator('#tax-demonstrativo');
  await expect(taxes.locator('#dre-display-status')).toContainText('6 de 9 competências');
  await expect(taxes.locator('[data-presumed-partial-history]')).toContainText('saldo comprovado');
  await expect(taxes.locator('[data-dre-pending-regime]')).toHaveCount(0);
  for(const [key,value] of [['irpj',29862.50],['csll',22605.75]] as const){
    await expect(taxes.locator(`[data-tax-row="${key}"] td`).nth(2)).toHaveText(money(value));
    await expect(page.locator(`#dre-demonstrativo [data-dre-row="${key}"] td`).nth(2)).toHaveText(money(-value));
  }
  const csv=await downloadText(page,'#export-dre-csv');
  expect(csv).toContain('saldo comprovado');
  expect(csv).toContain(';29862,50;');
  await showDreRegimes(page,['actual']);
  await expect(taxes.locator('[data-presumed-partial-history]')).toHaveCount(0);
});

test('Impostos fica fora da DRE consolidada e conserva a memória acumulada Jan–Set e os quatro regimes',async({page},info)=>{
  const saved:any=irpjQuarterlyFixture(),before=JSON.stringify(saved),writes:string[]=[],errors:string[]=[];
  const presentation=buildDrePresentation({...saved,calendar:saved.monthlyDre});
  const rows=presentation.irpjReconciliation!.rows;
  const expected=(key:string,id='actual',month?:number)=>{
    const row=rows.find(item=>item.key===key)!;
    return month===undefined?row.values[id]!:row.monthlyValues[id][month]!;
  };
  expect(expected('irpjNormalAssessed','presumed')).toBe(12315.32);
  expect(expected('irpjAdditionalAssessed','presumed')).toBe(2210.21);
  expect(expected('irpjTotalAssessed','presumed')).toBe(14525.53);
  expect(expected('irpjTotalAssessed')).toBe(3000);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(request.url().includes('/api/')&&!['GET','HEAD'].includes(request.method()))writes.push(request.method());});
  await page.setViewportSize({width:1440,height:1000});await open(page,saved);
  const dre=page.locator('#dre-demonstrativo'),taxes=page.locator('#tax-demonstrativo'),table=taxes.locator(':scope > .dre-tax-table'),panel=taxes.locator('[data-irpj-reconciliation="dre"]');
  await expect(panel).toHaveCount(1);await expect(panel).toHaveAttribute('data-irpj-version','IRPJ_RECONCILIATION_V2');
  await expect(panel.locator('.dre-irpj-table tbody tr')).toHaveCount(9);
  await taxes.locator('.dre-tax-details > summary').click();
  expect(await table.locator('[data-tax-row]').evaluateAll(rows=>rows.map(row=>(row as HTMLElement).dataset.taxRow)))
    .toEqual(['das','icmsNet','cbsIbsNet','irpj','csll','icmsAnticipation','difal','payroll','totalTaxes','taxBurden','grossAfterCosts','ebitda','ebitdaMargin','netProfit','netMargin']);
  await expect(table.locator('[data-dre-row="icmsAnticipation"] td')).toHaveText(['—','—','—','—']);
  await expect(table.locator('[data-dre-row="irpj"] td')).toHaveText(['R$ 0,00','R$ 0,00','R$ 14.525,53','R$ 3.000,00']);
  await expect(dre.locator('[data-dre-row="irpj"] td')).toHaveText(['R$ 0,00','R$ 0,00','-R$ 14.525,53','-R$ 3.000,00']);
  expect(await taxes.evaluate(element=>element.parentElement===document.querySelector('#dre-demonstrativo')?.parentElement)).toBe(true);
  await expect(dre.locator('[data-tax-statement],[data-irpj-reconciliation],[data-icms-reconciliation]')).toHaveCount(0);
  await expect(taxes.locator('[data-dre-combined-rate]')).toContainText('10,50%');
  await expect(taxes.locator('.dre-tax-legend')).toContainText('D = débito · C = crédito');
  for(const key of memoryKeys){
    await expect(table.locator(`[data-dre-row="${key}"]`)).toHaveCount(0);
    const values=panel.locator(`[data-dre-row="${key}"] td`);
    await expect(values).toHaveText(['—','—',money(expected(key,'presumed')),money(expected(key))]);
  }
  await expect(panel.locator('.dre-percent')).toHaveCount(0);
  await expect(panel.locator('.dre-irpj-note')).toContainText('Acumulado − provisão anterior = movimento reconhecido na DRE');
  await showDreRegimes(page,['actual']);
  await expect(panel).toHaveAttribute('data-irpj-period','annual');
  await expect(panel.locator('.dre-irpj-table thead th')).toHaveText(['Conferência do IRPJ','Lucro Real']);
  for(const key of memoryKeys)await expect(panel.locator(`[data-dre-row="${key}"] td`)).toHaveText(money(expected(key)));
  const actual=saved.result.regimes.find((item:any)=>item.id==='actual');
  await expect(table.locator('[data-dre-row="totalTaxes"] td')).toHaveText(money(actual.totalTaxes));
  await expect(dre.locator('[data-dre-row="netProfit"] td')).toHaveText(money(actual.dre.netProfit));
  await expect(table.locator('[data-dre-row="netProfit"] td')).toHaveText(money(actual.dre.netProfit));
  await expect(panel.locator('[data-irpj-provisional]')).toContainText('3 de 9 competências');
  await expect(panel).toContainText('ACUMULADO JAN–SET');
  await expect(panel).toContainText('R$ 20.000 por competência incluída');
  await expect(panel).not.toContainText('IRPJ normal · 15% por trimestre');
  await captureIrpj(page,table,panel,info,'desktop-1440-impostos');
  const raw=JSON.parse(await downloadText(page,'#export-simulation'));
  expect(raw.result).toEqual(saved.result);expect(raw.monthlyDre).toEqual(saved.monthlyDre);
  expect(writes).toEqual([]);expect(errors).toEqual([]);expect(JSON.stringify(saved)).toBe(before);
});

test('CSV e impressão distinguem acumulados e movimentos e preservam o regime visível',async({page})=>{
  const saved:any=irpjQuarterlyFixture();await open(page,saved);
  await showDreRegimes(page,['actual']);
  await expect(page.locator('#dre-report-period')).toHaveCount(0);
  const csv=await downloadText(page,'#export-dre-csv'),lines=csv.split('\r\n');
  const header=lines.find(line=>line.startsWith('"Escopo";'))!;
  expect(header).toContain('"Lucro Real"');expect(header).not.toContain('Lucro Presumido');expect(header).not.toContain('Simples');
  const memory=lines.filter(line=>line.startsWith('"Memória informativa do IRPJ";'));
  expect(memory).toHaveLength(9);
  const presentation=buildDrePresentation({...saved,calendar:saved.monthlyDre});
  for(const row of presentation.irpjReconciliation!.rows){
    const line=memory.find(line=>line.includes(';"'+irpjRowLabel(row,presentation)+'";'))!;
    expect(line).toContain(';'+numeric(row.values.actual!)+';');expect(line).toContain('Informativo: não somar novamente à DRE.');
  }
  const total=lines.filter(line=>line.startsWith('"Impostos";"Impostos";"IRPJ";'));
  expect(total).toHaveLength(1);expect(total[0]).toContain(';3000,00;');
  expect(lines.some(line=>line.startsWith('"DRE";')&&line.includes(';"IRPJ";'))).toBe(false);
  const parts=lines.filter(line=>line.startsWith('"Detalhamento informativo";"Composição do IRPJ";'));
  expect(parts).toHaveLength(2);expect(parts[0]).toContain(';-3000,00;');expect(parts[1]).toContain(';0,00;');
  expect(csv).toContain('"Movimento de IRPJ no mês";"detail";"BRL";23000,00;-20000,00;0,00;3000,00;');
  expect(csv).toContain('"Provisão mensal do IRPJ";"Lucro Real";"2025-02";');
  await page.evaluate(()=>{window.print=()=>{};});await page.locator('#print-dre').click();
  const printed=page.locator('#dre-print-document'),pages=printed.locator('.dre-final-page');
  await expect(pages).toHaveCount(2);
  await expect(pages.first()).toContainText('IRPJ e CSLL acumulados de janeiro a setembro');
  await expect(pages.first().locator('thead th')).toHaveText(['Impostos','Lucro Real']);
  await expect(pages.first().locator('[data-dre-row="irpj"] td')).toHaveText('R$ 3.000,00');
  await expect(pages.last().locator('[data-dre-row="irpj"] td')).toHaveText('-R$ 3.000,00');
  await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
  await expect(printed).toHaveCount(0);
});

test('captura da provisão acumulada ausente e Simples pendente preservam indisponibilidade e total salvo',async({page})=>{
  const saved:any=irpjQuarterlyFixture({rbt12:null});
  delete saved.result.incomeTaxAssessment.regimes.presumed;
  const total=saved.result.regimes.find((item:any)=>item.id==='presumed').dre.irpj;
  await open(page,saved);
  const dre=page.locator('#dre-demonstrativo'),taxes=page.locator('#tax-demonstrativo'),table=taxes.locator(':scope > .dre-tax-table'),panel=taxes.locator('[data-irpj-reconciliation="dre"]');
  await expect(table.locator('[data-dre-row="irpj"] td').nth(0)).toHaveText('—');
  await expect(table.locator('[data-dre-row="irpj"] td').nth(2)).toHaveText(money(-total));
  await expect(panel.locator('[data-dre-row="irpjNormalAssessed"] td').nth(2)).toHaveText('—');
  await expect(panel.locator('[data-dre-row="irpjTaxBase"] td').nth(2)).toHaveText('—');
  await expect(panel.locator('[data-irpj-unavailable]')).toContainText('Lucro Presumido:');
  await expect(panel.locator('.dre-irpj-in-das')).toHaveCount(0);
  await expect(panel.locator('[data-dre-row="irpjTaxBase"] td').nth(3)).not.toHaveText('—');
});

for(const width of [390,320,321])test(`DRE e Impostos cabem no documento a ${width}px e compartilham a seleção`,async({page},info)=>{
  await page.setViewportSize({width,height:1000});await open(page,irpjQuarterlyFixture());
  const taxes=page.locator('#tax-demonstrativo'),table=taxes.locator(':scope > .dre-tax-table'),panel=taxes.locator('[data-irpj-reconciliation="dre"]');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await showDreRegimes(page,['actual']);
  await taxes.locator('.dre-tax-details > summary').click();
  await expect(panel).toBeVisible();
  await expect(panel.locator('.dre-irpj-table tbody tr')).toHaveCount(9);
  await expect(panel.locator('[data-dre-row="irpjNormalAssessed"] td')).toHaveText('R$ 3.000,00');
  await expect(panel.locator('[data-dre-row="irpjAdditionalAssessed"] td')).toHaveText('R$ 0,00');
  await expect(panel.locator('[data-dre-row="irpjCurrentMovement"] td')).toHaveText('R$ 3.000,00');
  await expect(table.locator('[data-dre-row="irpj"] td')).toHaveText('R$ 3.000,00');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  expect(await panel.locator('.dre-irpj-table').evaluate(element=>element.scrollWidth-element.clientWidth)).toBeLessThanOrEqual(1);
  expect(await table.evaluate(element=>element.scrollWidth-element.clientWidth)).toBeLessThanOrEqual(1);
  if(width===390)await captureIrpj(page,table,panel,info,'mobile-390-impostos');
  await expect(panel.locator('[data-dre-row="irpjTotalAssessed"] td')).toHaveText('R$ 3.000,00');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});


test('Lucro Presumido exibe os tributos do excesso com a transição da CSLL em março',async({page})=>{
  const saved = irpjQuarterlyFixture({sales:[556500,556500,556500],rents:[]});
  await open(page,saved);
  const taxes = page.locator('#tax-demonstrativo');
  const table = taxes.locator(':scope > .dre-tax-table');
  await expect(table.locator('[data-dre-row="irpj"] td').nth(2)).toHaveText('R$ 26.335,55');
  await expect(table.locator('[data-dre-row="csll"] td').nth(2)).toHaveText('R$ 17.182,69');
  await expect(taxes.locator('[data-actual-expenses-warning]')).toContainText('Despesas operacionais zeradas. Confira a base do IRPJ e da CSLL no Lucro Real.');
  await showDreRegimes(page,['presumed']);
  await expect(taxes.locator('[data-actual-expenses-warning]')).toHaveCount(0);
  const csv = await downloadText(page,'#export-dre-csv');
  const taxLine = (tax:string) => csv.split('\r\n').find(line=>line.startsWith('"Impostos";"Impostos";"'+tax+'";'));
  expect(taxLine('IRPJ')).toContain(';26335,55;');
  expect(taxLine('CSLL')).toContain(';17182,69;');
});
