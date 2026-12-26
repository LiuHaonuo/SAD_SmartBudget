import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

import { fileURLToPath } from 'node:url';
const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
const filename = process.env.SMARTBUDGET_DB || path.join(dataDir, 'smartbudget.db');
if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });

export const db = new DatabaseSync(filename);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL UNIQUE,
    total_cents INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS budget_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    budget_id INTEGER NOT NULL,
    category_id TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    UNIQUE (budget_id, category_id),
    FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    amount_cents INTEGER NOT NULL,
    category_id TEXT NOT NULL,
    date TEXT NOT NULL,
    note TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_month ON transactions (date);
  CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions (category_id);

  CREATE TABLE IF NOT EXISTS offline_manual_entries (
    operation_id TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
    request_hash TEXT NOT NULL,
    result_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS alert_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL,
    category_id TEXT NOT NULL,
    threshold INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (month, category_id, threshold)
  );

  CREATE TABLE IF NOT EXISTS export_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    exported_at TEXT NOT NULL,
    format TEXT NOT NULL DEFAULT 'json',
    record_counts TEXT NOT NULL
  );
`);
export function inTransaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = operation();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

inTransaction(db, () => {
  const columns = db.prepare('PRAGMA table_info(transactions)').all().map(c => c.name);
  if (!columns.includes('batch_id')) db.exec('ALTER TABLE transactions ADD COLUMN batch_id TEXT');
  if (!columns.includes('item_id')) db.exec('ALTER TABLE transactions ADD COLUMN item_id INTEGER');
  const exportColumns = db.prepare('PRAGMA table_info(export_audit)').all().map(c => c.name);
  if (!exportColumns.includes('format')) db.exec("ALTER TABLE export_audit ADD COLUMN format TEXT NOT NULL DEFAULT 'json'");
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_batch_item ON transactions(batch_id,item_id);
    CREATE TABLE IF NOT EXISTS undo_actions(
      token TEXT PRIMARY KEY, txn_id INTEGER NOT NULL, snapshot TEXT NOT NULL,
      expected_stamp TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS budget_history(
      month TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(month,version)
    );
    CREATE TABLE IF NOT EXISTS entry_batches (
      id TEXT PRIMARY KEY,
      input_hash TEXT NOT NULL,
      confirm_token_hash TEXT NOT NULL,
      candidate_version INTEGER NOT NULL DEFAULT 1 CHECK (candidate_version > 0),
      source TEXT NOT NULL CHECK (source IN ('rule', 'llm', 'manual')),
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'committed')),
      result_json TEXT,
      parser_message TEXT,
      llm_status TEXT NOT NULL DEFAULT 'skipped' CHECK (llm_status IN ('skipped', 'used', 'failed')),
      inject_failure INTEGER NOT NULL DEFAULT 0 CHECK (inject_failure IN (0, 1)),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      committed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS entry_items (
      batch_id TEXT NOT NULL,
      item_id INTEGER NOT NULL,
      amount_cents INTEGER CHECK (amount_cents IS NULL OR (amount_cents > 0 AND amount_cents <= 100000000)),
      category_id TEXT,
      date TEXT NOT NULL,
      evidence TEXT NOT NULL,
      note TEXT,
      confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
      status TEXT NOT NULL CHECK (status IN ('valid', 'needs_info', 'saved')),
      reason TEXT,
      PRIMARY KEY (batch_id, item_id),
      FOREIGN KEY (batch_id) REFERENCES entry_batches(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS alert_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month TEXT NOT NULL,
      category_id TEXT NOT NULL,
      threshold INTEGER NOT NULL CHECK (threshold IN (80, 90, 100)),
      process_key TEXT NOT NULL UNIQUE,
      alert_key TEXT NOT NULL UNIQUE,
      source_event_id TEXT NOT NULL,
      batch_id TEXT,
      created_at TEXT NOT NULL,
      read_at TEXT,
      FOREIGN KEY (batch_id) REFERENCES entry_batches(id)
    );

    CREATE INDEX IF NOT EXISTS idx_alerts_month ON alert_events(month, category_id);

    INSERT OR IGNORE INTO alert_events(month,category_id,threshold,process_key,alert_key,source_event_id,created_at)
    SELECT month,category_id,threshold,'legacy:'||id,month||':'||category_id||':'||threshold,'legacy:'||id,created_at
    FROM alert_log;
  `);
  // 旧库升级：手动候选的真实备注单列保存，不再把校验证据（含金额）当作交易备注。
  const itemColumns = db.prepare('PRAGMA table_info(entry_items)').all().map(c => c.name);
  if (!itemColumns.includes('note')) db.exec('ALTER TABLE entry_items ADD COLUMN note TEXT');
});
export function cleanup() {
  inTransaction(db, () => {
    db.prepare('DELETE FROM undo_actions WHERE expires < ?').run(Date.now());
    db.prepare("DELETE FROM transactions WHERE deleted_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')").run();
    db.prepare("DELETE FROM entry_batches WHERE status='draft' AND expires_at <= ?").run(new Date().toISOString());
  });
}
