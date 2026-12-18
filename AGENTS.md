# AGENTS.md

本文件为在本仓库中开发、重构与审计油猴脚本（Userscript）的 AI 助手提供通用工程规范。原则适用于当前及未来所有脚本，除非用户明确豁免，否则应遵守以下约定。

## 目录与交付规范

```text
userscripts/
├── README.md                              # 面向用户的仓库总览与脚本索引
├── AGENTS.md                              # 面向 AI 维护者的全局工程原则
├── LICENSE                                # 开源协议 (GPL-3.0)
└── <category-or-site>/                    # 全小写分类目录（按站点优先，跨站按领域/用途）
    ├── README.md                          # 该脚本的需求背景、架构、配置与踩坑记录
    └── <ScriptName>.user.js               # 单文件自包含、可直接导入安装
```

- **分类命名**：单一站点脚本放入 `<site>/`（全小写，如 `bilibili/`、`youtube/`）；多站点同类工具放入领域目录（如 `pan/`）；通用跨站工具放入 `general/`。
- **单文件自包含**：每个 `.user.js` 必须是可直接导入或通过 Raw 链接安装的完整单文件，不依赖本地构建步骤或第三方 CDN。
- **一目录一文档**：每个脚本目录维护独立 `README.md`，记录核心需求、架构与配置、安全说明、版本演进与已知坑点。

## 1. 性能原则（最低资源开销）

- **按需激活与精确作用域**：仅在匹配路由和最小稳定 DOM 容器上初始化逻辑与观察器，避免在 `document.body` 上做高频全树属性监听。
- **避免无节制常驻轮询**：优先使用事件驱动（原生 DOM/媒体事件、局部 `MutationObserver`、`IntersectionObserver`、路由事件监听）；若确无原生事件可依附，必须使用带退避/超时或一次性触发的受控机制。
- **懒加载与及时清理**：非首屏核心面板与网络请求按需触发；切页、关闭弹窗或组件卸载时，及时 `disconnect()` 观察器、解绑临时监听并 `abort()` 在途请求，防止内存泄漏。

## 2. 安全原则（最小权限、防 XSS、凭据最小化）

- **零不可信外部依赖**：禁止使用 `@require`、`@resource` 加载远程第三方脚本或样式；禁止远端拉取可执行逻辑或 HTML 模板。
- **最小权限 `@grant` 与 `@connect` 白名单**：仅申请脚本实际使用的 GM API。若确需使用 `GM_xmlhttpRequest` 进行跨域请求或本地 RPC 通信，`@connect` 必须严格限定必要域名/本地地址，**禁止 `@connect *`**。
- **零动态代码执行与防 XSS**：禁止使用 `eval`、`new Function` 或内联事件属性字符串（如 `onclick="..."`）；禁止将接口返回文本、文件名或用户配置直接拼接进 `innerHTML`，统一通过安全 DOM API（`createElement` + `textContent` / `createTextNode`）构造节点；复杂弹窗/面板优先使用 Shadow DOM 隔离样式。
- **凭据最小化与显式授权**：Cookie、Token 等敏感凭据仅在内存中按需读取与使用，严禁持久化到宿主站点 `localStorage` 或外发无关域名；涉及 OAuth/账号授权页面时，严禁脚本静默代点确认按钮，必须由用户显式操作。

## 3. 可维护性原则

- **文件顶部架构注释**：每个脚本在 UserScript 元信息块下方保留简洁的 `AI MAINTENANCE GUIDE` 注释，说明该脚本的核心约束、代码分区索引与扩展步骤。
- **按复杂度合理分层**：中大型脚本推荐按「配置声明 → 核心基础设施 → 业务模块/站点适配器 → UI → 启动引导」清晰分区；轻量小脚本保持简洁直观，无需为凑结构强行套用冗余模板。
- **共享劫持点统一收口**：若同一脚本内多个模块需要拦截 `window.fetch`、`history.pushState`、`Storage.prototype` 等全局对象，必须在核心层统一封装总线，禁止多处各自覆写导致冲突。

## 4. 元信息与发版同步清单

新增或修改脚本时，提交前核对以下事项：

1. **脚本头部元信息统一**：
   - `@namespace`：统一使用仓库标识（`SakagamiJun/userscripts` 或仓库主页 URL）
   - `@author`：统一使用 `SakagamiJun`（若基于他人项目重构，保留来源致谢，如 `SakagamiJun (based on ...)`）
   - `@license`：`GPL-3.0`
   - 推送 GitHub 后按需补充 `@homepageURL`、`@supportURL`、`@downloadURL`、`@updateURL`
2. **版本号与文档同步**：每次功能变更或缺陷修复，同步递增 `@version`（及脚本内部版本常量），更新对应子目录 `README.md` 的演进/踩坑记录，并同步根目录 `README.md` 的脚本索引表。
3. **无敏感信息检查**：确认代码中不含个人 Token、Cookie、UID 或本机绝对路径。
