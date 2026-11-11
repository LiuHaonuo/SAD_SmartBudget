export function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function monthLabel(month) {
  const [year, mon] = month.split('-');
  return `${year} 年 ${Number(mon)} 月`;
}

export function formatCents(cents, { symbol = true } = {}) {
  const value = (cents ?? 0) / 100;
  const hasFraction = Math.abs(cents ?? 0) % 100 !== 0;
  const text = value.toLocaleString('zh-CN', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2
  });
  return symbol ? `¥${text}` : text;
}

export function formatDateCN(date) {
  if (!date) return '';
  const [, mon, day] = date.split('-');
  return `${Number(mon)} 月 ${Number(day)} 日`;
}

export function percent(usage) {
  if (usage === null || usage === undefined) return 'N/A';
  return `${Math.round(usage * 100)}%`;
}

export function cx(...classes) {
  return classes.filter(Boolean).join(' ');
}

export const STATUS_STYLES = {
  safe: { bar: 'bg-emerald-500', text: 'text-emerald-600', chip: 'bg-emerald-50 text-emerald-600' },
  warning: { bar: 'bg-amber-400', text: 'text-amber-600', chip: 'bg-amber-50 text-amber-600' },
  orange: { bar: 'bg-orange-500', text: 'text-orange-600', chip: 'bg-orange-50 text-orange-600' },
  danger: { bar: 'bg-red-500', text: 'text-red-600', chip: 'bg-red-50 text-red-600' },
  na: { bar: 'bg-slate-300', text: 'text-slate-400', chip: 'bg-slate-100 text-slate-500' }
};
