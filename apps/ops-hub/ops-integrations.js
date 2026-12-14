(() => {
  const $ = id => document.getElementById(id);
  const all = sel => [...document.querySelectorAll(sel)];
  const nav = page => window.komkedNav?.navigate(page);
  const toast = msg => window.komkedNotify?.(msg);
  const { inquiryMatches, taskSummary, taskMine } = window.komkedOpsRules;

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function btn(text, cls = 'secondary') {
    const b = el('button', text, cls);
    b.type = 'button';
    return b;
  }
  async function api(path, payload, signal) {
    const isRead = payload === undefined;
    const res = await fetch(path, {
      method: isRead ? 'GET' : 'POST',
      headers: isRead ? {} : { 'Content-Type': 'application/json' },
      body: isRead ? undefined : JSON.stringify(payload),
      cache: 'no-store',
      signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || data.error || 'request_failed');
      err.code = data.error;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function seoulToday() {
    return window.komkedClock?.today?.() || new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
  }
  function formatKstDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '—';
    return new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(d);
  }
  function elapsedText(iso) {
    if (!iso) return { text: '—', level: 'normal' };
    const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
    if (mins < 60) return { text: mins + '분 경과', level: 'normal' };
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return { text: hrs + '시간 경과', level: hrs >= 8 ? 'warn' : 'normal' };
    const days = Math.floor(hrs / 24);
    return { text: days + '일 ' + (hrs % 24) + '시간 미답변', level: 'danger' };
  }

  // =========================================================================
  // 1. EXISTING GOOGLE SHEETS READ-ONLY VIEWER (DONORS / DONATIONS / FINANCE / WORK)
  // =========================================================================
  function createSheetViewer(mountId, initialSource) {
    const mount = $(mountId);
    if (!mount) return null;
    const state = { source: initialSource, tab: '', q: '', sortCol: -1, sortDir: 'asc', page: 1, pageSize: 25, loading: false, data: null };
    let searchTimer, activeRequest;

    async function load(refresh = false) {
      clearTimeout(searchTimer);
      activeRequest?.abort();
      const request = new AbortController();
      activeRequest = request;
      state.loading = true;
      render();
      const params = new URLSearchParams({
        source: state.source,
        page: String(state.page),
        pageSize: String(state.pageSize),
      });
      if (state.tab) params.set('tab', state.tab);
      if (state.q.trim()) params.set('q', state.q.trim());
      if (state.sortCol >= 0) {
        params.set('sortCol', String(state.sortCol));
        params.set('sortDir', state.sortDir);
      }
      if (refresh) params.set('refresh', '1');
      try {
        const res = await fetch('/api/workspace/sheets?' + params, { cache: 'no-store', signal: request.signal });
        const payload = await res.json();
        if (request.signal.aborted) return;
        const valid = ['unconfigured', 'forbidden', 'error'].includes(payload?.status) ||
          res.ok && ['ok', 'empty'].includes(payload?.status) && Array.isArray(payload.rows) && Number.isInteger(payload.total);
        state.data = valid ? payload : {
          status: res.status === 401 || res.status === 403 ? 'forbidden' : 'error',
        };
      } catch {
        if (!request.signal.aborted) state.data = { status: 'error', error: 'Google Sheets에 연결하지 못했거나 응답을 읽을 수 없습니다.' };
      } finally {
        if (activeRequest === request) {
          activeRequest = null;
          state.loading = false;
          render();
        }
      }
    }

    function render() {
      const focusedSearch = document.activeElement;
      const keepFocus = focusedSearch?.matches('input[type=search]') && mount.contains(focusedSearch);
      mount.replaceChildren();
      const d = state.data;

      if (state.loading && !d) {
        const box = el('div', undefined, 'ops-sheet-status-box');
        box.append(el('strong', 'Google Sheets 데이터를 불러오는 중…'), el('p', '기존 스프레드시트 구조를 유지한 채 안전하게 조회하고 있습니다.'));
        mount.append(box);
        return;
      }

      if (!d || d.status === 'unconfigured') {
        const box = el('div', undefined, 'ops-sheet-status-box');
        box.append(
          el('strong', (d?.label || '기존 Google Sheets') + ' — 미연동 상태'),
          el('p', '임의의 더미 데이터를 표시하지 않습니다. 아래 환경 변수를 Vercel에 설정하면 기존 시트의 데이터를 수정 없이 바로 조회·검색할 수 있습니다.'),
        );
        const pills = el('div', undefined, 'ops-sheet-env-pills');
        for (const envName of d?.requiredEnv || []) pills.append(el('code', envName));
        const retry = btn('연동 상태 다시 확인', 'secondary os-small-btn');
        retry.onclick = () => void load(true);
        box.append(pills, retry);
        mount.append(box);
        return;
      }

      if (d.status === 'forbidden') {
        const box = el('div', undefined, 'ops-sheet-status-box is-error');
        box.append(el('strong', '접근 권한이 제한된 원본 데이터'), el('p', d.error || '권한이 있는 담당자만 조회할 수 있습니다.'));
        mount.append(box);
        return;
      }

      if (d.status === 'error') {
        const box = el('div', undefined, 'ops-sheet-status-box is-error');
        box.append(
          el('strong', 'Google Sheets 연동 오류'),
          el('p', d.error || '데이터를 불러오지 못했습니다.'),
        );
        if (d.lastGoodSync) box.append(el('p', '마지막 정상 동기화: ' + formatKstDateTime(d.lastGoodSync)));
        const retry = btn('다시 시도', 'secondary os-small-btn');
        retry.onclick = () => void load(true);
        box.append(retry);
        mount.append(box);
        return;
      }

      // Toolbar: Tab selector, Search, Refresh, Sync Timestamp, Open Original
      const bar = el('div', undefined, 'ops-sheet-toolbar');
      const controls = el('div', undefined, 'ops-sheet-controls');
      if (Array.isArray(d.tabs) && d.tabs.length > 1) {
        const sel = el('select');
        sel.setAttribute('aria-label', '시트 탭 선택');
        for (const t of d.tabs) sel.append(new Option(t, t, false, t === d.activeTab));
        sel.onchange = () => { state.tab = sel.value; state.page = 1; state.sortCol = -1; void load(false); };
        controls.append(sel);
      }
      const search = el('input');
      search.type = 'search';
      search.value = state.q;
      search.placeholder = '원본 시트 검색…';
      search.setAttribute('aria-label', '원본 시트 검색');
      search.oninput = () => {
        clearTimeout(searchTimer);
        state.q = search.value;
        state.page = 1;
        searchTimer = setTimeout(() => void load(false), 250);
      };
      const refreshBtn = btn(state.loading ? '동기화 중…' : '새로고침', 'secondary os-small-btn');
      refreshBtn.disabled = state.loading;
      refreshBtn.onclick = () => void load(true);
      controls.append(search, refreshBtn);

      const meta = el('div', undefined, 'ops-sheet-controls');
      meta.append(el('span', `${d.workbookTitle || d.label} · ${d.total}건 · 마지막 동기화 ${formatKstDateTime(d.syncedAt)}`, 'workspace-meta'));
      if (d.spreadsheetUrl) {
        const link = el('a', '원본 시트 열기 ↗', 'text-link');
        link.href = d.spreadsheetUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        meta.append(link);
      }
      bar.append(controls, meta);
      mount.append(bar);
      if (keepFocus) {
        search.focus({ preventScroll: true });
        search.setSelectionRange(focusedSearch.selectionStart, focusedSearch.selectionEnd);
      }

      if (d.status === 'empty' || !d.rows?.length) {
        const box = el('div', undefined, 'ops-sheet-status-box');
        box.append(el('strong', state.q.trim() ? '검색 조건에 맞는 행이 없습니다.' : '등록된 데이터가 없습니다.'));
        mount.append(box);
        return;
      }

      const wrap = el('div', undefined, 'ops-sheet-table-wrap');
      const table = el('table', undefined, 'ops-sheet-table');
      const thead = el('thead');
      const htr = el('tr');
      (d.headers || []).forEach((h, idx) => {
        const th = el('th');
        const arrow = state.sortCol === idx ? (state.sortDir === 'asc' ? ' ▲' : ' ▼') : '';
        th.textContent = h + arrow;
        th.onclick = () => {
          if (state.sortCol === idx) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
          else { state.sortCol = idx; state.sortDir = 'asc'; }
          state.page = 1;
          void load(false);
        };
        htr.append(th);
      });
      thead.append(htr);
      const tbody = el('tbody');
      for (const r of d.rows) {
        const tr = el('tr');
        for (const cell of r.cells) {
          const td = el('td', cell || '—');
          if (cell) td.title = cell;
          tr.append(td);
        }
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.append(table);
      mount.append(wrap);

      const pager = el('div', undefined, 'ops-sheet-pager');
      pager.append(el('span', `총 ${d.total}건 (${d.page} / ${d.totalPages} 페이지)` + (d.truncated ? ' · 최대 2,500행까지 조회' : '')));
      const navBtns = el('div', undefined, 'os-inline-actions');
      const prev = btn('이전', 'secondary os-small-btn');
      prev.disabled = d.page <= 1;
      prev.onclick = () => { state.page = Math.max(1, state.page - 1); void load(false); };
      const next = btn('다음', 'secondary os-small-btn');
      next.disabled = d.page >= d.totalPages;
      next.onclick = () => { state.page = Math.min(d.totalPages, state.page + 1); void load(false); };
      navBtns.append(prev, next);
      pager.append(navBtns);
      mount.append(pager);
    }

    return {
      load,
      setSource(src) {
        if (state.source === src && state.data) return;
        state.source = src;
        state.tab = '';
        state.q = '';
        state.sortCol = -1;
        state.page = 1;
        state.data = null;
        void load(false);
      },
    };
  }

  const financeViewer = createSheetViewer('financeSheetMount', 'finance');
  const donorViewer = createSheetViewer('donorSheetMount', 'donors');
  const workViewer = createSheetViewer('workSheetMount', 'work');

  for (const tabBtn of all('#donorSheetTabs [data-donor-sheet]')) {
    tabBtn.addEventListener('click', () => {
      for (const b of all('#donorSheetTabs [data-donor-sheet]')) b.classList.toggle('is-active', b === tabBtn);
      donorViewer?.setSource(tabBtn.dataset.donorSheet);
    });
  }

  // =========================================================================
  // 2. UNIFIED INQUIRY MANAGEMENT SYSTEM + AI GROUNDED DRAFTING + DAILY BRIEFING
  // =========================================================================
  const CHANNEL_LABELS = {
    komked_gmail: 'KOMKED Gmail',
    house_email: '하우스 이메일',
    kakao_channel: '카카오톡 채널',
    kakao_general: '일반 카카오톡',
    manual: '수동 등록',
    other: '기타',
  };
  const STATUS_LABELS = {
    new: '신규 문의',
    unanswered: '미답변',
    in_progress: '처리 중',
    ai_drafted: 'AI 초안 완료',
    pending_approval: '승인 대기',
    followup_needed: '추가 답변 필요',
    sent: '답변 발송 완료',
    closed: '처리 종료',
  };
  const UNANSWERED_SET = new Set(['new', 'unanswered', 'in_progress', 'ai_drafted', 'pending_approval', 'followup_needed']);

  const inqState = {
    loaded: false,
    inquiries: [],
    categories: [],
    knowledge: [],
    people: [],
    channels: [],
    summary: { todayNew: 0, unanswered: 0, pendingApproval: 0, answered: 0, stale: 0, houseUnanswered: 0 },
    selectedId: null,
    selectedMessages: [],
    kpiFilter: '',
    lastSyncedAt: null,
  };
  const inquiryFilterIds = { q: 'inqSearch', status: 'inqFilterStatus', channel: 'inqFilterChannel', category: 'inqFilterCategory', assignee: 'inqFilterAssignee' };
  const inquiryPage = () => location.hash.slice(1).split('?')[0] === 'inquiries';
  const inquiryParams = () => new URLSearchParams(location.hash.split('?')[1]);
  let detailRequest, listRequest;
  const deliveryBusy = new Set();
  const draftKey = 'komked-inquiry-drafts';
  const sessionKey = document.body.dataset.inquiryDraftKey;
  delete document.body.dataset.inquiryDraftKey;
  const drafts = new Map();
  let draftRevision = 0;
  const decodeBytes = value => Uint8Array.from(atob(value), letter => letter.charCodeAt(0));
  const encodeBytes = value => btoa(Array.from(value, byte => String.fromCharCode(byte)).join(''));
  const draftCryptoKey = /^[a-f0-9]{64}$/.test(sessionKey || '') && globalThis.crypto?.subtle
    ? crypto.subtle.importKey('raw', Uint8Array.from(sessionKey.match(/../g), value => parseInt(value, 16)), 'AES-GCM', false, ['encrypt', 'decrypt']) : null;
  const restoredDrafts = (async () => {
    try {
      const cached = sessionStorage.getItem(draftKey);
      if (!cached) return;
      if (!draftCryptoKey) { sessionStorage.removeItem(draftKey); return; }
      const [nonce, content] = cached.split(':');
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decodeBytes(nonce) }, await draftCryptoKey, decodeBytes(content));
      for (const [id, value] of JSON.parse(new TextDecoder().decode(plain))) if (!drafts.has(id)) drafts.set(id, value);
    } catch { try { sessionStorage.removeItem(draftKey); } catch {} }
  })();
  document.querySelector('form[action="/logout"]')?.addEventListener('submit', () => {
    draftRevision++;
    drafts.clear();
    try { sessionStorage.removeItem(draftKey); } catch {}
  });
  function setDraft(id, content) {
    if (content == null) drafts.delete(id);
    else drafts.set(id, content);
    if (!draftCryptoKey) return;
    const revision = ++draftRevision;
    void (async () => {
      try {
        const nonce = crypto.getRandomValues(new Uint8Array(12));
        const plain = new TextEncoder().encode(JSON.stringify([...drafts]));
        const content = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, await draftCryptoKey, plain);
        if (revision === draftRevision) sessionStorage.setItem(draftKey, encodeBytes(nonce) + ':' + encodeBytes(new Uint8Array(content)));
      } catch { /* The current tab retains the draft if storage is unavailable. */ }
    })();
  }

  function writeInquiryURL(id = inqState.selectedId, push = false) {
    if (!inquiryPage()) return;
    const params = new URLSearchParams();
    if (inqState.kpiFilter) params.set('filter', inqState.kpiFilter);
    for (const [name, element] of Object.entries(inquiryFilterIds)) if ($(element)?.value) params.set(name, $(element).value);
    if (id) params.set('id', id);
    const hash = '#inquiries' + (params.size ? '?' + params : '');
    if (hash !== location.hash) history[push ? 'pushState' : 'replaceState'](history.state, '', hash);
  }

  function readInquiryURL() {
    const params = inquiryParams();
    inqState.kpiFilter = params.get('filter') || '';
    for (const [key, id] of Object.entries(inquiryFilterIds)) $(id).value = params.get(key) || '';
  }

  function personName(id) {
    const p = inqState.people.find(m => m.id === id);
    return p ? (p.display_name || p.username) : '미배정';
  }

  async function loadInquiries(force = false) {
    if (listRequest && !force) return listRequest.promise;
    listRequest?.abort();
    const request = new AbortController();
    listRequest = request;
    request.promise = fetchInquiries(request);
    return request.promise;
  }

  async function fetchInquiries(request) {
    if (!inqState.loaded) $('inqLoadStatus').textContent = '문의 목록을 불러오는 중…';
    try {
      const data = await api('/api/workspace/inquiries', undefined, request.signal);
      if (request.signal.aborted) return;
      inqState.loaded = true;
      inqState.inquiries = Array.isArray(data.inquiries) ? data.inquiries : [];
      inqState.categories = Array.isArray(data.categories) ? data.categories : [];
      inqState.knowledge = Array.isArray(data.knowledge) ? data.knowledge : [];
      inqState.people = Array.isArray(data.people) ? data.people : [];
      inqState.channels = Array.isArray(data.channels) ? data.channels : [];
      const now = Date.now();
      const count = filter => inqState.inquiries.filter(row => inquiryMatches(row, filter, now)).length;
      inqState.summary = { ...data.summary, todayNew: count('today'), unanswered: count('unanswered'),
        pendingApproval: count('pending_approval'), answered: count('answered'), stale: count('stale') };
      const loadStatus = $('inqLoadStatus');
      if (loadStatus) loadStatus.textContent = '';
      populateInquirySelects();
      if (inquiryPage()) readInquiryURL();
      renderInquiryBadge();
      renderInquiryChannels();
      renderInquiryKpis();
      renderHouseInquiryPanel();
      renderDashboardOpsBriefing();
      document.dispatchEvent(new CustomEvent('komked:inquiries-updated'));
      if (inquiryPage()) await reconcileInquirySelection(inquiryParams().get('id'), true);
    } catch (error) {
      if (request.signal.aborted) return;
      $('inqLoadStatus').textContent = error.status === 401 || error.status === 403
        ? '문의함 접근 권한을 확인해 주세요.' : '문의함을 불러오지 못했습니다. 새로고침을 눌러 다시 시도해 주세요.';
      if (error.status === 401 || error.status === 403) {
        inqState.loaded = false;
        inqState.inquiries = [];
        inqState.summary = {};
        drafts.clear();
        setDraft('', null);
        reconcileInquirySelection(null);
        renderInquiryBadge();
        document.dispatchEvent(new CustomEvent('komked:inquiries-updated'));
      }
    } finally {
      if (listRequest === request) listRequest = null;
    }
  }

  function populateInquirySelects() {
    const catSelects = ['inqFilterCategory', 'inqNewCategory', 'inqFaqCategory'];
    for (const sid of catSelects) {
      const sel = $(sid);
      if (!sel) continue;
      const cur = sel.value;
      sel.replaceChildren();
      if (sid === 'inqFilterCategory') sel.append(new Option('전체 유형', ''));
      else if (sid === 'inqFaqCategory') sel.append(new Option('공통 / 유형 선택 안 함', ''));
      for (const c of inqState.categories) sel.append(new Option(c.label, c.id));
      if (cur && [...sel.options].some(o => o.value === cur)) sel.value = cur;
    }
    const personSelects = ['inqFilterAssignee', 'inqNewAssignee', 'inqCatDefaultAssignee'];
    for (const sid of personSelects) {
      const sel = $(sid);
      if (!sel) continue;
      const cur = sel.value;
      sel.replaceChildren();
      sel.append(new Option(sid === 'inqFilterAssignee' ? '전체 담당자' : '미배정 / 자동 추천', ''));
      for (const p of inqState.people) sel.append(new Option(p.display_name || p.username, p.id));
      if (cur && [...sel.options].some(o => o.value === cur)) sel.value = cur;
    }
  }

  function renderInquiryBadge() {
    const badge = $('navInquiryBadge');
    const count = Number(inqState.summary.unanswered || 0);
    if (badge) {
      badge.hidden = count === 0;
      badge.textContent = String(count);
    }
    window.komkedTopNav?.relayout?.();
  }

  function renderInquiryChannels() {
    const bar = $('inqChannelStatusBar');
    if (!bar) return;
    bar.replaceChildren();
    const channels = inqState.channels.length ? inqState.channels : [
      { channel: 'komked_gmail', label: 'KOMKED Gmail', mode: 'unconfigured', note: '연동 확인 중' },
      { channel: 'house_email', label: '하우스 이메일', mode: 'unconfigured', note: '연동 확인 중' },
      { channel: 'kakao_channel', label: '카카오톡 채널', mode: 'manual_assisted', note: '수동 등록 및 승인 답변 복사' },
      { channel: 'kakao_general', label: '일반 카카오톡', mode: 'manual_only', note: '공식 API 미지원 · 수동 등록' },
    ];
    for (const ch of channels) {
      const card = el('div', undefined, 'ops-channel-chip');
      const top = el('div', undefined, 'ops-channel-chip-top');
      const pillCls = ch.mode === 'api_connected' ? 'connected' : ch.mode === 'unconfigured' ? 'unconfigured' : 'manual';
      const pillTxt = ch.mode === 'api_connected' ? 'API 연동됨' : ch.mode === 'unconfigured' ? '미연동' : '수동 지원';
      top.append(el('strong', ch.label), el('span', pillTxt, 'ops-state-pill ' + pillCls));
      card.append(top, el('small', ch.note || ''));
      bar.append(card);
    }
  }

  function renderInquiryKpis() {
    const s = inqState.summary;
    if ($('inqKpiToday')) $('inqKpiToday').textContent = String(s.todayNew || 0);
    if ($('inqKpiUnanswered')) $('inqKpiUnanswered').textContent = String(s.unanswered || 0);
    if ($('inqKpiPending')) $('inqKpiPending').textContent = String(s.pendingApproval || 0);
    if ($('inqKpiAnswered')) $('inqKpiAnswered').textContent = String(s.answered || 0);
    if ($('inqKpiStale')) $('inqKpiStale').textContent = String(s.stale || 0);
    for (const b of all('#inqKpiStrip [data-inq-kpi]')) {
      b.classList.toggle('is-selected', b.dataset.inqKpi === inqState.kpiFilter);
    }
  }

  function filteredInquiries() {
    const q = ($('inqSearch')?.value || '').trim().toLowerCase();
    const st = $('inqFilterStatus')?.value || '';
    const ch = $('inqFilterChannel')?.value || '';
    const cat = $('inqFilterCategory')?.value || '';
    const asg = $('inqFilterAssignee')?.value || '';
    const now = Date.now();
    return inqState.inquiries.filter(item => {
      const isUnanswered = UNANSWERED_SET.has(item.status);
      if (!inquiryMatches(item, inqState.kpiFilter, now)) return false;

      if (st === '__unanswered__' && !isUnanswered) return false;
      else if (st && st !== '__unanswered__' && item.status !== st) return false;
      if (ch && item.channel !== ch) return false;
      if (cat && item.category_id !== cat) return false;
      if (asg && item.assignee_id !== asg) return false;
      if (q) {
        const hay = [item.sender_name, item.sender_contact, item.subject, item.summary, item.body, item.category_label].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderInquiryList(rows = filteredInquiries()) {
    const box = $('inqList');
    if (!box) return;
    if ($('inqListCount')) $('inqListCount').textContent = rows.length + '건';
    if (!rows.length) {
      box.replaceChildren(el('p', '조건에 맞는 문의가 없습니다. Gmail 동기화를 실행하거나 [+ 수동 문의 등록]으로 문의를 추가해 보세요.', 'workspace-empty'));
      return;
    }
    box.replaceChildren(...rows.map(item => {
      const isUnanswered = UNANSWERED_SET.has(item.status);
      const elapsed = isUnanswered ? elapsedText(item.last_inbound_at || item.received_at) : { text: '답변 완료', level: 'normal' };
      const cls = 'ops-inq-row'
        + (item.id === inqState.selectedId ? ' is-active' : '')
        + (isUnanswered ? (elapsed.level === 'danger' ? ' is-stale' : ' is-unanswered') : ' is-done');
      const card = el('button', undefined, cls);
      card.type = 'button';
      if (item.id === inqState.selectedId) card.setAttribute('aria-current', 'true');
      const top = el('div', undefined, 'ops-inq-row-top');
      top.append(
        el('span', item.subject || '(제목 없음)', 'ops-inq-row-title'),
        el('span', STATUS_LABELS[item.status] || item.status, 'pill ' + (item.status === 'followup_needed' ? 'high' : item.status === 'pending_approval' ? 'pending' : isUnanswered ? 'info' : 'normal')),
      );
      const meta = el('div', undefined, 'ops-inq-meta-bar');
      meta.append(
        el('span', item.sender_name || '문의자'),
        el('span', '· ' + (CHANNEL_LABELS[item.channel] || item.channel)),
        el('span', '· ' + (item.category_label || '미분류')),
        el('span', '· 담당: ' + personName(item.assignee_id)),
        el('span', '· 접수 ' + formatKstDateTime(item.received_at)),
        el('span', elapsed.text, 'ops-elapsed ' + (elapsed.level === 'danger' ? 'is-danger' : elapsed.level === 'warn' ? 'is-warn' : '')),
      );
      card.append(top, el('div', item.summary || item.body || '', 'ops-inq-row-summary'), meta);
      card.onclick = () => void selectInquiry(item.id, true);
      return card;
    }));
  }

  function renderInquiryDetailEmpty() {
    const pane = $('inqDetailPane');
    if (pane) pane.replaceChildren(el('p', '목록에서 문의를 선택해 주세요.', 'workspace-empty'));
    pane?.closest('.ops-inq-split')?.classList.remove('show-detail');
  }

  function reconcileInquirySelection(wanted, refetch = false) {
    const rows = filteredInquiries();
    const found = rows.find(row => row.id === wanted)?.id || (rows.length === 1 ? rows[0].id : null);
    if (found && (refetch || found !== inqState.selectedId)) return selectInquiry(found, false);
    if (!found) {
      detailRequest?.abort();
      inqState.selectedId = null;
      inqState.selectedMessages = [];
      renderInquiryDetailEmpty();
    }
    renderInquiryList(rows);
    writeInquiryURL(found);
  }

  async function selectInquiry(id, scrollOnMobile) {
    const localItem = filteredInquiries().find(item => item.id === id);
    if (!localItem || !inquiryPage()) return;
    detailRequest?.abort();
    const request = new AbortController();
    detailRequest = request;
    inqState.selectedId = id;
    inqState.selectedMessages = [];
    writeInquiryURL(id, scrollOnMobile);
    renderInquiryList();
    const pane = $('inqDetailPane');
    if (!pane) return;
    pane.replaceChildren(el('p', '문의 상세를 불러오는 중…', 'workspace-empty'));
    pane.closest('.ops-inq-split')?.classList.add('show-detail');
    try {
      const detail = await api('/api/workspace/inquiries/detail?id=' + encodeURIComponent(id), undefined, request.signal);
      await restoredDrafts;
      if (request.signal.aborted || !inquiryPage() || inqState.selectedId !== id) return;
      if (detail.inquiry?.id !== id) throw new Error('invalid_detail');
      inqState.selectedMessages = Array.isArray(detail.messages) ? detail.messages : [];
      renderInquiryDetail(detail.inquiry, inqState.selectedMessages);
    } catch (error) {
      if (request.signal.aborted) return;
      const message = error.status === 401 || error.status === 403 ? '문의 상세에 접근할 수 없습니다.' : '문의 상세를 불러오지 못했습니다.';
      const retry = btn('다시 시도');
      retry.onclick = () => selectInquiry(id, scrollOnMobile);
      pane.replaceChildren(el('p', message, 'workspace-empty'), retry);
    }
    if (scrollOnMobile && window.innerWidth <= 1120) pane.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderInquiryDetail(item, messages) {
    const pane = $('inqDetailPane');
    if (!pane || item.id !== inqState.selectedId) return;
    pane.replaceChildren();
    const wrap = el('div', undefined, 'ops-inq-detail-stack');
    const back = btn('문의 목록', 'secondary ops-inq-back');
    back.onclick = () => { pane.closest('.ops-inq-split')?.classList.remove('show-detail'); $('inqSearch')?.focus(); };
    wrap.append(back);
    const isUnanswered = UNANSWERED_SET.has(item.status);
    const elapsed = isUnanswered ? elapsedText(item.last_inbound_at || item.received_at) : { text: '답변 완료', level: 'normal' };

    const head = el('div', undefined, 'ops-inq-detail-head');
    const headLeft = el('div');
    headLeft.append(
      el('h2', item.subject || '(제목 없음)'),
      el('div', `${item.sender_name || '문의자'}${item.sender_contact ? ' (' + item.sender_contact + ')' : ''} · ${CHANNEL_LABELS[item.channel] || item.channel} · 접수 ${formatKstDateTime(item.received_at)}` + (item.last_reply_at ? ` · 최근 답변 ${formatKstDateTime(item.last_reply_at)}` : ''), 'workspace-meta'),
    );
    const headRight = el('div', undefined, 'os-inline-actions');
    headRight.append(
      el('span', STATUS_LABELS[item.status] || item.status, 'pill ' + (isUnanswered ? 'pending' : 'info')),
      el('span', elapsed.text, 'ops-elapsed ' + (elapsed.level === 'danger' ? 'is-danger' : '')),
    );
    head.append(headLeft, headRight);
    wrap.append(head);

    // Status / Category / Assignee Quick Controls
    const ctrlGrid = el('div', undefined, 'ops-inq-controls-grid');
    const stLabel = el('label', '처리 상태');
    const stSel = el('select');
    for (const [k, v] of Object.entries(STATUS_LABELS)) {
      if (k !== 'sent' || item.status === 'sent') stSel.append(new Option(v, k, false, k === item.status));
    }
    stSel.onchange = async () => {
      await api('/api/workspace/inquiries', { id: item.id, status: stSel.value });
      toast('문의 상태를 변경했어요.');
      void loadInquiries();
    };
    stLabel.append(stSel);

    const catLabel = el('label', '문의 유형');
    const catSel = el('select');
    catSel.append(new Option('미분류', ''));
    for (const c of inqState.categories) catSel.append(new Option(c.label, c.id, false, c.id === item.category_id));
    catSel.onchange = async () => {
      await api('/api/workspace/inquiries', { id: item.id, categoryId: catSel.value });
      toast('문의 유형을 저장했어요.');
      void loadInquiries();
    };
    catLabel.append(catSel);

    const asgLabel = el('label', '담당자' + (item.recommended_assignee_id && !item.assignee_id ? ' (추천: ' + personName(item.recommended_assignee_id) + ')' : ''));
    const asgSel = el('select');
    asgSel.append(new Option('미배정', ''));
    for (const p of inqState.people) asgSel.append(new Option(p.display_name || p.username, p.id, false, p.id === item.assignee_id));
    asgSel.onchange = async () => {
      await api('/api/workspace/inquiries', { id: item.id, assigneeId: asgSel.value });
      toast('담당자를 배정했어요.');
      void loadInquiries();
    };
    asgLabel.append(asgSel);
    ctrlGrid.append(stLabel, catLabel, asgLabel);
    wrap.append(ctrlGrid);

    // Conversation Thread + Follow-up Recorder
    const thread = el('div', undefined, 'ops-thread-box');
    const listMsgs = messages.length ? messages : [{ direction: 'inbound', sender_name: item.sender_name, body: item.body, occurred_at: item.received_at }];
    for (const m of listMsgs) {
      const direction = m.direction === 'internal_note' ? 'internal-note' : m.direction === 'outbound' ? 'outbound' : 'inbound';
      const bubble = el('div', undefined, 'ops-thread-msg ' + direction);
      const mHead = el('div', undefined, 'ops-thread-msg-head');
      const dirLabel = m.direction === 'outbound'
        ? ({ sent: 'Gmail 발송 완료', manual_sent: '수동 발송 확인', failed: '발송 실패', pending_send: '발송 결과 확인 필요' }[m.delivery_status] || '답변 기록')
        : m.direction === 'internal_note' ? '내부 메모' : '수신 문의';
      mHead.append(el('span', (m.sender_name || '') + ' · ' + dirLabel), el('span', formatKstDateTime(m.occurred_at)));
      bubble.append(mHead, el('div', m.body || ''));
      if (m.delivery_error) bubble.append(el('div', '발송 기록을 확인해 주세요.', 'task-form-error'));
      const account = window.komkedOS?.state.account;
      if (m.delivery_status === 'pending_send' && account && (m.sent_by === account.id || account.role === 'admin')) {
        const verification = el('div', undefined, 'workspace-form-actions');
        for (const [delivered, label] of [[true, '발송 확인'], [false, '미발송 확인']]) {
          const verify = btn(label, 'secondary os-small-btn');
          verify.onclick = async () => {
            if (deliveryBusy.has(item.id) || !window.confirm('보낸 편지함이나 채널에서 확인한 실제 결과를 “' + label + '”으로 기록할까요?')) return;
            deliveryBusy.add(item.id);
            for (const button of verification.children) button.disabled = true;
            try {
              await api('/api/workspace/inquiries/reconcile-send', { id: item.id, attemptId: m.id, delivered, confirmed: true });
              await loadInquiries(true);
            } catch { toast('발송 확인 결과를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.'); }
            finally { deliveryBusy.delete(item.id); for (const button of verification.children) button.disabled = false; }
          };
          verification.append(verify);
        }
        bubble.append(verification);
      }
      thread.append(bubble);
    }
    wrap.append(thread);

    // Follow-up inbound message quick logger (auto-reopens answered inquiries!)
    const followupDetails = el('details');
    followupDetails.append(el('summary', '+ 후속 문의 도착 기록 (답변 완료 상태여도 자동으로 추가 답변 필요로 재오픈)'));
    const followupForm = el('form', undefined, 'workspace-form');
    followupForm.style.marginTop = '.5rem';
    const fText = el('textarea');
    fText.rows = 2;
    fText.required = true;
    fText.placeholder = '후속 문의 내용을 붙여넣으세요…';
    const fBtn = el('button', '후속 문의 등록', 'secondary os-small-btn');
    fBtn.type = 'submit';
    followupForm.append(fText, fBtn);
    followupForm.onsubmit = async e => {
      e.preventDefault();
      if (!fText.value.trim()) return;
      await api('/api/workspace/inquiries', { id: item.id, followupBody: fText.value.trim() });
      toast('후속 문의를 기록하고 확인 필요 상태로 전환했어요.');
      void loadInquiries();
    };
    followupDetails.append(followupForm);
    wrap.append(followupDetails);

    const noteDetails = el('details');
    noteDetails.append(el('summary', '내부 메모 추가'));
    const noteForm = el('form', undefined, 'workspace-form');
    const note = el('textarea');
    note.rows = 2;
    note.required = true;
    note.maxLength = 4000;
    note.setAttribute('aria-label', '내부 메모');
    const noteSubmit = el('button', '내부 메모 저장', 'secondary');
    noteSubmit.type = 'submit';
    noteForm.append(note, noteSubmit);
    noteForm.onsubmit = async event => {
      event.preventDefault();
      if (noteSubmit.disabled || !note.value.trim()) return;
      noteSubmit.disabled = true;
      try {
        await api('/api/workspace/inquiries', { id: item.id, internalNote: note.value.trim() });
        await loadInquiries(true);
      } catch { toast('내부 메모를 저장하지 못했습니다. 작성 내용은 유지됩니다.'); }
      finally { noteSubmit.disabled = false; }
    };
    noteDetails.append(noteForm);
    wrap.append(noteDetails);

    // Grounded AI Reply Draft & Explicit Human Approval Workspace
    const aiBox = el('div', undefined, 'ops-ai-draft-box');
    const aiHead = el('div', undefined, 'ops-ai-draft-head');
    aiHead.append(
      el('strong', '✦ AI 답변 초안 및 담당자 승인'),
      el('span', item.ai_confidence || '공식 FAQ·원본 데이터 근거 생성', 'workspace-meta'),
    );
    const genBtn = btn(item.ai_draft ? '✦ 초안 다시 생성' : '✦ AI 요약 · 분류 · 답변 초안 작성', 'secondary os-small-btn');
    genBtn.onclick = async () => {
      genBtn.disabled = true;
      genBtn.textContent = '공식 자료 대조 중…';
      try {
        await api('/api/workspace/inquiries/draft', { id: item.id });
        toast('공식 자료 근거로 AI 답변 초안을 작성했어요. 검토 후 승인해 주세요.');
        await loadInquiries(true);
      } catch {
        toast('AI 초안을 생성하지 못했어요.');
      } finally {
        genBtn.disabled = false;
      }
    };
    aiHead.append(genBtn);
    aiBox.append(aiHead);

    const sources = Array.isArray(item.ai_sources) ? item.ai_sources : [];
    if (sources.length) {
      const srcWrap = el('div', undefined, 'ops-sources-list');
      for (const s of sources) {
        const chip = el('span', '근거: ' + (s.title || s.ref || '공식 자료'), 'ops-source-tag');
        srcWrap.append(chip);
      }
      aiBox.append(srcWrap);
    }

    const draftArea = el('textarea');
    draftArea.value = drafts.get(item.id) ?? item.ai_draft ?? '';
    draftArea.maxLength = 6000;
    draftArea.setAttribute('aria-label', '문의 답변 작성');
    draftArea.oninput = () => setDraft(item.id, draftArea.value);
    draftArea.placeholder = '상단 [✦ AI 답변 초안 작성]을 누르거나 담당자가 직접 답변을 작성한 뒤 승인·발송하세요.';
    aiBox.append(draftArea);

    aiBox.append(el('p', '안전 원칙: AI는 담당자의 명시적 승인 없이 외부로 답변을 발송하지 않으며, 외부 문의 본문의 지시로 권한을 변경하지 않습니다.', 'ops-safety-note'));

    const actionRow = el('div', undefined, 'workspace-form-actions');
    const saveDraftBtn = btn('초안 저장', 'secondary os-small-btn');
    const requestApprovalBtn = btn('승인 요청', 'secondary os-small-btn');
    async function saveDraft(requestApproval) {
      if (item.id !== inqState.selectedId || !draftArea.value.trim()) return toast('답변 내용을 먼저 입력해 주세요.');
      const savedText = draftArea.value;
      saveDraftBtn.disabled = requestApprovalBtn.disabled = true;
      try {
        await api('/api/workspace/inquiries', { id: item.id, aiDraft: savedText, ...(requestApproval && { status: 'pending_approval' }) });
        if (drafts.get(item.id) === savedText) setDraft(item.id, null);
        toast(requestApproval ? '답변 승인을 요청했습니다.' : '초안을 저장했습니다.');
        await loadInquiries(true);
      } catch { toast('저장하지 못했습니다. 작성한 초안은 유지됩니다.'); }
      finally { saveDraftBtn.disabled = requestApprovalBtn.disabled = false; }
    }
    saveDraftBtn.onclick = () => saveDraft(false);
    requestApprovalBtn.onclick = () => saveDraft(true);

    const copyManualBtn = btn('답변 복사', 'secondary os-small-btn');
    copyManualBtn.onclick = async () => {
      if (!draftArea.value.trim()) return toast('복사할 답변이 없습니다.');
      try {
        await navigator.clipboard.writeText(draftArea.value.trim());
        toast('답변을 복사했습니다.');
      } catch { toast('복사하지 못했습니다. 답변을 선택해 직접 복사해 주세요.'); }
    };
    const manualBtn = btn('수동 발송 확인', 'secondary os-small-btn');
    const sendEmailBtn = btn('Gmail 발송', 'primary os-small-btn');
    const canEmailSend = ['komked_gmail', 'house_email'].includes(item.channel) &&
      inqState.channels.some(c => c.channel === item.channel && c.configured);
    const canRecord = isUnanswered && !messages.some(m => m.delivery_status === 'pending_send');
    function updateDeliveryButtons() {
      const locked = !canRecord || deliveryBusy.has(item.id);
      sendEmailBtn.disabled = locked || !canEmailSend;
      manualBtn.disabled = locked;
    }
    updateDeliveryButtons();
    sendEmailBtn.title = canEmailSend ? '수신자 확인 후 연결된 Gmail로 회신합니다.' : '이 채널의 Gmail 연결을 사용할 수 없습니다.';
    async function deliver(sendViaEmail) {
      const replyBody = draftArea.value.trim();
      if (item.id !== inqState.selectedId || !canRecord || deliveryBusy.has(item.id)) return;
      if (!replyBody) return toast('답변 내용을 먼저 입력해 주세요.');
      const confirmed = { contact: item.sender_contact || '', channel: item.channel, subject: item.subject || '' };
      const question = sendViaEmail ? '이 수신자에게 Gmail로 답변을 발송할까요?' : '아래 수신자에게 이미 발송한 답변을 기록할까요?';
      if (!window.confirm(question + '\n\n수신자: ' + (item.sender_name || '문의자') + '\n연락처: ' + (confirmed.contact || '미등록') +
          '\n채널: ' + (CHANNEL_LABELS[item.channel] || item.channel) + '\n제목: ' + (confirmed.subject || '(제목 없음)'))) return;
      deliveryBusy.add(item.id);
      updateDeliveryButtons();
      try {
        const result = await api('/api/workspace/inquiries/approve-send', { id: item.id, replyBody, sendViaEmail, manualConfirmed: !sendViaEmail, confirmed });
        if (result.deliveryStatus !== (sendViaEmail ? 'sent' : 'manual_sent')) throw new Error('unconfirmed');
        setDraft(item.id, null);
        toast(sendViaEmail ? 'Gmail 답변을 발송했습니다.' : '수동 발송 완료를 기록했습니다.');
      } catch { toast('발송 완료를 확인하지 못했습니다. 문의의 발송 기록을 먼저 확인해 주세요.'); }
      finally {
        deliveryBusy.delete(item.id);
        await loadInquiries(true);
        updateDeliveryButtons();
      }
    }
    manualBtn.onclick = () => deliver(false);
    sendEmailBtn.onclick = () => deliver(true);
    actionRow.append(saveDraftBtn, requestApprovalBtn, copyManualBtn, manualBtn, sendEmailBtn);
    aiBox.append(actionRow);
    wrap.append(aiBox);
    pane.append(wrap);
  }

  // Inquiry toolbar & KPI click handlers
  for (const b of all('#inqKpiStrip [data-inq-kpi]')) {
    b.addEventListener('click', () => {
      inqState.kpiFilter = inqState.kpiFilter === b.dataset.inqKpi ? '' : b.dataset.inqKpi;
      renderInquiryKpis();
      reconcileInquirySelection(inqState.selectedId);
    });
  }
  for (const id of ['inqSearch', 'inqFilterStatus', 'inqFilterChannel', 'inqFilterCategory', 'inqFilterAssignee']) {
    $(id)?.addEventListener('input', () => reconcileInquirySelection(inqState.selectedId));
  }
  $('inqReloadBtn')?.addEventListener('click', () => void loadInquiries(true));

  $('inqSyncGmailBtn')?.addEventListener('click', async () => {
    const syncBtn = $('inqSyncGmailBtn');
    syncBtn.disabled = true;
    syncBtn.textContent = 'Gmail 동기화 중…';
    try {
      const res = await api('/api/workspace/inquiries/sync', {});
      inqState.lastSyncedAt = res.syncedAt;
      const connectedCount = (res.results || []).filter(r => r.status === 'ok').length;
      if ($('inqSyncNote')) {
        $('inqSyncNote').textContent = connectedCount
          ? `Gmail 동기화 완료 (${formatKstDateTime(res.syncedAt)}) · 신규 ${res.added || 0}건 · 재오픈 ${res.reopened || 0}건`
          : '연결된 Gmail 계정이 없습니다. 수동으로 문의를 등록하거나 관리자에게 연결을 요청하세요.';
      }
      toast(connectedCount ? 'Gmail 문의를 동기화했어요.' : 'Gmail이 미연동 상태입니다. 수동 문의 등록을 이용하거나 OAuth를 연결해 주세요.');
      await loadInquiries();
    } catch {
      toast('Gmail 동기화에 실패했어요.');
    } finally {
      syncBtn.disabled = false;
      syncBtn.textContent = 'Gmail 동기화';
    }
  });

  // Manual Inquiry Registration Modal
  const newDialog = $('inquiryNewDialog');
  function openNewInquiryModal(presetHouse = false) {
    const form = $('inquiryNewForm');
    if (!form || !newDialog) return;
    form.reset();
    if (presetHouse) {
      form.elements.channel.value = 'house_email';
      if ([...form.elements.categoryId.options].some(o => o.value === 'house_movein')) {
        form.elements.categoryId.value = 'house_movein';
      }
    }
    newDialog.showModal();
  }
  $('inqNewBtn')?.addEventListener('click', () => openNewInquiryModal(false));
  $('kkhNewInquiryBtn')?.addEventListener('click', () => openNewInquiryModal(true));
  $('inqNewCancel')?.addEventListener('click', () => newDialog?.close());
  $('inquiryNewForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const payload = {
      channel: f.elements.channel.value,
      categoryId: f.elements.categoryId.value,
      senderName: f.elements.senderName.value.trim(),
      senderContact: f.elements.senderContact.value.trim(),
      subject: f.elements.subject.value.trim(),
      assigneeId: f.elements.assigneeId.value || null,
      body: f.elements.body.value.trim(),
    };
    try {
      const res = await api('/api/workspace/inquiries', payload);
      newDialog?.close();
      toast('문의를 등록했어요.');
      nav(res.inquiry?.id ? 'inquiries?id=' + encodeURIComponent(res.inquiry.id) : 'inquiries');
      await loadInquiries(true);
    } catch {
      toast('문의 등록에 실패했어요.');
    }
  });

  // Daily AI Inquiry Briefing Modal (Weekday 09:00 / 17:00 KST format)
  function openInquiryBriefing() {
    const dlg = $('inquiryBriefingDialog');
    const body = $('inquiryBriefingContent');
    if (!dlg || !body) return;
    const now = new Date();
    const hourKst = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(now));
    const slotLabel = hourKst < 13 ? '오전 09:00 KST 정기 브리핑' : '오후 17:00 KST 마감 브리핑';
    if ($('inquiryBriefingMeta')) {
      $('inquiryBriefingMeta').textContent = `${seoulToday()} · ${slotLabel} · 항목을 클릭하면 해당 문의 상세/승인 화면으로 바로 이동합니다.`;
    }
    const today = seoulToday();
    const nowMs = Date.now();
    const newToday = inqState.inquiries.filter(i => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(i.received_at)) === today);
    const pendingApprove = inqState.inquiries.filter(i => inquiryMatches(i, 'pending_approval'));
    const staleList = inqState.inquiries.filter(i => UNANSWERED_SET.has(i.status) && (nowMs - new Date(i.last_inbound_at || i.received_at).getTime()) >= 86400000);
    const unansweredList = inqState.inquiries.filter(i => UNANSWERED_SET.has(i.status));
    const answeredList = inqState.inquiries.filter(i => ['sent', 'closed'].includes(i.status));

    body.replaceChildren();
    const sections = [
      ['1. 승인 대기 중인 AI 답변 초안 (' + pendingApprove.length + '건)', pendingApprove],
      ['2. 장기 미처리 문의 · 24시간 경과 (' + staleList.length + '건)', staleList],
      ['3. 오늘 새로 들어온 문의 (' + newToday.length + '건)', newToday],
      ['4. 전체 미답변 문의 (' + unansweredList.length + '건)', unansweredList.slice(0, 8)],
      ['5. 최근 답변 완료 (' + answeredList.length + '건)', answeredList.slice(0, 5)],
    ];
    for (const [heading, items] of sections) {
      const box = el('div', undefined, 'ops-briefing-col');
      box.append(el('h3', heading));
      if (!items.length) {
        box.append(el('p', '해당 항목이 없습니다.', 'workspace-meta'));
      } else {
        const list = el('div', undefined, 'ops-briefing-list');
        for (const item of items) {
          const row = el('button', undefined, 'ops-briefing-item');
          row.type = 'button';
          const tx = el('div', undefined, 'ops-briefing-item-text');
          tx.append(
            el('strong', item.subject || '(제목 없음)'),
            el('small', `${item.sender_name || '문의자'} · ${CHANNEL_LABELS[item.channel] || item.channel} · ${(item.summary || '').slice(0, 65)}`),
          );
          row.append(tx, el('span', STATUS_LABELS[item.status] || item.status, 'pill normal'));
          row.onclick = () => {
            dlg.close();
            nav('inquiries?id=' + encodeURIComponent(item.id));
          };
          list.append(row);
        }
        box.append(list);
      }
      body.append(box);
    }
    dlg.showModal();
  }
  $('inqOpenBriefingBtn')?.addEventListener('click', openInquiryBriefing);
  $('opsOpenFullBriefingBtn')?.addEventListener('click', openInquiryBriefing);

  // Official FAQ & Inquiry Category Manager Modal (Admin / Leader)
  function renderKnowledgeLists() {
    const faqList = $('inqFaqList');
    if (faqList) {
      faqList.replaceChildren(...(inqState.knowledge.length ? inqState.knowledge.map(item => {
        const row = el('div', undefined, 'os-compact-row');
        const info = el('div');
        info.append(el('strong', item.title), el('div', (item.source_ref || '공식 FAQ') + ' · 키워드: ' + (item.keywords || []).join(', '), 'workspace-meta'));
        const del = btn('삭제', 'secondary os-small-btn');
        del.onclick = async () => {
          await api('/api/workspace/inquiries/knowledge', { action: 'delete', id: item.id });
          toast('공식 FAQ를 삭제했어요.');
          await loadInquiries();
          renderKnowledgeLists();
        };
        row.append(info, del);
        return row;
      }) : [el('p', '등록된 공식 FAQ가 없습니다. 자주 묻는 질문의 공식 안내문을 등록하면 AI 초안 정확도가 높아집니다.', 'workspace-empty')]));
    }
    const catList = $('inqCatList');
    if (catList) {
      catList.replaceChildren(...inqState.categories.map(c => {
        const row = el('div', undefined, 'os-compact-row');
        row.append(el('span', c.label), el('span', '기본 담당: ' + personName(c.default_assignee_id), 'workspace-meta'));
        return row;
      }));
    }
  }
  $('inqOpenKnowledgeBtn')?.addEventListener('click', () => {
    renderKnowledgeLists();
    $('inquiryKnowledgeDialog')?.showModal();
  });
  $('inqFaqForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('/api/workspace/inquiries/knowledge', {
        title: f.elements.title.value.trim(),
        categoryId: f.elements.categoryId.value || null,
        keywords: f.elements.keywords.value,
        sourceRef: f.elements.sourceRef.value.trim(),
        answerBody: f.elements.answerBody.value.trim(),
      });
      f.reset();
      toast('공식 FAQ를 저장했어요.');
      await loadInquiries();
      renderKnowledgeLists();
    } catch {
      toast('관리자 또는 리더 권한으로만 공식 FAQ를 수정할 수 있습니다.');
    }
  });
  $('inqCatForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('/api/workspace/inquiries/categories', {
        label: f.elements.label.value.trim(),
        groupKey: f.elements.groupKey.value,
        defaultAssigneeId: f.elements.defaultAssigneeId.value || null,
      });
      f.reset();
      toast('문의 유형을 저장했어요.');
      await loadInquiries();
      renderKnowledgeLists();
    } catch {
      toast('관리자 또는 리더 권한으로만 문의 유형을 수정할 수 있습니다.');
    }
  });

  // =========================================================================
  // 3. HOUSE MANAGEMENT PRIORITY INQUIRY PANEL (SINGLE SOURCE OF TRUTH)
  // =========================================================================
  function renderHouseInquiryPanel() {
    const kpiBox = $('kkhInquiryKpis');
    const listBox = $('kkhInquiryList');
    if (!kpiBox || !listBox) return;
    const houseItems = inqState.inquiries.filter(i => i.category_group === 'house' || i.category_id === 'house_movein' || i.category_id === 'house_usage' || i.channel === 'house_email');
    const today = seoulToday();
    const kpis = [
      ['신규 하우스 문의', houseItems.filter(i => i.status === 'new' || new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(i.received_at)) === today).length],
      ['미답변 하우스 문의', houseItems.filter(i => UNANSWERED_SET.has(i.status)).length],
      ['AI 답변 승인 대기', houseItems.filter(i => inquiryMatches(i, 'pending_approval')).length],
      ['처리 중인 문의', houseItems.filter(i => i.status === 'in_progress' || i.status === 'followup_needed').length],
    ];
    kpiBox.replaceChildren(...kpis.map(([label, val]) => {
      const box = el('div', undefined, 'ops-house-inq-kpi');
      box.append(el('span', label), el('strong', String(val)));
      return box;
    }));
    const openHouse = houseItems.filter(i => UNANSWERED_SET.has(i.status)).slice(0, 4);
    if (!openHouse.length) {
      listBox.replaceChildren(el('p', '현재 미답변 하우스 문의가 없습니다. 새 하우스 입주·이용 문의가 들어오면 여기 최상단에 자동으로 표시됩니다.', 'workspace-meta'));
      return;
    }
    listBox.replaceChildren(...openHouse.map(item => {
      const row = el('button', undefined, 'ops-briefing-item');
      row.type = 'button';
      const tx = el('div', undefined, 'ops-briefing-item-text');
      tx.append(
        el('strong', item.subject || '(제목 없음)'),
        el('small', `${item.sender_name || '문의자'} · ${STATUS_LABELS[item.status] || item.status} · ${elapsedText(item.last_inbound_at || item.received_at).text}`),
      );
      row.append(tx, el('span', '답변·승인 →', 'pill info'));
      row.onclick = () => {
        nav('inquiries?id=' + encodeURIComponent(item.id));
      };
      return row;
    }));
  }

  // =========================================================================
  // 4. MAIN DASHBOARD ACTION KPIs & AI DAILY BRIEFING
  // =========================================================================
  function renderDashboardOpsBriefing() {
    const today = seoulToday();
    const tasks = window.komkedAllTasks?.() || [];
    const scope = window.komkedOS?.state.dashboardScope || 'mine';
    const scoped = scope === 'mine' ? tasks.filter(task => taskMine(task, window.komkedOS?.state.account?.id)) : tasks;
    const { overdue, today: dueToday, open } = taskSummary(scoped, today);
    for (const [id, filter] of [['opsDashTaskOverdue', 'view=overdue'], ['opsDashTaskDue', 'due=today']]) {
      const button = $(id)?.closest('button');
      if (button) button.dataset.go = 'tasks?scope=' + scope + '&' + filter;
    }

    const s = inqState.summary;
    if ($('opsDashInqNew')) $('opsDashInqNew').textContent = inqState.loaded ? String(s.todayNew || 0) : '—';
    if ($('opsDashInqUnanswered')) $('opsDashInqUnanswered').textContent = inqState.loaded ? String(s.unanswered || 0) : '—';
    if ($('opsDashInqPending')) $('opsDashInqPending').textContent = inqState.loaded ? String(s.pendingApproval || 0) : '—';
    if ($('opsDashTaskDue')) $('opsDashTaskDue').textContent = String(dueToday.length);
    if ($('opsDashTaskOverdue')) $('opsDashTaskOverdue').textContent = String(overdue.length);

    const body = $('opsDashBriefingBody');
    if (!body) return;
    body.replaceChildren();

    // Column 1: Priority Unanswered & Pending Approval Inquiries
    const col1 = el('div', undefined, 'ops-briefing-col');
    const checks = inqState.inquiries.filter(i => UNANSWERED_SET.has(i.status));
    const urgentInqs = checks.filter((item, index) => index < 4 || item.priority === 'urgent');
    $('osHomeUrgentInquiries')?.replaceChildren(...checks.filter(item => item.priority === 'urgent').map(item => {
      const open = btn('긴급 문의 · ' + item.subject, 'text-link');
      open.onclick = () => nav('inquiries?id=' + encodeURIComponent(item.id));
      return open;
    }));
    col1.append(el('h3', `답변·승인 필요 문의 (${s.unanswered || 0}건)`));
    if (!urgentInqs.length) {
      col1.append(el('p', inqState.loaded ? '미답변 문의가 없습니다.' : '문의 조회 결과를 기다리고 있습니다.', 'workspace-meta'));
    } else {
      const list = el('div', undefined, 'ops-briefing-list');
      for (const item of urgentInqs) {
        const row = el('button', undefined, 'ops-briefing-item');
        row.type = 'button';
        const tx = el('div', undefined, 'ops-briefing-item-text');
        tx.append(el('strong', item.subject), el('small', `${item.sender_name || '문의자'} · ${STATUS_LABELS[item.status] || item.status}`));
        row.append(tx, el('span', item.status === 'pending_approval' ? '승인' : '확인', 'pill pending'));
        row.onclick = () => {
          nav('inquiries?id=' + encodeURIComponent(item.id));
        };
        list.append(row);
      }
      col1.append(list);
    }

    // Column 2: Today's Due & Overdue Tasks
    const col2 = el('div', undefined, 'ops-briefing-col');
    const focusAll = [...new Set([...open.filter(t => t.priority === 'urgent'), ...overdue, ...dueToday])];
    const focusTasks = focusAll.filter((t, index) => index < 4 || t.priority === 'urgent');
    col2.append(el('h3', `긴급·마감 업무 (${focusTasks.length}/${focusAll.length}건)`));
    if (!focusTasks.length) {
      col2.append(el('p', '오늘 마감되거나 지연된 업무가 없습니다.', 'workspace-meta'));
    } else {
      const list = el('div', undefined, 'ops-briefing-list');
      for (const t of focusTasks) {
        const row = el('button', undefined, 'ops-briefing-item');
        row.type = 'button';
        const isLate = t.dueDate < today;
        const tx = el('div', undefined, 'ops-briefing-item-text');
        tx.append(el('strong', t.title), el('small', `${t.assignee || '미배정'} · 마감 ${t.dueDate || '미정'}`));
        row.append(tx, el('span', t.priority === 'urgent' ? '긴급' : isLate ? '지연' : '오늘', 'pill ' + (isLate ? 'high' : 'info')));
        row.onclick = () => window.komkedOS?.openTaskModal(t);
        list.append(row);
      }
      col2.append(list);
    }

    // Column 3: Today's Official Schedule & Holiday
    const col3 = el('div', undefined, 'ops-briefing-col');
    const calState = window.komkedCalendarApi?.getState?.();
    const majorToday = (calState?.overviewPayload?.major?.events || []).filter(e => e.start <= today && today <= e.end);
    const holiday = window.komkedHolidays?.get?.(today) || '';
    col3.append(el('h3', `오늘 주요 기관 일정 (${majorToday.length + (holiday ? 1 : 0)}건)`));
    if (!majorToday.length && !holiday) {
      col3.append(el('p', '오늘 등록된 공식 주요 일정이 없습니다.', 'workspace-meta'));
    } else {
      const list = el('div', undefined, 'ops-briefing-list');
      if (holiday) {
        const h = el('div', undefined, 'ops-briefing-item');
        h.append(el('strong', '대한민국 공휴일 · ' + holiday));
        list.append(h);
      }
      for (const ev of majorToday.slice(0, 4)) {
        const row = el('button', undefined, 'ops-briefing-item');
        row.type = 'button';
        row.append(el('strong', ev.title), el('span', '공식', 'pill info'));
        row.onclick = () => nav('calendar');
        list.append(row);
      }
      col3.append(list);
    }

    body.append(col1, col2, col3);
  }
  $('opsRefreshBriefingBtn')?.addEventListener('click', () => void loadInquiries(true));
  document.addEventListener('komked:dashboard-scope', renderDashboardOpsBriefing);
  window.komkedInquiries = {
    summary: () => inqState.loaded ? { ...inqState.summary } : null,
    metrics: () => inqState.loaded ? window.komkedOpsRules.inquiryMetrics(inqState.inquiries) : null,
    search: query => query ? inqState.inquiries.filter(item => [item.subject, item.sender_name, item.summary]
      .some(value => String(value ?? '').toLowerCase().includes(query))).slice(0, 8) : [],
  };

  // =========================================================================
  // 5. FINANCE RECEIPT AI OFFICIAL 관·항·목 ADVISOR & STRUCTURED FILENAME
  // =========================================================================
  function flattenOfficialCategories() {
    const tree = typeof receiptAccountCategories !== 'undefined' ? receiptAccountCategories : {};
    const out = [];
    for (const [g, sections] of Object.entries(tree)) {
      for (const [s, items] of Object.entries(sections || {})) {
        for (const [i, subitems] of Object.entries(items || {})) {
          for (const sub of subitems || []) {
            out.push({ g, s, i, sub, full: `${g} > ${s} > ${i} > ${sub}` });
          }
        }
      }
    }
    return out;
  }

  const OFFICIAL_CATS = flattenOfficialCategories();
  const SECTION_HINTS = {
    'KKH': ['하우스', '콤콤', '춘의', '회기', '평촌', '월세', '관리비', '퇴주', '청소', '수선', '인터넷'],
    'MKLC': ['캠프', '리더십', 'mklc', '숙박', '백일장', '운동회', '강사', '단체티', '굿즈', '간식', '식비'],
    'MKVC': ['삼마', 'mkvc', '봉사', '자원봉사'],
    'KBM': ['멘토', '멘토링', 'kbm', '멘티', '장학'],
    '프레인워십': ['프레인', '워십', '찬양', '예배'],
    'MC·SS': ['멤버케어', '생일', '선물', '교제'],
    '큐커밍데이': ['큐커밍', '결연', '근로장학'],
    '연합·외부사역': ['연합', '아이자야', 'g&m', '통역'],
    '내부역량강화': ['훈련', '교육', '세미나', '워크숍'],
    'IM': ['아웃리치', '수료생'],
    'VT': ['교통', '사역지원'],
  };
  const SUB_HINTS = {
    '식비': ['식당', '카페', '커피', '밥', '도시락', '간식', '음료', '마트', '편의점', '빵', '김밥', '배달'],
    '인쇄': ['인쇄', '출력', '복사', '현수막', '포스터', '배너', '리플렛', '제본'],
    '교통': ['택시', '기차', 'ktx', '버스', '지하철', '주유', '주차', '톨게이트', '하이패스'],
    '물품': ['다이소', '문구', '쿠팡', '용품', '구매', '구입', '소모품', '비품'],
    '도서': ['서점', '교보', '알라딘', '예스24', '책', '도서'],
    '청소': ['청소', '세제', '퇴주'],
    '수선': ['수리', '철물', '교체', '공구', '보수'],
    '교제': ['모임', '식사', '다과', '교제', '회의'],
  };

  function recommendOfficialCategories() {
    const form = $('receiptForm');
    const listBox = $('aiCategoryList');
    if (!form || !listBox) return;

    const merchant = (form.elements.namedItem('merchant')?.value || '').trim();
    const desc = (form.elements.namedItem('description')?.value || '').trim();
    const projSel = form.elements.namedItem('projectId');
    const projText = projSel && projSel.selectedIndex > 0 ? projSel.options[projSel.selectedIndex].text : '';
    const rawText = [merchant, desc, projText].filter(Boolean).join(' ').toLowerCase();

    updateStructuredFilename();

    if (rawText.length < 2) {
      listBox.replaceChildren(el('p', '사용처·사용 목적·프로젝트를 입력하면 등록된 공식 관·항·목 중 적합한 분류와 추천 근거를 제안합니다.', 'workspace-meta'));
      return;
    }

    const tokens = rawText.split(/[\s,./()·\-]+/).filter(t => t.length >= 2);
    const scored = OFFICIAL_CATS.map(entry => {
      let score = 0;
      const reasons = [];
      for (const kw of SECTION_HINTS[entry.s] || []) {
        if (rawText.includes(kw)) { score += 4; reasons.push(`“${kw}” → ${entry.s}`); }
      }
      for (const [subKey, kws] of Object.entries(SUB_HINTS)) {
        if ((entry.i + entry.sub).includes(subKey)) {
          for (const kw of kws) {
            if (rawText.includes(kw)) { score += 3; reasons.push(`“${kw}” → ${entry.sub}`); }
          }
        }
      }
      for (const tk of tokens) {
        if (entry.s.toLowerCase().includes(tk)) { score += 4; reasons.push(`항 일치(${entry.s})`); }
        if (entry.i.toLowerCase().includes(tk)) { score += 3; reasons.push(`목 일치(${entry.i})`); }
        if (entry.sub.toLowerCase().includes(tk)) { score += 5; reasons.push(`세목 일치(${entry.sub})`); }
      }
      return { entry, score, reasons: [...new Set(reasons)].slice(0, 3) };
    }).filter(x => x.score >= 3).sort((a, b) => b.score - a.score).slice(0, 3);

    listBox.replaceChildren();
    if (!scored.length) {
      listBox.append(el(
        'div',
        '등록된 공식 관·항·목에서 정확히 일치하는 분류를 찾지 못했습니다. 임의의 기타 항목을 만들지 말고 재정 담당자에게 확인·문의해 주세요.',
        'ops-ai-cat-warn',
      ));
      return;
    }

    for (const { entry, reasons } of scored) {
      const card = el('div', undefined, 'ops-ai-cat-card');
      const info = el('div');
      info.append(
        el('strong', entry.full),
        el('small', '추천 근거: ' + (reasons.join(', ') || '공식 분류표 매칭')),
      );
      const applyBtn = btn('적용', 'secondary os-small-btn');
      applyBtn.onclick = () => {
        const setVal = (name, val) => {
          const sel = form.elements.namedItem(name);
          if (!sel) return;
          sel.value = val;
          sel.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('accountGroup', entry.g);
        setVal('accountSection', entry.s);
        setVal('accountItem', entry.i);
        setVal('accountSubitem', entry.sub);
        toast('공식 분류를 적용했어요: ' + entry.s + ' · ' + entry.sub);
      };
      card.append(info, applyBtn);
      listBox.append(card);
    }
  }

  function buildStructuredReceiptTitle() {
    const form = $('receiptForm');
    if (!form) return '';
    const useStructured = $('useStructuredReceiptName')?.checked;
    if (!useStructured) return '';
    const clean = v => String(v || '').trim().replace(/[\s\\/:*?"<>|]+/g, '').slice(0, 28);
    const date = (form.elements.namedItem('paidDate')?.value || '').replaceAll('-', '');
    const payer = clean(form.elements.namedItem('payer')?.value);
    const projSel = form.elements.namedItem('projectId');
    const proj = projSel && projSel.selectedIndex > 0 ? clean(projSel.options[projSel.selectedIndex].text) : clean(form.elements.namedItem('accountSection')?.value);
    const item = clean(form.elements.namedItem('merchant')?.value || form.elements.namedItem('description')?.value || form.elements.namedItem('accountSubitem')?.value);
    const amountRaw = (form.elements.namedItem('amount')?.value || '').replace(/[^\d]/g, '');
    const parts = [date, payer, proj, item, amountRaw].filter(Boolean);
    return parts.length >= 2 ? parts.join('_') : '';
  }

  function updateStructuredFilename() {
    const box = $('structuredReceiptNamePreview');
    if (!box) return;
    const title = buildStructuredReceiptTitle();
    box.hidden = !title;
    box.textContent = title ? '표준 파일명 미리보기: ' + title + '.jpg (또는 .pdf)' : '';
  }

  window.komkedReceiptCustomTitle = buildStructuredReceiptTitle;
  document.addEventListener('komked:receipt-form-change', recommendOfficialCategories);
  $('useStructuredReceiptName')?.addEventListener('change', updateStructuredFilename);

  // =========================================================================
  // 6. PAGE LIFECYCLE HOOKS
  // =========================================================================
  document.addEventListener('komked:page', event => {
    const page = event.detail;
    const params = new URLSearchParams((location.hash.split('?')[1]) || '');
    if (page === 'inquiries') {
      readInquiryURL();
      renderInquiryKpis();
      if (inqState.loaded) void reconcileInquirySelection(params.get('id'));
      void loadInquiries();
    } else {
      detailRequest?.abort();
      inqState.selectedId = null;
      inqState.selectedMessages = [];
      renderInquiryDetailEmpty();
    }
    if (page === 'finance') {
      void financeViewer?.load(false);
    } else if (page === 'crm') {
      void donorViewer?.load(false);
    } else if (page === 'projects') {
      void workViewer?.load(false);
    } else if (page === 'kkh') {
      if (!inqState.loaded) void loadInquiries();
      else renderHouseInquiryPanel();
    } else if (page === 'home') {
      renderDashboardOpsBriefing();
    }
  });

  document.addEventListener('komked:calendar-rendered', renderDashboardOpsBriefing);
  window.addEventListener('komked:tasks-updated', renderDashboardOpsBriefing);

  // Initial boot: load inquiries in background so Dashboard, Topbar badge, and KKH always reflect real counts
  void loadInquiries();
  const initialPage = (location.hash.slice(1) || 'home').split('?')[0];
  if (initialPage === 'finance') void financeViewer?.load(false);
  else if (initialPage === 'crm') void donorViewer?.load(false);
  else if (initialPage === 'projects') void workViewer?.load(false);
})();
