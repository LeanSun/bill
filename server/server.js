'use strict';
/* ============================================================
   轻账 · Ledger — 同步后端
   零依赖：只用 Node 内置模块，不需要 npm install。
   职责：
     1. 保存账户数据（新增 / 修改 / 删除 三层增量 + 主题），落 JSON 文件
     2. 单用户口令登录，签发 HMAC 令牌，30 天有效
     3. 冲突检测：PUT 必须带 rev，rev 对不上返回 409 与当前文档
     4. 备份：每次写入前把旧版本归档，保留最近 N 份
     5. 顺带把静态站点也发出去（一个进程 = 站点 + API）
   ============================================================ */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

/* ---------------- 配置 ---------------- */
const ROOT = path.resolve(__dirname, '..');                     // 站点根目录
const DATA_DIR = path.resolve(process.env.LEDGER_DATA || path.join(__dirname, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.key');
const PASS_FILE = path.join(DATA_DIR, 'password.txt');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const TOKEN_TTL = Math.max(1, Number(process.env.TOKEN_TTL_DAYS || 30)) * 86400;
const MAX_BODY = Math.max(1, Number(process.env.MAX_BODY_MB || 8)) * 1024 * 1024;
const BACKUP_KEEP = Math.max(1, Number(process.env.BACKUP_KEEP || 20));
const QUIET = process.env.QUIET === '1';

/* GitHub 代理模式：服务端持有 GitHub 令牌（只存在于本机/服务器环境变量），
   前端只需口令登录 server.js，数据照旧落在私有仓库 LeanSun/bill-data。
   这样所有设备都不必填 GitHub 令牌，仓库里的 state.json 仍是唯一真身。 */
const GH_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const GH_OWNER = process.env.GH_OWNER || 'LeanSun';
const GH_REPO = process.env.GH_REPO || 'bill-data';
const GH_BRANCH = process.env.GH_BRANCH || 'main';
const GH_DATA_FILE = process.env.GH_DATA_FILE || 'private-data.json';
const GH_STATE_FILE = process.env.GH_STATE_FILE || 'state.json';
const GH_API = (process.env.GH_API || 'https://api.github.com').replace(/\/+$/, '');
const PROXY_MODE = !!GH_TOKEN;

/* 允许跨域的来源。线上静态站（GitHub Pages）要访问这里，必须列进来。
   ALLOWED_ORIGINS="https://leansun.github.io,http://127.0.0.1:8787" */
const ORIGINS = (process.env.ALLOWED_ORIGINS || '*')
  .split(',').map(s => s.trim()).filter(Boolean);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

/* ---------------- 口令与密钥 ---------------- */
function ensurePassword() {
  if (process.env.LEDGER_PASSWORD) return process.env.LEDGER_PASSWORD;
  if (fs.existsSync(PASS_FILE)) return fs.readFileSync(PASS_FILE, 'utf8').trim();
  const pw = crypto.randomBytes(9).toString('base64url');       // 12 位
  fs.writeFileSync(PASS_FILE, pw + '\n', { mode: 0o600 });
  console.log('\n[ledger] 首次运行，已生成访问口令：' + pw);
  console.log('[ledger] 已写入 ' + PASS_FILE + '，可随时改它或改用环境变量 LEDGER_PASSWORD\n');
  return pw;
}

function ensureSecret() {
  if (process.env.TOKEN_SECRET) return Buffer.from(process.env.TOKEN_SECRET);
  if (fs.existsSync(SECRET_FILE)) return Buffer.from(fs.readFileSync(SECRET_FILE, 'utf8').trim(), 'base64');
  const buf = crypto.randomBytes(32);
  fs.writeFileSync(SECRET_FILE, buf.toString('base64') + '\n', { mode: 0o600 });
  return buf;
}

let PASSWORD = ensurePassword();
const SECRET = ensureSecret();

/* ---------------- 存储 ---------------- */
const RE_WDATE = /^\d{4}-\d{2}-\d{2}$/;
function cleanWeights(w) {
  const out = {};
  if (!w || typeof w !== 'object' || Array.isArray(w)) return out;
  for (const k of Object.keys(w).slice(0, 5000)) {
    if (!RE_WDATE.test(k)) continue;
    const v = Number(w[k]);
    if (Number.isFinite(v) && v >= 20 && v <= 300) out[k] = Math.round(v * 10) / 10;
  }
  return out;
}
function cleanWeightCleared(a) {
  if (!Array.isArray(a)) return [];
  const out = [], seen = new Set();
  for (const k of a.slice(0, 5000)) {
    const s = String(k);
    if (RE_WDATE.test(s) && !seen.has(s)) { seen.add(s); out.push(s); }
  }
  return out;
}
/* 社保 / 报销那份数据：数字要有界、比例 0–100、报销金额 > 0。
   客户端升到 v2 布局后这里也要认 v2，否则新排布永远存不进服务器。 */
function cleanPay(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const num = (v, def) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
  const out = {
    base: num(o.base, 8477), wage: num(o.wage, 6400),
    perf: num(o.perf, 2425), subsidy: num(o.subsidy, 550), gap: num(o.gap, 32.075),
    rows: [], reimb: []
  };
  if (Array.isArray(o.rows)) {
    for (const r of o.rows.slice(0, 24)) {
      if (!r || !r.name) continue;
      out.rows.push({
        name: String(r.name).slice(0, 24),
        p: Math.max(0, Math.min(100, num(r.p, 0))),
        c: Math.max(0, Math.min(100, num(r.c, 0)))
      });
    }
  }
  if (Array.isArray(o.reimb)) {
    for (const r of o.reimb.slice(0, 500)) {
      if (!r) continue;
      const amt = Number(r.amount);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      out.reimb.push({
        id: String(r.id || '').slice(0, 40),
        note: String(r.note || '报销').slice(0, 40),
        amount: Math.round(amt * 100) / 100,
        date: RE_WDATE.test(String(r.date || '')) ? String(r.date) : ''
      });
    }
  }
  return out;
}
function cleanLayout(L) {
  if (!L || typeof L !== 'object' || !Array.isArray(L.order)) return null;
  const v = Number(L.v);
  /* 布局版本号随前端 DEFAULT_LAYOUT.v 递增（现已到 19），只要求是正整数，
     不再列白名单 —— 否则每次前端升版都要同步改后端，一漏就整块排布存不进去 */
  if (!Number.isInteger(v) || v < 1 || v > 9999) return null;
  const order = L.order.map(x => String(x).slice(0, 32)).slice(0, 40);
  const spans = {};
  if (L.spans && typeof L.spans === 'object') {
    for (const k of Object.keys(L.spans).slice(0, 40)) {
      const a = L.spans[k];
      if (!Array.isArray(a)) continue;
      spans[String(k).slice(0, 32)] = [
        Math.max(3, Math.min(12, Number(a[0]) || 12)),
        Math.max(1, Math.min(20, Number(a[1]) || 6))
      ];
    }
  }
  /* savedAt 随布局一起走：设备间按保存时间取新，避免旧排布覆盖刚调好的布局 */
  return Object.assign({ v, order, spans }, typeof L.savedAt === 'string' ? { savedAt: L.savedAt.slice(0, 32) } : {});
}
/* 随笔：整份存在 state 里跟着账本同步。v1.23.0 起正文是 Markdown 纯文本（md），
   客户端渲染前会先转义；这里只做字段白名单与体积上限，不信任客户端。
   旧版 v1.22.0 留下的 html / text 原样保留给前端迁移，迁移后只存 md。
   总量按 UTF-8 字节限制，保证 state.json 不超过 GitHub Contents API 的 1MB 读取上限。 */
const NOTE_MAX_TOTAL = 900 * 1024, NOTE_MAX_MD = 500000, NOTE_MAX_HTML = 500000, NOTE_MAX_COUNT = 4000;
function cleanNotes(a) {
  if (!Array.isArray(a)) return [];
  const out = [], seen = new Set();
  let total = 0;
  for (const n of a) {
    if (out.length >= NOTE_MAX_COUNT) break;
    if (!n || typeof n !== 'object') continue;
    const date = String(n.date || '');
    if (!RE_WDATE.test(date)) continue;
    let id = String(n.id || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48);
    if (!id) id = 'n' + out.length;
    if (seen.has(id)) continue;
    const item = { id, date, created: Number(n.created) || 0, updated: Number(n.updated) || 0 };
    if (typeof n.md === 'string') {
      const md = n.md.replace(/\r\n?/g, '\n').slice(0, NOTE_MAX_MD);
      if (!md.trim()) continue;
      item.md = md;
    } else {
      /* 旧版富文本随笔：留给前端 cleanNotes 转成 md */
      const html = String(n.html == null ? '' : n.html).slice(0, NOTE_MAX_HTML);
      const text = String(n.text == null ? '' : n.text).slice(0, 20000);
      if (!html && !text.trim()) continue;
      item.html = html;
      item.text = text;
    }
    const size = Buffer.byteLength(JSON.stringify(item), 'utf8') + 2;
    if (total + size > NOTE_MAX_TOTAL) break;
    total += size;
    seen.add(id);
    out.push(item);
  }
  return out;
}
const EMPTY = () => ({ rev: 0, updatedAt: null, added: [], edited: {}, deleted: [], theme: 'light', layout: null, weights: {}, weightCleared: [], pay: null, notes: [] });

function readState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const o = JSON.parse(raw);
    return {
      rev: Number(o.rev) || 0,
      updatedAt: o.updatedAt || null,
      added: Array.isArray(o.added) ? o.added : [],
      edited: (o.edited && typeof o.edited === 'object' && !Array.isArray(o.edited)) ? o.edited : {},
      deleted: Array.isArray(o.deleted) ? o.deleted : [],
      theme: o.theme === 'dark' ? 'dark' : 'light',
      layout: cleanLayout(o.layout),
      weights: cleanWeights(o.weights),
      weightCleared: cleanWeightCleared(o.weightCleared),
      pay: cleanPay(o.pay),
      notes: cleanNotes(o.notes)
    };
  } catch (e) {
    return EMPTY();
  }
}

