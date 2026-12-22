# 离线手动记账补交

适用于单用户、单账本的 UC-01 扩展流 7b 和 NFR-RE-02。用户确认离线保存时，前端为每笔流水生成一次 UUID，连同内容一起持久化。恢复联网后按保存顺序逐笔发送。服务端直接写入手动流水，无需先创建草稿或调用模型。

## 请求

`POST /api/offline/manual-entries`，使用 `Content-Type: application/json`。以下是独立测试账本中的一笔请求，全零 UUID 仅用于演示。

```json
{
  "operationId": "00000000-0000-0000-0000-000000000000",
  "amountCents": 2500,
  "categoryId": "food",
  "date": "2024-01-02",
  "note": "午饭"
}
```

金额为 1 至 100000000 的整数分。分类使用 `GET /api/categories` 返回的 ID。日期使用 YYYY-MM-DD，最晚为上海时间的明天。备注可省略，默认空字符串，最多 120 字。

## 首次入账与重试

首次成功返回 HTTP 200。月度汇总按消费日期计算，`committedAt` 是服务器实际入账时间。

```json
{
  "operationId": "00000000-0000-0000-0000-000000000000",
  "status": "committed",
  "transactionCount": 1,
  "totalCents": 2500,
  "transactionId": 1,
  "committedAt": "2026-12-22T13:25:21.199Z",
  "newAlerts": [],
  "idempotentReplay": false
}
```

服务重启后原样重试返回 HTTP 200。两种成功响应都可将该条移出待同步队列。回放包含首次生成的告警，前端应避免重复弹出提示。

```json
{
  "operationId": "00000000-0000-0000-0000-000000000000",
  "status": "committed",
  "transactionCount": 1,
  "totalCents": 2500,
  "transactionId": 1,
  "committedAt": "2026-12-22T13:25:21.199Z",
  "newAlerts": [],
  "idempotentReplay": true
}
```

## 冲突处理

沿用上面的 UUID，将 `amountCents` 改为 2600，服务端返回 HTTP 409。原账本仍只有一笔 2500 分的流水。

```json
{
  "error": "该操作编号已用于另一笔内容不同的流水",
  "code": "IDEMPOTENCY_MISMATCH"
}
```

遇到 409 时保留本地内容，提示用户核对服务端流水，避免自动换号重提。字段不合法时会返回 HTTP 400，提示用户修正。网络失败、超时或服务端 5xx 时保留原编号和原内容重试。
