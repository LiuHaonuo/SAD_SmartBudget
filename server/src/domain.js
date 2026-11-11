import { CATEGORIES, CATEGORY_MAP } from './categories.js';

export function nowIso() {
  return new Date().toISOString();
}

// 归属月统一按 Asia/Shanghai（BR-03）
export function shanghaiToday() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function currentMonth() {
  return shanghaiToday().slice(0, 7);
}

export function isValidMonth(month) {
  return typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

export function isValidDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function daysInMonth(month) {
  const [year, mon] = month.split('-').map(Number);
  return new Date(Date.UTC(year, mon, 0)).getUTCDate();
}

export function daysLeftInMonth(month) {
  const today = shanghaiToday();
  const todayMonth = today.slice(0, 7);
  if (month < todayMonth) return 0;
  if (month > todayMonth) return daysInMonth(month);
  return daysInMonth(month) - Number(today.slice(8, 10)) + 1;
}

export function usageStatus(usage) {
  if (usage === null) return 'na';
  if (usage >= 1) return 'danger';
  if (usage >= 0.9) return 'orange';
  if (usage >= 0.8) return 'warning';
  return 'safe';
}

export function alertThreshold(usage) {
  if (usage === null) return 0;
  if (usage >= 1) return 100;
  if (usage >= 0.9) return 90;
  if (usage >= 0.8) return 80;
  return 0;
}

// 最大余数法分配，保证合计严格等于总额（服务端确定性算术，不交给模型）
export function allocate(totalCents, ratios) {
  const entries = CATEGORIES.map((c) => {
    const exact = totalCents * (ratios[c.id] ?? 0);
    return { id: c.id, exact, amount: Math.floor(exact) };
  });

  let remainder = totalCents - entries.reduce((sum, e) => sum + e.amount, 0);
  const byFraction = [...entries].sort(
    (a, b) => (b.exact - b.amount) - (a.exact - a.amount)
  );

  let i = 0;
  while (remainder > 0) {
    byFraction[i % byFraction.length].amount += 1;
    remainder -= 1;
    i += 1;
  }

  const result = {};
  entries.forEach((e) => {
    result[e.id] = e.amount;
  });
  return result;
}

export const BUDGET_BASIS = {
  food: '50/30/20 法则：必要生活支出',
  transport: '50/30/20 法则：通勤必要支出',
  shopping: '20% 弹性支出：按需压缩',
  entertainment: '20% 弹性支出：娱乐放松',
  housing: '50/30/20 法则：固定居住成本',
  health: '预留健康保障金',
  education: '自我提升预留',
  other: '缓冲金，吸收未分类支出'
};

export function categoryName(id) {
  return CATEGORY_MAP.get(id)?.name ?? id;
}
