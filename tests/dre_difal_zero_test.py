"""PDF and CSV preserve the outgoing DIFAL actually applied to each saved regime."""
import copy
import csv
import hashlib
import io
import json
import os
import re
import secrets
import subprocess
import unittest
import uuid
from datetime import timedelta
from decimal import Decimal, ROUND_HALF_UP
from functools import lru_cache
from unittest.mock import patch

import pymupdf

from dre_data_test import ROOT
from dre_model_test import model
from dre_pdf_test import amount, render, section_text
from reporting.core import ReportError, utcnow, validate
from reporting.dre_data import dre_metadata, validate_dre_snapshot


@lru_cache(maxsize=1)
def snapshots():
    # The preceding revision was captured with the real 1.17 engine. Build only
    # the corrected version with the current engine; Python does not repair tax.
    script = """
import {legacyOutgoingDreFixture} from './tests/fixtures/dre-outgoing-legacy.mjs';
import {calculateMonthlySimulation} from './public/simulator-monthly.js';
import {buildMonthlyDre} from './public/simulator-calendar.js';
import {buildDrePresentation} from './public/simulator-dre.js';
import {buildDreCsv} from './public/simulator-dre-export.js';
import {REPROCESS_VERSION} from './public/simulation-reprocess-contract.js';
const previous=legacyOutgoingDreFixture(),corrected=structuredClone(previous);
// Isolate the current zero-exit policy from the separate income-tax model
// migration: both source shapes must produce identical current regimes.
const currentWithOriginalExit=calculateMonthlySimulation(previous.draft,previous.source.monthlyReports,
  previous.monthlyInputs,previous.source.sales.jobId,null,previous.analysisPeriod).result.regimes;
corrected._id='96969696-9696-4696-8696-969696969607';
corrected.parentSimulationId=previous._id;
corrected.reprocessing={version:REPROCESS_VERSION,originalId:previous._id,completedAt:'2026-10-30T14:00:00Z'};
for(const row of corrected.source.monthlyReports){
  row.difal={...row.difal,version:'DIFAL_ESTIMATE_V6',baseCents:0,amountCents:0,eligibleLines:0,pendingLines:0};
}
function rebuild(s) {
  Object.assign(s,calculateMonthlySimulation(s.draft,s.source.monthlyReports,
    s.monthlyInputs,s.source.sales.jobId,null,s.analysisPeriod));
  s.source.projection=s.projection;
  s.modelVersion=s.result.version;
  s.annualRevenue=s.result.annualRevenue;
  s.bestRegimeId=s.result.bestRegimeId;
  s.monthlyDre=buildMonthlyDre(s.result,s.year,s.rbt12Manual,s.source.period);
}
corrected.source.sales.difal={...corrected.source.monthlyReports[0].difal};
rebuild(corrected);
const selected=structuredClone(previous);
selected.company.code=selected.source.company.code='856';
selected.source.outgoingDifalEligible=true;
selected.draft.difalPolicy.outgoingChoice='INCLUDE';
selected.draft.difalPolicy.operations.hybrid.exit=false;
for(const row of selected.source.monthlyReports){
  row.outgoingDifalEligible=true;
  row.difal.version='DIFAL_ESTIMATE_V7';
}
const reports=selected.source.monthlyReports;
selected.source.sales.difal={...reports[0].difal};
for(const field of ['amountCents','baseCents','eligibleLines','pendingLines']){
  selected.source.sales.difal[field]=reports.reduce((sum,row)=>sum+row.difal[field],0);
}
rebuild(selected);
const declined=structuredClone(selected);
declined.draft.difalPolicy.outgoingChoice='EXCLUDE';
rebuild(declined);
const csv=Object.fromEntries(Object.entries({previous,corrected,selected}).map(([key,s])=>{
  const presentation=buildDrePresentation({result:s.result,calendar:s.monthlyDre,source:s.source,
    monthlyGroups:s.monthlyGroups,projection:s.projection,reportMonths:s.reportMonths,
    engineInput:s.engineInput,taxSources:s.taxSources,rbt12Source:s.rbt12Source});
  return [key,buildDreCsv({presentation,period:'complete',company:s.company,year:s.year,showPercent:false})];
}));
process.stdout.write(JSON.stringify({previous,corrected,selected,declined,csv,currentWithOriginalExit}));
"""
    result = subprocess.run(['node', '--input-type=module', '-e', script], cwd=ROOT,
                            capture_output=True, text=True, check=True, timeout=30)
    return json.loads(result.stdout)


