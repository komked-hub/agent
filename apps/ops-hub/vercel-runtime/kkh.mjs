import { currentHouse } from './house-refresh.mjs';
import { createHash } from 'node:crypto';
import { googleAuth } from './bindings.mjs';
import { digest, HouseError, parseBook, planChange, readRanges, creationKey, planCreation, confirmCreation, kkhDashboardSheetId, parseHouseDashboard } from './kkh-model.mjs';

// The link to the response workbook is private. Never resolve a different file by title alone.
const pin = '5096ee6335de1000d0e2f2443066e5ddedd3ea5528cd28732362da221dfbbe6b';
const pinned = id => typeof id === 'string' && createHash('sha256').update(id).digest('hex') === pin;
const sourceKey = 'kkh-source';
const drive = 'https://www.googleapis.com/drive/v3/files';
const sheets = 'https://sheets.googleapis.com/v4/spreadsheets/';
const fields = 'sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,dataValidation,effectiveFormat(numberFormat),chipRuns(startIndex)))))';
const occupancyHeaders = ['입주자', '입주일', '재계약 기간', '퇴주일', '월세납부 안내 카톡'];
const canAccessHouse = identity => identity?.id && identity.approved !== false && ['admin', 'member'].includes(identity.role);

// A dedicated service account must never change the identity used by other modules.
export function houseGoogle(shared, env = process.env) {
  const raw = env.GOOGLE_KKH_SERVICE_ACCOUNT_JSON?.trim();
  return raw ? serviceAccountGoogle(raw) : shared;
}

function serviceAccountGoogle(raw) {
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

async function readHouseSheet(request, identity, google, gateway, gridRange, project, authenticate) {
  if (!canAccessHouse(identity)) return Response.json({ error: 'forbidden' }, { status: 403 });
  if (request.method !== 'GET') return Response.json({ error: 'method_not_allowed' }, { status: 405 });

  try {
    if (process.env.KKH_VIEW_SNAPSHOT || process.env.KKH_REFRESH_SECRET) {
      const view = gridRange.sheetId === kkhDashboardSheetId ? 'dashboard' : 'occupancy';
      return Response.json(await currentHouse(view));
    }
    const dedicated = process.env.GOOGLE_KKH_OCCUPANCY_SERVICE_ACCOUNT_JSON?.trim();
    google = dedicated ? serviceAccountGoogle(dedicated) : houseGoogle(google);
    if (!google) throw new HouseError('google_missing', 503);
    const auth = authenticate(google, [
      'https://www.googleapis.com/auth/spreadsheets.readonly',
      'https://www.googleapis.com/auth/drive.metadata.readonly',
    ]);
    const id = await resolveSource(auth, gateway);
    const { data } = await auth.request({
      url: sheets + id + '/values:batchGetByDataFilter',
      method: 'POST',
      data: {
        dataFilters: [{ gridRange }],
        valueRenderOption: 'FORMATTED_VALUE',
      },
      timeout: 8000,
    });
    return Response.json(project(data.valueRanges?.[0]?.valueRange?.values ?? []));
  } catch (err) {
    const status = err.response?.status;
    let failure = err instanceof HouseError ? err : new HouseError('source_failed', 502);
    if (status === 401) failure = new HouseError('google_auth', 503);
    else if (status === 403 || status === 404) failure = new HouseError('no_access', 403);
    return Response.json({ error: failure.message }, { status: failure.status });
  }
}

function occupancyRows([header, ...values]) {
  if (header && occupancyHeaders.some((label, index) => header[index + 1]?.trim() !== label)) {
    throw new HouseError('schema_changed', 409);
  }
  const rows = values
    .map(row => Array.from({ length: 6 }, (_, index) => String(row[index] ?? '')))
    .filter(row => row.some(cell => cell.trim()));
  return { rows };
}

export function houseOccupancyRoute(request, identity, google, gateway, authenticate = googleAuth) {
  const range = { sheetId: 1615951866, startColumnIndex: 0, endColumnIndex: 6 };
  return readHouseSheet(request, identity, google, gateway, range, occupancyRows, authenticate);
}

export function houseDashboardRoute(request, identity, google, gateway, authenticate = googleAuth) {
  const range = { sheetId: kkhDashboardSheetId, endColumnIndex: 25 };
  return readHouseSheet(request, identity, google, gateway, range, parseHouseDashboard, authenticate);
}

async function lookupCreation(auth, id, requestId) {
  const { metadataId } = creationKey(requestId);
  try {
    const url = sheets + id + '/developerMetadata/' + metadataId;
    return (await auth.request({url, timeout:6000})).data;
  } catch (err) {
    if (err.response?.status === 404) return null;
    throw err;
  }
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
  if (!['connect','update','create'].includes(body?.action)) throw new HouseError('invalid');
  return body;
}

export async function houseRoute(request, identity, google, gateway, authenticate = googleAuth) {
  const admin = identity?.role === 'admin';
  let job, attempted = false;
  const mark = state => { if (job) console.info('kkh', { job, state }); };
  try {
    if (!canAccessHouse(identity)) throw new HouseError('forbidden',403);
    if (process.env.KKH_VIEW_SNAPSHOT || process.env.KKH_REFRESH_SECRET) {
      if (request.method !== 'GET') throw new HouseError('snapshot',405);
      return Response.json(await currentHouse('operations'));
    }
    const body = await input(request);
    if (body?.action === 'connect' && !admin) throw new HouseError('forbidden',403);
    google = houseGoogle(google);
    if (!google) throw new HouseError('google_missing',503);
    const creating = body?.action === 'create';
    const writing = creating || body?.action === 'update';
    if (process.env.KKH_READ_ONLY === '1' && writing) throw new HouseError('paused',403);
    const auth = authenticate(google, ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive.metadata.readonly']);
    if (body) {
      job = digest([identity.id, body]);
      mark('checking');
    }
    const id = await resolveSource(auth, gateway, body);
    const prior = creating ? await lookupCreation(auth,id,body.requestId) : null;
    let createdId;
    const [book, writable] = await Promise.all([readBook(auth, id), canEdit(auth, id)]);
    let data = book.data;
    if (body?.action === 'connect') {
      if (process.env.GOOGLE_KKH_SPREADSHEET_ID && !pinned(process.env.GOOGLE_KKH_SPREADSHEET_ID.trim())) throw new HouseError('wrong_file',503);
      await gateway.db.prepare('', 'layout:add').bind(sourceKey, JSON.stringify({ spreadsheetId:id }), Date.now(), identity.id).run();
    } else if (writing) {
      if (writable === false) throw new HouseError('read_only',403);
      const plan = creating ? planCreation(book,body,prior) : null;
      const requests = creating ? plan.requests : planChange(book, body);
      let current = book;
      if (requests.length) {
        mark('writing');
        attempted = true;
        await auth.request({ url: sheets + id + ':batchUpdate', method: 'POST', data: {requests}, retry:false, timeout:12000 });
        mark('verifying');
        current = await readBook(auth, id);
        data = current.data;
      }
      if (creating) createdId = confirmCreation(current,plan);
      else if (requests.length) {
        const result = data.records.find(r => r.id === body.id);
        if (!result || Object.entries(body.changes).some(([k,v]) => result[k] !== v)) throw new HouseError('unconfirmed',409);
      }
    }
    mark('confirmed');
    return Response.json({ ...data, createdId, readOnly: process.env.KKH_READ_ONLY === '1' ? 'paused' : writable === false ? 'read_only' : null });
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
