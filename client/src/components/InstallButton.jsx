import { useEffect, useState } from 'react';
import { monthLabel } from '../lib/format';

const DISMISS_KEY = 'sb_install_dismissed';

export default function InstallButton({ month }) {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [showGuide, setShowGuide] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);

  useEffect(() => {
    const onBeforeInstall = (event) => {
      event.preventDefault();
      setDeferredPrompt(event);
    };
    const onInstalled = () => {
      setDeferredPrompt(null);
      setShowGuide(false);
      setIsStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);

    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    setIsStandalone(standalone);

    const dismissed = localStorage.getItem(DISMISS_KEY) === '1';
    let timer;
    if (!standalone && !dismissed) {
      timer = setTimeout(() => setShowGuide(true), 2000);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
      clearTimeout(timer);
    };
  }, []);

  const handleClick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      return;
    }
    setShowGuide(true);
  };

  const closeGuide = () => {
    localStorage.setItem(DISMISS_KEY, '1');
    setShowGuide(false);
  };

  return (
    <>
      <div className="flex flex-col items-end gap-1">
        <span className="text-[11px] font-medium text-white/75">{monthLabel(month)}</span>
        {!isStandalone && (
          <button
            type="button"
            onClick={handleClick}
            className="flex items-center gap-1 rounded-full border border-white/40 bg-white/15 px-3 py-1 text-xs active:bg-white/25"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            安装
          </button>
        )}
      </div>

      {showGuide && !isStandalone && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
          <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={closeGuide} />
          <div className="relative w-full max-w-sm animate-slideUp rounded-2xl bg-white p-6 text-slate-900 shadow-float">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-2xl">
              📲
            </div>
            <h3 className="text-center text-lg font-semibold">把智算添加到桌面</h3>
            <p className="mt-2 text-center text-sm leading-relaxed text-slate-500">
              无需前往应用商店，添加后即可获得类原生 App 的全屏体验。
            </p>
            <ol className="mt-4 space-y-2 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
              <li>1. 点击浏览器菜单中的「添加到主屏幕」</li>
              <li>2. 确认名称后点击「添加」</li>
              <li>3. 回到桌面点击图标即可启动</li>
            </ol>
            <button
              type="button"
              onClick={closeGuide}
              className="mt-5 w-full rounded-xl bg-brand-500 py-3 text-sm font-semibold text-white active:bg-brand-600"
            >
              我知道了
            </button>
          </div>
        </div>
      )}
    </>
  );
}