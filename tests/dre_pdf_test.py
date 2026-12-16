"""Reopen real DRE PDFs and verify financial text, navigation and pagination."""
import copy
import json
import subprocess
import unittest
from datetime import datetime, timezone
from functools import lru_cache

import pymupdf

from dre_data_test import fixture, ROOT, validate_dre_snapshot
from reporting.core import MAX_RESPONSE_BYTES, ReportError
from reporting.dre_pdf import render_dre_pdf


def normalized(value):
    return ' '.join(value.split())


def amount(value):
    """Independent BRL display expectation from the captured numeric amount."""
    return f'{value:,.2f}'.replace(',', '_').replace('.', ',').replace('_', '.')


def render(snapshot, period='complete', show_percent=False, regime_id='actual', regime_ids=None):
    return render_dre_pdf({'snapshot': snapshot, 'options': {
        'period': period, 'showPercent': show_percent, 'regimeId': regime_id,
        **({'regimeIds': regime_ids} if regime_ids is not None else {})},
        'emittedAt': datetime(2026, 10, 28, 14, tzinfo=timezone.utc)})


@lru_cache(maxsize=6)
def rendered(variant, period='complete', show_percent=False):
    return render(fixture(variant), period, show_percent)


def managerial_snapshot(mode='sales'):
    script = """
import {drePdfFixture} from './tests/fixtures/dre-pdf.mjs';
import {buildSimulationRbt12Schedule} from './public/simulator-rbt12.js';
import {calculateMonthlySimulation} from './public/simulator-monthly.js';
import {buildMonthlyDre} from './public/simulator-calendar.js';
const mode=process.argv[1];
const s=drePdfFixture({variant:mode==='missing'?'negative-revenue':'without-rbt12'});
delete s.rbt12Manual;
s.draft.rbt12=null;
const extraction=mode==='statement'?{parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',pa:'10/2025',
  priorRevenues:[{month:'2024-12',period:'12/2024',internalCents:5001234,externalCents:0,totalCents:5001234}]}:null;
if(mode==='long'){delete s.analysisPeriod;delete s.source.analysisPeriod;}
const reports=s.source.monthlyReports;
const schedule=buildSimulationRbt12Schedule(extraction,reports,s.analysisPeriod);
Object.assign(s,calculateMonthlySimulation(s.draft,reports,s.monthlyInputs,s.source.sales.jobId,schedule,s.analysisPeriod));
s.rbt12Source=schedule.source;
s.monthlyDre=buildMonthlyDre(s.result,s.year,null,s.reportPeriod);
process.stdout.write(JSON.stringify(s));
"""
    result = subprocess.run(['node', '--input-type=module', '-e', script, mode], cwd=ROOT,
                            check=True, capture_output=True, text=True, timeout=30)
    return validate_dre_snapshot(json.loads(result.stdout))


def section_text(document, label, following):
    if document.page_count == 2 and document.get_toc()[0][1] == 'Impostos e indicadores':
        index = 1 if label == 'DRE comparativa detalhada' else 0
        return normalized(document[index].get_text())
    sections = {title: page for _, title, page in document.get_toc()}
    return normalized(' '.join(document[index].get_text()
                               for index in range(sections[label] - 1, sections[following] - 1)))


