"""Synthetic revenue closings: preserved file balances, exact company pairing and final PDF sections."""
from copy import deepcopy
import os
import unittest
import uuid

import fitz
from reporting.core import ReportError, utcnow
from reporting.difal import sales_operation
from reporting.operation_catalog import OPERATION_CATALOG_VERSION, classify_operation_nature
from reporting.purchases import COMPONENT_FIELDS, reconcile_purchase_snapshot, purchase_metadata, render_purchase_pdf
from reporting.revenue import revenue_from_pair, revenue_totals, _statement_kpis
from reporting.generations import generation_metadata, render_generation_pdf

WORKSPACE = 'synthetic-revenue-closing'
GENERATION = '00000000-0000-4000-8000-000000000191'
CLIENT = '00000000-0000-4000-8000-000000000192'
PURCHASE = '00000000-0000-4000-8000-000000000193'
SALE = '00000000-0000-4000-8000-000000000194'


def revenue_fixture(sales_inputs=None):
    snapshots = {}
    for mode, job_id, inputs in (
        ('PURCHASES_V1', PURCHASE, [('2102', 40000, '2026-08-25'), ('1202', 15000, '2026-08-25'),
                                  ('2102', 5000, '2026-09-25'), ('1202', 25000, '2026-09-25')]),
        ('SALES_V1', SALE, sales_inputs or [('6102', 100000, '2026-08-02'), ('9000', 20000, '2026-08-02'),
                          ('6202', 10000, '2026-08-02'), ('5901', 5000, '2026-08-02'), ('6102', 100000, '2026-09-02')]),
    ):
        sales = mode == 'SALES_V1'
        lines = []
        for index, (nature, cents, service_date) in enumerate(inputs):
            operation = sales_operation(nature, '')
            lines.append({'_id': f'{job_id}:{index}', 'workspaceId': WORKSPACE, 'jobId': job_id, 'index': index,
                'document': '12345678900', 'documentKind': 'CPF', 'cnpj': '', 'valid': False,
                'kind': 'CLIENTE' if sales else 'FORNECEDOR', 'name': 'PARCEIRO SINTÉTICO', 'quantity': '1',
                'natureCode': nature, 'description': 'Descrição sintética', 'natureOperation': classify_operation_nature(nature),
                'operationVersion': OPERATION_CATALOG_VERSION, 'recipientUf': 'SP', 'serviceDate': service_date,
                'grossCents': cents + 1000, 'discountCents': 1100, 'accessoryCents': 99000, 'freightCents': 200,
                'abatementCents': 100, 'totalCents': cents,
                **({'operation': operation, 'balanceCents': -cents if operation == 'DEVOLUCAO' else cents} if sales else {})})
        dates = sorted(row['serviceDate'] for row in lines)
        job = {'_id': job_id, 'workspaceId': WORKSPACE, 'generationId': GENERATION, 'mode': mode, 'status': 'COMPLETED',
               'clientId': CLIENT, 'clientCode': 'SYN', 'clientName': 'EMPRESA SINTÉTICA - FECHAMENTO',
               'fileName': 'vendas-sinteticas.csv' if sales else 'compras-sinteticas.csv', 'completedAt': utcnow(),
               'calculationVersion': 'NET_V2', 'operationVersion': OPERATION_CATALOG_VERSION, 'issuerUf': 'MG',
               'expectedRows': len(lines), 'uploaded': len(lines),
               'summary': {'lines': len(lines), 'unique': 0, 'invalid': len(lines), 'duplicates': 0},
               'reportPeriod': {'startDate': dates[0], 'endDate': dates[-1], 'startMonth': dates[0][:7], 'endMonth': dates[-1][:7],
                                'months': 2, 'observedMonths': 2, 'missingMonths': []},
               'purchaseInput': {'totalCents': sum(row['totalCents'] for row in lines), 'cnpjCents': 0,
                   'components': {key: sum(row[key] for row in lines) for key in (*COMPONENT_FIELDS, 'totalCents')},
                   **({'balanceCents': sum(row['balanceCents'] for row in lines)} if sales else {})}}
        snapshots[job_id] = (job, lines, [])
    company = {'clientId': CLIENT, 'code': 'SYN', 'name': 'EMPRESA SINTÉTICA - FECHAMENTO',
               'purchaseJobId': PURCHASE, 'purchaseJobIds': [PURCHASE], 'salesJobId': SALE, 'salesJobIds': [SALE]}
    generation = {'_id': GENERATION, 'workspaceId': WORKSPACE, 'requiredReports': ['PURCHASES', 'SALES'],
                  'companies': [company], 'createdAt': utcnow()}
    return generation, snapshots


