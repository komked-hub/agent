(() => {
  const $ = id => document.getElementById(id);
  const all = sel => [...document.querySelectorAll(sel)];
  const nav = page => window.komkedNav?.navigate(page);
  const toast = msg => window.komkedNotify?.(msg);
  const seoulToday = () => window.komkedClock?.today() || new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const koFullDate = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'full' });
  const koShortDate = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'short', day: 'numeric', weekday: 'short' });
  const koTime = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const won = n => new Intl.NumberFormat('ko-KR').format(Math.round(Number(n) || 0)) + '원';

  const WORK_STATUSES = [
    ['available', '업무 가능'],
    ['meeting', '회의 중'],
    ['focus', '집중 업무 중'],
    ['external', '외부 일정'],
    ['vacation', '휴가'],
    ['away', '부재중'],
    ['offline', '퇴근'],
  ];
  const WORK_STATUS_MAP = Object.fromEntries(WORK_STATUSES);

  const TASK_STATUSES = [
    ['todo', '할 일'],
    ['in_progress', '진행 중'],
    ['review', '검토 요청'],
    ['hold', '보류'],
    ['done', '완료'],
  ];
  const TASK_STATUS_MAP = Object.fromEntries(TASK_STATUSES);

  const PRIORITY_LABELS = { urgent: '긴급', high: '높음', normal: '보통', low: '낮음' };
  const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 };
  const PROJECT_STATUS_MAP = { planning: '기획', active: '진행 중', on_hold: '보류', completed: '완료', archived: '보관' };
  const EVENT_TYPE_MAP = { team: '팀 일정', meeting: '회의', ministry: '사역·행사', deadline: '마감일', personal: '개인' };
  const { receiptLabels: RECEIPT_STATUS_MAP, receiptState, receiptMatches, taskSummary, taskOpen, taskMine, meetingTask, checkKakaoCsv } = window.komkedOpsRules;

  const PAGE_META = {
    home: '대시보드', inquiries: '통합 문의', tasks: '전체 업무 보드', calendar: '팀 캘린더', notifications: '알림',
    projects: '프로젝트 관리', team: '팀원 현황', communication: '소통', kkh: '콤콤하우스',
    crm: '후원자 관리', kakao: '카카오톡 운영', channels: '채널 성과', finance: '재정 관리',
    analytics: '통합 분석', settings: '관리 설정',
  };

  const state = {
    account: null,
    profile: { work_status: 'available', status_note: '', dashboard_prefs: {} },
    roster: [],
    projects: [],
    events: [],
    notifications: [],
    unreadNotifications: 0,
    adminReceipts: [],
    calendarState: null,
    taskScope: 'mine',
    dashboardScope: 'mine',
    taskDateFilter: '',
    taskView: matchMedia('(max-width: 680px)').matches ? 'list' : 'kanban',
    selectedTaskKeys: new Set(),
    activeProjectId: null,
    activeProjectTab: 'overview',
    calView: 'month',
    financeScope: 'mine',
    notifFilter: 'all',
    searchCat: 'all',
    modalChecklist: [],
    modalLinks: [],
    bookmarks: new Set(),
    recents: [],
    recentCategories: [],
    profileLoaded: false,
    projectsLoaded: false,
    eventsLoaded: false,
    notifsLoaded: false,
  };

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function btn(label, className = 'secondary') {
    const node = el('button', label, className);
    node.type = 'button';
    return node;
  }

  function loadLocal(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v ?? fallback;
    } catch { return fallback; }
  }
  function saveLocal(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
  }

  state.bookmarks = new Set(loadLocal('komked-os-bookmarks', []));
  state.recents = loadLocal('komked-os-recents', []);
  state.recentCategories = loadLocal('komked-os-recent-cats', []);

  async function api(url, payload) {
    const isRead = payload === undefined;
    const res = await fetch(url, {
      method: isRead ? 'GET' : 'POST',
      headers: isRead ? {} : { 'Content-Type': 'application/json' },
      body: isRead ? undefined : JSON.stringify(payload),
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'request_failed');
    return data;
  }

  function currentRoute() {
    const hash = location.hash.slice(1) || 'home';
    const [page, queryStr] = hash.split('?');
    return { page: page || 'home', params: new URLSearchParams(queryStr || '') };
  }

  function addDays(iso, delta) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  }

  function memberNameById(id) {
    const m = state.roster.find(p => p.id === id) || window.komkedTaskState?.().people?.find(p => p.id === id);
    return m ? (m.display_name || m.username) : '';
  }

  function projectNameById(id) {
    return state.projects.find(p => p.id === id)?.name || '';
  }

  // =========================================================================
  // 1. TOP NAVIGATION BAR (PRIORITY+ AUTO-OVERFLOW), DRAWER, FAVORITES & POPOVERS
  // =========================================================================
  const topNavEl = $('osTopNav');
  const topNavInner = $('osTopNavInner');
  const topNavEnd = $('osTopNavEnd');
  const overflowBtn = $('osOverflowBtn');
  const overflowCountEl = $('osOverflowCount');
  const menuOverflowBadge = $('menuOverflowBadge');
  const drawerOverflowNav = $('drawerOverflowNav');
  const drawerAllTopHint = $('drawerAllTopHint');
  const topEditNavBtn = $('osTopEditNavBtn');
  const drawerEditNavBtn = $('drawerEditNavBtn');

  const workspacePageButtons = new Map();
  for (const button of all('#osTopNav button[data-page], #drawerOverflowNav button[data-page]')) {
    workspacePageButtons.set(button.dataset.page, button);
  }

  let navLayoutConfig = typeof defaultNavLayout === 'function'
    ? defaultNavLayout()
    : { top: [...workspacePageButtons.keys()], drawer: [] };
  let navMetrics = { visibleTop: [], overflowed: [], pinnedDrawer: [] };
  let navRaf = 0;

  function setReasonTag(button, reason) {
    let tag = button.querySelector('.os-drawer-reason-tag');
    if (!reason) {
      tag?.remove();
      return;
    }
    if (!tag) {
      tag = el('span', '', 'os-drawer-reason-tag');
      button.append(tag);
    }
    tag.textContent = reason;
  }

  function relayoutTopNav() {
    if (!topNavEl || !topNavInner || !drawerOverflowNav) return;
    const normalized = typeof normalizedNavLayout === 'function'
      ? normalizedNavLayout(navLayoutConfig)
      : navLayoutConfig;
    navLayoutConfig = normalized;

    const topButtons = normalized.top.map(id => workspacePageButtons.get(id)).filter(Boolean);
    const drawerButtons = normalized.drawer.map(id => workspacePageButtons.get(id)).filter(Boolean);

    // Put all top-assigned buttons into #osTopNav first so we can measure exact widths
    for (const b of topButtons) {
      setReasonTag(b, '');
      b.hidden = false;
      topNavEl.append(b);
    }
    drawerOverflowNav.replaceChildren();
    for (const b of drawerButtons) {
      setReasonTag(b, '메뉴바');
      b.hidden = false;
      drawerOverflowNav.append(b);
    }

    const desktop = matchMedia('(min-width: 1024px)').matches;
    const visibleTop = desktop ? topButtons : [];
    const overflowed = desktop ? [] : topButtons;
    if (desktop) {
      const groups = [
        ['홈', ['home', 'inquiries', 'calendar']],
        ['협업', ['tasks', 'projects', 'team', 'communication']],
        ['운영 관리', ['kkh', 'crm', 'finance', 'kakao']],
        ['분석', ['channels', 'analytics']],
      ];
      const sections = groups.map(([name, pages]) => {
        const group = el('section', undefined, 'os-nav-group');
        group.append(el('div', name, 'os-nav-group-title'));
        for (const button of topButtons) if (pages.includes(button.dataset.page)) group.append(button);
        return group;
      });
      topNavEl.replaceChildren(...sections.filter(group => group.childElementCount > 1));
    }
    // Place overflowed buttons FIRST inside the menu bar drawer, followed by explicitly pinned drawer buttons
    drawerOverflowNav.replaceChildren();
    for (const b of overflowed) {
      setReasonTag(b, '');
      drawerOverflowNav.append(b);
    }
    for (const b of drawerButtons) {
      setReasonTag(b, '메뉴바 고정');
      drawerOverflowNav.append(b);
    }

    const totalInDrawer = overflowed.length + drawerButtons.length;
    if (overflowBtn) {
      overflowBtn.hidden = totalInDrawer === 0;
      if (overflowCountEl) overflowCountEl.textContent = '+' + totalInDrawer;
      const activeInDrawer = drawerOverflowNav.querySelector('button.active');
      overflowBtn.classList.toggle('has-active', Boolean(activeInDrawer));
      const labelEl = $('osOverflowLabel');
      if (labelEl) {
        labelEl.textContent = activeInDrawer
          ? (activeInDrawer.querySelector('[data-page-label]')?.textContent || '더보기')
          : '더보기';
      }
    }
    if (menuOverflowBadge) {
      menuOverflowBadge.hidden = totalInDrawer === 0;
      menuOverflowBadge.textContent = '+' + totalInDrawer;
    }
    if (drawerAllTopHint) drawerAllTopHint.hidden = totalInDrawer > 0;

    navMetrics = {
      visibleTop: visibleTop.map(b => b.dataset.page),
      overflowed: overflowed.map(b => b.dataset.page),
      pinnedDrawer: drawerButtons.map(b => b.dataset.page),
    };
    document.dispatchEvent(new CustomEvent('komked:nav-layout', { detail: { config: navLayoutConfig, metrics: navMetrics } }));
  }

  const collapse = $('osSidebarCollapse');
  function setCollapsed(collapsed) {
    document.body.classList.toggle('os-sidebar-collapsed', collapsed);
    collapse?.setAttribute('aria-expanded', String(!collapsed));
    if (collapse) collapse.textContent = collapsed ? '메뉴 펼치기' : '사이드바 접기';
  }
  setCollapsed(loadLocal('komked-os-sidebar-collapsed', false) === true);
  if (collapse) collapse.onclick = () => {
    const next = !document.body.classList.contains('os-sidebar-collapsed');
    setCollapsed(next);
    saveLocal('komked-os-sidebar-collapsed', next);
  };

  function scheduleRelayout() {
    cancelAnimationFrame(navRaf);
    navRaf = requestAnimationFrame(relayoutTopNav);
  }

  if (typeof ResizeObserver === 'function' && topNavInner) {
    new ResizeObserver(scheduleRelayout).observe(topNavInner);
  }
  window.addEventListener('resize', scheduleRelayout);
  document.fonts?.ready?.then(scheduleRelayout).catch(() => {});

  window.komkedTopNav = {
    apply(config) {
      navLayoutConfig = typeof normalizedNavLayout === 'function' ? normalizedNavLayout(config) : config;
      relayoutTopNav();
    },
    relayout: scheduleRelayout,
    getState: () => ({ config: navLayoutConfig, metrics: navMetrics }),
    setAdmin(isAdmin) {
      if (topEditNavBtn) topEditNavBtn.hidden = !isAdmin;
      if (drawerEditNavBtn) drawerEditNavBtn.hidden = !isAdmin;
      scheduleRelayout();
    },
  };

  topEditNavBtn?.addEventListener('click', () => nav('settings?tab=nav'));
  drawerEditNavBtn?.addEventListener('click', () => {
    window.komkedNav?.setMenu?.(false);
    nav('settings?tab=nav');
  });

  // Drawer menu quick search (searches across ALL workspace pages + tools)
  $('sidebarMenuSearch')?.addEventListener('input', event => {
    const q = event.target.value.trim().toLowerCase();
    const resWrap = $('drawerSearchResultsWrap');
    const resBox = $('drawerSearchResults');
    const overflowGroup = $('drawerOverflowGroup');
    const toolsGroup = $('drawerToolsGroup');
    if (!q) {
      if (resWrap) resWrap.hidden = true;
      if (overflowGroup) overflowGroup.hidden = false;
      if (toolsGroup) toolsGroup.hidden = false;
      return;
    }
    if (overflowGroup) overflowGroup.hidden = true;
    if (toolsGroup) toolsGroup.hidden = true;
    if (resWrap && resBox) {
      const hits = [];
      for (const [pageId, button] of workspacePageButtons) {
        const label = button.querySelector('[data-page-label]')?.textContent || PAGE_META[pageId] || pageId;
        if (label.toLowerCase().includes(q) || pageId.includes(q)) {
          const item = btn(label, '');
          item.prepend(el('span', button.querySelector('.nav-icon')?.textContent || '•', 'nav-icon'));
          item.addEventListener('click', () => nav(pageId));
          hits.push(item);
        }
      }
      for (const tool of all('#drawerToolsNav button, #drawerToolsNav a')) {
        if (tool.hidden) continue;
        if (tool.textContent.toLowerCase().includes(q)) {
          const clone = btn(tool.textContent.trim(), '');
          clone.addEventListener('click', () => tool.click());
          hits.push(clone);
        }
      }
      resWrap.hidden = false;
      resBox.replaceChildren(...(hits.length ? hits : [el('p', '일치하는 메뉴가 없어요.', 'os-drawer-all-top')]));
    }
  });

  scheduleRelayout();

  function getFavorites() {
    const prefs = state.profile.dashboard_prefs || {};
    return Array.isArray(prefs.favorites) ? prefs.favorites : loadLocal('komked-os-favorites', []);
  }

  function saveFavorites(list) {
    const unique = [...new Set(list)].slice(0, 8);
    saveLocal('komked-os-favorites', unique);
    state.profile.dashboard_prefs = { ...(state.profile.dashboard_prefs || {}), favorites: unique };
    void api('/api/workspace/profile', { dashboardPrefs: state.profile.dashboard_prefs }).catch(() => {});
    renderSidebarShortcuts();
    scheduleRelayout();
  }

  function renderSidebarShortcuts() {
    const { page } = currentRoute();
    const favs = getFavorites();
    const starBtn = $('osFavoriteToggle');
    if (starBtn) {
      const starred = favs.includes(page);
      starBtn.setAttribute('aria-pressed', String(starred));
      starBtn.textContent = starred ? '★' : '☆';
    }
    const favWrap = $('sidebarFavoritesWrap');
    const favBox = $('sidebarFavorites');
    if (favWrap && favBox) {
      favWrap.hidden = favs.length === 0;
      favBox.replaceChildren(...favs.map(key => {
        const chip = btn('★ ' + (PAGE_META[key] || key), 'os-mini-chip');
        chip.addEventListener('click', () => nav(key));
        return chip;
      }));
    }
    const recWrap = $('sidebarRecentsWrap');
    const recBox = $('sidebarRecents');
    const recents = state.recents.filter(r => r !== page).slice(0, 4);
    if (recWrap && recBox) {
      recWrap.hidden = recents.length === 0;
      recBox.replaceChildren(...recents.map(key => {
        const chip = btn(PAGE_META[key] || key, 'os-mini-chip');
        chip.addEventListener('click', () => nav(key));
        return chip;
      }));
    }
  }

  $('osFavoriteToggle')?.addEventListener('click', () => {
    const { page } = currentRoute();
    const favs = getFavorites();
    if (favs.includes(page)) {
      saveFavorites(favs.filter(x => x !== page));
      toast('즐겨찾기에서 해제했어요.');
    } else {
      saveFavorites([...favs, page]);
      toast('즐겨찾기에 추가했어요.');
    }
  });

  // Topbar Popovers (Quick Add + Profile)
  function bindPopover(triggerId, menuId) {
    const trigger = $(triggerId);
    const menu = $(menuId);
    if (!trigger || !menu) return;
    trigger.addEventListener('click', event => {
      event.stopPropagation();
      const willOpen = menu.hidden;
      for (const other of all('.os-dropdown-menu')) other.hidden = true;
      menu.hidden = !willOpen;
      trigger.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', event => {
      if (!menu.hidden && !menu.contains(event.target) && event.target !== trigger) {
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      }
    });
  }
  bindPopover('quickAddBtn', 'quickAddMenu');
  bindPopover('osProfileBtn', 'osProfileMenu');
  $('osMobileQuickAdd')?.addEventListener('click', event => {
    event.stopPropagation();
    $('quickAddBtn').click();
    if (!$('quickAddMenu').hidden) $('quickAddMenu').querySelector('button')?.focus();
  });

  function runQuickAction(action, extra = {}) {
    for (const m of all('.os-dropdown-menu')) m.hidden = true;
    if (action === 'task') openTaskModal(null, extra);
    else if (action === 'event') openEventModal(null, extra);
    else if (action === 'receipt') nav('finance?new=1');
    else if (action === 'message') {
      nav('communication');
      setTimeout(() => $('messageBody')?.focus(), 80);
    } else if (action === 'project') openProjectModal(null);
    else if (action === 'memo') {
      nav('home');
      setTimeout(() => $('osQuickMemo')?.focus(), 80);
    }
  }
  for (const control of all('[data-quick-action]')) {
    control.addEventListener('click', () => runQuickAction(control.dataset.quickAction));
  }
  $('osNotifBtn')?.addEventListener('click', () => nav('notifications'));
  $('osNotifPushConfigBtn')?.addEventListener('click', () => $('mobileAppBtn')?.click());
  $('osProfileOpenSettings')?.addEventListener('click', () => {
    $('osProfileMenu').hidden = true;
    nav('settings');
  });

  // =========================================================================
  // 2. DATA LOADING (PROFILE, PROJECTS, EVENTS, NOTIFICATIONS)
  // =========================================================================
  async function loadProfile() {
    try {
      const data = await api('/api/workspace/profile');
      state.account = data.account;
      state.profile = data.profile || state.profile;
      state.roster = Array.isArray(data.roster) ? data.roster : [];
      state.profileLoaded = true;
      renderProfileUI();
      renderTeamCollaboration();
      renderDashboard();
      renderSidebarShortcuts();
      scheduleRelayout();
    } catch {
      state.profileLoaded = true;
    }
  }

  async function loadProjects() {
    try {
      const data = await api('/api/workspace/projects');
      state.projects = Array.isArray(data.projects) ? data.projects : [];
      state.projectsLoaded = true;
      populateProjectSelects();
      renderProjects();
      renderDashboard();
      renderAnalyticsHub();
    } catch {
      state.projectsLoaded = true;
    }
  }

  async function loadEvents() {
    try {
      const today = seoulToday();
      const start = addDays(today, -60);
      const end = addDays(today, 180);
      const data = await api('/api/calendar/events?start=' + start + '&end=' + end);
      state.events = Array.isArray(data.events) ? data.events : [];
      state.eventsLoaded = true;
      document.dispatchEvent(new CustomEvent('komked:events-changed'));
      renderCalendarEnhancements();
      renderDashboard();
      renderTeamCollaboration();
    } catch {
      state.eventsLoaded = true;
    }
  }

  async function loadNotifications() {
    try {
      const data = await api('/api/workspace/notifications');
      state.notifications = Array.isArray(data.notifications) ? data.notifications : [];
      state.unreadNotifications = Number(data.unread || 0);
      state.notifsLoaded = true;
      renderNotifications();
      renderDashboard();
    } catch {
      state.notifsLoaded = true;
    }
  }

  async function loadAdminReceipts() {
    if (state.account?.role !== 'admin') return;
    try {
      const data = await api('/api/workspace/receipts/admin');
      state.adminReceipts = Array.isArray(data.receipts) ? data.receipts : [];
      renderFinanceEnhancements();
      renderAnalyticsHub();
    } catch {}
  }

  function populateProjectSelects() {
    const targets = [
      ['osTaskProjectFilter', '전체 프로젝트'],
      ['osCalProjectFilter', '전체 프로젝트'],
      ['osFinanceProjectFilter', '전체 프로젝트'],
      ['osTaskProjectSelect', '없음'],
      ['osEventProjectSelect', '없음'],
      ['osReceiptProject', '프로젝트 선택 안 함'],
      ['osMsgProjectSelect', '전체 소통'],
    ];
    for (const [id, placeholder] of targets) {
      const sel = $(id);
      if (!sel) continue;
      const cur = sel.value;
      sel.replaceChildren(new Option(placeholder, ''), ...state.projects.map(p => new Option(p.name, p.id)));
      if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    }
    const commFilter = $('osCommProjectFilter');
    if (commFilter) {
      const cur = commFilter.value;
      commFilter.replaceChildren(
        new Option('전체 공간', ''),
        new Option('고정 공지', '__pinned__'),
        new Option('북마크', '__bookmarked__'),
        ...state.projects.map(p => new Option('프로젝트 · ' + p.name, p.id)),
      );
      if ([...commFilter.options].some(o => o.value === cur)) commFilter.value = cur;
    }
    const route = currentRoute();
    const project = route.params.get('project');
    if (project && route.page === 'tasks') $('osTaskProjectFilter').value = project;
    if (project && route.page === 'finance') {
      $('osFinanceProjectFilter').value = project;
      if ($('addReceiptDialog').open) $('osReceiptProject').value = project;
      $('osFinanceProjectFilter').dispatchEvent(new Event('change'));
    }
  }

  function populateMemberFilters() {
    const people = state.roster.length ? state.roster : (window.komkedTaskState?.().people || []);
    for (const [id, placeholder] of [
      ['osTaskAssigneeFilter', '전체 담당자'],
      ['osCalAssigneeFilter', '전체 담당자'],
    ]) {
      const sel = $(id);
      if (!sel) continue;
      const cur = sel.value;
      sel.replaceChildren(new Option(placeholder, ''), ...people.map(p => new Option(p.display_name || p.username, p.id)));
      if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    }
  }

  // =========================================================================
  // 3. PROFILE & WORKING STATUS
  // =========================================================================
  async function updateWorkStatus(status, note) {
    state.profile.work_status = status;
    if (note !== undefined) state.profile.status_note = note;
    renderProfileUI();
    try {
      await api('/api/workspace/profile', { workStatus: status, statusNote: state.profile.status_note });
      const me = state.roster.find(m => m.id === state.account?.id);
      if (me) { me.work_status = status; me.status_note = state.profile.status_note; }
      renderTeamCollaboration();
      if ($('osMyStatusSaved')) $('osMyStatusSaved').textContent = '방금 저장됨';
      toast('근무 상태를 “' + (WORK_STATUS_MAP[status] || status) + '”로 변경했어요.');
    } catch {
      toast('근무 상태를 저장하지 못했어요.');
    }
  }

  function renderProfileUI() {
    const name = state.account?.displayName || state.account?.username || '내 계정';
    const roleKo = state.account?.role === 'admin' ? '관리자' : state.account?.role === 'leader' ? '리더' : '팀원';
    const canLead = ['admin', 'leader'].includes(state.account?.role);
    const status = state.profile.work_status || 'available';
    const statusLabel = WORK_STATUS_MAP[status] || '업무 가능';

    if ($('osHeaderUserName')) $('osHeaderUserName').textContent = name;
    if ($('osProfileFullName')) $('osProfileFullName').textContent = name;
    if ($('osProfileRole')) $('osProfileRole').textContent = (state.account?.username ? '@' + state.account.username + ' · ' : '') + roleKo;
    if ($('osHeaderStatusDot')) $('osHeaderStatusDot').dataset.workStatus = status;
    if ($('osDashStatusBadge')) $('osDashStatusBadge').textContent = statusLabel + (state.profile.status_note ? ' · ' + state.profile.status_note : '');
    if ($('osProfileOpenSettings')) $('osProfileOpenSettings').hidden = state.account?.role !== 'admin';
    if ($('osFinanceScopeTabs')) $('osFinanceScopeTabs').hidden = state.account?.role !== 'admin';
    if ($('osNewProjectBtn')) {
      $('osNewProjectBtn').hidden = !canLead;
    }
    window.komkedTopNav?.setAdmin(state.account?.role === 'admin');

    const quickStatus = $('osQuickStatusList');
    if (quickStatus) {
      quickStatus.replaceChildren(...WORK_STATUSES.map(([key, label]) => {
        const b = btn(label, 'os-pill-tab' + (status === key ? ' is-active' : ''));
        b.addEventListener('click', () => {
          $('osProfileMenu').hidden = true;
          void updateWorkStatus(key);
        });
        return b;
      }));
    }

    const chips = $('osWorkStatusChips');
    if (chips) {
      chips.replaceChildren(...WORK_STATUSES.map(([key, label]) => {
        const b = btn('', 'os-status-chip' + (status === key ? ' is-active' : ''));
        const dot = el('span', undefined, 'os-status-dot');
        dot.dataset.workStatus = key;
        b.append(dot, el('span', label));
        b.addEventListener('click', () => void updateWorkStatus(key));
        return b;
      }));
    }
    const noteInput = $('osWorkStatusNote');
    if (noteInput && document.activeElement !== noteInput) {
      noteInput.value = state.profile.status_note || '';
    }
    const memoBox = $('osQuickMemo');
    const savedMemo = state.profile.dashboard_prefs?.memo ?? loadLocal('komked-os-memo', '');
    if (memoBox && document.activeElement !== memoBox && memoBox.value !== savedMemo) {
      memoBox.value = savedMemo;
    }
    populateMemberFilters();
    applyPersonalDashboardPrefs();
  }

  $('osSaveStatusNoteBtn')?.addEventListener('click', () => {
    void updateWorkStatus(state.profile.work_status || 'available', $('osWorkStatusNote').value.trim());
  });

  let memoTimer;
  $('osQuickMemo')?.addEventListener('input', () => {
    const memo = $('osQuickMemo').value;
    saveLocal('komked-os-memo', memo);
    if ($('osMemoStatus')) $('osMemoStatus').textContent = '저장 중…';
    clearTimeout(memoTimer);
    memoTimer = setTimeout(async () => {
      state.profile.dashboard_prefs = { ...(state.profile.dashboard_prefs || {}), memo };
      try {
        await api('/api/workspace/profile', { dashboardPrefs: state.profile.dashboard_prefs });
        if ($('osMemoStatus')) $('osMemoStatus').textContent = '자동 저장됨';
      } catch {
        if ($('osMemoStatus')) $('osMemoStatus').textContent = '이 기기에 저장됨';
      }
    }, 650);
  });

  // =========================================================================
  // 4. PERSONALIZED DASHBOARD
  // =========================================================================
  const PERSONAL_CARDS = [
    ['schedule', '오늘의 일정 · 향후 7일 일정'],
    ['tasks', '내 업무 · 우선순위 업무'],
    ['messages', '팀 메시지 · 공지'],
    ['receipts', '영수증 검토함'],
    ['projects', '진행 중인 프로젝트'],
    ['memo', '개인 빠른 메모'],
  ];

  function applyPersonalDashboardPrefs() {
    const grid = $('osHomePanelsGrid');
    if (!grid) return;
    const prefs = state.profile.dashboard_prefs || {};
    const hiddenSet = new Set(Array.isArray(prefs.hiddenCards) ? prefs.hiddenCards : []);
    const order = Array.isArray(prefs.cardOrder) ? prefs.cardOrder : PERSONAL_CARDS.map(([id]) => id);
    const map = new Map([...grid.querySelectorAll('[data-personal-card]')].map(n => [n.dataset.personalCard, n]));
    for (const key of order) {
      const node = map.get(key);
      if (!node) continue;
      node.style.display = hiddenSet.has(key) ? 'none' : '';
      grid.append(node);
    }
  }

  $('osDashPersonalizeBtn')?.addEventListener('click', () => {
    const prefs = state.profile.dashboard_prefs || {};
    let order = Array.isArray(prefs.cardOrder) && prefs.cardOrder.length
      ? [...prefs.cardOrder] : PERSONAL_CARDS.map(([id]) => id);
    for (const [id] of PERSONAL_CARDS) if (!order.includes(id)) order.push(id);
    const hiddenSet = new Set(Array.isArray(prefs.hiddenCards) ? prefs.hiddenCards : []);
    const list = $('osDashPrefsList');

    function draw() {
      list.replaceChildren();
      order.forEach((id, idx) => {
        const label = PERSONAL_CARDS.find(([k]) => k === id)?.[1] || id;
        const row = el('div', undefined, 'os-check-item');
        const checkWrap = el('label', undefined, 'os-check-inline');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = !hiddenSet.has(id);
        cb.addEventListener('change', () => {
          if (cb.checked) hiddenSet.delete(id);
          else hiddenSet.add(id);
        });
        checkWrap.append(cb, el('span', label));
        const actions = el('div', undefined, 'os-inline-actions');
        const up = btn('↑', 'secondary os-small-btn');
        up.disabled = idx === 0;
        up.addEventListener('click', () => { [order[idx], order[idx - 1]] = [order[idx - 1], order[idx]]; draw(); });
        const down = btn('↓', 'secondary os-small-btn');
        down.disabled = idx === order.length - 1;
        down.addEventListener('click', () => { [order[idx], order[idx + 1]] = [order[idx + 1], order[idx]]; draw(); });
        actions.append(up, down);
        row.append(checkWrap, actions);
        list.append(row);
      });
    }
    draw();
    $('osDashPrefsReset').onclick = () => {
      order = PERSONAL_CARDS.map(([id]) => id);
      hiddenSet.clear();
      draw();
    };
    $('osDashPrefsSave').onclick = async () => {
      state.profile.dashboard_prefs = {
        ...(state.profile.dashboard_prefs || {}),
        cardOrder: order,
        hiddenCards: [...hiddenSet],
      };
      applyPersonalDashboardPrefs();
      $('dashPrefsDialog').close();
      await api('/api/workspace/profile', { dashboardPrefs: state.profile.dashboard_prefs }).catch(() => {});
      toast('내 대시보드 배치를 저장했어요.');
    };
    $('dashPrefsDialog').showModal();
  });

  function renderDashboard() {
    const today = seoulToday();
    const userName = state.account?.displayName || state.account?.username || '';
    const heading = $('osDashGreeting');
    if (heading && userName) heading.textContent = userName + '님의 업무 대시보드';
    if ($('osDashFullDate')) $('osDashFullDate').textContent = koFullDate.format(new Date());

    const allTasks = (window.komkedAllTasks?.() || []).filter(t => !t.deletedAt);
    const mine = taskSummary(allTasks.filter(t => taskMine(t, state.account?.id)), today);
    const dashboardData = state.dashboardScope === 'team' ? taskSummary(allTasks, today) : mine;
    const { open: myOpen, overdue, today: dueToday } = dashboardData;
    const recentCutoff = Date.now() - 48 * 3600 * 1000;
    const newlyAssigned = myOpen.filter(t => t.mine && (t.createdAt || 0) >= recentCutoff);
    const activeProjects = state.projects.filter(p => p.status === 'active' || p.status === 'planning');

    const setKpi = (id, val, alert = false) => {
      const node = $(id);
      if (!node) return;
      node.textContent = String(val);
      node.closest('.os-mini-kpi')?.classList.toggle('is-alert', alert && val > 0);
    };
    setKpi('osKpiOverdue', overdue.length, true);
    setKpi('osKpiDueToday', dueToday.length);
    setKpi('osKpiNewAssigned', newlyAssigned.length);
    setKpi('osKpiUnreadNotif', state.unreadNotifications, true);
    setKpi('osKpiActiveProjects', activeProjects.length);

    // Sidebar badges
    const myBadge = $('navMyTaskBadge');
    if (myBadge) { myBadge.textContent = String(mine.open.length); myBadge.hidden = mine.open.length === 0; }
    const teamOpenCount = allTasks.filter(t => !t.done && t.status !== 'done').length;
    const teamBadge = $('navTeamTaskBadge');
    if (teamBadge) { teamBadge.textContent = String(teamOpenCount); teamBadge.hidden = teamOpenCount === 0; }

    // High priority / requested tasks
    const prioBox = $('osDashPriorityTasks');
    if (prioBox) {
      const prioItems = myOpen
        .filter(t => ['urgent', 'high'].includes(t.priority) || (t.dueDate && t.dueDate <= today))
        .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 2) - (PRIORITY_ORDER[b.priority] ?? 2) || (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
      prioBox.replaceChildren();
      if (!prioItems.length) {
        prioBox.append(el('p', '긴급하거나 마감 임박한 업무가 없습니다.', 'workspace-empty'));
      } else {
        const displayed = prioItems.slice(0, Math.max(5, prioItems.filter(task => task.priority === 'urgent').length));
        for (const task of displayed) {
          const row = el('div', undefined, 'os-compact-row');
          const titleBtn = btn(task.title, 'text-link');
          titleBtn.addEventListener('click', () => openTaskModal(task));
          const badge = el('span', [PRIORITY_LABELS[task.priority] || '보통', task.dueDate, state.dashboardScope === 'team' ? task.assigneeName || task.assignee || '미배정' : ''].filter(Boolean).join(' · '), 'os-prio ' + (task.priority || 'normal'));
          row.append(titleBtn, badge);
          prioBox.append(row);
        }
        if (displayed.length < prioItems.length) prioBox.append(el('p', prioItems.length + '건 중 ' + displayed.length + '건 표시', 'workspace-meta'));
      }
    }

    // Upcoming 7-day events (merged native + snapshot)
    const upBox = $('osDashUpcoming');
    if (upBox) {
      const limitDay = addDays(today, 7);
      const upcoming = [];
      for (const ev of state.events) {
        if (ev.end_date >= today && ev.start_date <= limitDay) {
          upcoming.push({ date: ev.start_date, title: ev.title, tag: EVENT_TYPE_MAP[ev.event_type] || '팀 일정', ev });
        }
      }
      const calPayload = state.calendarState?.overviewPayload || window.komkedCalendarApi?.getState()?.overviewPayload;
      if (calPayload?.major?.status === 'ok') {
        for (const m of calPayload.major.events) {
          if (m.end >= today && m.start <= limitDay) {
            upcoming.push({ date: m.start, title: m.title, tag: '주요 일정' });
          }
        }
      }
      upcoming.sort((a, b) => a.date.localeCompare(b.date));
      upBox.replaceChildren();
      if (!upcoming.length) {
        upBox.append(el('p', '향후 7일 내 등록된 일정이 없습니다.', 'workspace-empty'));
      } else {
        for (const item of upcoming.slice(0, 5)) {
          const row = el('div', undefined, 'os-compact-row');
          const tBtn = btn(item.title, 'text-link');
          tBtn.addEventListener('click', () => item.ev ? openEventModal(item.ev) : nav('calendar?date=' + item.date));
          row.append(tBtn, el('span', item.date.slice(5) + ' · ' + item.tag, 'workspace-meta'));
          upBox.append(row);
        }
      }
    }

    // Active projects on dashboard
    const projBox = $('osDashProjects');
    if (projBox) {
      projBox.replaceChildren();
      if (!activeProjects.length) {
        projBox.append(el('p', '진행 중인 프로젝트가 없습니다. 새 프로젝트를 만들어 업무와 일정을 연결해 보세요.', 'workspace-empty'));
      } else {
        for (const p of activeProjects.slice(0, 4)) {
          const total = p.stats?.tasksTotal || 0;
          const done = p.stats?.tasksDone || 0;
          const pct = total ? Math.round((done / total) * 100) : 0;
          const row = el('div', undefined, 'os-compact-row');
          const left = el('div');
          const linkBtn = btn(p.name, 'text-link');
          linkBtn.addEventListener('click', () => { state.activeProjectId = p.id; nav('projects'); });
          left.append(linkBtn, el('div', '업무 ' + done + '/' + total + ' 완료 · ' + (p.end_date ? '~' + p.end_date : '기간 미정'), 'workspace-meta'));
          row.append(left, el('span', pct + '%', 'pill info'));
          projBox.append(row);
        }
      }
    }
  }

  for (const button of all('[data-dashboard-scope]')) button.onclick = () => {
    state.dashboardScope = button.dataset.dashboardScope;
    $('osHomeTasksLink').dataset.go = 'tasks?scope=' + state.dashboardScope;
    for (const control of all('[data-dashboard-scope]')) control.setAttribute('aria-pressed', String(control === button));
    renderDashboard();
    document.dispatchEvent(new Event('komked:dashboard-scope'));
  };

  // =========================================================================
  // 5. UPGRADED TASK BOARD (5-COL KANBAN, LIST, BULK EDIT, DETAIL, COMMENTS)
  // =========================================================================
  function getFilteredTasks() {
    const today = seoulToday();
    const allItems = window.komkedAllTasks?.() || [];
    const q = ($('osTaskSearch')?.value || '').trim().toLowerCase();
    const prio = $('osTaskPriorityFilter')?.value || '';
    const proj = $('osTaskProjectFilter')?.value || '';
    const assignee = $('osTaskAssigneeFilter')?.value || '';
    const stage = $('osTaskStageFilter').value;
    const dueFilter = $('osTaskDueFilter').value;

    return allItems.filter(task => {
      const isDeleted = Boolean(task.deletedAt);
      if (state.taskScope === 'trash') {
        if (!isDeleted) return false;
      } else {
        if (isDeleted) return false;
      }
      if (state.taskScope === 'mine') {
        if (!taskMine(task, state.account?.id) || !taskOpen(task)) return false;
      } else if (state.taskScope === 'overdue') {
        if (task.done || task.status === 'done' || !task.dueDate || task.dueDate >= today) return false;
      } else if (state.taskScope === 'done') {
        if (!task.done && task.status !== 'done') return false;
      }
      if (state.taskDateFilter === 'overdue' && (!taskOpen(task) || !task.dueDate || task.dueDate >= today)) return false;
      if (state.taskDateFilter && state.taskDateFilter !== 'overdue' && (!taskOpen(task) || task.dueDate !== state.taskDateFilter)) return false;
      if (prio && (task.priority || 'normal') !== prio) return false;
      if (proj && task.projectId !== proj) return false;
      if (assignee && task.assigneeId !== assignee) return false;
      if (stage && (task.status || (task.done ? 'done' : 'todo')) !== stage) return false;
      if (dueFilter && task.dueDate !== dueFilter) return false;
      if (q && ![task.title, task.description, task.assigneeName, task.area, projectNameById(task.projectId)].some(v => String(v || '').toLowerCase().includes(q))) {
        return false;
      }
      return true;
    });
  }

  let openedTaskLink = '';
  function followTaskLink() {
    const route = currentRoute();
    const id = route.params.get('task');
    if (route.page !== 'tasks' || !id) { openedTaskLink = ''; return; }
    if (openedTaskLink === location.hash) return;
    const owner = route.params.get('owner');
    const task = (window.komkedAllTasks?.() || []).find(item => item.id === id && (!owner || item.ownerId === owner));
    if (!task) return;
    openedTaskLink = location.hash;
    void openTaskModal(task);
  }

  function taskKey(t) {
    return (t.ownerId || '') + '::' + t.id;
  }

  function updateBulkBar() {
    const bar = $('osTaskBulkBar');
    if (!bar) return;
    const count = state.selectedTaskKeys.size;
    bar.hidden = count === 0;
    if ($('osBulkCount')) $('osBulkCount').textContent = count + '건 선택됨';
  }

  const taskFilterIds = { q: 'osTaskSearch', priority: 'osTaskPriorityFilter', project: 'osTaskProjectFilter', assignee: 'osTaskAssigneeFilter', stage: 'osTaskStageFilter', deadline: 'osTaskDueFilter' };
  function saveTaskRoute() {
    const params = new URLSearchParams({ scope: state.taskScope, layout: state.taskView });
    if (state.taskDateFilter === 'overdue') params.set('view', 'overdue');
    else if (state.taskDateFilter) params.set('due', state.taskDateFilter);
    for (const [name, id] of Object.entries(taskFilterIds)) if ($(id).value) params.set(name, $(id).value);
    history.replaceState(history.state, '', '#tasks?' + params);
  }

  async function quickChangeTaskStatus(task, nextStatus) {
    if (!canEditTask(task)) return toast('담당자 또는 관리자만 업무 상태를 바꿀 수 있습니다.');
    try {
      await api('/api/workspace/tasks', { id: task.id, ownerId: task.ownerId, status: nextStatus, done: nextStatus === 'done' });
      await window.komkedRefreshTasks?.(state.taskScope === 'trash');
      toast('업무 상태를 “' + (TASK_STATUS_MAP[nextStatus] || nextStatus) + '”로 변경했어요.');
    } catch {
      toast('업무 상태를 변경하지 못했어요.');
    }
  }

  function canEditTask(task) {
    const account = state.account || window.komkedTaskState?.().account;
    const id = account?.id;
    return Boolean(account?.role === 'admin' || id &&
      (task.ownerId === id || task.assigneeId === id || task.coAssignees?.includes(id)));
  }

  function buildTaskCard(task, today) {
    const isDone = task.done || task.status === 'done';
    const isOverdue = !isDone && task.dueDate && task.dueDate < today;
    const card = el('article', undefined, 'os-task-card' + (isDone ? ' is-done' : '') + (isOverdue ? ' is-overdue' : ''));
    card.draggable = !task.deletedAt && canEditTask(task);
    card.addEventListener('dragstart', e => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', taskKey(task));
    });

    const top = el('div', undefined, 'os-task-card-top');
    const title = btn(task.title, 'os-task-card-title text-link');
    title.addEventListener('click', event => { event.stopPropagation(); void openTaskModal(task); });
    const prio = el('span', PRIORITY_LABELS[task.priority || 'normal'] || '보통', 'os-prio ' + (task.priority || 'normal'));
    top.append(title, prio);
    card.append(top);

    const badges = el('div', undefined, 'os-task-badges');
    badges.append(el('span', task.assigneeName || task.assignee || '팀 공통', 'workspace-meta'));
    if (task.dueDate) {
      badges.append(el('span', (isOverdue ? '기한 초과 · ' : '') + task.dueDate, isOverdue ? 'pill high' : 'workspace-meta'));
    }
    const pName = projectNameById(task.projectId);
    if (pName) badges.append(el('span', pName, 'pill info'));
    if (task.estimatedHours) badges.append(el('span', task.estimatedHours + 'h', 'workspace-meta'));
    card.append(badges);

    if (Array.isArray(task.checklist) && task.checklist.length) {
      const doneCnt = task.checklist.filter(c => c.done).length;
      const pct = Math.round((doneCnt / task.checklist.length) * 100);
      const bar = el('div', undefined, 'os-progress-bar');
      const fill = el('i');
      fill.style.width = pct + '%';
      bar.append(fill);
      card.append(el('span', '체크리스트 ' + doneCnt + '/' + task.checklist.length + ' (' + pct + '%)', 'workspace-meta'), bar);
    }

    card.addEventListener('click', () => openTaskModal(task));
    return card;
  }

  function renderTaskWorkspace() {
    const container = $('osTaskWorkspace');
    if (!container) return;
    const today = seoulToday();
    const list = getFilteredTasks();
    container.replaceChildren();
    updateBulkBar();

    if ($('osTasksHeading')) {
      $('osTasksHeading').textContent = state.taskScope === 'mine' ? '내 업무' : state.taskScope === 'trash' ? '업무 휴지통' : '전체 업무 보드';
    }

    if (!list.length) {
      const emptyMsg = state.taskScope === 'trash' ? '휴지통에 삭제된 업무가 없습니다.'
        : state.taskScope === 'overdue' ? '마감일이 지난 업무가 없습니다.'
        : '조건에 맞는 업무가 없습니다. 상단의 “+ 업무 추가”로 새 업무를 등록해 보세요.';
      container.append(el('p', emptyMsg, 'workspace-empty'));
      return;
    }

    if (state.taskView === 'kanban' && state.taskScope !== 'trash') {
      const board = el('div', undefined, 'os-kanban-grid');
      for (const [statusKey, statusLabel] of TASK_STATUSES) {
        const col = el('section', undefined, 'os-kanban-col');
        col.dataset.statusCol = statusKey;
        const items = list.filter(t => (t.status || (t.done ? 'done' : 'todo')) === statusKey);
        const head = el('div', undefined, 'os-kanban-col-head');
        head.append(el('h3', statusLabel), el('span', String(items.length), 'pill normal'));
        col.append(head);

        col.addEventListener('dragover', e => { e.preventDefault(); col.classList.add('is-drop-over'); });
        col.addEventListener('dragleave', () => col.classList.remove('is-drop-over'));
        col.addEventListener('drop', e => {
          e.preventDefault();
          col.classList.remove('is-drop-over');
          const draggedKey = e.dataTransfer.getData('text/plain');
          const match = list.find(t => taskKey(t) === draggedKey);
          if (match && (match.status || 'todo') !== statusKey) {
            void quickChangeTaskStatus(match, statusKey);
          }
        });

        for (const task of items) col.append(buildTaskCard(task, today));
        if (!items.length) col.append(el('p', '비어 있음', 'workspace-empty'));
        board.append(col);
      }
      container.append(board);
      return;
    }

    if (state.taskView === 'assignee' || state.taskView === 'project') {
      const groups = new Map();
      for (const task of list) {
        const key = state.taskView === 'assignee'
          ? (task.assigneeName || task.assignee || '팀 공통')
          : (projectNameById(task.projectId) || '프로젝트 미지정');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(task);
      }
      const wrap = el('div', undefined, 'os-analytics-hub');
      for (const [groupName, items] of groups) {
        const box = el('section', undefined, 'os-analytics-box');
        box.append(el('h3', groupName + ' (' + items.length + '건)'));
        for (const task of items) box.append(buildTaskCard(task, today));
        wrap.append(box);
      }
      container.append(wrap);
      return;
    }

    // List View with Multi-select Bulk Operations
    const wrap = el('div', undefined, 'os-task-table-wrap');
    const table = el('table', undefined, 'os-task-table');
    const thead = el('thead');
    const hrow = el('tr');
    for (const colLabel of ['선택', '업무 제목', '상태', '우선순위', '담당자', '프로젝트', '마감일', '관리']) {
      hrow.append(el('th', colLabel));
    }
    thead.append(hrow);
    const tbody = el('tbody');
    for (const task of list) {
      const tr = el('tr');
      const tdSel = el('td');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.setAttribute('aria-label', task.title + ' 선택');
      cb.disabled = !canEditTask(task);
      const k = taskKey(task);
      cb.checked = state.selectedTaskKeys.has(k);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedTaskKeys.add(k);
        else state.selectedTaskKeys.delete(k);
        updateBulkBar();
      });
      tdSel.append(cb);

      const tdTitle = el('td');
      const openBtn = btn(task.title, 'text-link');
      openBtn.addEventListener('click', () => openTaskModal(task));
      tdTitle.append(openBtn);

      const tdStatus = el('td');
      const statusSel = el('select');
      for (const [sk, sl] of TASK_STATUSES) statusSel.append(new Option(sl, sk));
      statusSel.value = task.status || (task.done ? 'done' : 'todo');
      statusSel.setAttribute('aria-label', task.title + ' 상태');
      statusSel.disabled = Boolean(task.deletedAt) || !canEditTask(task);
      statusSel.addEventListener('change', () => void quickChangeTaskStatus(task, statusSel.value));
      tdStatus.append(statusSel);

      const tdPrio = el('td');
      tdPrio.append(el('span', PRIORITY_LABELS[task.priority || 'normal'] || '보통', 'os-prio ' + (task.priority || 'normal')));

      const tdAssignee = el('td', task.assigneeName || task.assignee || '팀 공통');
      const tdProj = el('td', projectNameById(task.projectId) || '—');
      const tdDue = el('td', task.dueDate || '—');
      const tdAct = el('td');
      if (task.deletedAt) {
        const restore = btn('복원', 'secondary os-small-btn');
        restore.addEventListener('click', async () => {
          await api('/api/workspace/tasks', { id: task.id, ownerId: task.ownerId, deleted: false });
          await window.komkedRefreshTasks?.(true);
          toast('업무를 복원했어요.');
        });
        tdAct.append(restore);
      } else {
        const edit = btn('상세', 'secondary os-small-btn');
        edit.addEventListener('click', () => openTaskModal(task));
        tdAct.append(edit);
      }
      tr.append(tdSel, tdTitle, tdStatus, tdPrio, tdAssignee, tdProj, tdDue, tdAct);
      for (const [cell, label] of [[tdStatus, '상태'], [tdPrio, '우선순위'], [tdAssignee, '담당'], [tdProj, '프로젝트'], [tdDue, '마감']]) cell.dataset.label = label;
      tbody.append(tr);
    }
    table.append(thead, tbody);
    wrap.append(table);
    container.append(wrap);
  }

  for (const tab of all('[data-task-scope]')) {
    tab.addEventListener('click', async () => {
      state.taskScope = tab.dataset.taskScope;
      state.taskDateFilter = '';
      if (state.taskScope === 'done' || state.taskScope === 'trash') $('osTaskStageFilter').value = '';
      for (const t of all('[data-task-scope]')) t.classList.toggle('is-active', t === tab);
      state.selectedTaskKeys.clear();
      if (state.taskScope === 'trash') await window.komkedRefreshTasks?.(true);
      saveTaskRoute();
      renderTaskWorkspace();
    });
  }
  for (const tab of all('[data-task-view]')) {
    tab.addEventListener('click', () => {
      state.taskView = tab.dataset.taskView;
      saveTaskRoute();
      for (const t of all('[data-task-view]')) t.classList.toggle('is-active', t === tab);
      renderTaskWorkspace();
    });
  }
  for (const id of Object.values(taskFilterIds)) {
    $(id)?.addEventListener('input', () => { saveTaskRoute(); renderTaskWorkspace(); });
  }
  $('osTaskQuickForm')?.addEventListener('submit', event => {
    event.preventDefault();
    const title = event.currentTarget.elements.title.value.trim();
    if (title) void openTaskModal(null, { title });
  });

  $('osBulkClearBtn')?.addEventListener('click', () => { state.selectedTaskKeys.clear(); renderTaskWorkspace(); });
  $('osBulkApplyBtn')?.addEventListener('click', async () => {
    const status = $('osBulkStatus').value || undefined;
    const priority = $('osBulkPriority').value || undefined;
    if (!status && !priority) { toast('변경할 상태나 우선순위를 선택하세요.'); return; }
    const items = [...state.selectedTaskKeys].map(k => { const [ownerId, id] = k.split('::'); return { ownerId, id }; });
    await api('/api/workspace/tasks/bulk', { items, status, priority });
    state.selectedTaskKeys.clear();
    $('osBulkStatus').value = '';
    $('osBulkPriority').value = '';
    await window.komkedRefreshTasks?.(state.taskScope === 'trash');
    toast(items.length + '건의 업무를 일괄 수정했어요.');
  });
  $('osBulkDeleteBtn')?.addEventListener('click', async () => {
    const items = [...state.selectedTaskKeys].map(k => { const [ownerId, id] = k.split('::'); return { ownerId, id }; });
    await api('/api/workspace/tasks/bulk', { items, deleted: true });
    state.selectedTaskKeys.clear();
    await window.komkedRefreshTasks?.(false);
    toast(items.length + '건을 휴지통으로 이동했어요.');
  });

  // Override default "#addTaskButton" click cleanly to launch rich Task Modal!
  const addTaskBtn = $('addTaskButton');
  if (addTaskBtn) {
    const replacement = addTaskBtn.cloneNode(true);
    addTaskBtn.replaceWith(replacement);
    replacement.addEventListener('click', () => openTaskModal(null));
  }

  function renderModalChecklist() {
    const box = $('osChecklistItems');
    if (!box) return;
    const total = state.modalChecklist.length;
    const done = state.modalChecklist.filter(c => c.done).length;
    if ($('osChecklistPct')) $('osChecklistPct').textContent = total ? done + '/' + total + ' (' + Math.round((done / total) * 100) + '%)' : '';
    box.replaceChildren(...state.modalChecklist.map((item, idx) => {
      const row = el('div', undefined, 'os-check-item');
      const wrap = el('label', undefined, 'os-check-inline');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = item.done;
      cb.addEventListener('change', () => { item.done = cb.checked; renderModalChecklist(); });
      wrap.append(cb, el('span', item.text));
      const del = btn('삭제', 'secondary os-small-btn');
      del.addEventListener('click', () => { state.modalChecklist.splice(idx, 1); renderModalChecklist(); });
      row.append(wrap, del);
      return row;
    }));
  }

  function renderModalLinks() {
    const box = $('osTaskLinks');
    if (!box) return;
    box.replaceChildren(...state.modalLinks.map((item, idx) => {
      const row = el('div', undefined, 'os-check-item');
      const a = el('a', item.label || item.url, 'text-link');
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const del = btn('삭제', 'secondary os-small-btn');
      del.addEventListener('click', () => { state.modalLinks.splice(idx, 1); renderModalLinks(); });
      row.append(a, del);
      return row;
    }));
  }

  $('osChecklistAddBtn')?.addEventListener('click', () => {
    const input = $('osChecklistInput');
    const text = input.value.trim();
    if (!text) return;
    state.modalChecklist.push({ id: crypto.randomUUID(), text, done: false });
    input.value = '';
    renderModalChecklist();
  });

  $('osTaskLinkAddBtn')?.addEventListener('click', () => {
    const label = $('osTaskLinkLabel').value.trim();
    const url = $('osTaskLinkUrl').value.trim();
    if (!/^https?:\/\//i.test(url)) { toast('https:// 또는 http://로 시작하는 주소를 입력해 주세요.'); return; }
    state.modalLinks.push({ label: label || url, url });
    $('osTaskLinkLabel').value = '';
    $('osTaskLinkUrl').value = '';
    renderModalLinks();
  });

  async function openTaskModal(task, defaults = {}) {
    const dialog = $('taskDetailDialog');
    const form = $('osTaskForm');
    form.reset();
    $('osTaskFormError').textContent = '';

    const assigneeSel = $('osTaskAssigneeSelect');
    const people = state.roster.length ? state.roster : (window.komkedTaskState?.().people || []);
    assigneeSel.replaceChildren(new Option('팀 공통', ''), ...people.map(p => new Option(p.display_name || p.username, p.id)));
    populateProjectSelects();

    const isEdit = Boolean(task);
    const canEdit = !isEdit || canEditTask(task);
    $('taskDetailTitle').textContent = isEdit ? canEdit ? '업무 상세 · 수정' : '업무 상세 · 조회 전용' : '새 업무 추가';
    for (const fieldset of form.querySelectorAll('fieldset')) fieldset.disabled = !canEdit;
    form.querySelector('[type="submit"]').hidden = !canEdit;
    form.elements.id.value = task?.id || '';
    form.elements.ownerId.value = task?.ownerId || state.account?.id || '';
    form.elements.title.value = task?.title || defaults.title || '';
    form.elements.description.value = task?.description || defaults.description || '';
    form.elements.status.value = task?.status || (task?.done ? 'done' : 'todo');
    form.elements.priority.value = task?.priority || defaults.priority || 'normal';
    form.elements.area.value = task?.area || defaults.area || '운영';
    form.elements.assigneeId.value = task?.assigneeId || defaults.assigneeId || state.account?.id || '';
    form.elements.projectId.value = task?.projectId || defaults.projectId || '';
    form.elements.recurrence.value = task?.recurrence || 'none';
    form.elements.startDate.value = task?.startDate || '';
    form.elements.dueDate.value = task?.dueDate || defaults.dueDate || seoulToday();
    form.elements.estimatedHours.value = task?.estimatedHours ?? '';
    form.elements.actualHours.value = task?.actualHours ?? '';

    state.modalChecklist = Array.isArray(task?.checklist) ? structuredClone(task.checklist) : [];
    state.modalLinks = Array.isArray(task?.links) ? structuredClone(task.links) : [];
    renderModalChecklist();
    renderModalLinks();

    $('osTaskDuplicateBtn').hidden = !isEdit;
    const canDelete = canEdit && (!task || state.account?.role === 'admin' || [task.ownerId, task.assigneeId].includes(state.account?.id));
    $('osTaskDeleteBtn').hidden = !isEdit || !canDelete || Boolean(task?.deletedAt);
    $('osTaskRestoreBtn').hidden = !isEdit || !canDelete || !task?.deletedAt;
    $('osTaskCollabSection').hidden = !isEdit;

    if (isEdit) {
      const hList = $('osTaskHistoryList');
      const history = Array.isArray(task.history) ? task.history : [];
      hList.replaceChildren(...(history.length
        ? history.slice().reverse().map(h => el('li', (h.actor || '') + ' · ' + h.action + (h.at ? ' (' + koShortDate.format(new Date(h.at)) + ')' : '')))
        : [el('li', '기록된 변경 이력이 없습니다.')]));

      const cList = $('osTaskCommentsList');
      cList.replaceChildren(el('li', '댓글을 불러오는 중…', 'workspace-empty'));
      void api('/api/workspace/tasks/comments?ownerId=' + encodeURIComponent(task.ownerId) + '&id=' + encodeURIComponent(task.id))
        .then(data => {
          const items = data.comments || [];
          cList.replaceChildren(...(items.length
            ? items.map(c => {
              const li = el('li');
              li.append(el('div', c.author_name + ' · ' + koShortDate.format(new Date(c.created_at)), 'workspace-meta'), el('p', c.body, 'workspace-body'));
              return li;
            })
            : [el('li', '첫 댓글을 남겨 팀원과 논의해 보세요.', 'workspace-empty')]));
        }).catch(() => { cList.replaceChildren(el('li', '댓글을 불러오지 못했어요.', 'workspace-empty')); });
    }
    dialog.showModal();
  }

  $('osTaskForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = $('osTaskForm');
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled || submit.hidden) return;
    const isNew = !form.elements.id.value;
    const id = form.elements.id.value || ('komked-personal-task:' + crypto.randomUUID());
    const ownerId = form.elements.ownerId.value || state.account?.id;
    const assigneeId = form.elements.assigneeId.value || null;
    const assignee = assigneeId ? memberNameById(assigneeId) : '팀 공통';
    const est = form.elements.estimatedHours.value !== '' ? Number(form.elements.estimatedHours.value) : null;
    const act = form.elements.actualHours.value !== '' ? Number(form.elements.actualHours.value) : null;
    const status = form.elements.status.value;

    const payload = {
      id,
      ownerId,
      done: status === 'done',
      task: {
        id,
        title: form.elements.title.value.trim(),
        description: form.elements.description.value.trim(),
        status,
        priority: form.elements.priority.value,
        area: form.elements.area.value,
        assignee,
        assigneeId,
        projectId: form.elements.projectId.value || null,
        recurrence: form.elements.recurrence.value,
        startDate: form.elements.startDate.value,
        dueDate: form.elements.dueDate.value,
        estimatedHours: est,
        actualHours: act,
        checklist: state.modalChecklist,
        links: state.modalLinks,
        createdAt: Date.now(),
      },
    };
    submit.disabled = true;
    $('osTaskFormError').textContent = '';
    try {
      await api('/api/workspace/tasks', payload);
      $('osTaskQuickForm').reset();
      $('taskDetailDialog').close();
      await window.komkedRefreshTasks?.(false);
      void loadProjects();
      toast(isNew ? '새 업무를 등록했어요.' : '업무를 저장했어요.');
    } catch {
      $('osTaskFormError').textContent = '업무를 저장하지 못했어요. 필수 항목과 연결 상태를 확인해 주세요.';
    } finally {
      submit.disabled = false;
    }
  });

  $('osTaskDuplicateBtn')?.addEventListener('click', () => {
    const form = $('osTaskForm');
    form.elements.id.value = '';
    for (const fieldset of form.querySelectorAll('fieldset')) fieldset.disabled = false;
    form.querySelector('[type="submit"]').hidden = false;
    form.elements.ownerId.value = state.account?.id || '';
    form.elements.title.value = form.elements.title.value + ' (복사본)';
    $('taskDetailTitle').textContent = '업무 복제 · 새 업무 등록';
    $('osTaskDuplicateBtn').hidden = true;
    $('osTaskDeleteBtn').hidden = true;
    $('osTaskCollabSection').hidden = true;
    toast('복제본을 준비했어요. 내용을 수정한 뒤 저장하세요.');
  });

  $('osTaskDeleteBtn')?.addEventListener('click', async () => {
    const form = $('osTaskForm');
    await api('/api/workspace/tasks', { id: form.elements.id.value, ownerId: form.elements.ownerId.value, deleted: true });
    $('taskDetailDialog').close();
    await window.komkedRefreshTasks?.(false);
    toast('업무를 휴지통으로 옮겼어요.');
  });

  $('osTaskRestoreBtn')?.addEventListener('click', async () => {
    const form = $('osTaskForm');
    await api('/api/workspace/tasks', { id: form.elements.id.value, ownerId: form.elements.ownerId.value, deleted: false });
    $('taskDetailDialog').close();
    await window.komkedRefreshTasks?.(true);
    toast('업무를 복원했어요.');
  });

  $('osTaskCommentForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = $('osTaskForm');
    const input = $('osTaskCommentInput');
    const body = input.value.trim();
    if (!body) return;
    try {
      const { comment } = await api('/api/workspace/tasks/comments', {
        ownerId: form.elements.ownerId.value,
        id: form.elements.id.value,
        body,
      });
      input.value = '';
      const li = el('li');
      li.append(el('div', comment.author_name + ' · 방금', 'workspace-meta'), el('p', comment.body, 'workspace-body'));
      const list = $('osTaskCommentsList');
      if (list.firstElementChild?.classList.contains('workspace-empty')) list.replaceChildren();
      list.append(li);
      toast('업무 댓글을 등록했어요.');
    } catch {
      toast('댓글을 등록하지 못했어요.');
    }
  });

  // =========================================================================
  // 6. UPGRADED TEAM CALENDAR (5 VIEWS, NATIVE CRUD, CONFLICTS, SYNC CLARITY)
  // =========================================================================
  function expandEventsForDate(date) {
    const assigneeFilter = $('osCalAssigneeFilter')?.value || '';
    const projectFilter = $('osCalProjectFilter')?.value || '';
    const searchQ = ($('calendarSearch')?.value || '').trim().toLowerCase();
    return state.events.filter(ev => {
      if (date < ev.start_date || date > ev.end_date) return false;
      if (assigneeFilter && !(Array.isArray(ev.assignee_ids) && ev.assignee_ids.includes(assigneeFilter))) return false;
      if (projectFilter && ev.project_id !== projectFilter) return false;
      if (searchQ && ![ev.title, ev.description, ev.location].some(v => String(v || '').toLowerCase().includes(searchQ))) return false;
      return true;
    }).map(ev => ({
      ...ev,
      assigneeLabel: (ev.assignee_ids || []).map(memberNameById).filter(Boolean).join(', ') || '팀 공통',
    }));
  }

  window.komkedNativeEventsOn = date => expandEventsForDate(date);

  function findDayConflicts(events) {
    const timed = events.filter(e => !e.all_day && e.start_time && e.end_time);
    const conflictIds = new Set();
    for (let i = 0; i < timed.length; i++) {
      for (let j = i + 1; j < timed.length; j++) {
        if (timed[i].start_time < timed[j].end_time && timed[j].start_time < timed[i].end_time) {
          conflictIds.add(timed[i].id);
          conflictIds.add(timed[j].id);
        }
      }
    }
    return conflictIds;
  }

  function drawCalendarItems(container, day, items) {
    const conflicts = findDayConflicts(items.flatMap(item => item.nativeEvent ? [item.nativeEvent] : []));
    const sources = { major: '공식 일정', project: '프로젝트', daily: '개인 일정', task: '업무 마감', holiday: '공휴일' };
    for (const item of [...items].sort((a, b) => (a.nativeEvent?.start_time || '').localeCompare(b.nativeEvent?.start_time || ''))) {
      const chip = item.nativeEvent || item.task ? btn(item.title, 'os-event-chip') : el('div', item.title, 'os-event-chip');
      chip.append(el('span', [item.nativeEvent ? '웹앱 등록' : sources[item.source], item.label,
        conflicts.has(item.nativeEvent?.id) ? '시간 충돌' : ''].filter(Boolean).join(' · '), 'workspace-meta'));
      if (item.nativeEvent) chip.onclick = () => openEventModal(item.nativeEvent);
      else if (item.task) chip.onclick = () => nav('tasks?scope=team&due=' + day);
      container.append(chip);
    }
  }

  function renderCalendarEnhancements() {
    const cal = window.komkedCalendarApi?.getState();
    const selected = cal?.selected || seoulToday();
    const syncBar = $('osCalSyncBar');
    const syncInfo = $('osCalSyncInfo');
    if (syncBar && syncInfo) {
      const payload = cal?.data;
      const err = payload?.daily?.status === 'error' || payload?.major?.status === 'error';
      syncBar.classList.toggle('is-error', Boolean(err));
      if (err) {
        syncInfo.textContent = 'Google Sheets 일정을 불러오지 못했습니다. 웹앱에 등록한 일정은 계속 확인할 수 있습니다.';
      } else if (payload?.syncedAt) {
        const sTime = koShortDate.format(new Date(payload.syncedAt)) + ' ' + koTime.format(new Date(payload.syncedAt));
        const fTime = payload.fetchedAt ? koTime.format(new Date(payload.fetchedAt)) : '';
        syncInfo.textContent = 'Google Sheets 원본 동기화: ' + sTime + ' KST' + (fTime ? ' · 이 화면 마지막 조회: ' + fTime + ' (30분 주기 자동 조회)' : '');
      } else {
        syncInfo.textContent = '일정 동기화 정보를 불러오는 중…';
      }
    }

    // Native day events inside right day-agenda panel
    const nativeBox = $('osNativeDayEvents');
    if (nativeBox) {
      const dayEvents = expandEventsForDate(selected);
      const conflicts = findDayConflicts(dayEvents);
      nativeBox.replaceChildren();
      if (dayEvents.length) {
        const head = el('div', '웹앱 등록 팀 일정 (' + dayEvents.length + '건)', 'os-subpanel-title');
        nativeBox.append(head);
        for (const ev of dayEvents) {
          const chip = el('div', undefined, 'os-event-chip');
          chip.dataset.color = ev.color || 'cobalt';
          const top = el('div', undefined, 'os-inline-actions');
          top.append(el('strong', ev.title));
          if (conflicts.has(ev.id)) top.append(el('span', '시간 충돌', 'os-conflict-pill'));
          const meta = [ev.all_day ? '종일' : (ev.start_time + '~' + ev.end_time), ev.location, ev.assigneeLabel, projectNameById(ev.project_id)].filter(Boolean).join(' · ');
          chip.append(top, el('span', meta, 'workspace-meta'));
          chip.addEventListener('click', () => openEventModal(ev));
          nativeBox.append(chip);
        }
      }
    }

    // Alternate Views (Week / Day / List / Team)
    const altWrap = $('osCalendarAltView');
    const monthWrap = $('osCalendarMonthWrap');
    if (!altWrap || !monthWrap) return;
    if (state.calView === 'month') {
      altWrap.hidden = true;
      monthWrap.hidden = false;
      return;
    }
    altWrap.hidden = false;
    monthWrap.hidden = true;
    altWrap.replaceChildren();

    const today = seoulToday();
    if (state.calView === 'week') {
      const base = new Date(selected + 'T00:00:00Z');
      const startOffset = -base.getUTCDay();
      const grid = el('div', undefined, 'os-week-grid');
      for (let i = 0; i < 7; i++) {
        const day = addDays(selected, startOffset + i);
        const col = el('div', undefined, 'os-week-col' + (day === today ? ' is-today' : ''));
        const head = el('div', undefined, 'os-kanban-col-head');
        head.append(el('strong', koShortDate.format(new Date(day + 'T00:00:00+09:00'))));
        const addBtn = btn('+', 'secondary os-small-btn');
        addBtn.addEventListener('click', () => openEventModal(null, { startDate: day, endDate: day }));
        head.append(addBtn);
        col.append(head);
        const items = window.komkedCalendarApi?.itemsOn(day) || [];
        drawCalendarItems(col, day, items);
        if (!items.length) col.append(el('span', '표시할 일정 없음', 'workspace-meta'));
        grid.append(col);
      }
      altWrap.append(grid);
    } else if (state.calView === 'day') {
      const items = window.komkedCalendarApi?.itemsOn(selected) || [];
      const head = el('div', undefined, 'panel-head');
      head.append(el('h2', koFullDate.format(new Date(selected + 'T00:00:00+09:00'))));
      const addB = btn('+ 이 날짜에 일정 추가', 'primary os-small-btn');
      addB.addEventListener('click', () => openEventModal(null, { startDate: selected, endDate: selected }));
      head.append(addB);
      altWrap.append(head);
      if (!items.length) altWrap.append(el('p', '이 날짜에 표시할 일정이 없습니다.', 'workspace-empty'));
      drawCalendarItems(altWrap, selected, items);
    } else if (state.calView === 'list') {
      const month = selected.slice(0, 7);
      const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
      altWrap.append(el('h2', month + ' 일정 목록'));
      let displayed = 0;
      for (let i = 1; i <= count; i++) {
        const day = month + '-' + String(i).padStart(2, '0');
        const items = window.komkedCalendarApi?.itemsOn(day) || [];
        if (!items.length) continue;
        displayed += items.length;
        altWrap.append(el('h3', koShortDate.format(new Date(day + 'T00:00:00+09:00'))));
        drawCalendarItems(altWrap, day, items);
      }
      if (!displayed) altWrap.append(el('p', '이 달에 표시할 일정이 없습니다.', 'workspace-empty'));
    } else if (state.calView === 'team') {
      altWrap.append(el('h2', '팀원별 예정 일정 (' + selected.slice(0, 7) + ')'));
      const wrap = el('div', undefined, 'os-analytics-hub');
      for (const person of state.roster) {
        const box = el('div', undefined, 'os-analytics-box');
        const pEvs = state.events.filter(ev => Array.isArray(ev.assignee_ids) && ev.assignee_ids.includes(person.id));
        box.append(el('h3', (person.display_name || person.username) + ' (' + pEvs.length + '건)'));
        if (!pEvs.length) box.append(el('p', '배정된 일정 없음', 'workspace-empty'));
        for (const ev of pEvs.slice(0, 6)) {
          const r = el('div', undefined, 'os-compact-row');
          const b = btn(ev.title, 'text-link');
          b.addEventListener('click', () => openEventModal(ev));
          r.append(b, el('span', ev.start_date, 'workspace-meta'));
          box.append(r);
        }
        wrap.append(box);
      }
      altWrap.append(wrap);
    }
  }

  for (const tab of all('[data-cal-view]')) {
    tab.addEventListener('click', () => {
      state.calView = tab.dataset.calView;
      for (const t of all('[data-cal-view]')) t.classList.toggle('is-active', t === tab);
      renderCalendarEnhancements();
    });
  }
  $('osCalRetryBtn')?.addEventListener('click', () => { window.komkedCalendarApi?.reload(); void loadEvents(); });
  $('osCalAssigneeFilter')?.addEventListener('change', () => { document.dispatchEvent(new CustomEvent('komked:events-changed')); renderCalendarEnhancements(); });
  $('osCalProjectFilter')?.addEventListener('change', () => { document.dispatchEvent(new CustomEvent('komked:events-changed')); renderCalendarEnhancements(); });
  $('osAddEventBtn')?.addEventListener('click', () => openEventModal(null));
  $('osAddEventOnSelected')?.addEventListener('click', () => {
    const sel = window.komkedCalendarApi?.getState()?.selected || seoulToday();
    openEventModal(null, { startDate: sel, endDate: sel });
  });
  $('osPopoverAddEvent')?.addEventListener('click', () => {
    const sel = window.komkedCalendarApi?.getState()?.selected || seoulToday();
    $('closeDayPopover')?.click();
    openEventModal(null, { startDate: sel, endDate: sel });
  });

  function openEventModal(ev, defaults = {}) {
    const dialog = $('eventDialog');
    const form = $('osEventForm');
    form.reset();
    $('osEventFormError').textContent = '';
    $('osEventConflictWarn').hidden = true;
    populateProjectSelects();

    const isEdit = Boolean(ev);
    $('eventDialogTitle').textContent = isEdit ? '팀 일정 수정' : '새 팀 일정 등록';
    form.elements.id.value = ev?.id || '';
    form.elements.title.value = ev?.title || defaults.title || '';
    form.elements.eventType.value = ev?.event_type || 'team';
    form.elements.color.value = ev?.color || 'cobalt';
    form.elements.projectId.value = ev?.project_id || defaults.projectId || '';
    form.elements.allDay.checked = ev ? Boolean(ev.all_day) : true;
    form.elements.startDate.value = ev?.start_date || defaults.startDate || seoulToday();
    form.elements.endDate.value = ev?.end_date || defaults.endDate || form.elements.startDate.value;
    form.elements.startTime.value = ev?.start_time || '10:00';
    form.elements.endTime.value = ev?.end_time || '11:00';
    form.elements.startTime.disabled = form.elements.allDay.checked;
    form.elements.endTime.disabled = form.elements.allDay.checked;
    form.elements.location.value = ev?.location || '';
    form.elements.recurrence.value = ev?.recurrence || 'none';
    form.elements.reminderMinutes.value = String(ev?.reminder_minutes || 0);
    form.elements.description.value = ev?.description || defaults.description || '';

    const selectedIds = new Set(Array.isArray(ev?.assignee_ids) ? ev.assignee_ids : (state.account?.id ? [state.account.id] : []));
    const assigneesWrap = $('osEventAssignees');
    assigneesWrap.replaceChildren(...state.roster.map(person => {
      const label = el('label', undefined, 'os-check-inline');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = person.id;
      cb.checked = selectedIds.has(person.id);
      label.append(cb, el('span', person.display_name || person.username));
      return label;
    }));

    $('osEventDuplicateBtn').hidden = !isEdit;
    $('osEventDeleteBtn').hidden = !isEdit;
    dialog.showModal();
  }

  $('osEventAllDay')?.addEventListener('change', e => {
    const off = e.target.checked;
    $('osEventStartTime').disabled = off;
    $('osEventEndTime').disabled = off;
  });

  $('osEventForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = $('osEventForm');
    const assigneeIds = [...$('osEventAssignees').querySelectorAll('input:checked')].map(i => i.value);
    const payload = {
      id: form.elements.id.value || undefined,
      title: form.elements.title.value.trim(),
      eventType: form.elements.eventType.value,
      color: form.elements.color.value,
      projectId: form.elements.projectId.value || null,
      allDay: form.elements.allDay.checked,
      startDate: form.elements.startDate.value,
      endDate: form.elements.endDate.value,
      startTime: form.elements.allDay.checked ? '' : form.elements.startTime.value,
      endTime: form.elements.allDay.checked ? '' : form.elements.endTime.value,
      location: form.elements.location.value.trim(),
      recurrence: form.elements.recurrence.value,
      reminderMinutes: Number(form.elements.reminderMinutes.value || 0),
      description: form.elements.description.value.trim(),
      assigneeIds,
    };
    try {
      await api('/api/calendar/events', payload);
      $('eventDialog').close();
      await loadEvents();
      toast('팀 일정을 저장했어요.');
    } catch {
      $('osEventFormError').textContent = '일정을 저장하지 못했어요. 날짜와 입력값을 확인해 주세요.';
    }
  });

  $('osEventDuplicateBtn')?.addEventListener('click', () => {
    const form = $('osEventForm');
    form.elements.id.value = '';
    form.elements.title.value = form.elements.title.value + ' (복사본)';
    $('eventDialogTitle').textContent = '일정 복제 · 새 등록';
    $('osEventDuplicateBtn').hidden = true;
    $('osEventDeleteBtn').hidden = true;
  });

  $('osEventDeleteBtn')?.addEventListener('click', async () => {
    const id = $('osEventForm').elements.id.value;
    if (!id) return;
    await api('/api/calendar/events', { action: 'delete', id });
    $('eventDialog').close();
    await loadEvents();
    toast('일정을 삭제했어요.');
  });

  // =========================================================================
  // 7. PROJECT MANAGEMENT HUB
  // =========================================================================
  let projectStatusFilter = 'all';

  function renderProjects() {
    const grid = $('osProjectGrid');
    const detail = $('osProjectDetail');
    if (!grid || !detail) return;
    const q = ($('osProjectSearch')?.value || '').trim().toLowerCase();
    const list = state.projects.filter(p => (
      (projectStatusFilter === 'all' || p.status === projectStatusFilter) &&
      (!q || [p.name, p.description, p.goal].some(v => String(v || '').toLowerCase().includes(q)))
    ));

    grid.replaceChildren();
    if (!list.length) {
      grid.append(el('div', '등록된 프로젝트가 없습니다. “+ 새 프로젝트” 버튼을 눌러 사역이나 프로그램을 시작해 보세요.', 'card module-card workspace-empty'));
      detail.hidden = true;
      return;
    }

    for (const p of list) {
      const card = el('article', undefined, 'card os-project-card' + (state.activeProjectId === p.id ? ' is-selected' : ''));
      const total = p.stats?.tasksTotal || 0;
      const done = p.stats?.tasksDone || 0;
      const pct = total ? Math.round((done / total) * 100) : 0;
      const head = el('div', undefined, 'os-kanban-col-head');
      const projectTitle = btn(p.name, 'text-link');
      head.append(projectTitle, el('span', PROJECT_STATUS_MAP[p.status] || p.status, 'pill ' + (p.status === 'active' ? 'info' : 'normal')));
      const bar = el('div', undefined, 'os-progress-bar');
      const fill = el('i');
      fill.style.width = pct + '%';
      bar.append(fill);
      const stats = el('div', undefined, 'os-project-stats');
      stats.append(
        el('span', '진행률 ' + pct + '% (' + done + '/' + total + ')'),
        el('span', '일정 ' + (p.stats?.eventsTotal || 0) + '건'),
        el('span', '예산 ' + won(p.budget) + ' · 연결 등록액 ' + won(p.stats?.receiptsSpent)),
        el('span', '책임자 ' + (memberNameById(p.lead_id) || '미지정')),
        el('span', [p.start_date, p.end_date].filter(Boolean).join(' ~ ') || '기간 미정'),
      );
      card.append(head, el('p', p.description || p.goal || '설명이 아직 없습니다.', 'workspace-meta'), bar, stats);
      const linked = taskSummary((window.komkedAllTasks?.() || []).filter(task => task.projectId === p.id), seoulToday());
      const next = linked.open.filter(task => task.dueDate >= seoulToday()).sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
      stats.append(el('span', '지연 ' + linked.overdue.length + '건' + (next ? ' · 다음 마감 ' + next.dueDate + ' ' + next.title : '')));
      projectTitle.onclick = () => { state.activeProjectTab = 'overview'; nav('projects?id=' + encodeURIComponent(p.id)); };
      grid.append(card);
    }

    const activeProj = state.projects.find(p => p.id === state.activeProjectId);
    if (!activeProj) { detail.hidden = true; return; }
    detail.hidden = false;
    detail.replaceChildren();

    const head = el('div', undefined, 'panel-head');
    const titleBox = el('div');
    titleBox.append(el('h2', activeProj.name), el('p', [PROJECT_STATUS_MAP[activeProj.status], activeProj.start_date && activeProj.end_date ? activeProj.start_date + ' ~ ' + activeProj.end_date : '', '책임자 ' + (memberNameById(activeProj.lead_id) || '미지정')].filter(Boolean).join(' · '), 'workspace-meta'));
    const headBtns = el('div', undefined, 'os-inline-actions');
    const editBtn = btn('프로젝트 수정', 'secondary os-small-btn');
    editBtn.addEventListener('click', () => openProjectModal(activeProj));
    const closeBtn = btn('닫기', 'secondary os-small-btn');
    closeBtn.addEventListener('click', () => { state.activeProjectId = null; renderProjects(); });
    headBtns.append(editBtn, closeBtn);
    head.append(titleBox, headBtns);
    detail.append(head);

    const tabs = [
      ['overview', '개요'], ['tasks', '업무'], ['events', '일정'], ['budget', '예산·지출'], ['messages', '소통·회의록'], ['links', '자료·링크'],
    ];
    const tabBar = el('div', undefined, 'os-filter-pills');
    for (const [tid, tlabel] of tabs) {
      const tb = btn(tlabel, 'os-pill-tab' + (state.activeProjectTab === tid ? ' is-active' : ''));
      tb.addEventListener('click', () => { state.activeProjectTab = tid; renderProjects(); });
      tabBar.append(tb);
    }
    detail.append(tabBar);

    const body = el('div', undefined, 'os-compact-list');
    if (state.activeProjectTab === 'overview') {
      body.append(
        el('p', activeProj.description || '프로젝트 설명이 없습니다.', 'workspace-body'),
        el('p', '목표: ' + (activeProj.goal || '미설정'), 'workspace-meta'),
        el('p', '참여 팀원: ' + ((activeProj.member_ids || []).map(memberNameById).filter(Boolean).join(', ') || '미지정'), 'workspace-meta'),
      );
    } else if (state.activeProjectTab === 'tasks') {
      const addB = btn('+ 이 프로젝트에 업무 추가', 'primary os-small-btn');
      addB.style.justifySelf = 'start';
      addB.addEventListener('click', () => openTaskModal(null, { projectId: activeProj.id }));
      body.append(addB);
      const linked = (window.komkedAllTasks?.() || []).filter(t => !t.deletedAt && t.projectId === activeProj.id);
      if (!linked.length) body.append(el('p', '연결된 업무가 없습니다.', 'workspace-empty'));
      for (const t of linked) {
        const r = el('div', undefined, 'os-compact-row');
        const b = btn(t.title, 'text-link');
        b.addEventListener('click', () => openTaskModal(t));
        r.append(b, el('span', (TASK_STATUS_MAP[t.status] || '할 일') + ' · ' + (t.assigneeName || ''), 'workspace-meta'));
        body.append(r);
      }
    } else if (state.activeProjectTab === 'events') {
      const addB = btn('+ 이 프로젝트에 일정 추가', 'primary os-small-btn');
      addB.style.justifySelf = 'start';
      addB.addEventListener('click', () => openEventModal(null, { projectId: activeProj.id }));
      body.append(addB);
      const linked = state.events.filter(e => e.project_id === activeProj.id);
      if (!linked.length) body.append(el('p', '연결된 일정이 없습니다.', 'workspace-empty'));
      for (const ev of linked) {
        const r = el('div', undefined, 'os-compact-row');
        const b = btn(ev.title, 'text-link');
        b.addEventListener('click', () => openEventModal(ev));
        r.append(b, el('span', ev.start_date, 'workspace-meta'));
        body.append(r);
      }
    } else if (state.activeProjectTab === 'budget') {
      const spent = activeProj.stats?.receiptsSpent || 0;
      const pct = activeProj.budget > 0 ? Math.min(100, Math.round((spent / activeProj.budget) * 100)) : 0;
      body.append(el('strong', '예산 ' + won(activeProj.budget) + ' 중 ' + won(spent) + ' 지출 (' + pct + '%)'));
      const bar = el('div', undefined, 'os-progress-bar');
      const fill = el('i'); fill.style.width = pct + '%'; bar.append(fill);
      body.append(bar);
      const addR = btn('+ 프로젝트 영수증 등록', 'secondary os-small-btn');
      addR.style.justifySelf = 'start';
      addR.addEventListener('click', () => nav('finance?new=1&project=' + encodeURIComponent(activeProj.id)));
      const viewReceipts = btn('연결 영수증 보기', 'text-link');
      viewReceipts.onclick = () => nav('finance?project=' + encodeURIComponent(activeProj.id));
      body.append(addR, viewReceipts);
    } else if (state.activeProjectTab === 'messages') {
      const msgs = (window.komkedWorkspaceApi?.getMessages() || []).filter(m => m.project_id === activeProj.id);
      if (!msgs.length) body.append(el('p', '연결된 메시지가 없습니다. 소통 페이지에서 이 프로젝트를 선택해 글을 남겨 보세요.', 'workspace-empty'));
      for (const m of msgs) {
        const r = el('div', undefined, 'os-compact-row');
        r.append(el('span', m.body.slice(0, 120)), el('span', m.author, 'workspace-meta'));
        body.append(r);
      }
    } else if (state.activeProjectTab === 'links') {
      const links = Array.isArray(activeProj.links) ? activeProj.links : [];
      if (!links.length) body.append(el('p', '등록된 관련 링크가 없습니다.', 'workspace-empty'));
      for (const l of links) {
        const a = el('a', l.label || l.url, 'text-link');
        a.href = l.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
        body.append(a);
      }
    }
    detail.append(body);
  }

  for (const tab of all('[data-proj-status]')) {
    tab.addEventListener('click', () => {
      projectStatusFilter = tab.dataset.projStatus;
      for (const t of all('[data-proj-status]')) t.classList.toggle('is-active', t === tab);
      renderProjects();
    });
  }
  $('osProjectSearch')?.addEventListener('input', renderProjects);
  $('osNewProjectBtn')?.addEventListener('click', () => openProjectModal(null));

  function openProjectModal(proj) {
    const form = $('osProjectForm');
    form.reset();
    $('osProjectFormError').textContent = '';
    const isEdit = Boolean(proj);
    $('projectDialogTitle').textContent = isEdit ? '프로젝트 수정' : '새 프로젝트 만들기';
    form.elements.id.value = proj?.id || '';
    form.elements.name.value = proj?.name || '';
    form.elements.description.value = proj?.description || '';
    form.elements.status.value = proj?.status || 'active';
    form.elements.budget.value = String(proj?.budget || 0);
    form.elements.startDate.value = proj?.start_date || '';
    form.elements.endDate.value = proj?.end_date || '';
    form.elements.goal.value = proj?.goal || '';

    const leadSel = $('osProjectLeadSelect');
    leadSel.replaceChildren(...state.roster.map(p => new Option(p.display_name || p.username, p.id)));
    if (proj?.lead_id) leadSel.value = proj.lead_id;
    else if (state.account?.id) leadSel.value = state.account.id;

    const memSet = new Set(Array.isArray(proj?.member_ids) ? proj.member_ids : (state.account?.id ? [state.account.id] : []));
    $('osProjectMembers').replaceChildren(...state.roster.map(p => {
      const l = el('label', undefined, 'os-check-inline');
      const cb = el('input'); cb.type = 'checkbox'; cb.value = p.id; cb.checked = memSet.has(p.id);
      l.append(cb, el('span', p.display_name || p.username));
      return l;
    }));
    $('osProjectDuplicateBtn').hidden = !isEdit;
    $('osProjectDeleteBtn').hidden = !isEdit;
    $('projectDialog').showModal();
  }

  $('osProjectForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = $('osProjectForm');
    const memberIds = [...$('osProjectMembers').querySelectorAll('input:checked')].map(i => i.value);
    const payload = {
      id: form.elements.id.value || undefined,
      name: form.elements.name.value.trim(),
      description: form.elements.description.value.trim(),
      status: form.elements.status.value,
      leadId: form.elements.leadId.value || state.account?.id,
      budget: Number(form.elements.budget.value || 0),
      startDate: form.elements.startDate.value,
      endDate: form.elements.endDate.value,
      goal: form.elements.goal.value.trim(),
      memberIds,
    };
    try {
      const { project } = await api('/api/workspace/projects', payload);
      state.activeProjectId = project.id;
      $('projectDialog').close();
      await loadProjects();
      toast('프로젝트를 저장했어요.');
    } catch {
      $('osProjectFormError').textContent = '프로젝트를 저장하지 못했어요. 입력값을 확인해 주세요.';
    }
  });

  $('osProjectDuplicateBtn')?.addEventListener('click', () => {
    const form = $('osProjectForm');
    form.elements.id.value = '';
    form.elements.name.value = form.elements.name.value + ' (복사본)';
    $('projectDialogTitle').textContent = '프로젝트 복제';
    $('osProjectDuplicateBtn').hidden = true;
    $('osProjectDeleteBtn').hidden = true;
  });

  $('osProjectDeleteBtn')?.addEventListener('click', async () => {
    const id = $('osProjectForm').elements.id.value;
    if (!id) return;
    await api('/api/workspace/projects', { action: 'delete', id });
    state.activeProjectId = null;
    $('projectDialog').close();
    await loadProjects();
    toast('프로젝트를 삭제했어요.');
  });

  // =========================================================================
  // 8. TEAM COLLABORATION & COMMON MEETING TIME FINDER
  // =========================================================================
  function findCommonMeetingSlots(memberIds, targetDate) {
    const today = seoulToday();
    const date = new Date(targetDate + 'T00:00:00Z');
    if (targetDate < today || [0, 6].includes(date.getUTCDay()) || window.komkedHolidays?.get(targetDate)) return [];
    const toMin = hm => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
    const busy = [];
    for (const ev of state.events) {
      if (ev.all_day || !ev.start_time || !ev.end_time) continue;
      if (targetDate < ev.start_date || targetDate > ev.end_date) continue;
      const relevant = !memberIds.length || !ev.assignee_ids?.length || ev.assignee_ids.some(id => memberIds.includes(id));
      if (!relevant) continue;
      busy.push([toMin(ev.start_time), toMin(ev.end_time)]);
    }
    busy.sort((a, b) => a[0] - b[0]);
    const free = [];
    let cursor = targetDate === today ? Math.max(9 * 60, Math.ceil((toMin(koTime.format(new Date())) + 1) / 15) * 15) : 9 * 60;
    const endOfDay = 18 * 60; // 18:00
    for (const [s, e] of busy) {
      if (s > cursor) free.push([cursor, Math.min(s, endOfDay)]);
      cursor = Math.max(cursor, e);
    }
    if (cursor < endOfDay) free.push([cursor, endOfDay]);
    const fmt = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    return free.filter(([s, e]) => e - s >= 30).map(([s, e]) => fmt(s) + ' ~ ' + fmt(e));
  }

  function nextCommonMeeting(memberIds, today = seoulToday()) {
    for (let offset = 0; offset <= 7; offset++) {
      const date = addDays(today, offset);
      const slots = findCommonMeetingSlots(memberIds, date);
      if (slots.length) return { date, slots };
    }
    return { date: today, slots: [] };
  }

  function renderTeamCollaboration() {
    const board = $('osTeamBoard');
    const peopleBox = $('osMeetingPeople');
    if (!board) return;
    const today = seoulToday();
    const weekEnd = addDays(today, 7);
    const allTasks = (window.komkedAllTasks?.() || []).filter(t => !t.deletedAt);

    if (peopleBox && !peopleBox.childElementCount && state.roster.length) {
      peopleBox.replaceChildren(...state.roster.map(p => {
        const l = el('label', undefined, 'os-check-inline');
        const cb = el('input'); cb.type = 'checkbox'; cb.value = p.id; cb.checked = true;
        l.append(cb, el('span', p.display_name || p.username));
        return l;
      }));
    }

    board.replaceChildren();
    if (!state.roster.length) {
      board.append(el('p', '팀원 정보를 불러오는 중…', 'workspace-empty'));
      return;
    }
    for (const person of state.roster) {
      const pName = person.display_name || person.username;
      const card = el('article', undefined, 'card module-card os-team-member-card');
      const head = el('div', undefined, 'team-person-heading');
      const avatar = el('span', pName.slice(0, 1), 'avatar');
      const nameWrap = el('div');
      nameWrap.style.flex = '1';
      nameWrap.append(el('h3', pName), el('div', WORK_STATUS_MAP[person.work_status] || '업무 가능', 'workspace-meta'));
      const dot = el('span', undefined, 'os-status-dot');
      dot.dataset.workStatus = person.work_status || 'available';
      head.append(avatar, nameWrap, dot);
      card.append(head);

      if (person.status_note) card.append(el('p', '“' + person.status_note + '”', 'workspace-meta'));

      const pTasks = allTasks.filter(t => t.assigneeId === person.id || (!t.assigneeId && t.assignee === pName));
      const { open: openTasks, overdue } = taskSummary(pTasks, today);
      const weekTasks = openTasks.filter(t => t.dueDate && t.dueDate >= today && t.dueDate <= weekEnd);
      const estHours = openTasks.reduce((sum, t) => sum + (Number(t.estimatedHours) || 0), 0);
      const pProjects = state.projects.filter(p => p.lead_id === person.id || (p.member_ids || []).includes(person.id));

      const metrics = el('div', undefined, 'os-team-metrics');
      metrics.append(
        (() => { const d = el('div'); d.append(el('span', '진행 업무'), el('strong', String(openTasks.length))); return d; })(),
        (() => { const d = el('div'); d.append(el('span', '마감 초과'), el('strong', String(overdue.length))); return d; })(),
        (() => { const d = el('div'); d.append(el('span', '예상 시간'), el('strong', estHours ? estHours + 'h' : '—')); return d; })(),
      );
      card.append(metrics);

      if (pProjects.length) {
        card.append(el('p', '참여 프로젝트 · ' + pProjects.map(p => p.name).join(', '), 'workspace-meta'));
      }
      if (weekTasks.length) {
        card.append(el('p', '이번 주 예정: ' + weekTasks.slice(0, 2).map(t => t.title).join(', '), 'workspace-meta'));
      }
      const todayEvents = state.events.filter(event => event.start_date <= today && event.end_date >= today && event.assignee_ids?.includes(person.id));
      if (todayEvents.length) card.append(el('p', '오늘 일정 · ' + todayEvents.slice(0, 2).map(event => event.title).join(' · '), 'workspace-meta'));

      const actions = el('div', undefined, 'os-inline-actions');
      const reqBtn = btn('업무 요청', 'secondary os-small-btn');
      reqBtn.addEventListener('click', () => openTaskModal(null, { assigneeId: person.id }));
      const viewBtn = btn('업무 보기', 'text-link');
      viewBtn.addEventListener('click', () => nav('tasks?scope=team&assignee=' + encodeURIComponent(person.id)));
      actions.append(reqBtn, viewBtn);
      card.append(actions);
      board.append(card);
    }
  }

  $('osFindMeetingBtn')?.addEventListener('click', () => {
    const selectedIds = [...$('osMeetingPeople').querySelectorAll('input:checked')].map(i => i.value);
    const { date, slots } = nextCommonMeeting(selectedIds);
    $('osMeetingSlots').textContent = slots.length
      ? date + ' 공통 가능 시간 · ' + slots.join(' · ')
      : '앞으로 7일 동안 근무 시간 중 30분 이상 비어 있는 시간이 없습니다.';
  });

  // =========================================================================
  // 9. COMMUNICATION ENHANCEMENTS (PIN, SEARCH, BOOKMARK, CONVERT TO TASK/EVENT)
  // =========================================================================
  $('osMeetingMinutesBtn')?.addEventListener('click', () => {
    const body = $('messageBody');
    if (!body) return;
    const tpl = '[회의록 · ' + seoulToday() + ']\n참석자:\n주요 논의:\n결정 사항:\n담당자별 후속 업무:\n- ';
    body.value = body.value ? body.value + '\n\n' + tpl : tpl;
    body.focus();
  });

  function enhanceCommunicationFeed() {
    const messages = window.komkedWorkspaceApi?.getMessages() || [];
    const pinnedBox = $('osPinnedMessages');
    const pinned = messages.filter(m => m.pinned);
    if (pinnedBox) {
      pinnedBox.hidden = pinned.length === 0;
      if (pinned.length) {
        pinnedBox.replaceChildren(el('strong', '📌 중요 고정 공지 (' + pinned.length + ')'));
        for (const m of pinned) {
          const r = el('div', undefined, 'os-compact-row');
          r.append(el('span', m.body.slice(0, 140)), el('span', m.author, 'workspace-meta'));
          pinnedBox.append(r);
        }
      }
    }

    const q = ($('osCommSearch')?.value || '').trim().toLowerCase();
    const projFilter = $('osCommProjectFilter')?.value || '';
    const articles = [...document.querySelectorAll('#messageFeed .workspace-message')];
    const messagesById = new Map(messages.map(message => [message.id, message]));

    articles.forEach(article => {
      const item = messagesById.get(article.dataset.messageId);
      if (!item) return;
      const matchesQ = !q || item.body.toLowerCase().includes(q) || String(item.author || '').toLowerCase().includes(q);
      const matchesFilter = !projFilter
        || (projFilter === '__pinned__' && item.pinned)
        || (projFilter === '__bookmarked__' && state.bookmarks.has(item.id))
        || item.project_id === projFilter;
      article.hidden = !(matchesQ && matchesFilter);

      if (article.querySelector('.os-msg-actions')) return;
      const bar = el('div', undefined, 'os-msg-actions');
      if (item.pinned) bar.append(el('span', '📌 고정 공지', 'pill info'));
      const pName = projectNameById(item.project_id);
      if (pName) bar.append(el('span', pName, 'pill normal'));

      const toTask = btn('✓ 업무로 전환', 'secondary os-small-btn');
      toTask.addEventListener('click', () => openTaskModal(null, {
        title: item.body.split('\n')[0].slice(0, 80),
        description: item.body + '\n\n원본 메시지: ' + location.origin + '/#communication?message=' + encodeURIComponent(item.id),
        projectId: item.project_id || '',
      }));
      const toEvent = btn('▦ 일정으로 전환', 'secondary os-small-btn');
      toEvent.addEventListener('click', () => openEventModal(null, {
        title: item.body.split('\n')[0].slice(0, 80),
        description: item.body + '\n\n원본 메시지: ' + location.origin + '/#communication?message=' + encodeURIComponent(item.id),
        projectId: item.project_id || '',
      }));
      const bm = btn(state.bookmarks.has(item.id) ? '★ 북마크됨' : '☆ 북마크', 'secondary os-small-btn');
      bm.addEventListener('click', () => {
        if (state.bookmarks.has(item.id)) state.bookmarks.delete(item.id);
        else state.bookmarks.add(item.id);
        saveLocal('komked-os-bookmarks', [...state.bookmarks]);
        bm.textContent = state.bookmarks.has(item.id) ? '★ 북마크됨' : '☆ 북마크';
      });
      const pinBtn = btn(item.pinned ? '고정 해제' : '공지 고정', 'secondary os-small-btn');
      pinBtn.addEventListener('click', async () => {
        try {
          await api('/api/workspace/messages/meta', { action: 'pin', id: item.id, pinned: !item.pinned });
          await window.komkedWorkspaceApi?.reloadMessages();
          toast(!item.pinned ? '상단 공지로 고정했어요.' : '공지 고정을 해제했어요.');
        } catch { toast('공지 고정 권한이 없거나 실패했어요.'); }
      });
      const copyLink = btn('링크 복사', 'secondary os-small-btn');
      copyLink.addEventListener('click', async () => {
        await navigator.clipboard?.writeText(location.origin + '/#communication').catch(() => {});
        toast('소통 링크를 복사했어요.');
      });
      bar.append(toTask, toEvent, bm, pinBtn, copyLink);
      article.insertBefore(bar, article.querySelector('details'));
    });
  }

  $('osCommSearch')?.addEventListener('input', enhanceCommunicationFeed);
  $('osCommProjectFilter')?.addEventListener('change', enhanceCommunicationFeed);

  // =========================================================================
  // 10. FINANCE ENHANCEMENTS (CATEGORY SEARCH/RECENTS, DUP CHECK, ADMIN REVIEW)
  // =========================================================================
  function renderCategoryHelpers() {
    const recBox = $('osRecentCategories');
    if (recBox && state.recentCategories.length) {
      recBox.replaceChildren(el('span', '최근 분류:', 'workspace-meta'), ...state.recentCategories.slice(0, 4).map(c => {
        const b = btn(c.accountItem + ' · ' + c.accountSubitem, 'os-mini-chip');
        b.addEventListener('click', () => window.komkedWorkspaceApi?.applyCategory(c.accountGroup, c.accountSection, c.accountItem, c.accountSubitem));
        return b;
      }));
    }
  }

  $('osCategorySearch')?.addEventListener('input', event => {
    const q = event.target.value.trim().toLowerCase();
    const sug = $('osCategorySuggestions');
    if (!sug || typeof receiptAccountCategories === 'undefined') return;
    sug.replaceChildren();
    if (!q) return;
    const hits = [];
    for (const [g, sections] of Object.entries(receiptAccountCategories)) {
      for (const [s, items] of Object.entries(sections)) {
        for (const [i, subs] of Object.entries(items)) {
          for (const sub of subs) {
            if ((g + ' ' + s + ' ' + i + ' ' + sub).toLowerCase().includes(q)) {
              hits.push({ g, s, i, sub });
              if (hits.length >= 6) break;
            }
          }
        }
      }
    }
    for (const h of hits) {
      const b = btn(h.i + ' › ' + h.sub, 'os-mini-chip');
      b.addEventListener('click', () => {
        window.komkedWorkspaceApi?.applyCategory(h.g, h.s, h.i, h.sub);
        $('osCategorySearch').value = '';
        sug.replaceChildren();
      });
      sug.append(b);
    }
  });

  // Duplicate receipt detection warning while typing
  $('receiptForm')?.addEventListener('input', () => {
    const form = $('receiptForm');
    const warn = $('osReceiptDupWarn');
    if (!form || !warn) return;
    const paid = form.elements.paidDate?.value;
    const payer = form.elements.payer?.value?.trim();
    const amount = form.elements.amount?.value ? Number(form.elements.amount.value) : null;
    const dup = (window.komkedWorkspaceApi?.getReceipts() || []).find(r => (
      r.paid_date === paid && payer && r.payer === payer && (amount === null || r.amount === amount)
    ));
    warn.hidden = !dup;
    if (dup) warn.textContent = '유사한 영수증이 이미 등록되어 있어요: “' + dup.title + '” (중복 제출 여부를 확인해 주세요)';
  });

  function renderFinanceEnhancements() {
    const summary = $('osFinanceSummary');
    const myReceipts = window.komkedWorkspaceApi?.getReceipts() || [];
    const activeList = state.financeScope === 'team' ? state.adminReceipts : myReceipts;
    const thisMonth = seoulToday().slice(0, 7);
    const monthSpent = activeList.filter(r => r.paid_date?.startsWith(thisMonth)).reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const pendingCnt = activeList.filter(r => receiptState(r) === 'pending').length;
    const needsInfoCnt = activeList.filter(r => receiptState(r) === 'needs_info').length;

    if (summary) {
      summary.replaceChildren(
        (() => { const c = el('article', undefined, 'card stat'); c.append(el('div', '이번 달 합계 (금액 입력분)', 'stat-label'), el('div', won(monthSpent), 'stat-value')); return c; })(),
        (() => { const c = el('article', undefined, 'card stat'); c.append(el('div', '전체 등록 영수증', 'stat-label'), el('div', String(activeList.length), 'stat-value')); return c; })(),
        (() => { const c = el('article', undefined, 'card stat'); c.append(el('div', '검토 대기', 'stat-label'), el('div', String(pendingCnt), 'stat-value')); return c; })(),
        (() => { const c = el('article', undefined, 'card stat'); c.append(el('div', '보완 요청', 'stat-label'), el('div', String(needsInfoCnt), 'stat-value')); return c; })(),
      );
    }

    const adminBox = $('osAdminReceiptList');
    const myRows = $('receiptRows');
    if (!adminBox || !myRows) return;
    if (state.financeScope !== 'team') {
      adminBox.hidden = true;
      myRows.hidden = false;
      $('osFinanceScopeCaption').textContent = '내 계정으로 등록한 영수증';
      return;
    }
    adminBox.hidden = false;
    myRows.hidden = true;
    $('osFinanceScopeCaption').textContent = '팀 전체 제출 영수증 검토 (관리자 전용)';
    const filters = { query: $('receiptSearch').value, status: $('filterReceipts').value, project: $('osFinanceProjectFilter').value };
    const filtered = state.adminReceipts.filter(record => receiptMatches(record, filters));
    $('receiptResults').textContent = filtered.length ? '표시 중인 영수증 ' + filtered.length + '건' : '조건에 맞는 영수증이 없습니다.';
    $('receiptPending').textContent = pendingCnt + '건 대기';
    adminBox.replaceChildren();
    if (!filtered.length) {
      adminBox.append(el('p', '팀 전체 영수증이 없습니다.', 'workspace-empty'));
      return;
    }
    const ul = el('ul', undefined, 'workspace-list');
    for (const r of filtered) {
      const li = el('li', undefined, 'review-row');
      const info = el('div');
      info.append(
        el('strong', r.title + (r.amount ? ' · ' + won(r.amount) : '')),
        el('span', [r.submitter_name || r.payer, r.merchant, projectNameById(r.project_id), r.review_note ? '메모: ' + r.review_note : ''].filter(Boolean).join(' · '), 'workspace-meta'),
      );
      const statusSel = el('select');
      for (const [k, label] of Object.entries(RECEIPT_STATUS_MAP)) {
        statusSel.append(new Option(label, k));
      }
      statusSel.value = receiptState(r);
      const saveBtn = btn('상태 반영', 'secondary os-small-btn');
      saveBtn.addEventListener('click', async () => {
        const note = statusSel.value === 'needs_info' || statusSel.value === 'rejected'
          ? (window.prompt('제출자에게 전달할 보완/반려 사유를 입력하세요:', r.review_note || '') ?? '') : (r.review_note || '');
        if (['needs_info', 'rejected'].includes(statusSel.value) && !note.trim()) { toast('보완 또는 반려 사유를 입력해 주세요.'); return; }
        saveBtn.disabled = true;
        try {
          await api('/api/workspace/receipts/admin', { id: r.id, ownerId: r.owner_id, workflowStatus: statusSel.value, reviewNote: note });
          await loadAdminReceipts();
          toast('영수증 상태를 “' + (RECEIPT_STATUS_MAP[statusSel.value] || statusSel.value) + '”로 변경했어요.');
        } catch { toast('상태를 저장하지 못했어요.'); }
        finally { saveBtn.disabled = false; }
      });
      li.append(info, statusSel, saveBtn);
      ul.append(li);
    }
    adminBox.append(ul);
  }

  for (const tab of all('[data-finance-scope]')) {
    tab.addEventListener('click', () => {
      state.financeScope = tab.dataset.financeScope;
      for (const t of all('[data-finance-scope]')) t.classList.toggle('is-active', t === tab);
      if (state.financeScope === 'team') void loadAdminReceipts();
      renderFinanceEnhancements();
    });
  }

  // =========================================================================
  // 11. CRM ENHANCEMENTS, KAKAO CSV VALIDATOR & UNIFIED ANALYTICS
  // =========================================================================
  // Kakao CSV Pre-flight Validator & Sample Download
  for (const sampleBtn of all('[data-kakao-sample]')) {
    sampleBtn.addEventListener('click', () => {
      const kind = sampleBtn.dataset.kakaoSample;
      const csv = kind === 'message'
        ? '\ufeff이름,문자 내용,발송상태,수신동의\n가상 수신자,"안녕하세요, KOMKED 소식 안내드립니다.",,동의\n'
        : '\ufeff코드명,이름,전화번호,카카오톡 ID,비고,친구추가\nMK01,홍길동,010-1234-5678,sample_id,캠프 참가자,\n';
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const a = el('a');
      a.href = URL.createObjectURL(blob);
      a.download = kind === 'message' ? 'KOMKED-카카오발송-샘플.csv' : 'KOMKED-카카오친구추가-샘플.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }

  async function validateKakaoCsv(file, kind, previewEl) {
    if (!file || !/\.csv$/i.test(file.name)) {
      previewEl.hidden = !file;
      if (file) previewEl.replaceChildren(el('p', '엑셀(.xlsx) 파일은 Codex 실행 시 자동으로 검증됩니다. (.csv 파일은 여기서 바로 사전 검사가 가능합니다.)', 'workspace-meta'));
      return;
    }
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('file_too_large');
      const result = checkKakaoCsv(await file.text(), kind);
      if ($(kind === 'message' ? 'kakaoMessageFile' : 'kakaoFriendFile').files[0] !== file) return;
      const { total, missing, duplicate, invalid, excluded, previews } = result;
      previewEl.hidden = false;
      previewEl.replaceChildren(
        el('strong', '전체 ' + total + '명 · 준비 가능 ' + (missing.length ? 0 : previews.length) + '명'),
        el('span', missing.length ? '확인할 필수 열: ' + missing.join(', ') : '중복 ' + duplicate + '명 · 형식 오류 ' + invalid + '명 · 제외 ' + excluded + '명', missing.length ? 'task-form-error' : 'workspace-meta'),
      );
      if (kind === 'message' && !missing.length && previews.length) {
        const details = el('details');
        details.append(el('summary', '개인별 메시지 미리보기'));
        for (const preview of previews) details.append(el('p', preview.name + ' · ' + preview.body, 'workspace-body'));
        previewEl.append(details);
      }
    } catch {
      previewEl.hidden = false;
      previewEl.replaceChildren(el('p', 'CSV 파일 크기나 따옴표 형식을 확인해 주세요.', 'task-form-error'));
    }
  }
  $('kakaoMessageFile')?.addEventListener('change', e => void validateKakaoCsv(e.target.files?.[0], 'message', $('osKakaoPreviewMessage')));
  $('kakaoFriendFile')?.addEventListener('change', e => void validateKakaoCsv(e.target.files?.[0], 'friend', $('osKakaoPreviewFriend')));

  function renderAnalyticsHub() {
    const hub = $('osAnalyticsHub');
    if (!hub) return;
    const today = seoulToday();
    const { list: tasks, done: doneTasks, overdue } = taskSummary(window.komkedAllTasks?.() || [], today);
    const overdueTasks = overdue.length;
    const taskRate = tasks.length ? Math.round((doneTasks / tasks.length) * 100) : 0;

    const projActive = state.projects.filter(p => p.status === 'active').length;
    const projDone = state.projects.filter(p => p.status === 'completed').length;
    const projBudget = state.projects.reduce((s, p) => s + (Number(p.budget) || 0), 0);
    const projSpent = state.projects.reduce((s, p) => s + (Number(p.stats?.receiptsSpent) || 0), 0);

    const receipts = state.account?.role === 'admin' && state.adminReceipts.length ? state.adminReceipts : (window.komkedWorkspaceApi?.getReceipts() || []);
    const monthSpent = receipts.filter(r => r.paid_date?.startsWith(today.slice(0, 7))).reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const contacts = window.komkedWorkspaceApi?.getContacts() || [];

    if ($('osAnalyticsUpdated')) {
      $('osAnalyticsUpdated').textContent = '집계 기준: ' + today + ' · 출처: KOMKED OS DB (' + koTime.format(new Date()) + ' KST)';
    }

    hub.replaceChildren(
      (() => {
        const b = el('div', undefined, 'os-analytics-box');
        b.append(el('h3', '업무 처리 효율'), el('p', '전체 ' + tasks.length + '건 중 ' + doneTasks + '건 완료 (' + taskRate + '%) · 마감 초과 ' + overdueTasks + '건', 'workspace-meta'));
        const details = btn('마감 초과 ' + overdueTasks + '건 보기', 'text-link');
        details.onclick = () => nav('tasks?scope=team&view=overdue');
        b.append(details);
        const bar = el('div', undefined, 'os-progress-bar'); const fill = el('i'); fill.style.width = taskRate + '%'; bar.append(fill); b.append(bar);
        return b;
      })(),
      (() => {
        const b = el('div', undefined, 'os-analytics-box');
        b.append(el('h3', '프로젝트 현황'), el('p', '전체 ' + state.projects.length + '개 (진행 ' + projActive + ' · 완료 ' + projDone + ')', 'workspace-meta'), el('p', '총 예산 ' + won(projBudget) + ' · 연결 지출 ' + won(projSpent), 'workspace-meta'));
        return b;
      })(),
      (() => {
        const b = el('div', undefined, 'os-analytics-box');
        const metrics = window.komkedInquiries?.metrics();
        b.append(el('h3', '문의 처리'));
        if (!metrics?.total) {
          b.append(el('p', metrics ? '집계할 문의가 없습니다.' : '문의 데이터를 조회하면 집계합니다.', 'workspace-meta'));
          return b;
        }
        const { total, answered, stale, percent, responseCount, averageMinutes } = metrics;
        const rate = btn('처리 ' + answered + '건 · ' + percent + '%', 'text-link');
        const delayed = btn('24시간 이상 미답변 ' + stale + '건', 'text-link');
        rate.onclick = () => nav('inquiries?filter=answered');
        delayed.onclick = () => nav('inquiries?filter=stale');
        const hours = Math.floor(averageMinutes / 60);
        const firstReply = averageMinutes === null ? '확인된 발송 기록이 없습니다.'
          : '평균 첫 응답 ' + (hours ? hours + '시간 ' : '') + averageMinutes % 60 + '분 (발송 확인 ' + responseCount + '건)';
        b.append(el('p', '문의함 조회 ' + total + '건 기준 · 최대 250건', 'workspace-meta'), rate, delayed,
          el('p', firstReply, 'workspace-meta'));
        return b;
      })(),
      (() => {
        const b = el('div', undefined, 'os-analytics-box');
        b.append(el('h3', '재정 지출 요약 (' + today.slice(0, 7) + ')'), el('p', '이번 달 집계 지출 ' + won(monthSpent) + ' · 전체 영수증 ' + receipts.length + '건', 'workspace-meta'));
        return b;
      })(),
      (() => {
        const b = el('div', undefined, 'os-analytics-box');
        b.append(el('h3', '후원자 · 팀 일정'), el('p', '등록 후원자 ' + contacts.length + '명 · 웹앱 등록 팀 일정 ' + state.events.length + '건', 'workspace-meta'));
        return b;
      })(),
    );
  }

  // =========================================================================
  // 12. INTEGRATED NOTIFICATION CENTER
  // =========================================================================
  function renderNotifications() {
    const unread = state.unreadNotifications;
    for (const id of ['osNotifBadge', 'navNotifBadge']) {
      const badge = $(id);
      if (!badge) continue;
      badge.textContent = unread > 99 ? '99+' : String(unread);
      badge.hidden = unread === 0;
    }

    const listEl = $('osNotifList');
    if (!listEl) return;
    const filtered = state.notifications.filter(n => {
      if (state.notifFilter === 'unread') return !n.read_at;
      if (state.notifFilter === 'task') return n.type?.startsWith('task') || n.type === 'comment_mention';
      if (state.notifFilter === 'calendar') return n.type === 'calendar';
      if (state.notifFilter === 'communication') return n.type === 'announcement';
      if (state.notifFilter === 'receipt') return n.type === 'receipt';
      if (state.notifFilter === 'project') return n.type === 'project';
      return true;
    });

    listEl.replaceChildren();
    if (!filtered.length) {
      listEl.append(el('p', state.notifFilter === 'unread' ? '확인하지 않은 알림이 없습니다.' : '표시할 알림이 없습니다.', 'workspace-empty'));
      return;
    }
    for (const n of filtered) {
      const row = el('article', undefined, 'os-notif-item' + (n.read_at ? '' : ' is-unread'));
      const copy = el('div');
      copy.append(el('strong', n.title), el('p', n.body || ''), el('span', koShortDate.format(new Date(n.created_at)) + ' ' + koTime.format(new Date(n.created_at)), 'workspace-meta'));
      const actions = el('div', undefined, 'os-inline-actions');
      const goBtn = btn('열기', 'secondary os-small-btn');
      goBtn.addEventListener('click', async () => {
        if (!n.read_at) {
          n.read_at = new Date().toISOString();
          state.unreadNotifications = Math.max(0, state.unreadNotifications - 1);
          renderNotifications();
          void api('/api/workspace/notifications', { id: n.id }).catch(() => {});
        }
        const target = (n.link || '/').replace(/^\/#?/, '') || 'home';
        nav(target);
      });
      actions.append(goBtn);
      row.append(copy, actions);
      listEl.append(row);
    }
  }

  for (const tab of all('[data-notif-filter]')) {
    tab.addEventListener('click', () => {
      state.notifFilter = tab.dataset.notifFilter;
      for (const t of all('[data-notif-filter]')) t.classList.toggle('is-active', t === tab);
      renderNotifications();
    });
  }
  $('osNotifReadAllBtn')?.addEventListener('click', async () => {
    await api('/api/workspace/notifications', { action: 'read_all' }).catch(() => {});
    for (const n of state.notifications) n.read_at ??= new Date().toISOString();
    state.unreadNotifications = 0;
    renderNotifications();
    renderDashboard();
    toast('모든 알림을 읽음 처리했어요.');
  });

  // =========================================================================
  // 13. GLOBAL UNIFIED SEARCH (⌘K / Ctrl+K)
  // =========================================================================
  const searchDialog = $('globalSearchDialog');
  const searchInput = $('globalSearchInput');
  const searchResults = $('globalSearchResults');
  let searchTimer;

  function openGlobalSearch() {
    searchDialog.showModal();
    searchInput.value = '';
    renderGlobalSearch('');
    searchInput.focus();
  }
  $('globalSearchTrigger')?.addEventListener('click', openGlobalSearch);

  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (searchDialog.open) searchDialog.close();
      else openGlobalSearch();
    }
  });

  for (const tab of all('[data-search-cat]')) {
    tab.addEventListener('click', () => {
      state.searchCat = tab.dataset.searchCat;
      for (const t of all('[data-search-cat]')) t.classList.toggle('is-active', t === tab);
      searchWorkspace();
    });
  }

  function renderGlobalSearch(rawQuery, serverData = null) {
    const q = rawQuery.trim().toLowerCase();
    const hits = [];
    if (state.searchCat === 'all' || state.searchCat === 'inquiries') {
      for (const item of window.komkedInquiries?.search(q) || []) {
        hits.push({ cat: '문의', title: item.subject, sub: item.sender_name, onOpen: () => nav('inquiries?id=' + encodeURIComponent(item.id)) });
      }
    }
    if (q && state.searchCat === 'all') for (const member of state.roster) {
      const name = member.display_name || member.username;
      if (name.toLowerCase().includes(q)) hits.push({ cat: '팀원', title: name, sub: WORK_STATUS_MAP[member.work_status] || '팀원', onOpen: () => nav('team') });
    }

    // 1. Menus
    if (state.searchCat === 'all' || state.searchCat === 'menu') {
      for (const [page, label] of Object.entries(PAGE_META)) {
        if (page === 'settings' && state.account?.role !== 'admin') continue;
        if (!q || label.toLowerCase().includes(q) || page.includes(q)) {
          hits.push({ cat: '메뉴', title: label, sub: '페이지 바로가기', onOpen: () => nav(page) });
        }
      }
    }

    // 2. Tasks
    const tasksSource = serverData?.tasks ?? (window.komkedAllTasks?.() || []).filter(t => !t.deletedAt);
    if (state.searchCat === 'all' || state.searchCat === 'tasks') {
      for (const t of tasksSource) {
        if (!q || String(t.title || '').toLowerCase().includes(q) || String(t.assigneeName || '').toLowerCase().includes(q)) {
          hits.push({
            cat: '업무', title: t.title, sub: (TASK_STATUS_MAP[t.status] || '할 일') + (t.dueDate ? ' · ' + t.dueDate : ''),
            onOpen: () => nav('tasks?scope=team&task=' + encodeURIComponent(t.id) + (t.owner_id || t.ownerId ? '&owner=' + encodeURIComponent(t.owner_id || t.ownerId) : '')),
          });
        }
      }
    }

    // 3. Projects
    const projSource = serverData?.projects ?? state.projects;
    if (state.searchCat === 'all' || state.searchCat === 'projects') {
      for (const p of projSource) {
        if (!q || String(p.name || '').toLowerCase().includes(q)) {
          hits.push({
            cat: '프로젝트', title: p.name, sub: PROJECT_STATUS_MAP[p.status] || p.status,
            onOpen: () => nav('projects?id=' + encodeURIComponent(p.id)),
          });
        }
      }
    }

    // 4. Calendar Events
    const evSource = serverData?.events ?? state.events;
    if (state.searchCat === 'all' || state.searchCat === 'events') {
      for (const ev of evSource) {
        if (!q || String(ev.title || '').toLowerCase().includes(q) || String(ev.location || '').toLowerCase().includes(q)) {
          hits.push({
            cat: '일정', title: ev.title, sub: ev.start_date + (ev.location ? ' · ' + ev.location : ''),
            onOpen: () => { nav('calendar?date=' + ev.start_date); openEventModal(ev); },
          });
        }
      }
    }

    // 5. Messages
    const msgSource = serverData?.messages ?? (window.komkedWorkspaceApi?.getMessages() || []);
    if (state.searchCat === 'all' || state.searchCat === 'messages') {
      for (const m of msgSource) {
        if (!q || String(m.body || '').toLowerCase().includes(q) || String(m.author || '').toLowerCase().includes(q)) {
          hits.push({ cat: '소통', title: m.body.slice(0, 60), sub: m.author, onOpen: () => nav('communication?message=' + encodeURIComponent(m.id)) });
        }
      }
    }

    // 6. Receipts
    const recSource = serverData?.receipts ?? (window.komkedWorkspaceApi?.getReceipts() || []);
    if (state.searchCat === 'all' || state.searchCat === 'receipts') {
      for (const r of recSource) {
        if (!q || String(r.title || '').toLowerCase().includes(q) || String(r.merchant || '').toLowerCase().includes(q)) {
          hits.push({ cat: '영수증', title: r.title, sub: r.paid_date, onOpen: () => nav('finance?receipt=' + encodeURIComponent(r.id)) });
        }
      }
    }

    // 7. Donor Contacts
    const conSource = serverData?.contacts ?? (window.komkedWorkspaceApi?.getContacts() || []);
    if (state.searchCat === 'all' || state.searchCat === 'contacts') {
      for (const c of conSource) {
        if (!q || String(c.name || '').toLowerCase().includes(q) || String(c.organization || '').toLowerCase().includes(q)) {
          hits.push({ cat: '후원자', title: c.name, sub: [c.organization, c.phone, c.email].filter(Boolean).join(' · '), onOpen: () => nav('crm?contact=' + encodeURIComponent(c.id)) });
        }
      }
    }

    if (state.searchCat === 'house') {
      for (const room of serverData?.house || []) {
        const params = new URLSearchParams({ branch: room.branch, room: room.room });
        hits.push({ cat: '콤콤하우스', title: room.branch + ' ' + room.room + '호', onOpen: () => nav('kkh?' + params) });
      }
    }
    searchResults.replaceChildren();
    if (!hits.length) {
      const message = state.searchCat !== 'house' ? '검색 결과가 없습니다.' : q.length < 2
        ? '권한이 있는 지점이나 호실을 두 글자 이상 입력해 주세요.' : serverData
          ? '검색 결과가 없습니다.' : '호실을 조회하고 있습니다.';
      searchResults.append(el('p', message, 'workspace-empty'));
      return;
    }
    for (const hit of hits.slice(0, 24)) {
      const b = btn('', 'os-search-hit');
      const left = el('div');
      left.append(el('strong', hit.title), el('div', hit.sub || '', 'workspace-meta'));
      b.append(left, el('span', hit.cat, 'pill normal'));
      b.addEventListener('click', () => {
        searchDialog.close();
        hit.onOpen();
      });
      searchResults.append(b);
    }
  }

  function searchWorkspace() {
    const val = searchInput.value;
    const category = state.searchCat;
    const current = () => searchDialog.open && searchInput.value === val && state.searchCat === category;
    renderGlobalSearch(val);
    clearTimeout(searchTimer);
    if (val.trim().length >= 2 && category !== 'menu') {
      const params = new URLSearchParams({ q: val.trim() });
      if (category === 'house') params.set('scope', 'house');
      searchTimer = setTimeout(async () => {
        try {
          const { results } = await api('/api/workspace/search?' + params);
          if (current()) renderGlobalSearch(val, results);
        } catch (error) {
          if (current() && category === 'house') {
            const message = error.message === 'forbidden' ? '콤콤하우스 조회 권한이 필요합니다.' : '호실을 불러오지 못했습니다. 다시 검색해 주세요.';
            searchResults.replaceChildren(el('p', message, 'workspace-empty'));
          }
        }
      }, 240);
    }
  }
  searchInput?.addEventListener('input', searchWorkspace);

  // =========================================================================
  // 14. GROUNDED AI WORK ASSISTANT (REAL DATA ONLY + EXPLICIT APPROVAL GATE)
  // =========================================================================
  const aiDialog = $('aiAssistantDialog');
  const aiMessages = $('osAiMessages');

  function appendAiMessage(role, text, proposals = []) {
    const msg = el('div', text, 'os-ai-msg ' + role);
    for (const prop of proposals) {
      const card = el('div', undefined, 'os-ai-proposal');
      card.append(el('strong', prop.label), el('span', prop.detail, 'workspace-meta'));
      const fields = prop.fields || {};
      const controls = {};
      for (const [name, spec] of Object.entries(fields)) {
        const label = el('label', spec.label);
        const input = el(spec.options ? 'select' : 'input');
        if (spec.options) for (const option of spec.options) input.add(new Option(option.label, option.value));
        else input.type = spec.type || 'text';
        input.value = spec.value || '';
        label.append(input);
        controls[name] = input;
        card.append(label);
      }
      const approve = btn('승인하고 등록', 'primary os-small-btn');
      const cancel = btn('취소', 'secondary os-small-btn');
      const status = el('span', '', 'workspace-meta');
      status.setAttribute('role', 'status');
      cancel.onclick = () => card.remove();
      approve.style.justifySelf = 'start';
      approve.addEventListener('click', async () => {
        if (controls.dueDate && !controls.dueDate.value) { status.textContent = '확인한 마감일을 입력한 뒤 승인해 주세요.'; controls.dueDate.focus(); return; }
        approve.disabled = true;
        try {
          await prop.execute(Object.fromEntries(Object.entries(controls).map(([name, field]) => [name, field.value])));
          approve.textContent = '등록 완료 ✓';
          cancel.remove();
          for (const field of Object.values(controls)) field.disabled = true;
          toast(prop.label + ' 완료했어요.');
        } catch {
          approve.disabled = false;
          toast('실행 중 오류가 발생했어요.');
        }
      });
      card.append(approve, cancel, status);
      msg.append(card);
    }
    aiMessages.append(msg);
    aiMessages.scrollTop = aiMessages.scrollHeight;
  }

  function runAiQuery(prompt) {
    const p = prompt.trim();
    if (!p) return;
    appendAiMessage('user', p);

    const today = seoulToday();
    const tasks = window.komkedAllTasks?.() || [];
    const allSummary = taskSummary(tasks, today);
    const mine = taskSummary(tasks.filter(t => taskMine(t, state.account?.id)), today);
    const { open: myOpen, overdue } = mine;

    // Meeting notes -> extract proposed tasks (approval gated!)
    if (/^(?:회의록(?:에서)?|업무 추출)(?:\s|[:：]|$)/.test(p)) {
      const lines = p.split(/\n+/).map(l => l.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s+)/, '').trim())
        .filter(l => l && !/^(?:회의록|업무 추출)\s*[:：]?$/.test(l))
        .map(l => l.replace(/^회의록\s*[:：]\s*/, ''));
      if (!lines.length) {
        appendAiMessage('assistant', '[안내] 회의록 내용을 줄바꿈으로 함께 붙여넣어 주시면 담당자별 업무 항목을 추출해 승인 후 등록해 드릴게요.\n예:\n- 박정은: 캠프 안내문 발송\n- 강평강: 회의 장소 예약');
        return;
      }
      const proposals = lines.slice(0, 6).map(line => {
        const task = meetingTask(line, today, state.roster);
        const id = 'komked-personal-task:' + crypto.randomUUID();
        return {
          label: '업무 등록 확인',
          detail: '원문 · ' + task.source + (task.provided && !task.assigneeId ? ' · 담당자 이름 확인 필요' : ''),
          fields: {
            title: { label: '업무 제목', value: task.title },
            assigneeId: { label: '담당자', value: task.assigneeId, options: [{ value: '', label: '미배정' }, ...state.roster.map(m => ({ value: m.id, label: m.display_name || m.username }))] },
            dueDate: { label: '마감일', value: task.dueDate, type: 'date' },
            priority: { label: '우선순위', value: 'normal', options: Object.entries(PRIORITY_LABELS).map(([value, label]) => ({ value, label })) },
            projectId: { label: '프로젝트', options: [{ value: '', label: '미지정' }, ...state.projects.map(p => ({ value: p.id, label: p.name }))] },
          },
          execute: async ({ title, assigneeId, dueDate, priority, projectId }) => {
            if (!title.trim()) throw new Error('title_required');
            await api('/api/workspace/tasks', {
              id, ownerId: state.account?.id, done: false,
              task: {
                id, title: title.trim().slice(0, 120), area: '운영', status: 'todo', priority,
                assignee: assigneeId ? memberNameById(assigneeId) : '', assigneeId: assigneeId || null,
                projectId: projectId || null, dueDate, createdAt: Date.now(),
              },
            });
            await window.komkedRefreshTasks?.(false);
          },
        };
      });
      appendAiMessage('assistant', '회의록에서 확인할 업무 ' + proposals.length + '건을 찾았습니다. ' + (lines.length > 6 ? '첫 6건을 표시합니다. ' : '') + '확인한 항목을 개별 등록하세요.', proposals);
      return;
    }

    if (p.includes('회의') && (p.includes('시간') || p.includes('가능'))) {
      const { date, slots } = nextCommonMeeting(state.roster.map(r => r.id), today);
      appendAiMessage('assistant', '[조회 결과 · ' + date + ']\n등록된 팀원 시간 지정 일정을 분석한 결과, 근무 시간(09:00~18:00) 내 공통 회의 가능 시간은 다음과 같습니다:\n' +
        (slots.length ? slots.map(s => '• ' + s).join('\n') : '• 30분 이상 겹치지 않는 공통 시간대가 없습니다.'));
      return;
    }

    if (p.includes('마감') && (p.includes('지난') || p.includes('초과'))) {
      const text = overdue.length
        ? '[조회 결과 · 마감 초과 업무 ' + overdue.length + '건]\n' + overdue.map(t => '• ' + t.title + ' (마감: ' + t.dueDate + ', 우선순위: ' + (PRIORITY_LABELS[t.priority] || '보통') + ')').join('\n')
        : '[조회 결과] 마감일이 지난 내 업무가 없습니다.';
      appendAiMessage('assistant', text);
      return;
    }

    if (p.includes('프로젝트')) {
      const text = state.projects.length
        ? '[조회 결과 · 프로젝트 현황 ' + state.projects.length + '개]\n' + state.projects.map(pr => {
          const tot = pr.stats?.tasksTotal || 0; const dn = pr.stats?.tasksDone || 0;
          return '• ' + pr.name + ' [' + (PROJECT_STATUS_MAP[pr.status] || pr.status) + '] — 업무 ' + dn + '/' + tot + ', 예산 ' + won(pr.budget) + ' / 지출 ' + won(pr.stats?.receiptsSpent || 0);
        }).join('\n')
        : '[조회 결과] 아직 등록된 프로젝트가 없습니다.';
      appendAiMessage('assistant', text);
      return;
    }

    if (p.includes('재정') || p.includes('지출') || p.includes('영수증')) {
      const recs = state.account?.role === 'admin' && state.adminReceipts.length ? state.adminReceipts : (window.komkedWorkspaceApi?.getReceipts() || []);
      const month = today.slice(0, 7);
      const mRecs = recs.filter(r => r.paid_date?.startsWith(month));
      const total = mRecs.reduce((s, r) => s + (Number(r.amount) || 0), 0);
      const pending = recs.filter(r => receiptState(r) === 'pending').length;
      appendAiMessage('assistant', '[조회 결과 · ' + month + ' 재정 요약]\n• 이번 달 등록 영수증: ' + mRecs.length + '건\n• 금액 입력분 합계: ' + won(total) + '\n• 전체 검토 대기: ' + pending + '건\n※ 실제 회계 확정 금액은 공용 Google Sheets 장부를 기준으로 확인하세요.');
      return;
    }

    if (p.includes('후원자') && (p.includes('감사') || p.includes('메시지'))) {
      appendAiMessage('assistant', '[초안 제안 · 발송 전 반드시 담당자 검토 필요]\n\n안녕하세요, 한국선교사자녀교육개발원(KOMKED)입니다.\n올해도 MK(선교사 자녀)들을 향한 따뜻한 관심과 귀한 후원으로 함께해 주셔서 진심으로 감사드립니다.\n보내주신 사랑 덕분에 아이들이 안전하게 배우고 성장하는 사역을 이어가고 있습니다.\n앞으로도 투명하고 성실한 사역 소식으로 보답하겠습니다. 감사합니다.');
      return;
    }

    if (p.includes('보고서')) {
      const month = today.slice(0, 7);
      const monthEvents = state.events.filter(e => e.start_date.slice(0, 7) <= month && e.end_date.slice(0, 7) >= month);
      appendAiMessage('assistant', '[월간 사역 보고서 초안 · ' + month + ']\n1. 현재 진행 중인 프로젝트 ' + state.projects.filter(x => x.status === 'active').length + '개\n2. 팀 업무 현황 (' + today + ' 기준): 전체 ' + allSummary.list.length + '건 중 ' + allSummary.done + '건 완료 (마감 초과 ' + allSummary.overdue.length + '건)\n3. 이번 달 웹앱 등록 일정 ' + monthEvents.length + '건');
      return;
    }

    if (p.includes('문의') && (p.includes('미답변') || p.includes('승인'))) {
      const count = window.komkedInquiries?.summary();
      const approval = p.includes('승인');
      appendAiMessage('assistant', count ? (approval ? '승인 대기 ' + count.pendingApproval : '미답변 ' + count.unanswered) + '건입니다.' : '문의함 조회를 완료한 뒤 다시 확인해 주세요.');
      return;
    }

    if (p.includes('일정')) {
      const limit = addDays(today, 7);
      const evs = state.events.filter(e => e.end_date >= today && e.start_date <= limit);
      appendAiMessage('assistant', '[조회 결과 · 향후 7일 팀 일정 (' + evs.length + '건)]\n' +
        (evs.length ? evs.map(e => '• ' + e.start_date + (e.all_day ? ' (종일)' : ' ' + e.start_time) + ' · ' + e.title).join('\n') : '• 등록된 웹앱 팀 일정이 없습니다.'));
      return;
    }

    if (!/브리핑|오늘.*업무/.test(p)) {
      appendAiMessage('assistant', '이 도우미는 정해진 조회와 회의록 추출을 지원합니다. 오늘 브리핑, 지연 업무, 미답변 문의 또는 월간 보고서를 요청해 보세요.');
      return;
    }
    const dueToday = myOpen.filter(t => t.dueDate === today);
    const todayEvs = expandEventsForDate(today);
    appendAiMessage('assistant',
      '[오늘 업무 브리핑 · ' + today + ']\n' +
      '• 진행 중인 내 업무: ' + myOpen.length + '건 (오늘 마감 ' + dueToday.length + '건 · 마감 초과 ' + overdue.length + '건)\n' +
      '• 오늘 팀 일정: ' + todayEvs.length + '건\n' +
      '• 안 읽은 알림: ' + state.unreadNotifications + '건\n\n' +
      (myOpen.length ? '우선 확인 업무:\n' + myOpen.slice(0, 5).map(t => '• ' + t.title + ' (' + (t.dueDate || '기한 없음') + ')').join('\n') : '현재 열려 있는 내 업무가 없습니다.'));
  }

  function openAiAssistant(initialPrompt) {
    if (!aiMessages.childElementCount) {
      appendAiMessage('assistant', '안녕하세요! KOMKED OS에 연결된 실제 업무·일정·프로젝트·재정 데이터를 바탕으로 요약, 회의 시간 탐색, 회의록 업무 추출을 도와드립니다. 위 빠른 버튼을 누르거나 직접 요청해 보세요.');
    }
    aiDialog.showModal();
    if (initialPrompt) runAiQuery(initialPrompt);
    else $('osAiInput')?.focus();
  }

  $('osAiBtn')?.addEventListener('click', () => openAiAssistant());
  $('osDashAiBriefBtn')?.addEventListener('click', () => openAiAssistant('오늘 내가 해야 할 업무 정리해 줘'));
  for (const pBtn of all('[data-ai-prompt]')) {
    pBtn.addEventListener('click', () => runAiQuery(pBtn.dataset.aiPrompt));
  }
  $('osAiForm')?.addEventListener('submit', event => {
    event.preventDefault();
    const input = $('osAiInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    runAiQuery(text);
  });

  // =========================================================================
  // 15. EVENT WIRING & BOOTSTRAP
  // =========================================================================
  function openCorePage(page) {
    const { params } = currentRoute();
    if (page && PAGE_META[page]) {
      state.recents = [page, ...state.recents.filter(r => r !== page)].slice(0, 6);
      saveLocal('komked-os-recents', state.recents);
    }
    renderSidebarShortcuts();
    scheduleRelayout();

    if (page === 'tasks') {
      const requestedScope = params.get('scope');
      const requestedView = params.get('view');
      state.taskScope = ['mine', 'team', 'overdue', 'done', 'trash'].includes(requestedScope) ? requestedScope : 'team';
      state.taskDateFilter = requestedView === 'overdue' ? 'overdue' : params.get('due') === 'today' ? seoulToday() : params.get('due') || '';
      if (['kanban', 'list', 'assignee', 'project'].includes(params.get('layout'))) state.taskView = params.get('layout');
      for (const [key, id] of Object.entries(taskFilterIds)) $(id).value = params.get(key) || '';
      for (const t of all('[data-task-scope]')) t.classList.toggle('is-active', t.dataset.taskScope === state.taskScope);
      for (const t of all('[data-task-view]')) t.classList.toggle('is-active', t.dataset.taskView === state.taskView);
      renderTaskWorkspace();
      followTaskLink();
    } else if (page === 'projects') {
      if (params.has('id')) state.activeProjectId = params.get('id');
      if (!state.projectsLoaded) void loadProjects();
      else renderProjects();
    } else if (page === 'notifications') {
      void loadNotifications();
    } else if (page === 'calendar') {
      renderCalendarEnhancements();
    } else if (page === 'team') {
      renderTeamCollaboration();
    } else if (page === 'communication') {
      enhanceCommunicationFeed();
      if (params.has('message')) void window.komkedWorkspaceApi?.reloadMessages().then(() => {
        if (currentRoute().params.get('message') !== params.get('message')) return;
        [...document.querySelectorAll('[data-message-id]')].find(article => article.dataset.messageId === params.get('message'))?.scrollIntoView({ block: 'center' });
      });
    } else if (page === 'finance') {
      renderCategoryHelpers();
      renderFinanceEnhancements();
    } else if (page === 'analytics') {
      renderAnalyticsHub();
    } else if (page === 'home') {
      renderDashboard();
    }
  }
  document.addEventListener('komked:page', event => openCorePage(event.detail));

  document.addEventListener('komked:tasks-changed', () => {
    renderTaskWorkspace();
    renderDashboard();
    renderTeamCollaboration();
    renderProjects();
    renderAnalyticsHub();
    followTaskLink();
  });

  document.addEventListener('komked:calendar-rendered', event => {
    state.calendarState = event.detail;
    renderCalendarEnhancements();
    renderDashboard();
  });

  document.addEventListener('komked:messages-updated', () => {
    enhanceCommunicationFeed();
    renderProjects();
  });

  document.addEventListener('komked:receipts-updated', () => {
    renderFinanceEnhancements();
    renderAnalyticsHub();
  });
  document.addEventListener('komked:inquiries-updated', renderAnalyticsHub);

  document.addEventListener('komked:receipt-submitted', event => {
    const cat = event.detail;
    if (!cat?.accountGroup) return;
    state.recentCategories = [cat, ...state.recentCategories.filter(c => c.accountSubitem !== cat.accountSubitem)].slice(0, 6);
    saveLocal('komked-os-recent-cats', state.recentCategories);
    renderCategoryHelpers();
  });

  // Expose cleanly for debugging/extensions
  window.komkedOS = { state, loadProfile, loadProjects, loadEvents, loadNotifications, openTaskModal, openEventModal, openProjectModal, openGlobalSearch, openAiAssistant };

  renderSidebarShortcuts();
  renderCategoryHelpers();
  openCorePage(currentRoute().page);
  void Promise.all([loadProfile(), loadProjects(), loadEvents(), loadNotifications()]);
})();