/* 原子写：先写临时文件再 rename，断电也不会留下半截 JSON */
function writeStateAtomic(state) {
  const tmp = STATE_FILE + '.' + process.pid + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(state));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, STATE_FILE);
}

function backup(state) {
  if (!state.rev) return;                                       // 没有历史就没什么可备
  const name = 'state-r' + String(state.rev).padStart(4, '0') + '-' +
    new Date().toISOString().replace(/[:.]/g, '-') + '.json';
  try {
    fs.writeFileSync(path.join(BACKUP_DIR, name), JSON.stringify(state));
    const files = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.json')).sort();
    while (files.length > BACKUP_KEEP) {
      fs.unlinkSync(path.join(BACKUP_DIR, files.shift()));
    }
  } catch (e) {
    console.warn('[ledger] 备份失败（不影响写入）:', e.message);
  }
}

let STATE = readState();

/* ---------------- 校验 ---------------- */
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LIMITS = { records: 60000, str: 120, amount: 1e9 };

function cleanRecord(r) {
  if (!r || typeof r !== 'object') return null;
  const date = String(r.date || '');
  if (!RE_DATE.test(date)) return null;
  const type = r.type === 'income' ? 'income' : r.type === 'expense' ? 'expense' : null;
  if (!type) return null;
  const amount = Number(r.amount);
  if (!Number.isFinite(amount) || Math.abs(amount) > LIMITS.amount) return null;
  const s = (v, n) => String(v == null ? '' : v).slice(0, n || LIMITS.str);
  const rec = {
    date,
    type,
    amount: Math.round(amount * 100) / 100,
    category: s(r.category, 20),
    sub: s(r.sub, 20),
    note: s(r.note)
  };
  if (r.id) rec.id = s(r.id, 64);
  if (r.raw) rec.raw = s(r.raw, 20);
  return rec;
}

