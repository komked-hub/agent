(() => {
  const $ = id => document.getElementById(id);
  const base = '/api/workspace';
  const koreanDate = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short',
  });
  const dateDisplay = timestamp => koreanDate.format(new Date(timestamp));
  const query = () => new URLSearchParams(location.hash.split('?')[1]);
  const { receiptState, receiptLabels, receiptMatches, donorMatches, csvCell } = window.komkedOpsRules;

  function node(tag, text, className) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function button(label, className = 'secondary') {
    const item = node('button', label, className);
    item.type = 'button';
    return item;
  }

  function link(route, label) {
    const item = node('a', label, 'workspace-preview');
    item.href = '#' + route;
    item.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(route);
    });
    return item;
  }

  async function request(path, payload, signal) {
    const upload = payload instanceof FormData;
    const options = payload === undefined ? {} : {
      method: 'POST',
      headers: upload ? {} : { 'Content-Type': 'application/json' },
      body: upload ? payload : JSON.stringify(payload),
    };
    const res = await fetch(base + path, { ...options, cache: 'no-store', signal });
    const result = await res.json().catch(() => ({}));
    if (!res.ok || result.error) {
      const error = new Error(result.error || 'network');
      error.status = res.status;
      throw error;
    }
    return result;
  }

  function errorText(error) {
    const messages = {
      sign_in_required: '다시 로그인한 뒤 시도해 주세요.',
      file_too_large: photoLimit + ' MB 이하의 사진을 선택해 주세요.',
      invalid_image: 'JPEG, PNG, HEIC, WebP, GIF 또는 AVIF 사진을 선택해 주세요.',
      invalid_details: '입력 내용을 확인해 주세요.',
      invalid_date: '결제일을 확인해 주세요.',
      storage_unavailable: '사이트 저장소를 아직 사용할 수 없어요.',
      workspace_unavailable: 'Google Sheets와 Drive 저장 연결을 사용할 수 없어요.',
      not_found: '해당 항목을 찾을 수 없어요.',
      workflow_changed: '검토 상태가 바뀌었습니다. 목록을 새로고침해 주세요.',
    };
    return messages[error.message] || '잠시 후 다시 시도해 주세요.';
  }

  let receipts = [];
  let receiptLoad;
  let receiptReady = false;
  let receiptLoadError = '';
  let receiptListRevision = 0;
  const receiptForm = $('receiptForm');
  const photoLimit = Number(receiptForm.dataset.uploadMax) / (1024 * 1024) || 10;
  const uploadDialog = $('addReceiptDialog');
  const receiptStatus = $('filterReceipts');
  const receiptSearch = $('receiptSearch');
  let selectedFile;
  let receiptPreview;
  let submissionId;
  let uploading = false;
  const cameraVideo = $('receiptCameraVideo');
  const cameraPanel = $('receiptCameraPanel');
  const cameraButton = $('receiptCamera');
  const shutter = $('takeReceiptPhoto');
  const nativeCamera = $('receiptNativeCamera');
  const gallery = $('receiptGallery');
  const paidDate = receiptForm.elements.namedItem('paidDate');
  const accountGroup = receiptForm.elements.namedItem('accountGroup');
  const accountSection = receiptForm.elements.namedItem('accountSection');
  const accountItem = receiptForm.elements.namedItem('accountItem');
  const accountSubitem = receiptForm.elements.namedItem('accountSubitem');
  const receiptConfirmation = $('receiptConfirmation');
  const receiptSubmit = $('submitReceipt');
  const receiptProgress = $('receiptProgress');
  const receiptError = $('receiptUploadError');
  let receiptDraftInitialized = false;
  let pendingForm;
  let confirmedReceipt;
  let cameraStream;
  let cameraVersion = 0;
  let receiptVersion = 0;
  let editedPaidDate = false;

  function paintReceipts() {
    const pending = receipts.filter(row => receiptState(row) === 'pending');
    for (const count of document.querySelectorAll('[data-receipt-count]')) {
      count.textContent = receiptReady ? String(pending.length) : '—';
      if (count.classList.contains('nav-badge')) count.hidden = !receiptReady || !pending.length;
    }
    $('receiptPending').textContent = receiptReady ? pending.length + '건 대기' : '—';
    const quick = $('briefReceipts');
    quick.replaceChildren();
    for (const row of pending.slice(0, 2)) {
      quick.append(link('finance?status=pending&receipt=' + encodeURIComponent(row.id), row.title));
    }
    if (pending.length === 0) {
      quick.append(node('p', receiptReady ? '검토할 영수증이 없습니다.' : '영수증 검토함에서 확인할 수 있어요.', 'workspace-empty'));
    }

    const filters = { query: receiptSearch.value, status: receiptStatus.value, project: $('osFinanceProjectFilter').value };
    const rows = receipts.filter(row => receiptMatches(row, filters));
    const list = $('receiptRows');
    list.replaceChildren();
    for (const row of rows) {
      const li = node('li', undefined, 'review-row');
      const details = node('div');
      details.append(node('strong', row.title), node('span', [row.paid_date, row.merchant, row.amount == null ? '' : Number(row.amount).toLocaleString('ko-KR') + '원', row.payer].filter(Boolean).join(' · '), 'workspace-meta'));
      if (row.review_note) details.append(node('span', row.review_note, 'workspace-meta'));
      const state = receiptState(row);
      const pill = node('span', receiptLabels[state], 'pill ' + (state === 'pending' || state === 'needs_info' ? 'pending' : 'info'));
      const open = button('열기', 'text-link');
      open.setAttribute('aria-label', row.title + ' 열기');
      open.addEventListener('click', () => {
        showReceipt(row.id);
      });
      li.append(details, pill, open);
      list.append(li);
    }
    $('receiptResults').textContent = receiptLoadError
      ? '영수증을 불러오지 못했어요. ' + receiptLoadError
      : !receiptReady ? '영수증을 불러오는 중…'
      : rows.length ? '표시 중인 영수증 ' + rows.length + '건'
      : receipts.length ? '조건에 맞는 영수증이 없습니다.' : '등록된 영수증이 없습니다.';
    document.dispatchEvent(new CustomEvent('komked:receipts-updated', { detail: { receipts, ready: receiptReady, error: receiptLoadError } }));
  }

  function upsertReceipt(row) {
    receiptListRevision++;
    receipts = [row, ...receipts.filter(item => item.id !== row.id)]
      .sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id));
    receiptReady = true;
    receiptLoadError = '';
    paintReceipts();
  }

  function showReceipt(id) {
    const row = receipts.find(item => item.id === id);
    if (!row) return;
    const source = base + '/receipts/' + row.id + '/image';
    const preview = node('img', undefined, 'receipt-image');
    const imageError = node('p', undefined, 'workspace-empty');
    preview.alt = '제출한 영수증 사진';
    preview.addEventListener('error', () => {
      preview.hidden = true;
      imageError.textContent = '이 브라우저에서 사진을 미리 볼 수 없어요. 원본을 내려받아 확인하세요.';
    });
    preview.src = source;
    const download = node('a', '원본 내려받기', 'text-link');
    download.href = source + '?download=1';
    const record = node('p',
      '◎ 결제자\n▶ ' + row.payer + '\n\n◎ 결제내역 설명\n' +
      [row.paid_date.replaceAll('-', '.'), row.account_group, row.account_section, row.account_item].join(' - ') +
      '\n▶ ' + row.description, 'workspace-body');
    const status = node('p', undefined, 'workspace-meta');
    const workbookStatus = node('p', receiptSyncText(row), 'workspace-meta');
    workbookStatus.setAttribute('role', 'status');
    const retry = button('공용 장부 기록 다시 시도');
    const canSync = document.body.dataset.receiptSync === 'true';
    retry.hidden = !canSync || !['pending', 'retry', 'syncing'].includes(row.sync_state);
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      try {
        const { receipt } = await request('/receipts/' + row.id + '/sync', {});
        upsertReceipt(receipt);
        workbookStatus.textContent = receiptSyncText(receipt);
        retry.hidden = receipt.sync_state === 'synced';
      } catch {
        workbookStatus.textContent = '공용 장부 기록을 다시 시도하지 못했어요.';
      } finally {
        retry.disabled = false;
      }
    });
    const action = button('', 'primary');
    const resubmit = button('보완 후 다시 검토 요청', 'primary');
    const actionError = node('p', undefined, 'task-form-error');
    actionError.setAttribute('role', 'alert');
    let current = receiptState(row);
    function paintStatus() {
      status.textContent = '상태 · ' + receiptLabels[current];
      action.hidden = !['approved', 'pending'].includes(current);
      resubmit.hidden = current !== 'needs_info';
      action.textContent = current === 'approved' ? '검토 대기로 되돌리기' : '확인 완료';
    }
    paintStatus();
    action.addEventListener('click', async () => {
      action.disabled = true;
      actionError.textContent = '';
      try {
        const { receipt } = await request('/receipts/' + row.id + '/review', { reviewed: current !== 'approved' });
        upsertReceipt(receipt);
        current = receiptState(receipt);
        paintStatus();
        notify(current === 'approved' ? '확인 완료로 표시했어요.' : '검토 대기로 되돌렸어요.');
      } catch (error) {
        actionError.textContent = '검토 상태를 저장하지 못했어요. ' + errorText(error);
      } finally {
        action.disabled = false;
      }
    });
    resubmit.onclick = async () => {
      if (resubmit.disabled || !window.confirm('보완 내용을 확인했으며 다시 검토를 요청할까요?')) return;
      resubmit.disabled = true;
      actionError.textContent = '';
      try {
        await request('/receipts/resubmit', { id: row.id });
        await readReceipts();
        current = 'pending';
        paintStatus();
        notify('재검토를 요청했습니다.');
      } catch (error) { actionError.textContent = errorText(error); }
      finally { resubmit.disabled = false; }
    };
    const previewControls = node('div', undefined, 'workspace-form-actions');
    const enlarge = button('사진 확대');
    const rotate = button('사진 회전');
    let rotation = 0, enlarged = false;
    function updatePreview() {
      preview.style.transform = 'rotate(' + rotation + 'deg) scale(' + (enlarged ? 1.4 : 1) + ')';
      enlarge.setAttribute('aria-pressed', String(enlarged));
    }
    enlarge.onclick = () => { enlarged = !enlarged; updatePreview(); };
    rotate.onclick = () => { rotation = (rotation + 90) % 360; updatePreview(); };
    previewControls.append(enlarge, rotate, download);
    const previewBox = node('div', undefined, 'receipt-review-image');
    previewBox.append(preview, imageError, previewControls);
    const detailBox = node('div');
    detailBox.append(record, status);
    if (row.review_note) detailBox.append(node('p', '검토 메모 · ' + row.review_note, 'workspace-body'));
    detailBox.append(action, resubmit, workbookStatus, retry, actionError);
    const layout = node('div', undefined, 'receipt-review-layout');
    layout.append(previewBox, detailBox);
    for (const item of [record, imageError, actionError]) item.style.margin = '.65rem 0';
    openDialog(row.title, [layout]);
  }

  function receiptSyncText(row) {
    if (row.sync_state === 'synced') return '공용 영수증 장부에 기록했습니다.';
    if (row.sync_state === 'retry') return '공용 장부 기록에 실패했습니다. 영수증 검토함에서 다시 시도할 수 있습니다.';
    if (row.sync_state === 'syncing') return '공용 영수증 장부에 기록하는 중입니다.';
    if (row.sync_state === 'pending') return '영수증을 저장했습니다. 공용 장부 기록은 Google 연결을 기다리고 있습니다.';
    return '';
  }

  async function readReceipts() {
    if (receiptLoad) return receiptLoad;
    receiptLoad = (async () => {
      const revision = receiptListRevision;
      try {
        const data = await request('/receipts');
        if (revision === receiptListRevision) receipts = data.receipts;
        else {
          const rows = new Map(data.receipts.map(item => [item.id, item]));
          for (const item of receipts) rows.set(item.id, item);
          receipts = [...rows.values()].sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id));
        }
        receiptReady = true;
        receiptLoadError = '';
      } catch (error) {
        receiptLoadError = errorText(error);
      }
      paintReceipts();
    })();
    try {
      await receiptLoad;
    } finally {
      receiptLoad = null;
    }
  }

  function selectOptions(control, values, placeholder) {
    const selected = control.value;
    control.replaceChildren(new Option(placeholder, ''), ...values.map(value => new Option(value, value)));
    control.disabled = !values.length;
    if (values.includes(selected)) control.value = selected;
  }

  function updateAccountChoices(changed) {
    if (!changed || changed === 'accountGroup') {
      selectOptions(accountSection, Object.keys(receiptAccountCategories[accountGroup.value] || {}), '항 선택');
    }
    if (!changed || ['accountGroup', 'accountSection'].includes(changed)) {
      selectOptions(accountItem, Object.keys(receiptAccountCategories[accountGroup.value]?.[accountSection.value] || {}), '목 선택');
    }
    if (!changed || ['accountGroup', 'accountSection', 'accountItem'].includes(changed)) {
      selectOptions(accountSubitem, receiptAccountCategories[accountGroup.value]?.[accountSection.value]?.[accountItem.value] || [], '세목 선택');
    }
  }

  selectOptions(accountGroup, Object.keys(receiptAccountCategories), '관 선택');
  updateAccountChoices();

  function autoName() {
    const form = new FormData(receiptForm);
    const parts = ['paidDate', 'accountGroup', 'accountSection', 'accountItem', 'accountSubitem', 'payer']
      .map(key => String(form.get(key) || '').trim());
    parts[0] = parts[0].replaceAll('-', '.');
    const description = String(form.get('description') || '').trim() || '(사용 목적)';
    $('receiptNamePreview').textContent = parts.every(Boolean) ? parts.join(' - ') : '결제일, 관·항·목·세목과 결제자를 선택하면 이름이 만들어집니다.';
    $('receiptRecordPreview').textContent = '◎ 결제자\n▶ ' + (parts[5] || '(이름)') + '\n\n◎ 결제내역 설명\n' +
      (parts.slice(0, 5).every(Boolean) ? parts.slice(0, 5).join(' - ') : '(날짜) - 관 - 항 - 목 - 세목') + '\n▶ ' + description;
  }

  let ocrRequest;
  const ocrPanel = $('receiptOcr');
  const ocrStatus = $('receiptOcrStatus');
  const ocrFields = $('receiptOcrFields');
  const ocrRaw = $('receiptOcrRaw');

  function clearPhoto() {
    ocrRequest?.abort();
    ocrPanel.hidden = true;
    ocrFields.hidden = ocrRaw.hidden = true;
    ocrRaw.open = false;
    ocrFields.replaceChildren();
    $('receiptOcrText').textContent = '';
    selectedFile = null;
    if (receiptPreview) URL.revokeObjectURL(receiptPreview);
    receiptPreview = null;
    $('receiptPreview').removeAttribute('src');
    $('receiptPreview').hidden = true;
    $('receiptFileLabel').textContent = '사진 1장 · 최대 ' + photoLimit + ' MB';
  }

  async function readPhoto(file) {
    const controller = new AbortController();
    ocrRequest = controller;
    const { signal } = controller;
    ocrPanel.hidden = false;
    ocrStatus.textContent = '사진에서 글자를 읽는 중입니다…';
    try {
      const { recognizeReceipt } = await import('./receipt-ocr.js');
      if (signal.aborted) return;
      const { text, candidates } = await recognizeReceipt(file, signal, progress => {
        ocrStatus.textContent = '사진에서 글자를 읽는 중입니다… ' + progress + '%';
      });
      if (signal.aborted) return;
      for (const [label, value] of candidates) ocrFields.append(node('dt', label), node('dd', value));
      ocrFields.hidden = !candidates.length;
      $('receiptOcrText').textContent = text.slice(0, 8000);
      ocrRaw.hidden = !text;
      ocrStatus.textContent = text ? '인식 결과를 사진과 대조해 확인해 주세요.' : '읽을 수 있는 글자를 찾지 못했어요.';
    } catch {
      if (!signal.aborted) ocrStatus.textContent = '이 사진에서 글자를 읽지 못했어요. 선명한 JPG 또는 PNG로 다시 시도하거나 직접 입력해 주세요.';
    }
  }

  function setPhoto(file) {
    if (!file) return;
    $('receiptPhotoError').textContent = '';
    cameraButton.setAttribute('aria-invalid', 'false');
    if (file.size > photoLimit * 1024 * 1024) {
      $('receiptPhotoError').textContent = photoLimit + ' MB 이하의 파일을 선택해 주세요.';
      return;
    }
    clearPhoto();
    submissionId = null;
    selectedFile = file;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    $('receiptFileLabel').textContent = (isPdf ? 'PDF 첨부 · ' : '') + (file.name || '선택한 파일');
    receiptPreview = URL.createObjectURL(file);
    const image = $('receiptPreview');
    if (isPdf) {
      image.hidden = true;
      ocrSection.hidden = false;
      ocrFields.hidden = true;
      ocrRaw.hidden = true;
      ocrStatus.textContent = 'PDF 영수증이 첨부되었습니다. 결제 정보를 확인·입력한 뒤 제출해 주세요.';
    } else {
      image.hidden = false;
      image.src = receiptPreview;
      void readPhoto(file);
    }
  }

  function stopCamera() {
    cameraVersion++;
    cameraStream?.getTracks().forEach(track => track.stop());
    cameraStream = null;
    cameraVideo.srcObject = null;
    cameraPanel.hidden = true;
    shutter.disabled = true;
    cameraButton.disabled = false;
  }

  function showCameraFallback(error) {
    $('receiptCameraFallback').hidden = false;
    $('receiptExternal').hidden = window.top === window.self;
    $('receiptCameraStatus').textContent = error?.name === 'NotAllowedError'
      ? '카메라 권한을 허용해 주세요. 앱 안에서 권한을 줄 수 없으면 브라우저에서 직접 여세요.'
      : '카메라를 열 수 없어요. 기기 카메라로 다시 시도하거나 사진첩에서 선택하세요.';
  }

  cameraButton.addEventListener('click', async () => {
    if (uploading) return;
    stopCamera();
    $('receiptCameraFallback').hidden = true;
    $('receiptUploadError').textContent = '';
    if (!navigator.mediaDevices?.getUserMedia) {
      showCameraFallback();
      return;
    }
    cameraButton.disabled = true;
    cameraPanel.hidden = false;
    const version = cameraVersion;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      });
      if (!uploadDialog.open || version !== cameraVersion) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      cameraStream = stream;
      cameraVideo.srcObject = stream;
      await cameraVideo.play();
      if (version === cameraVersion) shutter.disabled = false;
    } catch (error) {
      if (version === cameraVersion && uploadDialog.open) {
        stopCamera();
        showCameraFallback(error);
      }
    }
  });

  shutter.addEventListener('click', () => {
    if (!cameraVideo.videoWidth || !cameraVideo.videoHeight || shutter.disabled) return;
    shutter.disabled = true;
    const version = cameraVersion;
    try {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1920 / Math.max(cameraVideo.videoWidth, cameraVideo.videoHeight));
      canvas.width = Math.max(1, Math.round(cameraVideo.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(cameraVideo.videoHeight * scale));
      canvas.getContext('2d').drawImage(cameraVideo, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => {
        if (!uploadDialog.open || version !== cameraVersion) return;
        stopCamera();
        if (!blob) {
          showCameraFallback();
          return;
        }
        setPhoto(new File([blob], '영수증-' + paidDate.value + '.jpg', { type: 'image/jpeg' }));
      }, 'image/jpeg', 0.9);
    } catch {
      stopCamera();
      showCameraFallback();
    }
  });
  $('cancelCamera').addEventListener('click', () => {
    stopCamera();
    cameraButton.focus();
  });
  $('receiptGalleryButton').addEventListener('click', () => gallery.click());
  $('receiptNativeCameraButton').addEventListener('click', () => nativeCamera.click());
  for (const picker of [nativeCamera, gallery]) {
    picker.addEventListener('change', () => {
      stopCamera();
      const photo = picker.files?.[0];
      picker.value = '';
      if (!photo) return;
      $('receiptCameraFallback').hidden = true;
      setPhoto(photo);
    });
  }
  const receiptFieldLabels = {
    payer: '결제자를 입력해 주세요.',
    paidDate: '올바른 결제일을 선택해 주세요.',
    accountGroup: '관을 선택해 주세요.',
    accountSection: '항을 선택해 주세요.',
    accountItem: '목을 선택해 주세요.',
    accountSubitem: '세목을 선택해 주세요.',
    description: '사용 목적을 입력해 주세요.',
  };

  function markReceiptField(name, message) {
    const field = receiptForm.elements.namedItem(name);
    $(name + 'Error').textContent = message;
    field.setAttribute('aria-invalid', String(Boolean(message)));
    return field;
  }

  function resetReceiptDraft() {
    receiptForm.reset();
    updateAccountChoices();
    pendingForm = null;
    submissionId = null;
    editedPaidDate = false;
    clearPhoto();
    $('receiptPhotoError').textContent = '';
    for (const name of Object.keys(receiptFieldLabels)) markReceiptField(name, '');
    receiptError.textContent = '';
    receiptProgress.textContent = '';
    receiptDraftInitialized = false;
  }

  function showReceiptFormState() {
    const locked = Boolean(pendingForm);
    receiptForm.hidden = Boolean(confirmedReceipt);
    receiptConfirmation.hidden = !confirmedReceipt;
    receiptSubmit.disabled = uploading;
    receiptSubmit.setAttribute('aria-busy', String(uploading));
    receiptSubmit.textContent = uploading ? '등록 중…' : locked ? '같은 영수증 다시 확인' : '영수증 등록';
    $('receiptDraftNote').textContent = locked && !uploading
      ? '중복 등록을 막기 위해 같은 내용으로만 다시 확인할 수 있어요.'
      : '이 탭에서 닫았다 열면 작성 중인 내용이 남아 있어요.';
    for (const group of receiptForm.querySelectorAll('fieldset')) group.disabled = uploading || locked;
    if (confirmedReceipt) {
      $('receiptConfirmedName').textContent = confirmedReceipt.title;
      $('receiptConfirmedStatus').textContent = confirmedReceipt.reviewed_at ? '접수됨 · 확인 완료' : '접수됨 · 검토 대기';
      $('receiptConfirmedSync').textContent = receiptSyncText(confirmedReceipt);
      if (uploadDialog.open) $('receiptConfirmedHeading').focus();
    }
  }

  function fitReceiptDialog() {
    if (!uploadDialog.open || !window.visualViewport) return;
    uploadDialog.style.setProperty('--receipt-viewport', window.visualViewport.height + 'px');
    uploadDialog.style.setProperty('--receipt-viewport-offset', window.visualViewport.offsetTop + 'px');
  }
  window.visualViewport?.addEventListener('resize', fitReceiptDialog);
  window.visualViewport?.addEventListener('scroll', fitReceiptDialog);

  function syncReceiptRoute(page) {
    const open = page === 'finance' && query().get('new') === '1';
    if (!open) {
      if (uploadDialog.open) {
        uploadDialog.close();
        if (confirmedReceipt) {
          confirmedReceipt = null;
          resetReceiptDraft();
        }
      }
      return;
    }
    if (uploadDialog.open) return;

    if (!receiptDraftInitialized && !confirmedReceipt) {
      paidDate.value = window.komkedClock.today();
      if (query().has('project')) $('osReceiptProject').value = query().get('project');
      receiptDraftInitialized = true;
      autoName();
    }
    $('receiptCameraFallback').hidden = true;
    showReceiptFormState();
    uploadDialog.showModal();
    fitReceiptDialog();
    if (confirmedReceipt) $('receiptConfirmedHeading').focus();
    else $('addReceiptTitle').focus();

    const version = ++receiptVersion;
    void window.komkedClock.sync().then(() => {
      if (uploadDialog.open && version === receiptVersion && !editedPaidDate && !uploading && !pendingForm && !confirmedReceipt) {
        paidDate.value = window.komkedClock.today();
        autoName();
      }
    });
  }

  function dismissReceipt() {
    if (confirmedReceipt) {
      confirmedReceipt = null;
      resetReceiptDraft();
    }
    if (history.state?.receiptEditor) history.back();
    else {
      history.replaceState(null, '', '#finance');
      showPage('finance', true);
    }
  }

  $('receiptPreview').addEventListener('error', () => { $('receiptPreview').hidden = true; });
  for (const control of document.querySelectorAll('[data-receipt-start]')) {
    control.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate('finance?new=1', { receiptEditor: true });
    });
  }
  $('cancelReceipt').addEventListener('click', dismissReceipt);
  $('closeReceiptConfirmation').addEventListener('click', dismissReceipt);
  $('findConfirmedReceipt').addEventListener('click', () => {
    if (!confirmedReceipt) return;
    const route = 'finance?receipt=' + encodeURIComponent(confirmedReceipt.id);
    confirmedReceipt = null;
    resetReceiptDraft();
    history.replaceState(null, '', '#' + route);
    showPage(route, true);
  });
  uploadDialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismissReceipt();
  });
  uploadDialog.addEventListener('close', () => {
    receiptVersion++;
    stopCamera();
  });
  receiptForm.addEventListener('input', event => {
    const name = event.target.name;
    if (['accountGroup', 'accountSection', 'accountItem'].includes(name)) updateAccountChoices(name);
    if (name === 'paidDate') editedPaidDate = true;
    if (Object.hasOwn(receiptFieldLabels, name)) markReceiptField(name, '');
    if (!pendingForm) submissionId = null;
    autoName();
    document.dispatchEvent(new CustomEvent('komked:receipt-form-change'));
  });

  function validateReceipt() {
    let firstInvalid = null;
    const missingPhoto = !selectedFile;
    $('receiptPhotoError').textContent = missingPhoto ? '사진이 필요해요. 촬영하거나 사진을 선택해 주세요.' : '';
    cameraButton.setAttribute('aria-invalid', String(missingPhoto));
    if (missingPhoto) firstInvalid = cameraButton;
    for (const [name, message] of Object.entries(receiptFieldLabels)) {
      const field = receiptForm.elements.namedItem(name);
      const invalid = !field.value.trim() || !field.validity.valid;
      markReceiptField(name, invalid ? message : '');
      if (invalid && !firstInvalid) firstInvalid = field;
    }
    if (firstInvalid) {
      receiptError.textContent = '표시된 입력 항목을 확인해 주세요.';
      firstInvalid.focus();
      return false;
    }
    return true;
  }

  function completeReceipt(receipt) {
    upsertReceipt(receipt);
    resetReceiptDraft();
    confirmedReceipt = receipt;
    receiptSearch.value = '';
    receiptStatus.value = 'pending';
    paintReceipts();
    if (!uploadDialog.open) notify('영수증이 접수됐어요.');
  }

  receiptForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (uploading) return;
    receiptError.textContent = '';
    if (!pendingForm) {
      if (!validateReceipt()) return;
      const form = new FormData(receiptForm);
      submissionId ??= crypto.randomUUID();
      form.set('id', submissionId);
      form.set('image', selectedFile);
      const customTitle = window.komkedReceiptCustomTitle?.();
      if (customTitle) form.set('customTitle', customTitle);
      pendingForm = form;
    }
    const submitted = pendingForm;
    stopCamera();
    uploading = true;
    receiptProgress.textContent = '사진과 결제 정보를 보내는 중입니다.';
    showReceiptFormState();

    let acceptedReceipt;
    try {
      const { receipt } = await request('/receipts', submitted, AbortSignal.timeout?.(35000));
      acceptedReceipt = receipt;
      const projectId = submitted.get('projectId') || null;
      const merchant = String(submitted.get('merchant') || '').trim();
      const rawAmount = submitted.get('amount');
      const amount = rawAmount !== '' && rawAmount != null && Number.isFinite(Number(rawAmount)) ? Number(rawAmount) : null;
      if (projectId || merchant || amount !== null) {
        const metadata = await request('/receipts/meta', { id: receipt.id, projectId, merchant, amount });
        Object.assign(receipt, metadata.receipt);
      }
      document.dispatchEvent(new CustomEvent('komked:receipt-submitted', {
        detail: {
          accountGroup: accountGroup.value, accountSection: accountSection.value,
          accountItem: accountItem.value, accountSubitem: accountSubitem.value,
        },
      }));
      completeReceipt(receipt);
    } catch (failure) {
      if (acceptedReceipt) {
        upsertReceipt(acceptedReceipt);
        receiptError.textContent = '영수증 사진은 접수됐습니다. 거래처·금액·프로젝트를 저장하지 못했어요. 같은 요청으로 다시 시도해 주세요.';
        return;
      }
      const rejected = failure.status >= 400 && failure.status < 500 && failure.status !== 408;
      if (rejected) {
        pendingForm = null;
        receiptError.textContent = '등록하지 못했어요. ' + errorText(failure);
      } else {
        receiptProgress.textContent = '서버에서 접수 여부를 확인하는 중입니다.';
        try {
          const { receipt } = await request('/receipts/' + submissionId, undefined, AbortSignal.timeout?.(6000));
          completeReceipt(receipt);
        } catch {
          receiptError.textContent = '접수 여부를 확인하지 못했어요. 입력한 내용과 사진은 그대로 있습니다. 다시 확인하면 같은 요청을 사용합니다.';
        }
      }
    } finally {
      uploading = false;
      receiptProgress.textContent = '';
      showReceiptFormState();
      if (uploadDialog.open && receiptError.textContent) receiptError.focus();
    }
  });
  receiptStatus.addEventListener('change', paintReceipts);
  $('osFinanceProjectFilter').addEventListener('change', paintReceipts);
  receiptSearch.addEventListener('input', paintReceipts);

  let messages = [];
  let messageTotal;
  let nextMessagePage;
  let messageLoad;
  let messageLoadError = '';
  const drafts = new Map();

  function meta(item) {
    const author = /^[a-z0-9][a-z0-9_-]{2,31}$/.test(item.author) ? '@' + item.author : item.author;
    return node('div', '작성자 ' + author + ' · ' + dateDisplay(item.created_at), 'workspace-meta');
  }

  function patchMessage(item) {
    const article = node('article', undefined, 'workspace-message');
    article.dataset.messageId = item.id;
    const details = node('details');
    const commentCount = node('summary', '댓글 ' + item.comments.length + '개');
    const comments = node('ul', undefined, 'workspace-comments');
    const form = node('form', undefined, 'workspace-form workspace-comment-form');
    const input = node('textarea');
    const label = node('label', '댓글');
    input.id = 'comment-' + item.id;
    input.required = true;
    input.maxLength = 1000;
    input.rows = 2;
    label.htmlFor = input.id;
    const error = node('p', undefined, 'task-form-error');
    error.setAttribute('role', 'alert');
    const actions = node('div', undefined, 'workspace-form-actions');
    const submit = node('button', '댓글 달기', 'secondary');
    submit.type = 'submit';
    actions.append(submit);
    form.append(label, input, actions, error);

    const draft = drafts.get(item.id) || { text: '', open: false, id: null };
    input.value = draft.text;
    details.open = draft.open;
    drafts.set(item.id, draft);
    details.addEventListener('toggle', () => { draft.open = details.open; });
    input.addEventListener('input', () => {
      draft.text = input.value;
      draft.id = null;
      error.textContent = '';
    });

    function paintComments() {
      comments.replaceChildren();
      commentCount.textContent = '댓글 ' + item.comments.length + '개';
      for (const comment of item.comments) {
        const li = node('li');
        li.append(meta(comment), node('p', comment.body, 'workspace-body'));
        comments.append(li);
      }
    }

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!input.value.trim()) {
        error.textContent = '댓글 내용을 입력해 주세요.';
        return;
      }
      draft.id ??= crypto.randomUUID();
      input.disabled = submit.disabled = true;
      error.textContent = '';
      try {
        const { comment } = await request('/messages/' + item.id + '/comments', { id: draft.id, body: input.value });
        const current = messages.find(message => message.id === item.id);
        for (const target of new Set([item, current].filter(Boolean))) {
          if (!target.comments.some(entry => entry.id === comment.id)) target.comments.push(comment);
        }
        draft.id = null;
        draft.text = '';
        input.value = '';
        if (article.isConnected) paintComments();
        else paintMessages();
        notify('댓글을 남겼어요.');
      } catch (failure) {
        error.textContent = '댓글을 남기지 못했어요. ' + errorText(failure);
      } finally {
        input.disabled = submit.disabled = false;
      }
    });
    paintComments();
    details.append(commentCount, comments, form);
    article.append(meta(item), node('p', item.body, 'workspace-body'), details);
    return article;
  }

  function paintMessages() {
    $('reloadMessages').disabled = Boolean(messageLoad);
    document.querySelector('[data-message-count]').textContent = messageTotal ?? '—';
    const brief = $('briefMessages');
    brief.replaceChildren();
    for (const message of messages.slice(0, 2)) brief.append(link('communication', message.body));
    if (!messages.length) brief.append(node('p', messageTotal === 0 ? '아직 올라온 메시지가 없습니다.' : '소통에서 팀 메시지를 확인할 수 있어요.', 'workspace-empty'));

    const feed = $('messageFeed');
    const contents = [];
    if (messageLoadError) contents.push(node('p', '메시지를 불러오지 못했어요. ' + messageLoadError, 'workspace-empty'));
    if (messages.length) contents.push(...messages.map(patchMessage));
    else if (!messageLoadError) contents.push(node('p', messageTotal === 0 ? '첫 메시지를 남겨 보세요.' : '메시지를 불러오는 중…', 'workspace-empty'));
    if (nextMessagePage) {
      const more = button('이전 메시지 더 보기');
      more.disabled = Boolean(messageLoad);
      more.addEventListener('click', () => void readMessages(nextMessagePage));
      contents.push(more);
    }
    feed.replaceChildren(...contents);
    document.dispatchEvent(new CustomEvent('komked:messages-updated', { detail: { messages, total: messageTotal, error: messageLoadError } }));
  }

  async function readMessages(before) {
    if (messageLoad) return messageLoad;
    $('reloadMessages').disabled = true;
    messageLoad = (async () => {
      try {
        const suffix = before ? '?before=' + encodeURIComponent(before) : '';
        const result = await request('/messages' + suffix);
        messages = before ? [...new Map([...messages, ...result.messages].map(item => [item.id, item])).values()] : result.messages;
        messageTotal = result.total;
        nextMessagePage = result.next;
        messageLoadError = '';
      } catch (error) {
        messageLoadError = errorText(error);
      }
    })();
    try {
      await messageLoad;
    } finally {
      messageLoad = null;
      paintMessages();
    }
  }

  const messageForm = $('messageForm');
  const messageBody = $('messageBody');
  let postId;
  messageBody.addEventListener('input', () => {
    postId = null;
    $('messageError').textContent = '';
    $('messagePosted').textContent = '';
  });
  messageForm.addEventListener('submit', async event => {
    event.preventDefault();
    const error = $('messageError');
    const submit = messageForm.querySelector('[type="submit"]');
    if (submit.disabled) return;
    if (!messageBody.value.trim()) {
      error.textContent = '메시지 내용을 입력해 주세요.';
      return;
    }
    postId ??= crypto.randomUUID();
    submit.disabled = messageBody.disabled = true;
    error.textContent = '';
    try {
      const { message } = await request('/messages', { id: postId, body: messageBody.value });
      const msgProj = $('osMsgProjectSelect')?.value || null;
      const msgPin = Boolean($('osMsgPinCheck')?.checked);
      if (msgProj) {
        await request('/messages/meta', { action: 'project', id: message.id, projectId: msgProj }).catch(() => {});
        message.project_id = msgProj;
      }
      if (msgPin) {
        await request('/messages/meta', { action: 'pin', id: message.id, pinned: true }).catch(() => {});
        message.pinned = true;
      }
      if ($('osMsgPinCheck')) $('osMsgPinCheck').checked = false;
      const exists = messages.some(item => item.id === message.id);
      if (!exists) messages.unshift(message);
      if (!exists && messageTotal !== undefined) messageTotal++;
      messageBody.value = '';
      postId = null;
      paintMessages();
      $('messagePosted').textContent = '@' + message.author + ' 계정으로 메시지를 등록했습니다.';
      notify('메시지를 올렸어요.');
    } catch (failure) {
      error.textContent = '메시지를 올리지 못했어요. ' + errorText(failure);
    } finally {
      submit.disabled = messageBody.disabled = false;
    }
  });

  $('reloadMessages').addEventListener('click', () => void readMessages());

  const donorForm = $('donorForm');
  const donorRows = $('donorRows');
  const donorStatus = $('donorStatus');
  const donorError = $('donorError');
  const donorSkill = document.body.dataset.donorSkill;
  let contactId;
  let editingDonor;
  let donorLoad;
  let donorRecords = new Map();
  let donorRevision = 0;
  const selectedDonors = new Set();
  const donorNoteDrafts = new Map();

  function donorHistory(record) {
    const details = node('details', undefined, 'donor-history');
    const summary = node('summary', '상담 기록');
    const history = node('ul', undefined, 'workspace-list');
    const status = node('p', '', 'workspace-meta');
    status.setAttribute('role', 'status');
    const form = node('form', undefined, 'workspace-form');
    const input = node('textarea');
    input.setAttribute('aria-label', record.name + ' 상담 기록');
    input.required = true;
    input.maxLength = 2000;
    input.rows = 2;
    const draft = donorNoteDrafts.get(record.id) || { text: '', id: null };
    input.value = draft.text;
    input.oninput = () => { draft.text = input.value; draft.id = null; donorNoteDrafts.set(record.id, draft); };
    const save = node('button', '기록 추가', 'secondary');
    save.type = 'submit';
    form.append(input, save);
    details.append(summary, status, history, form);
    function render(notes) {
      history.replaceChildren(...notes.map(note => {
        const item = node('li', undefined, 'workspace-body');
        item.append(node('p', [note.author_name, dateDisplay(note.created_at)].filter(Boolean).join(' · '), 'workspace-meta'), node('p', note.body));
        return item;
      }));
      status.textContent = notes.length ? '' : '등록된 상담 기록이 없습니다.';
    }
    details.ontoggle = async () => {
      if (!details.open) return;
      status.textContent = '상담 기록을 불러오는 중…';
      try { render((await request('/contacts', { id: record.id, action: 'notes' })).notes); }
      catch { status.textContent = '상담 기록을 불러오지 못했습니다. 다시 펼쳐 주세요.'; }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled || !input.value.trim()) return;
      const text = input.value.trim();
      draft.id ??= crypto.randomUUID();
      save.disabled = input.disabled = true;
      try {
        render((await request('/contacts', { id: record.id, action: 'note', noteId: draft.id, note: text })).notes);
        input.value = draft.text = '';
        draft.id = null;
        donorNoteDrafts.delete(record.id);
        status.textContent = '상담 기록을 저장했습니다.';
      } catch { status.textContent = '상담 기록을 저장하지 못했습니다. 작성 내용은 유지됩니다.'; }
      finally { save.disabled = input.disabled = false; }
    };
    return details;
  }

  function currentDonors() {
    const filters = { query: $('osDonorSearch').value, type: $('osDonorTypeFilter').value, consent: $('osDonorConsentFilter').value };
    return [...donorRecords.values()].filter(record => donorMatches(record, filters));
  }

  const donorExports = {
    osDonorExportCsv: ['검색 결과', currentDonors],
    osDonorExportSelected: ['선택 연락처', () => currentDonors().filter(record => selectedDonors.has(record.id))],
    osDonorExportConsented: ['수신 동의자 발송 명단', () => currentDonors().filter(record => record.consent === true)],
    osDonorExportBackup: ['접근 가능한 연락처 백업', () => [...donorRecords.values()]],
  };

  function updateDonorExportCounts() {
    for (const [id, [label, records]] of Object.entries(donorExports)) {
      const count = records().length;
      $(id).textContent = label + ' (' + count + '명)';
      $(id).disabled = count === 0;
    }
  }

  function paintDonors() {
    const selected = query().get('contact');
    const entries = currentDonors().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    donorRows.replaceChildren(...entries.map(record => {
      const row = node('li', undefined, 'donor-row');
      if (record.id === selected) row.setAttribute('aria-current', 'true');
      const select = node('input');
      select.type = 'checkbox';
      select.setAttribute('aria-label', record.name + ' 선택');
      select.checked = selectedDonors.has(record.id);
      select.onchange = () => { if (select.checked) selectedDonors.add(record.id); else selectedDonors.delete(record.id); updateDonorExportCounts(); };
      const identity = node('div');
      identity.append(node('strong', record.name), node('p', [record.phone, record.email, record.consent === true ? '수신 동의' : '발송 제외'].filter(Boolean).join(' · '), 'workspace-meta'));
      row.append(select, identity);
      const edit = button('수정');
      edit.onclick = () => editDonor(record);
      row.append(edit);
      if (donorSkill) {
        const link = node('a', 'Codex 스킬 열기', 'secondary');
        const source = new URL('/#crm?contact=' + record.id, location.origin).href;
        const prompt = '$' + donorSkill + ' 스킬을 사용해 아래 운영 공간의 등록 연락처를 처리해. 로그인된 계정에서 확실히 확인할 수 있는 데이터만 사용해.\n' + source;
        link.href = 'codex://threads/new?prompt=' + encodeURIComponent(prompt);
        row.append(link);
      }
      row.append(donorHistory(record));
      return row;
    }));
    updateDonorExportCounts();
    if (selected) donorRows.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  async function readDonors() {
    if (donorLoad) return donorLoad;
    donorStatus.textContent = '연락처를 불러오는 중…';
    donorLoad = (async () => {
      try {
        const revision = donorRevision;
        const { contacts } = await request('/contacts');
        const fresh = contacts.map(item => [item.id, item]);
        donorRecords = new Map(revision === donorRevision ? fresh : [...fresh, ...donorRecords]);
        paintDonors();
        donorStatus.textContent = donorRecords.size ? '' : '팀에 등록한 연락처가 없습니다.';
      } catch {
        donorStatus.textContent = '연락처를 불러오지 못했어요.';
      } finally {
        donorLoad = null;
      }
    })();
    return donorLoad;
  }

  function editDonor(record) {
    editingDonor = record;
    donorForm.reset();
    const fields = donorForm.elements;
    for (const [name, value] of Object.entries({ name: record.name, email: record.email, phone: record.phone,
      donorType: record.donor_type, organization: record.organization, supportType: record.support_type,
      tags: record.tags?.join(', '), lastContactAt: record.last_contact_at, nextContactAt: record.next_contact_at, notes: record.notes })) {
      fields.namedItem(name).value = value || '';
    }
    fields.namedItem('consent').checked = record.consent === true;
    donorForm.querySelector('details').open = true;
    donorForm.querySelector('[type="submit"]').textContent = '연락처 저장';
    $('donorCancelEdit').hidden = false;
    fields.namedItem('name').focus();
  }
  function resetDonorForm() {
    editingDonor = contactId = null;
    donorForm.reset();
    donorForm.querySelector('[type="submit"]').textContent = '연락처 추가';
    $('donorCancelEdit').hidden = true;
  }
  $('donorCancelEdit').onclick = resetDonorForm;
  donorForm.addEventListener('input', () => { if (!editingDonor) contactId = null; donorError.textContent = ''; });
  for (const id of ['osDonorSearch', 'osDonorTypeFilter', 'osDonorConsentFilter']) $(id).addEventListener('input', paintDonors);
  for (const [id, [label, records]] of Object.entries(donorExports)) $(id).onclick = () => {
    const list = records();
    if (!list.length) return;
    const columns = id === 'osDonorExportConsented' ? ['이름', '전화번호', '이메일', '수신동의'] : ['이름', '구분', '소속', '전화번호', '이메일', '후원유형', '수신동의', '비고'];
    const rows = list.map(record => id === 'osDonorExportConsented'
      ? [record.name, record.phone, record.email, '동의']
      : [record.name, record.donor_type, record.organization, record.phone, record.email, record.support_type, record.consent === true ? '동의' : '발송 제외', record.notes]);
    const blob = new Blob(['\ufeff' + [columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const link = node('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'KOMKED-' + label.replaceAll(' ', '-') + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  donorForm.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = donorForm.querySelector('[type="submit"]');
    if (submit.disabled) return;
    const fields = new FormData(donorForm);
    if (!fields.get('phone').trim() && !fields.get('email').trim()) {
      donorError.textContent = '전화번호나 이메일 중 하나를 입력하세요.';
      return;
    }
    contactId ??= crypto.randomUUID();
    const payload = Object.fromEntries(fields);
    const match = [...donorRecords.values()].find(record => record.id !== editingDonor?.id && (
      payload.email && record.email?.trim().toLowerCase() === payload.email.trim().toLowerCase() ||
      payload.phone && record.phone?.replace(/\D/g, '') === payload.phone.replace(/\D/g, '')
    ));
    if (match && !window.confirm('같은 이메일 또는 전화번호가 등록되어 있습니다. 이 연락처를 저장하시겠어요?')) return;
    payload.consent = fields.has('consent');
    if (typeof payload.tags === 'string') payload.tags = payload.tags.split(',').map(tag => tag.trim()).filter(Boolean);
    for (const control of donorForm.elements) control.disabled = true;
    donorError.textContent = '';
    try {
      const { contact } = await request('/contacts', { ...payload, id: editingDonor?.id || contactId, action: editingDonor ? 'update' : 'add' });
      donorRevision++;
      donorRecords.set(contact.id, contact);
      resetDonorForm();
      paintDonors();
      donorStatus.textContent = donorSkill ? '연락처를 저장했습니다. 등록된 연락처에서 스킬을 열 수 있습니다.' : '연락처를 저장했습니다. 후원자 스킬은 연결 대기 중입니다.';
    } catch (error) {
      donorError.textContent = error.status === 400 ? '이름과 연락처 형식을 확인하세요.' : '연락처를 저장하지 못했어요. 다시 시도하세요.';
    } finally {
      for (const control of donorForm.elements) control.disabled = false;
    }
  });
  // Imported rows are separate from editable posts and never trigger notifications.
  let logRows = [], logLimit = 10, logRequest, logTime;
  function renderLog() {
    const needle = $('sheetLogSearch').value.toLowerCase().trim();
    const matching = logRows.filter(row => Object.values(row).some(value => value.toLowerCase().includes(needle)));
    $('sheetLogStatus').textContent = '채팅 로그 · ' + matching.length + '건 · ' + dateDisplay(logTime) + ' 기준 · 읽기 전용';
    const entries = $('sheetLogEntries');
    entries.replaceChildren();
    for (const row of matching.slice(0, logLimit)) {
      const li = node('li');
      const header = node('div', '', 'sheet-log-head');
      header.append(node('strong', '작성자 ' + (row.author || '미기재')),
        node('span', '수신자 ' + (row.recipient || '미기재')), node('time', row.time, 'workspace-meta'));
      li.append(header, node('p', row.body, 'sheet-log-body'));
      if (row.summary || row.priority || row.tags) {
        const extra = node('details');
        extra.append(node('summary', '요약 및 분류'));
        for (const [title,value] of [['핵심 내용',row.summary],['중요도',row.priority],['관련 프로젝트·태그',row.tags]]) {
          if (value) extra.append(node('p', title + ' · ' + value, 'sheet-log-body'));
        }
        li.append(extra);
      }
      entries.append(li);
    }
    $('sheetLogMore').hidden = matching.length <= logLimit;
  }
  function clearLog() {
    logRequest?.abort();
    logRequest = undefined;
    logRows = [];
    logTime = undefined;
    $('sheetLogEntries').replaceChildren();
    $('sheetLogStatus').textContent = '';
    $('sheetLogMore').hidden = true;
    $('sheetLogReload').disabled = false;
  }
  async function readLog() {
    if (logRequest || document.querySelector('[data-view="communication"]').hidden) return;
    const controller = new AbortController();
    logRequest = controller;
    $('sheetLogReload').disabled = true;
    $('sheetLogStatus').textContent = '시트 기록을 확인하고 있습니다…';
    try {
      const result = await request('/sheet-log', undefined, controller.signal);
      if (controller.signal.aborted) return;
      logRows = result.rows;
      logTime = result.capturedAt;
      logLimit = 10;
      renderLog();
    } catch (error) {
      if (controller.signal.aborted) return;
      clearLog();
      $('sheetLogStatus').textContent = error.status === 403 ? '조회 권한이 없습니다.' : '시트 기록을 불러오지 못했습니다.';
    } finally {
      if (logRequest === controller) {
        logRequest = undefined;
        $('sheetLogReload').disabled = false;
      }
    }
  }
  $('sheetLogSearch').oninput = () => { logLimit = 10; if (logTime) renderLog(); };
  $('sheetLogReload').onclick = readLog;
  $('sheetLogMore').onclick = () => { logLimit += 10; renderLog(); };
  window.addEventListener('pagehide', clearLog);
  window.addEventListener('pageshow', event => { if (event.persisted) void readLog(); });

  function showPageData(page) {
    if (page === 'communication') void readLog();
    else clearLog();
    syncReceiptRoute(page);
    if (page === 'home' || page === 'communication') void readMessages();
    if (page === 'home' || page === 'analytics') void readReceipts();
    if (page === 'crm') void readDonors();
    if (page === 'finance') {
      const requested = query();
      if (requested.get('new') === '1') return;
      const requestedStatus = requested.get('status') === 'reviewed' ? 'approved' : requested.get('status');
      receiptStatus.value = [...receiptStatus.options].some(option => option.value === requestedStatus) ? requestedStatus : '';
      if (requested.has('project')) $('osFinanceProjectFilter').value = requested.get('project');
      receiptSearch.value = '';
      paintReceipts();
      const route = location.hash;
      void readReceipts().then(() => {
        const id = requested.get('receipt');
        if (id && route === location.hash) showReceipt(id);
      });
    }
  }

  document.addEventListener('komked:page', event => showPageData(event.detail));
  window.komkedWorkspaceApi = {
    getReceipts: () => receipts,
    getMessages: () => messages,
    getContacts: () => [...donorRecords.values()],
    reloadReceipts: () => readReceipts(),
    reloadMessages: () => readMessages(),
    reloadContacts: () => readDonors(),
    showReceipt,
    applyCategory: (g, s, i, sub) => {
      accountGroup.value = g;
      updateAccountChoices('accountGroup');
      accountSection.value = s;
      updateAccountChoices('accountSection');
      accountItem.value = i;
      updateAccountChoices('accountItem');
      accountSubitem.value = sub;
      autoName();
    },
  };
  paintReceipts();
  paintMessages();
  showPageData(location.hash.slice(1).split('?')[0] || 'home');
})();
