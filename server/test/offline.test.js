import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'smartbudget-offline-'));
process.env.SMARTBUDGET_DB = join(dir, 'test.db');
const { db } = await import('../src/db.js');
const { router } = await import('../src/routes.js');
let server, url;
before(async () => {
  const app = express();
  app.use('/api', express.json(), router);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message, code: err.code }));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  url = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(async () => {
  await new Promise(resolve => server.close(resolve));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(path, method = 'GET', data, status = 200) {
  const res = await fetch(url + path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  const body = await res.json();
  assert.equal(res.status, status, JSON.stringify(body));
  return body;
}
const sync = (data, status) => call('/offline/manual-entries', 'POST', data, status);
const entry = date => ({ operationId: randomUUID(), amountCents: 2500, categoryId: 'food', date, note: '午饭' });
const count = table => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;

test('离线手动入账返回完整回执，重复补交及删除后重试不再写入，支持撤销', async () => {
  const data = entry('2024-01-02');
  const first = await sync(data);
  assert.ok(Number.isInteger(first.transactionId));
  assert.equal(new Date(first.committedAt).toISOString(), first.committedAt);
  assert.deepEqual(first, {
    operationId: data.operationId, status: 'committed', transactionId: first.transactionId,
    transactionCount: 1, totalCents: 2500, committedAt: first.committedAt, newAlerts: [], idempotentReplay: false
  });
  const replay = { ...first, idempotentReplay: true };
  assert.deepEqual(await sync(data), replay);
  const list = () => call('/transactions?month=2024-01');
  const { items } = await list();
  assert.equal(items.length, 1);
  const [row] = items;
  assert.equal(row.id, first.transactionId);
  assert.equal(row.source, 'manual');
  assert.equal(row.batchId, null);
  assert.equal(count('entry_batches'), 0);
  for (const key of ['amountCents', 'categoryId', 'date', 'note']) assert.equal(row[key], data[key]);
  const removed = await call('/transactions/' + row.id, 'DELETE', { updatedAt: row.updatedAt });
  assert.deepEqual(await sync(data), replay);
  assert.equal((await list()).items.length, 0);
  await call('/undo/' + removed.undoToken, 'POST', {});
  assert.equal((await list()).items[0].id, row.id);
});

test('相同编号更改金额、分类、日期或备注均为 409，原流水和回执保留', async () => {
  const data = entry('2024-02-01');
  const first = await sync(data);
  const original = await call('/transactions?month=2024-02');
  for (const change of [{ amountCents: 1 }, { date: '2024-02-02' }, { categoryId: 'other' }, { note: '' }]) {
    const result = await sync({ ...data, ...change }, 409);
    assert.equal(result.code, 'IDEMPOTENCY_MISMATCH');
    assert.ok(result.error);
  }
  assert.deepEqual(await call('/transactions?month=2024-02'), original);
  assert.deepEqual(await sync(data), { ...first, idempotentReplay: true });
});

test('非法请求不写流水或回执，修正后可使用原编号', async () => {
  const data = entry('2024-03-01');
  const totals = () => [count('transactions'), count('offline_manual_entries'), count('alert_events')];
  const initial = totals();
  for (const change of [
    { operationId: undefined }, { operationId: 'abc' }, { operationId: 12 },
    { amountCents: 0 }, { amountCents: -1 }, { amountCents: 1.5 }, { amountCents: '2500' },
    { amountCents: 100000001 }, { categoryId: 'bad' }, { categoryId: 'uncategorized' },
    { date: '2024-02-30' }, { date: '2999-01-01' }, { note: '长'.repeat(121) }, { note: null }
  ]) {
    const result = await sync({ ...data, ...change }, 400);
    assert.ok(result.error && result.code);
  }
  assert.deepEqual(totals(), initial);
  assert.equal((await sync(data)).idempotentReplay, false);
});

test('并发补交仅入账一次，缺省备注等价于空字符串，不同编号可记同样金额', async () => {
  const data = entry('2024-04-30');
  delete data.note;
  const results = await Promise.all(Array.from({ length: 10 }, () => sync(data)));
  assert.equal(results.filter(r => !r.idempotentReplay).length, 1);
  assert.equal(new Set(results.map(r => r.transactionId)).size, 1);
  assert.equal((await sync({ note: '', ...data })).idempotentReplay, true);
  const { items } = await call('/transactions?month=2024-04');
  assert.equal(items.length, 1);
  assert.equal(items[0].note, '');
  assert.notEqual((await sync({ ...data, operationId: randomUUID() })).transactionId, items[0].id);
});

test('回执写入故障回滚流水及告警，恢复后仅重算一次所属月份', async () => {
  const data = entry('2024-05-15');
  const { categories } = await call('/budget/suggest', 'POST', { totalCents: 10000, useAI: false });
  await call('/budget', 'PUT', { month: '2024-05', totalCents: 10000, expectedVersion: 0, categories });
  const summary = () => call('/summary?month=2024-05');
  const initial = await summary();
  db.exec("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON offline_manual_entries BEGIN SELECT RAISE(ABORT,'rollback'); END");
  try { await sync(data, 500); } finally { db.exec('DROP TRIGGER fail_receipt'); }
  assert.deepEqual(await summary(), initial);
  const first = await sync(data);
  assert.equal(first.idempotentReplay, false);
  assert.deepEqual(first.newAlerts.map(a => a.threshold), [80]);
  const afterSync = await summary();
  assert.equal(afterSync.totalSpentCents, 2500);
  assert.equal(afterSync.transactionCount, 1);
  assert.equal(afterSync.alerts.length, 1);
  assert.deepEqual(await sync(data), { ...first, idempotentReplay: true });
  assert.deepEqual(await summary(), afterSync);
});

test('新进程重新打开同一 SQLite 账本仍能回放原回执', async () => {
  const data = entry('2024-06-15');
  const first = await sync(data);
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { db, cleanup } from './db.js';
    import { LedgerService } from './service.js';
    cleanup();
    const { operationId, ...entry } = JSON.parse(process.argv[1]);
    console.log(JSON.stringify(new LedgerService(db).syncOfflineEntry(operationId, entry)));
    db.close();
  `, JSON.stringify(data)], { cwd: new URL('../src/', import.meta.url), encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), { ...first, idempotentReplay: true });
  assert.equal((await call('/transactions?month=2024-06')).items.length, 1);
});
