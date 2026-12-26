const BASE = '/api';
const REQUEST_TIMEOUT_MS = 10000;

async function request(path, options = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
      signal: options.signal ?? controller.signal
    });
  } catch (cause) {
    // 统一转成中文网络错误并保留“无 status”的特征，离线队列据此保留 pending 重试。
    const error = new Error(timedOut ? '请求超时，请检查网络后重试' : '网络连接失败，请检查网络后重试');
    error.cause = cause;
    throw error;
  } finally {
    clearTimeout(timer);
  }

  const isJson = response.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await response.json() : null;

  if (!response.ok) {
    const error = new Error(data?.error || `请求失败（${response.status}）`);
    error.status = response.status;
    if (data?.code) error.code = data.code;
    throw error;
  }
  return data;
}

export const api = {
  getCategories: () => request('/categories'),

  getBudget: (month) => request(`/budget?month=${month}`),
  saveBudget: (payload) =>
    request('/budget', { method: 'PUT', body: JSON.stringify(payload) }),
  suggestBudget: (totalCents) =>
    request('/budget/suggest', { method: 'POST', body: JSON.stringify({ totalCents, useAI: localStorage.getItem('smartbudget.ai') !== 'off' }) }),

  getSummary: async (month) => {
    const key = 'smartbudget.summary.'+month;
    try {
      const summary = await request('/summary?month='+month);
      localStorage.setItem(key,JSON.stringify({at:Date.now(),summary}));
      return summary;
    } catch (error) {
      if (error.status) throw error;
      try {
        const saved = JSON.parse(localStorage.getItem(key) || 'null');
        if (saved?.summary) return { ...saved.summary, cachedAt: saved.at };
      } catch {
        // 缓存损坏时回退到原始网络错误，不把 JSON 解析异常暴露给页面。
      }
      throw error;
    }
  },

  getTransactions: (month, categoryId) =>
    request(
      `/transactions?month=${month}${categoryId ? `&categoryId=${categoryId}` : ''}`
    ),
  addTransaction: (payload) =>
    request('/transactions', { method: 'POST', body: JSON.stringify(payload) }),
  updateTransaction: (id, payload) =>
    request(`/transactions/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteTransaction: (id, updatedAt) => request(`/transactions/${id}`, { method: 'DELETE', body: JSON.stringify({updatedAt}) }),

  undo: token => request('/undo/'+token, {method:'POST'}),
  readAlert: id => request('/alerts/'+id+'/read', {method:'POST'}),
  parseText: (text,useAI) => request('/parse', {method:'POST',body:JSON.stringify({text,useAI})}),
  manual: entry => request('/batches/manual', {method:'POST',body:JSON.stringify(entry)}),
  updateBatch: (id,body) => request('/batches/'+id,{method:'PATCH',body:JSON.stringify(body)}),
  commit: (id,body) => request('/batches/'+id+'/commit',{method:'POST',body:JSON.stringify(body)}),
  syncOfflineManual: (entry) => request('/offline/manual-entries', { method: 'POST', body: JSON.stringify(entry) })
};
