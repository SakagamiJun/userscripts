# 网盘直链下载助手（Pan DirectLink Helper）

脚本文件：[`Pan-DirectLink-Helper.user.js`](./Pan-DirectLink-Helper.user.js)（当前版本：`v1.0.0`）  
一键安装：[点击通过油猴安装](https://github.com/SakagamiJun/userscripts/raw/refs/heads/main/pan/Pan-DirectLink-Helper.user.js)  
适用站点：百度网盘、夸克网盘、阿里云盘（具体匹配规则见脚本头部 `@match`）

## 一、核心功能与支持范围

| 网盘 | 支持页面 | 直链解析 | 浏览器下载 | Aria2 / Motrix RPC | Aria2 / cURL 命令 |
| :--- | :--- | :---: | :---: | :---: | :---: |
| 百度网盘 | 我的网盘（新版与旧版列表页） | 支持 | 内存 Blob（带体积上限保护） | 支持 | 支持 |
| 夸克网盘 | 我的网盘列表页 | 支持 | 直接触发 | 支持 | 支持 |
| 阿里云盘 | 我的网盘与分享页 | 支持 | 直接触发 | 支持 | 支持 |

> 百度网盘与夸克网盘的分享页需先「保存到网盘」，再在「我的网盘」中勾选文件获取直链。

## 二、安全与性能设计

- **零外部依赖与严格白名单**：无任何 `@require` / `@resource`；`GM_xmlhttpRequest` 仅开放三站官方域名与本地 RPC 地址，绝不使用 `@connect *`。
- **Shadow DOM 隔离与防 XSS**：悬浮按钮、结果面板、Toast 与设置面板全部挂载在 Shadow DOM 内，自动适配深浅色模式；所有文件名与接口文本均通过 `Dom.el()` / `textContent` 构建，零 `innerHTML` 拼接。
- **凭据最小化与显式授权**：
  - 百度 `BDUSS` 仅通过 `GM_cookie` 在内存中按需读取，**严禁写入宿主 `localStorage`**。
  - 百度 OAuth 授权采用显式打开官方授权页、由用户手动点击确认的方式，**不自动静默代点授权按钮**。
- **零常驻轮询与大文件保护**：
  - 不侵入宿主工具栏 DOM，通过悬浮胶囊、快捷键（默认 `Alt+D`）或油猴菜单按需触发。
  - 百度浏览器内存 Blob 下载默认受 `200 MB` 上限保护（可配置），防止大文件导致标签页 OOM 崩溃。
  - 下载进度由 `onprogress` + `requestAnimationFrame` 节流渲染，关闭弹窗时自动 `abort` 在途请求。
  - 同一批选中文件的解析结果在内存中缓存 3 分钟，减少重复请求。

## 三、架构分区

脚本采用单文件 5-SECTION 结构，所有站点适配器遵循统一契约：`{ id, name, match(host), detectPage(pathname), getSelectedFiles(), resolveLinks(files, pageType, ctx) }`

1. **`SECTION 1: CONFIG SCHEMA & SITE SPECS`**：声明所有配置项（驱动设置面板自动生成）及三站 API / UA / 超时参数。
2. **`SECTION 2: CORE INFRASTRUCTURE`**：`Config`、`Logger`、`Dom`、`Http`（超时 + `AbortSignal` + rAF 进度）、`pLimit`（并发限流）、`FrameworkProbe`（Vue / React Fiber 防御性选中态探测）、`Downloader`（直链 / Blob / JSON-RPC / 命令构建）。
3. **`SECTION 3: SITE ADAPTERS`**：`Adapter_Baidu`、`Adapter_Quark`、`Adapter_Alipan` 三个独立适配器。
4. **`SECTION 4: UNIFIED SHADOW DOM UI`**：悬浮入口、结果面板（直链 / RPC / Aria2 / cURL 切换）、Toast 与分组设置面板。
5. **`SECTION 5: BOOTSTRAP`**：百度 OAuth 回调捕获、站点路由匹配、短期结果缓存、快捷键与油猴菜单注册。

## 四、配置说明

通过悬浮按钮右侧 `⚙` 图标或油猴菜单「⚙️ 打开网盘直链助手设置」打开配置面板（三站通用，立即生效）：

- **常规**：悬浮按钮显隐、唤起快捷键（默认 `Alt+D`）、主题色、百度浏览器直下安全上限（默认 `200 MB`）、调试日志模式。
- **Aria2 / Motrix RPC**：RPC 主机（默认本机）、端口（Motrix 默认 `16800`，Aria2 默认 `6800`）、路径（`/jsonrpc`）、Token 与保存目录。
- **百度专属**：
  - **百度 OAuth AppKey**：默认内置社区公开测试 AppKey（`NqOMXF6XGhGRIGemsQ9nG0Na`），可在设置中随时替换为自有百度网盘开放平台 AppKey。
  - 支持一键查看当前 Token 状态、清除 Token 或跳转官方页重新授权。

## 五、已知限制与版本记录

- **文件夹勾选**：仅支持直接勾选文件，勾选文件夹时会自动跳过并提示。
- **阿里云盘单批上限**：单次最多勾选 20 个文件（内部以并发度 3 限流请求，避免触发风控）。
- **凭据安全提示**：百度与夸克生成的 Aria2 / cURL 命令包含本地登录凭据（`Cookie` / `BDUSS`），仅限本机终端或本地下载器使用，切勿分享给他人。
- **`v1.0.0`**：完成零依赖、全事件驱动与 Shadow DOM 隔离的初版重构，支持百度 / 夸克 / 阿里云盘直链解析、Aria2/Motrix JSON-RPC 推送及命令复制。
