import { houseDashboardRoute, houseOccupancyRoute, houseRoute } from '../vercel-runtime/kkh.mjs';
import { createHash } from 'node:crypto';
import app from '../dist/server/index.js';
import { accountRoute, loginUnavailable, requestToken } from '../vercel-runtime/auth.mjs';
import { createGoogleBindings } from '../vercel-runtime/bindings.mjs';
import { calendarMonth } from '../vercel-runtime/calendar-snapshot.mjs';
import { readDeploymentConfig } from '../vercel-runtime/config.mjs';
import { supabaseGateway } from '../vercel-runtime/supabase.mjs';
import { workbookDownload } from '../vercel-runtime/workbooks.mjs';

const authPaths = new Set(['/login', '/signup', '/logout', '/accounts', '/password', '/oauth/return', '/signin-with-chatgpt']);
const identityHeaders = [
  'oai-authenticated-user-id', 'oai-authenticated-user-email', 'oai-authenticated-user-full-name',
  'oai-authenticated-user-full-name-encoding',
];
const privateHeaders = {
  'Cache-Control': 'private, no-store', 'Vercel-CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
};
const uploadLimit = 4 * 1024 * 1024;
const workspaceAssets = /^\/[a-z-]+\.(?:js|css)$/;

function requestURL(request) {
  const url = new URL(request.url);
  if (url.pathname === '/api/runtime') {
    const path = url.searchParams.get('__ops_path');
    if (!path || !/^\/(?:[a-z0-9.-]+(?:\/[a-z0-9.-]+)*)?$/.test(path) || path === '/api/runtime') return null;
    if (path.split('/').some(segment => segment === '.' || segment === '..')) return null;
    url.pathname = path;
  }
  url.searchParams.delete('__ops_path');
  return url;
}

function withPrivateHeaders(response, body = response.body) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
  return new Response(body, { status: response.status, headers });
}

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: privateHeaders });
}

async function calendar(request, url, gateway) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
  if (!request.headers.get('content-type')?.startsWith('application/json') ||
      Number(request.headers.get('content-length')) > 200) return json({ error: 'invalid_month' }, 400);
  let month;
  try {
    const body = await request.text();
    if (body.length > 200) return json({ error: 'invalid_month' }, 400);
    month = JSON.parse(body)?.month;
  } catch {
    return json({ error: 'invalid_month' }, 400);
  }
  if (typeof month !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) {
    return json({ error: 'invalid_month' }, 400);
  }
  const reply = await gateway.call('calendar');
  const snapshot = reply.ok ? (await reply.json()).snapshot : null;
  if (snapshot) return json(calendarMonth(snapshot, month));
  const unavailable = { status: 'error', code: 'snapshot_unavailable' };
  return json({ month, daily: unavailable, major: unavailable });
}

