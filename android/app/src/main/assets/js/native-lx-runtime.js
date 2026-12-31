/**
 * native-lx-runtime.js —— 原生 APK（QuickJS）版洛雪音源运行时（V3.0.1）
 * ------------------------------------------------------------
 * 与网页版 public/lx-runtime.js 保持同一套 lx 协议：
 *   - EVENT_NAMES / lx.on / lx.send / lx.request / lx.utils / lx.currentScriptInfo
 *   - 每个音源脚本独立作用域（Object.create(global)），按脚本实例化 lx
 *   - 死循环/混淆脚本防护（与 3.0.0 相同的名称黑名单 + 内容特征）
 * 差异：
 *   - 宿主由 WebView 换成 QuickJS：lx.request 通过注入的原生函数 carLxRequest(payloadJson) 同步完成
 *   - 日志通过 carLxLog(level, msg) 回传 Kotlin
 *   - 计时器由宿主在加载结束后调用 __LX_API__.runTimers() 统一泵出
 *
 * 依赖：先加载 lx-utils.js（提供 globalThis.__LX_UTILS__），再加载本文件。
 */
(function (global) {
  'use strict';

  var EVENT_NAMES = {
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

  var scripts = [];
  var loadStat = { total: 0, ok: 0, failed: [] };
  var requestHandlers = [];
  var configHandlers = [];
  var sourceList = [];
  var hostListeners = {};
  var timers = [];
  var timerSeq = 0;

  // ---------- 基础全局垫片（QuickJS 缺失的浏览器/Node 能力） ----------
  if (!global.globalThis) global.globalThis = global;
  if (!global.window) global.window = global;
  if (!global.self) global.self = global;

  function logLine(level, msg) {
    try {
      if (typeof global.carLxLog === 'function') {
        global.carLxLog(level, msg);
        return;
      }
    } catch (e) { /* 忽略 */ }
  }
  function fmtArgs(args) {
    var out = [];
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      if (typeof a === 'string') out.push(a);
      else {
        try { out.push(JSON.stringify(a)); } catch (e) { out.push(String(a)); }
      }
    }
    return out.join(' ');
  }
  if (!global.console) global.console = {};
  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (k) {
    global.console[k] = function () { logLine(k === 'error' ? 'E' : (k === 'warn' ? 'W' : 'I'), fmtArgs(arguments)); };
  });

  if (!global.crypto) global.crypto = {};
  if (!global.crypto.getRandomValues) {
    global.crypto.getRandomValues = function (arr) {
      for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
      return arr;
    };
  }

  if (typeof global.atob !== 'function') {
    var B64C = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    global.atob = function (input) {
      var s = String(input).replace(/[^A-Za-z0-9+/=]/g, '');
      var out = '';
      for (var i = 0; i < s.length; i += 4) {
        var c1 = B64C.indexOf(s.charAt(i));
        var c2 = B64C.indexOf(s.charAt(i + 1));
        var c3 = B64C.indexOf(s.charAt(i + 2));
        var c4 = B64C.indexOf(s.charAt(i + 3));
        out += String.fromCharCode((c1 << 2) | (c2 >> 4));
        if (c3 !== 64 && c3 !== -1) out += String.fromCharCode(((c2 & 15) << 4) | (c3 >> 2));
        if (c4 !== 64 && c4 !== -1) out += String.fromCharCode(((c3 & 3) << 6) | c4);
      }
      return out;
    };
    global.btoa = function (input) {
      var s = String(input);
      var out = '';
      for (var i = 0; i < s.length; i += 3) {
        var a = s.charCodeAt(i);
        var b = s.charCodeAt(i + 1);
        var c = s.charCodeAt(i + 2);
        var hasB = !isNaN(b);
        var hasC = !isNaN(c);
        var n = (a << 16) | ((hasB ? b : 0) << 8) | (hasC ? c : 0);
        out += B64C.charAt((n >> 18) & 63) + B64C.charAt((n >> 12) & 63)
          + (hasB ? B64C.charAt((n >> 6) & 63) : '=') + (hasC ? B64C.charAt(n & 63) : '=');
      }
      return out;
    };
  }

  if (typeof global.TextEncoder !== 'function') {
    global.TextEncoder = function () {};
    global.TextEncoder.prototype.encode = function (str) {
      var s = String(str);
      var bytes = [];
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if (c < 0x80) bytes.push(c);
        else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
          var c2 = s.charCodeAt(++i);
          var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
        } else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
      return new Uint8Array(bytes);
    };
  }
  if (typeof global.TextDecoder !== 'function') {
    global.TextDecoder = function () {};
    global.TextDecoder.prototype.decode = function (buf) {
      var b = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
      var out = '';
      var i = 0;
      while (i < b.length) {
        var c = b[i++];
        if (c < 0x80) out += String.fromCharCode(c);
        else if (c >= 0xc0 && c < 0xe0) out += String.fromCharCode(((c & 31) << 6) | (b[i++] & 63));
        else if (c >= 0xe0 && c < 0xf0) {
          out += String.fromCharCode(((c & 15) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63));
        } else {
          var cp = (((c & 7) << 18) | ((b[i++] & 63) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63)) - 0x10000;
          out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
        }
      }
      return out;
    };
  }
  if (typeof global.queueMicrotask !== 'function') {
    global.queueMicrotask = function (fn) { Promise.resolve().then(fn); };
  }

  // 计时器：宿主在脚本加载完成后调用 runTimers() 泵出（不依赖真实事件循环）
  global.setTimeout = function (fn, ms) {
    timerSeq += 1;
    timers.push({ id: timerSeq, fn: fn, args: Array.prototype.slice.call(arguments, 2), due: 0 });
    return timerSeq;
  };
  global.setInterval = function () { return 0; };
  global.clearTimeout = function () {};
  global.clearInterval = function () {};
  global.runTimers = function () {
    var guard = 0;
    while (timers.length && guard < 500) {
      guard += 1;
      var batch = timers.splice(0, timers.length);
      for (var i = 0; i < batch.length; i++) {
        try {
          if (typeof batch[i].fn === 'function') batch[i].fn.apply(null, batch[i].args || []);
        } catch (e) {
          logLine('W', 'timer error: ' + ((e && e.message) || e));
        }
      }
    }
  };

  // ---------- 原生 HTTP 桥 ----------
  function nativeRequest(payload) {
    var raw = global.carLxRequest(JSON.stringify(payload));
    if (typeof raw !== 'string' || !raw) return { ok: false, error: '原生桥无响应' };
    try { return JSON.parse(raw); } catch (e) { return { ok: false, error: '原生桥返回非 JSON' }; }
  }

  function request(url, options, callback) {
    options = options || {};
    if (typeof callback !== 'function') callback = function () {};
    var method = String(options.method || 'GET').toUpperCase();
    var headers = {};
    var hk = Object.keys(options.headers || {});
    for (var i = 0; i < hk.length; i++) headers[hk[i]] = options.headers[hk[i]];
    var body = options.body;
    if (options.form) {
      body = Object.keys(options.form).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(options.form[k]);
      }).join('&');
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (options.formData) {
      body = JSON.stringify(options.formData);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }
    if (body && typeof body === 'object' && !(body instanceof ArrayBuffer) && !(body instanceof Uint8Array)) {
      body = JSON.stringify(body);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }
    var payload = {
      url: url,
      method: method,
      headers: headers,
      body: body == null ? '' : String(body),
      timeout: options.timeout || 15000,
    };
    var data;
    try {
      data = nativeRequest(payload);
    } catch (e) {
      callback(e, null);
      return;
    }
    if (!data || !data.ok) {
      callback(new Error((data && data.error) || ('HTTP ' + ((data && data.statusCode) || 0))), null);
      return;
    }
    var parsedBody = data.body;
    if (data.body && /json/i.test(data.contentType || '')) {
      try { parsedBody = JSON.parse(data.body); } catch (e) { /* 保留字符串 */ }
    }
    var response = {
      statusCode: data.statusCode,
      statusMessage: data.statusMessage || '',
      headers: data.headers || {},
      body: parsedBody,
    };
    callback(null, response, parsedBody);
  }

  // ---------- 工具：脚本元信息 / lx 实例 ----------
  var UTILS = global.__LX_UTILS__ || null;

  function parseScriptInfo(code) {
    var head = String(code || '').slice(0, 4096);
    var info = { name: '', description: '', version: '', author: '', homepage: '', rawScript: String(code || '') };
    var map = { name: 'name', description: 'description', version: 'version', author: 'author', homepage: 'homepage' };
    head.replace(/^[\s/*!\-]*@([A-Za-z]+)[ \t]+(.+?)\s*$/gm, function (m, key, val) {
      var k = String(key).toLowerCase();
      if (map[k] && !info[map[k]]) info[map[k]] = String(val).trim();
      return m;
    });
    return info;
  }

  function registerSources(scriptId, scriptName, data) {
    var map = data && data.sources ? data.sources : data;
    if (!map || typeof map !== 'object' || Array.isArray(map)) return;
    Object.keys(map).forEach(function (platform) {
      var def = map[platform];
      if (!def || typeof def !== 'object') return;
      if (['update', 'version', 'openDevTools', 'name', 'description'].indexOf(platform) >= 0) return;
      var actions = Array.isArray(def.actions) ? def.actions : [];
      var qualitys = Array.isArray(def.qualitys) ? def.qualitys : ['128k', '320k', 'flac'];
      sourceList.push({
        key: scriptId + ':' + platform,
        scriptId: scriptId,
        scriptName: scriptName,
        platform: platform,
        name: def.name || platform,
        type: def.type || 'music',
        actions: actions,
        qualitys: qualitys,
      });
      if (scripts[scriptId]) scripts[scriptId].registered = true;
    });
  }

  function makeScriptApi(scriptId, scriptName, scriptInfo) {
    return {
      EVENT_NAMES: EVENT_NAMES,
      version: '2.0.0',
      env: 'browser',
      utils: UTILS,
      currentScriptInfo: scriptInfo || { name: scriptName, description: '', version: '' },
      request: request,
      on: function (event, handler) {
        if (event === EVENT_NAMES.request) requestHandlers.push({ scriptId: scriptId, fn: handler });
        else if (event === EVENT_NAMES.showConfigView) configHandlers.push({ scriptId: scriptId, fn: handler });
      },
      send: function (event, data) {
        if (event === EVENT_NAMES.inited) registerSources(scriptId, scriptName, data);
        else if (event === EVENT_NAMES.updateAlert) logLine('I', 'update alert: ' + fmtArgs([data]));
        (hostListeners[event] || []).forEach(function (cb) { try { cb(data); } catch (e) { /* 忽略 */ } });
      },
    };
  }

  // 与网页版 3.0.0 一致的死循环脚本识别规则
  var HANG_SCRIPT_NAMES = [
    'fish-music1.9.0.js',
    'lx-玉宁熙1.2.5.js',
    'xinghai-music-sourcev2.3.20.js',
    '星海音乐源 v3.2.22.js',
    '星海音乐源 v3.2.23.js',
    'lx-music-source V3.0.js',
    '公众号音源2.js',
    'aya音源v1.0.2（QQ无下载）.js',
    'aya音源v1.0.2（QQ无法下载）.js',
    '聚合API接口2.0.js',
  ];

  function detectHang(name, code) {
    var nameKey = String(name || '');
    for (var i = 0; i < HANG_SCRIPT_NAMES.length; i++) {
      if (nameKey.indexOf(HANG_SCRIPT_NAMES[i]) >= 0) return '已知';
    }
    var c = typeof code === 'string' ? code : '';
    if (/jsjiami\.(?:com\.)?v\d/i.test(c) && /while\s*\(\s*!!\[\]\s*&&/.test(c)) return 'jsjiami';
    if (/function\s*\(\s*_0x[0-9a-fA-F]+\s*,\s*_0x[0-9a-fA-F]+\s*\)/.test(c.slice(0, 2048))
      && /while\s*\(\s*!!\[\]\s*&&/.test(c)) return 'obfuscator.io';
    if (/while\s*\(\s*true\s*\)/.test(c) && /rawScript\s*\.\s*repeat/.test(c)) return '防篡改自毁';
    return '';
  }

  function loadScript(name, code) {
    var id = scripts.length;
    scripts.push({ id: id, name: name, code: code, registered: false });
    loadStat.total += 1;

    var hangKind = detectHang(name, code);
    if (hangKind) {
      loadStat.failed.push({
        name: name, error: 'HangRiskObfuscated',
        message: hangKind + ' 脚本在沙箱内会死循环，已跳过加载',
      });
      logLine('W', '跳过会阻塞的脚本（' + hangKind + '）: ' + name);
      return id;
    }

    var scriptInfo = parseScriptInfo(code);
    var scriptLx = makeScriptApi(id, name, scriptInfo);
    var realGlobal = global;
    var scope = Object.create(realGlobal);

    function own(obj, key, val) {
      Object.defineProperty(obj, key, { value: val, writable: true, enumerable: true, configurable: true });
    }
    own(scope, 'lx', scriptLx);
    own(scope, 'env', 'browser');
    own(scope, 'global', scope);
    own(scope, 'name', scriptInfo.name || name);
    own(scope, 'process', {
      env: {}, argv: [], platform: 'browser', version: 'v18.0.0', versions: { node: '18.0.0' },
      nextTick: function (fn) { global.setTimeout(fn, 0); }, browser: true,
    });
    if (UTILS) {
      own(scope, 'Buffer', UTILS.buffer);
      own(scope, 'require', function (mod) {
        var m = String(mod || '').toLowerCase();
        if (m === 'crypto') return UTILS.crypto;
        if (m === 'buffer') return UTILS.buffer;
        throw new Error('该音源依赖 Node 模块「' + mod + '」，运行时暂不支持');
      });
    }

    var prevLxDesc = Object.getOwnPropertyDescriptor(realGlobal, 'lx');
    try {
      Object.defineProperty(realGlobal, 'lx', { value: scriptLx, writable: true, enumerable: false, configurable: true });
      var fn = new Function('globalThis', 'self', 'window', code);
      fn.call(scope, scope, scope, scope);
      loadStat.ok += 1;
    } catch (e) {
      loadStat.failed.push({
        name: name,
        error: (e && e.name) || 'Error',
        message: String((e && e.message) || e),
      });
    } finally {
      try {
        if (prevLxDesc) Object.defineProperty(realGlobal, 'lx', prevLxDesc);
        else delete realGlobal.lx;
      } catch (e2) { /* 忽略 */ }
    }
    return id;
  }

  // 宿主侧取不到源码时登记一条失败，让统计口径保持「索引里的每个脚本都算数」
  function markFailed(name, error, message) {
    var id = scripts.length;
    scripts.push({ id: id, name: name, code: '', registered: false });
    loadStat.total += 1;
    loadStat.failed.push({ name: name, error: error || 'FetchFailed', message: message || '源码拉取失败' });
    return id;
  }

  function getLoadStat() {
    var failedNames = {};
    loadStat.failed.forEach(function (f) { failedNames[f.name] = true; });
    return {
      total: loadStat.total,
      loaded: loadStat.ok,
      registeredScripts: scripts.filter(function (s) { return s.registered; }).length,
      sources: sourceList.length,
      failed: loadStat.failed.slice(0, 30),
      empty: scripts.filter(function (s) { return !s.registered && !failedNames[s.name]; })
        .map(function (s) { return s.name; }).slice(0, 30),
    };
  }

  function runTimers() {
    if (typeof global.runTimers === 'function') global.runTimers();
  }

  global.__LX_API__ = {
    EVENT_NAMES: EVENT_NAMES,
    version: '2.0.0',
    utils: UTILS,
    loadScript: loadScript,
    markFailed: markFailed,
    getLoadStat: getLoadStat,
    runTimers: runTimers,
    getSourceList: function () { return sourceList.slice(); },
    getRequestHandlers: function () { return requestHandlers.slice(); },
  };
  global.LX = global.__LX_API__;
})(globalThis);
