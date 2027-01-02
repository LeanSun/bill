#!/usr/bin/env node
/**
 * 轻账 · 一键公网访问
 *
 *   node tools/serve-public.mjs
 *
 * 做三件事：
 *   1. 启动本机的轻账后端（server/server.js）
 *   2. 拉起临时隧道，把本机端口映射成 https 公网地址：依次尝试
 *      Cloudflare（cloudflared tunnel）→ Tunnelmole（npm 小包，HTTPS 中继，实测最快）→
 *      Pinggy（系统自带 ssh，免安装）；哪个通了用哪个
 *   3. 打印这个地址：手机 / 外网打开它，就是同一个站点、同一份数据（数据仍落在
 *      你配置的 GitHub 私有仓库或 server/data，隧道只负责把页面送到浏览器）
 *
 * 注意：临时隧道（trycloudflare.com）地址每次重启都会变，且是公开域名 ——
 *       靠访问口令把门，停止本脚本即断开。
 */
import fs from 'node:fs';
import os from 'node:os';
import dns from 'node:dns/promises';
import net from 'node:net';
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

/* ---------------- 1.3 Tunnelmole：npm 小包，免注册免交互，HTTPS 中继直连（实测比 SSH 通道快得多） ---------------- */
const TM_DIR = path.join(ROOT, 'server', 'bin', 'tm');
const TM_ENTRY = path.join(TM_DIR, 'node_modules', 'tunnelmole', 'dist', 'bin', 'tunnelmole.js');

function findTunnelmole() {
  return fs.existsSync(TM_ENTRY) ? TM_ENTRY : '';
}

/* 用「当前这个 node」自带的 npm-cli.js 来装包：双击启动时 PATH 里可能根本没有 npm
   （node 是脚本自己找出来的），退一步才去 PATH 里喊 npm */
function npmRunner(args) {
  const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(cli)) return { cmd: process.execPath, args: [cli].concat(args), opts: {} };
  if (isWin) return { cmd: 'npm.cmd', args, opts: { shell: true } };
  return { cmd: 'npm', args, opts: {} };
}

function installTunnelmole() {
  if (findTunnelmole()) return TM_ENTRY;
  log('正在安装备用隧道组件 Tunnelmole 到 server/bin/tm/（约 20 秒，只有第一次需要）…');
  try {
    fs.mkdirSync(TM_DIR, { recursive: true });
    const pkg = path.join(TM_DIR, 'package.json');
    if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, JSON.stringify({ name: 'qz-tunnel', private: true, version: '1.0.0' }, null, 2));
    const regs = ['https://registry.npmmirror.com', ''];
    for (const reg of regs) {
      const args = ['install', 'tunnelmole', '--no-audit', '--no-fund', '--loglevel=error'];
      if (reg) args.push('--registry=' + reg);
      const spec = npmRunner(args);
      const r = spawnSync(spec.cmd, spec.args, Object.assign({ cwd: TM_DIR, stdio: 'inherit', timeout: 150000 }, spec.opts));
      if (findTunnelmole()) return TM_ENTRY;
      if (r.error) log('npm 调用失败：' + r.error.message);
    }
  } catch (e) {
    log('Tunnelmole 安装失败：' + e.message);
  }
  return '';
}

/* ---------------- 1.5 备用通道：找系统自带的 ssh（Pinggy 走它，免安装） ---------------- */
function findSsh() {
  if (process.env.SSH_BIN && fs.existsSync(process.env.SSH_BIN)) return process.env.SSH_BIN;
  const r = spawnSync(isWin ? 'where' : 'which', ['ssh'], { encoding: 'utf8' });
  const list = r.status === 0
    ? r.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean).filter(p => fs.existsSync(p))
    : [];
  /* Windows 自带的 System32\OpenSSH\ssh.exe 连 Pinggy 会认证失败（它带上了本机用户名 lean，
     Pinggy 直接拒绝）；Git 自带的 ssh 不带用户名才能进。系统 ssh 垫底，Git / WorkBuddy 带的优先。
     双击启动时 PATH 里往往只有系统 ssh，所以要自己去常见安装位置翻 Git 的 ssh。 */
  const sys = isWin ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : '';
  if (!sys) return list[0] || '';

  const extra = [];
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const lad = process.env.LOCALAPPDATA || '';
  const up = process.env.USERPROFILE || '';
  const gitRoots = [
    path.join(pf, 'Git'), path.join(pf86, 'Git'), lad && path.join(lad, 'Programs', 'Git'),
    path.join(pf, 'Git', 'mingw64'), path.join(pf, 'Git', 'mingw32')
  ].filter(Boolean);
  for (const g of gitRoots) {
    extra.push(path.join(g, 'usr', 'bin', 'ssh.exe'));
    extra.push(path.join(g, 'bin', 'ssh.exe'));
  }
  /* WorkBuddy 自带的 PortableGit（版本目录，取最新一个） */
  const pgBase = up && path.join(up, '.workbuddy', 'binaries', 'PortableGit', 'versions');
  if (pgBase && fs.existsSync(pgBase)) {
    try {
      for (const v of fs.readdirSync(pgBase).sort().reverse()) {
        extra.push(path.join(pgBase, v, 'usr', 'bin', 'ssh.exe'));
      }
    } catch (e) { /* ignore */ }
  }
  const prefer = list.filter(p => p.toLowerCase() !== sys.toLowerCase());
  for (const c of extra) if (fs.existsSync(c) && !prefer.includes(c)) prefer.push(c);
  if (prefer.length) return prefer[0];
  if (fs.existsSync(sys)) return sys;
  return list[0] || '';
}

