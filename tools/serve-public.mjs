#!/usr/bin/env node
/**
 * 轻账 · 一键公网访问
 *
 *   node tools/serve-public.mjs
 *
 * 做三件事：
 *   1. 启动本机的轻账后端（server/server.js）
 *   2. 拉起 Cloudflare 临时隧道（cloudflared tunnel），把本机端口映射成 https 公网地址
 *   3. 打印这个地址：手机 / 外网打开它，就是同一个站点、同一份数据（数据仍落在
 *      你配置的 GitHub 私有仓库或 server/data，隧道只负责把页面送到浏览器）
 *
 * 注意：临时隧道（trycloudflare.com）地址每次重启都会变，且是公开域名 ——
 *       靠访问口令把门，停止本脚本即断开。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './load-env.mjs';

/* 单独运行本脚本也读 ledger.local.env（token、端口、数据目录等都在那） */
loadEnv();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = String(process.env.PORT || 8787);
const ORIGIN = 'http://127.0.0.1:' + PORT;
const DATA_DIR = process.env.LEDGER_DATA ? path.resolve(process.env.LEDGER_DATA) : path.join(ROOT, 'server', 'data');
const URL_FILE = path.join(DATA_DIR, 'tunnel-url.txt');
const VERBOSE = process.env.TUNNEL_VERBOSE === '1';

const isWin = process.platform === 'win32';
const CF_NAME = isWin ? 'cloudflared.exe' : 'cloudflared';
const LOCAL_CF = path.join(ROOT, 'server', 'bin', CF_NAME);

function log(msg) { console.log('[tunnel] ' + msg); }

/* ---------------- 1. 找到 cloudflared，没有就下载 ---------------- */
function findCloudflared() {
  if (process.env.CLOUDFLARED) {
    const p = process.env.CLOUDFLARED;
    if (fs.existsSync(p)) return p;
    log('环境变量 CLOUDFLARED 指向的文件不存在：' + p);
  }
  if (fs.existsSync(LOCAL_CF)) return LOCAL_CF;
  const r = spawnSync(isWin ? 'where' : 'which', ['cloudflared'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) {
    const first = r.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0];
    if (first && fs.existsSync(first)) return first;
  }
  return '';
}

async function downloadCloudflared() {
  let url = '';
  if (process.platform === 'win32') {
    url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
  } else if (process.platform === 'linux') {
    url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';
  } else {
    throw new Error('这个系统不支持自动下载 cloudflared，请手动安装（macOS: brew install cloudflared）');
  }
  log('没找到 cloudflared，正在下载到 server/bin/' + CF_NAME + '（约 40 MB，只有第一次需要）…');
  log('网络慢的话可以 Ctrl+C 停掉，先 `winget install --id Cloudflare.cloudflared` 装好再运行本脚本');
  fs.mkdirSync(path.dirname(LOCAL_CF), { recursive: true });
  const tmp = LOCAL_CF + '.part';
  const out = fs.createWriteStream(tmp);
  let got = 0;
  let total = 0;
  let headerAt = 0;
  const startAt = Date.now();
  let lastReport = Date.now();
  let lastGot = 0;
  let slowWarned = false;
  /* 放一个定时器报进度：网络卡在响应头时也能看到「还在等」，不是界面假死 */
  const tick = setInterval(() => {
    const now = Date.now();
    if (!headerAt) {
      log('仍在等待下载响应（网络较慢）… 已等 ' + Math.round((now - startAt) / 1000) + ' 秒');
      return;
    }
    const mb = (got / 1048576).toFixed(1);
    const speed = (got - lastGot) / 1048576 / ((now - lastReport) / 1000); // MB/s
    const pct = total ? ' / ' + (total / 1048576).toFixed(1) + ' MB（' + Math.floor(got / total * 100) + '%）' : ' MB';
    log('已下载 ' + mb + pct + '，速度 ' + speed.toFixed(2) + ' MB/s');
    if (!slowWarned && speed < 0.05) {
      slowWarned = true;
      log('网络很慢，可能要等很久：可 Ctrl+C 停掉，先 winget install --id Cloudflare.cloudflared，再运行本脚本');
    }
    lastReport = now;
    lastGot = got;
  }, 5000);
  try {
    const res = await fetch(url, { redirect: 'follow' });
    headerAt = Date.now();
    if (!res.ok) throw new Error('下载失败：HTTP ' + res.status);
    total = Number(res.headers.get('content-length') || 0);
    for await (const chunk of res.body) {
      got += chunk.length;
      out.write(chunk);
    }
    await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
    if (got < 5 * 1024 * 1024) {
      try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
      throw new Error('下载的文件不完整（' + got + ' 字节），已丢弃');
    }
    fs.renameSync(tmp, LOCAL_CF);
    if (!isWin) fs.chmodSync(LOCAL_CF, 0o755);
    log('下载完成：' + LOCAL_CF);
    return LOCAL_CF;
  } catch (e) {
    try { out.end(); } catch (e2) { /* ignore */ }
    try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
    throw e;
  } finally {
    clearInterval(tick);
  }
}

