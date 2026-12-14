import { createHash } from 'node:crypto';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class HouseError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const statuses = ['입주자', '입주예정자', '입주취소자', '퇴주자', '퇴주예정자', '대기자'];
export const living = status => status === '입주자' || status === '퇴주예정자';
const dates = ['start', 'end', 'contractStart', 'contractEnd'];
const definitions = [
  {
    title: '장기신청서', id: 1949984504, ranges: ['A:B', 'E:H', 'J:L', 'N:N', 'AE:AE'],
    columns: { stamp: 0, resident: 1, branch: 4, room: 5, status: 6, type: 7, start: 9, end: 10, contractStart: 11, contractEnd: 13, role: 30 },
    headers: ['타임스탬프','성명(한글)','입주구분','입주호실','상태구분','장기단기','입주일','퇴주일','계약서입주일','계약서퇴주일','소속구분'],
  },
  {
    title: '단기신청서', id: 238977139, ranges: ['A:D', 'G:I', 'S:S'],
    columns: { stamp: 0, branch: 1, status: 2, room: 3, start: 6, end: 7, resident: 8, role: 18 },
    headers: ['타임스탬프','입주구분','상태구분','호실','입주일','퇴주일','성명(한글)','소속구분'],
  },
];
export const kkhDashboardSheetId = 277399433;
const overview = { title: '🖥️대시보드', id: kkhDashboardSheetId };
const slots = [
  ['춘의','C11:Q11'], ['춘의','E17:F17'], ['춘의','M17:Q17'],
  ['회기','C25:F25'], ['회기','H25:L25'], ['회기','C31:D31'], ['회기','F31:I31'], ['회기','K31'],
  ['평촌','N25:Q25'],
];
export function readRanges(properties) {
  const ranges = [];
  for (const spec of [...definitions, overview]) {
    const tab = properties.find(p => p.title === spec.title && p.sheetId === spec.id);
    if (!tab) throw new HouseError('schema_changed', 409);
    if (!spec.ranges) continue;
    const size = tab.gridProperties.rowCount;
    if (!Number.isInteger(size) || size < 2 || size > 5000) throw new HouseError('schema_changed', 409);
    for (const range of spec.ranges) {
      const [a,b] = range.split(':');
      ranges.push("'" + tab.title + "'!" + a + '1:' + b + size);
    }
  }
  for (const range of ['F3:L5', 'N3', ...slots.map(s => s[1]), 'N32:Q33']) ranges.push("'" + overview.title + "'!" + range);
  return ranges;
}

const epoch = Date.UTC(1899, 11, 30);
const day = 86400000;
const raw = c => c?.effectiveValue?.numberValue ?? c?.effectiveValue?.stringValue ?? c?.formattedValue ?? '';
const clean = value => String(value).normalize().trim();
const number = c => Number.isFinite(c?.effectiveValue?.numberValue) ? c.effectiveValue.numberValue : null;
const roomNo = value => clean(value).replace(/\s*호$/, '').replace(/^0+(?=\d)/, '');
function iso(value) {
  if (typeof value === 'number') return value >= 30000 && value < 74000 ? new Date(epoch + Math.floor(value) * day).toISOString().slice(0,10) : '';
  const match = clean(value).match(/^(20\d\d)[.\-/년]\s*(\d\d?)[.\-/월]\s*(\d\d?)\s*[.일]?$/);
  if (!match) return '';
  const date = match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0');
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : '';
}
function grid(sheet) {
  const rows = [];
  for (const block of sheet.data ?? []) {
    (block.rowData ?? []).forEach((row, i) => {
      const line = rows[(block.startRow ?? 0) + i] ??= [];
      row.values?.forEach((cell, j) => { line[(block.startColumn ?? 0) + j] = cell; });
    });
  }
  return rows;
}
function choices(cell) {
  const rule = cell?.dataValidation?.condition;
  if (!rule) return null;
  if (rule.type !== 'ONE_OF_LIST') return [];
  return (rule.values ?? []).map(item => item.userEnteredValue);
}
function a1Row(range) {
  const [,first,row,last] = range.match(/^([A-Z])(\d+)(?::([A-Z])\d+)?$/);
  return [Number(row)-1, first.charCodeAt(0)-65, (last||first).charCodeAt(0)-64];
}

