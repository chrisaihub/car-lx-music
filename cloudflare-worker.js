/**
 * 车载音乐 · 自有域名网关（Cloudflare Worker）— v2 静态站改 GitHub Pages
 *
 * 结构：
 *   车机浏览器 → https://carmusic.chrishub.top （本 Worker）
 *        ├─ /api/*        边缘自行实现（proxy / webdav / sources / health）
 *        └─ 其余静态资源   反代到 GitHub Pages（chrisaihub/car-lx-music）
 *
 * 好处：以后只要 push 到 GitHub，Pages 自动重新部署，车机刷新即是新版，
 *      不再需要本地跑 sync-web.sh 再让 WorkBuddy 重新发布目录。
 *
 * 部署（二选一）：
 *   A. 控制台：Workers & Pages → 打开现有 Worker → 编辑代码 → 粘贴本文件全文 → Deploy。
 *   B. Wrangler：npx wrangler deploy cloudflare-worker.js --name <你的worker名>
 *
 * 可选环境变量（Worker → Settings → Variables）：
 *   PAGES_ORIGIN  默认 https://chrisaihub.github.io
 *   PAGES_BASE    默认 /car-lx-music （仓库名即站点子路径）
 * 换仓库名/换账号时只改变量，不用改代码。
 */

const DEFAULT_PAGES_ORIGIN = 'https://chrisaihub.github.io';
const DEFAULT_PAGES_BASE = '/car-lx-music';

// 单次代理响应体上限（JSON 接口够用；超出直接报错，避免边缘 CPU 超时）
const MAX_PROXY_BODY = 12 * 1024 * 1024;
// 代理超时（毫秒）
const PROXY_TIMEOUT = 20000;
// 静态资源缓存分片粒度：10 分钟换一次 URL key，保证 push 后最迟 10 分钟内全量刷新
const CACHE_SLICE_MS = 10 * 60 * 1000;

const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

