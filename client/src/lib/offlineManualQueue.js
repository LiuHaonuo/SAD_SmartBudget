import { api } from './api';

const STORAGE_KEY = 'smartbudget.offlineManual.v1';
let lastSyncNotice = null;

function tomorrowInShanghai() {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function isValidOfflineDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime())
    && parsed.toISOString().slice(0, 10) === value
    && value <= tomorrowInShanghai();
}

export function consumeOfflineSyncNotice() {
  const notice = lastSyncNotice;
  lastSyncNotice = null;
  return notice;
}

function createOperationId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function readQueue() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        if (!item || !item.operationId) return null;
        return {
          operationId: String(item.operationId),
          amountCents: Number(item.amountCents) || 0,
          categoryId: String(item.categoryId || ''),
          date: String(item.date || ''),
          note: String(item.note || ''),
          createdAt: Number(item.createdAt) || Date.now(),
          status: item.status === 'failed' ? 'failed' : 'pending',
          attempts: Number(item.attempts) || 0,
          lastError: String(item.lastError || ''),
          lastAttemptAt: Number(item.lastAttemptAt) || 0
        };
      })
      .filter(Boolean);
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return [];
  }
}

function writeQueue(list) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

function updateRecord(operationId, updater) {
  const list = readQueue().map((item) =>
    item.operationId === operationId ? updater(item) : item
  );
  writeQueue(list);
}

function notifyQueueChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('offline-manual-change'));
  }
}

function notifySynced() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('budget-sync'));
  }
}

export function getOfflineManualQueue() {
  return readQueue().sort((a, b) => a.createdAt - b.createdAt);
}

export function getOfflineManualSummary() {
  const items = getOfflineManualQueue();
  const pending = items.filter((item) => item.status === 'pending');
  const failed = items.filter((item) => item.status === 'failed');
  return {
    items,
    pendingCount: pending.length,
    pendingTotalCents: pending.reduce((sum, item) => sum + item.amountCents, 0),
    failedCount: failed.length
  };
}

export function enqueueOfflineManual({ amountCents, categoryId, date, note = '' }) {
  const cents = Number(amountCents);
  if (!Number.isInteger(cents) || cents < 1 || cents > 100000000) {
    throw new Error('请输入 0.01 到 1,000,000.00 之间的有效金额');
  }
  if (!categoryId) throw new Error('请选择分类');
  if (!date) throw new Error('请选择日期');
  if (!isValidOfflineDate(String(date))) {
    throw new Error('日期必须有效且不晚于明天，请修正后再保存');
  }

  const entry = {
    operationId: createOperationId(),
    amountCents: cents,
    categoryId: String(categoryId),
    date: String(date),
    note: String(note || '').trim().slice(0, 120),
    createdAt: Date.now(),
    status: 'pending',
    attempts: 0,
    lastError: '',
    lastAttemptAt: 0
  };

  const list = readQueue();
  list.push(entry);
  writeQueue(list);
  notifyQueueChange();
  return entry;
}

export function removeOfflineManualRecord(operationId) {
  const list = readQueue().filter((item) => item.operationId !== operationId);
  writeQueue(list);
  notifyQueueChange();
}

let activeSync = null;
let retryTimer = null;

function scheduleNextSync() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const pending = getOfflineManualQueue().filter((item) => item.status === 'pending');
  if (pending.length === 0) return;
  // 只按队首 pending 计算退避：前序记录仍在退避时不能越过它先提交后续记录。
  const head = pending[0];
  const now = Date.now();
  let delay = 0;
  if (head.attempts > 0 && head.lastAttemptAt > 0) {
    const backoffMs = Math.min(30000, 1000 * Math.pow(2, Math.min(head.attempts - 1, 5)));
    delay = Math.max(0, backoffMs - (now - head.lastAttemptAt));
  }
  retryTimer = setTimeout(() => {
    retryTimer = null;
    syncOfflineManualQueue({ auto: true }).catch(() => {});
  }, delay);
}

