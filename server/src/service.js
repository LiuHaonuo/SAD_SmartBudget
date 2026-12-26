import {
  CATEGORIES,
  CATEGORY_MAP,
  HttpError,
  MAX_AMOUNT_CENTS,
  allocate,
  currentMonth,
  daysInMonth,
  isReasonableDate,
  isValidDate,
  isValidMonth,
  newIdentifiers,
  normalizeCandidates,
  nowIso,
  parseWithRules,
  checkModelExpenses,
  sha256,
  tokenMatches,
  todayISO,
  usageStatus
} from './domain.js';
import { inTransaction } from './db.js';

function assertMonth(month) {
  if (!isValidMonth(month)) throw new HttpError(400, 'INVALID_MONTH', '月份格式应为 YYYY-MM');
}

function assertText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new HttpError(400, 'EMPTY_INPUT', '请输入要记录的内容');
  }
  if (text.trim().length > 200) {
    throw new HttpError(400, 'INPUT_TOO_LONG', '单次输入不能超过 200 字');
  }
  return text.trim();
}

function itemFromRow(row) {
  return {
    itemId: row.item_id,
    amountCents: row.amount_cents,
    categoryId: row.category_id,
    categoryName: row.category_id ? CATEGORY_MAP.get(row.category_id)?.name : '待确认',
    date: row.date,
    evidence: row.evidence,
    note: row.note ?? null,
    confidence: row.confidence,
    status: row.status,
    reason: row.reason
  };
}

