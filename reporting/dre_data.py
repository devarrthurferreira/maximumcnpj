"""Read and reconcile immutable DRE snapshots; never run a fiscal calculation.

Access rules mirror ``getSimulation`` and ``simulationAnalysisDeletionStarted``
in the Node service. A deleted analysis cannot be exported through this second
entry point, including versions linked by automatic reprocessing.
"""
from __future__ import annotations

import hashlib
import json
import math
import re

from .core import require, utcnow
from .dre_model import (captured_credit, posted_total, reconcile_irpj, reconciled_credit, uses_applied_purchase_credits,
                        uses_generated_purchase_credits, uses_jan_sep_income_tax, uses_quarterly_income_tax,
                        uses_shared_purchase_credits)

UUID = re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}')
MONTH = re.compile(r'\d{4}-(0[1-9]|1[0-2])')
REGIMES = {'pure', 'hybrid', 'presumed', 'actual'}
BASE_ROWS = (
    'services', 'sales', 'revenue', 'das', 'cbsDebit', 'ibsDebit', 'icmsNet', 'iss',
    'netRevenue', 'cmvSimple', 'cmvRegular', 'cmv', 'cbsUsed', 'ibsUsed', 'grossProfit',
    'salaries', 'benefits', 'payroll', 'personnel', 'administrative', 'rent', 'cards',
    'preTax', 'irpj', 'csll', 'netProfit',
)
OPTIONAL_ROWS = ('difal', 'icmsAnticipation')
CONSUMPTION_CREDITS = ('cbs', 'ibs', 'hybridCbs', 'hybridIbs')


def _receipt_id(kind, workspace, identifier):
    encoded = json.dumps([workspace, identifier], ensure_ascii=False, separators=(',', ':')).encode()
    return kind + '-delete:' + hashlib.sha256(encoded).hexdigest()


def _receipt(db, kind, identifier, workspace, **extra):
    return db.audit.find_one({'_id': _receipt_id(kind, workspace, identifier),
                             'workspaceId': workspace, 'action': kind + '.delete',
                             'target': identifier, **extra})


def _analysis_deleted(db, identifier, workspace):
    return bool(_receipt(db, 'analysis', identifier, workspace) or db.analyses.find_one({
        '_id': identifier, 'workspaceId': workspace, 'deletionStartedAt': {'$exists': True}}, {'_id': 1}))


def _analysis_lineage_deleted(db, snapshot, workspace):
    current, visited = snapshot, set()
    while current and current['_id'] not in visited:
        visited.add(current['_id'])
        if current.get('analysisId') and _analysis_deleted(db, current['analysisId'], workspace):
            return True
        if db.audit.find_one({'workspaceId': workspace, 'action': 'analysis.delete',
                              'clientId': snapshot['clientId'], 'legacySimulationIds': current['_id']}, {'_id': 1}):
            return True
        if db.analyses.find_one({'workspaceId': workspace, 'clientId': snapshot['clientId'],
                                'deletionStartedAt': {'$exists': True}, '$or': [
                                    {'currentSimulation.id': current['_id']},
                                    {'legacyReference.simulationId': current['_id']}]}, {'_id': 1}):
            return True
        parent_id = current.get('parentSimulationId')
        if not parent_id or (current.get('reprocessing') or {}).get('originalId') != parent_id:
            break
        removed = _receipt(db, 'simulation', parent_id, workspace, analysisId={'$exists': True})
        if removed:
            analysis = _receipt(db, 'analysis', removed['analysisId'], workspace)
            if analysis and analysis.get('clientId') == snapshot['clientId']:
                return True
        current = db.simulations.find_one({'_id': parent_id, 'workspaceId': workspace,
                                          'clientId': snapshot['clientId'], 'generationId': current.get('generationId')},
                                         {'_id': 1, 'clientId': 1, 'generationId': 1, 'analysisId': 1,
                                          'parentSimulationId': 1, 'reprocessing.originalId': 1})
    return False


