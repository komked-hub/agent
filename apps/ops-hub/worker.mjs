const sheetsEpoch = Date.UTC(1899, 11, 30);
const dayMs = 86_400_000;
const jsonHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

class SourceError extends Error {
  constructor(code, retryAfter) {
    super(code);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function response(data, status = 200) {
  return Response.json(data, { status, headers: jsonHeaders });
}

async function sourceRequest(connectors, action, args) {
  if (!connectors || typeof connectors.invoke !== 'function') throw new SourceError('connector_unavailable');

  let invocation;
  try {
    invocation = await connectors.invoke(action, args);
  } catch (error) {
    throw new SourceError(error?.code ?? 'source_failed');
  }
  if (invocation?.status !== 'success') {
    const code = invocation?.status === 'reauthentication_required'
      ? invocation.status
      : invocation?.error?.code ?? invocation?.code ?? 'source_failed';
    const retry = invocation?.retryAfterSeconds ?? invocation?.retry_after_seconds ?? invocation?.error?.retry_after_seconds;
    throw new SourceError(code, Number.isFinite(retry) ? retry : undefined);
  }
  return invocation.result?.structuredContent;
}

function dateKey(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
}

function readDate(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 100_000) {
    return new Date(sheetsEpoch + Math.floor(value) * dayMs).toISOString().slice(0, 10);
  }
  const parts = String(value ?? '').trim().match(/^(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})(?:\s*[.일])?(?=$|[\sT])/u);
  return parts ? dateKey(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
}

async function collect(read) {
  try {
    return { status: 'ok', events: await read() };
  } catch (error) {
    const code = error instanceof SourceError ? error.code : 'source_failed';
    return {
      status: 'error',
      code: ['reauthentication_required', 'connector_unavailable', 'invalid_source_data'].includes(code) ? code : 'source_failed',
      retryAfter: error instanceof SourceError ? error.retryAfter : undefined,
    };
  }
}

export default {
  async fetch(request, _env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/calendar/time' && request.method === 'GET') {
      return response({ now: Date.now() });
    }
    if (url.pathname === '/api/calendar') return response({ error: 'snapshot_unavailable' }, 503);
    if (url.pathname === '/api/site/channel-source') return channelSourceAPI(request, url, ctx);
    if (url.pathname === '/api/site/layouts' || url.pathname === '/api/site/channels') {
      try {
        return await siteDesignAPI(request, url, _env);
      } catch (error) {
        console.error('Site data operation failed', error?.name ?? 'Error');
        return response({ error: 'storage_failed' }, 500);
      }
    }
    if (url.pathname.startsWith('/api/workspace/')) return workspaceAPI(request, url, _env);
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const asset = Object.hasOwn(assets, url.pathname) ? assets[url.pathname] : null;
    if (!asset) return new Response('Not found', { status: 404 });
    return new Response(request.method === 'HEAD' ? null : asset.body, {
      headers: {
        'Content-Type': asset.type,
        'Cache-Control': 'private, no-cache',
        'X-Content-Type-Options': 'nosniff',
        ...(url.pathname === '/' ? { 'Permissions-Policy': 'camera=(self)' } : {}),
      },
    });
  },
};
