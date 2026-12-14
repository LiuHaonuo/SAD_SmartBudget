import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import { CATEGORIES, CATEGORY_MAP, CATEGORY_KEYWORDS, CATEGORY_NAME_MAP } from './categories.js';
export { CATEGORIES, CATEGORY_MAP };
export const MAX_AMOUNT_CENTS = 100000000;

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function nowIso() {
  return new Date().toISOString();
}

// 原型固定 Asia/Shanghai；生产版本应由已登录用户的设置决定。
export function todayISO() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function currentMonth() {
  return todayISO().slice(0, 7);
}

export function isValidMonth(month) {
  return typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

export function isValidDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function isReasonableDate(date) {
  if (!isValidDate(date)) return false;
  const tomorrow = new Date(`${todayISO()}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return date <= tomorrow.toISOString().slice(0, 10);
}

export function daysInMonth(month) {
  const [year, mon] = month.split('-').map(Number);
  return new Date(Date.UTC(year, mon, 0)).getUTCDate();
}

export function usageStatus(usage) {
  if (usage === null) return 'na';
  if (usage >= 1) return 'danger';
  if (usage >= 0.9) return 'orange';
  if (usage >= 0.8) return 'warning';
  return 'safe';
}

export function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function tokenMatches(token, expectedHash) {
  if (typeof token !== 'string' || !expectedHash) return false;
  const actual = Buffer.from(sha256(token), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function allocate(totalCents, ratios = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.ratio]))) {
  const entries = CATEGORIES.map((category) => {
    const exact = totalCents * (ratios[category.id] ?? 0);
    return { id: category.id, exact, amount: Math.floor(exact) };
  });
  let remainder = totalCents - entries.reduce((sum, item) => sum + item.amount, 0);
  const order = [...entries].sort((a, b) => (b.exact - b.amount) - (a.exact - a.amount));
  for (let i = 0; remainder > 0; i += 1, remainder -= 1) {
    order[i % order.length].amount += 1;
  }
  return Object.fromEntries(entries.map((entry) => [entry.id, entry.amount]));
}

export function detectCategory(text) {
  let best = null;
  for (const category of CATEGORIES) {
    for (const keyword of CATEGORY_KEYWORDS[category.id] ?? []) {
      const position = text.indexOf(keyword);
      if (position < 0) continue;
      // 关键词越具体优先，例如「买书」不能被通用词「买」抢先归为购物。
      const score = { id: category.id, length: keyword.length, position };
      if (!best || score.length > best.length
        || (score.length === best.length && score.position < best.position)) {
        best = score;
      }
    }
  }
  return best?.id ?? null;
}

export function detectDate(text) {
  const explicit = text.match(/(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?/);
  if (explicit) {
    const candidate = `${explicit[1]}-${String(explicit[2]).padStart(2, '0')}-${String(explicit[3]).padStart(2, '0')}`;
    // 显式但非法的日期保留为无效候选，不能静默改成今天。
    return candidate;
  }

  const shift = (days) => {
    const date = new Date(`${todayISO()}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - days);
    return date.toISOString().slice(0, 10);
  };
  if (text.includes('前天')) return shift(2);
  if (text.includes('昨天')) return shift(1);
  return todayISO();
}

export function hasAmountEvidence(amountCents, evidence) {
  if (!Number.isInteger(amountCents) || typeof evidence !== 'string') return false;
  return [...evidence.matchAll(/(?<![\d.\-])\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?(?![\d.])|(?<![\d.\-])\d+(?:\.\d{1,2})?(?![\d.])/g)].some(
    (match) => Math.round(Number(match[0].replaceAll(',', '')) * 100) === amountCents
  );
}

/**
 * 所有候选（正则、LLM、人工修改）都必须复用这里的确定性校验。
 * 模型不能通过增加字段、伪造置信度或引用原文之外的金额来绕过它。
 */
