# 07 · V5「纸墨专栏 2.0」实现文档

> **涵盖文件**：[public/js/v5/gazetteApp.js](../../public/js/v5/gazetteApp.js) · [public/js/v5/graphicsEngine.js](../../public/js/v5/graphicsEngine.js) · [public/css/v5-gazette.css](../../public/css/v5-gazette.css)

V5「纸墨专栏 2.0」（`data-ui-theme="gazette"`）是当前线上默认界面，全部 DOM 渲染于 `#v5-root`，全部样式以 `html[data-ui-theme="gazette"] #v5-root` 作用域隔离，与经典版互不干扰。

---

## 1. 对外生命周期接口（`public/js/v5/gazetteApp.js`）

`gazetteApp.js` 作为独立自洽外壳，向 `app.js` 暴露 5 个接口：

| 导出函数 | 说明 |
|---|---|
| `mountV5Gazette(bridge)` | 挂载 V5 外壳 HTML、初始化图形引擎与全局事件（`AbortController` 托管）、按首屏 URL 启动并行加载并开启 60s 在线人数 / 30s 未读数轮询 |
| `unmountV5Gazette()` | 销毁后台视图、停用图形引擎、清除定时器、中止事件监听并清空隐藏 `#v5-root` |
| `navigateV5(pathname, search)` | 响应 `popstate` 与站内链接跳转，映射至对应 V5 视图或帖子侧滑抽屉 |
| `syncV5User(user)` | 外部状态同步当前用户，刷新顶栏胶囊、通行证与后台待办角标 |
| `setV5AdminTodo(count)` | 同步开发者后台待办角标计数至顶栏/移动 Dock/下拉菜单 |

---

## 2. 内部状态机与首屏并行加速

### 2.1 核心状态（`initialState()`）
- 视图与筛选：`view`（`'feed' | 'boards' | 'space' | 'friends' | 'messages' | 'admin'`）、`activeBoardId`、`filters`（`q / author / hasImage / sort`）、`posts`、`postsPage`、`postsTotal`、`postsReqSeq`（防竞态序列号）。
- 交互与抽屉：`peekPostId`、`peekFull`、`announceOpen`、`announceIndex`、`railCollapsed`（持久化 `aif_v5_rail_collapsed`）、`mobilePassOpen`、`mobileFilterOpen`、`accountMenuOpen`。
- 未读体系：`unreadNotif`、`unreadDm`、`unreadMailbox`、`unreadTotal`、`unreadByTab`（`replies / likes / follows / dm / mailbox`）。

### 2.2 广场首屏单 RTT 并行启动
在 `mountV5Gazette()` 命中 `feed` 路由时：
1. 立即渲染骨架框架（`#v5-board-strip-host`、`#v5-announce-host`、筛选栏、`#feed-cards-slot`、`#reader-rail`）。
2. 同时发出 `fetchPosts(true)` 与 `bootstrapSession({ fastFeed: true })`（并发请求 `/api/posts`、`/api/auth/me`、`/api/auth/config`、`/api/boards`、`/api/announcements`、`/api/users/online`）。
3. 数据返回后仅局部刷新版块条、公告栏与通行证，不重置已渲染的 `#feed-cards-slot`；次要接口（`loadSummary`、`loadUnreadCounts`、`loadAdminTodoBadge`）在后台非阻塞更新通行证与未读红点。

---

## 3. 六大视图与核心交互模块

