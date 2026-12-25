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
    if (candidate.status === 'needs_info') {
      for (const part of String(candidate.reason || '前次校验未通过').split('；')) {
        if (part.trim()) issues.push(part.trim());
      }
    }

    if (amountCents === null) issues.push('金额缺失或不合法');
    else if (!hasAmountEvidence(amountCents, evidence)) issues.push('金额无法回指原文');
    if (!categoryId) issues.push('请确认分类');
    if (!isReasonableDate(date)) issues.push('日期格式非法或晚于今天 + 1 天');
    if (!evidence) issues.push('缺少原文依据');
    if (source === 'llm' && inputText !== null && !inputText.includes(evidence)) {
      issues.push('依据不是本次原文的精确片段');
    }
    if (confidence < 0.8) issues.push('置信度低于 0.8');
    const uniqueIssues = [...new Set(issues)];

    return {
      itemId: Number.isInteger(candidate.itemId) && candidate.itemId > 0 ? candidate.itemId : index + 1,
      amountCents: source === 'llm' && uniqueIssues.some(issue => issue.includes('回指原文') || issue.includes('精确片段')) ? null : amountCents,
      categoryId,
      categoryName: categoryId ? CATEGORY_MAP.get(categoryId).name : '待确认',
      date: isValidDate(date) ? date : defaultDate,
      evidence,
      confidence,
      status: uniqueIssues.length === 0 ? 'valid' : 'needs_info',
      reason: uniqueIssues.join('；') || null
    };
  });
}

// Keep original offsets for model evidence and for assigning dates to individual entries.
const numberPattern = /(?<![\d.\-])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?![\d.])/g;
const nonExpense = /没(?:有)?(?:买|购|付|花|消费|下单|喝|吃|坐)|未(?:买|购|付|消费|下单|支付)|不(?:买|打算|准备)|取消|作废|退款|退回|退货|退了|退还|返还|报销|收入|收款|到账|入账|转账|转入|转给我|收到|准备|计划|打算|想买|想要|预算|预计|估计|估价|大概|大约|可能|听说|据说|价格|售价|余额|积分|总价是多少|要不要|划算|待支付|待付款|未实际|免单|免费|赠送|AA|下周|明天|如果|假如|假设|要是|询价|报价|问价|多少钱|会不会|是否|怎么样|多少[钱元]|红包|满减|返现|返利|优惠(?!后)|退(?:给|还)?我|退\s*\d|转给|转回|转我|[?？]|[吗么]\s*[。！!]?$/;
const currency = /^\s*(?:元钱?|块钱?|人民币|RMB|CNY)?[\s，,、。；;！!]*$/i;
const leading = /^(?:[\s，,。；;、]|顺便|还有|另外|然后|以及|并且)+/;
const payment = /(?:实付|实际支付|支付|付费|付款|一共花|共花|花费|花|合计|总计|共计|一共|付|消费)(?:了)?$/;
const expenseLabels = new Map();
for (const [category, words] of Object.entries(CATEGORY_KEYWORDS)) {
  for (const word of words) {
    if (!['买','吃'].includes(word)) expenseLabels.set(word,category);
  }
}
expenseLabels.set('电影票','entertainment');

function expenseLabel(prefix) {
  // Only a complete, known expense phrase qualifies for the no-model path.
  const label = prefix.replace(/[\s，,、：:¥￥]/g,'').replace(payment,'')
    .replace(/^(?:我)?(?:刚刚|刚才)?(?:买了|喝了?|吃了?|乘坐|坐了?|购买了?|交了?|缴了?)?/, '');
  return expenseLabels.get(label) ?? (label.startsWith('买') ? expenseLabels.get(label.slice(1)) : null);
}

