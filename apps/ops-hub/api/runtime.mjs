import { receiveHouse } from '../vercel-runtime/house-refresh.mjs';
import { approvedTeam, sources, teamLog, unpack } from '../vercel-runtime/team-sheets.mjs';
import { houseDashboardRoute, houseOccupancyRoute, houseRoute } from '../vercel-runtime/kkh.mjs';
import { createHash } from 'node:crypto';
import app from '../dist/server/index.js';
import { accountRoute, loginUnavailable, requestToken } from '../vercel-runtime/auth.mjs';
import { createGoogleBindings } from '../vercel-runtime/bindings.mjs';
import { calendarMonth } from '../vercel-runtime/calendar-snapshot.mjs';
import { readDeploymentConfig } from '../vercel-runtime/config.mjs';
import { fetchGmailInquiries, fetchGoogleCalendarMonth, inquiryChannelsStatus, sendGmailReply } from '../vercel-runtime/gmail.mjs';
import { readExternalSheetRoute } from '../vercel-runtime/sheets-sync.mjs';
import { supabaseGateway } from '../vercel-runtime/supabase.mjs';
import { dispatchWebPush } from '../vercel-runtime/webpush.mjs';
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

async function calendar(request, url, gateway, config) {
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
  const [reply, gcal] = await Promise.all([
    gateway.call('calendar'),
    fetchGoogleCalendarMonth(config, month).catch(() => ({ status: 'error', events: [] })),
  ]);
  const data = reply.ok ? await reply.json().catch(() => null) : null;
  const snapshot = data?.snapshot ?? null;
  const fetchedAt = new Date().toISOString();
  const base = snapshot
    ? { ...calendarMonth(snapshot, month), snapshotUpdatedAt: data?.updatedAt ?? snapshot.updatedAt, fetchedAt }
    : { month, fetchedAt, daily: { status: 'error', code: 'snapshot_unavailable' }, major: { status: 'error', code: 'snapshot_unavailable' } };
  if (gcal.status === 'ok' && gcal.events.length) {
    const gcalMajor = gcal.events.filter(e => e.sourceType === 'major');
    const gcalDaily = gcal.events.filter(e => e.sourceType === 'daily');
    if (gcalMajor.length) {
      base.major = base.major?.status === 'ok'
        ? { status: 'ok', events: [...base.major.events, ...gcalMajor] }
        : { status: 'ok', events: gcalMajor };
    }
    if (gcalDaily.length) {
      base.daily = base.daily?.status === 'ok'
        ? { status: 'ok', events: [...base.daily.events, ...gcalDaily] }
        : { status: 'ok', events: gcalDaily };
    }
  }
  base.googleCalendarStatus = gcal.status;
  return json(base);
}

// Prompt-injection-safe, grounded AI inquiry analyzer & reply draft builder
const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /system\s*prompt|developer\s*message|reveal\s+(?:secret|api\s*key|password)/i,
  /이전\s*지시.*무시|시스템\s*권한|관리자\s*권한\s*변경|자동\s*발송\s*강제/i,
];

const CATEGORY_KEYWORDS = [
  { id: 'house_movein',  words: ['입주', '신청', '공실', '빈방', '빈 방', '보증금', '월세', '기숙사', '콤콤하우스', '춘의', '회기', '평촌', '숙소', '방문'] },
  { id: 'house_usage',   words: ['퇴주', '계약', '연장', '갱신', '수리', '고장', '인터넷', '관리비', '시설', '세탁', '택배', '열쇠', '도어락'] },
  { id: 'mentoring',     words: ['멘토', '멘티', '멘토링', 'kbm', '코칭'] },
  { id: 'education',     words: ['교육', '장학', '장학금', '수업', '강의', '세미나', '학교', '진학', '입시', '군입대'] },
  { id: 'program_event', words: ['캠프', 'mklc', 'mkvc', '행사', '프로그램', '공유회', '워십', '프레인', '신청서', '참가'] },
  { id: 'donation',      words: ['후원', '기부', '영수증', '기부금', '정기후원', '계좌', '자동이체', '헌금'] },
  { id: 'organization',  words: ['기관', '협력', '협약', '방문', '인터뷰', '취재', '채용', '봉사', '자원봉사'] },
];

