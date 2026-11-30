const snapshotKey = 'calendar-snapshot';

export function calendarMonth(snapshot, month) {
  if (snapshot?.version !== 1 || !Number.isFinite(Date.parse(snapshot.updatedAt)) ||
      !Array.isArray(snapshot.labels) || !Array.isArray(snapshot.daily) || !Array.isArray(snapshot.major)) {
    throw new Error('Invalid calendar snapshot');
  }
  const daily = snapshot.daily
    .filter(([date]) => date.startsWith(month + '-'))
    .flatMap(([date, entries]) => entries.map(([index, title]) => ({
      date, label: snapshot.labels[index] ?? '팀 일정', title,
    })));
  const major = snapshot.major
    .filter(([start, end]) => start.slice(0, 7) <= month && end.slice(0, 7) >= month)
    .map(([start, end, label, title]) => ({ start, end, label, title }));
  return {
    month,
    syncedAt: snapshot.updatedAt,
    daily: { status: 'ok', events: daily },
    major: { status: 'ok', events: major },
  };
}

export async function readCalendarSnapshot() {
  const id = process.env.CALENDAR_SNAPSHOT_STORE_ID;
  const token = process.env.CALENDAR_SNAPSHOT_READ_TOKEN;
  if (!/^ecfg_[a-z0-9]+$/i.test(id ?? '') || !token) return null;

  const result = await fetch('https://edge-config.vercel.com/' + id + '/item/' + snapshotKey + '?version=1', {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(5000),
    cache: 'no-store',
    redirect: 'error',
  });
  if (result.status === 404) return null;
  if (!result.ok) throw new Error('Calendar snapshot unavailable');
  return result.json();
}
