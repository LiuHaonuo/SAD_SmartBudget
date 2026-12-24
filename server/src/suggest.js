import { CATEGORIES, BUDGET_BASIS, HttpError, allocate, todayISO, MAX_AMOUNT_CENTS } from './domain.js';

const DEFAULT_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 2900;
const MAX_OUTPUT_TOKENS = 1200;

function templateRatios() {
  return Object.fromEntries(CATEGORIES.map(category => [category.id, category.ratio]));
}

function personalizedRatios(template, shares) {
  return Object.fromEntries(CATEGORIES.map(({ id }) => [
    id,
    0.6 * template[id] + 0.4 * (shares[id] ?? 0)
  ]));
}

function modelFailureCode(error) {
  if (error instanceof HttpError) return error.code;
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'MODEL_TIMEOUT';
  return 'MODEL_NETWORK_ERROR';
}

async function requestModel({ url, key, model, template, shares, personalized }) {
  const isDeepSeek = new URL(url).hostname === 'api.deepseek.com';
  const response = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: MAX_OUTPUT_TOKENS,
      response_format: { type: 'json_object' },
      ...(isDeepSeek && { thinking: { type: 'disabled' } }),
      messages: [
        {
          role: 'system',
          content: [
            '为个人月度预算给出分类建议。只返回合法 JSON 对象，不能输出 Markdown。',
            '对象必须包含且只包含以下 8 个分类 ID。每个分类的字段是 ratio（比例）和 basis（不超过 50 个汉字的个性化依据）。',
            'ratio 总和必须为 1，单项比例不超过 0.60。',
            '必须参考近期消费占比，并在基础建议比例之上进行有依据的调整。禁止无依据地平均分配或直接照抄模板。',
            '不要输出推理过程，只给 JSON。'
          ].join('\n')
        },
        {
          role: 'user',
          content: JSON.stringify({
            templateRatios: template,
            recent90DayCategoryShares: shares,
            deterministicPersonalizedBaseline: personalized
          })
        }
      ]
    })
  });

  if (!response.ok) throw new HttpError(502, `MODEL_HTTP_${response.status}`, '模型服务返回错误');
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new HttpError(502, 'MODEL_INVALID_JSON', '模型服务响应不是有效 JSON');
  }
  const choice = payload?.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new HttpError(502, 'MODEL_OUTPUT_TRUNCATED', '模型输出达到长度上限');
  }
  const content = choice?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new HttpError(502, 'MODEL_EMPTY_RESPONSE', '模型未返回建议内容');
  }

  let proposal;
  try {
    proposal = JSON.parse(content);
  } catch {
    throw new HttpError(502, 'MODEL_INVALID_JSON', '模型建议不是有效 JSON');
  }

  const expectedIds = CATEGORIES.map(category => category.id).sort();
  const receivedIds = Object.keys(proposal ?? {}).sort();
  if (expectedIds.length !== receivedIds.length
    || expectedIds.some((id, index) => id !== receivedIds[index])
    || !CATEGORIES.every(({ id }) => Number.isFinite(proposal[id]?.ratio)
      && proposal[id].ratio >= 0
      && typeof proposal[id].basis === 'string'
      && proposal[id].basis.trim().length > 0)) {
    throw new HttpError(502, 'MODEL_INVALID_SCHEMA', '模型建议缺少分类或个性化依据');
  }

  const sum = CATEGORIES.reduce((total, { id }) => total + proposal[id].ratio, 0);
  if (Math.abs(sum - 1) > 0.02 || CATEGORIES.some(({ id }) => proposal[id].ratio / sum > 0.6)) {
    throw new HttpError(502, 'MODEL_INVALID_RATIOS', '模型建议比例合计或单项比例不合法');
  }

  return {
    ratios: Object.fromEntries(CATEGORIES.map(({ id }) => [id, proposal[id].ratio / sum])),
    basis: Object.fromEntries(CATEGORIES.map(({ id }) => [id, proposal[id].basis.trim().slice(0, 120)]))
  };
}

export async function suggestBudget(db, { totalCents = 300000, useAI = true } = {}) {
  if (!Number.isInteger(totalCents) || totalCents < 0 || totalCents > MAX_AMOUNT_CENTS) {
    throw new HttpError(400, 'INVALID_TOTAL', '预算总额必须是有效的整数分');
  }

  const template = templateRatios();
  const today = todayISO();
  const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - 89 * 86400000).toISOString().slice(0, 10);
  const history = db.prepare(`SELECT category_id, SUM(amount_cents) AS spent
    FROM transactions
    WHERE deleted_at IS NULL AND date BETWEEN ? AND ?
    GROUP BY category_id`).all(oldest, today);
  const first = db.prepare('SELECT MIN(date) AS date FROM transactions WHERE deleted_at IS NULL').get().date;
  const historyIsComplete = Boolean(first && first <= oldest && history.length);

  let source = 'template';
  let note = historyIsComplete
    ? '模型未配置或已关闭，已使用预算模板。'
    : '消费历史不足 90 天，已使用内置模板。';
  let ratios = template;
  let basis = BUDGET_BASIS;

  if (historyIsComplete && history.some(row => CATEGORIES.some(c => c.id === row.category_id))) {
    const classified = history.filter(row => CATEGORIES.some(c => c.id === row.category_id));
    const totalSpent = classified.reduce((sum, item) => sum + item.spent, 0);
    const shares = Object.fromEntries(CATEGORIES.map(({ id }) => {
      const spent = history.find(item => item.category_id === id)?.spent ?? 0;
      return [id, totalSpent > 0 ? spent / totalSpent : 0];
    }));
    const personalized = personalizedRatios(template, shares);

    if (useAI && process.env.LLM_API_KEY && process.env.LLM_MODEL) {
      const url = process.env.LLM_API_URL || DEFAULT_URL;
      try {
        const suggestion = await requestModel({
          url,
          key: process.env.LLM_API_KEY,
          model: process.env.LLM_MODEL,
          template,
          shares: Object.fromEntries(CATEGORIES.map(({ id }) => [id, Number(shares[id].toFixed(4))])),
          personalized
        });
        // Blend the model's rationale and ratios with a deterministic data-derived baseline.
        // This ensures that identical model output still yields different recommendations
        // when two users' recent category shares differ.
        ratios = Object.fromEntries(CATEGORIES.map(({ id }) => [
          id,
          0.5 * suggestion.ratios[id] + 0.5 * personalized[id]
        ]));
        basis = Object.fromEntries(CATEGORIES.map(({ id }) => [
          id, `近 90 天消费占比 ${Math.round(shares[id]*100)}%。${suggestion.basis[id]}`
        ]));
        source = 'ai';
        note = 'AI 建议结合了近 90 天分类支出、预算模板与个性化比例基线。';
      } catch (error) {
        note = `模型建议未能通过校验（${modelFailureCode(error)}），已使用内置模板。`;
      }
    } else if (useAI) {
      note = '未配置 AI 服务，已使用内置模板。';
    }
  }

  const amounts = allocate(totalCents, ratios);
  return {
    source,
    totalCents,
    note,
    categories: CATEGORIES.map(({ id }) => ({
      categoryId: id,
      amountCents: amounts[id],
      basis: basis[id]
    }))
  };
}
