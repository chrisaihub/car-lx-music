'use strict';
// 端到端测试：验证 lx-runtime + 音源脚本 + 后端代理 整条链路
// 注意：浏览器中未处理的 Promise rejection 只是控制台警告；Node 测试里抑制以免进程退出
process.on('unhandledRejection', (e) => console.log('    (unhandled rejection:', (e && e.message) || e, ')'));
process.on('uncaughtException', (e) => console.log('    (uncaught exception:', e.message, ')'));

const fs = require('fs');
const path = require('path');

const BASE = 'http://127.0.0.1:8080';
const ROOT = __dirname;
const SRCDIR = path.join(ROOT, 'public', 'sources');

// 让 lx-runtime 里的相对 fetch('/api/proxy') 走本地服务器
const nativeFetch = global.fetch;
global.fetch = (url, opts) => {
  if (typeof url === 'string' && url.startsWith('/')) url = BASE + url;
  return nativeFetch(url, opts);
};

// 加载 lx-runtime
eval(fs.readFileSync(path.join(ROOT, 'public', 'lx-runtime.js'), 'utf8'));
const LX = global.LX;

async function loadAll() {
  const files = fs.readdirSync(SRCDIR).filter((f) => f.endsWith('.js')).sort();
  let loaded = 0, failed = 0;
  for (const f of files) {
    const code = fs.readFileSync(path.join(SRCDIR, f), 'utf8');
    LX.loadScript(f, code);
    loaded++;
  }
  const sources = LX.getSourceList();
  console.log(`[1] 加载脚本 ${loaded} 个，注册音源 ${sources.length} 个`);
  const searchSrcs = LX.searchSources();
  console.log(`[2] 支持搜索的音源 ${searchSrcs.length} 个:`);
  searchSrcs.slice(0, 20).forEach((s) => console.log('    -', s.scriptName, '->', s.name, '[' + s.platform + ']', JSON.stringify(s.actions)));
  return { sources, searchSrcs };
}

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function testSearch(searchSrcs) {
  console.log('\n[3] 测试搜索：关键词「晴天」');
  const kw = '晴天';
  let firstSong = null;
  let firstSrc = null;
  for (const s of searchSrcs.slice(0, 8)) {
    const action = s.actions.includes('search') ? 'search' : 'musicSearch';
    try {
      const list = await LX.invokeRequest(s.scriptId, s.platform, action, { keyword: kw, text: kw, key: kw, page: 1, limit: 10, type: 'music' });
      if (Array.isArray(list) && list.length) {
        console.log(`    ✅ ${s.name}(${s.platform}) -> ${list.length} 条，示例：`, JSON.stringify(list[0]).slice(0, 130));
        if (!firstSong) { firstSong = list[0]; firstSrc = s; }
      } else {
        console.log(`    ⚪ ${s.name}(${s.platform}) -> 空`);
      }
    } catch (e) {
      console.log(`    ❌ ${s.name}(${s.platform}) -> ${e.message}`);
    }
  }
  return { firstSong, firstSrc };
}

async function testPlay(song, src) {
  console.log('\n[4] 测试取播放链接');
  if (!song || !src) { console.log('    无可用搜索结果，跳过'); return; }
  try {
    const url = await LX.invokeRequest(src.scriptId, src.platform, 'musicUrl', {
      musicInfo: (() => { const c = {}; for (const k in song) if (!k.startsWith('__')) c[k] = song[k]; return c; })(),
      type: '128k',
    });
    console.log('    ✅ musicUrl ->', String(url).slice(0, 120));
  } catch (e) {
    console.log('    ❌ musicUrl ->', e.message);
  }
}

(async () => {
  try {
    const { searchSrcs } = await loadAll();
    // 等待异步注册的音源（部分脚本 init 后异步 send inited）
    await wait(5000);
    console.log('    （异步注册后音源总数：' + LX.getSourceList().length + '）');
    const searchable = LX.searchSources();
    console.log('    （异步注册后可搜索音源：' + searchable.length + '）');
    const { firstSong, firstSrc } = await testSearch(searchable);
    await testPlay(firstSong, firstSrc);
    console.log('\n[5] 测试代理直连（稳定版音源的网易云 API）');
    const proxyRes = await nativeFetch(BASE + '/api/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://api.injahow.cn/meting/api/?server=wy&type=url&id=33894312&level=standard', method: 'GET' }),
    });
    const j = await proxyRes.json();
    console.log('    proxy ok=', j.ok, 'status=', j.statusCode, 'body前120字=', String(j.body).slice(0, 120));
    process.exit(0);
  } catch (e) {
    console.error('测试异常:', e);
    process.exit(1);
  }
})();
