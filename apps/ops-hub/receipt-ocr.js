import Tesseract from '/ops-assets/ocr/tesseract.esm.min.js';

const assetPath = '/ops-assets/ocr';

function dateIn(text) {
  const match = text.match(/\b((?:19|20)\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\b/);
  if (!match) return '';
  const value = [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : '';
}

export function receiptCandidates(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const merchant = lines.map(line => line.match(/^(?:상\s*호(?:명)?|가맹점(?:명)?|판매자|merchant)\s*[:：]?\s*(.+)$/i)?.[1]).find(Boolean);
  const dated = lines.find(line => /결제\s*일|거래\s*일|발행\s*일|승인\s*일|date/i.test(line) && dateIn(line));
  const total = lines.map(line => line.match(/(?:총\s*(?:액|계|금액)|합\s*계|결제\s*금액|승인\s*금액|받을\s*금액|^total)\s*[:：₩]?\s*([\d,]+)\s*(?:원|KRW)?\s*$/i)?.[1]).find(Boolean);
  const businessId = text.match(/\b\d{3}\s*-\s*\d{2}\s*-\s*\d{5}\b/)?.[0]?.replace(/\s/g, '');
  return [
    ['상호 후보', merchant], ['결제일 후보', dated ? dateIn(dated) : dateIn(text)],
    ['합계 후보', total ? total + '원' : ''], ['사업자등록번호 후보', businessId],
  ].filter(([, value]) => value);
}

export async function recognizeReceipt(file, signal, onProgress) {
  const worker = await Tesseract.createWorker(['kor', 'eng'], 1, {
    workerPath: assetPath + '/worker.min.js',
    corePath: assetPath + '/tesseract-core-lstm.wasm.js',
    langPath: assetPath,
    workerBlobURL: false,
    logger: event => {
      if (!signal.aborted && event.status === 'recognizing text') onProgress(Math.round(event.progress * 100));
    },
    errorHandler: () => {},
  });
  let abort;
  const cancelled = new Promise((_, reject) => { abort = () => reject(signal.reason); });
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const { data } = await Promise.race([worker.recognize(file), cancelled]);
    const text = data.text.trim();
    return { text, candidates: receiptCandidates(text) };
  } finally {
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}
