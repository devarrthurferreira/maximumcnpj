"""PGDAS-D: histórico 2.2 e RBT12 proporcional ao início comprovado de atividade.

O quadro 2.1 nunca substitui o histórico: somente a receita do próprio PA é
usada na hipótese legal do primeiro mês até 2026 (Res. CGSN 140, art. 22).
"""
from __future__ import annotations
from calendar import monthrange
from datetime import date
import re
import unicodedata

PARSER_VERSION = 'SIMPLES_SECTION_22_V2'
MONTH_RE = re.compile(r'(?<!\d)(0[1-9]|1[0-2])\s*/\s*(20\d{2})(?!\d)')
MONEY_RE = re.compile(r'(?<![\w.,])(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?![\w.,])')
JOINED_AMOUNT_MONTH_RE = re.compile(r'(?<![\w.,])((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})((?:0[1-9]|1[0-2])\s*/\s*20\d{2})(?![\w/]|\s*/\s*\d)')
SECTION_RE = re.compile(r'^\s*2\s*\.\s*2\s*\)?\s*RECEITAS\s+BRUTAS\s+ANTERIORES', re.M)
MARKET_RE = re.compile(r'^\s*2\s*\.\s*2\s*\.\s*([12])\s*\)?\s*MERCADO\s+(INTERNO|EXTERNO)', re.M)
END_RE = re.compile(r'^\s*(?:2\s*\.\s*[3-9](?:\s*\)|(?=\s+[A-Z]))|[3-9]\s*\))', re.M)
DECLARATION_DOCUMENT_RE = re.compile(r'PROGRAMA\s+GERADOR\s+DO\s+DOCUMENTO\s+DE\s+ARRECADACAO\s+DO\s+SIMPLES\s+NACIONAL\s*[-–—]\s*DECLARATORIO')
DOCUMENT_RE = re.compile(r'EXTRATO\s+DO\s+SIMPLES\s+NACIONAL|' + DECLARATION_DOCUMENT_RE.pattern)
PA_RE = re.compile(r'PERIODO\s+DE\s+APURACAO\s*\(\s*PA\s*\)\s*:\s*(0[1-9]|1[0-2])\s*/\s*(20\d{2})(?![\w/]|\s*/\s*\d)')
PA_RANGE_RE = re.compile(r'PERIODO\s+DE\s+APURACAO\s*(?:\(\s*PA\s*\)\s*)?:\s*(\d{2})\s*/\s*(\d{2})\s*/\s*(20\d{2})\s+A\s+(\d{2})\s*/\s*(\d{2})\s*/\s*(20\d{2})(?![\w/]|\s*/\s*\d)')
CNPJ_BASIC_RE = re.compile(r'CNPJ\s+BASICO\s*:\s*(\d{2}\s*\.\s*\d{3}\s*\.\s*\d{3}|\d{8})(?![\w./-]|\s*[./-]\s*\d)')
CNPJ_MATRIZ_RE = re.compile(r'CNPJ\s+MATRIZ\s*:\s*(\d{2}\s*\.\s*\d{3}\s*\.\s*\d{3}\s*/\s*\d{4}\s*-\s*\d{2}|\d{14})(?![\w./-]|\s*[./-]\s*\d)')
ACTIVITY_START_LABEL_RE = re.compile(r'DATA\s+DE\s+ABERTURA\s*:')
ACTIVITY_START_RE = re.compile(r'DATA\s+DE\s+ABERTURA\s*:\s*(\d{2})\s*/\s*(\d{2})\s*/\s*(\d{4})(?!\d|\s*/\s*\d)')
CURRENT_REVENUE_LABEL_RE = re.compile(r'RECEITA\s+BRUTA\s+DO\s+(?:PA|PERIODO\s+DE\s+APURACAO)(?:\s*\(\s*RPA\s*\))?\s*[-–—]\s*COMPETENCIA\b')
CURRENT_REVENUE_RE = re.compile(CURRENT_REVENUE_LABEL_RE.pattern + r'\s+(' + MONEY_RE.pattern + r')\s+(' + MONEY_RE.pattern + r')\s+(' + MONEY_RE.pattern + r')')
METADATA_PATTERNS = (PA_RE, PA_RANGE_RE, CNPJ_BASIC_RE, CNPJ_MATRIZ_RE, ACTIVITY_START_RE)
PAGE_FOOTER_RE = re.compile(
    r'(?:EMITIDO\s+EM\s+\d{1,2}\s*/\s*\d{1,2}\s*/\s*20\d{2}(?:\s+AS\s+\d{2}:\d{2}(?::\d{2})?)?'
    r'|NUMERO\s+DA\s+DECLARACAO:\s*\d{17}(?:\s+NUMERO\s+DO\s+RECIBO:\s*\d{2}\.\d{2}\.\d{5}\.\d{7}-\d)?'
    r'|NUMERO\s+DO\s+RECIBO:\s*\d{2}\.\d{2}\.\d{5}\.\d{7}-\d'
    r'|AUTENTICACAO:\s*\d{5}(?:\.\d{5}){3}\s+PAGINA\s+\d+'
    r'|PAGINA\s+\d+(?:\s+DE\s+\d+)?)')