/* 整体校验：任何一条不合法就整体拒收，不做"部分写入"——
   半套数据比没有数据更难排查 */
function validatePayload(body) {
  if (!body || typeof body !== 'object') return { error: '请求体必须是 JSON 对象' };
  const added = Array.isArray(body.added) ? body.added : [];
  const deleted = Array.isArray(body.deleted) ? body.deleted.map(x => String(x).slice(0, 64)) : [];
  if (added.length > LIMITS.records) return { error: '记录数量超出上限' };
  if (deleted.length > LIMITS.records) return { error: '删除标记数量超出上限' };

  const outAdded = [];
  for (const r of added) {
    const c = cleanRecord(r);
    if (!c) return { error: '新增记录格式不合法：' + JSON.stringify(r).slice(0, 120) };
    outAdded.push(c);
  }

  const src = (body.edited && typeof body.edited === 'object' && !Array.isArray(body.edited)) ? body.edited : {};
  const outEdited = {};
  for (const k of Object.keys(src)) {
    const c = cleanRecord(src[k]);
    if (!c) return { error: '修改记录格式不合法：' + k };
    outEdited[String(k).slice(0, 64)] = c;
  }

  const theme = body.theme === 'dark' ? 'dark' : 'light';
  return {
    value: {
      added: outAdded, edited: outEdited, deleted, theme,
      layout: cleanLayout(body.layout),
      weights: cleanWeights(body.weights),
      weightCleared: cleanWeightCleared(body.weightCleared),
      pay: cleanPay(body.pay),
      notes: cleanNotes(body.notes)
    }
  };
}

