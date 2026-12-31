import { Component, type ErrorInfo, type FC, type ReactNode, useEffect, useState } from 'react';
import { Download, WifiOff } from 'lucide-react';
import { initLudoGame } from './ludoEngine';

type SnowFlakeSpec = {
  x: number;
  sz: number;
  dur: number;
  delay: number;
  drift: number;
  op: number;
  kind: 'dot' | 'soft' | 'crystal';
};

const WINTER_BACK_FLAKES: SnowFlakeSpec[] = [
  { x: 4, sz: 4, dur: 11.2, delay: -2.1, drift: 18, op: 0.58, kind: 'soft' },
  { x: 9, sz: 6, dur: 9.4, delay: -6.8, drift: -22, op: 0.72, kind: 'dot' },
  { x: 14, sz: 12, dur: 12.8, delay: -3.5, drift: 26, op: 0.62, kind: 'crystal' },
  { x: 19, sz: 3.5, dur: 13.6, delay: -9.4, drift: -14, op: 0.48, kind: 'soft' },
  { x: 25, sz: 5, dur: 8.6, delay: -1.2, drift: 20, op: 0.74, kind: 'dot' },
  { x: 31, sz: 4, dur: 12.4, delay: -7.7, drift: -18, op: 0.52, kind: 'soft' },
  { x: 36, sz: 11, dur: 11.6, delay: -4.9, drift: 24, op: 0.55, kind: 'crystal' },
  { x: 42, sz: 4.5, dur: 9.8, delay: -8.3, drift: -20, op: 0.68, kind: 'dot' },
  { x: 47, sz: 3.5, dur: 14.2, delay: -5.6, drift: 16, op: 0.46, kind: 'soft' },
  { x: 53, sz: 6, dur: 10.2, delay: -2.9, drift: -24, op: 0.76, kind: 'dot' },
  { x: 59, sz: 4, dur: 12.9, delay: -10.5, drift: 20, op: 0.52, kind: 'soft' },
  { x: 64, sz: 13, dur: 13.1, delay: -1.7, drift: -26, op: 0.6, kind: 'crystal' },
  { x: 70, sz: 5, dur: 9.1, delay: -6.1, drift: 18, op: 0.7, kind: 'dot' },
  { x: 75, sz: 3.5, dur: 13.8, delay: -4.2, drift: -16, op: 0.48, kind: 'soft' },
  { x: 81, sz: 5.5, dur: 10.6, delay: -8.9, drift: 22, op: 0.72, kind: 'dot' },
  { x: 87, sz: 11, dur: 12.1, delay: -3.1, drift: -22, op: 0.58, kind: 'crystal' },
  { x: 92, sz: 4, dur: 11.5, delay: -7.2, drift: 18, op: 0.54, kind: 'soft' },
  { x: 97, sz: 5, dur: 9.7, delay: -0.8, drift: -16, op: 0.68, kind: 'dot' },
  { x: 11, sz: 4.5, dur: 10.9, delay: -5.1, drift: 14, op: 0.62, kind: 'dot' },
  { x: 28, sz: 3.5, dur: 14.5, delay: -11.3, drift: -15, op: 0.44, kind: 'soft' },
  { x: 49, sz: 4, dur: 11.8, delay: -6.4, drift: 21, op: 0.56, kind: 'soft' },
  { x: 68, sz: 4.5, dur: 9.9, delay: -2.4, drift: -19, op: 0.66, kind: 'dot' },
  { x: 84, sz: 3.5, dur: 13.4, delay: -9.8, drift: 15, op: 0.48, kind: 'soft' },
  { x: 22, sz: 5.5, dur: 10.4, delay: -4.6, drift: -20, op: 0.7, kind: 'dot' },
  { x: 56, sz: 5, dur: 8.9, delay: -7.9, drift: 19, op: 0.64, kind: 'dot' },
  { x: 78, sz: 4.5, dur: 11.4, delay: -1.5, drift: -17, op: 0.6, kind: 'soft' },
];

const WINTER_FRONT_FLAKES: SnowFlakeSpec[] = [
  { x: 7, sz: 14, dur: 9.2, delay: -1.8, drift: 28, op: 0.78, kind: 'crystal' },
  { x: 21, sz: 5.5, dur: 7.4, delay: -4.9, drift: -22, op: 0.72, kind: 'dot' },
  { x: 38, sz: 13, dur: 10.4, delay: -6.5, drift: 24, op: 0.68, kind: 'crystal' },
  { x: 54, sz: 5, dur: 8.1, delay: -2.6, drift: -20, op: 0.74, kind: 'dot' },
  { x: 66, sz: 15, dur: 9.8, delay: -7.3, drift: 26, op: 0.76, kind: 'crystal' },
  { x: 82, sz: 5.5, dur: 7.8, delay: -3.7, drift: -24, op: 0.7, kind: 'dot' },
  { x: 93, sz: 12, dur: 10.9, delay: -5.2, drift: -22, op: 0.66, kind: 'crystal' },
  { x: 45, sz: 4.5, dur: 8.7, delay: -0.9, drift: 18, op: 0.64, kind: 'soft' },
];

const SnowCrystal: FC = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9L4.9 19.1M12 5.2l-2-2M12 5.2l2-2M12 18.8l-2 2M12 18.8l2 2M5.2 12l-2-2M5.2 12l-2 2M18.8 12l2-2M18.8 12l2 2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    />
  </svg>
);

const WinterSnowOverlay: FC = () => (
  <>
    <div className="winter-snow winter-snow-back" aria-hidden="true">
      <div className="winter-frost"></div>
      {WINTER_BACK_FLAKES.map((f, i) => (
        <span
          key={`wb-${i}`}
          className={`snowflake sf-${f.kind}`}
          style={{
            ['--x' as string]: `${f.x}%`,
            ['--sz' as string]: `${f.sz}px`,
            ['--dur' as string]: `${f.dur}s`,
            ['--delay' as string]: `${f.delay}s`,
            ['--drift' as string]: `${f.drift}px`,
            ['--op' as string]: String(f.op),
          }}
        >
          {f.kind === 'crystal' ? <SnowCrystal /> : null}
        </span>
      ))}
    </div>
    <div className="winter-snow winter-snow-front" aria-hidden="true">
      {WINTER_FRONT_FLAKES.map((f, i) => (
        <span
          key={`wf-${i}`}
          className={`snowflake sf-${f.kind}`}
          style={{
            ['--x' as string]: `${f.x}%`,
            ['--sz' as string]: `${f.sz}px`,
            ['--dur' as string]: `${f.dur}s`,
            ['--delay' as string]: `${f.delay}s`,
            ['--drift' as string]: `${f.drift}px`,
            ['--op' as string]: String(f.op),
          }}
        >
          {f.kind === 'crystal' ? <SnowCrystal /> : null}
        </span>
      ))}
    </div>
  </>
);

// --- Consolidated hooks & UI ---

function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface RelatedApp {
  id?: string;
  platform: string;
  url?: string;
}

interface PwaStoreState {
  deferredPrompt: BeforeInstallPromptEvent | null;
  isInstalled: boolean;
  showInstallNotificationPopup: boolean;
}

const INSTALLED_STORAGE_KEY = 'ludo-pwa-installed';

function checkStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function getInitialInstalledState(): boolean {
  if (typeof window === 'undefined') return false;
  if (checkStandaloneMode()) return true;
  try {
    return window.localStorage.getItem(INSTALLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

let storeState: PwaStoreState = {
  deferredPrompt: null,
  isInstalled: getInitialInstalledState(),
  showInstallNotificationPopup: false,
};

const listeners = new Set<(state: PwaStoreState) => void>();

function updateStore(partial: Partial<PwaStoreState>) {
  storeState = { ...storeState, ...partial };
  listeners.forEach((fn) => fn(storeState));
}

function markAsInstalled() {
  try {
    window.localStorage.setItem(INSTALLED_STORAGE_KEY, '1');
  } catch {
    // Ignore storage quota errors
  }
  updateStore({
    deferredPrompt: null,
    isInstalled: true,
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    try {
      window.localStorage.removeItem(INSTALLED_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    updateStore({
      deferredPrompt: e as BeforeInstallPromptEvent,
      isInstalled: checkStandaloneMode(),
    });
  });

  window.addEventListener('appinstalled', () => {
    markAsInstalled();
  });
}

const PRECACHE_URLS = [
  '/manifest.webmanifest',
  '/icon.svg',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
];

async function precacheCoreAssetsSilently() {
  await Promise.all(
    PRECACHE_URLS.map(async (url) => {
      try {
        await fetch(url, { credentials: 'include', cache: 'force-cache' });
      } catch {
        // Offline or network hiccup should not block installation completion
      }
    }),
  );
}

export function usePWAInstall() {
  const [state, setState] = useState<PwaStoreState>(storeState);
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [inIframe, setInIframe] = useState(false);

  useEffect(() => {
    const sync = (next: PwaStoreState) => setState(next);
    listeners.add(sync);
    setState(storeState);

    if (checkStandaloneMode() && !storeState.isInstalled) {
      markAsInstalled();
    }

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayChange = (e: MediaQueryListEvent) => {
      if (e.matches) markAsInstalled();
    };
    mediaQuery.addEventListener?.('change', handleDisplayChange);

    const navWithRelated = navigator as Navigator & {
      getInstalledRelatedApps?: () => Promise<RelatedApp[]>;
    };
    if (typeof navWithRelated.getInstalledRelatedApps === 'function') {
      navWithRelated
        .getInstalledRelatedApps()
        .then((apps) => {
          if (Array.isArray(apps) && apps.length > 0 && !storeState.deferredPrompt) {
            markAsInstalled();
          }
        })
        .catch(() => {
          // Ignore unsupported environments
        });
    }

    const ua = window.navigator.userAgent.toLowerCase();
    const isIOSDevice =
      /iphone|ipad|ipod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    setIsIOS(isIOSDevice);
    setIsAndroid(/android/.test(ua));

    try {
      setInIframe(window.self !== window.top);
    } catch {
      setInIframe(true);
    }

    return () => {
      listeners.delete(sync);
      mediaQuery.removeEventListener?.('change', handleDisplayChange);
    };
  }, []);

  const install = async () => {
    const promptEvent = storeState.deferredPrompt;
    if (!promptEvent) return false;

    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;

      if (outcome !== 'accepted') {
        return false;
      }

      updateStore({
        deferredPrompt: null,
        showInstallNotificationPopup: true,
      });
      void precacheCoreAssetsSilently();
      markAsInstalled();
      return true;
    } catch {
      return false;
    }
  };

  const openInstallNotificationPopup = () => {
    updateStore({ showInstallNotificationPopup: true });
  };

  const dismissInstallNotificationPopup = () => {
    updateStore({ showInstallNotificationPopup: false });
  };

  return {
    isInstallable: !!state.deferredPrompt,
    isInstalled: state.isInstalled,
    showInstallNotificationPopup: state.showInstallNotificationPopup,
    isIOS,
    isAndroid,
    inIframe,
    install,
    openInstallNotificationPopup,
    dismissInstallNotificationPopup,
  };
}

const PWAInstallButton: FC = () => {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    inIframe,
    install,
    openInstallNotificationPopup,
  } = usePWAInstall();

  if (isInstalled) {
    return null;
  }

  if (!isInstallable && !inIframe && !isIOS) {
    return null;
  }

  const handlePress = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    if (isIOS && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Ludo',
          url: window.location.href,
        });
        openInstallNotificationPopup();
      } catch {
        // User dismissed iOS share sheet
      }
    }
  };

  const buttonContent = (
    <>
      <Download size={20} />
      <span>
        INSTALL
        <small>Win · iOS · Android</small>
      </span>
    </>
  );

  if (inIframe && !isInstallable) {
    return (
      <a
        href={window.location.href}
        target="_blank"
        rel="noopener noreferrer"
        className="pwa-get-app"
        aria-label="Install App"
      >
        {buttonContent}
      </a>
    );
  }

  return (
    <button
      type="button"
      className="pwa-get-app"
      onClick={handlePress}
      aria-label="Install App"
    >
      {buttonContent}
    </button>
  );
};

const PWAInstallNotificationPopup: FC = () => {
  const { showInstallNotificationPopup, dismissInstallNotificationPopup } = usePWAInstall();

  if (!showInstallNotificationPopup) return null;

  return (
    <div
      id="pwa-notify-modal"
      className="g-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-notify-title"
    >
      <div className="popup pwa-notify-popup">
        <div id="pwa-notify-title" className="ribbon">INSTALL</div>
        <p>Check your notification</p>
        <button
          type="button"
          className="gold-btn"
          onClick={dismissInstallNotificationPopup}
        >
          OK
        </button>
      </div>
    </div>
  );
};

const OfflineIndicator: FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="pwa-offline-pill" role="status" aria-live="polite">
      <WifiOff size={15} />
      <span>Offline Mode — Pass N Play &amp; cached data available</span>
    </div>
  );
};

