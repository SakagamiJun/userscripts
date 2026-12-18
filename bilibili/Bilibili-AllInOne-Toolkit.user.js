// ==UserScript==
// @name         Bilibili All-in-One Toolkit (零依赖事件驱动版)
// @namespace    https://github.com/SakagamiJun/userscripts
// @version      2.0.5
// @description  零外部依赖、全事件驱动的B站增强套件：首页防登录刷新、防视频自动暂停与弹窗、未登录无限试用最高画质、Shadow DOM 懒加载精简评论区、0-16x自定义倍速与快捷键。专为性能、安全与AI持续维护设计。
// @author       SakagamiJun (based on DD1969 & dzj0821)
// @license      GPL-3.0
// @homepageURL  https://github.com/SakagamiJun/userscripts
// @downloadURL  https://github.com/SakagamiJun/userscripts/raw/refs/heads/main/bilibili/Bilibili-AllInOne-Toolkit.user.js
// @updateURL    https://github.com/SakagamiJun/userscripts/raw/refs/heads/main/bilibili/Bilibili-AllInOne-Toolkit.user.js
// @match        https://www.bilibili.com/*
// @match        https://space.bilibili.com/*
// @match        https://t.bilibili.com/*
// @icon         https://www.bilibili.com/favicon.ico
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @run-at       document-start
// ==/UserScript==

/*
================================================================================
AI MAINTENANCE GUIDE (给后续维护本脚本的 AI 的架构契约)
================================================================================
1. 设计原则 (修改时务必遵守):
   - [安全零依赖] 禁止引入外部 @require / @resource，禁止使用 eval / new Function / GM_xmlhttpRequest。
   - [安全防XSS]  禁止将任何接口返回文本直接拼接进 innerHTML！统一使用 Dom.el() / textContent 构造 DOM。
   - [性能零轮询] 禁止新增常驻 setInterval！DOM 等待用 Dom.waitForElement (MutationObserver)，
                  路由切集用 ctx.routeBus.onChange，播放器监听用原生事件或局部 MutationObserver。
   - [防冲突规范] 统一 @run-at document-start；劫持全局对象放 onEarlyInit(ctx)，DOM 操作放 onDomReady(ctx)；
                  禁止直接覆写 pageWin.fetch，统一通过 ctx.fetchBus.register()；
                  内部 API 请求统一使用 ctx.fetchBus.originFetch。

2. 文件分区索引 (按 SECTION 关键字快速定位):
   - [SECTION 1: CONFIG SCHEMA]       所有开关与参数集中声明，设置面板据此自动生成
   - [SECTION 2: CORE INFRASTRUCTURE] Env, Route, RouteBus, Config, Logger, FetchBus, Dom, md5, Wbi
   - [SECTION 3: FEATURE MODULES]     5 个独立模块，统一接口:
                                      { id, name, requireGuest, match(route), onEarlyInit?(ctx), onDomReady?(ctx) }
       3.1 Module_HomeFeedNoLogin        首页下拉防登录
       3.2 Module_AntiPauseAndLogin      防视频自动暂停、拦截 miniLogin、空间 WBI 校验
       3.3 Module_UnlimitedHighQuality   未登录无限试用最高画质 + 播放器配置持久化
       3.4 Module_GuestComments          Shadow DOM 懒加载安全评论区 (CommentSource / CommentAPI / CommentView)
       3.5 Module_CustomPlaybackSpeed    事件驱动 0-16x 自定义倍速 + 快捷键 + 解除未登录限制
   - [SECTION 4: UNIFIED SETTINGS UI] Shadow DOM 隔离的统一设置面板
   - [SECTION 5: BOOTSTRAP]           模块注册与生命周期调度

3. 扩展新功能步骤:
   a) 在 CONFIG_SCHEMA 增加总开关 mod_<id> 及配置项；
   b) 在 SECTION 3 新增模块对象；
   c) 注册到 SECTION 5 的 MODULES 数组即可。
================================================================================
*/

