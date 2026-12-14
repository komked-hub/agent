import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

const KEY_INFO_PREFIX = Buffer.from('WebPush: info\0', 'ascii');
const CEK_INFO = Buffer.from('Content-Encoding: aes128gcm\0', 'ascii');
const NONCE_INFO = Buffer.from('Content-Encoding: nonce\0', 'ascii');
const RECORD_SIZE = 4096;

function fromBase64Url(value) {
  const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (value.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function toBase64Url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

export function validPushEndpoint(value) {
  if (typeof value !== 'string' || value.length < 20 || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')) return false;
    return true;
  } catch {
    return false;
  }
}

export function parseVapidConfig(env) {
  const publicKey = env.OPS_VAPID_PUBLIC_KEY?.trim() ?? '';
  const privateKey = env.OPS_VAPID_PRIVATE_KEY?.trim() ?? '';
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(publicKey) || !/^[A-Za-z0-9_-]{40,60}$/.test(privateKey)) {
    return null;
  }
  const pubBytes = fromBase64Url(publicKey);
  const privBytes = fromBase64Url(privateKey);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04 || privBytes.length !== 32) return null;

  const rawSubject = env.OPS_VAPID_SUBJECT?.trim() || 'mailto:ops@komked.org';
  const subject = /^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/[^\s]+)$/.test(rawSubject)
    ? rawSubject : 'mailto:ops@komked.org';

  try {
    const keyObject = createPrivateKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: toBase64Url(pubBytes.subarray(1, 33)),
        y: toBase64Url(pubBytes.subarray(33, 65)),
        d: toBase64Url(privBytes),
      },
      format: 'jwk',
    });
    return { publicKey, subject, keyObject };
  } catch {
    return null;
  }
}

function vapidAuthorization(endpoint, vapid) {
  const audience = new URL(endpoint).origin;
  const header = toBase64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = toBase64Url(Buffer.from(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: vapid.subject,
  })));
  const input = header + '.' + claims;
  const signature = sign('sha256', Buffer.from(input, 'ascii'), {
    key: vapid.keyObject,
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${input}.${toBase64Url(signature)}, k=${vapid.publicKey}`;
}

export function encryptWebPushPayload(subscription, payload) {
  const uaPublic = fromBase64Url(subscription.p256dh);
  const authSecret = fromBase64Url(subscription.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) {
    throw new Error('Invalid push subscription keys');
  }
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  if (plaintext.length > 3800) throw new Error('Push payload too large');

  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([KEY_INFO_PREFIX, uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, CEK_INFO, 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, NONCE_INFO, 12));

  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(RECORD_SIZE, 0);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, encrypted]);
}

async function sendOne(subscription, payload, vapid, urgency = 'normal') {
  if (!validPushEndpoint(subscription?.endpoint)) return { ok: false, expired: true };
  let body;
  try {
    body = encryptWebPushPayload(subscription, payload);
  } catch {
    return { ok: false, expired: true };
  }
  const response = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidAuthorization(subscription.endpoint, vapid),
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: '86400',
      Urgency: urgency,
    },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 404 || response.status === 410) {
    return { ok: false, expired: true };
  }
  return { ok: response.ok, expired: false };
}

export async function dispatchWebPush(gateway, vapid, scopePayload, notification, urgency = 'normal') {
  if (!vapid) return { configured: false, sent: 0, failed: 0, total: 0 };
  const reply = await gateway.call('push:targets', scopePayload).catch(() => null);
  if (!reply?.ok) return { configured: true, sent: 0, failed: 0, total: 0, error: reply?.status ?? 503 };
  const data = await reply.json().catch(() => null);
  const targets = Array.isArray(data?.targets) ? data.targets : [];
  if (!targets.length) return { configured: true, sent: 0, failed: 0, total: 0 };

  const results = await Promise.allSettled(
    targets.map(sub => sendOne(sub, notification, vapid, urgency).then(outcome => ({ ...outcome, endpoint: sub.endpoint }))),
  );
  let sent = 0;
  let failed = 0;
  const expired = [];
  for (const item of results) {
    if (item.status === 'fulfilled' && item.value.ok) {
      sent++;
    } else {
      failed++;
      if (item.status === 'fulfilled' && item.value.expired && item.value.endpoint) {
        expired.push(item.value.endpoint);
      }
    }
  }
  if (expired.length) {
    await gateway.call('push:prune', { endpoints: expired }).catch(() => {});
  }
  return { configured: true, sent, failed, total: targets.length };
}
