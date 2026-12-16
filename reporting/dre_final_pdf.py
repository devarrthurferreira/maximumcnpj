"""Two statement pages and, only for gaps in new RBT12 schedules, a review page."""
from __future__ import annotations

import io
from xml.sax.saxutils import escape
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph, Table, TableStyle
from .dre_charts import FONT, BOLD
from .dre_model import SUBTOTALS, PERCENT_ROWS, money, percentage, finite, month_label, JAN_SEP_METHOD

PAGE_W, PAGE_H = A4
LEFT, RIGHT, BOTTOM = 34, PAGE_W - 34, 87
WIDTH = RIGHT - LEFT
BURGUNDY, INK, MUTED = '#750207', '#24272C', '#62666D'

# One short caption per saved scenario, even if several months have the same warning.
PURCHASE_ICMS_NOTES = {
    'icms-purchase-review': 'Importações (CFOP 3xxx) entram no custo sem estimar crédito de ICMS ou antecipação nacional.',
    'icms-purchase-estimate': 'Sem UF do fornecedor, o modelo estima o crédito e a eventual antecipação pelo CFOP 1xxx ou 2xxx.',
    'icms-purchase-unresolved': 'Compras sem dados para estimar o ICMS ficam no custo sem crédito até a conferência.',
}

FORMATION_TITLE = 'OBSERVAÇÕES SOBRE A FORMAÇÃO DA RECEITA'
FORMATION_BODY = ('Nos cenários em que a CBS e o IBS são apurados por fora, a simulação mantém o preço final '
                  'cobrado do cliente. Para encontrar o valor do produto antes desses tributos, utiliza as alíquotas '
                  'efetivas de venda, já consideradas as reduções do cenário. Essa composição pode alterar as margens '
                  'e o resultado da DRE.')