class DrePdfTests(unittest.TestCase):
    def test_managerial_simples_keeps_saved_values_and_lists_missing_months_per_pa(self):
        saved = managerial_snapshot()
        before = copy.deepcopy(saved)
        with pymupdf.open(stream=render(saved), filetype='pdf') as pdf:
            self.assertEqual(len(pdf), 3)
            self.assertEqual(pdf.get_toc()[-1], [1, 'Simples Nacional · Conferência da RBT12', 3])
            taxes, dre, review = [normalized(page.get_text()) for page in pdf]
            for page in pdf:
                self.assertIn(f'{page.number + 1} / 3', normalized(page.get_text()))
                for x0, y0, x1, y1, *_ in page.get_text('words'):
                    self.assertTrue(0 <= x0 < x1 <= page.rect.width)
                    self.assertTrue(74 <= y0 < y1 <= page.rect.height - 62)
            for page in (taxes, dre):
                self.assertIn('Simples Nacional estimado', page)
                self.assertIn('Confira os meses ausentes na página 3.', page)
            for regime in saved['result']['regimes']:
                self.assertTrue(regime['available'])
                self.assertIn(amount(regime['totalTaxes']), taxes)
                self.assertIn(amount(regime['dre']['netProfit']), dre)
            self.assertIn('relatórios de vendas', review)
            self.assertIn('sem anualizar', review)
            self.assertIn('Jan/2025 163.325,00 Receita do próprio PA 01/2024, 02/2024', review)
            self.assertIn('Mar/2025 345.895,00 Soma parcial de 2 de 12 meses 03/2024, 04/2024', review)
            self.assertIn('Set/2025 1.614.970,00 Soma parcial de 8 de 12 meses 09/2024, 10/2024, 11/2024, 12/2024', review)
        filtered = render(saved, regime_ids=['presumed', 'actual'])
        self.verify_document(filtered)
        with pymupdf.open(stream=filtered, filetype='pdf') as pdf:
            self.assertNotIn('RBT12', normalized(' '.join(page.get_text() for page in pdf)))
        self.assertEqual(saved, before)

    def test_managerial_statement_and_absent_history_do_not_fabricate_values(self):
        saved = managerial_snapshot('statement')
        with pymupdf.open(stream=render(saved), filetype='pdf') as pdf:
            review = normalized(pdf[2].get_text())
            self.assertIn('extrato do Simples Nacional', review)
            self.assertIn('Jan/2025 50.012,34 Soma parcial de 1 de 12 meses 01/2024', review)
        missing = managerial_snapshot('missing')
        with pymupdf.open(stream=render(missing), filetype='pdf') as pdf:
            self.assertIn('Simples Nacional sem referência', normalized(pdf[0].get_text()))
            self.assertIn('Jan/2025 — Sem referência 01/2024', normalized(pdf[2].get_text()))
        # A saved version from before this rule remains pending, without a new estimate.
        old = fixture('without-rbt12')
        old['rbt12Schedule'] = {**missing['rbt12Schedule'], 'version': 'RBT12_MONTHLY_SECTION_22_V2',
                                'source': 'SIMPLES_SECTION_22'}
        self.verify_document(render(old))

    def test_long_report_preserves_estimated_reference_and_coverage(self):
        saved = managerial_snapshot('long')
        with pymupdf.open(stream=render(saved), filetype='pdf') as pdf:
            self.assertIn('Simples Nacional estimado', normalized(pdf[0].get_text()))
            text = normalized(' '.join(page.get_text() for page in pdf))
            self.assertIn('Referência de RBT12: Relatórios de vendas', text)
            self.assertIn('Jan/2025 163.325,00 Receita do próprio PA. Faltam 01/2024', text)
            self.assertIn('Mar/2025 345.895,00 Soma parcial de 2 de 12 meses. Faltam 03/2024', text)

    def test_startup_reference_note_keeps_two_pages_and_saved_financial_values(self):
        saved = fixture()
        saved['rbt12Schedule'] = {'version': 'RBT12_MONTHLY_SECTION_22_V2', 'rows': [
            {'sourceMonth': '2026-01', 'status': 'CONFIRMED', 'rbt12Cents': 12000000,
             'method': 'STARTUP_AVERAGE', 'activityStartDate': '2025-09-15', 'months': 4,
             'rawRevenueCents': 4000000, 'factor': 3, 'window': [], 'missingMonths': []}]}
        before = copy.deepcopy(saved)
        with pymupdf.open(stream=render(saved), filetype='pdf') as pdf:
            self.assertEqual(len(pdf), 2)
            notes = normalized(pdf[0].get_text())
            self.assertIn('Início de atividade: 15/09/2025.', notes)
            self.assertIn('RBT12 proporcionalizada nos meses iniciais de atividade.', notes)
            self.assertIn('Resolução CGSN 140/2018, art. 22.', notes)
            for regime in saved['result']['regimes']:
                self.assertIn(amount(regime['dre']['netProfit']), normalized(pdf[1].get_text()))
        self.assertEqual(saved, before)

    def test_startup_reference_memory_preserves_raw_sum_and_calendar_divisor(self):
        saved = fixture('legacy')
        saved['rbt12Schedule'] = {'version': 'RBT12_MONTHLY_SECTION_22_V2', 'rows': [
            {'sourceMonth': '2026-01', 'status': 'CONFIRMED', 'rbt12Cents': 12000000,
             'method': 'STARTUP_AVERAGE', 'activityStartDate': '2025-09-15', 'months': 4,
             'rawRevenueCents': 4000000, 'factor': 3, 'window': [], 'missingMonths': []}]}
        with pymupdf.open(stream=render(saved), filetype='pdf') as pdf:
            text = normalized(' '.join(page.get_text() for page in pdf))
            self.assertIn('Início de atividade confirmado: 15/09/2025.', text)
            self.assertIn('RBT12 / RBT12p', text)
            self.assertIn('Média de 4 meses de atividade × 12: R$ 40.000,00 ÷ 4 × 12', text)

    def test_shared_purchase_credit_keeps_signed_difference_when_purchases_exceed_revenue(self):
        saved = fixture('purchases-above-revenue')
        credits = saved['result']['credits']
        generated = sum(credits[tax]['potential'] for tax in ('cbs', 'ibs'))
        regular = sum(credits[tax]['used'] for tax in ('cbs', 'ibs'))
        hybrid = sum(credits[tax]['used'] for tax in ('hybridCbs', 'hybridIbs'))
        for tax in ('cbs', 'ibs', 'hybridCbs', 'hybridIbs'):
            self.assertNotIn('balance', credits[tax])
        self.assertEqual(generated, hybrid)
        self.assertEqual(hybrid, regular)
        self.assertEqual(amount(regular), '180.279,79')
        with pymupdf.open(stream=render(saved), filetype='pdf') as pdf:
            self.assertEqual(len(pdf), 2)
            dre_text = normalized(pdf[1].get_text())
            applied = [hybrid, regular, regular]
            self.assertIn('CBS/IBS Crédito (C) 0,00 ' + ' '.join(amount(c) for c in applied), dre_text)
            self.assertIn('÷ (1 + alíquota de CBS + alíquota de IBS)', dre_text)
            self.assertNotIn('não utilizado', dre_text)
            self.assertIn('Lucro bruto -1.176.148,58 -1.112.645,97 -926.515,40 -926.515,40', dre_text)
            self.assertNotIn('CBS/IBS Crédito 0,00', dre_text)
            tax_text = normalized(pdf[0].get_text())
            self.assertIn('No Híbrido, a partilha de ICMS e ISS', tax_text)
            self.assertIn('saldo credor gerencial', tax_text)
            self.assertIn('CBS/IBS (D - C) 0,00 -7.695,16 -26.264,60 -26.264,60', tax_text)
            by_regime = ['0,00']
            for pair in [('hybridCbs', 'hybridIbs'), ('cbs', 'ibs'), ('cbs', 'ibs')]:
                by_regime.append(amount(sum(credits[tax]['due'] for tax in pair)))
            self.assertIn('CBS/IBS (D - C) ' + ' '.join(by_regime), tax_text)

    def test_original_costs_and_results_stay_identifiable_on_previously_saved_statements(self):
        # Reproduce the old contract, when all debits in this loss case were covered.
        saved = fixture('purchases-above-revenue')
        del saved['monthlyDre']
        # Frozen CBS and IBS purchase postings for this synthetic fixture before the divisor.
        amounts = [(196313.31, 1927.80), (18097.07, 177.76), (19025.95, 186.87), (19954.83, 195.98),
                   (20883.71, 205.09), (21812.59, 214.20), (22741.47, 223.31), (23670.35, 232.42),
                   (24599.23, 241.53), (25528.11, 250.64)]
        frames = [saved['result'], *(entry['result'] for entry in saved['result']['monthlyResults'])]
        for result, (cbs, ibs) in zip(frames, amounts, strict=True):
            result['version'] = result['version'].replace('1.35.0', '1.32.0').replace('shared-used-credits', 'generated-credits')
            result.pop('incomeTaxAssessment', None)
            for tax, credit in result['credits'].items():
                if tax != 'icms':
                    potential = cbs if tax.lower().endswith('cbs') else ibs
                    credit.update(potential=potential, used=credit['debit'], due=0,
                                  balance=round(potential - credit['debit'], 2))
            for regime in result['regimes']:
                dre = regime['dre']
                previous = dre['cbsUsed'] + dre['ibsUsed']
                for tax in ('cbs', 'ibs'):
                    dre[tax + 'Generated'] = 0 if regime['id'] == 'pure' else result['credits'][tax]['potential']
                    dre[tax + 'Used'] = -dre[tax + 'Debit']
                extra = dre['cbsGenerated'] + dre['ibsGenerated'] - previous
                for key in ('grossProfit', 'ebitda', 'preTax', 'netProfit'):
                    dre[key] = round(dre[key] + extra, 2)
                tax_total = round(regime['totalTaxes'] + previous - dre['cbsUsed'] - dre['ibsUsed'], 2)
                regime.update(annualProfit=dre['netProfit'], margin=dre['netProfit'] / dre['revenue'],
                              totalTaxes=tax_total, taxBurden=tax_total / dre['revenue'])
        saved['modelVersion'] = saved['result']['version']
        before = copy.deepcopy(saved)
        with pymupdf.open(stream=render(validate_dre_snapshot(saved)), filetype='pdf') as pdf:
            taxes, dre = [normalized(page.get_text()) for page in pdf]
            self.assertIn('CBS/IBS (D - C) 0,00 0,00 0,00 0,00', taxes)
            self.assertIn('CBS/IBS Crédito da emissão original 0,00 198.241,11 198.241,11 198.241,11', dre)
            self.assertNotIn('não utilizado', dre)
            self.assertIn('Lucro bruto -1.176.148,58 -1.094.684,65 -908.554,08 -908.554,08', dre)
            self.assertIn('Nesta emissão anterior', dre)
        self.assertEqual(saved, before)
        del saved['result']['regimes'][0]['dre']['ibsGenerated']
        with self.assertRaises(ReportError):
            validate_dre_snapshot(saved)

    def test_each_regime_closes_both_pages_using_its_captured_debit_and_credit(self):
        saved = fixture()
        with pymupdf.open(stream=render(saved), filetype='pdf') as pdf:
            self.assertEqual(len(pdf), 2)
            taxes, dre = [normalized(page.get_text()) for page in pdf]
            self.assertIn('ISS fora do DAS 0,00 0,00 13.725,00 13.725,00', taxes)
            self.assertIn('ISS 0,00 0,00 -13.725,00 -13.725,00', dre)
            self.assertIn('CBS/IBS (D - C) 0,00 127.514,66 108.945,22 108.945,22', taxes)
            self.assertIn('CBS/IBS Débito 0,00 -172.584,63 -154.015,19 -154.015,19', dre)
            self.assertIn('CBS/IBS Crédito (C) 0,00 ' + ' '.join(['45.069,97'] * 3), dre)
            self.assertIn('Outras despesas ' + ' '.join(['-123.080,00'] * 4), dre)
            self.assertIn('Total de outras despesas -391.730,00 -391.730,00 -450.527,00 -450.527,00', dre)
            self.assertNotIn('Aluguel -', dre)

    def test_pre_shared_statements_keep_their_original_expense_and_credit_rows(self):
        saved = fixture()
        for result in [saved['result'], *(row['result'] for row in saved['result']['monthlyResults'])]:
            result['version'] = result['version'].replace('1.35.0', '1.33.0').replace('shared-used-credits', 'used-credits')
        saved['modelVersion'] = saved['result']['version']
        before = copy.deepcopy(saved)
        with pymupdf.open(stream=render(validate_dre_snapshot(saved)), filetype='pdf') as pdf:
            text = normalized(pdf[1].get_text())
            self.assertIn('CBS/IBS Crédito utilizado (C)', text)
            self.assertIn('Aluguel -58.500,00', text)
            self.assertIn('Outras despesas -64.580,00', text)
        self.assertEqual(saved, before)

    def test_managerial_note_and_zero_operating_expenses_are_scoped_to_visible_regimes(self):
        from dre_irpj_quarter_test import quarter_fixture
        saved = quarter_fixture(sales=[100000] * 9, rents=[])
        validate_dre_snapshot(saved)
        for ids in (['actual'], ['presumed'], ['pure', 'hybrid'], ['pure', 'hybrid', 'presumed', 'actual']):
            with self.subTest(ids=ids):
                content = render(saved, regime_ids=ids)
                self.verify_document(content)
                with pymupdf.open(stream=content, filetype='pdf') as pdf:
                    first = normalized(pdf[0].get_text())
                    self.assertEqual('IRPJ e CSLL usam o acumulado' in first, bool({'actual', 'presumed'} & set(ids)))
                    self.assertEqual('Despesas operacionais zeradas. Confira a base do IRPJ e da CSLL no Lucro Real.' in first,
                                     'actual' in ids)
        for variant in ('zero', 'complete'):
            with pymupdf.open(stream=render(fixture(variant)), filetype='pdf') as pdf:
                self.assertNotIn('Despesas operacionais zeradas', normalized(pdf[0].get_text()))

    def test_presumed_partial_history_note_only_follows_visible_estimate(self):
        from dre_irpj_quarter_test import quarter_fixture
        from dre_model_test import model
        saved = quarter_fixture(months=[4, 5, 6, 7, 8, 9], sales=[450000] * 3 + [300000] * 3, rents=[])
        saved['partialData'] = {'status': 'INCOMPLETE', 'missingSectors': ['accounting'],
                                'warning': 'Contábil pendente. Despesas zeradas apenas para esta simulação.'}
        warning = next(w for w in saved['result']['warnings'] if w['code'] == 'presumed-partial-history')
        validate_dre_snapshot(saved)
        presumed = next(r for r in saved['result']['regimes'] if r['id'] == 'presumed')
        self.assertTrue(presumed['available'])
        caption = 'Lucro Presumido estimado. O limite considera apenas o saldo comprovado dos trimestres anteriores.'
        for ids in (['pure', 'hybrid', 'presumed', 'actual'], ['presumed'], ['actual']):
            with self.subTest(ids=ids):
                content = render(saved, regime_ids=ids)
                self.verify_document(content)
                self.assertEqual(any(warning['title'] in note for note in model(saved, regimeIds=ids).warnings()),
                                 'presumed' in ids)
                with pymupdf.open(stream=content, filetype='pdf') as document:
                    taxes = normalized(document[0].get_text())
                    self.assertIn('DRE sem Contábil', taxes)
                    self.assertEqual(taxes.count(caption), int('presumed' in ids))
                    if 'presumed' in ids:
                        self.assertIn(amount(presumed['totalTaxes']), taxes)
                        self.assertIn(amount(presumed['dre']['netProfit']), normalized(document[1].get_text()))
        with pymupdf.open(stream=render(fixture()), filetype='pdf') as document:
            self.assertNotIn(caption, normalized(document[0].get_text()))

    def test_unconfirmed_fiscal_preserves_warning_without_claiming_fiscal_values_are_missing(self):
        for sectors in (['fiscal'], ['fiscal', 'accounting']):
            saved = fixture()
            warning = 'Fiscal pendente de reconfirmação. Os dados fiscais atuais disponíveis foram utilizados.'
            if 'accounting' in sectors:
                warning += ' Contábil não concluído: despesas consideradas zero somente nesta simulação.'
            saved['partialData'] = {'status': 'INCOMPLETE', 'missingSectors': sectors,
                'fiscalDataUsed': True, 'warning': warning}
            content = render(saved)
            self.verify_document(content)
            with pymupdf.open(stream=content, filetype='pdf') as document:
                for page in document:
                    text = normalized(page.get_text())
                    self.assertIn('DRE com Fiscal pendente', text)
                    self.assertIn('Os dados fiscais atuais disponíveis foram utilizados.', text)
                    self.assertNotIn('DRE sem Fiscal', text)
                    if 'accounting' in sectors:
                        self.assertIn('despesas consideradas zero somente nesta simulação', text)

    def test_missing_sector_warning_is_retained_on_both_pdf_pages(self):
        for sector, name in (('fiscal', 'Fiscal'), ('accounting', 'Contábil')):
            saved = fixture()
            saved['partialData'] = {'status': 'INCOMPLETE', 'missingSectors': [sector],
                'warning': f'DRE gerada sem o setor {name} concluído. Os valores desse setor não representam dados confirmados.'}
            content = render(saved)
            self.verify_document(content)
            with pymupdf.open(stream=content, filetype='pdf') as document:
                for page in document:
                    text = normalized(page.get_text())
                    self.assertIn(f'DRE sem {name}', text)
                    self.assertIn('não representam dados confirmados', text)

    def test_saved_icms_purchase_notices_are_distinct_and_do_not_repeat_monthly_details(self):
        cases = {
            'icms-purchase-review': 'Importações (CFOP 3xxx)',
            'icms-purchase-estimate': 'eventual antecipação pelo CFOP 1xxx ou 2xxx',
            'icms-purchase-unresolved': 'sem crédito até a conferência',
        }
        for codes in [(code,) for code in cases] + [tuple(cases)]:
            with self.subTest(codes=codes):
                saved = fixture()
                saved['result']['warnings'].extend(
                    {'code': code, 'severity': 'warning', 'title': 'Compras com ICMS a conferir',
                     'detail': f'{month}: detalhe mensal extenso ' * 30}
                    for month in ('2025-03', '2025-08') for code in codes)
                before = copy.deepcopy(saved)
                content = render(saved)
                self.verify_document(content)
                with pymupdf.open(stream=content, filetype='pdf') as document:
                    text = normalized(document[0].get_text())
                    self.assertEqual(text.count('Compras com ICMS a conferir'), 1)
                    self.assertNotIn('detalhe mensal extenso', text)
                    for code, note in cases.items():
                        self.assertEqual(text.count(note), int(code in codes))
                    for regime in saved['result']['regimes']:
                        self.assertIn(amount(regime['totalTaxes']), text)
                self.assertEqual(saved, before)

    def test_saved_sales_species_warning_is_omitted_from_pdf(self):
        saved = fixture()
        saved['result']['warnings'].append({'code': 'sales-species-missing', 'severity': 'warning',
            'title': 'Espécie das vendas não identificada',
            'detail': '1 venda sem espécie na coluna D. Reimporte o relatório de saídas para identificar NFC-e.'})
        content = render(saved)
        self.verify_document(content)
        with pymupdf.open(stream=content, filetype='pdf') as document:
            text = normalized(' '.join(page.get_text() for page in document))
            self.assertNotIn('ICMS a conferir', text)
            self.assertNotIn('Reimporte o relatório de saídas', text)

    def verify_document(self, content):
        self.assertTrue(content.startswith(b'%PDF-'))
        self.assertLess(len(content), MAX_RESPONSE_BYTES)
        with pymupdf.open(stream=content, filetype='pdf') as document:
            self.assertEqual(document.page_count, 2)
            self.assertFalse(document.needs_pass)
            self.assertIn('Simulador Reforma Tributária', document.metadata['title'])
            self.assertEqual(document.get_toc(), [[1, 'Impostos e indicadores', 1], [1, 'DRE - Consolidado', 2]])
            letterheads = set()
            for index, page in enumerate(document):
                text = normalized(page.get_text())
                self.assertIn('SIMULADOR REFORMA TRIBUTÁRIA', text)
                self.assertIn('Maximum Contábil', text)
                self.assertIn(f'{index + 1} / 2', text)
                self.assertNotRegex(text, r'\b(?:NaN|Infinity|undefined)\b')
                images = [image for image in page.get_images(full=True) if image[2:4] == (1414, 2000)]
                self.assertEqual(len(images), 1)
                letterheads.add(images[0][0])
                rect = page.get_image_rects(images[0][0])[0]
                self.assertAlmostEqual(rect.width, page.rect.width, delta=.02)
                self.assertAlmostEqual(rect.height, page.rect.height, delta=.02)
                for word in page.get_text('words'):
                    self.assertGreaterEqual(word[0], 0)
                    self.assertLessEqual(word[2], page.rect.width)
                    self.assertGreaterEqual(word[1], 74, 'Texto não deve invadir o cabeçalho do timbrado.')
                    self.assertLessEqual(word[3], page.rect.height - 62, 'Texto não deve invadir o rodapé do timbrado.')
            self.assertEqual(len(letterheads), 1)
            self.assertNotIn('Resumo dos resultados', document[0].get_text())
            self.assertIn('Impostos e indicadores', document[0].get_text())
            self.assertIn('CBS/IBS do cenário: 10,50%', document[0].get_text())
            note_title = 'OBSERVAÇÕES SOBRE A FORMAÇÃO DA RECEITA'
            first_page = normalized(document[0].get_text())
            self.assertEqual(first_page.count(note_title), 1)
            self.assertIn('a simulação mantém o preço final cobrado do cliente', first_page)
            self.assertIn('utiliza as alíquotas efetivas de venda, já consideradas as reduções do cenário', first_page)
            for page in document:
                text = normalized(page.get_text())
                self.assertNotIn('Valor do produto antes de CBS e IBS =', text)
                self.assertNotIn('Exemplo com alíquotas cheias', text)
            self.assertNotIn(note_title, document[1].get_text())
            heading = document[0].search_for(note_title)[0]
            last_indicator = document[0].search_for('Resultado líquido (%)')[-1]
            self.assertLess(last_indicator.y1, heading.y0)
            body = document[0].search_for('Nos cenários em que')[0]
            body_end = document[0].search_for('o resultado da DRE.')[-1]
            self.assertAlmostEqual(heading.x0, body.x0, places=1)
            self.assertLess(heading.y1, body.y0)
            self.assertLess(body_end.y1, document[0].search_for('1 / 2')[0].y0)
            self.assertIn('DRE - Consolidado', document[1].get_text())
            self.assertIn('Receitas de serviços', document[1].get_text())
            self.assertIn('Receita de vendas', document[1].get_text())
            self.assertIn('Compras e Serviços', document[1].get_text())
            self.assertIn('Compras e serviços (do Simples)', document[1].get_text())
            self.assertIn('Compras e serviços (fora do Simples)', document[1].get_text())
            self.assertIn('Resultado Antes do IRPJ/CSLL', document[1].get_text())
            self.assertIn('Benefícios e Encargos', document[1].get_text())
            self.assertIn('INSS', document[1].get_text())
            burden = document[0].search_for('% sobre a receita')[0]
            gross_profit = document[0].search_for('Lucro bruto')[0]
            self.assertIn('Lucro bruto', document[1].get_text())
            self.assertIn('Outras despesas', document[1].get_text())
            for page in document:
                body = normalized(page.get_text()).replace(
                    'Despesas operacionais zeradas. Confira a base do IRPJ e da CSLL no Lucro Real.', '')
                self.assertNotRegex(body.lower(), 'margem bruta|margem de contribuição|despesas operacionais')
            self.assertGreaterEqual(gross_profit.y0 - burden.y1, 15,
                                    'A linha em branco deve separar a carga tributária dos indicadores.')
            self.assertNotIn('Memória de cálculo', normalized(' '.join(page.get_text() for page in document)))

    def test_all_export_options_keep_two_pages_and_saved_values(self):
        from dre_model_test import model
        saved = fixture()
        before = copy.deepcopy(saved)
        for period in ('complete', 'annual', 'monthly'):
            for av in (False, True):
                content = render(saved, period, av)
                self.verify_document(content)
                with pymupdf.open(stream=content, filetype='pdf') as document:
                    statement, taxes = normalized(document[1].get_text()), normalized(document[0].get_text())
                    view = model(saved)
                    pure = next(regime for regime in view.regimes if regime['id'] == 'pure')
                    for page, value in ((document[0], view.tax_value(pure, 'das')),
                                        (document[1], view.value(pure, 'revenue'))):
                        heading = page.search_for('Simples Puro')[0]
                        first_value = page.search_for(amount(value))[0]
                        self.assertAlmostEqual(heading.x1, first_value.x1, delta=.15)
                    for _, rows in view.sections():
                        for key, label in rows:
                            self.assertIn(label, statement)
                            for regime in view.regimes:
                                self.assertIn(amount(view.value(regime, key)), statement, (regime['id'], key))
                    for regime in view.regimes:
                        self.assertIn(amount(regime['totalTaxes']), taxes)
                        for key in ('taxBurden', 'ebitdaMargin', 'netMargin'):
                            self.assertIn(f"{view.tax_value(regime, key) * 100:.2f}".replace('.', ',') + '%', taxes)
                    self.assertNotIn('Total de impostos', statement)
                    self.assertIn('Total', taxes)
        self.assertEqual(saved, before)

    def test_loss_zero_excesses_missing_months_and_pending_regimes_keep_two_pages(self):
        for variant in ('loss', 'zero', 'partial', 'negative-revenue', 'purchases-above-revenue', 'unavailable', 'without-rbt12'):
            with self.subTest(variant=variant):
                saved = fixture(variant)
                before = copy.deepcopy(saved)
                content = render(saved)
                self.verify_document(content)
                with pymupdf.open(stream=content, filetype='pdf') as document:
                    text = normalized(' '.join(page.get_text() for page in document))
                    for regime in saved['result']['regimes']:
                        if regime['available']:
                            self.assertIn(amount(regime['dre']['netProfit']), text)
                            self.assertIn(amount(regime['totalTaxes']), text)
                        else:
                            self.assertIn(normalized(regime['status']) if len(regime['status']) <= 100 else 'Confira os motivos por competência na análise.', text)
                            self.assertIn('—', text)
                    if variant == 'partial':
                        self.assertIn('3 de 9 competências', text)
                    if variant in ('zero', 'negative-revenue'):
                        self.assertIn('sem receita positiva', text)
                self.assertEqual(saved, before)

    def test_visible_regimes_only_and_no_extra_memory_pages(self):
        saved = fixture()
        for ids in (['actual'], ['pure', 'actual'], ['hybrid', 'presumed', 'actual']):
            with self.subTest(ids=ids):
                content = render(saved, regime_ids=ids)
                self.verify_document(content)
                with pymupdf.open(stream=content, filetype='pdf') as document:
                    text = normalized(' '.join(page.get_text() for page in document))
                    for regime in saved['result']['regimes']:
                        if regime['id'] in ids:
                            self.assertIn(regime['name'], text)
                            self.assertIn(amount(regime['dre']['netProfit']), text)
                        else:
                            self.assertNotIn(regime['name'], text)

    def test_hybrid_das_base_note_is_omitted_without_changing_the_saved_das(self):
        saved = fixture()
        hybrid = next(regime for regime in saved['result']['regimes'] if regime['id'] == 'hybrid')
        capture = next(row for row in saved['result']['memory'] if row['id'] == 'hybrid.dasBase')
        before = copy.deepcopy(saved)
        with pymupdf.open(stream=render(saved, regime_ids=['hybrid']), filetype='pdf') as document:
            for page in document:
                text = normalized(page.get_text())
                self.assertNotIn('A base do DAS do Simples Híbrido no período foi de', text)
                self.assertNotIn(capture['formula'], text)
            self.assertIn('Simples ' + amount(abs(hybrid['dre']['das'])), normalized(document[0].get_text()))
            self.assertIn('Simples ' + amount(hybrid['dre']['das']), normalized(document[1].get_text()))
        self.assertEqual(saved, before)

    def test_reduced_cbs_ibs_rate_is_taken_from_the_saved_calculation(self):
        script = """
import {drePdfFixture} from './tests/fixtures/dre-pdf.mjs';
import {calculateMonthlySimulation} from './public/simulator-monthly.js';
import {buildMonthlyDre} from './public/simulator-calendar.js';
const s=drePdfFixture();s.draft.cbsIbsPercent=Number(process.argv[1]);
Object.assign(s,calculateMonthlySimulation(s.draft,s.source.monthlyReports,s.monthlyInputs,s.source.sales.jobId,null,s.analysisPeriod));
s.monthlyDre=buildMonthlyDre(s.result,s.year,s.rbt12Manual,s.reportPeriod);s.modelVersion=s.result.version;
s.annualRevenue=s.result.annualRevenue;s.bestRegimeId=s.result.bestRegimeId;
process.stdout.write(JSON.stringify(s));
"""
        for retained, expected in ((100, '10,50% (CBS 10,40% + IBS 0,10%)'),
                                   (0, '0,00% (CBS 0,00% + IBS 0,00%)'),
                                   (30, '3,15% (CBS 3,12% + IBS 0,03%)'),
                                   (40, '4,20% (CBS 4,16% + IBS 0,04%)'),
                                   (60, '6,30% (CBS 6,24% + IBS 0,06%)'),
                                   (70, '7,35% (CBS 7,28% + IBS 0,07%)')):
            with self.subTest(retained=retained):
                saved = json.loads(subprocess.run(['node', '--input-type=module', '-e', script, str(retained)], cwd=ROOT,
                                                 capture_output=True, text=True, check=True, timeout=30).stdout)
                with pymupdf.open(stream=render(saved), filetype='pdf') as document:
                    self.assertEqual(document.page_count, 2)
                    text = normalized(document[0].get_text())
                    self.assertIn('CBS/IBS do cenário: ' + expected, text)
                    self.assertIn('Sem redução' if retained == 100 else f'Redução de {100 - retained}%', text)
                    self.assertNotIn('Base gerencial de CBS/IBS', text)
                    self.assertNotIn('os percentuais de presunção do IRPJ e da CSLL', text)

    def test_missing_optional_tax_captures_are_unavailable_not_zero(self):
        from dre_irpj_quarter_test import quarter_fixture
        saved = quarter_fixture()
        for result in [saved['result'], *(entry['result'] for entry in saved['result']['monthlyResults'])]:
            for regime in result['regimes']:
                regime['dre'].pop('difal', None)
                regime['dre'].pop('icmsAnticipation', None)
        for regime in saved['monthlyDre']['regimes']:
            regime['rows'] = [row for row in regime['rows'] if row['key'] not in ('difal', 'icmsAnticipation')]
        with pymupdf.open(stream=render(saved), filetype='pdf') as document:
            self.assertEqual(document.page_count, 2)
            text = normalized(document[0].get_text())
            for label in ('Antecipação de ICMS', 'DIFAL'):
                self.assertIn(label + ' — — — —', text)
            for regime in saved['result']['regimes']:
                self.assertIn(amount(regime['totalTaxes']), text)

    def test_financial_inputs_reconcile_through_python_and_render_exactly_twice(self):
        from reporting.dre_data import validate_dre_snapshot
        from reporting.core import ReportError
        from dre_model_test import model
        script = """
import {drePdfFixture} from './tests/fixtures/dre-pdf.mjs';
import {calculateMonthlySimulation} from './public/simulator-monthly.js';
import {buildMonthlyDre} from './public/simulator-calendar.js';
const s=drePdfFixture();for(const row of s.monthlyInputs)Object.assign(row.values,{financialIncome:1500,financialExpenses:600});
Object.assign(s,calculateMonthlySimulation(s.draft,s.source.monthlyReports,s.monthlyInputs,s.source.sales.jobId,null,s.analysisPeriod));
s.monthlyDre=buildMonthlyDre(s.result,s.year,s.rbt12Manual);s.modelVersion=s.result.version;
s.annualRevenue=s.result.annualRevenue;s.bestRegimeId=s.result.bestRegimeId;
process.stdout.write(JSON.stringify(s));
"""
        saved = json.loads(subprocess.run(['node','--input-type=module','-e',script], cwd=ROOT,
                                         capture_output=True,text=True,check=True,timeout=30).stdout)
        before = copy.deepcopy(saved)
        validate_dre_snapshot(saved)
        view = model(saved)
        for regime in view.regimes:
            self.assertAlmostEqual(view.value(regime, 'financialResult'), 8100)
            self.assertAlmostEqual(view.value(regime, 'resultBeforeIncomeTaxes'), view.value(regime, 'ebitda') + 8100)
        content = render(saved)
        self.verify_document(content)
        with pymupdf.open(stream=content, filetype='pdf') as document:
            statement = normalized(document[1].get_text())
            self.assertIn('Despesas/Receitas financeiras 8.100,00 8.100,00 8.100,00 8.100,00', statement)
        altered = copy.deepcopy(saved)
        altered['result']['regimes'][0]['dre']['financialResult'] += 10
        with self.assertRaises(ReportError):
            validate_dre_snapshot(altered)
        self.assertEqual(saved, before)

    def test_historical_twelve_month_projection_keeps_original_report(self):
        saved = fixture('legacy')
        before = copy.deepcopy(saved)
        with pymupdf.open(stream=render(saved), filetype='pdf') as document:
            self.assertGreater(document.page_count, 2)
            text = normalized(' '.join(page.get_text() for page in document))
            self.assertNotIn('Margem bruta (%)', text)
            self.assertIn('Projeção anual salva', text)
            self.assertIn('não movimentos históricos individuais', text)
        self.assertEqual(saved, before)


if __name__ == '__main__':
    unittest.main()
