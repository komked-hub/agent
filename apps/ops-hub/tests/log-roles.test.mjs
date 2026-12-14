// Run after npm run build -- --vercel. All session and log data are synthetic.
import assert from 'node:assert/strict';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import {randomBytes} from 'node:crypto';
import {authCookie} from '../vercel-runtime/auth.mjs';
import app from '../api/runtime.mjs';

test('sheet history is read-only and shared with approved members and administrators', async t => {
  const original = {...process.env};
  t.after(()=>{process.env = original;});
  process.env.OPS_SUPABASE_URL = 'https://test.supabase.co';
  process.env.OPS_SUPABASE_GATEWAY_KEY = randomBytes(32).toString('hex');
  process.env.OPS_LOG_VIEW = gzipSync(JSON.stringify({
    capturedAt:'2026-12-01T12:00:00.000Z', rows:[['2026-12-01','A','','fixture body']],
  })).toString('base64');
  let member;
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(new URL(url).searchParams.get('action'),'identity');
    return Response.json({member});
  });
  const call = (signed=true,method='GET') => app.fetch(new Request('https://example.org/api/workspace/sheet-log',{
    method, headers:signed ? {cookie:authCookie+'='+randomBytes(32).toString('hex')} : {},
  }));
  assert.equal((await call(false)).status,401);
  for (const role of ['member','admin']) {
    member = {id:'example',role,approved:true};
    const res = await call();
    assert.equal(res.status,200);
    assert.match(res.headers.get('cache-control'),/no-store/);
    assert.equal((await res.json()).rows[0].body,'fixture body');
    assert.equal((await call(true,'POST')).status,405);
    member.approved = false;
    assert.equal((await call()).status,403);
  }
  member = {id:'example',role:'guest',approved:true};
  assert.equal((await call()).status,403);
});