(function () {
  'use strict';

  // ============================================================================
  // [SECTION 1: CONFIG SCHEMA]
  // ============================================================================
  const SCRIPT_VERSION = '2.0.5';

  const CONFIG_SCHEMA = [
    // --- 模块开关 ---
    { group: 'modules', key: 'mod_homeFeedNoLogin', type: 'boolean', default: true, label: '首页下拉刷新防登录', desc: '推荐流请求前清理 buvid3（仅未登录生效）' },
    { group: 'modules', key: 'mod_antiPauseAndLogin', type: 'boolean', default: true, label: '防视频自动暂停与登录弹窗', desc: '拦截 miniLogin、阻止脚本自动暂停、修复空间 WBI 校验（仅未登录生效）' },
    { group: 'modules', key: 'mod_unlimitedHighQuality', type: 'boolean', default: true, label: '未登录无限试用最高画质', desc: '自动试用并延长试用时长，同时持久化播放器配置' },
    { group: 'modules', key: 'mod_guestComments', type: 'boolean', default: true, label: '未登录精简评论区', desc: 'Shadow DOM 隔离渲染、防 XSS、支持懒加载（仅未登录生效）' },
    { group: 'modules', key: 'mod_customPlaybackSpeed', type: 'boolean', default: true, label: '自定义倍速 (0-16x) 与快捷键', desc: '事件驱动重建原生倍速菜单、记忆倍速、解除未登录限制' },
    { group: 'modules', key: 'debugMode', type: 'boolean', default: false, label: '调试日志模式', desc: '在控制台输出各模块调试日志' },

    // --- 画质试用 ---
    {
      group: 'quality',
      key: 'preferQuality',
      type: 'select',
      default: '1080',
      label: '偏好分辨率',
      options: [
        { value: '1080', label: '1080p' },
        { value: '720', label: '720p' },
        { value: '480', label: '480p' },
        { value: '360', label: '360p' },
      ],
    },
    {
      group: 'quality',
      key: 'isWaitUntilHighQualityLoaded',
      type: 'boolean',
      default: false,
      label: '暂停播放视频直至画质切换完成',
      desc: '可规避试用画质切换瞬间的音画不同步',
    },

    // --- 评论区 ---
    {
      group: 'comments',
      key: 'commentsLazyLoad',
      type: 'boolean',
      default: true,
      label: '滚到评论区再加载（推荐）',
      desc: '单纯看视频时 0 评论网络请求、0 评论 DOM 占用',
    },
    {
      group: 'comments',
      key: 'commentsShowAvatars',
      type: 'boolean',
      default: true,
      label: '显示用户头像',
      desc: '关闭可进一步减少图片请求与内存占用',
    },

    // --- 倍速与快捷键 ---
    {
      group: 'speed',
      key: 'speedList',
      type: 'text',
      default: '0.5 1.0 1.5 2.0 3.0 4.0',
      label: '自定义倍速列表 (空格分隔, 0 < x <= 16)',
      legacyLocalStorageKey: 'dz_bilibili_video_custom_speed_setting',
    },
    {
      group: 'speed',
      key: 'speedRemember',
      type: 'boolean',
      default: false,
      label: '记忆上次播放倍速',
      desc: '打开新视频或切集时自动保持上次倍速',
      legacyLocalStorageKey: 'dz_bilibili_video_custom_speed_set_speed_on_load',
    },
    { group: 'speed', key: 'speedShortcutUp', type: 'text', default: ']', label: '加速快捷键 (区分大小写，如 ] 或 ArrowUp)' },
    { group: 'speed', key: 'speedShortcutDown', type: 'text', default: '[', label: '减速快捷键 (区分大小写，如 [ 或 ArrowDown)' },
    { group: 'speed', key: 'speedShortcutReset', type: 'text', default: '\\', label: '一键恢复 1.0x 快捷键 (留空禁用)' },
  ];

  // ============================================================================
  // [SECTION 2: CORE INFRASTRUCTURE]
  // ============================================================================
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  const Env = {
    pageWin,
    get isLoggedIn() {
      return document.cookie.includes('DedeUserID');
    },
    get isGuest() {
      return !this.isLoggedIn;
    },
  };

  const Route = {
    patterns: {
      home: /^https:\/\/www\.bilibili\.com\/(index\.html)?(\?.*)?$/,
      video: /^https:\/\/www\.bilibili\.com\/video\/.*/,
      bangumi: /^https:\/\/www\.bilibili\.com\/bangumi\/play\/.*/,
      bangumiAll: /^https:\/\/www\.bilibili\.com\/bangumi\/.*/,
      dynamic: /^https:\/\/t\.bilibili\.com\/\d+/,
      opus: /^https:\/\/www\.bilibili\.com\/opus\/\d+/,
      space: /^https:\/\/space\.bilibili\.com\/.*/,
      spaceUid: /^https:\/\/space\.bilibili\.com\/\d+/,
      article: /^https:\/\/www\.bilibili\.com\/read\/cv\d+.*/,
      festival: /^https:\/\/www\.bilibili\.com\/festival\/.*/,
      list: /^https:\/\/www\.bilibili\.com\/list\/.*/,
    },
    snapshot() {
      const href = pageWin.location.href;
      const hostname = pageWin.location.hostname;
      return {
        href,
        hostname,
        isWww: hostname === 'www.bilibili.com',
        isHome: this.patterns.home.test(href),
        isVideo: this.patterns.video.test(href),
        isBangumi: this.patterns.bangumi.test(href),
        isBangumiAll: this.patterns.bangumiAll.test(href),
        isDynamic: this.patterns.dynamic.test(href),
        isOpus: this.patterns.opus.test(href),
        isSpace: this.patterns.space.test(href),
        isSpaceUid: this.patterns.spaceUid.test(href),
        isArticle: this.patterns.article.test(href),
        isFestival: this.patterns.festival.test(href),
        isList: this.patterns.list.test(href),
      };
    },
    getKey() {
      const sp = new URLSearchParams(pageWin.location.search);
      const p = sp.get('p');
      const oid = sp.get('oid');
      const bvid = sp.get('bvid');
      return `${pageWin.location.origin}${pageWin.location.pathname}|p=${p || ''}|oid=${oid || ''}|bvid=${bvid || ''}`;
    },
  };

  /**
   * 零轮询 SPA 路由事件总线（劫持 history.pushState / replaceState + 监听 popstate）
   */
  const RouteBus = (() => {
    const listeners = new Set();
    let installed = false;
    let lastKey = Route.getKey();
    let debounceTimer = null;

    function notifyIfChanged() {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const nextKey = Route.getKey();
        if (nextKey === lastKey) return;
        lastKey = nextKey;
        const snap = Route.snapshot();
        listeners.forEach((fn) => {
          try { fn(snap); } catch (err) { Logger.error('RouteBus', err); }
        });
      }, 120);
    }

    function install() {
      if (installed) return;
      installed = true;
      ['pushState', 'replaceState'].forEach((method) => {
        const origin = pageWin.history[method];
        if (typeof origin !== 'function') return;
        pageWin.history[method] = function (...args) {
          const ret = origin.apply(this, args);
          notifyIfChanged();
          return ret;
        };
      });
      pageWin.addEventListener('popstate', notifyIfChanged);
      pageWin.addEventListener('hashchange', notifyIfChanged);
    }

    return {
      onChange(fn) {
        install();
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
  })();

  const Config = {
    _schemaMap: Object.fromEntries(CONFIG_SCHEMA.map((item) => [item.key, item])),
    _listeners: new Set(),

    get(key) {
      const def = this._schemaMap[key];
      const fallback = def ? def.default : undefined;
      const stored = GM_getValue(key, undefined);
      if (stored !== undefined) return stored;

      if (def?.legacyLocalStorageKey) {
        try {
          const legacyVal = window.localStorage.getItem(def.legacyLocalStorageKey);
          if (legacyVal !== null) return def.type === 'boolean' ? legacyVal === 'true' : legacyVal;
        } catch (_) {}
      }
      if (key === 'speedShortcutUp' || key === 'speedShortcutDown') {
        try {
          const legacy = JSON.parse(window.localStorage.getItem('dz_bilibili_video_custom_speed_shortcuts') || 'null');
          if (legacy) {
            if (key === 'speedShortcutUp' && legacy.up) return legacy.up;
            if (key === 'speedShortcutDown' && legacy.down) return legacy.down;
          }
        } catch (_) {}
      }
      return fallback;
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
  };

  const Logger = {
    _prefix: '[BiliToolkit]',
    _t0: performance.now(),
    _stamp() {
      return `+${((performance.now() - this._t0) / 1000).toFixed(2)}s`;
    },
    info(mod, ...args) {
      if (Config.get('debugMode')) console.log(`${this._prefix}[${this._stamp()}][${mod}]`, ...args);
    },
    warn(mod, ...args) {
      console.warn(`${this._prefix}[${mod}]`, ...args);
    },
    error(mod, ...args) {
      console.error(`${this._prefix}[${mod}]`, ...args);
    },
  };

  const FetchBus = (() => {
    const originFetch = pageWin.fetch.bind(pageWin);
    const hooks = [];
    let installed = false;

    function install() {
      if (installed) return;
      installed = true;
      pageWin.fetch = function (...args) {
        if (hooks.length === 0) return originFetch(...args);
        for (const hook of hooks) {
          if (hook.syncBefore) {
            try { hook.syncBefore(args); } catch (err) { Logger.error('FetchBus', err); }
          }
          if (hook.intercept && hook.match(args)) {
            return hook.intercept(args, originFetch);
          }
        }
        return originFetch(...args);
      };
    }

    return {
      originFetch,
      register(hook) {
        install();
        hooks.push(hook);
      },
    };
  })();

  const Dom = {
    onReady(fn) {
      if (document.readyState !== 'loading') fn();
      else document.addEventListener('DOMContentLoaded', fn, { once: true });
    },

    addStyle(cssText, id) {
      if (id && document.getElementById(id)) return document.getElementById(id);
      const style = document.createElement('style');
      if (id) style.id = id;
      style.textContent = cssText;
      const target = document.head || document.documentElement;
      if (target) target.appendChild(style);
      else this.onReady(() => (document.head || document.documentElement).appendChild(style));
      return style;
    },

    /**
     * 安全 DOM 构造器：完全替代 innerHTML 字符串拼接，杜绝 XSS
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

    /**
     * 基于一次性 MutationObserver 的元素等待器（零 setInterval）
     */
    waitForElement(selectorOrGetter, { root = null, timeoutMs = 15000 } = {}) {
      const getter = typeof selectorOrGetter === 'function' ? selectorOrGetter : () => document.querySelector(selectorOrGetter);
      const immediate = getter();
      if (immediate) return Promise.resolve(immediate);

      return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const done = (val) => {
          if (settled) return;
          settled = true;
          ob.disconnect();
          if (timer) clearTimeout(timer);
          resolve(val);
        };
        const ob = new MutationObserver(() => {
          const found = getter();
          if (found) done(found);
        });
        const target = root || document.body || document.documentElement;
        if (target) ob.observe(target, { childList: true, subtree: true });
        if (timeoutMs > 0) timer = setTimeout(() => done(null), timeoutMs);
      });
    },
  };

  /**
   * 纯原生 RFC 1321 MD5 实现（支持 UTF-8，零外部依赖，用于 WBI 签名）
   */
  function md5(input) {
    const bytes = new TextEncoder().encode(String(input));
    const bitLen = bytes.length * 8;
    const paddedLen = (((bytes.length + 8) >> 6) + 1) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, bitLen >>> 0, true);
    view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000), true);

    const S = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;
    const M = new Uint32Array(16);

    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i++) M[i] = view.getUint32(offset + i * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
        else { F = C ^ (B | ~D); g = (7 * i) & 15; }
        const tmp = D;
        D = C;
        C = B;
        const sum = (A + F + K[i] + M[g]) >>> 0;
        const rot = (sum << S[i]) | (sum >>> (32 - S[i]));
        B = (B + rot) >>> 0;
        A = tmp;
      }
      a0 = (a0 + A) >>> 0;
      b0 = (b0 + B) >>> 0;
      c0 = (c0 + C) >>> 0;
      d0 = (d0 + D) >>> 0;
    }

    const out = new Uint8Array(16);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, a0, true);
    outView.setUint32(4, b0, true);
    outView.setUint32(8, c0, true);
    outView.setUint32(12, d0, true);
    return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * 共享 WBI 签名工具（内置纯 JS MD5 + 10 分钟 mixinKey 缓存）
   */
  const Wbi = (() => {
    const MIXIN_KEY_ENC_TAB = [
      46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
      33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
      61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
      36, 20, 34, 44, 52,
    ];
    let cachedMixinKey = null;
    let cachedAt = 0;

    async function getMixinKey() {
      const now = Date.now();
      if (cachedMixinKey && now - cachedAt < 10 * 60 * 1000) return cachedMixinKey;
      const res = await FetchBus.originFetch('https://api.bilibili.com/x/web-interface/nav').then((r) => r.json());
      const { img_url, sub_url } = res.data.wbi_img;
      const imgKey = img_url.slice(img_url.lastIndexOf('/') + 1, img_url.lastIndexOf('.'));
      const subKey = sub_url.slice(sub_url.lastIndexOf('/') + 1, sub_url.lastIndexOf('.'));
      const originKey = imgKey + subKey;
      cachedMixinKey = MIXIN_KEY_ENC_TAB.map((n) => originKey[n]).join('').slice(0, 32);
      cachedAt = now;
      return cachedMixinKey;
    }

    async function buildQueryString(rawParams, fingerprint = null) {
      const mixinKey = await getMixinKey();
      const params = { ...rawParams };

      if (fingerprint) {
        params.dm_img_list = fingerprint[0];
        params.dm_img_str = fingerprint[1];
        params.dm_cover_img_str = fingerprint[2];
        params.dm_img_inter = fingerprint[3];
        params.wts = Math.round(Date.now() / 1000);
        delete params.w_rid;
      } else if (!params.wts) {
        params.wts = Math.floor(Date.now() / 1000);
      }

      const query = Object.keys(params)
        .sort()
        .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key]).replace(/[!'()*]/g, ''))}`)
        .join('&');

      return `${query}&w_rid=${md5(query + mixinKey)}`;
    }

    return { buildQueryString };
  })();

  // ============================================================================
  // [SECTION 3: FEATURE MODULES]
  // ============================================================================

  // ----------------------------------------------------------------------------
  // 3.1 Module_HomeFeedNoLogin
  // ----------------------------------------------------------------------------
  const Module_HomeFeedNoLogin = {
    id: 'homeFeedNoLogin',
    name: '首页下拉刷新防登录',
    requireGuest: true,
    match: (r) => r.isHome,

    onEarlyInit(ctx) {
      ctx.fetchBus.register({
        syncBefore(args) {
          if (typeof args[0] === 'string' && args[0].includes('top/feed/rcmd')) {
            document.cookie = 'buvid3=;expires=Thu, 01 Jan 1970 00:00:01 GMT;domain=.bilibili.com;path=/';
            ctx.logger.info('homeFeedNoLogin', 'Cleared buvid3 before top/feed/rcmd');
          }
        },
      });
    },
  };

  // ----------------------------------------------------------------------------
  // 3.2 Module_AntiPauseAndLogin
  // ----------------------------------------------------------------------------
  const Module_AntiPauseAndLogin = {
    id: 'antiPauseAndLogin',
    name: '防视频自动暂停与登录弹窗',
    requireGuest: true,
    match: (r) => r.isHome || r.isVideo || r.isList || r.isSpace,

    onEarlyInit(ctx) {
      const { pageWin: win } = ctx.env;

      if (ctx.route.isWww) {
        const patchAppendChild = (proto) => {
          if (!proto || proto.__btMiniLoginPatched) return;
          const originAppendChild = proto.appendChild;
          proto.appendChild = function (child) {
            if (child?.nodeName === 'SCRIPT' && typeof child.src === 'string' && child.src.includes('miniLogin')) {
              ctx.logger.info('antiPauseAndLogin', 'Blocked miniLogin script');
              // 异步触发 error 事件并返回原节点，避免调用方脚本加载 Promise 干等 ~15s 超时拖慢起播
              queueMicrotask(() => {
                try { child.dispatchEvent(new Event('error')); } catch (_) {}
              });
              return child;
            }
            return originAppendChild.call(this, child);
          };
          proto.__btMiniLoginPatched = true;
        };
        patchAppendChild(win.Node?.prototype);
        if (Node.prototype !== win.Node?.prototype) patchAppendChild(Node.prototype);
      }

      if (ctx.route.isSpace) {
        let cachedFingerprint = null;

        function waitValidFingerprintByMouse() {
          const mask = ctx.dom.el('div', {
            style: {
              position: 'fixed', inset: '0', zIndex: '999999', display: 'flex',
              flexDirection: 'column', justifyContent: 'center', alignItems: 'center',
              backgroundColor: 'rgba(0,0,0,0.8)', color: '#fff', transition: 'opacity 250ms',
            },
          }, [
            ctx.dom.el('p', { text: '脚本提醒：请在画面中移动鼠标以通过校验，请勿点击鼠标左键', style: { fontSize: '22px' } }),
            ctx.dom.el('p', { text: 'Please move the mouse to pass verification (do not click).', style: { marginTop: '8px', fontSize: '14px', opacity: '0.85' } }),
          ]);
          document.body.appendChild(mask);

          return new Promise((resolve) => {
            const onMove = () => {
              const fp = win.__biliUserFp__?.queryUserLog({});
              if (fp && fp[0] !== '[]') {
                window.removeEventListener('mousemove', onMove, true);
                mask.style.opacity = '0';
                setTimeout(() => mask.remove(), 250);
                resolve(fp);
              }
            };
            window.addEventListener('mousemove', onMove, true);
          });
        }

        ctx.fetchBus.register({
          match: (args) => typeof args[0] === 'string' && args[0].includes('space/wbi/arc/search'),
          async intercept(args, originFetch) {
            const rawUrl = args[0];
            const requestURL = rawUrl.startsWith('http') ? rawUrl : `https:${rawUrl}`;
            if (!cachedFingerprint) cachedFingerprint = win.__biliUserFp__?.queryUserLog({}) || ['[]', '', '', ''];
            if ((navigator.userAgent.includes('Firefox') || navigator.userAgent.includes('Edg')) && cachedFingerprint[0] === '[]') {
              cachedFingerprint = await waitValidFingerprintByMouse();
            }
            const params = Object.fromEntries(new URL(requestURL).searchParams);
            const qs = await ctx.wbi.buildQueryString(params, cachedFingerprint);
            return originFetch(`https://api.bilibili.com/x/space/wbi/arc/search?${qs}`);
          },
        });
      }
    },

    async onDomReady(ctx) {
      const { pageWin: win } = ctx.env;

      if (ctx.route.isSpace) {
        ctx.dom.addStyle('.bili-mini-mask, .login-panel-popover, .login-tip { display: none !important; }', 'bt-space-hide-login');
        return;
      }

      if (!ctx.route.isWww) return;

      let isUserInteracted = false;
      let lastInteraction = '';
      let interactionTimer = null;
      const clearInteraction = () => {
        isUserInteracted = false;
        clearTimeout(interactionTimer);
      };
      const markInteraction = (e) => {
        if (!e || !e.isTrusted) return;
        if (e.type === 'click') {
          const target = e.target;
          if (!target?.closest?.('#bilibili-player, .bpx-player-container')) return;
          if (target.closest('.bpx-player-toast-wrap, .bpx-player-ending-panel, a[href]')) return;
        }
        isUserInteracted = true;
        if (ctx.config.get('debugMode')) {
          lastInteraction = `${e.type}(target=${e.target?.className || e.target?.tagName || ''})`;
        }
        clearTimeout(interactionTimer);
        interactionTimer = setTimeout(() => { isUserInteracted = false; }, 600);
      };

      document.body.addEventListener('click', markInteraction, true);
      window.addEventListener('keydown', (e) => {
        if (e.target?.tagName === 'INPUT' || e.target?.tagName === 'TEXTAREA' || e.target?.isContentEditable) return;
        if (e.code === 'Space' || e.key === 'k' || e.key === 'K' || e.key === 'MediaPlayPause') markInteraction(e);
      }, true);

      async function patchPlayer() {
        const player = await ctx.dom.waitForElement(() => (win.player?.getMediaInfo ? win.player : null), { timeoutMs: 20000 });
        if (!player || player.__btAntiPausePatched) return;
        player.__btAntiPausePatched = true;
        ctx.logger.info('antiPauseAndLogin', 'Patched win.player');

        const originGetMediaInfo = player.getMediaInfo.bind(player);
        player.getMediaInfo = function () {
          const info = originGetMediaInfo();
          return { ...info, absolutePlayTime: 0 };
        };

        const originPause = player.pause;
        player.pause = function (...args) {
          if (!isUserInteracted) {
            ctx.logger.info('antiPauseAndLogin', 'Blocked scripted auto-pause');
            return;
          }
          ctx.logger.info('antiPauseAndLogin', 'Allowed player.pause:', lastInteraction);
          return originPause.apply(this, args);
        };
      }

      patchPlayer();
      ctx.routeBus.onChange(() => {
        clearInteraction();
        patchPlayer();
      });
    },
  };

  // ----------------------------------------------------------------------------
  // 3.3 Module_UnlimitedHighQuality (局部 MutationObserver，零轮询)
  // ----------------------------------------------------------------------------
  const Module_UnlimitedHighQuality = {
    id: 'unlimitedHighQuality',
    name: '未登录无限试用最高画质',
    requireGuest: false,
    match: (r) => r.isVideo || r.isList || r.isFestival,

    onEarlyInit(ctx) {
      const { pageWin: win } = ctx.env;
      const STORAGE_KEYS = new Set(['bilibili_player_codec_prefer_type', 'b_miniplayer', 'recommend_auto_play', 'bpx_player_profile']);

      // 恢复持久化播放器设置
      STORAGE_KEYS.forEach((key) => {
        const val = GM_getValue(key);
        if (val) {
          try { window.localStorage.setItem(key, val); } catch (_) {}
        }
      });

      // 仅同步发生变更的单个 key，并修复 audioEffect 缺失报错
      const patchStorage = (proto) => {
        if (!proto || proto.__btStoragePatched) return;
        const originSetItem = proto.setItem;
        proto.setItem = function (key, value) {
          if (key === 'bpx_player_profile') {
            try {
              const profile = JSON.parse(value);
              if (profile && typeof profile === 'object' && !profile.audioEffect) {
                profile.audioEffect = {};
                value = JSON.stringify(profile);
              }
            } catch (_) {}
          }
          originSetItem.call(this, key, value);
          if (STORAGE_KEYS.has(key)) GM_setValue(key, value);
        };
        proto.__btStoragePatched = true;
      };
      patchStorage(win.Storage?.prototype);
      if (Storage.prototype !== win.Storage?.prototype) patchStorage(Storage.prototype);

      if (!ctx.env.isGuest) return;

      // 解除每日试用次数限制 + 静默播放器原型 endTrial，防止试用期满触发降画质/回跳循环
      const patchDefineProperty = (objCtor) => {
        if (!objCtor || objCtor.__btDefPropPatched) return;
        const originDefineProperty = objCtor.defineProperty;
        objCtor.defineProperty = function (obj, prop, descriptor) {
          if (prop === 'isViewToday' || prop === 'isVideoAble') {
            descriptor = { get: () => true, enumerable: false, configurable: true };
          } else if (prop === 'endTrial' && descriptor) {
            if (typeof descriptor.value === 'function') {
              descriptor = {
                ...descriptor,
                value: function () {
                  ctx.logger.info('unlimitedHighQuality', 'Blocked endTrial()');
                },
              };
            } else if (typeof descriptor.get === 'function') {
              descriptor = {
                ...descriptor,
                get: () => () => {
                  ctx.logger.info('unlimitedHighQuality', 'Blocked endTrial() getter');
                },
              };
            }
          }
          return originDefineProperty.call(this, obj, prop, descriptor);
        };
        objCtor.__btDefPropPatched = true;
      };
      patchDefineProperty(win.Object);
      if (Object !== win.Object) patchDefineProperty(Object);

      // 仅延长画质试用相关倒计时（30s/60s 白名单匹配，避免误伤 getOnline 等非试用定时器）
      const originSetTimeout = win.setTimeout;
      win.setTimeout = function (func, delay, ...rest) {
        if ((delay === 3e4 || delay === 6e4) && typeof func === 'function') {
          const fnStr = Function.prototype.toString.call(func);
          if (/endTrial|trial|quality/i.test(fnStr)) {
            ctx.logger.info('unlimitedHighQuality', `Extended ${delay / 1000}s trial timer`);
            delay = 3e8;
          }
        }
        return originSetTimeout.call(this, func, delay, ...rest);
      };
    },

    async onDomReady(ctx) {
      if (!ctx.env.isGuest) return;
      const { pageWin: win } = ctx.env;

      // 在播放器"更多播放设置"添加入口
      ctx.dom.waitForElement('.bpx-player-ctrl-setting-others-content', { timeoutMs: 20000 }).then((el) => {
        if (!el || el.querySelector('.bt-player-setting-entry')) return;
        el.appendChild(ctx.dom.el('div', {
          className: 'bt-player-setting-entry',
          text: '套件设置 >',
          style: { height: '20px', lineHeight: '20px', cursor: 'pointer' },
          onClick: () => ctx.openSettings('quality'),
        }));
      });

      // 用局部 MutationObserver 监听稳定外层容器 (#bilibili-player) 及 toast 区域，零轮询且兼容播放器重建与切集
      let handling = false;
      let resumePlaybackOnTrial = false;
      let hostObserver = null;
      let toastObserver = null;
      let observedHost = null;
      let observedToastWrap = null;
      let routeTriggerCount = 0;
      let lastTriggerAt = 0;
      const clickAttempts = new WeakMap();

      function getSearchRoot() {
        return document.querySelector('#bilibili-player') || document.querySelector('.bpx-player-container') || document.body;
      }

      function findTrialButton(root) {
        if (!root) return null;
        // 1. 优先匹配原版经典选择器
        const classic = root.querySelector('.bpx-player-toast-confirm-login');
        if (classic) return classic;

        // 2. 兼容 B 站改版：在 toast 区域内匹配含“试用”文案的可点击叶节点（排除到期/结束/登录等非试用按钮）
        const toastWrap = root.querySelector('.bpx-player-toast-wrap') || root;
        const candidates = toastWrap.querySelectorAll(
          '.bpx-player-toast-item button, .bpx-player-toast-item a, .bpx-player-toast-item [class*="confirm"], .bpx-player-toast-item [class*="btn"], .bpx-player-toast-item span'
        );
        for (const el of candidates) {
          if (el.children.length > 0) continue;
          const txt = (el.textContent || '').trim();
          if (!txt || txt.length > 16) continue;
          if (txt.includes('试用') && !/试用中|结束|到期|过期|登录/.test(txt)) {
            return el;
          }
        }
        return null;
      }

      async function handleTrialButton(initialBtn) {
        if (handling) return;
        // 熔断保护：同一视频最多自动触发 2 次且冷却 15s，杜绝任何情况下的画质反复切换/回跳循环
        if (routeTriggerCount >= 2 || (lastTriggerAt && Date.now() - lastTriggerAt < 15000)) return;
        const tried = clickAttempts.get(initialBtn) || 0;
        if (tried >= 3) return;
        handling = true;

        try {
          // 缩短无意义等待（200ms 缓冲 + 下方最多 3 次安全重试），避免白白拖慢起播
          await new Promise((r) => setTimeout(r, 200));
          const liveBtn = findTrialButton(getSearchRoot()) || (initialBtn.isConnected ? initialBtn : null);
          if (!liveBtn) {
            ctx.logger.info('unlimitedHighQuality', 'Trial button disappeared before click');
            return;
          }
          const liveTried = clickAttempts.get(liveBtn) || 0;
          if (liveTried >= 3) return;
          clickAttempts.set(liveBtn, liveTried + 1);
          if (liveBtn !== initialBtn) clickAttempts.set(initialBtn, tried + 1);

          routeTriggerCount += 1;
          lastTriggerAt = Date.now();
          ctx.logger.info('unlimitedHighQuality', 'Auto-clicking trial button:', liveBtn.className, liveBtn.textContent?.trim(), `(count=${routeTriggerCount})`);
          liveBtn.click();

          if (ctx.config.get('isWaitUntilHighQualityLoaded') && win.player?.mediaElement) {
            const media = win.player.mediaElement();
            if (!media.paused) {
              media.pause();
              resumePlaybackOnTrial = true;
              const resumeOnce = (reason) => {
                if (!resumePlaybackOnTrial) return;
                resumePlaybackOnTrial = false;
                ctx.logger.info('unlimitedHighQuality', 'Resuming playback:', reason);
                win.player?.mediaElement?.()?.play();
              };
              media.addEventListener('canplay', () => resumeOnce('canplay'), { once: true });
              setTimeout(() => resumeOnce('fallback-4s'), 4000);
            }
          }

          const qualityMap = { '1080': 80, '720': 64, '480': 32, '360': 16 };
          const preferQ = qualityMap[ctx.config.get('preferQuality')] || 80;
          setTimeout(() => {
            if (win.player?.getSupportedQualityList?.()?.includes(preferQ) && preferQ < win.player?.getQuality?.()?.nowQ) {
              win.player.requestQuality(preferQ);
            }
          }, 5000);
        } finally {
          setTimeout(() => {
            handling = false;
            // 若点击后提示条仍未消失且未达重试上限，再检测一次
            const remain = findTrialButton(getSearchRoot());
            if (remain && (clickAttempts.get(remain) || 0) < 3) handleTrialButton(remain);
          }, 1500);
        }
      }

      function ensureToastObserver(root) {
        const toastWrap = root?.querySelector?.('.bpx-player-toast-wrap');
        if (!toastWrap || toastWrap === observedToastWrap) return;
        if (toastObserver) toastObserver.disconnect();
        observedToastWrap = toastWrap;
        toastObserver = new MutationObserver(checkToasts);
        toastObserver.observe(toastWrap, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
        ctx.logger.info('unlimitedHighQuality', 'Attached toastWrap observer');
      }

      function checkToasts() {
        const root = getSearchRoot();
        ensureToastObserver(root);

        const trialBtn = findTrialButton(root);
        if (trialBtn) handleTrialButton(trialBtn);

        if (resumePlaybackOnTrial && root) {
          const texts = root.querySelectorAll('.bpx-player-toast-text');
          for (const node of texts) {
            if (node.textContent?.endsWith('试用中')) {
              resumePlaybackOnTrial = false;
              win.player?.mediaElement?.()?.play();
              break;
            }
          }
        }
      }

      async function attachObserver() {
        const host = await ctx.dom.waitForElement('#bilibili-player, .bpx-player-container', { timeoutMs: 20000 });
        if (!host) {
          ctx.logger.info('unlimitedHighQuality', 'Player host not found within timeout');
          return;
        }
        if (host !== observedHost || !observedHost?.isConnected) {
          if (hostObserver) hostObserver.disconnect();
          observedHost = host;
          observedToastWrap = null;
          hostObserver = new MutationObserver(checkToasts);
          hostObserver.observe(host, { childList: true, subtree: true });
          ctx.logger.info('unlimitedHighQuality', 'Attached player host observer:', host.id || host.className);
        }
        checkToasts();
      }

      attachObserver();
      ctx.routeBus.onChange(() => {
        routeTriggerCount = 0;
        lastTriggerAt = 0;
        setTimeout(attachObserver, 300);
      });
    },
  };

  // ----------------------------------------------------------------------------
  // 3.4 Module_GuestComments (零外部依赖 + Shadow DOM 隔离 + 懒加载 + 零 XSS)
  // ----------------------------------------------------------------------------
  const Module_GuestComments = {
    id: 'guestComments',
    name: '未登录精简评论区',
    requireGuest: true,
    match: (r) => r.isVideo || r.isList || r.isBangumi || r.isFestival || r.isDynamic || r.isOpus || r.isArticle || r.isSpaceUid,

    async onDomReady(ctx) {
      const win = ctx.env.pageWin;

      // 空间页：用事件委托替代轮询，点击动态评论按钮直接跳详情页
      if (ctx.route.isSpaceUid) {
        document.addEventListener('click', (e) => {
          const btn = e.target?.closest?.('.bili-dyn-item__footer .bili-dyn-action.comment');
          if (!btn) return;
          const dynItem = btn.closest('.bili-dyn-item');
          const target = dynItem?.querySelector('.bili-dyn-item__body div[data-module=desc], .bili-dyn-item__body a.bili-dyn-card-video');
          if (target) {
            e.preventDefault();
            e.stopPropagation();
            target.click();
          }
        }, true);
        return;
      }

      // 隐藏页面未登录提示气泡与被替换的原生评论组件
      ctx.dom.addStyle('.login-tip, .fixed-reply-box, .v-popover:has(.login-panel-popover), [data-bt-hidden="1"] { display: none !important; }', 'bt-comments-hide-login');

      // === 子模块 1: CommentSource (按路由提取 oid / type / upMid) ===
      const CommentSource = {
        b2a(bvid) {
          const XOR_CODE = 23442827791579n;
          const MASK_CODE = 2251799813685247n;
          const BASE = 58n;
          const ALPHABET = 'FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf';
          const DIGIT_MAP = [0, 1, 2, 9, 7, 5, 6, 4, 8, 3, 10, 11];
          let r = 0n;
          for (let i = 3; i < 12; i++) r = r * BASE + BigInt(ALPHABET.indexOf(bvid[DIGIT_MAP[i]]));
          return `${(r & MASK_CODE) ^ XOR_CODE}`;
        },

        async resolve() {
          const r = Route.snapshot();
          const href = r.href;
          let oid = null, type = 1, upMid = -1;

          if (r.isVideo) {
            const seg = win.location.pathname.replace('/video/', '').replace(/\/.*$/, '');
            if (seg.startsWith('av')) oid = seg.slice(2);
            else if (seg.startsWith('BV')) oid = this.b2a(seg);
            upMid = win.__INITIAL_STATE__?.upData?.mid ?? -1;
            type = 1;
          } else if (r.isList) {
            oid = new URLSearchParams(win.location.search).get('oid');
            upMid = win.__INITIAL_STATE__?.upInfo?.mid ?? -1;
            type = 1;
          } else if (r.isBangumi) {
            const bvLink = await ctx.dom.waitForElement('[class*=mediainfo_mediaDesc] a[href*="video/BV"]', { timeoutMs: 8000 });
            if (bvLink?.textContent) oid = this.b2a(bvLink.textContent.trim());
            upMid = document.querySelector('a[class*=upinfo_upLink]')?.href?.split('/').filter(Boolean).pop() ?? -1;
            type = 1;
          } else if (r.isFestival) {
            oid = win.__INITIAL_STATE__?.videoInfo?.aid;
            upMid = win.__INITIAL_STATE__?.videoInfo?.upMid ?? -1;
            type = 1;
          } else if (r.isDynamic) {
            const dynamicID = win.location.pathname.replace(/^\/|\/$/g, '');
            const detail = await ctx.fetchBus.originFetch(`https://api.bilibili.com/x/polymer/web-dynamic/v1/detail?id=${dynamicID}`).then((res) => res.json());
            oid = detail?.data?.item?.basic?.comment_id_str;
            type = detail?.data?.item?.basic?.comment_type;
            upMid = detail?.data?.item?.modules?.module_author?.mid ?? -1;
          } else if (r.isOpus) {
            oid = win.__INITIAL_STATE__?.detail?.basic?.comment_id_str;
            type = win.__INITIAL_STATE__?.detail?.basic?.comment_type;
            upMid = win.__INITIAL_STATE__?.detail?.basic?.uid ?? -1;
          } else if (r.isArticle) {
            oid = win.__INITIAL_STATE__?.cvid;
            type = 12;
            upMid = win.__INITIAL_STATE__?.readInfo?.author?.mid ?? -1;
          }

          if (!oid || !type) return null;
          return { oid: String(oid), type: Number(type), upMid: Number(upMid), href };
        },
      };

      // === 子模块 2: CommentAPI (WBI 拉取主评与子评) ===
      const CommentAPI = {
        async fetchMain(source, mode, nextOffset = '') {
          const params = {
            oid: source.oid,
            type: source.type,
            mode, // 3: 最热, 2: 最新
            pagination_str: JSON.stringify({ offset: nextOffset }),
          };
          const qs = await ctx.wbi.buildQueryString(params);
          return ctx.fetchBus.originFetch(`https://api.bilibili.com/x/v2/reply/wbi/main?${qs}`).then((r) => r.json());
        },

        async fetchSub(source, rootRpid, pn = 1, ps = 10) {
          const url = `https://api.bilibili.com/x/v2/reply/reply?oid=${source.oid}&type=${source.type}&root=${rootRpid}&pn=${pn}&ps=${ps}`;
          return ctx.fetchBus.originFetch(url).then((r) => r.json());
        },
      };

      // === 子模块 3: CommentView (Shadow DOM 安全渲染 + 原生灯箱 + 懒加载) ===
      const SHADOW_CSS = `
        :host { display: block; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #18191c; line-height: 1.6; }
        * { box-sizing: border-box; }
        .wrap { padding: 16px 0 32px; }
        .header { display: flex; align-items: center; justify-content: space-between; padding-bottom: 12px; border-bottom: 1px solid #e3e5e7; margin-bottom: 12px; }
        .header-left { display: flex; align-items: center; gap: 16px; }
        .title { font-size: 18px; font-weight: 600; }
        .count { font-size: 13px; color: #9499a0; margin-left: 6px; font-weight: 400; }
        .sort-bar { display: flex; align-items: center; gap: 10px; font-size: 14px; }
        .sort-btn { background: none; border: none; color: #9499a0; cursor: pointer; padding: 2px 4px; font-size: 14px; }
        .sort-btn.active { color: #18191c; font-weight: 600; }
        .sort-btn:hover { color: #00aeec; }
        .gear-btn { background: #f1f2f3; border: none; border-radius: 6px; padding: 4px 10px; font-size: 12px; color: #61666d; cursor: pointer; }
        .gear-btn:hover { background: #e3e5e7; color: #18191c; }
        .lazy-box { text-align: center; padding: 28px 16px; background: #f6f7f8; border-radius: 8px; color: #61666d; font-size: 14px; }
        .btn { background: #00aeec; color: #fff; border: none; border-radius: 6px; padding: 7px 16px; font-size: 13px; cursor: pointer; }
        .btn:hover { background: #009bd6; }
        .btn-ghost { background: #f1f2f3; color: #61666d; }
        .btn-ghost:hover { background: #e3e5e7; color: #18191c; }
        .item { display: flex; gap: 12px; padding: 14px 0; border-bottom: 1px solid #f1f2f3; }
        .avatar { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; flex-shrink: 0; background: #f1f2f3; }
        .avatar-sm { width: 24px; height: 24px; }
        .body { flex: 1; min-width: 0; }
        .meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; font-size: 13px; }
        .uname { color: #61666d; font-weight: 500; text-decoration: none; }
        .uname:hover { color: #00aeec; }
        .badge { font-size: 11px; padding: 0 5px; border-radius: 3px; line-height: 16px; color: #fff; }
        .badge-up { background: #ff6699; }
        .badge-top { background: #00aeec; }
        .badge-lv { background: #9499a0; }
        .content { font-size: 14px; white-space: pre-wrap; word-break: break-word; color: #18191c; }
        .emoji { vertical-align: middle; margin: 0 1px; }
        .emoji-sm { width: 20px; height: 20px; }
        .emoji-lg { width: 48px; height: 48px; }
        .link { color: #008ac5; text-decoration: none; }
        .link:hover { text-decoration: underline; }
        .seek-btn { background: none; border: none; padding: 0; color: #008ac5; cursor: pointer; font: inherit; }
        .seek-btn:hover { text-decoration: underline; }
        .pics { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
        .pic-thumb { max-width: 160px; max-height: 120px; border-radius: 6px; cursor: zoom-in; object-fit: cover; background: #f1f2f3; }
        .foot { display: flex; align-items: center; gap: 16px; margin-top: 6px; font-size: 12px; color: #9499a0; }
        .sub-list { margin-top: 8px; padding-left: 10px; border-left: 2px solid #eceef0; }
        .sub-item { display: flex; gap: 8px; padding: 6px 0; }
        .sub-more { margin-top: 4px; font-size: 12px; color: #61666d; background: none; border: none; padding: 2px 0; cursor: pointer; }
        .sub-more:hover { color: #00aeec; }
        .pager { text-align: center; padding: 18px 0 8px; color: #9499a0; font-size: 13px; }
        dialog.lightbox { border: none; padding: 0; background: transparent; max-width: 92vw; max-height: 92vh; overflow: visible; }
        dialog.lightbox::backdrop { background: rgba(0, 0, 0, 0.82); }
        .lb-inner { display: flex; flex-direction: column; align-items: center; gap: 10px; }
        .lb-img { max-width: 88vw; max-height: 82vh; border-radius: 6px; object-fit: contain; }
        .lb-bar { display: flex; gap: 10px; align-items: center; color: #fff; font-size: 13px; }
      `;

      let activeIO = null;
      let activeWaitOb = null;
      let hostEl = null;
      let mountSeq = 0;

      function waitForCommentAnchor(seq) {
        const SELECTOR = 'bili-comments, .comment-container, .comment-wrapper .common';
        const immediate = document.querySelector(SELECTOR);
        if (immediate) return Promise.resolve(immediate);

        return new Promise((resolve) => {
          if (activeWaitOb) { activeWaitOb.disconnect(); activeWaitOb = null; }
          const ob = new MutationObserver(() => {
            if (seq !== mountSeq) {
              ob.disconnect();
              resolve(null);
              return;
            }
            const found = document.querySelector(SELECTOR);
            if (found) {
              ob.disconnect();
              if (activeWaitOb === ob) activeWaitOb = null;
              resolve(found);
            }
          });
          activeWaitOb = ob;
          // 优先只监听 #commentapp（视频页极轻量，不受播放器/弹幕 DOM 变动干扰），否则回退到 body
          const observeRoot = document.querySelector('#commentapp') || document.body || document.documentElement;
          if (observeRoot) ob.observe(observeRoot, { childList: true, subtree: true });
        });
      }

      function formatTime(sec) {
        const d = new Date(sec * 1000);
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
      }

      function safeThumb(url, suffix) {
        if (typeof url !== 'string' || !url.startsWith('http')) return '';
        const clean = url.replace(/^http:\/\//, 'https://');
        return clean.includes('@') ? clean : `${clean}${suffix}`;
      }

      /**
       * 安全富文本解析：仅使用 createTextNode + 白名单 DOM 元素，零 innerHTML
       */
      function buildSafeMessageFragment(content, canSeek) {
        const frag = document.createDocumentFragment();
        const text = content?.message || '';
        if (!text) return frag;

        const emotes = content.emote || {};
        const atMap = content.at_name_to_mid || {};
        const jumpMap = content.jump_url || {};
        const tokens = [];

        // 收集所有可替换模式，按最长匹配优先
        const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        Object.keys(emotes).forEach((k) => tokens.push({ key: k, type: 'emote', data: emotes[k] }));
        Object.keys(atMap).forEach((k) => tokens.push({ key: `@${k}`, type: 'at', mid: atMap[k] }));
        Object.entries(jumpMap).forEach(([k, v]) => {
          const href = (k.startsWith('BV') || /^av\d+$/.test(k)) ? `https://www.bilibili.com/video/${k}` : (v.pc_url || k);
          if (typeof href === 'string' && href.startsWith('https://') && !href.includes('search.bilibili.com')) {
            tokens.push({ key: k, type: 'link', href, title: v.title || k });
          }
        });

        tokens.sort((a, b) => b.key.length - a.key.length);
        const tokenMap = new Map(tokens.map((t) => [t.key, t]));
        const parts = [];
        if (tokens.length > 0) parts.push(tokens.map((t) => escapeRe(t.key)).join('|'));
        if (canSeek) parts.push('(?:\\d{1,2}[:：]){1,2}\\d{1,2}');

        if (parts.length === 0) {
          frag.appendChild(document.createTextNode(text));
          return frag;
        }

        const regex = new RegExp(`(${parts.join('|')})`, 'g');
        let lastIndex = 0;
        for (const match of text.matchAll(regex)) {
          const idx = match.index;
          if (idx > lastIndex) frag.appendChild(document.createTextNode(text.slice(lastIndex, idx)));
          const hit = match[0];
          const tok = tokenMap.get(hit);

          if (tok?.type === 'emote') {
            frag.appendChild(ctx.dom.el('img', {
              className: `emoji ${tok.data.meta?.size === 2 ? 'emoji-lg' : 'emoji-sm'}`,
              src: safeThumb(tok.data.url, ''),
              alt: hit,
              loading: 'lazy',
              decoding: 'async',
            }));
          } else if (tok?.type === 'at') {
            frag.appendChild(ctx.dom.el('a', {
              className: 'link',
              href: `https://space.bilibili.com/${tok.mid}`,
              target: '_blank',
              rel: 'noopener noreferrer',
              text: hit,
            }));
          } else if (tok?.type === 'link') {
            frag.appendChild(ctx.dom.el('a', {
              className: 'link',
              href: tok.href,
              target: '_blank',
              rel: 'noopener noreferrer',
              text: tok.title,
            }));
          } else if (canSeek) {
            const norm = hit.replaceAll('：', ':');
            const segs = norm.split(':').map((n) => parseInt(n, 10));
            const valid = segs.every((n) => !Number.isNaN(n) && n < 60);
            const sec = segs.length === 2 ? segs[0] * 60 + segs[1] : segs[0] * 3600 + segs[1] * 60 + segs[2];
            if (valid && !Number.isNaN(sec)) {
              frag.appendChild(ctx.dom.el('button', {
                className: 'seek-btn',
                type: 'button',
                dataset: { seek: String(sec) },
                text: norm,
              }));
            } else {
              frag.appendChild(document.createTextNode(hit));
            }
          } else {
            frag.appendChild(document.createTextNode(hit));
          }
          lastIndex = idx + hit.length;
        }
        if (lastIndex < text.length) frag.appendChild(document.createTextNode(text.slice(lastIndex)));
        return frag;
      }

      async function mountForCurrentPage() {
        const seq = ++mountSeq;
        // 清理上一个页面的观察器与旧宿主
        if (activeIO) { activeIO.disconnect(); activeIO = null; }
        if (activeWaitOb) { activeWaitOb.disconnect(); activeWaitOb = null; }
        if (hostEl) { hostEl.remove(); hostEl = null; }

        const anchor = await waitForCommentAnchor(seq);
        if (seq !== mountSeq || !anchor || !anchor.parentElement) return;

        // 隐藏原生未登录受限评论组件（用 data 属性 + !important 防止 Vue 复写 inline style）
        anchor.dataset.btHidden = '1';
        anchor.style.display = 'none';
        ctx.logger.info('guestComments', 'Mounted on anchor:', anchor.tagName, anchor.className);

        hostEl = ctx.dom.el('div', { id: 'bili-toolkit-comments-host' });
        anchor.parentElement.insertBefore(hostEl, anchor);
        const shadow = hostEl.attachShadow({ mode: 'open' });
        shadow.appendChild(ctx.dom.el('style', { text: SHADOW_CSS }));

        // 状态机
        let source = null;
        let mode = 3; // 3=最热, 2=最新
        let nextOffset = '';
        let hasMore = true;
        let loading = false;
        let loadedOnce = false;
        const seenRpids = new Set();

        // 顶部栏
        const countSpan = ctx.dom.el('span', { className: 'count', text: '' });
        const hotBtn = ctx.dom.el('button', { className: 'sort-btn active', type: 'button', text: '最热', dataset: { mode: '3' } });
        const newBtn = ctx.dom.el('button', { className: 'sort-btn', type: 'button', text: '最新', dataset: { mode: '2' } });
        const listEl = ctx.dom.el('div', { className: 'list' });
        const pagerEl = ctx.dom.el('div', { className: 'pager' });

        // 原生 <dialog> 图片灯箱
        let lbUrls = [], lbIndex = 0;
        const lbImg = ctx.dom.el('img', { className: 'lb-img' });
        const lbCounter = ctx.dom.el('span');
        const lbPrev = ctx.dom.el('button', { className: 'btn btn-ghost', type: 'button', text: '上一张' });
        const lbNext = ctx.dom.el('button', { className: 'btn btn-ghost', type: 'button', text: '下一张' });
        const lbClose = ctx.dom.el('button', { className: 'btn btn-ghost', type: 'button', text: '关闭 (ESC)' });
        const lightbox = ctx.dom.el('dialog', { className: 'lightbox' }, [
          ctx.dom.el('div', { className: 'lb-inner' }, [
            lbImg,
            ctx.dom.el('div', { className: 'lb-bar' }, [lbPrev, lbCounter, lbNext, lbClose]),
          ]),
        ]);
        const updateLightbox = () => {
          lbImg.src = lbUrls[lbIndex] || '';
          lbCounter.textContent = `${lbIndex + 1} / ${lbUrls.length}`;
          lbPrev.style.display = lbUrls.length > 1 ? '' : 'none';
          lbNext.style.display = lbUrls.length > 1 ? '' : 'none';
        };
        lbPrev.onclick = () => { lbIndex = (lbIndex - 1 + lbUrls.length) % lbUrls.length; updateLightbox(); };
        lbNext.onclick = () => { lbIndex = (lbIndex + 1) % lbUrls.length; updateLightbox(); };
        lbClose.onclick = () => lightbox.close();
        lightbox.addEventListener('click', (e) => { if (e.target === lightbox) lightbox.close(); });

        const wrap = ctx.dom.el('div', { className: 'wrap' }, [
          ctx.dom.el('div', { className: 'header' }, [
            ctx.dom.el('div', { className: 'header-left' }, [
              ctx.dom.el('div', { className: 'title' }, ['评论', countSpan]),
              ctx.dom.el('div', { className: 'sort-bar' }, [hotBtn, newBtn]),
            ]),
            ctx.dom.el('button', {
              className: 'gear-btn',
              type: 'button',
              text: '⚙️ 套件设置',
              onClick: () => ctx.openSettings('comments'),
            }),
          ]),
          listEl,
          pagerEl,
          lightbox,
        ]);
        shadow.appendChild(wrap);

        // 统一事件委托（时间戳跳转 + 排序切换 + 图片灯箱）
        shadow.addEventListener('click', (e) => {
          const seekBtn = e.target?.closest?.('.seek-btn');
          if (seekBtn) {
            const sec = Number(seekBtn.dataset.seek);
            if (!Number.isNaN(sec) && win.player?.mediaElement) {
              win.player.mediaElement().currentTime = sec;
              win.scrollTo({ top: 0, behavior: 'smooth' });
              win.player.play?.();
            }
            return;
          }
          const sortBtn = e.target?.closest?.('.sort-btn');
          if (sortBtn) {
            const nextMode = Number(sortBtn.dataset.mode);
            if (nextMode !== mode) {
              mode = nextMode;
              hotBtn.classList.toggle('active', mode === 3);
              newBtn.classList.toggle('active', mode === 2);
              loadPage(true);
            }
          }
        });

        function renderSubItem(sub, upMid, canSeek) {
          const showAvatar = ctx.config.get('commentsShowAvatars');
          return ctx.dom.el('div', { className: 'sub-item' }, [
            showAvatar && ctx.dom.el('img', {
              className: 'avatar avatar-sm',
              src: safeThumb(sub.member?.avatar, '@64w_64h.webp'),
              loading: 'lazy',
              decoding: 'async',
            }),
            ctx.dom.el('div', { className: 'body' }, [
              ctx.dom.el('div', { className: 'meta' }, [
                ctx.dom.el('a', {
                  className: 'uname',
                  href: `https://space.bilibili.com/${sub.mid}`,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  text: sub.member?.uname || '',
                }),
                Number(sub.mid) === upMid && ctx.dom.el('span', { className: 'badge badge-up', text: 'UP' }),
                ctx.dom.el('span', { text: formatTime(sub.ctime), style: { color: '#9499a0', fontSize: '12px' } }),
                sub.like > 0 && ctx.dom.el('span', { text: `👍 ${sub.like}`, style: { color: '#9499a0', fontSize: '12px' } }),
              ]),
              ctx.dom.el('div', { className: 'content' }, [buildSafeMessageFragment(sub.content, canSeek)]),
            ]),
          ]);
        }

        function renderReplyItem(item, isTop = false) {
          if (!isTop && seenRpids.has(item.rpid_str)) return null;
          seenRpids.add(item.rpid_str);

          const showAvatar = ctx.config.get('commentsShowAvatars');
          const canSeek = Boolean(win.player?.mediaElement);
          const upMid = source.upMid;

          // 评论附图
          let picsEl = null;
          if (Array.isArray(item.content?.pictures) && item.content.pictures.length > 0) {
            const fullUrls = item.content.pictures.map((p) => safeThumb(p.img_src, ''));
            picsEl = ctx.dom.el('div', { className: 'pics' }, item.content.pictures.map((p, idx) =>
              ctx.dom.el('img', {
                className: 'pic-thumb',
                src: safeThumb(p.img_src, '@320w.webp'),
                loading: 'lazy',
                decoding: 'async',
                onClick: () => { lbUrls = fullUrls; lbIndex = idx; updateLightbox(); lightbox.showModal(); },
              })
            ));
          }

          // 楼中楼子评论
          const subItems = Array.isArray(item.replies) ? item.replies : [];
          let subListEl = null;
          if (subItems.length > 0 || item.rcount > 0) {
            subListEl = ctx.dom.el('div', { className: 'sub-list' }, subItems.map((s) => renderSubItem(s, upMid, canSeek)));
            if (item.rcount > subItems.length) {
              let subPage = 0;
              const moreBtn = ctx.dom.el('button', {
                className: 'sub-more',
                type: 'button',
                text: `展开全部 ${item.rcount} 条回复 ▾`,
                onClick: async () => {
                  moreBtn.disabled = true;
                  moreBtn.textContent = '加载中...';
                  try {
                    subPage += 1;
                    const res = await CommentAPI.fetchSub(source, item.rpid, subPage, 10);
                    const replies = res?.data?.replies || [];
                    if (subPage === 1) subListEl.replaceChildren();
                    replies.forEach((s) => subListEl.appendChild(renderSubItem(s, upMid, canSeek)));
                    const loadedCount = subPage * 10;
                    if (replies.length === 10 && loadedCount < item.rcount) {
                      moreBtn.disabled = false;
                      moreBtn.textContent = `继续加载回复 (${loadedCount}/${item.rcount}) ▾`;
                      subListEl.appendChild(moreBtn);
                    } else {
                      moreBtn.remove();
                    }
                  } catch (err) {
                    moreBtn.disabled = false;
                    moreBtn.textContent = '加载失败，点击重试';
                    ctx.logger.error('guestComments', err);
                  }
                },
              });
              subListEl.appendChild(moreBtn);
            }
          }

          return ctx.dom.el('div', { className: 'item' }, [
            showAvatar && ctx.dom.el('img', {
              className: 'avatar',
              src: safeThumb(item.member?.avatar, '@96w_96h.webp'),
              loading: 'lazy',
              decoding: 'async',
            }),
            ctx.dom.el('div', { className: 'body' }, [
              ctx.dom.el('div', { className: 'meta' }, [
                ctx.dom.el('a', {
                  className: 'uname',
                  href: `https://space.bilibili.com/${item.mid}`,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  text: item.member?.uname || '',
                }),
                item.member?.level_info?.current_level !== undefined && ctx.dom.el('span', { className: 'badge badge-lv', text: `LV${item.member.level_info.current_level}` }),
                Number(item.mid) === upMid && ctx.dom.el('span', { className: 'badge badge-up', text: 'UP' }),
                isTop && ctx.dom.el('span', { className: 'badge badge-top', text: '置顶' }),
              ]),
              ctx.dom.el('div', { className: 'content' }, [buildSafeMessageFragment(item.content, canSeek)]),
              picsEl,
              ctx.dom.el('div', { className: 'foot' }, [
                ctx.dom.el('span', { text: formatTime(item.ctime) }),
                ctx.dom.el('span', { text: `👍 ${item.like || 0}` }),
              ]),
              subListEl,
            ]),
          ]);
        }

        async function loadPage(reset = false) {
          if (loading) return;
          loading = true;

          if (reset) {
            nextOffset = '';
            hasMore = true;
            seenRpids.clear();
            listEl.replaceChildren();
          }

          pagerEl.replaceChildren(ctx.dom.el('span', { text: '正在加载评论...' }));

          try {
            if (!source) source = await CommentSource.resolve();
            if (!source) {
              pagerEl.replaceChildren(ctx.dom.el('span', { text: '当前页面暂未解析到评论参数' }));
              return;
            }

            const res = await CommentAPI.fetchMain(source, mode, nextOffset);
            if (res.code !== 0) {
              const msg = res.code === 12061 ? 'UP主已关闭评论区' : `评论获取失败 (code: ${res.code})`;
              pagerEl.replaceChildren(ctx.dom.el('span', { text: msg }));
              return;
            }

            const data = res.data || {};
            if (reset) {
              countSpan.textContent = String(data.cursor?.all_count ?? 0);
              if (Array.isArray(data.top_replies) && data.top_replies[0]) {
                const topEl = renderReplyItem(data.top_replies[0], true);
                if (topEl) listEl.appendChild(topEl);
              }
            }

            const replies = Array.isArray(data.replies) ? data.replies : [];
            const frag = document.createDocumentFragment();
            for (const item of replies) {
              const node = renderReplyItem(item, false);
              if (node) frag.appendChild(node);
            }
            listEl.appendChild(frag);

            const next = data.cursor?.pagination_reply?.next_offset;
            if (next && replies.length > 0) {
              nextOffset = next;
              hasMore = true;
              pagerEl.replaceChildren(ctx.dom.el('button', {
                className: 'btn btn-ghost',
                type: 'button',
                text: '加载更多评论',
                onClick: () => loadPage(false),
              }));
            } else {
              hasMore = false;
              pagerEl.replaceChildren(ctx.dom.el('span', { text: listEl.childElementCount === 0 ? '暂无评论' : '已加载全部评论' }));
            }
          } catch (err) {
            ctx.logger.error('guestComments', 'loadPage error:', err);
            pagerEl.replaceChildren(ctx.dom.el('button', {
              className: 'btn btn-ghost',
              type: 'button',
              text: '加载异常，点击重试',
              onClick: () => loadPage(reset),
            }));
          } finally {
            loading = false;
          }
        }

        function triggerInitialLoad() {
          if (loadedOnce) return;
          loadedOnce = true;
          if (activeIO) { activeIO.disconnect(); activeIO = null; }
          loadPage(true);
        }

        if (ctx.config.get('commentsLazyLoad')) {
          listEl.appendChild(ctx.dom.el('div', { className: 'lazy-box' }, [
            ctx.dom.el('div', { text: '评论区已启用省流懒加载，滚动到此处自动加载', style: { marginBottom: '10px' } }),
            ctx.dom.el('button', { className: 'btn', type: 'button', text: '立即加载评论', onClick: triggerInitialLoad }),
          ]));
          activeIO = new IntersectionObserver((entries) => {
            if (entries[0]?.isIntersecting) triggerInitialLoad();
          }, { rootMargin: '200px' });
          activeIO.observe(hostEl);
        } else {
          triggerInitialLoad();
        }
      }

      mountForCurrentPage();
      ctx.routeBus.onChange((snap) => {
        if (Module_GuestComments.match(snap) && !snap.isSpaceUid) mountForCurrentPage();
      });
    },
  };

  // ----------------------------------------------------------------------------
  // 3.5 Module_CustomPlaybackSpeed (纯事件驱动 + 局部 MutationObserver，零轮询)
  // ----------------------------------------------------------------------------
  const Module_CustomPlaybackSpeed = {
    id: 'customPlaybackSpeed',
    name: '自定义倍速与快捷键',
    requireGuest: false,
    match: (r) => r.isVideo || r.isList || r.isBangumiAll,

    async onDomReady(ctx) {
      const SPEED_MIN = 0;
      const SPEED_MAX = 16;
      const DEFAULT_SPEEDS = ['0.5', '1.0', '1.5', '2.0', '3.0', '4.0'];

      // 1 条静态 CSS 直接移除未登录倍速遮罩，零 JS 轮询
      ctx.dom.addStyle(`
        .bpx-player-ctrl-playbackrate-unlogin { display: none !important; }
        .bpx-player-ctrl-playbackrate-unlogin-state .bpx-player-ctrl-playbackrate-menu { display: block; }
      `, 'bt-speed-unlogin-fix');

      function getSpeedList() {
        const raw = String(ctx.config.get('speedList') || '').trim();
        if (!raw) return DEFAULT_SPEEDS;
        const arr = raw.split(/\s+/);
        for (const val of arr) {
          const num = parseFloat(val);
          if (Number.isNaN(num) || num <= SPEED_MIN || num > SPEED_MAX) return DEFAULT_SPEEDS;
        }
        return arr;
      }

      function showSpeedTip(text) {
        let tip = document.querySelector('.bt-speed-tip');
        if (!tip) {
          tip = ctx.dom.el('div', {
            className: 'bt-speed-tip',
            style: {
              position: 'absolute', top: '10%', left: '50%', transform: 'translateX(-50%)',
              background: 'rgba(0,0,0,0.72)', color: '#fff', padding: '6px 12px',
              borderRadius: '4px', fontSize: '14px', zIndex: '99999',
              pointerEvents: 'none', transition: 'opacity 0.25s',
            },
          });
          (document.querySelector('.bpx-player-video-area') || document.body).appendChild(tip);
        }
        tip.textContent = text;
        tip.style.opacity = '1';
        clearTimeout(tip._timer);
        tip._timer = setTimeout(() => { tip.style.opacity = '0'; }, 1400);
      }

      let targetSpeed = ctx.config.get('speedRemember')
        ? parseFloat(window.localStorage.getItem('dz_bilibili_video_custom_speed_value'))
        : 1;
      if (Number.isNaN(targetSpeed) || targetSpeed <= SPEED_MIN || targetSpeed > SPEED_MAX) targetSpeed = 1;

      function getVideoEl() {
        return document.querySelector('video') || document.querySelector('bwp-video');
      }

      function applySpeed(newSpeed, showTip = true) {
        const parsed = parseFloat(newSpeed);
        if (Number.isNaN(parsed)) return;
        targetSpeed = Math.round(Math.min(SPEED_MAX, Math.max(0.1, parsed)) * 100) / 100;
        try { window.localStorage.setItem('dz_bilibili_video_custom_speed_value', String(targetSpeed)); } catch (_) {}
        const video = getVideoEl();
        if (video) {
          if (video.playbackRate !== targetSpeed) video.playbackRate = targetSpeed;
          if (showTip) showSpeedTip(`倍速：${targetSpeed}x`);
        }
      }

      // 绑定 <video> 原生事件，自动维持目标倍速（替代 200ms 轮询）
      let boundVideo = null;
      function bindVideo(video) {
        if (!video || video === boundVideo) return;
        boundVideo = video;
        const enforce = () => {
          if (video.playbackRate !== targetSpeed) video.playbackRate = targetSpeed;
        };
        video.addEventListener('loadedmetadata', enforce);
        video.addEventListener('play', enforce);
        video.addEventListener('ratechange', enforce);
        enforce();
      }

      // 重建原生倍速菜单
      let templateItem = null;
      function rebuildMenu() {
        document.querySelector('.bpx-player-ctrl-playbackrate')?.classList.remove('bpx-player-ctrl-playbackrate-unlogin-state');
        const menu = document.querySelector('.bpx-player-ctrl-playbackrate-menu');
        if (!menu) return;
        if (!templateItem && menu.children[0]) {
          templateItem = menu.children[0].cloneNode(false);
          templateItem.classList.remove('bpx-state-active');
        }
        if (!templateItem) return;

        menu.replaceChildren();
        const list = getSpeedList();
        for (let i = list.length - 1; i >= 0; i--) {
          const val = list[i];
          const item = templateItem.cloneNode(false);
          item.textContent = `${val}x`;
          item.setAttribute('data-value', String(parseFloat(val)));
          item.addEventListener('click', () => applySpeed(val, true));
          menu.appendChild(item);
        }
        menu.dataset.btSpeedInit = '1';
      }

      // 快捷键监听（支持加速 / 减速 / 一键恢复 1.0x）
      window.addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
        const keyUp = ctx.config.get('speedShortcutUp');
        const keyDown = ctx.config.get('speedShortcutDown');
        const keyReset = ctx.config.get('speedShortcutReset');
        if (e.key !== keyUp && e.key !== keyDown && (!keyReset || e.key !== keyReset)) return;

        e.preventDefault();
        if (keyReset && e.key === keyReset) {
          applySpeed(1, true);
          return;
        }
        const sorted = getSpeedList().map(parseFloat).sort((a, b) => a - b);
        const curIdx = sorted.indexOf(targetSpeed);
        if (e.key === keyUp) {
          let nextIdx = curIdx !== -1 ? curIdx + 1 : sorted.findIndex((s) => s > targetSpeed);
          if (nextIdx === -1 && curIdx === -1) nextIdx = sorted.length;
          applySpeed(nextIdx >= 0 && nextIdx < sorted.length ? sorted[nextIdx] : targetSpeed + 0.5, true);
        } else {
          let prevIdx = curIdx !== -1 ? curIdx - 1 : sorted.slice().reverse().findIndex((s) => s < targetSpeed);
          if (prevIdx !== -1 && curIdx === -1) prevIdx = sorted.length - 1 - prevIdx;
          applySpeed(prevIdx >= 0 && prevIdx < sorted.length ? sorted[prevIdx] : Math.max(0.1, targetSpeed - 0.5), true);
        }
      }, true);

      // 油猴快捷菜单：切换记忆倍速
      let rememberCmdId = null;
      function syncRememberMenu() {
        if (rememberCmdId !== null) GM_unregisterMenuCommand(rememberCmdId);
        const on = ctx.config.get('speedRemember');
        rememberCmdId = GM_registerMenuCommand(on ? '⏩ 记忆倍速：开启（点击关闭）' : '⏩ 记忆倍速：关闭（点击开启）', () => {
          ctx.config.set('speedRemember', !ctx.config.get('speedRemember'));
        });
      }
      syncRememberMenu();

      ctx.config.onChange((key) => {
        if (key === 'speedList') rebuildMenu();
        if (key === 'speedRemember') syncRememberMenu();
      });

      // 局部 MutationObserver 监听播放器挂载与重建，零定时器
      const playerHost = await ctx.dom.waitForElement('#bilibili-player, .bpx-player-container', { timeoutMs: 20000 });
      if (!playerHost) return;

      const syncPlayer = () => {
        const video = getVideoEl();
        if (video) bindVideo(video);
        const menu = document.querySelector('.bpx-player-ctrl-playbackrate-menu');
        if (menu && menu.dataset.btSpeedInit !== '1') rebuildMenu();
      };

      syncPlayer();
      const ob = new MutationObserver(syncPlayer);
      ob.observe(playerHost, { childList: true, subtree: true });
      ctx.routeBus.onChange(() => setTimeout(syncPlayer, 300));
    },
  };

  // ============================================================================
  // [SECTION 4: UNIFIED SETTINGS UI] (Shadow DOM 隔离 + 安全 DOM 构造)
  // ============================================================================
  const SettingsUI = (() => {
    const GROUPS = [
      { id: 'modules', title: '模块开关' },
      { id: 'quality', title: '画质试用' },
      { id: 'comments', title: '评论区' },
      { id: 'speed', title: '倍速与快捷键' },
    ];
    let host = null;
    let shadow = null;
    let activeGroup = 'modules';

    const UI_CSS = `
      .backdrop {
        position: fixed; inset: 0; z-index: 999999999; display: none;
        justify-content: center; align-items: center; background: rgba(0, 0, 0, 0.55);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .backdrop.open { display: flex; }
      .card {
        width: 620px; max-width: 92vw; max-height: 82vh; display: flex; flex-direction: column;
        background: #fff; color: #18191c; border-radius: 10px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22); overflow: hidden; user-select: none;
      }
      .header { display: flex; justify-content: space-between; align-items: center; padding: 14px 20px; border-bottom: 1px solid #eceef0; }
      .title { font-size: 17px; font-weight: 600; margin: 0; }
      .close { width: 28px; height: 28px; border: none; background: transparent; font-size: 22px; color: #61666d; cursor: pointer; border-radius: 6px; }
      .close:hover { background: #f1f2f3; color: #18191c; }
      .tabs { display: flex; gap: 6px; padding: 10px 20px; background: #f6f7f8; border-bottom: 1px solid #eceef0; }
      .tab { padding: 6px 14px; border-radius: 6px; font-size: 13px; cursor: pointer; color: #61666d; border: none; background: transparent; }
      .tab.active { background: #00aeec; color: #fff; font-weight: 500; }
      .body { padding: 6px 20px 14px; overflow-y: auto; flex: 1; }
      .row { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 11px 4px; border-bottom: 1px solid #f1f2f3; }
      .row:last-child { border-bottom: none; }
      .label { font-size: 14px; font-weight: 500; }
      .desc { font-size: 12px; color: #9499a0; margin-top: 2px; }
      .switch { flex-shrink: 0; width: 42px; height: 22px; padding: 2px; border-radius: 12px; display: flex; align-items: center; cursor: pointer; transition: background 0.2s; border: none; }
      .switch[data-on="false"] { justify-content: flex-start; background: #ccc; }
      .switch[data-on="true"] { justify-content: flex-end; background: #00aeec; }
      .switch::after { content: ''; width: 18px; height: 18px; border-radius: 50%; background: #fff; }
      .input, .select { padding: 5px 10px; border: 1px solid #d7dde4; border-radius: 6px; font-size: 13px; color: #18191c; background: #fff; }
      .input { width: 190px; }
      .footer { padding: 10px 20px; font-size: 12px; color: #9499a0; text-align: center; background: #fafafa; border-top: 1px solid #eceef0; }
    `;

    function renderBody(bodyEl) {
      const items = CONFIG_SCHEMA.filter((i) => i.group === activeGroup);
      bodyEl.replaceChildren();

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
          }, item.options.map((o) => Dom.el('option', { value: o.value, text: o.label, selected: String(val) === String(o.value) })));
        } else if (item.type === 'text') {
          control = Dom.el('input', {
            className: 'input',
            type: 'text',
            value: String(val ?? ''),
            onChange(e) {
              const trimmed = e.target.value.trim();
              if (item.key === 'speedList') {
                const invalid = !trimmed || trimmed.split(/\s+/).some((v) => {
                  const n = parseFloat(v);
                  return Number.isNaN(n) || n <= 0 || n > 16;
                });
                if (invalid) {
                  alert('倍速设置无效（必须在 0 到 16 之间，以空格分隔）');
                  e.target.value = String(Config.get(item.key));
                  return;
                }
              }
              Config.set(item.key, trimmed);
            },
          });
        }

        bodyEl.appendChild(Dom.el('div', { className: 'row' }, [
          Dom.el('div', null, [
            Dom.el('div', { className: 'label', text: item.label }),
            item.desc && Dom.el('div', { className: 'desc', text: item.desc }),
          ]),
          control,
        ]));
      }
    }

    function ensureMounted() {
      if (host && document.body.contains(host)) return;
      host = Dom.el('div', { id: 'bili-toolkit-settings-host' });
      shadow = host.attachShadow({ mode: 'open' });
      shadow.appendChild(Dom.el('style', { text: UI_CSS }));

      const tabsEl = Dom.el('div', { className: 'tabs' });
      const bodyEl = Dom.el('div', { className: 'body' });
      const backdrop = Dom.el('div', {
        className: 'backdrop',
        onClick(e) { if (e.target === backdrop) backdrop.classList.remove('open'); },
      }, [
        Dom.el('div', { className: 'card' }, [
          Dom.el('div', { className: 'header' }, [
            Dom.el('h3', { className: 'title', text: `Bilibili Toolkit 设置 (v${SCRIPT_VERSION} 零依赖版)` }),
            Dom.el('button', { className: 'close', type: 'button', text: '×', onClick: () => backdrop.classList.remove('open') }),
          ]),
          tabsEl,
          bodyEl,
          Dom.el('div', { className: 'footer', text: '模块开关、画质与评论设置改动后刷新页面生效；倍速与快捷键立即生效' }),
        ]),
      ]);

      GROUPS.forEach((g) => {
        tabsEl.appendChild(Dom.el('button', {
          className: `tab ${g.id === activeGroup ? 'active' : ''}`,
          type: 'button',
          text: g.title,
          dataset: { group: g.id },
          onClick() {
            activeGroup = g.id;
            tabsEl.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.group === activeGroup));
            renderBody(bodyEl);
          },
        }));
      });

      shadow.appendChild(backdrop);
      document.body.appendChild(host);
    }

    return {
      open(group = 'modules') {
        activeGroup = group;
        Dom.onReady(() => {
          ensureMounted();
          const tabsEl = shadow.querySelector('.tabs');
          const bodyEl = shadow.querySelector('.body');
          tabsEl.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.group === activeGroup));
          renderBody(bodyEl);
          shadow.querySelector('.backdrop').classList.add('open');
        });
      },
    };
  })();

  // ============================================================================
  // [SECTION 5: BOOTSTRAP]
  // ============================================================================
  const MODULES = [
    Module_HomeFeedNoLogin,
    Module_AntiPauseAndLogin,
    Module_UnlimitedHighQuality,
    Module_GuestComments,
    Module_CustomPlaybackSpeed,
  ];

  const routeSnapshot = Route.snapshot();
  const context = {
    env: Env,
    route: routeSnapshot,
    routeBus: RouteBus,
    config: Config,
    logger: Logger,
    fetchBus: FetchBus,
    dom: Dom,
    wbi: Wbi,
    openSettings: SettingsUI.open,
  };

  GM_registerMenuCommand('⚙️ 打开 Bilibili 增强套件设置', () => SettingsUI.open('modules'));

  const activeModules = MODULES.filter((mod) => {
    if (!Config.get(`mod_${mod.id}`)) return false;
    if (mod.requireGuest && !Env.isGuest) return false;
    return mod.match(routeSnapshot);
  });

  Logger.info('Bootstrap', 'Active modules:', activeModules.map((m) => m.id));

  for (const mod of activeModules) {
    if (typeof mod.onEarlyInit === 'function') {
      try { mod.onEarlyInit(context); } catch (err) { Logger.error(mod.id, 'onEarlyInit failed:', err); }
    }
  }

  Dom.onReady(() => {
    for (const mod of activeModules) {
      if (typeof mod.onDomReady === 'function') {
        try { mod.onDomReady(context); } catch (err) { Logger.error(mod.id, 'onDomReady failed:', err); }
      }
    }
  });
})();