/* ---------------- 2. 等本机服务就绪 ---------------- */
async function waitServer(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(ORIGIN + '/api/health', { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        if (j && j.ok) return j;
      }
    } catch (e) { /* 还没起来 */ }
    await new Promise(r => setTimeout(r, 300));
  }
  return null;
}

/* ---------------- 主流程 ---------------- */
async function main() {
  /* 先找现成的 cloudflared；没有也先不下载 —— 先让本机服务起来，下载放在就绪之后 */
  let cfPath = findCloudflared();

  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT, env: process.env, stdio: 'inherit'
  });

  let cf = null;
  let stopping = false;
  function stop(code) {
    if (stopping) return;
    stopping = true;
    try { fs.unlinkSync(URL_FILE); } catch (e) { /* 可能不存在 */ }
    if (cf && !cf.killed) { try { cf.kill(); } catch (e) { /* ignore */ } }
    if (server && !server.killed) { try { server.kill(); } catch (e) { /* ignore */ } }
    setTimeout(() => process.exit(code == null ? 0 : code), 200);
  }
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  server.on('exit', (code) => {
    if (!stopping) { log('本机服务已退出（code ' + code + '），隧道一并停止'); stop(code || 0); }
  });

  const health = await waitServer(20000);
  if (!health) {
    log('本机服务 20 秒内没起来，先看上面的报错');
    stop(1);
    return;
  }
  log('本机服务已就绪：' + ORIGIN + (health.mode ? '（' + health.mode + '）' : ''));

  if (!cfPath) {
    try {
      cfPath = await downloadCloudflared();
    } catch (e) {
      console.error('\n[轻账] 公网隧道暂不可用（cloudflared 没准备好）：' + e.message);
      console.error('        本机和同一 WiFi 照常能记账：' + ORIGIN);
      console.error('        想开公网：先 winget install --id Cloudflare.cloudflared 再双击 start-ledger.cmd');
      return;
    }
  }

  log('正在建立公网隧道（Cloudflare）…');
  cf = spawn(cfPath, ['tunnel', '--no-autoupdate', '--url', ORIGIN], {
    cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe']
  });

  let announced = false;
  function onOut(buf) {
    const text = buf.toString('utf8');
    if (!announced) {
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m) {
        announced = true;
        const url = m[0];
        try {
          fs.mkdirSync(DATA_DIR, { recursive: true });
          fs.writeFileSync(URL_FILE, url + '\n' + new Date().toISOString() + '\n');
        } catch (e) { /* 写不了也不影响使用 */ }
        console.log('\n  ==================================================================');
        console.log('   公网地址已就绪（手机 / 外网用这个打开）：');
        console.log('');
        console.log('      ' + url);
        console.log('');
        console.log('   打开后：左下角「云同步」→ 选「自建服务器」，地址已自动填好，');
        console.log('   只填访问口令即可登录。等价的本机地址：' + ORIGIN);
        console.log('   这个地址每次重启都会变；关掉本窗口即断开公网访问。');
        console.log('  ==================================================================\n');
      }
    }
    if (VERBOSE) process.stdout.write(text);
  }
  cf.stdout.on('data', onOut);
  cf.stderr.on('data', (buf) => {
    onOut(buf);
    if (!VERBOSE && !announced) {
      /* 接管前如果出现错误，别让用户干等 */
      const t = buf.toString('utf8');
      if (/ERR|error|failed/i.test(t)) process.stderr.write(t);
    }
  });
  cf.on('exit', (code) => {
    if (stopping) return;
    log('隧道进程退出（code ' + code + '）' + (announced ? '' : '，未能拿到公网地址'));
    stop(code || 0);
  });

  /* 60 秒还没拿到地址就提示一下（不退出，网络慢时还能等到） */
  setTimeout(() => {
    if (!announced && !stopping) {
      log('还没拿到公网地址：检查网络能否访问 Cloudflare，或改用局域网地址 http://本机局域网IP:' + PORT);
    }
  }, 60000).unref();
}

main().catch(err => {
  console.error('[轻账] 启动失败：' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