const LudoSymbols: FC = () => (
  <>
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <symbol id="i-coins" viewBox="0 0 64 64">
        <ellipse cx="24" cy="50" rx="15" ry="8" fill="#a85f00" />
        <ellipse cx="24" cy="46" rx="15" ry="8" fill="#ffc61a" stroke="#a85f00" strokeWidth="1.5" />
        <ellipse cx="24" cy="46" rx="8" ry="4" fill="#ffe27a" />
        <ellipse cx="24" cy="41" rx="15" ry="8" fill="#a85f00" />
        <ellipse cx="24" cy="37" rx="15" ry="8" fill="#ffc61a" stroke="#a85f00" strokeWidth="1.5" />
        <ellipse cx="24" cy="37" rx="8" ry="4" fill="#ffe27a" />
        <ellipse cx="24" cy="32" rx="15" ry="8" fill="#a85f00" />
        <ellipse cx="24" cy="28" rx="15" ry="8" fill="#ffc61a" stroke="#a85f00" strokeWidth="1.5" />
        <ellipse cx="24" cy="28" rx="8" ry="4" fill="#ffe27a" />
        <ellipse cx="24" cy="23" rx="15" ry="8" fill="#a85f00" />
        <ellipse cx="24" cy="19" rx="15" ry="8" fill="#ffc61a" stroke="#a85f00" strokeWidth="1.5" />
        <ellipse cx="24" cy="19" rx="8" ry="4" fill="#ffe27a" />
        <ellipse cx="42" cy="52" rx="15" ry="8" fill="#a85f00" />
        <ellipse cx="42" cy="48" rx="15" ry="8" fill="#ffc61a" stroke="#a85f00" strokeWidth="1.5" />
        <ellipse cx="42" cy="48" rx="8" ry="4" fill="#ffe27a" />
        <ellipse cx="42" cy="44" rx="15" ry="8" fill="#a85f00" />
        <ellipse cx="42" cy="40" rx="15" ry="8" fill="#ffc61a" stroke="#a85f00" strokeWidth="1.5" />
        <ellipse cx="42" cy="40" rx="8" ry="4" fill="#ffe27a" />
      </symbol>
      <symbol id="i-gems" viewBox="0 0 64 64">
        <g transform="translate(32 22) scale(1.2)">
          <path d="M-14-6-7-14H7L14-6 0 14Z" fill="#35b8ff" stroke="#dff6ff" strokeWidth="2" />
          <path d="M-14-6H14M-7-14-4-6 0 14 4-6 7-14" fill="none" stroke="#dff6ff" strokeWidth="1.2" />
        </g>
        <g transform="translate(19 42) scale(1.1)">
          <path d="M-14-6-7-14H7L14-6 0 14Z" fill="#35b8ff" stroke="#dff6ff" strokeWidth="2" />
          <path d="M-14-6H14M-7-14-4-6 0 14 4-6 7-14" fill="none" stroke="#dff6ff" strokeWidth="1.2" />
        </g>
        <g transform="translate(45 42) scale(1.1)">
          <path d="M-14-6-7-14H7L14-6 0 14Z" fill="#35b8ff" stroke="#dff6ff" strokeWidth="2" />
          <path d="M-14-6H14M-7-14-4-6 0 14 4-6 7-14" fill="none" stroke="#dff6ff" strokeWidth="1.2" />
        </g>
      </symbol>
      <symbol id="i-spins" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="28" fill="#ffc61a" stroke="#a85f00" strokeWidth="3" />
        <path d="M32 32 32 7A25 25 0 0 1 49.7 14.3Z" fill="#1557c9" transform="rotate(0 32 32)" />
        <path d="M32 32 32 7A25 25 0 0 1 49.7 14.3Z" fill="#1557c9" transform="rotate(90 32 32)" />
        <path d="M32 32 32 7A25 25 0 0 1 49.7 14.3Z" fill="#1557c9" transform="rotate(180 32 32)" />
        <path d="M32 32 32 7A25 25 0 0 1 49.7 14.3Z" fill="#1557c9" transform="rotate(270 32 32)" />
        <circle cx="32" cy="32" r="11" fill="#fff3b0" stroke="#a85f00" strokeWidth="2" />
        <text x="32" y="35" fontSize="8" fontWeight="700" textAnchor="middle" fill="#7a1500">SPIN</text>
      </symbol>
    </svg>

    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <symbol id="ic-hero-art" viewBox="0 0 320 195">
        <polygon points="68.0,92.0 252.0,92.0 304.0,178.0 16.0,178.0" fill="#fff" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="68.0,92.0 141.6,92.0 137.4,126.4 47.2,126.4" fill="#e0222a" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="178.4,92.0 252.0,92.0 272.8,126.4 182.6,126.4" fill="#1fa83a" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="36.8,143.6 135.4,143.6 131.2,178.0 16.0,178.0" fill="#1673d8" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="184.6,143.6 283.2,143.6 304.0,178.0 188.8,178.0" fill="#ffc61a" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="77.7,98.0 127.5,98.0 122.9,120.4 66.1,120.4" fill="#fff" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="192.5,98.0 242.3,98.0 253.9,120.4 197.1,120.4" fill="#fff" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="50.9,149.6 116.9,149.6 112.3,172.0 39.3,172.0" fill="#fff" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="203.1,149.6 269.1,149.6 280.7,172.0 207.7,172.0" fill="#fff" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="153.6,98.9 166.4,98.9 166.7,105.8 153.3,105.8" fill="#1fa83a" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="151.0,164.2 169.0,164.2 169.3,171.1 150.7,171.1" fill="#1673d8" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="153.3,105.8 166.7,105.8 167.0,112.6 153.0,112.6" fill="#1fa83a" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="151.2,157.4 168.8,157.4 169.0,164.2 151.0,164.2" fill="#1673d8" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="153.0,112.6 167.0,112.6 167.2,119.5 152.8,119.5" fill="#1fa83a" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="151.5,150.5 168.5,150.5 168.8,157.4 151.2,157.4" fill="#1673d8" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="152.8,119.5 167.2,119.5 167.5,126.4 152.5,126.4" fill="#1fa83a" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="151.8,143.6 168.2,143.6 168.5,150.5 151.5,150.5" fill="#1673d8" stroke="#06245f" strokeWidth="1.5" />
        <polygon points="137.4,126.4 182.6,126.4 184.6,143.6 135.4,143.6" fill="#ff8a1f" stroke="#06245f" strokeWidth="1.5" />
        <g transform="translate(160 128) rotate(-12) scale(1.15)">
          <rect x="-20" y="-20" width="40" height="40" rx="9" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="-10" cy="-10" r="4" fill="#222" />
          <circle cx="10" cy="-10" r="4" fill="#222" />
          <circle cx="0" cy="0" r="4" fill="#222" />
          <circle cx="-10" cy="10" r="4" fill="#222" />
          <circle cx="10" cy="10" r="4" fill="#222" />
        </g>
        <g transform="translate(62 100) scale(0.72)">
          <ellipse cy="30" rx="22" ry="8" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M-19 29Q-7 8-7-8H7Q7 8 19 29Z" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cy="-17" r="13" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="-4" cy="-21" r="4" fill="#fff" opacity=".7" />
        </g>
        <g transform="translate(258 100) scale(0.72)">
          <ellipse cy="30" rx="22" ry="8" fill="#1fa83a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M-19 29Q-7 8-7-8H7Q7 8 19 29Z" fill="#1fa83a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cy="-17" r="13" fill="#1fa83a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="-4" cy="-21" r="4" fill="#fff" opacity=".7" />
        </g>
        <g transform="translate(26 148) scale(1.15)">
          <ellipse cy="30" rx="22" ry="8" fill="#1673d8" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M-19 29Q-7 8-7-8H7Q7 8 19 29Z" fill="#1673d8" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cy="-17" r="13" fill="#1673d8" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="-4" cy="-21" r="4" fill="#fff" opacity=".7" />
        </g>
        <g transform="translate(294 148) scale(1.15)">
          <ellipse cy="30" rx="22" ry="8" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M-19 29Q-7 8-7-8H7Q7 8 19 29Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cy="-17" r="13" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="-4" cy="-21" r="4" fill="#fff" opacity=".7" />
        </g>
        <g transform="translate(67 48) rotate(-9)">
          <rect x="-28" y="-30" width="56" height="60" rx="14" fill="#1673d8" stroke="#ffd23f" strokeWidth="5" />
          <text y="17" textAnchor="middle" fontFamily="Lilita One, sans-serif" fontSize="48" fill="#fff" stroke="#06245f" strokeWidth="5" paintOrder="stroke">L</text>
        </g>
        <g transform="translate(129 38) rotate(-3)">
          <rect x="-28" y="-30" width="56" height="60" rx="14" fill="#e0222a" stroke="#ffd23f" strokeWidth="5" />
          <text y="17" textAnchor="middle" fontFamily="Lilita One, sans-serif" fontSize="48" fill="#fff" stroke="#06245f" strokeWidth="5" paintOrder="stroke">U</text>
        </g>
        <g transform="translate(191 38) rotate(3)">
          <rect x="-28" y="-30" width="56" height="60" rx="14" fill="#1fa83a" stroke="#ffd23f" strokeWidth="5" />
          <text y="17" textAnchor="middle" fontFamily="Lilita One, sans-serif" fontSize="48" fill="#fff" stroke="#06245f" strokeWidth="5" paintOrder="stroke">D</text>
        </g>
        <g transform="translate(253 48) rotate(9)">
          <rect x="-28" y="-30" width="56" height="60" rx="14" fill="#f5a000" stroke="#ffd23f" strokeWidth="5" />
          <text y="17" textAnchor="middle" fontFamily="Lilita One, sans-serif" fontSize="48" fill="#fff" stroke="#06245f" strokeWidth="5" paintOrder="stroke">O</text>
        </g>
      </symbol>
      <symbol id="ic-online-art" viewBox="0 0 120 76">
        <g transform="translate(20 42) rotate(-12)">
          <rect x="-13" y="-22" width="26" height="44" rx="6" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <rect x="-8" y="-15" width="16" height="28" rx="2" fill="#a86c00" />
        </g>
        <g transform="translate(100 42) rotate(12)">
          <rect x="-13" y="-22" width="26" height="44" rx="6" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <rect x="-8" y="-15" width="16" height="28" rx="2" fill="#a86c00" />
        </g>
        <circle cx="40.0" cy="65.625" r="2.6" fill="#ffd23f" />
        <circle cx="47.3" cy="62.025" r="2.6" fill="#ffd23f" />
        <circle cx="54.6" cy="60.225" r="2.6" fill="#ffd23f" />
        <circle cx="61.9" cy="60.225" r="2.6" fill="#ffd23f" />
        <circle cx="69.2" cy="62.025" r="2.6" fill="#ffd23f" />
        <circle cx="76.5" cy="65.625" r="2.6" fill="#ffd23f" />
        <circle cx="60" cy="30" r="27" fill="#35a8ff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M42 16c10-6 22-2 18 7s-14 4-13 12-7 8-12 1c-2-8 1-15 7-20ZM68 34c9-4 16 0 13 6s-6 12-12 13c-5-3 2-9-3-12s-3-6 2-7Z" fill="#35d21f" />
      </symbol>
      <symbol id="ic-team-art" viewBox="0 0 120 76">
        <g transform="translate(16 30)">
          <path d="M0 24C-6 12-14 8-14-2a14 14 0 0 1 28 0C14 8 6 12 0 24Z" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cy="-2" r="8" fill="#1fa83a" />
        </g>
        <g transform="translate(32 46)">
          <path d="M0 24C-6 12-14 8-14-2a14 14 0 0 1 28 0C14 8 6 12 0 24Z" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cy="-2" r="8" fill="#1673d8" />
        </g>
        <g transform="translate(104 30)">
          <path d="M0 24C-6 12-14 8-14-2a14 14 0 0 1 28 0C14 8 6 12 0 24Z" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cy="-2" r="8" fill="#ffc61a" />
        </g>
        <g transform="translate(88 46)">
          <path d="M0 24C-6 12-14 8-14-2a14 14 0 0 1 28 0C14 8 6 12 0 24Z" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cy="-2" r="8" fill="#e0222a" />
        </g>
        <path d="M54 14 60 2l6 12v38H54Z" fill="#eef8ff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M60 8v42" stroke="#8ad0ff" strokeWidth="3" />
        <rect x="43" y="50" width="34" height="8" rx="4" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="55" y="58" width="10" height="12" fill="#a8561b" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="60" cy="71" r="4.500" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-friends-art" viewBox="0 0 120 76">
        <g transform="translate(20 42) rotate(-12)">
          <rect x="-13" y="-22" width="26" height="44" rx="6" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <rect x="-8" y="-15" width="16" height="28" rx="2" fill="#a86c00" />
        </g>
        <g transform="translate(100 42) rotate(12)">
          <rect x="-13" y="-22" width="26" height="44" rx="6" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <rect x="-8" y="-15" width="16" height="28" rx="2" fill="#a86c00" />
        </g>
        <circle cx="40.0" cy="65.625" r="2.6" fill="#ffd23f" />
        <circle cx="47.3" cy="62.025" r="2.6" fill="#ffd23f" />
        <circle cx="54.6" cy="60.225" r="2.6" fill="#ffd23f" />
        <circle cx="61.9" cy="60.225" r="2.6" fill="#ffd23f" />
        <circle cx="69.2" cy="62.025" r="2.6" fill="#ffd23f" />
        <circle cx="76.5" cy="65.625" r="2.6" fill="#ffd23f" />
        <path transform="translate(68 36) scale(0.75)" d="M0 24C-36 2-27-22-13-22-6-22-1-17 0-13 1-17 6-22 13-22 27-22 36 2 0 24Z" fill="#ff2e48" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path transform="translate(51 27) scale(0.95)" d="M0 24C-36 2-27-22-13-22-6-22-1-17 0-13 1-17 6-22 13-22 27-22 36 2 0 24Z" fill="#ff2e48" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-vs-art" viewBox="0 0 120 76">
        <rect x="38" y="3" width="44" height="70" rx="8" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="44" y="12" width="32" height="50" rx="3" fill="#7a4a00" />
        <text x="60" y="47" textAnchor="middle" fontFamily="Lilita One, sans-serif" fontSize="27" fill="#fff" stroke="#06245f" strokeWidth="4" paintOrder="stroke">VS</text>
      </symbol>
      <symbol id="ic-pass-art" viewBox="0 0 120 76">
        <g transform="translate(19 0) scale(1 1)">
          <circle cx="0" cy="20" r="13" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M-14 72V50q0-14 14-14t13 13l15 9-6 8-9-5v11Z" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        </g>
        <g transform="translate(101 0) scale(-1 1)">
          <circle cx="0" cy="20" r="13" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M-14 72V50q0-14 14-14t13 13l15 9-6 8-9-5v11Z" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        </g>
        <path d="M60 46 80 60 60 74 40 60Z" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="60" cy="54" r="3" fill="#e0222a" />
        <circle cx="50" cy="60" r="3" fill="#e0222a" />
        <circle cx="70" cy="60" r="3" fill="#e0222a" />
        <circle cx="60" cy="66" r="3" fill="#e0222a" />
      </symbol>
      <symbol id="ic-bucket-art" viewBox="0 0 64 64">
        <g transform="translate(24 24) rotate(-18) scale(0.55)">
          <rect x="-20" y="-20" width="40" height="40" rx="9" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="-10" cy="-10" r="4" fill="#222" />
          <circle cx="10" cy="-10" r="4" fill="#222" />
          <circle cx="0" cy="0" r="4" fill="#222" />
          <circle cx="-10" cy="10" r="4" fill="#222" />
          <circle cx="10" cy="10" r="4" fill="#222" />
        </g>
        <g transform="translate(43 22) rotate(16) scale(0.5)">
          <rect x="-20" y="-20" width="40" height="40" rx="9" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="-10" cy="-10" r="4" fill="#222" />
          <circle cx="10" cy="-10" r="4" fill="#222" />
          <circle cx="0" cy="0" r="4" fill="#222" />
          <circle cx="-10" cy="10" r="4" fill="#222" />
          <circle cx="10" cy="10" r="4" fill="#222" />
        </g>
        <path d="M10 28h44l-6 32H16Z" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="7" y="26" width="50" height="8" rx="4" fill="#ff5a62" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <text x="32" y="54" textAnchor="middle" fontFamily="Lilita One, sans-serif" fontSize="22" fill="#ffd23f">7</text>
      </symbol>
      <symbol id="ic-snakes-art" viewBox="0 0 64 64">
        <path d="M38 62 56 4M50 63 64 14M42 50l12 1M46 37l12 1M50 24l11 2" fill="none" stroke="#ffd23f" strokeWidth="4" />
        <path d="M10 58c32 6 32-14 14-18S8 18 24 16" fill="none" stroke="#06245f" strokeWidth="14" strokeLinecap="round" />
        <path d="M10 58c32 6 32-14 14-18S8 18 24 16" fill="none" stroke="#35d21f" strokeWidth="9" strokeLinecap="round" />
        <ellipse cx="26" cy="15" rx="12" ry="10" fill="#35d21f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="23" cy="11" r="2.5" fill="#06245f" />
        <circle cx="31" cy="12" r="2.5" fill="#06245f" />
        <g transform="translate(47 48) rotate(12) scale(0.6)">
          <rect x="-20" y="-20" width="40" height="40" rx="9" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="-10" cy="-10" r="4" fill="#fff" />
          <circle cx="10" cy="-10" r="4" fill="#fff" />
          <circle cx="0" cy="0" r="4" fill="#fff" />
          <circle cx="-10" cy="10" r="4" fill="#fff" />
          <circle cx="10" cy="10" r="4" fill="#fff" />
        </g>
      </symbol>
      <symbol id="ic-tour-art" viewBox="0 0 180 96">
        <rect x="40" y="26" width="100" height="66" rx="30" fill="#14409c" stroke="#ffc61a" strokeWidth="6" />
        <path d="M64 36 60 8l17 12L90 2l13 18 17-12-4 28Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="60" cy="8" r="5" fill="#ff4b55" />
        <circle cx="90" cy="3" r="5" fill="#ff4b55" />
        <circle cx="120" cy="8" r="5" fill="#ff4b55" />
        <circle cx="90" cy="24" r="6" fill="#e0222a" />
        <rect x="4" y="44" width="172" height="34" rx="8" fill="#ffb300" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <text x="90" y="71" textAnchor="middle" fontFamily="Lilita One, sans-serif" fontSize="27" textLength="156" lengthAdjust="spacingAndGlyphs" fill="#fff" stroke="#5a1e00" strokeWidth="6" paintOrder="stroke">TOURNAMENT</text>
      </symbol>
      <symbol id="ic-shield-art" viewBox="0 0 80 84">
        <path d="M40 3 72 14v30c0 20-16 31-32 37C24 75 8 64 8 44V14Z" fill="#14509f" stroke="#ffc61a" strokeWidth="6" strokeLinejoin="round" />
        <rect x="2" y="24" width="76" height="28" rx="6" fill="#8a1fc4" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <text x="40" y="45" textAnchor="middle" fontFamily="Lilita One, sans-serif" fontSize="21" fill="#ffe25a">DAILY</text>
      </symbol>
      <symbol id="ic-spinpile-art" viewBox="0 0 76 78">
        <g transform="translate(8 0) scale(.94)">
          <circle cx="32" cy="32" r="28" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <g>
            <path d="M32 32V9a23 23 0 0 1 16.300 6.700Z" fill="#1557c9" transform="rotate(0 32 32)" />
            <path d="M32 32V9a23 23 0 0 1 16.300 6.700Z" fill="#1557c9" transform="rotate(90 32 32)" />
            <path d="M32 32V9a23 23 0 0 1 16.300 6.700Z" fill="#1557c9" transform="rotate(180 32 32)" />
            <path d="M32 32V9a23 23 0 0 1 16.300 6.700Z" fill="#1557c9" transform="rotate(270 32 32)" />
            <animateTransform attributeName="transform" type="rotate" from="0 32 32" to="360 32 32" dur="3s" repeatCount="indefinite" />
          </g>
          <circle cx="32" cy="32" r="13" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <text x="32" y="36" textAnchor="middle" fontSize="10" fontWeight="700" fill="#06245f">SPIN</text>
        </g>
        <ellipse cx="18" cy="70" rx="11" ry="6" fill="#ffc61a" stroke="#a85f00" strokeWidth="2" />
        <ellipse cx="38" cy="73" rx="11" ry="6" fill="#ffc61a" stroke="#a85f00" strokeWidth="2" />
        <ellipse cx="58" cy="70" rx="11" ry="6" fill="#ffc61a" stroke="#a85f00" strokeWidth="2" />
        <ellipse cx="28" cy="63" rx="11" ry="6" fill="#ffc61a" stroke="#a85f00" strokeWidth="2" />
        <ellipse cx="48" cy="63" rx="11" ry="6" fill="#ffc61a" stroke="#a85f00" strokeWidth="2" />
      </symbol>
      <symbol id="ic-bell" viewBox="0 0 64 64">
        <circle cx="32" cy="53" r="7" fill="#ffa000" stroke="#06245f" strokeWidth="3" />
        <path d="M8 49q7-7 7-22C15 14 22 8 32 8s17 6 17 19q0 15 7 22Z" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <circle cx="32" cy="7" r="4" fill="#ffd23f" stroke="#06245f" strokeWidth="3" />
        <path d="M22 27q0-9 8-11" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-settings" viewBox="0 0 64 64">
        <path d="M27 4h10l2 8 6 3 7-4 7 7-4 7 3 6 8 2v10l-8 2-3 6 4 7-7 7-7-4-6 3-2 8H27l-2-8-6-3-7 4-7-7 4-7-3-6-8-2V31l8-2 3-6-4-7 7-7 7 4 6-3Z" transform="translate(3.2 1.8) scale(.9)" fill="#dfe8f5" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="32" cy="32" r="10" fill="#1557c9" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-mail" viewBox="0 0 64 64">
        <rect x="5" y="13" width="54" height="39" rx="6" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M7 17 32 37 57 17" fill="#fff0a8" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-gem" viewBox="0 0 64 64">
        <path d="M5 23 18 8h28l13 15-27 35Z" fill="#35d0ff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M5 23h54M18 8l5 15 9 35 9-35 5-15M23 23l9-15 9 15" fill="none" stroke="#e8fbff" strokeWidth="2.5" />
      </symbol>
      <symbol id="ic-coin" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="27" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="32" cy="32" r="18" fill="#ffe27a" stroke="#c98a00" strokeWidth="3" />
        <path d="M32 20l3.6 7.6 8.4 1-6 5.800 1.600 8.300L32 38.600l-7.600 4.100 1.600-8.300-6-5.800 8.400-1Z" fill="#c98a00" />
      </symbol>
      <symbol id="ic-shop" viewBox="0 0 64 64">
        <path d="M4 10h9l8 32h29l8-24H16" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="25" cy="53" r="6" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="47" cy="53" r="6" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-dice" viewBox="0 0 64 64">
        <rect x="8" y="8" width="48" height="48" rx="11" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="20" cy="20" r="5" fill="#e0222a" />
        <circle cx="44" cy="20" r="5" fill="#e0222a" />
        <circle cx="32" cy="32" r="5" fill="#e0222a" />
        <circle cx="20" cy="44" r="5" fill="#e0222a" />
        <circle cx="44" cy="44" r="5" fill="#e0222a" />
      </symbol>
      <symbol id="ic-crown" viewBox="0 0 64 64">
        <path d="M8 48 4 16l16 13L32 8l12 21 16-13-4 32Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="8" y="48" width="48" height="9" rx="3" fill="#ffa000" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="4" cy="16" r="4.5" fill="#ff4b55" />
        <circle cx="32" cy="8" r="4.5" fill="#ff4b55" />
        <circle cx="60" cy="16" r="4.5" fill="#ff4b55" />
        <circle cx="32" cy="38" r="5" fill="#35b8ff" />
      </symbol>
      <symbol id="ic-live" viewBox="0 0 64 64">
        <path d="M20 6 32 17 44 6" fill="none" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="4" y="16" width="56" height="42" rx="9" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="11" y="23" width="42" height="28" rx="5" fill="#fff" />
        <path d="M27 29v16l15-8Z" fill="#e0222a" />
      </symbol>
      <symbol id="ic-gift" viewBox="0 0 64 64">
        <rect x="10" y="28" width="44" height="30" rx="4" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="6" y="18" width="52" height="13" rx="4" fill="#ff6b73" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M27 18h10v40H27Z" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M32 18C20 20 12 4 24 6c5 1 8 8 8 12 0-4 3-11 8-12 12-2 4 14-8 12Z" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-chest" viewBox="0 0 64 64">
        <path d="M8 30V22C8 6 56 6 56 22v8Z" fill="#b8651f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="8" y="30" width="48" height="27" rx="4" fill="#d9822b" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M8 30h48M18 11v46M46 11v46" fill="none" stroke="#ffd23f" strokeWidth="5" />
        <rect x="25" y="25" width="14" height="16" rx="3" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-target" viewBox="0 0 64 64">
        <circle cx="29" cy="35" r="25" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="29" cy="35" r="17" fill="#fff" />
        <circle cx="29" cy="35" r="10" fill="#e0222a" />
        <circle cx="29" cy="35" r="4" fill="#fff" />
        <path d="M29 35 54 10" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M46 8l4 10 10 4 2-10-6-2-2-6Z" fill="#35d21f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-mascot" viewBox="0 0 64 64">
        <circle cx="32" cy="36" r="23" fill="#ffd9a0" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M12 24C12-2 52-2 52 24Z" fill="#8a1fc4" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="6" y="21" width="52" height="8" rx="4" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="24" cy="39" r="4" fill="#06245f" />
        <circle cx="40" cy="39" r="4" fill="#06245f" />
        <path d="M21 47c5 9 17 9 22 0Z" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
      </symbol>
      <symbol id="ic-help" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="27" fill="#35d21f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M22 24c0-14 21-14 21-1 0 9-11 8-11 18" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" />
        <circle cx="32" cy="50" r="4.500" fill="#fff" />
      </symbol>
      <symbol id="ic-swords" viewBox="0 0 64 64">
        <g transform="rotate(45 32 32)">
          <path d="M28 10l4-7 4 7v33h-8Z" fill="#eef5ff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <rect x="20" y="41" width="24" height="7" rx="3" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <rect x="28" y="48" width="8" height="12" rx="3" fill="#8a4b14" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        </g>
        <g transform="rotate(-45 32 32)">
          <path d="M28 10l4-7 4 7v33h-8Z" fill="#eef5ff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <rect x="20" y="41" width="24" height="7" rx="3" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <rect x="28" y="48" width="8" height="12" rx="3" fill="#8a4b14" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        </g>
      </symbol>
      <symbol id="ic-heart" viewBox="0 0 64 64">
        <path d="M32 57C-6 34 4 8 20 8c7 0 11 5 12 9 1-4 5-9 12-9 16 0 26 26-12 49Z" fill="#ff3b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M13 24c0-6 4-10 9-10" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-phone" viewBox="0 0 64 64">
        <rect x="14" y="3" width="36" height="58" rx="9" fill="#eef5ff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="19" y="11" width="26" height="39" rx="3" fill="#1557c9" />
        <rect x="23" y="20" width="18" height="18" rx="4" fill="#fff" />
        <circle cx="28" cy="25" r="2.2" fill="#e0222a" />
        <circle cx="36" cy="33" r="2.2" fill="#e0222a" />
        <circle cx="32" cy="29" r="2.2" fill="#e0222a" />
        <circle cx="32" cy="55.5" r="2.5" fill="#06245f" />
      </symbol>
      <symbol id="ic-people" viewBox="0 0 64 64">
        <circle cx="43" cy="20" r="11" fill="#ffd9a0" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M28 54c0-27 32-27 32 0Z" fill="#35d21f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="22" cy="24" r="12" fill="#ffd9a0" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M3 59c0-30 39-30 39 0Z" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-bucket" viewBox="0 0 64 64">
        <path d="M12 26C12 0 52 0 52 26" fill="none" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M9 26h46l-7 34H16Z" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <g transform="translate(14 14) rotate(-12 9 9)">
          <rect width="18" height="18" rx="4" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="5" cy="5" r="2.5" fill="#06245f" />
          <circle cx="13" cy="13" r="2.5" fill="#06245f" />
        </g>
        <g transform="translate(32 17) rotate(14 8 8)">
          <rect width="16" height="16" rx="4" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="8" cy="8" r="2.5" fill="#06245f" />
        </g>
        <rect x="7" y="27" width="50" height="8" rx="4" fill="#ffd23f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-snake" viewBox="0 0 64 64">
        <path d="M14 55c36 9 42-13 18-18S16 14 44 17" fill="none" stroke="#06245f" strokeWidth="15" strokeLinecap="round" />
        <path d="M14 55c36 9 42-13 18-18S16 14 44 17" fill="none" stroke="#35d21f" strokeWidth="9" strokeLinecap="round" />
        <ellipse cx="47" cy="17" rx="12" ry="10" fill="#35d21f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="49" cy="13" r="3" fill="#06245f" />
        <path d="M59 19l5 3m-5-3 5-2" stroke="#ff3b55" strokeWidth="2.500" />
      </symbol>
      <symbol id="ic-wheel" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="28" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M32 32V9a23 23 0 0 1 19.900 11.500Z" fill="#e0222a" transform="rotate(0 32 32)" />
        <path d="M32 32V9a23 23 0 0 1 19.900 11.500Z" fill="#1557c9" transform="rotate(60 32 32)" />
        <path d="M32 32V9a23 23 0 0 1 19.900 11.500Z" fill="#35d21f" transform="rotate(120 32 32)" />
        <path d="M32 32V9a23 23 0 0 1 19.900 11.500Z" fill="#8a1fc4" transform="rotate(180 32 32)" />
        <path d="M32 32V9a23 23 0 0 1 19.900 11.500Z" fill="#ff8a1f" transform="rotate(240 32 32)" />
        <path d="M32 32V9a23 23 0 0 1 19.900 11.500Z" fill="#e0188a" transform="rotate(300 32 32)" />
        <circle cx="32" cy="32" r="7" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M26 1h12l-6 12Z" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-home" viewBox="0 0 64 64">
        <path d="M12 30h40v29H12Z" fill="#fff0c2" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M3 32 32 6l29 26Z" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <rect x="26" y="41" width="12" height="18" rx="2" fill="#1557c9" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-calendar" viewBox="0 0 64 64">
        <rect x="6" y="11" width="52" height="47" rx="7" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M6 18q0-7 7-7h38q7 0 7 7v9H6Z" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M19 5v13M45 5v13" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M32 31l3.500 7 8 1-6 5.500 1.500 8-7-4-7 4 1.500-8-6-5.500 8-1Z" fill="#ffc61a" stroke="#c98a00" strokeWidth="2" />
      </symbol>
      <symbol id="ic-mic" viewBox="0 0 64 64">
        <rect x="21" y="3" width="22" height="36" rx="11" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M22 15h20M22 24h20" stroke="#a85f00" strokeWidth="3" />
        <path d="M12 28c0 27 40 27 40 0M32 49v10M20 60h24" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-chat" viewBox="0 0 64 64">
        <path d="M4 8h38v29H20L9 47V37H4Z" fill="#fff" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M24 25h36v25h-5v10L44 50H24Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx="34" cy="38" r="3" fill="#06245f" />
        <circle cx="42" cy="38" r="3" fill="#06245f" />
        <circle cx="50" cy="38" r="3" fill="#06245f" />
      </symbol>
      <symbol id="ic-star" viewBox="0 0 64 64">
        <path d="M32 5l8.2 17.2 18.8 2.5-13.8 13.1 3.5 18.7L32 47.4 15.3 56.5l3.5-18.7L5 24.7l18.8-2.5Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M32 13l5.2 11 11.8 1.6-8.6 8.2 2.1 11.6L32 39.8l-10.5 5.6 2.1-11.6-8.6-8.2 11.8-1.6Z" fill="#ffe27a" />
      </symbol>
      <symbol id="ic-edit" viewBox="0 0 64 64">
        <path d="M42 9l13 13L22 55 8 56l1-14Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M36 15l13 13" stroke="#06245f" strokeWidth="3.5" strokeLinecap="round" />
        <path d="M9 42l13 13-14 1Z" fill="#fff0c2" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M8 56l5-1-4-4Z" fill="#06245f" />
      </symbol>
      <symbol id="ic-close" viewBox="0 0 24 24">
        <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-del" viewBox="0 0 24 24">
        <path d="M9 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-7-7 7-7Z" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinejoin="round" />
        <path d="M12 9l6 6M18 9l-6 6" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-menu" viewBox="0 0 24 24">
        <path d="M4 6h16M4 12h16M4 18h16" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-check" viewBox="0 0 24 24">
        <path d="M4.5 12.5l5 5 10-10.5" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      </symbol>
      <symbol id="ic-lock" viewBox="0 0 64 64">
        <path d="M20 28V19c0-15 24-15 24 0v9" fill="none" stroke="#dbeafe" strokeWidth="6" strokeLinecap="round" />
        <rect x="12" y="27" width="40" height="31" rx="8" fill="#ffc61a" stroke="#06245f" strokeWidth="3.5" strokeLinejoin="round" />
        <circle cx="32" cy="40" r="4.5" fill="#06245f" />
        <path d="M32 42v8" stroke="#06245f" strokeWidth="4" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-male" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="27" fill="#35a8ff" stroke="#06245f" strokeWidth="3.5" />
        <path d="M14 53c3-14 33-14 36 0" fill="#1557c9" stroke="#06245f" strokeWidth="3" strokeLinecap="round" />
        <circle cx="32" cy="25" r="11" fill="#ffd9a0" stroke="#06245f" strokeWidth="3" />
        <path d="M21 24c0-12 22-12 22 0-4-5-18-5-22 0Z" fill="#2b1a12" />
      </symbol>
      <symbol id="ic-female" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="27" fill="#ff7ab8" stroke="#06245f" strokeWidth="3.5" />
        <path d="M18 46c-3-16 0-34 14-34s17 18 14 34Z" fill="#4b2316" stroke="#06245f" strokeWidth="2.5" />
        <path d="M14 53c3-14 33-14 36 0" fill="#e0188a" stroke="#06245f" strokeWidth="3" strokeLinecap="round" />
        <circle cx="32" cy="26" r="10.5" fill="#ffd9a0" stroke="#06245f" strokeWidth="3" />
        <path d="M22 24c4-9 16-9 20 0-5-2-15-2-20 0Z" fill="#4b2316" />
      </symbol>
      <symbol id="ic-sound" viewBox="0 0 64 64">
        <path d="M10 24h12l16-12v40L22 40H10a3 3 0 0 1-3-3V27a3 3 0 0 1 3-3Z" fill="#dfe8f5" stroke="#06245f" strokeWidth="3.2" strokeLinejoin="round" />
        <path d="M45 23c5 5 5 13 0 18M52 16c8 9 8 23 0 32" fill="none" stroke="#ffc61a" strokeWidth="4.5" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-music" viewBox="0 0 64 64">
        <path d="M24 46V16l28-6v30" fill="none" stroke="#ffc61a" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M24 16l28-6" stroke="#fff0a8" strokeWidth="3" strokeLinecap="round" />
        <circle cx="17" cy="47" r="9" fill="#35d0ff" stroke="#06245f" strokeWidth="3" />
        <circle cx="45" cy="41" r="9" fill="#35d0ff" stroke="#06245f" strokeWidth="3" />
      </symbol>
      <symbol id="ic-party" viewBox="0 0 64 64">
        <path d="M10 54L24 18l22 22Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M17 36l11 11M22 26l14 14" stroke="#ff4b55" strokeWidth="3.5" strokeLinecap="round" />
        <path d="M36 18c4-8 12-10 18-7M42 28c7-3 13-1 16 4M28 11c0-5 3-8 6-9" fill="none" stroke="#35d0ff" strokeWidth="3.5" strokeLinecap="round" />
        <circle cx="52" cy="18" r="3.5" fill="#35d21f" />
        <circle cx="41" cy="10" r="3.5" fill="#ff4b55" />
        <circle cx="54" cy="36" r="3.5" fill="#ffc61a" />
      </symbol>
      <symbol id="ic-user" viewBox="0 0 64 64">
        <circle cx="32" cy="21" r="12" fill="#ffd9a0" stroke="#06245f" strokeWidth="3.2" />
        <path d="M10 57c0-24 44-24 44 0Z" fill="#35a8ff" stroke="#06245f" strokeWidth="3.2" strokeLinejoin="round" />
      </symbol>
      <symbol id="ic-thumb-up" viewBox="0 0 64 64">
        <rect x="7" y="29" width="13" height="27" rx="4" fill="#1557c9" stroke="#06245f" strokeWidth="3" />
        <path d="M20 31l9-20c3-4 9-2 8 5l-2 10h16c5 0 7 4 6 9l-3 15c-1 4-4 6-9 6H20Z" fill="#35d21f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
      </symbol>
      <symbol id="ic-thumb-down" viewBox="0 0 64 64">
        <rect x="7" y="8" width="13" height="27" rx="4" fill="#1557c9" stroke="#06245f" strokeWidth="3" />
        <path d="M20 33l9 20c3 4 9 2 8-5l-2-10h16c5 0 7-4 6-9l-3-15c-1-4-4-6-9-6H20Z" fill="#ff4b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
      </symbol>
      <symbol id="ic-trophy" viewBox="0 0 64 64">
        <path d="M17 12H8c0 13 5 20 13 21M47 12h9c0 13-5 20-13 21" fill="none" stroke="#ffc61a" strokeWidth="4.5" strokeLinecap="round" />
        <path d="M17 9h30v17c0 11-7 18-15 18s-15-7-15-18Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M28 44h8v10h-8Z" fill="#ffa000" stroke="#06245f" strokeWidth="3" />
        <rect x="19" y="53" width="26" height="7" rx="3" fill="#ffc61a" stroke="#06245f" strokeWidth="3" />
      </symbol>
      <symbol id="ic-capture" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="24" fill="#1557c9" stroke="#06245f" strokeWidth="3" />
        <circle cx="32" cy="32" r="14" fill="none" stroke="#35d0ff" strokeWidth="3.5" />
        <circle cx="32" cy="32" r="6" fill="#ffc61a" stroke="#06245f" strokeWidth="2.5" />
        <path d="M32 4v12M32 48v12M4 32h12M48 32h12" stroke="#ffe27a" strokeWidth="3.5" strokeLinecap="round" />
      </symbol>
      <symbol id="ic-burst" viewBox="0 0 64 64">
        <path d="M32 4l6 15 16-8-7 15 14 7-15 7 7 15-16-7-5 14-6-14-16 7 7-15-14-7 14-7-7-15 16 8Z" fill="#ff8a1f" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <circle cx="32" cy="32" r="9" fill="#ffe25a" stroke="#e0222a" strokeWidth="3" />
      </symbol>
      <symbol id="ic-medal" viewBox="0 0 64 64">
        <path d="M18 6h11l5 18H23Z" fill="#e0222a" stroke="#06245f" strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M46 6H35l-5 18h11Z" fill="#35a8ff" stroke="#06245f" strokeWidth="2.5" strokeLinejoin="round" />
        <circle cx="32" cy="40" r="18" fill="#ffc61a" stroke="#06245f" strokeWidth="3" />
        <path d="M32 29l3.2 6.8 7.5 1-5.4 5.2 1.4 7.4L32 45.8l-6.7 3.6 1.4-7.4-5.4-5.2 7.5-1Z" fill="#fff0a8" stroke="#c98a00" strokeWidth="1.5" />
      </symbol>
      <symbol id="ic-warn" viewBox="0 0 64 64">
        <path d="M32 7L5 55h54Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3.5" strokeLinejoin="round" />
        <path d="M32 23v17" stroke="#06245f" strokeWidth="5.5" strokeLinecap="round" />
        <circle cx="32" cy="48" r="3.5" fill="#06245f" />
      </symbol>
      <symbol id="ic-runner" viewBox="0 0 64 64">
        <circle cx="38" cy="13" r="6.5" fill="#ffe25a" stroke="#06245f" strokeWidth="2.8" />
        <path d="M22 28l11-7 10 8 9-3M33 21l-5 17 12 8-3 12M28 38l-13 9" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      </symbol>
      <symbol id="ic-dot-online" viewBox="0 0 16 16">
        <circle cx="8" cy="8" r="6" fill="#35d21f" stroke="#06245f" strokeWidth="2" />
        <circle cx="6.2" cy="6.2" r="1.8" fill="#b8ffad" />
      </symbol>
      <symbol id="ic-history" viewBox="0 0 64 64">
        <path d="M13 21A22 22 0 1 1 11 38" fill="none" stroke="#06245f" strokeWidth="10" strokeLinecap="round" />
        <path d="M13 21A22 22 0 1 1 11 38" fill="none" stroke="#ffc61a" strokeWidth="5.5" strokeLinecap="round" />
        <path d="M6 15l6.5 11.5L23.5 21Z" fill="#ffc61a" stroke="#06245f" strokeWidth="2.8" strokeLinejoin="round" />
        <circle cx="33" cy="32" r="16" fill="#1557c9" stroke="#06245f" strokeWidth="3" />
        <circle cx="33" cy="32" r="12" fill="#eef5ff" stroke="#8ab8ff" strokeWidth="1.5" />
        <path d="M33 24v9l6.5 4" fill="none" stroke="#06245f" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="33" cy="32" r="2.6" fill="#e0222a" />
      </symbol>
      <symbol id="gf-angry" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="26" fill="#ff5447" stroke="#06245f" strokeWidth="3" />
        <path d="M18 22l10 5M46 22l-10 5" stroke="#06245f" strokeWidth="4" strokeLinecap="round" />
        <circle cx="23" cy="31" r="3.5" fill="#06245f" />
        <circle cx="41" cy="31" r="3.5" fill="#06245f" />
        <path d="M22 46c4-6 16-6 20 0" fill="none" stroke="#06245f" strokeWidth="4" strokeLinecap="round" />
      </symbol>
      <symbol id="gf-slipper" viewBox="0 0 64 64">
        <g transform="rotate(-24 32 32)">
          <rect x="16" y="8" width="32" height="48" rx="15" fill="#35a8ff" stroke="#06245f" strokeWidth="3" />
          <path d="M16 32c6-9 26-9 32 0" fill="none" stroke="#ffc61a" strokeWidth="6" strokeLinecap="round" />
          <ellipse cx="32" cy="43" rx="9" ry="7" fill="#1557c9" />
        </g>
      </symbol>
      <symbol id="gf-dice" viewBox="0 0 64 64">
        <g transform="rotate(-10 32 32)">
          <rect x="10" y="10" width="44" height="44" rx="10" fill="#fff" stroke="#06245f" strokeWidth="3" />
          <circle cx="21" cy="21" r="4.2" fill="#e0222a" />
          <circle cx="43" cy="21" r="4.2" fill="#e0222a" />
          <circle cx="21" cy="32" r="4.2" fill="#e0222a" />
          <circle cx="43" cy="32" r="4.2" fill="#e0222a" />
          <circle cx="21" cy="43" r="4.2" fill="#e0222a" />
          <circle cx="43" cy="43" r="4.2" fill="#e0222a" />
        </g>
      </symbol>
      <symbol id="gf-kiss" viewBox="0 0 64 64">
        <path d="M10 32c7-11 16-12 22-5 6-7 15-6 22 5-8 14-16 17-22 17S18 46 10 32Z" fill="#ff3b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M14 32c8 3 28 3 36 0" fill="none" stroke="#06245f" strokeWidth="2.5" strokeLinecap="round" />
      </symbol>
      <symbol id="gf-flex" viewBox="0 0 64 64">
        <path d="M14 48c-4-14 4-24 14-20l5-12c4-5 13-3 12 4l-3 11c11-2 14 14 4 21-10 6-27 4-32-4Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M27 37c4-5 11-5 15 0" fill="none" stroke="#06245f" strokeWidth="3" strokeLinecap="round" />
      </symbol>
      <symbol id="gf-rose" viewBox="0 0 64 64">
        <path d="M32 34v24" stroke="#1fa83a" strokeWidth="4.5" strokeLinecap="round" />
        <path d="M32 46c-10-4-13-11-9-15 6 1 9 6 9 15ZM32 42c10-4 13-11 9-15-6 1-9 6-9 15Z" fill="#35d21f" stroke="#06245f" strokeWidth="2.2" />
        <path d="M18 16c0 16 7 22 14 22s14-6 14-22c-4 3-9 2-14-6-5 8-10 9-14 6Z" fill="#ff3b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
      </symbol>
      <symbol id="gf-thumb" viewBox="0 0 64 64">
        <rect x="8" y="29" width="12" height="26" rx="4" fill="#1557c9" stroke="#06245f" strokeWidth="3" />
        <path d="M20 31l9-20c3-4 9-2 8 5l-2 10h16c5 0 7 4 6 9l-3 15c-1 4-4 6-9 6H20Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
      </symbol>
      <symbol id="gf-heart" viewBox="0 0 64 64">
        <path d="M32 56C-4 34 6 10 20 10c7 0 11 5 12 9 1-4 5-9 12-9 14 0 24 24-12 46Z" fill="#ff3b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M15 24c0-5 3-8 7-8" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
      </symbol>
      <symbol id="gf-laugh" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="26" fill="#ffc61a" stroke="#06245f" strokeWidth="3" />
        <path d="M18 25l6-4 4 4M36 25l4-4 6 4" fill="none" stroke="#06245f" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M19 36h26c0 12-26 12-26 0Z" fill="#e0222a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <circle cx="11" cy="34" r="4" fill="#35d0ff" stroke="#06245f" strokeWidth="2" />
        <circle cx="53" cy="34" r="4" fill="#35d0ff" stroke="#06245f" strokeWidth="2" />
      </symbol>
      <symbol id="gf-cool" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="26" fill="#ffc61a" stroke="#06245f" strokeWidth="3" />
        <rect x="12" y="21" width="18" height="11" rx="4" fill="#06245f" />
        <rect x="34" y="21" width="18" height="11" rx="4" fill="#06245f" />
        <path d="M29 25h6M16 25h5M38 25h5" stroke="#35d0ff" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M21 43c6 6 16 6 22 0" fill="none" stroke="#06245f" strokeWidth="3.8" strokeLinecap="round" />
      </symbol>
      <symbol id="gf-cry" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="26" fill="#ffc61a" stroke="#06245f" strokeWidth="3" />
        <path d="M21 29v19M43 29v19" stroke="#35d0ff" strokeWidth="5.5" strokeLinecap="round" />
        <circle cx="21" cy="25" r="3.5" fill="#06245f" />
        <circle cx="43" cy="25" r="3.5" fill="#06245f" />
        <path d="M24 47c4-5 12-5 16 0" fill="none" stroke="#06245f" strokeWidth="3.5" strokeLinecap="round" />
      </symbol>
      <symbol id="gf-fire" viewBox="0 0 64 64">
        <path d="M33 6c7 11 19 18 19 32 0 11-9 20-20 20S12 49 12 37c0-9 5-16 11-21 0 7 4 10 8 10-3-7 0-15 2-20Z" fill="#ff7315" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M32 30c5 5 10 10 10 17 0 6-4 10-10 10s-10-4-10-10c0-6 5-12 10-17Z" fill="#ffe25a" />
      </symbol>
      <symbol id="gf-clap" viewBox="0 0 64 64">
        <path d="M16 42l12-22c2-3 7-1 5 3l-5 10 11-18c2-3 7-1 5 3L33 36l11-13c3-3 7 0 4 4L33 48c-5 7-15 4-17-6Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M18 14l-5-6M28 10l-1-7M48 16l6-5" stroke="#35d0ff" strokeWidth="3.5" strokeLinecap="round" />
      </symbol>
      <symbol id="gf-party" viewBox="0 0 64 64">
        <use href="#ic-party" />
      </symbol>
      <symbol id="gf-broken" viewBox="0 0 64 64">
        <path d="M31 55C-3 34 6 10 20 10c6 0 10 4 11 8l-4 10 8 8-4 11Z" fill="#ff3b55" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M34 55l4-10-8-9 5-10-3-8c2-4 6-8 12-8 14 0 23 24-10 45Z" fill="#d81f26" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
      </symbol>
      <symbol id="gf-handshake" viewBox="0 0 64 64">
        <path d="M6 26l14-8 13 10-8 10L6 34ZM58 26l-14-8-13 10 8 10 19-4Z" fill="#ffc61a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
        <path d="M23 36l9 9 9-9-9-8Z" fill="#ffe27a" stroke="#06245f" strokeWidth="3" strokeLinejoin="round" />
      </symbol>
      <defs>
        <linearGradient id="df-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="68%" stopColor="#f1f5ff" />
          <stop offset="100%" stopColor="#d7e3ff" />
        </linearGradient>
        <linearGradient id="df-edge" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#b8cbef" />
          <stop offset="100%" stopColor="#7c98cf" />
        </linearGradient>
        <linearGradient id="df-shine" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="df-red" cx="35%" cy="32%" r="70%">
          <stop offset="0%" stopColor="#ff6b6b" />
          <stop offset="55%" stopColor="#e0222a" />
          <stop offset="100%" stopColor="#990d16" />
        </radialGradient>
        <radialGradient id="df-ink" cx="35%" cy="32%" r="70%">
          <stop offset="0%" stopColor="#2e5fc2" />
          <stop offset="55%" stopColor="#0f2c73" />
          <stop offset="100%" stopColor="#05143a" />
        </radialGradient>
      </defs>
      <symbol id="dice-face-1" viewBox="0 0 64 64">
        <rect x="6" y="8" width="52" height="52" rx="13" fill="url(#df-edge)" stroke="#06245f" strokeWidth="3" />
        <rect x="6" y="4" width="52" height="51" rx="13" fill="url(#df-bg)" stroke="#06245f" strokeWidth="3" />
        <rect x="11" y="7" width="42" height="18" rx="9" fill="url(#df-shine)" />
        <circle cx="32" cy="30" r="8.2" fill="url(#df-red)" stroke="#68050c" strokeWidth="1.5" />
        <circle cx="29.4" cy="27.4" r="2.3" fill="#ffd2d2" opacity="0.85" />
      </symbol>
      <symbol id="dice-face-2" viewBox="0 0 64 64">
        <rect x="6" y="8" width="52" height="52" rx="13" fill="url(#df-edge)" stroke="#06245f" strokeWidth="3" />
        <rect x="6" y="4" width="52" height="51" rx="13" fill="url(#df-bg)" stroke="#06245f" strokeWidth="3" />
        <rect x="11" y="7" width="42" height="18" rx="9" fill="url(#df-shine)" />
        <circle cx="20" cy="18" r="5.6" fill="url(#df-ink)" />
        <circle cx="18.2" cy="16.2" r="1.5" fill="#9bc0ff" opacity="0.8" />
        <circle cx="44" cy="42" r="5.6" fill="url(#df-ink)" />
        <circle cx="42.2" cy="40.2" r="1.5" fill="#9bc0ff" opacity="0.8" />
      </symbol>
      <symbol id="dice-face-3" viewBox="0 0 64 64">
        <rect x="6" y="8" width="52" height="52" rx="13" fill="url(#df-edge)" stroke="#06245f" strokeWidth="3" />
        <rect x="6" y="4" width="52" height="51" rx="13" fill="url(#df-bg)" stroke="#06245f" strokeWidth="3" />
        <rect x="11" y="7" width="42" height="18" rx="9" fill="url(#df-shine)" />
        <circle cx="19" cy="17" r="5.2" fill="url(#df-ink)" />
        <circle cx="17.4" cy="15.4" r="1.4" fill="#9bc0ff" opacity="0.8" />
        <circle cx="32" cy="30" r="5.2" fill="url(#df-ink)" />
        <circle cx="30.4" cy="28.4" r="1.4" fill="#9bc0ff" opacity="0.8" />
        <circle cx="45" cy="43" r="5.2" fill="url(#df-ink)" />
        <circle cx="43.4" cy="41.4" r="1.4" fill="#9bc0ff" opacity="0.8" />
      </symbol>
      <symbol id="dice-face-4" viewBox="0 0 64 64">
        <rect x="6" y="8" width="52" height="52" rx="13" fill="url(#df-edge)" stroke="#06245f" strokeWidth="3" />
        <rect x="6" y="4" width="52" height="51" rx="13" fill="url(#df-bg)" stroke="#06245f" strokeWidth="3" />
        <rect x="11" y="7" width="42" height="18" rx="9" fill="url(#df-shine)" />
        <circle cx="20" cy="18" r="5.4" fill="url(#df-red)" />
        <circle cx="18.3" cy="16.3" r="1.4" fill="#ffd2d2" opacity="0.8" />
        <circle cx="44" cy="18" r="5.4" fill="url(#df-red)" />
        <circle cx="42.3" cy="16.3" r="1.4" fill="#ffd2d2" opacity="0.8" />
        <circle cx="20" cy="42" r="5.4" fill="url(#df-red)" />
        <circle cx="18.3" cy="40.3" r="1.4" fill="#ffd2d2" opacity="0.8" />
        <circle cx="44" cy="42" r="5.4" fill="url(#df-red)" />
        <circle cx="42.3" cy="40.3" r="1.4" fill="#ffd2d2" opacity="0.8" />
      </symbol>
      <symbol id="dice-face-5" viewBox="0 0 64 64">
        <rect x="6" y="8" width="52" height="52" rx="13" fill="url(#df-edge)" stroke="#06245f" strokeWidth="3" />
        <rect x="6" y="4" width="52" height="51" rx="13" fill="url(#df-bg)" stroke="#06245f" strokeWidth="3" />
        <rect x="11" y="7" width="42" height="18" rx="9" fill="url(#df-shine)" />
        <circle cx="19" cy="17" r="5" fill="url(#df-ink)" />
        <circle cx="45" cy="17" r="5" fill="url(#df-ink)" />
        <circle cx="32" cy="30" r="5.1" fill="url(#df-ink)" />
        <circle cx="19" cy="43" r="5" fill="url(#df-ink)" />
        <circle cx="45" cy="43" r="5" fill="url(#df-ink)" />
        <circle cx="30.5" cy="28.5" r="1.3" fill="#9bc0ff" opacity="0.8" />
      </symbol>
      <symbol id="dice-face-6" viewBox="0 0 64 64">
        <rect x="6" y="8" width="52" height="52" rx="13" fill="url(#df-edge)" stroke="#06245f" strokeWidth="3" />
        <rect x="6" y="4" width="52" height="51" rx="13" fill="url(#df-bg)" stroke="#06245f" strokeWidth="3" />
        <rect x="11" y="7" width="42" height="18" rx="9" fill="url(#df-shine)" />
        <circle cx="21" cy="16" r="4.9" fill="url(#df-red)" />
        <circle cx="43" cy="16" r="4.9" fill="url(#df-red)" />
        <circle cx="21" cy="30" r="4.9" fill="url(#df-red)" />
        <circle cx="43" cy="30" r="4.9" fill="url(#df-red)" />
        <circle cx="21" cy="44" r="4.9" fill="url(#df-red)" />
        <circle cx="43" cy="44" r="4.9" fill="url(#df-red)" />
        <circle cx="19.5" cy="14.5" r="1.2" fill="#ffd2d2" opacity="0.8" />
        <circle cx="41.5" cy="14.5" r="1.2" fill="#ffd2d2" opacity="0.8" />
      </symbol>
    </svg>
  </>
);


interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let msg = 'Something went wrong. Please reload the app.';
    if (error?.message) msg = error.message;
    return { hasError: true, message: msg };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('App ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div id="app">
          <section className="screen login">
            <div className="welcome-card">
              <h2 className="welcome-label">CONNECTION ISSUE</h2>
              <p style={{ color: '#dbeafe', fontSize: '15px', lineHeight: 1.4 }}>{this.state.message}</p>
              <button
                type="button"
                className="gold-btn"
                onClick={() => window.location.reload()}
              >
                Reload App
              </button>
            </div>
          </section>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  useEffect(() => {
    initLudoGame();
  }, []);

  return (
    <ErrorBoundary>
    <div id="app">
      <LudoSymbols />

      {/* Auto Player-ID session starts directly on Home */}

      {/* ================= HOME ================= */}
      <section id="screen-home" className="screen home hidden">
        <header className="topbar">
          <div id="btn-profile" className="avatar-btn static" aria-label="Player profile preview">
            <span className="avatar" data-avatar=""></span>
          </div>
          <button className="icon" id="btn-settings" type="button" aria-label="Settings"><svg className="ic"><use href="#ic-settings" /></svg></button>
          <div className="pill no-plus"><svg className="ic"><use href="#ic-gem" /></svg> <b data-field="gems">0</b></div>
          <div className="pill wide no-plus"><svg className="ic"><use href="#ic-coin" /></svg> <b data-field="coins">0</b></div>
          <button className="icon" id="btn-updates" type="button" aria-label="Updates"><svg className="ic"><use href="#ic-bell" /></svg></button>
        </header>

        <div className="home-body winter-theme">
          <WinterSnowOverlay />
          <div className="logo home-logo">
            <svg className="art hero" role="img" aria-label="Ludo"><use href="#ic-hero-art" /></svg>
          </div>

          <div className="modes three">
            <button type="button" id="btn-friends" className="mode"><i><svg className="art scene"><use href="#ic-friends-art" /></svg></i><b>FRIENDS</b></button>
            <button type="button" id="btn-developer" className="mode"><i><svg className="art scene"><use href="#ic-vs-art" /></svg></i><b>DEVELOPER</b></button>
            <button type="button" id="btn-pass" className="mode"><i><svg className="art scene"><use href="#ic-pass-art" /></svg></i><b>PASS N PLAY</b></button>
          </div>

          <div className="modes three">
            <button type="button" id="btn-invite" className="mode invite-card"><i><svg className="art scene"><use href="#ic-gift" /></svg></i><b>FRIENDS INVITE</b></button>
            <button type="button" id="btn-share" className="mode share-card"><i><svg className="art scene" viewBox="0 0 64 64"><use href="#i-coins" /></svg></i><b>SHARE COINS</b></button>
            <button type="button" id="btn-game-history" className="mode history-card"><i><svg className="art scene" viewBox="0 0 64 64"><use href="#ic-history" /></svg></i><b>GAME HISTORY</b></button>
          </div>

          <div className="home-bottom-actions">
            <PWAInstallButton />
            <button id="btn-spin" className="spin" type="button"><span id="spin-ready-arrow" className="spin-ready-arrow hidden" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M3 11h13V4l13 12-13 12v-7H3z" /></svg></span><svg className="art pile"><use href="#ic-spinpile-art" /></svg><small id="spin-label">SPIN</small></button>
          </div>
        </div>

        <div id="event-body" className="event-body tasks-screen hidden">
          {/* 1. Hub: Two separate big cards (like before) */}
          <div id="tasks-hub" className="tasks-hub">
            <div className="event-title"><div className="ribbon">TASKS</div></div>

            <div id="card-open-goals" className="card goals-card tasks-hub-card" role="button" tabIndex={0}>
              <div className="bonus-title goals-banner">
                <span>GOALS</span>
                <small id="goals-summary">Daily · Weekly · Monthly</small>
              </div>
              <div className="card-side">
                <i><svg className="ic" aria-hidden="true"><use href="#ic-target" /></svg></i>
                <button id="btn-event-goals" type="button" className="open-btn">OPEN<em id="goals-open-badge" className="open-btn-badge hidden" aria-label="Goals ready to claim">0</em></button>
              </div>
            </div>

            <div id="card-open-bonus" className="card bonus-card tasks-hub-card" role="button" tabIndex={0}>
              <div className="bonus-title">
                <span>DAILY</span>
                <b>BONUS</b>
                <small id="bonus-summary" className="bonus-hub-sub">7-Day Rewards</small>
              </div>
              <div className="card-side">
                <i><svg className="ic" aria-hidden="true"><use href="#ic-calendar" /></svg></i>
                <button id="btn-event-bonus" type="button" className="open-btn">OPEN<em id="bonus-open-badge" className="open-btn-badge hidden" aria-label="Daily bonus ready to claim">0</em></button>
              </div>
            </div>
          </div>

          {/* 2. Redesigned TASKS view (Daily / Weekly / Monthly ledger) */}
          <section id="tasks-goals-view" className="tasks-subview tasks-redesign hidden" aria-label="Tasks">
            <div className="tasks-subhead">
              <button id="btn-goals-back" type="button" className="back-pill-btn" aria-label="Back">
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                <span>Back</span>
              </button>
              <h2>TASKS</h2>
              <div id="goals-meta" className="tasks-meta">0 / 10 Claimed</div>
            </div>
            <div className="tasks-overview-strip">
              <div className="tasks-top-bar" aria-hidden="true"><i id="goals-top-fill"></i></div>
              <div id="goals-tabs" className="tasks-seg" role="tablist" aria-label="Task period">
                <button type="button" role="tab" data-gperiod="day" className="on" aria-selected="true">Daily</button>
                <button type="button" role="tab" data-gperiod="week" aria-selected="false">Weekly</button>
                <button type="button" role="tab" data-gperiod="month" aria-selected="false">Monthly</button>
              </div>
            </div>
            <div id="goals-list" className="tasks-ledger" role="list"></div>
          </section>

          {/* 3. Full-screen DAILY BONUS only (enlarged, zero scroll, no Tasks) */}
          <section id="tasks-bonus-view" className="tasks-subview hidden" aria-label="Daily bonus">
            <div className="tasks-subhead">
              <button id="btn-bonus-back" type="button" className="back-pill-btn" aria-label="Back">
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                <span>Back</span>
              </button>
              <h2>DAILY BONUS</h2>
              <span className="tasks-head-spacer" aria-hidden="true"></span>
            </div>
            <div id="bonus-days" className="bonus-big-grid"></div>
            <div className="bonus-big-footer">
              <p className="bonus-big-note">Come back every day for bigger rewards!</p>
              <button id="btn-claim" className="tasks-claim-btn wide big" type="button">CLAIM</button>
              <div id="bonus-next" className="bonus-big-next hidden">
                <span>Next reward in</span>
                <b id="bonus-time">--</b>
              </div>
            </div>
          </section>
        </div>

        <div id="friends-body" className="friends-body hidden">
          <div className="event-title"><div className="ribbon">FRIENDS</div></div>
          <div className="soc-me">Your ID<b data-field="pid"></b></div>
          <button type="button" id="fl-add" className="fl-add" aria-haspopup="dialog"><svg className="ic" aria-hidden="true"><use href="#ic-people" /></svg>Add Friend</button>
          <ul id="soc-list" className="soc-list"></ul>
        </div>

        <div id="profile-body" className="profile-body hidden">
          <div className="event-title"><div id="stats-title" className="ribbon">PROFILE</div></div>
          <div className="profile-shell">
            <div id="stats-view" className="prof-view">
              {/* 1. Player Identity */}
              <section className="prof-section prof-hero" aria-label="Player identity">
                <button id="btn-edit" className="prof-edit-btn" type="button" aria-label="Edit profile">
                  <svg className="ic" aria-hidden="true"><use href="#ic-edit" /></svg>
                  <span>Edit</span>
                </button>

                <div className="prof-ava-btn static">
                  <span className="avatar big" data-avatar=""></span>
                </div>

                <div className="prof-identity-copy">
                  <div id="prof-name-display" className="prof-name-row">
                    <h3><span data-field="name"></span></h3>
                  </div>
                  <div id="prof-name-editor" className="prof-name-editor hidden">
                    <input id="prof-name-input" maxLength={30} placeholder="Enter your name" aria-label="Player name" />
                    <button id="prof-name-save" type="button">Save</button>
                    <button id="prof-name-cancel" type="button" aria-label="Cancel"><svg className="ic ic-close" aria-hidden="true"><use href="#ic-close" /></svg></button>
                  </div>
                  <div className="prof-id-row">
                    <span className="prof-id-label">Player ID:</span>
                    <b id="prof-player-id" data-field="pid">----</b>
                    <button id="prof-copy-id" className="prof-copy-id-btn" type="button" aria-label="Copy Player ID">
                      <span className="prof-copy-tag">COPY</span>
                    </button>
                  </div>
                </div>
              </section>

              {/* 2. Performance & Stats */}
              <section className="prof-section prof-stats-card" aria-label="Match statistics">
                <div className="prof-sec-head">
                  <h4>Match Stats</h4>
                </div>

                <div className="prof-stats-layout">
                  <div className="prof-winrate-box static">
                    <span className="an-ring" id="an-mini"><b id="an-pct">0%</b></span>
                    <span className="prof-wr-label">Win Rate</span>
                    <small id="prof-an-sub">0 games</small>
                  </div>

                  <div id="prof-stats-grid" className="prof-metrics-grid">
                    <div className="prof-metric static">
                      <b id="ps-won">0</b>
                      <span>Wins</span>
                    </div>
                    <div className="prof-metric static">
                      <b id="ps-streak">0</b>
                      <span>Streak</span>
                    </div>
                    <div className="prof-metric static">
                      <b id="ps-captured">0</b>
                      <span>Kills</span>
                    </div>
                    <div className="prof-metric static">
                      <b id="ps-rating">0</b>
                      <span>Rating</span>
                    </div>
                  </div>
                </div>
              </section>

              {/* 3. Overall Gameplay Analytics */}
              <section className="prof-section prof-analytics-card" aria-label="Overall gameplay analytics">
                <div className="prof-sec-head prof-an-head">
                  <div className="prof-an-head-copy">
                    <h4>Overall Analytics</h4>
                    <small id="prof-an-updated" className="prof-an-updated">All modes</small>
                  </div>
                  <button id="btn-dl-analytics" className="hist-dl-btn prof-an-dl-btn" type="button" aria-label="Download analytics as image">
                    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    <span>Download as Image</span>
                  </button>
                </div>

                <div id="prof-an-filters" className="prof-an-filters" role="tablist" aria-label="Filter analytics by mode">
                  <button type="button" data-afilter="all" className="on">All</button>
                  <button type="button" data-afilter="friends">Friends</button>
                  <button type="button" data-afilter="developer">Developer</button>
                  <button type="button" data-afilter="pass">Pass</button>
                </div>

                <div id="prof-an-body" className="prof-an-body"></div>
                <p id="prof-an-note" className="prof-an-note"></p>
              </section>
            </div>

            <div id="edit-view" className="edit prof-section hidden">
              <p className="edit-note">Choose your player name and optional photo.</p>
              <div className="edit-id">
                <span id="edit-avatar" className="avatar"></span>
                <input id="edit-name" maxLength={30} placeholder="Your name" aria-label="Your name" />
              </div>
              <div className="picker">
                <h3>Profile Photo</h3>
                <div id="pics" className="pics manual-only"></div>
                <input id="edit-file" type="file" accept="image/*" className="hidden" />
              </div>
              <div className="prof-edit-btns">
                <button id="btn-edit-cancel" className="prof-btn outline" type="button">Cancel</button>
                <button id="btn-continue" className="prof-btn gold" type="button">Save Changes</button>
              </div>
            </div>
          </div>
        </div>

        <nav className="bottombar">
          <button id="nav-home" type="button" className="active"><i><svg className="ic"><use href="#ic-home" /></svg></i>HOME</button>
          <button id="nav-event" type="button"><i><svg className="ic"><use href="#ic-calendar" /></svg></i><em id="nav-tasks-badge" className="nav-blink-badge hidden" aria-label="Tasks ready to claim">0</em>TASKS</button>
          <button type="button" id="nav-social"><i><svg className="ic"><use href="#ic-chat" /></svg></i>FRIENDS</button>
          <button type="button" id="nav-profile"><i><svg className="ic"><use href="#ic-people" /></svg></i>PROFILE</button>
        </nav>
      </section>

      {/* ================= ADD FRIEND ================= */}
      <div id="popup-friend" className="overlay hidden">
        <div className="popup soc-add">
          <button type="button" className="close pop-x-btn" data-close="" aria-label="Close">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
          </button>
          <div className="ribbon">ADD FRIEND</div>
          <input id="soc-id" readOnly inputMode="none" maxLength={4} placeholder="4-digit ID" aria-label="Friend ID" />
          <div id="soc-pad" className="soc-pad">
            <button type="button" data-key="1">1</button>
            <button type="button" data-key="2">2</button>
            <button type="button" data-key="3">3</button>
            <button type="button" data-key="4">4</button>
            <button type="button" data-key="5">5</button>
            <button type="button" data-key="6">6</button>
            <button type="button" data-key="7">7</button>
            <button type="button" data-key="8">8</button>
            <button type="button" data-key="9">9</button>
            <button type="button" data-key="del" aria-label="Delete"><svg className="ic ic-del" aria-hidden="true"><use href="#ic-del" /></svg></button>
            <button type="button" data-key="0">0</button>
          </div>
          <div className="pop-actions single">
            <button type="button" id="soc-add" className="gold-btn">Add</button>
          </div>
        </div>
      </div>

      {/* ================= REWARD POPUP ================= */}
      <div id="popup-reward" className="overlay hidden" role="dialog" aria-modal="true" aria-labelledby="rw-title">
        <div className="popup rw-popup">
          <div id="rw-ribbon" className="ribbon">REWARD!</div>
          <div className="rw-stage">
            <div className="rw-rays" aria-hidden="true"></div>
            <div className="rw-confetti" aria-hidden="true">
              <i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>
            </div>
            <div className="rw-icon-wrap">
              <svg className="rw-icon" viewBox="0 0 64 64" aria-hidden="true"><use id="rw-icon-use" href="#i-coins" /></svg>
            </div>
          </div>
          <h3 id="rw-title" className="rw-title">Task Completed!</h3>
          <p id="rw-sub" className="rw-sub"></p>
          <div id="rw-amount-box" className="rw-amount-box">
            <svg className="ic rw-mini-ic" aria-hidden="true"><use id="rw-mini-use" href="#ic-coin" /></svg>
            <b id="rw-amount">+0</b>
            <span id="rw-type">COINS</span>
          </div>
          <div id="rw-amount-box-2" className="rw-amount-box rw-amount-box-2 hidden">
            <svg className="ic rw-mini-ic" aria-hidden="true"><use id="rw-mini-use-2" href="#ic-gem" /></svg>
            <b id="rw-amount-2">+0</b>
            <span id="rw-type-2">DIAMONDS</span>
          </div>
          <button id="rw-ok" className="gold-btn rw-ok" type="button">OK</button>
        </div>
      </div>

      {/* ================= ANALYTICS ================= */}
      <div id="popup-analytics" className="overlay hidden">
        <div className="popup an-popup">
          <button type="button" className="close pop-x-btn" data-close="" aria-label="Close">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
          </button>
          <div className="ribbon">ANALYTICS</div>
          <div className="an-top">
            <span className="an-ring big" id="an-big"><b id="an-big-pct">0%</b><small>WIN RATE</small></span>
            <div className="an-played"><b id="an-played">0</b><small>GAMES PLAYED</small></div>
          </div>
          <div id="an-rows" className="an-rows"></div>
          <p id="an-note" className="an-note"></p>
          <button id="btn-dl-analytics-popup" className="hist-dl-btn an-pop-dl-btn" type="button" aria-label="Download analytics as image">
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
            <span>Download as Image</span>
          </button>
        </div>
      </div>

      {/* ================= SETTINGS ================= */}
      <div id="popup-settings" className="overlay hidden">
        <div className="settings">
          <div className="settings-box">
            <button type="button" className="close pop-x-btn" data-close="" aria-label="Close">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
            </button>
            <h3>SETTINGS</h3>
            <div className="setting"><span>Music</span><button type="button" className="switch" data-setting="music" role="switch" aria-label="Music"><b></b></button></div>
            <div className="setting"><span>Sound</span><button type="button" className="switch" data-setting="sound" role="switch" aria-label="Sound"><b></b></button></div>
            <button type="button" className="custom-sounds-btn" data-open-sounds="" aria-expanded="false" aria-controls="sc-dropdown-panel">
              <svg className="cs-ic" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 7h10M18 7h2M14 5v4M4 12h4M12 12h8M8 10v4M4 17h12M20 17h0M16 15v4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
              <span className="cs-label">Customise Sounds</span>
              <svg className="cs-chev" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            {/* Inline MUSIC AND SOUND CONTROL dropdown (re-parents into game menu when opened there) */}
            <div id="sc-dropdown-panel" className="sc-dropdown hidden">
              <div className="sc-dd-head">
                <div className="sc-dd-title">
                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm12-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  <span>MUSIC AND SOUND CONTROL</span>
                </div>
                <button id="sc-reset" type="button" className="sc-reset-btn">Reset</button>
              </div>
              <div className="sc-mix-grid">
                <div className="sc-mix-card">
                  <div className="sc-mix-top">
                    <span className="sc-mix-name">Music</span>
                    <span id="sc-music-pct" className="sc-pct">100%</span>
                  </div>
                  <input id="sc-music-vol" className="sc-range" type="range" min="0" max="100" step="1" defaultValue="100" aria-label="Music volume" />
                </div>
                <div className="sc-mix-card">
                  <div className="sc-mix-top">
                    <span className="sc-mix-name">Effects</span>
                    <span id="sc-sfx-pct" className="sc-pct">100%</span>
                  </div>
                  <input id="sc-sfx-vol" className="sc-range" type="range" min="0" max="100" step="1" defaultValue="100" aria-label="Sound effects volume" />
                </div>
              </div>
              <div id="sound-custom-list" className="sc-list"></div>
              <div className="sc-footer-btns">
                <button id="sc-all-on" type="button" className="sc-foot-btn">All On</button>
                <button id="sc-all-off" type="button" className="sc-foot-btn sc-foot-red">All Off</button>
                <button id="sc-save" type="button" className="sc-foot-btn sc-foot-save" disabled>Save</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ================= UPDATES ================= */}
      <div id="popup-updates" className="overlay updates hidden">
        <button className="back-pill-btn upd-back-pin" type="button" data-close="" aria-label="Back">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span>Back</span>
        </button>
        <div className="event-title"><div className="ribbon">UPDATES</div></div>
        <svg className="ring-bell" aria-hidden="true"><use href="#ic-bell" /></svg>
        <p>Updates will be shown here</p>
      </div>

      {/* ================= SPIN WHEEL ================= */}
      <div id="popup-spin" className="overlay hidden">
        <div className="spin-screen">
          <div id="spin-wheel-view">
            <h2 className="spin-title">SPIN WHEEL</h2>
            <div className="wheel-box">
              <svg id="wheel" viewBox="-100 -100 200 200" aria-hidden="true"></svg>
              <i className="pointer"></i>
              <span id="tap-hint">Tap</span>
              <button id="btn-wheel" type="button" aria-label="Spin wheel"></button>
            </div>
          </div>
          <div id="spin-won" className="hidden">
            <h2 className="spin-title">You Won!</h2>
            <div className="won-box">
              <button id="btn-won-close" className="close pop-x-btn" type="button" aria-label="Close">
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
              </button>
              <div className="won-banner">
                <svg viewBox="0 0 64 64"><use id="won-icon-use" href="#i-coins" /></svg>
                <p><b id="won-amount">0</b><span id="won-label">COINS</span></p>
              </div>
            </div>
          </div>
          <p id="spin-next" className="spin-next"><span id="spin-next-text" className="spin-next-text"></span></p>
        </div>
        <button id="spin-back" className="back-pill-btn spin-back-pin" type="button" data-close="" aria-label="Back">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span>Back</span>
        </button>
      </div>

      {/* ================= INVITE FRIENDS ================= */}
      <div id="popup-invite" className="overlay hidden">
        <div className="board-screen inv-screen">
          <div className="hdr-row">
            <button className="back-pill-btn hdr-back-btn" type="button" data-close="" aria-label="Back">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              <span>Back</span>
            </button>
            <div className="ribbon hdr-ribbon">INVITE FRIENDS</div>
            <span className="hdr-spacer" aria-hidden="true"></span>
          </div>
          <div className="inv-box inv-hero">
            <div className="inv-badge" aria-hidden="true"><svg className="ic" aria-hidden="true"><use href="#ic-party" /></svg></div>
            <h3>Earn <b data-inv="host"></b> coins</h3>
            <p>Send your code to a friend<br />They get <b data-inv="join"></b> joining bonus<br />They finish one game<br />You claim your reward</p>
          </div>
          <div className="inv-box">
            <small>Your invite code</small>
            <div id="inv-code" className="inv-code" aria-live="polite"></div>
            <p id="inv-note" className="hidden"></p>
            <button type="button" id="inv-copy-code" className="inv-btn gold">Copy code</button>
            <button type="button" id="inv-copy-link" className="inv-btn">Copy website link</button>
          </div>
          <div id="inv-enter" className="inv-box hidden">
            <p>Did a friend invite you?<br />Enter their code<br />Get <b data-inv="join"></b> coins</p>
            <input id="inv-input" inputMode="numeric" maxLength={4} placeholder="4-digit code" aria-label="Friend's invite code" />
            <button type="button" id="inv-apply" className="inv-btn gold">Apply code</button>
          </div>
          <div className="inv-box">
            <div className="inv-head"><span><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-people" /></svg> Invited friends</span><b id="inv-count">0/0 claimed</b></div>
            <ul id="inv-list"></ul>
          </div>
        </div>
      </div>

      {/* ================= SHARE COINS ================= */}
      <div id="popup-share" className="overlay hidden">
        <div className="board-screen share-screen">
          <div className="hdr-row">
            <button className="back-pill-btn hdr-back-btn" type="button" data-close="" aria-label="Back">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              <span>Back</span>
            </button>
            <div className="ribbon hdr-ribbon">SHARE COINS</div>
            <span className="hdr-spacer" aria-hidden="true"></span>
          </div>

          <div className="inv-box sc-box">
            <div className="inv-head">
              <span>Your ID</span>
              <b><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-coin" /></svg> <span data-field="coins">0</span></b>
            </div>
            <div className="sc-code-row">
              <b id="share-code" className="sc-code-val"></b>
              <button type="button" id="share-copy" className="inv-btn gold">Copy</button>
            </div>
          </div>

          <div className="inv-box sc-box sc-send-box">
            <div className="sc-field">
              <label htmlFor="share-to">Friend&apos;s ID</label>
              <input id="share-to" inputMode="numeric" maxLength={4} autoComplete="off" placeholder="4-digit ID" />
            </div>

            <div className="sc-friends-row">
              <span>Friends</span>
              <div id="share-list" className="sc-friend-chips"></div>
            </div>

            <div className="sc-field">
              <label htmlFor="share-amount">Amount</label>
              <div className="sc-chips">
                <button type="button" data-amount="50">50</button>
                <button type="button" data-amount="100">100</button>
                <button type="button" data-amount="200">200</button>
                <button type="button" data-amount="500">500</button>
              </div>
              <input id="share-amount" inputMode="numeric" maxLength={9} autoComplete="off" placeholder="Or type any amount" />
            </div>

            <button type="button" id="share-send" className="inv-btn gold">Send coins</button>
          </div>
        </div>
      </div>

      <div id="popup-share-confirm" className="overlay hidden">
        <div className="popup">
          <button type="button" className="close pop-x-btn" data-close="" aria-label="Close">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
          </button>
          <div className="ribbon">CONFIRM</div>
          <p id="share-ask" className="share-ask"></p>
          <div className="pop-actions single">
            <button type="button" id="share-yes" className="gold-btn">Send coins</button>
          </div>
        </div>
      </div>

      {/* ================= PASS N PLAY ================= */}
      <div id="popup-pass" className="overlay hidden">
        <div className="popup">
          <button type="button" className="close pop-x-btn" data-close="" aria-label="Close">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
          </button>
          <div id="pass-title" className="ribbon">PASS N PLAY</div>
          <p className="pass-label">Select players</p>
          <div className="pass-counts">
            <button type="button" data-players="2">2P</button>
            <button type="button" data-players="3">3P</button>
            <button type="button" data-players="4">4P</button>
            <button type="button" data-players="5">5P</button>
            <button type="button" data-players="6">6P</button>
            <button type="button" data-players="7" data-dev-only="">7P</button>
            <button type="button" data-players="8" data-dev-only="">8P</button>
          </div>
          <div className="pop-actions single">
            <button id="pass-play" className="gold-btn" type="button">Play</button>
          </div>
        </div>
      </div>

      {/* ================= FRIENDS ROOM ================= */}
      <div id="popup-friends" className="overlay hidden">
        <button id="friends-back" className="back-pill-btn fr-back-pin" type="button" aria-label="Back">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span>Back</span>
        </button>
        <div className="fr-wrap">
          <div className="fr-top">
            <div className="fr-money"><span><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-coin" /></svg> <b data-field="coins">0</b></span><span><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-gem" /></svg> <b data-field="gems">0</b></span></div>
          </div>

          <div className="fr-step" data-s="players">
            <div className="fr-tabs">
              <button type="button" data-tab="create" className="on">Create</button>
              <button type="button" data-tab="join">Join</button>
            </div>
            <div id="fr-create-opts" className="fr-create-opts">
              <div className="popup fr-box"><h3>SELECT PLAYERS</h3><div id="fr-modes" className="fr-modes"></div></div>
              <div className="popup fr-box">
                <h3>GAME MODE</h3>
                <div id="fr-rules" className="fr-modes fr-rules" role="radiogroup" aria-label="Game mode"></div>
                <p id="fr-rule-note" className="fr-rule-note">Classic Ludo rules</p>
              </div>
            </div>
            <div className="popup fr-box">
              <h3>SELECT LOBBY</h3>
              <div id="fr-create">
                <div className="fr-entry">
                  <button type="button" id="fr-minus" aria-label="Lower entry">−</button>
                  <div className="fr-ticket"><span><svg className="ic" aria-hidden="true"><use href="#ic-coin" /></svg></span><b id="fr-amount">50</b><em>ENTRY</em></div>
                  <button type="button" id="fr-plus" aria-label="Raise entry">+</button>
                </div>
                <div className="fr-voice"><span><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-mic" /></svg> Voice Chat</span><button type="button" id="fr-voice" className="switch off" role="switch" aria-checked="false" aria-label="Voice chat"><b>Off</b></button></div>
                <button type="button" id="fr-next" className="gold-btn">Next</button>
              </div>
              <div id="fr-join" className="hidden">
                <div className="fr-code-row">
                  <input id="fr-code-in" className="fr-code-in active" inputMode="none" readOnly maxLength={4} placeholder="Room code" aria-label="Room code" />
                  <button type="button" id="fr-code-back" className="kp-act kp-back fr-code-back" data-key="back" aria-label="Backspace">
                    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
                      <path d="M20 12H6M12 6l-6 6 6 6" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                </div>
                <div id="fr-keypad" className="fr-keypad" role="group" aria-label="Room code keypad">
                  <button type="button" data-key="1">1</button>
                  <button type="button" data-key="2">2</button>
                  <button type="button" data-key="3">3</button>
                  <button type="button" data-key="4">4</button>
                  <button type="button" data-key="5">5</button>
                  <button type="button" data-key="6">6</button>
                  <button type="button" data-key="7">7</button>
                  <button type="button" data-key="8">8</button>
                  <button type="button" data-key="9">9</button>
                  <button type="button" data-key="0" className="kp-zero">0</button>
                </div>
                <button type="button" id="fr-join-btn" className="gold-btn">Join</button>
              </div>
            </div>
          </div>

          <div className="fr-step hidden" data-s="color">
            <div className="popup fr-box"><h3>SELECT COLOR</h3><div id="fr-colors" className="fr-colors"></div></div>
            <button type="button" id="fr-create-room" className="gold-btn">Create Room</button>
          </div>

          <div className="fr-step hidden" data-s="room">
            <div className="fr-tools">
              <button type="button" data-tool="music" aria-label="Music"><svg className="ic" aria-hidden="true"><use href="#ic-music" /></svg></button>
              <button type="button" data-tool="sound" aria-label="Sound"><svg className="ic" aria-hidden="true"><use href="#ic-sound" /></svg></button>
            </div>
            <h2 className="fr-title">ONLINE MULTIPLAYER</h2>
            <div className="fr-code">Room Code : <b id="fr-room"></b></div>
            <p id="fr-info" className="fr-info"></p>
            <div className="fr-host"><span id="fr-host-avatar" className="avatar"></span><b id="fr-host-name"></b><small id="fr-host-role" className="hidden">Host</small><div id="fr-host-bal" className="fr-bal hidden"></div></div>
            <div id="fr-vs" className="fr-vs">VS</div>
            <div id="fr-chest" className="fr-chest hidden" aria-label="Prize chest"><svg viewBox="0 0 100 86"><path d="M14 40V26C14 4 86 4 86 26v14Z" fill="#8a3fc4" stroke="#ffc61a" strokeWidth="5" /><ellipse cx="50" cy="42" rx="34" ry="13" fill="#ffd83d" /><g fill="#fff0a0" stroke="#c98a00"><circle cx="34" cy="38" r="6" /><circle cx="50" cy="34" r="7" /><circle cx="66" cy="38" r="6" /></g><rect x="12" y="44" width="76" height="36" rx="5" fill="#6a2aa8" stroke="#ffc61a" strokeWidth="5" /><rect x="42" y="44" width="16" height="18" rx="3" fill="#ffc61a" /></svg><div className="fr-chest-wait"><span className="ui-spinner sm" aria-hidden="true"></span><span>Starting match...</span></div></div>
            <div id="fr-slots" className="fr-slots"></div>
            <div id="fr-room-colors-wrap" className="fr-room-colors-wrap hidden">
              <span className="fr-rc-label">Your Color</span>
              <div id="fr-room-colors" className="fr-room-colors"></div>
            </div>
            <div id="fr-teams" className="fr-teams hidden">
              <div className="fr-teams-head">
                <b>SELECT TEAM</b>
                <span id="fr-teams-lock" className="fr-teams-lock hidden">LOCKED</span>
              </div>
              <p id="fr-teams-status" className="fr-teams-status"></p>
              <div id="fr-teams-grid" className="fr-teams-grid"></div>
            </div>
            <div id="fr-go" className="fr-go hidden">
              <button type="button" id="fr-start" className="gold-btn">Play</button>
              <p id="fr-start-note">You will start the game</p>
            </div>
            <p id="fr-wait-note" className="fr-wait-note hidden">Waiting for host to start the game...</p>
          </div>
        </div>
      </div>

      {/* ================= GAME HISTORY ================= */}
      <div id="popup-history" className="overlay hidden">
        <div className="board-screen hist-screen">
          <div className="hist-head-bar">
            <button className="back-pill-btn hdr-back-btn" type="button" data-close="" aria-label="Back">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              <span>Back</span>
            </button>
            <div className="ribbon hist-hdr-ribbon">GAME HISTORY</div>
            <button id="btn-clear-history" className="hist-clear-btn" type="button" aria-label="Clear all history">Clear</button>
          </div>
          <div id="hist-summary" className="hist-summary"></div>
          <div id="hist-filters" className="hist-filters" role="tablist" aria-label="Filter matches">
            <button type="button" data-hfilter="all" className="on">All</button>
            <button type="button" data-hfilter="won">Wins</button>
            <button type="button" data-hfilter="friends">Friends</button>
            <button type="button" data-hfilter="developer">Developer</button>
            <button type="button" data-hfilter="pass">Pass</button>
          </div>
          <div id="history-list" className="history-list"></div>
        </div>
      </div>

      <div id="popup-history-clear" className="overlay hidden" role="dialog" aria-modal="true" aria-labelledby="hist-clear-title">
        <div className="popup hist-clear-pop">
          <div id="hist-clear-title" className="ribbon">CLEAR HISTORY</div>
          <p className="share-ask">Delete all saved game history? This cannot be undone.</p>
          <div className="hist-clear-actions">
            <button type="button" className="inv-btn" data-close="">Cancel</button>
            <button type="button" id="btn-confirm-clear-history" className="gold-btn danger-btn">Delete All</button>
          </div>
        </div>
      </div>

      {/* ================= GAME vs DEVELOPER ================= */}
      <div id="screen-game" className="game hidden">
        <div id="pp-top" className="pp-row"></div>
        <div id="board" className="board"></div>
        <div id="pp-bottom" className="pp-row"></div>
        <button id="g-menu" className="g-menu" type="button" aria-label="Menu"><svg className="ic ic-menu" aria-hidden="true"><use href="#ic-menu" /></svg></button>
        <div className="g-bar">
          <div id="g-you" className="g-side"><span className="g-pin" style={{ ['--c' as string]: '#29a9f9' }}></span><b>You</b></div>
          <button id="g-dice" className="g-dice" type="button" aria-label="Roll dice"><span className="dice-arrow" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M16 29 4 16h7V3h10v13h7Z" /></svg></span><div id="g-face"></div></button>
          <div id="g-com" className="g-side right"><b>Developer</b><span className="g-pin" style={{ ['--c' as string]: '#0fa83c' }}></span></div>
        </div>
        <div id="g-end" className="g-end hidden">
          <div className="popup">
            <div id="g-result" className="ribbon">YOU WIN!</div>
            <ol id="g-list" className="result-list"></ol>
            <p id="g-rematch-info" className="rematch-info hidden"></p>
            <button id="g-again" className="gold-btn" type="button">Play Again</button>
            <button id="g-home" className="gold-btn" type="button">Home</button>
          </div>
        </div>
        <div id="g-quit" className="g-end hidden">
          <div className="popup">
            <button id="g-quit-x" type="button" className="close pop-x-btn" aria-label="Close">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
            </button>
            <div className="ribbon">GAME MENU</div>
            <div className="g-menu-settings">
              <div className="setting"><span>Music</span><button type="button" className="switch" data-setting="music" role="switch" aria-label="Music"><b></b></button></div>
              <div className="setting"><span>Sound</span><button type="button" className="switch" data-setting="sound" role="switch" aria-label="Sound"><b></b></button></div>
              <button type="button" className="custom-sounds-btn custom-sounds-menu" data-open-sounds="" aria-expanded="false" aria-controls="sc-dropdown-panel">
                <svg className="cs-ic" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 7h10M18 7h2M14 5v4M4 12h4M12 12h8M8 10v4M4 17h12M20 17h0M16 15v4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
                <span className="cs-label">Customise Sounds</span>
                <svg className="cs-chev" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
            </div>
            <button id="g-quit-yes" className="gold-btn" type="button">Quit</button>
            <button id="g-quit-no" className="gold-btn" type="button">Resume</button>
          </div>
        </div>
      </div>

      {/* ================= 5 PLAYER GAME ================= */}
      <div id="screen-five" className="game five hidden">
        <div id="five-top" className="p5-row"></div>
        <div className="board5">
          <div id="board5"></div>
        </div>
        <button id="five-dice" className="five-dice" type="button" aria-label="Roll dice"><span className="dice-arrow" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M16 29 4 16h7V3h10v13h7Z" /></svg></span><div id="five-face"></div></button>
        <div id="five-bottom" className="p5-row"></div>
        <button id="five-menu" className="g-menu" type="button" aria-label="Menu"><svg className="ic ic-menu" aria-hidden="true"><use href="#ic-menu" /></svg></button>

        <div id="five-end" className="g-end hidden">
          <div className="popup">
            <div id="five-result" className="ribbon">YOU WIN!</div>
            <ol id="five-list" className="result-list"></ol>
            <p id="five-rematch-info" className="rematch-info hidden"></p>
            <button id="five-again" className="gold-btn" type="button">Play Again</button>
            <button id="five-home" className="gold-btn" type="button">Home</button>
          </div>
        </div>
        <div id="five-quit" className="g-end hidden">
          <div className="popup">
            <button id="five-quit-x" type="button" className="close pop-x-btn" data-shut="" aria-label="Close">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
            </button>
            <div className="ribbon">GAME MENU</div>
            <div className="g-menu-settings">
              <div className="setting"><span>Music</span><button type="button" className="switch" data-setting="music" role="switch" aria-label="Music"><b></b></button></div>
              <div className="setting"><span>Sound</span><button type="button" className="switch" data-setting="sound" role="switch" aria-label="Sound"><b></b></button></div>
              <button type="button" className="custom-sounds-btn custom-sounds-menu" data-open-sounds="" aria-expanded="false" aria-controls="sc-dropdown-panel">
                <svg className="cs-ic" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 7h10M18 7h2M14 5v4M4 12h4M12 12h8M8 10v4M4 17h12M20 17h0M16 15v4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
                <span className="cs-label">Customise Sounds</span>
                <svg className="cs-chev" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
            </div>
            <button id="five-yes" className="gold-btn" type="button">Quit</button>
            <button className="gold-btn" type="button" data-shut="">Resume</button>
          </div>
        </div>
      </div>

      {/* chat, gifts and opponent profile */}
      <div id="room-ui" className="five">
        <div id="five-chat" className="g-end hidden">
          <div className="chat">
            <p className="chat-note">Please keep chats friendly and civil.<br />Tap a player&apos;s picture to see their statistics.</p>
            <ul id="chat-list"></ul>
            <div id="chat-presets" className="chat-presets hidden"></div>
            <form id="chat-form">
              <input id="chat-text" maxLength={70} placeholder="Enter text..." autoComplete="off" aria-label="Message" />
              <button type="submit">Send<small id="chat-count">0/70</small></button>
            </form>
          </div>
          <div className="chat-extra">
            <button type="button" className="back-pill-btn chat-back-btn" data-shut="" aria-label="Back">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              <span>Back</span>
            </button>
            <button id="chat-gift" type="button"><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-gift" /></svg> Gift ME</button>
          </div>
        </div>

        <div id="five-gift" className="g-end hidden">
          <div className="popup gift">
            <button type="button" className="close pop-x-btn" data-shut="" aria-label="Close">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
            </button>
            <div className="ribbon">GIFT CENTER</div>
            <div id="gift-grid" className="gift-grid"></div>
          </div>
        </div>

        <div id="five-bot" className="g-end hidden">
          <div className="popup stats bot">
            <button type="button" className="close pop-x-btn" data-shut="" aria-label="Close">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" /></svg>
            </button>
            <div className="ribbon">STATISTICS</div>
            <p id="bot-id" className="player-id">Developer player</p>
            <div className="id-card">
              <span id="bot-pic" className="avatar big"></span>
              <div className="id-info">
                <h3><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-user" /></svg> <span id="bot-name"></span></h3>
                <div className="id-money"><span><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-coin" /></svg> <b data-stat="coins">0</b></span><span><svg className="ic ic-inline" aria-hidden="true"><use href="#ic-gem" /></svg> <b data-stat="gems">0</b></span></div>
              </div>
            </div>
            <ul className="stat-list">
              <li><i><svg className="ic" aria-hidden="true"><use href="#ic-thumb-up" /></svg></i><span>GAMES WON</span><b data-stat="won">0</b></li>
              <li><i><svg className="ic" aria-hidden="true"><use href="#ic-thumb-down" /></svg></i><span>GAMES LOST</span><b data-stat="lost">0</b></li>
              <li><i><svg className="ic" aria-hidden="true"><use href="#ic-trophy" /></svg></i><span>WIN STREAK</span><b data-stat="streak">0</b></li>
              <li><i><svg className="ic" aria-hidden="true"><use href="#ic-capture" /></svg></i><span>KILLS</span><b data-stat="captured">0</b></li>
              <li><i><svg className="ic" aria-hidden="true"><use href="#ic-burst" /></svg></i><span>LOST</span><b data-stat="killed">0</b></li>
              <li><i><svg className="ic" aria-hidden="true"><use href="#ic-medal" /></svg></i><span>PERFORMANCE RATING</span><b data-stat="rating">0</b></li>
              <li><i><svg className="ic" aria-hidden="true"><use href="#ic-crown" /></svg></i><span>TOURNAMENTS WON</span><b data-stat="tournaments">0</b></li>
            </ul>
            <p id="buddy-tip" className="buddy-tip">Tap here to add/remove the opponent to make your Buddy.</p>
            <div className="pop-actions single">
              <button id="buddy-btn" className="gold-btn" type="button">Add Buddy</button>
            </div>
          </div>
        </div>
      </div>

      <button id="msg-note" className="msg-note hidden" type="button" aria-live="polite">
        <span id="msg-pic" className="avatar"></span>
        <span><b id="msg-name"></b><span id="msg-text"></span></span>
      </button>

      <div id="toast" className="toast" role="status" aria-live="polite"></div>
      <div id="turn-timer" className="turn-timer hidden" role="timer" aria-live="polite">
        <span className="turn-timer-dot" aria-hidden="true"></span>
        <span><span id="turn-timer-msg">Your turn</span> · <b id="turn-timer-num">10</b>s</span>
      </div>
      <div id="busy-overlay" className="busy-overlay hidden" role="status" aria-live="polite" aria-busy="true">
        <div className="busy-card">
          <span className="ui-spinner" aria-hidden="true"></span>
          <span id="busy-text">Loading...</span>
        </div>
      </div>
      <PWAInstallNotificationPopup />
      <OfflineIndicator />
    </div>
    </ErrorBoundary>
  );
}
