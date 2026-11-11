const BASE = '/api';

async function request(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });

  const isJson = response.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await response.json() : null;

  if (!response.ok) {
    throw new Error(data?.error || `请求失败（${response.status}）`);
  }
  return data;
}

export const api = {
  getCategories: () => request('/categories'),

  getBudget: (month) => request(`/budget?month=${month}`),
  saveBudget: (payload) =>
    request('/budget', { method: 'PUT', body: JSON.stringify(payload) }),
  suggestBudget: (totalCents) =>
    request('/budget/suggest', { method: 'POST', body: JSON.stringify({ totalCents }) }),

  getSummary: (month) => request(`/summary?month=${month}`),

  getTransactions: (month, categoryId) =>
    request(
      `/transactions?month=${month}${categoryId ? `&categoryId=${categoryId}` : ''}`
    ),
  addTransaction: (payload) =>
    request('/transactions', { method: 'POST', body: JSON.stringify(payload) }),
  updateTransaction: (id, payload) =>
    request(`/transactions/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteTransaction: (id) => request(`/transactions/${id}`, { method: 'DELETE' }),

  parseText: (text) => request('/parse', { method: 'POST', body: JSON.stringify({ text }) })
};