def pair():
    data = snapshots()
    return copy.deepcopy(data['previous']), copy.deepcopy(data['corrected'])


def assert_statement(test, content, snapshot):
    """Match each financial row in the actual PDF to all four saved regimes."""
    compact = (snapshot['result'].get('method') == 'REPORT_MONTHS_V1' and
               snapshot['result'].get('analysisPeriod', {}).get('version') == 'JAN_SEP_V1')
    with pymupdf.open(stream=content, filetype='pdf') as document:
        statement = section_text(document, 'DRE comparativa detalhada', 'Como o resultado se forma')
        taxes = section_text(document, 'Impostos', 'Conferência dos créditos') if compact else statement
        for key, label in (('difal', 'DIFAL' if compact else 'DIFAL sobre vendas'),
                           ('icmsAnticipation', 'Antecipação de ICMS'),
                           ('netProfit', 'Resultado líquido')):
            sign = -1 if compact and key != 'netProfit' else 1
            expected = label + ' ' + ' '.join(amount(sign * row['dre'][key]) for row in snapshot['result']['regimes'])
            section = taxes if compact and key != 'netProfit' else statement
            test.assertTrue(expected in section, f'PDF does not preserve the saved {key} row: {expected}')
        if compact:
            view = model(snapshot)
            expected = 'Receita líquida ' + ' '.join(amount(view.value(row, 'netRevenueAfterTaxes')) for row in view.regimes)
            test.assertIn(expected, statement)
            expected = 'Total ' + ' '.join(amount(row['totalTaxes']) for row in snapshot['result']['regimes'])
            test.assertIn(expected, taxes)
            test.assertNotIn('(-) Total de impostos', statement)
            test.assertEqual(document.page_count, 2)
            return taxes
        return section_text(document, 'DRE mensal por regime', 'Premissas, cobertura e conferências')



