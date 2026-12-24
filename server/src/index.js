import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup } from './db.js';
import { router } from './routes.js';

const app = express();
const PORT = Number(process.env.PORT) || 3001;

app.use(express.json({ limit: '64kb' }));

// 简单请求日志，不记录正文（NFR-SE-03）
app.use((req, _res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.path}`);
  next();
});

app.use('/api', router);
app.use('/api', (_req,res) => res.status(404).json({error:'接口不存在'}));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(__dirname, '../../client/dist');

if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error('请求失败', err.code || err.name);
  const message = err.type === 'entity.parse.failed' ? 'JSON 格式错误' : err.message;
  res.status(status).json({ error: status >= 500 ? '服务内部错误' : message, code: err.code });
});

cleanup();
setInterval(cleanup, 3600000).unref();
app.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  console.log(`SmartBudget API listening on http://localhost:${PORT}`);
});
