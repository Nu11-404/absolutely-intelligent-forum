# 08 · 经典蓝白版、共享弹窗与开发者后台视图

> **涵盖目录**：`public/js/components/`（10 个文件）· `public/js/views/`（25 个文件）· `public/css/{variables,layout,components,animations}.css`

本模块包含两类资产：
1. **双主题共享资产**：被 V5 与经典版共同调用的开发者后台（`devAdminView.js` 及 8 个子面板）、共享弹窗内核（`modalCore.js`、`modal.js`）与头像裁剪器等。
2. **经典蓝白复古版专属壳层与视图**：采用按需动态加载，仅在用户切回经典版或进入后台时下载，不影响 V5 首屏。

---

## 1. 共享组件与经典外壳组件（`public/js/components/`）

| 文件 | 核心导出 | 归属与职责 |
|---|---|---|
| `modalCore.js` | `openModal`、`closeTopModal`、`closeAllModals`、`field`、`showFormError`、`hideFormError` | 共享弹窗栈底层内核（挂载 `#modal-root`，支持焦点陷阱、遮罩与 `Esc` 关闭；V5 模式下在 `v5-gazette.css` 中套用纸墨皮肤） |
| `modal.js` | `confirmDialog`、`promptDialog`、`openMailboxModal`、`openNicknameRequestModal`、`openCreateBoardModal`、`openJoinRequestsModal`、`openAnnouncementModal` | 业务弹窗门面（其中 `openAnnouncementModal` 亦被 V5 广场/版块发公告直接动态导入复用） |
| `composeModal.js` | `openComposeModal` | 经典发帖 / 编辑弹窗：支持 EasyMDE 懒加载（本地 `/vendor/easymde/` + `/vendor/font-awesome/css/font-awesome.min.css`）、**禁用 Markdown** 勾选框（勾选后切为纯文本输入框并保留首行缩进与换行）、图片压缩上传（≤9 张/≤1MB）、`@提及` 与特殊字体选择 |
| `authModal.js` | `openAuthModal` | 经典版登录/注册统一弹窗（数据驱动表单） |
| `avatarCropper.js` | `openAvatarCropper` | 正方形裁剪区 + 圆形遮罩预览，支持拖拽、滚轮、滑杆与双指缩放 |
| `badgeRenderer.js` | `roleBadge`、`customTitleBadge`、`levelBadge`、`renderUserBadges`、`renderCodeTag`、`renderIdentity`、`renderAvatar` | 身份（Developer/管理员/成员）、绿色自定头衔、等级徽章与头像渲染（后台面板共用） |
| `dmModal.js` | `openDmModal` | 经典版站内私信会话弹窗（气泡对话 + 5 秒轮询） |
| `navbar.js` | `renderTopbar`、`updateBreadcrumb`、`renderLeftNav`、`setActiveNav`、`refreshUnreadBadge`、`applyAdminTodoBadge` | 经典版三段式顶栏与左侧导航抽屉 |
| `rightSidebar.js` | `renderRightSidebar`、`updateExpBar`、`markCheckinDone` | 经典版右侧账号卡、EXP 进度条、每日打卡与一键签到 |
| `toast.js` | `toast`、`toastSuccess`、`toastError`、`toastInfo`、`toastWarn`、`floatExp`、`celebrateLevelUp`、`showExpResult`、`loadingBar` | 轻提示、`+EXP` 飘字、升级礼花与顶部路由进度条 |

---

## 2. 开发者后台 9 面板体系（V5 与经典版共用）

入口文件：[public/js/views/devAdminView.js](../../public/js/views/devAdminView.js)，导出 `render(container, params)`、`destroy()`、`setTabCount(key, count)`。仅 `developer` 角色可渲染，其他角色由 `adminShared.js` 的 `guardDeveloper` 拦截。