/* ---------------- 令牌 ---------------- */
function b64(buf) { return Buffer.from(buf).toString('base64url'); }
function sign(payload) {
  const body = b64(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function verify(token) {
  if (typeof token !== 'string' || token.indexOf('.') < 0) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
  catch (e) { return null; }
  if (!payload || typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}
function issueToken() {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL;
  return { token: sign({ exp, iat: Math.floor(Date.now() / 1000) }), exp };
}

/* ---------------- 登录限流 ---------------- */
const attempts = new Map();                                     // ip -> { n, reset }
const LIMIT_WINDOW = 5 * 60 * 1000;
const LIMIT_MAX = 8;

function tooManyAttempts(ip) {
  const rec = attempts.get(ip);
  if (!rec || rec.reset < Date.now()) return false;
  return rec.n >= LIMIT_MAX;
}
function noteAttempt(ip, ok) {
  if (ok) { attempts.delete(ip); return; }
  const now = Date.now();
  const rec = attempts.get(ip);
  if (!rec || rec.reset < now) attempts.set(ip, { n: 1, reset: now + LIMIT_WINDOW });
  else rec.n += 1;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of attempts) if (rec.reset < now) attempts.delete(ip);
}, 60000).unref();

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) {
    /* 长度不等也要走一遍固定开销，避免用长度泄露信息 */
    crypto.timingSafeEqual(ba, ba);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

/* ---------------- HTTP 小工具 ---------------- */
function corsHeaders(req) {
  const origin = req.headers.origin || '';
  const allow = ORIGINS.indexOf('*') >= 0 ? '*' : (ORIGINS.indexOf(origin) >= 0 ? origin : '');
  const h = {};
  if (allow) {
    h['Access-Control-Allow-Origin'] = allow;
    if (allow !== '*') h['Vary'] = 'Origin';
    h['Access-Control-Allow-Headers'] = 'authorization,content-type';
    h['Access-Control-Allow-Methods'] = 'GET,PUT,POST,OPTIONS';
    h['Access-Control-Max-Age'] = '600';
    /* 公网 https 页面（GitHub Pages）回连本机 127.0.0.1 时，Chrome 的
       Private Network Access 会带这个预检头，不回它请求会被拦下。 */
    if (req.headers['access-control-request-private-network'] === 'true') {
      h['Access-Control-Allow-Private-Network'] = 'true';
    }
  }
  return h;
}

/* 基础安全响应头：所有响应统一带上。CSP 放行内联脚本（站点大量内联初始化与
   拼接 SVG），主要用来挡住外链脚本/对象/框架嵌套与点击劫持。 */
const SEC_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://maru.tw; font-src 'self' data:; connect-src 'self' https://api.github.com https://raw.githubusercontent.com http: https:; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

function sendJson(req, res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  const headers = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  }, SEC_HEADERS, corsHeaders(req));
  /* 账本全量数据几百 KB，走公网隧道时压一下能快 5 倍以上；浏览器 fetch 自动解压 */
  if (body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const gz = zlib.gzipSync(body, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    headers['Vary'] = 'Accept-Encoding';
    res.writeHead(code, headers);
    return res.end(req.method === 'HEAD' ? undefined : gz);
  }
  res.writeHead(code, headers);
  res.end(body);
}

