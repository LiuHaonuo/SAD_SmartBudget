import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { CATEGORY_META } from '../lib/categories';
import { formatCents, cx } from '../lib/format';

const MIN_TOTAL = 50000; // ¥500
const MAX_TOTAL = 5000000; // ¥50,000
const STEP = 10000; // ¥100

function redistribute(categories, totalCents) {
  const currentTotal = categories.reduce((sum, c) => sum + c.amountCents, 0);
  if (currentTotal <= 0) {
    const even = Math.floor(totalCents / categories.length);
    return categories.map((c, i) => ({
      ...c,
      amountCents: i === categories.length - 1 ? totalCents - even * (categories.length - 1) : even
    }));
  }

  const raw = categories.map((c) => (c.amountCents / currentTotal) * totalCents);
  const floored = raw.map((v) => Math.floor(v));
  let remainder = totalCents - floored.reduce((sum, v) => sum + v, 0);

  const order = raw
    .map((v, i) => ({ i, frac: v - floored[i] }))
    .sort((a, b) => b.frac - a.frac);

  let k = 0;
  while (remainder > 0) {
    floored[order[k % order.length].i] += 1;
    remainder -= 1;
    k += 1;
  }

  return categories.map((c, i) => ({ ...c, amountCents: floored[i] }));
}

