// 真网联调（不计入 CI）：用 quickjs-emscripten + 系统 curl 模拟原生桥，
// 加载真实音源脚本 → 并发搜索「晴天」→ 对命中歌曲取 musicUrl（320k/128k 降级）→ 探测音频地址可用。
// 运行：node test/native-live.mjs
import { readFileSync, readdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { getQuickJS } from 'quickjs-emscripten';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(ROOT, 'android/app/src/main/assets/js');
const SOURCES = join(ROOT, 'public/sources');
const TMP = mkdtempSync(join(tmpdir(), 'carlx-live-'));

const HANG = [
  'fish-music1.9.0.js', 'lx-玉宁熙1.2.5.js', 'xinghai-music-sourcev2.3.20.js',
  '星海音乐源 v3.2.22.js', '星海音乐源 v3.2.23.js', 'lx-music-source V3.0.js', '公众号音源2.js',
  'aya音源v1.0.2（QQ无下载）.js', 'aya音源v1.0.2（QQ无法下载）.js', '聚合API接口2.0.js',
];

let seq = 0;
function curlFetch(payload) {
  const url = String(payload.url || '');
  const method = String(payload.method || 'GET').toUpperCase();
  const timeoutSec = Math.min(25, Math.max(3, Math.ceil((Number(payload.timeout) || 15000) / 1000) + 2));
  const hdrFile = join(TMP, `h${seq}.txt`);
  const bodyFile = join(TMP, `b${seq}.tmp`);
  seq += 1;
  const args = ['-sS', '-L', '--max-time', String(timeoutSec), '-D', hdrFile, '-o', bodyFile, '-w', '%{http_code}\t%{content_type}', '-X', method];
  args.push('-A', 'CarLXMusic-Native/3.0.2 (Android; car-lx-music)');
  const headers = payload.headers || {};
  for (const k of Object.keys(headers)) args.push('-H', `${k}: ${headers[k]}`);
  if (payload.body && method !== 'GET' && method !== 'HEAD') {
    writeFileSync(bodyFile + '.in', String(payload.body));
    args.push('--data-binary', '@' + bodyFile + '.in');
  }
  args.push(url);
  let out = '';
  let ok = false;
  let err = '';
  try {
    out = execFileSync('curl', args, { encoding: 'utf8', timeout: (timeoutSec + 3) * 1000 });
    ok = true;
  } catch (e) {
    err = (e && e.message ? e.message : String(e)).slice(0, 160);
  }
  let body = '';
  try { body = readFileSync(bodyFile, 'utf8'); } catch (_) {}
  const parts = String(out || '').split('\t');
  const statusCode = ok ? parseInt(parts[0], 10) || 0 : 0;
  const contentType = ok ? (parts[1] || '') : '';
  const okFlag = ok && statusCode >= 200 && statusCode < 400;
  return JSON.stringify({
    ok: okFlag, statusCode, statusMessage: '', contentType, body: ok ? body : '',
    headers: {}, error: okFlag ? '' : (err || ('HTTP ' + statusCode)),
  });
}

const quickjs = await getQuickJS();
const runtime = quickjs.newRuntime();
runtime.setMemoryLimit(512 * 1024 * 1024);
const ctx = runtime.newContext();

const logFn = ctx.newFunction('carLxLog', () => { });
ctx.setProp(ctx.global, 'carLxLog', logFn);
logFn.dispose();

const reqFn = ctx.newFunction('carLxRequest', (h) => {
  const payload = JSON.parse(ctx.getString(h));
  const res = curlFetch(payload);
  const str = ctx.newString(res);
  return str;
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

function beginAndTake(beginCode) {
  evalCode('globalThis.__carLxResult = null; globalThis.__carLxErr = null;', 'reset.js');
  evalCode(beginCode, 'begin.js');
  for (let i = 0; i < 400; i++) {
    runtime.executePendingJobs();
    const r = evalCode('globalThis.__carLxResult == null ? null : String(globalThis.__carLxResult)', 'peek.js');
    const e = evalCode('globalThis.__carLxErr == null ? null : String(globalThis.__carLxErr)', 'peek.js');
    if (r != null || e != null) break;
  }
  return JSON.parse(evalCode('__LX_API__.takeResult()', 'take.js'));
}

// 只挑一批已知可用概率较高的脚本来测（避免全部 40+ 源长时间联调）
const PICK = [
  '小熊猫v1.1.1.js', '墨澜音乐源v2.4.0.js', '墨澜音乐源v2.3.8.js', '念心音源 v1.0.2.js',
  '稳定版音源 v1.0.3.js', '收集の聚合接口.js', '梓澄公益音源二代v1.2.3.4.5.js',
  'HYWmusic_公益版V1.2.0.js', '溯音音源_v1.js', '非常刀 v5.js',
];

evalCode('globalThis.window = globalThis; globalThis.self = globalThis; globalThis.global = globalThis;', 'boot.js');
evalCode(readFileSync(join(ASSETS, 'lx-utils.js'), 'utf8'), 'lx-utils.js');
evalCode(readFileSync(join(ASSETS, 'native-lx-runtime.js'), 'utf8'), 'native-lx-runtime.js');

const files = readdirSync(SOURCES).filter((f) => f.endsWith('.js')).sort();
for (const name of files) {
  if (HANG.some((n) => name.includes(n))) continue;
  const code = readFileSync(join(SOURCES, name), 'utf8');
  evalCode(`__LX_API__.loadScript(${JSON.stringify(name)}, ${JSON.stringify(code)});`, 'load');
}
evalCode('__LX_API__.runTimers(); __LX_API__.runTimers();', 'timers.js');

const all = JSON.parse(evalCode('JSON.stringify(__LX_API__.getSourceList())', 'list.js'));
const targets = all.filter((s) => s.actions.includes('search') || s.actions.includes('musicSearch'))
  .filter((s) => PICK.some((p) => s.scriptName === p || s.scriptName.startsWith(p.replace(/\.js$/, ''))));
console.log(`候选脚本 ${PICK.length} 个 → 命中可搜索来源 ${targets.length} 个`);

const batch = beginAndTake(`__LX_API__.beginSearch(${JSON.stringify(JSON.stringify(targets.map((s) => ({ key: s.key, scriptId: s.scriptId, platform: s.platform, actions: s.actions }))))}, '晴天', 25)`);
let best = null;
for (const r of batch) {
  const src = targets.find((s) => s.key === r.key);
  const n = r.ok && Array.isArray(r.list) ? r.list.length : 0;
  console.log(`  ${r.ok && n > 0 ? '✓' : '✗'} ${(src?.name || r.key).padEnd(18)} ${r.ok ? `${r.ms}ms  ${n} 条` : String(r.error).slice(0, 60)}`);
  if (!best && r.ok && n > 0) best = { r, src };
}
if (!best) {
  console.log('FAIL: 没有音源返回搜索结果（可能网络或接口均失效）');
  process.exit(1);
}
const item = best.r.list[0];
console.log(`\n命中示例：${item.name} - ${item.singer}（来自 ${best.src.name} / ${best.src.scriptName}）`);

let url = null;
for (const q of ['320k', '128k']) {
  const info = JSON.stringify({ musicInfo: item, type: q });
  const res = beginAndTake(`__LX_API__.beginInvoke(${best.src.scriptId}, ${JSON.stringify(best.src.platform)}, 'musicUrl', ${JSON.stringify(info)})`);
  console.log(`  musicUrl(${q}) → ${res.ok ? String(res.data).slice(0, 100) : 'FAIL ' + res.error}`);
  if (res.ok && typeof res.data === 'string' && /^https?:\/\//i.test(res.data)) { url = res.data.replace(/^http:\/\//i, 'https://'); break; }
}
if (!url) {
  console.log('FAIL: 命中歌曲未能取到 musicUrl');
  process.exit(1);
}

// 用 curl 探测音频地址（Range 前 1KB）
const probe = curlFetch({ url, method: 'GET', headers: { Range: 'bytes=0-1023' }, timeout: 15000 });
const p = JSON.parse(probe);
console.log(`  音频探测：ok=${p.ok} status=${p.statusCode} contentType=${p.contentType} bodyBytes=${p.body.length}`);
const pass = p.ok && p.statusCode === 206 || (p.ok && p.statusCode === 200);
console.log(pass ? '\nPASS: 真网联调（搜索 + 取链 + 音频可访问）通过' : '\nFAIL: 音频地址探测未通过');
process.exit(pass ? 0 : 1);