def _plain(value: str) -> str:
    return ''.join(c for c in unicodedata.normalize('NFKD', value) if not unicodedata.combining(c)).upper()


def _cents(value: str) -> int:
    if not MONEY_RE.fullmatch(value):
        raise ValueError('Valor monetário ambíguo na seção 2.2; confira a imagem do extrato.')
    whole, cents = value.replace('.', '').split(',')
    result = int(whole) * 100 + int(cents)
    if result > 100_000_000_000_000:
        raise ValueError('Valor da seção 2.2 acima do limite de leitura.')
    return result


def _previous_months(pa: str, count=12):
    month, year = map(int, pa.split('/'))
    absolute = year * 12 + month - 1
    return [f'{(absolute - offset) % 12 + 1:02d}/{(absolute - offset) // 12:04d}'
            for offset in range(count, 0, -1)]


def _activity_start(plain: str, pa: str):
    labels = list(ACTIVITY_START_LABEL_RE.finditer(plain))
    matches = list(ACTIVITY_START_RE.finditer(plain))
    if len(labels) != len(matches):
        raise ValueError('RBT12: data de abertura ilegível. Confira a identificação no documento.')
    dates = set()
    for match in matches:
        try:
            opened = date(int(match[3]), int(match[2]), int(match[1]))
        except ValueError as exc:
            raise ValueError('RBT12: data de abertura inválida.') from exc
        dates.add(opened)
    if len(dates) > 1:
        raise ValueError('RBT12: datas de abertura conflitantes no documento.')
    if not dates:
        return None
    opened = dates.pop()
    if (opened.year, opened.month) > (int(pa[3:]), int(pa[:2])):
        raise ValueError('RBT12: data de abertura posterior ao período de apuração.')
    return opened.isoformat()


def _reference_window(pa: str, activity_start: str | None):
    month, year = map(int, pa.split('/'))
    absolute = year * 12 + month - 1
    lag = 2 if year >= 2027 else 1
    age = None
    if activity_start:
        opened = date.fromisoformat(activity_start)
        age = absolute - (opened.year * 12 + opened.month - 1) + 1
    if age is not None and lag == 2 and age <= 2:
        return [], 'STARTUP_FIRST_BAND', 0, lag
    if age == 1 and lag == 1:
        return [pa], 'STARTUP_FIRST_MONTH', 12, lag
    if age is not None and age <= 11 + lag:
        count = age - lag
        method = 'STARTUP_AVERAGE'
    else:
        count, method = 12, 'ROLLING_12'
    end = absolute - lag
    periods = [f'{value % 12 + 1:02d}/{value // 12:04d}' for value in range(end - count + 1, end + 1)]
    return periods, method, 12 / count, lag


def _current_revenue(plain: str, pa: str, *, required=False):
    # Scope to 2.1 so another table or a repeated narrative cannot supply values.
    starts = list(re.finditer(r'^\s*2\s*\.\s*1\s*\)?\s*DISCRIMINATIVO\s+DE\s+RECEITAS', plain, re.M))
    values = set()
    for start in starts:
        end = SECTION_RE.search(plain, start.end())
        block = plain[start.end():end.start() if end else len(plain)]
        labels, matches = list(CURRENT_REVENUE_LABEL_RE.finditer(block)), list(CURRENT_REVENUE_RE.finditer(block))
        if labels and len(labels) != len(matches):
            raise ValueError('RBT12: receita do próprio PA ilegível no quadro 2.1. Confira os três valores de competência.')
        for match in matches:
            inside, outside, total = (_cents(match[index]) for index in (1, 2, 3))
            # Extra numeric suffixes are not silently discarded.
            suffix = block[match.end():].split('\n', 1)[0]
            if re.search(r'\d|[,.-]', suffix) or total != inside + outside:
                raise ValueError('RBT12: receita do próprio PA inconsistente no quadro 2.1.')
            values.add((inside, outside, total))
    if len(values) > 1:
        raise ValueError('RBT12: receitas do próprio PA conflitantes no documento.')
    if not values:
        if required:
            raise ValueError('RBT12: o primeiro mês exige a receita de competência do próprio PA no quadro 2.1; nenhum valor foi presumido.')
        return None
    inside, outside, total = values.pop()
    return dict(period=pa, month=pa[3:] + '-' + pa[:2], internalCents=inside, externalCents=outside, totalCents=total)


