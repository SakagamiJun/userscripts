// ==UserScript==
// @name         网盘直链下载助手 (零依赖精简重构版)
// @namespace    https://github.com/SakagamiJun/userscripts
// @version      1.0.0
// @description  零外部依赖、全事件驱动、Shadow DOM 隔离的网盘直链下载助手：支持百度网盘、夸克网盘、阿里云盘，提供直链获取、Aria2/Motrix JSON-RPC 推送及 Aria2/cURL 命令复制。专为性能、安全与 AI 持续维护设计。
// @author       SakagamiJun
// @license      GPL-3.0
// @homepageURL  https://github.com/SakagamiJun/userscripts
// @downloadURL  https://github.com/SakagamiJun/userscripts/raw/refs/heads/main/pan/Pan-DirectLink-Helper.user.js
// @updateURL    https://github.com/SakagamiJun/userscripts/raw/refs/heads/main/pan/Pan-DirectLink-Helper.user.js
// @match        *://pan.baidu.com/disk/home*
// @match        *://yun.baidu.com/disk/home*
// @match        *://pan.baidu.com/disk/main*
// @match        *://yun.baidu.com/disk/main*
// @match        *://pan.baidu.com/s/*
// @match        *://yun.baidu.com/s/*
// @match        *://pan.baidu.com/share/*
// @match        *://yun.baidu.com/share/*
// @match        *://openapi.baidu.com/*
// @match        *://www.alipan.com/drive*
// @match        *://www.alipan.com/s/*
// @match        *://www.aliyundrive.com/drive*
// @match        *://www.aliyundrive.com/s/*
// @match        *://pan.quark.cn/*
// @connect      baidu.com
// @connect      baidupcs.com
// @connect      quark.cn
// @connect      alipan.com
// @connect      aliyundrive.com
// @connect      localhost
// @connect      127.0.0.1
// @run-at       document-idle
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @grant        GM_cookie
// ==/UserScript==

/*
================================================================================
AI MAINTENANCE GUIDE (给后续维护本脚本的 AI 的架构契约)
================================================================================
1. 设计原则 (修改时务必遵守):
   - [安全零依赖] 禁止引入任何外部 @require / @resource，禁止拉取远端配置或 HTML；
                  @connect 仅保留必要白名单域名与本地 RPC，禁止 @connect *。
   - [安全防XSS]  禁止将任何文件名、接口文本或配置拼接进 innerHTML！统一使用 Dom.el() / textContent 构造 DOM。
   - [凭据最小化] 百度 BDUSS 仅通过 GM_cookie 按需读入内存，严禁写入宿主 localStorage；
                  严禁在百度 OAuth 授权页自动静默点击确认按钮；严禁将 RPC 密钥发送至任何外部网页。
   - [性能零轮询] 禁止常驻 setInterval / setTimeout 轮询！不侵入宿主工具栏 DOM，采用 Shadow DOM
                  轻量悬浮入口 + 油猴菜单按需触发；下载进度由 onprogress + rAF 驱动；弹窗关闭自动 abort 在途请求。
   - [大文件防护] 百度浏览器内存 Blob 下载必须受 blobMaxSizeMB 阈值保护，防止大文件 OOM 崩页。

2. 文件分区索引 (按 SECTION 关键字快速定位):
   - [SECTION 1: CONFIG SCHEMA & SITE SPECS] 配置项声明与三站 API / UA / 超时集中配置表
   - [SECTION 2: CORE INFRASTRUCTURE]        Config, Logger, Dom, Http(可取消/超时), pLimit, FrameworkProbe, Downloader
   - [SECTION 3: SITE ADAPTERS]              3 个独立站点适配器，统一契约:
                                             { id, name, match(host), detectPage(pathname), getSelectedFiles(), resolveLinks(files, pageType, ctx) }
       3.1 Adapter_Baidu                     百度网盘 (Vue/旧版上下文 + PCS filemetas + 内存级 GM_cookie + 显式 OAuth 引导)
       3.2 Adapter_Quark                     夸克网盘 (React Fiber 防御性探测 + drive-pc 批量直链)
       3.3 Adapter_Alipan                    阿里云盘 (React Fiber 防御性探测 + pLimit(3) 并发直链)
   - [SECTION 4: UNIFIED SHADOW DOM UI]      Shadow DOM 悬浮胶囊、单一结果面板、Toast、设置面板 (自动深浅色)
   - [SECTION 5: BOOTSTRAP]                  OAuth 回调捕获、站点路由匹配、快捷键与菜单注册

3. 维护与扩展步骤:
   - 若某网盘接口或 UA 变更：仅修改 SECTION 1 中的 SITE_SPECS 对应条目。
   - 若某网盘前端改版导致选不中文件：仅检查 SECTION 3 对应 Adapter 的 getSelectedFiles()。
   - 若新增网盘：在 SITE_SPECS 补配置 → 在 SECTION 3 新增 Adapter → 注册到 SECTION 5 的 ADAPTERS 数组。
================================================================================
*/