def pure_closing(snapshots):
    purchase = reconcile_purchase_snapshot(*snapshots[PURCHASE], WORKSPACE)
    sale = reconcile_purchase_snapshot(*snapshots[SALE], WORKSPACE)
    closing = revenue_from_pair(purchase, sale, {'generationId': GENERATION, 'clientId': CLIENT,
                                               'purchaseJobId': PURCHASE, 'salesJobId': SALE})
    return purchase, sale, closing


class RevenueReportTests(unittest.TestCase):
    def test_published_kpis_use_included_months_and_signed_adjustments(self):
        groups = [{'key': key, 'newTotalCents': gross, 'returnsCents': ret, 'serviceCents': 0}
                  for key, gross, ret in [('OPTANTE', 100, 500), ('NAO_OPTANTE', 1000, 0), ('CPF', 99000, 0)]]
        docs = [{'sourceMonth': month, 'groups': groups} for month in ('2026-08', '2026-09')]
        rows = [{'key': 'revenue', 'annual': 1010.01, 'months': [1010.01]}, {'key': 'services', 'annual': 0, 'months': [0]}]
        snapshot = {'_id': SALE, 'annualRevenue': 1010.01, 'monthlyGroupsUnit': 'BRL', 'analysisPeriod': {'includedMonths': ['2026-08']},
            'source': {'operationAudit': {'grossSalesCents': 100100, 'serviceSalesCents': 0, 'salesReturnsCents': 500}},
            'monthlyDre': {'unit': 'BRL', 'months': [{'sourceMonth': '2026-08'}], 'regimes': [{'available': True, 'rows': rows}]},
            'monthlyInputs': [{'sourceMonth': '2026-08', 'values': {'serviceRevenue': 0},
                               'groups': {'salesOptantCents': -4, 'salesNonOptantCents': 10, 'salesCpfCents': 1004.01}}]}
        kpis = _statement_kpis(snapshot, docs)
        self.assertEqual((kpis['newTotalCents'], kpis['returnsCents'], kpis['adjustmentCents'], kpis['totalCents']), (100100, 500, 1401, 101001))
        self.assertEqual([g['totalCents'] for g in kpis['groups']], [-400,1000,100401])
        self.assertEqual([m['sourceMonth'] for m in kpis['monthly']], ['2026-08'])
        snapshot['monthlyInputs'][0]['groups']['salesCpfCents'] = 1004
        self.assertIsNone(_statement_kpis(snapshot, docs))

    def test_9005002_enters_service_revenue_for_new_and_saved_sales_only(self):
        for raw in ('9005002', '9005.002', '9.005.002', '9005', '9005.003'):
            rental = raw not in ('9005', '9005.003')
            for new_import in (False, True):
                with self.subTest(raw=raw, new_import=new_import):
                    _, snapshots = revenue_fixture()
                    captured = new_import and rental
                    snapshots[SALE][1][0].update(
                        natureCode='9005', rawNatureCode=raw, issExemptRental=captured,
                        natureOperation='SERVICO_VENDA' if captured else 'NAO_CLASSIFICADA',
                        operation='SERVICO' if captured else 'OUTRAS')
                    original = deepcopy(snapshots)
                    _, sale, closing = pure_closing(snapshots)
                    self.assertEqual(snapshots, original)
                    self.assertEqual(sale['totalCents'], 215000)
                    self.assertEqual(closing['grossSalesCents'], 100000)
                    self.assertEqual(closing['serviceSalesCents'], 120000 if rental else 20000)
                    self.assertEqual(closing['revenueAfterReturnsCents'], 180000 if rental else 80000)
                    if raw == '9005002':
                        sale['revenueReconciliation'] = closing
                        with fitz.open(stream=render_purchase_pdf(sale), filetype='pdf') as reader:
                            text = ' '.join(' '.join(page.get_text().split()) for page in reader)
                            self.assertIn('9005002 integra a receita de serviços e fica fora da base do ISS', text)
                            self.assertIn('R$ 1.800,00', reader[-1].get_text())

    def test_fixed_assets_leave_revenue_only_for_requested_natures(self):
        for raw in (None, '5551', '5.551', '5551.001', '5551.002', '5.551.001', '5.551.002', '5551001', '5551002'):
            with self.subTest(raw=raw):
                _, snapshots = revenue_fixture()
                first, last = snapshots[SALE][1][0], snapshots[SALE][1][-1]
                first.update(natureCode='5551')
                if raw is not None:
                    first.update(rawNatureCode=raw)
                last.update(natureCode='5551', rawNatureCode='5551.003')
                original = deepcopy(snapshots)
                _, sale, closing = pure_closing(snapshots)
                self.assertEqual(snapshots, original)
                self.assertEqual(sale['totalCents'], 215000)
                self.assertEqual(sale['components']['totalCents'], 235000)
                self.assertEqual([item for item in sale['natureTotals'] if item['natureCode'] == '5551'], [
                    {'natureCode': '5551', 'operation': 'OUTRAS', 'lines': 1, 'totalCents': 100000},
                    {'natureCode': '5551', 'operation': 'VENDA', 'lines': 1, 'totalCents': 100000}])
                self.assertEqual(closing['grossSalesCents'], 100000)
                self.assertEqual(closing['serviceSalesCents'], 20000)
                self.assertEqual(closing['salesReturnsCents'], 40000)
                self.assertEqual(closing['revenueAfterReturnsCents'], 80000)
                self.assertEqual([row['revenueAfterReturnsCents'] for row in closing['monthly']], [5000, 75000])

    def test_other_cfops_and_suffixes_keep_their_catalog_classification(self):
        for nature, raw in [('5551', '5551003'), ('5551', '5551.0010'), ('6551', '6551.001'), ('7551', '7551.002')]:
            with self.subTest(raw=raw):
                _, snapshots = revenue_fixture()
                snapshots[SALE][1][0].update(natureCode=nature, rawNatureCode=raw)
                self.assertEqual(pure_closing(snapshots)[2]['grossSalesCents'], 200000)

    def test_fixed_asset_rule_does_not_override_snapshot_validation(self):
        for mutation in ({'rawNatureCode': '6102.001'}, {'natureOperation': 'OUTRAS'}):
            with self.subTest(mutation=mutation):
                _, snapshots = revenue_fixture()
                snapshots[SALE][1][0].update(natureCode='5551', **mutation)
                with self.assertRaises(ReportError):
                    pure_closing(snapshots)

    def test_pdf_identifies_asset_sales_outside_revenue_and_keeps_file_balance(self):
        _, snapshots = revenue_fixture()
        snapshots[SALE][1][0].update(natureCode='5551', rawNatureCode='5551.001')
        _, sale, closing = pure_closing(snapshots)
        sale['revenueReconciliation'] = closing
        with fitz.open(stream=render_purchase_pdf(sale), filetype='pdf') as reader:
            text = ' '.join(' '.join(page.get_text().split()) for page in reader)
            self.assertIn('5551 Outras operações 1 R$ 1.000,00 Fora das bases da DRE', text)
            self.assertIn('ativo imobilizado', text)
            self.assertIn('Saldo do arquivo de vendas: R$ 2.150,00', text)
            self.assertIn('R$ 800,00', reader[-1].get_text())

    def test_gross_minus_returns_matches_months_without_changing_raw_report(self):
        _, snapshots = revenue_fixture()
        original = deepcopy(snapshots)
        purchase, sale, closing = pure_closing(snapshots)
        self.assertEqual(sale['totalCents'], 215000)
        self.assertEqual(sale['components']['totalCents'], 235000)
        self.assertEqual(purchase['totalCents'], 85000)
        self.assertEqual(closing['grossSalesCents'], 200000)
        self.assertEqual(closing['serviceSalesCents'], 20000)
        self.assertEqual(closing['grossRevenueCents'], 220000)
        self.assertEqual(closing['salesReturnsCents'], 40000)
        self.assertEqual(closing['revenueAfterReturnsCents'], 180000)
        self.assertEqual([row['revenueAfterReturnsCents'] for row in closing['monthly']], [105000, 75000])
        self.assertEqual(snapshots, original)

    def test_missing_nature_or_competence_is_unavailable_not_zero(self):
        for field in ('natureCode', 'serviceDate'):
            with self.subTest(field=field):
                _, snapshots = revenue_fixture()
                job, lines, _ = snapshots[PURCHASE]
                job.pop('operationVersion')
                job.pop('reportPeriod')
                lines[0].pop(field)
                closing = pure_closing(snapshots)[2]
                self.assertFalse(closing['available'])
                self.assertNotIn('salesReturnsCents', closing)
                self.assertNotIn('revenueAfterReturnsCents', closing)

    def test_period_difference_and_snapshot_date_tampering_are_not_silently_combined(self):
        _, snapshots = revenue_fixture()
        job, lines, _ = snapshots[PURCHASE]
        job.pop('reportPeriod')
        for line in lines:
            line['serviceDate'] = line['serviceDate'].replace('2026-08', '2026-07')
        closing = pure_closing(snapshots)[2]
        self.assertEqual(closing['status'], 'UNAVAILABLE')
        _, snapshots = revenue_fixture()
        snapshots[PURCHASE][1][0]['serviceDate'] = '2026-07-25'
        with self.assertRaises(ReportError):
            pure_closing(snapshots)

    def test_integral_bson_doubles_have_exact_cents_in_closing(self):
        _, snapshots = revenue_fixture()
        for _, lines, _ in snapshots.values():
            for line in lines:
                for key in (*COMPONENT_FIELDS, 'totalCents'):
                    line[key] = float(line[key])
        closing = pure_closing(snapshots)[2]
        self.assertEqual(closing['revenueAfterReturnsCents'], 180000)
        self.assertIs(type(closing['revenueAfterReturnsCents']), int)

    def test_individual_pdf_ends_with_closing_and_does_not_double_deduct_sales_returns(self):
        _, snapshots = revenue_fixture()
        _, sale, closing = pure_closing(snapshots)
        sale['revenueReconciliation'] = closing
        reader = fitz.open(stream=render_purchase_pdf(sale), filetype='pdf')
        last_page = reader[-1].get_text()
        self.assertIn('RECEITA APÓS DEVOLUÇÕES', last_page)
        self.assertIn('R$ 1.800,00', last_page)
        self.assertIn('-R$ 400,00', last_page)
        full = '\n'.join(page.get_text() for page in reader)
        self.assertIn('Saldo do arquivo de vendas: R$ 2.150,00', full)
        self.assertLess(full.index('Memória dos valores importados'), full.index('Fechamento da receita'))

    def test_partial_aggregate_counts_each_company_once_without_inventing_missing_zero(self):
        _, snapshots = revenue_fixture()
        closing = pure_closing(snapshots)[2]
        unavailable = revenue_from_pair(None, None, {})
        partial = revenue_totals([closing, unavailable])
        self.assertEqual(partial['grossRevenueCents'], 220000)
        self.assertEqual(partial['revenueAfterReturnsCents'], 180000)
        self.assertEqual(partial['availableCompanies'], 1)
        self.assertEqual(partial['unavailableCompanies'], 1)
        self.assertFalse(partial['complete'])
        self.assertNotIn('revenueAfterReturnsCents', revenue_totals([unavailable]))


