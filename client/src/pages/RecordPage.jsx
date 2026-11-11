import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { CATEGORY_META } from '../lib/categories';
import { currentMonth, formatCents, formatDateCN, todayISO, cx } from '../lib/format';

let idSeed = 0;
const nextId = () => {
  idSeed += 1;
  return `m${idSeed}`;
};

function ConfirmCard({ candidate, onConfirmed, showToast }) {
  const [categoryId, setCategoryId] = useState(candidate.categoryId);
  const [amountStr, setAmountStr] = useState(String(candidate.amountCents / 100));
  const [editing, setEditing] = useState(candidate.needsClarification);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const category = CATEGORY_META.find((c) => c.id === categoryId);

  const confirm = async () => {
    const amountCents = Math.round(Number(amountStr) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      showToast?.('请输入有效金额');
      return;
    }

    setSubmitting(true);
    try {
      await api.addTransaction({
        amountCents,
        categoryId,
        date: candidate.date,
        note: candidate.note,
        source: 'ai'
      });
      setDone(true);
      onConfirmed?.(amountCents);
      showToast?.(`已入账：${formatCents(amountCents)} · ${category?.name}`);
    } catch (err) {
      showToast?.(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={cx(
        'mt-2 rounded-2xl border p-4',
        done ? 'border-emerald-200 bg-emerald-50' : 'border-brand-100 bg-white'
      )}
    >
      <div className="flex items-start justify-between">
        <div>
          <p className="text-[11px] font-medium text-brand-500">
            AI 建议 · 置信度 {Math.round(candidate.confidence * 100)}%
          </p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {editing ? (
              <span className="flex items-center gap-1">
                <span className="text-base text-slate-400">¥</span>
                <input
                  type="number"
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  className="w-24 rounded-lg border border-slate-200 px-2 py-1 text-2xl font-bold outline-none focus:border-brand-400"
                />
              </span>
            ) : (
              formatCents(Math.round(Number(amountStr || 0) * 100))
            )}
          </p>
        </div>
        <span className="text-2xl">{category?.emoji}</span>
      </div>

      <div className="mt-2 space-y-1.5 text-xs text-slate-500">
        <div className="flex items-center justify-between">
          <span>分类</span>
          {editing ? (
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 outline-none"
            >
              {CATEGORY_META.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.emoji} {c.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="font-medium text-slate-700">{category?.name}</span>
          )}
        </div>
        <div className="flex justify-between">
          <span>日期</span>
          <span className="text-slate-700">{formatDateCN(candidate.date)}</span>
        </div>
        <div className="flex justify-between">
          <span>原文</span>
          <span className="max-w-[70%] truncate text-slate-700">{candidate.note}</span>
        </div>
      </div>

      {candidate.needsClarification && !done && (
        <p className="mt-2 rounded-lg bg-amber-50 p-2 text-[11px] text-amber-600">
          未能确定分类，请选择后再确认入账（不明确时宁可多问一句）。
        </p>
      )}

      {done ? (
        <p className="mt-3 text-center text-sm font-semibold text-emerald-600">✓ 已确认入账</p>
      ) : (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={confirm}
            disabled={submitting}
            className={cx(
              'flex-1 rounded-xl bg-brand-500 py-2 text-sm font-semibold text-white active:bg-brand-600',
              submitting && 'opacity-60'
            )}
          >
            {submitting ? '入账中…' : '确认入账'}
          </button>
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 active:bg-slate-50"
          >
            {editing ? '收起' : '修改'}
          </button>
        </div>
      )}
    </div>
  );
}

export default function RecordPage({ refreshKey, onChanged, showToast }) {
  const [mode, setMode] = useState('chat');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [thread, setThread] = useState([
    {
      id: nextId(),
      role: 'ai',
      text: '你好，我是智算。直接说一句话就能记账，例如「今天打车30，顺便喝了杯咖啡25」。'
    }
  ]);
  const [recent, setRecent] = useState([]);

  const [form, setForm] = useState({
    amount: '',
    categoryId: 'food',
    date: todayISO(),
    note: ''
  });
  const [formSaving, setFormSaving] = useState(false);

  const scrollRef = useRef(null);

  useEffect(() => {
    api
      .getTransactions(currentMonth())
      .then((data) => setRecent(data.items.slice(0, 3)))
      .catch(() => {});
  }, [refreshKey]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [thread]);

  const send = async () => {
    const text = input.trim();
    if (!text || sending) return;

    setThread((prev) => [...prev, { id: nextId(), role: 'user', text }]);
    setInput('');
    setSending(true);

    try {
      const result = await api.parseText(text);
      setThread((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'ai',
          text: result.message || '我识别到以下流水，请确认后再入账：',
          cards: result.candidates ?? [],
          question: result.question
        }
      ]);
    } catch (err) {
      setThread((prev) => [
        ...prev,
        { id: nextId(), role: 'ai', text: `解析失败：${err.message}。可以切换到表单录入。` }
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleFormSubmit = async () => {
    const amountCents = Math.round(Number(form.amount) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      showToast?.('请输入有效金额');
      return;
    }

    setFormSaving(true);
    try {
      await api.addTransaction({
        amountCents,
        categoryId: form.categoryId,
        date: form.date,
        note: form.note,
        source: 'manual'
      });
      showToast?.(`已记账：${formatCents(amountCents)}`);
      setForm({ ...form, amount: '', note: '' });
      onChanged?.();
    } catch (err) {
      showToast?.(err.message);
    } finally {
      setFormSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between rounded-2xl bg-white px-4 py-3 shadow-card">
        <div>
          <h2 className="text-sm font-semibold text-slate-700">
            {mode === 'chat' ? '对话式记账' : '手动表单记账'}
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-400">
            {mode === 'chat' ? 'AI 只做解析，确认后才入账' : '解析失败时的保底方案'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setMode(mode === 'chat' ? 'form' : 'chat')}
          className="rounded-full border border-brand-200 px-3 py-1.5 text-xs font-medium text-brand-600 active:bg-brand-50"
        >
          {mode === 'chat' ? '切换表单' : '返回对话'}
        </button>
      </div>

      {mode === 'chat' ? (
        <>
          <div
            ref={scrollRef}
            className="max-h-[52vh] space-y-3 overflow-y-auto rounded-2xl bg-white p-4 shadow-card no-scrollbar"
          >
            {thread.map((msg) =>
              msg.role === 'user' ? (
                <div key={msg.id} className="flex justify-end">
                  <p className="max-w-[80%] rounded-2xl rounded-br-sm bg-brand-500 px-4 py-2 text-sm text-white">
                    {msg.text}
                  </p>
                </div>
              ) : (
                <div key={msg.id} className="flex justify-start">
                  <div className="max-w-[92%]">
                    <p className="rounded-2xl rounded-bl-sm bg-slate-100 px-4 py-2 text-sm leading-relaxed text-slate-700">
                      {msg.text}
                    </p>
                    {msg.question && (
                      <p className="mt-1 px-1 text-[11px] text-amber-600">{msg.question}</p>
                    )}
                    {msg.cards?.map((card, index) => (
                      <ConfirmCard
                        key={`${msg.id}-${index}`}
                        candidate={card}
                        showToast={showToast}
                        onConfirmed={() => onChanged?.()}
                      />
                    ))}
                  </div>
                </div>
              )
            )}
            {sending && (
              <div className="flex justify-start">
                <p className="rounded-2xl bg-slate-100 px-4 py-2 text-sm text-slate-400">解析中…</p>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {['今天打车30，顺便喝了杯咖啡25', '中午吃面25', '昨天买书68'].map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => setInput(sample)}
                className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[11px] text-slate-500 active:bg-slate-50"
              >
                {sample}
              </button>
            ))}
          </div>

          <div className="sticky bottom-[76px] rounded-2xl bg-white p-2 shadow-card">
            <div className="flex items-end gap-2">
              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder="说说今天花了什么…"
                className="max-h-24 flex-1 resize-none rounded-xl bg-slate-50 px-3 py-2.5 text-sm outline-none placeholder:text-slate-400"
              />
              <button
                type="button"
                onClick={send}
                disabled={sending}
                className={cx(
                  'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-500 text-white active:bg-brand-600',
                  sending && 'opacity-60'
                )}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="22" y1="2" x2="11" y2="13" />
                  <polygon points="22 2 15 22 11 13 2 9 22 2" />
                </svg>
              </button>
            </div>
            <p className="px-1 pt-1 text-center text-[10px] text-slate-400">
              内容仅用于即时解析，不存云端
            </p>
          </div>
        </>
      ) : (
        <div className="rounded-2xl bg-white p-5 shadow-card">
          <label className="text-xs font-medium text-slate-500">金额</label>
          <div className="mt-1 flex items-center gap-1 border-b border-slate-100 pb-3">
            <span className="text-2xl font-semibold text-slate-400">¥</span>
            <input
              type="number"
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              placeholder="0.00"
              className="w-full text-4xl font-bold text-slate-900 outline-none placeholder:text-slate-200"
            />
          </div>

          <p className="mt-4 text-xs font-medium text-slate-500">分类</p>
          <div className="mt-2 grid grid-cols-4 gap-2">
            {CATEGORY_META.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setForm({ ...form, categoryId: cat.id })}
                className={cx(
                  'flex flex-col items-center gap-1 rounded-xl border py-2 text-[11px]',
                  form.categoryId === cat.id
                    ? 'border-brand-400 bg-brand-50 text-brand-600'
                    : 'border-slate-100 bg-slate-50 text-slate-500'
                )}
              >
                <span className="text-lg">{cat.emoji}</span>
                {cat.name}
              </button>
            ))}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-slate-500">日期</label>
              <input
                type="date"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand-400"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-500">备注（可选）</label>
              <input
                type="text"
                value={form.note}
                maxLength={40}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
                placeholder="例如：午餐"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand-400"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleFormSubmit}
            disabled={formSaving}
            className={cx(
              'mt-5 w-full rounded-xl bg-brand-500 py-3 text-sm font-semibold text-white active:bg-brand-600',
              formSaving && 'opacity-60'
            )}
          >
            {formSaving ? '保存中…' : '保存这笔支出'}
          </button>
        </div>
      )}

      <div className="rounded-2xl bg-white p-5 shadow-card">
        <h3 className="text-sm font-semibold text-slate-700">最近记录</h3>
        {recent.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">还没有流水，试试上面的一句话记账。</p>
        ) : (
          <div className="mt-3 space-y-3">
            {recent.map((item) => (
              <div key={item.id} className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-50 text-lg">
                  {item.emoji}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-700">
                    {item.note || item.categoryName}
                  </p>
                  <p className="text-[11px] text-slate-400">{formatDateCN(item.date)}</p>
                </div>
                <span className="text-sm font-semibold text-slate-900">
                  -{formatCents(item.amountCents)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