def _statement_period(plain: str):
    pas = {f'{m[1]}/{m[2]}' for m in PA_RE.finditer(plain)}
    for match in PA_RANGE_RE.finditer(plain):
        try:
            start = date(int(match[3]), int(match[2]), int(match[1]))
            end = date(int(match[6]), int(match[5]), int(match[4]))
        except ValueError as exc:
            raise ValueError('RBT12: intervalo do período de apuração (PA) inválido.') from exc
        if (start.year, start.month) != (end.year, end.month) or start.day != 1 or end.day != monthrange(end.year, end.month)[1]:
            raise ValueError('RBT12: o intervalo do período de apuração (PA) deve representar um mês completo.')
        pas.add(f'{start.month:02d}/{start.year:04d}')
    if len(pas) != 1:
        raise ValueError('RBT12: o período de apuração (PA) deve estar legível e ser único no extrato.')
    return pas.pop()


def _competence_matches(block: str):
    # Page footers can occur between table rows. A complete issue date such as
    # 02/10/2026 is not the revenue competence 10/2026.
    return [match for match in MONTH_RE.finditer(block)
            if not re.search(r'\b\d{1,2}\s*/\s*$', block[:match.start()])]


def _section_spans(plain: str):
    starts = list(SECTION_RE.finditer(plain))
    spans = []
    for i, start in enumerate(starts):
        end = starts[i + 1].start() if i + 1 < len(starts) else len(plain)
        stop = END_RE.search(plain, start.end(), end)
        spans.append((start.end(), stop.start() if stop else end))
    return spans


def _without_metadata(block: str):
    # Continuation-page identification is validated globally. Its PA/dates must
    # never become revenue competences when a table continues on the next page.
    for pattern in METADATA_PATTERNS:
        block = pattern.sub(lambda match: re.sub(r'[^\n]', ' ', match[0]), block)
    return block


def _read_market(block: str, revenues: dict, label: str):
    # Recognized complete footer lines are non-financial. In particular, the
    # receipt check digit after '-' is not a negative table value.
    block = '\n'.join(' ' * len(line) if PAGE_FOOTER_RE.fullmatch(line.strip()) else line
                      for line in block.split('\n'))
    # OCR may merge adjacent cells into "1.234,5608/2025". The supported
    # boundary has exactly two decimal places followed by an explicit MM/YYYY;
    # insert only whitespace, never infer or replace a digit or separator.
    block = JOINED_AMOUNT_MONTH_RE.sub(r'\1 \2', block)
    matches = _competence_matches(block)
    for index, match in enumerate(matches):
        period = f'{match[1]}/{match[2]}'
        # One explicit monetary value per competence. A blank cell is never zero.
        tail = block[match.end():matches[index + 1].start() if index + 1 < len(matches) else len(block)]
        if re.search(r'[-−]\s*\d', tail):
            raise ValueError(f'Seção 2.2: valor negativo/ambíguo em {period}. Confira o extrato.')
        amounts = list(MONEY_RE.finditer(tail))
        if len(amounts) != 1:
            raise ValueError(f'Seção 2.2 · {label}: valor ausente ou ambíguo em {period}. Reenvie uma imagem legível.')
        # A number such as "8 000,00" must never be read as the suffix "000,00".
        # Do not repair OCR digits or separators without an unambiguous value.
        prefix = tail[:amounts[0].start()]
        suffix_lines = tail[amounts[0].end():].split('\n')
        line_suffix = suffix_lines[0]
        if not re.fullmatch(r'\s*(?:R\$\s*)?', prefix) or line_suffix.strip():
            raise ValueError(f'Seção 2.2 · {label}: valor monetário fragmentado ou ambíguo em {period}. Confira o extrato.')
        for line in suffix_lines[1:]:
            line = line.strip()
            if re.search(r'\d', line) and not PAGE_FOOTER_RE.fullmatch(line) and not re.fullmatch(r'NOME\s+EMPRESARIAL\s*:\s*[^|]+', line):
                raise ValueError(f'Seção 2.2 · {label}: fragmento numérico sem vínculo em {period}. Confira o extrato.')
        value = _cents(amounts[0].group())
        if period in revenues and revenues[period] != value:
            raise ValueError(f'Seção 2.2: valores conflitantes para {period} no {label}.')
        revenues[period] = value


