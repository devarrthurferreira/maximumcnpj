"""Synthetic opening-date cases for CGSN 140 art. 22 and its 2027 wording."""
import unittest

from reporting.simples import parse_statement_text, _validate_ocr_confidence


def amount(cents):
    return f'{cents // 100:,}'.replace(',', '.') + f',{cents % 100:02d}'


def statement(opened, pa, revenues, *, current=(1000000, 0), empty=False):
    lines = ['Extrato do Simples Nacional',
             'CNPJ Básico: 12.345.678 Nome Empresarial: EMPRESA SINTETICA',
             *([f'Data de Abertura: {opened}'] if opened else []),
             f'Período de Apuração (PA): {pa}', '2.1 Discriminativo de Receitas',
             'Total de Receitas Brutas (R$) Mercado Interno Mercado Externo Total']
    if current is not None:
        lines += ['Receita Bruta do PA (RPA) - Competência ' +
                  ' '.join(amount(value) for value in (*current, sum(current)))]
    lines += ['RBT12 999.999.999,99 0,00 999.999.999,99',
              '2.2) Receitas Brutas Anteriores (R$)']
    if empty:
        lines += ['Nenhuma']
    else:
        for index, market in enumerate(('Interno', 'Externo')):
            lines += [f'2.2.{index + 1}) Mercado {market}']
            lines += [f'{period} {amount(values[index])}' for period, values in revenues.items()]
    return '\n'.join([*lines, '2.3) Folha de Salários Anteriores (R$)', 'Nenhuma'])


