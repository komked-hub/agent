// Standalone Apps Script. Configure the two script properties outside source control.
function installHouseRefresh() {
  refreshHouse();
  pauseHouseRefresh();
  ScriptApp.newTrigger('refreshHouse').timeBased().everyMinutes(30).create();
}
function pauseHouseRefresh() {
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (trigger.getHandlerFunction() === 'refreshHouse') ScriptApp.deleteTrigger(trigger);
  }
}
function hex_(bytes) {
  return bytes.map(b => (b & 255).toString(16).padStart(2,'0')).join('');
}
function refreshHouse() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const id = props.getProperty('GOOGLE_KKH_SPREADSHEET_ID');
    const key = props.getProperty('KKH_REFRESH_SECRET');
    if (!/^[a-f0-9]{64}$/.test(key || '') ||
        hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,id)) !== '5096ee6335de1000d0e2f2443066e5ddedd3ea5528cd28732362da221dfbbe6b') throw Error('Check configuration');
    const meta = Sheets.Spreadsheets.get(id,{fields:'sheets(properties(sheetId,title,gridProperties(rowCount)))'});
    const sizes = sourceSizes_(meta.sheets.map(s => s.properties));
    const payload = JSON.stringify(readHouse_(ranges => {
      const results = [];
      for (let i=0; i<ranges.length; i+=12) {
        const data = Sheets.Spreadsheets.Values.batchGet(id, {ranges:ranges.slice(i,i+12), valueRenderOption:'UNFORMATTED_VALUE'});
        results.push(...data.valueRanges.map(r => r.values || []));
      }
      if (results.length !== ranges.length) throw Error('Incomplete read');
      return results;
    },sizes));
    const signature = hex_(Utilities.computeHmacSha256Signature(payload,key,Utilities.Charset.UTF_8));
    const options = {method:'post',contentType:'application/json; charset=utf-8',payload,
      headers:{'X-KKH-Signature':signature},followRedirects:false,muteHttpExceptions:true};
    for (let attempt=0; attempt<2; attempt++) {
      const reply = UrlFetchApp.fetch('https://komked-team-ops-hub.vercel.app/api/workspace/house-refresh',options);
      const status = reply.getResponseCode();
      if (status === 204) return;
      if (status < 500 || attempt) throw Error('Refresh rejected ' + status);
      Utilities.sleep(1500);
    }
  } finally { lock.releaseLock(); }
}
function houseDate_(value) {
  if (!value) return '';
  if (typeof value === 'number' && value > 25000 && value < 75000) {
    return new Date(Date.UTC(1899,11,30) + Math.floor(value)*86400000).toISOString().slice(0,10);
  }
  const parts = String(value).trim().split(/\n/).pop().trim().match(/^(20\d\d)[.년\/-]\s*(\d{1,2})[.월\/-]\s*(\d{1,2})\s*[.일]?$/);
  if (!parts) return '';
  const day = parts[1]+'-'+parts[2].padStart(2,'0')+'-'+parts[3].padStart(2,'0');
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day) ? day : '';
}
function sourceSizes_(tabs) {
  const required = {'장기신청서':1949984504,'단기신청서':238977139,'시트23':1615951866,'🖥️대시보드':277399433};
  const sizes = {};
  for (const [name,id] of Object.entries(required)) {
    const tab = tabs.find(t=>t.sheetId === id && t.title === name);
    const rows = tab && tab.gridProperties.rowCount;
    if (!Number.isInteger(rows) || rows < 2 || rows > 5000) throw Error('Check source tab');
    sizes[name] = rows;
  }
  return sizes;
}
function readHouse_(read,sizes) {
  const headers = read(["'장기신청서'!B1","'장기신청서'!J1:L1","'장기신청서'!N1","'단기신청서'!G1:I1"]);
  const expected = ['성명(한글)','입주일','퇴주일','계약서입주일','계약서퇴주일','입주일','퇴주일','성명(한글)'];
  if (headers.flat(2).join('|').replace(/\s/g,'') !== expected.join('|')) throw Error('Check date columns');
  const map = [['춘의','C11:Q11'],['춘의','E17:F17'],['춘의','M17:Q17'],
    ['회기','C25:F25'],['회기','H25:L25'],['회기','C31:D31'],['회기','F31:I31'],['회기','K31'],
    ['평촌','N25:Q25'],['','N32:Q33']];
  const [long,short,occ,ends,summary,count,...blocks] = read([
    "'장기신청서'!E1:H"+sizes['장기신청서'],"'단기신청서'!B1:D"+sizes['단기신청서'],
    "'시트23'!A1:C"+sizes['시트23'],"'시트23'!E1:E"+sizes['시트23'],
    ...['C3:L7','N3',...map.map(x=>x[1])].map(r=>"'🖥️대시보드'!"+r)
  ]);
  const text = v => String(v == null ? '' : v).trim();
  const match = (v,h) => text(v).replace(/\s/g,'') === h;
  if (!match(long[0][2],'상태구분') || !match(short[0][1],'상태구분') ||
      !match(occ[0][1],'입주자') || !match(ends[0][0],'퇴주일') || summary[0][3] !== '합계' ||
      !match(occ[0][2],'입주일')) throw Error('Check source schema');
  const stats = summary.map(row => Array.from({length:10},(_,i)=>row[i] == null ? '' : row[i]));
  const inventory = [];
  blocks.forEach((rows,i) => {
    const branch = map[i][0];
    (rows[branch ? 0 : 1] || []).forEach((room,c)=>{
      if (room) inventory.push([branch || text(rows[0][c]),text(room)]);
    });
  });
  if (!inventory.length || inventory.length !== count[0][0]) throw Error('Check room map');
  const records = [];
  for (const [table,isLong,title] of [[long,true,'장기신청서'],[short,false,'단기신청서']]) {
    const selected = [];
    table.forEach((row,index)=>{
      const status = text(row[isLong ? 2 : 1]);
      if (['입주자','퇴주예정자','입주예정자'].includes(status)) selected.push({row,n:index+1,status});
    });
    for (let i=0;i<selected.length;i+=20) {
      const batch = selected.slice(i,i+20);
      const ranges = [];
      for (const {status,n} of batch) {
        const current = status !== '입주예정자';
        const cells = isLong ? [...(current?['B'+n]:[]),'J'+n+':L'+n,'N'+n] : ['G'+n+':'+(current?'I':'H')+n];
        for (const cell of cells) ranges.push("'"+title+"'!"+cell);
      }
      const values = read(ranges);
      const take = () => values.shift()[0] || [];
      for (const {row,status} of batch) {
        const current = status !== '입주예정자';
        const resident = isLong && current ? take()[0] : '';
        const dates = take();
        const end = isLong ? take()[0] : '';
        const type = isLong ? (row[3] === '단기' ? '단기' : '장기') : '단기';
        records.push([title,text(row[0]),text(row[isLong?1:2]).replace(/호$/,''),status,
          current ? text(isLong ? resident : dates[2]) : '',houseDate_(dates[0]),houseDate_(dates[1]),
          isLong ? houseDate_(dates[2]) : '',houseDate_(end),type]);
      }
    }
  }
  const occupancy = occ.slice(1).map((row,i)=>[text(row[0]),text(row[1]),houseDate_(row[2]),
    houseDate_((ends[i+1] || [])[0])]).filter(row=>row.some(Boolean));
  return {version:1,capturedAt:new Date().toISOString(),inventory,stats,records,occupancy};
}
