import { CATEGORIES, BUDGET_BASIS, HttpError, allocate, todayISO, MAX_AMOUNT_CENTS } from './domain.js';

export async function suggestBudget(db, { totalCents = 300000, useAI = true }) {
  if (!Number.isInteger(totalCents) || totalCents < 0 || totalCents > MAX_AMOUNT_CENTS) {
    throw new HttpError(400,'INVALID_TOTAL','预算总额必须是有效的整数分');
  }
  const template = Object.fromEntries(CATEGORIES.map(c => [c.id,c.ratio]));
  let ratios = template;
  let basis = BUDGET_BASIS;
  let source = 'template';
  let note = '按内置模板分配，可逐项微调。';
  const today = todayISO();
  const history = db.prepare(`SELECT category_id,SUM(amount_cents) AS spent FROM transactions
    WHERE deleted_at IS NULL AND date BETWEEN date(?,'-89 days') AND ? GROUP BY category_id`).all(today,today);
  const first = db.prepare('SELECT MIN(date) AS date FROM transactions WHERE deleted_at IS NULL').get().date;
  const oldest = new Date(Date.parse(today)-89*86400000).toISOString().slice(0,10);
  if (!first || first > oldest || !history.length) note = '消费历史不足 90 天，已使用内置模板。';
  else if (useAI && process.env.LLM_API_KEY && process.env.LLM_MODEL) {
    try {
      const spent = history.reduce((sum,r) => sum+r.spent,0);
      const shares = Object.fromEntries(history.map(r => [r.category_id,Number((r.spent/spent).toFixed(4))]));
      const response = await fetch(process.env.LLM_API_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',{
        method:'POST', signal:AbortSignal.timeout(2500),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.LLM_API_KEY},
        body:JSON.stringify({ model:process.env.LLM_MODEL,temperature:0,max_tokens:500,response_format:{type:'json_object'},
          messages:[{role:'system',content:'基于模板与近90天分类占比建议预算。返回 JSON 对象，键为模板的全部分类，每项包含 ratio 和简短中文 basis。比例和为1，每项最多0.6。'},
                    {role:'user',content:JSON.stringify({template,shares})}] })
      });
      if (!response.ok) throw Error();
      const payload = await response.json();
      const proposal = JSON.parse(payload.choices[0].message.content);
      if (Object.keys(proposal).length !== CATEGORIES.length || !CATEGORIES.every(({id}) => {
        const item=proposal[id];
        return Number.isFinite(item?.ratio) && item.ratio>=0 && typeof item.basis==='string' && item.basis.trim().length>0;
      })) throw Error();
      const sum = CATEGORIES.reduce((acc,{id})=>acc+proposal[id].ratio,0);
      if (sum<=0 || CATEGORIES.some(({id})=>proposal[id].ratio/sum>0.6)) throw Error();
      ratios = Object.fromEntries(CATEGORIES.map(({id})=>[id,proposal[id].ratio/sum]));
      basis = Object.fromEntries(CATEGORIES.map(({id})=>[id,proposal[id].basis.slice(0,120)]));
      source = 'ai';
      note = 'AI 建议结合了近 90 天的分类消费占比。';
    } catch { note='模型暂时不可用，已使用内置模板。'; }
  }
  const amounts = allocate(totalCents,ratios);
  return { source,totalCents,note,categories:CATEGORIES.map(({id})=>({categoryId:id,amountCents:amounts[id],basis:basis[id]})) };
}