function transactionFromRow(row) {
  return {
    id: row.id,
    batchId: row.batch_id,
    itemId: row.item_id,
    amountCents: row.amount_cents,
    categoryId: row.category_id,
    categoryName: CATEGORY_MAP.get(row.category_id)?.name ?? row.category_id,
    date: row.date,
    note: row.note,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function alertFromRow(row) {
  return {
    id: row.id,
    month: row.month,
    categoryId: row.category_id,
    categoryName: CATEGORY_MAP.get(row.category_id)?.name ?? row.category_id,
    threshold: row.threshold,
    batchId: row.batch_id,
    createdAt: row.created_at,
    message: row.threshold === 100
      ? `${CATEGORY_MAP.get(row.category_id)?.name ?? row.category_id}预算已超支`
      : `${CATEGORY_MAP.get(row.category_id)?.name ?? row.category_id}预算首次达到 ${row.threshold}%`
  };
}

// Keep only validated structured clues. A short sentence can itself be the entire input.
function safeEvidence(item) {
  return [item.categoryName, item.amountCents === null ? '' : (item.amountCents / 100).toFixed(2)].join(' ').trim();
}

export class LedgerService {
  constructor(db, { llmParser = null } = {}) {
    this.db = db;
    this.llmParser = llmParser;
  }

  getCategories() {
    return CATEGORIES;
  }

  getBatchRow(batchId) {
    const batch = this.db.prepare('SELECT * FROM entry_batches WHERE id = ?').get(batchId);
    if (!batch) throw new HttpError(404, 'BATCH_NOT_FOUND', '批次不存在');
    return batch;
  }

  batchDto(batch, confirmToken = null) {
    const items = this.db.prepare(
      'SELECT * FROM entry_items WHERE batch_id = ? ORDER BY item_id'
    ).all(batch.id).map(itemFromRow);
    const dto = {
      batchId: batch.id,
      candidateVersion: batch.candidate_version,
      source: batch.source,
      status: batch.status === 'draft' && Date.parse(batch.expires_at) <= Date.now()
        ? 'expired'
        : batch.status,
      items,
      totalCents: items.reduce((sum, item) => sum + (item.amountCents ?? 0), 0),
      parserMessage: batch.parser_message,
      llmStatus: batch.llm_status,
      expiresAt: batch.expires_at,
      createdAt: batch.created_at,
      committedAt: batch.committed_at
    };
    if (confirmToken) dto.confirmToken = confirmToken;
    if (batch.result_json) dto.result = JSON.parse(batch.result_json);
    return dto;
  }

  getBatch(batchId) {
    return this.batchDto(this.getBatchRow(batchId));
  }

  createBatch(candidates, input, source, { parserMessage = null, llmStatus = 'skipped' } = {}) {
    if (!candidates.length) {
      return {
        batchId: null,
        source,
        status: 'empty',
        items: [],
        totalCents: 0,
        parserMessage: parserMessage || '没有识别到支出，请补充内容或改用手动记账。',
        llmStatus
      };
    }
    if (candidates.length > 5) {
      throw new HttpError(422, 'TOO_MANY_ITEMS', '单批最多 5 笔，请拆分后录入');
    }

    const { batchId, confirmToken } = newIdentifiers();
    const now = nowIso();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const normalized = normalizeCandidates(candidates, { source });
    // 手动表单的 input 就是用户真实备注；规则/LLM 不保存原文备注，避免原文落库。
    const manualNote = source === 'manual' ? String(input ?? '').trim().slice(0, 120) : null;

    inTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO entry_batches
          (id, input_hash, confirm_token_hash, candidate_version, source, parser_message,
           llm_status, expires_at, created_at)
        VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
      `).run(
        batchId,
        sha256(input),
        sha256(confirmToken),
        source,
        parserMessage,
        llmStatus,
        expiresAt,
        now
      );
      const insert = this.db.prepare(`
        INSERT INTO entry_items
          (batch_id, item_id, amount_cents, category_id, date, evidence, note, confidence, status, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      normalized.forEach((item, index) => {
        insert.run(
          batchId,
          index + 1,
          item.amountCents,
          item.categoryId,
          item.date,
          source === 'manual' ? item.evidence : safeEvidence(item),
          manualNote,
          item.confidence,
          item.status,
          item.reason
        );
      });
    });

    const draft = this.batchDto(this.getBatchRow(batchId), confirmToken);
    draft.items.forEach((item, index) => { item.evidence = normalized[index].evidence; });
    return draft;
  }

  async parseText(text, { useAI = true } = {}) {
    const input = assertText(text).replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[邮箱]')
      .replace(/(?<!\d)(?:\d{17}[\dXx]|1[3-9]\d{9}|\d{16,19})(?!\d)/g,'[隐私号码]');
    const ruleResult = parseWithRules(input);
    const canSkipLlm = ruleResult.candidates.length > 0
      && ruleResult.candidates.every((item) => item.status === 'valid');

    if (useAI && this.llmParser && !canSkipLlm) {
      let candidates;
      let llmStatus = 'used';
      let parserMessage;
      try {
        // try/catch 只覆盖外部模型调用及其不可信输出，不包含业务数据库写入。
        const llmResult = await this.llmParser(input, { date: ruleResult.date });
        candidates = normalizeCandidates(llmResult.items, {
          defaultDate: ruleResult.date,
          source: 'llm',
          inputText: input
        });
        candidates = checkModelExpenses(candidates, input, ruleResult.date);
        parserMessage = candidates.length
          ? '模型候选已校验，请逐项核对并补充待确认内容。'
          : '模型未识别到支出，请改用手动记账。';
      } catch (error) {
        if (error instanceof HttpError && error.code === 'TOO_MANY_ITEMS') throw error;
        candidates = ruleResult.candidates;
        llmStatus = 'failed';
        parserMessage = '模型超时、不可用或输出不合法，已降级为规则候选；可直接修改，或改用手动记账。';
      }
      return this.createBatch(candidates, input, llmStatus === 'used' ? 'llm' : 'rule', {
        llmStatus,
        parserMessage
      });
    }

    return this.createBatch(ruleResult.candidates, input, 'rule', {
      parserMessage: ruleResult.candidates.length
        ? '本次由服务端规则快速通道解析（未调用 LLM）。请核对后整批提交。'
        : '未识别到金额，或输入不是记账内容。请改用下方手动表单。'
    });
  }

  createManualBatch({ amountCents, categoryId, date = todayISO(), evidence = '手动录入' }) {
    // 用户填写的备注单独保存；空备注保持为空，不再被“手动录入 25”或金额证据污染。
    const note = String(evidence ?? '').trim().slice(0, 120);
    const amount = Number(amountCents) / 100;
    return this.createBatch([{
      amountCents,
      categoryId,
      date,
      evidence: `${note} ${Number.isFinite(amount) ? amount : ''}`.trim(),
      confidence: 1
    }], note, 'manual', {
      parserMessage: '手动表单已复用同一批次校验与原子提交服务，没有调用 LLM。'
    });
  }

  updateBatch(batchId, { candidateVersion, items }) {
    const previous = this.getBatchRow(batchId);
    if (previous.status === 'committed') {
      throw new HttpError(409, 'ALREADY_COMMITTED', '已提交批次不能再次修改');
    }
    if (candidateVersion !== previous.candidate_version) {
      throw new HttpError(409, 'VERSION_CONFLICT', '候选版本已变化，请刷新后再修改');
    }
    if (Date.parse(previous.expires_at) <= Date.now()) {
      throw new HttpError(410, 'BATCH_EXPIRED', '候选已过期，请重新解析');
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > 5) {
      throw new HttpError(400, 'INVALID_ITEMS', '批次必须保留 1–5 个条目');
    }
    if (items.some((item) => !Number.isInteger(item?.itemId) || item.itemId < 1)) {
      throw new HttpError(400, 'INVALID_ITEMS', '条目编号必须为正整数');
    }

    const oldIds = this.db.prepare(
      'SELECT item_id FROM entry_items WHERE batch_id = ? ORDER BY item_id'
    ).all(batchId).map((row) => row.item_id);
    const newIds = items.map((item) => item?.itemId);
    if (new Set(newIds).size !== newIds.length || oldIds.join(',') !== [...newIds].sort((a, b) => a - b).join(',')) {
      throw new HttpError(400, 'ITEM_SET_CHANGED', '不能通过修改接口增删条目');
    }

    const stored = this.getBatch(batchId).items;
    const noteById = new Map(stored.map((item) => [item.itemId, item.note ?? null]));
    const candidates = items.map((item, index) => item.reviewed === false ? stored.find(old => old.itemId === item.itemId) : ({
      ...item,
      // 用户显式提交修正，才清除前一次的失败状态，再完整执行校验。
      status: undefined,
      reason: null,
      confidence: 1,
      date: item.date ?? todayISO(),
      evidence: String(item.evidence ?? '').trim()
    }));
    const normalized = normalizeCandidates(candidates, { source: previous.source });
    const { confirmToken } = newIdentifiers();
    const now = nowIso();

    inTransaction(this.db, () => {
      const result = this.db.prepare(`
        UPDATE entry_batches
        SET candidate_version = candidate_version + 1,
            confirm_token_hash = ?, expires_at = ?
        WHERE id = ? AND status = 'draft' AND candidate_version = ? AND expires_at > ?
      `).run(
        sha256(confirmToken),
        new Date(Date.now() + 86400000).toISOString(),
        batchId,
        candidateVersion,
        now
      );
      if (result.changes !== 1) {
        throw new HttpError(409, 'VERSION_CONFLICT', '候选已被其他请求修改，请刷新');
      }

      const update = this.db.prepare(`
        UPDATE entry_items
        SET amount_cents = ?, category_id = ?, date = ?, evidence = ?, note = ?,
            confidence = ?, status = ?, reason = ?
        WHERE batch_id = ? AND item_id = ?
      `);
      normalized.forEach((item) => {
        update.run(
          item.amountCents,
          item.categoryId,
          item.date,
          previous.source === 'manual' ? item.evidence : safeEvidence(item),
          noteById.get(item.itemId) ?? null,
          item.confidence,
          item.status,
          item.reason,
          batchId,
          item.itemId
        );
      });
    });

    return this.batchDto(this.getBatchRow(batchId), confirmToken);
  }

  budgetCategories(budgetId) {
    return new Map(this.db.prepare(
      'SELECT category_id, amount_cents FROM budget_categories WHERE budget_id = ?'
    ).all(budgetId).map((row) => [row.category_id, row.amount_cents]));
  }

  getBudget(month = currentMonth()) {
    assertMonth(month);
    const row = this.db.prepare('SELECT * FROM budgets WHERE month = ?').get(month);
    if (!row) {
      return {
        month,
        exists: false,
        totalCents: 0,
        version: 0,
        source: 'template',
        categories: CATEGORIES.map((category) => ({
          categoryId: category.id,
          amountCents: 0
        }))
      };
    }
    const map = this.budgetCategories(row.id);
    return {
      month,
      exists: true,
      totalCents: row.total_cents,
      version: row.version,
      source: row.source,
      updatedAt: row.updated_at,
      categories: CATEGORIES.map((category) => ({
        categoryId: category.id,
        amountCents: map.get(category.id) ?? 0
      }))
    };
  }

  putBudget({ month = currentMonth(), totalCents, categories, expectedVersion, source = 'manual' }) {
    assertMonth(month);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      throw new HttpError(400, 'INVALID_EXPECTED_VERSION', 'expectedVersion 必须是非负整数，用于预算乐观锁');
    }
    if (!Number.isInteger(totalCents) || totalCents < 0 || totalCents > MAX_AMOUNT_CENTS) {
      throw new HttpError(400, 'INVALID_BUDGET', '预算总额必须是非负整数分');
    }
    if (!Array.isArray(categories)) {
      throw new HttpError(400, 'INVALID_CATEGORIES', '分类预算格式不正确');
    }
    const map = new Map();
    for (const item of categories) {
      if (!CATEGORY_MAP.has(item?.categoryId) || map.has(item.categoryId)) {
        throw new HttpError(400, 'INVALID_CATEGORIES', '分类未知或重复');
      }
      if (!Number.isInteger(item.amountCents) || item.amountCents < 0 || item.amountCents > MAX_AMOUNT_CENTS) {
        throw new HttpError(400, 'INVALID_CATEGORIES', '分类金额必须为非负整数分');
      }
      map.set(item.categoryId, item.amountCents);
    }
    const sum = CATEGORIES.reduce((acc, category) => acc + (map.get(category.id) ?? 0), 0);
    if (sum !== totalCents) {
      throw new HttpError(400, 'BUDGET_SUM_MISMATCH', `分类合计 ${sum} 分与总额 ${totalCents} 分不一致`);
    }

    return inTransaction(this.db, () => {
      const existing = this.db.prepare('SELECT * FROM budgets WHERE month = ?').get(month);
      const currentVersion = existing?.version ?? 0;
      if (expectedVersion === currentVersion - 1 && existing && existing.total_cents === totalCents && existing.source === source) {
        const saved = this.getBudget(month);
        if (saved.categories.every(c => c.amountCents === (map.get(c.categoryId) ?? 0))) {
          return { budget:saved, summary:this.getSummary(month), newAlerts:[] };
        }
      }
      if (expectedVersion !== currentVersion) {
        throw new HttpError(409, 'BUDGET_VERSION_CONFLICT', '预算已被其他页面修改，请刷新后重试');
      }
      let budgetId;
      const nextVersion = currentVersion + 1;
      if (existing) {
        budgetId = existing.id;
        this.db.prepare(
          'UPDATE budgets SET total_cents = ?, version = ?, source = ?, updated_at = ? WHERE id = ?'
        ).run(totalCents, nextVersion, source, nowIso(), budgetId);
        this.db.prepare('DELETE FROM budget_categories WHERE budget_id = ?').run(budgetId);
      } else {
        budgetId = Number(this.db.prepare(
          'INSERT INTO budgets (month, total_cents, version, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(month, totalCents, nextVersion, source, nowIso(), nowIso()).lastInsertRowid);
      }
      const insert = this.db.prepare(
        'INSERT INTO budget_categories (budget_id, category_id, amount_cents) VALUES (?, ?, ?)'
      );
      for (const category of CATEGORIES) insert.run(budgetId, category.id, map.get(category.id) ?? 0);

      this.db.prepare('INSERT INTO budget_history(month,version,snapshot) VALUES(?,?,?)')
        .run(month,nextVersion,JSON.stringify(this.getBudget(month)));
      // 每次预算变更只计算一次聚合，并完成一次告警判定。
      const summary = this.getSummary(month);
      const newAlerts = this.createAlertEvents(summary, `budget:${budgetId}:${nextVersion}`, null);
      // 补充当前响应的提醒历史，不重复执行一次业务聚合。
      summary.recentAlerts = [...newAlerts, ...summary.recentAlerts]
        .sort((a, b) => b.id - a.id)
        .slice(0, 12);
      return { budget: this.getBudget(month), summary, newAlerts };
    });
  }

  getSummary(month = currentMonth()) {
    assertMonth(month);
    const budget = this.getBudget(month);
    const budgetMap = new Map(budget.categories.map((c) => [c.categoryId, c.amountCents]));
    const spentRows = this.db.prepare(`
      SELECT category_id, SUM(amount_cents) AS spent_cents, COUNT(*) AS item_count
      FROM transactions
      WHERE deleted_at IS NULL AND substr(date, 1, 7) = ?
      GROUP BY category_id
    `).all(month);
    const spentMap = new Map(spentRows.map((row) => [row.category_id, row.spent_cents]));
    const categories = CATEGORIES.map((category) => {
      const budgetCents = budgetMap.get(category.id) ?? 0;
      const spentCents = spentMap.get(category.id) ?? 0;
      const usage = budgetCents > 0 ? spentCents / budgetCents : null;
      return {
        ...category,
        budgetCents,
        spentCents,
        remainingCents: budgetCents - spentCents,
        transactionCount: spentRows.find((row) => row.category_id === category.id)?.item_count ?? 0,
        usage,
        status: usageStatus(usage)
      };
    });
    const totalSpentCents = spentRows.reduce((sum, row) => sum + row.spent_cents, 0);
    const recentAlerts = this.db.prepare(`
      SELECT * FROM alert_events WHERE month = ? ORDER BY id DESC LIMIT 12
    `).all(month).map(alertFromRow);
    return {
      month,
      totalBudgetCents: budget.totalCents,
      totalSpentCents,
      remainingCents: budget.totalCents - totalSpentCents,
      usage: budget.totalCents > 0 ? totalSpentCents / budget.totalCents : null,
      status: usageStatus(budget.totalCents > 0 ? totalSpentCents / budget.totalCents : null),
      daysInMonth: daysInMonth(month),
      categories,
      transactionCount: spentRows.reduce((sum, row) => sum + row.item_count, 0),
      recentAlerts
    };
  }

  listTransactions(month = currentMonth()) {
    assertMonth(month);
    return this.db.prepare(`
      SELECT * FROM transactions WHERE deleted_at IS NULL AND substr(date, 1, 7) = ? ORDER BY date DESC, id DESC
    `).all(month).map(transactionFromRow);
  }

  createAlertEvents(summary, sourceEventId, batchId) {
    const inserted = [];
    const now = nowIso();
    for (const category of summary.categories) {
      this.db.prepare(`UPDATE alert_events SET read_at=COALESCE(read_at,?)
        WHERE month=? AND category_id=? AND (?=0 OR threshold * ? > 100 * ?)`)
        .run(now, summary.month, category.id, category.budgetCents, category.budgetCents, category.spentCents);
      if (category.usage === null) continue;
      for (const threshold of [80, 90, 100].filter((value) => category.spentCents * 100 >= category.budgetCents * value)) {
        const processKey = `${sourceEventId}:${summary.month}:${category.id}:${threshold}`;
        const alertKey = `${summary.month}:${category.id}:${threshold}`;
        const result = this.db.prepare(`
          INSERT OR IGNORE INTO alert_events
            (month, category_id, threshold, process_key, alert_key, source_event_id, batch_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          summary.month,
          category.id,
          threshold,
          processKey,
          alertKey,
          sourceEventId,
          batchId,
          now
        );
        if (result.changes === 1) {
          inserted.push(alertFromRow(
            this.db.prepare('SELECT * FROM alert_events WHERE id = ?').get(Number(result.lastInsertRowid))
          ));
        }
      }
    }
    return inserted;
  }

  // 调用方在同一事务中处理流水和可能需要保存的同步回执。
  insertManualEntry({ amountCents, categoryId, date, note }) {
    const committedAt = nowIso();
    const result = this.db.prepare(`
      INSERT INTO transactions(amount_cents,category_id,date,note,source,created_at,updated_at)
      VALUES (?,?,?,?,'manual',?,?)
    `).run(amountCents, categoryId, date, note, committedAt, committedAt);
    const transactionId = Number(result.lastInsertRowid);
    const summary = this.getSummary(date.slice(0, 7));
    const newAlerts = this.createAlertEvents(summary, 'manual:' + transactionId, null);
    return { transactionId, committedAt, newAlerts };
  }

  syncOfflineEntry(operationId, entry) {
    const { amountCents, categoryId, date, note } = entry;
    const requestHash = sha256(JSON.stringify([amountCents, categoryId, date, note]));
    return inTransaction(this.db, () => {
      const saved = this.db.prepare(
        'SELECT request_hash, result_json FROM offline_manual_entries WHERE operation_id = ?'
      ).get(operationId);
      if (saved) {
        if (saved.request_hash !== requestHash) {
          throw new HttpError(409, 'IDEMPOTENCY_MISMATCH', '该操作编号已用于另一笔内容不同的流水');
        }
        return { ...JSON.parse(saved.result_json), idempotentReplay: true };
      }

      const receipt = {
        operationId, status: 'committed', transactionCount: 1, totalCents: amountCents,
        ...this.insertManualEntry(entry), idempotentReplay: false
      };
      this.db.prepare(`
        INSERT INTO offline_manual_entries(operation_id, request_hash, result_json) VALUES (?,?,?)
      `).run(operationId, requestHash, JSON.stringify(receipt));
      return receipt;
    });
  }

  commitBatch(batchId, { confirmToken, candidateVersion, itemIds }) {
    const initial = this.getBatchRow(batchId);
    // 先证明确认令牌归属，已提交结果也不能仅凭猜到的 batchId 重复读取。
    if (!tokenMatches(confirmToken, initial.confirm_token_hash)) {
      throw new HttpError(401, 'INVALID_CONFIRM_TOKEN', '确认令牌无效，请重新解析或刷新候选');
    }
    if (!Array.isArray(itemIds) || itemIds.length === 0 || itemIds.length > 5) {
      throw new HttpError(400, 'EMPTY_SELECTION', '至少选择一笔后才能提交');
    }
    if (new Set(itemIds).size !== itemIds.length || itemIds.some((id) => !Number.isInteger(id) || id < 1)) {
      throw new HttpError(400, 'INVALID_SELECTION', '所选条目编号不合法或重复');
    }

    return inTransaction(this.db, () => {
      const batch = this.getBatchRow(batchId);
      if (!tokenMatches(confirmToken, batch.confirm_token_hash)) throw new HttpError(409, 'STALE_TOKEN', '候选已更新');
      if (batch.status === 'committed') {
        const saved = JSON.parse(batch.result_json);
        const savedSelection = saved.transactions.map((transaction) => transaction.itemId).sort((a, b) => a - b);
        const requestedSelection = [...itemIds].sort((a, b) => a - b);
        if (candidateVersion !== batch.candidate_version
          || savedSelection.join(',') !== requestedSelection.join(',')) {
          throw new HttpError(
            409,
            'IDEMPOTENCY_MISMATCH',
            '同一确认令牌不能提交不同的候选版本或条目集合，请查询首次提交结果'
          );
        }
        return { ...saved, idempotentReplay: true };
      }
      if (Date.parse(batch.expires_at) <= Date.now()) {
        throw new HttpError(410, 'BATCH_EXPIRED', '候选已过期，请重新解析');
      }
      if (candidateVersion !== batch.candidate_version) {
        throw new HttpError(409, 'VERSION_CONFLICT', '候选版本已变化，不能提交旧确认结果');
      }

      const selected = this.db.prepare(`
        SELECT * FROM entry_items WHERE batch_id = ? AND item_id IN (
          SELECT value FROM json_each(?)
        ) ORDER BY item_id
      `).all(batchId, JSON.stringify(itemIds));
      if (selected.length !== itemIds.length) {
        throw new HttpError(400, 'INVALID_SELECTION', '所选条目不包含于当前批次');
      }

      // 提交时重新执行全部不变量，绝不信任候选生成阶段或前端的状态标记。
      for (const row of selected) {
        const normalized = normalizeCandidates([{
          itemId: row.item_id,
          amountCents: row.amount_cents,
          categoryId: row.category_id,
          date: row.date,
          evidence: row.evidence,
          confidence: row.confidence
        }], { source: batch.source })[0];
        if (row.status !== 'valid' || normalized.status !== 'valid') {
          throw new HttpError(
            422,
            'ITEM_NEEDS_INFO',
            `第 ${row.item_id} 笔尚未通过确认：${normalized.reason ?? row.reason}`
          );
        }
      }

      const insert = this.db.prepare(`
        INSERT INTO transactions
          (batch_id, item_id, amount_cents, category_id, date, note, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      selected.forEach((row) => {
        insert.run(
          batchId,
          row.item_id,
          row.amount_cents,
          row.category_id,
          row.date,
          batch.source === 'manual' ? (row.note ?? row.evidence) : '',
          batch.source,
          nowIso(), nowIso()
        );
        this.db.prepare(
          "UPDATE entry_items SET status = 'saved' WHERE batch_id = ? AND item_id = ?"
        ).run(batchId, row.item_id);
      });

      const months = [...new Set(selected.map((row) => row.date.slice(0, 7)))];
      const summaries = {};
      const newAlerts = [];
      for (const month of months) {
        // 每个受影响的月份各重算、判定一次，而不是每条交易重复执行。
        summaries[month] = this.getSummary(month);
        newAlerts.push(...this.createAlertEvents(summaries[month], `batch:${batchId}`, batchId));
      }

      const transactions = this.db.prepare(
        'SELECT * FROM transactions WHERE batch_id = ? ORDER BY item_id'
      ).all(batchId).map(transactionFromRow);
      const result = {
        batchId,
        status: 'committed',
        transactionCount: selected.length,
        totalCents: selected.reduce((sum, row) => sum + row.amount_cents, 0),
        transactions,
        summaries,
        summary: summaries[currentMonth()] ?? summaries[months[0]],
        newAlerts,
        committedAt: nowIso(),
        idempotentReplay: false
      };
      const update = this.db.prepare(`
        UPDATE entry_batches
        SET status = 'committed', result_json = ?, committed_at = ?
        WHERE id = ? AND status = 'draft'
      `);
      const write = update.run(JSON.stringify(result), result.committedAt, batchId);
      if (write.changes !== 1) {
        throw new HttpError(409, 'COMMIT_CONFLICT', '批次状态冲突，请查询首次提交结果');
      }
      return result;
    });
  }

}
