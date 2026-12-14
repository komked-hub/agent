import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBook, planChange, readRanges } from '../vercel-runtime/kkh-model.mjs';
import { houseGoogle, houseRoute } from '../vercel-runtime/kkh.mjs';

const cell = v => {
  const value = typeof v === 'number' ? {numberValue:v} : {stringValue:v};
  return {userEnteredValue:value, effectiveValue:value};
};
const sheet = (sheetId,title,rows) => ({
  properties:{sheetId,title,gridProperties:{rowCount:10}},
  data:[{rowData:rows.map(row => ({values:row.map(cell)}))}],
});
function fixture() {
  const long = sheet(1949984504,'장기신청서',[
    ['타임스탬프','성명(한글)',,,'입주구분','입주호실','상태구분','장기단기',,'입주일','퇴주일','계약서입주일',,'계약서퇴주일',...Array(16).fill(''),'소속 구분'],
    [111,'가상 A','private',,'춘의',1,'입주자','장기',,'2026.01.01','','',,''],
  ]);
  const short = sheet(238977139,'단기신청서',[
    ['타임스탬프','입주구분','상태구분','호실',,,'입주일','퇴주일','성명(한글)',...Array(9).fill(''),'소속 구분'],
    [222,'춘의','대기자',2,,,46023,46040,'가상 B'],
  ]);
  const dash = sheet(277399433,'🖥️대시보드',[]);
  dash.data.push({startColumn:13,startRow:2,rowData:[{values:[cell(2)]}]},
    {startColumn:2,startRow:10,rowData:[{values:[cell(1),cell(2)]}]});
  return [long,short,dash];
}
test('minimal ranges, response projection and schema drift',()=>{
  const sheets = fixture();
  const ranges = readRanges(sheets.map(s => s.properties));
  assert.deepEqual(ranges.filter(r => r.startsWith("'장기")),['A1:B10','E1:H10','J1:L10','N1:N10','AE1:AE10'].map(r=>"'장기신청서'!"+r));
  const {data} = parseBook(sheets);
  assert.equal(data.inventory.length,2);
  assert.equal(data.records.length,2);
  assert.doesNotMatch(JSON.stringify(data),/private|userEnteredValue|stamp/);
  sheets[0].data[0].rowData[0].values[6]=cell('다른 열');
  assert.throws(()=>parseBook(sheets),/schema_changed/);
});
test('only requested cells, dates and exact tab are writable',()=>{
  const sheets = fixture();
  const book = parseBook(sheets);
  const [long,short] = book.data.records;
  const update = (r,changes) => planChange(book,{...r,changes});
  const req = update(long,{contractStart:'2026-01-01',contractEnd:'2026-01-03'});
  assert.deepEqual(req.map(r=>r.updateCells.start.columnIndex),[11,13]);
  assert.equal(req[0].updateCells.rows[0].values[0].userEnteredValue.numberValue,46023);
  assert.deepEqual(update(short,{status:'입주자'})[0].updateCells.start,{sheetId:238977139,rowIndex:1,columnIndex:2});
  assert.throws(()=>update(short,{contractEnd:''}),/field_locked/);
  assert.throws(()=>update(short,{status:'입주자',room:'1'}),/occupied/);
  assert.throws(()=>update(short,{status:'입주자',room:'3'}),/unknown_room/);
  assert.throws(()=>update(long,{resident:'changed'}),/field_locked/);
  assert.throws(()=>update(long,{end:'2025-01-02'}),/dates/);
  assert.throws(()=>update(short,{room:'=2+2'}),/invalid/);
  assert.throws(()=>update({...short,version:'stale'},{room:'1'}),/conflict/);
  assert.deepEqual(update({...short,version:'stale'},{room:'2'}),[]);
  sheets[0].data[0].rowData[1].values[11].userEnteredValue = {formulaValue:'=TODAY()'};
  assert.throws(()=>planChange(parseBook(sheets),{...long,changes:{contractStart:'2026-01-01'}}),/field_locked/);
});
test('route rejects unknown roles, unapproved, cross-origin and unauthorized setup',async()=>{
  const url='https://example.org/api/workspace/kkh';
  const route=(role,body,origin='https://example.org',approved=true)=>houseRoute(new Request(url,body?{
    method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body),
  }:{}),{id:'a',role,approved},null,null);
  assert.equal((await route('other')).status,403);
  assert.equal((await route('member',null,undefined,false)).status,403);
  assert.equal((await route('member',{action:'connect'})).status,403);
  assert.equal((await route('admin',{action:'update'},'https://other.org')).status,403);
  assert.equal((await route('admin')).status,503);
});