def _valid(condition, message='Os valores da versão salva não conciliam. Confira a análise antes de emitir o PDF.'):
    require(condition, 409, 'DRE_SNAPSHOT_INVALID', message)


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _close(left, right):
    # Values are stored as IEEE-754 BRL, not rounded display strings. Permit only
    # binary arithmetic noise, without accepting cent-level edits to a subtotal.
    return _finite(left) and _finite(right) and abs(left - right) <= max(.000001, 8 * math.ulp(max(abs(left), abs(right))))


def _regimes(result):
    _valid(isinstance(result, dict) and isinstance(result.get('regimes'), list))
    regimes = result['regimes']
    _valid(1 <= len(regimes) <= 4 and all(isinstance(row, dict) for row in regimes))
    ids = [row.get('id') for row in regimes]
    _valid(all(isinstance(value, str) and value in REGIMES for value in ids) and len(set(ids)) == len(ids))
    selection = result.get('regimeSelection')
    if selection is not None:
        _valid(isinstance(selection, dict) and selection.get('selected') == ids)
    # Returns can legitimately exceed the period's sales. Preserve the signed
    # saved revenue; the reconciliation equations below still reject corruption.
    _valid(_finite(result.get('annualRevenue')))
    credits = result.get('credits', {})
    _valid(isinstance(credits, dict))
    applied = uses_applied_purchase_credits(result)
    shared = uses_shared_purchase_credits(result)
    for tax, credit in credits.items():
        with_balance = not applied or tax not in CONSUMPTION_CREDITS
        signed = shared and tax in CONSUMPTION_CREDITS
        _valid(isinstance(tax, str) and reconciled_credit(credit, with_balance=with_balance, matches=_close, shared=signed)
               and all(_finite(v) and (v >= 0 or signed and key == 'due') for key, v in credit.items()))
        if not with_balance and not signed and result.get('method') != 'REPORT_MONTHS_V1':
            _valid(_close(credit['used'], min(credit['debit'], credit['potential'])))
    if shared:
        for tax in ('cbs', 'ibs'):
            hybrid = 'hybrid' + tax.capitalize()
            _valid(tax in credits and ('hybrid' not in ids or hybrid in credits))
            if hybrid in credits:
                _valid(credits[hybrid]['used'] == credits[tax]['used'])
    generated = uses_generated_purchase_credits(result)
    cost_rows = ('cbsGenerated', 'ibsGenerated') if generated else ('cbsUsed', 'ibsUsed')
    for regime in regimes:
        _valid(type(regime.get('available')) is bool and isinstance(regime.get('name'), str) and regime['name'].strip())
        dre = regime.get('dre')
        _valid(isinstance(dre, dict) and all(key in dre for key in (*BASE_ROWS, *cost_rows)))
        _valid(all(isinstance(key, str) and _finite(value) for key, value in dre.items()))
        if applied:
            _valid(not {'cbsGenerated', 'ibsGenerated', 'cbsBalance', 'ibsBalance'}.intersection(dre))
        for key in ('annualProfit', 'totalTaxes'):
            _valid(_finite(regime.get(key)))
        for key in ('margin', 'taxBurden'):
            _valid(regime.get(key) is None or _finite(regime[key]))
        # Unavailable scenarios retain historical placeholder amounts, which the
        # renderer must mark unavailable. They are not confirmed payable values.
        if not regime['available']:
            continue
        equations = (
            (dre['services'] + dre['sales'], dre['revenue']),
            (dre['revenue'], result['annualRevenue']),
            (dre['revenue'] + sum(dre.get(key, 0) for key in ('das', 'cbsDebit', 'ibsDebit', 'icmsNet', 'iss', *OPTIONAL_ROWS)), dre['netRevenue']),
            (dre['cmvSimple'] + dre['cmvRegular'], dre['cmv']),
            (dre['netRevenue'] + dre['cmv'] + sum(dre[key] for key in cost_rows), dre['grossProfit']),
            (dre['salaries'] + dre['benefits'] + dre['payroll'], dre['personnel']),
            (dre['grossProfit'] + dre['personnel'] + dre['administrative'] + dre['rent'] + dre['cards'] + dre.get('financialResult', 0), dre['preTax']),
            (dre['preTax'] + dre['irpj'] + dre['csll'], dre['netProfit']),
            (dre['netProfit'], regime['annualProfit']),
            (-sum(dre.get(key, 0) for key in ('das', 'cbsDebit', 'ibsDebit', 'icmsNet', 'iss', *OPTIONAL_ROWS,
                                            'payroll', 'irpj', 'csll', 'cbsUsed', 'ibsUsed')), regime['totalTaxes']),
        )
        _valid(all(_close(left, right) for left, right in equations))
        if 'financialResult' in dre:
            _valid(_finite(dre.get('financialIncome')) and dre['financialIncome'] >= 0 and
                   _finite(dre.get('financialExpenses')) and dre['financialExpenses'] <= 0 and
                   _close(dre['financialIncome'] + dre['financialExpenses'], dre['financialResult']))
        if 'ebitda' in dre:
            _valid(_close(dre['ebitda'] + dre.get('financialResult', 0), dre['preTax']))
        for tax in ('cbs', 'ibs'):
            credit = captured_credit(credits, regime['id'], tax)
            if generated or applied:
                potential = 0 if regime['id'] == 'pure' else (credits.get(tax) or {}).get('potential')
                if generated:
                    _valid(_close(dre[tax + 'Generated'], potential))
                if regime['id'] != 'pure':
                    if regime['id'] == 'hybrid':
                        _valid('hybrid' + tax.capitalize() in credits)
                    _valid(credit is not None and _close(credit['potential'], potential))
                elif applied:
                    _valid(dre[tax + 'Used'] == 0 and dre[tax + 'Debit'] == 0)
            if credit is not None:
                _valid(_close(dre[tax + 'Used'], 0 if regime['id'] == 'pure' else credit['used']) and
                       _close(dre[tax + 'Debit'], 0 if regime['id'] == 'pure' else -credit['debit']))
        for key, numerator in (('margin', dre['netProfit']), ('taxBurden', regime['totalTaxes'])):
            value = regime.get(key)
            _valid(value is None if dre['revenue'] <= 0 else
                   _finite(value) and math.isclose(value, numerator / dre['revenue'], rel_tol=1e-12, abs_tol=1e-12))
    memory = result.get('memory', [])
    _valid(isinstance(memory, list) and all(isinstance(row, dict) for row in memory))
    _valid(all(type(row.get('value')) not in (int, float) or _finite(row['value']) for row in memory))
    if shared and any(row['available'] and row['id'] != 'pure' for row in regimes):
        # Reconcile saved group postings, independently of the debit of any regime.
        for tax in ('cbs', 'ibs'):
            amounts = []
            for group in ('simple', 'simpleRegular', 'regular'):
                items = [row for row in memory if row.get('id') == f'group.{group}.{tax}']
                _valid(len(items) == 1 and items[0].get('unit') == 'currency' and items[0].get('availability') != 'UNAVAILABLE')
                value = items[0].get('value')
                _valid(_finite(value) and value >= 0)
                amounts.append(value)
            _valid(posted_total(amounts) == credits[tax]['used'])
    warnings = result.get('warnings', [])
    _valid(isinstance(warnings, list) and all(isinstance(row, (str, dict)) for row in warnings))
    return {row['id']: row for row in regimes}