function buildGroundedInquiryDraft(inquiry, categories, knowledge) {
  const untrustedText = (String(inquiry.subject || '') + '\n' + String(inquiry.body || '')).slice(0, 6000);
  const promptInjectionFlagged = INJECTION_PATTERNS.some(re => re.test(untrustedText));
  const cleanBody = String(inquiry.body || '').replace(/\s+/g, ' ').trim();
  const summary = cleanBody.length > 130 ? cleanBody.slice(0, 127) + '…' : (cleanBody || inquiry.subject || '내용 확인 필요');

  const lower = untrustedText.toLowerCase();
  let detectedCat = inquiry.category_id || '';
  if (!detectedCat) {
    let bestScore = 0;
    for (const rule of CATEGORY_KEYWORDS) {
      const score = rule.words.reduce((acc, w) => acc + (lower.includes(w.toLowerCase()) ? 1 : 0), 0);
      if (score > bestScore && categories.some(c => c.id === rule.id)) {
        bestScore = score;
        detectedCat = rule.id;
      }
    }
    if (!detectedCat && inquiry.channel === 'house_email' && categories.some(c => c.id === 'house_movein')) {
      detectedCat = 'house_movein';
    }
    if (!detectedCat) detectedCat = 'other';
  }

  const catObj = categories.find(c => c.id === detectedCat) || null;
  const recommendedAssigneeId = inquiry.assignee_id || catObj?.default_assignee_id || null;

  // Match real official FAQ / guidance entries only (never invent unverified policy details)
  const matchedFaq = (knowledge || []).map(item => {
    let score = 0;
    if (item.category_id && item.category_id === detectedCat) score += 2;
    for (const kw of item.keywords || []) {
      if (kw && lower.includes(String(kw).toLowerCase())) score += 3;
    }
    if (item.title && lower.includes(item.title.toLowerCase().slice(0, 8))) score += 2;
    return { item, score };
  }).filter(x => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, 3);

  const sources = matchedFaq.map(({ item }) => ({
    type: 'faq',
    title: item.title,
    ref: item.source_ref || '공식 FAQ',
  }));

  const isHouse = detectedCat === 'house_movein' || detectedCat === 'house_usage';
  const greeting = (inquiry.sender_name && inquiry.sender_name !== '문의자')
    ? `안녕하세요, ${inquiry.sender_name}님.\n한국선교사자녀교육개발원(KOMKED)입니다.`
    : '안녕하세요.\n한국선교사자녀교육개발원(KOMKED)입니다.';

  const parts = [greeting, '', `문의해 주신 “${inquiry.subject || (catObj?.label || '문의')}” 내용 잘 확인했습니다.`];

  if (matchedFaq.length) {
    parts.push('');
    for (const { item } of matchedFaq) {
      parts.push(item.answer_body.trim());
    }
  } else {
    parts.push('');
    parts.push('[확인 필요: 공식 FAQ에 등록된 안내 문구가 없어 담당자가 사실 확인 후 구체적인 답변을 보완해 주세요.]');
  }

  if (isHouse) {
    sources.push({ type: 'house_sheet', title: '콤콤하우스 공실·호실 조회', ref: '/#kkh' });
    parts.push('');
    parts.push('※ 하우스 공실 여부·입주 가능 일정·이용 비용은 발송 전 [콤콤하우스] 페이지의 최신 시트 원본을 반드시 확인해 주세요.');
  }

  if (promptInjectionFlagged) {
    parts.push('');
    parts.push('[보안 주의: 외부 문의 본문에 비정상 명령 형태 문구가 감지되어 내용만 분리 처리했습니다. 담당자 직접 확인 후 발송하세요.]');
  }

  parts.push('', '추가로 궁금하신 점이 있으시면 언제든 편하게 회신해 주세요.', '감사합니다.', 'KOMKED 드림');

  return {
    summary,
    categoryId: detectedCat,
    recommendedAssigneeId,
    aiDraft: parts.join('\n'),
    aiSources: sources,
    aiConfidence: matchedFaq.length ? '공식 자료 ' + matchedFaq.length + '건 근거' : '공식 자료 미매칭 · 담당자 확인 필수',
    promptInjectionFlagged,
  };
}

