(() => {
  const $ = id => document.getElementById(id);
  const dialog = $('mobileAppDialog');
  const openBtn = $('mobileAppBtn');
  const drawerBtn = $('drawerMobileAppBtn');
  const headerDot = $('pushHeaderDot');
  const banner = $('mobileInstallBanner');
  const bannerAction = $('mobileBannerAction');
  const bannerDismiss = $('mobileBannerDismiss');
  const installGuide = $('pwaInstallGuide');
  const installBtn = $('pwaInstallAction');
  const copyUrlBtn = $('pwaCopyUrl');
  const modeBadge = $('pwaModeBadge');
  const pushBadge = $('pushStatusBadge');
  const pushNote = $('pushStatusNote');
  const pushDeviceCount = $('pushDeviceCount');
  const pushToggleBtn = $('pushToggleBtn');
  const pushTestBtn = $('pushTestBtn');
  const pushPrefsGroup = $('pushPrefsGroup');
  const pushActionStatus = $('pushActionStatus');
  const announceSection = $('pushAnnounceSection');
  const announceForm = $('pushAnnounceForm');
  const announceStatus = $('pushAnnounceStatus');

  if (!dialog || !openBtn) return;

  const ua = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isMobile = isIOS || isAndroid;
  const isIOSInAppOrOtherBrowser = isIOS && /CriOS|FxiOS|EdgiOS|OPiOS|KAKAOTALK|NAVER|Line|FBAN|FBAV|Instagram/i.test(ua);
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  const bannerDismissKey = 'komked-mobile-banner-dismissed-v1';
  let deferredPrompt = null;
  let swRegistration = null;
  let pushSubscription = null;
  let serverConfig = {
    configured: document.body.dataset.webPush === 'true',
    publicKey: '',
    subscriptions: [],
    isAdmin: false,
    loaded: false,
  };
  let busy = false;

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function urlBase64ToUint8Array(base64Url) {
    const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
    const base64 = (base64Url + padding).replaceAll('-', '+').replaceAll('_', '/');
    const raw = atob(base64);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
    return output;
  }

  function arrayBufferToBase64Url(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }

  function readPrefValues() {
    const get = name => Boolean(pushPrefsGroup.querySelector(`input[name="${name}"]`)?.checked);
    return {
      notifyMessages: get('notifyMessages'),
      notifyTasks: get('notifyTasks'),
      notifyReceipts: get('notifyReceipts'),
      notifyAnnouncements: get('notifyAnnouncements'),
    };
  }

  function applyPrefValues(sub) {
    if (!sub) return;
    const map = {
      notifyMessages: sub.notify_messages,
      notifyTasks: sub.notify_tasks,
      notifyReceipts: sub.notify_receipts,
      notifyAnnouncements: sub.notify_announcements,
    };
    for (const [name, value] of Object.entries(map)) {
      const box = pushPrefsGroup.querySelector(`input[name="${name}"]`);
      if (box && typeof value === 'boolean') box.checked = value;
    }
  }

  async function pushApi(path, payload) {
    const isRead = payload === undefined;
    const response = await fetch('/api/workspace/push' + path, {
      method: isRead ? 'GET' : 'POST',
      headers: isRead ? {} : { 'Content-Type': 'application/json' },
      body: isRead ? undefined : JSON.stringify(payload),
      cache: 'no-store',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'request_failed');
    return data;
  }

  function renderInstallGuide() {
    const standalone = isStandalone();
    modeBadge.textContent = standalone ? '앱 모드 실행 중' : (isMobile ? '모바일 브라우저' : 'PC 브라우저');
    modeBadge.className = 'pill ' + (standalone ? 'info' : 'normal');

    installGuide.replaceChildren();
    installBtn.hidden = true;
    copyUrlBtn.hidden = true;

    if (standalone) {
      installGuide.append(el('p', '홈 화면 앱으로 실행 중입니다. 아래에서 푸시 알림을 켜면 앱이 닫혀 있어도 알림을 받을 수 있어요.'));
    } else if (isIOS && isIOSInAppOrOtherBrowser) {
      const warn = el('p', 'iPhone·iPad에서는 Safari 브라우저로 열어야 홈 화면 앱 설치와 알림이 동작합니다.', 'mobile-warn-box');
      const steps = el('ol', undefined, 'mobile-steps');
      steps.append(
        el('li', '아래 “주소 복사” 버튼을 눌러 운영 공간 주소를 복사하세요.'),
        el('li', 'Safari 앱을 열고 주소를 붙여넣어 로그인하세요.'),
        el('li', 'Safari 하단 공유 버튼(□↑) → “홈 화면에 추가”를 누르세요.'),
      );
      installGuide.append(warn, steps);
      copyUrlBtn.hidden = false;
    } else if (isIOS) {
      const steps = el('ol', undefined, 'mobile-steps');
      steps.append(
        el('li', 'Safari 하단(또는 주소창 옆)의 공유 버튼(□↑)을 누르세요.'),
        el('li', '메뉴를 아래로 내려 “홈 화면에 추가”를 선택하고 추가를 누르세요.'),
        el('li', '홈 화면에 생긴 KOMKED Ops 아이콘으로 앱을 연 뒤 알림을 켜세요.'),
      );
      installGuide.append(el('p', 'iOS에서는 아래 3단계로 홈 화면에 설치하면 일반 앱처럼 전체 화면으로 열리고 푸시 알림도 받을 수 있어요.'), steps);
    } else if (deferredPrompt) {
      installGuide.append(el('p', '아래 버튼을 누르면 스마트폰 홈 화면에 KOMKED Ops 앱 아이콘이 바로 설치됩니다.'));
      installBtn.hidden = false;
    } else if (isAndroid) {
      const steps = el('ol', undefined, 'mobile-steps');
      steps.append(
        el('li', '브라우저 오른쪽 위 메뉴(⋮)를 누르세요.'),
        el('li', '“앱 설치” 또는 “홈 화면에 추가”를 선택하세요.'),
        el('li', '설치된 KOMKED Ops 아이콘으로 열면 전체 화면 앱으로 동작합니다.'),
      );
      installGuide.append(el('p', 'Android 스마트폰에서 홈 화면 앱으로 바로 설치할 수 있어요.'), steps);
    } else {
      installGuide.append(el('p', '스마트폰(iPhone Safari 또는 Android Chrome)에서 이 주소를 열어 홈 화면에 추가하면 모바일 앱처럼 사용하고 알림을 받을 수 있어요.'));
      copyUrlBtn.hidden = false;
    }

    // Show subtle mobile install banner only on smartphones not yet in standalone mode
    let dismissed = false;
    try { dismissed = sessionStorage.getItem(bannerDismissKey) === '1'; } catch {}
    const shouldShowBanner = isMobile && !standalone && !dismissed;
    banner.hidden = !shouldShowBanner;
    if (shouldShowBanner) {
      $('mobileBannerTitle').textContent = (!isIOS && deferredPrompt)
        ? 'KOMKED Ops를 스마트폰 앱으로 설치할 수 있어요'
        : isIOS ? 'iPhone 홈 화면에 앱으로 추가하세요' : 'Android 홈 화면에 앱으로 설치하세요';
      $('mobileBannerDesc').textContent = isIOS
        ? 'Safari 공유(□↑) → 홈 화면에 추가 후 알림을 켜세요.'
        : '홈 화면에 설치하면 앱처럼 빠르게 열고 알림을 받을 수 있어요.';
      bannerAction.textContent = (!isIOS && deferredPrompt) ? '지금 앱 설치' : '설치 · 알림 안내';
    }
  }

  function renderPushState() {
    const standalone = isStandalone();
    const hasSW = 'serviceWorker' in navigator;
    const hasNotification = typeof window.Notification !== 'undefined';
    const hasPushManager = hasSW && 'PushManager' in window;
    const permission = hasNotification ? Notification.permission : 'unsupported';
    const needsIOSInstall = isIOS && !standalone;
    const registeredOnServer = Boolean(pushSubscription && serverConfig.subscriptions.some(s => s.endpoint === pushSubscription.endpoint));
    const active = permission === 'granted' && (registeredOnServer || (Boolean(pushSubscription) && serverConfig.configured));

    headerDot.hidden = !active;
    openBtn.setAttribute('aria-label', active ? '스마트폰 앱 및 알림 설정 (알림 켜짐)' : '스마트폰 앱 설치 및 알림 설정');

    const totalDevices = serverConfig.subscriptions.length;
    pushDeviceCount.hidden = totalDevices === 0;
    pushDeviceCount.textContent = totalDevices > 0 ? '내 계정에 등록된 알림 기기 ' + totalDevices + '대' : '';

    announceSection.hidden = !serverConfig.isAdmin;

    if (needsIOSInstall) {
      pushBadge.textContent = '앱 설치 필요';
      pushBadge.className = 'pill pending';
      pushNote.textContent = 'iPhone·iPad 정책상 위 안내대로 홈 화면에 앱을 추가해 열어야 푸시 알림을 켤 수 있어요.';
      pushToggleBtn.textContent = '홈 화면 앱에서 열기 필요';
      pushToggleBtn.disabled = true;
      pushTestBtn.disabled = true;
      pushPrefsGroup.disabled = true;
      return;
    }

    if (!hasSW || !hasNotification || !hasPushManager) {
      pushBadge.textContent = '미지원 브라우저';
      pushBadge.className = 'pill normal';
      pushNote.textContent = '이 브라우저에서는 웹 푸시 알림을 지원하지 않습니다. iOS Safari(홈 화면 앱) 또는 Android Chrome을 사용해 주세요.';
      pushToggleBtn.textContent = '알림 사용 불가';
      pushToggleBtn.disabled = true;
      pushTestBtn.disabled = true;
      pushPrefsGroup.disabled = true;
      return;
    }

    if (permission === 'denied') {
      pushBadge.textContent = '알림 차단됨';
      pushBadge.className = 'pill high';
      pushNote.textContent = '기기 또는 브라우저 설정에서 알림 권한이 차단되어 있어요. 설정에서 KOMKED Ops 알림을 허용한 뒤 다시 열어 주세요.';
      pushToggleBtn.textContent = '브라우저 설정에서 허용 필요';
      pushToggleBtn.disabled = true;
      pushTestBtn.disabled = true;
      pushPrefsGroup.disabled = true;
      return;
    }

    if (!serverConfig.configured) {
      pushBadge.textContent = permission === 'granted' ? '로컬 권한 허용됨' : '푸시 키 설정 필요';
      pushBadge.className = 'pill pending';
      pushNote.textContent = '백그라운드 푸시 발송을 위해 서버 환경변수(OPS_VAPID_PUBLIC_KEY · OPS_VAPID_PRIVATE_KEY) 등록이 필요합니다. 권한 허용 후 기기 내 테스트 알림은 바로 확인할 수 있어요.';
      pushToggleBtn.textContent = permission === 'granted' ? '브라우저 알림 권한 허용됨' : '알림 권한 허용하기';
      pushToggleBtn.disabled = busy || permission === 'granted';
      pushTestBtn.disabled = busy || permission !== 'granted';
      pushPrefsGroup.disabled = true;
      return;
    }

    pushPrefsGroup.disabled = busy || !active;
    if (active) {
      pushBadge.textContent = '알림 켜짐';
      pushBadge.className = 'pill info';
      pushNote.textContent = '이 기기에서 KOMKED Ops 푸시 알림을 받고 있어요. 앱을 닫아 두어도 알림이 도착합니다.';
      pushToggleBtn.textContent = '이 기기 알림 끄기';
      pushToggleBtn.className = 'secondary';
      pushToggleBtn.disabled = busy;
      pushTestBtn.disabled = busy;
    } else {
      pushBadge.textContent = '알림 꺼짐';
      pushBadge.className = 'pill normal';
      pushNote.textContent = '알림을 켜면 팀 메시지, 내 담당 업무 배정, 영수증 접수 및 팀 공지를 스마트폰으로 바로 받을 수 있어요.';
      pushToggleBtn.textContent = '이 기기 알림 켜기';
      pushToggleBtn.className = 'primary';
      pushToggleBtn.disabled = busy;
      pushTestBtn.disabled = true;
    }
  }

  async function ensureServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    if (swRegistration) return swRegistration;
    try {
      swRegistration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      return swRegistration;
    } catch {
      return null;
    }
  }

  async function refreshPushState() {
    await ensureServiceWorker();
    if (swRegistration?.pushManager) {
      try {
        pushSubscription = await swRegistration.pushManager.getSubscription();
      } catch {
        pushSubscription = null;
      }
    }
    try {
      const data = await pushApi('');
      serverConfig = {
        configured: Boolean(data.configured),
        publicKey: data.publicKey || '',
        subscriptions: Array.isArray(data.subscriptions) ? data.subscriptions : [],
        isAdmin: Boolean(data.isAdmin),
        loaded: true,
      };
      const match = pushSubscription
        ? serverConfig.subscriptions.find(item => item.endpoint === pushSubscription.endpoint)
        : serverConfig.subscriptions[0];
      if (match) applyPrefValues(match);
    } catch {
      serverConfig.loaded = true;
    }
    renderInstallGuide();
    renderPushState();
  }

  async function enablePush() {
    busy = true;
    pushActionStatus.textContent = '';
    renderPushState();
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        pushActionStatus.textContent = permission === 'denied'
          ? '알림 권한이 거부되었어요. 기기 설정에서 알림을 허용해 주세요.'
          : '알림 권한 요청이 취소되었어요.';
        return;
      }
      const reg = await ensureServiceWorker();
      if (!reg) {
        pushActionStatus.textContent = '서비스 워커를 등록하지 못했어요. 페이지를 새로고침한 뒤 다시 시도해 주세요.';
        return;
      }
      if (!serverConfig.configured || !serverConfig.publicKey) {
        pushActionStatus.textContent = '알림 권한이 허용되었어요. “테스트 알림 보내기”로 배너를 확인해 보세요.';
        return;
      }
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(serverConfig.publicKey),
        });
      }
      const raw = sub.toJSON ? sub.toJSON() : null;
      const p256dh = raw?.keys?.p256dh || (sub.getKey?.('p256dh') ? arrayBufferToBase64Url(sub.getKey('p256dh')) : '');
      const auth = raw?.keys?.auth || (sub.getKey?.('auth') ? arrayBufferToBase64Url(sub.getKey('auth')) : '');
      await pushApi('/subscribe', {
        endpoint: sub.endpoint,
        p256dh,
        auth,
        ...readPrefValues(),
      });
      pushSubscription = sub;
      await refreshPushState();
      pushActionStatus.textContent = '이 기기의 푸시 알림을 켰어요.';
      if (typeof notify === 'function') notify('스마트폰 푸시 알림을 켰어요.');
    } catch {
      pushActionStatus.textContent = '알림을 등록하지 못했어요. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.';
    } finally {
      busy = false;
      renderPushState();
    }
  }

  async function disablePush() {
    busy = true;
    pushActionStatus.textContent = '';
    renderPushState();
    try {
      if (pushSubscription) {
        const endpoint = pushSubscription.endpoint;
        await pushApi('/unsubscribe', { endpoint }).catch(() => {});
        await pushSubscription.unsubscribe().catch(() => {});
        pushSubscription = null;
      }
      await refreshPushState();
      pushActionStatus.textContent = '이 기기의 푸시 알림을 껐어요.';
      if (typeof notify === 'function') notify('이 기기의 알림을 껐어요.');
    } catch {
      pushActionStatus.textContent = '알림 해제 중 오류가 발생했어요. 다시 시도해 주세요.';
    } finally {
      busy = false;
      renderPushState();
    }
  }

  async function sendTestPush() {
    busy = true;
    pushActionStatus.textContent = '테스트 알림을 보내는 중…';
    renderPushState();
    try {
      if (serverConfig.configured && pushSubscription) {
        const result = await pushApi('/test', {});
        if (result.sent > 0) {
          pushActionStatus.textContent = '테스트 알림을 보냈어요. 잠시 후 스마트폰 상단 알림을 확인해 주세요.';
        } else {
          pushActionStatus.textContent = '등록된 기기로 발송하지 못했어요. 알림을 껐다 다시 켜 보세요.';
        }
      } else {
        const reg = await ensureServiceWorker();
        if (reg?.active) {
          reg.active.postMessage({
            type: 'SHOW_LOCAL_NOTIFICATION',
            title: 'KOMKED Ops 기기 알림 테스트',
            body: '이 기기에서 알림 배너가 정상적으로 표시됩니다.',
            url: '/',
          });
          pushActionStatus.textContent = '이 기기에 테스트 알림을 표시했어요.';
        } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification('KOMKED Ops 기기 알림 테스트', {
            body: '이 기기에서 알림 배너가 정상적으로 표시됩니다.',
            icon: '/icons/icon-192.png',
          });
          pushActionStatus.textContent = '이 기기에 테스트 알림을 표시했어요.';
        }
      }
    } catch {
      pushActionStatus.textContent = '테스트 알림을 보내지 못했어요. 잠시 후 다시 시도해 주세요.';
    } finally {
      busy = false;
      renderPushState();
    }
  }

  function openMobileDialog() {
    pushActionStatus.textContent = '';
    announceStatus.textContent = '';
    renderInstallGuide();
    renderPushState();
    dialog.showModal();
    void refreshPushState();
  }

  openBtn.addEventListener('click', openMobileDialog);
  if (drawerBtn) {
    drawerBtn.addEventListener('click', () => {
      const closeMenu = $('closeMenu');
      if (closeMenu && !$('sidebar').hidden) closeMenu.click();
      openMobileDialog();
    });
  }

  bannerAction.addEventListener('click', async () => {
    if (deferredPrompt) {
      const prompt = deferredPrompt;
      deferredPrompt = null;
      await prompt.prompt();
      await prompt.userChoice.catch(() => {});
      renderInstallGuide();
    } else {
      openMobileDialog();
    }
  });

  bannerDismiss.addEventListener('click', () => {
    banner.hidden = true;
    try { sessionStorage.setItem(bannerDismissKey, '1'); } catch {}
  });

  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    const prompt = deferredPrompt;
    deferredPrompt = null;
    await prompt.prompt();
    const choice = await prompt.userChoice.catch(() => null);
    if (choice?.outcome === 'accepted' && typeof notify === 'function') {
      notify('KOMKED Ops 앱 설치를 시작했어요.');
    }
    renderInstallGuide();
  });

  copyUrlBtn.addEventListener('click', async () => {
    const url = location.origin + '/';
    try {
      await navigator.clipboard.writeText(url);
      pushActionStatus.textContent = '주소를 복사했어요: ' + url;
      if (typeof notify === 'function') notify('웹앱 주소를 복사했어요.');
    } catch {
      pushActionStatus.textContent = '이 주소를 Safari에 열어 주세요: ' + url;
    }
  });

  pushToggleBtn.addEventListener('click', () => {
    if (busy) return;
    const isActive = Notification.permission === 'granted' && Boolean(pushSubscription) &&
      serverConfig.subscriptions.some(s => s.endpoint === pushSubscription.endpoint);
    if (isActive) void disablePush();
    else void enablePush();
  });

  pushTestBtn.addEventListener('click', () => {
    if (!busy) void sendTestPush();
  });

  pushPrefsGroup.addEventListener('change', async () => {
    if (!pushSubscription || !serverConfig.configured) return;
    try {
      await pushApi('/preferences', { endpoint: pushSubscription.endpoint, ...readPrefValues() });
      pushActionStatus.textContent = '알림 수신 설정을 저장했어요.';
    } catch {
      pushActionStatus.textContent = '알림 설정을 저장하지 못했어요.';
    }
  });

  announceForm.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = announceForm.querySelector('[type="submit"]');
    if (submit.disabled) return;
    const formData = new FormData(announceForm);
    const title = String(formData.get('title') || '').trim();
    const body = String(formData.get('body') || '').trim();
    const url = String(formData.get('url') || '/');
    if (!title || !body) return;

    submit.disabled = true;
    announceStatus.textContent = '팀 공지 알림을 보내는 중…';
    try {
      const result = await pushApi('/announce', { title, body, url });
      announceForm.reset();
      announceStatus.textContent = result.total === 0
        ? '아직 알림을 켠 팀원 기기가 없습니다.'
        : '공지 알림을 발송했어요 (전송 ' + result.sent + '대 / 대상 ' + result.total + '대).';
      if (typeof notify === 'function') notify('팀 공지 알림을 발송했어요.');
    } catch {
      announceStatus.textContent = '공지 알림을 발송하지 못했어요. 푸시 키 설정과 권한을 확인해 주세요.';
    } finally {
      submit.disabled = false;
    }
  });

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredPrompt = event;
    renderInstallGuide();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    banner.hidden = true;
    renderInstallGuide();
    if (typeof notify === 'function') notify('KOMKED Ops 앱이 홈 화면에 설치되었어요.');
  });

  // Unsubscribe this browser's push endpoint cleanly when explicitly logging out
  for (const logoutForm of document.querySelectorAll('form[action="/logout"]')) {
    logoutForm.addEventListener('submit', async event => {
      if (!pushSubscription || logoutForm.dataset.pushCleaned === '1') return;
      event.preventDefault();
      logoutForm.dataset.pushCleaned = '1';
      const endpoint = pushSubscription.endpoint;
      await Promise.race([
        Promise.allSettled([
          pushApi('/unsubscribe', { endpoint }),
          pushSubscription.unsubscribe(),
        ]),
        new Promise(resolve => setTimeout(resolve, 1200)),
      ]);
      logoutForm.submit();
    });
  }

  void refreshPushState();
})();
