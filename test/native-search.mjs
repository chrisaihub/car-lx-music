// 原生运行时 V3.0.2 搜索/取链协议回归：
//   用 quickjs-emscripten（与 Android 端同引擎）加载 assets/js/native-lx-runtime.js，
//   注入假音源脚本（async handler + callback handler + 失败源），验证：
//     - async/await + lx.request(Promise 回调) 能被驱动
//     - __LX_API__.beginSearch / takeResult 的批量并发搜索协议
//     - __LX_API__.beginInvoke / takeResult 的 musicUrl 取链（含音质参数）
//     - 未注册 handler 的源返回 ok:false 而非卡死
// 运行：node test/native-search.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getQuickJS } from 'quickjs-emscripten';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(ROOT, 'android/app/src/main/assets/js');

// 同 native-runtime.mjs：Linux CI 上 quickjs-emscripten 调 process.exit() 会挂住，硬退出规避
function exitNow(code) {
  if (typeof process.reallyExit === 'function') process.reallyExit(code);
  process.exit(code);
}

const quickjs = await getQuickJS();
const runtime = quickjs.newRuntime();
runtime.setMemoryLimit(256 * 1024 * 1024);
const ctx = runtime.newContext();

const logs = [];
const requests = [];

function setGlobalStr(name, val) {
  const h = ctx.newString(val);
  ctx.setProp(ctx.global, name, h);
  h.dispose();
}

const logFn = ctx.newFunction('carLxLog', (level, msg) => {
  logs.push(`[${ctx.getString(level)}] ${ctx.getString(msg)}`);
});
ctx.setProp(ctx.global, 'carLxLog', logFn);
logFn.dispose();

// 同步返回 JSON 字符串（与本体兼容：native runtime 同时支持同步字符串 / Promise 两种桥返回）
const reqFn = ctx.newFunction('carLxRequest', (payloadHandle) => {
  const payload = JSON.parse(ctx.getString(payloadHandle));
  requests.push(payload);
  const u = String(payload.url || '');
  let body = {};
  if (u.includes('/search')) {
    body = { list: [
      { name: '晴天', singer: '周杰伦', albumName: '叶惠美', interval: '04:29', meta: { songId: '186016', platform: 'kuwo' } },
      { name: '晴天 (Live)', singer: '周杰伦', interval: '04:30' },
    ] };
  } else if (u.includes('/empty')) {
    body = { list: [] };
  }
  return ctx.newString(JSON.stringify({
    ok: true, statusCode: 200, statusMessage: 'OK', contentType: 'application/json',
    body: JSON.stringify(body), headers: {},
  }));
});
ctx.setProp(ctx.global, 'carLxRequest', reqFn);
reqFn.dispose();

function evalCode(code, filename) {
  const res = ctx.evalCode(code, filename);
  if (res.error) {
    const err = ctx.dump(res.error);
    res.error.dispose();
    throw new Error(`eval failed (${filename}): ${JSON.stringify(err)}`);
  }
  const v = res.value;
  const out = ctx.dump(v);
  v.dispose();
  return out;
}

function pump(untilFn, maxRounds = 200) {
  for (let i = 0; i < maxRounds; i++) {
    runtime.executePendingJobs();
    if (untilFn()) return true;
  }
  return false;
}

function beginAndTake(beginCode, label) {
  evalCode('globalThis.__carLxResult = null; globalThis.__carLxErr = null;', 'reset.js');
  evalCode(beginCode, label + '.js');
  const ok = pump(() => {
    const r = evalCode('globalThis.__carLxResult == null ? null : String(globalThis.__carLxResult)', 'peek.js');
    const e = evalCode('globalThis.__carLxErr == null ? null : String(globalThis.__carLxErr)', 'peek.js');
    return r != null || e != null;
  });
  if (!ok) throw new Error(label + ': 异步任务未在限定轮次内完成');
  const out = evalCode('__LX_API__.takeResult()', 'take.js');
  return JSON.parse(out);
}

let failed = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}: ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failed++;
}