def _period(period, months):
    _valid(isinstance(period, dict) and period.get('version') == 'JAN_SEP_V1')
    year = period.get('sourceYear')
    _valid(type(year) is int and 2000 <= year <= 2099)
    expected = [f'{year}-{number:02d}' for number in range(1, 10)]
    _valid(period.get('expectedMonths') == expected and period.get('includedMonths') == months and
           1 <= len(months) <= 9 and months == sorted(set(months)) and all(month in expected for month in months))
    _valid(period.get('months') == len(months) and period.get('startMonth') == months[0] and
           period.get('endMonth') == months[-1] and period.get('complete') is True and
           period.get('missingMonths') == [month for month in expected if month not in months])
    excluded = period.get('excludedMonths')
    _valid(isinstance(excluded, list) and all(isinstance(month, str) and MONTH.fullmatch(month) and month not in expected for month in excluded)
           and len(excluded) == len(set(excluded)))
    if 'availableMonths' in period:
        available = period['availableMonths']
        _valid(isinstance(available, list) and all(isinstance(month, str) and month in expected for month in available)
               and available == sorted(set(available)) and all(month in available for month in months))


def _calendar(snapshot, regimes, monthly):
    calendar = snapshot.get('monthlyDre')
    if calendar is None:
        return
    _valid(isinstance(calendar, dict) and calendar.get('version') in ('DRE_CALENDAR_V1', 'DRE_CALENDAR_V2', 'DRE_CALENDAR_V3', 'DRE_CALENDAR_V4'))
    _valid(calendar.get('year') == snapshot.get('year', snapshot.get('draft', {}).get('year')) and calendar.get('unit') == 'BRL')
    months, rows = calendar.get('months'), calendar.get('regimes')
    _valid(isinstance(months, list) and 1 <= len(months) <= 12 and all(isinstance(row, dict) for row in months))
    _valid(isinstance(rows, list) and all(isinstance(row, dict) for row in rows) and [row.get('id') for row in rows] == list(regimes))
    if calendar['version'] == 'DRE_CALENDAR_V4':
        _period(calendar.get('analysisPeriod'), list(monthly))
        _valid([row.get('sourceMonth') for row in months] == list(monthly))
    else:
        _valid(len(months) == 12 and [row.get('number') for row in months] == list(range(1, 13)))
    for month in months:
        _valid(type(month.get('number')) is int and 1 <= month['number'] <= 12)
        if monthly:
            actual = next((key for key in monthly if int(key[-2:]) == month['number']), None)
            _valid(month.get('sourceMonth') == actual)
    expected_keys = set(BASE_ROWS) | {key for key in (*OPTIONAL_ROWS, 'ebitda', 'financialResult') if any(key in row['dre'] for row in regimes.values())}
    result = snapshot['result']
    if uses_generated_purchase_credits(result):
        expected_keys.update(('cbsGenerated', 'ibsGenerated'))
    quarterly_projection = not monthly and uses_quarterly_income_tax(result)
    for item in rows:
        regime = regimes[item['id']]
        _valid(item.get('available') is regime['available'] and isinstance(item.get('rows'), list))
        cells = item['rows']
        _valid(all(isinstance(cell, dict) for cell in cells))
        keys = [cell.get('key') for cell in cells]
        _valid(all(isinstance(key, str) for key in keys) and len(keys) == len(set(keys)) and set(keys) == expected_keys)
        income_tax_cells = {}
        if quarterly_projection and item['id'] in ('presumed', 'actual') and regime['available']:
            sources = [month.get('period') for month in months]
            _valid(sources == [f'{calendar["year"]}-{number:02d}' for number in range(1, 13)])
            assessment = result.get('incomeTaxAssessment')
            _valid(isinstance(assessment, dict) and assessment.get('basis') == 'UNIFORM_PROJECTION'
                   and assessment.get('scenarioYear') == calendar['year'])
            # The same proof used by the PDF checks exact bases, rounded tax
            # components, prior provisions and all captured monthly movements.
            _valid(reconcile_irpj(result, item['id'], expected_source_months=sources, expected_count=12)['available'])
            for source in sources:
                proof = reconcile_irpj(result, item['id'], source_month=source)
                _valid(proof['available'])
                movement = assessment['monthlyAssessments'][source]['regimes'][item['id']]['movement']
                irpj, csll = -proof['componentMovements']['total'], -movement['csllCents'] / 100
                income_tax_cells[source] = {'irpj': irpj, 'csll': csll,
                                            'netProfit': regime['dre']['preTax'] / 12 + irpj + csll}
        for cell in cells:
            expected = regime['dre'].get(cell['key']) if regime['available'] else None
            _valid(cell.get('annual') is None if expected is None else _close(cell.get('annual'), expected))
            values = cell.get('months')
            _valid(isinstance(values, list) and len(values) == len(months))
            for index, month in enumerate(months):
                if monthly:
                    monthly_regime = monthly.get(month.get('sourceMonth'), {}).get(item['id'])
                    expected = monthly_regime['dre'].get(cell['key']) if monthly_regime and monthly_regime['available'] else None
                elif income_tax_cells and cell['key'] in ('irpj', 'csll', 'netProfit'):
                    expected = income_tax_cells[month['period']][cell['key']]
                else:
                    expected = regime['dre'].get(cell['key'], 0) / 12 if regime['available'] else None
                _valid(values[index] is None if expected is None else _close(values[index], expected))