def render_final_pdf(model, letterhead):
    stream = io.BytesIO()
    pdf = canvas.Canvas(stream, pagesize=A4, pageCompression=1)
    pdf.setTitle('Simulador Reforma Tributária - ' + str(model.company.get('name') or 'Empresa'))
    pdf.setAuthor('Maximum Contábil')
    regimes = model.regimes
    pages = 3 if model.rbt12_review else 2
    label_width = 205 if len(regimes) == 4 else 220
    column_width = (WIDTH - label_width) / len(regimes)

    def styled_text(value, size=8, bold=False, color=INK, align=0):
        style = ParagraphStyle('final', fontName=BOLD if bold else FONT, fontSize=size,
                               leading=size * 1.22, textColor=colors.HexColor(color), alignment=align)
        return Paragraph(escape(str(value)), style)

    def paragraph(value, x, top, width, size=8, bold=False, color=INK, align=0):
        item = styled_text(value, size, bold, color, align)
        _, height = item.wrap(width, PAGE_H)
        item.drawOn(pdf, x, top - height)
        return height

    def header(page, section):
        pdf.drawImage(letterhead, 0, 0, width=PAGE_W, height=PAGE_H)
        paragraph('SIMULADOR REFORMA TRIBUTÁRIA', LEFT, PAGE_H - 86, WIDTH, 17, True, BURGUNDY)
        top = PAGE_H - 115
        top -= paragraph(model.company.get('name') or 'Empresa', LEFT, top, WIDTH, 10.5, True) + 5
        identity = ' · '.join(value for value in [
            'Código ' + str(model.company['code']) if model.company.get('code') else '',
            'CNPJ ' + str(model.company['cnpj']) if model.company.get('cnpj') else '',
            'Cenário ' + str(model.year)] if value)
        top -= paragraph(identity, LEFT, top, WIDTH, 7.5, color=MUTED) + 4
        top -= paragraph(model.period_label + ' · ' + model.coverage, LEFT, top, WIDTH, 7.5, color=MUTED) + 12
        if model.rbt12_review and page < 3:
            top -= paragraph(model.simples_notice + ' Confira os meses ausentes na página 3.',
                             LEFT, top, WIDTH, 7.2, True, BURGUNDY) + 6
        partial = model.snapshot.get('partialData') or {}
        if partial.get('status') == 'INCOMPLETE':
            missing = ' e '.join({'fiscal': 'Fiscal', 'accounting': 'Contábil'}[sector]
                                for sector in partial.get('missingSectors', []) if sector in ('fiscal', 'accounting'))
            pending_fiscal = partial.get('fiscalDataUsed') is True and 'fiscal' in partial.get('missingSectors', [])
            caption = ('DRE com Fiscal pendente' + (' e sem Contábil concluído' if 'accounting' in partial.get('missingSectors', []) else '')) if pending_fiscal else 'DRE sem ' + missing
            top -= paragraph(caption, LEFT, top, WIDTH, 8, True, BURGUNDY) + 3
            top -= paragraph(partial.get('warning') or 'Resultado incompleto. Complete o setor pendente e gere novamente.',
                             LEFT, top, WIDTH, 7, color=BURGUNDY) + 8
        top -= paragraph(section, LEFT, top, WIDTH, 12, True, BURGUNDY) + 9
        pdf.setStrokeColor(colors.HexColor('#E2D9DA'))
        pdf.line(LEFT, 82, RIGHT, 82)
        paragraph('Maximum Contábil · Simulação gerencial · Valores em R$', LEFT, 75, WIDTH - 45, 6.8, color=MUTED)
        paragraph(f'{page} / {pages}', RIGHT - 35, 75, 35, 7.5, True, BURGUNDY, 2)
        return top

    def table(top, definitions, *, taxes=False, body_height=None):
        # Measure every label. The table never paginates and never clips rows.
        header_height = 28
        padding = 8
        value_width = column_width - 2 * padding
        font_size = 8.5 if taxes else 7.5

        def cell(item, x, y, width, height):
            _, text_height = item.wrap(width, PAGE_H)
            item.drawOn(pdf, x, y - (height + text_height) / 2)

        rows = []
        for key, label in definitions:
            inset = padding if key in SUBTOTALS else 14
            label_color = '#FFFFFF' if key == 'netProfit' else INK
            label_text = styled_text(label, font_size, key in SUBTOTALS, label_color)
            _, text_height = label_text.wrap(label_width - inset - padding, PAGE_H)
            height = max(22 if taxes else 15, text_height + (8 if taxes else 5))
            gap = 18 if taxes and key == 'grossAfterCosts' else 0
            rows.append((key, label_text, inset, height, gap))
        total_height = header_height + sum(height + gap for _, _, _, height, gap in rows)
        # Long company names and unusual values stay inside their assigned page.
        scale = min(1, body_height / total_height) if body_height else 1
        if scale < .74:
            raise ValueError('Identificação extensa demais para o relatório de duas páginas. Revise o cadastro da empresa.')
        pdf.saveState()
        pdf.translate(LEFT, top)
        pdf.scale(1, scale)
        pdf.setFillColor(colors.HexColor(BURGUNDY))
        pdf.rect(0, -header_height, WIDTH, header_height, stroke=0, fill=1)
        cell(styled_text('Impostos e indicadores' if taxes else 'Valores em R$', 8, True, '#FFFFFF'),
             padding, 0, label_width - 2 * padding, header_height)
        for index, regime in enumerate(regimes):
            cell(styled_text(regime['name'], 7.5, True, '#FFFFFF', 2),
                 label_width + index * column_width + padding, 0, value_width, header_height)
        cursor = -header_height
        for index, (key, label_text, inset, height, gap) in enumerate(rows):
            cursor -= gap
            subtotal = key in SUBTOTALS
            background = '#175348' if key == 'netProfit' else '#F2E8E9' if subtotal else '#F7F8FA' if index % 2 == 0 else '#FFFFFF'
            pdf.setFillColor(colors.HexColor(background))
            pdf.rect(0, cursor - height, WIDTH, height, stroke=0, fill=1)
            color = '#FFFFFF' if key == 'netProfit' else INK
            cell(label_text, inset, cursor, label_width - inset - padding, height)
            for number, regime in enumerate(regimes):
                value = model.tax_value(regime, key) if taxes else model.value(regime, key)
                displayed = '—' if not finite(value) else percentage(value, 2) if key in PERCENT_ROWS else money(value, False)
                if key == 'netProfit' and (not finite(value) or value < 0):
                    pdf.setFillColor(colors.HexColor('#59616E' if not finite(value) else '#842C40'))
                    pdf.rect(label_width + number * column_width, cursor - height, column_width, height, stroke=0, fill=1)
                amount_color = color if key == 'netProfit' else '#A12434' if finite(value) and value < 0 else INK
                font = BOLD if subtotal else FONT
                size = min(font_size, value_width / max(stringWidth(displayed, font, 1), 1))
                cell(styled_text(displayed, size, subtotal, amount_color, 2),
                     label_width + number * column_width + padding, cursor, value_width, height)
            cursor -= height
        pdf.restoreState()
        return top - total_height * scale

    definitions = [row for _, rows in model.sections() for row in rows]
    pdf.bookmarkPage('taxes')
    pdf.addOutlineEntry('Impostos e indicadores', 'taxes', 0)
    top = header(1, 'Impostos e indicadores')
    rates = model.tax_rates()
    if all(finite(rates[key]) for key in ('cbs', 'ibs', 'combined')):
        rate_text = ('CBS/IBS do cenário: ' + percentage(rates['combined'], 2) +
                     ' (CBS ' + percentage(rates['cbs'], 2) + ' + IBS ' + percentage(rates['ibs'], 2) + ')')
        if finite(rates['reduction']):
            rate_text += ' · ' + ('Sem redução' if rates['reduction'] == 0 else 'Redução de ' + percentage(rates['reduction'], 0))
        top -= paragraph(rate_text, LEFT, top, WIDTH, 8, color=MUTED) + 8
    fiscal_codes = {'icms-anticipation-partial', 'partial-fiscal-coverage'}
    if not model.managerial_rbt12:
        fiscal_codes.add('rbt12-partial-coverage')
    warning_codes = {w['code'] for w in model.result.get('warnings', [])
                     if isinstance(w, dict) and isinstance(w.get('code'), str)}
    settlement_note = ('A linha CBS/IBS (D - C) desconta do débito nas saídas o crédito integral das compras. '
                       'Valor negativo indica saldo credor gerencial.' if model.shared_purchase_credits else
                       'As linhas ICMS (D - C) e CBS/IBS (D - C) mostram os débitos sobre as saídas menos os créditos utilizados.')
    captions = [styled_text(settlement_note + ' Os percentuais usam a receita bruta de vendas e serviços '
                            'do período. O travessão (—) indica valor indisponível ou percentual sem receita positiva.',
                            7.2, color=MUTED)]
    if (model.generated_purchase_credits or model.applied_purchase_credits) and any(r['id'] == 'hybrid' for r in regimes):
        captions.append(styled_text('No Híbrido, a partilha de ICMS e ISS dentro do DAS pode gerar uma base de CBS/IBS '
                                    'diferente da do Presumido e do Real. Confira o débito e o crédito na mesma coluna.', 7.2, color=MUTED))
    assessment = model.result.get('incomeTaxAssessment') or {}
    if assessment.get('method') == JAN_SEP_METHOD and any(r['id'] in ('presumed', 'actual') for r in regimes):
        captions.append(styled_text('IRPJ e CSLL usam o acumulado das competências disponíveis de janeiro a setembro. '
                                    'Esta simulação gerencial não substitui a apuração fiscal trimestral.', 7.2, color=MUTED))
    if 'presumed-partial-history' in warning_codes and any(r['id'] == 'presumed' for r in regimes):
        captions.append(styled_text('Lucro Presumido estimado. O limite considera apenas o saldo comprovado dos '
                                    'trimestres anteriores. Confira os meses ausentes.', 7.2, True, BURGUNDY))
    real = next((r['dre'] for r in regimes if r['id'] == 'actual' and r.get('available') is True), None)
    if real and real.get('revenue', 0) > 0 and all(real.get(key) == 0 for key in (
            'salaries', 'benefits', 'payroll', 'administrative', 'rent', 'cards')):
        captions.append(styled_text('Despesas operacionais zeradas. Confira a base do IRPJ e da CSLL no Lucro Real.',
                                    7.2, color=BURGUNDY))
    purchase_notes = [note for code, note in PURCHASE_ICMS_NOTES.items() if code in warning_codes]
    if purchase_notes:
        captions.insert(0, styled_text('Compras com ICMS a conferir. ' + ' '.join(purchase_notes),
                                      7.2, True, BURGUNDY))
    if fiscal_codes & warning_codes:
        captions.append(styled_text('Estimativa parcial: há pendências de UF, cobertura fiscal ou RBT12. '
                                    'Confira os documentos na análise.', 6.3, color=BURGUNDY))
    pending = []
    for regime in regimes:
        if regime.get('available') is True:
            continue
        status = regime.get('status') or 'Cálculo pendente.'
        reason = status if len(status) <= 100 else 'Cálculo pendente. Confira os motivos por competência na análise.'
        pending.append(regime['name'] + ': ' + reason)
    if pending:
        captions.append(styled_text(' | '.join(pending), 6.3, color=BURGUNDY))
    schedule = model.rbt12_schedule
    reference_rows = schedule.get('rows', []) if isinstance(schedule, dict) else []
    startup_rows = [row for row in reference_rows if row.get('status') == 'CONFIRMED' and
                    row.get('method') in ('STARTUP_FIRST_MONTH', 'STARTUP_AVERAGE', 'STARTUP_FIRST_BAND')]
    if startup_rows and any(regime['id'] in ('pure', 'hybrid') for regime in regimes):
        openings = sorted({row['activityStartDate'] for row in startup_rows if row.get('activityStartDate')})
        startup_note = ('Início de atividade: ' + ', '.join('/'.join(value.split('-')[::-1]) for value in openings) + '. ') if openings else ''
        methods = {row.get('method') for row in startup_rows}
        if methods & {'STARTUP_FIRST_MONTH', 'STARTUP_AVERAGE'}:
            startup_note += 'RBT12 proporcionalizada nos meses iniciais de atividade. '
        if 'STARTUP_FIRST_BAND' in methods:
            startup_note += 'Primeira faixa nos dois primeiros meses de atividade a partir do PA 01/2027. '
        startup_note += 'Resolução CGSN 140/2018, art. 22. Memória por competência disponível na análise.'
        captions.append(styled_text(startup_note, 6.3, color=MUTED))

    formation_note = Table([
        [styled_text(FORMATION_TITLE, 9, True, BURGUNDY)],
        [styled_text(FORMATION_BODY, 8)],
    ], colWidths=[WIDTH], style=TableStyle([
        ('BOX', (0, 0), (-1, -1), .55, colors.HexColor('#E2D9DA')),
        ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor('#FCF9F9')),
        ('TOPPADDING', (0, 0), (-1, -1), 0), ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('TOPPADDING', (0, 0), (0, 0), 8), ('BOTTOMPADDING', (0, -1), (0, -1), 8),
        ('LEFTPADDING', (0, 0), (-1, -1), 10), ('RIGHTPADDING', (0, 0), (-1, -1), 10),
    ]))
    _, box_height = formation_note.wrap(WIDTH, PAGE_H)
    caption_heights = [caption.wrap(WIDTH, PAGE_H)[1] for caption in captions]
    table_bottom = BOTTOM + box_height + 8 + sum(height + 4 for height in caption_heights) + 7
    cursor = table(top, model.tax_rows(), taxes=True, body_height=top - table_bottom) - 7
    for caption, height in zip(captions, caption_heights):
        caption.drawOn(pdf, LEFT, cursor - height)
        cursor -= height + 4
    formation_note.drawOn(pdf, LEFT, BOTTOM)
    pdf.showPage()
    pdf.bookmarkPage('dre')
    pdf.addOutlineEntry('DRE - Consolidado', 'dre', 0)
    top = header(2, 'Demonstração do Resultado · DRE - Consolidado')
    if model.shared_purchase_credits:
        credit_note = ('O crédito de CBS e IBS é o mesmo no Híbrido, no Presumido e no Real. '
                       'Por grupo de fornecedores, a base é (compras elegíveis − ICMS dessas compras) ÷ '
                       '(1 + alíquota de CBS + alíquota de IBS). Cada alíquota incide sobre essa base. '
                       'Para conferir a página 1, subtraia o crédito do débito em valor absoluto na mesma coluna. '
                       'A linha Outras despesas inclui o aluguel.')
    elif model.generated_purchase_credits:
        credit_note = ('Nesta emissão anterior, o custo considera o crédito gerado nas compras e o imposto considera '
                       'o crédito utilizado. Gere uma nova DRE para aplicar o critério atual.')
    else:
        credit_note = ('Apenas o crédito utilizado de CBS e IBS reduz o custo das compras. Para conferir a página 1, '
                       'subtraia esse crédito do débito em valor absoluto na mesma coluna.')
    statement_notes = [
        styled_text('A receita bruta reúne as vendas e os serviços do período, com as devoluções já consideradas '
                    'na origem. As deduções reduzem a receita. ' + credit_note, 7.2, color=MUTED),
        styled_text('O resultado financeiro corresponde às receitas financeiras menos as despesas financeiras. '
                    'O INSS reúne os encargos de folha registrados na simulação. O resultado líquido já considera '
                    'o IRPJ e a CSLL do período. O travessão (—) indica valor indisponível.', 7.2, color=MUTED),
    ]
    note_heights = [note.wrap(WIDTH, PAGE_H)[1] for note in statement_notes]
    table_bottom = BOTTOM + sum(note_heights) + 4 + 10
    cursor = table(top, definitions, body_height=top - table_bottom) - 10
    for note, height in zip(statement_notes, note_heights):
        note.drawOn(pdf, LEFT, cursor - height)
        cursor -= height + 4
    pdf.showPage()
    if model.rbt12_review:
        title = 'Simples Nacional · Conferência da RBT12'
        pdf.bookmarkPage('rbt12')
        pdf.addOutlineEntry(title, 'rbt12', 0)
        top = header(3, title)
        top -= paragraph('A tabela mostra os períodos de apuração (PA) com histórico incompleto. ' + model.simples_basis_note,
                         LEFT, top, WIDTH, 8) + 10
        rows = [[styled_text(label, 7.5, True, '#FFFFFF', 2 if index == 1 else 0)
                 for index, label in enumerate(('PA', 'Referência (R$)', 'Base utilizada', 'Meses ausentes na janela'))]]
        for month, (basis, value, missing) in model.rbt12_review.items():
            rows.append([styled_text(month_label(month, True), 7.5, True),
                         styled_text(money(value, False) if value is not None else '—', 7.5, align=2),
                         styled_text(basis, 7.5), styled_text(missing, 7.5)])
        review = Table(rows, colWidths=[60, 95, 140, WIDTH - 295], style=TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor(BURGUNDY)),
            ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.HexColor('#F7F8FA'), colors.white]),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING', (0, 0), (-1, -1), 6), ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
        ]))
        _, height = review.wrap(WIDTH, PAGE_H)
        top -= height
        review.drawOn(pdf, LEFT, top)
        paragraph('As referências são gerenciais. Confira o histórico antes da apuração fiscal.',
                  LEFT, top - 12, WIDTH, 8, True, BURGUNDY)
        pdf.showPage()
    pdf.save()
    return stream.getvalue()
