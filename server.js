'use strict';

/**
 * 车载洛雪音乐 (Car LX Music) — 零依赖 Node 服务器
 * 职责：
 *   1. 托管 public/ 下的静态车机界面
 *   2. 提供 /api/proxy 反向代理，解决音源脚本在浏览器中的跨域(CORS)限制
 *   3. 提供 /api/sources 音源清单
 *
 * 启动：node server.js  （默认监听 0.0.0.0:8080，供车机/手机/局域网访问）
 * 环境变量：HOST / PORT 可覆盖监听地址与端口
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');
const zlib = require('zlib');

const HOST = process.env.HOST || '0.0.0.0';
const PORT = parseInt(process.env.PORT || '8080', 10);

const PUBLIC_DIR = path.join(__dirname, 'public');
const SOURCES_DIR = path.join(PUBLIC_DIR, 'sources');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
};

// ---------- 反向代理核心 ----------
function proxyOnce(targetUrl, opts) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(targetUrl);
    } catch (e) {
      resolve({ ok: false, error: 'invalid url: ' + e.message });
      return;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      resolve({ ok: false, error: 'only http/https allowed' });
      return;
    }

    const isHttps = u.protocol === 'https:';
    const mod = isHttps ? https : http;

    const headers = Object.assign({}, opts.headers || {});
    // 避免转发这些头导致压缩/分块问题
    delete headers['host'];
    delete headers['content-length'];
    delete headers['accept-encoding'];
    delete headers['connection'];
    if (!headers['accept']) headers['accept'] = '*/*';
    if (!headers['user-agent']) headers['user-agent'] = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36';

    const reqOptions = {
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: u.pathname + u.search,
      method: (opts.method || 'GET').toUpperCase(),
      headers,
      timeout: opts.timeout || 15000,
    };

    const req = mod.request(reqOptions, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        try {
          if (enc === 'gzip') buf = zlib.gunzipSync(buf);
          else if (enc === 'deflate') buf = zlib.inflateSync(buf);
          else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
        } catch (e) { /* 解压失败则原样返回 */ }
        resolve({
          ok: true,
          statusCode: res.statusCode,
          statusMessage: res.statusMessage,
          headers: res.headers,
          contentType: res.headers['content-type'] || '',
          body: buf.toString('utf8'),
        });
      });
    });
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
    req.on('timeout', () => { req.destroy(new Error('request timeout')); });
    if (opts.body != null && opts.body !== '') req.write(opts.body);
    req.end();
  });
}

async function proxyRequest(targetUrl, opts) {
  const MAX_REDIRECT = 6;
  let currentUrl = targetUrl;
  let method = (opts.method || 'GET').toUpperCase();
  let body = opts.body;
  let headers = Object.assign({}, opts.headers || {});

  for (let i = 0; i <= MAX_REDIRECT; i++) {
    const result = await proxyOnce(currentUrl, { method, headers, body, timeout: opts.timeout });
    if (!result.ok) return result;
    const code = result.statusCode;
    if ([301, 302, 303, 307, 308].includes(code) && result.headers && result.headers.location) {
      currentUrl = new URL(result.headers.location, currentUrl).toString();
      if (code === 303) { method = 'GET'; body = null; }
      // 跨域跳转时丢弃 Authorization 等敏感头
      delete headers['authorization'];
      continue;
    }
    return result;
  }
  return { ok: false, error: 'too many redirects' };
}

// ---------- HTTP 服务器 ----------
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsed.pathname || '/');

  // 健康检查
  if (pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, name: 'car-lx-music', time: Date.now() }));
    return;
  }

  // 音源清单
  if (pathname === '/api/sources') {
    try {
      const files = fs.readdirSync(SOURCES_DIR).filter((f) => f.endsWith('.js'));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ files }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // 反向代理
  if (pathname === '/api/proxy' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 5 * 1024 * 1024) req.destroy(); });
    req.on('end', async () => {
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'bad json body' }));
        return;
      }
      if (!payload || !payload.url) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'missing url' }));
        return;
      }
      const result = await proxyRequest(payload.url, {
        method: payload.method,
        headers: payload.headers,
        body: payload.body,
        timeout: payload.timeout,
      });
      res.writeHead(result.ok ? 200 : 502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    });
    return;
  }

  // WebDAV 同步代理（Web 版多端同步用；APK 走原生桥不走这里）
  if (pathname === '/api/webdav' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 10 * 1024 * 1024) req.destroy(); });
    req.on('end', async () => {
      let payload;
      try { payload = JSON.parse(raw); } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'bad json body' }));
        return;
      }
      if (!payload || !payload.url) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'missing url' }));
        return;
      }
      const result = await proxyRequest(payload.url, {
        method: payload.method || 'GET',
        headers: payload.auth ? { 'Authorization': payload.auth } : {},
        body: payload.body || '',
        timeout: 20000,
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: result.ok, status: result.statusCode, body: result.body, error: result.error }));
    });
    return;
  }

  // 静态文件
  let filePath = pathname === '/' ? '/index.html' : pathname;
  // 防止目录穿越
  const safePath = path.normalize(path.join(PUBLIC_DIR, filePath));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(safePath, (err, stat) => {
    if (err || !stat.isFile()) {
      // 静态资源（带扩展名）404 时直接返回，不回退 SPA
      if (path.extname(safePath)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      // 单页应用回退到 index.html
      const indexFile = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(indexFile, (e2, data) => {
        if (e2) { res.writeHead(404); res.end('Not Found'); return; }
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(data);
      });
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    // v2.0.12 缓存策略：index.html no-cache（发新版秒可见）；
    // 带 ?v= 版本号的静态资源长缓存 30 天（版本号变 URL 变，天然失效）；
    // 无版本号的静态资源短缓存 5 分钟，兜底避免「发新版后车机拿旧文件」
    const hasVersion = /[?&]v=\d+/.test(req.url || '');
    const cacheControl = ext === '.html' ? 'no-cache'
      : hasVersion ? 'public, max-age=2592000, immutable'
      : 'public, max-age=300';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': cacheControl });
    fs.createReadStream(safePath).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  🎵 车载洛雪音乐已启动');
  console.log(`  本机访问:   http://127.0.0.1:${PORT}`);
  console.log(`  局域网/车机: http://<本机IP>:${PORT}`);
  console.log('');
  console.log('  提示：车机浏览器打开上面的局域网地址即可使用。');
  console.log('');
});
