import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.jsx';
import './index.css';

let triggerUpdate = null;

function Root() {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [offlineReady, setOfflineReady] = useState(false);

  useEffect(() => {
    triggerUpdate = registerSW({
      immediate: true,
      onNeedRefresh() {
        setNeedRefresh(true);
      },
      onOfflineReady() {
        setOfflineReady(true);
        setTimeout(() => setOfflineReady(false), 2500);
      }
    });
  }, []);

  return (
    <>
      <App />
      {needRefresh && (
        <div className="fixed inset-x-0 bottom-20 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-2xl bg-slate-900 px-4 py-3 text-xs text-white shadow-lg">
          <span>发现新版本，更新后即可使用最新内容。</span>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              onClick={() => triggerUpdate?.(true)}
              className="rounded-lg bg-brand-500 px-3 py-1.5 font-semibold text-white"
            >
              立即更新
            </button>
            <button
              type="button"
              onClick={() => setNeedRefresh(false)}
              className="rounded-lg border border-white/30 px-2.5 py-1.5 text-white/80"
            >
              稍后
            </button>
          </div>
        </div>
      )}
      {offlineReady && (
        <div className="fixed inset-x-0 bottom-20 z-50 mx-auto max-w-md rounded-2xl bg-slate-800 px-4 py-2.5 text-center text-xs text-white shadow-lg">
          应用已缓存，可离线打开
        </div>
      )}
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
);