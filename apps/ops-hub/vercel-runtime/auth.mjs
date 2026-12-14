import { newSessionToken, sessionHash } from './supabase.mjs';

export const authCookie = '__Host-komked-ops';
const usernamePattern = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const accountPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const roles = { member: '팀원', leader: '리더', admin: '관리자' };

const errors = {
  invalid_request: '아이디는 영문 소문자 또는 숫자로 시작하고 영문 소문자·숫자·밑줄·하이픈을 사용해 3~32자로 입력하세요. 비밀번호는 10자 이상, 72바이트 이하로 입력하세요.',
  invalid_credentials: '아이디 또는 비밀번호를 확인하세요.',
  awaiting_approval: '관리자의 가입 승인을 기다리고 있습니다.',
  unavailable: '이 아이디는 사용할 수 없습니다.',
  rate_limited: '시도 횟수가 많습니다. 잠시 후 다시 시도하세요.',
  service_unavailable: '계정 서비스에 연결하지 못했습니다. 잠시 후 다시 시도하세요.',
  forbidden: '계정을 관리할 권한이 없습니다.',
  own_account: '내 계정의 권한이나 로그인 상태는 다른 관리자가 변경할 수 있습니다.',
  account_not_found: '계정을 찾을 수 없습니다.',
  invalid_name: '캘린더에 표시되는 이름을 1~60자로 입력하세요.',
};