| 视图 / 组件 | 对应路由 | 核心功能与实现要点 |
|---|---|---|
| **广场（Feed）** | `/`、`/board/:id` | 横向可滑动版块条（滑块指示器 + 鼠标拖拽 + 滚轮横向滚动 + 边缘箭头）、可折叠置顶公告条、多维筛选工具栏、帖子流卡片、右侧读者通行证（SVG 等级环 + 每日任务点 + 一键签到）、帖子防闪烁切换（`keepExistingWhileFetching` 180ms 延迟骨架） |
| **侧滑阅读抽屉（Peek Drawer）** | `/post/:id` 或点击卡片 | 桌面支持侧滑 / 展开全屏切换（移动端隐藏全屏按钮、全宽展示）；支持 Markdown + 按需 KaTeX 公式 + 按需 Highlight.js 代码高亮，且当帖子开启 `disable_markdown` 时按 `.prose-plain` 纯文本原样渲染（保留首行缩进、换行与 `@提及` 高亮，不生成代码块/复制按钮与公式）；发帖与编辑弹窗提供「禁用 Markdown」勾选框并同步切换实时预览；内置图片灯箱、点赞粒子动效、楼层/楼中楼引用评论、`@提及` 好友选择器与管理操作条 |
| **版块目录（Boards）** | `/boards` | 主吧与自建吧卡片列表、申请自建吧弹窗、加入/撤回申请、入吧审批弹窗、版块公告入口 |
| **个人空间（Space）** | `/u/:code`、`/settings` | 个人横幅背景与资料头、九宫格/视频动态流（支持发布动态与删除）、历史帖子、关注/粉丝/好友关系、个人资料编辑（含头像裁剪与背景上传）与改名/改密安全设置 |
| **好友与发现（Friends）** | `/friends` | 按编号/昵称搜索成员、互关好友/关注/粉丝切换、一键私信入口 |
| **消息中心（Messages）** | `/messages?tab=...` | 5 分类标签（回复与评论 / 收到点赞 / 新增关注 / 站内私信 / 开发者信箱），支持实时分类未读计数与红点、互动项未读高亮、全部标为已读、左右分栏站内私信窗口与开发者信箱投递/回复 |
| **开发者后台（Admin）** | `/admin/:tab?` | 通过 `renderAdminView()` 动态 `import('../views/devAdminView.js')`，在 `#v5-admin-host` 容器内以纸墨样式完整复用后台 9 大面板 |
| **全局命令面板** | `Ctrl / ⌘ + K` | 并发检索帖子与社区成员，支持快捷跳转与页面导航 |

---

## 4. 消息未读数字与红点体系

`loadUnreadCounts()`（结合 `loadAdminTodoBadge()`）汇总消息未读与后台待办：消息侧汇总 `unreadNotif`（互动）+ `unreadDm`（私信）+ `unreadMailbox`（开发者信箱）；后台待办汇总 `pendingBoards + pendingAnnouncements + pendingNicknames + pendingModeration + unreadMailbox`，同时监听 `aif:admin-todo-changed` 与 `aif:mailbox-changed` 事件，在后台审批或标已读后即时同步刷新顶栏与移动端 Dock 的「后台」角标；通过 `syncUnreadBadges()` 同步更新 6 处 UI：
1. 浏览器标签页标题前缀 `(<N>) Absolutely Intelligent Forum`
2. 顶栏导航「消息」按钮数字徽标与红点、顶栏信封图标按钮角标
3. 移动端底部 Dock「消息」按钮数字徽标与红点
4. 账号胶囊右上角红点及下拉菜单「消息中心」未读数
5. 读者通行证「开发者信箱」按钮角标与红点（开发者可见）
6. 消息页 5 个分类标签各自的未读数字、红点与「全部标为已读 (N)」按钮

---

## 5. GPU 图形与视效引擎（`public/js/v5/graphicsEngine.js`）

| 导出函数 | 说明 |
|---|---|
| `initGraphicsEngine({ rootEl, onToast })` | 初始化 WebGL2/WebGL 水墨宣纸 FBM 着色器背景（`#v5-ink-gl`）、Canvas 2D 墨点粒子层、鼠标纸面高光与通行证 3D 微倾，并绑定顶栏 `#fx-toggle-btn` 开关 |
| `destroyGraphicsEngine()` | 释放 WebGL/Canvas 渲染循环、监听事件与 DOM 节点 |
| `spawnInkParticles(anchorEl, opts)` | 点赞、签到等交互触发墨蓝/朱砂/庆祝粒子飞溅 |
| `isFxActive()` / `syncFxUi()` | 查询与同步视效开关状态（持久化 `localStorage.aif_v5_fx_enabled`，并自动尊重系统 `prefers-reduced-motion`） |

