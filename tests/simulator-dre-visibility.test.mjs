import test from 'node:test';
import assert from 'node:assert/strict';
import {drePdfFixture} from './fixtures/dre-pdf.mjs';
import {buildDrePresentation} from '../public/simulator-dre.js';
import {resolveDreVisibleRegimeIds,filterDreVisibleRegimes} from '../public/simulator-dre-visibility.js';
import {renderAnnualDre,renderCompleteMonthlyDre,renderDrePrintDocument} from '../public/simulator-dre-view.js';
import {buildDreCsv} from '../public/simulator-dre-export.js';

function fixture(variant='complete'){
  const snapshot=drePdfFixture({variant});
  const presentation=buildDrePresentation({...snapshot,calendar:snapshot.monthlyDre,reportMonths:snapshot.reportMonths});
  return {snapshot,presentation,calendar:snapshot.monthlyDre,year:snapshot.year};
}
const freeze=value=>{if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;};
const row=(html,key)=>html.match(new RegExp(`data-dre-row="${key}"[^>]*>([\\s\\S]*?)<\\/tr>`))?.[1];

test('visibilidade usa somente regimes gerados, mantém um e preserva dados fiscais e valores capturados',()=>{
  const input=fixture(),before=structuredClone(input);freeze(input);
  assert.deepEqual(resolveDreVisibleRegimeIds(input.presentation),['pure','hybrid','presumed','actual']);
  assert.deepEqual(resolveDreVisibleRegimeIds(input.presentation,['actual','presumed','actual','unknown']),['presumed','actual']);
  assert.deepEqual(resolveDreVisibleRegimeIds(input.presentation,[]),['pure']);
  const shown=filterDreVisibleRegimes(input.presentation,['actual']);
  assert.deepEqual(shown.regimes.map(regime=>regime.id),['actual']);
  assert.equal(shown.regimeSelection,input.presentation.regimeSelection);
  assert.equal(shown.sections,input.presentation.sections);
  assert.equal(shown.statement,input.presentation.statement);
  assert.equal(shown.taxStatement,input.presentation.taxStatement);
  assert.deepEqual(input,before);
  const partial=fixture('without-rbt12-only-simples');
  assert.deepEqual(resolveDreVisibleRegimeIds(partial.presentation,['actual','hybrid']),['hybrid']);
  assert.deepEqual(resolveDreVisibleRegimeIds(partial.presentation,['actual']),['pure']);
});

