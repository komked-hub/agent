import {gzipSync} from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {currentHouse,receiveHouse} from '../vercel-runtime/house-refresh.mjs';
import {approvedTeam, teamLog, sources} from '../vercel-runtime/team-sheets.mjs';

test('communication rows retain authors, recipients, missing recipients and duplicates', () => {
  const row = ['2026-04-01 09:00','작성자 A','수신자 B','메시지','요약','상','운영'];
  const {rows} = teamLog({rows:[row, row, ['2026-04-02','C',null,'공지'], [], ['','','','  ']]});
  assert.equal(rows.length,3);
  assert.equal(rows[0].recipient,'');
  assert.equal(rows[1].author,'작성자 A');
  assert.equal(rows[1].recipient,'수신자 B');
  assert.equal(rows[1].body,'메시지');
  assert.deepEqual(rows[1],rows[2]);
  for (const role of ['admin','member']) {
    assert.ok(approvedTeam({id:'test',role}));
    assert.ok(!approvedTeam({id:'test',role,approved:false}));
  }
  assert.ok(!approvedTeam({id:'test',role:'guest'}));
  assert.deepEqual(sources('invalid'),{});
});

test('channel projection includes all 11 platforms, zero, composite view counts and no operator', () => {
  const source = ['worker.mjs','editor-model.js','editor-worker.mjs'].map(path =>
    readFileSync(new URL('../'+path,import.meta.url),'utf8')).join('\n').replace('export default {','const worker = {');
  const parse = vm.runInNewContext(source+'\nparseChannelRows');
  const names = ['네이버카페','네이버블로그','홈페이지','카톡방','아카이브','채널(콤케드)','채널(콤하)','인스타','스티비','유튜브 ','콤콤하우스'];
  const records = parse(names.map(n=>[n,'private','2026. 1. 1','',0,5,1,'376(53)']),[]);
  assert.equal(new Set(records.map(r=>r.channel)).size,11);
  assert.equal(records.find(r=>r.channel==='komkomHouse').values.views,'376(53)');
  assert.equal(records.find(r=>r.channel==='naverBlog').values.audience,0);
  assert.doesNotMatch(JSON.stringify(records),/private/);
});

test('trigger installed once, every 30 minutes, with a bounded input projection', () => {
  const source = readFileSync(new URL('../scripts/house-refresh/Code.gs',import.meta.url),'utf8');
  const triggers = [];
  const ctx = vm.createContext({ScriptApp:{
    getProjectTriggers:()=>triggers.slice(),
    deleteTrigger:t=>triggers.splice(triggers.indexOf(t),1),
    newTrigger:name=>({timeBased(){return this},everyMinutes(n){this.n=n;return this},create(){triggers.push({getHandlerFunction:()=>name,n:this.n})}}),
  }});
  vm.runInContext(source,ctx);
  const tabs = [['장기신청서',1949984504],['단기신청서',238977139],['시트23',1615951866],['🖥️대시보드',277399433]]
    .map(([title,sheetId])=>({title,sheetId,gridProperties:{rowCount:1234}}));
  assert.equal(ctx.sourceSizes_(tabs)['시트23'],1234);
  assert.throws(()=>ctx.sourceSizes_(tabs.slice(1)),/Check source tab/);
  assert.throws(()=>ctx.readHouse_(()=>[[['wrong']]],ctx.sourceSizes_(tabs)),/Check date columns/);
  ctx.refreshHouse=()=>{};
  ctx.installHouseRefresh();ctx.installHouseRefresh();
  assert.deepEqual(triggers.map(t=>t.n),[30]);
  ctx.pauseHouseRefresh();
  assert.equal(triggers.length,0);
  assert.equal(ctx.houseDate_('2026. 1. 1\n2026. 3. 4'),'2026-03-04');
  assert.equal(ctx.houseDate_('2026-02-30'),'');
  assert.ok(!source.includes('Sheets.Spreadsheets.Values.update'));
});

test('signed read-only import rejects bad MAC, older or malformed data and protects cached content', async () => {
  const env = {KKH_REFRESH_SECRET:randomBytes(32).toString('hex')};
  const cache = new Map();
  const payload = {
    version:1, capturedAt:new Date().toISOString(), inventory:[['춘의','1']],
    stats:[['','남자','여자','합계',2026,2025,2024,2023,2022,2021],...Array.from({length:4},()=>Array(10).fill(0))],
    records:[['장기신청서','춘의','1','입주자','가상 A','2026-01-01','2026-03-01','','','장기']],
    occupancy:[['1','가상 A','2026-01-01','2026-03-01']],
  };
  async function push(data,key=env.KKH_REFRESH_SECRET) {
    const body = JSON.stringify(data);
    const headers = {'x-kkh-signature':createHmac('sha256',key).update(body).digest('hex')};
    return (await receiveHouse(new Request('https://example.org/api/workspace/house-refresh',{method:'POST',headers,body}),env,cache)).status;
  }
  assert.equal(await push(payload,'wrong'),403);
  assert.equal(await push(payload),204);
  assert.equal(await push(payload),204);
  assert.equal(await push({...payload,occupancy:[]}),409);
  assert.equal(cache.size,1);
  assert.doesNotMatch([...cache.values()][0],/가상 A/);
  assert.equal(await push({...payload,capturedAt:new Date(Date.now()-60000).toISOString()}),409);
  assert.equal(await push({...payload,inventory:[]}),422);
  assert.equal((await currentHouse('dashboard',env,cache)).automatic,true);
  assert.equal((await currentHouse('occupancy',env,cache)).rows[0][1],'가상 A');
  assert.equal((await currentHouse('operations',env,cache)).readOnly,'snapshot');
  env.KKH_VIEW_SNAPSHOT = gzipSync(JSON.stringify(payload)).toString('base64');
  const fallback = await currentHouse('dashboard',env,new Map());
  assert.equal(fallback.automatic,false);
  assert.equal(fallback.stale,true);
  assert.equal(fallback.capturedAt,payload.capturedAt);
  delete env.KKH_REFRESH_SECRET;
  assert.equal(await push(payload,'disabled'),404);
  assert.equal((await currentHouse('operations',env,cache)).automatic,false);
});
