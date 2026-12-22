const encoder = new TextEncoder();

function rowBytes(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('Cada linha do arquivo deve ser um objeto.');
  const serialized = JSON.stringify(row);
  if (typeof serialized !== 'string' || !serialized.startsWith('{')) throw new TypeError('A linha do arquivo não pode ser serializada como objeto.');
  return encoder.encode(serialized).byteLength + 1;
}

/** Match the server's per-row JSON byte count without serializing the whole file. */
export function estimatePayloadBytes(rows) {
  if (!Array.isArray(rows)) throw new TypeError('As linhas do arquivo devem formar uma lista.');
  let bytes = 0;
  for (const row of rows) {
    bytes += rowBytes(row);
    if (!Number.isSafeInteger(bytes)) throw new RangeError('O arquivo excede o tamanho permitido para medição.');
  }
  return bytes;
}

/** Keep old offsets stable on retry. Only packed jobs can accept wider batches. */
export function nextFiscalOffset(rows, offset, job) {
  const packed = job?.lineFormat === 'FISCAL_DEFLATE_V1';
  const end = Math.min(rows.length,offset+(packed ? 2000 : 250));
  if (!packed) return end;
  // The envelope and JSON array brackets must fit in the 2.5 MiB request budget.
  let bytes = 64;
  for (let index=offset; index<end; index++) {
    bytes += rowBytes(rows[index]);
    if (bytes > 2.5 * 1024 * 1024) {
      if (index === offset) throw new Error('Uma linha excede o tamanho de envio permitido.');
      return index;
    }
  }
  return end;
}