def parse_statement_text(text: str, *, ocr_used=False, ocr_confidence=None):
    if not isinstance(text, str) or not text.strip():
        raise ValueError('RBT12: não foi possível ler texto do Extrato do Simples Nacional.')
    plain = _plain(text).replace('\r', '')
    if not DOCUMENT_RE.search(plain):
        raise ValueError('RBT12: documento não identificado como Extrato do Simples Nacional ou declaração PGDAS-D.')
    pa = _statement_period(plain)
    activity_start = _activity_start(plain, pa)
    expected, method, factor, lag = _reference_window(pa, activity_start)
    # RPA is necessary only for this legal exception. Unused 2.1 cells must not
    # introduce new reading requirements for an otherwise complete history.
    current_revenue = _current_revenue(plain, pa, required=True) if method == 'STARTUP_FIRST_MONTH' else None
    roots = {re.sub(r'\D', '', m[1]) for m in CNPJ_BASIC_RE.finditer(plain)}
    matrices = {re.sub(r'\D', '', m[1]) for m in CNPJ_MATRIZ_RE.finditer(plain)}
    roots.update(cnpj[:8] for cnpj in matrices)
    if len(roots) != 1 or len(matrices) > 1:
        raise ValueError('RBT12: CNPJ básico/matriz ausente, ilegível ou mais de uma empresa no PDF.')
    name = re.search(r'NOME\s+EMPRESARIAL\s*:\s*([^\n|]+)', text, re.I)
    internal, external, section_blocks = {}, {}, []
    spans = _section_spans(plain)
    if not spans:
        raise ValueError('RBT12: seção 2.2) Receitas Brutas Anteriores não encontrada. A seção 2.1 não será utilizada.')
    for start, end in spans:
        section_blocks.append(_without_metadata(plain[start:end]))
    # Repeated 2.2 headers on continuation pages do not reset the current market.
    block = '\n'.join(section_blocks)
    markets = list(MARKET_RE.finditer(block))
    no_prior_required = method in ('STARTUP_FIRST_MONTH', 'STARTUP_FIRST_BAND')
    explicit_empty = no_prior_required and not markets and bool(re.fullmatch(r'[\s.]*(?:\(\s*R\$\s*\)[\s.]*)?NENHUMA[\s.]*', block))
    if not explicit_empty and (not markets or {m[1] for m in markets} != {'1', '2'}):
        raise ValueError('RBT12: leia integralmente 2.2.1) Mercado Interno e 2.2.2) Mercado Externo; ausência não equivale a zero.')
    for i, marker in enumerate(markets):
        number, label = marker[1], marker[2]
        if (number == '1') != (label == 'INTERNO'):
            raise ValueError('RBT12: identificação conflitante dos mercados na seção 2.2.')
        end = markets[i + 1].start() if i + 1 < len(markets) else len(block)
        _read_market(block[marker.end():end], internal if number == '1' else external, 'Mercado ' + label.title())
    historical_expected = [] if no_prior_required else expected
    missing_internal = [m for m in historical_expected if m not in internal]
    missing_external = [m for m in historical_expected if m not in external]
    if missing_internal or missing_external:
        parts = [('interno', missing_internal), ('externo', missing_external)]
        raise ValueError('RBT12 não confirmada pela seção 2.2. Competências ausentes: ' +
                         '; '.join(f'{name}: {", ".join(months)}' for name, months in parts if months) + '. Nenhum mês foi preenchido com zero.')
    month_key = lambda value: (int(value[3:]), int(value[:2]))
    all_months = sorted(set(internal) | set(external), key=month_key)
    if any(month_key(m) >= month_key(pa) for m in all_months):
        raise ValueError('Seção 2.2 contém competência igual ou posterior ao PA. Confira a leitura; o mês do PA não entra na RBT12.')
    if set(internal) != set(external):
        raise ValueError('Seção 2.2 incompleta: os mercados interno e externo têm competências diferentes.')
    if activity_start and any(m[3:] + '-' + m[:2] < activity_start[:7] and internal[m] + external[m] > 0 for m in all_months):
        raise ValueError('RBT12: há receita anterior à data de abertura; confira a identificação e o histórico do documento.')
    monthly = [dict(period=m, month=m[3:] + '-' + m[:2], internalCents=internal[m], externalCents=external[m],
                    totalCents=internal[m] + external[m], usedInRbt12=m in historical_expected) for m in all_months]
    selected = [row for row in monthly if row['usedInRbt12']]
    if method == 'STARTUP_FIRST_MONTH':
        selected = [dict(current_revenue, usedInRbt12=True)]
    inside = sum(row['internalCents'] for row in selected)
    outside = sum(row['externalCents'] for row in selected)
    raw_total = inside + outside
    months = len(selected)
    # Round cents half-up once, using integer arithmetic for the annual average.
    rbt12 = (raw_total * 12 + months // 2) // months if method in ('STARTUP_FIRST_MONTH', 'STARTUP_AVERAGE') else raw_total
    if rbt12 > 100_000_000_000_000:
        raise ValueError('RBT12 da seção 2.2 acima do limite da calculadora.')
    basis = {'section': '2.1' if method == 'STARTUP_FIRST_MONTH' else '2.2',
             'startMonth': selected[0]['month'] if selected else None, 'endMonth': selected[-1]['month'] if selected else None,
             'months': months, 'internalCents': inside, 'externalCents': outside, 'rawTotalCents': raw_total,
             'totalCents': rbt12, 'annualizationFactor': factor, 'method': method, 'referenceLagMonths': lag}
    if activity_start:
        basis['activityStartDate'] = activity_start
    result = {
        'parserVersion': PARSER_VERSION,
        'documentType': 'PGDAS_D_DECLARACAO' if DECLARATION_DOCUMENT_RE.search(plain) else 'EXTRATO_SIMPLES_NACIONAL',
        'sourceSection': '2.2',
        'pa': pa, 'cnpjBasico': roots.pop(), 'companyName': ' '.join(name[1].split()) if name else None,
        'rbt12Cents': rbt12, 'rbt12CalculatedCents': rbt12, 'rbt12Reconciled': True,
        'rbt12Basis': basis,
        'priorRevenues': monthly, 'rbt12Window': selected,
        'priorInternalRevenues': [{'period': row['period'], 'internalCents': row['internalCents']} for row in monthly],
        'ocrUsed': bool(ocr_used), 'ocrConfidence': round(float(ocr_confidence), 4) if ocr_confidence is not None else None,
        'warnings': [],
    }
    if activity_start:
        result['activityStartDate'] = activity_start
    if current_revenue:
        result['currentRevenue'] = current_revenue
    return result


def _validate_ocr_confidence(pages):
    # A low-confidence amount/date in 2.2 or its PA/identity metadata blocks confirmation.
    rows = [(page['page'], row, _plain(row['text'])) for page in pages for row in page['rows']]
    text = '\n'.join(line for _, _, line in rows)
    # The label and its value can be on different lines (or pages). Use the same
    # explicit metadata matches as the parser to cover every row of that value.
    pa = _statement_period(text)
    _, method, _, _ = _reference_window(pa, _activity_start(text, pa))
    current_patterns = (CURRENT_REVENUE_RE,) if method == 'STARTUP_FIRST_MONTH' else ()
    critical_spans = [match.span() for pattern in METADATA_PATTERNS + (SECTION_RE, MARKET_RE) + current_patterns
                      for match in pattern.finditer(text)]
    for start, end in _section_spans(text):
        block = _without_metadata(text[start:end])
        critical_spans.extend((start + match.start(), start + match.end())
                              for match in _competence_matches(block))
        critical_spans.extend((start + match.start(), start + match.end())
                              for match in MONEY_RE.finditer(block))
        # Keep original offsets: normalization happens only inside _read_market.
        # This span covers both the amount and every wrapped part of the date.
        critical_spans.extend((start + match.start(), start + match.end())
                              for match in JOINED_AMOUNT_MONTH_RE.finditer(block))
    position = 0
    for page_number, row, line in rows:
        row_end = position + len(line)
        critical_row = any(start < row_end and end > position for start, end in critical_spans)
        position = row_end + 1
        critical = critical_row or bool(re.search(r'CNPJ\s+(?:BASICO|MATRIZ)|PERIODO\s+DE\s+APURACAO|\(\s*PA\s*\)|DATA\s+DE\s+ABERTURA', line))
        if critical and any(item['confidence'] is not None and item['confidence'] < .93 for item in row['items'] if re.search(r'\d', item['text'])):
            raise ValueError(f'OCR com baixa confiança em dados da seção 2.2/identificação (página {page_number}). Confira o PDF; a RBT12 não foi liberada.')


def convert_statement_pdf(content: bytes, *, force_ocr=False, ocr_engine=None, timeout_seconds=45, section_only=False):
    from reporting.pdf_ocr import pdf_reader_guard
    with pdf_reader_guard(timeout_seconds, section_only=section_only) as deadline:
        return _convert_statement_pdf(content, force_ocr=force_ocr, ocr_engine=ocr_engine,
                                      deadline=deadline, section_only=section_only)


def _convert_statement_pdf(content, *, force_ocr, ocr_engine, deadline, section_only):
    from reporting.pdf_ocr import searchable_pdf, native_page_text, remaining_pdf_time, MAX_BYTES, MAX_PAGES
    stop_when = None
    if section_only:
        import fitz
        if not isinstance(content, (bytes, bytearray)) or not content.startswith(b'%PDF') or len(content) > MAX_BYTES:
            raise ValueError('Envie um PDF válido de até 8 MiB.')
        # Native metadata is cheap to inspect even on pages that will not need OCR.
        # An extra native section forces full reading so its conflicts are not hidden.
        with fitz.open(stream=content, filetype='pdf') as document:
            if document.is_encrypted:
                raise ValueError('O PDF está protegido por senha. Envie uma cópia desbloqueada.')
            if not 1 <= len(document) <= MAX_PAGES:
                raise ValueError(f'O extrato deve ter entre 1 e {MAX_PAGES} páginas.')
            native_pages = []
            for page in document:
                remaining_pdf_time(deadline, section_only=True)
                native_pages.append(native_page_text(page))

        def stop_when(pages):
            text = '\n\n'.join('\n'.join(row['text'] for row in page['rows']) for page in pages)
            plain = _plain(text)
            sections = list(SECTION_RE.finditer(plain))
            markers = sections + list(MARKET_RE.finditer(plain))
            # Twelve rows alone are insufficient: a continuation may contain more
            # rows or conflicts. Require the explicit next-section boundary.
            if not sections or not END_RE.search(plain, max(marker.end() for marker in markers)):
                return False
            # Metadata on a later page must first be included in the processed
            # text; native tail inspection is only a conflict check.
            if not (DOCUMENT_RE.search(plain) and (PA_RE.search(plain) or PA_RANGE_RE.search(plain)) and
                    (CNPJ_BASIC_RE.search(plain) or CNPJ_MATRIZ_RE.search(plain))):
                return False
            tail = '\n'.join(native_pages[len(pages):])
            if SECTION_RE.search(_plain(tail)) or MARKET_RE.search(_plain(tail)):
                return False
            parse_statement_text(text)
            if tail.strip():
                parse_statement_text(text + '\n' + tail)
            _validate_ocr_confidence(pages)
            return True

    options = dict(force_ocr=force_ocr, engine=ocr_engine,
                   timeout_seconds=remaining_pdf_time(deadline, section_only=section_only), _deadline=deadline)
    if stop_when is not None:
        options['stop_when'] = stop_when
    converted = searchable_pdf(content, **options)
    result = parse_statement_text(converted['text'], ocr_used=bool(converted['ocrPages']), ocr_confidence=converted['ocrConfidence'])
    _validate_ocr_confidence(converted['pages'])
    processed = converted.get('processedPages', converted['pageCount'])
    preserved = converted.get('preservedPages', [])
    result.update(pageCount=converted['pageCount'], processedPages=processed,
                  processedPageNumbers=[page['page'] for page in converted['pages']],
                  preservedPages=preserved, ocrPages=converted['ocrPages'],
                  extractionScope='SECTION_22' if section_only else 'FULL_DOCUMENT',
                  searchablePdfScope='SELECTED_PAGES' if preserved else 'FULL_DOCUMENT',
                  ocrEngine=converted['ocrEngine'], searchablePdfCreated=True)
    remaining_pdf_time(deadline, section_only=section_only)
    return result, converted['pdf'], converted['text']


def extract_statement_pdf(content: bytes):
    return convert_statement_pdf(content)[0]
