import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { CATEGORY_META, CATEGORY_NAME, CATEGORY_EMOJI } from '../lib/categories';
import { currentMonth, formatCents, formatDateCN, cx } from '../lib/format';

export default function LedgerPage({
  filterCategoryId,
  onClearFilter,
  refreshKey,
  onChanged,
  showToast
}) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState(null);

  const [undo, setUndo] = useState(null);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), Math.max(0,undo.undoUntil-Date.now()));
    return () => clearTimeout(timer);
  }, [undo]);
  const load = () => {
    setLoading(true);
    api
      .getTransactions(currentMonth(), filterCategoryId)
      .then((data) => setItems(data.items))
      .catch((err) => showToast?.(err.message))
      .finally(() => setLoading(false));
  };

  useEffect(load, [refreshKey, filterCategoryId]);

  const startEdit = (item) => {
    setEditingId(item.id);
    setDraft({
      updatedAt: item.updatedAt,
      amount: String(item.amountCents / 100),
      categoryId: item.categoryId,
      date: item.date,
      note: item.note
    });
  };

  const saveEdit = async () => {
    const amountCents = Math.round(Number(draft.amount) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      showToast?.('请输入有效金额');
      return;
    }
    try {
      setUndo(await api.updateTransaction(editingId, {
        updatedAt: draft.updatedAt,
        amountCents,
        categoryId: draft.categoryId,
        date: draft.date,
        note: draft.note
      }));
      showToast?.('流水已更新，统计已重算');
      setEditingId(null);
      onChanged?.();
    } catch (err) {
      showToast?.(err.message);
    }
  };

  const remove = async (id) => {
    if (!window.confirm('确定删除这笔流水吗？删除后会重新计算本月预算进度。')) return;
    try {
      setUndo(await api.deleteTransaction(id,items.find(item => item.id === id).updatedAt));
      showToast?.('已删除');
      onChanged?.();
    } catch (err) {
      showToast?.(err.message);
    }
  };

  const totalCents = items.reduce((sum, item) => sum + item.amountCents, 0);

  const groups = items.reduce((acc, item) => {
    acc[item.date] = acc[item.date] ? [...acc[item.date], item] : [item];
    return acc;
  }, {});

  return (
    <div className="space-y-4">
      <section className="flex items-center justify-between gap-3 rounded-2xl border border-brand-100 bg-brand-50/70 p-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-800">导出本地账本</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            JSON 包含预算、流水、版本历史和告警；CSV 导出全部流水。当前原型为单账本，尚无账号隔离。
          </p>
        </div>
        <div className="flex shrink-0 flex-col gap-2">
          <a href="/api/export" download className="rounded-xl bg-brand-600 px-3 py-2 text-center text-sm font-semibold text-white">
            JSON
          </a>
          <a href="/api/export.csv" download className="rounded-xl border border-brand-300 bg-white px-3 py-2 text-center text-sm font-semibold text-brand-700">
            流水 CSV
          </a>
        </div>
      </section>
      {undo && <button className="rounded-xl bg-slate-800 px-4 py-2 text-white" onClick={async () => {
        try { await api.undo(undo.undoToken); onChanged?.(); } catch(e) { showToast(e.message); }
        setUndo(null);
      }}>撤销上次操作</button>}
      <div className="rounded-2xl bg-white p-5 shadow-card">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-700">
              {filterCategoryId ? `${CATEGORY_NAME[filterCategoryId]} · 本月流水` : '本月全部流水'}
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              共 {items.length} 笔 · 合计 {formatCents(totalCents)}
            </p>
          </div>
          {filterCategoryId && (
            <button
              type="button"
              onClick={onClearFilter}
              className="rounded-full border border-slate-200 px-3 py-1.5 text-xs text-slate-500"
            >
              清除筛选
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="h-40 animate-pulse rounded-2xl bg-white/80" />
      ) : items.length === 0 ? (
        <div className="rounded-2xl bg-white p-8 text-center shadow-card">
          <p className="text-3xl">🧾</p>
          <p className="mt-2 text-sm text-slate-500">本月还没有流水</p>
          <p className="mt-1 text-xs text-slate-400">去「记账」页输入一句话试试</p>
        </div>
      ) : (
        Object.entries(groups).map(([date, list]) => (
          <div key={date} className="rounded-2xl bg-white p-4 shadow-card">
            <div className="flex items-center justify-between px-1 pb-2">
              <span className="text-xs font-medium text-slate-500">{formatDateCN(date)}</span>
              <span className="text-[11px] text-slate-400">
                {formatCents(list.reduce((sum, i) => sum + i.amountCents, 0))}
              </span>
            </div>

            <div className="divide-y divide-slate-50">
              {list.map((item) => (
                <div key={item.id} className="py-2.5">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-50 text-lg">
                      {CATEGORY_EMOJI[item.categoryId] ?? '📦'}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-700">
                        {item.note || item.categoryName}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {item.categoryName}
                        {['ai','llm'].includes(item.source) ? ' · AI 解析' : item.source === 'rule' ? ' · 规则解析' : ' · 手动录入'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-semibold text-slate-900">
                        -{formatCents(item.amountCents)}
                      </p>
                      <div className="mt-1 flex gap-2 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            if (editingId === item.id) {
                              setEditingId(null);
                            } else {
                              startEdit(item);
                            }
                          }}
                          className="font-medium text-brand-500"
                        >
                          {editingId === item.id ? '收起' : '编辑'}
                        </button>
                        <button
                          type="button"
                          onClick={() => remove(item.id)}
                          className="font-medium text-red-400"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  </div>

                  {editingId === item.id && draft && (
                    <div className="mt-3 space-y-2 rounded-xl bg-slate-50 p-3">
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-[11px] text-slate-500">
                          金额
                          <input
                            type="number"
                            value={draft.amount}
                            onChange={(e) => setDraft({ ...draft, amount: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm outline-none focus:border-brand-400"
                          />
                        </label>
                        <label className="text-[11px] text-slate-500">
                          分类
                          <select
                            value={draft.categoryId}
                            onChange={(e) => setDraft({ ...draft, categoryId: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm outline-none"
                          >
                            {CATEGORY_META.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.emoji} {c.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="text-[11px] text-slate-500">
                          日期
                          <input
                            type="date"
                            value={draft.date}
                            onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm outline-none focus:border-brand-400"
                          />
                        </label>
                        <label className="text-[11px] text-slate-500">
                          备注
                          <input
                            type="text"
                            value={draft.note}
                            maxLength={40}
                            onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm outline-none focus:border-brand-400"
                          />
                        </label>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={saveEdit}
                          className="flex-1 rounded-lg bg-brand-500 py-2 text-xs font-semibold text-white active:bg-brand-600"
                        >
                          保存修改
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className={cx(
                            'rounded-lg border border-slate-200 px-4 py-2 text-xs text-slate-500'
                          )}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