@unittest.skipUnless(os.getenv('REPORT_TEST_MONGO') == '1', 'MongoDB descartável não solicitado')
class RevenueMongoTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from pymongo import MongoClient
        cls.conn = MongoClient(os.environ['MONGODB_URI'], serverSelectionTimeoutMS=8000, tz_aware=True)
        cls.db = cls.conn['maximum_revenue_report_test_' + uuid.uuid4().hex]

    @classmethod
    def tearDownClass(cls):
        cls.conn.drop_database(cls.db.name)
        cls.conn.close()

    def setUp(self):
        for name in ('generations', 'lookupJobs', 'purchaseLines', 'simulations', 'analyses', 'clients'):
            self.db[name].delete_many({})
        generation, snapshots = revenue_fixture()
        self.db.generations.insert_one(generation)
        for job, lines, _ in snapshots.values():
            self.db.lookupJobs.insert_one(job)
            self.db.purchaseLines.insert_many(lines)

    def metadata(self):
        return purchase_metadata(self.db, self.db.lookupJobs.find_one({'_id': SALE}), WORKSPACE)

    def test_published_services_on_pdf_require_same_active_report_and_months(self):
        _, snapshots = revenue_fixture([('8000', 5000, '2026-08-08'), ('8000', 3000, '2026-09-01')])
        job, lines, _ = snapshots[SALE]
        self.db.lookupJobs.replace_one({'_id': SALE}, job)
        self.db.purchaseLines.delete_many({'jobId': SALE})
        self.db.purchaseLines.insert_many(lines)
        sid, aid = str(uuid.uuid4()), str(uuid.uuid4())
        months = ['2026-08', '2026-09']
        rows = [{'key': key, 'annual': 1000.01, 'months': [321.12, 678.89]} for key in ('services', 'revenue')]
        self.db.analyses.insert_one({'_id': aid, 'clientId': CLIENT, 'workspaceId': WORKSPACE,
                                    'currentSimulation': {'id': sid, 'analysisRevision': 3}})
        self.db.simulations.insert_one({'_id': sid, 'workspaceId': WORKSPACE, 'clientId': CLIENT,
            'analysisId': aid, 'analysisRevision': 3, 'analysisPublication': 'PUBLISHED', 'annualRevenue': 1000.01,
            'generationId': GENERATION, 'analysisPeriod': {'includedMonths': months},
            'source': {'purchases': {'jobId': PURCHASE}, 'sales': {'jobId': SALE},
                       'operationAudit': {'grossSalesCents': 0, 'serviceSalesCents': 0, 'salesReturnsCents': 40000}},
            'monthlyDre': {'unit': 'BRL', 'months': [{'sourceMonth': month} for month in months],
                           'regimes': [{'available': True, 'rows': rows}, {'available': True, 'rows': rows}]}})
        sale = self.metadata()
        closing = sale['revenueReconciliation']
        self.assertEqual(closing['publishedServiceRevenue'], {'simulationId': sid, 'totalCents': 100001,
            'onlyNature8000': True, 'monthly': [{'sourceMonth': months[0], 'totalCents': 32112},
                                              {'sourceMonth': months[1], 'totalCents': 67889}]})
        self.assertEqual(closing['customers']['totalCents'], -32000)
        for pdf in (render_purchase_pdf(sale), render_generation_pdf(generation_metadata(self.db, GENERATION, WORKSPACE))):
            with fitz.open(stream=pdf, filetype='pdf') as doc:
                content = ' '.join(' '.join(page.get_text().split()) for page in doc)
                self.assertIn('Receita de serviços da DRE publicada: R$ 1.000,01', content)
                self.assertIn('R$ 321,12', content)
        self.db.clients.insert_one({'_id': str(uuid.uuid4()), 'workspaceId': WORKSPACE, 'serviceRecipientDeclaration': {'group': 'CPF'}})
        self.assertEqual(self.metadata()['revenueReconciliation']['revenueKpis'], closing['revenueKpis'])
        self.db.clients.insert_one({'_id': CLIENT, 'workspaceId': WORKSPACE, 'serviceRecipientDeclaration': {'group': 'CPF'}})
        classified = self.metadata()
        current = classified['revenueReconciliation']
        self.assertEqual(current['customers'], closing['customers'])
        self.assertEqual(current['publishedServiceRevenue'], {**closing['publishedServiceRevenue'], 'recipientGroup': 'CPF'})
        self.assertEqual([(g['key'], g['totalCents'], g['percent']) for g in current['revenueKpis']['groups']],
                         [('OPTANTE', 0, 0), ('NAO_OPTANTE', 0, 0), ('CPF', 100001, 100)])
        self.assertEqual([next(g['totalCents'] for g in m['groups'] if g['key'] == 'CPF')
                          for m in current['revenueKpis']['monthly']], [32112, 67889])
        for pdf in (render_purchase_pdf(classified), render_generation_pdf(generation_metadata(self.db, GENERATION, WORKSPACE))):
            with fitz.open(stream=pdf, filetype='pdf') as doc:
                content = ' '.join(' '.join(page.get_text().split()) for page in doc)
                self.assertIn('Pessoas físicas (CPF) · 100,00%', content)
                self.assertNotIn('Tomadores sem identificação', content)
        self.db.simulations.update_one({'_id': sid}, {'$set': {'monthlyDre.regimes.1.rows.0.months': [321.11, 678.90]}})
        self.assertNotIn('publishedServiceRevenue', self.metadata()['revenueReconciliation'])

    def test_customer_summary_uses_full_new_total_minus_returns_independently_of_dre(self):
        published = {'_id': str(uuid.uuid4()), 'workspaceId': WORKSPACE, 'clientId': CLIENT, 'generationId': GENERATION,
                     'analysisPublication': 'PUBLISHED', 'annualRevenue': 2000,
                     'source': {'sales': {'jobId': SALE}, 'purchases': {'jobId': PURCHASE},
                                'operationAudit': {'grossSalesCents': 200000, 'serviceSalesCents': 20000, 'salesReturnsCents': 40000}},
                     'analysisPeriod': {'includedMonths': ['2026-08', '2026-09']}}
        self.db.simulations.insert_one(published)
        sale = self.metadata()
        customer = sale['revenueReconciliation']['customers']
        self.assertEqual((customer['newTotalCents'], customer['returnsCents'], customer['totalCents']), (235000, 40000, 195000))
        self.assertEqual([row['totalCents'] for row in customer['monthly']], [120000, 75000])
        self.assertEqual([(row['key'], row['totalCents'], row['percent']) for row in customer['groups']],
                         [('OPTANTE', 0, 0), ('NAO_OPTANTE', 0, 0), ('CPF', 195000, 100)])
        self.assertEqual(sum(row['totalCents'] for row in customer['groups']), customer['totalCents'])
        with fitz.open(stream=render_purchase_pdf(sale), filetype='pdf') as pdf:
            first = ' '.join(pdf[0].get_text().split())
            self.assertIn('Para quem sua empresa vende?', first)
            self.assertIn('R$ 1.950,00', first)
        self.db.simulations.update_one({'_id': published['_id']}, {'$set': {'analysisPeriod.includedMonths': ['2026-09']}})
        self.assertEqual(self.metadata()['revenueReconciliation']['customers'], customer)

    def test_reconciliation_projection_preserves_full_fixed_asset_nature(self):
        for index, raw in ((0, '5.551.002'), (4, '5551.003')):
            self.db.purchaseLines.update_one({'jobId': SALE, 'index': index},
                                             {'$set': {'natureCode': '5551', 'rawNatureCode': raw}})
        self.assertEqual(self.metadata()['revenueReconciliation']['revenueAfterReturnsCents'], 80000)
        generation = generation_metadata(self.db, GENERATION, WORKSPACE)
        self.assertEqual(generation['revenueTotals']['revenueAfterReturnsCents'], 80000)
        self.assertEqual(generation['totalsByType']['SALES']['totalCents'], 215000)

    def test_projection_single_and_generation_pdf_preserve_jobs_and_lines(self):
        before_jobs = list(self.db.lookupJobs.find({}).sort('_id', 1))
        before_lines = list(self.db.purchaseLines.find({}).sort('_id', 1))
        single = self.metadata()
        self.assertEqual(single['revenueReconciliation']['revenueAfterReturnsCents'], 180000)
        generation = generation_metadata(self.db, GENERATION, WORKSPACE)
        self.assertEqual(generation['revenueTotals']['revenueAfterReturnsCents'], 180000)
        self.assertEqual(generation['totalsByType']['SALES']['totalCents'], 215000)
        document = fitz.open(stream=render_generation_pdf(generation), filetype='pdf')
        last = document[-1].get_text()
        self.assertIn('Fechamento da receita da geração', last)
        self.assertIn('R$ 1.800,00', last)
        self.assertIn('-R$ 400,00', last)
        self.assertEqual(list(self.db.lookupJobs.find({}).sort('_id', 1)), before_jobs)
        self.assertEqual(list(self.db.purchaseLines.find({}).sort('_id', 1)), before_lines)

    def test_pending_counterpart_or_unselected_type_has_no_money(self):
        self.db.lookupJobs.update_one({'_id': PURCHASE}, {'$set': {'status': 'PROCESSING'}})
        pending = self.metadata()['revenueReconciliation']
        self.assertEqual(pending['status'], 'PENDING')
        self.assertNotIn('salesReturnsCents', pending)
        self.db.generations.update_one({'_id': GENERATION}, {'$set': {'requiredReports': ['SALES'],
            'companies.0.purchaseJobId': None, 'companies.0.purchaseJobIds': []}})
        self.assertEqual(self.metadata()['revenueReconciliation']['status'], 'UNAVAILABLE')

    def test_foreign_company_workspace_mode_and_duplicate_owner_block(self):
        for mutation in ({'clientId': str(uuid.uuid4())}, {'workspaceId': 'foreign'}, {'mode': 'SALES_V1'}):
            with self.subTest(mutation=mutation):
                self.db.lookupJobs.update_one({'_id': PURCHASE}, {'$set': mutation})
                with self.assertRaises(ReportError):
                    self.metadata()
                self.db.lookupJobs.update_one({'_id': PURCHASE}, {'$set': {'clientId': CLIENT, 'workspaceId': WORKSPACE, 'mode': 'PURCHASES_V1'}})
        self.db.generations.update_one({'_id': GENERATION}, {'$push': {'companies.0.salesJobIds': PURCHASE}})
        with self.assertRaises(ReportError):
            self.metadata()

    def test_historical_slot_and_recheck_do_not_borrow_current_purchases(self):
        self.db.generations.update_one({'_id': GENERATION}, {'$set': {'companies.0.salesJobId': str(uuid.uuid4())}})
        old = self.metadata()['revenueReconciliation']
        self.assertEqual(old['status'], 'UNAVAILABLE')
        self.assertNotIn('salesReturnsCents', old)
        job = self.db.lookupJobs.find_one({'_id': SALE})
        job.pop('generationId')
        job['repeatedFrom'] = str(uuid.uuid4())
        self.db.lookupJobs.replace_one({'_id': SALE}, job)
        repeated = self.metadata()['revenueReconciliation']
        self.assertEqual(repeated['status'], 'UNAVAILABLE')
        self.assertNotIn('salesReturnsCents', repeated)
