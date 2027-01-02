# 轻账 · 同步后端

零依赖。只用 Node 内置模块，不需要 `npm install`，没有数据库，没有构建步骤。

它做三件事：保存你的记账数据、签发登录令牌、顺带把静态站点也发出去（一个进程同时是站点和 API）。

---

## 一、本机跑起来

```bash
cd server
node server.js
```

更省事的方式：双击根目录 `start-ledger.cmd`，它会读 `ledger.local.env`（首次自动从 `ledger.local.env.example` 生成，已加入 `.gitignore`，可写令牌/端口/TUNNEL），并自动打开浏览器。

首次启动会打印一串随机口令，并写进 `server/data/password.txt`：

```
[ledger] 首次运行，已生成访问口令：k7Qm2vXa9pLd
[ledger] 已启动 http://127.0.0.1:8787
```

打开 `http://127.0.0.1:8787` 就是站点本体（后端会把上级目录的静态文件一并发出）。左下角「云同步」→ 地址填 `http://127.0.0.1:8787`，口令填上面那串 → 连接。

登录成功后页面会自动重载并解除「未解锁」，直接显示服务器上的完整账本 —— 这条路径不需要 GitHub 令牌。本机离线副本用服务器地址派生密钥加密，重新登录后照样能打开。

把已有 GitHub 私有仓库的历史账迁过来：在已连过仓库的设备上导出 `private-data.json`（或云同步备份 JSON），然后执行：

```bash
node tools/migrate-to-server.mjs <private-data.json 或备份.json> http://127.0.0.1:8787
```

想让**数据继续存在 GitHub 私有仓库**、而所有设备只用口令登录：设一个 `GITHUB_TOKEN`（有 `bill-data` 的 Contents 读写权限），服务端会代持它代理读写仓库，令牌绝不下发浏览器：

```bash
GITHUB_TOKEN=github_pat_... LEDGER_PASSWORD='你的长口令' node server/server.js
```

也可用 `GH_OWNER` / `GH_REPO` / `GH_BRANCH` 指定别的私有仓库。此时 `/api/state` 返回仓库里的 `private-data.json`（种子）与 `state.json`（增量），和 GitHub 令牌模式完全同构 —— 老设备填令牌、新设备填口令可以共用同一个仓库。不想连仓库就不设 `GITHUB_TOKEN`，数据照旧落 `server/data/`。

### 手机 / 外网访问

同一 WiFi 下，手机直接打开窗口里打印的 `http://本机局域网IP:8787` 就能用（服务默认监听 `0.0.0.0`，若打不开检查 Windows 防火墙是否放行 Node）。

出了家门：把根目录 `ledger.local.env`（首次双击 `start-ledger.cmd` 时从 `ledger.local.env.example` 自动生成，已 gitignore）里的 `TUNNEL` 改成 `1` 再双击 `start-ledger.cmd`，或直接运行：

```bash
node tools/serve-public.mjs
```

双击 `start-ledger.cmd` 会自动找本机 Node（系统 PATH、常见安装目录、与 WorkBuddy 自带的那份），不用手动把 Node 加进环境变量。脚本会启动本机服务并拉起一条公网隧道，打印一个 https 地址：优先 Cloudflare 临时隧道 `https://xxxx.trycloudflare.com`；若 Cloudflare 对本机出口限流（429）或 cloudflared 没准备好，自动换备用通道——先用 Tunnelmole（自动装到 `server/bin/tm/`，免注册、无提醒页，实测首屏几秒、拉全部账本约 4 秒），再不行用 Pinggy（走系统自带 ssh，免安装，`https://xxxx.free.pinggy.net` 或 `*.run.pinggy-free.link`，首次打开有英文提醒页点「Enter site」，免费版最长约 1 小时、速度慢；会自动挑选连得通的 Pinggy 入口 IP）。这个地址本身就是站点本体（同源，不用往 `ALLOWED_ORIGINS` 里加东西），手机打开后「云同步 → 自建服务器」，服务器地址会自动填成当前地址，只填访问口令。第一次会下载 `cloudflared` 到 `server/bin/`（约 40 MB；网络慢时可先 `winget install --id Cloudflare.cloudflared`，或从 GitHub releases 手动下载放进 `server/bin/`）。

- 临时隧道地址每次重启都会变，域名也是公开的 —— 安全边界只有访问口令，用完关窗口即断开；备用通道到期/断开后本机与局域网照常可用。
- 想固定域名：用 `cloudflared tunnel login` + 命名隧道绑自己的域名，或按上面「方案 A」放到 VPS。

想指定自己的口令，用环境变量：

```bash
LEDGER_PASSWORD='你的长口令' node server.js
```

---

## 二、部署到服务器

### 方案 A：VPS + Caddy（推荐，HTTPS 自动签）

静态站放在 GitHub Pages 上时，页面是 `https://`，后端也必须是 `https://`，否则浏览器按混合内容直接拦掉。Caddy 两行解决证书。

1. 把仓库传到服务器：

```bash
# 在服务器上
git clone https://github.com/LeanSun/bill.git /opt/qingzhang
```

2. 用 systemd 常驻：

```ini
# /etc/systemd/system/qingzhang.service
[Unit]
Description=Qingzhang ledger backend
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/qingzhang
ExecStart=/usr/bin/node server/server.js
Environment=PORT=8787
Environment=HOST=127.0.0.1
Environment=LEDGER_DATA=/var/lib/qingzhang
Environment=LEDGER_PASSWORD=换成长口令
Environment=ALLOWED_ORIGINS=https://leansun.github.io
Restart=always
RestartSec=3
# 只允许写数据目录
ReadWritePaths=/var/lib/qingzhang
User=www-data

[Install]
WantedBy=multi-user.target
```

