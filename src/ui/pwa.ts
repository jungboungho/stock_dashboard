// ─────────────────────────────────────────────────────────────
// PWA 등록 · 앱 설치 버튼 제어
//  - beforeinstallprompt 이벤트가 왔을 때만 설치 버튼을 노출한다
//  - 이미 standalone(설치된 앱)으로 실행 중이거나 설치가 끝나면 자동 숨김
// ─────────────────────────────────────────────────────────────

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
}

export function initPwa(targets: HTMLElement[], onInstalled?: () => void): void {
  let deferred: BeforeInstallPromptEvent | null = null;

  const setVisible = (show: boolean) => {
    const visible = show && !isStandalone();
    for (const el of targets) el.hidden = !visible;
  };
  setVisible(false);

  // Service Worker 등록 (상대 경로로 GitHub Pages 하위 경로 · localhost 모두 지원)
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    const swUrl = `${import.meta.env.BASE_URL}sw.js`;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register(swUrl).catch(() => {
        /* 로컬 비보안 IP 등에서는 조용히 무시 */
      });
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    setVisible(true);
  });

  window.addEventListener('appinstalled', () => {
    deferred = null;
    setVisible(false);
    onInstalled?.();
  });

  window.matchMedia('(display-mode: standalone)').addEventListener('change', () => {
    if (isStandalone()) setVisible(false);
  });

  const triggerInstall = async () => {
    if (!deferred) return;
    const promptEvt = deferred;
    deferred = null;
    try {
      await promptEvt.prompt();
      const { outcome } = await promptEvt.userChoice;
      if (outcome === 'accepted') {
        setVisible(false);
      } else {
        // 취소하면 다시 설치할 수 있도록 버튼 유지 여부 확인
        setVisible(false);
      }
    } catch {
      setVisible(false);
    }
  };

  for (const el of targets) {
    el.addEventListener('click', () => void triggerInstall());
  }
}