def validate_dre_snapshot(snapshot):
    """Check structural integrity and saved arithmetic, without applying tax rules."""
    _valid(isinstance(snapshot, dict))
    for key in ('_id', 'clientId'):
        _valid(isinstance(snapshot.get(key), str) and UUID.fullmatch(snapshot[key]))
    company = snapshot.get('company')
    _valid(isinstance(company, dict) and isinstance(company.get('name'), str) and company['name'].strip())
    draft = snapshot.get('draft', {})
    _valid(isinstance(draft, dict))
    year = snapshot.get('year', draft.get('year'))
    _valid(type(year) is int and 2000 <= year <= 2100)
    source = snapshot.get('source', {})
    _valid(isinstance(source, dict))
    accounting_only = source.get('sourceKind') == 'ACCOUNTING_ONLY'
    if accounting_only:
        partial = snapshot.get('partialData') or {}
        _valid(isinstance(partial, dict))
        _valid('generationId' in snapshot and snapshot['generationId'] is None and source.get('generationId') is None and
               isinstance(snapshot.get('analysisId'), str) and UUID.fullmatch(snapshot['analysisId']) and
               partial.get('status') == 'INCOMPLETE' and partial.get('missingSectors') == ['fiscal'] and
               isinstance(partial.get('warning'), str) and partial['warning'].strip() and source.get('partialData') == partial)
        _valid(all(isinstance(source.get(key), dict) and source[key].get('available') is False and
                   source[key].get('jobId') is None for key in ('purchases', 'sales')))
    else:
        _valid(isinstance(snapshot.get('generationId'), str) and UUID.fullmatch(snapshot['generationId']))
    _valid(isinstance(snapshot.get('engineInput', {}), dict))
    warnings = source.get('warnings', [])
    _valid(isinstance(warnings, list) and all(isinstance(row, (str, dict)) for row in warnings))
    references = snapshot.get('taxSources', [])
    _valid(isinstance(references, list) and all(isinstance(row, dict) for row in references))
    for key in ('clientId', 'generationId'):
        _valid(key not in source or source[key] == snapshot[key])
    if 'company' in source:
        _valid(isinstance(source['company'], dict) and source['company'].get('code') == company.get('code'))
    result = snapshot.get('result')
    regimes = _regimes(result)
    if accounting_only:
        _valid(result['annualRevenue'] == 0)
    monthly = {}
    if result.get('method') == 'REPORT_MONTHS_V1':
        entries = result.get('monthlyResults')
        _valid(isinstance(entries, list) and 1 <= len(entries) <= 12 and all(isinstance(row, dict) for row in entries))
        months = [row.get('sourceMonth') for row in entries]
        _valid(all(isinstance(month, str) and MONTH.fullmatch(month) for month in months))
        _valid(months == sorted(months) and len(set(months)) == len(months) and
               len({month[-2:] for month in months}) == len(months))
        for entry in entries:
            _valid(type(entry.get('month')) is int and entry['month'] == int(entry['sourceMonth'][-2:]))
            current = _regimes(entry.get('result'))
            _valid(list(current) == list(regimes))
            _valid(uses_shared_purchase_credits(entry['result']) == uses_shared_purchase_credits(result))
            monthly[entry['sourceMonth']] = current
        if uses_shared_purchase_credits(result):
            for tax in CONSUMPTION_CREDITS:
                part = [row['result']['credits'].get(tax) for row in entries]
                if tax not in result['credits']:
                    _valid(all(credit is None for credit in part))
                    continue
                _valid(all(credit is not None for credit in part))
                for key in ('debit', 'used', 'due'):
                    _valid(result['credits'][tax][key] == posted_total(credit[key] for credit in part))
        _valid(_close(result['annualRevenue'], sum(row['result']['annualRevenue'] for row in entries)))
        if 'reportMonths' in snapshot:
            _valid(type(snapshot['reportMonths']) is int and snapshot['reportMonths'] == len(months))
        for holder, key in ((source, 'monthlyReports'), (snapshot, 'monthlyInputs')):
            if key in holder:
                data = holder[key]
                _valid(isinstance(data, list) and all(isinstance(row, dict) for row in data) and
                       [row.get('sourceMonth') for row in data] == months)
        for period in (snapshot.get('analysisPeriod'), source.get('analysisPeriod'), result.get('analysisPeriod')):
            if period is not None:
                _period(period, months)
        for identifier, regime in regimes.items():
            values = [row[identifier] for row in monthly.values()]
            _valid(regime['available'] is all(row['available'] for row in values))
            _valid(all(set(row['dre']) == set(regime['dre']) for row in values))
            _valid(all(_close(regime['dre'][key], sum(row['dre'][key] for row in values)) for key in regime['dre']))
            _valid(_close(regime['totalTaxes'], sum(row['totalTaxes'] for row in values)))
    if uses_jan_sep_income_tax(result):
        _valid(bool(monthly) and isinstance(result.get('analysisPeriod'), dict))
        for identifier in ('presumed', 'actual'):
            if regimes.get(identifier, {}).get('available') is True:
                checked = reconcile_irpj(result, identifier, expected_source_months=list(monthly), expected_count=len(monthly))
                _valid(checked['available'] and checked['scenarioYear'] == year,
                       'O IRPJ e a CSLL acumulados não conciliam com os lançamentos salvos da DRE.')
    _calendar(snapshot, regimes, monthly)
    return snapshot


