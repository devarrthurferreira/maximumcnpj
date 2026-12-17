"""Read-only closing over the exact company pair, independently of original file balances."""
from __future__ import annotations

from datetime import date
from decimal import Decimal
import re

from .core import require
from .difal_policy import assert_generation_available, UUID
from .operation_catalog import normalize_operation_nature, classify_operation_nature, is_rental_9005002

VERSION = 'REVENUE_RECONCILIATION_V1'
INPUTS = ('grossSalesCents', 'serviceSalesCents', 'salesReturnsCents')
AMOUNTS = (*INPUTS, 'grossRevenueCents', 'revenueAfterReturnsCents')
SLOTS = {'PURCHASES_V1': ('purchaseJobId', 'purchaseJobIds'), 'SALES_V1': ('salesJobId', 'salesJobIds')}
MAX_SAFE = 9_007_199_254_740_991


def _check(condition, message='Os relatórios do fechamento não correspondem à empresa e geração.'):
    require(condition, 409, 'GENERATION_INCONSISTENT', message)


def _integer(value):
    _check(type(value) is int and abs(value) <= MAX_SAFE, 'Valor do fechamento de receita inconsistente.')
    return value


def sales_revenue_operation(row, catalog_operation):
    """Apply the DRE rule without changing the imported operation or signed balance."""
    original = row.get('rawNatureCode')
    if original is None:
        original = row.get('natureCode')
    _check(normalize_operation_nature(original) == normalize_operation_nature(row.get('natureCode')),
           'A natureza completa diverge dos quatro dígitos registrados.')
    if is_rental_9005002(original):
        return 'SERVICO_VENDA'
    if re.fullmatch(r'5\.?551(?:\.?00[12])?', str(original).strip()):
        return 'OUTRAS'
    return catalog_operation


def _ids(data):
    return {key: data[key] for key in ('generationId', 'clientId', 'purchaseJobId', 'salesJobId')
            if isinstance(data.get(key), str)}


def unavailable_revenue(reason, metadata=None, status='UNAVAILABLE'):
    return {'version': VERSION, 'status': status, 'available': False, 'reason': reason,
            **_ids(metadata or {}), 'monthly': []}


def _month_index(value):
    return int(value[:4]) * 12 + int(value[5:7]) - 1


def _month(value):
    return f'{value // 12:04d}-{value % 12 + 1:02d}'


def reconcile_revenue_months(rows, metadata):
    _check(isinstance(rows, list) and 1 <= len(rows) <= 12)
    monthly = []
    for row in sorted(rows, key=lambda item: item['sourceMonth']):
        source_month = row['sourceMonth']
        _check(isinstance(source_month, str) and re.fullmatch(r'(?:19\d{2}|20\d{2}|21\d{2}|2200)-(?:0[1-9]|1[0-2])', source_month))
        values = {key: _integer(row[key]) for key in INPUTS}
        _check(all(value >= 0 for value in values.values()))
        gross = _integer(values['grossSalesCents'] + values['serviceSalesCents'])
        net = _integer(gross - values['salesReturnsCents'])
        monthly.append({'sourceMonth': source_month, **values, 'grossRevenueCents': gross, 'revenueAfterReturnsCents': net})
    _check(all(_month_index(row['sourceMonth']) == _month_index(monthly[index - 1]['sourceMonth']) + 1
               for index, row in enumerate(monthly) if index > 0))
    values = {key: _integer(sum(row[key] for row in monthly)) for key in AMOUNTS}
    return {'version': VERSION, 'status': 'AVAILABLE', 'available': True, 'reason': None, **_ids(metadata),
            'period': {'startMonth': monthly[0]['sourceMonth'], 'endMonth': monthly[-1]['sourceMonth'], 'months': len(monthly)},
            **values, 'monthly': monthly}


CUSTOMER_LABELS = {'OPTANTE': 'Optantes do Simples Nacional', 'NAO_OPTANTE': 'Demais clientes (exceto CPF)',
                   'CPF': 'Pessoas físicas (CPF)'}