try {
  evalCode('globalThis.window = globalThis; globalThis.self = globalThis; globalThis.global = globalThis;', 'boot.js');
  evalCode(readFileSync(join(ASSETS, 'lx-utils.js'), 'utf8'), 'lx-utils.js');
  evalCode(readFileSync(join(ASSETS, 'native-lx-runtime.js'), 'utf8'), 'native-lx-runtime.js');

  // 假音源 1：async handler + await lx.request（Promise 化）
  // 与真实脚本一致：顶层从 globalThis.lx 解构出 on/send/request 等（闭包捕获）
  const asyncSource = `
    const { EVENT_NAMES, on, send, request: lxRequest } = globalThis.lx;
    on(EVENT_NAMES.request, async function (ev) {
      if (ev.action === 'search') {
        const r = await new Promise(function (resolve, reject) {
          lxRequest('https://fake.local/search?kw=' + encodeURIComponent(ev.info.keyword), {}, function (err, resp, body) {
            if (err) reject(err); else resolve(resp);
          });
        });
        return { list: r.body.list };
      }
      if (ev.action === 'musicUrl') {
        return 'http://fake.audio/' + ev.source + '-' + ev.info.type + '.mp3';
      }
      throw new Error('unsupported action ' + ev.action);
    });
    send(EVENT_NAMES.inited, { sources: { kw: { name: '酷我(测试)', type: 'music', actions: ['search', 'musicUrl'], qualitys: ['128k', '320k', 'flac'] } } });
  `;
  // 假音源 2：callback 风格 handler，返回空列表
  const cbSource = `
    const { EVENT_NAMES, on, send, request: lxRequest } = globalThis.lx;
    on(EVENT_NAMES.request, function (ev, cb) {
      lxRequest('https://fake.local/empty', {}, function (err, resp, body) {
        if (err) return cb(err);
        cb(null, body);
      });
    });
    send(EVENT_NAMES.inited, { sources: { kg: { name: '酷狗(测试)', type: 'music', actions: ['search', 'musicUrl'], qualitys: ['128k'] } } });
  `;
  // 假音源 3：没有注册 request handler 的源
  const noHandlerSource = `
    globalThis.lx.send(globalThis.lx.EVENT_NAMES.inited, { sources: { mg: { name: '无处理器(测试)', type: 'music', actions: ['search'] } } });
  `;
  evalCode(`__LX_API__.loadScript('AsyncSource.js', ${JSON.stringify(asyncSource)});`, 'load1.js');
  evalCode(`__LX_API__.loadScript('CbSource.js', ${JSON.stringify(cbSource)});`, 'load2.js');
  evalCode(`__LX_API__.loadScript('NoHandler.js', ${JSON.stringify(noHandlerSource)});`, 'load3.js');

  const sources = JSON.parse(evalCode('JSON.stringify(__LX_API__.getSourceList())', 'list.js'));
  check('音源注册', sources.length === 3, `sources=${sources.map((s) => s.key).join(',')}`);

  // 批量搜索（3 个源并发，其中一个会失败）
  const reqSources = [
    { key: '0:kw', scriptId: 0, platform: 'kw', actions: ['search'] },
    { key: '1:kg', scriptId: 1, platform: 'kg', actions: ['search'] },
    { key: '2:mg', scriptId: 2, platform: 'mg', actions: ['search'] },
  ];
  const batch = beginAndTake(`__LX_API__.beginSearch(${JSON.stringify(JSON.stringify(reqSources))}, '晴天', 25)`, 'searchMany');
  check('searchMany 返回 3 项', Array.isArray(batch) && batch.length === 3, `len=${batch.length}`);
  const kw = batch.find((x) => x.key === '0:kw');
  check('async 源搜索命中', kw && kw.ok && kw.list.length === 2, kw ? `ok=${kw.ok} n=${kw.list ? kw.list.length : 0}` : 'missing');
  const kg = batch.find((x) => x.key === '1:kg');
  check('callback 源返回空列表', kg && kg.ok && Array.isArray(kg.list) && kg.list.length === 0);
  const mg = batch.find((x) => x.key === '2:mg');
  check('无 handler 源返回 ok:false（不卡死）', mg && mg.ok === false && /未注册/.test(mg.error || ''), mg ? mg.error : '');

  // 取链：musicUrl（选 320k）
  const info = JSON.stringify({ musicInfo: { name: '晴天', singer: '周杰伦' }, type: '320k' });
  const m1 = beginAndTake(`__LX_API__.beginInvoke(0, 'kw', 'musicUrl', ${JSON.stringify(info)})`, 'musicUrl');
  check('async 源取链 320k', m1.ok === true && m1.data === 'http://fake.audio/kw-320k.mp3', JSON.stringify(m1));

  // 取链：musicUrl（降级 128k）
  const info2 = JSON.stringify({ musicInfo: { name: '晴天', singer: '周杰伦' }, type: '128k' });
  const m2 = beginAndTake(`__LX_API__.beginInvoke(0, 'kw', 'musicUrl', ${JSON.stringify(info2)})`, 'musicUrl128');
  check('async 源取链 128k', m2.ok === true && m2.data === 'http://fake.audio/kw-128k.mp3', JSON.stringify(m2));

  // 取链：不支持的 action → ok:false + error
  const m3 = beginAndTake(`__LX_API__.beginInvoke(0, 'kw', 'lyric', ${JSON.stringify(info)})`, 'lyric');
  check('不支持 action 返回 ok:false', m3.ok === false && String(m3.error).includes('unsupported action'), JSON.stringify(m3));

  // 取链：无 handler 源 → ok:false
  const m4 = beginAndTake(`__LX_API__.beginInvoke(2, 'mg', 'musicUrl', ${JSON.stringify(info)})`, 'nohandler');
  check('无 handler 源取链 ok:false', m4.ok === false && /未注册/.test(String(m4.error)), JSON.stringify(m4));

  // 工具：normalizeSearchList 兼容多种结构
  const norm = JSON.parse(evalCode(`JSON.stringify([
    __LX_API__.normalizeSearchList([{a:1}]).length,
    __LX_API__.normalizeSearchList({data:{list:[{a:1},{a:2}]}}).length,
    __LX_API__.normalizeSearchList({result:[{a:1}]}).length,
    __LX_API__.normalizeSearchList(null).length
  ])`, 'norm.js'));
  check('normalizeSearchList 结构兼容', JSON.stringify(norm) === '[1,2,1,0]', JSON.stringify(norm));

  check('请求走了原生桥', requests.length >= 2, `requests=${requests.length}`);
  console.log(`\n原生日志 ${logs.length} 条`);
  console.log(failed === 0 ? '\nPASS: 原生搜索/取链协议测试全部通过' : `\nFAIL: ${failed} 项未通过`);
  exitNow(failed === 0 ? 0 : 1);
} catch (e) {
  console.error('native-search test error:', e);
  exitNow(2);
}
