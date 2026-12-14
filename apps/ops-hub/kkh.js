(() => {
  const view = document.querySelector('[data-view="kkh"]');
  const get = id => document.getElementById('kkh' + id);
  const form = get('Form');
  const fields = form.elements;
  const dialog = get('Dialog');
  const labels = { occupied: '거주중', renewal: '재계약 확인', vacant: '공실/단기대기', applied: '신청 대기' };
  const roles = ['대학생', '취준생', '직장인', '대학원생/군인'];
  const regions = ['동남아권', '중앙아시아권', '동북아권', '아프리카·중동권', '유럽·미주권', '국내(다문화·탈북)'];
  const branches = { ALL: '전체 지점', 춘의: '춘의점', 회기: '회기점', 평촌: '평촌점·단기', 기타: '기타 거점' };
  const stayType = branch => branch === '평촌' ? '단기거주(군인·귀국)' : '장기거주';
  const occupied = room => room.status === 'occupied' || room.status === 'renewal';
  const dateText = date => date?.replaceAll('-', '.') || '—';
  const rooms = [];
  const applications = [];
  let applicants = Number(get('Applicants').dataset.base);
  let residents = Number(get('Residents').dataset.base);
  let branch = 'ALL';
  let selected;
  let converting;
  let mode = 'role';

  // The supplied example assigns six manual flags, independent of today's date.
  for (const [site, prefix, start, count] of [
    ['춘의', '13', 1, 22], ['회기', '2', 1, 8], ['회기', '3', 1, 8], ['평촌', '4', 5, 4], ['기타', '1', 1, 4],
  ]) {
    for (let n = start; n < start + count; n++) {
      const id = rooms.length + 1;
      const renewal = [3, 8, 15, 24, 31, 40].includes(id);
      rooms.push({
        branch: site, room: prefix + String(n).padStart(2, '0') + '호',
        resident: '입주자 #' + String(id).padStart(2, '0'),
        role: site === '평촌' ? roles[3] : roles[id % roles.length],
        region: regions[id % regions.length], start: id % 2 ? '2025-09-01' : '2026-02-15',
        end: renewal ? '2027-02-12' : site === '평촌' ? '2026-12-28' : '2027-08-31',
        status: renewal ? 'renewal' : 'occupied', community: 'PRAIN WORSHIP 참여',
      });
    }
  }

  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  const forBranch = record => branch === 'ALL' || record.branch === branch;
  const siteCount = site => rooms.filter(room => site === 'ALL' || room.branch === site).length;
  const statusTag = record => node('span', labels[record.status], 'kkh-tag kkh-' + record.status);
  const displayNumber = record => record.branch + ' ' + record.room;

  function renderStats(list, living) {
    for (const tab of get('Branches').children) {
      const site = tab.dataset.branch;
      tab.textContent = branches[site] + ' (' + siteCount(site) + '실)';
      tab.setAttribute('aria-pressed', site === branch);
    }
    get('Rooms').textContent = list.length + '개 호실';
    get('RoomSummary').textContent = branch === 'ALL'
      ? Object.keys(branches).slice(1).map(site => site + ' ' + siteCount(site)).join(' · ')
      : branches[branch] + ' · 공실 ' + (list.length - living.length) + '실';
    get('Applicants').textContent = applicants + '명';
    get('Residents').textContent = residents + '명';
    get('Conversion').textContent = '전환율 ' + (100 * residents / applicants).toFixed(1) + '%';
    const rate = list.length ? Math.round(100 * living.length / list.length) : 0;
    get('Current').textContent = living.length + '명 (' + rate + '%)';
    get('Renewal').textContent = '재계약 확인 ' + list.filter(r => r.status === 'renewal').length + '건';
  }

  function renderGrowth() {
    const chart = get('Growth');
    const series = JSON.parse(chart.dataset.series);
    const max = Math.max(...series.flatMap(([, count, total]) => [count, total]));
    for (const [year, count, total] of series) {
      const group = node('div');
      for (const [value, unit, color] of [[count, '실', 'blue'], [total, '명', 'teal']]) {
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
    const categories = mode === 'role' ? roles : ['장기거주', '단기거주'];
    const colors = ['#2563eb', '#0d9488', '#e99a13', '#7870e6'];
    let start = 0;
    const slices = [];
    const legend = get('Legend');
    legend.replaceChildren();
    categories.forEach((name, i) => {
      const count = living.filter(r => mode === 'role' ? r.role === name : stayType(r.branch).startsWith(name)).length;
      if (!count) return;
      const pct = count / living.length * 100;
      slices.push(colors[i] + ' ' + start + '% ' + (start + pct) + '%');
      start += pct;
      const dot = node('i');
      dot.style.background = colors[i];
      const row = node('div');
      row.append(dot, node('span', name), node('strong', count + '명 (' + Math.round(pct) + '%)'));
      legend.append(row);
    });
    if (!living.length) legend.textContent = '현재 거주자가 없습니다.';
    get('Ring').style.background = slices.length ? 'conic-gradient(' + slices.join(',') + ')' : 'var(--line)';
    get('Total').textContent = living.length + '명';
  }

  function selectRoom(record, source) {
    selected = record;
    for (const button of get('Grid').children) {
      button.setAttribute('aria-pressed', button.dataset.room === displayNumber(record));
    }
    const detail = get('Detail');
    const title = node('div', undefined, 'kkh-row');
    title.append(node('strong', displayNumber(record)), statusTag(record));
    const values = node('dl');
    const vacant = record.status === 'vacant';
    const items = [['입주자 표기', record.resident], ['거주 유형', stayType(record.branch)],
      ['신분 구분', record.role], ['선교지 권역', record.region],
      ['계약 기간', vacant ? null : dateText(record.start) + ' ~ ' + dateText(record.end)],
      ['공동체 연계', record.community]];
    for (const [label, value] of items) values.append(node('dt', label), node('dd', value || '—'));
    detail.replaceChildren(title, values);
    for (const button of get('StatusActions').children) {
      button.disabled = button.dataset.status === record.status || (vacant && button.dataset.status === 'renewal');
      if (button.dataset.status === 'occupied') button.textContent = vacant ? '입주 등록' : '거주중';
    }
    if (source === 'list' || (source === 'tile' && matchMedia('(max-width: 950px)').matches)) {
      get('Panel').focus({ preventScroll: true });
      get('Panel').scrollIntoView({ block: 'nearest' });
    }
  }

  function renderGrid(list) {
    const grid = get('Grid');
    get('RoomCount').textContent = '총 ' + list.length + '개 호실';
    grid.replaceChildren(...list.map(record => {
      const tile = node('button', undefined, 'kkh-tile kkh-' + record.status);
      tile.dataset.room = displayNumber(record);
      tile.append(node('strong', displayNumber(record)), node('small', record.resident || '입주 대기'), statusTag(record));
      tile.addEventListener('click', () => selectRoom(record, 'tile'));
      return tile;
    }));
    selectRoom(list.includes(selected) ? selected : list[0]);
  }

  function matchingRecords() {
    const query = get('Search').value.trim().normalize().toLowerCase();
    const status = get('Status').value;
    return [...applications, ...rooms].filter(r => forBranch(r) && (status === 'ALL' || status === r.status)
      && [branches[r.branch], displayNumber(r), r.resident, r.role, stayType(r.branch), r.region]
        .join(' ').normalize().toLowerCase().includes(query));
  }

  function renderTable() {
    const matches = matchingRecords();
    get('Result').textContent = branches[branch] + ' · ' + matches.length + '건';
    get('Export').disabled = !matches.length;
    const tbody = get('Rows');
    tbody.replaceChildren();
    if (!matches.length) {
      const cell = node('td', '조건에 맞는 호실이나 신청이 없습니다.');
      cell.colSpan = 8;
      tbody.insertRow().append(cell);
    }
    for (const r of matches) {
      const row = tbody.insertRow();
      const applied = r.status === 'applied';
      const button = node('button', r.room);
      button.setAttribute('aria-label', displayNumber(r) + (applied ? ' 신청 검토' : ' 상세 보기'));
      row.insertCell().textContent = branches[r.branch];
      row.insertCell().append(button);
      for (const value of [r.resident, [r.role, stayType(r.branch)].filter(Boolean).join(' · '), r.region,
        dateText(r.start), dateText(r.end)]) row.insertCell().textContent = value || '—';
      row.insertCell().append(statusTag(r));
      if (!applied && get('Panel').closest('[data-module]').hidden) {
        button.disabled = true;
      } else {
        row.addEventListener('click', () => applied ? openForm(r) : selectRoom(r, 'list'));
      }
    }
  }

  function render() {
    const list = rooms.filter(forBranch);
    const living = list.filter(occupied);
    renderStats(list, living);
    renderDonut(living);
    renderGrid(list);
    renderTable();
  }

  function openForm(record) {
    form.reset();
    converting = record?.status === 'applied' ? record : null;
    get('DialogTitle').textContent = converting ? '신청 검토 및 입주 확정' : '입주 / 신청 추가';
    fields.kind.disabled = Boolean(record);
    fields.branch.value = record?.branch ?? (branch === 'ALL' ? '춘의' : branch);
    fields.start.value = window.komkedClock.today();
    for (const key of ['room', 'resident', 'role', 'region', 'start', 'end']) {
      if (record?.[key]) fields[key].value = record[key];
    }
    get('Error').hidden = true;
    dialog.showModal();
  }

  function showError(message, input) {
    get('Error').textContent = message;
    get('Error').hidden = false;
    input.focus();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const entry = Object.fromEntries(new FormData(form));
    entry.status = fields.kind.value;
    delete entry.kind;
    entry.room = entry.room.replace(/\s*호?$/, '').replace(/^0+(?=\d)/, '') + '호';
    entry.resident = entry.resident.trim();
    entry.region = entry.region.trim();
    if (!entry.resident) return showError('입주자 표기를 입력해 주세요.', fields.resident);
    if (!entry.region) return showError('선교지 권역을 입력해 주세요.', fields.region);
    if (entry.end < entry.start) return showError('퇴주 예정일이 입주일보다 빠릅니다.', fields.end);
    const sameRoom = r => r.branch === entry.branch && r.room === entry.room;
    const existing = rooms.find(sameRoom);
    if (applications.some(r => r !== converting && sameRoom(r) && r.resident === entry.resident)) {
      return showError('같은 신청이 있습니다. 신청 대기 목록에서 호실을 눌러 확인해 주세요.', fields.resident);
    }
    if (entry.status === 'applied') {
      applications.unshift(entry);
    } else {
      if (existing && occupied(existing)) return showError('이미 입주 중인 호실입니다. 다른 호실을 선택해 주세요.', fields.room);
      if (existing) Object.assign(existing, entry);
      else rooms.unshift(entry);
      selected = existing ?? entry;
      if (converting) applications.splice(applications.indexOf(converting), 1);
      residents++;
    }
    if (!converting) applicants++;
    branch = entry.branch;
    get('Search').value = '';
    get('Status').value = entry.status === 'applied' ? 'applied' : 'ALL';
    dialog.close();
    render();
    if (entry.status === 'applied') get('List').scrollIntoView({ block: 'start' });
    else get('Panel').scrollIntoView({ block: 'nearest' });
    notify(entry.status === 'applied' ? '예시 신청을 추가했습니다.' : '예시 입주 현황을 반영했습니다.');
  });

  function exportCSV() {
    const rows = matchingRecords().map(r => [r.branch, r.room, r.resident, r.role, stayType(r.branch),
      r.region, dateText(r.start), dateText(r.end), labels[r.status]]);
    const header = ['지점', '호실', '입주자', '신분', '거주유형', '선교지권역', '입주일', '퇴주예정일', '상태'];
    const quote = value => {
      const raw = String(value ?? '');
      const safe = /^\s*[=+@-]/.test(raw) ? "'" + raw : raw;
      return '"' + safe.replaceAll('"', '""') + '"';
    };
    const csv = [header, ...rows].map(row => row.map(quote).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const link = node('a');
    link.href = url;
    link.download = 'KKH_콤콤하우스_입주현황_예시_' + branch + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  for (const [site, label] of Object.entries(branches)) {
    if (site !== 'ALL') fields.branch.add(new Option(label, site));
    const tab = node('button');
    tab.dataset.branch = site;
    tab.addEventListener('click', () => {
      branch = site;
      render();
      get('Grid').scrollTop = 0;
    });
    get('Branches').append(tab);
  }
  for (const role of roles) fields.role.add(new Option(role));
  for (const button of get('Modes').children) {
    button.addEventListener('click', () => {
      mode = button.dataset.mode;
      renderDonut(rooms.filter(forBranch).filter(occupied));
    });
  }
  for (const button of get('StatusActions').children) {
    button.addEventListener('click', () => {
      if (selected.status === 'vacant') return openForm(selected);
      if (button.dataset.status === 'vacant') {
        if (!confirm(displayNumber(selected) + '을 공실로 전환하고 이 화면에서 입주 정보를 지울까요?')) return;
        const { branch, room } = selected;
        const vacant = { branch, room, status: 'vacant' };
        rooms[rooms.indexOf(selected)] = vacant;
        selected = vacant;
      } else selected.status = button.dataset.status;
      render();
    });
  }
  for (const button of view.querySelectorAll('[data-filter]')) {
    button.addEventListener('click', () => {
      get('Search').value = '';
      get('Status').value = button.dataset.filter;
      renderTable();
      get('List').focus();
    });
  }
  get('Search').addEventListener('input', renderTable);
  get('Status').addEventListener('change', renderTable);
  get('Add').addEventListener('click', () => openForm());
  get('Export').addEventListener('click', exportCSV);
  for (const button of dialog.querySelectorAll('[data-dismiss]')) button.addEventListener('click', () => dialog.close());
  document.addEventListener('komked:page', event => {
    if (event.detail !== 'kkh' && dialog.open) dialog.close();
    if (event.detail === 'kkh' && !selected) render();
  });
  renderGrowth();
  if (!view.hidden) render();
})();