def apportion_signed_percentages(values, denominator):
    _check(bool(values) and sum(values) == denominator, 'A soma dos grupos diverge da receita total.')
    if not denominator:
        return [0 for _ in values]
    direction = -1 if denominator < 0 else 1
    quotients = [divmod(value * 10000 * direction, abs(denominator)) for value in values]
    units = [whole for whole, remainder in quotients]
    order = sorted(range(len(values)), key=lambda index: (-quotients[index][1], index))
    for index in order[:10000 - sum(units)]:
        units[index] += 1
    return [value / 100 for value in units]


class RevenueEvidence:
    """Collect only month totals while the immutable snapshot is already being reconciled."""
    def __init__(self, job):
        self.job, self.months, self.first, self.last = job, {}, None, None
        self.complete = job.get('calculationVersion') == 'NET_V2'
        self.dates_complete = True
        self.customer_amounts = {}
        self.only_nature_8000 = True

    def add(self, row, cents):
        service_date = row.get('serviceDate')
        try:
            parsed = date.fromisoformat(service_date) if isinstance(service_date, str) else None
            valid_date = parsed and service_date == parsed.isoformat() and 1900 <= parsed.year <= 2200
        except ValueError:
            valid_date = False
        if not valid_date:
            self.complete = self.dates_complete = False
            return
        self.first = min(self.first, service_date) if self.first else service_date
        self.last = max(self.last, service_date) if self.last else service_date
        target = self.months.setdefault(service_date[:7], {key: 0 for key in INPUTS})
        nature = normalize_operation_nature(row.get('natureCode'))
        self.only_nature_8000 = self.only_nature_8000 and nature == '8000'
        if len(nature) != 4:
            self.complete = False
            return
        operation = classify_operation_nature(nature)
        if self.job['mode'] == 'SALES_V1':
            operation = sales_revenue_operation(row, operation)
            field = {'VENDA': 'grossSalesCents', 'SERVICO_VENDA': 'serviceSalesCents'}.get(operation)
        else:
            field = 'salesReturnsCents' if operation == 'DEVOLUCAO_VENDA' else None
        if field:
            target[field] = _integer(target[field] + cents)
        if self.job['mode'] == 'SALES_V1' or field == 'salesReturnsCents':
            identity = row['cnpj'] if row['valid'] else 'CPF' if row['documentKind'] == 'CPF' else 'NAO_OPTANTE'
            amounts = self.customer_amounts.setdefault(service_date[:7], {})
            values = amounts.setdefault(identity, [0, 0, 0])
            values[0] = _integer(values[0] + cents)
            if field:
                values[1] = _integer(values[1] + cents)
            if field == 'serviceSalesCents':
                values[2] = _integer(values[2] + cents)

    def finish(self, statuses):
        reason = 'As linhas salvas não conservam natureza e competência suficientes para conferir todas as devoluções.'
        if not self.first or not self.last or not self.dates_complete:
            if self.job.get('reportPeriod'):
                _check(False, 'As competências do fechamento divergem do período fiscal salvo.')
            return {'available': False, 'reason': reason}
        start, end = _month_index(self.first), _month_index(self.last)
        count = end - start + 1
        if not 1 <= count <= 12:
            return {'available': False, 'reason': 'As competências dos relatórios não permitem um fechamento mensal confiável.'}
        period = {'startDate': self.first, 'endDate': self.last, 'startMonth': self.first[:7], 'endMonth': self.last[:7],
                  'months': count, 'observedMonths': len(self.months),
                  'missingMonths': [_month(index) for index in range(start, end + 1) if _month(index) not in self.months]}
        if self.job.get('reportPeriod'):
            _check(all(self.job['reportPeriod'].get(key) == period[key] for key in period),
                   'As competências do fechamento divergem do período fiscal salvo.')
        if not self.complete:
            return {'available': False, 'reason': reason}
        monthly = []
        for index in range(start, end + 1):
            month = _month(index)
            groups = dict.fromkeys(CUSTOMER_LABELS, 0)
            eligible = dict.fromkeys(CUSTOMER_LABELS, 0)
            services = dict.fromkeys(CUSTOMER_LABELS, 0)
            for identity, amounts in self.customer_amounts.get(month, {}).items():
                if identity in ('CPF', 'NAO_OPTANTE'):
                    key = identity
                else:
                    _check(identity in statuses)
                    key = 'OPTANTE' if statuses[identity] == 'OPTANTE' else 'NAO_OPTANTE'
                groups[key] = _integer(groups[key] + amounts[0])
                eligible[key] = _integer(eligible[key] + amounts[1])
                services[key] = _integer(services[key] + amounts[2])
            monthly.append({'sourceMonth': month, **self.months.get(month, dict.fromkeys(INPUTS, 0)), 'groups': groups,
                            'eligibleGroups': eligible, 'serviceGroups': services})
        return {'available': True, 'period': period, 'monthly': monthly, 'onlyNature8000': self.only_nature_8000}


