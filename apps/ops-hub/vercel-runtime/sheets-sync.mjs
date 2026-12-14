import { googleAuth } from './bindings.mjs';

const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets/';
const CACHE_TTL_MS = 3 * 60 * 1000;
const cache = new Map();

export const SHEET_SOURCES = Object.freeze({
  donors: {
    label: '후원자 주소록',
    envId: 'GOOGLE_DONORS_SPREADSHEET_ID',
    envTab: 'GOOGLE_DONORS_SHEET_TAB',
    adminOrLeaderOnly: true,
  },
  donations: {
    label: '후원자 및 후원 내역',
    envId: 'GOOGLE_DONATIONS_SPREADSHEET_ID',
    envTab: 'GOOGLE_DONATIONS_SHEET_TAB',
    adminOrLeaderOnly: true,
  },
  finance: {
    label: '기존 재정 관리 장부',
    envId: 'GOOGLE_FINANCE_SPREADSHEET_ID',
    fallbackEnvId: 'GOOGLE_RECEIPTS_SPREADSHEET_ID',
    envTab: 'GOOGLE_FINANCE_SHEET_TAB',
    adminOrLeaderOnly: false,
  },
  work: {
    label: '기존 업무·프로젝트 시트',
    envId: 'GOOGLE_WORK_SPREADSHEET_ID',
    envTab: 'GOOGLE_WORK_SHEET_TAB',
    adminOrLeaderOnly: false,
  },
});

function resolveWorkbookConfig(config, sourceKey) {
  const spec = SHEET_SOURCES[sourceKey];
  if (!spec) return null;
  const id = config.externalSheets?.[sourceKey]?.spreadsheetId || '';
  const defaultTab = config.externalSheets?.[sourceKey]?.tab || '';
  return { spec, id, defaultTab };
}

export function externalSheetsStatus(config) {
  const result = {};
  for (const [key, spec] of Object.entries(SHEET_SOURCES)) {
    const id = config.externalSheets?.[key]?.spreadsheetId || '';
    result[key] = {
      label: spec.label,
      configured: Boolean(config.google && id),
      hasCredentials: Boolean(config.google),
      hasSpreadsheetId: Boolean(id),
      requiredEnv: [
        ...(config.google ? [] : ['GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON 또는 GOOGLE_WORKSPACE_OAUTH_JSON']),
        ...(id ? [] : [spec.envId]),
      ],
    };
  }
  return result;
}

function normalizeCell(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function detectHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const nonEmpty = (rows[i] || []).map(normalizeCell).filter(Boolean);
    if (nonEmpty.length >= 2) return i;
  }
  return 0;
}

async function fetchSheetTab(auth, spreadsheetId, requestedTab, defaultTab) {
  const metaUrl = new URL(SHEETS_BASE + spreadsheetId);
  metaUrl.searchParams.set('fields', 'properties.title,sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))');
  const metaReply = await auth.request({ url: metaUrl, timeout: 8000 });
  const workbookTitle = metaReply.data?.properties?.title || 'Google Sheets';
  const tabs = (metaReply.data?.sheets || []).map(s => ({
    id: s.properties?.sheetId,
    title: s.properties?.title || '',
    rows: s.properties?.gridProperties?.rowCount || 0,
    cols: s.properties?.gridProperties?.columnCount || 0,
  })).filter(t => t.title);

  if (!tabs.length) {
    return { workbookTitle, tabs: [], activeTab: '', headers: [], rows: [], truncated: false };
  }

  const chosen = tabs.find(t => t.title === requestedTab)
    || tabs.find(t => t.title === defaultTab)
    || tabs[0];

  const maxRows = Math.min(Math.max(chosen.rows || 500, 10), 2500);
  const range = "'" + chosen.title.replaceAll("'", "''") + "'!A1:Z" + maxRows;
  const valUrl = new URL(SHEETS_BASE + spreadsheetId + '/values/' + encodeURIComponent(range));
  valUrl.searchParams.set('valueRenderOption', 'FORMATTED_VALUE');
  const valReply = await auth.request({ url: valUrl, timeout: 10000 });
  const rawRows = Array.isArray(valReply.data?.values) ? valReply.data.values : [];

  if (!rawRows.length) {
    return { workbookTitle, tabs: tabs.map(t => t.title), activeTab: chosen.title, headers: [], rows: [], truncated: false };
  }

  const headerIdx = detectHeaderRow(rawRows);
  const rawHeaders = rawRows[headerIdx] || [];
  const colCount = Math.max(rawHeaders.length, ...rawRows.slice(headerIdx + 1, headerIdx + 25).map(r => r.length), 1);
  const headers = Array.from({ length: colCount }, (_, i) => normalizeCell(rawHeaders[i]) || ('열 ' + (i + 1)));

  const rows = [];
  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const r = rawRows[i] || [];
    const cells = headers.map((_, idx) => normalizeCell(r[idx]));
    if (cells.some(Boolean)) rows.push({ rowNumber: i + 1, cells });
  }

  return {
    workbookTitle,
    tabs: tabs.map(t => t.title),
    activeTab: chosen.title,
    headers,
    rows,
    truncated: (chosen.rows || 0) > maxRows,
  };
}

