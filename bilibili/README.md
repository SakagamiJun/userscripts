# Bilibili All-in-One Toolkit

脚本文件：[`Bilibili-AllInOne-Toolkit.user.js`](./Bilibili-AllInOne-Toolkit.user.js)（当前版本：`v2.0.5`）  
一键安装：[点击通过油猴安装](https://github.com/SakagamiJun/userscripts/raw/refs/heads/main/bilibili/Bilibili-AllInOne-Toolkit.user.js)  
适用站点：`www.bilibili.com/*`、`space.bilibili.com/*`、`t.bilibili.com/*`

## 一、核心用户需求

本脚本围绕两个根本使用目标设计：
1. **省心地在 B 站未登录看视频**：首页下拉不弹登录、看视频不被自动暂停或弹登录窗、自动并无限试用最高画质、未登录状态下正常浏览评论区。
2. **用快捷键便捷切换播放倍速**：支持 `0 < x <= 16` 自定义倍速档位、原生倍速菜单重建、快捷键加/减速与一键恢复 `1.0x`，并可选记忆倍速（登录与未登录状态均可用）。

## 二、硬性约束（本脚本特化）

- **零外部依赖**：完全移除原独立脚本依赖的 4 个 GreasyFork 外部库（`viewer.js`、`spark-md5.js`、`inject-bilibili-comment-style.js`、`inject-viewerjs-style.js`），内置约 60 行纯原生 RFC 1321 MD5（用于 WBI 签名）与原生 `<dialog>` 图片灯箱。
- **零常驻轮询**：彻底移除原版多处 `200ms / 1000ms / 1500ms` 的 `setInterval` 轮询，全部改为局部 `MutationObserver`、`RouteBus` 与 `<video>` 原生事件驱动。
- **零 `innerHTML` 拼接**：评论正文（表情、@用户、跳转链接、时间戳）与设置面板全部通过 `Dom.el()` 与 `createTextNode` 构建，并使用 Shadow DOM 隔离样式。
- **省流懒加载**：评论区默认启用 `IntersectionObserver` 懒加载，只看视频不滚到评论区时产生 0 条评论请求、0 个评论 DOM 节点。

## 三、模块架构

所有模块遵循统一接口：`{ id, name, requireGuest, match(route), onEarlyInit?(ctx), onDomReady?(ctx) }`

| 序号 | 模块 ID | 作用 | 仅未登录 | 核心实现 |
| :--- | :--- | :--- | :---: | :--- |
| 3.1 | `Module_HomeFeedNoLogin` | 首页下拉刷新防登录 | 是 | 通过 `FetchBus` 在 `top/feed/rcmd` 请求前清理 `buvid3` Cookie |
| 3.2 | `Module_AntiPauseAndLogin` | 防视频自动暂停、拦截登录弹窗、空间 WBI 校验 | 是 | 拦截 `miniLogin` 脚本注入；覆写 `player.getMediaInfo` 与无用户交互的 `player.pause`；空间页通过 `FetchBus` 重签 `space/wbi/arc/search` |
| 3.3 | `Module_UnlimitedHighQuality` | 未登录无限试用最高画质 + 播放器配置持久化 | 否（画质试用仅未登录） | `document-start` 同步 4 项播放器 `localStorage` 配置并修复 `audioEffect`；劫持 `isViewToday` / `isVideoAble` 与 `30000ms` 试用定时器；监听 `#bilibili-player` 与 `.bpx-player-toast-wrap` 自动点击试用并按需切换偏好画质 |
| 3.4 | `Module_GuestComments` | 未登录精简安全评论区 | 是 | WBI 拉取主评与子评；Shadow DOM 隔离渲染；支持最热/最新切换、楼中楼展开、时间戳跳播、原生 `<dialog>` 看图、滚动懒加载 |
| 3.5 | `Module_CustomPlaybackSpeed` | 自定义倍速 (0–16x) 与快捷键 | 否 | 静态 CSS 移除未登录倍速遮罩；监听 `<video>` 的 `loadedmetadata` / `play` / `ratechange` 维持倍速；默认快捷键 `]` 加速、`[` 减速、`\` 恢复 `1.0x` |

## 四、配置管理与向后兼容

- 所有开关与参数集中在 `SECTION 1: CONFIG_SCHEMA`，Shadow DOM 设置面板据此自动渲染（油猴菜单「⚙️ 打开 Bilibili 增强套件设置」或播放器「更多播放设置 → 套件设置 >」均可打开）。
- 兼容读取旧版倍速脚本遗留在 `localStorage` 中的配置键（`dz_bilibili_video_custom_speed_*`）。
- 开启「调试日志模式」后，控制台会输出带 `[BiliToolkit][<module>]` 前缀的诊断日志。

## 五、已知踩坑与演进记录（避免后续 AI 重复踩坑）

- **`v2.0.0`（零依赖事件驱动重构）**：合并 5 个独立脚本，去除全部外部依赖、`setInterval` 轮询与 `innerHTML` 拼接，建立 5-SECTION 单文件架构与统一 Shadow DOM 设置面板。
- **`v2.0.1`（修复画质试用按钮未自动点击）**：
  - 坑点：直接监听 `.bpx-player-container` 会在 B 站播放器初始化/重建时脱离 DOM，导致 `MutationObserver` 失效；且 800ms 延迟后原按钮引用可能已失效。
  - 方案：改为监听稳定外层 `#bilibili-player` + 切集自动重绑，对 `.bpx-player-toast-wrap` 追加 `class`/`style` 属性监听；增加含「试用」文案叶节点兜底匹配，并在延迟后重新查询存活节点点击（单按钮最多 3 次安全重试）。
- **`v2.0.2`（修复直达视频页评论区无法加载，切视频返回后才加载）**：
  - 坑点：将 `#commentapp` 列入锚点选择器时，SSR 空壳在 Vue 水合前即被匹配并插入评论宿主，随后 Vue 3 水合覆盖了子树；同时 15s 超时会导致先看视频再滚到评论区时放弃挂载。
  - 方案：移除 `#commentapp` 匹配，仅等待真正渲染后的 `bili-comments` / `.comment-container` / `.comment-wrapper .common`；改为在 `#commentapp` 内无超时持续监听（切集自动取消旧监听），并以 `data-bt-hidden="1"` + CSS `!important` 隐藏原生组件。
- **`v2.0.3`（优化自动试用起播等待时间）**：
  - 坑点：原版 1000ms 硬编码点击延迟叠加暂停等待 `'试用中'` toast（保底 12s）会拖慢起播。
  - 方案：点击延迟缩至 `200ms`（配合安全重试）；若开启「暂停播放直至画质切换完成」，监听 `<video>` 的 `canplay` 事件即刻恢复播放，保底超时降至 `4s`。
- **`v2.0.4`（修复播放至约 1 分钟后在数秒区间内无限循环）**：
  - 坑点：仅靠劫持 `setTimeout(delay === 3e4)` 无法拦截播放器原型上的 `endTrial()` 结束回调（如 2 倍速下 30s 实播 = 1 分钟视频进度，或非 30s 定时器触发结束），且试用结束后降画质/重弹试用条触发反复点击，导致 DASH 播放器不断回跳到前一个关键帧（GOP 约 4–6 秒）形成死循环。
  - 方案：在 `Object.defineProperty` 中直接静默 `endTrial`；`setTimeout` 延长时避开心跳/上报并兼容 `60s` 试用回调；收紧试用按钮文案过滤（排除到期/结束/登录）；增加单视频最多自动触发 2 次与 15 秒冷却熔断。
- **`v2.0.5`（修复点进视频偶发卡住约 15 秒才起播、SPA 切视频误放行暂停与 30s 定时器误伤）**：
  - 坑点：① 拦截 `miniLogin` `<script>` 时直接 `return null` 且未触发 `error` 事件，导致 B 站脚本加载器 Promise 干等约 15 秒超时后才继续执行 `media.play()`；② `Module_AntiPauseAndLogin` 在 `document.body` 上监听所有点击且未校验 `e.isTrusted` 与点击区域，同标签页点击推荐视频标题（`.title`）触发 SPA 跳转时会在 600ms 内放行 B 站自动调用的 `player.pause()`；③ `setTimeout(..., 30000)` 过滤过宽，误伤了 XHR 30s 超时回调与 `e.getOnline()` 等非试用定时器。
  - 方案：① 拦截 `miniLogin` 时返回原节点并通过 `queueMicrotask` 派发 `error` 事件让加载器立刻失败返回；② 将用户暂停交互限定为播放器容器（`#bilibili-player` / `.bpx-player-container`）内的真实点击（排除 toast、结尾推荐面板与链接）及非输入框快捷键，路由切换时立即清空交互窗口；③ `30s/60s` 定时器统一改为白名单匹配 `endTrial|trial|quality`。

## 六、致谢与开源协议

本脚本在开源社区前人项目（DD1969 与 dzj0821 的 B 站增强与自定义倍速脚本）的基础上进行零依赖、事件驱动与安全重构，遵循 [GNU General Public License v3.0](../LICENSE) 开源。
