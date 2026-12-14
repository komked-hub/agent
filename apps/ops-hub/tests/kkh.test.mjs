import { gzipSync } from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBook, parseHouseDashboard, planChange, readRanges, planCreation, confirmCreation } from '../vercel-runtime/kkh-model.mjs';
import { houseDashboardRoute, houseGoogle, houseOccupancyRoute, houseRoute } from '../vercel-runtime/kkh.mjs';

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

test('occupancy access checks run before any Google request', async () => {
  const url = 'https://example.org/api/workspace/kkh/occupancy';
  const authenticate = () => assert.fail('Google request was not authorized');
  for (const route of [houseOccupancyRoute, houseDashboardRoute]) {
    const call = (method, identity) => route(new Request(url, { method }), identity, {}, null, authenticate);
    assert.equal((await call('GET', null)).status, 403);
    assert.equal((await call('GET', { id: 'user', role: 'member', approved: false })).status, 403);
    assert.equal((await call('POST', { id: 'user', role: 'admin' })).status, 405);
  }
});

function dashboardFixture() {
  const values = Array.from({ length: 40 }, () => []);
  const put = (row, column, ...cells) => values[row - 1].splice(column.charCodeAt(0) - 65, cells.length, ...cells);
  for (const line of values) line.length = 25;
  put(3, 'D', '남자 ', '여자', '합계', '2026');
  put(3, 'N', '4');
  put(3, 'S', '상태\n구분', '성명(한글)', '입주 구분', '입주 호실', '면담 여부', '입주 일', '퇴주 일');
  put(4, 'C', '총 신청자', '2', '3', '5', '2');
  put(7, 'C', '현 입주자', '1', '1', '2', '1');
  put(10, 'C', '춘의');
  for (const row of [11, 17, 25, 31]) put(row, 'B', '호실');
  put(11, 'C', '101');
  put(12, 'C', '2025.08.01\n2026.08.01');
  put(13, 'C', '2026.07.31\n2027.07.31');
  put(14, 'C', '가상 A');
  put(15, 'C', '비고 내용');
  put(16, 'C', '가상 B');
  put(17, 'G', '🛗\nelevator');
  put(24, 'C', '회기');
  put(24, 'N', '평촌');
  put(25, 'N', '425');
  put(26, 'N', '#N/A');
  put(31, 'L', '308');
  put(32, 'L', 'X');
  put(32, 'N', 'DMC');
  put(33, 'N', '102');
  put(34, 'N', '2026.01.01');
  put(35, 'N', '2027.01.01');
  put(36, 'N', '가상 C');
  put(40, 'S', '입주취소자', '가상 D', '평촌', '', '확인', '2027. 1. 1');
  return values;
}

test('dashboard projects all source sections and preserves displayed room and waitlist values', () => {
  const values = dashboardFixture();
  const { capacity, summary, sites, waitlist } = parseHouseDashboard(values);
  assert.equal(capacity, '4');
  assert.deepEqual(summary.columns.slice(0, 5), ['구분', '남자', '여자', '합계', '2026']);
  assert.deepEqual(summary.rows[0].slice(0, 5), ['총 신청자', '2', '3', '5', '2']);
  assert.deepEqual(sites.map(site => site.name), ['춘의', '회기', '평촌', 'DMC']);
  assert.deepEqual(sites[0].rooms, [['101', '2025.08.01\n2026.08.01', '2026.07.31\n2027.07.31', '가상 A', '비고 내용', '가상 B']]);
  assert.deepEqual(sites[1].rooms[0].slice(0, 2), ['308', 'X']);
  assert.deepEqual(sites[2].rooms[0].slice(0, 2), ['425', '#N/A']);
  assert.deepEqual(sites[3].rooms[0], ['102', '2026.01.01', '2027.01.01', '가상 C', '', '']);
  assert.deepEqual(waitlist.rows, [['입주취소자', '가상 D', '평촌', '', '확인', '2027. 1. 1', '']]);
  values[2][19] = '다른 열';
  assert.throws(() => parseHouseDashboard(values), /schema_changed/);
});

test('dashboard requests only the dashboard tab and uses formatted Sheets values', {
  skip: !process.env.GOOGLE_KKH_SPREADSHEET_ID,
}, async () => {
  const authenticate = (_, scopes) => {
    assert.ok(scopes.includes('https://www.googleapis.com/auth/spreadsheets.readonly'));
    return {
      async request({ url, method, data }) {
        assert.match(url, /\/values:batchGetByDataFilter$/);
        assert.equal(method, 'POST');
        assert.deepEqual(data, {
          dataFilters: [{ gridRange: { sheetId: 277399433, endColumnIndex: 25 } }],
          valueRenderOption: 'FORMATTED_VALUE',
        });
        return { data: { valueRanges: [{ valueRange: { values: dashboardFixture() } }] } };
      },
    };
  };
  const request = new Request('https://example.org/api/workspace/kkh/dashboard');
  const response = await houseDashboardRoute(request, { id: 'user', role: 'member' }, {}, null, authenticate);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sites.length, 4);
});

