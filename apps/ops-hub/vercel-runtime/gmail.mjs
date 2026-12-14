import { UserRefreshClient } from 'google-auth-library';
import { googleAuth } from './bindings.mjs';

const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const GCAL_BASE = 'https://www.googleapis.com/calendar/v3/calendars/';

function gmailClient(oauth) {
  if (!oauth?.client_id || !oauth?.client_secret || !oauth?.refresh_token) return null;
  return new UserRefreshClient(oauth.client_id, oauth.client_secret, oauth.refresh_token);
}

export function inquiryChannelsStatus(config) {
  return [
    {
      channel: 'komked_gmail',
      label: 'KOMKED Gmail',
      configured: Boolean(config.gmail?.komked),
      mode: config.gmail?.komked ? 'api_connected' : 'unconfigured',
      requiredEnv: config.gmail?.komked ? [] : ['GOOGLE_GMAIL_OAUTH_JSON'],
      note: config.gmail?.komked
        ? 'Gmail API 연동 활성화됨 (스레드 수집 및 승인 후 직접 회신 지원)'
        : '미연동: GOOGLE_GMAIL_OAUTH_JSON 설정 시 자동 수집 및 승인 발송 가능',
    },
    {
      channel: 'house_email',
      label: '하우스 이메일',
      configured: Boolean(config.gmail?.house),
      mode: config.gmail?.house ? 'api_connected' : 'unconfigured',
      requiredEnv: config.gmail?.house ? [] : ['GOOGLE_HOUSE_GMAIL_OAUTH_JSON'],
      note: config.gmail?.house
        ? '하우스 이메일 API 연동 활성화됨'
        : '미연동: GOOGLE_HOUSE_GMAIL_OAUTH_JSON 설정 시 자동 수집 및 승인 발송 가능',
    },
    {
      channel: 'kakao_channel',
      label: 'KOMKED 카카오톡 채널',
      configured: false,
      mode: 'manual_assisted',
      requiredEnv: ['카카오톡 채널 관리자 파트너 API / 웹훅 승인 필요'],
      note: '공식 실시간 수신 웹훅 미연결 — 수동 등록 후 AI 초안 작성·승인·답변 복사로 누락 방지',
    },
    {
      channel: 'kakao_general',
      label: 'KOMKED 일반 카카오톡 문의',
      configured: false,
      mode: 'manual_only',
      requiredEnv: [],
      note: '일반 카카오톡은 공식 외부 API를 제공하지 않아 수동 문의 등록 및 답변 추적 방식으로 운영합니다.',
    },
  ];
}

function decodeBase64Url(data) {
  if (!data || typeof data !== 'string') return '';
  try {
    return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function stripHtml(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractBody(payload) {
  if (!payload) return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data).trim();
  }
  if (Array.isArray(payload.parts)) {
    const plain = payload.parts.find(p => p.mimeType === 'text/plain' && p.body?.data);
    if (plain) return decodeBase64Url(plain.body.data).trim();
    for (const part of payload.parts) {
      const nested = extractBody(part);
      if (nested) return nested;
    }
  }
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return stripHtml(decodeBase64Url(payload.body.data));
  }
  return '';
}

function parseFromHeader(raw) {
  const value = String(raw || '').trim();
  const match = value.match(/^(?:"?([^"<]+)"?\s*)?<([^>]+)>$/);
  if (match) return { name: (match[1] || '').trim() || match[2].trim(), email: match[2].trim() };
  return { name: value, email: value };
}

function headerOf(headers, name) {
  const target = name.toLowerCase();
  return headers?.find(h => String(h.name || '').toLowerCase() === target)?.value || '';
}