/* Pinggy 的域名会被各地 DNS 解析成不同 IP，有些从本机根本连不通（TCP 443 超时）。
   自己从多个 DNS 源凑齐候选 IP，TCP 探测后挑一个通的直连，别让 ssh 在域名解析上卡死。 */
function tcpOpen(ip, port, timeout = 4000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = net.connect({ host: ip, port, timeout });
    const done = (ok) => { s.destroy(); resolve(ok ? Date.now() - t0 : Infinity); };
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

async function pickPinggyIp() {
  const set = new Set();
  try {
    const list = await dns.resolve4('a.pinggy.io');
    for (const ip of list) set.add(ip);
  } catch (e) { /* 系统 DNS 超时也不怕，下面还有公共 DNS */ }
  const dohUrls = [
    'https://223.5.5.5/resolve?name=a.pinggy.io&type=A',
    'https://223.6.6.6/resolve?name=a.pinggy.io&type=A',
    'https://1.12.12.12/resolve?name=a.pinggy.io&type=A',
    'https://doh.pub/dns-query?name=a.pinggy.io&type=A'
  ];
  await Promise.all(dohUrls.map(async (url) => {
    try {
      const r = await fetch(url, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) });
      if (!r.ok) return;
      const j = await r.json();
      for (const a of j.Answer || []) if (a.type === 1) set.add(a.data);
    } catch (e) { /* 某个 DNS 源不通就跳过 */ }
  }));
  const ips = [...set];
  if (!ips.length) return 'a.pinggy.io';
  const probes = await Promise.all(ips.map(async (ip) => ({ ip, ms: await tcpOpen(ip, 443) })));
  const open = probes.filter(p => Number.isFinite(p.ms)).sort((a, b) => a.ms - b.ms);
  if (open.length) return open[0].ip;   /* 挑握手最快的那个，实测不同节点带宽差好几倍 */
  return 'a.pinggy.io';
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

  let child = null;        // 当前隧道子进程（cloudflared 或 ssh）
  let announced = false;   // 是否已拿到公网地址
  let stopping = false;
  function killChild() {
    if (child && !child.killed) { try { child.kill(); } catch (e) { /* ignore */ } }
    child = null;
  }
  function stop(code) {
    if (stopping) return;
    stopping = true;
    try { fs.unlinkSync(URL_FILE); } catch (e) { /* 可能不存在 */ }
    killChild();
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

  /* 拿到公网地址后统一播报并记到文件（手机连同一 WiFi 也能看隧道地址） */
  function announce(url, kind) {
    if (announced) return;
    announced = true;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(URL_FILE, url + '\n' + new Date().toISOString() + '\n');
    } catch (e) { /* 写不了也不影响使用 */ }
    console.log('\n  ==================================================================');
    console.log('   公网地址已就绪（手机 / 外网用这个打开）：');
    console.log('');
    console.log('      ' + url);
    console.log('');
    if (kind === 'Cloudflare') {
      console.log('   通道：Cloudflare 临时隧道；这个地址每次重启都会变，关掉本窗口即断开。');
    } else if (kind === 'Tunnelmole') {
      console.log('   通道：Tunnelmole（Cloudflare 临时通道被限流，已自动切换）。');
      console.log('   这个地址每次重启都会变，关掉本窗口即断开；手机打开直接进入，无需点确认。');
    } else {
      console.log('   通道：' + kind + '（Cloudflare 临时通道被限流，已自动切换）。');
      console.log('   首次打开会先出现一个英文提示页，点页面上的「Enter site」一次即可进入，');
      console.log('   之后不再出现。免费通道最长约 1 小时，到期重开窗口会换新地址（数据不受影响）。');
    }
    console.log('   打开后：左下角「云同步」→ 选「自建服务器」，地址已自动填好，');
    console.log('   只填访问口令即可登录。等价的本机地址：' + ORIGIN);
    console.log('  ==================================================================\n');
  }

  /* 跑一个隧道进程：拿到地址 resolve(true)（之后进程继续跑），失败/超时 resolve(false) 好换下一个 */
  function runTunnel(kind, cmd, args, urlRe, timeoutMs, extraEnv) {
    return new Promise((resolve) => {
      let done = false;
      let abandoned = false;
      let buf = '';
      const p = spawn(cmd, args, { cwd: ROOT, env: Object.assign({}, process.env, extraEnv || {}), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      child = p;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const onData = (b) => {
        const text = b.toString('utf8');
        if (VERBOSE) process.stdout.write(text);
        if (!announced) {
          buf += text;
          if (buf.length > 8000) buf = buf.slice(-8000);
          const m = buf.match(urlRe);
          if (m) { announce(m[0], kind); finish(true); }
        }
      };
      p.stdout.on('data', onData);
      p.stderr.on('data', (b) => {
        onData(b);
        if (!VERBOSE && !announced) {
          /* 接管前如果出现错误，别让用户干等 */
          const t = b.toString('utf8');
          if (/ERR|error|failed|denied/i.test(t)) process.stderr.write(t);
        }
      });
      p.on('error', (err) => {
        if (!abandoned) { log(kind + ' 启动失败：' + err.message); finish(false); }
      });
      p.on('exit', (code) => {
        if (announced) {
          /* 已经能用了，后来断掉：保留本机服务，别把用户晾在一边 */
          child = null;
          try { fs.unlinkSync(URL_FILE); } catch (e) { /* 可能已经删了 */ }
          if (!stopping) {
            log('公网隧道已断开（' + kind + '，code ' + code + '）。本机和同一 WiFi 照常可用：' + ORIGIN);
            log('要再开公网，重新双击 start-ledger.cmd 即可。');
          }
          return;
        }
        if (stopping || abandoned) { finish(false); return; }
        log(kind + ' 没能建立公网隧道（code ' + code + '）');
        finish(false);
      });
      const timer = setTimeout(() => {
        if (done || announced) return;
        abandoned = true;
        log(kind + ' ' + Math.round(timeoutMs / 1000) + ' 秒内没拿到公网地址，换下一个通道…');
        try { p.kill(); } catch (e) { /* ignore */ }
        finish(false);
      }, timeoutMs);
    });
  }

  /* 1) Cloudflare：体验最好（没有提醒页），但共享出口 IP 偶尔会被 Cloudflare 限流 429 */
  if (!cfPath) {
    try {
      cfPath = await downloadCloudflared();
    } catch (e) {
      log('cloudflared 没准备好（' + e.message + '），直接试备用通道');
    }
  }
  if (cfPath) {
    log('正在建立公网隧道（Cloudflare）…');
    const ok = await runTunnel(
      'Cloudflare',
      cfPath,
      ['tunnel', '--no-autoupdate', '--url', ORIGIN],
      /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
      25000
    );
    if (ok) return;
  }

  /* 2) Tunnelmole：npm 小包（自动安装到 server/bin/tm/），HTTPS 中继、免注册、无提醒页 */
  let tmEntry = '';
  try { tmEntry = findTunnelmole() || installTunnelmole(); } catch (e) { log('Tunnelmole 不可用：' + e.message); }
  if (tmEntry) {
    log('正在改用备用通道建立公网隧道（Tunnelmole）…');
    const ok = await runTunnel(
      'Tunnelmole',
      process.execPath,
      [tmEntry, PORT],
      /https:\/\/[a-z0-9-]+\.tunnelmole\.net/i,
      30000,
      /* 关掉遥测：遥测域名解析失败时会抛未捕获异常，把整条隧道进程带崩（实测踩过） */
      { TUNNELMOLE_TELEMETRY: '0' }
    );
    if (ok) return;
  }

  /* 3) Pinggy：用系统自带 ssh，免安装免注册（首次打开有提醒页，免费 1 小时） */
  const ssh = findSsh();
  if (ssh) {
    log('正在改用备用通道建立公网隧道（Pinggy，走系统自带 ssh）…');
    const host = await pickPinggyIp();
    if (VERBOSE) log('Pinggy 入口：' + host + '（ssh: ' + ssh + '）');
    const knownHosts = path.join(os.tmpdir(), 'qz-ssh-kh-' + process.pid);
    const ok = await runTunnel(
      'Pinggy',
      ssh,
      [
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'UserKnownHostsFile=' + knownHosts,
        '-o', 'ConnectTimeout=12',
        '-o', 'ExitOnForwardFailure=yes',
        '-o', 'ServerAliveInterval=30',
        '-p', '443',
        '-R0:127.0.0.1:' + PORT,
        host
      ],
      /https:\/\/[a-z0-9-]+\.(?:run\.pinggy-free\.link|free\.pinggy\.net)/i,
      35000
    );
    if (ok) return;
  } else {
    log('系统里没找到 ssh，跳过备用通道');
  }

  /* 三个通道都没成：不退出，本机 + 局域网照常能记账 */
  log('公网隧道暂时不可用（Cloudflare 被限流，备用通道也没连上）。');
  log('本机和同一 WiFi 照常可用：' + ORIGIN + ' / http://本机局域网IP:' + PORT);
  log('不需要公网时，把 ledger.local.env 里的 TUNNEL 改成 0，就不再尝试隧道。');
}

main().catch(err => {
  console.error('[轻账] 启动失败：' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
