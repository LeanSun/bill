#!/usr/bin/env node
/**
 * 轻账 · 启动器（由 start-ledger.cmd 调用）
 *
 * 读 ledger.local.env 的配置，打印中文提示，然后：
 *   TUNNEL=1 → 走 serve-public.mjs（本机服务 + Cloudflare 临时隧道）
 *   TUNNEL=0 → 直接起 server/server.js（本机 + 同一 WiFi 局域网）
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { loadEnv, ROOT } from './load-env.mjs';

loadEnv();
const PORT = String(process.env.PORT || '8787');
const tunnel = String(process.env.TUNNEL || '0').trim() === '1';
const repo = (process.env.GH_OWNER || 'LeanSun') + '/' + (process.env.GH_REPO || 'bill-data');

console.log('');
console.log('  轻账 · 本地服务');
console.log('  本机    http://127.0.0.1:' + PORT);
console.log('  手机    http://本机局域网IP:' + PORT + '（下面启动日志会打印具体地址）');
console.log('  口令    见 ledger.local.env 或 server\\data\\password.txt');
if (process.env.GITHUB_TOKEN) console.log('  数据    GitHub 私有仓库 ' + repo + '（令牌只在这台电脑）');
else console.log('  数据    本机 server\\data');
if (tunnel) console.log('  公网    开启公网隧道（优先 Cloudflare，失败自动换备用通道），地址见下方输出');
console.log('  关闭此窗口即停止服务。');
console.log('');

/* 1.5 秒后自动打开浏览器（等服务起来，别抢在监听前） */
if (process.env.NO_OPEN !== '1') {
  setTimeout(() => {
    try {
      const url = 'http://127.0.0.1:' + PORT + '/';
      if (process.platform === 'win32') {
        const p = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
        p.unref();
      } else {
        const bin = process.platform === 'darwin' ? 'open' : 'xdg-open';
        const p = spawn(bin, [url], { detached: true, stdio: 'ignore' });
        p.unref();
      }
    } catch (e) { /* 打不开浏览器不影响服务 */ }
  }, 1500).unref();
}

if (tunnel) {
  await import('./serve-public.mjs');
} else {
  await import(pathToFileURL(path.join(ROOT, 'server', 'server.js')).href);
}