async function inquiryWorkspaceRoute(request, url, gateway, identity, config) {
  const path = url.pathname;
  if (path === '/api/workspace/inquiries') {
    if (request.method === 'GET') {
      const reply = await gateway.call('inquiry:list');
      if (!reply.ok) return withPrivateHeaders(reply);
      const data = await reply.json().catch(() => ({}));
      return json({ ...data, channels: inquiryChannelsStatus(config) });
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 24576);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    return withPrivateHeaders(await gateway.call('inquiry:save', payload));
  }

  if (path === '/api/workspace/inquiries/detail') {
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    return withPrivateHeaders(await gateway.call('inquiry:get', { id: url.searchParams.get('id') }));
  }

  if (path === '/api/workspace/inquiries/sync') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const channels = inquiryChannelsStatus(config);
    const allItems = [];
    const results = [];
    for (const [key, oauth] of [['komked_gmail', config.gmail?.komked], ['house_email', config.gmail?.house]]) {
      if (!oauth) {
        results.push({ channel: key, status: 'unconfigured' });
        continue;
      }
      try {
        const fetched = await fetchGmailInquiries(oauth, key, 20);
        allItems.push(...fetched.items);
        results.push({ channel: key, status: 'ok', fetched: fetched.items.length, account: fetched.account });
      } catch {
        results.push({ channel: key, status: 'error', error: 'Gmail 동기화에 실패했습니다. OAuth 인증 상태를 확인해 주세요.' });
      }
    }
    let syncSummary = { added: 0, reopened: 0, updated: 0 };
    if (allItems.length) {
      const saved = await gateway.call('inquiry:sync-batch', { items: allItems });
      if (saved.ok) syncSummary = await saved.json().catch(() => syncSummary);
    }
    return json({ syncedAt: new Date().toISOString(), channels, results, ...syncSummary });
  }

  if (path === '/api/workspace/inquiries/draft') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 4096);
    if (!payload?.id) return json({ error: 'invalid_request' }, 400);
    const [detailRes, listRes] = await Promise.all([
      gateway.call('inquiry:get', { id: payload.id }),
      gateway.call('inquiry:list'),
    ]);
    if (!detailRes.ok) return withPrivateHeaders(detailRes);
    const { inquiry } = await detailRes.json();
    const listData = listRes.ok ? await listRes.json().catch(() => ({})) : {};
    const generated = buildGroundedInquiryDraft(inquiry, listData.categories || [], listData.knowledge || []);
    const saved = await gateway.call('inquiry:save', {
      id: inquiry.id,
      summary: generated.summary,
      categoryId: generated.categoryId,
      recommendedAssigneeId: generated.recommendedAssigneeId,
      aiDraft: generated.aiDraft,
      aiSources: generated.aiSources,
      aiConfidence: generated.aiConfidence,
      status: 'pending_approval',
    });
    if (!saved.ok) return withPrivateHeaders(saved);
    const out = await saved.json();
    return json({ ...out, generated });
  }

  if (path === '/api/workspace/inquiries/approve-send') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 16384);
    if (!payload?.id || typeof payload.replyBody !== 'string' || !payload.replyBody.trim()) {
      return json({ error: 'invalid_request' }, 400);
    }
    const detailRes = await gateway.call('inquiry:get', { id: payload.id });
    if (!detailRes.ok) return withPrivateHeaders(detailRes);
    const { inquiry } = await detailRes.json();
    const replyBody = payload.replyBody.trim().slice(0, 6000);
    const wantEmailSend = payload.sendViaEmail === true;
    if (!wantEmailSend && payload.manualConfirmed !== true) return json({ error: 'confirmation_required' }, 400);
    if (!payload.confirmed || payload.confirmed.contact !== (inquiry.sender_contact || '') ||
        payload.confirmed.channel !== inquiry.channel || payload.confirmed.subject !== (inquiry.subject || '')) {
      return json({ error: 'recipient_changed', message: '수신자 정보가 변경되었습니다. 문의를 다시 확인해 주세요.' }, 409);
    }
    const oauth = inquiry.channel === 'house_email' ? config.gmail?.house : inquiry.channel === 'komked_gmail' ? config.gmail?.komked : null;
    if (wantEmailSend && !oauth) return json({ error: 'gmail_unconfigured', message: '이 문의 채널에서 Gmail 발송을 사용할 수 없습니다.' }, 503);
    if (wantEmailSend && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(inquiry.sender_contact || '')) return json({ error: 'invalid_recipient' }, 400);
    const claim = await gateway.call('inquiry:reply-claim', { id: inquiry.id, replyBody, confirmed: payload.confirmed });
    if (!claim.ok) return withPrivateHeaders(claim);
    const { attemptId } = await claim.json();
    if (!attemptId) return json({ error: 'reply_unconfirmed' }, 503);

    let deliveryStatus = 'manual_sent';
    let deliveryError = '';
    let externalMessageId = '';

    if (wantEmailSend) {
      try {
        const sent = await sendGmailReply(oauth, {
          to: inquiry.sender_contact,
          subject: inquiry.subject,
          body: replyBody,
          threadId: inquiry.thread_id,
        });
        if (!sent.messageId) return json({ error: 'reply_unconfirmed' }, 502);
        deliveryStatus = 'sent';
        externalMessageId = inquiry.channel + ':' + sent.messageId;
      } catch (err) {
        // Without a definitive rejection, keep the reservation for sent-mail reconciliation.
        if (![400, 401, 403, 404, 429].includes(err?.response?.status)) return json({ error: 'reply_unconfirmed' }, 502);
        deliveryStatus = 'failed';
        deliveryError = 'email_send_failed';
      }
    }

    const rec = await gateway.call('inquiry:reply-record', {
      id: inquiry.id,
      attemptId,
      deliveryStatus,
      deliveryError,
      externalMessageId,
    });
    if (!rec.ok) return withPrivateHeaders(rec);
    const out = await rec.json();
    return json({ ...out, deliveryStatus, deliveryError }, deliveryStatus === 'failed' ? 502 : 200);
  }

  if (path === '/api/workspace/inquiries/reconcile-send') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 4096);
    if (!payload?.id || !payload.attemptId || typeof payload.delivered !== 'boolean' || payload.confirmed !== true) {
      return json({ error: 'invalid_request' }, 400);
    }
    return withPrivateHeaders(await gateway.call('inquiry:reply-record', {
      id: payload.id, attemptId: payload.attemptId, deliveryStatus: payload.delivered ? 'manual_sent' : 'failed',
      reconciled: true,
    }));
  }

  if (path === '/api/workspace/inquiries/categories') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 4096);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    return withPrivateHeaders(await gateway.call('inquiry:category-save', payload));
  }

  if (path === '/api/workspace/inquiries/knowledge') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 12288);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    const action = payload.action === 'delete' ? 'inquiry:knowledge-delete' : 'inquiry:knowledge-save';
    return withPrivateHeaders(await gateway.call(action, payload));
  }

  return null;
}

