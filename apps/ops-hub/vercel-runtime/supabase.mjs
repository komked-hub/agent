import { createHash, randomBytes } from 'node:crypto';

export function sessionHash(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
    ? createHash('sha256').update(value).digest('hex') : null;
}

export function newSessionToken() {
  return randomBytes(32).toString('hex');
}

export function supabaseGateway(connection, tokenHash) {
  async function call(action, data = {}, extra = {}) {
    const url = new URL('/functions/v1/ops-hub', connection.url);
    url.searchParams.set('action', action);
    if (extra.key) url.searchParams.set('key', extra.key);
    const headers = new Headers({ 'x-ops-gateway': connection.key });
    if (tokenHash) headers.set('x-ops-session', tokenHash);
    if (extra.method === 'PUT') headers.set('Content-Type', extra.contentType);
    else if (!extra.method) headers.set('Content-Type', 'application/json');
    return fetch(url, {
      method: extra.method ?? 'POST', headers,
      body: extra.method ? extra.body : JSON.stringify(data),
      redirect: 'error', signal: AbortSignal.timeout(20000),
    });
  }

  async function execute(operation, args) {
    if (!operation) throw new Error('Unmapped data operation');
    const reply = await call('query', { operation, args });
    if (!reply.ok) throw new Error('Supabase data operation failed');
    return reply.json();
  }

  return {
    call,
    db: {
      prepare(_sqlite, operation) {
        function statement(args) {
          return {
            all: () => execute(operation, args),
            run: () => execute(operation, args),
            async first() { return (await execute(operation, args)).results?.[0] ?? null; },
          };
        }
        return { ...statement([]), bind: (...args) => statement(args) };
      },
    },
    bucket: {
      async put(key, file, options) {
        const reply = await call('blob', {}, { key, method: 'PUT', body: file, contentType: options.httpMetadata.contentType });
        if (!reply.ok) throw new Error('Supabase upload failed');
      },
      async get(key) {
        const reply = await call('blob', {}, { key, method: 'GET' });
        if (reply.status === 404) return null;
        if (!reply.ok) throw new Error('Supabase download failed');
        return { body: reply.body, httpMetadata: { contentType: reply.headers.get('content-type') } };
      },
    },
  };
}
