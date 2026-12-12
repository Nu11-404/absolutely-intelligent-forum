# 06 · 前端总架构与共享基础层

> **涵盖文件**：[public/index.html](../../public/index.html) · [public/js/state.js](../../public/js/state.js) · [public/js/app.js](../../public/js/app.js) · [public/js/utils/router.js](../../public/js/utils/router.js) · [public/js/api/client.js](../../public/js/api/client.js) · [public/js/utils/vendorLoader.js](../../public/js/utils/vendorLoader.js) · [public/js/utils/markdown.js](../../public/js/utils/markdown.js) · [public/js/utils/media.js](../../public/js/utils/media.js) · [public/js/utils/dom.js](../../public/js/utils/dom.js)

---

## 1. 页面外壳与资源加载策略（`public/index.html`）

`public/index.html` 是全站唯一的 SPA 入口，包含以下关键结构：

- **首屏防闪烁主题初始化**：`<head>` 顶部同步内联脚本读取 `localStorage.aif_ui_theme`，默认设置为 `gazette`（纸墨专栏 2.0），若值为 `classic` 则设置为 `classic`，写入 `document.documentElement.dataset.uiTheme`。
- **视口与安全区**：`viewport` 启用 `viewport-fit=cover`，`theme-color` 为 `#F7F5EF`。
- **本地内置第三方库（`public/vendor/`）**：
  - 核心渲染库 `marked.min.js` 与 `purify.min.js` 使用 `defer` 非阻塞加载。
  - 重型库（`easymde`、`katex`、`highlight.js`、`font-awesome`）不在 `<head>` 中预载，由 `vendorLoader.js` 或编辑器组件在需要时按需加载。
- **样式与模块预加载**：
  - 样式表：`variables.css`、`layout.css`、`components.css`、`animations.css`、`v5-gazette.css`，带 `?v=20261129v1` 版本查询参数以配合长缓存。
  - `<link rel="modulepreload">` 预加载 V5 首屏所需的 9 个 ES 模块（`app.js`、`api/client.js`、`utils/dom.js`、`state.js`、`components/toast.js`、`utils/router.js`、`utils/vendorLoader.js`、`v5/gazetteApp.js`、`v5/graphicsEngine.js`）。
- **双主题挂载节点**：
  - 经典版骨架：`#route-progress`、`#topbar`、`#app-shell`（`#sidebar-left` / `#view-root` / `#sidebar-right`）、`#site-footer`、`#drawer-overlay`。
  - V5 挂载容器：`#v5-root`（经典模式下隐藏清空，V5 模式下承载完整界面）。
  - 共享全局层：`#modal-root`（经典弹窗与后台复用）、`#toast-root`、`#fx-root`。

---

## 2. 双主题状态管理（`public/js/state.js`）

| 导出函数 | 说明 |
|---|---|
| `getUiTheme()` | 读取当前主题，返回 `'gazette'`（默认）或 `'classic'` |
| `setUiTheme(theme)` | 写入 `localStorage['aif_ui_theme']`，更新 `html[data-ui-theme]` 与 `body.theme-gazette`，并派发 `window` 自定义事件 `aif:themechange` |
| `toggleUiTheme()` | 在 `'gazette'` 与 `'classic'` 之间切换 |
| `initUiTheme()` | 启动时同步 DOM 属性 |

---

## 3. 主入口与双主题桥接（`public/js/app.js`）

- **全局状态 `store`**：`{ user, config, boards, friends, route }`，由经典视图与 V5 桥接共享。
- **启动流程 `bootstrap()`**：
  - 通过 `queueMicrotask`（当 `document.readyState !== 'loading'` 时）或 `DOMContentLoaded` 启动，避开 `app.js` ↔ `router.js` 循环依赖的初始化时序问题。
  - 监听 `aif:themechange`、`popstate` 和全站内部 `<a href="/...">` 点击拦截。
  - **V5 分支（默认）**：注册 `setCustomRouteHandler((pathname, search) => navigateV5(pathname, search))`，直接调用 `mountV5Gazette(createV5Bridge())`，不加载经典组件模块。
  - **经典分支**：通过 `loadClassicUi()` 动态 `import()` 加载 `navbar.js`、`rightSidebar.js`、`authModal.js`，初始化外壳后拉取配置/会话/版块并执行 `renderRoute()`。