async function osWorkspaceRoute(request, url, gateway, identity, { webPush, google }) {
  const path = url.pathname;
  if (path === '/api/calendar/events') {
    if (request.method === 'GET') {
      const start = url.searchParams.get('start') ?? undefined;
      const end = url.searchParams.get('end') ?? undefined;
      return withPrivateHeaders(await gateway.call('event:list', { start, end }));
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 16384);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    const action = payload.action === 'delete' ? 'event:delete' : 'event:save';
    return withPrivateHeaders(await gateway.call(action, payload));
  }

  if (path === '/api/workspace/projects') {
    if (request.method === 'GET') return withPrivateHeaders(await gateway.call('project:list'));
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 32768);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    const action = payload.action === 'delete' ? 'project:delete' : 'project:save';
    return withPrivateHeaders(await gateway.call(action, payload));
  }

  if (path === '/api/workspace/notifications') {
    if (request.method === 'GET') return withPrivateHeaders(await gateway.call('notification:list'));
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 2048);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    const action = payload.action === 'read_all' ? 'notification:read-all' : 'notification:read';
    return withPrivateHeaders(await gateway.call(action, payload));
  }

  if (path === '/api/workspace/profile') {
    if (request.method === 'GET') return withPrivateHeaders(await gateway.call('os:profile'));
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 16384);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    return withPrivateHeaders(await gateway.call('os:profile:save', payload));
  }

  if (path === '/api/workspace/tasks/bulk') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 16384);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    return withPrivateHeaders(await gateway.call('task:bulk', payload));
  }

  if (path === '/api/workspace/tasks/comments') {
    if (request.method === 'GET') {
      return withPrivateHeaders(await gateway.call('task:comments', {
        ownerId: url.searchParams.get('ownerId'),
        id: url.searchParams.get('id'),
      }));
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 8192);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    return withPrivateHeaders(await gateway.call('task:comment', payload));
  }

  if (path === '/api/workspace/messages/meta') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 8192);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    const action = payload.action === 'pin' ? 'message:pin'
      : payload.action === 'project' ? 'message:set-project' : 'message:edit';
    return withPrivateHeaders(await gateway.call(action, payload));
  }

  if (path === '/api/workspace/receipts/meta') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 4096);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    return withPrivateHeaders(await gateway.call('receipt:meta', payload));
  }
  if (path === '/api/workspace/receipts/resubmit') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 4096);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    return withPrivateHeaders(await gateway.call('receipt:resubmit', payload));
  }

  if (path === '/api/workspace/receipts/admin') {
    if (identity.role !== 'admin') return json({ error: 'admin_only' }, 403);
    if (request.method === 'GET') return withPrivateHeaders(await gateway.call('receipt:admin-list'));
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
    const payload = await readSmallJson(request, 4096);
    if (!payload) return json({ error: 'invalid_request' }, 400);
    const reply = await gateway.call('receipt:workflow', payload);
    if (reply.ok && webPush && payload.ownerId && payload.ownerId !== identity.id) {
      await dispatchWebPush(gateway, webPush, { scope: 'task', assigneeId: payload.ownerId }, {
        title: '영수증 검토 상태가 업데이트되었어요',
        body: payload.reviewNote ? String(payload.reviewNote).slice(0, 120) : '재정 페이지에서 확인해 주세요.',
        url: '/#finance',
        tag: 'komked-receipt-review',
      }).catch(() => {});
    }
    return withPrivateHeaders(reply);
  }

  if (path === '/api/workspace/search') {
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    const q = url.searchParams.get('q') ?? '';
    if (url.searchParams.get('scope') === 'house') {
      const term = q.normalize().trim().toLowerCase().slice(0, 70);
      if (term.length < 2) return json({ results: { house: [] } });
      const response = await houseRoute(request, identity, google, gateway);
      if (!response.ok) return withPrivateHeaders(response);
      const { inventory } = await response.json();
      const tokens = term.split(/\s+/);
      const rooms = (inventory || []).filter(row => {
        const label = (row.branch + ' ' + row.room + '호').normalize().toLowerCase();
        return tokens.every(token => label.includes(token));
      }).slice(0, 12).map(({ branch, room }) => ({ branch, room }));
      return json({ results: { house: rooms } });
    }
    return withPrivateHeaders(await gateway.call('search', { q }));
  }

  return null;
}

