// 原生运行时（QuickJS 沙箱）回归测试：
//   用 quickjs-emscripten（QuickJS 的 WASM 版，与 Android 上的 QuickJS 同引擎语义）
//   加载 android/app/src/main/assets/js 下的原生 runtime，跑真实音源脚本，
//   校验「黑名单跳过 / 执行成功 / 注册来源数」的统计口径。
// 运行：node test/native-runtime.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getQuickJS } from 'quickjs-emscripten';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(ROOT, 'android/app/src/main/assets/js');
const SOURCES = join(ROOT, 'public/sources');

const HANG_NAMES = [
  'fish-music1.9.0.js', 'lx-玉宁熙1.2.5.js', 'xinghai-music-sourcev2.3.20.js',
  '星海音乐源 v3.2.22.js', '星海音乐源 v3.2.23.js', 'lx-music-source V3.0.js', '公众号音源2.js',
  'aya音源v1.0.2（QQ无下载）.js', 'aya音源v1.0.2（QQ无法下载）.js', '聚合API接口2.0.js',
];

// 注意：quickjs-emscripten（WASM）在 Linux CI 上直接 process.exit() 会卡住不退出（实测挂 15 分钟），
// 改用 Node 内部 process.reallyExit() 做硬退出（跳过 exit 钩子/finalizer，POSIX 管道 stdout 为同步写，不丢输出）。
function exitNow(code) {
  if (typeof process.reallyExit === 'function') process.reallyExit(code);
  process.exit(code);
}

const quickjs = await getQuickJS();
const runtime = quickjs.newRuntime();
runtime.setMemoryLimit(512 * 1024 * 1024);
runtime.setMaxStackSize(4 * 1024 * 1024);
const ctx = runtime.newContext();

const logs = [];
const requestCalls = [];

const logFn = ctx.newFunction('carLxLog', (level, msg) => {
  logs.push(`[${ctx.getString(level)}] ${ctx.getString(msg)}`);
});
ctx.setProp(ctx.global, 'carLxLog', logFn);
logFn.dispose();

// 离线桩：与原生 Kotlin 桥返回结构一致（ok/statusCode/contentType/body/headers）
const reqFn = ctx.newFunction('carLxRequest', (payloadHandle) => {
  const payload = JSON.parse(ctx.getString(payloadHandle));
  requestCalls.push(payload.url);
  return ctx.newString(JSON.stringify({
    ok: false, statusCode: 0, statusMessage: '', contentType: '', body: '', headers: {}, error: 'offline-test',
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
  return res.value;
}

try {
  evalCode('globalThis.window = globalThis; globalThis.self = globalThis; globalThis.global = globalThis;', 'boot.js');
  evalCode(readFileSync(join(ASSETS, 'lx-utils.js'), 'utf8'), 'lx-utils.js');
  evalCode(readFileSync(join(ASSETS, 'native-lx-runtime.js'), 'utf8'), 'native-lx-runtime.js');

  const files = readdirSync(SOURCES).filter((f) => f.endsWith('.js')).sort();
  let skipped = 0;
  const skippedNames = [];
  for (const name of files) {
    if (HANG_NAMES.some((n) => name.includes(n))) {
      skipped += 1;
      skippedNames.push(name);
      continue;
    }
    const code = readFileSync(join(SOURCES, name), 'utf8');
    const nameVal = ctx.newString(name);
    ctx.setProp(ctx.global, '__carLxName', nameVal);
    nameVal.dispose();
    const codeVal = ctx.newString(code);
    ctx.setProp(ctx.global, '__carLxCode', codeVal);
    codeVal.dispose();
    try {
      evalCode('__LX_API__.loadScript(__carLxName, __carLxCode);', 'load:' + name);
    } catch (e) {
      console.log(`  load throw: ${name}: ${e.message}`);
    }
  }

  evalCode('__LX_API__.runTimers(); __LX_API__.runTimers();', 'timers.js');
  const statHandle = evalCode('JSON.stringify(__LX_API__.getLoadStat());', 'stat.js');
  const stat = JSON.parse(ctx.dump(statHandle));
  statHandle.dispose();

  console.log('== 原生 QuickJS 运行时加载结果 ==');
  console.log(`索引脚本 ${files.length} 个（Kotlin 预跳过黑名单 ${skipped} 个：${skippedNames.join(' / ')}）`);
  console.log(`沙箱内统计：total=${stat.total} loaded=${stat.loaded} registeredScripts=${stat.registeredScripts} sources=${stat.sources} failed=${stat.failed.length} empty=${stat.empty.length}`);
  console.log(`原生日志 ${logs.length} 条；样例请求 ${requestCalls.length} 次`);
  if (stat.failed.length) {
    console.log('失败明细（前 12 条）：');
    stat.failed.slice(0, 12).forEach((f) => console.log(`  - ${f.name} [${f.error}] ${String(f.message).slice(0, 100)}`));
  }
  if (stat.empty.length) {
    console.log('执行成功但未注册来源：' + stat.empty.join(' / '));
  }

  // 断言阈值：至少 150 个来源、至少 30 个脚本注册成功（当前基线见 PRD：约 200 来源）
  const ok = stat.sources >= 150 && stat.registeredScripts >= 30;
  console.log(ok ? 'PASS: 原生沙箱可用' : 'FAIL: 可用来源/注册脚本数低于阈值');
  // 直接退出：quickjs-emscripten 的 wasm 版在还有引用未释放时 dispose 会断言失败，不影响结果
  exitNow(ok ? 0 : 1);
} catch (e) {
  console.error('native-runtime test error:', e);
  exitNow(2);
}