// 不应转发给上游的头
const DROP_HEADERS = new Set([
  'host', 'content-length', 'accept-encoding', 'connection', 'transfer-encoding', 'keep-alive',
  'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'cf-worker', 'cf-ew-via',
  'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'cdn-loop',
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': url.origin,
          'access-control-allow-methods': 'GET,POST,PUT,DELETE,PROPFIND,MKCOL,OPTIONS',
          'access-control-allow-headers': '*',
          'access-control-max-age': '86400',
        },
      });
    }

    if (path === '/api/health') {
      return json({ ok: true, name: 'car-lx-music', mode: 'pages', time: Date.now() });
    }

    // 音源清单：Pages 构建时生成 sources-index.json，这里转一手
    if (path === '/api/sources') {
      const target = new URL(pagesBase(env) + '/sources-index.json', pagesOrigin(env));
      target.searchParams.set('_w', cacheSlice());
      try {
        const resp = await fetch(target.toString(), { cf: { cacheTtl: 0 } });
        const text = await resp.text();
        return new Response(text, {
          status: resp.status,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (e) {
        return json({ files: [], error: 'index fetch failed: ' + msg(e) }, 200);
      }
    }

    if (path === '/api/proxy') {
      if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
      return handleProxy(request, false);
    }

    if (path === '/api/webdav') {
      if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
      return handleProxy(request, true);
    }

    // ---------- /api/diag：车机诊断报告自动上报（v2.0.2） ----------
    // 车机上没法导出/复制报告，出问题时由应用直接把诊断报告传到边缘 KV，
    // 维护侧（Agent）用 token 读回分析，不再靠人肉截图转述。
    if (path === '/api/diag') {
      if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
      return handleDiagUpload(request, env);
    }
    if (path === '/api/diag/latest' || path === '/api/diag/list' || path.indexOf('/api/diag/') === 0) {
      if (!diagAuthed(url, env)) return json({ ok: false, error: 'unauthorized' }, 401);
      return handleDiagRead(url, env);
    }

    return serveStatic(request, url, env);
  },
};

// ---------- 静态资源：反代 GitHub Pages ----------
async function serveStatic(request, url, env) {
  const base = pagesBase(env);
  const origin = pagesOrigin(env);

  let path = url.pathname;
  if (path === '/') path = '/index.html';

  const buildTarget = (p) => {
    const t = new URL(base + p, origin);
    // 保留原始 query（前端有 ?theme= / ?t= 之类），并附加缓存分片键
    url.searchParams.forEach((v, k) => t.searchParams.set(k, v));
    t.searchParams.set('_w', cacheSlice());
    return t.toString();
  };

  const init = {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: forwardStaticHeaders(request.headers),
    redirect: 'follow',
  };

  let resp;
  try {
    resp = await fetch(buildTarget(path), Object.assign({ cf: { cacheTtl: 0 } }, init));
  } catch (e) {
    return new Response('静态站连接失败：' + msg(e), { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }

  // 带扩展名的资源 404 直接返回；无扩展名视为前端路由，回退 index.html
  if (resp.status === 404 && !/\.[a-z0-9]+$/i.test(path)) {
    try {
      resp = await fetch(buildTarget('/index.html'), Object.assign({ cf: { cacheTtl: 0 } }, init));
    } catch (e) {
      return new Response('静态站连接失败：' + msg(e), { status: 502 });
    }
  }

  const headers = new Headers(resp.headers);
  headers.delete('content-security-policy');
  headers.delete('content-security-policy-report-only');
  headers.delete('x-frame-options');

  const lower = path.toLowerCase();
  if (lower.endsWith('.html') || path === '/index.html') {
    headers.set('cache-control', 'public, max-age=0, must-revalidate');
  } else if (lower.endsWith('app-update.json')) {
    headers.set('cache-control', 'no-store');
  } else {
    headers.set('cache-control', 'public, max-age=600');
  }

  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers });
}

function forwardStaticHeaders(src) {
  const out = new Headers();
  const keep = ['accept', 'accept-language', 'if-none-match', 'if-modified-since', 'range', 'user-agent'];
  for (const k of keep) {
    const v = src.get(k);
    if (v) out.set(k, v);
  }
  if (!out.get('user-agent')) out.set('user-agent', DEFAULT_UA);
  return out;
}

// ---------- /api/proxy 与 /api/webdav ----------
async function handleProxy(request, isWebdav) {
  let payload;
  try {
    payload = await request.json();
  } catch (e) {
    return json({ ok: false, error: 'bad json body' }, 400);
  }
  if (!payload || !payload.url) return json({ ok: false, error: 'missing url' }, 400);

  const headers = isWebdav
    ? (payload.auth ? { Authorization: payload.auth } : {})
    : (payload.headers || {});

  const result = await proxyRequest(payload.url, {
    method: payload.method || 'GET',
    headers,
    body: payload.body,
    timeout: payload.timeout,
  });

  // /api/webdav 保持与 Node 版一致的扁平结构
  if (isWebdav) {
    return json({ ok: result.ok, status: result.statusCode, body: result.body, error: result.error }, result.ok ? 200 : 502);
  }
  return json(result, result.ok ? 200 : 502);
}

async function proxyRequest(targetUrl, opts) {
  const MAX_REDIRECT = 6;
  let currentUrl = targetUrl;
  let method = String(opts.method || 'GET').toUpperCase();
  let body = opts.body;
  const headers = cleanUpstreamHeaders(opts.headers);

  for (let i = 0; i <= MAX_REDIRECT; i++) {
    let u;
    try {
      u = new URL(currentUrl);
    } catch (e) {
      return { ok: false, error: 'invalid url: ' + msg(e) };
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return { ok: false, error: 'only http/https allowed' };
    }

    const init = { method, headers: Object.assign({}, headers), redirect: 'manual' };
    if (method !== 'GET' && method !== 'HEAD' && body != null && body !== '') init.body = body;

    let resp;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || PROXY_TIMEOUT);
    try {
      resp = await fetch(u.toString(), Object.assign(init, { signal: ctrl.signal }));
    } catch (e) {
      clearTimeout(timer);
      return { ok: false, error: 'fetch failed: ' + msg(e) };
    }
    clearTimeout(timer);

    const code = resp.status;
    if ([301, 302, 303, 307, 308].includes(code)) {
      const loc = resp.headers.get('location');
      if (!loc) return { ok: false, error: 'redirect without location' };
      let next;
      try {
        next = new URL(loc, currentUrl).toString();
      } catch (e) {
        return { ok: false, error: 'bad redirect location' };
      }
      currentUrl = next;
      if (code === 303) {
        method = 'GET';
        body = null;
      }
      // 跨域跳转时丢弃凭据头
      delete headers.authorization;
      delete headers.Authorization;
      continue;
    }

    const buf = await resp.arrayBuffer();
    if (buf.byteLength > MAX_PROXY_BODY) {
      return { ok: false, error: 'response too large (' + buf.byteLength + ' bytes)' };
    }

    const respHeaders = {};
    resp.headers.forEach((v, k) => {
      respHeaders[k] = v;
    });

    return {
      ok: true,
      statusCode: code,
      statusMessage: resp.statusText || '',
      headers: respHeaders,
      contentType: resp.headers.get('content-type') || '',
      body: new TextDecoder('utf-8', { fatal: false }).decode(buf),
    };
  }

  return { ok: false, error: 'too many redirects' };
}