export async function readExternalSheetRoute(request, url, config, identity) {
  if (request.method !== 'GET') return { status: 405, payload: { error: 'method_not_allowed' } };
  const sourceKey = url.searchParams.get('source') || '';
  if (sourceKey === 'status') {
    return { status: 200, payload: { status: 'ok', sources: externalSheetsStatus(config) } };
  }
  const resolved = resolveWorkbookConfig(config, sourceKey);
  if (!resolved) return { status: 400, payload: { error: 'invalid_source' } };
  const { spec, id, defaultTab } = resolved;

  // Enforce server-side authorization for sensitive donor/donation workbooks
  if (spec.adminOrLeaderOnly && !['admin', 'leader'].includes(identity?.role)) {
    return {
      status: 403,
      payload: {
        status: 'forbidden',
        source: sourceKey,
        label: spec.label,
        error: '권한이 필요한 데이터입니다. 관리자 또는 팀 리더에게 열람 권한을 요청해 주세요.',
      },
    };
  }

  if (!config.google || !id) {
    return {
      status: 200,
      payload: {
        status: 'unconfigured',
        source: sourceKey,
        label: spec.label,
        requiredEnv: [
          ...(config.google ? [] : ['GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON 또는 GOOGLE_WORKSPACE_OAUTH_JSON']),
          ...(id ? [] : [spec.envId]),
        ],
        headers: [],
        rows: [],
        total: 0,
      },
    };
  }

  const requestedTab = (url.searchParams.get('tab') || '').trim();
  const refresh = url.searchParams.get('refresh') === '1';
  const query = (url.searchParams.get('q') || '').trim().toLowerCase();
  const sortCol = Number(url.searchParams.get('sortCol') ?? -1);
  const sortDir = url.searchParams.get('sortDir') === 'desc' ? -1 : 1;
  const page = Math.max(1, Number(url.searchParams.get('page') || 1) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(url.searchParams.get('pageSize') || 25) || 25));

  const cacheKey = `${sourceKey}:${id}:${requestedTab || defaultTab}`;
  let entry = !refresh ? cache.get(cacheKey) : null;
  if (entry && Date.now() - entry.fetchedMs > CACHE_TTL_MS) entry = null;

  try {
    if (!entry) {
      const auth = googleAuth(config.google, ['https://www.googleapis.com/auth/spreadsheets.readonly']);
      const data = await fetchSheetTab(auth, id, requestedTab, defaultTab);
      entry = { data, syncedAt: new Date().toISOString(), fetchedMs: Date.now() };
      cache.set(cacheKey, entry);
    }

    const { workbookTitle, tabs, activeTab, headers, rows, truncated } = entry.data;
    let filtered = query
      ? rows.filter(r => r.cells.some(c => c.toLowerCase().includes(query)))
      : rows.slice();

    if (Number.isInteger(sortCol) && sortCol >= 0 && sortCol < headers.length) {
      filtered.sort((a, b) => {
        const av = a.cells[sortCol] || '';
        const bv = b.cells[sortCol] || '';
        const an = Number(av.replaceAll(',', '').replace(/[^\d.-]/g, ''));
        const bn = Number(bv.replaceAll(',', '').replace(/[^\d.-]/g, ''));
        if (av && bv && Number.isFinite(an) && Number.isFinite(bn) && /^[\d,.\-₩원\s]+$/.test(av) && /^[\d,.\-₩원\s]+$/.test(bv)) {
          return (an - bn) * sortDir;
        }
        return av.localeCompare(bv, 'ko') * sortDir;
      });
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    const pagedRows = filtered.slice(start, start + pageSize);

    return {
      status: 200,
      payload: {
        status: total === 0 && !query ? 'empty' : 'ok',
        source: sourceKey,
        label: spec.label,
        workbookTitle,
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/' + id + '/edit',
        tabs,
        activeTab,
        headers,
        rows: pagedRows,
        total,
        rawTotal: rows.length,
        page: safePage,
        pageSize,
        totalPages,
        truncated,
        syncedAt: entry.syncedAt,
      },
    };
  } catch (error) {
    const code = Number(error?.response?.status);
    const stale = cache.get(cacheKey);
    return {
      status: 502,
      payload: {
        status: 'error',
        source: sourceKey,
        label: spec.label,
        code: code === 401 || code === 403 ? 'access_denied' : code === 404 ? 'not_found' : 'sync_failed',
        error: code === 401 || code === 403
          ? 'Google Sheets 접근 권한이 거부되었습니다. 서비스 계정 또는 OAuth 공유 권한을 확인해 주세요.'
          : code === 404
            ? '지정된 Google Sheets 문서를 찾을 수 없습니다. 시트 ID를 확인해 주세요.'
            : 'Google Sheets 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.',
        lastGoodSync: stale?.syncedAt || null,
      },
    };
  }
}