export async function fetchGmailInquiries(oauth, channelKey, maxThreads = 20) {
  const client = gmailClient(oauth);
  if (!client) {
    return { status: 'unconfigured', items: [] };
  }
  const profile = await client.request({ url: GMAIL_BASE + 'profile', timeout: 8000 });
  const myEmail = String(profile.data?.emailAddress || '').toLowerCase();

  const listUrl = new URL(GMAIL_BASE + 'threads');
  listUrl.searchParams.set('q', 'in:inbox -category:promotions -category:social newer_than:30d');
  listUrl.searchParams.set('maxResults', String(Math.min(30, Math.max(5, maxThreads))));
  const listReply = await client.request({ url: listUrl, timeout: 10000 });
  const threads = Array.isArray(listReply.data?.threads) ? listReply.data.threads : [];

  const items = [];
  for (const th of threads) {
    const detailUrl = new URL(GMAIL_BASE + 'threads/' + encodeURIComponent(th.id));
    detailUrl.searchParams.set('format', 'full');
    const detail = await client.request({ url: detailUrl, timeout: 10000 });
    const msgs = Array.isArray(detail.data?.messages) ? detail.data.messages : [];
    if (!msgs.length) continue;

    const parsedMsgs = msgs.map(m => {
      const headers = m.payload?.headers || [];
      const from = parseFromHeader(headerOf(headers, 'From'));
      const subject = headerOf(headers, 'Subject') || '(제목 없음)';
      const dateStr = headerOf(headers, 'Date');
      const occurredAt = Number.isFinite(Date.parse(dateStr))
        ? new Date(dateStr).toISOString()
        : new Date(Number(m.internalDate || Date.now())).toISOString();
      const direction = myEmail && from.email.toLowerCase() === myEmail ? 'outbound' : 'inbound';
      const body = extractBody(m.payload) || String(m.snippet || '').trim();
      return {
        externalMessageId: channelKey + ':' + m.id,
        rfcMessageId: headerOf(headers, 'Message-ID'),
        direction,
        senderName: from.name,
        senderContact: from.email,
        subject,
        body: body.slice(0, 6000),
        occurredAt,
      };
    });

    const firstInbound = parsedMsgs.find(m => m.direction === 'inbound');
    if (!firstInbound) continue;
    const lastInbound = [...parsedMsgs].reverse().find(m => m.direction === 'inbound') || firstInbound;
    const lastOutbound = [...parsedMsgs].reverse().find(m => m.direction === 'outbound') || null;
    // IMPORTANT: Never mark answered just because email was read — only an actual outbound reply counts!
    const hasOutboundAfterInbound = Boolean(lastOutbound && lastOutbound.occurredAt >= lastInbound.occurredAt);

    items.push({
      externalKey: channelKey + ':' + th.id,
      channel: channelKey,
      channelAccount: myEmail,
      threadId: th.id,
      senderName: firstInbound.senderName,
      senderContact: firstInbound.senderContact,
      subject: firstInbound.subject.slice(0, 200),
      body: lastInbound.body,
      receivedAt: firstInbound.occurredAt,
      lastInboundAt: lastInbound.occurredAt,
      lastReplyAt: lastOutbound?.occurredAt || null,
      hasOutboundAfterInbound,
      messages: parsedMsgs,
    });
  }
  return { status: 'ok', account: myEmail, items };
}

function encodeMimeHeader(value) {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return '=?UTF-8?B?' + Buffer.from(clean, 'utf8').toString('base64') + '?=';
}

export async function sendGmailReply(oauth, { to, subject, body, threadId }) {
  const client = gmailClient(oauth);
  if (!client) throw new Error('gmail_unconfigured');
  const cleanTo = String(to || '').trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(cleanTo)) throw new Error('invalid_recipient');
  const replySubject = /^re:/i.test(subject || '') ? subject : 'Re: ' + (subject || 'KOMKED 문의 답변');
  const mime = [
    'To: ' + cleanTo,
    'Subject: ' + encodeMimeHeader(replySubject),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(String(body || ''), 'utf8').toString('base64'),
  ].join('\r\n');
  const raw = Buffer.from(mime, 'utf8').toString('base64url');
  const payload = threadId ? { raw, threadId } : { raw };
  const reply = await client.request({
    url: GMAIL_BASE + 'messages/send',
    method: 'POST',
    data: payload,
    timeout: 12000,
    retry: false,
  });
  return { messageId: reply.data?.id || '', threadId: reply.data?.threadId || threadId || '' };
}

// Optional Google Calendar Read-Only Integration (when GOOGLE_CALENDAR_IDS is configured)
export async function fetchGoogleCalendarMonth(config, month) {
  const sources = config.googleCalendars || [];
  if (!config.google || !sources.length) {
    return { status: 'unconfigured', events: [] };
  }
  const [year, m] = month.split('-').map(Number);
  const timeMin = new Date(Date.UTC(year, m - 1, 1, -9, 0, 0)).toISOString();
  const timeMax = new Date(Date.UTC(year, m, 1, -9, 0, 0)).toISOString();
  const auth = googleAuth(config.google, ['https://www.googleapis.com/auth/calendar.readonly']);
  const events = [];
  for (const cal of sources) {
    try {
      const url = new URL(GCAL_BASE + encodeURIComponent(cal.id) + '/events');
      url.searchParams.set('singleEvents', 'true');
      url.searchParams.set('orderBy', 'startTime');
      url.searchParams.set('timeMin', timeMin);
      url.searchParams.set('timeMax', timeMax);
      url.searchParams.set('maxResults', '250');
      const reply = await auth.request({ url, timeout: 8000 });
      for (const item of reply.data?.items || []) {
        if (item.status === 'cancelled') continue;
        const startRaw = item.start?.date || item.start?.dateTime || '';
        const endRaw = item.end?.date || item.end?.dateTime || startRaw;
        const startDate = startRaw.slice(0, 10);
        // All-day Google Calendar end dates are exclusive
        let endDate = endRaw.slice(0, 10);
        if (item.start?.date && item.end?.date && endDate > startDate) {
          const d = new Date(endDate + 'T00:00:00Z');
          d.setUTCDate(d.getUTCDate() - 1);
          endDate = d.toISOString().slice(0, 10);
        }
        events.push({
          id: 'gcal:' + item.id,
          title: String(item.summary || '(제목 없음)').trim(),
          start: startDate,
          end: endDate || startDate,
          date: startDate,
          label: cal.memberName || cal.label || 'Google Calendar',
          sourceType: cal.type === 'personal' ? 'daily' : 'major',
          visibility: item.visibility || 'default',
        });
      }
    } catch {
      // Keep remaining calendars working even if one calendar fails
    }
  }
  return { status: 'ok', events };
}