**性能节流设计**：
- 页面切换后台（`document.hidden`）自动暂停 `requestAnimationFrame`。
- 移动端 WebGL DPR 上限 `0.75`（桌面 `1.35`），帧率节流为移动端 ~24fps（42ms 间隔）、桌面端 ~30fps（33ms 间隔）。

---

## 6. 响应式与手机端布局设计（`public/css/v5-gazette.css`）

主要断点与适配策略：
- **`<= 1180px` / `<= 1080px`**：收起搜索快捷键提示、切换简短站名、收紧双栏通行证列宽至 `286px`。
- **`<= 900px`（平板与手机）**：
  - 隐藏顶栏胶囊导航，启用底部悬浮 `.mobile-dock`（适配 `env(safe-area-inset-bottom)`）；隐藏抽屉全屏按钮 `#peek-expand-btn` 与右侧浏览器原生滚动条。
  - **单行紧凑通行证条（`.mobile-pass-bar`，高度 ~44–50px）**：替代默认展开的 ~470px 通行证大卡，保留头像、等级/EXP、一键签到与「通行证 ▾」展开切换，使手机首屏直接展示帖子列表。
- **`<= 767px`**：Toast 移至底部 Dock 上方居中展示；表单输入框统一 `font-size: 16px` 避免 iOS Safari 聚焦自动缩放。
- **`<= 640px`**：
  - 搜索输入框（`#toolbar-inputs`）默认折叠，点击「🔍 筛选」（`#mobile-filter-toggle`）按需展开。
  - 消息页 5 分类标签（`.msg-tabs-track`）与空间 `.subtabs` 改为单行横向滑动（顶部保留内边距防止红点裁切），「全部标为已读」独立右对齐位于下方。
  - 侧滑抽屉全宽显示，收紧个人空间横幅（`120px`）、私信区高度（`46dvh`）与弹窗最大高度（`88dvh`）。
- **`<= 520px` 与 `<= 380px`**：顶栏所有操作按钮与账号胶囊统一高度（`34px` / 小屏 `32px`），缩短胶囊昵称最大宽度（`78px` / `58px`），在 `360×740` 小屏下无裁切、无横向溢出。

---

## 7. 交互体验增强（草稿防丢、移动端返回栈、深色/自定义 CSS 与表情包）

- **发帖草稿实时保存与防误触确认**：发帖与编辑弹窗接入 `utils/drafts.js`，输入变动防抖（350ms）+ 5 秒定时 + `beforeunload` 实时写入 `localStorage`，重新进入自动恢复并提供「清空草稿 / 还原原文」；有未发布内容时点击关闭、取消、遮罩、按 `Esc` 或手机侧滑返回均会弹出二次确认（「内容尚未发布，确认离开？」），发布成功后自动清理草稿。
- **移动端 SPA 路由栈优化**：顶栏/底栏一级视图切换、广场版块条切换、搜索/排序/含图筛选与消息分类切换统一使用 `history.replaceState` 避免历史栈堆积；帖子侧滑抽屉、灯箱与弹窗采用单层可回收历史哨兵，点击关闭时优先 `history.back()` 弹出记录，移动端侧滑/返回键可逐层关闭弹窗/抽屉或直接退出当前界面。
- **深色模式、护眼配色与类 Obsidian 自定义 CSS**：顶栏提供一键深色切换（`🌙/☀️`）与「外观与自定义 CSS」工坊（`appearanceModal.js`），内置浅色纸墨、深色夜间、暖纸护眼、墨绿护眼、跟随系统 5 套配色，支持可视化调节全局背景色/背景图/遮罩/字号/对比度及多片段自定义 CSS 实时注入，并提供 `?safemode=1` 紧急安全模式。
- **微信风格自定义表情包**：发帖、评论与站内私信均内置 `stickerPicker.js` 表情面板，支持多图上传（保留 GIF 动图）、管理删除、常用 Emoji 及一键收藏他人表情（`＋收藏`），在 Markdown、纯文本帖与私信气泡中自动以紧凑表情样式展示。
