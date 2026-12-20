import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { CATEGORY_META } from '../lib/categories';
import { currentMonth, formatCents, todayISO } from '../lib/format';
import { submitConfirmed, retryPending, pendingCount } from '../lib/pending';

const inputStyle = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm';
const primary = 'rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700';
const freshForm = () => ({ amount:'', categoryId:'', date:todayISO(), note:'' });
const toCents = amount => /^\d+(?:\.\d{1,2})?$/.test(String(amount)) ? Math.round(Number(amount)*100) : null;

export default function RecordPage({ refreshKey, onChanged }) {
  const [text, setText] = useState('');
  const [manual, setManual] = useState(false);
  const [form, setForm] = useState(freshForm);
  const [ai,setAI] = useState(() => localStorage.getItem('smartbudget.ai') !== 'off');
  const [draft,setDraft] = useState(null);
  const [rows,setRows] = useState([]);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState(() => localStorage.getItem('smartbudget.syncError') || '');
  const [summary,setSummary] = useState(null);
  const [pending,setPending] = useState(pendingCount);
  useEffect(() => {
    let active = true;
    api.getSummary(currentMonth()).then(s => { if(active) setSummary(s); }).catch(() => {});
    return () => { active=false; };
  },[refreshKey]);
  useEffect(() => {
    const changed = () => { const error = localStorage.getItem('smartbudget.syncError');
      if (error) { setMessage(error); localStorage.removeItem('smartbudget.syncError'); }
      setPending(pendingCount()); onChanged(); };
    window.addEventListener('budget-sync',changed);
    return () => window.removeEventListener('budget-sync',changed);
  },[onChanged]);

  function showDraft(batch) {
    setDraft(batch.batchId ? batch : null);
    setRows(batch.items.map(item => ({...item,amount:item.amountCents == null ? '' : String(item.amountCents/100),
      selected:item.status==='valid', dirty:false})));
  }
  async function run(operation) {
    setBusy(true);
    try { await operation(); } catch (err) { setMessage(err.message || '暂时无法连接服务'); }
    finally { setBusy(false); }
  }
  function change(id,key,value) {
    setRows(prev => prev.map(r => r.itemId===id ? {...r,[key]:value, dirty:r.dirty || key!=='selected'} : r));
  }
  function toForm(row) {
    setForm(row ? {amount:row.amount,categoryId:row.categoryId ?? '',date:row.date,note:''} : freshForm());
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
        setMessage(batch.parserMessage || '没有识别到有效消费，已切换到手动表单，请补充金额和分类。');
      }
    } catch (err) {
      setForm({ ...freshForm(), note: text.slice(0, 100) });
      setDraft(null);
      setManual(true);
      setMessage('解析服务暂时不可用，已切换到手动表单，并保留你刚才输入的内容，请核对后填写金额和分类。');
    }
  }
  async function saveChanges() {
    const updated = await api.updateBatch(draft.batchId,{candidateVersion:draft.candidateVersion,
      items: rows.map(r => ({ itemId:r.itemId,amountCents:toCents(r.amount),categoryId:r.categoryId,date:r.date,
        evidence:r.dirty ? '人工核对 '+r.amount : r.evidence, reviewed:r.dirty })) });
    const chosen = new Set(rows.filter(r=>r.selected || r.dirty).map(r=>r.itemId));
    showDraft(updated);
    setRows(previous => previous.map(r=>({...r,selected:r.status==='valid' && chosen.has(r.itemId)})));
    setMessage('已重新校验，请勾选要入账的记录。');
  }
  async function submit() {
    const itemIds = rows.filter(r=>r.selected).map(r=>r.itemId);
    const receipt = await submitConfirmed(draft.batchId,{confirmToken:draft.confirmToken,candidateVersion:draft.candidateVersion,itemIds});
    setDraft(null);
    setRows([]);
    setText('');
    setPending(pendingCount());
    setMessage(receipt ? '已入账 '+receipt.transactionCount+' 笔，共 '+formatCents(receipt.totalCents)
      +(receipt.newAlerts.length ? '。'+receipt.newAlerts.map(a=>a.message).join('、') : '') : '已保存确认请求，联网后自动补交。');
    onChanged();
  }

  return <div className="space-y-4">
    <section className="rounded-2xl bg-white p-5 shadow-card">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-bold">{manual ? '手动记账' : '一句话记账'}</h2>
        <button className={secondary} disabled={busy} onClick={() => manual ? setManual(false) : toForm(rows[0])}>{manual ? '返回对话' : '手动表单'}</button>
      </div>
      <fieldset disabled={busy} className="space-y-3">
      {manual ? <form className="space-y-3" onSubmit={e => { e.preventDefault(); run(async () => {
        const batch = await api.manual({amountCents:toCents(form.amount),categoryId:form.categoryId,date:form.date,evidence:form.note});
        showDraft(batch); setManual(false); setMessage('请核对后确认入账。');
      }); }}>
        <label className="block text-sm">金额（元）<input required className={inputStyle} type="number" min=".01" step=".01" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></label>
        <label className="block text-sm">分类<select required className={inputStyle} value={form.categoryId} onChange={e=>setForm({...form,categoryId:e.target.value})}><option value="">请选择</option>{CATEGORY_META.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="block text-sm">日期<input required className={inputStyle} type="date" value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>
        <label className="block text-sm">备注<input className={inputStyle} maxLength={100} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label>
        <button className={primary}>预览流水</button>
      </form> : <>
        <textarea className={inputStyle} aria-label="消费描述" rows={3} maxLength={200} placeholder="例如：早饭8，午饭20，地铁3" value={text} onChange={e=>setText(e.target.value)}/>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs text-slate-600"><input type="checkbox" checked={ai} onChange={e=>{setAI(e.target.checked);localStorage.setItem('smartbudget.ai',e.target.checked?'on':'off');}}/> 允许 AI 辅助</label>
          <button disabled={!text.trim() || busy} className={primary} onClick={()=>run(parse)}>{busy ? '解析中…' : '解析消费'}</button>
        </div>
      </>}
      </fieldset>
    </section>
    {message && <p role="status" className="rounded-xl bg-brand-50 p-3 text-sm text-brand-700">{message}</p>}
    {draft && !manual && <fieldset disabled={busy} className="space-y-3 rounded-2xl bg-white p-5 shadow-card">
      <h2 className="font-bold">核对候选 <span className="text-sm font-normal text-slate-500">{rows.length} 笔 · {({llm:'AI 建议',rule:'规则解析',manual:'手动录入'})[draft.source]}</span></h2>
      {rows.map(r=><div key={r.itemId} className="space-y-2 border-b border-slate-200 pb-4">
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={r.selected} disabled={r.status!=='valid'} onChange={e=>change(r.itemId,'selected',e.target.checked)}/>
          第 {r.itemId} 笔 · {r.evidence}
          {r.status === 'needs_info' && <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">需补充核对</span>}
        </label>
        {r.reason && <p className="text-xs text-amber-800">{r.reason}</p>}
        {r.status !== 'valid' && !r.dirty && (
          <div className="space-y-2">
            <p className="text-xs text-slate-600">请核对下方内容：如果金额、分类、日期都没问题，可直接点“确认无误”；如需修改，改完后点“提交核对并重新校验”。</p>
            <button type="button" className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white" onClick={() => change(r.itemId, 'dirty', true)}>确认无误</button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs">金额（元）<input className={inputStyle} type="number" min=".01" step=".01" value={r.amount} onChange={e=>change(r.itemId,'amount',e.target.value)}/></label>
          <label className="text-xs">分类<select className={inputStyle} value={r.categoryId ?? ''} onChange={e=>change(r.itemId,'categoryId',e.target.value)}><option value="">请确认分类</option>{CATEGORY_META.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        </div>
        <label className="block text-xs">日期<input className={inputStyle} type="date" value={r.date} onChange={e=>change(r.itemId,'date',e.target.value)}/></label>
      </div>)}
      {rows.some(r=>r.dirty) ? <button disabled={busy} className={primary} onClick={()=>run(saveChanges)}>{busy ? '校验中…' : '提交核对并重新校验'}</button> :
        <button disabled={!rows.some(r=>r.selected) || busy} className={primary} onClick={()=>run(submit)}>{busy ? '提交中…' : `确认入账 ${rows.filter(r=>r.selected).length} 笔`}</button>}
    </fieldset>}
    {pending>0 && <section className="rounded-2xl bg-white p-4">待同步 {pending} 批 <button className={secondary} onClick={()=>run(async()=>{await retryPending();setMessage('同步完成');})}>重试同步</button></section>}
    {summary && <section className="flex justify-between rounded-2xl bg-slate-800 p-5 text-white"><span>本月已用</span><strong>{formatCents(summary.totalSpentCents)} · {summary.transactionCount} 笔</strong></section>}
  </div>;
}