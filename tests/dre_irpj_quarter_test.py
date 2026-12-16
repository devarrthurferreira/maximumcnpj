"""Quarterly saved evidence: exact components, signed movements and V1 isolation."""
import copy
import gzip
import json
import subprocess
import unittest
from functools import lru_cache

import pymupdf

from dre_data_test import ROOT, fixture, validate_dre_snapshot
from reporting.core import ReportError
from dre_model_test import model
from dre_pdf_test import amount, render, section_text
from reporting.dre_model import (IRPJ_KEYS, IRPJ_V2_KEYS, IRPJ_V2_ROWS, IRPJ_V2_EMPTY_REASON,
                                 IRPJ_V2_PERIOD_REASON, reconcile_irpj)


@lru_cache(maxsize=8)
def _quarter_fixture(options):
    script = """
import {irpjQuarterlyFixture} from './tests/fixtures/irpj-quarterly.mjs';
let input='';for await(const chunk of process.stdin)input+=chunk;
process.stdout.write(JSON.stringify(irpjQuarterlyFixture(JSON.parse(input))));
"""
    return json.loads(subprocess.run(['node', '--input-type=module', '-e', script], input=options,
                                    cwd=ROOT, check=True, capture_output=True, text=True, timeout=30).stdout)


def quarter_fixture(**options):
    return copy.deepcopy(_quarter_fixture(json.dumps(options, sort_keys=True)))


def assessment_result(inputs, rates=None):
    """Capture the production assessment without requiring the Jan–Sep report window."""
    script = """
import {assessQuarterlyIncomeTaxes} from './public/simulator-income-tax.js';
let input='';for await(const chunk of process.stdin)input+=chunk;
process.stdout.write(JSON.stringify(assessQuarterlyIncomeTaxes(JSON.parse(input))));
"""
    request = {'year': 2027, 'months': inputs, **({'rates': rates} if rates is not None else {})}
    captured = json.loads(subprocess.run(['node', '--input-type=module', '-e', script], input=json.dumps(request),
                                        cwd=ROOT, check=True, capture_output=True, text=True, timeout=30).stdout)

    def regimes(container, financial):
        rows = []
        for identifier, assessed in container['regimes'].items():
            movement = assessed['movement']
            rows.append({'id': identifier, 'available': True, 'dre': {
                'sales': financial['salesRevenue'], 'services': financial['serviceRevenue'], 'preTax': financial['preTax'],
                'irpj': -movement['irpjTotalCents'] / 100 if movement is not None else None,
                'csll': -movement['csllCents'] / 100 if movement is not None else None}})
        return rows

    root = captured['incomeTaxAssessment']
    summed = {key: sum(item[key] for item in inputs) for key in ('salesRevenue', 'serviceRevenue', 'preTax')}
    return {'version': '1.20.0-quarterly-income-tax', 'method': 'REPORT_MONTHS_V1',
            'incomeTaxAssessment': root, 'regimes': regimes(root, summed),
            'monthlyResults': [{'sourceMonth': item['sourceMonth'], 'month': item['month'], 'result': {
                'incomeTaxAssessment': captured['monthlyAssessments'][item['sourceMonth']],
                'regimes': regimes(captured['monthlyAssessments'][item['sourceMonth']], item)}} for item in inputs]}


def month(number, sales=0, services=0, pre_tax=0, **extra):
    return {'sourceMonth': f'2025-{number:02d}', 'month': number, 'salesRevenue': sales,
            'serviceRevenue': services, 'preTax': pre_tax, **extra}


def js_reconcile(requests):
    script = """
import {reconcileIrpj} from './public/irpj-reconciliation.js';
let input='';for await(const chunk of process.stdin)input+=chunk;
process.stdout.write(JSON.stringify(JSON.parse(input).map(row=>reconcileIrpj(row.result,row.id,row.options||{}))));
"""
    return json.loads(subprocess.run(['node', '--input-type=module', '-e', script], input=json.dumps(requests),
                                    cwd=ROOT, check=True, capture_output=True, text=True, timeout=30).stdout)