function nameValue(value) {
  const name = typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
  return /^[\p{L}\p{M}\p{N} .·'’-]{1,60}$/u.test(name) && !['팀 공통', '팀 일정'].includes(name) ? name : '';
}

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

function page(heading, content, status = 200, wide = false) {
  return new Response(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#273691">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="KOMKED Ops">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png">
<link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png">
<title>${heading} · KOMKED</title>
<style>
:root{color-scheme:light;--bg:#f5f7fb;--paper:#fff;--text:#1a1e29;--muted:#525b70;--line:#dce2ec;--primary:#273691;--on:#fff;--error:#8e0000}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#0f131c;--paper:#161b26;--text:#e8ecf4;--muted:#b4bed1;--line:#2e374b;--primary:#8fa3ff;--on:#121b54;--error:#ffb9b2}}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px system-ui,sans-serif;padding:max(20px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(20px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left))}
main{width:min(100%,480px);padding:clamp(20px,5vw,34px);border:1px solid var(--line);border-radius:16px;background:var(--paper)}main.accounts{width:min(100%,780px)}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:700;color:var(--primary)}.mark{display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:var(--primary);color:var(--on)}
h1{margin:20px 0 12px;font-size:1.55rem}h2{margin:0 0 12px;font-size:1.125rem}p{line-height:1.55;color:var(--muted)}a{color:var(--primary)}form,label{display:grid;gap:12px}label{gap:6px;font-size:.9rem;font-weight:600}
input,select,button{min-height:44px;border-radius:10px;font:inherit}input,select{width:100%;padding:8px 11px;border:1px solid var(--line);background:var(--paper);color:var(--text)}
button{border:0;padding:8px 14px;background:var(--primary);color:var(--on);font-weight:700;cursor:pointer}.notice{color:var(--error)}[role=status]{color:var(--primary)}
.account-section{margin-top:24px;padding-top:22px;border-top:1px solid var(--line)}.account-section p{margin:0 0 14px}.account-form{max-width:420px}.account-form button{justify-self:start}
.members{list-style:none;margin:0;padding:0}.members li{padding:14px 0;display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid var(--line);overflow-wrap:anywhere}.members small{display:block;color:var(--muted);margin-top:4px}.member-settings{grid-template-columns:minmax(8rem,1fr) repeat(2,minmax(0,auto)) auto;align-items:end}
@media(max-width:680px){.members li{display:grid;justify-content:stretch}}@media(max-width:460px){.member-settings{grid-template-columns:1fr 1fr}.member-settings label:first-of-type,.member-settings button{grid-column:1/-1}}
</style></head><body><main${wide ? ' class="accounts"' : ''}><div class="brand"><span class="mark" aria-hidden="true">K</span> Komked Ops</div>
<h1>${heading}</h1>${content}</main></body></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function notice(error, fallback) {
  if (!error) return '';
  const message = typeof error === 'string' && Object.hasOwn(errors, error) ? errors[error] : errors.service_unavailable;
  return '<p class="notice" role="alert">' + (fallback ?? message) + '</p>';
}

function accountForm(isSignup, error, registered = false, status = 200, passwordChanged = false) {
  return page(isSignup ? '계정 만들기' : '로그인', `
${registered ? '<p role="status">가입 신청을 접수했습니다. 관리자 승인 후 로그인할 수 있습니다.</p>' : ''}
${notice(error)}
${passwordChanged ? '<p role="status">비밀번호를 변경했습니다. 새 비밀번호로 로그인하세요.</p>' : ''}
<form method="post" action="${isSignup ? '/signup' : '/login'}">
${isSignup ? '<label>이름 <input name="displayName" autocomplete="name" maxlength="60" required></label>' : ''}
<label>아이디 <input name="username" autocomplete="username" autocapitalize="none" minlength="3" maxlength="32" required></label>
<label>비밀번호 <input name="password" type="password" autocomplete="${isSignup ? 'new-password' : 'current-password'}" minlength="10" maxlength="72" required></label>
<button type="submit">${isSignup ? '가입 신청' : '로그인'}</button>
</form>
<p><a href="${isSignup ? '/login' : '/signup'}">${isSignup ? '로그인으로 돌아가기' : '계정 만들기'}</a></p>`, status);
}

function roleOptions(selected) {
  return Object.entries(roles).map(([role, label]) => `<option value="${role}"${role === selected ? ' selected' : ''}>${label}</option>`).join('');
}

async function accountsPage(gateway, member, { status = 200, error, action, success, username = '', role = 'member', displayName = '' } = {}) {
  const isAdmin = member.role === 'admin';
  const ownName = usernamePattern.test(member.username) ? member.username : '';
  const profile = `<section class="account-section" id="profile" aria-labelledby="profile-title">
<h2 id="profile-title">내 이름</h2>
${action === 'profile' ? notice(error) : ''}
${success === 'profile' ? '<p role="status">이름을 저장했습니다.</p>' : ''}
${isAdmin ? `<form class="account-form" method="post" action="/accounts#profile"><input type="hidden" name="action" value="profile">
<label>캘린더에 표시되는 이름<input name="displayName" value="${nameValue(member.display_name)}" autocomplete="name" maxlength="60" required></label>
<button type="submit">이름 저장</button></form>` : `<p>${nameValue(member.display_name) || '이름이 등록되면 담당 업무가 표시됩니다. 관리자에게 이름 등록을 요청하세요.'}</p>`}</section>`;
  const passwordError = error === 'invalid_credentials' ? '현재 비밀번호를 확인하세요.'
    : error === 'invalid_request' ? '새 비밀번호는 10자 이상, 72바이트 이하로 입력하세요.' : undefined;
  const password = `<section class="account-section" id="password" aria-labelledby="password-title">
<h2 id="password-title">비밀번호 변경</h2>
${action === 'password' ? notice(error, passwordError) : ''}
<form class="account-form" method="post" action="/accounts">
<input type="hidden" name="action" value="password"><input type="hidden" name="username" value="${ownName}" autocomplete="username">
<label>현재 비밀번호<input name="password" type="password" autocomplete="current-password" required></label>
<label>새 비밀번호<input name="newPassword" type="password" autocomplete="new-password" minlength="10" maxlength="72" required></label>
<button type="submit">비밀번호 변경</button></form></section>`;
  let management = '';
  if (isAdmin) {
    const reply = await gateway.call('members').catch(() => null);
    const data = reply?.ok ? await reply.json().catch(() => null) : null;
    const list = Array.isArray(data?.members) ? '<ul class="members">' + data.members.map(account => {
      const { id, username, role, approved, display_name } = account;
      if (!usernamePattern.test(username) || !accountPattern.test(id) || !Object.hasOwn(roles, role)) return '';
      const own = id === member.id;
      return `<li><span><strong>${nameValue(display_name) || username}${own ? ' (내 계정)' : ''}</strong><small>@${username} · ${roles[role]} · ${approved ? '로그인 가능' : '로그인 제한'}</small></span>
${own ? '' : `<form class="member-settings" method="post" action="/accounts#members" aria-label="${username} 계정 설정">
<input type="hidden" name="action" value="update"><input type="hidden" name="id" value="${id}">
<label>이름<input name="displayName" value="${nameValue(display_name)}" maxlength="60"></label>
<label>권한<select name="role">${roleOptions(role)}</select></label>
<label>로그인 상태<select name="approved"><option value="yes"${approved ? ' selected' : ''}>승인</option><option value="no"${approved ? '' : ' selected'}>제한</option></select></label>
<button type="submit">저장</button></form>`}</li>`;
    }).join('') + '</ul>' : '<p class="notice" role="alert">계정 목록을 불러오지 못했습니다.</p>';
    management = `<section class="account-section" id="create" aria-labelledby="create-title">
<h2 id="create-title">새 계정 만들기</h2>
<p>팀원은 업무 공간을 이용할 수 있습니다. 관리자는 계정, 화면 설정, 채널 수치도 관리할 수 있습니다.</p>
${action === 'create' ? notice(error) : ''}
${success === 'created' ? '<p role="status">새 계정을 만들었습니다. 설정한 아이디와 비밀번호로 바로 로그인할 수 있습니다.</p>' : ''}
<form class="account-form" method="post" action="/accounts#create">
<input type="hidden" name="action" value="create">
<label>이름<input name="displayName" value="${nameValue(displayName)}" maxlength="60" required></label>
<label>아이디<input name="username" value="${usernamePattern.test(username) ? username : ''}" autocomplete="off" autocapitalize="none" pattern="[a-z0-9][a-z0-9_\\-]{2,31}" minlength="3" maxlength="32" required></label>
<label>초기 비밀번호<input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="72" required></label>
<label>권한<select name="role">${roleOptions(role)}</select></label>
<button type="submit">계정 만들기</button></form></section>
<section class="account-section" id="members" aria-labelledby="members-title"><h2 id="members-title">계정 목록</h2>
${action === 'update' ? notice(error, error === 'invalid_request' ? '권한과 로그인 상태를 확인하세요.' : undefined) : ''}
${success === 'saved' ? '<p role="status">계정 설정을 저장했습니다.</p>' : ''}${list}</section>`;
    if (!Array.isArray(data?.members) && status === 200) status = 503;
  }
  return page('계정 관리', `<p><a href="/">운영 공간으로 돌아가기</a></p>${profile}${password}${management}`, status, isAdmin);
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
  if (pathname === '/accounts' || pathname === '/password') {
    if (!member) return redirect('/login');
    if (request.method === 'GET') {
      return pathname === '/password' ? redirect('/accounts#password')
        : accountsPage(gateway, member, { success: url.searchParams.get('status') });
    }
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const fields = await form(request);
    const action = pathname === '/password' ? 'password' : fields?.get('action');
    if (action === 'password') {
      const result = await gateway.call('password', { password: fields?.get('password'), newPassword: fields?.get('newPassword') });
      if (result.ok) return redirect('/login?changed=1', cookie());
      const data = await result.json().catch(() => ({}));
      if (data.error === 'sign_in_required') return redirect('/login', cookie());
      return accountsPage(gateway, member, { action, error: data.error ?? 'service_unavailable', status: result.status });
    }
    if (member.role !== 'admin') return page('접근 권한이 없습니다', '<p><a href="/accounts">계정 관리로 돌아가기</a></p>', 403);
    if (action === 'profile') {
      const displayName = nameValue(fields.get('displayName'));
      if (!displayName) return accountsPage(gateway, member, { action, error: 'invalid_name', status: 400 });
      const changed = await gateway.call('profile', { displayName });
      return changed.ok ? redirect('/accounts?status=profile#profile')
        : accountsPage(gateway, member, { action, error: 'service_unavailable', status: changed.status });
    }
    if (action === 'approve' || action === 'revoke') {
      const id = fields.get('id');
      if (!accountPattern.test(id ?? '')) return new Response(null, { status: 400 });
      const changed = await gateway.call('approval', { id, approved: action === 'approve' });
      if (changed.ok) return redirect('/accounts?status=saved#members');
      const data = await changed.json().catch(() => ({}));
      return accountsPage(gateway, member, { action: 'update', error: data.error ?? 'service_unavailable', status: changed.status });
    }
    if (action !== 'create' && action !== 'update') return new Response(null, { status: 400 });
    const role = fields.get('role');
    const rawName = fields.get('displayName');
    const displayName = nameValue(rawName);
    const username = fields.get('username')?.trim().toLowerCase() ?? '';
    const password = fields.get('password') ?? '';
    const id = fields.get('id');
    const approval = fields.get('approved');
    const valid = Object.hasOwn(roles, role) && (action === 'create'
      ? usernamePattern.test(username) && password.length >= 10 && Buffer.byteLength(password) <= 72
      : accountPattern.test(id ?? '') && ['yes', 'no'].includes(approval));
    if (!displayName && (action === 'create' || rawName?.trim())) {
      return accountsPage(gateway, member, { action, error: 'invalid_name', status: 400, username, role });
    }
    if (!valid) return accountsPage(gateway, member, { action, error: 'invalid_request', status: 400, username, role, displayName });
    const result = action === 'create' ? await gateway.call('member:create', { username, password, role, displayName })
      : await gateway.call('member:update', { id, role, approved: approval === 'yes', displayName });
    if (result.ok) return redirect(action === 'create' ? '/accounts?status=created#create' : '/accounts?status=saved#members');
    const data = await result.json().catch(() => ({}));
    if (data.error === 'sign_in_required') return redirect('/login', cookie());
    return accountsPage(gateway, member, { action, error: data.error ?? 'service_unavailable', status: result.status, username, role, displayName });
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
  const displayName = nameValue(fields?.get('displayName'));
  if (isSignup && !displayName) return accountForm(true, 'invalid_name', false, 400);
  if (!usernamePattern.test(username) || password.length < 10 || Buffer.byteLength(password) > 72) {
    return accountForm(isSignup, 'invalid_request', false, 400);
  }
  const token = isSignup ? null : newSessionToken();
  const reply = await gateway.call(isSignup ? 'signup' : 'login', { username, password, tokenHash: sessionHash(token), ...(isSignup ? { displayName } : {}) });
  if (!reply.ok) {
    const data = await reply.json().catch(() => ({}));
    return accountForm(isSignup, data.error || 'service_unavailable', false, reply.status < 500 ? reply.status : 503);
  }
  return isSignup ? redirect('/login?registered=1') : redirect('/', cookie(token, 8 * 3600));
}

export function loginUnavailable() {
  return page('운영 공간을 준비 중입니다', '<p>계정 서비스에 연결하지 못했습니다. 잠시 후 다시 시도하세요.</p>', 503);
}
