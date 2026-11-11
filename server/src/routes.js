import { Router } from 'express';
import { db } from './db.js';
import { CATEGORIES, CATEGORY_IDS, CATEGORY_KEYWORDS, CATEGORY_MAP } from './categories.js';
import {
  allocate,
  alertThreshold,
  BUDGET_BASIS,
  categoryName,
  currentMonth,
  daysInMonth,
  daysLeftInMonth,
  isValidDate,
  isValidMonth,
  nowIso,
  shanghaiToday,
  usageStatus
} from './domain.js';

export const router = Router();

const DEFAULT_TOTAL_CENTS = 300000; // ¥3,000

function bad(res, message, status = 400) {
  return res.status(status).json({ error: message });
}

function getBudgetRow(month) {
  return db.prepare('SELECT * FROM budgets WHERE month = ?').get(month);
}

function getBudgetCategoryMap(budgetId) {
  const rows = db
    .prepare('SELECT category_id, amount_cents FROM budget_categories WHERE budget_id = ?')
    .all(budgetId);
  return new Map(rows.map((r) => [r.category_id, r.amount_cents]));
}

function mapTransaction(row) {
  return {
    id: row.id,
    amountCents: row.amount_cents,
    categoryId: row.category_id,
    categoryName: categoryName(row.category_id),
    emoji: CATEGORY_MAP.get(row.category_id)?.emoji ?? '📦',
    date: row.date,
    note: row.note ?? '',
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function monthTransactions(month) {
  return db
    .prepare(
      `SELECT * FROM transactions
       WHERE deleted_at IS NULL AND substr(date, 1, 7) = ?
       ORDER BY date DESC, id DESC`
    )
    .all(month);
}

router.get('/health', (_req, res) => {
  res.json({ ok: true, month: currentMonth() });
});

router.get('/categories', (_req, res) => {
  res.json(CATEGORIES.map(({ id, name, emoji, ratio }) => ({ id, name, emoji, ratio })));
});

/* ------------------------------- 预算 ------------------------------- */

router.get('/budget', (req, res) => {
  const month = req.query.month || currentMonth();
  if (!isValidMonth(month)) return bad(res, '月份格式应为 YYYY-MM');

  const budget = getBudgetRow(month);
  if (!budget) {
    return res.json({
      month,
      exists: false,
      totalCents: 0,
      source: null,
      version: 0,
      updatedAt: null,
      categories: CATEGORIES.map((c) => ({ categoryId: c.id, amountCents: 0 }))
    });
  }

  const map = getBudgetCategoryMap(budget.id);
  res.json({
    month,
    exists: true,
    totalCents: budget.total_cents,
    source: budget.source,
    version: budget.version,
    updatedAt: budget.updated_at,
    categories: CATEGORIES.map((c) => ({
      categoryId: c.id,
      amountCents: map.get(c.id) ?? 0
    }))
  });
});

router.put('/budget', (req, res) => {
  const { month, totalCents, categories, source = 'manual' } = req.body ?? {};
  if (!isValidMonth(month)) return bad(res, '月份格式应为 YYYY-MM');
  if (!Number.isInteger(totalCents) || totalCents < 0 || totalCents > 100000000) {
    return bad(res, '总预算金额不合法');
  }
  if (!Array.isArray(categories)) return bad(res, '分类预算不能为空');

  const amountMap = new Map();
  for (const item of categories) {
    if (!CATEGORY_IDS.has(item?.categoryId)) return bad(res, `未知分类：${item?.categoryId}`);
    if (!Number.isInteger(item.amountCents) || item.amountCents < 0) {
      return bad(res, '分类金额必须为非负整数（分）');
    }
    amountMap.set(item.categoryId, item.amountCents);
  }

  const sum = CATEGORIES.reduce((acc, c) => acc + (amountMap.get(c.id) ?? 0), 0);
  if (sum !== totalCents) {
    return bad(res, `分类合计（${sum} 分）与总预算（${totalCents} 分）不一致`);
  }

  const now = nowIso();
  const existing = getBudgetRow(month);
  let budgetId;

  db.exec('BEGIN');
  try {
    if (existing) {
      budgetId = existing.id;
      db.prepare(
        `UPDATE budgets SET total_cents = ?, source = ?, version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(totalCents, source, now, budgetId);
      db.prepare('DELETE FROM budget_categories WHERE budget_id = ?').run(budgetId);
    } else {
      const result = db
        .prepare(
          `INSERT INTO budgets (month, total_cents, source, version, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, ?)`
        )
        .run(month, totalCents, source, now, now);
      budgetId = Number(result.lastInsertRowid);
    }

    const insertCategory = db.prepare(
      'INSERT INTO budget_categories (budget_id, category_id, amount_cents) VALUES (?, ?, ?)'
    );
    for (const c of CATEGORIES) {
      insertCategory.run(budgetId, c.id, amountMap.get(c.id) ?? 0);
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const saved = getBudgetRow(month);
  const map = getBudgetCategoryMap(saved.id);
  res.json({
    month,
    exists: true,
    totalCents: saved.total_cents,
    source: saved.source,
    version: saved.version,
    updatedAt: saved.updated_at,
    categories: CATEGORIES.map((c) => ({
      categoryId: c.id,
      amountCents: map.get(c.id) ?? 0
    }))
  });
});

// AI 预算建议：当前为内置模板（未调用 LLM），接口形态与 SRS UC-02 保持一致
router.post('/budget/suggest', (req, res) => {
  const totalCents = req.body?.totalCents ?? DEFAULT_TOTAL_CENTS;
  if (!Number.isInteger(totalCents) || totalCents < 0 || totalCents > 100000000) {
    return bad(res, '总预算金额不合法');
  }

  const ratios = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.ratio]));
  const allocation = allocate(totalCents, ratios);

  res.json({
    source: 'template',
    totalCents,
    note: '基于 50/30/20 法则的内置模板建议（未调用 LLM），可逐项微调后保存',
    categories: CATEGORIES.map((c) => ({
      categoryId: c.id,
      amountCents: allocation[c.id],
      basis: BUDGET_BASIS[c.id]
    }))
  });
});

/* ------------------------------- 流水 ------------------------------- */

router.get('/transactions', (req, res) => {
  const month = req.query.month || currentMonth();
  if (!isValidMonth(month)) return bad(res, '月份格式应为 YYYY-MM');

  let rows = monthTransactions(month);
  if (req.query.categoryId) {
    rows = rows.filter((r) => r.category_id === req.query.categoryId);
  }

  res.json({
    month,
    totalCents: rows.reduce((sum, r) => sum + r.amount_cents, 0),
    items: rows.map(mapTransaction)
  });
});

router.post('/transactions', (req, res) => {
  const { amountCents, categoryId, date, note = '', source = 'manual' } = req.body ?? {};

  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > 100000000) {
    return bad(res, '金额必须为大于 0 的整数（分）');
  }
  if (!CATEGORY_IDS.has(categoryId)) return bad(res, '分类不在白名单内');
  if (!isValidDate(date)) return bad(res, '日期格式应为 YYYY-MM-DD');
  if (typeof note !== 'string' || note.length > 120) return bad(res, '备注不能超过 120 字');

  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO transactions (amount_cents, category_id, date, note, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(amountCents, categoryId, date, note.trim(), source, now, now);

  const row = db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(result.lastInsertRowid));
  res.status(201).json(mapTransaction(row));
});

router.put('/transactions/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM transactions WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!row) return bad(res, '流水不存在', 404);

  const next = {
    amountCents: req.body?.amountCents ?? row.amount_cents,
    categoryId: req.body?.categoryId ?? row.category_id,
    date: req.body?.date ?? row.date,
    note: req.body?.note ?? row.note ?? ''
  };

  if (!Number.isInteger(next.amountCents) || next.amountCents <= 0) return bad(res, '金额不合法');
  if (!CATEGORY_IDS.has(next.categoryId)) return bad(res, '分类不在白名单内');
  if (!isValidDate(next.date)) return bad(res, '日期格式应为 YYYY-MM-DD');

  db.prepare(
    `UPDATE transactions
     SET amount_cents = ?, category_id = ?, date = ?, note = ?, updated_at = ?
     WHERE id = ?`
  ).run(next.amountCents, next.categoryId, next.date, String(next.note).slice(0, 120), nowIso(), id);

  res.json(mapTransaction(db.prepare('SELECT * FROM transactions WHERE id = ?').get(id)));
});

router.delete('/transactions/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM transactions WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!row) return bad(res, '流水不存在', 404);

  // 软删除，保留 30 天（BR-12）
  db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
    nowIso(),
    nowIso(),
    id
  );
  res.json({ ok: true, id });
});

/* ------------------------------- 汇总与告警 ------------------------------- */

router.get('/summary', (req, res) => {
  const month = req.query.month || currentMonth();
  if (!isValidMonth(month)) return bad(res, '月份格式应为 YYYY-MM');

  const budget = getBudgetRow(month);
  const budgetMap = budget ? getBudgetCategoryMap(budget.id) : new Map();
  const totalBudgetCents = budget?.total_cents ?? 0;
  const rows = monthTransactions(month);

  const spentMap = new Map();
  rows.forEach((r) => {
    spentMap.set(r.category_id, (spentMap.get(r.category_id) ?? 0) + r.amount_cents);
  });

  const totalSpentCents = rows.reduce((sum, r) => sum + r.amount_cents, 0);
  const totalUsage = totalBudgetCents > 0 ? totalSpentCents / totalBudgetCents : null;

  const alerts = [];
  const alertLog = db.prepare(
    'INSERT OR IGNORE INTO alert_log (month, category_id, threshold, created_at) VALUES (?, ?, ?, ?)'
  );

  const categories = CATEGORIES.map((c) => {
    const budgetCents = budgetMap.get(c.id) ?? 0;
    const spentCents = spentMap.get(c.id) ?? 0;
    const usage = budgetCents > 0 ? spentCents / budgetCents : null;
    const threshold = alertThreshold(usage);

    if (threshold > 0) {
      alertLog.run(month, c.id, threshold, nowIso());
      alerts.push({
        categoryId: c.id,
        categoryName: c.name,
        emoji: c.emoji,
        threshold,
        budgetCents,
        spentCents,
        overCents: Math.max(0, spentCents - budgetCents),
        message:
          threshold === 100
            ? `${c.name}预算已超支`
            : `${c.name}预算已使用 ${Math.round(usage * 100)}%`
      });
    }

    return {
      categoryId: c.id,
      name: c.name,
      emoji: c.emoji,
      budgetCents,
      spentCents,
      remainingCents: budgetCents - spentCents,
      usage,
      status: usageStatus(usage)
    };
  });

  alerts.sort((a, b) => b.threshold - a.threshold);

  // 简单异常消费识别：单笔 ≥ ¥200 且 ≥ 该分类均值的 3 倍
  const anomalies = [];
  for (const c of CATEGORIES) {
    const items = rows.filter((r) => r.category_id === c.id);
    if (items.length < 2) continue;
    const avg = items.reduce((sum, r) => sum + r.amount_cents, 0) / items.length;
    const maxItem = items.reduce((max, r) => (r.amount_cents > max.amount_cents ? r : max), items[0]);
    if (maxItem.amount_cents >= 20000 && maxItem.amount_cents >= avg * 3) {
      anomalies.push({
        categoryId: c.id,
        categoryName: c.name,
        transactionId: maxItem.id,
        amountCents: maxItem.amount_cents,
        message: `${c.name}出现一笔 ¥${(maxItem.amount_cents / 100).toFixed(2)} 的大额消费，约为该分类均值的 ${Math.round(maxItem.amount_cents / avg)} 倍`
      });
    }
  }

  const daysLeft = daysLeftInMonth(month);
  const remainingCents = totalBudgetCents - totalSpentCents;

  res.json({
    month,
    hasBudget: Boolean(budget),
    totalBudgetCents,
    totalSpentCents,
    remainingCents,
    totalUsage,
    totalStatus: usageStatus(totalUsage),
    daysInMonth: daysInMonth(month),
    daysLeft,
    dailyAvailableCents: daysLeft > 0 ? Math.max(0, Math.floor(remainingCents / daysLeft)) : null,
    transactionCount: rows.length,
    categories,
    alerts,
    anomalies
  });
});

/* ------------------------------- 自然语言解析 ------------------------------- */

const AMOUNT_RE = /(\d+(?:\.\d{1,2})?)/;

function detectCategory(text) {
  for (const c of CATEGORIES) {
    const keywords = CATEGORY_KEYWORDS[c.id] ?? [];
    if (keywords.some((kw) => text.includes(kw))) return c.id;
  }
  return null;
}

function detectDate(text) {
  const today = shanghaiToday();
  const shift = (days) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
  };
  if (text.includes('前天')) return shift(2);
  if (text.includes('昨天')) return shift(1);
  return today;
}

// 对应 UC-01 第 2-4 步：本地规则快速通道，命中即不调用模型
router.post('/parse', (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return bad(res, '请输入要记录的内容');
  if (text.length > 200) return bad(res, '单次输入不能超过 200 字');

  const date = detectDate(text);
  const clauses = text
    .split(/[，,。；;\n]|顺便|还有|另外/)
    .map((s) => s.trim())
    .filter(Boolean);

  const candidates = [];
  for (const clause of clauses) {
    const match = clause.match(AMOUNT_RE);
    if (!match) continue;

    const value = Number(match[1]);
    if (!Number.isFinite(value) || value <= 0) continue;

    const amountCents = Math.round(value * 100);
    const categoryId = detectCategory(clause);

    candidates.push({
      amountCents,
      categoryId: categoryId ?? 'other',
      categoryName: categoryId ? categoryName(categoryId) : '其他',
      date,
      note: clause.slice(0, 40),
      confidence: categoryId ? 0.93 : 0.6,
      needsClarification: !categoryId
    });
  }

  if (candidates.length === 0) {
    return res.json({
      source: 'rule',
      candidates: [],
      message: '没有识别到金额，请补充金额，或切换到表单录入'
    });
  }

  res.json({
    source: 'rule',
    date,
    candidates,
    question: candidates.some((c) => c.needsClarification)
      ? '有一笔支出无法确定分类，请选择后再确认入账'
      : null
  });
});
