import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { CATEGORY_META, CATEGORY_NAME } from '../lib/categories';
import { currentMonth, formatCents, todayISO } from '../lib/format';
import { submitConfirmed, retryPending, pendingCount } from '../lib/pending';
import {
  getOfflineManualSummary,
  enqueueOfflineManual,
  syncOfflineManualQueue,
  removeOfflineManualRecord,
  consumeOfflineSyncNotice
} from '../lib/offlineManualQueue';

const inputStyle = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm';
const primary = 'rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 disabled:opacity-50';
const freshForm = () => ({ amount: '', categoryId: '', date: todayISO(), note: '' });
const toCents = (amount) =>
  /^\d+(?:\.\d{1,2})?$/.test(String(amount)) ? Math.round(Number(amount) * 100) : null;

export default function RecordPage({ refreshKey, onChanged, showToast }) {
  const [text, setText] = useState('');
  const [manual, setManual] = useState(false);
  const [form, setForm] = useState(freshForm);
  const [ai, setAI] = useState(() => localStorage.getItem('smartbudget.ai') !== 'off');
  const [draft, setDraft] = useState(null);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(() => localStorage.getItem('smartbudget.syncError') || '');
  const [summary, setSummary] = useState(null);
  const [pending, setPending] = useState(pendingCount);
  const [offlineSummary, setOfflineSummary] = useState(() => getOfflineManualSummary());
  const [syncingOffline, setSyncingOffline] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false
  );

  const refreshOfflineSummary = useCallback(() => {
    setOfflineSummary(getOfflineManualSummary());
  }, []);

  const announceSyncResult = useCallback((result) => {
    if (!result || !(result.syncedCount > 0)) return;
    const alertText = result.alerts?.length
      ? '。' + result.alerts.map((a) => a.message).join('、')
      : '';
    setMessage(`已入账 ${result.syncedCount} 笔，共 ${formatCents(result.totalCents)}${alertText}`);
  }, []);

  useEffect(() => {
    let active = true;
    api
      .getSummary(currentMonth())
      .then((s) => {
        if (active) setSummary(s);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [refreshKey]);

  useEffect(() => {
    const changed = () => {
      const error = localStorage.getItem('smartbudget.syncError');
      if (error) {
        setMessage(error);
        localStorage.removeItem('smartbudget.syncError');
      }
      setPending(pendingCount());
      setOfflineSummary(getOfflineManualSummary());
    };
    window.addEventListener('budget-sync', changed);
    return () => window.removeEventListener('budget-sync', changed);
  }, []);

  useEffect(() => {
    // 自动同步可能在当前页/后台完成：事件用于已挂载页面，缓存的 notice 用于首次进入记账页时补展示。
    const pendingNotice = consumeOfflineSyncNotice();
    if (pendingNotice) announceSyncResult(pendingNotice);
    const onSynced = (event) => {
      consumeOfflineSyncNotice();
      announceSyncResult(event.detail);
      refreshOfflineSummary();
    };
    window.addEventListener('offline-manual-sync', onSynced);
    return () => window.removeEventListener('offline-manual-sync', onSynced);
  }, [announceSyncResult, refreshOfflineSummary]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      refreshOfflineSummary();
    };
    const handleOffline = () => setIsOnline(false);
    const handleQueueChange = () => refreshOfflineSummary();

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('offline-manual-change', handleQueueChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('offline-manual-change', handleQueueChange);
    };
  }, [refreshOfflineSummary]);

  function showDraft(batch) {
    setDraft(batch.batchId ? batch : null);
    setRows(
      batch.items.map((item) => ({
        ...item,
        amount: item.amountCents == null ? '' : String(item.amountCents / 100),
        selected: item.status === 'valid',
        dirty: false
      }))
    );
  }

  async function run(operation) {
    setBusy(true);
    try {
      await operation();
    } catch (err) {
      setMessage(err.message || '暂时无法连接服务');
    } finally {
      setBusy(false);
    }
  }

  function change(id, key, value) {
    setRows((prev) =>
      prev.map((r) =>
        r.itemId === id ? { ...r, [key]: value, dirty: r.dirty || key !== 'selected' } : r
      )
    );
  }

  function toForm(row) {
    setForm(
      row
        ? { amount: row.amount, categoryId: row.categoryId ?? '', date: row.date, note: '' }
        : freshForm()
    );
    setManual(true);
    setDraft(null);
    setMessage('');
  }

  async function parse() {
    try {
      const batch = await api.parseText(text, ai);
      showDraft(batch);
      setMessage(batch.parserMessage);
      if (batch.llmStatus === 'failed' && batch.items.length === 1) {
        const item = batch.items[0];
        setForm({
          amount: item.amountCents == null ? '' : String(item.amountCents / 100),
          categoryId: item.categoryId || '',
          date: item.date,
          note: ''
        });
        setDraft(null);
        setManual(true);
      } else if (!batch.items.length) {
        setForm({ ...freshForm(), note: text.slice(0, 100) });
        setDraft(null);
        setManual(true);
        setMessage(
          batch.parserMessage || '没有识别到有效消费，已切换到手动表单，请补充金额和分类。'
        );
      }
    } catch (err) {
      // 4xx 是明确的输入问题（例如超过 5 笔），应提示用户按原因修正，不能伪装成服务故障并切走。
      if (err.status && err.status < 500) {
        setMessage(err.message || '输入内容需要调整后重试');
        return;
      }
      setForm({ ...freshForm(), note: text.slice(0, 100) });
      setDraft(null);
      setManual(true);
      setMessage(
        '解析服务暂时不可用，已切换到手动表单，并保留你刚才输入的内容，请核对后填写金额和分类。'
      );
    }
  }

  async function previewManual() {
    if (!isOnline) {
      setMessage('当前处于离线状态，无法在线预览；请点击“离线保存”保存到本机。');
      return;
    }
    const cents = toCents(form.amount);
    if (cents == null || cents < 1) {
      setMessage('请输入有效的金额（最多两位小数）');
      return;
    }
    if (!form.categoryId) {
      setMessage('请选择分类');
      return;
    }
    if (!form.date) {
      setMessage('请选择日期');
      return;
    }
    setBusy(true);
    try {
      const batch = await api.manual({
        amountCents: cents,
        categoryId: form.categoryId,
        date: form.date,
        evidence: form.note
      });
      showDraft(batch);
      setManual(false);
      setMessage('请核对后确认入账。');
    } catch (err) {
      const isNetwork = !err.status || err.status >= 500;
      if (isNetwork) {
        setMessage(
          '网络异常，未能创建预览。若确认保存这笔账，请点击“离线保存”，先保存在本机，联网后自动入账。'
        );
      } else {
        setMessage(err.message || '手动预览失败，请检查输入');
      }
    } finally {
      setBusy(false);
    }
  }

  async function syncOffline(manualClick = false) {
    if (syncingOffline) return;
    if (!isOnline) {
      if (manualClick) {
        setMessage('当前处于离线状态，记录已保存在本机，联网后会自动同步。');
      }
      return;
    }
    setSyncingOffline(true);
    try {
      const result = await syncOfflineManualQueue({ force: manualClick, auto: !manualClick });
      refreshOfflineSummary();
      if (result.skippedOffline) {
        if (manualClick) {
          setMessage('当前处于离线状态，记录已保存在本机，联网后会自动同步。');
        }
        return;
      }
      if (result.syncedCount > 0) {
        announceSyncResult(result);
      } else if (manualClick) {
        if (result.failedCount > 0) {
          setMessage('仍有同步失败的记录，请查看原因并在核对后移除。');
        } else if (result.pendingCount > 0) {
          setMessage('网络尚未恢复或服务暂时不可用，待同步记录仍保存在本机，稍后会自动重试。');
        } else {
          setMessage('当前没有待同步的离线记录。');
        }
      }
    } catch (err) {
      refreshOfflineSummary();
      if (manualClick) {
        const partial = err.partial;
        if (partial && partial.syncedCount > 0) {
          setMessage(`已同步 ${partial.syncedCount} 笔，但仍有记录未同步：${err.message}`);
        } else {
          setMessage(err.message || '网络尚未恢复，待同步记录已保留在本机。');
        }
      }
    } finally {
      setSyncingOffline(false);
    }
  }

  async function handleOfflineSave() {
    if (busy) return;
    const cents = toCents(form.amount);
    if (cents == null || cents < 1) {
      setMessage('请输入有效的金额（最多两位小数）');
      return;
    }
    if (!form.categoryId) {
      setMessage('请选择分类');
      return;
    }
    if (!form.date) {
      setMessage('请选择日期');
      return;
    }

    setBusy(true);
    try {
      enqueueOfflineManual({
        amountCents: cents,
        categoryId: form.categoryId,
        date: form.date,
        note: form.note
      });
      setForm(freshForm());
      refreshOfflineSummary();
      if (isOnline) {
        setMessage('已保存在本机，正在尝试同步…');
        await syncOffline(true);
      } else {
        setMessage('已保存在本机，联网后自动入账。');
      }
    } catch (err) {
      setMessage(err.message || '保存到本机失败');
    } finally {
      setBusy(false);
    }
  }

  async function saveChanges() {
    const updated = await api.updateBatch(draft.batchId, {
      candidateVersion: draft.candidateVersion,
      items: rows.map((r) => ({
        itemId: r.itemId,
        amountCents: toCents(r.amount),
        categoryId: r.categoryId,
        date: r.date,
        evidence: r.dirty ? '人工核对 ' + r.amount : r.evidence,
        reviewed: r.dirty
      }))
    });
    const chosen = new Set(rows.filter((r) => r.selected || r.dirty).map((r) => r.itemId));
    showDraft(updated);
    setRows((previous) =>
      previous.map((r) => ({ ...r, selected: r.status === 'valid' && chosen.has(r.itemId) }))
    );
    setMessage('已重新校验，请勾选要入账的记录。');
  }

  async function submit() {
    const itemIds = rows.filter((r) => r.selected).map((r) => r.itemId);
    const receipt = await submitConfirmed(draft.batchId, {
      confirmToken: draft.confirmToken,
      candidateVersion: draft.candidateVersion,
      itemIds
    });
    setDraft(null);
    setRows([]);
    setText('');
    setPending(pendingCount());
    setMessage(
      receipt
        ? '已入账 ' +
            receipt.transactionCount +
            ' 笔，共 ' +
            formatCents(receipt.totalCents) +
            (receipt.newAlerts.length
              ? '。' + receipt.newAlerts.map((a) => a.message).join('、')
              : '')
        : '已保存确认请求，联网后自动补交。'
    );
    onChanged();
  }

  return (
    <div className="space-y-4">
      <section className="rounded-2xl bg-white p-5 shadow-card">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">{manual ? '手动记账' : '一句话记账'}</h2>
          <button
            className={secondary}
            disabled={busy}
            onClick={() => (manual ? setManual(false) : toForm(rows[0]))}
          >
            {manual ? '返回对话' : '手动表单'}
          </button>
        </div>

        {manual && !isOnline && (
          <p className="mb-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
            当前处于离线状态，仍可填写手动表单。点击“离线保存”会先保存在本机，联网后自动补交入账。
          </p>
        )}

        <fieldset disabled={busy} className="space-y-3">
          {manual ? (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); previewManual(); }}>
              <label className="block text-sm">
                金额（元）
                <input
                  required
                  className={inputStyle}
                  type="number"
                  min=".01"
                  step=".01"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
              </label>
              <label className="block text-sm">
                分类
                <select
                  required
                  className={inputStyle}
                  value={form.categoryId}
                  onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
                >
                  <option value="">请选择</option>
                  {CATEGORY_META.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                日期
                <input
                  required
                  className={inputStyle}
                  type="date"
                  value={form.date}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                />
              </label>
              <label className="block text-sm">
                备注
                <input
                  className={inputStyle}
                  maxLength={100}
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                />
              </label>
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={!isOnline || busy}
                  className={`${primary} flex-1`}
                >
                  {busy ? '处理中…' : isOnline ? '预览流水' : '离线时不可预览'}
                </button>
                <button
                  type="button"
                  disabled={busy || syncingOffline}
                  className={secondary}
                  onClick={handleOfflineSave}
                >
                  离线保存
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-500">
                离线保存会先把这笔记录保存在本机，联网后再自动补交入账，不会立即计入余额和看板。
              </p>
            </form>
          ) : (
            <>
              <textarea
                className={inputStyle}
                aria-label="消费描述"
                rows={3}
                maxLength={200}
                placeholder="例如：早饭8，午饭20，地铁3"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={ai}
                    onChange={(e) => {
                      setAI(e.target.checked);
                      localStorage.setItem('smartbudget.ai', e.target.checked ? 'on' : 'off');
                    }}
                  />{' '}
                  允许 AI 辅助
                </label>
                <button
                  disabled={!text.trim() || busy}
                  className={primary}
                  onClick={() => run(parse)}
                >
                  {busy ? '解析中…' : '解析消费'}
                </button>
              </div>
            </>
          )}
        </fieldset>
      </section>

      {message && (
        <p role="status" className="rounded-xl bg-brand-50 p-3 text-sm text-brand-700">
          {message}
        </p>
      )}

      {offlineSummary.items.length > 0 && (
        <section className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/80 p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-amber-900">
                离线待同步（{offlineSummary.pendingCount} 笔 ·{' '}
                {formatCents(offlineSummary.pendingTotalCents)}）
              </h2>
              {offlineSummary.pendingCount > 0 && (
                <p className="mt-0.5 text-[11px] text-amber-800">
                  另有 {offlineSummary.pendingCount} 笔待同步，尚未计入余额/看板。
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={syncingOffline}
              className="rounded-xl border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-800 disabled:opacity-50"
              onClick={() => syncOffline(true)}
            >
              {syncingOffline ? '同步中…' : '立即同步'}
            </button>
          </div>

          {offlineSummary.failedCount > 0 && (
            <p className="text-xs text-red-700">
              有 {offlineSummary.failedCount} 笔同步失败，已保留在本机并停止自动重试，请核对原因。
            </p>
          )}

          <div className="space-y-2">
            {offlineSummary.items.map((item) => (
              <div key={item.operationId} className="rounded-xl bg-white/90 p-3 text-xs shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700">
                    {CATEGORY_NAME[item.categoryId] || item.categoryId} ·{' '}
                    {formatCents(item.amountCents)}
                  </span>
                  <span
                    className={
                      item.status === 'failed'
                        ? 'font-semibold text-red-600'
                        : 'text-amber-700'
                    }
                  >
                    {item.status === 'failed' ? '同步失败' : '待同步'}
                  </span>
                </div>
                <p className="mt-1 text-slate-500">
                  日期：{item.date}
                  {item.note ? ` · 备注：${item.note}` : ''}
                </p>
                {item.lastError && <p className="mt-1 text-red-600">原因：{item.lastError}</p>}
                {item.status === 'failed' && (
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">
                      操作编号：{item.operationId.slice(0, 8)}…
                    </span>
                    <button
                      type="button"
                      className="text-red-500 underline"
                      onClick={() => {
                        if (
                          window.confirm(
                            '确定移除这条同步失败的本地记录吗？服务端已有流水不会被删除。'
                          )
                        ) {
                          removeOfflineManualRecord(item.operationId);
                          refreshOfflineSummary();
                        }
                      }}
                    >
                      移除本地记录
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {draft && !manual && (
        <fieldset disabled={busy} className="space-y-3 rounded-2xl bg-white p-5 shadow-card">
          <h2 className="font-bold">
            核对候选{' '}
            <span className="text-sm font-normal text-slate-500">
              {rows.length} 笔 · {({ llm: 'AI 建议', rule: '规则解析', manual: '手动录入' })[draft.source]}
            </span>
          </h2>
          {rows.map((r) => (
            <div key={r.itemId} className="space-y-2 border-b border-slate-200 pb-4">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={r.selected}
                  disabled={r.status !== 'valid'}
                  onChange={(e) => change(r.itemId, 'selected', e.target.checked)}
                />
                第 {r.itemId} 笔 · {r.evidence}
                {r.status === 'needs_info' && (
                  <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">
                    需补充核对
                  </span>
                )}
              </label>
              {r.reason && <p className="text-xs text-amber-800">{r.reason}</p>}
              {r.status !== 'valid' && !r.dirty && (
                <div className="space-y-2">
                  <p className="text-xs text-slate-600">
                    请核对下方内容：如果金额、分类、日期都没问题，可直接点“确认无误”；如需修改，改完后点“提交核对并重新校验”。
                  </p>
                  <button
                    type="button"
                    className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white"
                    onClick={() => change(r.itemId, 'dirty', true)}
                  >
                    确认无误
                  </button>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  金额（元）
                  <input
                    className={inputStyle}
                    type="number"
                    min=".01"
                    step=".01"
                    value={r.amount}
                    onChange={(e) => change(r.itemId, 'amount', e.target.value)}
                  />
                </label>
                <label className="text-xs">
                  分类
                  <select
                    className={inputStyle}
                    value={r.categoryId ?? ''}
                    onChange={(e) => change(r.itemId, 'categoryId', e.target.value)}
                  >
                    <option value="">请确认分类</option>
                    {CATEGORY_META.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="block text-xs">
                日期
                <input
                  className={inputStyle}
                  type="date"
                  value={r.date}
                  onChange={(e) => change(r.itemId, 'date', e.target.value)}
                />
              </label>
            </div>
          ))}
          {rows.some((r) => r.dirty) ? (
            <button disabled={busy} className={primary} onClick={() => run(saveChanges)}>
              {busy ? '校验中…' : '提交核对并重新校验'}
            </button>
          ) : (
            <button
              disabled={!rows.some((r) => r.selected) || busy}
              className={primary}
              onClick={() => run(submit)}
            >
              {busy ? '提交中…' : `确认入账 ${rows.filter((r) => r.selected).length} 笔`}
            </button>
          )}
        </fieldset>
      )}

      {pending > 0 && (
        <section className="rounded-2xl bg-white p-4">
          待同步 {pending} 批{' '}
          <button
            className={secondary}
            onClick={() =>
              run(async () => {
                await retryPending();
                setMessage('同步完成');
              })
            }
          >
            重试同步
          </button>
        </section>
      )}

      {summary && (
        <section className="flex justify-between rounded-2xl bg-slate-800 p-5 text-white">
          <span>本月已用</span>
          <strong>
            {formatCents(summary.totalSpentCents)} · {summary.transactionCount} 笔
          </strong>
        </section>
      )}
    </div>
  );
}