class SimplesStartupTests(unittest.TestCase):
    def test_first_month_2026_uses_only_verified_own_pa_competence_revenue(self):
        result = parse_statement_text(statement('15/09/2026', '09/2026', {}, empty=True))
        self.assertEqual(result['activityStartDate'], '2026-09-15')
        self.assertEqual(result['rbt12Cents'], 12000000)
        self.assertEqual(result['priorRevenues'], [])
        self.assertEqual(result['rbt12Window'], [{**result['currentRevenue'], 'usedInRbt12': True}])
        self.assertEqual(result['rbt12Basis'], {
            'section': '2.1', 'startMonth': '2026-09', 'endMonth': '2026-09', 'months': 1,
            'internalCents': 1000000, 'externalCents': 0, 'rawTotalCents': 1000000,
            'totalCents': 12000000, 'annualizationFactor': 12, 'method': 'STARTUP_FIRST_MONTH',
            'referenceLagMonths': 1, 'activityStartDate': '2026-09-15'})

    def test_first_month_never_substitutes_header_rbt12_for_missing_or_invalid_rpa(self):
        text = statement('15/09/2026', '09/2026', {}, current=None, empty=True)
        with self.assertRaisesRegex(ValueError, 'primeiro mês'):
            parse_statement_text(text)
        text = statement('15/09/2026', '09/2026', {}, empty=True)
        for invalid in ('10.000,00 0,00 9.000,00', '10.000,00 0,00', '-10.000,00 0,00 10.000,00',
                        '10.000,00 0,00 10.000,00 1,00'):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, 'próprio PA'):
                parse_statement_text(text.replace('10.000,00 0,00 10.000,00', invalid))

    def test_official_zero_month_example_uses_calendar_divisor(self):
        revenues = {'02/2026': (1000000, 0), '03/2026': (0, 0), '04/2026': (59000000, 0)}
        result = parse_statement_text(statement('20/02/2026', '05/2026', revenues))
        self.assertEqual(result['rbt12Cents'], 240000000)
        self.assertEqual(result['rbt12Basis']['months'], 3)
        self.assertEqual(result['rbt12Basis']['annualizationFactor'], 4)
        self.assertEqual(result['rbt12Basis']['method'], 'STARTUP_AVERAGE')
        self.assertEqual(result['rbt12Window'][1]['totalCents'], 0)
        del revenues['03/2026']
        with self.assertRaisesRegex(ValueError, '03/2026'):
            parse_statement_text(statement('20/02/2026', '05/2026', revenues))

    def test_first_fractional_month_and_external_revenue_count(self):
        result = parse_statement_text(statement('31/01/2026', '02/2026', {'01/2026': (50000, 25000)}))
        self.assertEqual(result['rbt12Cents'], 900000)
        self.assertEqual(result['rbt12Basis']['months'], 1)
        self.assertEqual(result['rbt12Basis']['externalCents'], 25000)

    def test_unused_current_pa_cells_do_not_block_a_valid_historical_reference(self):
        text = statement('01/09/2026', '10/2026', {'09/2026': (1000000, 0)})
        text = text.replace('10.000,00 0,00 10.000,00', 'ilegível')
        result = parse_statement_text(text)
        self.assertEqual(result['rbt12Cents'], 12000000)
        self.assertNotIn('currentRevenue', result)

    def test_opening_is_not_inferred_and_conflicting_dates_are_rejected(self):
        for opened in (None, 'ilegível', '31/02/2026', '01/11/2026'):
            with self.subTest(opened=opened), self.assertRaises(ValueError):
                parse_statement_text(statement(opened, '10/2026', {'09/2026': (1000000, 0)}))
        text = statement('01/09/2026', '10/2026', {'09/2026': (1000000, 0)})
        with self.assertRaisesRegex(ValueError, 'conflitantes'):
            parse_statement_text(text + '\nData de Abertura: 01/08/2026')
        self.assertEqual(parse_statement_text(text + '\nData de Abertura: 01/09/2026')['activityStartDate'], '2026-09-01')

    def test_preopening_zero_is_preserved_but_not_counted_and_positive_is_rejected(self):
        revenues = {'08/2026': (0, 0), '09/2026': (1000000, 0)}
        result = parse_statement_text(statement('01/09/2026', '10/2026', revenues))
        self.assertEqual(len(result['priorRevenues']), 2)
        self.assertFalse(result['priorRevenues'][0]['usedInRbt12'])
        self.assertEqual(result['rbt12Cents'], 12000000)
        revenues['08/2026'] = (1, 0)
        with self.assertRaisesRegex(ValueError, 'anterior à data de abertura'):
            parse_statement_text(statement('01/09/2026', '10/2026', revenues))

    def test_first_two_months_2027_apply_first_band_without_fabricated_history(self):
        for opened, pa, revenues in [('01/03/2027', '03/2027', {}),
                                     ('01/03/2027', '04/2027', {'03/2027': (800000, 0)}),
                                     ('01/12/2026', '01/2027', {'12/2026': (800000, 0)})]:
            with self.subTest(pa=pa):
                result = parse_statement_text(statement(opened, pa, revenues))
                basis = result['rbt12Basis']
                self.assertEqual(basis['method'], 'STARTUP_FIRST_BAND')
                self.assertEqual((basis['months'], basis['annualizationFactor'], basis['totalCents']), (0, 0, 0))
                self.assertIsNone(basis['startMonth'])
                self.assertIsNone(basis['endMonth'])
                self.assertEqual(result['rbt12Window'], [])

    def test_2027_third_month_and_transition_use_new_reference_lag(self):
        result = parse_statement_text(statement('01/03/2027', '05/2027',
                                                {'03/2027': (800000, 0), '04/2027': (700000, 0)}))
        self.assertEqual(result['rbt12Cents'], 9600000)
        self.assertEqual(result['rbt12Basis']['endMonth'], '2027-03')
        self.assertEqual(result['rbt12Basis']['referenceLagMonths'], 2)
        transition = parse_statement_text(statement('01/11/2026', '01/2027',
                                                    {'11/2026': (800000, 0), '12/2026': (700000, 0)}))
        self.assertEqual(transition['rbt12Cents'], 9600000)
        self.assertEqual(transition['rbt12Basis']['months'], 1)

    def test_2027_thirteenth_month_still_proportional_fourteenth_is_rolling(self):
        revenues = {f'{month:02d}/2026': (100001, 0) for month in range(1, 13)}
        january = parse_statement_text(statement('01/01/2026', '01/2027', revenues))
        self.assertEqual(january['rbt12Basis']['months'], 11)
        self.assertEqual(january['rbt12Basis']['method'], 'STARTUP_AVERAGE')
        self.assertEqual(january['rbt12Cents'], 1200012)
        february = parse_statement_text(statement('01/01/2026', '02/2027', revenues))
        self.assertEqual(february['rbt12Basis']['months'], 12)
        self.assertEqual(february['rbt12Basis']['method'], 'ROLLING_12')
        self.assertEqual(february['rbt12Basis']['endMonth'], '2026-12')

    def test_average_rounds_cents_once_and_reconciles_raw_sum(self):
        revenues = {f'{month:02d}/2026': (0, 0) for month in range(1, 8)}
        revenues['01/2026'] = (1, 0)
        result = parse_statement_text(statement('01/01/2026', '08/2026', revenues))
        self.assertEqual(result['rbt12Cents'], 2)
        self.assertEqual(result['rbt12Basis']['rawTotalCents'], 1)

    def test_ocr_low_confidence_opening_date_or_first_pa_revenue_blocks_confirmation(self):
        text = statement('01/09/2026', '09/2026', {}, empty=True)
        for target in ('Data de Abertura:', 'Receita Bruta do PA'):
            rows = [{'text': line, 'items': [{'text': line, 'confidence': .5 if target in line else 1}]} for line in text.splitlines()]
            with self.subTest(target=target), self.assertRaisesRegex(ValueError, 'baixa confiança'):
                _validate_ocr_confidence([{'page': 1, 'rows': rows}])


if __name__ == '__main__':
    unittest.main()
