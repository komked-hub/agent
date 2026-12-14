/* KOMKED Ops Hub Service Worker — PWA installability + Web Push notifications.
 * Security policy: never cache authenticated HTML pages or /api/* responses.
 */
const ICON_CACHE = 'komked-pwa-icons-v1';
const PUBLIC_ICONS = [
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/badge-96.png',
  '/icons/apple-touch-icon.png',
];

const OFFLINE_HTML = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>오프라인 · KOMKED Ops</title>
<style>
:root{color-scheme:light;--bg:#f5f7fb;--paper:#fff;--text:#1a1e29;--muted:#525b70;--line:#dce2ec;--primary:#273691;--on:#fff}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#0f131c;--paper:#161b26;--text:#e8ecf4;--muted:#b4bed1;--line:#2e374b;--primary:#8fa3ff;--on:#121b54}}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,-apple-system,sans-serif}
main{width:min(100%,420px);padding:28px;border:1px solid var(--line);border-radius:16px;background:var(--paper);text-align:center}
.mark{width:44px;height:44px;margin:0 auto 16px;border-radius:12px;display:grid;place-items:center;background:var(--primary);color:var(--on);font-weight:800;font-size:20px}
h1{margin:0 0 8px;font-size:1.25rem}p{margin:0 0 20px;color:var(--muted);font-size:.95rem}
button{min-height:44px;padding:10px 18px;border:0;border-radius:10px;background:var(--primary);color:var(--on);font:inherit;font-weight:700;cursor:pointer}
</style></head><body><main><div class="mark" aria-hidden="true">K</div><h1>인터넷에 연결되어 있지 않아요</h1><p>Wi-Fi 또는 모바일 데이터를 확인한 뒤 다시 시도해 주세요.</p><button type="button" onclick="location.reload()">다시 시도</button></main></body></html>`;

function safeRelativeUrl(value) {
  if (typeof value !== 'string') return '/';
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/';
  return trimmed.slice(0, 200);
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(ICON_CACHE)
      .then(cache => cache.addAll(PUBLIC_ICONS).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== ICON_CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (PUBLIC_ICONS.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then(cached => cached || fetch(request)),
    );
    return;
  }

  // Never cache authenticated pages or API data; provide offline screen only when network fails.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => new Response(OFFLINE_HTML, {
        status: 503,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      })),
    );
  }
});

self.addEventListener('push', event => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }
  const title = typeof payload.title === 'string' && payload.title.trim()
    ? payload.title.trim().slice(0, 80) : 'KOMKED Ops 알림';
  const body = typeof payload.body === 'string' && payload.body.trim()
    ? payload.body.trim().slice(0, 240) : '새로운 팀 업데이트가 도착했어요.';
  const url = safeRelativeUrl(payload.url);
  const tag = typeof payload.tag === 'string' && /^[a-z0-9:_-]{1,64}$/i.test(payload.tag)
    ? payload.tag : 'komked-ops';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag,
      renotify: true,
      data: { url },
    }),
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(safeRelativeUrl(event.notification.data?.url), self.location.origin).href;
  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windowClients) {
      if (new URL(client.url).origin === self.location.origin) {
        if ('focus' in client) await client.focus();
        if ('navigate' in client) await client.navigate(target).catch(() => {});
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data?.type === 'SHOW_LOCAL_NOTIFICATION') {
    const title = String(event.data.title || 'KOMKED Ops 테스트 알림').slice(0, 80);
    const body = String(event.data.body || '알림이 정상적으로 표시됩니다.').slice(0, 240);
    const url = safeRelativeUrl(event.data.url || '/');
    event.waitUntil(self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: 'komked-local-test',
      renotify: true,
      data: { url },
    }));
  }
});