class DreDifalZeroTests(unittest.TestCase):
    def test_zero_exit_updates_months_subtotals_taxes_and_profit_without_changing_entry(self):
        previous, corrected = pair()
        self.assertTrue(previous['modelVersion'].startswith('1.17.0-'))
        self.assertEqual(corrected['modelVersion'], corrected['result']['version'])
        self.assertIn('quarterly-income-tax-available-months', corrected['modelVersion'])
        self.assertTrue(corrected['result']['outgoingDifalDisabled'])
        self.assertEqual(corrected['source']['sales']['difal']['amountCents'], 0)
        self.assertEqual(corrected['difalProjection']['annualCents'], 0)
        self.assertEqual(corrected['anticipationProjection'], previous['anticipationProjection'])
        self.assertEqual(corrected['anticipationProjection']['annualCents'], 197640)
        self.assertEqual(corrected['source']['fields'], previous['source']['fields'])
        self.assertEqual(corrected['monthlyInputs'], previous['monthlyInputs'])
        self.assertIs(validate_dre_snapshot(previous), previous)
        self.assertIs(validate_dre_snapshot(corrected), corrected)
        self.assertEqual(snapshots()['currentWithOriginalExit'], corrected['result']['regimes'])
        self.assertEqual(corrected['result']['incomeTaxAssessment']['version'], 'INCOME_TAX_ASSESSMENT_V2')

        def income_tax_change(old_row, new_row, capture):
            """Separate the captured quarterly migration from removing DIFAL."""
            if new_row['id'] in ('pure', 'hybrid'):
                for key in ('irpj', 'csll'):
                    self.assertEqual(new_row['dre'][key], old_row['dre'][key])
                return 0
            self.assertEqual(capture['rounding'], 'HALF_UP_COMPONENT_CENTS')
            assessment = capture['regimes'][new_row['id']]
            self.assertTrue(assessment['available'])
            movement = assessment['movement']
            captured = {'irpj': -movement['irpjTotalCents'] / 100,
                        'csll': -movement['csllCents'] / 100}
            for key, value in captured.items():
                self.assertAlmostEqual(new_row['dre'][key], value, places=7)
            return sum(captured.values()) - sum(old_row['dre'][key] for key in captured)

        def migration_changes(old_row, new_row, removed, consolidated=False):
            # Debit changes affect net revenue. Credits enter once, at gross profit.
            old, new = old_row['dre'], new_row['dre']
            # The fixture has full output rates and local taxes inside the DAS for Simples.
            # Only the hybrid DAS uses the divisor. The regular ISS follows taxable services.
            # Each month is posted independently. Historical amounts can still
            # contain fractional cents, so never round the annual aggregate.
            originals = ([next(r['dre'] for r in m['result']['regimes'] if r['id'] == new_row['id'])
                          for m in previous['result']['monthlyResults']] if consolidated else [old])
            def expected(key, exclude):
                divisor = Decimal('1.105') if exclude else Decimal(1)
                return float(sum((Decimal(str(d[key])) / divisor).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
                                 for d in originals))
            expected_das = expected('das', new_row['id'] == 'hybrid')
            expected_iss = (float(sum((Decimal(str(d['services'])) * Decimal('-0.05')).quantize(
                Decimal('0.01'), rounding=ROUND_HALF_UP) for d in originals))
                if new_row['id'] in ('presumed', 'actual') else 0)
            self.assertEqual(new['das'], expected_das)
            self.assertEqual(new['iss'], expected_iss)
            revenue_change = (removed + (expected_das - old['das']) + (expected_iss - old['iss'])
                              + sum(new[k] - old[k] for k in ('cbsDebit', 'ibsDebit')))
            profit_change = revenue_change + sum(new[k] - old[k] for k in ('cbsUsed', 'ibsUsed'))
            self.assertAlmostEqual(new['netRevenue'] - old['netRevenue'], revenue_change, places=7)
            for key in ('grossProfit', 'preTax'):
                self.assertAlmostEqual(new[key] - old[key], profit_change, places=7)
            return revenue_change, profit_change

        before_view, after_view = model(previous), model(corrected)
        for old, new in zip(previous['result']['regimes'], corrected['result']['regimes']):
            simple = new['id'] in ('pure', 'hybrid')
            removed = 3780 if simple else 0
            with self.subTest(regime=new['id'], frame='consolidated'):
                income_change = income_tax_change(old, new, corrected['result']['incomeTaxAssessment'])
                self.assertTrue(new['available'])
                self.assertEqual(old['dre']['difal'], -removed)
                self.assertEqual(new['dre']['difal'], 0)
                self.assertAlmostEqual(new['dre']['icmsAnticipation'], -1976.4 if simple else 0, places=7)
                self.assertEqual(new['dre']['icmsAnticipation'], round(old['dre']['icmsAnticipation'], 2))
                revenue_change, profit_change = migration_changes(old, new, removed, consolidated=True)
                self.assertAlmostEqual(new['dre']['netProfit'] - old['dre']['netProfit'], profit_change + income_change, places=7)
                self.assertAlmostEqual(new['totalTaxes'] - old['totalTaxes'], -profit_change - income_change, places=7)
                self.assertAlmostEqual(new['annualProfit'] - old['annualProfit'], profit_change + income_change, places=7)
                self.assertAlmostEqual(after_view.value(new, 'revenueDeductions') -
                                       before_view.value(old, 'revenueDeductions'), revenue_change, places=7)
                for key in ('revenue', 'cmv', 'personnel', 'administrative', 'rent', 'cards'):
                    self.assertEqual(new['dre'][key], round(old['dre'][key], 2))
            for index, (old_month, new_month) in enumerate(zip(previous['result']['monthlyResults'],
                                                               corrected['result']['monthlyResults'])):
                old_row = next(row for row in old_month['result']['regimes'] if row['id'] == new['id'])
                new_row = next(row for row in new_month['result']['regimes'] if row['id'] == new['id'])
                delta = (index + 1) * 84 if simple else 0
                with self.subTest(regime=new['id'], month=new_month['sourceMonth']):
                    income_change = income_tax_change(old_row, new_row, new_month['result']['incomeTaxAssessment'])
                    self.assertEqual(new_row['dre']['difal'], 0)
                    self.assertEqual(new_row['dre']['icmsAnticipation'], round(old_row['dre']['icmsAnticipation'], 2))
                    _, profit_change = migration_changes(old_row, new_row, delta)
                    self.assertAlmostEqual(new_row['dre']['netProfit'] - old_row['dre']['netProfit'], profit_change + income_change, places=7)
                    self.assertAlmostEqual(new_row['totalTaxes'] - old_row['totalTaxes'], -profit_change - income_change, places=7)
                    self.assertEqual(after_view.value(new, 'difal', index), 0)
        for regime in corrected['monthlyDre']['regimes']:
            row = next(row for row in regime['rows'] if row['key'] == 'difal')
            self.assertEqual(row['annual'], 0)
            self.assertEqual(row['months'], [0] * 9)

    def test_real_pdf_and_csv_export_zero_exit_positive_entry_and_revised_profit(self):
        previous, corrected = pair()
        frozen = copy.deepcopy(corrected)
        pdf = render(corrected)
        annex = assert_statement(self, pdf, corrected)
        with pymupdf.open(stream=pdf, filetype='pdf') as document:
            full_text = ' '.join(' '.join(page.get_text().split()) for page in document)
        self.assertIn('DIFAL sobre vendas', full_text)
        self.assertFalse('DIFAL sobre vendas (10%)' in full_text)
        self.assertIn('DIFAL 0,00 0,00 0,00 0,00', annex)
        self.assertIn('Antecipação de ICMS 1.976,40 1.976,40 0,00 0,00', annex)
        self.assertEqual(corrected, frozen)
        csv_rows = list(csv.reader(io.StringIO(snapshots()['csv']['corrected']), delimiter=';'))
        exit_rows = [row for row in csv_rows if len(row) > 5 and row[0] == 'Impostos' and row[2] == 'DIFAL']
        entry_rows = [row for row in csv_rows if len(row) > 5 and row[0] == 'Impostos' and row[2] == 'Antecipação de ICMS']
        self.assertEqual(len(exit_rows), 1)
        self.assertEqual(exit_rows[0][5:9], ['0,00'] * 4)
        self.assertEqual(entry_rows[0][5:9], ['1976,40', '1976,40', '0,00', '0,00'])
        monthly_exit = [row for row in csv_rows if len(row) > 6 and row[1] == 'Impostos' and row[3] == 'DIFAL']
        self.assertEqual(len(monthly_exit), 4)
        self.assertTrue(all(row[6:16] == ['0,00'] * 10 for row in monthly_exit))
        profit = next(row for row in csv_rows if len(row) > 5 and row[0] == 'DRE' and row[2] == 'Resultado líquido')
        self.assertEqual(profit[5:9], [f"{regime['dre']['netProfit']:.2f}".replace('.', ',')
                                     for regime in corrected['result']['regimes']])
        # Export the preceding version after the correction as well. Its original
        # exit tax and result remain available instead of being silently replaced.
        old_frozen = copy.deepcopy(previous)
        assert_statement(self, render(previous), previous)
        self.assertEqual(previous, old_frozen)
        old_csv = list(csv.reader(io.StringIO(snapshots()['csv']['previous']), delimiter=';'))
        old_exit = next(row for row in old_csv if len(row) > 5 and row[0] == 'Impostos' and row[2] == 'DIFAL')
        self.assertEqual(old_exit[5:9], ['3780,00', '3780,00', '0,00', '0,00'])
        old_monthly_exit = [row for row in old_csv if len(row) > 6 and row[1] == 'Impostos' and row[3] == 'DIFAL']
        self.assertEqual(len(old_monthly_exit), 4)
        for row in old_monthly_exit:
            regime = next(item for item in previous['result']['regimes'] if item['name'] == row[0])
            values = [next(item for item in month['result']['regimes'] if item['id'] == regime['id'])['dre']['difal']
                      for month in previous['result']['monthlyResults']]
            expected = [f'{-value:.2f}'.replace('.', ',') if value != 0 else '0,00' for value in [*values, regime['dre']['difal']]]
            self.assertEqual(row[6:16], expected)

    def test_changing_only_the_displayed_tax_without_fixing_totals_is_rejected(self):
        previous, _ = pair()
        previous['result']['regimes'][0]['dre']['difal'] = 0
        with self.assertRaises(ReportError) as caught:
            validate_dre_snapshot(previous)
        self.assertEqual(caught.exception.code, 'DRE_SNAPSHOT_INVALID')

    def test_outgoing_opt_in_is_applied_once_in_the_saved_pdf_and_csv(self):
        data = snapshots()
        selected, excluded = data['selected'], data['declined']
        validate_dre_snapshot(selected)
        validate_dre_snapshot(excluded)
        included = {row['id']: row for row in selected['result']['regimes']}
        # The nine synthetic sales summaries carry R$ 84 * month of eligible tax.
        self.assertEqual([included[key]['dre']['difal'] for key in ('presumed', 'actual')], [-3780, -3780])
        self.assertEqual([included[key]['dre']['difal'] for key in ('pure', 'hybrid')], [0, 0])
        for baseline in excluded['result']['regimes']:
            regime = included[baseline['id']]
            delta = 3780 if baseline['id'] in ('presumed', 'actual') else 0
            income_change = sum(regime['dre'][key] - baseline['dre'][key] for key in ('irpj', 'csll'))
            self.assertAlmostEqual(regime['dre']['netProfit'], baseline['dre']['netProfit'] - delta + income_change, places=2)
            self.assertAlmostEqual(regime['totalTaxes'], baseline['totalTaxes'] + delta - income_change, places=2)
            self.assertEqual(regime['dre']['icmsAnticipation'], baseline['dre']['icmsAnticipation'])
        annex = assert_statement(self, render(selected), selected)
        self.assertIn('DIFAL 0,00 0,00 3.780,00 3.780,00', annex)
        self.assertIn('DIFAL 0,00 0,00 0,00 0,00', assert_statement(self, render(excluded), excluded))
        csv_rows = csv.reader(io.StringIO(data['csv']['selected']), delimiter=';')
        tax_row = next(row for row in csv_rows if len(row) > 5 and row[0] == 'Impostos' and row[2] == 'DIFAL')
        self.assertEqual(tax_row[5:9], ['0,00', '0,00', '3780,00', '3780,00'])


