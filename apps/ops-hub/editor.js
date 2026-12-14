(() => {
  const $ = id => document.getElementById(id);
  const selection = $('layoutPage');
  const pageTabs = $('layoutPageTabs');
  const inspectorTabs = $('inspectorTabs');
  const editor = $('layoutFields');
  const preview = $('layoutPreview');
  const form = $('layoutForm');
  const confirmDialog = $('editorConfirmDialog');
  const pages = {};
  const drafts = new Map();
  const histories = new Map();
  const MAX_HISTORY = 40;

  let administrator = false;
  let settingsReady = false;
  let saving = false;
  let studioMode = 'nav';
  let navSaved = { settings: typeof defaultNavLayout === 'function' ? defaultNavLayout() : { top: [], drawer: [] }, version: 0 };
  let navDraft = structuredClone(navSaved.settings);
  let navSaving = false;
  let navDrag = null;
  let template = '';
  let activeZone = 'header';
  let selectedHeaderField = 'heading';
  let selectedModule = null;
  let selectedNoteIndex = 0;
  let viewportMode = 'desktop';
  let showHiddenCards = true;
  let dragState = null;
  let typingBurstKey = '';
  let typingBurstTimer = null;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, className = 'secondary') {
    const node = element('button', label, className);
    node.type = 'button';
    return node;
  }

  async function api(path, payload) {
    const isRead = payload === undefined;
    const response = await fetch('/api/site/' + path, {
      method: isRead ? 'GET' : 'POST',
      headers: isRead ? {} : { 'Content-Type': 'application/json' },
      body: isRead ? undefined : JSON.stringify(payload),
      cache: 'no-store',
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'load_failed');
    return result;
  }

  function confirmAction({ title, body, okLabel = '확인' }) {
    if (!confirmDialog || typeof confirmDialog.showModal !== 'function') {
      return Promise.resolve(window.confirm(body));
    }
    return new Promise(resolve => {
      $('editorConfirmTitle').textContent = title;
      $('editorConfirmBody').textContent = body;
      const ok = $('editorConfirmOk');
      const cancel = $('editorConfirmCancel');
      ok.textContent = okLabel;
      let settled = false;
      function finish(result) {
        if (settled) return;
        settled = true;
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        confirmDialog.removeEventListener('cancel', onCancel);
        if (confirmDialog.open) confirmDialog.close();
        resolve(result);
      }
      function onOk() { finish(true); }
      function onCancel(event) {
        if (event?.type === 'cancel') event.preventDefault();
        finish(false);
      }
      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
      confirmDialog.addEventListener('cancel', onCancel);
      confirmDialog.showModal();
      cancel.focus();
    });
  }

  function applyPage(page, layout) {
    const view = document.querySelector('[data-view="' + page + '"]');
    const nav = document.querySelector('[data-page="' + page + '"] [data-page-label]');
    if (!view || !nav) return;
    nav.textContent = layout.nav;
    const heading = view.querySelector('.page-head h1');
    heading.textContent = layout.heading;
    const description = view.querySelector('.page-head p');
    description.textContent = layout.description;
    description.hidden = !layout.description;

    for (const [key, items] of Object.entries(layout.groups)) {
      const group = view.querySelector('[data-layout="' + key + '"]');
      if (!group) continue;
      const blocks = new Map([...group.children].map(block => [block.dataset.module, block]));
      for (const item of items) {
        const block = blocks.get(item.id);
        if (!block) continue;
        if (item.title !== null) {
          const title = block.querySelector('h2, .stat-label, .panel-title');
          if (title) title.textContent = item.title;
        }
        block.hidden = !item.visible;
        group.append(block);
      }
    }
    let notes = view.querySelector('.page-notes');
    if (!notes) {
      notes = element('div', undefined, 'grid page-notes');
      view.append(notes);
    }
    notes.replaceChildren(...layout.notes.map(note => {
      const card = element('section', undefined, 'card module-card editor-note');
      if (note.title) card.append(element('h2', note.title));
      if (note.body) card.append(element('p', note.body, 'workspace-body'));
      return card;
    }));
    notes.hidden = !layout.notes.length;

    if (page === 'communication') {
      $('messageBodyLabel').textContent = layout.message.field;
      $('messageBody').placeholder = layout.message.placeholder;
      $('postMessageAction').textContent = layout.message.action;
      template = layout.message.template;
      $('useMessageTemplate').hidden = !template;
    }

    if (nav.closest('button').getAttribute('aria-current') === 'page') {
      $('crumbPage').textContent = layout.nav;
      document.title = layout.nav + ' · KOMKED';
    }
    window.komkedTopNav?.relayout?.();
  }

  $('useMessageTemplate').addEventListener('click', () => {
    if (!template) return;
    const input = $('messageBody');
    const insert = input.value ? '\n\n' + template : template;
    const remaining = input.maxLength - input.value.length;
    if (insert.length > remaining) {
      notify('메시지 길이 제한에 맞게 내용을 줄여 주세요.');
      return;
    }
    input.value += insert;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });

  function savedLayout(page) {
    return normalizedPageLayout(page, pages[page]?.settings ?? defaultPageLayout(page));
  }

  function currentDraft(page = selection.value) {
    if (!drafts.has(page)) drafts.set(page, structuredClone(savedLayout(page)));
    return drafts.get(page);
  }

  function pageHistory(page = selection.value) {
    if (!histories.has(page)) histories.set(page, { undo: [], redo: [] });
    return histories.get(page);
  }

  function pushSnapshot(page = selection.value) {
    const history = pageHistory(page);
    history.undo.push(structuredClone(currentDraft(page)));
    if (history.undo.length > MAX_HISTORY) history.undo.shift();
    history.redo.length = 0;
    updateHistoryButtons();
  }

  function recordTypingSnapshot(burstKey, page = selection.value) {
    const fullKey = page + ':' + burstKey;
    if (typingBurstKey !== fullKey) {
      pushSnapshot(page);
      typingBurstKey = fullKey;
    }
    clearTimeout(typingBurstTimer);
    typingBurstTimer = setTimeout(() => { typingBurstKey = ''; }, 900);
  }

  function endTypingBurst() {
    clearTimeout(typingBurstTimer);
    typingBurstKey = '';
  }

  function updateHistoryButtons() {
    const page = selection.value;
    if (!page) return;
    const history = pageHistory(page);
    const undoBtn = $('undoLayout');
    const redoBtn = $('redoLayout');
    if (undoBtn) undoBtn.disabled = saving || history.undo.length === 0;
    if (redoBtn) redoBtn.disabled = saving || history.redo.length === 0;
  }

  function defaultItemTitle(page, group, id) {
    const raw = editorPages[page]?.groups?.[group]?.items?.[id];
    return raw === null ? (editorItemLabels[id] || id) : raw;
  }

  function itemDisplayTitle(page, group, item) {
    return item.title ?? editorItemLabels[item.id] ?? defaultItemTitle(page, group, item.id);
  }

  function summarizeChanges(page) {
    const saved = savedLayout(page);
    const current = normalizedPageLayout(page, currentDraft(page));
    if (JSON.stringify(saved) === JSON.stringify(current)) {
      return { dirty: false, count: 0, labels: [] };
    }
    const labels = [];
    let count = 0;
    if (saved.nav !== current.nav) { labels.push('메뉴 이름'); count++; }
    if (saved.heading !== current.heading || saved.description !== current.description) {
      labels.push('제목·안내 문구'); count++;
    }
    let renamed = 0;
    let visibility = 0;
    let reordered = false;
    for (const [group, savedItems] of Object.entries(saved.groups)) {
      const nextItems = current.groups[group] ?? [];
      const savedOrder = savedItems.map(item => item.id);
      const nextOrder = nextItems.map(item => item.id);
      if (savedOrder.join(',') !== nextOrder.join(',')) reordered = true;
      const savedById = new Map(savedItems.map(item => [item.id, item]));
      for (const item of nextItems) {
        const prev = savedById.get(item.id);
        if (!prev) continue;
        if (prev.title !== item.title) renamed++;
        if (prev.visible !== item.visible) visibility++;
      }
    }
    if (renamed) { labels.push('카드 제목 ' + renamed + '건'); count += renamed; }
    if (visibility) { labels.push('표시/숨김 ' + visibility + '건'); count += visibility; }
    if (reordered) { labels.push('카드 순서'); count++; }
    if (JSON.stringify(saved.notes) !== JSON.stringify(current.notes)) {
      labels.push('안내 카드 ' + current.notes.length + '개');
      count++;
    }
    if (saved.message && JSON.stringify(saved.message) !== JSON.stringify(current.message)) {
      labels.push('작성 양식');
      count++;
    }
    return { dirty: true, count: Math.max(count, 1), labels };
  }

  function isPageCustomized(page) {
    return JSON.stringify(savedLayout(page)) !== JSON.stringify(defaultPageLayout(page));
  }

  function unsavedPageCount() {
    return Object.keys(editorPages).filter(page => drafts.has(page) && summarizeChanges(page).dirty).length;
  }

  function ensureSelectionValid(page = selection.value) {
    const schema = editorPages[page];
    const layout = currentDraft(page);
    if (activeZone === 'message' && !schema.message) activeZone = 'header';
    if (activeZone === 'filename' && page !== 'finance') activeZone = 'header';
    const allModules = Object.entries(layout.groups).flatMap(([group, items]) => items.map(item => ({ group, id: item.id })));
    if (!selectedModule || !allModules.some(entry => entry.group === selectedModule.group && entry.id === selectedModule.id)) {
      selectedModule = allModules[0] ?? null;
    }
    if (layout.notes.length === 0) selectedNoteIndex = 0;
    else if (selectedNoteIndex >= layout.notes.length) selectedNoteIndex = layout.notes.length - 1;
  }

  function setLinkedHover(target) {
    for (const node of preview.querySelectorAll('.is-linked-hover')) node.classList.remove('is-linked-hover');
    for (const node of editor.querySelectorAll('.is-linked-hover')) node.classList.remove('is-linked-hover');
    if (!target) return;
    for (const node of preview.querySelectorAll('[data-target="' + target + '"]')) node.classList.add('is-linked-hover');
    for (const node of editor.querySelectorAll('[data-target="' + target + '"]')) node.classList.add('is-linked-hover');
  }

  function bindHoverSync(node, target) {
    node.dataset.target = target;
    node.addEventListener('pointerenter', () => setLinkedHover(target));
    node.addEventListener('pointerleave', () => setLinkedHover(null));
    node.addEventListener('focusin', () => setLinkedHover(target));
    node.addEventListener('focusout', () => setLinkedHover(null));
  }

  function updatePageBar() {
    const current = selection.value;
    const schema = editorPages[current];
    const draft = currentDraft(current);
    $('studioCurrentPageTitle').textContent = draft.nav || schema.label;
    $('studioPagePlacement').textContent = schema.placement === 'primary'
      ? '상단 주 메뉴에 표시되는 페이지'
      : '오른쪽 더보기(☰) 메뉴에 표시되는 페이지';

    const openBtn = $('openEditedPage');
    openBtn.hidden = false;
    openBtn.textContent = (draft.nav || schema.label) + ' 페이지 보기 ↗';

    const totalUnsaved = unsavedPageCount();
    const unsavedBadge = $('studioUnsavedTotal');
    unsavedBadge.hidden = totalUnsaved === 0;
    unsavedBadge.textContent = '미저장 페이지 ' + totalUnsaved + '개';
    unsavedBadge.className = totalUnsaved ? 'pill pending' : 'pill normal';

    pageTabs.replaceChildren();
    for (const [page, info] of Object.entries(editorPages)) {
      const pageDraft = drafts.has(page) ? drafts.get(page) : savedLayout(page);
      const dirty = drafts.has(page) && summarizeChanges(page).dirty;
      const customized = isPageCustomized(page);
      const tab = button('', 'studio-page-tab');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(page === current));
      if (page === current) tab.classList.add('is-active');
      if (dirty) tab.classList.add('is-dirty');
      tab.append(
        element('span', info.icon || '▪', 'studio-page-icon'),
        element('span', pageDraft.nav || info.label, 'studio-page-name'),
      );
      if (dirty) {
        const dot = element('span', '수정 중', 'studio-tab-pill dirty');
        tab.append(dot);
      } else if (customized) {
        const dot = element('span', '편집됨', 'studio-tab-pill custom');
        tab.append(dot);
      }
      tab.addEventListener('click', () => switchPage(page));
      pageTabs.append(tab);
    }

    for (const option of selection.options) {
      const page = option.value;
      const pageDraft = drafts.has(page) ? drafts.get(page) : savedLayout(page);
      const dirty = drafts.has(page) && summarizeChanges(page).dirty;
      option.textContent = (pageDraft.nav || editorPages[page].label) + (dirty ? ' (미저장)' : '');
    }
  }

  function updateSaveBar(savedJustNow = false) {
    const page = selection.value;
    const summary = summarizeChanges(page);
    const dot = $('layoutStatusDot');
    const statusText = $('layoutSaveStatus');
    const diffText = $('layoutDiffSummary');
    const saveBtn = $('saveLayout');
    const discardBtn = $('discardLayout');
    const resetBtn = $('resetLayout');

    const isDefaultNow = JSON.stringify(normalizedPageLayout(page, currentDraft(page))) === JSON.stringify(defaultPageLayout(page));
    resetBtn.disabled = saving || isDefaultNow;
    saveBtn.disabled = saving || !summary.dirty;
    discardBtn.hidden = !summary.dirty;
    discardBtn.disabled = saving;

    if (saving) {
      dot.dataset.state = 'saving';
      statusText.textContent = '변경사항을 저장하는 중…';
      diffText.textContent = '';
    } else if (summary.dirty) {
      dot.dataset.state = 'dirty';
      statusText.textContent = '저장 전 변경사항 ' + summary.count + '건';
      diffText.textContent = summary.labels.join(' · ');
    } else if (savedJustNow) {
      dot.dataset.state = 'saved';
      statusText.textContent = '저장 완료 · 모든 기기에 바로 반영되었습니다.';
      diffText.textContent = '실제 페이지 보기 버튼으로 확인해 보세요.';
    } else {
      dot.dataset.state = 'saved';
      statusText.textContent = isPageCustomized(page) ? '사용자 설정이 저장되어 있습니다.' : '기본 구성이 적용되어 있습니다.';
      diffText.textContent = '영역을 클릭해 수정하면 실시간으로 미리보기에 반영됩니다.';
    }
    updateHistoryButtons();
    updatePageBar();
  }

  function updateInspectorTabs() {
    const page = selection.value;
    const schema = editorPages[page];
    const layout = currentDraft(page);
    const allItems = Object.values(layout.groups).flat();
    const visibleItems = allItems.filter(item => item.visible).length;

    const tabs = [
      { id: 'header', label: '제목·메뉴' },
      { id: 'modules', label: '카드·구성', badge: visibleItems + '/' + allItems.length },
      { id: 'notes', label: '안내 카드', badge: String(layout.notes.length) },
    ];
    if (schema.message) tabs.push({ id: 'message', label: '작성 양식' });
    if (page === 'finance') tabs.push({ id: 'filename', label: '파일명 규칙' });

    inspectorTabs.replaceChildren();
    for (const item of tabs) {
      const tab = button('', 'studio-zone-tab');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(activeZone === item.id));
      if (activeZone === item.id) tab.classList.add('is-active');
      tab.append(element('span', item.label));
      if (item.badge) tab.append(element('span', item.badge, 'studio-zone-count'));
      tab.addEventListener('click', () => {
        activeZone = item.id;
        renderStudio();
      });
      inspectorTabs.append(tab);
    }

    const headings = {
      header: '제목 및 메뉴 이름 설정',
      modules: '카드·섹션 구성 설정',
      notes: '하단 안내 카드 관리',
      message: '소통 메시지 작성 양식',
      filename: '영수증 파일명 규칙',
    };
    $('studioInspectorHeading').textContent = headings[activeZone] || '선택한 영역 설정';
  }

  function focusInspectorInput(selector) {
    requestAnimationFrame(() => {
      const target = editor.querySelector(selector);
      if (target) {
        target.focus({ preventScroll: false });
        if (typeof target.select === 'function' && target.tagName === 'INPUT') {
          target.setSelectionRange(target.value.length, target.value.length);
        }
      }
    });
  }

  function moveModuleItem(group, fromIndex, toIndex) {
    const page = selection.value;
    const layout = currentDraft(page);
    const list = layout.groups[group];
    if (!list || toIndex < 0 || toIndex >= list.length || fromIndex === toIndex) return;
    endTypingBurst();
    pushSnapshot(page);
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    selectedModule = { group, id: moved.id };
    renderStudio();
  }

  function toggleModuleVisibility(group, id) {
    const page = selection.value;
    const layout = currentDraft(page);
    const item = layout.groups[group]?.find(entry => entry.id === id);
    if (!item) return;
    endTypingBurst();
    pushSnapshot(page);
    item.visible = !item.visible;
    selectedModule = { group, id };
    renderStudio();
  }

  function addNoteCard() {
    const page = selection.value;
    const layout = currentDraft(page);
    if (layout.notes.length >= 8) return;
    endTypingBurst();
    pushSnapshot(page);
    layout.notes.push({ title: '', body: '' });
    activeZone = 'notes';
    selectedNoteIndex = layout.notes.length - 1;
    renderStudio();
    focusInspectorInput('[data-note-title="' + selectedNoteIndex + '"]');
  }

  async function removeNoteCard(index) {
    const page = selection.value;
    const layout = currentDraft(page);
    const note = layout.notes[index];
    if (!note) return;
    const hasContent = Boolean(note.title.trim() || note.body.trim());
    if (hasContent) {
      const ok = await confirmAction({
        title: '안내 카드를 제거할까요?',
        body: '“' + (note.title.trim() || note.body.trim().slice(0, 30)) + '” 카드를 목록에서 제거합니다. 저장 전이라면 되돌리기(↶)로 복구할 수 있어요.',
        okLabel: '카드 제거',
      });
      if (!ok) return;
    }
    endTypingBurst();
    pushSnapshot(page);
    layout.notes.splice(index, 1);
    selectedNoteIndex = Math.max(0, Math.min(selectedNoteIndex, layout.notes.length - 1));
    renderStudio();
    notify('안내 카드를 제거했어요.');
  }

  function makeInteractive(node, onActivate) {
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.addEventListener('click', event => {
      if (event.target.closest('button, input, a')) return;
      onActivate();
    });
    node.addEventListener('keydown', event => {
      if (event.target !== node) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onActivate();
      }
    });
  }

  function drawPreview() {
    const page = selection.value;
    const schema = editorPages[page];
    const draft = currentDraft(page);
    const layout = normalizedPageLayout(page, draft);
    preview.dataset.viewport = viewportMode;

    const shell = element('div', undefined, 'editor-live-shell studio-canvas-frame');

    // 1. Mini Navigation Bar (click to edit menu label)
    const topbar = element('div', undefined, 'studio-mini-topbar');
    const brand = element('div', undefined, 'studio-mini-brand');
    brand.append(element('span', 'K', 'studio-mini-mark'), element('strong', 'Komked Ops'));
    const navWrap = element('div', undefined, 'studio-mini-nav');
    const navChip = element('div', undefined, 'studio-clickable studio-mini-nav-active' +
      (activeZone === 'header' && selectedHeaderField === 'nav' ? ' is-selected' : ''));
    navChip.append(
      element('span', schema.placement === 'primary' ? '주 메뉴' : '더보기 ☰', 'studio-mini-chip-tag'),
      element('strong', draft.nav.trim() || schema.label),
      element('span', '✎', 'studio-edit-cue'),
    );
    navChip.title = '클릭해서 메뉴 이름 수정';
    bindHoverSync(navChip, 'header:nav');
    makeInteractive(navChip, () => {
      activeZone = 'header';
      selectedHeaderField = 'nav';
      renderStudio();
      focusInspectorInput('[data-header-field="nav"]');
    });
    navWrap.append(navChip);
    topbar.append(brand, navWrap);
    shell.append(topbar);

    // 2. Page Header (click heading or description directly)
    const header = element('header', undefined, 'studio-mini-header');
    const headingBox = element('div', undefined, 'studio-clickable studio-mini-heading' +
      (activeZone === 'header' && selectedHeaderField === 'heading' ? ' is-selected' : ''));
    headingBox.append(
      element('h3', draft.heading.trim() || schema.heading),
      element('span', '제목 수정 ✎', 'studio-edit-cue'),
    );
    bindHoverSync(headingBox, 'header:heading');
    makeInteractive(headingBox, () => {
      activeZone = 'header';
      selectedHeaderField = 'heading';
      renderStudio();
      focusInspectorInput('[data-header-field="heading"]');
    });

    const descText = draft.description.trim();
    const descBox = element('div', undefined, 'studio-clickable studio-mini-desc' +
      (descText ? '' : ' is-empty') +
      (activeZone === 'header' && selectedHeaderField === 'description' ? ' is-selected' : ''));
    descBox.append(
      element('p', descText || '+ 안내 문구 추가하기 (현재 비어 있음)'),
      element('span', '문구 수정 ✎', 'studio-edit-cue'),
    );
    bindHoverSync(descBox, 'header:description');
    makeInteractive(descBox, () => {
      activeZone = 'header';
      selectedHeaderField = 'description';
      renderStudio();
      focusInspectorInput('[data-header-field="description"]');
    });

    header.append(headingBox, descBox);
    shell.append(header);

    // 3. Module Groups
    for (const [group, items] of Object.entries(draft.groups)) {
      const groupSchema = schema.groups[group];
      const groupLayout = groupSchema.layout || 'stack';
      const visibleCount = items.filter(item => item.visible).length;

      const section = element('section', undefined, 'studio-mini-group');
      const groupHead = element('div', undefined, 'studio-mini-group-head');
      groupHead.append(
        element('h4', groupSchema.label),
        element('span', '표시 ' + visibleCount + ' / ' + items.length, 'studio-mini-group-count' + (visibleCount === 0 ? ' is-warn' : '')),
      );
      section.append(groupHead);

      const grid = element('div', undefined, 'studio-mini-cards layout-' + groupLayout);
      const renderedItems = showHiddenCards ? items : items.filter(item => item.visible);

      if (!renderedItems.length) {
        const emptyNotice = element('div', '이 영역의 카드가 모두 숨겨져 있습니다. “숨긴 카드 표시”를 켜서 다시 활성화할 수 있어요.', 'studio-mini-empty');
        grid.append(emptyNotice);
      }

      items.forEach((item, index) => {
        if (!showHiddenCards && !item.visible) return;
        const isSelected = activeZone === 'modules' && selectedModule?.group === group && selectedModule?.id === item.id;
        const card = element('article', undefined, 'studio-clickable studio-mini-card' +
          (item.visible ? '' : ' is-hidden-card') +
          (isSelected ? ' is-selected' : ''));
        const targetKey = 'module:' + group + ':' + item.id;
        bindHoverSync(card, targetKey);

        const canReorder = items.length > 1;
        if (canReorder) {
          card.draggable = true;
          card.addEventListener('dragstart', event => {
            dragState = { group, index };
            card.classList.add('is-dragging');
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', group + ':' + index);
          });
          card.addEventListener('dragend', () => {
            dragState = null;
            for (const el of preview.querySelectorAll('.is-dragging, .is-drop-target')) {
              el.classList.remove('is-dragging', 'is-drop-target');
            }
          });
          card.addEventListener('dragover', event => {
            if (!dragState || dragState.group !== group || dragState.index === index) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            card.classList.add('is-drop-target');
          });
          card.addEventListener('dragleave', () => card.classList.remove('is-drop-target'));
          card.addEventListener('drop', event => {
            if (!dragState || dragState.group !== group) return;
            event.preventDefault();
            const from = dragState.index;
            dragState = null;
            moveModuleItem(group, from, index);
          });
        }

        const cardTop = element('div', undefined, 'studio-mini-card-top');
        const titleGroup = element('div', undefined, 'studio-mini-card-title');
        if (canReorder) {
          const handle = element('span', '⋮⋮', 'studio-drag-handle');
          handle.setAttribute('aria-hidden', 'true');
          handle.title = '드래그해 순서 변경';
          titleGroup.append(handle);
        }
        const displayTitle = itemDisplayTitle(page, group, item);
        titleGroup.append(element('strong', displayTitle));

        const quickActions = element('div', undefined, 'studio-card-quick');
        const visBtn = button(item.visible ? '표시' : '숨김', 'studio-chip-btn' + (item.visible ? '' : ' is-off'));
        visBtn.setAttribute('aria-pressed', String(item.visible));
        visBtn.setAttribute('aria-label', displayTitle + (item.visible ? ' 숨기기' : ' 표시하기'));
        visBtn.title = item.visible ? '클릭해서 숨기기' : '클릭해서 다시 표시';
        visBtn.addEventListener('click', event => {
          event.stopPropagation();
          toggleModuleVisibility(group, item.id);
        });
        quickActions.append(visBtn);

        if (canReorder) {
          const isHorizontal = groupLayout !== 'stack' && viewportMode === 'desktop';
          const prevArrow = isHorizontal ? '←' : '↑';
          const nextArrow = isHorizontal ? '→' : '↓';
          const movePrev = button(prevArrow, 'studio-chip-btn studio-move-btn');
          movePrev.disabled = index === 0;
          movePrev.setAttribute('aria-label', displayTitle + ' 앞으로 이동');
          movePrev.addEventListener('click', event => {
            event.stopPropagation();
            moveModuleItem(group, index, index - 1);
          });
          const moveNext = button(nextArrow, 'studio-chip-btn studio-move-btn');
          moveNext.disabled = index === items.length - 1;
          moveNext.setAttribute('aria-label', displayTitle + ' 뒤로 이동');
          moveNext.addEventListener('click', event => {
            event.stopPropagation();
            moveModuleItem(group, index, index + 1);
          });
          quickActions.append(movePrev, moveNext);
        }

        cardTop.append(titleGroup, quickActions);
        card.append(cardTop);

        const info = editorItemInfo[item.id];
        if (page === 'communication' && item.id === 'composer' && layout.message) {
          const composerMock = element('div', undefined, 'studio-composer-mock');
          composerMock.append(
            element('span', layout.message.field, 'studio-composer-label'),
            element('div', layout.message.placeholder || '메시지 입력란', 'studio-composer-box'),
          );
          const composerFoot = element('div', undefined, 'studio-composer-foot');
          if (layout.message.template) composerFoot.append(element('span', '템플릿 넣기', 'pill normal'));
          composerFoot.append(element('span', layout.message.action, 'pill info'));
          const editFormBtn = button('작성 양식 수정', 'studio-chip-btn');
          editFormBtn.addEventListener('click', event => {
            event.stopPropagation();
            activeZone = 'message';
            renderStudio();
            focusInspectorInput('[data-message-field="field"]');
          });
          composerFoot.append(editFormBtn);
          composerMock.append(composerFoot);
          card.append(composerMock);
        } else {
          const sample = element('p', info?.sample || (item.visible ? '페이지에 표시됩니다.' : '숨김 상태입니다.'), 'studio-mini-sample');
          card.append(sample);
        }

        const defaultName = defaultItemTitle(page, group, item.id);
        if (item.title !== null && item.title.trim() && item.title.trim() !== defaultName) {
          card.append(element('span', '기본: ' + defaultName, 'studio-mini-origin'));
        }
        if (!item.visible) {
          card.append(element('span', '숨김 상태 · 화면에 표시되지 않음', 'studio-hidden-banner'));
        }

        makeInteractive(card, () => {
          activeZone = 'modules';
          selectedModule = { group, id: item.id };
          renderStudio();
          if (item.title !== null) focusInspectorInput('[data-module-title-input]');
        });
        grid.append(card);
      });

      section.append(grid);
      shell.append(section);
    }

    // 4. Page Notes on Canvas + Direct "+ Add Note Card" CTA
    const notesSection = element('section', undefined, 'studio-mini-group studio-mini-notes-group');
    const notesHead = element('div', undefined, 'studio-mini-group-head');
    notesHead.append(
      element('h4', '하단 안내 카드'),
      element('span', draft.notes.length + ' / 8개', 'studio-mini-group-count'),
    );
    notesSection.append(notesHead);

    if (draft.notes.length) {
      const notesGrid = element('div', undefined, 'studio-mini-notes');
      draft.notes.forEach((note, index) => {
        const isSelected = activeZone === 'notes' && selectedNoteIndex === index;
        const card = element('article', undefined, 'studio-clickable studio-mini-card studio-mini-note-card' + (isSelected ? ' is-selected' : ''));
        bindHoverSync(card, 'note:' + index);
        const top = element('div', undefined, 'studio-mini-card-top');
        top.append(
          element('strong', note.title.trim() || '제목 없는 안내 카드 ' + (index + 1)),
          element('span', '편집 ✎', 'studio-edit-cue'),
        );
        card.append(top);
        card.append(element('p', note.body.trim() || '내용을 입력하면 이 자리에 안내 문구가 표시됩니다.', 'studio-mini-sample'));
        makeInteractive(card, () => {
          activeZone = 'notes';
          selectedNoteIndex = index;
          renderStudio();
          focusInspectorInput('[data-note-title="' + index + '"]');
        });
        notesGrid.append(card);
      });
      notesSection.append(notesGrid);
    }

    const addOnCanvas = button(
      draft.notes.length >= 8 ? '안내 카드는 최대 8개까지 추가할 수 있어요' : '+ 이 페이지에 안내 카드 추가하기',
      'studio-canvas-add-btn',
    );
    addOnCanvas.disabled = draft.notes.length >= 8;
    addOnCanvas.addEventListener('click', addNoteCard);
    notesSection.append(addOnCanvas);
    shell.append(notesSection);

    // 5. Contextual shortcut banner for Finance filename tool
    if (page === 'finance') {
      const finBar = element('div', undefined, 'studio-finance-cue' + (activeZone === 'filename' ? ' is-selected' : ''));
      const finInfo = element('div');
      finInfo.append(
        element('strong', '영수증 파일명 규칙 도구'),
        element('p', '결제일·상호명·금액·결제자 순서와 항목을 편집할 수 있어요.', 'workspace-meta'),
      );
      const finBtn = button('파일명 규칙 열기', 'secondary');
      finBtn.addEventListener('click', () => {
        activeZone = 'filename';
        renderStudio();
      });
      finBar.append(finInfo, finBtn);
      shell.append(finBar);
    }

    preview.replaceChildren(shell);
  }

  function labeledInput({ label, value, maxLength = 80, multiline = false, placeholder = '', help = '', defaultValue, dataAttr, burstKey, onChange }) {
    const wrapper = element('div', undefined, 'studio-field-block');
    const head = element('div', undefined, 'studio-field-head');
    const fieldLabel = element('label', label, 'editor-field');
    const meta = element('div', undefined, 'studio-field-meta');
    const counter = element('span', (value ?? '').length + ' / ' + maxLength, 'studio-char-count');
    meta.append(counter);

    let resetChip = null;
    if (defaultValue !== undefined) {
      resetChip = button('기본값', 'studio-inline-reset');
      resetChip.hidden = (value ?? '') === defaultValue;
      resetChip.title = '기본값 “' + (defaultValue || '비어 있음') + '” 복원';
      meta.append(resetChip);
    }

    const input = element(multiline ? 'textarea' : 'input');
    if (multiline) input.rows = 3;
    input.value = value ?? '';
    input.maxLength = maxLength;
    if (placeholder) input.placeholder = placeholder;
    if (dataAttr) input.setAttribute(dataAttr[0], dataAttr[1]);

    const syncMeta = current => {
      counter.textContent = current.length + ' / ' + maxLength;
      if (resetChip) resetChip.hidden = current === defaultValue;
    };

    input.addEventListener('input', () => {
      recordTypingSnapshot(burstKey);
      onChange(input.value);
      syncMeta(input.value);
      drawPreview();
      updateSaveBar();
    });
    input.addEventListener('blur', endTypingBurst);

    if (resetChip) {
      resetChip.addEventListener('click', () => {
        endTypingBurst();
        pushSnapshot();
        input.value = defaultValue;
        onChange(defaultValue);
        syncMeta(defaultValue);
        drawPreview();
        updateSaveBar();
        input.focus();
      });
    }

    head.append(fieldLabel, meta);
    fieldLabel.htmlFor = 'studio-input-' + burstKey.replace(/[^a-z0-9_-]/gi, '-');
    input.id = fieldLabel.htmlFor;
    wrapper.append(head, input);
    if (help) wrapper.append(element('p', help, 'studio-field-help'));
    return wrapper;
  }

  function drawHeaderInspector(page, layout) {
    const schema = editorPages[page];
    const defaults = defaultPageLayout(page);

    const intro = element('div', undefined, 'studio-section-intro');
    intro.append(
      element('h3', '페이지 기본 문구'),
      element('p', schema.placement === 'primary'
        ? '메뉴 이름은 화면 상단 주 메뉴에, 제목과 안내 문구는 페이지 맨 위에 표시됩니다.'
        : '메뉴 이름은 오른쪽 더보기(☰) 메뉴에, 제목과 안내 문구는 페이지 맨 위에 표시됩니다.', 'workspace-empty'),
    );
    editor.append(intro);

    const navBlock = labeledInput({
      label: '메뉴 이름',
      value: layout.nav,
      maxLength: 80,
      placeholder: defaults.nav,
      defaultValue: defaults.nav,
      help: '비워두면 저장 시 기본 이름(“' + defaults.nav + '”)이 유지됩니다.',
      dataAttr: ['data-header-field', 'nav'],
      burstKey: 'header:nav',
      onChange: value => { layout.nav = value; },
    });
    bindHoverSync(navBlock, 'header:nav');
    navBlock.addEventListener('focusin', () => { selectedHeaderField = 'nav'; drawPreview(); });

    const headingBlock = labeledInput({
      label: '페이지 제목',
      value: layout.heading,
      maxLength: 80,
      placeholder: defaults.heading,
      defaultValue: defaults.heading,
      help: '페이지에 들어왔을 때 가장 크게 보이는 제목입니다.',
      dataAttr: ['data-header-field', 'heading'],
      burstKey: 'header:heading',
      onChange: value => { layout.heading = value; },
    });
    bindHoverSync(headingBlock, 'header:heading');
    headingBlock.addEventListener('focusin', () => { selectedHeaderField = 'heading'; drawPreview(); });

    const descBlock = labeledInput({
      label: '페이지 안내 문구 (선택)',
      value: layout.description,
      maxLength: 220,
      multiline: true,
      placeholder: defaults.description,
      defaultValue: defaults.description,
      help: '비워두면 안내 문구 영역이 깔끔하게 숨겨집니다.',
      dataAttr: ['data-header-field', 'description'],
      burstKey: 'header:description',
      onChange: value => { layout.description = value; },
    });
    bindHoverSync(descBlock, 'header:description');
    descBlock.addEventListener('focusin', () => { selectedHeaderField = 'description'; drawPreview(); });

    editor.append(navBlock, headingBlock, descBlock);
  }

  function drawModulesInspector(page, layout) {
    const schema = editorPages[page];
    const groupKey = selectedModule?.group;
    const list = layout.groups[groupKey] ?? [];
    const index = list.findIndex(item => item.id === selectedModule?.id);
    const activeItem = index >= 0 ? list[index] : null;

    if (activeItem) {
      const groupSchema = schema.groups[groupKey];
      const defaultName = defaultItemTitle(page, groupKey, activeItem.id);
      const info = editorItemInfo[activeItem.id];

      const focusCard = element('section', undefined, 'studio-focus-card');
      const focusTop = element('div', undefined, 'studio-focus-top');
      focusTop.append(
        element('span', groupSchema.label + ' · ' + (index + 1) + ' / ' + list.length, 'studio-focus-crumb'),
        element('span', activeItem.visible ? '표시 중' : '숨김', 'pill ' + (activeItem.visible ? 'info' : 'normal')),
      );
      focusCard.append(focusTop);
      focusCard.append(element('h3', itemDisplayTitle(page, groupKey, activeItem)));
      if (info?.hint) focusCard.append(element('p', info.hint, 'studio-focus-hint'));

      if (activeItem.title !== null) {
        const titleInput = labeledInput({
          label: '카드 제목',
          value: activeItem.title,
          maxLength: 80,
          placeholder: defaultName,
          defaultValue: defaultName,
          help: '기본 이름: ' + defaultName,
          dataAttr: ['data-module-title-input', activeItem.id],
          burstKey: 'module:' + groupKey + ':' + activeItem.id,
          onChange: value => { activeItem.title = value; },
        });
        focusCard.append(titleInput);
      } else {
        focusCard.append(element('p', '이 영역은 제목이 고정된 핵심 화면 블록입니다. 표시 여부와 위치만 조정할 수 있어요.', 'studio-fixed-note'));
      }

      // Visibility Switch
      const switchRow = element('div', undefined, 'studio-switch-row');
      const switchText = element('div');
      switchText.append(
        element('strong', '화면에 표시'),
        element('p', activeItem.visible ? '현재 이 카드가 팀원들에게 보입니다.' : '숨김 상태라 페이지에 표시되지 않습니다.', 'workspace-meta'),
      );
      const toggleBtn = button(activeItem.visible ? '켜짐' : '꺼짐', 'studio-switch' + (activeItem.visible ? ' is-on' : ''));
      toggleBtn.setAttribute('role', 'switch');
      toggleBtn.setAttribute('aria-checked', String(activeItem.visible));
      toggleBtn.addEventListener('click', () => toggleModuleVisibility(groupKey, activeItem.id));
      switchRow.append(switchText, toggleBtn);
      focusCard.append(switchRow);

      // Reorder Controls
      if (list.length > 1) {
        const orderRow = element('div', undefined, 'studio-order-row');
        orderRow.append(element('span', '배치 순서 (' + (index + 1) + '번째 / 총 ' + list.length + '개)', 'workspace-meta'));
        const orderBtns = element('div', undefined, 'studio-order-btns');
        const prev = button('← 앞으로', 'secondary');
        prev.disabled = index === 0;
        prev.addEventListener('click', () => moveModuleItem(groupKey, index, index - 1));
        const next = button('뒤로 →', 'secondary');
        next.disabled = index === list.length - 1;
        next.addEventListener('click', () => moveModuleItem(groupKey, index, index + 1));
        orderBtns.append(prev, next);
        orderRow.append(orderBtns);
        focusCard.append(orderRow);
      }

      bindHoverSync(focusCard, 'module:' + groupKey + ':' + activeItem.id);
      editor.append(focusCard);
    }

    // Compact full-page module directory for rapid navigation & batch toggling
    const directory = element('div', undefined, 'studio-module-directory');
    directory.append(element('h3', '이 페이지의 모든 카드 목록', 'studio-dir-title'));
    for (const [group, items] of Object.entries(layout.groups)) {
      const groupSchema = schema.groups[group];
      const groupWrap = element('div', undefined, 'studio-dir-group');
      groupWrap.append(element('div', groupSchema.label, 'studio-dir-label'));
      if (items.every(item => !item.visible)) {
        groupWrap.append(element('p', '이 영역의 카드가 모두 숨겨져 있어요. 최소 1개 이상 표시하는 것을 권장합니다.', 'studio-warn-note'));
      }
      const ul = element('ul', undefined, 'studio-dir-list');
      items.forEach((item, idx) => {
        const isCurrent = selectedModule?.group === group && selectedModule?.id === item.id;
        const li = element('li', undefined, 'studio-dir-item' + (isCurrent ? ' is-selected' : '') + (item.visible ? '' : ' is-off'));
        bindHoverSync(li, 'module:' + group + ':' + item.id);

        const selectBtn = button('', 'studio-dir-select');
        selectBtn.append(
          element('span', String(idx + 1), 'studio-dir-num'),
          element('span', itemDisplayTitle(page, group, item), 'studio-dir-name'),
        );
        selectBtn.addEventListener('click', () => {
          selectedModule = { group, id: item.id };
          renderStudio();
        });

        const miniActions = element('div', undefined, 'studio-dir-actions');
        const vis = button(item.visible ? '표시' : '숨김', 'studio-chip-btn' + (item.visible ? '' : ' is-off'));
        vis.setAttribute('aria-pressed', String(item.visible));
        vis.addEventListener('click', () => toggleModuleVisibility(group, item.id));
        miniActions.append(vis);
        if (items.length > 1) {
          const up = button('↑', 'studio-chip-btn');
          up.disabled = idx === 0;
          up.setAttribute('aria-label', itemDisplayTitle(page, group, item) + ' 위로');
          up.addEventListener('click', () => moveModuleItem(group, idx, idx - 1));
          const down = button('↓', 'studio-chip-btn');
          down.disabled = idx === items.length - 1;
          down.setAttribute('aria-label', itemDisplayTitle(page, group, item) + ' 아래로');
          down.addEventListener('click', () => moveModuleItem(group, idx, idx + 1));
          miniActions.append(up, down);
        }
        li.append(selectBtn, miniActions);
        ul.append(li);
      });
      groupWrap.append(ul);
      directory.append(groupWrap);
    }
    editor.append(directory);
  }

  function drawNotesInspector(page, layout) {
    const intro = element('div', undefined, 'studio-section-intro');
    intro.append(
      element('h3', '하단 안내 카드 (' + layout.notes.length + ' / 8)'),
      element('p', '팀 공지, 업무 기준, 자주 쓰는 링크 설명 등을 페이지 맨 아래에 카드로 붙일 수 있어요.', 'workspace-empty'),
    );
    const addBtn = button('+ 새 안내 카드 추가', 'secondary studio-add-note-btn');
    addBtn.id = 'addLayoutNote';
    addBtn.disabled = layout.notes.length >= 8;
    addBtn.addEventListener('click', addNoteCard);
    editor.append(intro, addBtn);

    if (!layout.notes.length) {
      const empty = element('div', undefined, 'studio-empty-box');
      empty.append(
        element('strong', '아직 추가된 안내 카드가 없어요'),
        element('p', '위 버튼이나 미리보기 하단의 추가 버튼을 눌러 첫 안내 카드를 만들어 보세요.', 'workspace-empty'),
      );
      editor.append(empty);
      return;
    }

    layout.notes.forEach((note, index) => {
      const box = element('section', undefined, 'studio-note-editor-card' + (selectedNoteIndex === index ? ' is-selected' : ''));
      bindHoverSync(box, 'note:' + index);
      box.addEventListener('focusin', () => {
        if (selectedNoteIndex !== index) {
          selectedNoteIndex = index;
          drawPreview();
        }
      });

      const head = element('div', undefined, 'studio-note-editor-head');
      head.append(element('strong', '안내 카드 ' + (index + 1)));
      const actions = element('div', undefined, 'studio-dir-actions');
      if (layout.notes.length > 1) {
        const up = button('↑', 'studio-chip-btn');
        up.disabled = index === 0;
        up.setAttribute('aria-label', '안내 카드 ' + (index + 1) + ' 위로');
        up.addEventListener('click', () => {
          endTypingBurst();
          pushSnapshot(page);
          [layout.notes[index], layout.notes[index - 1]] = [layout.notes[index - 1], layout.notes[index]];
          selectedNoteIndex = index - 1;
          renderStudio();
        });
        const down = button('↓', 'studio-chip-btn');
        down.disabled = index === layout.notes.length - 1;
        down.setAttribute('aria-label', '안내 카드 ' + (index + 1) + ' 아래로');
        down.addEventListener('click', () => {
          endTypingBurst();
          pushSnapshot(page);
          [layout.notes[index], layout.notes[index + 1]] = [layout.notes[index + 1], layout.notes[index]];
          selectedNoteIndex = index + 1;
          renderStudio();
        });
        actions.append(up, down);
      }
      const remove = button('삭제', 'studio-chip-btn studio-chip-danger');
      remove.addEventListener('click', () => void removeNoteCard(index));
      actions.append(remove);
      head.append(actions);
      box.append(head);

      box.append(
        labeledInput({
          label: '카드 제목',
          value: note.title,
          maxLength: 80,
          placeholder: '예: 주간 보고 제출 안내',
          dataAttr: ['data-note-title', String(index)],
          burstKey: 'note:' + index + ':title',
          onChange: value => { note.title = value; },
        }),
        labeledInput({
          label: '카드 내용',
          value: note.body,
          maxLength: 1000,
          multiline: true,
          placeholder: '팀원에게 보여줄 안내 내용을 적어 주세요.',
          dataAttr: ['data-note-body', String(index)],
          burstKey: 'note:' + index + ':body',
          onChange: value => { note.body = value; },
        }),
      );
      editor.append(box);
    });
  }

  function drawMessageInspector(page, layout) {
    const defaults = defaultPageLayout(page).message;
    const intro = element('div', undefined, 'studio-section-intro');
    intro.append(
      element('h3', '메시지 작성 방식'),
      element('p', '소통 페이지 상단의 입력창 라벨, 예시 문구, 버튼 문구와 작성 템플릿을 설정합니다.', 'workspace-empty'),
    );
    editor.append(intro);

    const fields = [
      ['field', '입력란 이름', 80, false, '예: 팀 공지 · 메시지', '입력창 위에 표시되는 이름입니다.'],
      ['placeholder', '입력 예시 문구', 180, false, '예: 오늘 공유할 소식을 적어 주세요.', '아무것도 입력하지 않았을 때 흐리게 보이는 안내 문구입니다.'],
      ['action', '게시 버튼 문구', 80, false, '예: 메시지 올리기', '작성 완료 버튼에 표시되는 글자입니다.'],
      ['template', '자주 쓰는 작성 템플릿 (선택)', 1000, true, '예: [안건]\n[진행 상황]\n[요청 사항]', '내용을 입력하면 작성창 옆에 “템플릿 넣기” 버튼이 나타납니다.'],
    ];
    for (const [key, label, maxLength, multiline, placeholder, help] of fields) {
      editor.append(labeledInput({
        label,
        value: layout.message[key],
        maxLength,
        multiline,
        placeholder,
        help,
        defaultValue: defaults[key],
        dataAttr: ['data-message-field', key],
        burstKey: 'message:' + key,
        onChange: value => { layout.message[key] = value; },
      }));
    }
  }

  function drawInspector() {
    const page = selection.value;
    const layout = currentDraft(page);
    const isFilename = page === 'finance' && activeZone === 'filename';
    $('financeFilenameEditor').hidden = !isFilename;
    editor.hidden = isFilename;
    if (isFilename) return;

    editor.replaceChildren();
    if (activeZone === 'header') drawHeaderInspector(page, layout);
    else if (activeZone === 'modules') drawModulesInspector(page, layout);
    else if (activeZone === 'notes') drawNotesInspector(page, layout);
    else if (activeZone === 'message' && layout.message) drawMessageInspector(page, layout);
  }

  function renderStudio(savedJustNow = false) {
    if (!settingsReady || !administrator) return;
    ensureSelectionValid();
    updateInspectorTabs();
    drawInspector();
    drawPreview();
    updateSaveBar(savedJustNow);
  }

  function switchPage(nextPage) {
    if (!Object.hasOwn(editorPages, nextPage)) return;
    endTypingBurst();
    selection.value = nextPage;
    $('layoutError').textContent = '';
    selectedModule = null;
    selectedNoteIndex = 0;
    if (activeZone === 'message' && !editorPages[nextPage].message) activeZone = 'header';
    if (activeZone === 'filename' && nextPage !== 'finance') activeZone = 'header';
    renderStudio();
  }

  function undoCurrentPage() {
    const page = selection.value;
    const history = pageHistory(page);
    if (!history.undo.length || saving) return;
    endTypingBurst();
    history.redo.push(structuredClone(currentDraft(page)));
    drafts.set(page, history.undo.pop());
    renderStudio();
    notify('이전 단계로 되돌렸어요.');
  }

  function redoCurrentPage() {
    const page = selection.value;
    const history = pageHistory(page);
    if (!history.redo.length || saving) return;
    endTypingBurst();
    history.undo.push(structuredClone(currentDraft(page)));
    drafts.set(page, history.redo.pop());
    renderStudio();
    notify('변경사항을 다시 실행했어요.');
  }

  selection.addEventListener('change', () => switchPage(selection.value));
  $('undoLayout').addEventListener('click', undoCurrentPage);
  $('redoLayout').addEventListener('click', redoCurrentPage);

  $('openEditedPage').addEventListener('click', () => {
    const target = selection.value;
    if (!target) return;
    document.querySelector('.nav button[data-page="' + target + '"]')?.click();
  });

  for (const btn of $('previewViewport').querySelectorAll('button[data-viewport]')) {
    btn.addEventListener('click', () => {
      viewportMode = btn.dataset.viewport;
      for (const other of $('previewViewport').querySelectorAll('button[data-viewport]')) {
        other.setAttribute('aria-pressed', String(other.dataset.viewport === viewportMode));
      }
      drawPreview();
    });
  }

  $('previewShowHidden').addEventListener('change', event => {
    showHiddenCards = event.target.checked;
    drawPreview();
  });

  $('discardLayout').addEventListener('click', () => {
    const page = selection.value;
    if (!summarizeChanges(page).dirty) return;
    endTypingBurst();
    pushSnapshot(page);
    drafts.set(page, structuredClone(savedLayout(page)));
    $('layoutError').textContent = '';
    renderStudio();
    notify('저장 전 변경사항을 취소했어요. 필요하면 되돌리기(↶)로 복구할 수 있어요.');
  });

  $('resetLayout').addEventListener('click', async () => {
    const page = selection.value;
    const label = editorPages[page].label;
    const ok = await confirmAction({
      title: '기본값으로 초기화할까요?',
      body: '“' + label + '” 페이지의 문구·카드 순서·안내 카드를 초기 기본값으로 되돌립니다. 마지막에 “변경사항 저장”을 눌러야 서버에 반영되며, 저장 전에는 되돌리기(↶)로 취소할 수 있어요.',
      okLabel: '기본값 불러오기',
    });
    if (!ok) return;
    endTypingBurst();
    pushSnapshot(page);
    drafts.set(page, defaultPageLayout(page));
    $('layoutError').textContent = '';
    renderStudio();
    notify('기본값을 불러왔어요. 반영하려면 변경사항 저장을 눌러 주세요.');
  });

  document.addEventListener('keydown', event => {
    const settingsView = document.querySelector('[data-view="settings"]');
    if (!settingsReady || !administrator || !settingsView || settingsView.hidden || confirmDialog?.open) return;
    const mod = event.metaKey || event.ctrlKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      if (!$('saveLayout').disabled) form.requestSubmit();
      return;
    }
    const inText = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (inText) return;
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      undoCurrentPage();
    } else if ((key === 'z' && event.shiftKey) || key === 'y') {
      event.preventDefault();
      redoCurrentPage();
    }
  });

  window.addEventListener('beforeunload', event => {
    if (administrator && unsavedPageCount() > 0) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!settingsReady || !administrator || saving) return;
    const page = selection.value;
    if (!summarizeChanges(page).dirty) return;
    endTypingBurst();
    const settings = normalizedPageLayout(page, currentDraft(page));
    const error = $('layoutError');
    error.textContent = '';
    saving = true;
    updateSaveBar();
    const controls = [selection, ...form.elements].filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    let savedOk = false;
    try {
      const result = await api('layouts', { page, settings, version: pages[page]?.version ?? 0 });
      pages[page] = result;
      drafts.delete(page);
      applyPage(page, result.settings);
      notify('“' + result.settings.nav + '” 페이지 구성을 저장했어요.');
      savedOk = true;
    } catch (failure) {
      error.textContent = failure.message === 'version_conflict'
        ? '이 페이지가 다른 기기에서 변경됐어요. 페이지를 새로고침해 최신 구성을 확인해 주세요.'
        : '저장하지 못했어요. 네트워크 연결과 관리자 권한을 확인해 주세요.';
    } finally {
      controls.forEach(control => { control.disabled = false; });
      saving = false;
      if (savedOk) renderStudio(true);
      else updateSaveBar(false);
    }
  });

  const metricDialog = $('channelMetricDialog');
  const metricForm = $('channelMetricForm');
  const metricChannel = $('channelMetricChannel') || $('metricChannel');
  const metricDay = $('metricDay');
  const channelHistory = $('channelHistory');
  const numbers = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
  const dates = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium' });
  const formatDate = day => dates.format(new Date(day + 'T00:00:00+09:00'));
  let sheetRecords = [];
  let manualRecords = [];
  let sourceStatus = [];
  let sourceLoading = false;
  let metricsLoaded = false;
  let manualFailed = false;
  let pageSize = 25;
  let channelUpdatedAt, channelCapture;

  function cardRecords() {
    return [...manualRecords, ...sheetRecords].sort((a, b) => b.day.localeCompare(a.day) ||
      Number(b.source === 'manual') - Number(a.source === 'manual'));
  }

  function hasMetric(value) {
    return Number.isFinite(value) || (typeof value === 'string' && /^\d[\d,]*\(\d[\d,]*\)$/.test(value));
  }

  function formatMetric(value, key) {
    if (typeof value === 'string') return value;
    return numbers.format(value) + (key.endsWith('Rate') ? '%' : '');
  }

  function renderChannels() {
    const allRecords = cardRecords();
    const start = $('channelStart').value;
    const end = $('channelEnd').value;
    const validRange = !start || !end || start <= end;
    const records = validRange ? allRecords.filter(record => (!start || record.day >= start) && (!end || record.day <= end)) : [];
    $('channelRangeStatus').textContent = validRange ? '' : '종료일을 시작일 이후로 선택해 주세요.';
    $('channelExport').disabled = !records.length;
    for (const [key, channel] of Object.entries(channelMetrics)) {
      const card = document.querySelector('[data-channel-values="' + key + '"]');
      const candidates = records.filter(record => record.channel === key);
      const definition = element('dl', undefined, 'channel-metrics');
      for (const [metric, label] of Object.entries(channel.metrics)) {
        if (channel.sheetOnly && !candidates.some(record => hasMetric(record.values[metric]))) continue;
        const row = element('div');
        const match = candidates.find(record => hasMetric(record.values[metric]));
        row.append(element('dt', label), element('dd', match ? formatMetric(match.values[metric], metric) : '—'));
        if (match) {
          const metadata = formatDate(match.day) + (match.period ? ' · ' + match.period : '');
          row.append(element('span', metadata + ' · ' + (match.source === 'manual' ? '직접 기록' : 'Google Sheets'), 'workspace-meta'));
          const prior = allRecords.find(record => record.channel === key && record.day < (start || match.day) && Number.isFinite(record.values[metric]));
          if (prior && Number.isFinite(match.values[metric]) && ['subscribers', 'followers', 'audience', 'posts'].includes(metric)) {
            const delta = match.values[metric] - prior.values[metric];
            row.append(element('small', formatDate(prior.day) + ' 대비 ' + (delta > 0 ? '+' : '') + numbers.format(delta), 'channel-change'));
          }
        }
        definition.append(row);
      }
      if (!candidates.length && !sourceLoading) card.replaceChildren(element('p','표시할 수치가 없습니다.', 'workspace-empty'));
      else card.replaceChildren(definition);
    }

    const selected = $('channelFilter').value;
    const shown = records.filter(row => !selected || row.channel === selected);
    channelHistory.replaceChildren();
    if (!shown.length) {
      channelHistory.append(element('p', sourceLoading ? '원본 기록을 불러오는 중…' : '표시할 기록이 없습니다.', 'workspace-empty'));
    } else {
      const list = element('ul', undefined, 'workspace-list channel-history');
      for (const record of shown.slice(0, pageSize)) {
        const channel = channelMetrics[record.channel];
        const row = element('li');
        const head = element('div', undefined, 'channel-record-head');
        head.append(element('strong', channel.label + ' · ' + formatDate(record.day)));
        const source = record.source === 'manual' ? '직접 기록' : 'Google Sheets';
        head.append(element('span', record.period ? source + ' · ' + record.period : source, 'workspace-meta'));
        if (administrator && record.source === 'manual') {
          const edit = button('수정');
          edit.addEventListener('click', () => openMetric(record));
          head.append(edit);
        }
        row.append(head, element('p', Object.entries(channel.metrics)
          .filter(([key]) => hasMetric(record.values[key]))
          .map(([key, label]) => label + ' ' + formatMetric(record.values[key], key)).join(' · '), 'workspace-empty'));
        list.append(row);
      }
      channelHistory.append(list);
      if (shown.length > pageSize) {
        const more = button('이전 기록 더 보기');
        more.addEventListener('click', () => { pageSize += 25; renderChannels(); });
        channelHistory.append(more);
      }
    }
    $('reloadChannels').disabled = sourceLoading;
    const status = $('channelStatus');
    if (sourceLoading) status.textContent = 'Google Sheets 기록을 불러오는 중…';
    else if (sourceStatus.some(item => item.status !== 'ok')) {
      status.textContent = sheetRecords.length
        ? '시트 일부를 불러오지 못했어요. 표시된 기록의 기준일을 확인하세요.'
        : '시트 기록을 불러오지 못했어요. 원본 접근 권한을 확인해 주세요.';
      if (sourceStatus.some(item => ['sign_in_required', 'reauthentication_required'].includes(item.code))) {
        const signIn = element('a', 'Google Sheets 연결 확인', 'source-link');
        signIn.href = '/signin-with-chatgpt?return_to=' + encodeURIComponent('/#channels');
        signIn.target = '_top';
        status.append(' ', signIn);
      }
    } else if (channelCapture) {
      status.textContent = 'Google 시트 · ' + new Date(channelCapture).toLocaleString('ko-KR', {timeZone:'Asia/Seoul'}) + ' 기준 · 읽기 전용' +
        (manualFailed ? ' · 직접 기록을 불러오지 못했습니다.' : '');
    } else if (metricsLoaded) {
      status.textContent = manualFailed
        ? 'Google Sheets 기록만 표시 중입니다. 직접 기록을 불러오지 못했어요.'
        : '매시간 자동 업데이트 · 최근 ' + new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' }).format(channelUpdatedAt || new Date()) + ' 갱신';
    }
  }

  for (const id of ['channelStart', 'channelEnd']) $(id).addEventListener('change', () => { pageSize = 25; renderChannels(); });
  $('channelExport').onclick = () => {
    const start = $('channelStart').value, end = $('channelEnd').value, selected = $('channelFilter').value;
    const records = cardRecords().filter(record => (!start || record.day >= start) && (!end || record.day <= end) && (!selected || record.channel === selected));
    const rows = [['채널', '기준일', '기간', '원본', '지표', '값']];
    for (const record of records) {
      const channel = channelMetrics[record.channel];
      if (!channel) continue;
      for (const [key, label] of Object.entries(channel.metrics)) {
        if (hasMetric(record.values[key])) rows.push([channel.label, record.day, record.period, record.source === 'manual' ? '직접 기록' : 'Google Sheets', label, formatMetric(record.values[key], key)]);
      }
    }
    if (rows.length <= 1) return;
    const csv = '\ufeff' + rows.map(row => row.map(window.komkedOpsRules.csvCell).join(',')).join('\r\n');
    const link = element('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = 'KOMKED-채널성과.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  async function loadChannels() {
    if (sourceLoading) return;
    sourceLoading = true;
    renderChannels();
    const [sheet, manual] = await Promise.allSettled([api('channel-source', {}), api('channels')]);
    if (sheet.status === 'fulfilled') {
      const value = sheet.value;
      sourceStatus = Array.isArray(value.sources) ? value.sources : [];
      sheetRecords = Array.isArray(value.records) ? value.records : [];
      channelCapture = value.capturedAt;
    } else {
      sourceStatus = [{ status: 'error', code: sheet.reason.message }];
    }
    if (manual.status === 'fulfilled') {
      manualFailed = !Array.isArray(manual.value.records);
      if (!manualFailed) manualRecords = manual.value.records;
    } else manualFailed = true;
    sourceLoading = false;
    metricsLoaded = true;
    channelUpdatedAt = new Date();
    renderChannels();
  }

  function renderMetricFields(values) {
    const channel = channelMetrics[metricChannel.value];
    $('metricFields').replaceChildren(...Object.entries(channel.metrics).map(([key, label]) => {
      const control = element('label', label);
      const input = element('input');
      input.type = 'number';
      input.min = '0';
      input.name = key;
      input.inputMode = key.endsWith('Rate') ? 'decimal' : 'numeric';
      input.step = key.endsWith('Rate') ? '0.01' : '1';
      input.max = key.endsWith('Rate') ? '100' : String(Number.MAX_SAFE_INTEGER);
      input.value = values?.[key] ?? '';
      control.append(input);
      return control;
    }));
  }

  function openMetric(record) {
    if (!administrator) return;
    metricForm.reset();
    metricChannel.disabled = Boolean(record);
    metricDay.readOnly = Boolean(record);
    const selected = $('channelFilter').value;
    metricChannel.value = record?.channel || (channelMetrics[selected]?.sheetOnly ? '' : selected) || 'youtube';
    metricDay.value = record?.day || window.komkedClock.today();
    $('metricPeriod').value = record?.period || '';
    $('metricError').textContent = '';
    renderMetricFields(record?.values);
    metricDialog.showModal();
  }

  $('addChannelMetric').addEventListener('click', () => openMetric());
  $('cancelMetric').addEventListener('click', () => metricDialog.close());
  metricChannel.addEventListener('change', () => renderMetricFields());
  $('channelFilter').addEventListener('change', () => { pageSize = 25; renderChannels(); });
  $('reloadChannels').addEventListener('click', () => void loadChannels());
  metricForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!administrator) return;
    const submit = metricForm.querySelector('[type="submit"]');
    if (submit.disabled) return;
    const values = Object.fromEntries([...$('metricFields').querySelectorAll('input')]
      .filter(input => input.value !== '').map(input => [input.name, input.valueAsNumber]));
    const error = $('metricError');
    if (!Object.keys(values).length) {
      error.textContent = '수치를 하나 이상 입력해 주세요.';
      return;
    }
    error.textContent = '';
    submit.disabled = true;
    try {
      const { record } = await api('channels', {
        channel: metricChannel.value, day: metricDay.value, period: $('metricPeriod').value, values,
      });
      manualRecords = [record, ...manualRecords.filter(item => item.channel !== record.channel || item.day !== record.day)];
      renderChannels();
      metricDialog.close();
      notify('채널 수치를 저장했어요.');
    } catch {
      error.textContent = '기록을 저장하지 못했어요. 연결과 입력값을 확인해 주세요.';
    } finally {
      submit.disabled = false;
    }
  });

  // =========================================================================
  // TOP-BAR NAVIGATION CUSTOMIZER (SETTINGS TAB)
  // =========================================================================
  function navCatalogMap() {
    const items = typeof navPageCatalog !== 'undefined' ? navPageCatalog : [];
    return new Map(items.map(item => [item.id, item]));
  }

  function navPageDisplay(id) {
    const meta = navCatalogMap().get(id) || { id, label: id, icon: '•' };
    const customLabel = pages[id]?.settings?.nav;
    const domLabel = document.querySelector('[data-page="' + id + '"] [data-page-label]')?.textContent;
    return { id, icon: meta.icon, label: customLabel || domLabel || meta.label };
  }

  function setStudioMode(mode) {
    studioMode = mode === 'page' ? 'page' : 'nav';
    const navTab = $('studioNavTab');
    const pageTab = $('studioPageTab');
    const navPanel = $('studioNavPanel');
    const pagePanel = $('studioPagePanel');
    if (navTab) {
      navTab.classList.toggle('is-active', studioMode === 'nav');
      navTab.setAttribute('aria-selected', String(studioMode === 'nav'));
    }
    if (pageTab) {
      pageTab.classList.toggle('is-active', studioMode === 'page');
      pageTab.setAttribute('aria-selected', String(studioMode === 'page'));
    }
    if (navPanel) navPanel.hidden = studioMode !== 'nav';
    if (pagePanel) pagePanel.hidden = studioMode !== 'page';
    if ($('openEditedPage')) $('openEditedPage').hidden = !administrator || studioMode !== 'page';
    if (studioMode === 'nav') renderNavManager();
  }

  $('studioNavTab')?.addEventListener('click', () => setStudioMode('nav'));
  $('studioPageTab')?.addEventListener('click', () => setStudioMode('page'));

  function isNavDirty() {
    return JSON.stringify(normalizedNavLayout(navDraft)) !== JSON.stringify(normalizedNavLayout(navSaved.settings));
  }

  function moveNavItem(id, targetZone, targetIndex = null) {
    const next = normalizedNavLayout(navDraft);
    next.top = next.top.filter(x => x !== id);
    next.drawer = next.drawer.filter(x => x !== id);
    const list = targetZone === 'drawer' ? next.drawer : next.top;
    if (targetIndex === null || targetIndex < 0 || targetIndex > list.length) list.push(id);
    else list.splice(targetIndex, 0, id);
    navDraft = normalizedNavLayout(next);
    renderNavManager();
  }

  function stepNavItem(zone, index, delta) {
    const next = normalizedNavLayout(navDraft);
    const list = zone === 'drawer' ? next.drawer : next.top;
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    navDraft = normalizedNavLayout(next);
    renderNavManager();
  }

  function renderNavZone(container, zone, items) {
    if (!container) return;
    container.replaceChildren();
    const liveMetrics = window.komkedTopNav?.getState?.().metrics || { visibleTop: [], overflowed: [] };
    const overflowSet = new Set(liveMetrics.overflowed || []);
    const dirty = isNavDirty();

    if (!items.length) {
      container.append(element(
        'div',
        zone === 'drawer'
          ? '여기로 페이지를 옮기거나 드래그하면 항상 메뉴바(☰) 안에 보관됩니다. 현재는 모든 페이지가 상단 바에 배치되어 있어요.'
          : '상단 바에 둘 페이지가 없습니다. 오른쪽에서 페이지를 상단으로 옮겨 주세요.',
        'studio-nav-empty',
      ));
      return;
    }

    items.forEach((id, index) => {
      const info = navPageDisplay(id);
      const row = element('div', undefined, 'studio-nav-item');
      row.draggable = true;
      row.dataset.navId = id;
      row.dataset.navZone = zone;

      row.addEventListener('dragstart', e => {
        navDrag = { id, zone };
        row.classList.add('is-dragging');
        e.dataTransfer?.setData('text/plain', id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', () => {
        navDrag = null;
        row.classList.remove('is-dragging');
        for (const el of document.querySelectorAll('.studio-nav-item.is-over, .studio-nav-zone.is-over')) {
          el.classList.remove('is-over');
        }
      });
      row.addEventListener('dragover', e => {
        if (!navDrag || navDrag.id === id) return;
        e.preventDefault();
        row.classList.add('is-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('is-over'));
      row.addEventListener('drop', e => {
        if (!navDrag || navDrag.id === id) return;
        e.preventDefault();
        e.stopPropagation();
        row.classList.remove('is-over');
        moveNavItem(navDrag.id, zone, index);
      });

      const handle = element('span', '⋮⋮', 'studio-nav-handle');
      handle.setAttribute('aria-hidden', 'true');
      const orderNum = element('span', String(index + 1), 'studio-nav-rank');
      const icon = element('span', info.icon, 'studio-nav-icon');
      icon.setAttribute('aria-hidden', 'true');
      const nameWrap = element('div', undefined, 'studio-nav-name');
      nameWrap.append(element('strong', info.label));
      if (zone === 'top' && !dirty && overflowSet.has(id)) {
        nameWrap.append(element('span', '현재 창 너비 초과 → 메뉴바 자동 이동', 'studio-nav-overflow-tag'));
      }

      const actions = element('div', undefined, 'studio-nav-actions');
      const upBtn = button('↑', 'secondary studio-nav-step');
      upBtn.title = '앞으로 이동';
      upBtn.setAttribute('aria-label', info.label + ' 앞으로 이동');
      upBtn.disabled = index === 0;
      upBtn.addEventListener('click', () => stepNavItem(zone, index, -1));

      const downBtn = button('↓', 'secondary studio-nav-step');
      downBtn.title = '뒤로 이동';
      downBtn.setAttribute('aria-label', info.label + ' 뒤로 이동');
      downBtn.disabled = index === items.length - 1;
      downBtn.addEventListener('click', () => stepNavItem(zone, index, 1));

      const moveBtn = button(zone === 'top' ? '메뉴바로 →' : '← 상단으로', 'secondary studio-nav-move');
      moveBtn.addEventListener('click', () => moveNavItem(id, zone === 'top' ? 'drawer' : 'top'));

      actions.append(upBtn, downBtn, moveBtn);
      row.append(handle, orderNum, icon, nameWrap, actions);
      container.append(row);
    });
  }

  function renderNavManager() {
    if (!$('studioNavPanel')) return;
    const current = normalizedNavLayout(navDraft);
    navDraft = current;

    if ($('navTopCount')) $('navTopCount').textContent = current.top.length + '개';
    if ($('navDrawerCount')) $('navDrawerCount').textContent = current.drawer.length + '개';

    // Live Top-Bar Preview Strip
    const previewBar = $('navPreviewBar');
    if (previewBar) {
      previewBar.replaceChildren();
      const liveMetrics = window.komkedTopNav?.getState?.().metrics || { visibleTop: [], overflowed: [] };
      const dirty = isNavDirty();
      const fitCount = !dirty ? liveMetrics.visibleTop.length : Math.min(current.top.length, Math.max(liveMetrics.visibleTop.length || current.top.length, 1));
      current.top.forEach((id, i) => {
        const info = navPageDisplay(id);
        const chip = element('span', undefined, 'studio-nav-preview-chip' + (!dirty && i >= fitCount ? ' is-overflow' : ''));
        chip.append(element('span', info.icon, 'nav-icon'), element('span', info.label));
        previewBar.append(chip);
      });
      const drawerTotal = current.drawer.length + (!dirty ? liveMetrics.overflowed.length : 0);
      if (drawerTotal > 0) {
        previewBar.append(element('span', '메뉴바(☰) +' + drawerTotal, 'studio-nav-preview-more'));
      }
      if ($('navLiveFitSummary')) {
        $('navLiveFitSummary').textContent = dirty
          ? '순서·위치를 변경했습니다. [상단 메뉴 저장]을 누르면 실제 상단 바에 바로 반영됩니다.'
          : '현재 화면 너비에서 상단 바 ' + liveMetrics.visibleTop.length + '개 표시 · 메뉴바(☰) ' + drawerTotal + '개 대기 중입니다.';
      }
    }

    renderNavZone($('navTopList'), 'top', current.top);
    renderNavZone($('navDrawerList'), 'drawer', current.drawer);

    const dirty = isNavDirty();
    if ($('navStatusDot')) $('navStatusDot').dataset.state = navSaving ? 'saving' : dirty ? 'dirty' : 'saved';
    if ($('navSaveStatus')) {
      $('navSaveStatus').textContent = navSaving
        ? '상단 메뉴 배치를 저장하는 중…'
        : dirty ? '저장하지 않은 상단 메뉴 변경 사항이 있어요.'
        : '현재 상단 메뉴가 저장된 상태입니다.';
    }
    if ($('navSaveBtn')) $('navSaveBtn').disabled = navSaving || !dirty;
    if ($('navDiscardBtn')) $('navDiscardBtn').disabled = navSaving || !dirty;
  }

  for (const zoneEl of document.querySelectorAll('[data-nav-dropzone]')) {
    zoneEl.addEventListener('dragover', e => {
      if (!navDrag) return;
      e.preventDefault();
      zoneEl.closest('.studio-nav-zone')?.classList.add('is-over');
    });
    zoneEl.addEventListener('dragleave', e => {
      if (!zoneEl.contains(e.relatedTarget)) zoneEl.closest('.studio-nav-zone')?.classList.remove('is-over');
    });
    zoneEl.addEventListener('drop', e => {
      if (!navDrag) return;
      e.preventDefault();
      zoneEl.closest('.studio-nav-zone')?.classList.remove('is-over');
      moveNavItem(navDrag.id, zoneEl.dataset.navDropzone);
    });
  }

  $('navMoveAllTop')?.addEventListener('click', () => {
    const next = normalizedNavLayout(navDraft);
    navDraft = normalizedNavLayout({ top: [...next.top, ...next.drawer], drawer: [] });
    renderNavManager();
  });
  $('navResetDefault')?.addEventListener('click', () => {
    navDraft = defaultNavLayout();
    renderNavManager();
  });
  $('navDiscardBtn')?.addEventListener('click', () => {
    navDraft = structuredClone(navSaved.settings);
    renderNavManager();
  });
  $('navSaveBtn')?.addEventListener('click', async () => {
    if (!administrator || navSaving || !isNavDirty()) return;
    navSaving = true;
    renderNavManager();
    try {
      const saved = await api('layouts', {
        page: '_nav',
        version: navSaved.version,
        settings: normalizedNavLayout(navDraft),
      });
      navSaved = { settings: normalizedNavLayout(saved.settings), version: saved.version };
      navDraft = structuredClone(navSaved.settings);
      window.komkedTopNav?.apply?.(navSaved.settings);
      notify('상단 메뉴 배치를 저장했어요.');
    } catch (err) {
      notify(err.message === 'version_conflict'
        ? '다른 관리자가 먼저 변경했어요. 새로고침 후 다시 저장해 주세요.'
        : '상단 메뉴 배치를 저장하지 못했어요.');
    } finally {
      navSaving = false;
      renderNavManager();
    }
  });

  document.addEventListener('komked:nav-layout', () => {
    if (administrator && studioMode === 'nav') renderNavManager();
  });

  async function loadSettings() {
    try {
      const result = await api('layouts');
      administrator = result.administrator;
      Object.assign(pages, result.pages);
      if (result.navigation?.settings && typeof normalizedNavLayout === 'function') {
        navSaved = { settings: normalizedNavLayout(result.navigation.settings), version: Number(result.navigation.version || 0) };
        navDraft = structuredClone(navSaved.settings);
        window.komkedTopNav?.apply?.(navSaved.settings);
      }
      settingsReady = true;
      for (const [page, saved] of Object.entries(pages)) applyPage(page, saved.settings);
      document.querySelector('[data-page="settings"]').hidden = !administrator;
      window.komkedTopNav?.setAdmin?.(administrator);
      $('addChannelMetric').hidden = !administrator;
      $('layoutAccess').hidden = administrator;
      if (administrator) {
        selection.replaceChildren();
        for (const [page, schema] of Object.entries(editorPages)) {
          const option = element('option', pages[page]?.settings.nav ?? schema.label);
          option.value = page;
          selection.append(option);
        }
        $('layoutEditor').hidden = false;
        renderStudio();
        const params = new URLSearchParams(location.hash.split('?')[1] || '');
        setStudioMode(params.get('tab') === 'page' ? 'page' : 'nav');
        if (metricsLoaded) renderChannels();
      } else $('layoutAccess').textContent = '페이지 구성은 관리자만 수정할 수 있습니다.';
    } catch {
      $('layoutAccess').textContent = '관리 설정을 불러오지 못했어요. 페이지를 새로고침해 주세요.';
    }
  }

  document.addEventListener('komked:page', event => {
    if (event.detail === 'channels' && !metricsLoaded) void loadChannels();
    if (event.detail === 'settings' && administrator) {
      const params = new URLSearchParams(location.hash.split('?')[1] || '');
      if (params.get('tab') === 'nav') setStudioMode('nav');
      else if (params.get('tab') === 'page') setStudioMode('page');
      else if (studioMode === 'nav') renderNavManager();
    }
  });
  if (location.hash.slice(1).split('?')[0] === 'channels') void loadChannels();
  window.setInterval(() => {
    if (location.hash.slice(1).split('?')[0] === 'channels') void loadChannels();
  }, 3_600_000);
  void loadSettings();
})();
