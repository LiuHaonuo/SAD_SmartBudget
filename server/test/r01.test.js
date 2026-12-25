import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.SMARTBUDGET_DB = ':memory:';
const { db } = await import('../src/db.js');
const { LedgerService } = await import('../src/service.js');
after(() => db.close());

const examples = [
  // [输入, 可确认的金额（分）与分类]。空数组表示必须澄清或转手动。
  ['早饭8午饭20', [[800,'food'],[2000,'food']]],
  ['今天打车30，顺便喝咖啡25，买书68', [[3000,'transport'],[2500,'food'],[6800,'education']]],
  ['购物1,200', [[120000,'shopping']]],
  ['2024年2月28日早饭8，2024年3月1日地铁3', [[800,'food'],[300,'transport']]],
  ['咖啡 12.50 元', [[1250,'food']]],
  ['买了 2 杯咖啡，共花 36 元', [[3600,'food']]],
  ['买了2杯咖啡，单价18元，实付36元', [[3600,'food']]],
  ['咖啡18元/杯，实付36元', [[3600,'food']]],
  ['咖啡18元一杯，共花36元', [[3600,'food']]],
  ['咖啡单价18元', []],
  ['买了2杯咖啡', []],
  ['电费账单编号 987654，实付 120 元', [[12000,'housing']]],
  ['咖啡订单号AB12345，实付25元', [[2500,'food']]],
  ['电费账单号123456', []],
  ['咖啡电话13900000000，实付25元', [[2500,'food']]],
  ['咖啡 25 元，但我没买', []],
  ['准备下周买书', []],
  ['计划买书68元', []],
  ['如果买咖啡25元会不会超预算', []],
  ['咖啡25元吗？', []],
  ['这本书报价68元', []],
  ['咖啡退款25元', []],
  ['地铁退回3元', []],
  ['午餐报销20元', []],
  ['收到转账收入100元', []],
  ['咖啡会员余额25', []],
  ['充电20', []],
  ['咖啡和书一共花68元', []],
  ['咖啡25元，实付20元', [[2000,'food']]],
  ['咖啡25元，实际支付20元', [[2000,'food']]],
  ['退我5元', []],
  ['退5元', []],
  ['转我10元', []],
];

function confirmed(batch) {
  return batch.items.filter(item => item.status === 'valid').map(item => [item.amountCents,item.categoryId]);
}
test('R-01 / 规则：关闭 AI 时，候选与预期金额和分类逐笔一致', async () => {
  const service = new LedgerService(db,{llmParser:async () => assert.fail('关闭 AI 后不应调用模型')});
  for (const [text,expected] of examples) {
    const batch = await service.parseText(text,{useAI:false});
    assert.deepEqual(confirmed(batch),expected,text);
    if (expected.length) assert.equal(batch.items.length,expected.length,text+' 不应多出伪候选');
    for (const item of batch.items.filter(item => item.status==='needs_info')) {
      assert.throws(() => service.commitBatch(batch.batchId,{
        confirmToken:batch.confirmToken, candidateVersion:batch.candidateVersion,itemIds:[item.itemId]
      }), {code:'ITEM_NEEDS_INFO'},text);
    }
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM transactions').get().n,0);
});
test('R-01 / 开启 AI：明确的消费跳过模型', async () => {
  let calls=0;
  const service = new LedgerService(db,{llmParser:async () => { calls++; return {items:[]}; }});
  for (const [text,expected] of examples.filter(([,entries])=>entries.length)) {
    const batch=await service.parseText(text);
    assert.equal(batch.llmStatus,'skipped',text);
    assert.deepEqual(confirmed(batch),expected,text);
  }
  assert.equal(calls,0);
});
test('R-01 / 模型替身：校验所引用数字的角色与原句意图', async () => {
  const cases = [
    ['买了2杯特调，共花36元','2杯',2,false],
    ['特调单价18元，实付36元','18元',18,false],
    ['账单编号987654，实付120元','987654',987654,false],
    ['特调电话13900000000，实付25元','13900000000',13900000000,false],
    ['咖啡25元，但我没买','咖啡25',25,false],
    ['咖啡会员余额25','余额25',25,false],
    ['午饭报销20元','午饭报销20',20,false],
    ['准备买书68元','买书68',68,false],
    ['特调25元，已经付了','特调25元',25,true],
    ['买了2杯特调，共花36元','共花36元',36,true],
  ];
  for (const [text,evidence,amount,valid] of cases) {
    const service = new LedgerService(db,{llmParser:async () => ({
      items:[{amount,evidence,categoryId:'food',confidence:0.99}]
    })});
    const batch = await service.parseText(text);
    assert.equal(batch.llmStatus,'used',text);
    assert.deepEqual(confirmed(batch),valid ? [[amount*100,'food']] : [],text);
    if (!valid) assert.equal(batch.items[0].amountCents,null,text);
  }
  // 实付场景下，模型若引用“实付前”的原价/标价也必须被拒绝；正确引用实付金额才放行。
  const { checkModelExpenses, todayISO } = await import('../src/domain.js');
  const blocked = checkModelExpenses([
    { amountCents:2500, categoryId:'food', date:todayISO(), evidence:'咖啡25元', confidence:0.99, status:'valid' }
  ], '咖啡25元，实付20元', todayISO());
  assert.equal(blocked[0].status,'needs_info');
  const allowed = checkModelExpenses([
    { amountCents:2000, categoryId:'food', date:todayISO(), evidence:'实付20元', confidence:0.99, status:'valid' }
  ], '咖啡25元，实付20元', todayISO());
  assert.equal(allowed[0].status,'valid');
});
test('R-01 / 模型故障：回退后仍按规则阻止不确定支出', async () => {
  const service = new LedgerService(db,{llmParser:async () => { throw new Error('离线'); }});
  for (const [text] of examples.filter(([,entries])=>!entries.length)) {
    const batch = await service.parseText(text);
    assert.equal(batch.llmStatus,'failed',text);
    assert.deepEqual(confirmed(batch),[],text);
  }
});