export function parseHouseDashboard(values) {
  const cell = (row, col) => String(values[row - 1]?.[col] ?? '').trim();
  const line = (row, start, end) => Array.from({ length: end - start + 1 }, (_, index) => cell(row, start + index));
  const summaryColumns = line(3, 2, 11);
  const waitlistColumns = line(3, 18, 24).map(label => label.replace(/\s/g, ''));
  if (summaryColumns[3] !== '합계' || waitlistColumns[1] !== '성명(한글)' || waitlistColumns[6] !== '퇴주일' ||
      [11, 17, 25, 31].some(row => cell(row, 1) !== '호실')) {
    throw new HouseError('schema_changed', 409);
  }

  function rooms(range, fields = 5) {
    const [rowIndex, start, stop] = a1Row(range);
    const row = rowIndex + 1;
    return line(row, start, stop - 1).flatMap((room, index) => {
      if (!/^\d{1,5}$/.test(roomNo(room))) return [];
      const details = Array.from({ length: 5 }, (_, offset) => offset < fields ? cell(row + offset + 1, start + index) : '');
      return [[room, ...details]];
    });
  }

  const sites = [
    { name: cell(10, 2), rooms: [...rooms('C11:Q11'), ...rooms('C17:Q17')] },
    { name: cell(24, 2), rooms: [...rooms('C25:L25'), ...rooms('C31:L31')] },
    { name: cell(24, 13), rooms: rooms('N25:Q25') },
    ...line(32, 13, 16).map((name, index) => ({ name, rooms: rooms(String.fromCharCode(78 + index) + '33', 3) })),
  ].filter(site => site.name && site.rooms.length);

  return {
    capacity: cell(3, 13),
    summary: { columns: ['구분', ...summaryColumns.slice(1)], rows: [4, 5, 6, 7].map(row => line(row, 2, 11)) },
    sites,
    waitlist: {
      columns: waitlistColumns,
      rows: values.slice(3).map((_, index) => line(index + 4, 18, 24)).filter(row => row.some(Boolean)),
    },
  };
}

export function parseBook(sheets) {
  const find = spec => {
    const sheet = sheets.find(s => s.properties.sheetId === spec.id && s.properties.title === spec.title);
    if (!sheet) throw new HouseError('schema_changed', 409);
    return grid(sheet);
  };
  const dash = find(overview);
  const inventory = [];
  function slot(branch, value) {
    const room = roomNo(value);
    if (branch && /^\d{1,5}$/.test(room)) inventory.push({ branch, room });
  }
  for (const [branch, range] of slots) {
    const [row, start, stop] = a1Row(range);
    for (let c=start; c<stop; c++) slot(branch, raw(dash[row]?.[c]));
  }
  for (let c=13; c<=16; c++) slot(clean(raw(dash[31]?.[c])), raw(dash[32]?.[c]));
  const capacity = number(dash[2]?.[13]);
  if (!inventory.length || capacity !== inventory.length || new Set(inventory.map(r => r.branch + ':' + r.room)).size !== capacity) {
    throw new HouseError('inventory_changed', 409);
  }
  const years = [];
  for (let c=6; c<12; c++) {
    const year = Number(raw(dash[2]?.[c]));
    const counts = [number(dash[3]?.[c]),number(dash[4]?.[c])];
    if (year >= 2000 && year <= 2099 && counts.every(Number.isFinite)) years.push([year,...counts]);
  }
  const records = [];
  const sites = new Set(inventory.map(r => r.branch));
  const seen = new Set();
  for (const spec of definitions) {
    const rows = find(spec);
    const columns = Object.entries(spec.columns);
    if (columns.some(([,col],i) => clean(raw(rows[0]?.[col])).replace(/\s/g,'') !== spec.headers[i])) {
      throw new HouseError('schema_changed',409);
    }
    rows.forEach((row,index) => {
      if (!index) return;
      const stamp = raw(row[0]);
      if (!stamp) return;
      const id = digest([spec.id, stamp]);
      if (seen.has(id)) throw new HouseError('duplicate_identifier',409);
      seen.add(id);
      const values = {};
      const locked = [];
      for (const [key,col] of columns) {
        if (key === 'stamp') continue;
        const cell = row[col];
        const value = raw(cell);
        if (dates.includes(key)) values[key] = iso(value);
        else values[key] = key === 'room' ? roomNo(value) : clean(value);
        if (cell?.userEnteredValue?.formulaValue || cell?.effectiveValue?.errorValue || cell?.chipRuns?.length ||
            (cell?.effectiveValue && !cell.userEnteredValue) || (dates.includes(key) && value && !values[key])) locked.push(key);
      }
      if (!spec.columns.type) values.type = '단기';
      for (const site of choices(row[spec.columns.branch]) ?? []) sites.add(site);
      const version = digest(columns.map(([,col]) => row[col]?.userEnteredValue ?? null));
      records.push({ spec, row, index, entry: { id, version, source: spec.title, locked, ...values } });
    });
  }
  const data = { inventory, branches: [...sites], statuses, years: years.reverse(),
    applicants: number(dash[3]?.[5]), residents: number(dash[4]?.[5]), records: records.map(r => r.entry) };
  return { data, records };
}

