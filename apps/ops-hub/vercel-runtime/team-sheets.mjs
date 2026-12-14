import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

// Pin the read-only sources without shipping private Drive links in the bundle.
const pins = {
  "dashboard": "e8ab7dca005e172e5c51ebdda5fb996dcf06ef5f85504ab24280ce86bc484c83",
  "work": "59f124195e78ccdb624bca64a7bb05d03365b8ee2e4016b2e4e0d397e70cb568",
  "finance": "62c7ce3385b44fa6cad28e6318d3035f997dbcbe513541d2b71fb66cb38cd324",
  "folder": "139c59bac608ab13cddb82a008b47cd44c1b281664b9eecd2eb81a8231ea7656",
  "channels": "17dda400c694e615f0356cf84dc0b52af2dbd38ac4d218431ec0292aa2403f8c",
  "messages": "158237638ec3a5954f62ced43bffe50ab8b744c1c2d22d9e13cf97e8874fa2d0"
};
const digest = id => createHash('sha256').update(id).digest('hex');
export const readOnlySource = id => !!id && Object.values(pins).includes(digest(id));
export const approvedTeam = user => Boolean(user?.id && user.approved !== false && ['admin','member'].includes(user.role));

export function sources(encoded) {
  if (!encoded) return {};
  let ids;
  try { ids = JSON.parse(encoded); } catch { return {}; }
  for (const [key,hash] of Object.entries(pins)) {
    if (typeof ids?.[key] !== 'string' || digest(ids[key]) !== hash) return {};
  }
  return ids;
}

export function unpack(encoded) {
  if (!encoded) return null;
  const raw = gunzipSync(Buffer.from(encoded, 'base64'), {maxOutputLength: 1024 * 1024});
  const data = JSON.parse(raw.toString());
  if (new Date(data.capturedAt).toISOString() !== data.capturedAt) throw Error('Invalid capture');
  return data;
}

export function teamLog(data) {
  const keys = ['time','author','recipient','body','summary','priority','tags'];
  const rows = data.rows.filter(row => Array.isArray(row) && String(row[3] ?? '').trim())
    .map(row => Object.fromEntries(keys.map((key,i) => [key,String(row[i] ?? '')])))
    .sort((a,b) => b.time.localeCompare(a.time, 'ko', {numeric:true}));
  return {capturedAt:data.capturedAt, rows};
}
