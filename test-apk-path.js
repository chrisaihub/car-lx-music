'use strict';
// 模拟车机 APK 的 JS 路径：location.protocol=file: + NativeBridge.httpRequest
// 用本机 Node 代理模拟原生层返回的包装 JSON，验证前端解析链路是否打通
const fs = require('fs');
const vm = require('vm');

const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  fetch: global.fetch,
  location: { protocol: 'file:', search: '' },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/public/lx-runtime.js', 'utf8'), sandbox);

const cbs = (sandbox.__lxHttpCallbacks = {});
sandbox.NativeBridge = {
  httpRequest(method, url, headers, body, timeout, cbId) {
    fetch('http://127.0.0.1:8080/api/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, method, headers: JSON.parse(headers || '{}'), body, timeout: Number(timeout) }),
    })
      .then((r) => r.json())
      .then((d) => { if (cbs[cbId]) cbs[cbId](d); })
      .catch((e) => { if (cbs[cbId]) cbs[cbId]({ ok: false, error: e.message }); });
  },
};

// 宿主 API 不直接暴露 request；用一个空脚本抓取脚本侧 lx 对象
sandbox.LX.loadScript('__capture__.js', 'Object.getPrototypeOf(globalThis).__lxRef = globalThis.lx;');
const lx = sandbox.__lxRef;

function invoke(method, url, headers, body, timeout) {
  return new Promise((resolve) => {
    lx.request(url, { method, headers, body, timeout }, (err, resp, parsed) => {
      resolve(err ? { err: err.message } : { status: resp.statusCode, parsed });
    });
  });
}

(async () => {
  const url = 'https://api.injahow.cn/meting/api/?server=wy&type=url&id=33894312&level=standard';
  const direct = await invoke('GET', url, {}, '', 15000);
  console.log('[1] 原生桥请求（模拟）:', direct.err ? 'FAIL ' + direct.err : 'OK HTTP ' + direct.status + ' body=' + String(JSON.stringify(direct.parsed)).slice(0, 90));

  const srcFile = 'public/sources/溯音音源_v1.js';
  sandbox.LX.loadScript('溯音音源_v1.js', fs.readFileSync(__dirname + '/' + srcFile, 'utf8'));
  await new Promise((r) => setTimeout(r, 500));
  const srcs = sandbox.LX.searchSources();
  console.log('[2] 可搜索来源:', srcs.length);
  if (srcs.length) {
    const r = await new Promise((resolve) => {
      sandbox.LX.invokeRequest(srcs[0].scriptId, srcs[0].platform, 'search', { keyword: '晴天', page: 1, limit: 5 })
        .then((x) => resolve(x), (e) => resolve('ERR ' + e.message));
    });
    console.log('[3] APK 路径搜索:', typeof r === 'string' ? r : (Array.isArray(r) ? r.length + ' 条，首条=' + JSON.stringify(r[0]).slice(0, 110) : JSON.stringify(r).slice(0, 140)));
  }
  process.exit(0);
})();