function sendText(req, res, code, text) {
  const body = Buffer.from(String(text));
  res.writeHead(code, Object.assign({
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length
  }, SEC_HEADERS, corsHeaders(req)));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('payload too large'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function auth(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? verify(m[1].trim()) : null;
}

/* ---------------- 静态文件 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};
const GZIP_TYPES = /^(text\/|application\/(json|javascript))/;
const gzipCache = new Map();                                    // path -> { mtime, raw, gz }

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.indexOf('/server/') === 0 || rel.indexOf('/data/') === 0 ||
    rel.indexOf('/.git') === 0 || rel === '/server') {
    return sendText(req, res, 404, 'Not Found');
  }
  const file = path.resolve(ROOT, '.' + rel);
  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) return sendText(req, res, 404, 'Not Found');

  let st;
  try { st = fs.statSync(file); } catch (e) { st = null; }
  if (!st || !st.isFile()) return sendText(req, res, 404, 'Not Found');

  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const etag = 'W/"' + st.size.toString(16) + '-' + st.mtimeMs.toString(16) + '"';

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, Object.assign({ ETag: etag }, SEC_HEADERS, corsHeaders(req)));
    return res.end();
  }

  const headers = {
    'Content-Type': type,
    ETag: etag,
    /* 站点内容更新靠改名或换版本，不做长缓存；大文件单独放宽 */
    'Cache-Control': ext === '.html' ? 'no-cache' :
      (st.size > 300 * 1024 ? 'public, max-age=604800' : 'public, max-age=300'),
    'X-Content-Type-Options': 'nosniff'
  };
  Object.assign(headers, SEC_HEADERS, corsHeaders(req));

  const wantsGzip = GZIP_TYPES.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (wantsGzip) {
    let hit = gzipCache.get(file);
    if (!hit || hit.mtime !== st.mtimeMs || hit.size !== st.size) {
      hit = { mtime: st.mtimeMs, size: st.size, raw: fs.readFileSync(file) };
      hit.gz = zlib.gzipSync(hit.raw, { level: 6 });
      gzipCache.set(file, hit);
      if (gzipCache.size > 40) gzipCache.delete(gzipCache.keys().next().value);
    }
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = hit.gz.length;
    headers['Vary'] = (headers['Vary'] ? headers['Vary'] + ', ' : '') + 'Accept-Encoding';
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : hit.gz);
  }

  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

/* ---------------- GitHub 代理驱动 ---------------- */
function ghHeaders() {
  return {
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Authorization': 'Bearer ' + GH_TOKEN,
    'User-Agent': 'qingzhang-ledger'
  };
}
function ghContentUrl(file, withRef) {
  return GH_API + '/repos/' + encodeURIComponent(GH_OWNER) + '/' + encodeURIComponent(GH_REPO) +
    '/contents/' + String(file).split('/').map(encodeURIComponent).join('/') +
    (withRef ? ('?ref=' + encodeURIComponent(GH_BRANCH)) : '');
}
function parseJsonSafe(text) { try { return text ? JSON.parse(text) : null; } catch (e) { return null; } }

