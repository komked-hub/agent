import { createHmac, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { getCache } from '@vercel/functions';
import { houseView } from './kkh-view.mjs';

const enabled = key => /^[a-f0-9]{64}$/.test(key || '');
const period = 30 * 60 * 1000;
const derive = (key, usage) => createHmac('sha256', key).update('kkh-v1:' + usage).digest();
const cacheId = key => derive(key,'id').toString('hex');

async function cached(cache, key) {
  const value = await cache.get(cacheId(key));
  if (!value) return;
  const block = Buffer.from(value,'base64');
  const cipher = createDecipheriv('aes-256-gcm',derive(key,'view'),block.subarray(0,12));
  cipher.setAuthTag(block.subarray(12,28));
  return Buffer.concat([cipher.update(block.subarray(28)),cipher.final()]).toString();
}

export async function currentHouse(view, env = process.env, cache) {
  const key = env.KKH_REFRESH_SECRET;
  if (enabled(key)) {
    try {
      const encoded = await cached(cache || getCache(),key);
      if (encoded) {
        const result = houseView(encoded,view);
        return {...result, automatic:true, stale:Date.now() - Date.parse(result.capturedAt) > period + 300000};
      }
    } catch { /* Preserve the approved production fallback if the cache is unavailable. */ }
  }
  return {...houseView(env.KKH_VIEW_SNAPSHOT,view), automatic:false, stale:enabled(key)};
}

// This write-only endpoint accepts an authenticated projection. It never returns resident data.
export async function receiveHouse(request, env = process.env, cache) {
  const key = env.KKH_REFRESH_SECRET;
  const reply = status => new Response(null,{status,headers:{'Cache-Control':'private, no-store'}});
  if (!enabled(key)) return reply(404);
  if (request.method !== 'POST') return reply(405);
  const mac = request.headers.get('x-kkh-signature');
  if (!/^[a-f0-9]{64}$/.test(mac || '')) return reply(403);
  if (Number(request.headers.get('content-length')) > 200000) return reply(413);
  const raw = await request.text();
  if (raw.length > 200000) return reply(413);
  if (!timingSafeEqual(Buffer.from(mac,'hex'),createHmac('sha256',key).update(raw).digest())) return reply(403);
  let encoded, time;
  try {
    const {version,capturedAt,inventory,records,occupancy,stats} = JSON.parse(raw);
    time = Date.parse(capturedAt);
    if (!Number.isFinite(time) || Math.abs(Date.now() - time) > 300000) return reply(409);
    const shapes = [[inventory,2],[records,10],[occupancy,4],[stats,10]];
    if (shapes.some(([rows,width]) => !Array.isArray(rows) || rows.some(r=>!Array.isArray(r) || r.length !== width))) return reply(422);
    if (records.some(row=>row[3]==='입주예정자' && row[4])) return reply(422);
    encoded = gzipSync(JSON.stringify({version,capturedAt,inventory,records,occupancy,stats})).toString('base64');
    houseView(encoded,'dashboard');
    houseView(encoded,'occupancy');
  } catch { return reply(422); }
  try {
    cache ||= getCache();
    const previous = await cached(cache,key);
    if (previous) {
      const last = Date.parse(houseView(previous,'operations').capturedAt);
      // A retry is successful only when the exact projection was already saved.
      if (last >= time) return reply(previous === encoded ? 204 : 409);
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',derive(key,'view'),iv);
    const ciphertext = Buffer.concat([cipher.update(encoded),cipher.final()]);
    const value = Buffer.concat([iv,cipher.getAuthTag(),ciphertext]).toString('base64');
    await cache.set(cacheId(key),value,{ttl:7200,name:'kkh-view'});
    if (await cached(cache,key) !== encoded) return reply(503);
    return reply(204);
  } catch { return reply(503); }
}