function cleanUpstreamHeaders(src) {
  const out = {};
  if (src && typeof src === 'object') {
    for (const k of Object.keys(src)) {
      if (src[k] == null) continue;
      if (DROP_HEADERS.has(k.toLowerCase())) continue;
      out[k] = String(src[k]);
    }
  }
  if (!out.accept && !out.Accept) out.accept = '*/*';
  if (!out['user-agent'] && !out['User-Agent']) out['user-agent'] = DEFAULT_UA;
  return out;
}

// ---------- 工具 ----------
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function pagesOrigin(env) {
  const v = env && env.PAGES_ORIGIN;
  return (v && String(v).trim()) || DEFAULT_PAGES_ORIGIN;
}

function pagesBase(env) {
  let v = (env && env.PAGES_BASE) || DEFAULT_PAGES_BASE;
  v = String(v).trim();
  if (!v.startsWith('/')) v = '/' + v;
  if (v.endsWith('/')) v = v.slice(0, -1);
  return v;
}

function cacheSlice() {
  return String(Math.floor(Date.now() / CACHE_SLICE_MS));
}

function msg(e) {
  return e && e.message ? e.message : String(e);
}

/* =====================================================================
 * 诊断上报（/api/diag）
 *   存储：KV binding 名 DIAG_KV
 *     d:<id>      单份报告 JSON，保留 30 天
 *     d:latest    最新一份报告的 id
 *     d:index     最近 50 份报告的 id 列表（新 → 旧）
 *     rl:<ip>     单 IP 每小时上报计数（防刷）
 *   读取需 token：环境变量 DIAG_TOKEN（建议用 Secret 配置）
 * ===================================================================== */
const DIAG_MAX_BODY = 256 * 1024; // 单份报告上限 256KB
const DIAG_KEEP = 50;             // 索引保留条数
const DIAG_TTL = 30 * 24 * 3600;  // 30 天
const DIAG_RATE_LIMIT = 20;       // 单 IP 每小时最多上报次数

async function handleDiagUpload(request, env) {
  const kv = env && env.DIAG_KV;
  if (!kv) return json({ ok: false, error: 'DIAG_KV not bound' }, 503);

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  try {
    const rlKey = 'rl:' + ip;
    const cur = Number(await kv.get(rlKey)) || 0;
    if (cur >= DIAG_RATE_LIMIT) return json({ ok: false, error: 'rate limited' }, 429);
    await kv.put(rlKey, String(cur + 1), { expirationTtl: 3600 });
  } catch (e) { /* 限频失败不阻断上报 */ }

  const text = await request.text();
  if (!text) return json({ ok: false, error: 'empty body' }, 400);
  if (text.length > DIAG_MAX_BODY) return json({ ok: false, error: 'body too large' }, 413);

  let payload;
  try { payload = JSON.parse(text); } catch (e) { return json({ ok: false, error: 'bad json body' }, 400); }

  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const record = {
    id: id,
    at: Date.now(),
    atText: new Date().toISOString(),
    ip: ip,
    version: payload.version || '',
    ua: payload.ua || '',
    loadStat: payload.loadStat || null,
    report: String(payload.report || ''),
  };

  await kv.put('d:' + id, JSON.stringify(record), { expirationTtl: DIAG_TTL });
  await kv.put('d:latest', id, { expirationTtl: DIAG_TTL });

  let index = [];
  try { index = JSON.parse((await kv.get('d:index')) || '[]'); } catch (e) { index = []; }
  if (!Array.isArray(index)) index = [];
  index.unshift(id);
  await kv.put('d:index', JSON.stringify(index.slice(0, DIAG_KEEP)), { expirationTtl: DIAG_TTL });

  return json({ ok: true, id: id, at: record.atText });
}

function diagAuthed(url, env) {
  const expect = env && env.DIAG_TOKEN;
  // 未配置 token 时一律拒绝读取，避免诊断内容（含内网信息）在公网裸奔
  if (!expect) return false;
  return url.searchParams.get('token') === String(expect);
}

async function handleDiagRead(url, env) {
  const kv = env && env.DIAG_KV;
  if (!kv) return json({ ok: false, error: 'DIAG_KV not bound' }, 503);

  const path = url.pathname;

  if (path === '/api/diag/latest') {
    const id = await kv.get('d:latest');
    if (!id) return json({ ok: false, error: 'no report' }, 404);
    const raw = await kv.get('d:' + id);
    if (!raw) return json({ ok: false, error: 'report expired' }, 404);
    return new Response(raw, {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  }

  if (path === '/api/diag/list') {
    let index = [];
    try { index = JSON.parse((await kv.get('d:index')) || '[]'); } catch (e) { index = []; }
    return json({ ok: true, ids: Array.isArray(index) ? index : [] });
  }

  const id = path.slice('/api/diag/'.length);
  if (!id) return json({ ok: false, error: 'missing id' }, 400);
  const raw = await kv.get('d:' + id);
  if (!raw) return json({ ok: false, error: 'not found' }, 404);
  return new Response(raw, {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}