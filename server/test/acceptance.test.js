import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.SMARTBUDGET_DB = ':memory:';
const { db } = await import('../src/db.js');
const { router } = await import('../src/routes.js');
const { todayISO,currentMonth } = await import('../src/domain.js');
let server,url;
before(async () => {
  const app = express();
  app.use(express.json(),router);
  app.use((err,req,res,next) => res.status(err.status || 500).json({error:err.message}));
  await new Promise(resolve => { server=app.listen(0,'127.0.0.1',resolve); });
  url='http://127.0.0.1:'+server.address().port;
});
after(async () => { await new Promise(resolve=>server.close(resolve)); db.close(); });
async function call(path, method='GET', data, status=200) {
  const response = await fetch(url+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result = await response.json();
  assert.equal(response.status,status,JSON.stringify(result));
  return result;
}
const parse = text => call('/parse','POST',{text,useAI:false});
const confirm = (draft,ids,status) => call('/batches/'+draft.batchId+'/commit','POST',{
  confirmToken:draft.confirmToken,candidateVersion:draft.candidateVersion,itemIds:ids
},status);
test('预算、候选选择、幂等、阈值、乐观锁、软删除和撤销共用账本',async () => {
  const month=currentMonth();
  const suggestion=await call('/budget/suggest','POST',{totalCents:10000,useAI:false});
  assert.equal(suggestion.source,'template');
  const budget={month,totalCents:10000,expectedVersion:0,categories:suggestion.categories};
  assert.equal((await call('/budget','PUT',budget)).version,1);
  assert.equal((await call('/budget','PUT',budget)).version,1);
  await call('/budget','PUT',{...budget, source:'template'},409);
  const draft=await parse('早饭8午饭30');
  assert.equal(draft.items.length,2);
  assert.equal((await call('/summary')).transactionCount,0);
  const result=await confirm(draft,[2]);
  assert.equal(result.totalCents,3000);
  assert.equal(result.newAlerts.length,3);
  assert.equal((await confirm(draft,[2])).idempotentReplay,true);
  await confirm(draft,[1],409);
  assert.equal((await call('/batches/'+draft.batchId)).result.totalCents,3000);
  const before=await call('/summary');
  assert.equal(before.alerts.length,3);
  await call('/alerts/'+before.alerts[0].id+'/read','POST',{});
  assert.equal((await call('/summary')).alerts.length,2);
  const [row]=(await call('/transactions')).items;
  const path='/transactions/'+row.id;
  const edit=await call(path,'PUT',{amountCents:1000,updatedAt:row.updatedAt});
  assert.equal((await call('/summary')).totalSpentCents,1000);
  await call(path,'PUT',{amountCents:2000,updatedAt:row.updatedAt},409);
  const deleted=await call(path,'DELETE',{updatedAt:edit.updatedAt});
  assert.equal((await call('/summary')).transactionCount,0);
  await call('/undo/'+deleted.undoToken,'POST',{});
  assert.equal((await call('/summary')).totalSpentCents,1000);
  assert.equal((await call('/summary')).alerts.length,0);
});
test('第二条写入失败整批回滚，同一确认请求恢复',async () => {
  const draft=await parse('地铁3，咖啡12');
  const before=(await call('/summary')).transactionCount;
  db.exec("CREATE TEMP TRIGGER fail_second BEFORE INSERT ON transactions WHEN NEW.item_id=2 BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  try { await confirm(draft,[1,2],500); } finally { db.exec('DROP TRIGGER fail_second'); }
  assert.equal((await call('/summary')).transactionCount,before);
  assert.equal((await call('/batches/'+draft.batchId)).status,'draft');
  assert.equal((await confirm(draft,[1,2])).transactionCount,2);
});
test('不确定分类经过人工校验；错误金额、日期、旧令牌均被拒绝',async () => {
  const draft=await parse('充电20');
  assert.equal(draft.items[0].status,'needs_info');
  await confirm(draft,[1],422);
  const changed=await call('/batches/'+draft.batchId,'PATCH',{candidateVersion:1,items:[{
    ...draft.items[0],categoryId:'housing',evidence:'人工核对 20',reviewed:true
  }]});
  await confirm(draft,[1],401);
  assert.equal((await confirm(changed,[1])).totalCents,2000);
  await call('/parse','POST',{text:'早饭1午饭2晚饭3打车4电影5买书6'},422);
  await call('/transactions','POST',{date:'2999-01-01',amountCents:12,categoryId:'food'},400);
  const manual=await call('/batches/manual','POST',{date:todayISO(),amountCents:1234,categoryId:'other',evidence:'票据'},201);
  assert.equal((await confirm(manual,[1])).totalCents,1234);
});

test('混合日期、隐私号码及真实模型适配器的可替换边界',async () => {
  const {LedgerService}=await import('../src/service.js');
  const {parseWithRules}=await import('../src/domain.js');
  const rows=parseWithRules('2024年2月28日早饭8，2024年3月1日地铁3').candidates;
  assert.deepEqual(rows.map(r=>r.date),['2024-02-28','2024-03-01']);
  let supplied;
  const service=new LedgerService(db,{llmParser:async input=>{
    supplied=input;
    return {items:[{amount:999,categoryId:'food',date:todayISO(),confidence:1,evidence:'午饭999'}]};
  }});
  const bad=await service.parseText('联系13900000000，充电20');
  assert.ok(!supplied.includes('13900000000'));
  assert.equal(bad.items[0].status,'needs_info');
  assert.equal(bad.items[0].amountCents,null);
  const offline=new LedgerService(db,{llmParser:async()=>{throw new Error('timeout');}});
  const fallback=await offline.parseText('充电20');
  assert.equal(fallback.llmStatus,'failed');
  assert.equal(fallback.items[0].amountCents,2000);
});
