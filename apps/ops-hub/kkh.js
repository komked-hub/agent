(() => {
  const view = document.querySelector('[data-view="kkh"]');
  const get = id => document.getElementById('kkh' + id);
  const form = get('Form');
  const fields = form.elements;
  const dialog = get('Dialog');
  const occupancy = get('Occupancy');
  const dashboard = get('Dashboard');
  const operations = get('Operations');
  const asOf = ({capturedAt, automatic, stale}) => 'Google 시트 조회본 · ' + new Intl.DateTimeFormat('ko-KR', {
    timeZone:'Asia/Seoul', dateStyle:'medium', timeStyle:'short',
  }).format(new Date(capturedAt)) + ' 기준 · 읽기 전용' +
    (stale ? ' · 갱신 지연, 저장된 자료 표시 중' : automatic ? ' · 30분마다 자동 갱신' : ' · 수동 조회본');
  const active = r => ['입주자','퇴주예정자'].includes(r.status);
  const pending = r => !r.status || ['대기자','입주예정자'].includes(r.status);
  const due = r => {
    const end = r.contractEnd || r.end;
    const today = window.komkedClock?.today() || new Date(Date.now() + 9 * 3600000).toISOString().slice(0,10);
    const cutoff = new Date(Date.parse(today) + 60 * 86400000).toISOString().slice(0,10);
    return active(r) && end && end <= cutoff;
  };
  const key = r => r.branch + ':' + r.room;
  const title = r => r.branch + ' ' + r.room + '호';
  const relevant = r => branch === 'ALL' || r.branch === branch;
  const tag = (label, color) => node('span', label, 'kkh-tag kkh-' + color);
  const editKeys = ['branch','room','status','type','start','end','contractStart','contractEnd'];
  const STATE_STORAGE_KEY = 'komked-kkh-room-states-v1';
  const ROOM_STATES = {
    occupied: { label: '입주중', roomImg: '/kkh-map/room-occupied.webp', badgeImg: '/kkh-map/badge-occupied.webp', color: 'occupied' },
    waiting:  { label: '입주 예정', roomImg: '/kkh-map/room-waiting.webp', badgeImg: '/kkh-map/badge-waiting.webp', color: 'applied' },
    vacant:   { label: '공실', roomImg: '/kkh-map/room-vacant.webp', badgeImg: '/kkh-map/badge-vacant.webp', color: 'vacant' },
    cleaning: { label: '청소필요', roomImg: '/kkh-map/room-cleaning.webp', badgeImg: '/kkh-map/badge-cleaning.webp', color: 'renewal' },
    repair:   { label: '수리필요', roomImg: '/kkh-map/room-vacant.webp', badgeImg: '/kkh-map/badge-repair.webp', color: 'renewal' },
  };
  const STATE_ORDER = ['occupied', 'waiting', 'vacant', 'cleaning', 'repair'];
  const ELEVATOR_IMG = '/kkh-map/elevator.webp';
  const CHUNEUI_TOP = ['1318','1317','1316','1315','1314','1313','1312','1311','1310','1309','1308','1307','1306','1305','1207'];
  const CHUNEUI_BOTTOM_LEFT = [
    { room: '1319', disabled: true },
    { room: '1320', disabled: true },
    { room: '1321' },
    { room: '1322' },
  ];
  const CHUNEUI_BOTTOM_RIGHT = ['1301','1302','1303','1304','1213'];
  const CHUNEUI_FLOOR_SPLIT = new Set(['1207', '1213']);

  let data, selected, editing, busy = false;
  let branch = 'ALL', mode = 'role', openedRoomLink = '';
  let roomView = 'map', mapZoom = window.innerWidth >= 1100 ? 'fit' : 'detail', stateFilter = 'ALL';
  let slots = [];
  let availability;

  function paintAvailability() {
    const result = get('AvailabilityResult');
    result.replaceChildren();
    if (!availability || !data) return;
    const { start, end } = availability;
    const available = slots.filter(slot => !['cleaning', 'repair'].includes(slot.mapState) &&
      !(slot.isManual && slot.mapState === 'occupied' && !slot.people.length) &&
      [...slot.people, ...slot.upcoming].every(record => {
        const checkIn = record.contractStart || record.start;
        const checkOut = record.contractEnd || record.end;
        return Boolean(checkOut && checkOut <= start || checkIn && checkIn >= end);
      }));
    result.append(node('span', start + ' ~ ' + end + ' · 배정 가능 ' + available.length + '실'));
    if (available.length) {
      const list = node('span', ' · ');
      for (const slot of available) {
        const button = node('button', title(slot));
        button.type = 'button';
        button.onclick = () => { selectRoom(slot); get('Panel').scrollIntoView({ block: 'nearest' }); };
        list.append(button, ' ');
      }
      result.append(list);
    }
  }

  function loadRoomOverrides() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STATE_STORAGE_KEY) || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch { return {}; }
  }
  function saveRoomOverride(roomKey, stateKey) {
    const map = loadRoomOverrides();
    if (!stateKey || stateKey === 'auto') delete map[roomKey];
    else if (ROOM_STATES[stateKey]) map[roomKey] = stateKey;
    try { localStorage.setItem(STATE_STORAGE_KEY, JSON.stringify(map)); } catch {}
  }
  function resolveMapState(slot, overrides) {
    const manual = overrides[key(slot)];
    if (manual && ROOM_STATES[manual]) return { state: manual, isManual: true };
    if (slot.people.length) return { state: 'occupied', isManual: false };
    if (slot.upcoming?.length) return { state: 'waiting', isManual: false };
    return { state: 'vacant', isManual: false };
  }
  function imgNode(src, alt, className) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = alt;
    if (className) img.className = className;
    img.loading = 'lazy';
    img.decoding = 'async';
    return img;
  }
  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function renderGrowth() {
    const chart = get('Growth');
    chart.replaceChildren(); const series = data.years;
    const max = Math.max(...series.flatMap(([, count, total]) => [count, total]));
    for (const [year, count, total] of series) {
      const group = node('div');
      for (const [value, unit, color] of [[count, '명', 'blue'], [total, '명', 'teal']]) {
        const bar = node('span', value + unit);
        const fill = node('i', undefined, 'kkh-' + color);
        fill.style.height = Math.max(3, Math.round(135 * value / max)) + 'px';
        bar.append(fill);
        group.append(bar);
      }
      group.append(node('b', year));
      chart.append(group);
    }
  }

  function renderDonut(living) {
    get('Subtitle').textContent = mode === 'role' ? '현재 거주 MK 신분별 비율' : '장기·단기 거주 유형 비율';
    for (const button of get('Modes').children) button.setAttribute('aria-pressed', button.dataset.mode === mode);
    const group = r => r[mode] || '미입력'; const categories = [...new Set(living.map(group))];
    const colors = ['#2563eb', '#0d9488', '#e99a13', '#7870e6'];
    let start = 0;
    const slices = [];
    const legend = get('Legend');
    legend.replaceChildren();
    categories.forEach((name, i) => {
      const count = living.filter(r => group(r) === name).length;
      if (!count) return;
      const pct = count / living.length * 100;
      slices.push(colors[i % colors.length] + ' ' + start + '% ' + (start + pct) + '%');
      start += pct;
      const dot = node('i');
      dot.style.background = colors[i % colors.length];
      const row = node('div');
      row.append(dot, node('span', name), node('strong', count + '명 (' + Math.round(pct) + '%)'));
      legend.append(row);
    });
    if (!living.length) legend.textContent = '현재 거주자가 없습니다.';
    get('Ring').style.background = slices.length ? 'conic-gradient(' + slices.join(',') + ')' : 'var(--line)';
    get('Total').textContent = living.length + '명';
  }

  function editButton(r) {
    const button = node('button', data.readOnly ? '보기' : '수정');
    button.setAttribute('aria-label', (r.resident || (r.status === '입주예정자' ? '입주 예정' : '이름 미입력')) + ' ' + r.source + ' ' + button.textContent);
    button.onclick = () => openEditor(r);
    return button;
  }

  function buildRoomButton(slot, extraClass) {
    const meta = ROOM_STATES[slot.mapState] || ROOM_STATES.vacant;
    const isDimmed = stateFilter !== 'ALL' && slot.mapState !== stateFilter;
    const btn = node('button', undefined, 'kkh-map-room' + (extraClass ? ' ' + extraClass : '') + (isDimmed ? ' is-dimmed' : ''));
    btn.type = 'button';
    btn.dataset.key = key(slot);
    btn.dataset.state = slot.mapState;
    btn.setAttribute('aria-pressed', String(key(slot) === selected));
    const names = slot.people.map(r => r.resident || '미입력').join(' · ');
    const upcomingNames = (slot.upcoming || []).map(r => r.resident || r.type).join(' · ');
    const ariaSummary = [title(slot), meta.label, names || (upcomingNames ? '입주예정 ' + upcomingNames : '비어 있음')].join(' · ');
    btn.setAttribute('aria-label', ariaSummary);
    btn.title = ariaSummary;

    const top = node('div', undefined, 'kkh-room-top');
    top.append(node('span', slot.room + '호', 'kkh-room-num'));
    if (slot.people.length > 1) top.append(node('span', '중복', 'kkh-room-flag is-dup'));
    else if (slot.people.some(due)) top.append(node('span', '퇴주임박', 'kkh-room-flag is-due'));
    else if (slot.people.length && slot.upcoming?.length) top.append(node('span', '입주예정', 'kkh-room-flag is-next'));
    else if (CHUNEUI_FLOOR_SPLIT.has(slot.room)) top.append(node('span', '12F', 'kkh-room-flag is-floor'));

    const stage = node('div', undefined, 'kkh-room-stage');
    stage.append(
      imgNode(meta.roomImg, slot.room + '호 ' + meta.label + ' 방 일러스트', 'kkh-room-img'),
      imgNode(meta.badgeImg, meta.label, 'kkh-room-badge'),
    );

    const foot = node('div', undefined, 'kkh-room-foot');
    if (names) {
      foot.append(node('span', names, 'kkh-room-resident'));
      if (upcomingNames) foot.append(node('span', '예정 · ' + upcomingNames, 'kkh-room-sub'));
      else if (slot.people[0]?.end) foot.append(node('span', '~ ' + slot.people[0].end.slice(2), 'kkh-room-sub'));
    } else if (upcomingNames) {
      foot.append(node('span', upcomingNames, 'kkh-room-resident'), node('span', '입주 예정', 'kkh-room-sub'));
    } else {
      foot.append(node('span', slot.isManual ? meta.label : '공실', 'kkh-room-resident is-empty'));
    }

    btn.append(top, stage, foot);
    btn.onclick = () => {
      selectRoom(slot);
      if (window.innerWidth < 951) get('Panel').scrollIntoView({ block: 'nearest' });
    };
    return btn;
  }

  function buildDisabledSlot(roomNo) {
    const box = node('div', undefined, 'kkh-map-room-disabled');
    box.setAttribute('aria-label', roomNo + '호 미운영');
    const top = node('div', undefined, 'kkh-room-top');
    top.append(node('span', roomNo + '호', 'kkh-room-num'));
    box.append(top, node('span', '×', 'kkh-disabled-mark'), node('span', '미운영', 'kkh-disabled-label'));
    return box;
  }

  function buildElevatorHall() {
    const hall = node('div', undefined, 'kkh-elevator-hall');
    const leftWing = node('div', undefined, 'kkh-elevator-wing');
    leftWing.append(node('span', '← 1322 · 1321'), node('small', '좌측 복도'));
    const art = node('div', undefined, 'kkh-elevator-art');
    art.append(imgNode(ELEVATOR_IMG, '13층 엘리베이터', ''), node('span', '13F 엘리베이터', 'kkh-elevator-caption'));
    const rightWing = node('div', undefined, 'kkh-elevator-wing');
    rightWing.append(node('span', '1301 ~ 1304 · 1213 →'), node('small', '우측 복도 · 12F 연결'));
    hall.append(leftWing, art, rightWing);
    return hall;
  }

  function buildChuneuiBoard(branchSlots, isPreview = false) {
    const byRoom = new Map(branchSlots.map(s => [String(s.room), s]));
    const usedRooms = new Set();
    const board = node('div', undefined, 'kkh-branch-board');

    const head = node('div', undefined, 'kkh-branch-head');
    const titleWrap = node('div', undefined, 'kkh-branch-title');
    const occCount = branchSlots.filter(s => s.mapState === 'occupied').length;
    titleWrap.append(
      node('h3', '춘의 지점 방 지도'),
      node('span', isPreview ? '13F 20실 · 12F 2실 · 엘리베이터 홀 (구조도)' : '총 ' + branchSlots.length + '실 · 입주중 ' + occCount + '실 · 공실 ' + branchSlots.filter(s => s.mapState === 'vacant').length + '실', 'kkh-branch-sub'),
    );
    const scroller = node('div', undefined, 'kkh-map-scroller');
    const scrollNav = node('div', undefined, 'kkh-scroll-nav');
    const jumpLeft = node('button', '◀ 1318~1313');
    jumpLeft.type = 'button';
    jumpLeft.onclick = () => scroller.scrollTo({ left: 0, behavior: 'smooth' });
    const jumpMid = node('button', '엘리베이터');
    jumpMid.type = 'button';
    jumpMid.onclick = () => scroller.scrollTo({ left: Math.max(0, (scroller.scrollWidth - scroller.clientWidth) / 2), behavior: 'smooth' });
    const jumpRight = node('button', '1307~1207 ▶');
    jumpRight.type = 'button';
    jumpRight.onclick = () => scroller.scrollTo({ left: scroller.scrollWidth, behavior: 'smooth' });
    scrollNav.append(jumpLeft, jumpMid, jumpRight);
    head.append(titleWrap, scrollNav);

    const grid = node('div', undefined, 'kkh-chuneui-grid');

    const makeRoomCell = roomNo => {
      usedRooms.add(roomNo);
      const splitClass = CHUNEUI_FLOOR_SPLIT.has(roomNo) ? 'kkh-floor-split' : '';
      const slot = byRoom.get(roomNo);
      if (slot) return buildRoomButton(slot, splitClass);
      const fallbackSlot = { branch: '춘의', room: roomNo, people: [], upcoming: [], mapState: 'vacant', isManual: false, label: '공실', color: 'vacant' };
      const btn = buildRoomButton(fallbackSlot, splitClass);
      if (isPreview) btn.disabled = true;
      return btn;
    };

    // Row 1: 1318 ~ 1305 | 1207 (15 columns)
    for (const roomNo of CHUNEUI_TOP) grid.append(makeRoomCell(roomNo));

    // Middle hallway strip
    const corridor = node('div', undefined, 'kkh-corridor');
    corridor.append(
      node('span', '← 1318 · 1322 방향'),
      node('span', '13F 춘의 중앙 복도 · 엘리베이터 홀 연결', 'kkh-corridor-center'),
      node('span', '1301 · 1305 · 12F(1207·1213) →'),
    );
    grid.append(corridor);

    // Row 2 Left: 1319(X), 1320(X), 1321, 1322
    for (const item of CHUNEUI_BOTTOM_LEFT) {
      if (item.disabled && !byRoom.has(item.room)) grid.append(buildDisabledSlot(item.room));
      else grid.append(makeRoomCell(item.room));
    }

    // Row 2 Center (Cols 5~10): Elevator Lobby
    grid.append(buildElevatorHall());

    // Row 2 Right: 1301 ~ 1304 | 1213
    for (const roomNo of CHUNEUI_BOTTOM_RIGHT) grid.append(makeRoomCell(roomNo));

    scroller.append(grid);
    board.append(head, scroller);

    // Render any extra 춘의 rooms not in the fixed 22-room map so sheet data is never hidden
    const extras = branchSlots.filter(s => !usedRooms.has(String(s.room)));
    if (extras.length) {
      const extraWrap = node('div', undefined, 'kkh-wing-grid');
      for (const s of extras) extraWrap.append(buildRoomButton(s));
      board.append(node('div', '추가 호실', 'kkh-branch-sub'), extraWrap);
    }
    return board;
  }

  function buildGenericBranchBoard(siteName, branchSlots) {
    const board = node('div', undefined, 'kkh-branch-board');
    const head = node('div', undefined, 'kkh-branch-head');
    const titleWrap = node('div', undefined, 'kkh-branch-title');
    const occCount = branchSlots.filter(s => s.mapState === 'occupied').length;
    titleWrap.append(
      node('h3', siteName + ' 지점 방 지도'),
      node('span', '총 ' + branchSlots.length + '실 · 입주중 ' + occCount + '실 · 공실 ' + branchSlots.filter(s => s.mapState === 'vacant').length + '실', 'kkh-branch-sub'),
    );
    head.append(titleWrap);
    const wing = node('div', undefined, 'kkh-wing-grid');
    for (const slot of branchSlots) wing.append(buildRoomButton(slot));
    board.append(head, wing);
    return board;
  }

  function renderMapLegend() {
    const wrap = get('MapLegend');
    if (!wrap) return;
    wrap.replaceChildren();
    for (const st of STATE_ORDER) {
      const meta = ROOM_STATES[st];
      const count = slots.filter(s => s.mapState === st).length;
      const btn = node('button', undefined, 'kkh-legend-pill');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(stateFilter === st));
      btn.append(imgNode(meta.badgeImg, meta.label, ''), node('strong', count + '실'));
      btn.onclick = () => {
        stateFilter = stateFilter === st ? 'ALL' : st;
        renderFloorMap();
        renderMapLegend();
      };
      wrap.append(btn);
    }
    if (stateFilter !== 'ALL') {
      const clearBtn = node('button', '필터 해제', 'kkh-legend-reset');
      clearBtn.type = 'button';
      clearBtn.onclick = () => {
        stateFilter = 'ALL';
        renderFloorMap();
        renderMapLegend();
      };
      wrap.append(clearBtn);
    }
  }

  function renderFloorMap() {
    const mapWrap = get('FloorMap');
    const gridEl = get('Grid');
    const opsWrap = get('OpsWrap');
    const zoomGroup = get('MapZoom');
    const legend = get('MapLegend');
    if (!mapWrap) return;

    const isMap = roomView === 'map';
    mapWrap.hidden = !isMap;
    if (legend) legend.hidden = !isMap;
    if (zoomGroup) zoomGroup.hidden = !isMap;
    gridEl.hidden = isMap;
    if (opsWrap) opsWrap.classList.toggle('kkh-ops-map-mode', isMap);
    mapWrap.dataset.zoom = mapZoom;

    for (const btn of get('ViewMode')?.children || []) {
      btn.setAttribute('aria-pressed', String(btn.dataset.roomView === roomView));
    }
    for (const btn of zoomGroup?.children || []) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mapZoom === mapZoom));
    }

    if (!isMap) return;
    mapWrap.replaceChildren();
    if (!slots.length) {
      mapWrap.append(node('p', '표시할 호실이 없습니다.'));
      return;
    }

    const grouped = new Map();
    for (const s of slots) {
      if (!grouped.has(s.branch)) grouped.set(s.branch, []);
      grouped.get(s.branch).push(s);
    }
    // Always display 춘의 first when viewing ALL
    const branchOrder = [...grouped.keys()].sort((a, b) => (a === '춘의' ? -1 : b === '춘의' ? 1 : a.localeCompare(b, 'ko')));
    for (const siteName of branchOrder) {
      const list = grouped.get(siteName);
      if (siteName === '춘의') mapWrap.append(buildChuneuiBoard(list, false));
      else mapWrap.append(buildGenericBranchBoard(siteName, list));
    }
  }

  function renderFallbackBlueprint() {
    const wrap = get('FallbackMap');
    if (!wrap) return;
    wrap.className = 'kkh-floor-map-wrap';
    wrap.dataset.zoom = mapZoom;
    wrap.replaceChildren(buildChuneuiBoard([], true));
    for (const btn of get('FallbackZoom')?.children || []) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mapZoom === mapZoom));
    }
  }

  function selectRoom(slot) {
    const detail = get('Detail');
    detail.replaceChildren();
    if (!slot) { detail.textContent = '해당 지점에 등록된 호실이 없습니다.'; return; }
    selected = key(slot);
    for (const button of get('Grid').children) button.setAttribute('aria-pressed', button.dataset.key === selected);
    for (const button of get('FloorMap')?.querySelectorAll('.kkh-map-room') || []) {
      button.setAttribute('aria-pressed', String(button.dataset.key === selected));
    }

    const meta = ROOM_STATES[slot.mapState] || ROOM_STATES.vacant;
    const layout = node('div', undefined, 'kkh-detail-layout');

    // Left: Illustrated room preview + facility status quick picker
    const visual = node('div', undefined, 'kkh-detail-visual');
    const art = node('div', undefined, 'kkh-detail-art');
    art.append(
      imgNode(meta.roomImg, title(slot) + ' ' + meta.label, 'kkh-room-img'),
      imgNode(meta.badgeImg, meta.label, 'kkh-room-badge'),
    );
    const picker = node('div', undefined, 'kkh-state-picker');
    picker.append(node('span', '호실 상태 표시 (방 지도)', 'kkh-state-picker-label'));
    const chips = node('div', undefined, 'kkh-state-chips');
    const currentChoice = slot.isManual ? slot.mapState : 'auto';
    for (const [val, label] of [['auto', '자동(시트)'], ['occupied', '입주중'], ['waiting', '입주대기'], ['vacant', '공실'], ['cleaning', '청소필요'], ['repair', '수리필요']]) {
      const chip = node('button', label);
      chip.type = 'button';
      chip.setAttribute('aria-pressed', String(currentChoice === val));
      chip.onclick = () => {
        saveRoomOverride(key(slot), val);
        if (data) render();
      };
      chips.append(chip);
    }
    picker.append(chips);
    visual.append(art);
    if (!data.readOnly) visual.append(picker);

    // Right: Contract & resident details
    const body = node('div', undefined, 'kkh-detail-body');
    const header = node('div', undefined, 'kkh-row');
    header.append(node('strong', title(slot)), tag(slot.isManual ? meta.label + ' (수동)' : slot.label, slot.isManual ? meta.color : slot.color));
    body.append(header);

    for (const r of slot.people) {
      const list = node('dl');
      for (const [label, value] of [['입주자', r.resident], ['유형', [r.role, r.type].filter(Boolean).join(' · ')],
        ['입주 기간', (r.start || '—') + ' ~ ' + (r.end || '—')], ['계약 기간', (r.contractStart || '—') + ' ~ ' + (r.contractEnd || '—')],
        ['원본', r.source + ' · ' + r.status]]) {
        if (label !== '계약 기간' || r.source === '장기신청서') list.append(node('dt',label),node('dd',value || '—'));
      }
      body.append(list, editButton(r));
    }
    if (slot.upcoming?.length) {
      for (const up of slot.upcoming) {
        const upBox = node('div', undefined, 'kkh-upcoming-box');
        upBox.append(
          node('span', '입주 예정 · ' + (up.resident || (data.capturedAt ? up.type : '이름 미입력')) + (up.start ? ' (' + up.start + ' 입주)' : '')),
          editButton(up),
        );
        body.append(upBox);
      }
    }
    if (!slot.people.length) {
      const find = node('button','입주할 신청자 찾기');
      find.onclick = () => filter('pending');
      body.append(find);
    }

    layout.append(visual, body);
    detail.append(layout);
  }

  function renderTable() {
    const status = get('Status').value;
    const query = get('Search').value.trim().normalize().toLowerCase();
    const filterBy = { ALL: () => true, active, pending, renewal: due };
    const records = status === 'vacant' ? slots.filter(r => r.mapState === 'vacant')
      : data.records.filter(r => relevant(r) && (filterBy[status]?.(r) ?? (r.status === status)));
    const matches = records.filter(r => [r.branch,r.room && r.room + '호',r.resident,r.role,r.type,r.source,r.status]
      .join(' ').normalize().toLowerCase().includes(query));
    get('Result').textContent = (branch === 'ALL' ? '전체 지점' : branch) + ' · ' + matches.length + '건';
    const tbody = get('Rows');
    tbody.replaceChildren();
    if (!matches.length) {
      const cell = node('td','조건에 맞는 기록이 없습니다.');
      cell.colSpan = 9;
      tbody.insertRow().append(cell);
    }
    for (const r of matches) {
      const row = tbody.insertRow();
      for (const value of [r.branch, r.room && r.room + '호', r.resident, [r.role,r.type].filter(Boolean).join(' / '), r.source, r.start, r.end]) {
        row.insertCell().textContent = value || '—';
      }
      row.insertCell().append(tag(r.source ? r.status || '미입력' : '공실', due(r) ? 'renewal' : active(r) ? 'occupied' : r.source && pending(r) ? 'applied' : 'vacant'));
      const button = r.source ? editButton(r) : node('button','신청자 찾기');
      if (!r.source) button.onclick = () => filter('pending');
      row.insertCell().append(button);
      row.onclick = e => { if (!e.target.closest('button')) button.click(); };
    }
  }

  function render() {
    const sites = ['ALL', ...new Set([...data.inventory,...data.records].map(r => r.branch).filter(Boolean))];
    if (!sites.includes(branch)) branch = 'ALL';
    get('Branches').replaceChildren(...sites.map(site => {
      const count = data.inventory.filter(r => site === 'ALL' || r.branch === site).length;
      const button = node('button', (site === 'ALL' ? '전체 지점' : site) + ' (' + count + '실)');
      button.setAttribute('aria-pressed', site === branch);
      button.onclick = () => { branch = site; render(); };
      return button;
    }));
    const living = data.records.filter(r => active(r) && relevant(r));
    const overrides = data.readOnly ? {} : loadRoomOverrides();
    slots = data.inventory.filter(relevant).map(slot => {
      const people = living.filter(r => key(r) === key(slot));
      const upcoming = data.records.filter(r => r.status === '입주예정자' && key(r) === key(slot));
      const label = people.length > 1 ? '중복 확인' : !people.length ? (upcoming.length ? '입주 예정' : '공실') : due(people[0]) ? '퇴주일 점검' : people[0].status;
      const color = !people.length ? (upcoming.length ? 'applied' : 'vacant') : people.length > 1 || due(people[0]) ? 'renewal' : 'occupied';
      const base = { ...slot, people, upcoming, label, color };
      const { state: mapState, isManual } = resolveMapState(base, overrides);
      return { ...base, mapState, isManual };
    });
    const used = slots.filter(s => s.people.length).length;
    const unmatched = living.filter(r => !slots.some(s => key(s) === key(r))).length;
    const duplicates = slots.filter(s => s.people.length > 1).length;
    get('Rooms').textContent = slots.length + '개 호실';
    const vacant = slots.filter(slot => slot.mapState === 'vacant').length;
    const scheduled = slots.filter(slot => slot.mapState === 'waiting').length;
    get('RoomSummary').textContent = '입주 중 ' + used + '실 · 공실 ' + vacant + '실 · 입주 예정 ' + scheduled + '실'
      + (duplicates ? ' · 중복 ' + duplicates + '실' : '') + (unmatched ? ' · 배치도 외 ' + unmatched + '건' : '');
    get('Applicants').textContent = data.applicants == null ? '—' : data.applicants + '명';
    get('Residents').textContent = data.residents == null ? '—' : data.residents + '명';
    get('Conversion').textContent = data.applicants && data.residents != null ? '전환율 ' + (100*data.residents/data.applicants).toFixed(1) + '%' : '';
    get('Current').textContent = living.length + '명' + (slots.length ? ' (' + Math.round(100*used/slots.length) + '%)' : '');
    get('Renewal').textContent = '퇴주일 점검 ' + living.filter(due).length + '건';
    get('RoomCount').textContent = '총 ' + slots.length + '실';
    get('Grid').replaceChildren(...slots.map(slot => {
      const button = node('button', undefined, 'kkh-tile kkh-' + slot.color);
      button.dataset.key = key(slot);
      button.append(node('strong',title(slot)),node('small',slot.people.map(r => r.resident || '미입력').join(' · ') || '—'),tag(slot.label,slot.color));
      button.onclick = () => {
        selectRoom(slot);
        if (window.innerWidth < 951) get('Panel').scrollIntoView({ block:'nearest' });
      };
      return button;
    }));
    renderMapLegend();
    renderFloorMap();
    selectRoom(slots.find(s => key(s) === selected) || slots[0]);
    renderGrowth();
    renderDonut(living);
    renderTable();
    paintAvailability();
  }

  function filter(status) {
    get('Status').value = status;
    get('Search').value = '';
    renderTable();
    get('Search').focus();
    get('List').scrollIntoView({ block:'start' });
  }

  function updateCreationFields() {
    const short = fields.namedItem('source').value === '단기신청서';
    for (const name of ['contractStart','contractEnd']) {
      const el = fields.namedItem(name);
      el.disabled = el.parentElement.hidden = short;
    }
    const type = fields.namedItem('type');
    type.value = short ? '단기' : '장기';
    type.disabled = type.parentElement.hidden = true;
    fields.namedItem('room').required = active({status:fields.namedItem('status').value});
    get('Description').textContent = fields.namedItem('source').value + '에 새 행을 추가합니다. 이름, 지점, 상태를 입력하세요. 입주 중이면 호실도 필요합니다.';
    form.querySelector('[type=submit]').textContent = fields.namedItem('source').value + '에 추가';
  }

  function openEditor(r) {
    if (busy) return;
    const creating = !r;
    if (creating && data.readOnly) return;
    if (creating) r = {
      requestId: crypto.randomUUID(), source:'장기신청서', branch:branch === 'ALL' ? '' : branch,
      room:'', status:'대기자', type:'장기', start:'', end:'', contractStart:'', contractEnd:'', locked:[],
    };
    editing = r;
    for (const key of ['source','resident','role']) {
      const input = fields.namedItem(key);
      input.disabled = input.parentElement.hidden = !creating;
      input.value = key === 'source' ? r.source : '';
    }
    for (const name of ['branch','status']) fields.namedItem(name).required = creating;
    fields.namedItem('room').required = false;
    get('EditHelp').hidden = creating || !!data.readOnly;
    form.querySelector('[type=submit]').textContent = 'Google 시트에 저장';
    get('DialogTitle').textContent = (r.resident || (r.status === '입주예정자' ? '입주 예정' : '이름 미입력')) + ' · ' + r.source;
    get('Description').textContent = data.readOnly ? messages[data.readOnly] : '지점과 호실을 지정하고 상태를 입주자로 바꾸면 입주 처리됩니다.';
    const options = {branch:data.branches, status:data.statuses, type:['장기','단기','X']};
    for (const name of editKeys) {
      const el = fields.namedItem(name);
      const value = r[name] || '';
      if (options[name]) el.replaceChildren(...[...new Set(['', ...options[name], value])].map(v => new Option(v || '선택',v)));
      el.value = value;
      el.parentElement.hidden = !(name in r);
      el.disabled = !!data.readOnly || !(name in r) || r.locked.includes(name) || (name === 'type' && r.source === '단기신청서');
      if (name === 'room') el.disabled ||= !!value && !el.validity.valid;
    }
    if (creating) {
      get('DialogTitle').textContent = '입주 / 신청 추가';
      updateCreationFields();
    }
    get('Error').hidden = true;
    form.querySelector('[type=submit]').hidden = !!data.readOnly;
    form.querySelector('[data-dismiss]').textContent = data.readOnly ? '닫기' : '취소';
    dialog.showModal();
  }

  const messages = {
    sign_in_required:'로그인 후 다시 열어 주세요.', forbidden:'승인된 관리자와 팀원만 사용할 수 있습니다.',
    snapshot:'읽기 전용 조회본입니다.',
    snapshot_invalid:'조회본을 읽지 못했습니다. 관리자에게 조회본 교체를 요청하세요.',
    google_missing:'서버에 Google 계정 연결이 필요합니다. 관리자에게 알려 주세요.',
    google_auth:'서버의 Google 계정 인증을 갱신해 주세요.',
    setup:'연결 계정에서 원본을 찾지 못했습니다. 관리자에게 시트 연결을 요청하세요.',
    wrong_file:'지정된 콤콤하우스 입주신청서 링크를 확인해 주세요.',
    no_access:'서버의 Google 계정에 원본 시트 접근 권한이 필요합니다.',
    read_only:'읽기 전용입니다. 서버의 Google 계정에 원본 편집 권한이 필요합니다.',
    write_forbidden:'편집 권한 또는 보호된 범위를 확인해 주세요. 저장하지 못했습니다.',
    paused:'현재 관리자가 시트 수정을 일시 중지했습니다.',
    schema_changed:'원본 탭이나 열 구성이 변경되었습니다. 관리자 확인이 필요합니다.',
    inventory_changed:'배치도와 운영 호실 수가 일치하지 않습니다. 원본을 확인해 주세요.',
    duplicate_identifier:'같은 접수 시각이 두 건 이상입니다. 원본을 확인해 주세요.',
    conflict:'다른 사용자가 먼저 수정했거나 기록이 이동했습니다. 창을 닫고 새로고침한 뒤 다시 확인하세요.',
    field_locked:'수식 또는 보호된 항목은 웹앱에서 변경할 수 없습니다.',
    required:'이름, 지점, 상태를 모두 입력해 주세요.',
    request_collision:'요청 번호가 겹쳤습니다. 창을 닫고 다시 열어 주세요.',
    invalid:'원본에서 허용하는 값인지 확인해 주세요.', dates:'퇴주일이 입주일보다 빠릅니다.',
    occupied:'이미 사용 중인 호실입니다. 기존 입주자의 상태를 확인해 주세요.',
    unknown_room:'배치도에 있는 지점과 호실을 지정해 주세요.',
    write_rejected:'원본에서 변경을 거절했습니다. 입력값과 시트 규칙을 확인해 주세요.',
    unconfirmed:'저장 결과를 확인하지 못했습니다. 새로고침 후 시트에서 확인해 주세요.',
    source_failed:'시트를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.',
  };
  function notice(text, error = false) {
    get('Notice').textContent = text;
    get('Notice').dataset.error = error;
  }
  function clear(showFallback = false) {
    if (dialog.open) dialog.close();
    data = editing = undefined;
    slots = [];
    get('Content').hidden = true;
    const fb = get('BlueprintFallback');
    if (fb) {
      fb.hidden = !showFallback;
      if (showFallback) renderFallbackBlueprint();
    }
    for (const id of ['Rows','Grid','Detail','Legend','Branches','FloorMap','MapLegend']) get(id)?.replaceChildren();
    get('Search').value = '';
    get('Find').disabled = get('Add').disabled = get('Export').disabled = true;
  }

  function sheetTable(label, columns, rows, rowHeaders = false) {
    const scroll = node('div', undefined, 'kkh-scroll');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', label + ' 표');
    const table = node('table');
    const headings = table.createTHead().insertRow();
    for (const column of columns) {
      const heading = node('th', column);
      heading.scope = 'col';
      headings.append(heading);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      row.forEach((value, index) => {
        const cell = node(rowHeaders && index === 0 ? 'th' : 'td', value === '' || value == null ? '—' : value);
        if (cell.tagName === 'TH') cell.scope = 'row';
        tr.append(cell);
      });
    }
    scroll.append(table);
    return scroll;
  }

  function renderDashboard({ capacity, summary, sites, waitlist, capturedAt }) {
    get('DashboardWaitlistHeading').textContent = capturedAt ? '입주 예정 현황' : '대기·예정·취소 명단';
    get('SummaryHeading').textContent = capturedAt ? '입주 현황 집계 · 장기신청서' : '입주 현황 집계';
    get('DashboardNote').hidden = !capturedAt;
    get('DashboardCapacity').textContent = capacity || '—';
    get('DashboardSummary').replaceChildren(sheetTable('입주 현황 집계', summary.columns, summary.rows, true));
    const sitesList = get('DashboardRooms');
    const expanded = new Set([...sitesList.querySelectorAll('details[open]')].map(site => site.dataset.site));
    const columns = ['호실', '입주일', '퇴주일', '입주자', '비고', '입주 예정'];
    sitesList.replaceChildren(...sites.map(({ name, rooms }) => {
      const details = node('details');
      details.dataset.site = name;
      details.open = expanded.has(name) || (!sitesList.childElementCount && name === sites[0].name);
      details.append(node('summary', name), sheetTable(name + ' 호실 현황', columns, rooms, true));
      return details;
    }));
    const list = get('DashboardWaitlist');
    list.replaceChildren(waitlist.rows.length ? sheetTable('대기·예정·취소 명단', waitlist.columns, waitlist.rows) : node('p', '표시할 명단이 없습니다.'));
    get('DashboardData').hidden = false;
    return 'Google 시트 · ' + new Date().toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul' }) + ' 기준';
  }

  function sheetLoader(path, status, visible, reset, render) {
    let pending;
    function clearSheet() {
      pending?.abort();
      pending = undefined;
      reset();
      status.textContent = '';
    }
    async function loadSheet() {
      if (view.hidden || !visible() || pending) return;
      const request = new AbortController();
      pending = request;
      status.textContent = 'Google 시트를 읽고 있습니다…';
      try {
        const reply = await fetch('/api/workspace/kkh/' + path, {
          cache: 'no-store', credentials: 'same-origin', signal: request.signal,
        });
        const result = await reply.json();
        if (request.signal.aborted) return;
        if (!reply.ok) throw new Error(result.error);
        const description = render(result);
        status.textContent = result.capturedAt ? asOf(result) : description;
      } catch (error) {
        if (request.signal.aborted) return;
        clearSheet();
        status.textContent = Object.hasOwn(messages, error.message) ? messages[error.message] : messages.source_failed;
      } finally {
        if (pending === request) pending = undefined;
      }
    }
    return { clear: clearSheet, load: loadSheet };
  }

  const dashboardSheet = sheetLoader('dashboard', get('DashboardStatus'), () => !dashboard.hidden, () => {
    get('DashboardData').hidden = true;
    get('DashboardCapacity').textContent = '';
    for (const id of ['DashboardSummary', 'DashboardRooms', 'DashboardWaitlist']) get(id).replaceChildren();
  }, renderDashboard);

  const occupancySheet = sheetLoader('occupancy', get('OccupancyStatus'), () => !operations.hidden && occupancy.open, () => {
    get('OccupancyTable').hidden = true;
    get('OccupancyRows').replaceChildren();
  }, ({ rows, capturedAt }) => {
    const cols = get('OccupancyTable').querySelectorAll('th');
    cols[3].hidden = cols[5].hidden = !!capturedAt;
    const tableRows = rows.map(row => {
      const tr = node('tr');
      tr.append(...row.map(cell => node('td', cell)));
      return tr;
    });
    get('OccupancyRows').replaceChildren(...tableRows);
    get('OccupancyTable').hidden = !rows.length;
    return rows.length ? rows.length + '건' : '표시할 입주 현황이 없습니다.';
  });

  function refresh() {
    nextCheck = Date.now() + 1800000;
    if (!operations.hidden) sync();
    occupancySheet.load();
    dashboardSheet.load();
  }

  function clearView() {
    clear();
    occupancySheet.clear();
    dashboardSheet.clear();
  }

  function showOperations(show) {
    if (show === !operations.hidden) return;
    dashboard.hidden = show;
    operations.hidden = !show;
    get('OperationActions').hidden = !show;
    get('ShowDashboard').setAttribute('aria-pressed', String(!show));
    get('ShowOperations').setAttribute('aria-pressed', String(show));
    if (show) dashboardSheet.clear();
    else {
      clear();
      occupancySheet.clear();
    }
    refresh();
  }

  async function sync(body) {
    if (busy || view.hidden || operations.hidden) return;
    busy = true;
    const creating = body?.action === 'create';
    const saving = creating || body?.action === 'update';
    get('Refresh').disabled = true;
    form.inert = true;
    get('Error').hidden = true;
    notice(saving ? 'Google 시트에 저장하고 있습니다…' : 'Google 시트를 읽고 있습니다…');
    try {
      const reply = await fetch('/api/workspace/kkh', {
        cache:'no-store', credentials:'same-origin',
        ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),
      });
      const next = await reply.json();
      if (view.hidden || operations.hidden) return;
      if (!reply.ok) {
        if (!saving) get('Setup').hidden = !next.setup;
        if (next.setup) {
          const source = new URLSearchParams(location.hash.split('?')[1]).get('source');
          if (source && /^[a-zA-Z0-9_-]{20,100}$/.test(source)) {
            get('Source').value = 'https://docs.google.com/spreadsheets/d/' + source + '/edit';
            history.replaceState(history.state, '', '#kkh');
          }
        }
        if (reply.status === 401 || next.error === 'forbidden') clear();
        throw new Error(next.error);
      }
      if (!Array.isArray(next.records)) throw new Error('source_failed');
      const created = creating && next.records.find(r => r.id === next.createdId);
      if (creating && !created) throw new Error('unconfirmed');
      if (dialog.open) dialog.close();
      data = next;
      get('Setup').hidden = true;
      if (get('BlueprintFallback')) get('BlueprintFallback').hidden = true;
      get('Source').value = '';
      get('Content').hidden = false;
      get('Find').disabled = get('Export').disabled = false;
      get('Add').hidden = get('Add').disabled = !!data.readOnly;
      get('Find').textContent = data.capturedAt ? '입주자 찾기' : '신청자 찾기';
      get('Status').options[0].textContent = data.capturedAt ? '입주·예정 전체' : '전체 신청 내역';
      get('Modes').querySelector('[data-mode=role]').hidden = !!data.capturedAt;
      if (data.capturedAt) mode = 'type';
      if (creating) {
        selected = key(created);
        branch = created.branch;
        get('Status').value = 'ALL';
        get('Search').value = created.resident;
      }
      for (const status of data.statuses) {
        if (![...get('Status').options].some(o => o.value === status)) get('Status').add(new Option(status,status));
      }
      let roomFromLink;
      if (openedRoomLink !== location.hash) {
        openedRoomLink = location.hash;
        const params = new URLSearchParams(location.hash.split('?')[1]);
        roomFromLink = data.inventory.find(room => room.branch === params.get('branch') && room.room === params.get('room'));
        if (roomFromLink) {
          branch = roomFromLink.branch;
          selected = key(roomFromLink);
          get('Status').value = 'ALL';
          get('Search').value = '';
        }
      }
      render();
      if (roomFromLink) get('Panel').scrollIntoView({ block: 'nearest' });
      if (data.capturedAt) {
        notice(asOf(data) + ' · 날짜가 여러 개면 마지막 줄을 표시합니다.');
        return;
      }
      const time = new Date().toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul'});
      notice((creating ? body.source + '에 추가 완료 · ' : saving ? '시트 저장 확인 완료 · ' : 'Google 시트 · ') + time + ' 기준 · ' +
        (messages[data.readOnly] || '30분마다 새로고침 · 추가 및 수정 사항은 원본에 저장됩니다.'),!!data.readOnly);
    } catch (error) {
      if (view.hidden || operations.hidden) return;
      const failure = messages[error.message] ? error.message : saving ? 'unconfirmed' : 'source_failed';
      const text = creating && failure === 'unconfirmed'
        ? '저장 결과를 확인하지 못했습니다. 이 창에서 그대로 다시 시도하면 기존 요청을 확인합니다.'
        : messages[failure];
      if (!saving) clear(!['sign_in_required', 'forbidden'].includes(error.message));
      notice(text,true);
      if (dialog.open) {
        get('Error').textContent = text;
        get('Error').hidden = false;
      }
    } finally {
      busy = false;
      form.inert = false;
      get('Refresh').disabled = false;
    }
  }

  for (const name of ['source','status']) fields.namedItem(name).onchange = () => {
    if (editing?.requestId) updateCreationFields();
  };
  form.onsubmit = e => {
    e.preventDefault();
    if (busy || !editing || data.readOnly) return;
    const changes = {};
    if (editing.requestId) {
      for (const name of ['resident','role',...editKeys]) {
        const el = fields.namedItem(name);
        if (!el.disabled && el.value.trim()) changes[name] = el.value.trim();
      }
      return sync({action:'create', requestId:editing.requestId, source:fields.namedItem('source').value, changes});
    }
    for (const name of editKeys) {
      const el = fields.namedItem(name);
      if (!el.disabled && el.value !== editing[name]) changes[name] = el.value;
    }
    if (!Object.keys(changes).length) { dialog.close(); return; }
    sync({action:'update', id:editing.id, version:editing.version, changes});
  };
  dialog.oncancel = e => { if (busy) e.preventDefault(); };
  dialog.onclose = () => {
    editing = undefined;
    form.reset();
    get('DialogTitle').textContent = '입주 정보 수정';
    get('Description').textContent = '';
  };
  for (const el of dialog.querySelectorAll('[data-dismiss]')) el.onclick = () => { if (!busy) dialog.close(); };
  get('Setup').onsubmit = e => { e.preventDefault(); sync({action:'connect',source:get('Source').value}); };
  get('Refresh').onclick = refresh;
  get('ShowOperations').onclick = () => showOperations(true);
  get('ShowDashboard').onclick = () => showOperations(false);
  occupancy.ontoggle = () => { if (occupancy.open) occupancySheet.load(); else occupancySheet.clear(); };
  get('Add').onclick = () => openEditor();
  get('Find').onclick = () => { branch = 'ALL'; render(); filter('ALL'); };
  get('Availability').onsubmit = event => {
    event.preventDefault();
    const { start, end } = Object.fromEntries(new FormData(event.currentTarget));
    if (!start || !end || start >= end) {
      availability = undefined;
      get('AvailabilityResult').textContent = '퇴주 예정일을 입주 예정일보다 뒤로 선택해 주세요.';
      return;
    }
    availability = { start, end };
    paintAvailability();
  };
  get('Availability').onreset = () => { availability = undefined; paintAvailability(); };
  get('Status').onchange = get('Search').oninput = () => { if (data) renderTable(); };
  for (const el of view.querySelectorAll('[data-filter]')) el.onclick = () => filter(el.dataset.filter);
  for (const el of get('Modes').children) el.onclick = () => { mode = el.dataset.mode; renderDonut(data.records.filter(r => active(r) && relevant(r))); };
  for (const el of get('ViewMode')?.children || []) {
    el.onclick = () => { roomView = el.dataset.roomView; renderFloorMap(); };
  }
  for (const el of get('MapZoom')?.children || []) {
    el.onclick = () => { mapZoom = el.dataset.mapZoom; renderFloorMap(); };
  }
  for (const el of get('FallbackZoom')?.children || []) {
    el.onclick = () => { mapZoom = el.dataset.mapZoom; renderFallbackBlueprint(); };
  }
  get('Export').onclick = () => {
    const lines = ['지점,운영 호실,사용 중,공실,중복 확인'];
    for (const site of new Set(slots.map(s => s.branch))) {
      const list = slots.filter(s => s.branch === site);
      const used = list.filter(s => s.people.length).length;
      lines.push([site.replace(/[^가-힣A-Za-z0-9 ]/g,''),list.length,used,list.filter(s => s.mapState === 'vacant').length,list.filter(s => s.people.length > 1).length].join(','));
    }
    const link = node('a');
    link.href = URL.createObjectURL(new Blob(['\uFEFF' + lines.join('\r\n')],{type:'text/csv;charset=utf-8'}));
    link.download = '콤콤하우스-호실통계.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),1000);
  };
  function onPage() {
    if (view.hidden) {
      openedRoomLink = '';
      clearView();
      return;
    }
    const params = new URLSearchParams(location.hash.split('?')[1]);
    if (operations.hidden && (params.has('source') || params.has('room'))) showOperations(true);
    else refresh();
  }
  document.addEventListener('komked:page', onPage);
  window.addEventListener('pagehide', clearView);
  window.addEventListener('pageshow', e => { if (e.persisted) refresh(); });
  let nextCheck = Date.now() + 1800000;
  function checkRefresh() {
    if (view.hidden || document.hidden || dialog.open || busy || Date.now() < nextCheck) return;
    nextCheck = Date.now() + 1800000;
    refresh();
  }
  document.addEventListener('visibilitychange', checkRefresh);
  dialog.addEventListener('close', checkRefresh);
  setInterval(checkRefresh, 15000);
  if (!view.hidden) onPage();
})();
