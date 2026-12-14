(() => {
  const element = id => document.getElementById(id);
  const section = document.querySelector('[data-view="calendar"]');
  const timeZone = 'Asia/Seoul';
  const dayMs = 86_400_000;
  const dayNumber = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dateText = new Intl.DateTimeFormat('ko-KR', { timeZone, dateStyle: 'full' });
  const timeText = new Intl.DateTimeFormat('ko-KR', {
    timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const shortDate = new Intl.DateTimeFormat('ko-KR', { timeZone, month: 'short', day: 'numeric' });
  const headerDay = new Intl.DateTimeFormat('ko-KR', { timeZone, month: 'numeric', day: 'numeric', weekday: 'short' });
  const parseDay = day => new Date(day + 'T00:00:00+09:00');
  const signIn = '/signin-with-chatgpt?return_to=' + encodeURIComponent('/#calendar');
  const refresh = element('refreshCalendar');
  const grid = element('calendarDays');
  const scaleButton = element('calendarSize');
  const search = element('calendarSearch');
  const filters = [...section.querySelectorAll('[data-calendar-filter]')];
  const eventLabels = { daily: '개인 일정', major: '공식 일정', project: '프로젝트 일정', task: '업무 마감', holiday: '공휴일' };
  const popover = element('dayPopover');
  const buffers = { daily: element('dailyEvents'), major: element('majorEvents') };

  let today = dayNumber.format(new Date());
  let selected = today;
  let month = today.slice(0, 7);
  let active = false;
  let data = null;
  const refreshMs = 30 * 60 * 1000;
  const months = new Map();
  const pending = new Set();
  let refreshTimer;
  let sessionEnded = false;
  let retryUntil = 0;
  let timeAnchor;
  let lastClockSync = -Infinity;
  let clockRequest;
  let expanded = true;
  let filter = 'all';
  let memberFilter = '';
  let query = '';
  let popupAnchor;
  let pinchStart;
  let overviewPayload;

  const MEMBER_COLORS = [
    '#2563eb', '#0d9488', '#d97706', '#7c3aed', '#db2777',
    '#059669', '#0284c7', '#ea580c', '#4f46e5', '#b91c1c',
  ];
  function memberColor(name) {
    const clean = (name || '팀').trim();
    let hash = 0;
    for (const ch of clean) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return MEMBER_COLORS[hash % MEMBER_COLORS.length];
  }

  function overviewVisible() {
    return ['', 'home', 'team', 'analytics'].includes(location.hash.slice(1).split('?')[0]);
  }

  function currentTime() {
    return timeAnchor ? new Date(timeAnchor.stamp + performance.now() - timeAnchor.tick) : new Date();
  }

  function syncClock() {
    if (clockRequest) return clockRequest;
    if (performance.now() - lastClockSync < 300_000) return Promise.resolve();
    const sent = performance.now();
    lastClockSync = sent;
    clockRequest = (async () => {
      try {
        const res = await fetch('/api/calendar/time', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
        const { now } = await res.json();
        const received = performance.now();
        if (res.ok && Number.isFinite(now)) {
          timeAnchor = { stamp: now, tick: (sent + received) / 2 };
          updateClock();
        }
      } catch {
        // The clock can still use the device timestamp with the Seoul time zone.
      } finally {
        clockRequest = null;
      }
    })();
    return clockRequest;
  }

  window.komkedClock = Object.freeze({ today: () => dayNumber.format(currentTime()), sync: syncClock });

  function updateClock() {
    const now = currentTime();
    if (active) void syncClock();
    const currentDay = dayNumber.format(now);
    const clock = element('seoulClock');
    clock.textContent = dateText.format(now) + ' ' + timeText.format(now);
    clock.dateTime = currentDay + 'T' + timeText.format(now) + '+09:00';
    for (const id of ['todayLabel', 'dashboardToday', 'teamDay']) {
      const label = element(id);
      if (label.dateTime === currentDay) continue;
      label.textContent = headerDay.format(now);
      label.dateTime = currentDay;
    }
    if (currentDay !== today) {
      const followToday = selected === today;
      today = currentDay;
      if (followToday) selectDay(today);
      else renderGrid();
      if (overviewVisible()) void loadSchedule();
    }
    refresh.disabled = sessionEnded || pending.has(month) || Date.now() < retryUntil;
    element('refreshTeam').disabled = sessionEnded || pending.has(today.slice(0, 7)) || Date.now() < retryUntil;
  }

  function eventsOn(source, date, type) {
    if (source?.status !== 'ok') return [];
    return source.events.filter(event => (
      type === 'daily' ? event.date === date : event.start <= date && date <= event.end
    ));
  }

  function taskEvents(date) {
    const taskList = (window.komkedTasks?.() || []).filter(task => task.date === date).map(task => ({
      date, title: (task.mine ? '내 업무 · ' : '마감 · ') + task.title, label: task.label, area: task.area, task: true, kind: 'task',
    }));
    const nativeEvents = (window.komkedNativeEventsOn?.(date) || []).map(ev => ({
      date, title: (ev.all_day ? '' : (ev.start_time ? ev.start_time + ' ' : '')) + ev.title,
      label: ev.assigneeLabel || '팀 일정', nativeEvent: ev,
      kind: ev.project_id ? 'project' : (ev.event_type === 'official' || !ev.assignee_ids?.length ? 'major' : 'daily'),
    }));
    return [...nativeEvents, ...taskList];
  }

  function itemsOn(date) {
    const key = date.slice(0, 7);
    const source = key === month ? data : months.get(key)?.payload;
    const items = [
      ...eventsOn(source?.major, date, 'major').filter(item => !item.label?.includes('공휴일')).map(item => ({ ...item, date, source: 'major' })),
      ...eventsOn(source?.daily, date, 'daily').map(item => ({ ...item, date, source: 'daily' })),
      ...taskEvents(date).map(item => ({ ...item, source: item.kind })),
      ...[window.komkedHolidays?.get(date) || eventsOn(source?.major, date, 'major').find(item => item.label?.includes('공휴일'))?.title]
        .filter(Boolean).map(title => ({ date, title, source: 'holiday' })),
    ];
    return [...new Map(items.filter(item => matchesEvent(item, item.source)).map(item => [
      [item.source, item.nativeEvent?.id ?? item.title, item.label, item.start, item.end].join('\u0000'), item,
    ])).values()];
  }

  function eventType(event, source) {
    if (event.kind) return event.kind;
    if (source === 'major' && event.label?.includes('공휴일')) return 'holiday';
    return source;
  }

  function matchesEvent(event, source) {
    const type = eventType(event, source);
    const matchesType = filter === 'all' || filter === type || (filter === 'major' && (type === 'major' || type === 'project'));
    const matchesMember = !memberFilter || (event.label || '').includes(memberFilter) || type === 'major' || type === 'holiday';
    return matchesType && matchesMember && (!query || [event.title, event.label].some(value =>
      value?.normalize('NFC').toLocaleLowerCase('ko-KR').includes(query)));
  }

  function personAvatar(name) {
    const avatar = document.createElement('span');
    avatar.className = 'calendar-person-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = (name || '팀').slice(0, 1);
    const color = memberColor(name);
    avatar.style.background = color;
    avatar.style.color = '#fff';
    return avatar;
  }

  function renderMemberLegend(memberSet) {
    const wrap = element('calendarMemberLegend');
    if (!wrap) return;
    wrap.replaceChildren();
    const names = [...memberSet].filter(n => n && !['팀 일정', '팀 공통', '주요 일정'].includes(n)).sort((a, b) => a.localeCompare(b, 'ko'));
    if (!names.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = 'cal-member-chip' + (!memberFilter ? ' is-active' : '');
    allChip.textContent = '전체 팀원';
    allChip.onclick = () => { memberFilter = ''; render(); };
    wrap.append(allChip);
    for (const name of names) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'cal-member-chip' + (memberFilter === name ? ' is-active' : '');
      const dot = document.createElement('i');
      dot.style.background = memberColor(name);
      chip.append(dot, document.createTextNode(name));
      chip.onclick = () => { memberFilter = memberFilter === name ? '' : name; render(); };
      wrap.append(chip);
    }
  }

  function renderGrid() {
    const focusedDate = grid.contains(document.activeElement) ? document.activeElement.dataset.date : null;
    const [year, monthNumber] = month.split('-').map(Number);
    element('calendarMonth').textContent = year + '년 ' + monthNumber + '월';
    element('previousMonth').disabled = month === '2000-01';
    element('nextMonth').disabled = month === '2099-12';
    grid.classList.toggle('expanded', expanded);
    if (scaleButton) {
      scaleButton.textContent = expanded ? '간단 보기' : '넓게 보기';
      scaleButton.setAttribute('aria-pressed', String(expanded));
    }
    const first = new Date(Date.UTC(year, monthNumber - 1, 1));
    const dayCount = (Date.UTC(year, monthNumber, 1) - first.getTime()) / dayMs;
    const monthMembers = new Set();
    function paddingCell() {
      const cell = document.createElement('span');
      cell.className = 'calendar-padding';
      cell.setAttribute('aria-hidden', 'true');
      return cell;
    }
    const cells = Array.from({ length: first.getUTCDay() }, paddingCell);
    for (let day = 1; day <= dayCount; day++) {
      const date = month + '-' + String(day).padStart(2, '0');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'calendar-day';
      button.dataset.date = date;
      button.setAttribute('aria-pressed', String(date === selected));
      if (date === today) button.setAttribute('aria-current', 'date');
      const weekday = (first.getUTCDay() + day - 1) % 7;
      if (weekday === 0) button.classList.add('sunday');
      if (weekday === 6) button.classList.add('saturday');

      const krHoliday = window.komkedHolidays?.get(date) || '';
      const sheetMajor = eventsOn(data?.major, date, 'major');
      const sheetDaily = eventsOn(data?.daily, date, 'daily');
      const localItems = taskEvents(date);
      for (const dEv of sheetDaily) if (dEv.label) monthMembers.add(dEv.label);

      const holidayFromSheet = sheetMajor.find(e => e.label?.includes('공휴일'))?.title || '';
      const holidayName = krHoliday || holidayFromSheet;
      if (holidayName) button.classList.add('has-holiday');

      // Separate Official/Project/Task named chips vs Personal color dots (Section 6 rules)
      const officialEntries = [
        ...sheetMajor.filter(e => !e.label?.includes('공휴일') && matchesEvent(e, 'major')).map(e => [e, 'major']),
        ...localItems.filter(e => e.kind !== 'daily' && matchesEvent(e, 'daily')).map(e => [e, e.kind]),
      ];
      const personalEntries = [
        ...sheetDaily.filter(e => matchesEvent(e, 'daily')),
        ...localItems.filter(e => e.kind === 'daily' && matchesEvent(e, 'daily')),
      ];

      const dayHead = document.createElement('span');
      dayHead.className = 'cal-day-head';
      const numSpan = document.createElement('span');
      numSpan.className = 'cal-day-num';
      numSpan.textContent = String(day);
      dayHead.append(numSpan);
      if (holidayName && (filter === 'all' || filter === 'holiday')) {
        const holTag = document.createElement('span');
        holTag.className = 'cal-holiday-label';
        holTag.textContent = holidayName;
        dayHead.append(holTag);
      }
      button.append(dayHead);

      const ariaBits = [dateText.format(parseDay(date))];
      if (holidayName) ariaBits.push('공휴일 ' + holidayName);
      if (officialEntries.length) ariaBits.push('공식·업무 ' + officialEntries.length + '건');
      if (personalEntries.length) ariaBits.push('개인 일정 ' + personalEntries.length + '건');
      button.setAttribute('aria-label', ariaBits.join(' · '));
      button.setAttribute('aria-controls', 'dayPopover');
      button.setAttribute('aria-expanded', String(!popover.hidden && date === selected));

      if (expanded) {
        if (officialEntries.length) {
          const preview = document.createElement('span');
          preview.className = 'calendar-cell-events';
          preview.setAttribute('aria-hidden', 'true');
          for (const [ev, type] of officialEntries.slice(0, 3)) {
            const chip = document.createElement('span');
            chip.className = 'calendar-cell-event ' + type;
            chip.textContent = ev.title;
            preview.append(chip);
          }
          if (officialEntries.length > 3) {
            const more = document.createElement('span');
            more.className = 'cal-cell-more';
            more.textContent = '+' + (officialEntries.length - 3) + '건';
            preview.append(more);
          }
          button.append(preview);
        }
        // Personal schedules shown strictly as unique per-member colored dots!
        if (personalEntries.length) {
          const dotRow = document.createElement('span');
          dotRow.className = 'cal-personal-dots';
          const byPerson = new Map();
          for (const ev of personalEntries) {
            const person = (ev.label || '팀원').trim();
            byPerson.set(person, (byPerson.get(person) || 0) + 1);
          }
          dotRow.title = '개인 일정: ' + [...byPerson.entries()].map(([n, c]) => n + (c > 1 ? `(${c})` : '')).join(', ');
          for (const [person] of [...byPerson.entries()].slice(0, 7)) {
            const dot = document.createElement('i');
            dot.className = 'cal-person-dot';
            dot.style.background = memberColor(person);
            dot.title = person;
            dotRow.append(dot);
          }
          if (byPerson.size > 7) {
            const extra = document.createElement('span');
            extra.className = 'cal-dot-more';
            extra.textContent = '+' + (byPerson.size - 7);
            dotRow.append(extra);
          }
          button.append(dotRow);
        }
      } else {
        const dots = [];
        if (holidayName) dots.push('holiday');
        if (officialEntries.length) dots.push('major');
        if (personalEntries.length) dots.push('daily');
        if (dots.length) {
          const markers = document.createElement('span');
          markers.className = 'calendar-markers';
          markers.setAttribute('aria-hidden', 'true');
          for (const t of dots) {
            const m = document.createElement('i');
            m.className = t + '-marker';
            markers.append(m);
          }
          button.append(markers);
        }
      }
      cells.push(button);
    }
    while (cells.length % 7) cells.push(paddingCell());
    grid.replaceChildren(...cells);
    renderMemberLegend(monthMembers);
    if (focusedDate) grid.querySelector('[data-date="' + focusedDate + '"]')?.focus({ preventScroll: true });
  }

  function paragraph(text) {
    const p = document.createElement('p');
    p.className = 'calendar-message';
    p.textContent = text;
    return p;
  }

  function renderSource(type, container = buffers[type]) {
    let source = data?.[type];
    const localTasks = type === 'daily' ? taskEvents(selected).filter(event => matchesEvent(event, type)) : [];
    let sourceWarning = '';
    if (!source && localTasks.length) source = { status: 'ok', events: [] };
    if (!source) {
      container.replaceChildren(paragraph(pending.has(month) ? '일정을 불러오는 중…' : '날짜를 선택하거나 일정을 새로고침해 주세요.'));
      return;
    }
    if (source.status === 'error') {
      const needsSignIn = ['sign_in_required', 'reauthentication_required'].includes(source.code);
      const message = needsSignIn ? 'Google Sheets 접근을 확인하려면 다시 연결해 주세요.'
        : source.code === 'snapshot_unavailable' ? 'Codex가 저장한 일정을 아직 불러올 수 없습니다.'
        : '일정을 읽지 못했습니다. 원본 시트를 확인하거나 잠시 후 다시 시도해 주세요.';
      if (localTasks.length) {
        sourceWarning = message;
        source = { status: 'ok', events: [] };
      } else {
        container.replaceChildren(paragraph(message));
        if (needsSignIn) {
          const link = document.createElement('a');
          link.className = 'calendar-connect';
          link.href = signIn;
          link.target = '_top';
          link.textContent = 'Google Sheets 연결 확인';
          container.append(link);
        }
        return;
      }
    }
    const holName = type === 'major' ? (window.komkedHolidays?.get(selected) || '') : '';
    const extraHol = holName && !eventsOn(source, selected, 'major').some(e => e.label?.includes('공휴일'))
      ? [{ title: holName, label: '대한민국 공식 공휴일', date: selected }] : [];
    const events = [...extraHol, ...eventsOn(source, selected, type).filter(event => matchesEvent(event, type)), ...localTasks];
    if (!events.length) {
      container.replaceChildren(paragraph(query || filter !== 'all' ? '조건에 맞는 일정이 없습니다.' : '이 날짜에 등록된 일정이 없습니다.'));
      return;
    }
    const list = document.createElement('ul');
    list.className = 'calendar-event-list';
    for (const event of events) {
      const li = document.createElement('li');
      li.className = eventType(event, type);
      const title = document.createElement('p');
      title.className = 'calendar-event-title';
      title.textContent = event.title;
      const tags = [event.label];
      if (type === 'major' && event.start !== event.end) {
        tags.push(shortDate.format(parseDay(event.start)) + ' ~ ' + shortDate.format(parseDay(event.end)));
      }
      if (tags.some(Boolean)) {
        const meta = document.createElement('p');
        meta.className = 'calendar-event-meta';
        if (event.label) meta.append(personAvatar(event.label));
        meta.append(document.createTextNode(tags.filter(Boolean).join(' · ')));
        li.append(meta);
      }
      li.append(title);
      list.append(li);
    }
    container.replaceChildren(list);
    if (sourceWarning) container.append(paragraph(sourceWarning + ' 내 업무는 계속 표시합니다.'));
  }

  function positionPopover() {
    if (popover.hidden || !popupAnchor) return;
    if (window.innerWidth <= 560) {
      popover.style.removeProperty('left');
      popover.style.removeProperty('top');
      return;
    }
    const cell = grid.querySelector('[data-date="' + selected + '"]');
    const rect = cell?.getBoundingClientRect();
    const monthCard = grid.closest('.calendar-card')?.getBoundingClientRect();
    const { x = rect?.right ?? 16, y = rect?.top ?? 16 } = popupAnchor;
    const gap = 12;
    const { width, height } = popover.getBoundingClientRect();
    const leftEdge = Math.max(gap, monthCard?.left ?? gap);
    const rightEdge = Math.min(window.innerWidth - gap, monthCard?.right ?? window.innerWidth - gap);
    const bottomEdge = Math.min(window.innerHeight - gap, monthCard?.bottom ?? window.innerHeight - gap);
    const preferred = x + gap + width <= rightEdge ? x + gap : x - width - gap;
    popover.style.left = Math.max(leftEdge, Math.min(preferred, rightEdge - width)) + 'px';
    popover.style.top = Math.max(monthCard?.top ?? gap, Math.min(y, bottomEdge - height)) + 'px';
  }

  function renderPopover() {
    if (popover.hidden) return;
    element('popoverDate').textContent = dateText.format(parseDay(selected));
    const items = [];
    for (const [type, label] of [['daily', '하루 일정'], ['major', '주요 일정']]) {
      const section = document.createElement('section');
      section.className = 'popover-' + type;
      const heading = document.createElement('h3');
      const content = document.createElement('div');
      heading.textContent = type === 'major' && filter === 'holiday' ? eventLabels.holiday : element(type + 'Schedule')?.textContent || label;
      renderSource(type, content);
      section.append(heading, content);
      items.push(section);
    }
    element('popoverSchedule').replaceChildren(...items);
    positionPopover();
  }

  function closePopover(returnFocus = false) {
    if (popover.hidden) return;
    popover.hidden = true;
    popupAnchor = null;
    const currentDay = grid.querySelector('[data-date="' + selected + '"]');
    currentDay?.setAttribute('aria-expanded', 'false');
    if (returnFocus) currentDay?.focus({ preventScroll: true });
  }

  function setExpanded(value) {
    if (expanded === value) return;
    expanded = value;
    grid.classList.toggle('expanded', expanded);
    scaleButton.setAttribute('aria-pressed', String(expanded));
    scaleButton.textContent = expanded ? '일정 접기' : '일정 펼치기';
    renderGrid();
    positionPopover();
  }

  function renderOverview(payload) {
    overviewPayload = payload;
    renderTeam(payload?.daily);
    const summary = element('briefSchedule');
    const found = [
      ...eventsOn(payload?.major, today, 'major').map(event => [event, '주요 일정']),
      ...eventsOn(payload?.daily, today, 'daily').map(event => [event, '하루 일정']),
    ];
    const ready = payload?.daily?.status === 'ok' && payload?.major?.status === 'ok';
    document.querySelector('[data-today-schedule-count]').textContent = ready ? String(found.length) : '—';
    element('upcomingScheduleCount').textContent = ready ? String(
      payload.daily.events.filter(event => event.date >= today).length + payload.major.events.filter(event => event.end >= today).length
    ) : '—';
    if (!found.length) {
      summary.textContent = ready ? '오늘 등록된 일정이 없습니다.' : '캘린더에서 오늘 일정을 확인할 수 있어요.';
      return;
    }
    summary.replaceChildren();
    for (const [event, type] of found.slice(0, 3)) {
      const entry = document.createElement('div');
      entry.className = 'dashboard-event';
      const badge = document.createElement('span');
      badge.className = 'pill ' + (type === '주요 일정' ? 'pending' : 'info');
      badge.textContent = type;
      entry.append(badge, paragraph(event.title));
      summary.append(entry);
    }
    if (found.length > 3) summary.append(paragraph('외 ' + (found.length - 3) + '건'));
  }

  function renderTeam(source) {
    const cards = element('teamCards');
    const status = element('teamStatus');
    cards.replaceChildren();
    const names = new Map();
    for (const event of eventsOn(source, today, 'daily')) {
      if (!event.label || ['팀 공통', '팀 일정'].includes(event.label)) continue;
      if (!names.has(event.label)) names.set(event.label, []);
      names.get(event.label).push(event.title);
    }
    for (const task of (window.komkedTasks?.() ?? []).filter(task => task.mine && task.date === today)) {
      if (!names.has(task.label)) names.set(task.label, []);
      names.get(task.label).push('내 담당 업무 · ' + task.title);
    }
    status.textContent = source?.status !== 'ok' ? '팀원 일정을 불러오지 못했어요. 연결을 확인하고 새로고침해 주세요.'
      : names.size ? '' : '오늘 캘린더에 등록된 팀원별 일정이 없습니다.';
    if (['sign_in_required', 'reauthentication_required'].includes(source?.code)) {
      const connect = document.createElement('a');
      connect.className = 'calendar-connect';
      connect.textContent = 'Google Sheets 연결 확인';
      connect.href = '/signin-with-chatgpt?return_to=' + encodeURIComponent('/#team');
      connect.target = '_top';
      status.append(' ', connect);
    }
    for (const [name, entries] of names) {
      const card = document.createElement('article');
      card.className = 'card module-card team-person';
      const header = document.createElement('div');
      header.className = 'team-person-heading';
      const avatar = document.createElement('span');
      avatar.className = 'avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = name.slice(0, 1);
      const title = document.createElement('h3');
      title.textContent = name;
      const count = document.createElement('span');
      count.className = 'pill info';
      count.textContent = '일정 ' + entries.length + '건';
      header.append(avatar, title, count);
      const list = document.createElement('ul');
      list.className = 'workspace-list';
      for (const entry of entries) {
        const item = document.createElement('li');
        item.textContent = entry;
        list.append(item);
      }
      card.append(header, list);
      cards.append(card);
    }
  }

  // Only the authenticated HTML carries the key for this login. Never persist the key.
  const storagePrefix = 'komked-calendar-v1:';
  const keyHex = document.body.dataset.calendarKey;
  delete document.body.dataset.calendarKey;
  const cacheKey = keyHex && crypto.subtle
    ? crypto.subtle.importKey('raw', Uint8Array.from(keyHex.match(/../g), hex => parseInt(hex, 16)),
      'AES-GCM', false, ['encrypt', 'decrypt']).catch(() => null)
    : null;

  function isFresh(expires) {
    const remaining = expires - Date.now();
    return remaining > 0 && remaining <= refreshMs;
  }

  function pruneCache() {
    for (const [name, entry] of months) {
      if (sessionEnded || !isFresh(entry.expires)) months.delete(name);
    }
    try {
      for (const key of Object.keys(sessionStorage)) {
        if (!key.startsWith(storagePrefix)) continue;
        const expires = Number(sessionStorage.getItem(key).split(':', 1)[0]);
        if (sessionEnded || !isFresh(expires)) sessionStorage.removeItem(key);
      }
    } catch { /* Private browsing may disable storage. */ }
  }

  async function restoreMonth(wanted) {
    if (!cacheKey) return;
    const name = storagePrefix + wanted;
    try {
      const stored = sessionStorage.getItem(name);
      if (!stored) return;
      const [, nonce, ciphertext] = stored.split(':');
      const bytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(nonce) }, await cacheKey, bytes(ciphertext));
      const entry = JSON.parse(new TextDecoder().decode(plain));
      if (entry.payload.month === wanted && isFresh(entry.expires)) return entry;
    } catch { /* A different login cannot reuse this tab's previous schedule. */ }
  }

  async function storeMonth(entry) {
    if (!cacheKey) return;
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = new TextEncoder().encode(JSON.stringify(entry));
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cacheKey, plain);
      const base64 = bytes => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
      const name = entry.payload.month;
      if (months.get(name) === entry) {
        sessionStorage.setItem(storagePrefix + name, [entry.expires, base64(iv), base64(new Uint8Array(encrypted))].join(':'));
      }
    } catch { /* Keep the in-memory copy when storage is unavailable. */ }
  }

  function endSession() {
    sessionEnded = true;
    clearTimeout(refreshTimer);
    pruneCache();
    pending.clear();
    const failure = { status: 'error', code: 'sign_in_required' };
    data = { daily: failure, major: failure };
    renderOverview(data);
    render();
  }
  document.querySelector('form[action="/logout"]')?.addEventListener('submit', endSession);
  pruneCache();

  function render() {
    element('selectedCalendarDate').textContent = dateText.format(parseDay(selected));
    const serverStatus = element('calendarStatus');
    const updatedAt = new Date(data?.syncedAt);
    const fetchedAt = new Date(data?.fetchedAt);
    if (pending.has(month) && !data) serverStatus.textContent = '일정을 불러오는 중…';
    else if (Number.isFinite(updatedAt.getTime())) {
      const fetchPart = Number.isFinite(fetchedAt.getTime()) ? ' · 화면 조회 ' + timeText.format(fetchedAt) : '';
      serverStatus.textContent = '시트 동기화 ' + dateText.format(updatedAt) + ' ' + timeText.format(updatedAt) + ' KST' + fetchPart;
    } else serverStatus.textContent = '';
    refresh.disabled = sessionEnded || pending.has(month) || Date.now() < retryUntil;
    renderGrid();
    section.dataset.calendarFilter = filter;
    renderSource('daily');
    renderSource('major');
    renderPopover();
    document.dispatchEvent(new CustomEvent('komked:calendar-rendered', {
      detail: { month, selected, data, overviewPayload, loading: pending.has(month) },
    }));
  }

  function visibleMonth() {
    return active ? month : overviewVisible() ? today.slice(0, 7) : null;
  }

  function scheduleRefresh(expires) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void loadSchedule(), Math.max(expires, retryUntil) - Date.now());
  }

  async function fetchMonth(wanted) {
    const res = await fetch('/api/calendar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month: wanted }), signal: AbortSignal.timeout(25_000),
    });
    if (res.status === 401 || res.status === 403) return endSession();
    if (!res.ok) throw new Error();
    const payload = await res.json();
    if (payload.month !== wanted || !payload.daily || !payload.major) throw new Error();
    const retrySeconds = Math.max(payload.daily.retryAfter ?? 0, payload.major.retryAfter ?? 0);
    if (retrySeconds > 0) retryUntil = Date.now() + retrySeconds * 1000;
    return { payload, expires: Date.now() + refreshMs };
  }

  // All views share one in-flight request and one deadline per month.
  async function loadSchedule(force = false) {
    const wanted = visibleMonth();
    if (sessionEnded || !wanted || document.hidden || pending.has(wanted)) return;
    void syncClock();
    pruneCache();
    let entry = months.get(wanted);
    if (force || !entry) {
      if (Date.now() < retryUntil) return scheduleRefresh(retryUntil);
      pending.add(wanted);
      if (active) render();
      else {
        element('refreshTeam').disabled = true;
        if (!entry) element('teamStatus').textContent = '오늘의 팀원 일정을 불러오는 중…';
      }
      try {
        const saved = force ? null : await restoreMonth(wanted);
        if (sessionEnded) return;
        entry = saved ?? await fetchMonth(wanted);
        if (sessionEnded) return;
        if (entry.payload.daily.status === 'ok' && entry.payload.major.status === 'ok') {
          months.set(wanted, entry);
          if (!saved) void storeMonth(entry);
        }
      } catch {
        if (sessionEnded) return;
        const failure = { status: 'error', code: 'source_failed' };
        entry = { payload: { daily: failure, major: failure }, expires: Date.now() + refreshMs };
      } finally {
        pending.delete(wanted);
      }
    }
    if (wanted === month) {
      data = entry.payload;
      if (active) render();
    }
    if (wanted === today.slice(0, 7)) {
      element('refreshTeam').disabled = Date.now() < retryUntil;
      renderOverview(entry.payload);
    }
    if (wanted === visibleMonth()) scheduleRefresh(entry.expires);
  }

  function selectDay(date) {
    selected = date;
    const nextMonth = date.slice(0, 7);
    if (nextMonth !== month) {
      month = nextMonth;
      data = null;
      if (active) void loadSchedule();
    }
    render();
  }

  function shiftMonth(delta) {
    closePopover();
    const [year, monthNumber] = month.split('-').map(Number);
    const next = new Date(Date.UTC(year, monthNumber - 1 + delta, 1)).toISOString().slice(0, 7);
    selectDay(next === today.slice(0, 7) ? today : next + '-01');
  }

  grid.addEventListener('click', event => {
    const day = event.target.closest('button[data-date]');
    if (!day) return;
    if (selected === day.dataset.date && !popover.hidden) {
      closePopover();
      return;
    }
    popupAnchor = event.detail ? { x: event.clientX, y: event.clientY } : {};
    popover.hidden = false;
    selectDay(day.dataset.date);
    if (!event.detail) element('closeDayPopover').focus();
  });
  search.addEventListener('input', () => {
    query = search.value.trim().normalize('NFC').toLocaleLowerCase('ko-KR');
    closePopover();
    render();
  });
  for (const button of filters) {
    button.addEventListener('click', () => {
      filter = button.dataset.calendarFilter;
      for (const choice of filters) choice.setAttribute('aria-pressed', String(choice === button));
      closePopover();
      render();
    });
  }
  scaleButton.addEventListener('click', () => setExpanded(!expanded));
  const touchDistance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  grid.addEventListener('touchstart', event => {
    if (event.touches.length === 2) pinchStart = touchDistance(event.touches);
  }, { passive: true });
  grid.addEventListener('touchmove', event => {
    if (event.touches.length !== 2 || pinchStart === undefined) return;
    if (event.cancelable) event.preventDefault();
    const change = touchDistance(event.touches) - pinchStart;
    if (Math.abs(change) >= 26) {
      closePopover();
      setExpanded(change > 0);
      pinchStart = touchDistance(event.touches);
    }
  }, { passive: false });
  for (const type of ['touchend', 'touchcancel']) {
    grid.addEventListener(type, () => { pinchStart = undefined; }, { passive: true });
  }
  element('closeDayPopover').addEventListener('click', () => closePopover(true));
  document.addEventListener('pointerdown', event => {
    if (!popover.contains(event.target) && !grid.contains(event.target)) closePopover();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closePopover(popover.contains(document.activeElement));
  });
  window.addEventListener('resize', positionPopover);
  window.addEventListener('scroll', () => { if (window.innerWidth > 560) closePopover(); });
  element('previousMonth').addEventListener('click', () => shiftMonth(-1));
  element('nextMonth').addEventListener('click', () => shiftMonth(1));
  element('calendarToday').addEventListener('click', () => { closePopover(); selectDay(today); });
  refresh.addEventListener('click', () => void loadSchedule(true));
  element('refreshTeam').addEventListener('click', () => void loadSchedule(true));
  document.addEventListener('komked:tasks-changed', () => {
    render();
    renderTeam(overviewPayload?.daily);
  });
  document.addEventListener('komked:events-changed', () => {
    render();
    renderOverview(overviewPayload);
  });
  window.komkedCalendarApi = {
    getState: () => ({ month, selected, today, data, overviewPayload }),
    itemsOn,
    selectDay,
    reload: () => void loadSchedule(true),
  };
  document.addEventListener('komked:page', event => {
    closePopover();
    active = event.detail === 'calendar';
    if (active) {
      updateClock();
      const query = location.hash.split('?')[1];
      const requested = new URLSearchParams(query).get('date');
      if (requested === 'today') selectDay(today);
      else if (/^\d{4}-\d{2}-\d{2}$/.test(requested || '') && !Number.isNaN(parseDay(requested).getTime())) selectDay(requested);
    }
    void loadSchedule();
  });

  active = !section.hidden;
  render();
  updateClock();
  window.setInterval(updateClock, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void loadSchedule();
  });
  void loadSchedule();
})();