(function () {
  'use strict';

  // ============================================================================
  // [SECTION 1: CONFIG SCHEMA & SITE SPECS]
  // ============================================================================
  const SCRIPT_VERSION = '1.0.0';
  const CACHE_TTL_MS = 3 * 60 * 1000;

  const CONFIG_SCHEMA = [
    // --- 常规设置 ---
    {
      group: 'general',
      key: 'showFloatingBtn',
      type: 'boolean',
      default: true,
      label: '显示页面悬浮按钮',
      desc: '关闭后宿主页面零注入，可通过油猴菜单或快捷键唤起',
    },
    {
      group: 'general',
      key: 'shortcutKey',
      type: 'text',
      default: 'Alt+D',
      label: '唤起快捷键',
      desc: '支持修饰键组合（如 Alt+D、Ctrl+Shift+D），留空禁用',
    },
    {
      group: 'general',
      key: 'themeColor',
      type: 'select',
      default: '#2563eb',
      label: '主题色',
      options: [
        { value: '#2563eb', label: '经典蓝' },
        { value: '#09aaff', label: '网盘青' },
        { value: '#10b981', label: '翡翠绿' },
        { value: '#f59e0b', label: '琥珀橙' },
        { value: '#7c3aed', label: '暗夜紫' },
      ],
    },
    {
      group: 'general',
      key: 'blobMaxSizeMB',
      type: 'number',
      default: 200,
      label: '百度浏览器直下安全上限 (MB)',
      desc: '超过该体积将阻止内存 Blob 下载以防标签页崩溃，请改用 RPC / IDM',
    },
    {
      group: 'general',
      key: 'debugMode',
      type: 'boolean',
      default: false,
      label: '调试日志模式',
      desc: '在控制台输出详细诊断日志',
    },

    // --- Aria2 / Motrix RPC ---
    {
      group: 'rpc',
      key: 'rpcDomain',
      type: 'text',
      default: 'http://localhost',
      label: 'RPC 主机地址',
      desc: '需带上协议，例如 http://localhost',
    },
    {
      group: 'rpc',
      key: 'rpcPort',
      type: 'text',
      default: '16800',
      label: 'RPC 端口',
      desc: '例如 Motrix 默认为 16800，Aria2 默认为 6800',
    },
    {
      group: 'rpc',
      key: 'rpcPath',
      type: 'text',
      default: '/jsonrpc',
      label: 'RPC 路径',
      desc: '默认为 /jsonrpc',
    },
    {
      group: 'rpc',
      key: 'rpcToken',
      type: 'text',
      default: '',
      label: 'RPC 密钥 (Token)',
      desc: '无密钥无需填写',
    },
    {
      group: 'rpc',
      key: 'rpcDir',
      type: 'text',
      default: '',
      label: '下载保存目录',
      desc: '例如 D:\\Downloads 或 /Users/name/Downloads；留空使用下载器默认目录',
    },

    // --- 百度网盘专属 ---
    {
      group: 'baidu',
      key: 'baiduClientId',
      type: 'text',
      default: 'NqOMXF6XGhGRIGemsQ9nG0Na',
      label: '百度 OAuth AppKey',
      desc: '用于显式跳转百度官方页获取 access_token，可替换为自有 AppKey',
    },
  ];

  const SITE_SPECS = {
    baidu: {
      filemetasApi: 'https://pan.baidu.com/rest/2.0/xpan/multimedia',
      oauthHost: 'openapi.baidu.com',
      oauthPath: '/oauth/2.0/authorize',
      ua: 'pan.baidu.com',
      timeoutMs: 15000,
    },
    quark: {
      downloadApi: 'https://drive-pc.quark.cn/1/clouddrive/file/download',
      downloadParams: { pr: 'ucpro', fr: 'pc', uc_param_str: '' },
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch',
      timeoutMs: 15000,
    },
    alipan: {
      homeDownloadApi: 'https://api.aliyundrive.com/v2/file/get_download_url',
      shareDownloadApi: 'https://api.aliyundrive.com/v2/file/get_share_link_download_url',
      referer: 'https://www.aliyundrive.com/',
      canaryHeader: 'client=windows,app=adrive,version=v6.0.0',
      maxBatch: 20,
      concurrency: 3,
      timeoutMs: 15000,
    },
  };

  // ============================================================================
  // [SECTION 2: CORE INFRASTRUCTURE]
  // ============================================================================
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  const Config = {
    _schemaMap: Object.fromEntries(CONFIG_SCHEMA.map((item) => [item.key, item])),
    _listeners: new Set(),

    get(key) {
      const def = this._schemaMap[key];
      const fallback = def ? def.default : undefined;
      const stored = GM_getValue(key, undefined);
      return stored !== undefined ? stored : fallback;
    },

    set(key, value) {
      GM_setValue(key, value);
      this._listeners.forEach((fn) => {
        try { fn(key, value); } catch (_) {}
      });
    },

    onChange(fn) {
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    },

    parseRpc() {
      const domain = String(this.get('rpcDomain') || 'http://localhost').trim().replace(/\/+$/, '');
      const port = String(this.get('rpcPort') || '16800').trim();
      const rawPath = String(this.get('rpcPath') || '/jsonrpc').trim();
      const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      const endpoint = port ? `${domain}:${port}${path}` : `${domain}${path}`;
      return {
        endpoint,
        token: String(this.get('rpcToken') || '').trim(),
        dir: String(this.get('rpcDir') || '').trim(),
      };
    },
  };

  const Logger = {
    _prefix: '[PanDirectLink]',
    info(mod, ...args) {
      if (Config.get('debugMode')) console.log(`${this._prefix}[${mod}]`, ...args);
    },
    warn(mod, ...args) {
      console.warn(`${this._prefix}[${mod}]`, ...args);
    },
    error(mod, ...args) {
      console.error(`${this._prefix}[${mod}]`, ...args);
    },
  };

  const Dom = {
    /**
     * 安全 DOM 构造器：完全替代 innerHTML，杜绝 XSS
     */
    el(tag, props = null, children = null) {
      const node = document.createElement(tag);
      if (props) {
        for (const [k, v] of Object.entries(props)) {
          if (v === null || v === undefined || v === false) continue;
          if (k === 'className') node.className = v;
          else if (k === 'text') node.textContent = String(v);
          else if (k === 'dataset') Object.assign(node.dataset, v);
          else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
          else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
          else node.setAttribute(k, v === true ? '' : String(v));
        }
      }
      if (children !== null && children !== undefined) {
        const list = Array.isArray(children) ? children : [children];
        for (const child of list) {
          if (child === null || child === undefined || child === false) continue;
          node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
        }
      }
      return node;
    },

    formatSize(bytes) {
      const num = Number(bytes);
      if (!Number.isFinite(num) || num < 0) return '';
      if (num === 0) return '0 B';
      const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
      const idx = Math.min(Math.floor(Math.log(num) / Math.log(1024)), units.length - 1);
      return `${(num / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
    },

    sanitizeFilename(name) {
      return String(name || 'download').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || 'download';
    },

    safeHttpUrl(url) {
      try {
        const u = new URL(String(url));
        return (u.protocol === 'http:' || u.protocol === 'https:') ? u.toString() : '';
      } catch (_) {
        return '';
      }
    },

    readLocalJson(key) {
      try {
        const raw = window.localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    },
  };

  /**
   * 统一网络层：封装超时、AbortSignal 取消与 rAF 节流进度回调
   */
  const Http = {
    request({ method = 'GET', url, headers = {}, data = undefined, responseType = 'json', timeout = 15000, onProgress = null, signal = null }) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        let body = data;
        if (body && typeof body === 'object' && !(body instanceof FormData) && !(body instanceof Blob)) {
          body = JSON.stringify(body);
        }

        let rafId = 0;
        let lastProgress = null;
        let aborted = false;

        const req = GM_xmlhttpRequest({
          method,
          url,
          headers,
          data: body,
          responseType,
          timeout,
          onprogress(ev) {
            if (!onProgress) return;
            lastProgress = ev;
            if (!rafId) {
              rafId = requestAnimationFrame(() => {
                rafId = 0;
                if (!aborted && lastProgress) onProgress(lastProgress);
              });
            }
          },
          onload(res) {
            cleanup();
            resolve(res);
          },
          onerror(err) {
            cleanup();
            reject(err || new Error('Network error'));
          },
          ontimeout() {
            cleanup();
            reject(new Error(`请求超时 (${Math.round(timeout / 1000)}s)`));
          },
          onabort() {
            cleanup();
            reject(new DOMException('Aborted', 'AbortError'));
          },
        });

        const onAbort = () => {
          aborted = true;
          try { req.abort(); } catch (_) {}
        };
        const cleanup = () => {
          if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
          if (signal) signal.removeEventListener('abort', onAbort);
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
      });
    },
  };

  /**
   * 轻量并发限流器，避免批量直链请求触发风控
   */
  function pLimit(concurrency) {
    let active = 0;
    const queue = [];
    const next = () => {
      if (active >= concurrency || queue.length === 0) return;
      active++;
      const { fn, resolve, reject } = queue.shift();
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          active--;
          next();
        });
    };
    return (fn) => new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
  }

  /**
   * 防御性框架状态探测器：优先从已勾选复选框向上遍历 Fiber / Vue 树，抗前端类名改版
   */
  const FrameworkProbe = {
    getFiber(dom) {
      if (!dom || typeof dom !== 'object') return null;
      const key = Object.keys(dom).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      return key ? dom[key] : null;
    },

    walkFiberUp(dom, predicate, maxDepth = 30) {
      let fiber = this.getFiber(dom);
      let depth = 0;
      while (fiber && depth < maxDepth) {
        const candidates = [
          fiber.memoizedProps,
          fiber.pendingProps,
          fiber.stateNode?.props,
          fiber.stateNode?.state,
        ];
        for (const obj of candidates) {
          if (obj && typeof obj === 'object') {
            const matched = predicate(obj, fiber);
            if (matched) return matched;
          }
        }
        fiber = fiber.return;
        depth++;
      }
      return null;
    },

    findReactState(fallbackSelectors, predicate) {
      const checkedNodes = document.querySelectorAll(
        'input[type="checkbox"]:checked, [aria-checked="true"], [class*="selected"], [class*="checked"]'
      );
      for (const node of checkedNodes) {
        const hit = this.walkFiberUp(node, predicate, 32);
        if (hit) return hit;
      }
      for (const sel of fallbackSelectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const hit = this.walkFiberUp(el, predicate, 20);
        if (hit) return hit;
      }
      return null;
    },

    findVueState(fallbackSelectors, predicate) {
      const inspectNode = (el) => {
        if (!el) return null;
        if (el.__vue__) {
          let vm = el.__vue__;
          for (let i = 0; i < 20 && vm; i++) {
            const hit = predicate(vm);
            if (hit) return hit;
            vm = vm.$parent;
          }
        }
        if (el.__vueParentComponent) {
          let comp = el.__vueParentComponent;
          for (let i = 0; i < 20 && comp; i++) {
            const hit = predicate(comp.proxy || comp.setupState || comp.ctx);
            if (hit) return hit;
            comp = comp.parent;
          }
        }
        return null;
      };

      for (const sel of fallbackSelectors) {
        const el = document.querySelector(sel);
        const hit = inspectNode(el);
        if (hit) return hit;
      }
      const checked = document.querySelectorAll('input[type="checkbox"]:checked, [aria-checked="true"], .is-checked');
      for (const el of checked) {
        let cur = el;
        for (let i = 0; i < 12 && cur; i++) {
          const hit = inspectNode(cur);
          if (hit) return hit;
          cur = cur.parentElement;
        }
      }
      return null;
    },
  };

  /**
   * 统一下载分发器：直链触发 / 安全 Blob 下载 / Aria2 JSON-RPC（带精准排障）/ Aria2 & cURL 命令
   */
  const Downloader = {
    _iframe: null,

    triggerBrowserDownload(url) {
      const safe = Dom.safeHttpUrl(url);
      if (!safe) return false;
      if (!this._iframe || !this._iframe.isConnected) {
        this._iframe = Dom.el('iframe', {
          id: 'pan-directlink-dl-frame',
          style: { display: 'none', width: '0', height: '0', border: '0' },
        });
        document.body.appendChild(this._iframe);
      }
      this._iframe.src = safe;
      return true;
    },

    saveBlob(blob, filename) {
      const objectUrl = URL.createObjectURL(blob);
      const a = Dom.el('a', { href: objectUrl, download: Dom.sanitizeFilename(filename) });
      a.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
    },

    async downloadBlobWithProgress(file, { onProgress, signal }) {
      const maxMB = Math.max(10, Number(Config.get('blobMaxSizeMB')) || 200);
      if (file.size && file.size > maxMB * 1024 * 1024) {
        throw new Error(`文件体积 (${Dom.formatSize(file.size)}) 超过内存安全上限 (${maxMB} MB)，请使用 Aria2 RPC 或复制直链交由外部下载器下载。`);
      }
      const headers = await file.getHeaders();
      const res = await Http.request({
        method: 'GET',
        url: file.url,
        headers,
        responseType: 'blob',
        timeout: 0,
        onProgress,
        signal,
      });
      if (res.status === 204) {
        return { idmCaptured: true };
      }
      if (res.status !== 200 || !(res.response instanceof Blob)) {
        throw new Error(`下载失败 (HTTP ${res.status || '未知'})`);
      }
      this.saveBlob(res.response, file.name);
      return { idmCaptured: false };
    },

    async pushToAria2Rpc(file, signal = null) {
      const rpc = Config.parseRpc();
      if (!Dom.safeHttpUrl(rpc.endpoint)) {
        return { ok: false, message: 'RPC 地址格式无效，请检查 RPC 主机、端口与路径设置' };
      }

      const headersMap = await file.getHeaders();
      const headerList = Object.entries(headersMap)
        .filter(([, v]) => Boolean(v))
        .map(([k, v]) => `${k}: ${v}`);

      const options = { out: Dom.sanitizeFilename(file.name) };
      if (rpc.dir) options.dir = rpc.dir;
      if (headerList.length > 0) options.header = headerList;

      const params = [];
      if (rpc.token) params.push(`token:${rpc.token}`);
      params.push([file.url], options);

      const payload = {
        id: `pdl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        jsonrpc: '2.0',
        method: 'aria2.addUri',
        params,
      };

      try {
        const res = await Http.request({
          method: 'POST',
          url: rpc.endpoint,
          headers: { 'Content-Type': 'application/json' },
          data: payload,
          responseType: 'json',
          timeout: 10000,
          signal,
        });

        if (res.status === 401 || res.status === 403) {
          return { ok: false, message: 'RPC 鉴权失败 (401/403)，请检查 RPC 密钥 (Token)' };
        }
        if (res.status === 404) {
          return { ok: false, message: 'RPC 路径不存在 (404)，请确认末尾是否为 /jsonrpc' };
        }
        const body = res.response || (res.responseText ? JSON.parse(res.responseText) : null);
        if (body?.result) {
          return { ok: true, gid: body.result };
        }
        if (body?.error?.message) {
          const msg = body.error.message.includes('Unauthorized')
            ? 'RPC 密钥错误 (Unauthorized)'
            : `RPC 返回错误：${body.error.message}`;
          return { ok: false, message: msg };
        }
        return { ok: false, message: `RPC 响应异常 (HTTP ${res.status || 0})` };
      } catch (err) {
        if (err?.name === 'AbortError') return { ok: false, message: '已取消推送' };
        return { ok: false, message: '无法连接 RPC 服务，请确认 Motrix / Aria2 已启动且端口配置正确' };
      }
    },

    async buildAria2Cmd(file) {
      const headersMap = await file.getHeaders();
      const parts = [`aria2c "${file.url}"`, `--out "${Dom.sanitizeFilename(file.name)}"`];
      for (const [k, v] of Object.entries(headersMap)) {
        if (v) parts.push(`--header "${k}: ${v}"`);
      }
      return parts.join(' ');
    },

    async buildCurlCmd(file) {
      const headersMap = await file.getHeaders();
      const parts = [`curl -L -C - "${file.url}"`, `-o "${Dom.sanitizeFilename(file.name)}"`];
      for (const [k, v] of Object.entries(headersMap)) {
        if (v) parts.push(`-H "${k}: ${v}"`);
      }
      return parts.join(' ');
    },
  };

  // ============================================================================
  // [SECTION 3: SITE ADAPTERS]
  // ============================================================================

  // ----------------------------------------------------------------------------
  // 3.1 Adapter_Baidu (百度网盘)
  // ----------------------------------------------------------------------------
  const Adapter_Baidu = {
    id: 'baidu',
    name: '百度网盘',
    match: (host) => /^(pan|yun)\.baidu\.com$/.test(host),

    detectPage(pathname) {
      if (/^\/disk\/main/.test(pathname)) return 'main';
      if (/^\/disk\/home/.test(pathname)) return 'home';
      if (/^\/(s|share)\//.test(pathname)) return 'share';
      return '';
    },

    getSelectedFiles() {
      const vueSelected = FrameworkProbe.findVueState(['.wp-s-core-pan', '.nd-main-list'], (vm) => {
        if (Array.isArray(vm?.selectedList) && vm.selectedList.length > 0) return vm.selectedList;
        return null;
      });
      if (vueSelected) {
        return vueSelected.map((v) => ({
          id: String(v.fs_id),
          name: v.server_filename || v.filename || 'unknown',
          size: Number(v.size || 0),
          isDir: Number(v.isdir) === 1,
          raw: v,
        }));
      }

      try {
        const list = pageWin.require?.('system-core:context/context.js')?.instanceForSystem?.list?.getSelected?.();
        if (Array.isArray(list)) {
          return list.map((v) => ({
            id: String(v.fs_id),
            name: v.server_filename || v.filename || 'unknown',
            size: Number(v.size || 0),
            isDir: Number(v.isdir) === 1,
            raw: v,
          }));
        }
      } catch (_) {}

      return [];
    },

    /**
     * 仅在内存中按需读取 BDUSS，绝不写入宿主 localStorage
     */
    readBdussFromCookie() {
      return new Promise((resolve) => {
        if (typeof GM_cookie !== 'function') {
          resolve('');
          return;
        }
        try {
          GM_cookie('list', { name: 'BDUSS' }, (cookies, error) => {
            if (error || !Array.isArray(cookies) || cookies.length === 0) resolve('');
            else resolve(cookies[0]?.value || '');
          });
        } catch (_) {
          resolve('');
        }
      });
    },

    buildAuthUrl() {
      const clientId = String(Config.get('baiduClientId') || 'NqOMXF6XGhGRIGemsQ9nG0Na').trim();
      const u = new URL(`https://${SITE_SPECS.baidu.oauthHost}${SITE_SPECS.baidu.oauthPath}`);
      u.searchParams.set('response_type', 'token');
      u.searchParams.set('client_id', clientId);
      u.searchParams.set('redirect_uri', 'oob');
      u.searchParams.set('scope', 'basic,netdisk');
      return u.toString();
    },

    async resolveLinks(files, pageType, { signal }) {
      if (pageType === 'share') {
        return {
          actionHint: '百度分享页需先「保存到网盘」，再前往「我的网盘」获取直链。',
        };
      }

      const token = GM_getValue('baidu_access_token', '');
      if (!token) {
        return {
          needAuth: true,
          authUrl: this.buildAuthUrl(),
          authMessage: '首次获取百度直链需完成一次官方 OAuth 授权（本脚本不自动静默点击，请在新标签页手动点击授权后返回重试）。',
        };
      }

      const fids = files.map((f) => Number(f.id)).filter((n) => Number.isFinite(n));
      const reqUrl = new URL(SITE_SPECS.baidu.filemetasApi);
      reqUrl.searchParams.set('method', 'filemetas');
      reqUrl.searchParams.set('dlink', '1');
      reqUrl.searchParams.set('fsids', JSON.stringify(fids));
      reqUrl.searchParams.set('access_token', token);

      const res = await Http.request({
        method: 'GET',
        url: reqUrl.toString(),
        headers: { 'User-Agent': SITE_SPECS.baidu.ua },
        responseType: 'json',
        timeout: SITE_SPECS.baidu.timeoutMs,
        signal,
      });

      const body = res.response || (res.responseText ? JSON.parse(res.responseText) : {});
      if (body.errno === 111 || body.errno === 9019 || body.errno === -6) {
        GM_deleteValue('baidu_access_token');
        return {
          needAuth: true,
          authUrl: this.buildAuthUrl(),
          authMessage: `百度授权已失效 (errno: ${body.errno})，请点击下方按钮重新手动授权。`,
        };
      }
      if (body.errno !== 0 || !Array.isArray(body.list)) {
        throw new Error(`百度接口返回异常 (errno: ${body.errno ?? '未知'})，请刷新页面后重试`);
      }

      const resolved = body.list
        .filter((item) => Number(item.isdir) !== 1 && item.dlink)
        .map((item) => {
          const dlink = `${item.dlink}&access_token=${encodeURIComponent(token)}`;
          return {
            id: String(item.fs_id),
            name: item.server_filename || item.filename || 'unknown',
            size: Number(item.size || 0),
            url: dlink,
            preferBlobDownload: true,
            containsCredential: true,
            async getHeaders() {
              const bduss = await Adapter_Baidu.readBdussFromCookie();
              const headers = { 'User-Agent': SITE_SPECS.baidu.ua };
              if (bduss) headers.Cookie = `BDUSS=${bduss}`;
              return headers;
            },
          };
        });

      return { items: resolved };
    },
  };

  // ----------------------------------------------------------------------------
  // 3.2 Adapter_Quark (夸克网盘)
  // ----------------------------------------------------------------------------
  const Adapter_Quark = {
    id: 'quark',
    name: '夸克网盘',
    match: (host) => host === 'pan.quark.cn',

    detectPage(pathname) {
      if (/^\/list/.test(pathname)) return 'home';
      if (/^\/(s|share)\//.test(pathname)) return 'share';
      return '';
    },

    getSelectedFiles() {
      const hit = FrameworkProbe.findReactState(['.file-list', '[class*="file-list"]', '.ant-table-wrapper'], (props) => {
        if (Array.isArray(props.list) && Array.isArray(props.selectedRowKeys)) {
          return { list: props.list, keys: props.selectedRowKeys };
        }
        if (Array.isArray(props.dataSource) && Array.isArray(props.selectedRowKeys)) {
          return { list: props.dataSource, keys: props.selectedRowKeys };
        }
        return null;
      });

      if (!hit || hit.keys.length === 0) return [];
      const keySet = new Set(hit.keys);
      return hit.list
        .filter((item) => keySet.has(item.fid))
        .map((item) => ({
          id: String(item.fid),
          name: item.file_name || item.name || 'unknown',
          size: Number(item.size || 0),
          isDir: item.dir === true || item.file === false,
          raw: item,
        }));
    },

    async resolveLinks(files, pageType, { signal }) {
      if (pageType === 'share') {
        return {
          actionHint: '夸克分享页需先「保存到网盘」，再前往「我的网盘」获取直链。',
        };
      }

      const fids = files.map((f) => f.id);
      const qs = new URLSearchParams(SITE_SPECS.quark.downloadParams).toString();
      const referer = `${location.origin}/`;
      const res = await Http.request({
        method: 'POST',
        url: `${SITE_SPECS.quark.downloadApi}?${qs}`,
        headers: {
          'Content-Type': 'application/json;charset=utf-8',
          'User-Agent': SITE_SPECS.quark.ua,
          Referer: referer,
        },
        data: { fids },
        responseType: 'json',
        timeout: SITE_SPECS.quark.timeoutMs,
        signal,
      });

      const body = res.response || (res.responseText ? JSON.parse(res.responseText) : {});
      if (body.code === 31001) {
        throw new Error('夸克登录态已失效，请先登录或刷新页面');
      }
      if (body.code !== 0 || !Array.isArray(body.data)) {
        throw new Error(`夸克接口返回异常 (code: ${body.code ?? '未知'})`);
      }

      const resolved = body.data
        .filter((item) => item.file !== false && item.download_url)
        .map((item) => ({
          id: String(item.fid),
          name: item.file_name || 'unknown',
          size: Number(item.size || 0),
          url: item.download_url,
          preferBlobDownload: false,
          containsCredential: true,
          async getHeaders() {
            return {
              'User-Agent': SITE_SPECS.quark.ua,
              Referer: referer,
              Cookie: document.cookie || '',
            };
          },
        }));

      return { items: resolved };
    },
  };

  // ----------------------------------------------------------------------------
  // 3.3 Adapter_Alipan (阿里云盘)
  // ----------------------------------------------------------------------------
  const Adapter_Alipan = {
    id: 'alipan',
    name: '阿里云盘',
    match: (host) => /^www\.(alipan|aliyundrive)\.com$/.test(host),

    detectPage(pathname) {
      if (/^\/drive/.test(pathname)) return 'home';
      if (/^\/(s|share)\//.test(pathname)) return 'share';
      return '';
    },

    getSelectedFiles() {
      const hit = FrameworkProbe.findReactState(
        ['[class*="tbody"]', '[class*="node-list"]', '[class*="grid-card"]', '.ant-table-body'],
        (props) => {
          const list = Array.isArray(props.dataSource) ? props.dataSource : (Array.isArray(props.list) ? props.list : null);
          const rawKeys = props.selectedKeys ?? props.selectedRowKeys;
          if (!list || rawKeys === undefined || rawKeys === null) return null;
          const keys = Array.isArray(rawKeys)
            ? rawKeys
            : String(rawKeys).split(',').map((s) => s.trim()).filter(Boolean);
          if (keys.length === 0) return null;
          return { list, keys };
        }
      );

      if (!hit) return [];
      const keySet = new Set(hit.keys);
      return hit.list
        .filter((item) => keySet.has(item.fileId || item.file_id))
        .map((item) => ({
          id: String(item.fileId || item.file_id),
          name: item.name || 'unknown',
          size: Number(item.size || 0),
          isDir: item.type === 'folder',
          raw: item,
        }));
    },

    async resolveLinks(files, pageType, { signal }) {
      if (files.length > SITE_SPECS.alipan.maxBatch) {
        throw new Error(`阿里云盘单次最多勾选 ${SITE_SPECS.alipan.maxBatch} 个文件，请分批获取`);
      }

      const tokenObj = Dom.readLocalJson('token');
      if (!tokenObj?.access_token) {
        throw new Error('未检测到阿里云盘登录凭据，请先登录网盘');
      }
      const authorization = `${tokenObj.token_type || 'Bearer'} ${tokenObj.access_token}`;
      const referer = SITE_SPECS.alipan.referer;
      const limit = pLimit(SITE_SPECS.alipan.concurrency);

      if (pageType === 'share') {
        const shareTokenObj = Dom.readLocalJson('shareToken');
        if (!shareTokenObj?.share_token) {
          throw new Error('未检测到分享页凭据 (shareToken)，请刷新页面后重试');
        }
        const results = await Promise.all(
          files.map((file) => limit(async () => {
            const res = await Http.request({
              method: 'POST',
              url: SITE_SPECS.alipan.shareDownloadApi,
              headers: {
                Authorization: authorization,
                'Content-Type': 'application/json;charset=utf-8',
                'x-share-token': shareTokenObj.share_token,
                Referer: referer,
              },
              data: {
                expire_sec: 600,
                file_id: file.id,
                share_id: file.raw.shareId || file.raw.share_id,
              },
              responseType: 'json',
              timeout: SITE_SPECS.alipan.timeoutMs,
              signal,
            });
            const body = res.response || (res.responseText ? JSON.parse(res.responseText) : {});
            if (body.code === 'AccessTokenInvalid') throw new Error('阿里云盘 Token 已过期，请刷新页面重试');
            return {
              id: file.id,
              name: file.name,
              size: file.size,
              url: body.download_url || '',
              error: body.download_url ? '' : (body.message || '获取直链失败'),
              preferBlobDownload: false,
              containsCredential: false,
              async getHeaders() {
                return { Referer: referer };
              },
            };
          }))
        );
        return { items: results };
      }

      const results = await Promise.all(
        files.map((file) => limit(async () => {
          if (file.raw.url) {
            return {
              id: file.id,
              name: file.name,
              size: file.size,
              url: file.raw.url,
              preferBlobDownload: false,
              containsCredential: false,
              async getHeaders() {
                return { Referer: referer };
              },
            };
          }
          const res = await Http.request({
            method: 'POST',
            url: SITE_SPECS.alipan.homeDownloadApi,
            headers: {
              Authorization: authorization,
              'Content-Type': 'application/json;charset=utf-8',
              Referer: referer,
              'x-canary': SITE_SPECS.alipan.canaryHeader,
            },
            data: {
              drive_id: file.raw.driveId || file.raw.drive_id,
              file_id: file.id,
            },
            responseType: 'json',
            timeout: SITE_SPECS.alipan.timeoutMs,
            signal,
          });
          const body = res.response || (res.responseText ? JSON.parse(res.responseText) : {});
          if (body.code === 'AccessTokenInvalid') throw new Error('阿里云盘 Token 已过期，请刷新页面重试');
          return {
            id: file.id,
            name: file.name,
            size: file.size,
            url: body.url || '',
            error: body.url ? '' : (body.message || '获取直链失败'),
            preferBlobDownload: false,
            containsCredential: false,
            async getHeaders() {
              return { Referer: referer };
            },
          };
        }))
      );

      return { items: results };
    },
  };

  // ============================================================================
  // [SECTION 4: UNIFIED SHADOW DOM UI]
  // ============================================================================
  const UI = (() => {
    let host = null;
    let shadow = null;
    let toastWrap = null;
    let fabEl = null;
    let modalBackdrop = null;
    let settingsBackdrop = null;
    let activeAbortCtrl = null;
    let currentAdapter = null;
    let onTriggerResolve = null;

    const SHADOW_CSS = `
      :host {
        --accent: #2563eb;
        --bg: #ffffff;
        --bg-sub: #f6f7f9;
        --bg-hover: #eef0f4;
        --text: #18191c;
        --text-sub: #61666d;
        --border: #e5e7eb;
        --danger: #dc2626;
        --success: #16a34a;
        --warn: #d97706;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif;
      }
      @media (prefers-color-scheme: dark) {
        :host {
          --bg: #1e1f23;
          --bg-sub: #272930;
          --bg-hover: #32353e;
          --text: #f3f4f6;
          --text-sub: #9ca3af;
          --border: #374151;
        }
      }
      * { box-sizing: border-box; }
      .fab {
        position: fixed; right: 20px; bottom: 24px; z-index: 2147483640;
        display: inline-flex; align-items: center; gap: 6px;
        background: var(--accent); color: #fff; border: none; border-radius: 999px;
        padding: 9px 14px; font-size: 13px; font-weight: 500; cursor: pointer;
        box-shadow: 0 6px 20px rgba(0,0,0,0.22); opacity: 0.88;
        transition: transform 0.15s ease, opacity 0.15s ease; user-select: none;
      }
      .fab:hover { opacity: 1; transform: translateY(-2px); }
      .fab.hidden { display: none; }
      .fab-gear {
        display: inline-flex; align-items: center; justify-content: center;
        width: 20px; height: 20px; border-radius: 50%; background: rgba(255,255,255,0.2);
        font-size: 12px; margin-left: 2px;
      }
      .fab-gear:hover { background: rgba(255,255,255,0.35); }
      .toast-wrap {
        position: fixed; top: 18px; left: 50%; transform: translateX(-50%);
        z-index: 2147483647; display: flex; flex-direction: column; gap: 8px;
        pointer-events: none; align-items: center;
      }
      .toast {
        background: var(--bg); color: var(--text); border: 1px solid var(--border);
        border-left: 4px solid var(--accent); border-radius: 8px; padding: 9px 14px;
        font-size: 13px; box-shadow: 0 8px 24px rgba(0,0,0,0.18); max-width: 460px;
        word-break: break-word; pointer-events: auto;
      }
      .toast.error { border-left-color: var(--danger); }
      .toast.success { border-left-color: var(--success); }
      .toast.warn { border-left-color: var(--warn); }
      .backdrop {
        position: fixed; inset: 0; z-index: 2147483645; display: none;
        justify-content: center; align-items: center; background: rgba(0,0,0,0.52);
        padding: 16px;
      }
      .backdrop.open { display: flex; }
      .card {
        width: 780px; max-width: 96vw; max-height: 84vh; display: flex; flex-direction: column;
        background: var(--bg); color: var(--text); border: 1px solid var(--border);
        border-radius: 12px; box-shadow: 0 16px 40px rgba(0,0,0,0.28); overflow: hidden;
      }
      .card-sm { width: 580px; }
      .header {
        display: flex; align-items: center; justify-content: space-between; gap: 12px;
        padding: 14px 18px; border-bottom: 1px solid var(--border);
      }
      .title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .title { font-size: 15px; font-weight: 600; margin: 0; }
      .badge {
        font-size: 11px; padding: 2px 7px; border-radius: 999px;
        background: var(--bg-sub); color: var(--text-sub); border: 1px solid var(--border);
      }
      .header-actions { display: flex; align-items: center; gap: 6px; }
      .btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 4px;
        background: var(--accent); color: #fff; border: none; border-radius: 6px;
        padding: 6px 11px; font-size: 12px; font-weight: 500; cursor: pointer;
        white-space: nowrap; transition: opacity 0.15s;
      }
      .btn:hover { opacity: 0.9; }
      .btn:disabled { opacity: 0.5; cursor: not-allowed; }
      .btn-ghost { background: var(--bg-sub); color: var(--text); border: 1px solid var(--border); }
      .btn-ghost:hover { background: var(--bg-hover); }
      .btn-danger { background: var(--danger); color: #fff; }
      .btn-success { background: var(--success); color: #fff; }
      .close-btn {
        width: 28px; height: 28px; border: none; background: transparent; color: var(--text-sub);
        font-size: 20px; border-radius: 6px; cursor: pointer; line-height: 1;
      }
      .close-btn:hover { background: var(--bg-hover); color: var(--text); }
      .subbar {
        display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
        padding: 10px 18px; background: var(--bg-sub); border-bottom: 1px solid var(--border);
        font-size: 12px; color: var(--text-sub);
      }
      .tabs { display: flex; gap: 6px; }
      .tab {
        padding: 5px 11px; border-radius: 6px; font-size: 12px; cursor: pointer;
        border: 1px solid transparent; background: transparent; color: var(--text-sub);
      }
      .tab.active { background: var(--accent); color: #fff; font-weight: 500; }
      .body { padding: 10px 18px; overflow-y: auto; flex: 1; }
      .notice {
        padding: 10px 12px; border-radius: 8px; background: var(--bg-sub);
        border: 1px solid var(--border); font-size: 12px; color: var(--text-sub);
        margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between; gap: 10px;
      }
      .item {
        display: flex; flex-direction: column; gap: 6px; padding: 10px 0;
        border-bottom: 1px solid var(--border);
      }
      .item:last-child { border-bottom: none; }
      .item-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .item-name {
        font-size: 13px; font-weight: 500; color: var(--text);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0;
      }
      .item-size { font-size: 12px; color: var(--text-sub); flex-shrink: 0; }
      .item-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .item-link {
        font-size: 12px; color: var(--accent); text-decoration: none;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block;
      }
      .item-link:hover { text-decoration: underline; }
      .item-err { font-size: 12px; color: var(--danger); }
      .prog-wrap { display: flex; align-items: center; gap: 8px; margin-top: 2px; }
      .prog-track { flex: 1; height: 8px; border-radius: 99px; background: var(--bg-sub); overflow: hidden; }
      .prog-bar { height: 100%; width: 0%; background: var(--accent); transition: width 0.1s linear; }
      .prog-text { font-size: 11px; color: var(--text-sub); min-width: 44px; text-align: right; }
      .footer {
        display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
        padding: 10px 18px; background: var(--bg-sub); border-top: 1px solid var(--border);
        font-size: 12px; color: var(--text-sub);
      }
      .row {
        display: flex; justify-content: space-between; align-items: center; gap: 14px;
        padding: 10px 2px; border-bottom: 1px solid var(--border);
      }
      .row:last-child { border-bottom: none; }
      .row-label { font-size: 13px; font-weight: 500; }
      .row-desc { font-size: 11px; color: var(--text-sub); margin-top: 2px; }
      .input, .select {
        padding: 5px 9px; border: 1px solid var(--border); border-radius: 6px;
        font-size: 12px; color: var(--text); background: var(--bg); width: 220px;
      }
      .switch {
        flex-shrink: 0; width: 40px; height: 22px; padding: 2px; border-radius: 11px;
        display: flex; align-items: center; cursor: pointer; border: none; transition: background 0.2s;
      }
      .switch[data-on="false"] { justify-content: flex-start; background: #9ca3af; }
      .switch[data-on="true"] { justify-content: flex-end; background: var(--accent); }
      .switch::after { content: ''; width: 18px; height: 18px; border-radius: 50%; background: #fff; }
      .center-box { text-align: center; padding: 28px 16px; color: var(--text-sub); font-size: 13px; }
    `;

    function applyTheme() {
      if (host) host.style.setProperty('--accent', String(Config.get('themeColor') || '#2563eb'));
    }

    function ensureMounted() {
      if (host && host.isConnected) return;
      host = Dom.el('div', { id: 'pan-directlink-host' });
      shadow = host.attachShadow({ mode: 'open' });
      shadow.appendChild(Dom.el('style', { text: SHADOW_CSS }));
      applyTheme();

      toastWrap = Dom.el('div', { className: 'toast-wrap' });
      shadow.appendChild(toastWrap);

      const gearBtn = Dom.el('span', {
        className: 'fab-gear',
        title: '打开设置',
        text: '⚙',
        onClick(e) {
          e.stopPropagation();
          openSettings();
        },
      });
      fabEl = Dom.el('button', {
        className: `fab ${Config.get('showFloatingBtn') ? '' : 'hidden'}`,
        type: 'button',
        title: `获取选中文件直链 (${Config.get('shortcutKey') || '油猴菜单'})`,
        onClick: () => onTriggerResolve?.(false),
      }, ['⬇ 直链助手', gearBtn]);
      shadow.appendChild(fabEl);

      modalBackdrop = Dom.el('div', {
        className: 'backdrop',
        onClick(e) { if (e.target === modalBackdrop) closeResultModal(); },
      });
      shadow.appendChild(modalBackdrop);

      settingsBackdrop = Dom.el('div', {
        className: 'backdrop',
        onClick(e) { if (e.target === settingsBackdrop) settingsBackdrop.classList.remove('open'); },
      });
      shadow.appendChild(settingsBackdrop);

      document.body.appendChild(host);
    }

    function toast(text, type = 'info', duration = 3200) {
      ensureMounted();
      const item = Dom.el('div', { className: `toast ${type}`, text });
      toastWrap.appendChild(item);
      setTimeout(() => item.remove(), duration);
    }

    function closeResultModal() {
      if (activeAbortCtrl) {
        activeAbortCtrl.abort();
        activeAbortCtrl = null;
      }
      modalBackdrop?.classList.remove('open');
    }

    function showLoading(title) {
      ensureMounted();
      closeResultModal();
      activeAbortCtrl = new AbortController();

      const card = Dom.el('div', { className: 'card card-sm' }, [
        Dom.el('div', { className: 'header' }, [
          Dom.el('div', { className: 'title-wrap' }, [
            Dom.el('h3', { className: 'title', text: title }),
            Dom.el('span', { className: 'badge', text: currentAdapter?.name || '' }),
          ]),
          Dom.el('button', { className: 'close-btn', type: 'button', text: '×', onClick: closeResultModal }),
        ]),
        Dom.el('div', { className: 'center-box' }, [
          Dom.el('div', { text: '正在解析选中文件的直链，请稍候...' }),
          Dom.el('button', {
            className: 'btn btn-ghost',
            type: 'button',
            text: '取消',
            style: { marginTop: '14px' },
            onClick: closeResultModal,
          }),
        ]),
      ]);
      modalBackdrop.replaceChildren(card);
      modalBackdrop.classList.add('open');
      return activeAbortCtrl.signal;
    }

    function showAuthPrompt({ authUrl, authMessage }) {
      ensureMounted();
      const card = Dom.el('div', { className: 'card card-sm' }, [
        Dom.el('div', { className: 'header' }, [
          Dom.el('div', { className: 'title-wrap' }, [
            Dom.el('h3', { className: 'title', text: '需要手动完成百度官方授权' }),
            Dom.el('span', { className: 'badge', text: '安全模式' }),
          ]),
          Dom.el('button', { className: 'close-btn', type: 'button', text: '×', onClick: closeResultModal }),
        ]),
        Dom.el('div', { className: 'body' }, [
          Dom.el('div', { className: 'notice', text: authMessage }),
          Dom.el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', paddingBottom: '6px' } }, [
            Dom.el('button', { className: 'btn btn-ghost', type: 'button', text: '配置 AppKey', onClick: () => openSettings('baidu') }),
            Dom.el('button', {
              className: 'btn',
              type: 'button',
              text: '前往百度授权页面 ↗',
              onClick() {
                GM_openInTab(authUrl, { active: true, insert: true });
                toast('已打开授权页，点击允许后即可返回本页重新获取', 'info', 4500);
              },
            }),
          ]),
        ]),
      ]);
      modalBackdrop.replaceChildren(card);
      modalBackdrop.classList.add('open');
    }

    function showResults({ items, skippedDirs = 0, cachedAt = null }) {
      ensureMounted();
      if (!activeAbortCtrl || activeAbortCtrl.signal.aborted) {
        activeAbortCtrl = new AbortController();
      }
      const signal = activeAbortCtrl.signal;
      let activeTab = 'direct';
      const validItems = items.filter((i) => Boolean(i.url));
      const hasCredential = validItems.some((i) => i.containsCredential);

      const listEl = Dom.el('div', { className: 'body' });
      const rpcBtnRefs = [];

      const tabDirect = Dom.el('button', { className: 'tab active', type: 'button', text: '直链 / RPC 推送' });
      const tabAria2 = Dom.el('button', { className: 'tab', type: 'button', text: 'Aria2 命令' });
      const tabCurl = Dom.el('button', { className: 'tab', type: 'button', text: 'cURL 命令' });

      const setTab = (next) => {
        activeTab = next;
        tabDirect.classList.toggle('active', next === 'direct');
        tabAria2.classList.toggle('active', next === 'aria2');
        tabCurl.classList.toggle('active', next === 'curl');
        renderList();
      };
      tabDirect.onclick = () => setTab('direct');
      tabAria2.onclick = () => setTab('aria2');
      tabCurl.onclick = () => setTab('curl');

      function renderList() {
        listEl.replaceChildren();
        rpcBtnRefs.length = 0;

        if (skippedDirs > 0) {
          listEl.appendChild(Dom.el('div', {
            className: 'notice',
            text: `已自动跳过 ${skippedDirs} 个文件夹（仅支持直接勾选文件）`,
          }));
        }

        if (hasCredential && activeTab !== 'direct') {
          listEl.appendChild(Dom.el('div', {
            className: 'notice',
            text: '注意：当前站点命令包含登录凭据（Cookie / BDUSS），请仅在本地使用，切勿外泄。',
          }));
        }

        for (const item of items) {
          const row = Dom.el('div', { className: 'item' });
          const actions = Dom.el('div', { className: 'item-actions' });
          const top = Dom.el('div', { className: 'item-top' }, [
            Dom.el('div', { className: 'item-name', title: item.name, text: item.name }),
            Dom.el('span', { className: 'item-size', text: Dom.formatSize(item.size) }),
            actions,
          ]);
          row.appendChild(top);

          if (!item.url) {
            row.appendChild(Dom.el('div', { className: 'item-err', text: item.error || '未能获取直链' }));
            listEl.appendChild(row);
            continue;
          }

          if (activeTab === 'direct') {
            const safeUrl = Dom.safeHttpUrl(item.url);
            const progWrap = Dom.el('div', { className: 'prog-wrap', style: { display: 'none' } });
            const progBar = Dom.el('div', { className: 'prog-bar' });
            const progText = Dom.el('span', { className: 'prog-text', text: '0%' });
            let itemAbort = null;
            const cancelBtn = Dom.el('button', {
              className: 'btn btn-danger',
              type: 'button',
              text: '取消',
              onClick() {
                itemAbort?.abort();
                progWrap.style.display = 'none';
              },
            });
            progWrap.append(Dom.el('div', { className: 'prog-track' }, [progBar]), progText, cancelBtn);

            const triggerDirect = async (e) => {
              e.preventDefault();
              if (!item.preferBlobDownload) {
                Downloader.triggerBrowserDownload(safeUrl);
                toast(`已触发下载：${item.name}`, 'success');
                return;
              }
              itemAbort?.abort();
              itemAbort = new AbortController();
              const onParentAbort = () => itemAbort.abort();
              signal.addEventListener('abort', onParentAbort, { once: true });

              progBar.style.width = '0%';
              progText.textContent = '0%';
              progWrap.style.display = 'flex';
              try {
                const res = await Downloader.downloadBlobWithProgress(item, {
                  signal: itemAbort.signal,
                  onProgress(ev) {
                    if (ev.total > 0) {
                      const pct = Math.min(100, (ev.loaded * 100) / ev.total);
                      progBar.style.width = `${pct.toFixed(1)}%`;
                      progText.textContent = `${pct.toFixed(0)}%`;
                    }
                  },
                });
                progWrap.style.display = 'none';
                if (res.idmCaptured) toast('已成功唤起 IDM 接管下载', 'success');
                else toast(`下载完成：${item.name}`, 'success');
              } catch (err) {
                progWrap.style.display = 'none';
                if (err?.name !== 'AbortError') toast(err?.message || '下载失败', 'error', 5000);
              } finally {
                signal.removeEventListener('abort', onParentAbort);
              }
            };

            const copyBtn = Dom.el('button', {
              className: 'btn btn-ghost',
              type: 'button',
              text: '复制直链',
              onClick() {
                GM_setClipboard(safeUrl, 'text');
                copyBtn.textContent = '已复制';
                setTimeout(() => { copyBtn.textContent = '复制直链'; }, 1500);
              },
            });

            const rpcBtn = Dom.el('button', {
              className: 'btn',
              type: 'button',
              text: '推送 RPC',
              async onClick() {
                rpcBtn.disabled = true;
                rpcBtn.textContent = '推送中...';
                const res = await Downloader.pushToAria2Rpc(item, signal);
                if (res.ok) {
                  rpcBtn.className = 'btn btn-success';
                  rpcBtn.textContent = '已推送 ✓';
                } else {
                  rpcBtn.disabled = false;
                  rpcBtn.className = 'btn btn-danger';
                  rpcBtn.textContent = '重试 RPC';
                  toast(res.message, 'error', 4500);
                }
              },
            });
            rpcBtnRefs.push(rpcBtn);

            actions.append(
              Dom.el('button', { className: 'btn btn-ghost', type: 'button', text: '直接下载', onClick: triggerDirect }),
              copyBtn,
              rpcBtn
            );

            row.appendChild(Dom.el('a', {
              className: 'item-link',
              href: safeUrl,
              title: '点击直接下载',
              text: safeUrl,
              onClick: triggerDirect,
            }));
            row.appendChild(progWrap);
          } else {
            const copyCmdBtn = Dom.el('button', {
              className: 'btn',
              type: 'button',
              text: activeTab === 'aria2' ? '复制 Aria2' : '复制 cURL',
              async onClick() {
                const cmd = activeTab === 'aria2'
                  ? await Downloader.buildAria2Cmd(item)
                  : await Downloader.buildCurlCmd(item);
                GM_setClipboard(cmd, 'text');
                copyCmdBtn.textContent = '已复制 ✓';
                setTimeout(() => { copyCmdBtn.textContent = activeTab === 'aria2' ? '复制 Aria2' : '复制 cURL'; }, 1500);
              },
            });
            actions.appendChild(copyCmdBtn);
          }

          listEl.appendChild(row);
        }
      }

      renderList();

      const rpcInfo = Config.parseRpc();
      const pushAllBtn = Dom.el('button', {
        className: 'btn',
        type: 'button',
        text: `一键推送全部 (${validItems.length})`,
        disabled: validItems.length === 0,
        async onClick() {
          if (activeTab !== 'direct') setTab('direct');
          pushAllBtn.disabled = true;
          let okCount = 0;
          for (const btn of rpcBtnRefs) {
            if (!btn.disabled) {
              btn.click();
              okCount++;
            }
          }
          if (okCount > 0) toast(`已触发 ${okCount} 个文件的 RPC 推送`, 'info');
          setTimeout(() => { pushAllBtn.disabled = false; }, 1200);
        },
      });

      const copyAllLinksBtn = Dom.el('button', {
        className: 'btn btn-ghost',
        type: 'button',
        text: '复制全部',
        disabled: validItems.length === 0,
        async onClick() {
          if (activeTab === 'direct') {
            GM_setClipboard(validItems.map((i) => i.url).join('\n'), 'text');
            toast(`已复制 ${validItems.length} 条直链`, 'success');
            return;
          }
          const cmds = await Promise.all(
            validItems.map((i) => (activeTab === 'aria2' ? Downloader.buildAria2Cmd(i) : Downloader.buildCurlCmd(i)))
          );
          GM_setClipboard(cmds.join('\n'), 'text');
          toast(`已复制 ${cmds.length} 条 ${activeTab === 'aria2' ? 'Aria2' : 'cURL'} 命令`, 'success');
        },
      });

      const cacheText = cachedAt ? `缓存于 ${new Date(cachedAt).toLocaleTimeString()}` : '实时解析';
      const card = Dom.el('div', { className: 'card' }, [
        Dom.el('div', { className: 'header' }, [
          Dom.el('div', { className: 'title-wrap' }, [
            Dom.el('h3', { className: 'title', text: `直链解析结果 (${validItems.length}/${items.length})` }),
            Dom.el('span', { className: 'badge', text: currentAdapter?.name || '' }),
            Dom.el('span', { className: 'badge', text: cacheText }),
          ]),
          Dom.el('div', { className: 'header-actions' }, [
            Dom.el('button', { className: 'btn btn-ghost', type: 'button', text: '↻ 重新获取', onClick: () => onTriggerResolve?.(true) }),
            Dom.el('button', { className: 'btn btn-ghost', type: 'button', text: '⚙ 设置', onClick: () => openSettings('rpc') }),
            Dom.el('button', { className: 'close-btn', type: 'button', text: '×', onClick: closeResultModal }),
          ]),
        ]),
        Dom.el('div', { className: 'subbar' }, [
          Dom.el('div', { className: 'tabs' }, [tabDirect, tabAria2, tabCurl]),
          Dom.el('span', { text: `当前 RPC：${rpcInfo.endpoint}` }),
        ]),
        listEl,
        Dom.el('div', { className: 'footer' }, [
          Dom.el('span', { text: hasCredential ? '🔒 凭据仅在本地内存按需读取，不上传任何第三方' : '✓ 零外部依赖 · 本地直连解析' }),
          Dom.el('div', { style: { display: 'flex', gap: '8px' } }, [copyAllLinksBtn, pushAllBtn]),
        ]),
      ]);

      modalBackdrop.replaceChildren(card);
      modalBackdrop.classList.add('open');
    }

    function openSettings(defaultGroup = 'general') {
      ensureMounted();
      let activeGroup = defaultGroup;
      const GROUPS = [
        { id: 'general', title: '常规' },
        { id: 'rpc', title: 'Aria2 / Motrix RPC' },
        { id: 'baidu', title: '百度专属' },
      ];

      const tabsEl = Dom.el('div', { className: 'tabs' });
      const bodyEl = Dom.el('div', { className: 'body' });

      function renderGroup() {
        tabsEl.querySelectorAll('.tab').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.group === activeGroup);
        });
        bodyEl.replaceChildren();
        const items = CONFIG_SCHEMA.filter((i) => i.group === activeGroup);

        for (const item of items) {
          const val = Config.get(item.key);
          let control = null;

          if (item.type === 'boolean') {
            control = Dom.el('button', {
              className: 'switch',
              type: 'button',
              dataset: { on: String(Boolean(val)) },
              onClick() {
                const next = this.dataset.on !== 'true';
                this.dataset.on = String(next);
                Config.set(item.key, next);
              },
            });
          } else if (item.type === 'select') {
            control = Dom.el('select', {
              className: 'select',
              onChange(e) { Config.set(item.key, e.target.value); },
            }, item.options.map((o) => Dom.el('option', {
              value: o.value,
              text: o.label,
              selected: String(val) === String(o.value),
            })));
          } else {
            control = Dom.el('input', {
              className: 'input',
              type: item.type === 'number' ? 'number' : 'text',
              value: String(val ?? ''),
              onChange(e) {
                const nextVal = item.type === 'number' ? Number(e.target.value) : e.target.value.trim();
                Config.set(item.key, nextVal);
                toast('设置已保存并立即生效', 'success', 1800);
              },
            });
          }

          bodyEl.appendChild(Dom.el('div', { className: 'row' }, [
            Dom.el('div', null, [
              Dom.el('div', { className: 'row-label', text: item.label }),
              item.desc && Dom.el('div', { className: 'row-desc', text: item.desc }),
            ]),
            control,
          ]));
        }

        if (activeGroup === 'baidu') {
          const hasToken = Boolean(GM_getValue('baidu_access_token', ''));
          bodyEl.appendChild(Dom.el('div', { className: 'row' }, [
            Dom.el('div', null, [
              Dom.el('div', { className: 'row-label', text: '当前 OAuth Token 状态' }),
              Dom.el('div', { className: 'row-desc', text: hasToken ? '已保存有效 Token' : '尚未授权' }),
            ]),
            Dom.el('button', {
              className: 'btn btn-ghost',
              type: 'button',
              text: hasToken ? '清除 Token' : '前往授权 ↗',
              onClick() {
                if (hasToken) {
                  GM_deleteValue('baidu_access_token');
                  toast('已清除百度 OAuth Token', 'info');
                  renderGroup();
                } else {
                  GM_openInTab(Adapter_Baidu.buildAuthUrl(), { active: true, insert: true });
                }
              },
            }),
          ]));
        }
      }

      GROUPS.forEach((g) => {
        tabsEl.appendChild(Dom.el('button', {
          className: `tab ${g.id === activeGroup ? 'active' : ''}`,
          type: 'button',
          dataset: { group: g.id },
          text: g.title,
          onClick() { activeGroup = g.id; renderGroup(); },
        }));
      });
      renderGroup();

      const card = Dom.el('div', { className: 'card card-sm' }, [
        Dom.el('div', { className: 'header' }, [
          Dom.el('h3', { className: 'title', text: `网盘直链助手设置 (v${SCRIPT_VERSION})` }),
          Dom.el('button', { className: 'close-btn', type: 'button', text: '×', onClick: () => settingsBackdrop.classList.remove('open') }),
        ]),
        Dom.el('div', { className: 'subbar' }, [tabsEl]),
        bodyEl,
        Dom.el('div', { className: 'footer' }, [
          Dom.el('span', { text: '所有配置立即生效，三站通用，无需刷新页面' }),
        ]),
      ]);

      settingsBackdrop.replaceChildren(card);
      settingsBackdrop.classList.add('open');
    }

    return {
      init(adapter, triggerFn) {
        currentAdapter = adapter;
        onTriggerResolve = triggerFn;
        ensureMounted();
        Config.onChange((key, value) => {
          if (key === 'themeColor') applyTheme();
          if (key === 'showFloatingBtn' && fabEl) fabEl.classList.toggle('hidden', !value);
          if (key === 'shortcutKey' && fabEl) fabEl.title = `获取选中文件直链 (${value || '油猴菜单'})`;
        });
      },
      toast,
      showLoading,
      showAuthPrompt,
      showResults,
      closeResultModal,
      openSettings,
    };
  })();

  // ============================================================================
  // [SECTION 5: BOOTSTRAP]
  // ============================================================================
  const ADAPTERS = [Adapter_Baidu, Adapter_Quark, Adapter_Alipan];

  // 1. 百度 OAuth 回调页：仅在用户手动完成授权后捕获 hash 中的 access_token
  if (/^openapi\.baidu\.com$/.test(location.host) && /\/oauth\/2\.0\/login_success/.test(location.pathname)) {
    const match = location.hash.match(/access_token=([^&]+)/) || location.href.match(/access_token=([^&]+)/);
    if (match?.[1]) {
      GM_setValue('baidu_access_token', decodeURIComponent(match[1]));
      const banner = Dom.el('div', {
        style: {
          position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)', zIndex: '999999',
          background: '#16a34a', color: '#fff', padding: '12px 20px', borderRadius: '8px',
          fontSize: '14px', boxShadow: '0 8px 24px rgba(0,0,0,0.2)', fontFamily: 'sans-serif',
        },
        text: '✓ 百度网盘授权成功！Token 已安全保存，可关闭此标签页返回网盘获取直链。',
      });
      document.body?.appendChild(banner);
    }
    return;
  }

  // 2. 匹配当前网盘适配器
  const adapter = ADAPTERS.find((a) => a.match(location.host));
  if (!adapter) return;

  // 短期内存缓存（同一批选中文件 3 分钟内免重复请求）
  const resultCache = { key: '', items: null, skippedDirs: 0, at: 0 };

  async function handleResolve(forceRefresh = false) {
    const pageType = adapter.detectPage(location.pathname);
    if (!pageType) {
      UI.toast(`当前页面暂不支持直链解析 (${adapter.name})`, 'warn');
      return;
    }

    const rawSelected = adapter.getSelectedFiles();
    Logger.info(adapter.id, 'Selected raw items:', rawSelected.length);

    if (rawSelected.length === 0) {
      UI.toast('请先勾选要下载的文件！', 'warn');
      return;
    }

    const files = rawSelected.filter((f) => !f.isDir);
    const skippedDirs = rawSelected.length - files.length;
    if (files.length === 0) {
      UI.toast('所选均为文件夹，请进入文件夹后勾选具体文件', 'warn');
      return;
    }

    const cacheKey = `${adapter.id}:${pageType}:${files.map((f) => f.id).sort().join(',')}`;
    if (!forceRefresh && resultCache.key === cacheKey && resultCache.items && Date.now() - resultCache.at < CACHE_TTL_MS) {
      Logger.info(adapter.id, 'Serving cached links');
      UI.showResults({ items: resultCache.items, skippedDirs: resultCache.skippedDirs, cachedAt: resultCache.at });
      return;
    }

    const signal = UI.showLoading('正在获取直链');
    try {
      const outcome = await adapter.resolveLinks(files, pageType, { signal });
      if (signal.aborted) return;

      if (outcome?.actionHint) {
        UI.closeResultModal();
        UI.toast(outcome.actionHint, 'info', 4500);
        return;
      }
      if (outcome?.needAuth) {
        UI.showAuthPrompt(outcome);
        return;
      }

      const items = outcome?.items || [];
      if (items.length === 0) {
        UI.closeResultModal();
        UI.toast('未获取到有效直链，请刷新页面后重试', 'error');
        return;
      }

      resultCache.key = cacheKey;
      resultCache.items = items;
      resultCache.skippedDirs = skippedDirs;
      resultCache.at = Date.now();
      UI.showResults({ items, skippedDirs, cachedAt: null });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      Logger.error(adapter.id, 'resolveLinks failed:', err);
      UI.closeResultModal();
      UI.toast(err?.message || '获取直链失败，请稍后重试', 'error', 5000);
    }
  }

  function matchShortcut(event, shortcutStr) {
    const raw = String(shortcutStr || '').trim();
    if (!raw) return false;
    const parts = raw.split('+').map((p) => p.trim().toLowerCase());
    const mainKey = parts.pop();
    if (!mainKey) return false;
    const needAlt = parts.includes('alt');
    const needCtrl = parts.includes('ctrl') || parts.includes('control');
    const needShift = parts.includes('shift');
    const needMeta = parts.includes('meta') || parts.includes('cmd');
    return (
      event.altKey === needAlt &&
      event.ctrlKey === needCtrl &&
      event.shiftKey === needShift &&
      event.metaKey === needMeta &&
      event.key.toLowerCase() === mainKey
    );
  }

  UI.init(adapter, handleResolve);

  GM_registerMenuCommand(`🚀 获取选中文件直链 (${adapter.name})`, () => handleResolve(false));
  GM_registerMenuCommand('⚙️ 打开网盘直链助手设置', () => UI.openSettings('general'));

  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
    if (matchShortcut(e, Config.get('shortcutKey'))) {
      e.preventDefault();
      handleResolve(false);
    }
  });

  Logger.info('Bootstrap', `Initialized ${adapter.name} adapter (v${SCRIPT_VERSION})`);
})();