def close_audience(sales, returns):
    groups = [{'key': key, 'newTotalCents': sales[key], 'returnsCents': returns[key],
               'totalCents': _integer(sales[key] - returns[key])} for key in CUSTOMER_LABELS]
    new_total, returned = _integer(sum(sales.values())), _integer(sum(returns.values()))
    balance = _integer(new_total - returned)
    shares = apportion_signed_percentages([row['totalCents'] for row in groups], balance)
    for row, share in zip(groups, shares):
        row['percent'] = share if balance > 0 else None
    return {'newTotalCents': new_total, 'returnsCents': returned, 'totalCents': balance, 'groups': groups}


def _brl_cents(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    amount = Decimal(str(value))
    if not amount.is_finite() or abs(amount) > MAX_SAFE:
        return None
    amount *= 100
    whole = round(amount)
    return whole if abs(whole) <= MAX_SAFE and abs(amount - whole) < Decimal('0.00001') else None


def _kpi_group(key, gross, returns, total):
    return {'key': key, 'newTotalCents': gross, 'returnsCents': returns, 'totalCents': _integer(total),
            'adjustmentCents': _integer(total - gross + returns)}


def _kpi_amounts(groups):
    sums = {k: _integer(sum(g[k] for g in groups)) for k in ('newTotalCents', 'returnsCents', 'adjustmentCents', 'totalCents')}
    shares = apportion_signed_percentages([g['totalCents'] for g in groups], sums['totalCents'])
    return {**sums, 'groups': [{**g, 'percent': share if sums['totalCents'] > 0 else None} for g, share in zip(groups, shares)]}


def _kpi_period(monthly, simulation_id=None):
    groups = {}
    for month in monthly:
        for row in month['groups']:
            sums = groups.setdefault(row['key'], [0, 0, 0])
            for i, key in enumerate(('newTotalCents', 'returnsCents', 'totalCents')):
                sums[i] = _integer(sums[i] + row[key])
    return {**_kpi_amounts([_kpi_group(key, *values) for key, values in groups.items()]), 'monthly': monthly,
            'basis': 'PUBLISHED_DRE' if simulation_id else 'DOCUMENT_REVENUE',
            **({'simulationId': simulation_id} if simulation_id else {})}


def _current_statement(db, workspace, closing):
    analysis = db.analyses.find_one({'workspaceId': workspace, 'clientId': closing['clientId'],
                                    'deletionStartedAt': {'$exists': False}}, {'currentSimulation': 1})
    current = (analysis or {}).get('currentSimulation') or {}
    if not isinstance(current.get('id'), str) or type(current.get('analysisRevision')) is not int:
        return None
    return db.simulations.find_one({
        'workspaceId': workspace, '_id': current['id'], 'analysisId': analysis['_id'], 'analysisRevision': current['analysisRevision'],
        'clientId': closing['clientId'], 'generationId': closing['generationId'], 'analysisPublication': 'PUBLISHED',
        'deletedAt': {'$exists': False}, 'source.sales.jobId': closing['salesJobId'], 'source.purchases.jobId': closing['purchaseJobId']},
        dict.fromkeys(('annualRevenue', 'monthlyGroupsUnit', 'analysisPeriod.includedMonths', 'monthlyInputs.sourceMonth',
                       'monthlyInputs.groups', 'monthlyInputs.values.serviceRevenue', 'monthlyDre.unit', 'monthlyDre.months.sourceMonth',
                       'monthlyDre.regimes.available', 'monthlyDre.regimes.rows.key', 'monthlyDre.regimes.rows.annual',
                       'monthlyDre.regimes.rows.months', 'source.operationAudit.grossSalesCents',
                       'source.operationAudit.serviceSalesCents', 'source.operationAudit.salesReturnsCents'), 1))


def _statement_kpis(snapshot, docs):
    cal = snapshot.get('monthlyDre') or {}
    months = (snapshot.get('analysisPeriod') or {}).get('includedMonths')
    if not isinstance(months, list) or not months or cal.get('unit') != 'BRL' or not isinstance(cal.get('months'), list):
        return None
    selected = [m for m in docs if m['sourceMonth'] in months]
    if [m['sourceMonth'] for m in selected] != months or [m.get('sourceMonth') if isinstance(m, dict) else None for m in cal['months']] != months:
        return None
    audit = (snapshot.get('source') or {}).get('operationAudit') or {}
    doc_groups = [g for m in selected for g in m['groups']]
    gross = sum(g['newTotalCents'] for g in doc_groups)
    services = sum(g['serviceCents'] for g in doc_groups)
    if (gross-services, services, sum(g['returnsCents'] for g in doc_groups)) != tuple(audit.get(key) for key in INPUTS):
        return None
    expected = {}
    for regime in cal.get('regimes') or []:
        if not isinstance(regime, dict) or regime.get('available') is not True:
            continue
        for key in ('revenue', 'services'):
            rows = [r for r in (regime.get('rows') or []) if isinstance(r, dict) and r.get('key') == key]
            if len(rows) != 1 or not isinstance(rows[0].get('months'), list) or len(rows[0]['months']) != len(months):
                return None
            amounts = [_brl_cents(v) for v in rows[0]['months']]
            if None in amounts or sum(amounts) != _brl_cents(rows[0].get('annual')) or expected.get(key, amounts) != amounts:
                return None
            expected[key] = amounts
    if not expected or sum(expected['revenue']) != _brl_cents(snapshot.get('annualRevenue')):
        return None
    inputs = snapshot.get('monthlyInputs')
    legacy_services = inputs is None and gross == 0 and expected['revenue'] == expected['services']
    if not legacy_services and (snapshot.get('monthlyGroupsUnit') != 'BRL' or not isinstance(inputs, list) or len(inputs) != len(months)):
        return None
    fields = {'OPTANTE': 'salesOptantCents', 'NAO_OPTANTE': 'salesNonOptantCents', 'CPF': 'salesCpfCents'}
    monthly = []
    for i, doc in enumerate(selected):
        entry = {} if legacy_services else inputs[i]
        service = expected['services'][i]
        if service < 0 or not isinstance(entry, dict) or (not legacy_services and (entry.get('sourceMonth') != doc['sourceMonth'] or
                _brl_cents((entry.get('values') or {}).get('serviceRevenue')) != service)):
            return None
        captured = sum(g['serviceCents'] for g in doc['groups'])
        distribute = captured <= service
        groups = []
        for g in doc['groups']:
            goods = 0 if legacy_services else _brl_cents((entry.get('groups') or {}).get(fields[g['key']]))
            if goods is None:
                return None
            groups.append(_kpi_group(g['key'], g['newTotalCents'], g['returnsCents'], goods + (g['serviceCents'] if distribute else 0)))
        unassigned = service - (captured if distribute else 0)
        if unassigned:
            groups.append(_kpi_group('UNIDENTIFIED', 0, 0, unassigned))
        result = _kpi_amounts(groups)
        if result['totalCents'] != expected['revenue'][i]:
            return None
        monthly.append({'sourceMonth': doc['sourceMonth'], **result})
    return _kpi_period(monthly, snapshot['_id'])


def _apply_service_recipient_declaration(db, workspace, client_id, kpis):
    if kpis['basis'] != 'PUBLISHED_DRE' or not any(g['key'] == 'UNIDENTIFIED' for g in kpis['groups']):
        return kpis
    company = db.clients.find_one({'workspaceId': workspace, '_id': client_id,
                                   'serviceRecipientDeclaration.group': 'CPF'}, {'_id': 1})
    if company is None:
        return kpis
    monthly = []
    for month in kpis['monthly']:
        remainder = next((row for row in month['groups'] if row['key'] == 'UNIDENTIFIED'), None)
        if remainder is None:
            monthly.append(month)
            continue
        groups = [_kpi_group(g['key'], g['newTotalCents'], g['returnsCents'],
                             g['totalCents'] + (remainder['totalCents'] if g['key'] == 'CPF' else 0))
                  for g in month['groups'] if g['key'] != 'UNIDENTIFIED']
        monthly.append({'sourceMonth': month['sourceMonth'], **_kpi_amounts(groups)})
    return {**_kpi_period(monthly, kpis['simulationId']), 'declaredServiceRecipient': 'CPF'}


def revenue_from_pair(purchases, sales, metadata, db=None, workspace=None):
    if purchases is None or sales is None:
        return unavailable_revenue('O fechamento exige compras e vendas selecionadas na mesma geração.', metadata)
    for meta, mode, key in ((purchases, 'PURCHASES_V1', 'purchaseJobId'), (sales, 'SALES_V1', 'salesJobId')):
        _check(meta['job']['_id'] == metadata[key] and meta['job']['clientId'] == metadata['clientId'] and meta['job']['mode'] == mode)
    p, s = purchases.get('_revenueEvidence'), sales.get('_revenueEvidence')
    if not p or not s or not p.get('available') or not s.get('available'):
        return unavailable_revenue((p or {}).get('reason') or (s or {}).get('reason') or
                                  'A origem não conserva natureza e competência suficientes para fechar a receita.', metadata)
    if any(p['period'][key] != s['period'][key] for key in ('startMonth', 'endMonth', 'months')):
        return unavailable_revenue('Compras e vendas cobrem competências diferentes. Use o mesmo mês/ano inicial e final para conferir as devoluções.', metadata)
    monthly = [{'sourceMonth': sale['sourceMonth'], 'grossSalesCents': sale['grossSalesCents'],
                'serviceSalesCents': sale['serviceSalesCents'], 'salesReturnsCents': purchase['salesReturnsCents']}
               for purchase, sale in zip(p['monthly'], s['monthly'])]
    closing = reconcile_revenue_months(monthly, metadata)
    audience_months = []
    for purchase, sale in zip(p['monthly'], s['monthly']):
        _check(purchase['sourceMonth'] == sale['sourceMonth'])
        item = close_audience(sale['groups'], purchase['groups'])
        _check(item['returnsCents'] == purchase['salesReturnsCents'])
        audience_months.append({'sourceMonth': sale['sourceMonth'], **item})
    def period_groups(months):
        return {key: _integer(sum(row['groups'][key] for row in months)) for key in CUSTOMER_LABELS}
    totals = close_audience(period_groups(s['monthly']), period_groups(p['monthly']))
    _check(totals['newTotalCents'] == sales['components']['totalCents'] and
           totals['returnsCents'] == closing['salesReturnsCents'] and
           totals['totalCents'] == sum(row['totalCents'] for row in audience_months))
    closing['customers'] = {'basis': 'NEW_TOTAL_MINUS_SALES_RETURNS_V1', **totals, 'monthly': audience_months}
    docs = [{'sourceMonth': sale['sourceMonth'], 'groups': [
        {'key': key, 'newTotalCents': sale['eligibleGroups'][key], 'returnsCents': purchase['groups'][key],
         'serviceCents': sale['serviceGroups'][key]} for key in CUSTOMER_LABELS]} for sale, purchase in zip(s['monthly'], p['monthly'])]
    record = _current_statement(db, workspace, closing) if db is not None else None
    kpis = _statement_kpis(record, docs) if record else None
    if not kpis:
        kpis = _kpi_period([{'sourceMonth': m['sourceMonth'], **_kpi_amounts([_kpi_group(
            g['key'], g['newTotalCents'], g['returnsCents'], g['newTotalCents'] - g['returnsCents']) for g in m['groups']])} for m in docs])
    pure_services = kpis['basis'] == 'PUBLISHED_DRE' and kpis['totalCents'] > 0 and all(m['newTotalCents'] == 0 and all(
        g['key'] == 'UNIDENTIFIED' or g['totalCents'] == 0 for g in m['groups']) for m in kpis['monthly'])
    kpis = _apply_service_recipient_declaration(db, workspace, closing['clientId'], kpis)
    closing['revenueKpis'] = kpis
    if pure_services:
        closing['publishedServiceRevenue'] = {'simulationId': kpis['simulationId'], 'totalCents': kpis['totalCents'],
            **({'recipientGroup': 'CPF'} if kpis.get('declaredServiceRecipient') == 'CPF' else {}),
            'onlyNature8000': bool(sales['lineCount'] and s['onlyNature8000']), 'monthly': [
                {'sourceMonth': m['sourceMonth'], 'totalCents': m['totalCents']} for m in kpis['monthly']]}
    return closing


def _owner(generation, company, job_id, mode):
    owners = [(candidate, history) for candidate in generation['companies'] if isinstance(candidate, dict)
              for _, history in SLOTS.values() for identity in (candidate.get(history) or []) if identity == job_id]
    _check(isinstance(job_id, str) and UUID.fullmatch(job_id) and len(owners) == 1 and
           owners[0][0] is company and owners[0][1] == SLOTS[mode][1])


def report_revenue_reconciliation(db, job, workspace, existing, read):
    _check(job.get('workspaceId') == workspace and job.get('mode') in SLOTS)
    if 'generationId' not in job:
        return unavailable_revenue('Este relatório não conserva um par de compras e vendas vinculado à mesma geração.', {'clientId': job['clientId']})
    generation_id = job['generationId']
    _check(isinstance(generation_id, str) and UUID.fullmatch(generation_id))
    generation = db.generations.find_one({'_id': generation_id, 'workspaceId': workspace})
    assert_generation_available(db, generation, workspace)
    _check(isinstance(generation.get('companies'), list))
    matched = [company for company in generation['companies'] if isinstance(company, dict) and company.get('clientId') == job['clientId']]
    _check(len(matched) == 1)
    company = matched[0]
    _owner(generation, company, job['_id'], job['mode'])
    metadata = {'generationId': generation_id, 'clientId': job['clientId'],
                'purchaseJobId': company.get('purchaseJobId'), 'salesJobId': company.get('salesJobId')}
    if company.get(SLOTS[job['mode']][0]) != job['_id']:
        return unavailable_revenue('Este relatório pertence a uma versão anterior; o par original completo não está registrado para este fechamento.',
                                   {'generationId': generation_id, 'clientId': job['clientId']})
    required = generation.get('requiredReports', ['PURCHASES'])
    _check(isinstance(required, list) and 1 <= len(required) <= 2 and all(value in ('PURCHASES', 'SALES') for value in required) and len(set(required)) == len(required))
    if set(required) != {'PURCHASES', 'SALES'}:
        return unavailable_revenue('O fechamento exige compras e vendas selecionadas na mesma geração.', metadata)
    if not company.get('purchaseJobId') or not company.get('salesJobId'):
        return unavailable_revenue('Adicione e conclua os relatórios de compras e vendas desta empresa para conferir as devoluções.', metadata, 'PENDING')
    jobs = {}
    for mode, (slot, _) in SLOTS.items():
        _owner(generation, company, company[slot], mode)
        selected = db.lookupJobs.find_one({'_id': company[slot], 'workspaceId': workspace})
        _check(selected and selected.get('workspaceId') == workspace and selected.get('generationId') == generation_id and
               selected.get('clientId') == job['clientId'] and selected.get('mode') == mode)
        jobs[mode] = selected
    if any(selected.get('status') != 'COMPLETED' for selected in jobs.values()):
        return unavailable_revenue('Conclua os dois relatórios para conferir a receita bruta e as devoluções do período.', metadata, 'PENDING')
    reports = {mode: existing if selected['_id'] == job['_id'] else read(db, selected, workspace)
               for mode, selected in jobs.items()}
    return revenue_from_pair(reports['PURCHASES_V1'], reports['SALES_V1'], metadata, db, workspace)


def revenue_totals(closings):
    available = [closing for closing in closings if closing.get('available')]
    return {'availableCompanies': len(available), 'unavailableCompanies': len(closings) - len(available),
            'complete': len(available) == len(closings),
            **({key: _integer(sum(closing[key] for closing in available)) for key in AMOUNTS} if available else {})}
