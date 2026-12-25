import { useEffect, useState } from 'react';
import { PieChart, Pie, Cell, ResponsiveContainer } from 'recharts';
import { api } from '../lib/api';
import { formatCents, percent, STATUS_STYLES, cx } from '../lib/format';

const RING_COLORS = {
  safe: '#10B981',
  warning: '#F59E0B',
  orange: '#F97316',
  danger: '#EF4444',
  na: '#CBD5E1'
};

function Skeleton() {
  return (
    <div className="space-y-4">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-32 animate-pulse rounded-2xl bg-white/80" />
      ))}
    </div>
  );
}

export default function DashboardPage({ month, refreshKey, onNavigate, onOpenCategory, showToast }) {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [slowNotice, setSlowNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    let fallbackShown = false;
    setLoading(true);
    setError('');
    setSlowNotice('');

    const timer = setTimeout(() => {
      if (cancelled) return;
      const key = 'smartbudget.summary.' + month;
      try {
        const saved = JSON.parse(localStorage.getItem(key) || 'null');
        if (saved?.summary) {
          fallbackShown = true;
          setSummary({ ...saved.summary, cachedAt: saved.at });
          setSlowNotice('实时摘要加载较慢，当前先展示上次缓存的摘要（非实时结果）；页面仍会在后台继续尝试获取最新数据。');
          setLoading(false);
          return;
        }
      } catch {
        // 本地缓存解析失败时继续走超时报错
      }
      setError('摘要加载超时，可能是服务繁忙，请稍后重新加载。记账功能不受影响。');
      setLoading(false);
    }, 5000);

    api
      .getSummary(month)
      .then((data) => {
        if (!cancelled) {
          clearTimeout(timer);
          // 5 秒后可能已显示超时错误；迟到的成功响应必须清掉错误并展示最新摘要。
          setError('');
          setSummary(data);
          setSlowNotice('');
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          clearTimeout(timer);
          if (!fallbackShown) {
            setError(err.message);
            setLoading(false);
          }
        }
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [month, refreshKey, reloadKey]);

  if (loading) return <Skeleton />;

  if (error) {
    return (
      <div className="rounded-2xl bg-white p-6 text-center shadow-card">
        <p className="text-sm text-red-500">{error}</p>
        <p className="mt-2 text-xs text-slate-500">
          可能是网络波动或服务暂时繁忙，可以稍后重新加载。
        </p>
        {import.meta.env.DEV && (
          <p className="mt-1 text-xs text-slate-400">
            本地调试提示：请确认后端服务已在 3001 端口启动
          </p>
        )}
        <button
          type="button"
          onClick={() => setReloadKey((k) => k + 1)}
          className="mt-4 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white"
        >
          重新加载
        </button>
      </div>
    );
  }

  if (!summary) return null;

  if (!summary.hasBudget) {
    return (
      <div className="space-y-4">
        {slowNotice && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            {slowNotice}
          </div>
        )}
        <div className="rounded-2xl bg-white p-6 text-center shadow-card">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-50 text-3xl">
            🎯
          </div>
          <h2 className="text-base font-semibold">还没有设置本月预算</h2>
          <p className="mt-1 text-sm leading-relaxed text-slate-500">
            先给这个月一个总额，智算会按 50/30/20 法则给出一份可微调的分类方案。
          </p>
          <button
            type="button"
            onClick={() => onNavigate('budget')}
            className="mt-5 w-full rounded-xl bg-brand-500 py-3 text-sm font-semibold text-white active:bg-brand-600"
          >
            去设置预算
          </button>
        </div>
        <div className="rounded-2xl bg-white p-5 shadow-card">
          <h3 className="text-sm font-semibold text-slate-700">本月流水</h3>
          <p className="mt-3 text-sm text-slate-400">
            本月共 {summary.transactionCount} 笔，已支出 {formatCents(summary.totalSpentCents)}。
          </p>
        </div>
      </div>
    );
  }

  const usage = summary.totalUsage ?? 0;
  const ringColor = RING_COLORS[summary.totalStatus] ?? RING_COLORS.safe;
  const chartData = [
    { name: '已用', value: Math.min(summary.totalSpentCents, summary.totalBudgetCents) },
    { name: '剩余', value: Math.max(summary.totalBudgetCents - summary.totalSpentCents, 0) }
  ];

  const topCategory = [...summary.categories]
    .filter((c) => c.budgetCents > 0)
    .sort((a, b) => (b.usage ?? 0) - (a.usage ?? 0))[0];

  let diagnosis = '本月暂无流水，记下第一笔就能看到实时结余。';
  if (summary.transactionCount > 0 && topCategory) {
    diagnosis = `${topCategory.name}已使用 ${percent(topCategory.usage)}，${
      summary.daysLeft > 0 ? `本月还剩 ${summary.daysLeft} 天，` : ''
    }日均可用 ${formatCents(summary.dailyAvailableCents ?? 0)}。`;
    if (summary.totalStatus === 'safe') {
      diagnosis = `整体预算健康，已用 ${percent(summary.totalUsage)}。${diagnosis}`;
    }
  }

  return (
    <div className="space-y-4">
      {slowNotice && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          {slowNotice}
        </div>
      )}
      {!slowNotice && summary.cachedAt && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          当前显示的是离线缓存摘要（{new Date(summary.cachedAt).toLocaleString('zh-CN')}），不是实时结果。联网后重新加载可获取最新数据。
        </div>
      )}
      {summary.alerts.length > 0 && (
        <div className="space-y-2">
          {summary.alerts.map((alert) => (
            <div
              key={alert.id}
              className={cx(
                'flex items-start gap-3 rounded-2xl border p-3 text-sm',
                alert.threshold === 100
                  ? 'border-red-100 bg-red-50 text-red-700'
                  : alert.threshold === 90
                    ? 'border-orange-100 bg-orange-50 text-orange-700'
                    : 'border-amber-100 bg-amber-50 text-amber-700'
              )}
            >
              <span className="text-lg leading-none">{alert.emoji}</span>
              <div>
                <p className="font-semibold">{alert.message}</p>
                <button type="button" className="underline" onClick={async () => {
                  try {
                    await api.readAlert(alert.id);
                    setSummary(prev => ({ ...prev, alerts: prev.alerts.filter(a => a.id !== alert.id) }));
                  } catch (e) {
                    showToast?.(e.message || '标记失败，请稍后重试');
                  }
                }}>标为已读</button>
                <p className="mt-0.5 text-xs opacity-80">
                  {alert.threshold === 100
                    ? `已超支 ${formatCents(alert.overCents)}，建议先暂停该分类支出`
                    : `已用 ${formatCents(alert.spentCents)} / ${formatCents(alert.budgetCents)}`}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-2xl bg-white p-5 shadow-card">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-700">本月概览</h2>
          <span className="text-xs text-slate-400">
            {summary.daysLeft > 0 ? `剩余 ${summary.daysLeft} 天` : '本月已结束'}
          </span>
        </div>

        <div className="mt-2 flex items-center gap-4">
          <div className="relative h-32 w-32 shrink-0">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={chartData}
                  dataKey="value"
                  innerRadius={46}
                  outerRadius={62}
                  startAngle={90}
                  endAngle={-270}
                  stroke="none"
                  isAnimationActive={false}
                >
                  <Cell fill={ringColor} />
                  <Cell fill="#EEF1F5" />
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-xl font-bold text-slate-900">{percent(usage)}</span>
              <span className="text-[10px] text-slate-400">已用</span>
            </div>
          </div>

          <div className="flex-1 space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">总预算</span>
              <span className="font-semibold">{formatCents(summary.totalBudgetCents)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">已使用</span>
              <span className="font-semibold text-slate-900">{formatCents(summary.totalSpentCents)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">剩余</span>
              <span
                className={cx(
                  'font-semibold',
                  summary.remainingCents < 0 ? 'text-red-500' : 'text-emerald-600'
                )}
              >
                {formatCents(summary.remainingCents)}
              </span>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-2">
              <span className="text-slate-500">日均可用</span>
              <span className="font-semibold text-brand-600">
                {summary.dailyAvailableCents === null ? '—' : formatCents(summary.dailyAvailableCents)}
              </span>
            </div>
          </div>
        </div>

        {usage >= 1 && (
          <p className="mt-3 rounded-xl bg-red-50 p-3 text-xs text-red-600">
            已超出预算 {formatCents(summary.totalSpentCents - summary.totalBudgetCents)}。
            {summary.daysLeft > 0 &&
              `若想在月底回到轨道，接下来每天需少花 ${formatCents(
                Math.ceil((summary.totalSpentCents - summary.totalBudgetCents) / summary.daysLeft)
              )}。`}
          </p>
        )}
      </div>

      <div className="rounded-2xl bg-white p-5 shadow-card">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-700">分类预算</h2>
          <button
            type="button"
            onClick={() => onNavigate('ledger')}
            className="text-xs font-medium text-brand-500"
          >
            查看流水
          </button>
        </div>

        <div className="space-y-4">
          {summary.categories.map((cat) => {
            const style = STATUS_STYLES[cat.status] ?? STATUS_STYLES.na;
            const width = Math.min((cat.usage ?? 0) * 100, 100);
            return (
              <button
                key={cat.categoryId}
                type="button"
                onClick={() => onOpenCategory(cat.categoryId)}
                className="block w-full text-left"
              >
                <div className="mb-1.5 flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2 font-medium text-slate-700">
                    <span className="text-base">{cat.emoji}</span>
                    {cat.name}
                  </span>
                  <span className="text-xs text-slate-400">
                    {formatCents(cat.spentCents)} / {formatCents(cat.budgetCents)}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className={cx('h-full rounded-full transition-all', style.bar)}
                    style={{ width: `${width}%` }}
                  />
                </div>
                <div className="mt-1 flex justify-between text-[11px]">
                  <span className={style.text}>{percent(cat.usage)}</span>
                  <span className="text-slate-400">
                    {cat.budgetCents === 0
                      ? '未分配预算'
                      : cat.remainingCents >= 0
                        ? `剩余 ${formatCents(cat.remainingCents)}`
                        : `超支 ${formatCents(-cat.remainingCents)}`}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded-2xl border border-brand-100 bg-brand-50/60 p-5">
        <div className="flex items-center gap-2">
          <span className="text-lg">💡</span>
          <h2 className="text-sm font-semibold text-brand-700">流水诊断</h2>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">{diagnosis}</p>
        {summary.anomalies.map((item) => (
          <p key={item.transactionId} className="mt-2 text-xs font-medium text-orange-600">
            ⚠ {item.message}
          </p>
        ))}
        <p className="mt-3 text-[11px] text-slate-400">
          诊断基于本月已记录流水生成，仅作提示，不会修改你的预算。
        </p>
      </div>
    </div>
  );
}