def dre_metadata(db, simulation_id, workspace, options):
    """Retrieve a visible saved simulation with exactly the public read guards."""
    require(isinstance(simulation_id, str) and UUID.fullmatch(simulation_id))
    record = db.simulations.find_one({'_id': simulation_id, 'workspaceId': workspace,
                                      'deletedAt': {'$exists': False}})
    require(record and not _receipt(db, 'simulation', simulation_id, workspace),
            404, 'NOT_FOUND', 'Simulação não encontrada.')
    require(not _analysis_lineage_deleted(db, record, workspace), 404, 'NOT_FOUND', 'Simulação não encontrada.')
    if record.get('analysisPublication') == 'PENDING':
        require(db.analyses.find_one({'_id': record.get('analysisId'), 'workspaceId': workspace,
                                      'currentSimulation.id': simulation_id}),
                404, 'NOT_FOUND', 'Esta versão ainda não foi publicada pela análise.')
    validate_dre_snapshot(record)
    if record.get('source', {}).get('sourceKind') == 'ACCOUNTING_ONLY':
        require(db.analyses.find_one({'_id': record['analysisId'], 'workspaceId': workspace,
                                      'clientId': record['clientId'], 'currentSimulation.id': simulation_id}),
                404, 'NOT_FOUND', 'A DRE contábil precisa ser a versão atual da análise da empresa.')
    regime = options.get('regimeId')
    require(regime is None or any(row['id'] == regime for row in record['result']['regimes']),
            400, 'DRE_REGIME', 'Selecione um dos regimes capturados nesta versão.')
    if 'regimeIds' in options:
        selected = options['regimeIds']
        captured = {row['id'] for row in record['result']['regimes']}
        require(isinstance(selected, list) and 1 <= len(selected) <= 4 and
                all(isinstance(identifier, str) and identifier in captured for identifier in selected) and
                len(set(selected)) == len(selected) and (regime is None or regime in selected),
                400, 'DRE_REGIME', 'Selecione somente regimes capturados nesta versão para exibir no PDF.')
    snapshot = {key: value for key, value in record.items() if key not in ('workspaceId', 'requestHash')}
    parent = record.get('parentSimulationId')
    if parent and not db.simulations.find_one({'_id': parent, 'workspaceId': workspace, 'deletedAt': {'$exists': False}}, {'_id': 1}):
        snapshot['parentSimulationDeleted'] = True
    return {'snapshot': snapshot, 'options': dict(options), 'emittedAt': utcnow()}
