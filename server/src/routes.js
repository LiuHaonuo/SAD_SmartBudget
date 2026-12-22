import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { db, inTransaction } from './db.js';
import { CATEGORIES, CATEGORY_MAP } from './categories.js';
import { LedgerService } from './service.js';
import { makeLlmParser } from './llm.js';
import { suggestBudget } from './suggest.js';
import { exportLedger, exportTransactionsCsv } from './export.js';
import { currentMonth, daysLeftInMonth, HttpError, isReasonableDate, MAX_AMOUNT_CENTS } from './domain.js';

export const router = Router();
const ledger = new LedgerService(db, { llmParser: makeLlmParser() });
const fail = (status, message) => { throw new HttpError(status, 'REQUEST_ERROR', message); };
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);

router.get('/health', (_req, res) => res.json({ ok: true, month: currentMonth(), llmConfigured: Boolean(ledger.llmParser) }));
router.get('/categories', (_req, res) => res.json(CATEGORIES));
router.get('/export', (_req, res) => {
  const payload = exportLedger(db);
  const date = payload.exportedAt.slice(0, 10);
  res.set({
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="smartbudget-export-${date}.json"; filename*=UTF-8''smartbudget-export-${date}.json`
  });
  res.type('application/json').send(JSON.stringify(payload, null, 2));
});
router.get('/export.csv', (_req, res) => {
  const payload = exportTransactionsCsv(db);
  const date = payload.exportedAt.slice(0, 10);
  res.set({
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="smartbudget-transactions-${date}.csv"`
  });
  res.type('text/csv; charset=utf-8').send(payload.content);
});
router.get('/budget', (req, res) => res.json(ledger.getBudget(req.query.month)));
router.put('/budget', (req, res) => {
  if (!['ai','manual','template'].includes(req.body.source ?? 'manual')) fail(400, '预算来源无效');
  res.json(ledger.putBudget(req.body).budget);
});
router.post('/budget/suggest', asyncRoute(async (req, res) => res.json(await suggestBudget(db, req.body))));

router.post('/parse', asyncRoute(async (req, res) => {
  const draft = await ledger.parseText(req.body.text, { useAI: req.body.useAI !== false });
  res.json({ ...draft, candidates: draft.items.map(item => ({
    ...item, note: item.evidence, needsClarification: item.status !== 'valid'
  })), message: draft.parserMessage });
}));
router.post('/batches/manual', (req, res) => res.status(201).json(ledger.createManualBatch(req.body)));
router.get('/batches/:id', (req, res) => res.json(ledger.getBatch(req.params.id)));
router.patch('/batches/:id', (req, res) => res.json(ledger.updateBatch(req.params.id, req.body)));
router.post('/batches/:id/commit', (req, res) => res.json(ledger.commitBatch(req.params.id, req.body)));

function validateEntry({ amountCents, categoryId, date, note }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) fail(400,'请输入有效金额');
  if (categoryId !== 'uncategorized' && !CATEGORY_MAP.has(categoryId)) fail(400,'请选择分类');
  if (!isReasonableDate(date)) fail(400,'日期必须有效且不晚于明天');
  if (typeof note !== 'string' || note.length > 120) fail(400,'备注最多 120 字');
}

router.get('/transactions', (req, res) => {
  const month = req.query.month ?? currentMonth();
  const items = ledger.listTransactions(month).filter(item => !req.query.categoryId || item.categoryId === req.query.categoryId);
  res.json({ month, items, totalCents: items.reduce((sum,row) => sum + row.amountCents, 0) });
});

router.post('/transactions', (req, res) => {
  const entry = { note: '', ...req.body };
  validateEntry(entry);
  const { transactionId, committedAt } = inTransaction(db, () => ledger.insertManualEntry(entry));
  res.status(201).json({ ...entry, id: transactionId, updatedAt: committedAt, createdAt: committedAt,
    source: 'manual', categoryName: CATEGORY_MAP.get(entry.categoryId)?.name ?? '未分类' });
});

router.post('/offline/manual-entries', (req, res) => {
  const { operationId, amountCents, categoryId, date, note = '' } = req.body ?? {};
  if (typeof operationId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(operationId)) {
    throw new HttpError(400, 'INVALID_OPERATION_ID', 'operationId 必须是有效的 UUID');
  }
  const entry = { amountCents, categoryId, date, note };
  validateEntry(entry);
  if (!CATEGORY_MAP.has(categoryId)) fail(400, '请选择分类');
  res.json(ledger.syncOfflineEntry(operationId, entry));
});

function recalculate(dates, eventId) {
  for (const month of new Set(dates.map(date => date.slice(0,7)))) {
    ledger.createAlertEvents(ledger.getSummary(month),eventId,null);
  }
}