/* 国内直连 api.github.com 偶尔会被重置/超时（fetch failed）；读接口多重试几次再报错 */
async function ghFetchRead(url, opts, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(url, Object.assign({ signal: AbortSignal.timeout(30000) }, opts || {}));
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await new Promise(r => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw lastErr;
}

async function ghGet(file) {
  const r = await ghFetchRead(ghContentUrl(file, true), { headers: ghHeaders() });
  if (r.status === 404) return { status: 404, data: null, sha: '' };
  if (!r.ok) {
    const e = new Error('读取 ' + file + ' 失败（GitHub HTTP ' + r.status + '）');
    e.ghStatus = r.status;
    throw e;
  }
  const j = await r.json();
  let text = '';
  if (j && j.encoding === 'base64' && j.content) {
    text = Buffer.from(String(j.content).replace(/\s+/g, ''), 'base64').toString('utf8');
  }
  return { status: 200, data: parseJsonSafe(text), sha: (j && j.sha) || '' };
}

async function ghPut(file, contentStr, sha, message) {
  const body = { message, content: Buffer.from(contentStr, 'utf8').toString('base64'), branch: GH_BRANCH };
  if (sha) body.sha = sha;
  const r = await fetch(ghContentUrl(file, false), {
    method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
    body: JSON.stringify(body)
  });
  if (r.status === 409 || r.status === 422) return { conflict: true };
  if (!r.ok) {
    const e = new Error('写入 ' + file + ' 失败（GitHub HTTP ' + r.status + '）');
    e.ghStatus = r.status;
    throw e;
  }
  const j = await r.json();
  return { ok: true, sha: (j && j.content && j.content.sha) || '' };
}

/* 读一份完整快照：seed（private-data.json 全量种子）+ delta（state.json 增量）
   与前端原有 GitHub 模式完全同构，老设备用令牌、新设备用口令可共用同一仓库。 */
async function proxyRead() {
  const [seedR, stateR] = await Promise.all([
    ghGet(GH_DATA_FILE).catch(e => ({ status: e.ghStatus || 500, err: e.message })),
    ghGet(GH_STATE_FILE).catch(e => ({ status: e.ghStatus || 500, err: e.message }))
  ]);
  const seed = (seedR.status === 200 && seedR.data && Array.isArray(seedR.data.records)) ? seedR.data : null;
  const st = (stateR.status === 200 && stateR.data) ? stateR.data : null;
  const delta = {
    rev: Number(st && st.rev) || 0,
    updatedAt: (st && st.updatedAt) || null,
    added: Array.isArray(st && st.added) ? st.added : [],
    edited: (st && st.edited && typeof st.edited === 'object' && !Array.isArray(st.edited)) ? st.edited : {},
    deleted: Array.isArray(st && st.deleted) ? st.deleted : [],
    theme: (st && st.theme === 'dark') ? 'dark' : 'light',
    layout: cleanLayout(st && st.layout),
    weights: cleanWeights(st && st.weights),
    weightCleared: cleanWeightCleared(st && st.weightCleared),
    pay: cleanPay(st && st.pay),
    notes: cleanNotes(st && st.notes)
  };
  return { seed, delta, sha: stateR.sha || '', error: (seedR.err || stateR.err) || '' };
}

async function proxyWrite(body, opts) {
  opts = opts || {};
  const check = validatePayload(body);
  if (check.error) return { invalid: check.error };
  const cur = await proxyRead();
  if (cur.error && !cur.seed && !cur.delta.rev) return { upstreamError: cur.error };
  if (!opts.import && Number(body.rev) !== cur.delta.rev) {
    return { conflict: true, current: Object.assign({ seed: cur.seed, sha: cur.sha }, cur.delta) };
  }
  const next = Object.assign({}, check.value, {
    rev: cur.delta.rev + 1,
    updatedAt: new Date().toISOString()
  });
  const msg = (opts.import ? 'import: ' : 'sync: ') + new Date().toLocaleString('zh-CN', { hour12: false }) + ' · rev ' + next.rev;
  const put = await ghPut(GH_STATE_FILE, JSON.stringify(next, null, 2) + '\n', cur.sha, msg);
  if (put.conflict) {
    const again = await proxyRead();
    return { conflict: true, current: Object.assign({ seed: again.seed, sha: again.sha }, again.delta) };
  }
  return { state: Object.assign({ seed: cur.seed, sha: put.sha }, next) };
}

/* ---------------- API ---------------- */
async function handleApi(req, res, pathname) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(req, res, 200, {
      ok: true,
      rev: STATE.rev,
      records: STATE.added.length,
      updatedAt: STATE.updatedAt,
      mode: PROXY_MODE ? 'github-proxy' : 'local',
      repo: PROXY_MODE ? (GH_OWNER + '/' + GH_REPO) : '',
      time: new Date().toISOString()
    });
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    if (tooManyAttempts(ip)) return sendJson(req, res, 429, { error: '尝试过于频繁，5 分钟后再试' });
    let body;
    try { body = JSON.parse(await readBody(req) || '{}'); }
    catch (e) { return sendJson(req, res, 400, { error: '请求体不是合法 JSON' }); }
    const ok = safeEqual(body.password || '', PASSWORD);
    noteAttempt(ip, ok);
    if (!ok) return sendJson(req, res, 401, { error: '口令不对' });
    const t = issueToken();
    console.log('[ledger] 登录成功 ' + new Date().toISOString());
    return sendJson(req, res, 200, { token: t.token, exp: t.exp });
  }

  /* 以下全部需要令牌 */
  if (pathname.indexOf('/api/') === 0) {
    const claims = auth(req);
    if (!claims) return sendJson(req, res, 401, { error: '未登录或令牌已过期' });
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    if (PROXY_MODE) {
      try {
        const snap = await proxyRead();
        /* 种子文件（全量账本）读取失败时宁可报错让前端重试/回离线副本，也不能悄悄少掉底账 */
        if (snap.error && !snap.seed) return sendJson(req, res, 502, { error: snap.error });
        return sendJson(req, res, 200, Object.assign({ seed: snap.seed, sha: snap.sha }, snap.delta));
      } catch (e) { return sendJson(req, res, 502, { error: e.message }); }
    }
    return sendJson(req, res, 200, STATE);
  }

  if (pathname === '/api/state' && req.method === 'PUT') {
    let body;
    try { body = JSON.parse(await readBody(req) || '{}'); }
    catch (e) { return sendJson(req, res, 400, { error: '请求体不是合法 JSON' }); }
    if (PROXY_MODE) {
      try {
        const r = await proxyWrite(body);
        if (r.invalid) return sendJson(req, res, 422, { error: r.invalid });
        if (r.upstreamError) return sendJson(req, res, 502, { error: r.upstreamError });
        if (r.conflict) return sendJson(req, res, 409, {
          error: '版本冲突：云端仓库已被改动', conflict: true, current: r.current
        });
        return sendJson(req, res, 200, r.state);
      } catch (e) { return sendJson(req, res, 502, { error: e.message }); }
    }
    const check = validatePayload(body);
    if (check.error) return sendJson(req, res, 422, { error: check.error });

    const baseRev = Number(body.rev);
    if (!Number.isFinite(baseRev) || baseRev !== STATE.rev) {
      return sendJson(req, res, 409, {
        error: '版本冲突：服务器上的数据已被改动',
        conflict: true,
        current: STATE
      });
    }
    const next = Object.assign({}, check.value, {
      rev: STATE.rev + 1,
      updatedAt: new Date().toISOString()
    });
    backup(STATE);
    writeStateAtomic(next);
    STATE = next;
    if (!QUIET) console.log('[ledger] 写入 rev ' + next.rev + ' · +' + next.added.length + ' ~' + Object.keys(next.edited).length + ' -' + next.deleted.length);
    return sendJson(req, res, 200, STATE);
  }

  if (pathname === '/api/export' && req.method === 'GET') {
    let exportState = STATE;
    if (PROXY_MODE) {
      try {
        const snap = await proxyRead();
        exportState = Object.assign({ seed: snap.seed, sha: snap.sha }, snap.delta);
      } catch (e) { return sendJson(req, res, 502, { error: e.message }); }
    }
    const body = Buffer.from(JSON.stringify({ type: 'qingzhang-backup', exportedAt: new Date().toISOString(), state: exportState }, null, 2));
    res.writeHead(200, Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Content-Disposition': 'attachment; filename="qingzhang-backup-' + new Date().toISOString().slice(0, 10) + '.json"',
      'Cache-Control': 'no-store'
    }, corsHeaders(req)));
    return res.end(body);
  }

  if (pathname === '/api/import' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req) || '{}'); }
    catch (e) { return sendJson(req, res, 400, { error: '请求体不是合法 JSON' }); }
    const src = body.state && typeof body.state === 'object' ? body.state : body;
    if (PROXY_MODE) {
      try {
        const r = await proxyWrite(src, { import: true });
        if (r.invalid) return sendJson(req, res, 422, { error: r.invalid });
        if (r.upstreamError) return sendJson(req, res, 502, { error: r.upstreamError });
        if (r.conflict) return sendJson(req, res, 409, { error: '版本冲突：云端仓库已被改动', conflict: true, current: r.current });
        return sendJson(req, res, 200, r.state);
      } catch (e) { return sendJson(req, res, 502, { error: e.message }); }
    }
    const check = validatePayload(src);
    if (check.error) return sendJson(req, res, 422, { error: check.error });
    const next = Object.assign({}, check.value, {
      rev: STATE.rev + 1,
      updatedAt: new Date().toISOString()
    });
    backup(STATE);
    writeStateAtomic(next);
    STATE = next;
    return sendJson(req, res, 200, STATE);
  }

  return sendJson(req, res, 404, { error: '没有这个接口' });
}

