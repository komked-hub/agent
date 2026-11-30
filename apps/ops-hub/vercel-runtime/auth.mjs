import { newSessionToken, sessionHash } from './supabase.mjs';

export const authCookie = '__Host-komked-ops';
const usernamePattern = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const accountPattern = /^[a-f0-9-]{36}$/;

const errors = {
  invalid_request: '아이디는 영문 소문자·숫자·밑줄·하이픈 3~32자, 비밀번호는 10자 이상으로 입력하세요.',
  invalid_credentials: '아이디 또는 비밀번호를 확인하세요.',
  awaiting_approval: '관리자의 가입 승인을 기다리고 있습니다.',
  unavailable: '이 아이디는 사용할 수 없습니다.',
  rate_limited: '시도 횟수가 많습니다. 잠시 후 다시 시도하세요.',
  service_unavailable: '계정 서비스에 연결하지 못했습니다. 잠시 후 다시 시도하세요.',
};

export function requestToken(request) {
  const value = request.headers.get('cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(authCookie + '='))?.slice(authCookie.length + 1);
  return sessionHash(value);
}

function cookie(token = '', maxAge = 0) {
  return authCookie + '=' + token + '; Max-Age=' + maxAge + '; Path=/; HttpOnly; Secure; SameSite=Lax';
}

function redirect(to, session) {
  const headers = new Headers({ Location: to });
  if (session !== undefined) headers.set('Set-Cookie', session);
  return new Response(null, { status: 303, headers });
}

function page(heading, content, status = 200) {
  return new Response(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${heading} · KOMKED</title>
<style>
:root{color-scheme:light;--bg:#f5f7fb;--paper:#fff;--text:#1a1e29;--muted:#525b70;--line:#dce2ec;--primary:#273691;--on:#fff;--error:#8e0000}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#0f131c;--paper:#161b26;--text:#e8ecf4;--muted:#b4bed1;--line:#2e374b;--primary:#8fa3ff;--on:#121b54;--error:#ffb9b2}}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px system-ui,sans-serif;padding:20px}
main{width:min(100%,480px);padding:clamp(20px,5vw,34px);border:1px solid var(--line);border-radius:16px;background:var(--paper)}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:700;color:var(--primary)}.mark{display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:var(--primary);color:var(--on)}
h1{margin:20px 0 12px;font-size:1.55rem}p{line-height:1.55;color:var(--muted)}a{color:var(--primary)}form{display:grid;gap:12px}label{display:grid;gap:6px;font-size:.9rem;font-weight:600}
input,button{min-height:44px;border-radius:10px;font:inherit}input{width:100%;padding:8px 11px;border:1px solid var(--line);background:var(--paper);color:var(--text)}
button{border:0;padding:8px 14px;background:var(--primary);color:var(--on);font-weight:700;cursor:pointer}.notice{color:var(--error)}[role=status]{color:var(--primary)}
ul{list-style:none;margin:16px 0;padding:0}li{padding:12px 0;display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid var(--line);overflow-wrap:anywhere}small{display:block;color:var(--muted)}
</style></head><body><main><div class="brand"><span class="mark" aria-hidden="true">K</span> Komked Ops</div>
<h1>${heading}</h1>${content}</main></body></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function accountForm(isSignup, error, registered = false, status = 200, passwordChanged = false) {
  return page(isSignup ? '계정 만들기' : '로그인', `
${registered ? '<p role="status">가입 신청을 접수했습니다. 관리자 승인 후 로그인할 수 있습니다.</p>' : ''}
${error ? '<p class="notice" role="alert">' + (errors[error] ?? errors.service_unavailable) + '</p>' : ''}
${passwordChanged ? '<p role="status">비밀번호를 변경했습니다. 새 비밀번호로 로그인하세요.</p>' : ''}
<form method="post" action="${isSignup ? '/signup' : '/login'}">
<label>아이디 <input name="username" autocomplete="username" autocapitalize="none" minlength="3" maxlength="32" required></label>
<label>비밀번호 <input name="password" type="password" autocomplete="${isSignup ? 'new-password' : 'current-password'}" minlength="10" maxlength="72" required></label>
<button type="submit">${isSignup ? '가입 신청' : '로그인'}</button>
</form>
<p><a href="${isSignup ? '/login' : '/signup'}">${isSignup ? '로그인으로 돌아가기' : '계정 만들기'}</a></p>`, status);
}

async function form(request) {
  if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded') ||
      Number(request.headers.get('content-length')) > 2048) return null;
  const input = await request.text();
  return input.length <= 2048 ? new URLSearchParams(input) : null;
}

export async function accountRoute(request, url, gateway, member) {
  const { pathname } = url;
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) {
    return new Response(null, { status: 403 });
  }
  if (pathname === '/password') {
    if (!member) return redirect('/login');
    function changeForm(error, status = 200) {
      return page('비밀번호 변경', `
${error ? '<p class="notice" role="alert">' + (errors[error] ?? errors.service_unavailable) + '</p>' : ''}
<form method="post" action="/password">
<label>현재 비밀번호 <input name="password" type="password" autocomplete="current-password" required></label>
<label>새 비밀번호 <input name="newPassword" type="password" autocomplete="new-password" minlength="10" maxlength="72" required></label>
<button type="submit">비밀번호 변경</button></form><p><a href="/">운영 공간으로 돌아가기</a></p>`, status);
    }
    if (request.method === 'GET') return changeForm();
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const fields = await form(request);
    if (!fields) return changeForm('invalid_request', 400);
    const result = await gateway.call('password', {
      password: fields.get('password'), newPassword: fields.get('newPassword'),
    });
    if (result.ok) return redirect('/login?changed=1', cookie());
    const data = await result.json().catch(() => ({}));
    return changeForm(data.error, result.status);
  }
  if (pathname === '/accounts') {
    if (!member) return redirect('/login');
    if (member.role !== 'admin') return page('접근 권한이 없습니다', '<p><a href="/">홈으로</a></p>', 403);
    if (request.method === 'POST') {
      const fields = await form(request);
      const id = fields?.get('id');
      if (!accountPattern.test(id ?? '') || !['approve', 'revoke'].includes(fields?.get('action'))) {
        return new Response(null, { status: 400 });
      }
      const changed = await gateway.call('approval', { id, approved: fields.get('action') === 'approve' });
      return changed.ok ? redirect('/accounts') : page('상태를 변경하지 못했습니다', '<p><a href="/accounts">계정 관리</a></p>', 503);
    }
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    const reply = await gateway.call('members');
    if (!reply.ok) return page('계정 목록을 불러오지 못했습니다', '<p><a href="/">홈으로</a></p>', 503);
    const { members } = await reply.json();
    const list = members.map(({ id, username, role, approved }) => `<li>
<span>${usernamePattern.test(username) ? username : ''}<small>${role === 'admin' ? '관리자' : approved ? '승인됨' : '승인 대기'}</small></span>
${role === 'member' && accountPattern.test(id) ? `<form method="post" action="/accounts">
<input type="hidden" name="id" value="${id}"><button name="action" value="${approved ? 'revoke' : 'approve'}">${approved ? '승인 취소' : '승인'}</button></form>` : ''}</li>`).join('');
    return page('계정 관리', '<ul>' + list + '</ul><p><a href="/">운영 공간으로 돌아가기</a></p>');
  }

  if (pathname === '/logout') {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (requestToken(request)) {
      const result = await gateway.call('logout');
      if (!result.ok) return page('로그아웃을 완료하지 못했습니다', '<p><a href="/">운영 공간으로 돌아가기</a></p>', 503);
    }
    return redirect('/login', cookie());
  }

  const isSignup = pathname === '/signup';
  if (request.method === 'GET') return member ? redirect('/') : accountForm(isSignup, null, url.searchParams.get('registered') === '1', 200, url.searchParams.get('changed') === '1');
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const fields = await form(request);
  const username = fields?.get('username')?.trim().toLowerCase() ?? '';
  const password = fields?.get('password') ?? '';
  if (!usernamePattern.test(username) || password.length < 10 || Buffer.byteLength(password) > 72) {
    return accountForm(isSignup, 'invalid_request', false, 400);
  }
  const token = isSignup ? null : newSessionToken();
  const reply = await gateway.call(isSignup ? 'signup' : 'login', { username, password, tokenHash: sessionHash(token) });
  if (!reply.ok) {
    const data = await reply.json().catch(() => ({}));
    return accountForm(isSignup, data.error || 'service_unavailable', false, reply.status < 500 ? reply.status : 503);
  }
  return isSignup ? redirect('/login?registered=1') : redirect('/', cookie(token, 8 * 3600));
}

export function loginUnavailable() {
  return page('운영 공간을 준비 중입니다', '<p>계정 서비스에 연결하지 못했습니다. 잠시 후 다시 시도하세요.</p>', 503);
}
