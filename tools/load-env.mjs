/**
 * 轻账 · 本机配置读取
 *
 * 配置写在仓库根目录的 ledger.local.env（已 gitignore，不会被传到 GitHub）。
 * 第一次运行若它不存在：从 ledger.local.env.example 生成一份，并把旧版
 * start-ledger.cmd 里填过的 set "KEY=VALUE" 自动搬过来（不必重填令牌）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENV_FILE = path.join(ROOT, 'ledger.local.env');
const ENV_EXAMPLE = path.join(ROOT, 'ledger.local.env.example');
const LEGACY_CMD = path.join(ROOT, 'start-ledger.cmd');

const KEYS = ['PORT', 'HOST', 'ALLOWED_ORIGINS', 'LEDGER_DATA', 'LEDGER_PASSWORD', 'GITHUB_TOKEN', 'GH_OWNER', 'GH_REPO', 'GH_BRANCH', 'TUNNEL'];

export function parseEnv(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[k] = v;
  }
  return out;
}

/* 旧版把配置写在 start-ledger.cmd 的 set "KEY=VALUE" 里。只搬白名单键，值非空的才搬。 */
function readLegacy() {
  if (!fs.existsSync(LEGACY_CMD)) return {};
  const text = fs.readFileSync(LEGACY_CMD, 'utf8');
  const out = {};
  const re = /^\s*set\s+"([A-Z_]+)=([^"]*)"\s*$/gm;
  let m;
  while ((m = re.exec(text))) {
    if (KEYS.includes(m[1]) && m[2] !== '') out[m[1]] = m[2];
  }
  return out;
}

function writeInitial() {
  const tpl = fs.existsSync(ENV_EXAMPLE)
    ? fs.readFileSync(ENV_EXAMPLE, 'utf8')
    : KEYS.map(k => k + '=').join('\n') + '\n';
  const legacy = readLegacy();
  let out = tpl;
  for (const k of Object.keys(legacy)) {
    const v = legacy[k];
    const re = new RegExp('^' + k + '=.*$', 'm');
    out = re.test(out) ? out.replace(re, () => k + '=' + v) : out + '\n' + k + '=' + v;
  }
  fs.writeFileSync(ENV_FILE, out);
  return Object.keys(legacy).length;
}

let loaded = false;

export function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) {
    const n = writeInitial();
    if (n > 0) {
      console.log('[轻账] 已生成配置文件 ledger.local.env（旧 start-ledger.cmd 里填过的 ' + n + ' 项已自动搬过去）');
      console.log('[轻账] 以后改配置请改 ledger.local.env，它不会上传 GitHub');
    } else {
      console.log('[轻账] 首次运行：已生成配置文件 ledger.local.env，可在里面填 GITHUB_TOKEN 等');
    }
  }
  const cfg = parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));
  for (const k of KEYS) {
    const v = cfg[k];
    /* 进程里已经显式传进来的环境变量优先（命令行覆盖配置用），配置只补空缺 */
    if (v !== undefined && v !== '' && !(k in process.env)) process.env[k] = v;
  }
  loaded = true;
  return cfg;
}
