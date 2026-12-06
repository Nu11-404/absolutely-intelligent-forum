# 内网穿透：把本地服务器暴露到公网

> 适用场景：本机网络访问不了 `*.workers.dev`，想先从公网验证站点。
> 本地服务：`npm run dev:node`（监听 `0.0.0.0`，同时开 **HTTP `8787`** 与 **HTTPS `8443`**——8443 是自签证书，专供会拦截明文 HTTP 的穿透平台）。

---

## 0. 三条硬性要求

| 要求 | 说明 |
|---|---|
| **必须映射根路径 `/`** | 前端所有接口都是绝对路径 `/api/...`、资源是 `/css/...`，隧道若挂在子路径（如 `/forum/`）会白屏。 |
| **协议必须是 https** | 代码已支持：命中 `X-Forwarded-Proto: https` 时会话 Cookie 自动带 `Secure`；隧道不做 TLS 会导致 Cookie 被浏览器丢弃、表现为「登录成功但一刷新就掉线」。 |
| **别长期挂着** | 公开后任何人都能注册、发帖。测试完请 `Ctrl+C` 关掉；开发者账号初始密码 `Init@2026` 在公网上等于裸奔。 |

---

## 1. 最快：localtunnel（一条命令、零安装，走 npm）

```powershell
# 终端 A：先起本地服务
npm run dev:node

# 终端 B：开隧道
npx localtunnel --port 8787
# 输出: your url is: https://xxxx.loca.lt
```

首次访问会要求输入一个 **Tunnel Password**，就是你自己当前的公网出口 IP（页面会提示），填进去即可。

- ✅ 优点：不用注册、不用装东西
- ⚠️ 缺点：随机域名、速度一般、国内可达性时好时坏

---

## 2. 国内最省事：cpolar（需实名注册，国内节点）

```powershell
# 1) 注册 https://www.cpolar.com → 下载 Windows 客户端 → 安装
# 2) 登录并绑定 token（官网「验证」页有你的 authtoken）
cpolar authtoken <你的token>

# 3) 开隧道（随机域名，每 24 小时变一次）
cpolar http 8787

# 想固定域名：登录后台 → 预留隧道 → 二级子域名
cpolar http -subdomain=你的子域 8787
```

- ✅ 优点：**国内线路，速度最快、可达性最好**，免费版够用
- ⚠️ 缺点：要实名、随机域名 24 小时变一次、单条连接带宽有限（视频上传会很慢）

---

## 3. 有 Cloudflare 账号：cloudflared quick tunnel

```powershell
winget install --id Cloudflare.cloudflared
# 或从 https://github.com/cloudflare/cloudflared/releases 下 windows-amd64.exe

cloudflared tunnel --url http://localhost:8787
# 输出: https://xxxx-xxxx.trycloudflare.com
```

- ✅ 优点：**一条命令、免注册、域名永久有效（本次会话内）**、和你的线上 Worker 同一套 CDN
- ⚠️ 缺点：**隧道出口走 Cloudflare**，你这张网如果连 CF 边缘都被 RST，这条也连不上（先试，能通就最省事）
- 💡 进阶：已托管在 CF 的域名可以做固定隧道（`cloudflared tunnel create` + `route dns`），不依赖 trycloudflare.com

---

## 3.5 樱花内网穿透 SakuraFrp（图形客户端，国内节点）

客户端里「请选择节点和隧道类型」的填法：

