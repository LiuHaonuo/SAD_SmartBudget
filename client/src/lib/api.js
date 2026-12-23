const BASE = '/api';

async function request(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });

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
      const saved = JSON.parse(localStorage.getItem(key) || 'null');
      if (error.status || !saved) throw error;
      return {...saved.summary,cachedAt:saved.at};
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
