import { api } from './api';

const prefix = 'smartbudget.confirm.';
const queued = () => Object.keys(localStorage).filter(k => k.startsWith(prefix)).map(k => JSON.parse(localStorage.getItem(k))).sort((a,b) => a.at-b.at);
export const pendingCount = () => queued().length;
function changed() { window.dispatchEvent(new Event('budget-sync')); }
async function send(entry) {
  const key = prefix + entry.id;
  try {
    const receipt = await api.commit(entry.id,entry.body);
    localStorage.removeItem(key);
    changed();
    return receipt;
  } catch (error) {
    if (error.status && error.status<500) {
      localStorage.removeItem(key);
      localStorage.setItem('smartbudget.syncError',error.message);
      changed();
      throw error;
    }
    return null;
  }
}
export async function submitConfirmed(id,body) {
  const entry = { id,body,at:Date.now() };
  localStorage.setItem(prefix+id,JSON.stringify(entry));
  return send(entry);
}
let syncing;
export function retryPending() {
  if (!syncing) syncing = (async () => {
    for (const entry of queued()) {
      if (!await send(entry)) throw new Error('网络尚未恢复，确认请求已保留。');
    }
  })().finally(() => { syncing=null; });
  return syncing;
}
window.addEventListener('online',() => retryPending().catch(() => {}));
retryPending().catch(() => {});
