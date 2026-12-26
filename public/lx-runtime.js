/**
 * lx-runtime.js — 洛雪音乐源(LX Music Source)运行时
 *
 * 实现音源脚本所需的 globalThis.lx 沙箱：
 *   - EVENT_NAMES / version
 *   - request(url, options, callback)  —— 通过后端 /api/proxy 转发，规避浏览器跨域
 *   - on(event, handler)               —— 脚本注册事件处理器（request / showConfigView）
 *   - send(event, data)                —— 脚本向宿主发送事件（inited / updateAlert）
 *
 * 每个音源脚本在独立 function 作用域中执行，通过「按脚本实例化的 lx 对象」
 * 精确追踪某个脚本注册了哪些音源（source），从而在播放/取歌词时正确回路由。
 */
(function (global) {
  'use strict';

  // APK 车机环境（WebView file://）通过原生拦截域名转发请求；Web 环境走同源 Node 服务器
  const IS_APK = (typeof location !== 'undefined' && location.protocol === 'file:');
  const PROXY_BASE = IS_APK ? 'https://lx-local-proxy' : '';

  // 音源脚本可能引用的事件名（含扩展，覆盖绝大多数来源）
  const EVENT_NAMES = {
    request: 'request',
    inited: 'inited',
    updateAlert: 'updateAlert',
    showConfigView: 'showConfigView',
    updateMediaLists: 'updateMediaLists',
    refreshMusicUrl: 'refreshMusicUrl',
    setMediaInfo: 'setMediaInfo',
    setStatus: 'setStatus',
    log: 'log',
    navigate: 'navigate',
  };

  const scripts = [];           // 已加载脚本元信息
  // v2.0.2 音源加载统计：加载失败不再只写 console.error，
  // 而是可被诊断报告读取并上报云端，解决「网络全绿但搜不到歌」无从定位的问题。
  const loadStat = { total: 0, ok: 0, failed: [] };
  let cbSeq = 0;                // APK 原生桥回调编号
  const requestHandlers = [];   // { scriptId, fn }
  const configHandlers = [];    // { scriptId, fn }
  const sourceList = [];        // 扁平化音源列表
  const hostListeners = {};     // 宿主侧监听 send 事件的回调

  // ---------- request：转发到后端代理 ----------
  function request(url, options, callback) {
    options = options || {};
    const method = (options.method || 'GET').toUpperCase();
    const headers = Object.assign({}, options.headers || {});
    let body = options.body;

    if (options.form) {
      body = Object.keys(options.form)
        .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(options.form[k]))
        .join('&');
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (options.formData) {
      const boundary = '----lx' + Math.random().toString(36).slice(2);
      const parts = [];
      Object.keys(options.formData).forEach((k) => {
        parts.push('--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + options.formData[k] + '\r\n');
      });
      parts.push('--' + boundary + '--\r\n');
      body = parts.join('');
      headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary;
    }

    if (body && typeof body === 'object' && !(body instanceof ArrayBuffer)) {
      body = JSON.stringify(body);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }

    const payload = {
      url: url,
      method: method,
      headers: headers,
      body: body == null ? '' : String(body),
      timeout: options.timeout || 15000,
    };

    const handleData = (data) => {
      if (!data.ok) {
        callback(new Error(data.error || ('HTTP ' + data.statusCode)), null);
        return;
      }
      let parsedBody = data.body;
      // 自动把 JSON 响应解析为对象，兼容 `r.body.code` 与 `JSON.parse(r.body)` 两种写法
      if (data.body && /json/i.test(data.contentType || '')) {
        try { parsedBody = JSON.parse(data.body); } catch (e) { /* 保持字符串 */ }
      }
      const response = {
        statusCode: data.statusCode,
        statusMessage: data.statusMessage,
        headers: data.headers || {},
        body: parsedBody,
      };
      // 兼容三种回调签名：(err,resp)、(err,resp,body)
      callback(null, response, parsedBody);
    };

    if (IS_APK && window.NativeBridge && window.NativeBridge.httpRequest) {
      // APK：走原生 JS Bridge（无 CORS、无 URL 长度限制，支持 HTTP 代理）
      // 原生层返回与 Node /api/proxy 相同的包装 JSON，共用 handleData
      const cbId = 'lx' + (++cbSeq) + '_' + Math.random().toString(36).slice(2, 6);
      const cbs = (window.__lxHttpCallbacks = window.__lxHttpCallbacks || {});
      // v2.0.1：必须自带超时兜底。老车机上原生 HttpURLConnection 可能卡死或回调丢失，
      // 一旦回调不来，音源脚本的请求会永久挂起，搜索就永远停在「正在搜索…」。
      let done = false;
      let timer = null;
      const timeoutMs = (Number(payload.timeout) > 0 ? Number(payload.timeout) : 15000) + 3000;
      const finish = (data) => {
        if (done) return;
        done = true;
        delete cbs[cbId];
        if (timer) clearTimeout(timer);
        handleData(data && typeof data === 'object' ? data : { ok: false, error: '空响应（原生未返回数据）' });
      };
      cbs[cbId] = finish;
      timer = setTimeout(() => {
        if (done) return;
        done = true;
        delete cbs[cbId];
        callback(new Error('请求超时（' + Math.round(timeoutMs / 1000) + 's 无响应）：' + payload.url), null);
      }, timeoutMs);
      try {
        window.NativeBridge.httpRequest(payload.method, payload.url,
          JSON.stringify(payload.headers), payload.body, String(payload.timeout), cbId);
      } catch (e) {
        done = true;
        delete cbs[cbId];
        if (timer) clearTimeout(timer);
        callback(e, null);
      }
    } else if (IS_APK) {
      // 旧 APK 兜底：GET 传参走原生 WebView 拦截（lx-local-proxy）
      const q = '?url=' + encodeURIComponent(payload.url)
        + '&method=' + encodeURIComponent(payload.method)
        + '&headers=' + encodeURIComponent(JSON.stringify(payload.headers))
        + '&body=' + encodeURIComponent(payload.body)
        + '&timeout=' + payload.timeout;
      fetch(PROXY_BASE + '/api/proxy' + q)
        .then((r) => r.json())
        .then(handleData)
        .catch((e) => callback(e, null));
    } else {
      fetch('/api/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
        .then((r) => r.json())
        .then(handleData)
        .catch((e) => callback(e, null));
    }
  }

  // ---------- 按脚本实例化 lx 对象 ----------
  // v2.0.7：补齐桌面版运行时才有的 utils / currentScriptInfo。
  // 车机诊断显示 9 个脚本一加载就崩，报 `Cannot read property 'crypto'/'buffer'/'name' of undefined`，
  // 因为它们直接解构 globalThis.lx.utils.crypto（md5/aesEncrypt/rsaEncrypt/randomBytes）与
  // globalThis.lx.currentScriptInfo（name/description，部分脚本用它做防改名校验）。
  const UTILS = global.__LX_UTILS__ || null;

  // 从脚本文档注释里取 @name/@description 等元信息（洛雪脚本头部的通用写法）
  function parseScriptInfo(code) {
    const head = String(code || '').slice(0, 4096);
    const info = { name: '', description: '', version: '', author: '', homepage: '', rawScript: String(code || '') };
    const map = { name: 'name', description: 'description', version: 'version', author: 'author', homepage: 'homepage' };
    head.replace(/^[\s/*!\-]*@([A-Za-z]+)[ \t]+(.+?)\s*$/gm, (m, key, val) => {
      const k = String(key).toLowerCase();
      if (map[k] && !info[map[k]]) info[map[k]] = String(val).trim();
      return m;
    });
    return info;
  }

  function makeScriptApi(scriptId, scriptName, scriptInfo) {
    return {
      EVENT_NAMES,
      version: '2.0.0',
      env: 'browser',
      utils: UTILS,
      currentScriptInfo: scriptInfo || { name: scriptName, description: '', version: '' },
      request,
      on: function (event, handler) {
        if (event === EVENT_NAMES.request) {
          requestHandlers.push({ scriptId: scriptId, fn: handler });
        } else if (event === EVENT_NAMES.showConfigView) {
          configHandlers.push({ scriptId: scriptId, fn: handler });
        }
      },
      send: function (event, data) {
        if (event === EVENT_NAMES.inited) {
          registerSources(scriptId, scriptName, data);
        } else if (event === EVENT_NAMES.updateAlert) {
          console.log('[lx] update alert:', data);
        }
        (hostListeners[event] || []).forEach((cb) => { try { cb(data); } catch (e) {} });
      },
    };
  }

  function registerSources(scriptId, scriptName, data) {
    let map = data && data.sources ? data.sources : data;
    if (!map || typeof map !== 'object' || Array.isArray(map)) return;
    Object.keys(map).forEach((platform) => {
      const def = map[platform];
      if (!def || typeof def !== 'object') return;
      // 过滤非音源的元信息键
      if (['update', 'version', 'openDevTools', 'name', 'description'].includes(platform)) return;
      const actions = Array.isArray(def.actions) ? def.actions : [];
      const qualitys = Array.isArray(def.qualitys) ? def.qualitys : ['128k', '320k', 'flac'];
      sourceList.push({
        key: scriptId + ':' + platform,
        scriptId: scriptId,
        scriptName: scriptName,
        platform: platform,
        name: def.name || platform,
        type: def.type || 'music',
        actions: actions,
        qualitys: qualitys,
        def: def,
      });
      if (scripts[scriptId]) scripts[scriptId].registered = true;
    });
  }

  // ---------- 加载音源脚本 ----------
  function loadScript(name, code) {
    const id = scripts.length;
    scripts.push({ id: id, name: name, code: code, registered: false });
    loadStat.total++;
    const realGlobal = (typeof window !== 'undefined') ? window : globalThis;
    const scriptInfo = parseScriptInfo(code);
    const scriptLx = makeScriptApi(id, name, scriptInfo);

    // 每个脚本使用独立的 globalThis/window/self 作用域对象：
    //   - 拥有自己的 lx（send/on/request 已按脚本闭包绑定，异步回调也能正确归属）
    //   - 其余全局（console/crypto/JSON/setTimeout/document 等）通过原型链回落到真实全局
    const scope = Object.create(realGlobal);
    scope.lx = scriptLx;
    scope.env = 'browser';
    // v2.0.7：部分脚本按 Node 习惯访问这些全局，缺失时同样会整脚本抛错
    scope.global = scope;
    scope.name = scriptInfo.name || name;
    scope.process = scope.process || {
      env: {}, argv: [], platform: 'browser', version: 'v18.0.0', versions: { node: '18.0.0' },
      nextTick: function (fn) { setTimeout(fn, 0); },
      browser: true,
    };
    if (UTILS) {
      scope.Buffer = scope.Buffer || UTILS.buffer;
      scope.require = function (mod) {
        const m = String(mod || '').toLowerCase();
        if (m === 'crypto') return UTILS.crypto;
        if (m === 'buffer') return UTILS.buffer;
        throw new Error('该音源依赖 Node 模块「' + mod + '」，车机运行时不支持');
      };
    }

    // 关键：脚本里对裸 `lx` 的引用走真实全局，只有 `globalThis.lx` 才取到我们传的 scope。
    // 因此执行期间把 window.lx 指向本脚本实例，执行完立刻还原宿主 API，
    // 否则脚本拿到的 lx 没有 utils/currentScriptInfo，会直接抛 undefined。
    const prevLx = realGlobal.lx;
    try {
      realGlobal.lx = scriptLx;
      const fn = new Function('globalThis', 'self', 'window', code);
      fn.call(scope, scope, scope, scope);
      loadStat.ok++;
    } catch (e) {
      // 记录下来：老内核（如 Chrome < 80）不支持 ?. / ?? 时会在这里抛 SyntaxError，
      // 表现为整脚本失效、音源一个都不注册，而通用网络自检全程正常。
      const errName = (e && e.name) || 'Error';
      const errMsg = (e && e.message) || String(e);
      loadStat.failed.push({ name: name, error: errName, message: errMsg });
      console.error('[lx] 脚本加载失败:', name, errName, errMsg);
    } finally {
      realGlobal.lx = prevLx;
    }
    return id;
  }

  // 音源加载统计快照（供诊断报告 / 上报使用）
  function getLoadStat() {
    const failedNames = {};
    loadStat.failed.forEach((f) => { failedNames[f.name] = true; });
    return {
      total: loadStat.total,
      loaded: loadStat.ok,
      registeredScripts: scripts.filter((s) => s.registered).length,
      sources: sourceList.length,
      failed: loadStat.failed.slice(0, 20),
      // 脚本本身没抛错，但一个音源都没注册——多为脚本内部逻辑/版本校验不通过
      empty: scripts.filter((s) => !s.registered && !failedNames[s.name]).map((s) => s.name).slice(0, 20),
    };
  }

  // ---------- 调用某脚本的 request 处理器 ----------
  function invokeRequest(scriptId, source, action, info) {
    const handler = requestHandlers.find((h) => h.scriptId === scriptId);
    if (!handler) return Promise.reject(new Error('该音源未注册请求处理器'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, result) => {
        if (settled) return;
        settled = true;
        err ? reject(err) : resolve(result);
      };
      try {
        if (handler.fn.length >= 2) {
          // 回调风格
          handler.fn({ source: source, action: action, info: info }, done);
        } else {
          const ret = handler.fn({ source: source, action: action, info: info });
          if (ret && typeof ret.then === 'function') {
            ret.then((r) => done(null, r), (e) => done(e));
          } else {
            done(null, ret);
          }
        }
      } catch (e) {
        done(e);
      }
      setTimeout(() => { if (!settled) { settled = true; reject(new Error('请求超时')); } }, 25000);
    });
  }

  // ---------- 宿主 API ----------
  const api = {
    EVENT_NAMES,
    version: '2.0.0',
    utils: UTILS,
    loadScript,
    getLoadStat,
    getScripts: () => scripts.slice(),
    getSourceList: () => sourceList.slice(),
    findSource: (key) => sourceList.find((s) => s.key === key),
    searchSources: () => sourceList.filter((s) => s.actions.includes('search') || s.actions.includes('musicSearch')),
    hasLyric: (key) => { const s = sourceList.find((x) => x.key === key); return !!s && s.actions.includes('lyric'); },
    hasPic: (key) => { const s = sourceList.find((x) => x.key === key); return !!s && s.actions.includes('pic'); },
    invokeRequest,
    onEvent: (event, cb) => {
      (hostListeners[event] = hostListeners[event] || []).push(cb);
    },
  };

  global.__LX_API__ = api;
  global.LX = api;
})(typeof window !== 'undefined' ? window : globalThis);
