import { api } from './api';

const prefix = 'smartbudget.confirm.';

const queued = () =>
  Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .map((k) => {
      try {
        const value = JSON.parse(localStorage.getItem(k));
        return value && value.id ? value : null;
      } catch {
        localStorage.removeItem(k);
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.at - b.at);

export const pendingCount = () => queued().length;

function changed() {
  window.dispatchEvent(new Event('budget-sync'));
}

async function send(entry) {
  const key = prefix + entry.id;
  try {
    const receipt = await api.commit(entry.id, entry.body);
    localStorage.removeItem(key);
    changed();
    return receipt;
  } catch (error) {
    if (error.status && error.status < 500) {
      localStorage.removeItem(key);
      localStorage.setItem('smartbudget.syncError', error.message);
      changed();
      throw error;
    }
    return null;
  }
}

export async function submitConfirmed(id, body) {
  const entry = { id, body, at: Date.now() };
  localStorage.setItem(prefix + id, JSON.stringify(entry));
  return send(entry);
}

let syncing;

export function retryPending() {
  if (!syncing) {
    syncing = (async () => {
      let networkBlocked = false;
      let firstError = null;

      for (const entry of queued()) {
        try {
          const receipt = await send(entry);
          if (!receipt) {
            networkBlocked = true;
            break;
          }
        } catch (error) {
          if (!firstError) firstError = error;
        }
      }

      if (networkBlocked) {
        throw new Error('网络尚未恢复，确认请求已保留。');
      }
      if (firstError) {
        throw firstError;
      }
    })().finally(() => {
      syncing = null;
    });
  }
  return syncing;
}

window.addEventListener('online', () => retryPending().catch(() => {}));
retryPending().catch(() => {});