- **主题切换队列 `enqueueThemeTransition`**：串行化 `gazette` ↔ `classic` 切换，负责清理旧壳定时器、卸载视图并挂载目标外壳。
- **经典模式轮询与订阅器**：导出 `onMessagesUnreadChange` / `startMessagesPolling`（60s）、`onAdminTodoChange` / `startAdminTodoPolling`（60s 强制拉取最新 `/api/admin/overview`，汇总 5 项待办并透传至 V5 `setV5AdminTodo`）、`onOnlineTextChange` / `startOnlinePolling`（60s）。

---

## 4. 无刷新路由与视图动态拆包（`public/js/utils/router.js`）

### 4.1 路由表

| 路径 | 路由名 `name` | 参数 `params` | 经典视图懒加载模块 |
|---|---|---|---|
| `/` | `home` | `{ mode: 'home' }` | `views/homeView.js` |
| `/board/:id` | `board` | `{ mode: 'board', boardId }` | `views/homeView.js` |
| `/friends` | `friends` | `{ mode: 'friends' }` | `views/homeView.js` |
| `/messages` | `messages` | `{}` | `views/messagesView.js` |
| `/post/:id` | `post` | `{ postId }` | `views/postDetailView.js` |
| `/u/:code` | `profile` | `{ code }` | `views/profileView.js` |
| `/settings` | `settings` | `{ mode: 'settings' }` | `views/profileView.js` |
| `/admin/:tab?` | `admin` | `{ tab }` | `views/devAdminView.js` |

### 4.2 实现要点
- 当 `customRouteHandler` 注册时（V5 模式），`renderRoute()` 直接交由 `navigateV5` 处理，跳过经典视图与 `navbar.js` 的动态加载。
- 经典模式下按需 `import()` 对应视图模块，使用 `renderToken` 防止快速切页竞态，优先使用 `document.startViewTransition` 并在不支持或 `prefers-reduced-motion` 时回退为 CSS 过渡。
- 导出：`setCustomRouteHandler`、`clearActiveView`、`resolveRoute`、`crumbsFor`、`activeKeyFor`、`renderRoute`、`navigate`、`goHome`、`goToBoard`、`goToProfile`。

---

## 5. 接口客户端（`public/js/api/client.js`）

- 导出 `ApiError`、`setLoadingHandler(fn)`、`api`（`get`、`post`、`patch`、`put`、`del`、`upload`、`raw`）。
- 统一携带 `credentials: 'include'`；自动解包 `{ success: true, data }` 返回 `data`；非 2xx 或 `success: false` 抛出带 `status / code / details` 的 `ApiError`；网络异常抛出 `status = 0` 的 `ApiError`。
- `api.upload(path, formData, { onProgress })` 基于 `XMLHttpRequest` 实现上传进度回调；全局维护在途请求计数 `activeCount`，联动顶部 `#route-progress` 进度条。

---

## 6. 公共工具层（`public/js/utils/`）

| 文件 | 导出接口 | 职责与实现要点 |
|---|---|---|
| `vendorLoader.js` | `hasMathSyntax`、`ensureKaTeX`、`ensureHighlightJs` | 单例 Promise 缓存，按需向 `<head>` 注入本地 `/vendor/katex/*` 与 `/vendor/highlight/*` 样式和脚本 |
| `markdown.js` | `looksLikeMarkdown`、`renderMarkdown`、`enhanceMarkdownElement` | `marked`（GFM + 换行）→ `DOMPurify` 清洗（安全属性白名单，保留 `data-mention`）→ 异步按需调用 KaTeX 渲染公式与 Highlight.js 高亮代码块 |
| `media.js` | `formatBytes`、`compressImageFile` | 浏览器端 Canvas 压缩图片（缩放尺寸 + 逐步下调质量至 ≤ 1 MB），适配上传上限 |
| `drafts.js` | `postDraftKey`、`saveDraft`、`loadDraft`、`clearDraft`、`isDraftDirty`、`formatDraftClock` | 发帖 / 编辑草稿本地 `localStorage` 实时自动保存与恢复、脏状态判定 |
| `appearance.js` | `COLOR_SCHEMES`、`getColorScheme`、`setColorScheme`、`toggleDarkMode`、`loadCustomAppearance`、`saveCustomAppearance`、`initAppearance` | 全局深色/护眼配色方案（`light` / `dark` / `sepia` / `forest` / `auto`）、背景色/背景图/字号/对比度与类 Obsidian 多片段 Custom CSS 实时注入（支持 `?safemode=1` 紧急禁用） |
| `dom.js` | `escapeHtml`、`el`、`qs`、`qsa`、`clear`、`debounce`、`compactNumber`、`initials`、`formatDate`、`formatTime` | 零依赖 DOM 构造与时间/数字格式化工具 |