export function normalizeCandidates(candidates, { defaultDate = todayISO(), source = 'rule', inputText = null } = {}) {
  if (!Array.isArray(candidates)) {
    throw new HttpError(422, 'INVALID_LLM_SCHEMA', '解析服务必须返回条目数组');
  }
  if (candidates.length > 5) {
    throw new HttpError(422, 'TOO_MANY_ITEMS', '一句话最多支持 5 笔，请拆成两次输入');
  }

  return candidates.map((raw, index) => {
    const candidate = raw && typeof raw === 'object' ? raw : {};
    let amountCents = candidate.amountCents;
    if (amountCents === undefined && candidate.amount !== undefined) {
      const scaled = typeof candidate.amount === 'number' && Number.isFinite(candidate.amount)
        ? candidate.amount * 100
        : NaN;
      amountCents = Number.isSafeInteger(Math.round(scaled))
        && Math.abs(scaled - Math.round(scaled)) < 1e-8
        ? Math.round(scaled)
        : null;
    }
    if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
      amountCents = null;
    }

    let categoryId = candidate.categoryId;
    if (CATEGORY_NAME_MAP.has(categoryId)) categoryId = CATEGORY_NAME_MAP.get(categoryId);
    if (!CATEGORY_MAP.has(categoryId)) categoryId = null;

    const evidence = String(candidate.evidence ?? candidate.note ?? '').trim().slice(0, 120);
    const date = candidate.date ?? defaultDate;
    const confidence = typeof candidate.confidence === 'number' && Number.isFinite(candidate.confidence)
      ? Math.max(0, Math.min(1, candidate.confidence))
      : 0;
    const issues = [];
    // 已经由服务端判为不可信的候选，不能在后续流水线中无审核“变好”。
    // 人工编辑会显式清除这两个字段，再执行完全相同的新一轮校验。
    if (candidate.status === 'needs_info') issues.push(candidate.reason || '前次校验未通过');

    if (amountCents === null) issues.push('金额缺失或不合法');
    else if (!hasAmountEvidence(amountCents, evidence)) issues.push('金额无法回指原文');
    if (!categoryId) issues.push('请确认分类');
    if (!isReasonableDate(date)) issues.push('日期格式非法或晚于今天 + 1 天');
    if (!evidence) issues.push('缺少原文依据');
    if (source === 'llm' && inputText !== null && !inputText.includes(evidence)) {
      issues.push('依据不是本次原文的精确片段');
    }
    if (confidence < 0.8) issues.push('置信度低于 0.8');

    return {
      itemId: Number.isInteger(candidate.itemId) && candidate.itemId > 0 ? candidate.itemId : index + 1,
      amountCents: source === 'llm' && issues.some(issue => issue.includes('回指原文') || issue.includes('精确片段')) ? null : amountCents,
      categoryId,
      categoryName: categoryId ? CATEGORY_MAP.get(categoryId).name : '待确认',
      date: isValidDate(date) ? date : defaultDate,
      evidence,
      confidence,
      status: issues.length === 0 ? 'valid' : 'needs_info',
      reason: issues.join('；') || null
    };
  });
}

/**
 * 规则快速通道以数字为锚点切分，而不是每个逗号分句只取一个数字。
 * 因而「早饭8午饭20」与「打车30，咖啡25，买书68」会拆成多条候选。
 */
export function parseWithRules(text) {
  const defaultDate = todayISO();
  let activeDate = defaultDate;
  const dates = [];
  // Preserve offsets so a date applies only to the following expense.
  const clean = text.replace(/\d{4}[-年]\d{1,2}[-月]\d{1,2}日?|(?<!\d)\d{1,2}月\d{1,2}日|今天|昨天|前天/g, (value, offset) => {
    const full = /^\d{1,2}月/.test(value) ? defaultDate.slice(0,4)+'年'+value : value;
    dates.push({ offset, date: detectDate(full) });
    return ' '.repeat(value.length);
  }).replace(/(?<!\d)\d{1,2}[:：]\d{2}(?::\d{2})?/g, value => ' '.repeat(value.length));
  const candidates = [];
  let previousEnd = 0;

  for (const match of clean.matchAll(/(?<![\d.\-])\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?(?![\d.])|(?<![\d.\-])\d+(?:\.\d{1,2})?(?![\d.])/g)) {
    while (dates.length && dates[0].offset < match.index) activeDate = dates.shift().date;
    const rawEvidence = clean.slice(previousEnd, match.index + match[0].length);
    const evidence = rawEvidence
      .replace(/^(?:\s|[，,。；;、]|今天|昨天|前天|顺便|还有|另外|然后|以及)+/, '')
      .trim()
      .slice(0, 120);
    const amount = Number(match[0].replaceAll(',', ''));
    const categoryId = detectCategory(evidence);
    const inferredConfidence = categoryId ? 0.94 : 0.55;
    candidates.push({
      amountCents: Number.isFinite(amount) ? Math.round(amount * 100) : null,
      amount,
      categoryId,
      date: activeDate,
      evidence,
      confidence: inferredConfidence
    });
    previousEnd = match.index + match[0].length;
  }

  return { date: defaultDate, candidates: normalizeCandidates(candidates, { defaultDate, source: 'rule' }) };
}

export function newIdentifiers() {
  return { batchId: randomUUID(), confirmToken: randomUUID() + randomUUID() };
}

export function daysLeftInMonth(month) {
  const today = todayISO();
  const todayMonth = today.slice(0, 7);
  if (month < todayMonth) return 0;
  if (month > todayMonth) return daysInMonth(month);
  return daysInMonth(month) - Number(today.slice(8, 10)) + 1;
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