| 字段 | 填什么 | 为什么 |
|---|---|---|
| **隧道类型** | **TCP 隧道**（首选，免备案） | 国内节点对「HTTP(S) 建站隧道」强制要求备案验证；`TCP 隧道` 不涉及备案。注意：节点会对明文 HTTP 转发做合规拦截（返回 `501 Not Implemented` 拦截页），所以本地端口要填 **8443**（HTTPS），访问用 `https://` |
| 备选 | HTTP 建站隧道 | 需要「用户信息 → 验证备案」通过（即需要一个已备案域名），通过后可用官方二级域名 + 自动证书 |
| **节点** | 延迟最低的国内节点（如 `#48 浙江移动PLUS1`） | 建站隧道在国内节点上才能给到可用域名 |
| **本地地址** | `127.0.0.1` | 服务监听 0.0.0.0:8787，用回环地址即可 |
| **本地端口** | **`8443`** | 本地 HTTPS 端口。填 8787（HTTP）会被节点拦截成 `501 Not Implemented` |
| **绑定域名 / 子域名** | 留空（用官方免费二级域名）或填你已托管的域名 | 访问地址形如 `https://xxxx.natfrp.cloud` |

开隧道前先 `npm run dev:node`，然后点客户端里的「启动」。

- ✅ 优点：**国内节点，速度最好**，图形界面不用记命令
- ⚠️ 注意：
  - 国内节点通常要求**实名认证**；免费隧道有带宽/流量限速，**视频上传会失败**，照片（≤1MB）没问题
  - 免费二级域名可能定期更换，换个地址就要重新登录（会话 Cookie 绑定域名）
  - 建站隧道若提示「需要已备案域名」，就直接用官方免费子域，或退回 `TCP 隧道` 做临时验证

---

## 4. 长期最稳：frp + 一台境外 VPS

```ini
# frpc.ini（本地）
[common]
server_addr = 你的VPS_IP
server_port = 7000
token = 自定义密钥

[forum]
type = http
local_ip = 127.0.0.1
local_port = 8787
custom_domains = forum.你的域名.com
```

VPS 端 `frps` 起好后，域名 A 记录指向 VPS，用 Nginx/Caddy 反代并签证书（Caddy 自动签）。

- ✅ 优点：**完全可控、速度快、域名固定、不用改代码**
- ⚠️ 缺点：要一台 VPS + 域名

---

## 5. 穿透后自检清单

打开隧道给到的 `https://...` 地址，依次确认：

1. 首页正常渲染（蓝白复古报头、左侧导航「主页」）
2. 用 `founder01 / Init@2026` 能登录
3. **刷新页面不掉登录**（这是 Cookie `Secure` 是否正确的关键验证）
4. 发一条帖子 → 列表能看到
5. 点签到 → 有 `+10 EXP` 飘字
6. 上传头像 → 本地版会存到 `.local/r2/`（线上版需先开通 R2）

6 项都过，说明链路、会话、写库全通。

---

## 6. 常见故障

| 现象 | 原因 / 处理 |
|---|---|
| 打开是 `501 Not Implemented` 拦截页 | 节点强制 HTTPS。把隧道的本地端口改成 **8443**，访问用 `https://地址`；证书自签，点「继续前往」 |
| 打开是 `502` | 本地服务没起，或端口不对 |
|---|---|
| 打开是白屏 / 资源 404 | 隧道挂在了子路径。改成映射根路径 `/` |
| 登录后一刷新就掉线 | 隧道没传 `X-Forwarded-Proto: https`，Cookie 缺 `Secure` 被丢弃。换支持该头的隧道（cloudflared / cpolar / ngrok 都支持），或临时用 `http` 访问 |
| 页面能开但接口 502 | 本地服务没起，或端口不一致（默认 8787） |
| 上传图片卡住 | 免费隧道带宽限制；照片（≤1MB）一般没问题，视频（≤100MB）基本传不上去 |
| 提示「地址已被占用」 | 8787 已有进程：`Get-NetTCPConnection -LocalPort 8787 -State Listen \| % { Stop-Process -Id $_.OwningProcess -Force }` |

---

## 7. 推荐顺序

1. 先试 **cloudflared**（免费、免注册、和线上同一套 CDN，1 分钟）
2. 不通或太慢 → 换 **cpolar**（国内线路）
3. 要长期稳定 → **frp + VPS + 自有域名**（后面正好能接 Cloudflare 的 Custom Domain）