test('occupancy reads formatted values from the selected tab and columns only', {
  skip: !process.env.GOOGLE_KKH_SPREADSHEET_ID,
}, async () => {
  const header = ['', '입주자', '입주일', '재계약 기간', '퇴주일', '월세납부 안내 카톡'];
  const values = [header, ['101호', '가상 A', '2026.01.01'], [], ['103호', '가상 B', '', '-', '', '안내 완료', 'private']];
  const authenticate = (_, scopes) => {
    assert.ok(scopes.includes('https://www.googleapis.com/auth/spreadsheets.readonly'));
    assert.ok(!scopes.includes('https://www.googleapis.com/auth/spreadsheets'));
    return {
      async request({ url, method, data }) {
        assert.match(url, /\/values:batchGetByDataFilter$/);
        assert.equal(method, 'POST');
        assert.deepEqual(data, {
          dataFilters: [{ gridRange: { sheetId: 1615951866, startColumnIndex: 0, endColumnIndex: 6 } }],
          valueRenderOption: 'FORMATTED_VALUE',
        });
        return { data: { valueRanges: [{ valueRange: { values } }] } };
      },
    };
  };
  const request = new Request('https://example.org/api/workspace/kkh/occupancy');
  const call = () => houseOccupancyRoute(request, { id: 'user', role: 'member' }, {}, null, authenticate);
  const response = await call();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    rows: [['101호', '가상 A', '2026.01.01', '', '', ''], ['103호', '가상 B', '', '-', '', '안내 완료']],
  });
  header[1] = '다른 열';
  assert.equal((await call()).status, 409);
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

const creation = {
  action:'create',source:'장기신청서',requestId:'aecf13c7-247b-421c-b034-12b33c42d3ce',
  changes:{resident:'가상 신청',branch:'춘의',status:'대기자',role:'기타',start:'2026-01-01'},
};
function applyAppend(sheets,requests) {
  assert.equal(requests.length,2);
  const metadata = requests[0].createDeveloperMetadata.developerMetadata;
  const append = requests[1].appendCells;
  const tab = sheets.find(s => s.properties.sheetId === append.sheetId);
  const values = append.rows[0].values.map(v => ({...v,effectiveValue:v.userEnteredValue}));
  tab.data[0].rowData.push({values});
  return metadata;
}

test('append one long or short application without touching existing responses',()=>{
  for (const source of ['장기신청서','단기신청서']) {
    const sheets=fixture(), long=source==='장기신청서';
    const payload={...creation,source,changes:{...creation.changes,...(long?{contractEnd:'2026-12-01'}:{})}};
    const book=parseBook(sheets);
    const before=JSON.stringify(book.data.records);
    const plan=planCreation(book,payload,null,Date.UTC(2025,11,31,15));
    const meta=applyAppend(sheets,plan.requests);
    const {sheetId,rows}=plan.requests[1].appendCells;
    const values=rows[0].values;
    assert.equal(sheetId,long?1949984504:238977139);
    assert.equal(values[0].userEnteredValue.numberValue,46023);
    assert.equal(values[long?1:8].userEnteredValue.stringValue,'가상 신청');
    assert.equal(values[long?6:2].userEnteredValue.stringValue,'대기자');
    assert.equal(values[long?30:18].userEnteredValue.stringValue,'기타');
    assert.equal(values[long?9:6].userEnteredValue.numberValue,46023);
    if(long) {
      assert.equal(values[7].userEnteredValue.stringValue,'장기');
      assert.deepEqual(values[12],{});
      assert.deepEqual(values[14],{});
      assert.ok(values[13].userEnteredValue.numberValue);
    }
    assert.doesNotMatch(JSON.stringify(meta),/가상|기타|춘의/);
    const reread=parseBook(sheets);
    const id=confirmCreation(reread,plan);
    assert.equal(JSON.stringify(reread.data.records.filter(r=>r.id!==id)),before);
    assert.deepEqual(planCreation(reread,payload,meta).requests,[]);
    assert.throws(()=>planCreation(reread,{...payload,changes:{...payload.changes,resident:'다른 이름'}},meta),/unconfirmed/);
    assert.throws(()=>planCreation(reread,payload,{...meta,metadataKey:'other'}),/request_collision/);
  }
});

test('create validates destination, date order, allowed columns, occupancy and literal text',()=>{
  const book=parseBook(fixture());
  const create=(fields,extra={})=>planCreation(book,{...creation,...extra,changes:{...creation.changes,...fields}});
  for(const fields of [{resident:' '},{resident:'=NOW()'},{role:'x\ny'},{stamp:'123'},{room:'123'},{branch:'기타'},{status:'unknown'},{email:'x'},{end:'2025-02-28'}]) {
    assert.throws(()=>create(fields));
  }
  assert.throws(()=>create({},{source:'🖥️대시보드'}),/invalid/);
  assert.throws(()=>create({contractEnd:'2026-02-01'},{source:'단기신청서'}),/invalid/);
  assert.throws(()=>create({status:'입주자'}),/unknown_room/);
  assert.throws(()=>create({status:'입주자',room:'1'}),/occupied/);
  const result=create({status:'입주자',room:'2'},{source:'단기신청서'});
  assert.equal(result.requests[1].appendCells.rows[0].values[3].userEnteredValue.numberValue,2);
});

