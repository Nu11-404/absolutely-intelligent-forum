# 05 · 后端接口与实现（开发者后台与 AI 内容审核）

> **涵盖文件**：[src/routes/admin.js](../../src/routes/admin.js) · [src/routes/moderation.js](../../src/routes/moderation.js) · [src/services/moderation.js](../../src/services/moderation.js)

---

## 1. 开发者后台模块（`src/routes/admin.js`，base: `/api/admin`）

**访问权限**：本模块在 `handle()` 入口调用 `requireDeveloper(ctx.user)`，全部接口仅对 `developer` 角色开放（成员/管理员访问返回 `403 DEVELOPER_ONLY`）。

### 1.1 总览、设置与审批聚合

| 方法 | 路径 | 入参 / 请求体 | 响应 `data` / 行为 |
|---|---|---|---|
| `GET` | `/api/admin/overview` | — | 全站统计与待办角标：`users`、`members`、`admins`、`developers`、`frozen`、`boards`、`posts`、`beta_mode` 及 5 项待办计数 `pendingBoards`、`pendingAnnouncements`、`pendingNicknames`、`pendingModeration`、`unreadMailbox`（前端标签红点与顶栏/侧栏总待办轮询来源） |
| `GET` | `/api/admin/settings` | — | `{ settings: Record<string, string> }` |
| `PATCH` | `/api/admin/settings` | `{ key, value }` | 写入单个系统配置项（白名单校验） |
| `POST` | `/api/admin/settings/beta-mode` | `{ enabled: boolean }` | 切换内测模式总开关 `beta_mode`（`'1'`/`'0'`） |
| `GET` | `/api/admin/pending` | — | 审批台一站式聚合：待审自建吧、待审公告、待审改名、未读开发者信箱 |
| `GET` | `/api/admin/online-users` | `?limit` | 当前近 5 分钟在线活跃用户详情列表 |

### 1.2 用户管控、编号与邀请码

| 方法 | 路径 | 入参 / 请求体 | 行为说明 |
|---|---|---|---|
| `GET` | `/api/admin/users` | `?q&role&status&enroll_year&class_name&sort&order&page&pageSize` | 分页返回完整用户（含 `real_name`、最近活跃、密码修改时间）；`sort` 走白名单 `USER_SORT_COLUMNS` 防 SQL 注入 |
| `POST` | `/api/admin/users/:id/nickname` | `{ nickname }` | 强制修改用户昵称 |
| `POST` | `/api/admin/users/:id/nickname-lock` | `{ locked: boolean }` | 锁定/解锁用户自行改名权限 |
| `POST` | `/api/admin/users/:id/role` | `{ role: 'member'\|'admin' }` | 升降级全区管理员（禁止修改 `developer` 角色） |
| `POST` | `/api/admin/users/:id/custom-title` | `{ title: string\|null }` | 授予或收回绿色自定头衔 |
| `POST` | `/api/admin/users/:id/freeze` | `{ frozen: boolean }` | 冻结/解冻账号；冻结时立即清理该用户 `sessions` 强制下线 |
| `POST` | `/api/admin/users/:id/reset-password` | `{ password }` | 开发者强制重置密码：写 PBKDF2 哈希 + 清空该用户全部会话 + 更新 `password_meta` |
| `GET` | `/api/admin/codes/check?number=` | `number` | 检测 4 位编号占用状态 |
| `GET` | `/api/admin/invite-codes?used=0\|1` | `used` | 邀请码列表 |
| `POST` | `/api/admin/invite-codes` | `{ number }` | 为指定未占用编号生成专属邀请码 |
| `GET` | `/api/admin/nickname-requests?status=` | `status` | 改名申请列表（附完整用户对象） |
| `POST` | `/api/admin/nickname-requests/:id/approve` | `{ note? }` | 批准并同步写入 `users.nickname` |
| `POST` | `/api/admin/nickname-requests/:id/reject` | `{ note? }` | 驳回改名申请 |

### 1.3 全区管理员与全局特殊字体授权

可授予的 5 种特殊字体标识：`FONT_STYLES = ['royal', 'serif', 'mono', 'glow', 'hand']`（前端渲染为 `.post-font-<style>`）。

