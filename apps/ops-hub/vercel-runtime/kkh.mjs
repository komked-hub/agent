import { createHash } from 'node:crypto';
import { googleAuth } from './bindings.mjs';
import { digest, HouseError, parseBook, planChange, readRanges } from './kkh-model.mjs';

// The link to the response workbook is private. Never resolve a different file by title alone.
const pin = '5096ee6335de1000d0e2f2443066e5ddedd3ea5528cd28732362da221dfbbe6b';
const pinned = id => typeof id === 'string' && createHash('sha256').update(id).digest('hex') === pin;
const sourceKey = 'kkh-source';
const drive = 'https://www.googleapis.com/drive/v3/files';
const sheets = 'https://sheets.googleapis.com/v4/spreadsheets/';
const fields = 'sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,dataValidation,effectiveFormat(numberFormat),chipRuns(startIndex)))))';

// A dedicated service account must never change the identity used by other modules.
export function houseGoogle(shared, env = process.env) {
  const raw = env.GOOGLE_KKH_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return shared;
  let account;
  try { account = JSON.parse(raw); } catch {}
  if (account?.type !== 'service_account' || typeof account.client_email !== 'string' ||
      !account.client_email.endsWith('.gserviceaccount.com') || typeof account.private_key !== 'string' ||
      !account.private_key.includes('BEGIN PRIVATE KEY')) throw new HouseError('google_auth',503);
  return { sheets: {client_email:account.client_email, private_key:account.private_key} };
}

async function resolveSource(auth, gateway, body) {
  if (body?.action === 'connect') {
    const id = String(body.source).trim().match(/^(?:https:\/\/docs\.google\.com\/spreadsheets\/d\/)?([\w-]+)(?:[/?#].*)?$/)?.[1];
    if (!pinned(id)) throw new HouseError('wrong_file');
    return id;
  }
  const configured = process.env.GOOGLE_KKH_SPREADSHEET_ID?.trim();
  if (configured) {
    if (!pinned(configured)) throw new HouseError('wrong_file',503);
    return configured;
  }
  const { results } = await gateway.db.prepare('', 'layout:list').all();
  const saved = results.find(row => row.page === sourceKey);
  if (saved) {
    const id = JSON.parse(saved.settings).spreadsheetId;
    if (!pinned(id)) throw new HouseError('wrong_file',503);
    return id;
  }
  const url = new URL(drive);
  url.searchParams.set('q', "trashed = false and mimeType = 'application/vnd.google-apps.spreadsheet' and name contains '📕[KKH]'");
  url.searchParams.set('fields', 'files(id)');
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('includeItemsFromAllDrives', 'true');
  try {
    const { data } = await auth.request({ url, timeout: 7000 });
    const file = data.files.find(f => pinned(f.id));
    if (file) return file.id;
  } catch (err) {
    if (err.response?.status !== 403) throw err;
  }
  throw new HouseError('setup',503);
}

async function readBook(auth, id) {
  const url = new URL(sheets + id);
  url.searchParams.set('fields', 'sheets(properties(sheetId,title,gridProperties(rowCount)))');
  const meta = await auth.request({ url: url.href, timeout: 8000 });
  const ranges = readRanges(meta.data.sheets.map(s => s.properties));
  url.searchParams.set('fields', fields);
  for (const range of ranges) url.searchParams.append('ranges', range);
  const { data } = await auth.request({ url: url.href, timeout: 15000 });
  return parseBook(data.sheets);
}

async function canEdit(auth, id) {
  try {
    const url = drive + '/' + id + '?supportsAllDrives=true&fields=capabilities(canEdit)';
    const { data } = await auth.request({ url, timeout: 5500 });
    return data.capabilities?.canEdit ?? null;
  } catch {
    // Sheets-only OAuth can update the file even if Drive metadata is unavailable.
    return null;
  }
}

async function input(request) {
  if (request.method === 'GET') return null;
  if (request.method !== 'POST') throw new HouseError('method_not_allowed',405);
  if (request.headers.get('origin') !== new URL(request.url).origin) throw new HouseError('invalid_origin',403);
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '') ||
      Number(request.headers.get('content-length')) > 4096) throw new HouseError('invalid');
  const raw = await request.text();
  if (raw.length > 4096) throw new HouseError('invalid');
  let body;
  try { body = JSON.parse(raw); } catch {}
  if (!['connect','update'].includes(body?.action)) throw new HouseError('invalid');
  return body;
}

export async function houseRoute(request, identity, google, gateway, authenticate = googleAuth) {
  const admin = identity?.role === 'admin';
  let job, attempted = false;
  const mark = state => { if (job) console.info('kkh', { job, state }); };
  try {
    if (!identity?.id || identity.approved === false || (!admin && identity.role !== 'member')) throw new HouseError('forbidden',403);
    const body = await input(request);
    if (body?.action === 'connect' && !admin) throw new HouseError('forbidden',403);
    google = houseGoogle(google);
    if (!google) throw new HouseError('google_missing',503);
    if (process.env.KKH_READ_ONLY === '1' && body?.action === 'update') throw new HouseError('paused',403);
    const auth = authenticate(google, ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive.metadata.readonly']);
    if (body) {
      job = digest([identity.id, body]);
      mark('checking');
    }
    const id = await resolveSource(auth, gateway, body);
    const [book, writable] = await Promise.all([readBook(auth, id), canEdit(auth, id)]);
    let data = book.data;
    if (body?.action === 'connect') {
      if (process.env.GOOGLE_KKH_SPREADSHEET_ID && !pinned(process.env.GOOGLE_KKH_SPREADSHEET_ID.trim())) throw new HouseError('wrong_file',503);
      await gateway.db.prepare('', 'layout:add').bind(sourceKey, JSON.stringify({ spreadsheetId:id }), Date.now(), identity.id).run();
    } else if (body?.action === 'update') {
      if (writable === false) throw new HouseError('read_only',403);
      const requests = planChange(book, body);
      if (requests.length) {
        mark('writing');
        attempted = true;
        await auth.request({ url: sheets + id + ':batchUpdate', method: 'POST', data: {requests}, retry:false, timeout:12000 });
        mark('verifying');
        data = (await readBook(auth, id)).data;
        const result = data.records.find(r => r.id === body.id);
        if (!result || Object.entries(body.changes).some(([k,v]) => result[k] !== v)) throw new HouseError('unconfirmed',409);
      }
    }
    mark('confirmed');
    return Response.json({ ...data, readOnly: process.env.KKH_READ_ONLY === '1' ? 'paused' : writable === false ? 'read_only' : null });
  } catch (err) {
    const status = err.response?.status;
    let failure = err instanceof HouseError ? err : new HouseError('source_failed',502);
    if (status === 401) failure = new HouseError('google_auth',503);
    else if (status === 403 || status === 404) failure = new HouseError(attempted ? 'write_forbidden' : 'no_access',403);
    else if (status === 400 && attempted) failure = new HouseError('write_rejected',400);
    else if (attempted) failure = new HouseError('unconfirmed',502);
    mark(failure.message === 'unconfirmed' ? 'unconfirmed' : 'failed');
    return Response.json({ error: failure.message, setup: admin && failure.message === 'setup' }, {status:failure.status});
  }
}