export default function BudgetPage({ month, onSaved, showToast }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [totalCents, setTotalCents] = useState(300000);
  const [categories, setCategories] = useState([]);
  const [source, setSource] = useState(null);
  const [version, setVersion] = useState(0);
  const [aiNote, setAiNote] = useState('');
  const [suggestion, setSuggestion] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');

    api
      .getBudget(month)
      .then(async (budget) => {
        if (cancelled) return;
        if (budget.exists) {
          setTotalCents(budget.totalCents);
          setCategories(budget.categories);
          setSource(budget.source);
          setVersion(budget.version);
        } else {
          const result = await api.suggestBudget(300000);
          if (cancelled) return;
          setTotalCents(300000);
          setCategories(result.categories);
          setAiNote(result.note || '');
          setSource(result.source);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err.message || '预算加载失败');
          showToast?.(err.message || '预算加载失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [month, reloadKey]);

  const rows = CATEGORY_META.map((m) => {
    const found = categories.find((c) => c.categoryId === m.id);
    return { ...m, basis: found?.basis, amountCents: found?.amountCents ?? 0 };
  });

  const sumCents = rows.reduce((sum, c) => sum + c.amountCents, 0);

  const handleSlider = (event) => {
    const nextTotal = Number(event.target.value);
    setTotalCents(nextTotal);
    setCategories(redistribute(categories, nextTotal));
    setAiNote('');
  };

  const updateCategory = (categoryId, amountCents) => {
    const next = categories.map((c) => (c.categoryId === categoryId ? { ...c, amountCents } : c));
    setCategories(next);
    setTotalCents(next.reduce((sum, c) => sum + c.amountCents, 0));
    setAiNote('');
  };

  const handleAiSuggest = async () => {
    if (totalCents <= 0) {
      showToast?.('请先设置总预算');
      return;
    }
    setAiLoading(true);
    try {
      const result = await api.suggestBudget(totalCents);
      setSuggestion(result);
      showToast?.('已生成建议预览，确认后再采用');
    } catch (err) {
      showToast?.(err.message);
    } finally {
      setAiLoading(false);
    }
  };

  const applySuggestion = () => {
    if (!suggestion) return;
    const suggestedTotal = suggestion.categories.reduce(
      (sum, c) => sum + (c.amountCents || 0),
      0
    );
    setCategories(suggestion.categories);
    // 采用建议后总预算以建议分类合计为准，避免滑块/总额与保存金额不一致。
    setTotalCents(suggestedTotal);
    setAiNote(suggestion.note || '');
    setSource(suggestion.source);
    setSuggestion(null);
    showToast?.('已填入建议，请核对后点击“保存预算”');
  };

  const handleSave = async () => {
    if (suggestion) {
      showToast?.('还有未确认的 AI 建议，请先点击“采用建议并填入表单”或“放弃”');
      return;
    }
    if (sumCents <= 0) {
      showToast?.('请先分配预算金额');
      return;
    }
    setSaving(true);
    try {
      await api.saveBudget({
        month,
        totalCents: sumCents,
        categories: rows.map((c) => ({ categoryId: c.id, amountCents: c.amountCents })),
        expectedVersion: version,
        source: aiNote ? source : 'manual'
      });
      showToast?.('预算已保存');
      onSaved?.();
    } catch (err) {
      showToast?.(err.message);
      // 409 说明其他页面已保存新版本：重新加载预算，避免继续用旧 version 重试。
      if (err.status === 409) setReloadKey((k) => k + 1);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="h-64 animate-pulse rounded-2xl bg-white/80" />;
  }

  if (loadError) {
    return (
      <div className="rounded-2xl bg-white p-6 text-center shadow-card">
        <p className="text-sm text-red-500">{loadError}</p>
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

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-white p-5 shadow-card">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-700">本月预算总额</h2>
          <span className="text-[11px] text-slate-400">
            {version > 0 && source ? (source === 'ai' ? 'AI 建议' : source === 'template' ? '模板建议' : '手动设置') + ` · v${version}` : '未保存'}
          </span>
        </div>

        <div className="py-5 text-center">
          <span className="text-lg font-semibold text-slate-400">¥</span>
          <span className="text-4xl font-bold text-brand-500">
            {(sumCents / 100).toLocaleString('zh-CN')}
          </span>
        </div>

        <input
          type="range"
          min={MIN_TOTAL}
          max={MAX_TOTAL}
          step={STEP}
          value={Math.min(Math.max(totalCents, MIN_TOTAL), MAX_TOTAL)}
          onChange={handleSlider}
          className="h-2 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-brand-500"
        />
        <div className="mt-1 flex justify-between text-[11px] text-slate-400">
          <span>¥500</span>
          <span>¥50,000</span>
        </div>
        <p className="mt-2 text-xs text-slate-400">拖动滑块确定总额，分类金额会自动按比例联动。</p>
      </div>

      <div className="rounded-2xl bg-white p-5 shadow-card">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-700">分类分配</h2>
          <span className="text-[11px] text-slate-400">合计 {formatCents(sumCents)}</span>
        </div>

        <div className="space-y-3">
          {rows.map((cat) => (
            <div key={cat.id} className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-50 text-lg">
                {cat.emoji}
              </span>
              <span className="flex-1 text-sm font-medium text-slate-700">{cat.name}{aiNote && cat.basis && <small className="block font-normal text-slate-500">{cat.basis}</small>}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => updateCategory(cat.id, Math.max(0, cat.amountCents - 5000))}
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-base text-brand-600 active:bg-slate-200"
                >
                  −
                </button>
                <input
                  type="number"
                  min="0"
                  aria-label={cat.name + '预算'} step="0.01" value={cat.amountCents / 100}
                  onChange={(event) =>
                    updateCategory(cat.id, Math.max(0, Math.round(Number(event.target.value || 0) * 100)))
                  }
                  className="w-16 rounded-lg border border-slate-200 py-1.5 text-center text-sm font-semibold outline-none focus:border-brand-400"
                />
                <button
                  type="button"
                  onClick={() => updateCategory(cat.id, cat.amountCents + 5000)}
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-base text-brand-600 active:bg-slate-200"
                >
                  +
                </button>
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={handleAiSuggest}
          disabled={aiLoading}
          className={cx(
            'mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-brand-300 py-2.5 text-sm font-semibold text-brand-600 active:bg-brand-50',
            aiLoading && 'opacity-60'
          )}
        >
          <span>✨</span>
          {aiLoading ? '生成中…' : 'AI 一键生成推荐比例'}
        </button>

        {suggestion && (
          <div className="mt-3 space-y-2 rounded-xl border border-brand-200 bg-brand-50/60 p-3">
            <p className="text-xs font-semibold text-brand-700">建议预览（尚未生效）</p>
            {suggestion.note && (
              <p className="text-[11px] leading-relaxed text-slate-600">{suggestion.note}</p>
            )}

            <div className="space-y-1 border-t border-brand-100 pt-2 text-xs">
              {CATEGORY_META.map((meta) => {
                const item = suggestion.categories?.find((c) => c.categoryId === meta.id);
                if (!item) return null;
                return (
                  <div key={meta.id} className="flex justify-between text-slate-700">
                    <span>
                      {meta.emoji} {meta.name}
                      {item.basis ? `（${item.basis}）` : ''}
                    </span>
                    <span className="font-semibold">{formatCents(item.amountCents)}</span>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-between border-t border-brand-100 pt-2 text-xs font-semibold text-slate-700">
              <span>建议合计</span>
              <span>
                {formatCents(
                  suggestion.categories?.reduce((sum, c) => sum + (c.amountCents || 0), 0) ?? 0
                )}
              </span>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={applySuggestion}
                className="flex-1 rounded-lg bg-brand-600 py-2 text-xs font-semibold text-white"
              >
                采用建议并填入表单
              </button>
              <button
                type="button"
                onClick={() => setSuggestion(null)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-600"
              >
                放弃
              </button>
            </div>
          </div>
        )}

        {aiNote && <p className="mt-2 text-[11px] leading-relaxed text-slate-400">{aiNote}</p>}
      </div>

      <button
        type="button"
        onClick={handleSave}
        disabled={saving}
        className={cx(
          'w-full rounded-2xl bg-brand-500 py-4 text-base font-semibold text-white shadow-md active:bg-brand-600',
          saving && 'opacity-60'
        )}
      >
        {saving ? '保存中…' : '保存预算'}
      </button>

      <p className="px-2 text-[11px] leading-relaxed text-slate-400">
        预算仅为规划参考，不会自动扣款；修改预算不回溯历史流水（BR-04）。
      </p>
    </div>
  );
}