"""Two fixed pages, using only the authorized and reconciled saved snapshot."""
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
from .dre_model import SUBTOTALS, PERCENT_ROWS, money, percentage, finite

PAGE_W, PAGE_H = A4
LEFT, RIGHT, BOTTOM = 34, PAGE_W - 34, 87
WIDTH = RIGHT - LEFT
BURGUNDY, INK, MUTED = '#750207', '#24272C', '#62666D'

FORMATION_TITLE = 'OBSERVAÇÕES SOBRE A FORMAÇÃO DA RECEITA'
FORMATION_BODY = ('Para manter o valor final de venda, a simulação reduz proporcionalmente o preço dos produtos e '
                  'inclui IBS e CBS por fora, sem aumentar o total cobrado do cliente. Assim, a composição da receita '
                  'é alterada e eventuais diferenças tributárias impactam margens e resultado.')
FORMATION_FORMULA = 'Fórmula gerencial: novo valor do produto = preço final atual ÷ (1 + alíquota CBS + alíquota IBS).'


def render_final_pdf(model, letterhead):
    stream = io.BytesIO()
    pdf = canvas.Canvas(stream, pagesize=A4, pageCompression=1)
    pdf.setTitle('Simulador Reforma Tributária - ' + str(model.company.get('name') or 'Empresa'))
    pdf.setAuthor('Maximum Contábil')
    regimes = model.regimes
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
        paragraph(f'{page} / 2', RIGHT - 35, 75, 35, 7.5, True, BURGUNDY, 2)
        return top

    def table(top, definitions, *, taxes=False, body_height=None):
        # Measure every label. The table never paginates and never clips rows.
        header_height = 30
        rows = []
        for key, label in definitions:
            style = ParagraphStyle('measure', fontName=BOLD if key in SUBTOTALS else FONT,
                                   fontSize=8.5 if taxes else 7.5, leading=10.5 if taxes else 9.2)
            _, height = Paragraph(escape(label), style).wrap(label_width - 14, PAGE_H)
            rows.append((key, label, max(22 if taxes else 15, height + (8 if taxes else 5)), 18 if taxes and key == 'grossAfterCosts' else 0))
        total_height = header_height + sum(height + gap for _, _, height, gap in rows)
        # Long company names and unusual values stay inside their assigned page.
        scale = min(1, body_height / total_height) if body_height else 1
        if scale < .74:
            raise ValueError('Identificação extensa demais para o relatório de duas páginas. Revise o cadastro da empresa.')
        pdf.saveState()
        pdf.translate(LEFT, top)
        pdf.scale(1, scale)
        pdf.setFillColor(colors.HexColor(BURGUNDY))
        pdf.rect(0, -header_height, WIDTH, header_height, stroke=0, fill=1)
        paragraph('Impostos e indicadores' if taxes else 'Valores em R$', 8, -7, label_width - 16, 8, True, '#FFFFFF')
        for index, regime in enumerate(regimes):
            paragraph(regime['name'], label_width + index * column_width + 5, -5,
                      column_width - 10, 7.5, True, '#FFFFFF', 2)
        cursor = -header_height
        for index, (key, label, height, gap) in enumerate(rows):
            cursor -= gap
            subtotal = key in SUBTOTALS
            background = '#175348' if key == 'netProfit' else '#F2E8E9' if subtotal else '#F7F8FA' if index % 2 == 0 else '#FFFFFF'
            pdf.setFillColor(colors.HexColor(background))
            pdf.rect(0, cursor - height, WIDTH, height, stroke=0, fill=1)
            color = '#FFFFFF' if key == 'netProfit' else INK
            paragraph(label, 8 if subtotal else 14, cursor - (5 if taxes else 3), label_width - 22, 8.5 if taxes else 7.5, subtotal, color)
            for number, regime in enumerate(regimes):
                value = model.tax_value(regime, key) if taxes else model.value(regime, key)
                displayed = '—' if not finite(value) else percentage(value, 2) if key in PERCENT_ROWS else money(value, False)
                if key == 'netProfit' and (not finite(value) or value < 0):
                    pdf.setFillColor(colors.HexColor('#59616E' if not finite(value) else '#842C40'))
                    pdf.rect(label_width + number * column_width, cursor - height, column_width, height, stroke=0, fill=1)
                amount_color = color if key == 'netProfit' else '#A12434' if finite(value) and value < 0 else INK
                font = BOLD if subtotal else FONT
                size = min(8.5 if taxes else 7.7, (column_width - 12) / max(stringWidth(displayed, font, 1), 1))
                pdf.setFont(font, size)
                pdf.setFillColor(colors.HexColor(amount_color))
                pdf.drawRightString(label_width + (number + 1) * column_width - 6, cursor - (height + size) / 2 + 1, displayed)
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
    hybrid_base = next((entry for entry in model.memory() if entry.get('id') == 'hybrid.dasBase'
                        and entry.get('unit') == 'currency' and finite(entry.get('value')) and entry['value'] >= 0
                        and entry.get('formula')), None)
    if hybrid_base:
        formula = f"A base do DAS do Simples Híbrido no período foi de {money(hybrid_base['value'])}. {hybrid_base['formula']}"
        top -= paragraph(formula, LEFT, top, WIDTH, 7, color=MUTED) + 4
    fiscal_warning = next((w for w in model.result.get('warnings', []) if isinstance(w, dict) and w.get('code') in ('icms-anticipation-partial', 'partial-fiscal-coverage', 'rbt12-partial-coverage')), None)
    captions = [styled_text('D = Débito; C = Crédito. Tributos líquidos dos créditos utilizados. '
                            'Percentuais sobre a receita bruta de serviços e vendas; sem receita positiva, '
                            'não se aplica. — indica valor indisponível.', 6.8, color=MUTED)]
    if fiscal_warning:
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

    formation_note = Table([[[
        styled_text(FORMATION_TITLE, 8.5, True, BURGUNDY),
        styled_text(FORMATION_BODY, 7.5),
        styled_text(FORMATION_FORMULA, 7.5),
    ]]], colWidths=[WIDTH], style=TableStyle([
        ('BOX', (0, 0), (-1, -1), .55, colors.HexColor('#E2D9DA')),
        ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor('#FCF9F9')),
        ('TOPPADDING', (0, 0), (-1, -1), 6), ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
        ('LEFTPADDING', (0, 0), (-1, -1), 8), ('RIGHTPADDING', (0, 0), (-1, -1), 8),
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
    top = table(top, definitions, body_height=top - BOTTOM - 64)
    paragraph('Receita bruta = serviços + vendas utilizados no cenário, com devoluções já tratadas na origem. '
              'Deduções negativas e créditos utilizados positivos. Resultado financeiro = receitas menos despesas financeiras. '
              'INSS representa os encargos de folha capturados, sem discriminação das parcelas. IRPJ e CSLL são finais. — indica indisponível.', LEFT, top - 10, WIDTH, 6.8, color=MUTED)
    pdf.showPage()
    pdf.save()
    return stream.getvalue()
