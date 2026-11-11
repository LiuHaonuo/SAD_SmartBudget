import InstallButton from './InstallButton';

export default function Header({ month }) {
  return (
    <header className="sticky top-0 z-30 bg-gradient-to-br from-brand-500 to-brand-400 text-white shadow-md">
      <div className="mx-auto flex max-w-md items-start justify-between px-5 pb-5 pt-[calc(env(safe-area-inset-top,0px)+1rem)]">
        <div>
          <div className="flex items-baseline gap-2">
            <h1 className="text-2xl font-bold tracking-wide">智算</h1>
            <span className="text-[11px] uppercase tracking-widest text-white/70">SmartBudget</span>
          </div>
          <p className="mt-0.5 text-xs text-white/80">一句话记账 · 预算看得见</p>
        </div>
        <InstallButton month={month} />
      </div>
    </header>
  );
}