test('create route checks both roles, pause, retry after lost response and read-only', {skip:!process.env.GOOGLE_KKH_SPREADSHEET_ID}, async()=>{
  const origin='https://example.org';
  const sheets=fixture(), markers=new Map();
  let writes=0, permitted=false, loseReply=true;
  const fake = () => ({async request(opts) {
    const url=new URL(opts.url);
    if(url.hostname==='www.googleapis.com') return {data:{capabilities:{canEdit:permitted}}};
    if(url.pathname.includes('/developerMetadata/')) {
      const entry=markers.get(Number(url.pathname.split('/').pop()));
      if(!entry) throw {response:{status:404}};
      return {data:entry};
    }
    if(opts.method==='POST') {
      writes++;
      assert.equal(opts.retry,false);
      const meta=applyAppend(sheets,opts.data.requests);
      markers.set(meta.metadataId,meta);
      if(loseReply) throw new Error('simulated lost response');
    }
    return {data:{sheets}};
  }});
  const call=(role,body=creation)=>houseRoute(new Request(origin+'/api/workspace/kkh',{
    method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body),
  }),{id:'test',role},{},null,fake);
  const prev=process.env.KKH_READ_ONLY;
  try {
    process.env.KKH_READ_ONLY='1';
    assert.equal((await (await call('admin')).json()).error,'paused');
    delete process.env.KKH_READ_ONLY;
    assert.equal((await call('guest')).status,403);
    assert.equal((await (await call('member')).json()).error,'read_only');
    assert.equal(writes,0);
    permitted=true;
    assert.equal((await (await call('member')).json()).error,'unconfirmed');
    loseReply=false;
    const result=await (await call('member')).json();
    assert.equal(result.records.length,3);
    assert.ok(result.createdId);
    assert.equal(writes,1);
    const short={...creation,source:'단기신청서',requestId:'3b71a550-989b-46c2-81ac-05ec988f07ec'};
    const shortResult=await (await call('admin',short)).json();
    assert.equal(shortResult.records.find(r=>r.id===shortResult.createdId).source,'단기신청서');
    assert.equal(writes,2);
  } finally {
    if(prev===undefined) delete process.env.KKH_READ_ONLY;
    else process.env.KKH_READ_ONLY=prev;
  }
});

test('production snapshot restricts roles, hides future names and rejects writes without Google', async () => {
  const old = process.env.KKH_VIEW_SNAPSHOT;
  const capturedAt = '2026-01-01T00:00:00.000Z';
  const snapshot = {
    version:1, capturedAt,
    stats:[['','남자','여자','합계',2026,2025,2024,2023,2022,2021],
      ...Array.from({length:4}, () => ['집계',1,0,1,1,0,0,0,0,0])],
    inventory:[['춘의','1']],
    records:[
      ['장기신청서','춘의','1','입주자','가상 A','2026-01-01','2026-03-01','','','장기'],
      ['단기신청서','춘의','1','입주예정자','비공개','2026-04-01','2026-05-01','','','단기'],
    ],
    occupancy:[['1','가상 A','2026-01-01','2026-03-01']],
  };
  try {
    for (const route of [houseRoute, houseDashboardRoute, houseOccupancyRoute]) {
      process.env.KKH_VIEW_SNAPSHOT = gzipSync(JSON.stringify(snapshot)).toString('base64');
      const call = (role, method = 'GET', approved = true) => route(
        new Request('https://example.org/api/workspace/kkh', {method}),
        {id:'test',role,approved}, null, null, () => assert.fail('unexpected Google request'));
      for (const role of ['admin','member']) {
        const response = await call(role);
        assert.equal(response.status,200);
        const body = await response.json();
        assert.equal(body.capturedAt,capturedAt);
        assert.equal(body.readOnly,'snapshot');
        assert.match(JSON.stringify(body),/가상 A.*2026-01-01.*2026-03-01|2026-01-01.*2026-03-01.*가상 A/);
        assert.doesNotMatch(JSON.stringify(body),/비공개/);
        assert.equal((await call(role,'POST')).status,405);
        assert.equal((await call(role,'GET',false)).status,403);
      }
      assert.equal((await call('guest')).status,403);
      process.env.KKH_VIEW_SNAPSHOT = 'invalid';
      assert.equal((await call('member')).status,503);
    }
  } finally {
    if (old === undefined) delete process.env.KKH_VIEW_SNAPSHOT;
    else process.env.KKH_VIEW_SNAPSHOT = old;
  }
});