/* ---------------- 主循环 ---------------- */
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://' + (req.headers.host || 'localhost')).pathname;
  } catch (e) { /* 保持默认 */ }

  res.on('finish', () => {
    if (QUIET) return;
    const ms = Date.now() - started;
    if (pathname.indexOf('/api/') === 0) {
      console.log(req.method + ' ' + pathname + ' ' + res.statusCode + ' ' + ms + 'ms');
    }
  });

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req));
    return res.end();
  }

  try {
    if (pathname.indexOf('/api/') === 0) return await handleApi(req, res, pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(req, res, 405, 'Method Not Allowed');
    return serveStatic(req, res, pathname);
  } catch (e) {
    if (e && e.code === 413) return sendJson(req, res, 413, { error: '请求体过大' });
    console.error('[ledger] 未捕获异常:', e);
    if (!res.headersSent) sendJson(req, res, 500, { error: '服务器内部错误' });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log('[ledger] 已启动 http://' + (HOST === '0.0.0.0' ? '127.0.0.1' : HOST) + ':' + PORT);
  /* 手机 / 平板同一个 Wi-Fi 下的入口：把本机内网地址都列出来 */
  if (HOST === '0.0.0.0') {
    const ifs = require('node:os').networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const a of ifs[name] || []) {
        if (a.family === 'IPv4' && !a.internal) console.log('[ledger] 局域网 http://' + a.address + ':' + PORT);
      }
    }
  }
  if (PROXY_MODE) console.log('[ledger] GitHub 代理模式：数据存于 ' + GH_OWNER + '/' + GH_REPO + '（' + GH_BRANCH + '），前端只需访问口令');
  else console.log('[ledger] 数据目录 ' + DATA_DIR + ' · 当前 rev ' + STATE.rev);
  console.log('[ledger] 允许来源 ' + (ORIGINS.join(', ') || '(无)'));
});

/* 收到退出信号先把当前数据刷一遍再关 */
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log('\n[ledger] 收到 ' + sig + '，正在退出…');
    try { writeStateAtomic(STATE); } catch (e) { /* noop */ }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