```bash
sudo mkdir -p /var/lib/qingzhang && sudo chown www-data /var/lib/qingzhang
sudo systemctl daemon-reload
sudo systemctl enable --now qingzhang
sudo systemctl status qingzhang
```

3. Caddy 反代 + 自动 HTTPS：

```caddyfile
# /etc/caddy/Caddyfile
ledger.你的域名.com {
    reverse_proxy 127.0.0.1:8787
}
```

```bash
sudo systemctl reload caddy
```

验证：`curl https://ledger.你的域名.com/api/health` 应返回 `{"ok":true,...}`。

### 方案 B：Docker

仓库根目录有 `Dockerfile`：

```bash
docker build -t qingzhang .
docker run -d --name qingzhang \
  -p 8787:8787 \
  -e LEDGER_PASSWORD='你的长口令' \
  -e ALLOWED_ORIGINS='https://leansun.github.io' \
  -v qingzhang-data:/data \
  -e LEDGER_DATA=/data \
  qingzhang
```

前面同样建议套一层 Caddy / Nginx 做 TLS，别把 8787 明文暴露到公网。

### 方案 C：平台部署（Render / Fly / Railway）

都能直接吃 `Dockerfile` 或 `node server/server.js`。注意两点：

- 必须有持久磁盘，挂到 `LEDGER_DATA` 指的路径。容器重启后数据在内存里就没了。
- 平台给的域名本身就是 https，可以直接用，不用再配证书。

---

## 三、环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `PORT` | `8787` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址。放在反代后面建议 `127.0.0.1` |
| `LEDGER_PASSWORD` | 首次随机生成 | 登录口令 |
| `TOKEN_SECRET` | 自动生成存盘 | 令牌签名密钥。换掉它 = 所有设备立刻掉线 |
| `TOKEN_TTL_DAYS` | `30` | 令牌有效期 |
| `ALLOWED_ORIGINS` | `*` | 允许跨域的来源，逗号分隔。**GitHub Pages 的站点必须写在这里** |
| `LEDGER_DATA` | `server/data` | 数据目录 |
| `MAX_BODY_MB` | `8` | 单次请求体上限 |
| `BACKUP_KEEP` | `20` | 备份保留份数 |
| `QUIET` | 关 | 设 `1` 关掉逐条请求日志 |

本机使用时这些变量也可直接写在根目录 `ledger.local.env`（每行 `名字=值`，已 gitignore；模板见 `ledger.local.env.example`），改完重新双击 `start-ledger.cmd` 生效；命令行里显式传入的变量优先于该文件。

---

## 四、接口

除 `/api/health` 和 `/api/login` 外，全部要 `Authorization: Bearer <token>`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 探活，返回当前 rev 与记录数 |
| POST | `/api/login` | `{password}` → `{token, exp}` |
| GET | `/api/state` | 取整份状态 |
| PUT | `/api/state` | `{rev, added, edited, deleted, theme, ...}`（另含 `layout` / `weights` / `weightCleared` / `pay` / `notes`）。`rev` 不一致返回 `409` 和服务器当前文档 |
| GET | `/api/export` | 下载完整备份 JSON |
| POST | `/api/import` | 整份替换，rev 自增 |

`PUT` 是"全量提交 + 版本号乐观锁"，不是逐条合并：冲突时由前端让你二选一，不做隐式合并。个人多设备场景这样最不容易悄悄丢数据。

随笔（`notes`）与账本同存 `state.json`：服务端 `cleanNotes` 按白名单清洗，保留 `{id,date,md,created,updated}`（Markdown 正文，单篇 ≤ 500KB、最多 4000 篇），旧版 v1.22.0 的 `{id,date,html,text,created,updated}` 原样保留给前端读入时转成 Markdown（不写空 `md` 字段，避免被误判为已迁移）。总量按 UTF-8 字节限 900KB（保证 `state.json` 不超过 GitHub Contents API 的 1MB 读取上限）。随笔里的图片是 Markdown 内嵌 data URL，不产生额外文件。

---

## 五、数据与备份

```
server/data/
├── state.json          当前数据（写入用 临时文件 + rename，断电不会留下半截 JSON）
├── secret.key          令牌签名密钥
├── password.txt        首次生成的口令（600 权限）
└── backups/            每次写入前的旧版本，保留最近 20 份
    └── state-r0007-2026-11-13T13-40-22-118Z.json
```

手工恢复某一版：停服务，把 `backups/` 里那份复制成 `state.json`，启动。

要异地备份，把 `server/data/` 整个目录丢进任何同步盘或 `rsync` 定时任务即可 —— 没有数据库，就是几个文件。

---

## 六、安全边界（说清楚，别自己骗自己）

- 单用户单口令。没有注册、找回、多账号。这是私人账本，不是 SaaS。
- 口令只存在服务端；令牌是 HMAC-SHA256 签名的，30 天过期，改 `TOKEN_SECRET` 可一键踢掉所有设备。
- 登录接口按 IP 限流：5 分钟内 8 次失败就锁。
- 传输层安全靠 HTTPS。**没配 TLS 就用公网 IP 明文跑，等于把口令发在广场上** —— 一定要套 Caddy/Nginx 或直接用平台域名。
- `ALLOWED_ORIGINS` 用 `*` 意味着任何网页都能带着你的令牌调接口（令牌存在浏览器里，只有你自己的页面能读到）。自己的服务器上写具体来源。
- 数据是明文 JSON 落盘。要更强，把数据目录放在加密卷上（LUKS / VeraCrypt / 云盘加密），别指望应用层加密。
