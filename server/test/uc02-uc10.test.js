import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.SMARTBUDGET_DB = ':memory:';
const { db } = await import('../src/db.js');
const { CATEGORIES, todayISO } = await import('../src/domain.js');
const { suggestBudget } = await import('../src/suggest.js');
after(() => db.close());

function shiftedDate(daysAgo) {
  const date = new Date(`${todayISO()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

function setSyntheticHistory(foodCents, transportCents) {
  db.exec('DELETE FROM transactions');
  const insert = db.prepare(`INSERT INTO transactions
    (amount_cents,category_id,date,note,source,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?)`);
  const stamp = new Date().toISOString();
  insert.run(10000,'food',shiftedDate(92),'older-than-window','manual',stamp,stamp);
  insert.run(1,'health',shiftedDate(89),'window-boundary','manual',stamp,stamp);
  insert.run(foodCents,'food',shiftedDate(10),'synthetic-private-note','manual',stamp,stamp);
  insert.run(transportCents,'transport',shiftedDate(5),'synthetic-private-note','manual',stamp,stamp);
}

function modelProposal(ratios = Object.fromEntries(CATEGORIES.map(category => [category.id, category.ratio]))) {
  return JSON.stringify(Object.fromEntries(CATEGORIES.map(category => [category.id, {
    ratio: ratios[category.id],
    basis: `${category.name} 的试验建议`
  }])));
}

function withModel(testBody) {
  const keys = ['LLM_API_KEY','LLM_MODEL','LLM_API_URL'];
  const previous = Object.fromEntries(keys.map(key => [key,process.env[key]]));
  process.env.LLM_API_KEY = 'test-key';
  process.env.LLM_MODEL = 'deepseek-chat';
  process.env.LLM_API_URL = 'https://api.deepseek.com/chat/completions';
  return Promise.resolve().then(testBody).finally(() => {
    keys.forEach(key => previous[key] === undefined ? delete process.env[key] : process.env[key] = previous[key]);
  });
}

test('UC-02: 真实数据占比改变个性化比例，90 天外的流水和备注不外发', async () => withModel(async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = {url:String(url),options,body:JSON.parse(options.body)};
    return new Response(JSON.stringify({
      choices:[{finish_reason:'stop',message:{content:modelProposal()}}]
    }),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try {
    setSyntheticHistory(3200,800);
    const foodHeavy = await suggestBudget(db,{totalCents:12000});
    assert.equal(foodHeavy.source,'ai');
    assert.equal(request.url,'https://api.deepseek.com/chat/completions');
    assert.equal(request.options.signal instanceof AbortSignal,true);
    assert.equal(request.body.max_tokens,1200);
    assert.deepEqual(request.body.thinking,{type:'disabled'});
    assert.equal(request.body.messages[1].content.includes('synthetic-private-note'),false);
    const input = JSON.parse(request.body.messages[1].content);
    assert.equal(Object.hasOwn(input,"totalCents"),false);
    assert.equal(input.recent90DayCategoryShares.food,0.7998);
    assert.equal(input.recent90DayCategoryShares.transport,0.2);
    assert.equal(input.recent90DayCategoryShares.health,0.0002);

    setSyntheticHistory(800,3200);
    const transportHeavy = await suggestBudget(db,{totalCents:12000});
    assert.equal(transportHeavy.source,'ai');
    const firstShares = Object.fromEntries(foodHeavy.categories.map(item => [item.categoryId,item.amountCents]));
    const secondShares = Object.fromEntries(transportHeavy.categories.map(item => [item.categoryId,item.amountCents]));
    assert.ok(firstShares.food > secondShares.food);
    assert.ok(secondShares.transport > firstShares.transport);
    assert.equal(foodHeavy.categories.reduce((sum,item)=>sum+item.amountCents,0),12000);
    assert.equal(transportHeavy.categories.reduce((sum,item)=>sum+item.amountCents,0),12000);
    assert.ok(foodHeavy.categories.every(item => item.basis));
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM export_audit').get().count,0);
  } finally {
    globalThis.fetch = originalFetch;
  }
}));

test('UC-02: 截断、空响应、非法 JSON 和不合法比例说明具体失败原因并安全回退', async () => withModel(async () => {
  const originalFetch = globalThis.fetch;
  const failures = [
    [{finish_reason:'length',message:{content:'{'}},'MODEL_OUTPUT_TRUNCATED'],
    [{finish_reason:'stop',message:{content:''}},'MODEL_EMPTY_RESPONSE'],
    [{finish_reason:'stop',message:{content:'not json'}},'MODEL_INVALID_JSON'],
    [{finish_reason:'stop',message:{content:modelProposal(Object.fromEntries(CATEGORIES.map(category=>[category.id,0.2])))}},'MODEL_INVALID_RATIOS']
  ];
  try {
    setSyntheticHistory(3200,800);
    for (const [choice,code] of failures) {
      globalThis.fetch = async () => new Response(JSON.stringify({choices:[choice]}),{status:200});
      const result = await suggestBudget(db,{totalCents:12000});
      assert.equal(result.source,'template');
      assert.match(result.note,new RegExp(code));
      assert.equal(result.categories.reduce((sum,item)=>sum+item.amountCents,0),12000);
    }
    globalThis.fetch=async()=>new Response('{',{status:200,headers:{'Content-Type':'application/json'}});
    const invalidPayload=await suggestBudget(db,{totalCents:12000});
    assert.equal(invalidPayload.source,'template');
    assert.match(invalidPayload.note,/MODEL_INVALID_JSON/);
    globalThis.fetch = async () => { const error = new Error('deadline');error.name='TimeoutError';throw error; };
    const timeout = await suggestBudget(db,{totalCents:12000});
    assert.equal(timeout.source,'template');
    assert.match(timeout.note,/MODEL_TIMEOUT/);
  } finally {
    globalThis.fetch = originalFetch;
  }
}));

test('UC-02: AI 关闭或历史不满 90 天时不调用模型', async () => withModel(async () => {
  const originalFetch = globalThis.fetch;
  let calls=0;
  globalThis.fetch=async()=>{calls++;throw new Error('should not call model');};
  try {
    setSyntheticHistory(3200,800);
    assert.equal((await suggestBudget(db,{totalCents:12000,useAI:false})).source,'template');
    db.exec('DELETE FROM transactions');
    const stamp=new Date().toISOString();
    db.prepare(`INSERT INTO transactions(amount_cents,category_id,date,note,source,created_at,updated_at)
      VALUES (2000,'food',?,?, 'manual',?,?)`).run(shiftedDate(10),'recent only',stamp,stamp);
    const shortHistory=await suggestBudget(db,{totalCents:12000});
    assert.equal(shortHistory.source,'template');
    assert.match(shortHistory.note,/不足 90 天/);
    assert.equal(calls,0);
  } finally {
    globalThis.fetch=originalFetch;
  }
}));
