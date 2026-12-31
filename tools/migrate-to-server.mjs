#!/usr/bin/env node
/**
 * 轻账 · 历史账迁移到自建服务器
 *
 * 用法：
 *   node tools/migrate-to-server.mjs <输入.json> <服务器地址> [口令]
 *
 * 输入可以是两种：
 *   1. 私有仓库的 private-data.json（{ records: [...] }）—— 全量历史账
 *   2. 云同步「导出备份」得到的 qingzhang-backup-*.json（{ state: {...} }）—— 增量 store
 *
 * 口令不传则读环境变量 LEDGER_PASSWORD；都不给会提示输入。
 * 走服务器 /api/login 换令牌，再 /api/import 整份导入（导入前旧版自动留在 backups/）。
 */
import fs from 'node:fs';

const [file, urlArg, pwArg] = process.argv.slice(2);
if (!file || !urlArg) {
  console.error('用法：node tools/migrate-to-server.mjs <输入.json> <服务器地址> [口令]');
  process.exit(1);
}
const base = urlArg.replace(/\/+$/, '');
const password = pwArg || process.env.LEDGER_PASSWORD || '';
if (!password) {
  console.error('请传入口令，或设置环境变量 LEDGER_PASSWORD');
  process.exit(1);
}

let raw;
try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
catch (e) { console.error('读不了输入文件：' + e.message); process.exit(1); }

/* 归一成服务器认识的增量 store：added / edited / deleted / weights / ... */
let state;
if (raw && Array.isArray(raw.records)) {
  /* private-data.json：全量记录全部作为 added，逐条补稳定 id */
  state = {
    added: raw.records.map((r, i) => ({
      date: String(r.date || '').slice(0, 10),
      type: r.type === 'income' ? 'income' : 'expense',
      amount: Number(r.amount) || 0,
      category: String(r.category || '娱乐'),
      sub: String(r.sub || ''),
      note: String(r.note || ''),
      id: String(r.id || ('seed-' + i))
    })),
    edited: {}, deleted: [],
    weights: raw.weights && typeof raw.weights === 'object' ? raw.weights : {},
    weightCleared: [],
    pay: raw.pay || null
  };
} else if (raw && raw.state && typeof raw.state === 'object') {
  state = raw.state;
} else if (raw && Array.isArray(raw.added)) {
  state = raw;
} else {
  console.error('输入格式不认识：需要 { records:[...] } 或 { state:{ added:[...] } }');
  process.exit(1);
}

async function post(path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  if (!r.ok) throw new Error('HTTP ' + r.status + (data && data.error ? ' · ' + data.error : ' · ' + text.slice(0, 120)));
  return data;
}

(async () => {
  const login = await post('/api/login', { password }, '');
  const res = await post('/api/import', { state }, login.token);
  console.log('导入成功：rev ' + res.rev + ' · added ' + (res.added || []).length +
    ' · edited ' + Object.keys(res.edited || {}).length + ' · 服务器 ' + base);
})().catch(e => {
  console.error('导入失败：' + e.message);
  process.exit(1);
});