export function syncOfflineManualQueue(options = {}) {
  if (activeSync) return activeSync;
  activeSync = runSync(options).finally(() => {
    activeSync = null;
    scheduleNextSync();
  });
  return activeSync;
}

async function runSync({ force = false, auto = false } = {}) {
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const initialSummary = getOfflineManualSummary();

  if (auto && isOffline) {
    return {
      syncedCount: 0,
      totalCents: 0,
      alerts: [],
      pendingCount: initialSummary.pendingCount,
      failedCount: initialSummary.failedCount,
      skippedOffline: true
    };
  }

  const initial = getOfflineManualQueue();
  let syncedCount = 0;
  let totalCents = 0;
  const alerts = [];
  let blockingError = null;

  for (const entry of initial) {
    const current = readQueue().find((item) => item.operationId === entry.operationId);
    if (!current || current.status !== 'pending') continue;

    if (!force && current.attempts > 0 && current.lastAttemptAt > 0) {
      const backoffMs = Math.min(30000, 1000 * Math.pow(2, Math.min(current.attempts - 1, 5)));
      if (Date.now() - current.lastAttemptAt < backoffMs) {
        // 保持“按保存顺序发送”：队首仍在退避时，后续 pending 不得抢先提交。
        break;
      }
    }

    try {
      const receipt = await api.syncOfflineManual({
        operationId: current.operationId,
        amountCents: current.amountCents,
        categoryId: current.categoryId,
        date: current.date,
        note: current.note
      });

      if (receipt && receipt.status === 'committed') {
        const remaining = readQueue().filter((item) => item.operationId !== current.operationId);
        writeQueue(remaining);
        syncedCount += 1;
        totalCents += Number(receipt.totalCents) || current.amountCents;
        if (!receipt.idempotentReplay && Array.isArray(receipt.newAlerts)) {
          alerts.push(...receipt.newAlerts);
        }
        notifyQueueChange();
      } else {
        updateRecord(current.operationId, (item) => ({
          ...item,
          status: 'pending',
          attempts: (item.attempts || 0) + 1,
          lastError: '服务端未返回已入账状态',
          lastAttemptAt: Date.now()
        }));
        notifyQueueChange();
      }
    } catch (err) {
      const status = err && err.status;
      const permanent =
        typeof status === 'number' &&
        status >= 400 &&
        status < 500 &&
        status !== 408 &&
        status !== 429;

      if (permanent) {
        updateRecord(current.operationId, (item) => ({
          ...item,
          status: 'failed',
          lastError: err.message || '校验失败，请核对后重新录入',
          lastAttemptAt: Date.now()
        }));
        notifyQueueChange();
        continue;
      }

      updateRecord(current.operationId, (item) => ({
        ...item,
        status: 'pending',
        attempts: (item.attempts || 0) + 1,
        lastError: err.message || '网络异常，稍后自动重试',
        lastAttemptAt: Date.now()
      }));
      notifyQueueChange();
      blockingError = err;
      break;
    }
  }

  const summary = getOfflineManualSummary();
  const result = {
    syncedCount,
    totalCents,
    alerts,
    pendingCount: summary.pendingCount,
    failedCount: summary.failedCount
  };

  if (syncedCount > 0) {
    // 自动同步也要把结果（尤其首次生成的告警）通知到当前页面，并保留到下次进入记账页查看。
    lastSyncNotice = result;
    notifySynced();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('offline-manual-sync', { detail: result }));
    }
  }

  if (blockingError) {
    const error = new Error(blockingError.message || '网络尚未恢复，待同步记录已保留。');
    error.status = blockingError.status;
    error.code = blockingError.code;
    error.partial = { syncedCount, totalCents, alerts };
    throw error;
  }

  return result;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    syncOfflineManualQueue({ auto: true }).catch(() => {});
  });
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    syncOfflineManualQueue({ auto: true }).catch(() => {});
  }
}