export function planChange(book, payload) {
  const { id, version, changes } = payload ?? {};
  const record = book.records.find(r => r.entry.id === id);
  if (!record) throw new HouseError('conflict',409);
  const { entry, spec, row, index } = record;
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) throw new HouseError('invalid');
  const requests = [];
  for (const [key, value] of Object.entries(changes)) {
    if (!['branch','room','status','type',...dates].includes(key) || !Object.hasOwn(spec.columns,key) ||
        typeof value !== 'string' || entry.locked.includes(key)) throw new HouseError('field_locked',409);
    if (entry[key] === value) continue;
    if (entry.version !== version) throw new HouseError('conflict',409);
    const col = spec.columns[key];
    const cell = row[col];
    const allowed = choices(cell);
    if ((allowed && !allowed.includes(value)) || (key === 'branch' && !book.data.branches.includes(value)) ||
        (key === 'status' && !statuses.includes(value)) || (key === 'type' && !['장기','단기','X'].includes(value)) ||
        (key === 'room' && value && !/^[1-9]\d{0,4}$/.test(value)) ||
        (dates.includes(key) && value && iso(value) !== value)) throw new HouseError('invalid');
    let entered = { stringValue: value };
    if (key === 'room') entered = { numberValue: Number(value) };
    if (dates.includes(key)) entered = cell?.userEnteredValue?.stringValue || cell?.effectiveFormat?.numberFormat?.type === 'TEXT'
      ? { stringValue: value.replaceAll('-', '.') } : { numberValue: (Date.parse(value) - epoch) / day };
    const updated = value ? { userEnteredValue: entered } : {};
    let fields = 'userEnteredValue';
    if (dates.includes(key) && entered.numberValue && cell?.effectiveFormat?.numberFormat?.type !== 'DATE') {
      updated.userEnteredFormat = { numberFormat: { type: 'DATE', pattern: 'yyyy. m. d' } };
      fields += ',userEnteredFormat.numberFormat';
    }
    requests.push({ updateCells: {
      start: { sheetId: spec.id, rowIndex: index, columnIndex: col }, rows: [{ values: [updated] }], fields,
    } });
  }
  if (!requests.length) return [];
  const next = { ...entry, ...changes };
  validateOccupancy(book, next, entry, changes);
  return requests;
}

function validateOccupancy(book, next, entry, changes) {
  for (const [a,b] of [['start','end'],['contractStart','contractEnd']]) {
    if ((a in changes || b in changes) && next[a] && next[b] && next[b] < next[a]) throw new HouseError('dates');
  }
  if (living(next.status) && (!entry || !living(entry.status) || next.room !== entry.room || next.branch !== entry.branch)) {
    const same = r => r.branch === next.branch && r.room === next.room;
    if (!book.data.inventory.some(same)) throw new HouseError('unknown_room');
    if (book.data.records.some(r => r.id !== entry?.id && living(r.status) && same(r))) throw new HouseError('occupied',409);
  }
}