@unittest.skipUnless(os.getenv('REPORT_TEST_MONGO') == '1', 'MongoDB descartável não solicitado')
class DreDifalZeroMongoTests(unittest.TestCase):
    def test_authenticated_pdf_reads_each_saved_revision_without_cached_exit_or_history_changes(self):
        from http.server import ThreadingHTTPServer
        from threading import Thread
        from urllib.request import Request, urlopen
        from pymongo import MongoClient
        from api import reports as endpoint

        conn = MongoClient(os.environ['MONGODB_URI'], serverSelectionTimeoutMS=8000, tz_aware=True)
        db = conn['maximum_dre_zero_exit_test_' + uuid.uuid4().hex]
        workspace, raw = 'dre-zero-exit-ci', secrets.token_urlsafe(32)
        previous, corrected = pair()
        analysis_id = '96969696-9696-4696-8696-969696969606'
        server = None
        try:
            db.users.insert_one({'_id': 'dre-zero-viewer', 'workspaceId': workspace, 'active': True, 'role': 'viewer'})
            db.sessions.insert_one({'_id': hashlib.sha256(raw.encode()).hexdigest(), 'workspaceId': workspace,
                                    'userId': 'dre-zero-viewer', 'expiresAt': utcnow() + timedelta(minutes=15)})
            db.analyses.insert_one({'_id': analysis_id, 'workspaceId': workspace, 'clientId': corrected['clientId'],
                                    'currentSimulation': {'id': corrected['_id']}})
            db.simulations.insert_many([{**saved, 'workspaceId': workspace, 'analysisId': analysis_id,
                                          'analysisPublication': 'PUBLISHED', 'requestHash': 'synthetic-private'}
                                         for saved in (previous, corrected)])
            frozen = list(db.simulations.find().sort('_id', 1))
            server = ThreadingHTTPServer(('127.0.0.1', 0), endpoint.handler)
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            with patch.dict(os.environ, {'WORKSPACE_ID': workspace, 'NODE_ENV': 'development',
                                          'APP_ORIGIN': 'http://dre-zero-exit.test', 'VERCEL': '0'}), \
                    patch.object(endpoint, 'database', return_value=db):
                for saved in (previous, corrected, previous):
                    options = validate({'action': 'dre-pdf', 'simulationId': saved['_id'],
                                        'period': 'complete', 'regimeId': 'hybrid', 'showPercent': False})
                    meta = dre_metadata(db, saved['_id'], workspace, options)
                    self.assertEqual(meta['snapshot']['result'], saved['result'])
                    self.assertNotIn('workspaceId', meta['snapshot'])
                    request = Request(f'http://127.0.0.1:{server.server_port}/', data=json.dumps(options).encode(),
                                      headers={'Origin': 'http://dre-zero-exit.test', 'Content-Type': 'application/json',
                                               'Cookie': 'maximum_session=' + raw})
                    with self.subTest(simulation=saved['_id']), urlopen(request, timeout=30) as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(response.headers['Cache-Control'], 'no-store')
                        self.assertEqual(response.headers['X-Report-Engine'], 'python')
                        self.assertIn(saved['_id'], response.headers['Content-Disposition'])
                        assert_statement(self, response.read(), saved)
            self.assertEqual(list(db.simulations.find().sort('_id', 1)), frozen)
            self.assertEqual(db.analyses.find_one({'_id': analysis_id})['currentSimulation']['id'], corrected['_id'])
        finally:
            if server is not None:
                server.shutdown()
                server.server_close()
                thread.join()
            conn.drop_database(db.name)
            conn.close()


if __name__ == '__main__':
    unittest.main()
