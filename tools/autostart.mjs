#!/usr/bin/env node
/**
 * 轻账 · 开机自启设置（由 autostart.cmd 调用）
 *   node tools/autostart.mjs            在「启动」文件夹创建快捷方式（最小化启动 start-ledger.cmd）
 *   node tools/autostart.mjs uninstall  删除快捷方式
 */
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ROOT } from './load-env.mjs';

const lnk = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', '轻账.lnk');
const target = path.join(ROOT, 'start-ledger.cmd');
const uninstall = process.argv.slice(2).some(a => String(a).toLowerCase() === 'uninstall');
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

if (uninstall) {
  if (fs.existsSync(lnk)) {
    fs.unlinkSync(lnk);
    console.log('  [ok] 已取消开机自启');
  } else {
    console.log('  [i] 本来就没设置过');
  }
  process.exit(0);
}

const script = [
  '$s=(New-Object -ComObject WScript.Shell).CreateShortcut(' + q(lnk) + ');',
  '$s.TargetPath=' + q(target) + ';',
  '$s.WorkingDirectory=' + q(ROOT) + ';',
  '$s.WindowStyle=7;',
  "$s.Description='轻账 · 收支看板本地服务';",
  '$s.Save();',
  "if (Test-Path " + q(lnk) + ") { 'ok' } else { 'fail' }"
].join('');

const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' });
const out = (r.stdout || '').trim();
if (out.includes('ok')) {
  console.log('  [ok] 已加入开机启动');
  console.log('  下次开机会在后台最小化启动，站点仍是 http://127.0.0.1:8787');
  console.log('  撤销：双击 autostart.cmd 并带上 uninstall 参数，或直接删掉快捷方式');
  console.log('  ' + lnk);
} else {
  console.log('  [x] 创建失败' + (r.stderr ? '：' + String(r.stderr).trim() : ''));
  process.exit(1);
}