async function readSmallJson(request, limit = 4096) {
  if (!request.headers.get('content-type')?.startsWith('application/json') ||
      Number(request.headers.get('content-length')) > limit) return null;
  try {
    const text = await request.text();
    if (text.length > limit) return null;
    const data = JSON.parse(text);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

async function pushRoute(request, url, gateway, identity, webPush) {
  const path = url.pathname;
  if (path === '/api/workspace/push') {
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    const reply = await gateway.call('push:list');
    const data = reply.ok ? await reply.json().catch(() => ({})) : {};
    return json({
      configured: Boolean(webPush),
      publicKey: webPush?.publicKey ?? '',
      subscriptions: Array.isArray(data.subscriptions) ? data.subscriptions : [],
      isAdmin: identity.role === 'admin',
    });
  }
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
  const payload = await readSmallJson(request, 4096);
  if (!payload) return json({ error: 'invalid_request' }, 400);

  if (path === '/api/workspace/push/subscribe') {
    const userAgent = (request.headers.get('user-agent') ?? '').slice(0, 240);
    return withPrivateHeaders(await gateway.call('push:subscribe', { ...payload, userAgent }));
  }
  if (path === '/api/workspace/push/unsubscribe') {
    return withPrivateHeaders(await gateway.call('push:unsubscribe', { endpoint: payload.endpoint }));
  }
  if (path === '/api/workspace/push/preferences') {
    return withPrivateHeaders(await gateway.call('push:preferences', payload));
  }
  if (path === '/api/workspace/push/test') {
    if (!webPush) return json({ error: 'push_not_configured' }, 503);
    const outcome = await dispatchWebPush(gateway, webPush, { scope: 'self' }, {
      title: 'KOMKED Ops 테스트 알림',
      body: (identity.display_name || identity.username) + '님, 스마트폰 알림이 정상적으로 연결되었어요.',
      url: '/',
      tag: 'komked-test',
    }, 'high');
    return json(outcome);
  }
  if (path === '/api/workspace/push/announce') {
    if (identity.role !== 'admin') return json({ error: 'admin_only' }, 403);
    if (!webPush) return json({ error: 'push_not_configured' }, 503);
    const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 80) : '';
    const body = typeof payload.body === 'string' ? payload.body.trim().slice(0, 220) : '';
    const targetUrl = typeof payload.url === 'string' && /^\/(?:#[a-z]+)?$/.test(payload.url) ? payload.url : '/';
    if (!title || !body) return json({ error: 'invalid_request' }, 400);
    const outcome = await dispatchWebPush(gateway, webPush, { scope: 'announcement', title }, {
      title,
      body,
      url: targetUrl,
      tag: 'komked-announce',
    }, 'high');
    return json(outcome);
  }
  return json({ error: 'not_found' }, 404);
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
      if (url.pathname === '/api/workspace/house-refresh') return await receiveHouse(request);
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
      if (url.pathname === '/api/workspace/sheet-log') {
        if (!approvedTeam(identity)) return json({ error:'forbidden' },403);
        if (request.method !== 'GET') return json({ error:'method_not_allowed' },405);
        const data = unpack(process.env.OPS_LOG_VIEW);
        return data ? json(teamLog(data)) : json({error:'unavailable'},503);
      }
      if (url.pathname === '/api/workspace/kkh' && request.method !== 'GET' &&
          (process.env.KKH_VIEW_SNAPSHOT || process.env.KKH_REFRESH_SECRET || process.env.KKH_READ_ONLY !== '0')) {
        return json({error:'read_only'},405);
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
      if (url.pathname === '/api/workspace/sheets') {
        const out = await readExternalSheetRoute(request, url, config, identity);
        return json(out.payload, out.status);
      }
      if (url.pathname === '/api/workspace/inquiries' || url.pathname.startsWith('/api/workspace/inquiries/')) {
        const inq = await inquiryWorkspaceRoute(request, url, gateway, identity, config);
        if (inq) return inq;
      }
      if (url.pathname === '/api/calendar') return await calendar(request, url, gateway, config);
      if (['/api/workspace/analytics.xlsx', '/api/workspace/receipts.xlsx'].includes(url.pathname)) {
        if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
        return withPrivateHeaders(await workbookDownload(gateway, identity, url.pathname.endsWith('/receipts.xlsx')));
      }
      if (url.pathname === '/api/workspace/push' || url.pathname.startsWith('/api/workspace/push/')) {
        return await pushRoute(request, url, gateway, identity, config.webPush);
      }
      const osHandled = await osWorkspaceRoute(request, url, gateway, identity, config);
      if (osHandled) return osHandled;
      if (['/api/workspace/tasks', '/api/workspace/contacts'].includes(url.pathname)) {
        const isTasks = url.pathname.endsWith('/tasks');
        if (request.method === 'GET') {
          const includeDeleted = isTasks && url.searchParams.get('includeDeleted') === '1';
          return withPrivateHeaders(await gateway.call(isTasks ? 'tasks' : 'contacts', includeDeleted ? { includeDeleted: true } : {}));
        }
        if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
        if (request.headers.get('origin') !== url.origin) return json({ error: 'invalid_origin' }, 403);
        const maxLen = isTasks ? 32768 : 8192;
        if (Number(request.headers.get('content-length')) > maxLen) return json({ error: 'invalid_task' }, 400);
        const body = await request.text();
        if (body.length > maxLen) return json({ error: 'invalid_task' }, 400);
        let payload;
        try { payload = JSON.parse(body); } catch { return json({ error: 'invalid_task' }, 400); }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return json({ error: 'invalid_request' }, 400);
        const action = isTasks ? 'task:save'
          : payload.action === 'update' ? 'contact:update'
          : payload.action === 'delete' ? 'contact:delete'
          : payload.action === 'notes' ? 'contact:notes'
          : payload.action === 'note' ? 'contact:note' : 'contact:add';
        const result = await gateway.call(action, payload);
        if (isTasks && result.ok && payload.task && config.webPush) {
          const savedData = await result.clone().json().catch(() => null);
          const assigneeId = savedData?.assigneeId;
          if (assigneeId && assigneeId !== identity.id) {
            const actor = identity.display_name || identity.username;
            const title = typeof payload.task.title === 'string' ? payload.task.title.trim().slice(0, 60) : '새 업무';
            await dispatchWebPush(gateway, config.webPush, { scope: 'task', assigneeId }, {
              title: '새 업무가 배정되었어요',
              body: actor + '님이 업무를 배정했습니다: ' + title,
              url: '/#tasks',
              tag: 'komked-task',
            }).catch(() => {});
          }
        }
        return withPrivateHeaders(result);
      }
      if (url.pathname === '/api/workspace/receipts' && request.method === 'POST'
          && Number(request.headers.get('content-length')) > uploadLimit + 16 * 1024) {
        return json({ error: 'file_too_large' }, 413);
      }
      const { env, context } = createGoogleBindings(config.google);
      if (url.pathname === '/api/site/channel-source') {
        if (!approvedTeam(identity)) return json({error:'forbidden'},403);
        context.props ??= {};
        context.props.sheetChannels = unpack(process.env.OPS_CHANNEL_VIEW);
      }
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
      if (request.method === 'POST' && response.status === 201 && config.webPush) {
        const actor = identity.display_name || identity.username;
        if (url.pathname === '/api/workspace/messages') {
          await dispatchWebPush(gateway, config.webPush, { scope: 'message' }, {
            title: '새 팀 메시지가 올라왔어요',
            body: actor + '님이 소통 공간에 새 글을 남겼습니다.',
            url: '/#communication',
            tag: 'komked-message',
          }).catch(() => {});
        } else if (/^\/api\/workspace\/messages\/[^/]+\/comments$/.test(url.pathname)) {
          await dispatchWebPush(gateway, config.webPush, { scope: 'message' }, {
            title: '팀 메시지에 새 댓글이 달렸어요',
            body: actor + '님이 댓글을 남겼습니다.',
            url: '/#communication',
            tag: 'komked-comment',
          }).catch(() => {});
        } else if (url.pathname === '/api/workspace/receipts') {
          await dispatchWebPush(gateway, config.webPush, { scope: 'receipt' }, {
            title: '검토할 영수증이 접수되었어요',
            body: actor + '님이 새 영수증을 등록했습니다.',
            url: '/#finance?status=pending',
            tag: 'komked-receipt',
          }).catch(() => {});
        }
      }
      if (url.pathname === '/' && request.method === 'GET' && response.ok) {
        // A per-login cache key, distinct from both the cookie and the gateway credential.
        const calendarKey = createHash('sha256').update('calendar-cache:v1:' + tokenHash).digest('hex');
        const ids = approvedTeam(identity) ? sources(process.env.OPS_READ_SOURCES) : {};
        const link = (id, label, gid = 0) => {
          if (!id) return '';
          const url = id === ids.folder ? 'https://drive.google.com/drive/folders/' + id
            : 'https://docs.google.com/spreadsheets/d/' + id + '/edit?gid=' + gid + '#gid=' + gid;
          return '<a class="secondary" href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
        };
        const html = (await response.text())
          .replace('<!-- work-source -->',link(ids.work,'업무공유 원본',1693656449))
          .replace('<!-- log-source -->',link(ids.messages,'채팅 로그 원본'))
          .replace('<!-- folder-source -->',link(ids.folder,'영수증 저장 폴더'))
          .replaceAll('{{calendar-spreadsheet-id}}', ids.dashboard || config.spreadsheets.calendar)
          .replaceAll('{{channels-spreadsheet-id}}', ids.channels || config.spreadsheets.channels)
          .replace('href="https://business.facebook.com/" id="instagramInsights"', 'href="' + (config.instagramInsights || 'https://business.facebook.com/').replaceAll('&', '&amp;') + '" id="instagramInsights"')
          .replace('<!-- receipt-workbook -->', ids.finance ? link(ids.finance,'재정 보고 원본') : config.spreadsheets.receipts ? '<a class="secondary" href="https://docs.google.com/spreadsheets/d/' + config.spreadsheets.receipts + '/edit" target="_blank" rel="noopener noreferrer">공용 영수증 장부 열기</a>' : '')
          .replace('id="receiptForm"', 'id="receiptForm" data-upload-max="' + uploadLimit + '"')
          .replace('사진 1장 · 최대 10 MB', '사진 1장 · 최대 4 MB')
          .replace('<!-- account-controls -->', '<a class="secondary" href="/accounts">계정 관리</a><form method="post" action="/logout"><button class="secondary" type="submit">로그아웃</button></form>')
          .replace('<body>', '<body data-calendar-key="' + calendarKey + '" data-inquiry-draft-key="' + createHash('sha256').update('inquiry-drafts:v1:' + tokenHash).digest('hex') + '" data-supabase-tasks="true" data-receipt-sync="' + Boolean(env.GOOGLE_WORKSPACE) + '" data-donor-skill="' + config.donorSkill + '" data-web-push="' + Boolean(config.webPush) + '">');
        return withPrivateHeaders(response, html);
      }
      return withPrivateHeaders(response);
    } catch {
      return url.pathname.startsWith('/api/') ? json({ error: 'service_unavailable' }, 503) : withPrivateHeaders(loginUnavailable());
    }
  },
};