function changeTransaction(id, body, remove) {
  return inTransaction(db, () => {
    const old = db.prepare('SELECT * FROM transactions WHERE id=? AND deleted_at IS NULL').get(id);
    if (!old) fail(404,'流水不存在');
    if (body.updatedAt !== undefined && body.updatedAt !== old.updated_at) fail(409,'流水已变化，请刷新后重试');
    const next = { amountCents: old.amount_cents, categoryId: old.category_id, date: old.date, note: old.note ?? '', ...body };
    validateEntry(next);
    const stamp = new Date(Math.max(Date.now(), Date.parse(old.updated_at) + 1)).toISOString();
    db.prepare('UPDATE transactions SET amount_cents=?, category_id=?, date=?, note=?, deleted_at=?, updated_at=? WHERE id=?')
      .run(next.amountCents,next.categoryId,next.date,next.note,remove ? stamp : null,stamp,id);
    const token = randomUUID();
    const expires = Date.now()+5000;
    db.prepare('INSERT INTO undo_actions VALUES(?,?,?,?,?)').run(token,id,JSON.stringify(old),stamp,expires);
    recalculate([old.date,next.date],token);
    return { ...next,id,ok:true,updatedAt:stamp,undoToken:token,undoUntil:expires };
  });
}
router.put('/transactions/:id', (req,res) => res.json(changeTransaction(Number(req.params.id),req.body,false)));
router.delete('/transactions/:id', (req,res) => res.json(changeTransaction(Number(req.params.id),req.body ?? {},true)));
router.post('/undo/:token', (req,res) => res.json(inTransaction(db, () => {
  const action = db.prepare('SELECT * FROM undo_actions WHERE token=?').get(req.params.token);
  if (!action || action.expires < Date.now()) fail(410,'撤销时间已过');
  const old = JSON.parse(action.snapshot);
  const current = db.prepare('SELECT * FROM transactions WHERE id=?').get(old.id);
  if (current?.updated_at !== action.expected_stamp) fail(409,'流水已再次修改，无法撤销');
  const stamp = new Date(Math.max(Date.now(), Date.parse(current.updated_at)+1)).toISOString();
  db.prepare('UPDATE transactions SET amount_cents=?,category_id=?,date=?,note=?,deleted_at=NULL,updated_at=? WHERE id=?')
    .run(old.amount_cents,old.category_id,old.date,old.note,stamp,old.id);
  db.prepare('DELETE FROM undo_actions WHERE token=?').run(action.token);
  recalculate([old.date,current.date],'undo:'+action.token);
  return { ok:true,id:old.id };
})));

function anomalies(month, categories) {
  const rows = db.prepare(`SELECT t.id,t.category_id,t.amount_cents,t.date,
    (SELECT SUM(h.amount_cents) FROM transactions h WHERE h.category_id=t.category_id AND h.deleted_at IS NULL
      AND h.date >= date(t.date,'-90 days') AND h.date<t.date) AS history,
    (SELECT COUNT(*) FROM transactions h WHERE h.category_id=t.category_id AND h.deleted_at IS NULL AND h.date BETWEEN date(t.date,'-1 day') AND t.date
      AND h.created_at BETWEEN strftime('%Y-%m-%dT%H:%M:%fZ',t.created_at,'-1 day') AND t.created_at AND h.id<=t.id) AS frequency,
    (SELECT SUM(h.amount_cents) FROM transactions h WHERE h.category_id=t.category_id AND h.deleted_at IS NULL AND h.date BETWEEN date(t.date,'-1 day') AND t.date
      AND h.created_at BETWEEN strftime('%Y-%m-%dT%H:%M:%fZ',t.created_at,'-1 day') AND t.created_at AND h.id<=t.id) AS day_total
    FROM transactions t WHERE t.deleted_at IS NULL AND substr(t.date,1,7)=? ORDER BY t.date DESC,t.id DESC`).all(month);
  return rows.flatMap(row => {
    const cat = categories.find(c => c.id === row.category_id);
    if (!cat) return [];
    const large = row.history > 0 && row.amount_cents * 90 >= 3 * row.history;
    const frequent = row.frequency >= 5 && cat.budgetCents > 0 && row.day_total * 100 >= 15 * cat.budgetCents;
    return large || frequent ? [{ transactionId:row.id, categoryId:cat.id,
      message:cat.name + ' · ' + (large ? '单笔达到此前 90 天日均的 3 倍' : '24 小时内至少 5 笔，合计达到分类预算的 15%') }] : [];
  }).slice(0,8);
}

router.get('/summary', (req,res) => {
  const month = req.query.month ?? currentMonth();
  const s = ledger.getSummary(month);
  const daysLeft = daysLeftInMonth(month);
  const categories = s.categories.map(c => ({...c,categoryId:c.id}));
  const alerts = db.prepare(`SELECT * FROM alert_events WHERE month=? AND read_at IS NULL ORDER BY threshold DESC,id DESC`).all(month)
    .filter(a => { const c=categories.find(c => c.id===a.category_id); return c?.budgetCents>0 && c.spentCents*100 >= c.budgetCents*a.threshold; })
    .map(a => { const c=categories.find(c=>c.id===a.category_id); return { ...c,id:a.id,threshold:a.threshold,
      overCents:Math.max(0,-c.remainingCents), message:c.name+'预算达到 '+a.threshold+'%', cause:a.source_event_id }; });
  res.json({ ...s, categories, alerts, hasBudget:ledger.getBudget(month).exists,totalUsage:s.usage,totalStatus:s.status,daysLeft,
    dailyAvailableCents:daysLeft ? Math.max(0,Math.floor(s.remainingCents/daysLeft)) : null, anomalies:anomalies(month,categories) });
});
router.post('/alerts/:id/read', (req,res) => {
  db.prepare('UPDATE alert_events SET read_at=COALESCE(read_at,?) WHERE id=?').run(new Date().toISOString(),Number(req.params.id));
  res.json({ok:true});
});
