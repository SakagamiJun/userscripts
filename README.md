# userscripts

个人长期维护的高性能、零依赖油猴脚本集合，兼容 Tampermonkey、Violentmonkey 与 ScriptCat。

所有脚本均坚持**单文件自包含、零外部依赖、防 XSS 与按需事件驱动**的设计理念，开箱即用。

## 脚本索引

| 分类 | 脚本文件 | 当前版本 | 功能简介 | 文档 |
| :--- | :--- | :---: | :--- | :---: |
| Bilibili | [`bilibili/Bilibili-AllInOne-Toolkit.user.js`](./bilibili/Bilibili-AllInOne-Toolkit.user.js) | `v2.0.4` | 未登录省心看视频（防暂停/弹窗、无限试用最高画质、懒加载安全评论区）+ 0–16x 自定义倍速与快捷键 | [详细说明](./bilibili/README.md) |
| 网盘直链 | [`pan/Pan-DirectLink-Helper.user.js`](./pan/Pan-DirectLink-Helper.user.js) | `v1.0.0` | 百度网盘、夸克网盘、阿里云盘直链解析、Aria2 / Motrix JSON-RPC 推送及 Aria2 / cURL 命令复制 | [详细说明](./pan/README.md) |

## 安装与使用

1. 在浏览器中安装脚本管理器扩展（推荐 Tampermonkey 或 Violentmonkey）。
2. 在 GitHub 中点开目标 `.user.js` 文件，点击右上角 **Raw** 按钮，脚本管理器会自动弹出安装界面。
3. 安装后可通过脚本管理器扩展菜单或页面内设置入口调整配置。

## 目录结构

```text
userscripts/
├── README.md                                  # 仓库总览与脚本索引
├── AGENTS.md                                  # AI 维护与开发工程规范
├── LICENSE                                    # GPL-3.0 开源协议
├── bilibili/
│   ├── README.md                              # B 站增强套件文档与踩坑记录
│   └── Bilibili-AllInOne-Toolkit.user.js      # B 站增强套件脚本
└── pan/
    ├── README.md                              # 网盘直链助手文档与配置说明
    └── Pan-DirectLink-Helper.user.js          # 网盘直链下载助手脚本
```

## 维护与开发

如果你使用 AI 编程助手参与本仓库的脚本维护或新增脚本，请先阅读 [AGENTS.md](./AGENTS.md) 中的性能、安全与可维护性原则。

## 开源协议

本仓库基于 [GNU General Public License v3.0](./LICENSE) 开源。部分脚本在开源社区前人工作的基础上重构，具体致谢见各子目录 `README.md`。