export default {
  async fetch(request) {
    const url = requestURL(request);
    if (!url) return json({ error: 'not_found' }, 404);
    const config = readDeploymentConfig(process.env);
    if (url.pathname === '/api/health') return request.method === 'GET'
      ? json({ status: config ? 'configured' : 'unavailable' })
      : json({ error: 'method_not_allowed' }, 405);
    if (!config) return withPrivateHeaders(loginUnavailable());

    try {
      // Only site source files can be served without a session. No business data is embedded in these assets.
      if (workspaceAssets.test(url.pathname) && ['GET', 'HEAD'].includes(request.method)) {
        return withPrivateHeaders(await app.fetch(new Request(url, { method: request.method }), {}, {}));
      }
      const tokenHash = requestToken(request);
      const gateway = supabaseGateway(config.supabase, tokenHash);
      let identity;
      if (tokenHash) {
        const reply = await gateway.call('identity');
        if (reply.ok) identity = (await reply.json()).member;
        else if (reply.status !== 401 && url.pathname !== '/logout') throw new Error('Session lookup failed');
      }
      if (authPaths.has(url.pathname)) {
        if (url.pathname === '/oauth/return' || url.pathname === '/signin-with-chatgpt') {
          return new Response(null, { status: 303, headers: { ...privateHeaders, Location: '/login' } });
        }
        return withPrivateHeaders(await accountRoute(request, url, gateway, identity));
      }
      if (!identity) {
        if (url.pathname === '/' && ['GET', 'HEAD'].includes(request.method)) {
          return new Response(null, { status: 303, headers: { ...privateHeaders, Location: '/login' } });
        }
        return json({ error: 'sign_in_required' }, 401);
      }
      if (url.pathname === '/api/workspace/kkh') {
        return withPrivateHeaders(await houseRoute(request, identity, config.google, gateway));
      }
      if (url.pathname === '/api/workspace/kkh/occupancy') {
        return withPrivateHeaders(await houseOccupancyRoute(request, identity, config.google, gateway));
      }
      if (url.pathname === '/api/workspace/kkh/dashboard') {
        return withPrivateHeaders(await houseDashboardRoute(request, identity, config.google, gateway));
      }
      if (url.pathname === '/api/calendar') return await calendar(request, url, gateway);
      if (['/api/workspace/analytics.xlsx', '/api/workspace/receipts.xlsx'].includes(url.pathname)) {
        if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
        return withPrivateHeaders(await workbookDownload(gateway, identity, url.pathname.endsWith('/receipts.xlsx')));
      }
      if (['/api/workspace/tasks', '/api/workspace/contacts'].includes(url.pathname)) {
        const isTasks = url.pathname.endsWith('/tasks');
        if (request.method === 'GET') return withPrivateHeaders(await gateway.call(isTasks ? 'tasks' : 'contacts'));
        if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
        if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
        if (Number(request.headers.get('content-length')) > 4096) return json({ error: 'invalid_task' }, 400);
        const body = await request.text();
        if (body.length > 4096) return json({ error: 'invalid_task' }, 400);
        let payload;
        try { payload = JSON.parse(body); } catch { return json({ error: 'invalid_task' }, 400); }
        return withPrivateHeaders(await gateway.call(isTasks ? 'task:save' : 'contact:add', payload));
      }
      if (url.pathname === '/api/workspace/receipts' && request.method === 'POST'
          && Number(request.headers.get('content-length')) > uploadLimit + 16 * 1024) {
        return json({ error: 'file_too_large' }, 413);
      }
      const { env, context } = createGoogleBindings(config.google);
      const headers = new Headers(request.headers);
      for (const name of identityHeaders) headers.delete(name);
      headers.set(identityHeaders[0], identity.id);
      headers.set(identityHeaders[2], identity.username);
      const options = { method: request.method, headers, signal: request.signal };
      if (request.body) Object.assign(options, { body: request.body, duplex: 'half' });
      const response = await app.fetch(new Request(url, options), {
        ...env, DB: gateway.db, BUCKET: gateway.bucket, SUPABASE_STORAGE: true,
        IS_ADMIN: identity.role === 'admin', RECEIPT_UPLOAD_LIMIT: uploadLimit,
      }, context);
      if (url.pathname === '/' && request.method === 'GET' && response.ok) {
        // A per-login cache key, distinct from both the cookie and the gateway credential.
        const calendarKey = createHash('sha256').update('calendar-cache:v1:' + tokenHash).digest('hex');
        const html = (await response.text())
          .replaceAll('{{calendar-spreadsheet-id}}', config.spreadsheets.calendar)
          .replaceAll('{{channels-spreadsheet-id}}', config.spreadsheets.channels)
          .replace('href="https://business.facebook.com/" id="instagramInsights"', 'href="' + (config.instagramInsights || 'https://business.facebook.com/').replaceAll('&', '&amp;') + '" id="instagramInsights"')
          .replace('<!-- receipt-workbook -->', config.spreadsheets.receipts ? '<a class="secondary" href="https://docs.google.com/spreadsheets/d/' + config.spreadsheets.receipts + '/edit" target="_blank" rel="noopener noreferrer">공용 영수증 장부 열기</a>' : '')
          .replace('id="receiptForm"', 'id="receiptForm" data-upload-max="' + uploadLimit + '"')
          .replace('사진 1장 · 최대 10 MB', '사진 1장 · 최대 4 MB')
          .replace('<!-- account-controls -->', '<a class="secondary" href="/accounts">계정 관리</a><form method="post" action="/logout"><button class="secondary" type="submit">로그아웃</button></form>')
          .replace('<body>', '<body data-calendar-key="' + calendarKey + '" data-supabase-tasks="true" data-receipt-sync="' + Boolean(env.GOOGLE_WORKSPACE) + '" data-donor-skill="' + config.donorSkill + '">');
        return withPrivateHeaders(response, html);
      }
      return withPrivateHeaders(response);
    } catch {
      return url.pathname.startsWith('/api/') ? json({ error: 'service_unavailable' }, 503) : withPrivateHeaders(loginUnavailable());
    }
  },
};