class DreQuarterlyIrpjTests(unittest.TestCase):

    def test_prejuizo_jan_set_real_zero_is_audited_independently(self):
        script = r"""
import {assessQuarterlyIncomeTaxes} from './public/simulator-income-tax.js';
const incomes=[50000,20000,10000,-180000,-10000,-5000,-5000,-5000,-5000];
const months=incomes.map((value,index)=>({sourceMonth:'2025-'+String(index+1).padStart(2,'0'),month:index+1,
  salesRevenue:100000,serviceRevenue:0,preTax:value}));
const tax=assessQuarterlyIncomeTaxes({year:2027,months,annualLossZeroForReal:true});
const regimes=container=>['presumed','actual'].map(id=>({id,available:container.regimes[id].available,
  dre:{irpj:-container.regimes[id].movement.irpjTotalCents/100,csll:-container.regimes[id].movement.csllCents/100}}));
const saved={version:'1.20.0-quarterly-income-tax',analysisPeriod:{version:'JAN_SEP_V1'},
  incomeTaxAssessment:tax.incomeTaxAssessment,regimes:regimes(tax.incomeTaxAssessment),
  monthlyResults:months.map(m=>({sourceMonth:m.sourceMonth,month:m.month,
    result:{incomeTaxAssessment:tax.monthlyAssessments[m.sourceMonth],
      regimes:regimes(tax.monthlyAssessments[m.sourceMonth]).map(r=>({...r,dre:{...r.dre,
        sales:m.salesRevenue,services:m.serviceRevenue,preTax:m.preTax}}))}}))};
process.stdout.write(JSON.stringify(saved));
"""
        executed = subprocess.run(['node', '--input-type=module', '-e', script], cwd=ROOT,
                                  capture_output=True, text=True, check=True, timeout=30)
        saved = json.loads(executed.stdout)
        checked = reconcile_irpj(saved, 'actual')
        self.assertTrue(checked['available'], checked['reason'])
        self.assertEqual(checked['values']['irpjTotalAssessed'], 0)
        for row in saved['monthlyResults']:
            monthly = reconcile_irpj(saved, 'actual', source_month=row['sourceMonth'])
            self.assertTrue(monthly['available'], monthly['reason'])
            self.assertEqual(monthly['values']['irpjCurrentMovement'], 0)
        tampered = copy.deepcopy(saved)
        del tampered['incomeTaxAssessment']['realAnnualLossZero']
        self.assertFalse(reconcile_irpj(tampered, 'actual')['available'])


    maxDiff = 1200

    def assert_unavailable(self, checked):
        self.assertFalse(checked['available'])
        self.assertEqual(checked['status'], 'UNAVAILABLE')
        self.assertEqual(checked['values'], dict.fromkeys(IRPJ_V2_KEYS))
        self.assertIsNone(checked['componentMovements'])

    def test_frozen_v1_retains_original_monthly_rule_and_values(self):
        saved = json.loads((ROOT / 'tests/fixtures/dre-irpj-v1.json').read_text())
        before = copy.deepcopy(saved)
        self.assertEqual(saved['_fixtureOrigin'], 'a16ac5e')
        self.assertNotIn('quarterly-income-tax', saved['result']['version'])
        for identifier, tax, additional in [('presumed', 36822.06, 4296.72), ('actual', 91173.13, 26869.25)]:
            checked = reconcile_irpj(saved['result'], identifier)
            self.assertTrue(checked['available'])
            self.assertEqual(set(checked['values']), set(IRPJ_KEYS))
            self.assertAlmostEqual(checked['values']['irpjTotalAssessed'], tax, places=2)
            self.assertAlmostEqual(checked['values']['irpjAdditionalAssessed'], additional, places=2)
            self.assertEqual(reconcile_irpj(saved['result'], identifier, source_month='2025-01')['values']['irpjAdditionalLimit'], 20000)
        self.assertEqual(saved, before)

    def test_jan_sep_lp_uses_adjusted_activity_revenue_and_one_deduction(self):
        saved = quarter_fixture()
        before = copy.deepcopy(saved)
        checked = reconcile_irpj(saved['result'], 'presumed')
        self.assertTrue(checked['available'])
        self.assertEqual(checked['status'], 'PROVISIONAL')
        self.assertFalse(checked['complete'])
        self.assertEqual(list(checked['values'].values()), [82102.1328, 60000, 60000, 22102.1328, 12315.32, 2210.21, 14525.53, 0, 14525.53])
        view = model(saved)
        regime = next(row for row in view.regimes if row['id'] == 'presumed')
        self.assertEqual([view.irpj(regime, index)['values']['irpjTotalAssessed'] for index in range(3)], [8262.77, 14472.98, 14525.53])
        self.assertEqual([view.value(regime, 'irpj', index) for index in range(3)], [-8262.77, -6210.21, -52.55])
        self.assertAlmostEqual(sum(view.value(regime, 'irpj', index) for index in range(3)), regime['dre']['irpj'])
        self.assertEqual(saved, before)

    def test_net_activity_revenue_reconciles_to_output_debits_including_returns(self):
        result = quarter_fixture(sales=[1000, -300], services=[1000, 1000], rents=[])['result']
        checked = reconcile_irpj(result, 'presumed')
        self.assertTrue(checked['available'], checked['reason'])
        period = result['incomeTaxAssessment']['regimes']['presumed']['periods'][0]
        activities = [(row['presumedSalesRevenue'], row['presumedServiceRevenue']) for row in period['inputs']]
        self.assertEqual(activities, [(922.09, 910.22), (-300, 938.74)])
        self.assertEqual(checked['values']['irpjTaxBase'], 641.4344)
        self.assertEqual(period['provision']['csllCents'], 5997)
        for corruption in ('debit', 'allocation', 'netEvidence', 'oldBasis'):
            altered = copy.deepcopy(result)
            first = altered['monthlyResults'][0]['result']
            if corruption == 'debit':
                next(row for row in first['regimes'] if row['id'] == 'presumed')['dre']['ibsDebit'] += .01
            elif corruption == 'allocation':
                next(row for row in first['memory'] if row['id'] == 'regular.cbsIbsSalesBase')['value'] += 100
            elif corruption == 'netEvidence':
                next(row for row in first['memory'] if row['id'] == 'presumed.serviceRevenueAfterDebits')['value'] -= .01
            else:
                for container in [altered['incomeTaxAssessment'], *(row['result']['incomeTaxAssessment'] for row in altered['monthlyResults'])]:
                    container['presumedRevenueBasis'] = 'CBS_IBS_BY_ACTIVITY'
            with self.subTest(corruption=corruption):
                self.assert_unavailable(reconcile_irpj(altered, 'presumed'))

    def test_real_loss_reverses_components_and_keeps_signed_pre_tax(self):
        saved = quarter_fixture()
        view = model(saved)
        regime = next(row for row in view.regimes if row['id'] == 'actual')
        checked = view.irpj(regime, 1)
        self.assertEqual(checked['status'], 'PROVISIONAL')
        self.assertIsNone(checked['closure']['taxes'])
        self.assertEqual(checked['componentMovements'], {'normal': -12000, 'additional': -8000, 'total': -20000})
        self.assertEqual([checked['values'][key] for key in ('irpjTaxBase', 'irpjTotalAssessed', 'irpjPreviousProvision', 'irpjCurrentMovement')], [20000, 3000, 23000, -20000])
        self.assertEqual([view.value(regime, key, 1) for key in ('irpjBasic', 'irpjAdditional', 'irpj')], [12000, 8000, 20000])
        self.assertEqual(view.irpj(regime)['values']['irpjTotalAssessed'], 3000)

    def test_jan_sep_partial_history_cannot_turn_unknown_balance_into_confirmed_carry(self):
        saved = quarter_fixture(months=[4, 5, 6, 7], sales=[100000, 100000, 0, 1600000], rents=[])
        result = saved['result']
        self.assertTrue(reconcile_irpj(result, 'presumed')['available'])
        for key, value in [('minimumCarry', 0), ('minimumAllowance', 2300000.01), ('carryIn', 0)]:
            copy_result = copy.deepcopy(result)
            limit = copy_result['incomeTaxAssessment']['regimes']['presumed']['periods'][1]['lc224']
            target = limit if key == 'carryIn' else limit['estimate']
            target[key] = value
            self.assert_unavailable(reconcile_irpj(copy_result, 'presumed'))
            self.assertTrue(reconcile_irpj(copy_result, 'actual')['available'])

    def test_partial_quarter_is_known_provision_without_fabricating_a_missing_month(self):
        saved = quarter_fixture(sales=[1000000, 100000], months=[1, 3], rents=[])
        checked = reconcile_irpj(saved['result'], 'presumed')
        self.assertTrue(checked['available'])
        self.assertEqual(checked['status'], 'PROVISIONAL')
        self.assertFalse(checked['complete'])
        self.assertFalse(checked['closure']['available'])
        self.assertIsNone(checked['closure']['taxes'])
        self.assertEqual(checked['values']['irpjAdditionalLimit'], 40000)
        self.assertEqual(checked['values']['irpjAdditionalAssessed'], 4114.32)
        self.assert_unavailable(reconcile_irpj(saved['result'], 'presumed', source_month='2025-02'))

    def test_jan_sep_real_loss_reverses_earlier_quarter_and_preserves_the_provision_history(self):
        saved = quarter_fixture(sales=[556500] + [0] * 8, rents=[312968.32, 0, 0, 120000])
        result = validate_dre_snapshot(saved)['result']
        self.assertEqual(result['incomeTaxAssessment']['method'], 'JAN_SEP_CUMULATIVE_PROVISION')
        self.assertNotIn('realAnnualLossZero', result['incomeTaxAssessment'])
        checked = reconcile_irpj(result, 'actual')
        self.assertTrue(checked['available'] and checked['complete'] and checked['closure']['available'])
        self.assertEqual(checked['values']['irpjAdditionalLimit'], 180000)
        self.assertEqual(checked['values']['irpjTotalAssessed'], 0)
        self.assertEqual(checked['closure']['taxes']['csllCents'], 0)
        # January pre-tax profit is R$ 100,000, April loss is R$ 120,000.
        actual = next(row for row in result['regimes'] if row['id'] == 'actual')
        self.assertEqual([actual['dre'][key] for key in ('preTax', 'irpj', 'csll')], [-20000, 0, 0])
        view = model(saved)
        self.assertEqual([view.tax_value(actual, 'irpj', index) for index in range(4)], [23000, -2000, -2000, -19000])
        self.assertEqual([view.tax_value(actual, 'csll', index) for index in range(4)], [9000, 0, 0, -9000])
        april = view.irpj(actual, 3)
        self.assertEqual(april['values']['irpjPreviousProvision'], 19000)
        self.assertEqual(april['values']['irpjCurrentMovement'], -19000)

    def test_jan_sep_presumed_returns_reduce_the_signed_base_across_quarters(self):
        saved = quarter_fixture(sales=[556500, 0, 0, -100000, 0, 0, 0, 0, 0], rents=[])
        result = validate_dre_snapshot(saved)['result']
        checked = reconcile_irpj(result, 'presumed')
        self.assertEqual(checked['status'], 'CONFIRMED')
        # (R$ 513,138.32 net sales in January - R$ 100,000 returned in April) × 8%.
        self.assertEqual(checked['values']['irpjTaxBase'], 33051.0656)
        self.assertEqual(checked['values']['irpjTotalAssessed'], 4957.66)
        self.assertEqual(checked['closure']['taxes']['csllCents'], 446189)
        april = reconcile_irpj(result, 'presumed', source_month='2025-04')
        self.assertEqual(april['values']['irpjCurrentMovement'], -1200)

    def test_jan_sep_rejects_altered_tax_coverage_limit_amounts_or_previous_provision(self):
        for change in ('method', 'limit', 'scope', 'prior', 'coverage', 'loss_rule', 'csll', 'closure'):
            with self.subTest(change=change):
                saved = fixture()
                result = saved['result']
                root = result['incomeTaxAssessment']
                april = result['monthlyResults'][3]['result']['incomeTaxAssessment']['regimes']['actual']
                if change == 'method':
                    root['method'] = 'QUARTERLY_CUMULATIVE_PROVISION'
                elif change == 'limit':
                    april['bases']['irpjAdditionalLimit'] = 60000
                elif change == 'scope':
                    april['scope'] = 'QUARTER'
                elif change == 'prior':
                    april['previousProvision']['csllCents'] -= 1
                    april['movement']['csllCents'] += 1
                elif change == 'coverage':
                    april['periods'].pop(0)
                elif change == 'loss_rule':
                    root['realAnnualLossZero'] = 'JAN_SEP_MANAGERIAL_V1'
                elif change == 'csll':
                    root['regimes']['actual']['provision']['csllCents'] -= 1
                else:
                    root['regimes']['actual']['closure']['taxes']['csllCents'] += 1
                self.assert_unavailable(reconcile_irpj(result, 'actual'))
                with self.assertRaises(ReportError):
                    validate_dre_snapshot(saved)

    def test_quarter_rule_does_not_reuse_the_legacy_monthly_excess(self):
        result = assessment_result([month(1, pre_tax=28000), month(2, pre_tax=16000), month(3, pre_tax=16000)])
        checked = reconcile_irpj(result, 'actual')
        self.assertTrue(checked['available'])
        self.assertEqual(checked['values']['irpjAdditionalAssessed'], 0)
        self.assertEqual(checked['values']['irpjTotalAssessed'], 9000)

    def test_cents_are_half_up_after_signed_base_without_intermediate_rounding(self):
        for pre_tax, exact in [(0.3, None), (0.2999992370605469, {'numerator': '3', 'denominator': '10'})]:
            with self.subTest(pre_tax=pre_tax):
                result = assessment_result([month(1, sales=10000000000.7 if exact else 1, pre_tax=pre_tax,
                                                   **({'preTaxExact': exact} if exact else {}))])
                checked = reconcile_irpj(result, 'actual')
                self.assertTrue(checked['available'], checked['reason'])
                self.assertEqual(checked['values']['irpjNormalAssessed'], .05)
                self.assertEqual(checked['values']['irpjTaxBase'], .3)

    def test_coefficients_and_exact_bases_are_proven_without_defaults(self):
        result = assessment_result([month(1, 400000, 100000), month(2, 100000), month(3)],
                                   {'irSales': .1, 'irServices': .4, 'csSales': .15, 'csServices': .3})
        self.assertTrue(reconcile_irpj(result, 'presumed')['available'])
        for corruption in ('missing', 'changed', 'fraction', 'cent'):
            broken = copy.deepcopy(result)
            root = broken['incomeTaxAssessment']
            if corruption == 'missing':
                del root['presumptionRates']['irSales']
            elif corruption == 'changed':
                for container in [root, *(entry['result']['incomeTaxAssessment'] for entry in broken['monthlyResults'])]:
                    container['presumptionRates']['irSales'] = .11
            elif corruption == 'fraction':
                root['regimes']['presumed']['periods'][0]['exactBases']['irpjBase']['numerator'] = '1'
            else:
                root['regimes']['presumed']['periods'][0]['provision']['irpjNormalCents'] += 1
            self.assert_unavailable(reconcile_irpj(broken, 'presumed'))

    def test_existing_february_cannot_be_omitted_from_the_march_snapshot(self):
        result = quarter_fixture()['result']
        period = result['monthlyResults'][2]['result']['incomeTaxAssessment']['regimes']['presumed']['periods'][0]
        period['inputs'].pop(1)
        period['sourceMonths'].pop(1)
        period['observedMonths'].pop(1)
        period.update(missingMonths=[2], complete=False)
        checked = reconcile_irpj(result, 'presumed', source_month='2025-03')
        self.assert_unavailable(checked)
        self.assertEqual(checked['reason'], IRPJ_V2_PERIOD_REASON)

    def test_missing_source_quarter_and_missing_or_duplicate_monthly_regimes_fail(self):
        for corruption in ('sourceQuarter', 'missing', 'duplicate', 'unavailable'):
            result = quarter_fixture()['result']
            saved = result['monthlyResults'][1]['result']
            regime = next(row for row in saved['regimes'] if row['id'] == 'presumed')
            if corruption == 'sourceQuarter':
                del saved['incomeTaxAssessment']['regimes']['presumed']['periods'][0]['sourceQuarter']
            elif corruption == 'missing':
                saved['regimes'].remove(regime)
            elif corruption == 'duplicate':
                saved['regimes'].append(copy.deepcopy(regime))
            else:
                regime['available'] = False
            self.assert_unavailable(reconcile_irpj(result, 'presumed', source_month='2025-03'))

    def test_new_version_without_capture_never_falls_back_to_v1(self):
        result = quarter_fixture()['result']
        del result['incomeTaxAssessment']
        for entry in result['monthlyResults']:
            del entry['result']['incomeTaxAssessment']
        checked = reconcile_irpj(result, 'presumed')
        self.assert_unavailable(checked)
        self.assertEqual(checked['reason'], IRPJ_V2_EMPTY_REASON)

    def test_december_reconciles_both_full_reversal_and_proportional_reduction(self):
        result = assessment_result([month(index, sales=2000000 if index == 1 else 0) for index in range(1, 13)])
        checked = reconcile_irpj(result, 'presumed', source_month='2025-12')
        self.assertTrue(checked['available'], checked['reason'])
        self.assertEqual(checked['scope'], 'ANNUAL_ADJUSTMENT')
        self.assertEqual([checked['values'][key] for key in ('irpjTotalAssessed', 'irpjPreviousProvision', 'irpjCurrentMovement')], [34000, 37000, -3000])
        revised = assessment_result([month(index, sales={1: 2000000, 4: 2000000, 7: 1500000}.get(index, 0)) for index in range(1, 13)])
        checked = reconcile_irpj(revised, 'presumed', source_month='2025-12')
        self.assertTrue(checked['available'], checked['reason'])
        self.assertEqual(checked['values']['irpjTotalAssessed'], 94000.02)
        self.assertEqual(checked['values']['irpjCurrentMovement'], -4999.98)
        q1 = revised['monthlyResults'][-1]['result']['incomeTaxAssessment']['regimes']['presumed']['periods'][0]
        q1['lc224']['exactExcessRevenue']['numerator'] = '1'
        self.assert_unavailable(reconcile_irpj(revised, 'presumed', source_month='2025-12'))

    def test_lc239_schedule_has_independent_evidence_and_preserves_old_snapshot(self):
        result = quarter_fixture(sales=[556500, 556500, 556500], rents=[])['result']
        checked = reconcile_irpj(result, 'presumed')
        self.assertTrue(checked['available'], checked['reason'])
        self.assertEqual(checked['values']['irpjTotalAssessed'], 26335.55)
        self.assertEqual(result['incomeTaxAssessment']['regimes']['presumed']['provision']['csllCents'], 1718269)
        altered = copy.deepcopy(result)
        altered['incomeTaxAssessment']['regimes']['presumed']['periods'][0]['lc224']['upliftRates']['csllByMonth'][1]['rate'] = .2
        self.assert_unavailable(reconcile_irpj(altered, 'presumed'))
        del result['incomeTaxAssessment']['presumptionIncreasePolicy']
        self.assert_unavailable(reconcile_irpj(result, 'presumed'))
        with gzip.open(ROOT / 'tests/fixtures/irpj-lc224-v2.json.gz', 'rt', encoding='utf-8') as saved:
            snapshots = json.load(saved)
        previous = snapshots['quarter']
        historical = reconcile_irpj(previous, 'presumed')
        self.assertTrue(historical['available'], historical['reason'])
        self.assertEqual(historical['values']['irpjTaxBase'], 244000)
        self.assertEqual(historical['values']['irpjTotalAssessed'], 55000)
        self.assertEqual(previous['incomeTaxAssessment']['regimes']['presumed']['provision']['csllCents'], 2562000)
        closed = reconcile_irpj(snapshots['annual'], 'presumed', source_month='2025-12')
        self.assert_unavailable(closed)
        self.assertIn('rateio', closed['reason'])

    def test_python_and_javascript_prove_the_same_periods_components_and_reversals(self):
        requests = []
        for saved in (quarter_fixture(), quarter_fixture(sales=[1000000, 100000], months=[1, 3], rents=[]), fixture('legacy')):
            sources = saved['result']['incomeTaxAssessment']['sourceMonths']
            for identifier in ('pure', 'hybrid', 'presumed', 'actual'):
                for source in (None, *sources):
                    requests.append({'result': saved['result'], 'id': identifier, 'options': {'sourceMonth': source}})
        for request, reference in zip(requests, js_reconcile(requests)):
            checked = reconcile_irpj(request['result'], request['id'], source_month=request['options']['sourceMonth'])
            with self.subTest(regime=request['id'], month=request['options']['sourceMonth']):
                for key in ('available', 'status', 'values', 'componentMovements'):
                    self.assertEqual(checked[key], reference[key])

    def test_pdf_separates_quarter_accumulation_reversal_source_year_and_scenario(self):
        saved = quarter_fixture()
        with pymupdf.open(stream=render(saved, regime_id='actual', regime_ids=['actual']), filetype='pdf') as document:
            content = section_text(document, 'Impostos', 'Conferência dos créditos')
            self.assertEqual(document.page_count, 2)
            self.assertIn('Cenário 2027', content)
            self.assertIn('2025', content)
            actual = next(regime for regime in saved['result']['regimes'] if regime['id'] == 'actual')
            self.assertIn(amount(-actual['dre']['irpj']), content)
            self.assertIn(amount(actual['totalTaxes']), content)
            self.assertNotIn('IRPJ trimestral e movimentos da DRE', content)
            self.assertNotIn('Simples Puro', content)
            self.assertNotIn('Lucro Presumido', content)


if __name__ == '__main__':
    unittest.main()