test('DRE e Impostos separados compartilham regimes e permanecem no consolidado mesmo ao receber visualização mensal',()=>{
  const input=fixture(),before=structuredClone(input);freeze(input);
  const visibleRegimeIds=['presumed','actual'];
  for(const monthly of [false,true]){
    const html=monthly?renderCompleteMonthlyDre({...input,month:8,visibleRegimeIds}):renderAnnualDre({...input,visibleRegimeIds});
    assert.equal((html.match(/data-dre-visible-regime=/g)||[]).length,4);
    assert.equal((row(html,'revenue').match(/<td /g)||[]).length,2);
    const taxStart=html.indexOf('id="tax-demonstrativo"'),dreStart=html.indexOf('id="dre-demonstrativo"');
    assert(taxStart>=0&&dreStart>taxStart);assert(!html.includes('id="dre-summary"'));
    const taxes=html.slice(taxStart,dreStart),dre=html.slice(dreStart);
    for(const key of ['das','icmsNet','cbsIbsNet','irpj','csll','icmsAnticipation','difal','payroll','totalTaxes','taxBurden'])
      assert.equal((row(taxes,key).match(/<td /g)||[]).length,2);
    for(const key of ['das','icmsDebit','cbsIbsDebit','icmsCredit','cbsIbsCredit','irpj','csll','financialResult','ebitda'])
      assert.equal((row(dre,key).match(/<td /g)||[]).length,2);
    assert(!row(dre,'taxesDeduction'));assert(!row(dre,'totalTaxes'));
    assert(!dre.includes('data-irpj-reconciliation'));assert(taxes.includes('data-irpj-reconciliation'));
    assert.equal((html.match(/data-tax-statement="DRE_TAX_STATEMENT_V1"/g)||[]).length,1);
    const expected=input.snapshot.result.regimes.find(regime=>regime.id==='actual');
    assert(row(html,'netProfit').includes(expected.dre.netProfit.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ')));
    assert(row(html,'taxBurden').includes('%'));assert(row(html,'netMargin').includes('%'));
    assert.doesNotMatch(html,/id="dre-regime"|id="dre-display-period"|Período da DRE|class="sim-period-toggle"|class="dre-quick-nav"/);
    assert.match(html,/10,50%/);assert.match(html,/CBS 10,40% \+ IBS 0,10%/);
    assert.match(html,/Jan–Set \/ 2025/);assert.match(html,/data-dre-period="annual"/);assert.match(html,/data-tax-period="annual"/);
  }
  assert.deepEqual(input,before);
});

test('regime pendente continua visível sem zeros fictícios e opções não geradas permanecem desabilitadas',()=>{
  const input=fixture('without-rbt12-only-simples'),html=renderAnnualDre({...input,visibleRegimeIds:['hybrid']});
  assert.match(html,/data-dre-visible-regime="actual"[^>]* disabled/);
  assert.match(html,/data-dre-visible-regime="presumed"[^>]* disabled/);
  assert.match(html,/data-dre-visible-regime="hybrid"[^>]* checked disabled/);
  assert.match(html,/Não gerado nesta versão/);assert.match(html,/Cálculo pendente/);
  assert.equal((row(html,'netProfit').match(/<td /g)||[]).length,1);
  assert.match(row(html,'netProfit'),/—/);assert.doesNotMatch(row(html,'netProfit'),/R\$ 0,00/);
});

test('impressão respeita regimes visíveis e consolida somente as competências disponíveis em duas páginas',()=>{
  const input=fixture('partial'),before=structuredClone(input);freeze(input);
  const html=renderDrePrintDocument({...input,period:'complete',visibleRegimeIds:['actual']});
  assert.equal((html.match(/class="dre-final-page"/g)||[]).length,2);
  assert.doesNotMatch(html,/data-report-part="monthly"|Simples Puro|Simples Híbrido|Lucro Presumido/);
  assert.match(html,/3 de 9 competências/);
  assert.equal((row(html,'netProfit').match(/<td /g)||[]).length,1);
  assert(row(html,'irpj').includes((-input.snapshot.result.regimes.find(regime=>regime.id==='actual').dre.irpj).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ')));
  assert.deepEqual(input,before);
});

test('Jan–Set explica a primeira pendência capturada e conta somente os cálculos das colunas visíveis',()=>{
  const {snapshot,calendar,year}=fixture('partial');
  const presumed=result=>result.regimes.find(regime=>regime.id==='presumed');
  Object.assign(presumed(snapshot.result),{available:false,status:'Provisão anterior indisponível.'});
  Object.assign(presumed(snapshot.result.monthlyResults[1].result),{available:false,status:'Confira <vendas> & devoluções.'});
  Object.assign(presumed(snapshot.result.monthlyResults[2].result),{available:false,status:'Provisão anterior indisponível.'});
  const presentation=buildDrePresentation({...snapshot,calendar,reportMonths:snapshot.reportMonths});
  const input={presentation,calendar,year},before=structuredClone(input);freeze(input);
  const html=renderAnnualDre(input),top=html.slice(0,html.indexOf('data-tax-row='));
  assert.match(top,/4 de 4 colunas · 3 cálculos concluídos e 1 pendente/);
  assert.match(top,/3 de 9 competências\. Meses fora do cálculo · 02\/2025, 04\/2025, 05\/2025, 06\/2025, 07\/2025, 08\/2025/);
  assert.match(top,/data-dre-pending-regime="presumed"[^>]*><strong>Lucro Presumido · Primeira pendência em 03\/2025/);
  assert.match(top,/Confira &lt;vendas&gt; &amp; devoluções\./);
  assert.doesNotMatch(top,/Confira <vendas>|Provisão anterior indisponível|data-presumed-partial-history/);
  assert.match(row(html,'irpj'),/—/);
  assert.match(renderDrePrintDocument(input),/03\/2025<\/strong> Confira &lt;vendas&gt; &amp; devoluções/);
  const limited=renderAnnualDre({...input,visibleRegimeIds:['presumed','actual']});
  assert.match(limited,/2 de 4 colunas · 1 cálculo concluído e 1 pendente/);
  for(const render of [renderAnnualDre,renderDrePrintDocument]){
    const hidden=render({...input,visibleRegimeIds:['actual']});
    assert.doesNotMatch(hidden,/data-dre-pending-regime|Confira &lt;vendas&gt;|Primeira pendência/);
  }
  assert.deepEqual(input,before);
});

test('uma versão sem motivos mensais preserva o motivo consolidado informado',()=>{
  const input=fixture(),regime=input.presentation.regimes.find(item=>item.id==='presumed');
  Object.assign(regime,{available:false,status:'Conferir a origem <anterior>.'});
  delete regime.monthlyStatuses;
  const html=renderAnnualDre(input);
  assert.match(html,/Lucro Presumido · Cálculo pendente<\/strong><br>Conferir a origem &lt;anterior&gt;\./);
  assert.doesNotMatch(html,/Primeira pendência em|Meses fora do cálculo/);
});

test('aviso de histórico parcial do Presumido acompanha apenas o regime exibido na tela, na impressão e no CSV',()=>{
  const input=fixture('partial');
  input.presentation.report.warnings.push({code:'presumed-partial-history',title:'Lucro Presumido <parcial>',
    detail:'Histórico incompleto em <março> & abril. Confira as competências.'});
  const before=structuredClone(input);freeze(input);
  const visible={...input,visibleRegimeIds:['presumed']},hidden={...input,visibleRegimeIds:['actual']};
  const html=renderAnnualDre(visible);
  assert.match(html,/data-presumed-partial-history[^>]*><strong>Lucro Presumido &lt;parcial&gt;.*Histórico incompleto em &lt;março&gt; &amp; abril/);
  assert.doesNotMatch(html,/data-dre-pending-regime|<março>/);
  const print=renderDrePrintDocument(visible);
  assert.match(print,/Estimativa gerencial\. O limite trimestral não inclui saldo anterior desconhecido\./);
  assert.equal((print.match(/class="dre-final-page"/g)||[]).length,2);
  assert.match(buildDreCsv(visible),/Histórico incompleto em <março>/);
  for(const render of [renderAnnualDre,renderDrePrintDocument,buildDreCsv])
    assert.doesNotMatch(render(hidden),/data-presumed-partial-history|Histórico incompleto em|saldo anterior desconhecido/);
  assert.deepEqual(input,before);
});
