import { gunzipSync } from 'node:zlib';
import { HouseError, living } from './kkh-model.mjs';

const date = value => typeof value === 'string' && (!value || /^20\d\d-\d\d-\d\d$/.test(value));
const label = value => typeof value === 'string' && value.length <= 60 && !/[\x00-\x1f]/.test(value);
const supported = ['입주자', '퇴주예정자', '입주예정자'];

// A production-only, minimized projection. Never serialize the source workbook.
export function houseView(encoded, view) {
  try {
    if (typeof encoded !== 'string' || encoded.length > 48000) throw Error();
    const raw = gunzipSync(Buffer.from(encoded, 'base64'), {maxOutputLength: 256 * 1024});
    const {version, capturedAt, stats, inventory, records, occupancy} = JSON.parse(raw.toString());
    if (version !== 1 || new Date(capturedAt).toISOString() !== capturedAt ||
        stats.length !== 5 || stats[0][3] !== '합계' ||
        !stats.every(row => row.length === 10 && row.every(v => Number.isFinite(v) || label(v))) ||
        !inventory.length || inventory.length > 500 || records.length > 1000 || occupancy.length > 1000) throw Error();
    const info = { capturedAt, readOnly:'snapshot' };
    if (view === 'occupancy') {
      const rows = occupancy.map(([room,name,start,end]) => {
        if (![room,name].every(label) || !date(start) || !date(end)) throw Error();
        return [room, name, start, end];
      });
      return {...info, rows};
    }
    const rooms = inventory.map(([branch,room]) => {
      if (!label(branch) || !/^\d{1,5}$/.test(room)) throw Error();
      return {branch,room};
    });
    if (new Set(rooms.map(r => r.branch + ':' + r.room)).size !== rooms.length) throw Error();
    const branches = [...new Set(rooms.map(r => r.branch))];
    const people = records.map(([source,branch,room,status,resident,start,end,contractStart,contractEnd,type],i) => {
      if (!['장기신청서','단기신청서'].includes(source) || !supported.includes(status) ||
          ![branch,room,resident,type].every(label) || ![start,end,contractStart,contractEnd].every(date)) throw Error();
      return {id:String(i),source,branch,room,status,resident:living(status) ? resident : '',
        type,start,end,...(source === '장기신청서' ? {contractStart,contractEnd} : {}),locked:[]};
    });
    if (view === 'dashboard') {
      const sites = branches.map(name => ({
        name, rooms:rooms.filter(r => r.branch === name).flatMap(({room}) => {
          const atRoom = people.filter(r => r.branch === name && r.room === room);
          const current = atRoom.filter(r => living(r.status));
          const next = atRoom.filter(r => !living(r.status)).map(r => r.start || '예정').join(' · ');
          if (!current.length) return [[room,'','','',next ? '입주 예정' : '공실',next]];
          return current.map(r => [room,r.contractStart || r.start,r.contractEnd || r.end,r.resident,
            current.length > 1 ? '중복 확인 · ' + r.type : r.type,next]);
        }),
      }));
      const waitlist = { columns:['지점','호실','유형','입주 예정일','퇴주 예정일'],
        rows:people.filter(r => !living(r.status)).map(r => [r.branch,r.room,r.type,r.start,r.end]) };
      return {...info,capacity:rooms.length,sites,waitlist,
        summary:{columns:['구분',...stats[0].slice(1)],rows:stats.slice(1)}};
    }
    const years = stats[0].slice(4).map((year,i)=>[Number(year),stats[1][i+4],stats[2][i+4]])
      .filter(row=>row.every(Number.isFinite)).reverse();
    return {...info, records:people, inventory:rooms, branches, years, statuses:supported,
      applicants:stats[1][3],residents:stats[2][3]};
  } catch {
    throw new HouseError('snapshot_invalid',503);
  }
}
