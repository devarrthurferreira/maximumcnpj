/* Only approved report fields leave this worker; the source file stays local. */
let book, source, csvSource;
const PREVIEW_ROWS = 21;
const BATCH_SIZE = 5000;

// Dense SheetJS sheets avoid millions of string keys. Keep only a bounded window
// of rows in raw form, preserving absolute coordinates and formatted documents.
function sheetSource(name, limits, previewOnly = false) {
  const sheet = book.Sheets[name];
  if (!sheet) throw new Error('Aba não encontrada.');
  const full = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1');
  if (!previewOnly && (full.e.r >= limits.FISCAL_MAX_ROWS + PREVIEW_ROWS || full.e.c >= limits.MAX_COLUMNS))
    throw new Error(`Aba acima do limite de ${limits.FISCAL_MAX_ROWS.toLocaleString('pt-BR')} linhas de dados ou ${limits.MAX_COLUMNS} colunas.`);
  const lastRow = previewOnly ? Math.min(PREVIEW_ROWS - 1,full.e.r) : full.e.r;
  const lastColumn = Math.min(limits.MAX_COLUMNS - 1,full.e.c);
  function* records() {
    const dense = sheet['!data'];
    for (let r=0; r<=lastRow; r++) {
      const row = Array(lastColumn+1).fill('');
      for (let c=0; c<=lastColumn; c++) {
        const cell = dense ? dense[r]?.[c] : sheet[XLSX.utils.encode_cell({r,c})];
        if (!cell) continue;
        if (cell.f) row[c] = '[FORMULA_NAO_SUPORTADA]';
        else if (c===0 && cell.t==='n' && cell.w && !/[eE][+-]/.test(cell.w)) row[c]=cell.w;
        else if (cell.t!=='e' && cell.t!=='z') row[c]=cell.v ?? '';
      }
      yield {row,sourceLine:r+1};
    }
  }
  return {records,total:lastRow+1};
}

function preview(input, countAll = false) {
  const rows=[];
  let total=0;
  for (const {row} of input.records()) {
    total++;
    if (rows.length < PREVIEW_ROWS) rows.push(row);
    if (!countAll && rows.length===PREVIEW_ROWS) break;
  }
  return {rows,total:input.total ?? total};
}

async function validate(parser, data, selected, headers, model) {
  const header=Number(selected.header);
  const checkCompany=data.automatic ? model.purchaseCompanyCheck(headers[header],data.companyCode) : null;
  const review=parser.parsePurchaseMatrix(headers,header,{
    type:data.reportType || data.type || 'PURCHASES', calculationVersion:data.calculationVersion || 'NET_V2',
    companyCode:data.companyCode, issuerUf:data.issuerUf, difalVersion:data.difalVersion,
    operationVersion:data.operationVersion, anticipationVersion:data.anticipationVersion,
    ...(csvSource ? {sourceFormat:'CSV', delimiter:csvSource.delimiter, recoverDescriptionSeparators:true} : {}),
    records:source.records, checkCompany, uploadOnly:true,
    onProgress:count=>self.postMessage({type:'progress',count})
  });
  if (data.automatic) book = source = csvSource = null;
  // Each clone is bounded. Send manual previews by the same path as guided imports.
  const {rows,...summary}=review;
  const {estimatePayloadBytes}=await import('./import-payload-size.js?fiscal=0.77.18-1m');
  let uploadBytes=0;
  for (let offset=0; offset<rows.length; offset+=BATCH_SIZE) {
    const batch=rows.slice(offset,offset+BATCH_SIZE);
    uploadBytes+=estimatePayloadBytes(batch);
    self.postMessage({type:'rowBatch',offset,batch});
    rows.fill(null,offset,offset+batch.length);
  }
  self.postMessage({type:'validated',automatic:!!data.automatic,sheet:selected.name,header,...summary,uploadBytes,rowCount:rows.length});
}

self.onmessage = async ({data}) => {
  try {
    const [parser,D,model] = await Promise.all([
      import('./purchase-parser.js?fiscal=0.77.18-1m'),import('./domain.js?fiscal=0.77.18-1m'),import('./purchase-model.js?fiscal=0.77.18-1m')
    ]);
    if (data.action === 'open') {
      D.assertFiscalReportSize(data.buffer.byteLength);
      if (/\.csv$/i.test(data.name)) {
        book = null;
        source = csvSource = parser.openPurchaseCsv(data.buffer,data.encoding);
        if (!data.automatic) self.postMessage({type:'sheets', sheets:['CSV'], encoding:source.encoding});
      } else if (/\.xlsx?$/i.test(data.name)) {
        source = csvSource = null;
        if (/\.xlsx$/i.test(data.name)) D.inspectXlsxZip(data.buffer, true);
        if (!self.XLSX) importScripts('/vendor/xlsx.full.min.js');
        book=XLSX.read(data.buffer,{type:'array',dense:true,cellFormula:true,cellDates:false,cellHTML:false,sheetRows:D.FISCAL_MAX_ROWS+PREVIEW_ROWS+1});
        if (!data.automatic) self.postMessage({type:'sheets', sheets:book.SheetNames});
      } else throw new Error('Use um arquivo CSV, XLSX ou XLS.');
      data.buffer=null;
      if (data.automatic) {
        const options = {type:data.reportType || 'PURCHASES', calculationVersion:data.calculationVersion || 'NET_V2'};
        const candidates = book
          ? book.SheetNames.flatMap(name => model.purchaseModelHeaders(preview(sheetSource(name,D,true)).rows,options).map(header=>({name,header})))
          : model.purchaseModelHeaders(preview(source).rows,options).map(header=>({name:'CSV',header}));
        const selected=model.uniquePurchaseModel(candidates);
        if (book) source=sheetSource(selected.name,D);
        await validate(parser,data,selected,preview(source).rows,model);
      }
    }
    if (data.action === 'sheet') {
      if (book) source=sheetSource(data.name,D);
      self.postMessage({type:'preview',...preview(source,!!csvSource),encoding:source.encoding});
    }
    if (data.action === 'validate') await validate(parser,data,data,preview(source).rows,model);
  } catch (error) { self.postMessage({type:'error', message:error.message || 'Não foi possível ler o relatório.'}); }
};