| Tab Key | 面板名称 | 实现文件 | 对接接口与功能 |
|---|---|---|---|
| `overview` | 总览 | `devAdminView.js` | `GET /api/admin/overview`、`/api/admin/online-users`：站内统计卡片、待办快捷跳转与在线活跃列表 |
| `access` | 编号 / 邀请码 / 内测 | `adminAccessPanel.js` | `GET/POST /api/admin/settings/beta-mode`、`codes/check`、`invite-codes`：内测模式开关、编号占用检测、专属邀请码生成与列表 |
| `users` | 用户管控 | `adminUserPanel.js` | `GET /api/admin/users`、`POST /users/:id/*`：多维筛选排序（含真实姓名、最近活跃、改密时间）、强制改名/锁名、设管理员、授自定头衔、重置密码、冻结/解冻 |
| `nicknames` | 昵称审核 | `adminNicknamePanel.js` | `GET/POST /api/admin/nickname-requests`：待审改名批准与驳回，正确读取数组长度更新「待审核 (N)」筛选与汇总文案并实时同步红点 |
| `boards` | 版块审批 | `adminAuditPanel.js` | `GET /api/boards/pending`、`approve/reject`、`DELETE /api/boards/:id`：自建吧审批与已上线自建吧解散 |
| `announcements` | 公告审批 | `adminAuditPanel.js` | `GET /api/announcements/pending`、`approve/reject`、`PATCH/DELETE`：全站公告审批、编辑与软删除 |
| `mailbox` | 开发者信箱 | `adminMailboxPanel.js` | `GET /api/mailbox`、`POST /:id/read`、`/:id/reply`：查看来信、标已读并通过私信回复 |
| `grants` | 管理员 / 字体授权 | `adminGrantPanel.js` | `GET/POST /api/admin/global-grants`：全区管理员与 5 种全局特殊字体授权管理 |
| `moderation` | AI 审核 | `adminModerationPanel.js` | `/api/moderation/*`：模型配置、连通性测试、按天 Token/费用统计、全站历史内容重审控制与待复核风险队列处置（仅「待处理」视图同步待办红点） |

公共辅助与红点联动：
- `adminShared.js`（权限守卫、卡片容器、骨架屏、错误回退与 `notifyAdminTodoChanged()` 联动事件）。
- `devAdminView.js` 为 5 个待办标签（`nicknames`、`boards`、`announcements`、`mailbox`、`moderation`）统一挂载红点徽标；各子面板加载列表完成后按精确条数校准单标签红点，审批 / 标记已读后触发全量刷新并同步经典侧栏与 V5 顶栏总徽标，切换标签页时亦拉取最新计数，杜绝红点残留；`destroy()` 退出时自动清理事件监听与在线人数轮询。
- `views/common.js`（通用 `apiGet`、`richText`（支持 `markdown: false` 按 `.md-plain` 纯文本原样保留缩进与换行；启用 Markdown 时接入 `enhanceMarkdownElement`）、空状态与按钮构造）。

---

## 3. 经典蓝白版专属业务视图（`public/js/views/`）

| 视图组 | 包含文件 | 职责说明 |
|---|---|---|
| **首页 / 版块 / 好友** | `homeView.js`、`homeAnnounce.js`、`homeFeed.js`、`homeFriends.js` | 三合一主视图：置顶公告轮播与浮层、版块信息栏、帖子多维筛选列表、好友页与搜索 |
| **帖子详情** | `postDetailView.js`、`postBody.js`、`postComments.js`、`postComposer.js` | 帖子正文（特殊字体、配图灯箱、点赞与管理条）、楼层与楼中楼引用列表、评论输入框 |
| **个人主页与设置** | `profileView.js`、`profileMoments.js`、`momentComposer.js`、`profileLists.js`、`profileSettings.js`、`profileSecurity.js` | 成员页（动态九宫格/视频、发帖时间轴、关注粉丝）与个人设置（资料、头像裁剪、改名申请、修改密码） |
| **消息页** | `messagesView.js` | B 站风格互动消息与站内私信入口 |