function scanExpense(text, defaultDate) {
  const dates = [];
  const mask = value => ' '.repeat(value.length);
  let clean = text.replace(/\d{4}[-年]\d{1,2}[-月]\d{1,2}日?|(?<!\d)\d{1,2}月\d{1,2}日|今天|昨天|前天/g, (value, offset) => {
    const full = /^\d{1,2}月/.test(value) ? defaultDate.slice(0,4)+'年'+value : value;
    dates.push({offset,date:detectDate(full)});
    return mask(value);
  }).replace(/(?<!\d)\d{1,2}[:：]\d{2}(?::\d{2})?/g,mask);
  clean = clean
    .replace(/(?:账单编号|账单号|订单编号|订单号|单号|编号|手机号|电话号码|电话|尾号)\s*(?:为|是)?\s*[:：#]?\s*(?:\[隐私号码\]|[A-Za-z0-9][A-Za-z0-9-]*)/g,mask)
    .replace(/(?:每(?:公斤|[杯件份张个本瓶斤盒次])|单价|原价|标价|报价|优惠券?|折扣|立减)\s*(?:为|是)?\s*[:：¥￥]?\s*\d+(?:\.\d+)?\s*(?:元|块)?/g,mask)
    .replace(/\d+(?:\.\d+)?\s*(?:元|块)?\s*(?:[/／]|一|每)\s*[杯件份张个本瓶斤盒次]/g,mask)
    .replace(/\d+(?:\.\d+)?\s*(?:号线|公里数|公斤|千克|公里|分钟|杯|件|份|张|个|本|瓶|斤|盒|次|人|折)/g,mask)
    // “标价 25 元，实付 20 元”：在编号/数量/单价已遮蔽后，实付前的金额不是实付金额，再遮蔽。
    .replace(/(?<!\d)\d+(?:\.\d{1,2})?\s*(?:元|块)?\s*[，,、；;]?\s*(?=(?:实付|实际支付|实际付款|实际付了?|最终支付))/g,mask);
  return {clean,dates,matches:[...clean.matchAll(numberPattern)], uncertainIntent:nonExpense.test(text)};
}

export function parseWithRules(text) {
  const defaultDate = todayISO();
  const {clean,dates,matches,uncertainIntent} = scanExpense(text,defaultDate);
  const candidates = [];
  let previousEnd = 0;
  let date = defaultDate;
  const last = matches.at(-1);
  const unclearTail = last && !currency.test(clean.slice(last.index+last[0].length));
  for (const match of matches) {
    while (dates.length && dates[0].offset <= match.index) date = dates.shift().date;
    const end = match.index+match[0].length;
    const prefix = clean.slice(previousEnd,match.index).replace(/^\s*(?:元钱?|块钱?)?/,'').replace(leading,'').trim();
    const label = expenseLabel(prefix);
    const certain = label && !uncertainIntent && !unclearTail;
    const evidence = text.slice(previousEnd,end).replace(leading,'').trim();
    candidates.push({
      amountCents:Math.round(Number(match[0].replaceAll(',',''))*100),
      categoryId:label || detectCategory(prefix), evidence, date, confidence:certain ? 0.94 : 0.55,
      ...(!certain && {status:'needs_info',reason:'请核实是否已支出、实付金额及分类'})
    });
    previousEnd=end;
  }
  if (!candidates.length && detectCategory(text) && !uncertainIntent) {
    candidates.push({amountCents:null,categoryId:detectCategory(text),date,evidence:text,confidence:0});
  }
  return {date:defaultDate,candidates:normalizeCandidates(candidates,{defaultDate,source:'rule'})};
}

// A model quoting an actual substring can still quote a quantity, identifier or a negated expense.
export function checkModelExpenses(items, text, date) {
  const {matches,uncertainIntent} = scanExpense(text,date);
  const available = new Set(matches);
  return items.map(item => {
    let start = text.indexOf(item.evidence);
    while (!uncertainIntent && item.evidence && start !== -1) {
      const end = start + item.evidence.length;
      const token = [...available].find(m => m.index >= start && m.index+m[0].length <= end
        && Math.round(Number(m[0].replaceAll(',',''))*100) === item.amountCents);
      if (token) {
        available.delete(token);
        return item;
      }
      start = text.indexOf(item.evidence,start+1);
    }
    return {...item,status:'needs_info',amountCents:null,reason:'无法从原文确认这笔实际支出，请核对金额及用途'};
  });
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