| 方法 | 路径 | 入参 / 请求体 | 行为说明 |
|---|---|---|---|
| `GET` | `/api/admin/global-grants?q=` | `q` | 全区管理员与已获特殊字体用户总览（各最多 50 条） |
| `POST` | `/api/admin/global-grants` | `{ user_id, font_style }` | 授予或收回用户全局发帖特殊字体（`null`/空串即收回） |
| `GET` | `/api/admin/boards/:id/members` | — | 查看版块成员（只读展示全区管理员标记与全局字体） |
| `POST` | `/api/admin/boards/:id/admin`（或 `admins`） | `{ user_id, enabled }` | 兼容旧入口：实际修改全区 `users.role` |
| `POST` | `/api/admin/boards/:id/font` | `{ user_id, font_style }` | 兼容旧入口：实际修改全局 `users.special_font_style` |

---

## 2. AI 内容审核接口（`src/routes/moderation.js`，base: `/api/moderation`）

| 方法 | 路径 | 鉴权 | 入参 / 请求体 | 说明 |
|---|---|---|---|---|
| `GET` | `/api/moderation/settings` | 开发者 | — | 读取模型配置（`api_key` 严格脱敏掩码，永不回传明文） |
| `PUT` / `PATCH` | `/api/moderation/settings` | 开发者 | 模型配置字段 | 更新配置（`api_key` 不传/空串保持原值，`null` 清空，新串替换） |
| `POST` | `/api/moderation/test` | 开发者 | — | 用固定样例文本实测模型连通性、延迟、解析结果与 Token 消耗 |
| `GET` | `/api/moderation/usage?days=7` | 开发者 | `days` | 按天统计调用次数、输入/输出/缓存命中 Token 与费用明细 |
| `GET` | `/api/moderation/rescan` | 开发者 | — | 查询全站历史内容重审任务进度 |
| `POST` | `/api/moderation/rescan` | 开发者 | — | 启动全站重审（已有任务在跑返回 `409`） |
| `POST` | `/api/moderation/rescan/step` | 开发者 | `?batch=20` | 推进一批（最多 20 条并行审核，单次控制在 8~10 秒内避免超时） |
| `POST` | `/api/moderation/rescan/cancel` | 开发者 | — | 中止当前全站重审任务 |
| `GET` | `/api/moderation/queue` | 管理员/开发者 | `?status&page&pageSize` | 分页查看待人工复核的风险条目 |
| `POST` | `/api/moderation/queue/:id/approve` | 管理员/开发者 | — | 人工判定放行（恢复关联帖子/评论可见） |
| `POST` | `/api/moderation/queue/:id/reject` | 管理员/开发者 | — | 人工判定驳回/确认删除 |

---

## 3. AI 审核引擎实现细节（`src/services/moderation.js`）

1. **Fail-Open 降级策略**：外部模型请求超时设为 `DEFAULT_TIMEOUT_MS = 8000`（8 秒），网络错误、非 2xx、JSON 解析失败或写库异常均会被内部捕获并放行主流程，不影响社区发帖与评论。
2. **两级提示词注入防护**：
   - **本地预安检**：剥离零宽字符与双向控制符（`INVISIBLE_CHARS`），正则匹配常见越狱/注入模式（`INJECTION_PATTERNS`）；命中时直接判为风险并入队，不发起外部 API 调用。
   - **定界隔离与提示守卫**：待审文本包裹在 `<content>...</content>` 中，并在系统提示词末尾追加 `GUARD_INSTRUCTION`。
3. **多协议与多模态兼容**：
   - 支持 `openai`（自动补全 `/chat/completions`）、`anthropic`（自动补全 `/v1/messages`）及 `custom`（`{{content}}` 自定义 JSON 模板）三种协议。
   - 开启 `vision_enabled` 时支持附带最多 `4` 张 `http(s)` 图片做多模态审核；仅对明确支持的模型发送 `reasoning_effort`。
4. **风险阈值与计费**：模型输出 JSON `{ risk, reasons, suggestion }`，风险分 ≥ `RISK_THRESHOLD (0.6)` 或 `suggestion !== 'allow'` 时写入 `moderation_queue`；每次调用均记录 `tokens_in / tokens_out / tokens_cached` 与按单价折算的费用到 `moderation_usage`。