// No network. With a configured source ID, exercise the production pin and both roles.
test('Sheets round trip, replay, permission denial, verify and pause', {skip:!process.env.GOOGLE_KKH_SPREADSHEET_ID},async()=>{
  const url='https://example.org/api/workspace/kkh';
  const sheets=fixture();
  let writes=0, allow=true, persist=true;
  const fake = () => ({async request(opts){
    const u = new URL(opts.url);
    if (u.hostname==='www.googleapis.com') return {data:{capabilities:{canEdit:allow}}};
    if (opts.method==='POST') {
      writes++;
      assert.equal(opts.retry,false);
      assert.equal(opts.data.requests.length,1);
      const {start,rows}=opts.data.requests[0].updateCells;
      assert.equal(start.sheetId,238977139);
      assert.equal(start.columnIndex,2);
      if (persist) sheets[1].data[0].rowData[start.rowIndex].values[2]=cell(rows[0].values[0].userEnteredValue.stringValue);
    }
    return {data:{sheets}};
  }});
  const call=(role,body)=>houseRoute(new Request(url,body?{method:'POST',headers:{origin:'https://example.org','content-type':'application/json'},body:JSON.stringify(body)}:{}),{id:'user',role},{},null,fake);
  const prev = process.env.KKH_READ_ONLY;
  try {
    delete process.env.KKH_READ_ONLY;
    const {id,version}=(await (await call('admin')).json()).records[1];
    const body={id,version,action:'update',changes:{status:'입주자'}};
    const saved=await (await call('member',body)).json();
    assert.equal(saved.records[1].status,'입주자');
    assert.equal((await call('member',body)).status,200);
    assert.equal(writes,1);
    body.version=saved.records[1].version;
    body.changes.status='대기자';
    allow=false;
    assert.equal((await call('admin',body)).status,403);
    allow=true;
    process.env.KKH_READ_ONLY='1';
    assert.equal((await call('admin',body)).status,403);
    assert.equal(writes,1);
    delete process.env.KKH_READ_ONLY;
    persist=false;
    assert.equal((await (await call('admin',body)).json()).error,'unconfirmed');
    persist=true;
    assert.equal((await call('admin',body)).status,200);
    assert.equal(writes,3);
  } finally {
    if (prev===undefined) delete process.env.KKH_READ_ONLY;
    else process.env.KKH_READ_ONLY=prev;
  }
});

test('dedicated credentials remain isolated and invalid settings fail closed',()=>{
  const shared={oauth:{}};
  assert.equal(houseGoogle(shared,{}),shared);
  assert.throws(()=>houseGoogle(shared,{GOOGLE_KKH_SERVICE_ACCOUNT_JSON:'{}'}),/google_auth/);
  const config=houseGoogle(shared,{GOOGLE_KKH_SERVICE_ACCOUNT_JSON:JSON.stringify({
    type:'service_account',client_email:'fixture@example.iam.gserviceaccount.com',
    private_key:'fixture BEGIN PRIVATE KEY marker',subject:'ignored',
  })});
  assert.equal(config.sheets.subject,undefined);
  assert.equal(config.oauth,undefined);
  assert.equal(shared.sheets,undefined);
});
