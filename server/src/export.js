import { CATEGORY_MAP } from './categories.js';
import { inTransaction } from './db.js';
import { nowIso } from './domain.js';

function readLedger(db) {
  const exportedAt = nowIso();
  const transactions = db.prepare('SELECT id, batch_id, item_id, amount_cents, category_id, date, note, source, created_at, updated_at, deleted_at FROM transactions ORDER BY date, id').all().map(row => ({
    id: row.id,
    batchId: row.batch_id,
    itemId: row.item_id,
    amountCents: row.amount_cents,
    categoryId: row.category_id,
    categoryName: CATEGORY_MAP.get(row.category_id)?.name ?? row.category_id,
    date: row.date,
    note: row.note ?? '',
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at
  }));
  const budgets = db.prepare('SELECT * FROM budgets ORDER BY month').all().map(budget => ({
    month: budget.month,
    totalCents: budget.total_cents,
    source: budget.source,
    version: budget.version,
    createdAt: budget.created_at,
    updatedAt: budget.updated_at,
    categories: db.prepare('SELECT category_id, amount_cents FROM budget_categories WHERE budget_id = ? ORDER BY category_id').all(budget.id).map(row => ({
      categoryId: row.category_id,
      categoryName: CATEGORY_MAP.get(row.category_id)?.name ?? row.category_id,
      amountCents: row.amount_cents
    }))
  }));
  const budgetHistory = db.prepare('SELECT month, version, snapshot FROM budget_history ORDER BY month, version')
    .all().map(row => ({ month: row.month, version: row.version, budget: JSON.parse(row.snapshot) }));
  const alerts = db.prepare('SELECT id, month, category_id, threshold, source_event_id, batch_id, created_at, read_at FROM alert_events ORDER BY id').all().map(row => ({
    id: row.id,
    month: row.month,
    categoryId: row.category_id,
    categoryName: CATEGORY_MAP.get(row.category_id)?.name ?? row.category_id,
    threshold: row.threshold,
    sourceEventId: row.source_event_id,
    batchId: row.batch_id,
    createdAt: row.created_at,
    readAt: row.read_at
  }));
  const recordCounts = {
    transactions: transactions.length,
    budgets: budgets.length,
    budgetHistory: budgetHistory.length,
    alerts: alerts.length
  };
  return { exportedAt, recordCounts, budgets, budgetHistory, transactions, alerts };
}

function auditExport(db, exportedAt, format, recordCounts) {
  inTransaction(db, () => {
    db.prepare('INSERT INTO export_audit(exported_at, format, record_counts) VALUES (?, ?, ?)')
      .run(exportedAt, format, JSON.stringify(recordCounts));
  });
}

export function exportLedger(db) {
  const ledger = readLedger(db);
  auditExport(db, ledger.exportedAt, 'json', ledger.recordCounts);
  return {
    schemaVersion: 1,
    exportedAt: ledger.exportedAt,
    scope: '当前单用户原型的完整本地账本。当前版本没有账号与多用户数据隔离。',
    recordCounts: ledger.recordCounts,
    budgets: ledger.budgets,
    budgetHistory: ledger.budgetHistory,
    transactions: ledger.transactions,
    alerts: ledger.alerts
  };
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function exportTransactionsCsv(db) {
  const ledger = readLedger(db);
  const fields = [
    ['id','流水编号'],
    ['batchId','批次编号'],
    ['itemId','批次条目'],
    ['date','日期'],
    ['amountCents','金额（分）'],
    ['categoryId','分类编号'],
    ['categoryName','分类'],
    ['note','备注'],
    ['source','录入来源'],
    ['createdAt','创建时间'],
    ['updatedAt','更新时间'],
    ['deletedAt','删除时间']
  ];
  const rows = [
    fields.map(([,label]) => csvCell(label)).join(','),
    ...ledger.transactions.map(item => fields.map(([key]) => csvCell(item[key])).join(','))
  ];
  auditExport(db, ledger.exportedAt, 'csv', { transactions: ledger.transactions.length });
  return {
    exportedAt: ledger.exportedAt,
    content: '\uFEFF' + rows.join('\r\n') + '\r\n',
    recordCount: ledger.transactions.length
  };
}