// A retry uses the same opaque ID even when the first response never reached the browser.
export function creationKey(requestId) {
  if (typeof requestId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(requestId)) {
    throw new HouseError('invalid');
  }
  const hash = digest(['kkh-create', requestId.toLowerCase()]);
  return { metadataId: (parseInt(hash.slice(0,8),16) & 0x7fffffff) || 1, token:hash.slice(8,32) };
}

const localEpoch = epoch - 9 * 3600000;
const toMillis = serial => Math.round(serial * day + localEpoch);
export function confirmCreation(book, plan) {
  const matches = book.records.filter(r => r.spec.id === plan.sheetId && toMillis(number(r.row[0])) === plan.time);
  if (matches.length !== 1 || !Object.entries(plan.expected).every(([key,value]) => matches[0].entry[key] === value)) {
    throw new HouseError('unconfirmed',409);
  }
  return matches[0].entry.id;
}

export function planCreation(book, payload, prior, now = Date.now()) {
  const { source, changes, requestId } = payload;
  const spec = definitions.find(d => d.title === source);
  const { metadataId, token } = creationKey(requestId);
  if (!spec || !changes || typeof changes !== 'object' || Array.isArray(changes)) throw new HouseError('invalid');
  const expected = {};
  for (const [key,value] of Object.entries(changes)) {
    if (!Object.hasOwn(spec.columns,key) || key === 'stamp' || typeof value !== 'string' ||
        /[\u0000-\u001f\u007f]/.test(value)) throw new HouseError('invalid');
    const text = clean(value);
    if (text) expected[key] = text;
  }
  if (!expected.resident || !expected.branch || !expected.status) throw new HouseError('required');
  if ([expected.resident, expected.role].some(v => v && (v.length > 60 || /^[=+@-]/.test(v))) ||
      !book.data.branches.includes(expected.branch) || !statuses.includes(expected.status) ||
      (expected.room && !/^[1-9]\d{0,4}$/.test(expected.room)) ||
      dates.some(key => expected[key] && iso(expected[key]) !== expected[key])) throw new HouseError('invalid');
  if (spec.columns.type) {
    if (expected.type && expected.type !== '장기') throw new HouseError('invalid');
    expected.type = '장기';
  }
  const plan = {sheetId:spec.id, expected, time:now, requests:[]};
  if (prior) {
    const [saved, time] = String(prior.metadataValue).split('.');
    if (prior.metadataKey !== 'kkh.v1' || saved !== token) throw new HouseError('request_collision',409);
    plan.time = Number(time);
    confirmCreation(book,plan);
    return plan;
  }
  validateOccupancy(book, expected, null, expected);
  if (expected.room && !book.data.inventory.some(r => r.branch === expected.branch && r.room === expected.room)) {
    throw new HouseError('unknown_room');
  }
  const existing = book.records.filter(r => r.spec.id === spec.id);
  while (existing.some(r => toMillis(number(r.row[0])) === plan.time)) plan.time++;
  const values = Array.from({length: Math.max(0,...Object.keys(expected).map(k => spec.columns[k])) + 1},() => ({}));
  const formatted = (numberValue,type,pattern) => ({
    userEnteredValue:{numberValue}, userEnteredFormat:{numberFormat:{type,pattern}},
  });
  values[0] = formatted((plan.time - localEpoch) / day,'DATE_TIME','yyyy-mm-dd hh:mm:ss.000');
  for (const [key,value] of Object.entries(expected)) {
    const col = spec.columns[key];
    if (dates.includes(key)) values[col] = formatted((Date.parse(value)-epoch)/day,'DATE','yyyy. m. d');
    else values[col] = {userEnteredValue:key === 'room' ? {numberValue:Number(value)} : {stringValue:value}};
  }
  // Both requests commit together. A duplicate metadata ID aborts the entire batch.
  plan.requests = [
    {createDeveloperMetadata:{developerMetadata:{
      metadataId, metadataKey:'kkh.v1', metadataValue:token + '.' + plan.time,
      location:{spreadsheet:true}, visibility:'DOCUMENT',
    }}},
    {appendCells:{sheetId:spec.id,rows:[{values}],fields:'userEnteredValue,userEnteredFormat.numberFormat'}},
  ];
  return plan;
}
