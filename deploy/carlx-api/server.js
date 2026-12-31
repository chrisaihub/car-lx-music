'use strict';
/*
 * carlx-api —— 车载音乐自有后端（诊断上报 / 多端同步 / 版本清单 / APK 分发 / 自建音源代理）
 * 无第三方依赖，仅用 Node 标准库；数据全部落 /app/data（宿主机 /home/chris/data/carlx-api/data）。
 *
 * v2.0.6 变更：
 *   1. 新增 /api/lx/search、/api/lx/url、/api/lx/lyric —— 车机端「自建音源」后端，
 *      绕开已大批失效的第三方聚合音源脚本（api.qs.la 等域名已 NXDOMAIN）。
 *   2. /api/diag（POST）不再校验 token：车机端上报头不带 token，此前必然 401，
 *      导致诊断数据从未落库。读取侧（list/get）仍强制 token。
 *
 * v2.0.7 变更：
 *   1. 新增 /api/lx/audio —— 音频流反代（支持 Range / 206），车机只连自有域名，
 *      由树莓派向酷我/网易 CDN 取流。此前自建源直接下发 CDN 直链，
 *      车机侧连不上 kw-bj.kuwo.cn 时表现为「无法播放」，而诊断日志里一条痕迹都没有。
 *   2. 新增 /api/lx/probe —— 服务端侧直链探测（状态码 / 内容类型 / 长度 / 耗时），
 *      供车机诊断报告给出可信的「音频链路」结论。
 *   3. /api/lx/url 支持 proxy=1，直接返回音频反代地址。
 *
 * v3.0.2（服务端侧）变更：
 *   1. 新增 /CarLXMusic-v<X.Y.Z>-android.apk —— 带版本号的安装包路由（与别名
 *      /CarLXMusic-android.apk 共用 handleApk，Range / HEAD / 404 语义一致）。
 *      此前 router 是固定白名单，清单 mirrors[0] 的带版本号地址会 404，
 *      自动更新只能降级到别名镜像。
 *
 * v3.0.3（服务端侧）变更 —— 统一后台 + 多端数据同步：
 *   1. 新增 POST/GET /api/sync/v2 —— 条目级 Last-Write-Wins 同步（favorites / playlists /
 *      history / settings 四个集合），按 rev 增量拉取（since），支持删除墓碑；旧 /api/sync 保留不动。
 *   2. 新增 GET/PUT/DELETE /api/songlist、GET/POST/DELETE /api/history —— 歌单 / 播放历史的
 *      REST 视图（与 sync/v2 同一份数据，方便其他端/脚本直接读写）。
 *   3. 新增 POST/GET /api/music-url —— 服务端统一取链（按 id 或歌名+歌手，多源容错，
 *      返回 /api/lx/audio 中继地址 + 直链）。
 *   4. 数据目录支持 CARLX_DATA_DIR 覆盖（默认仍为 ./data），便于测试/迁移。
 *   说明：PRD 第七节原计划另起 lx-music-sync-server(:9527)+Tunnel ingress；实际收口进 carlx-api
 *   同一个 :1311 容器（已有 HTTPS/Tunnel/令牌），不新增端口与容器，多端接入同一套 /api/sync/v2。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '1311', 10);
const TOKEN = process.env.CARLX_TOKEN || '';
const ROOT = __dirname;
// 数据目录默认 ./data（宿主机挂载到容器的 /app/data）；可用 CARLX_DATA_DIR 覆盖（测试/迁移）
const DATA = process.env.CARLX_DATA_DIR ? path.resolve(process.env.CARLX_DATA_DIR) : path.join(ROOT, 'data');
const DIAG_DIR = path.join(DATA, 'diag');
const SYNC_FILE = path.join(DATA, 'sync.json');
const SYNC2_FILE = path.join(DATA, 'sync-v2.json');
const MANIFEST_FILE = path.join(DATA, 'app-update.json');
const APK_FILE = path.join(DATA, 'CarLXMusic-android.apk');
// 带版本号的安装包：仅放行 /CarLXMusic-v<数字.数字.数字>-android.apk，取 basename 防目录穿越
const APK_VERSIONED_RE = /^\/CarLXMusic-v[0-9]+\.[0-9]+\.[0-9]+-android\.apk$/;
const MAX_BODY = 2 * 1024 * 1024;

for (const d of [DATA, DIAG_DIR]) {
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) {}
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Carlx-Token');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function send(res, code, obj) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': typeof obj === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function authed(req, url) {
  if (!TOKEN) return true;
  const h = req.headers['x-carlx-token'] || url.searchParams.get('token') || '';
  if (h.length !== TOKEN.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(h), Buffer.from(TOKEN)); } catch (e) { return false; }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function newId() {
  const t = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const ts = `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`;
  return ts + '-' + crypto.randomBytes(3).toString('hex');
}

// =====================================================================
// 自建音源代理 v2.0.6
// =====================================================================
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// 带超时的 GET（Node 18+ 原生 fetch，undici 自动处理 gzip）
async function fetchText(targetUrl, opts) {
  opts = opts || {};
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeout || 10000);
  try {
    const r = await fetch(targetUrl, {
      method: opts.method || 'GET',
      headers: Object.assign({ 'User-Agent': UA_PC }, opts.headers || {}),
      signal: ctl.signal,
      redirect: opts.redirect || 'follow',
    });
    const text = await r.text();
    return { ok: true, status: r.status, headers: r.headers, body: text };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  } finally {
    clearTimeout(timer);
  }
}

// 酷我返回的是「伪 JSON」：内含 \' 之类的非法转义，直接 JSON.parse 会炸
function looseJSON(text) {
  let t = String(text || '').trim();
  try { return JSON.parse(t); } catch (e) {}
  t = t.replace(/\\'/g, "'").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  try { return JSON.parse(t); } catch (e) {}
  const s = t.indexOf('{');
  const e2 = t.lastIndexOf('}');
  if (s >= 0 && e2 > s) {
    const cut = t.slice(s, e2 + 1);
    try { return JSON.parse(cut); } catch (e) {}
    try { return JSON.parse(cut.replace(/\\'/g, "'")); } catch (e) {}
  }
  return null;
}

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .trim();
}

function fmtInterval(sec) {
  const n = parseInt(sec, 10);
  if (!isFinite(n) || n <= 0) return '';
  const m = Math.floor(n / 60);
  const s = n % 60;
  return m + ':' + (s < 10 ? '0' + s : s);
}

// ---------- 酷我 ----------
async function kuwoSearch(kw, page, limit) {
  const pn = Math.max((page || 1) - 1, 0);
  const u = 'http://search.kuwo.cn/r.s?client=kt&all=' + encodeURIComponent(kw)
    + '&pn=' + pn + '&rn=' + limit
    + '&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1'
    + '&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1';
  const r = await fetchText(u, { headers: { Referer: 'http://www.kuwo.cn/' }, timeout: 9000 });
  if (!r.ok) return { ok: false, error: 'kuwo search ' + r.error, list: [] };
  const j = looseJSON(r.body);
  if (!j) return { ok: false, error: 'kuwo 响应解析失败', list: [] };
  const arr = Array.isArray(j.abslist) ? j.abslist : (Array.isArray(j.data) ? j.data : []);
  const list = [];
  for (const it of arr) {
    let id = it.MUSICRID || it.DC_TARGETID || it.RID || '';
    id = String(id).replace(/^MUSIC_/, '');
    const name = decodeEntities(it.SONGNAME || it.NAME || '');
    if (!id || !name) continue;
    list.push({
      id: id,
      name: name,
      singer: decodeEntities(it.ARTIST || it.FARTIST || ''),
      albumName: decodeEntities(it.ALBUM || ''),
      interval: fmtInterval(it.DURATION),
      pic: '',
      platform: 'kuwo',
    });
  }
  return { ok: true, list: list };
}

// ---------- 取链多通道 v2.0.7 ----------
// 背景（实测，2026-12-26）：酷我 antiserver 的 convert_url 已整体降级，
// 对任意 rid（含 118990=发如雪、228908=晴天、以及 999999999 这种不存在的 rid）
// 全部返回同一首占位 mp3（…/n1/69/32/588957081.mp3）。此前自建源正是只靠它取链，
// 车机表现就是「点了没声音」或「播出来不是这首」——这才是「所有音源失效」的真身之一。
// 因此取链改为：antiserver → 聚合镜像（校验有效性）→ 明确失败，并做占位曲指纹识别。
const PLACEHOLDER_MARKS = ['/n1/69/32/588957081.mp3', '588957081.mp3'];
const PLACEHOLDER_URLS = new Set();
const RESOLVE_SEEN = new Map(); // url -> { ids: Set, at }

function isPlaceholderUrl(u) {
  const s = String(u || '');
  for (const m of PLACEHOLDER_MARKS) if (s.indexOf(m) >= 0) return true;
  return PLACEHOLDER_URLS.has(s);
}

// 同一 URL 被两个不同 id 解析到 = 上游在发固定占位曲，永久拉黑
function noteResolved(u, id) {
  const s = String(u || '');
  if (!/^https?:\/\//i.test(s)) return;
  const e = RESOLVE_SEEN.get(s);
  if (!e) { RESOLVE_SEEN.set(s, { ids: new Set([String(id)]), at: Date.now() }); }
  else {
    if (e.ids.size < 6) e.ids.add(String(id));
    if (e.ids.size >= 2) PLACEHOLDER_URLS.add(s);
  }
  if (RESOLVE_SEEN.size > 800) {
    const cut = Date.now() - 30 * 60 * 1000;
    for (const [k, v] of RESOLVE_SEEN) if (v.at < cut) RESOLVE_SEEN.delete(k);
  }
}

// 同曲映射：酷我 rid 在网易云按「歌名 + 歌手」找同一首（id 空间不同，必须靠元数据匹配）
function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\-_（）()【】\[\]·,，.。'"“”‘’!！?？&+\/|]/g, '')
    .replace(/\(.*?版\)|\[.*?版\]/g, '');
}

// 严格匹配：歌名相近 + 歌手有交集；宁可不匹配也不播错歌
function pickBestNetease(list, name, singer) {
  const nn = normName(name);
  if (!nn) return null;
  const singers = String(singer || '').split(/[\/,、&\s]+/).map((x) => normName(x)).filter((x) => x && x.length > 1);
  let best = null;
  let bestScore = 0;
  for (const it of list || []) {
    const cand = normName(it.name);
    let score = 0;
    if (cand === nn) score += 40;
    else if (cand.indexOf(nn) >= 0 || nn.indexOf(cand) >= 0) score += 20;
    else continue;
    const cs = normName(it.singer);
    let hitSinger = false;
    for (const s of singers) if (s && cs.indexOf(s) >= 0) { hitSinger = true; break; }
    if (hitSinger) score += 35;
    else if (singers.length) score -= 20;
    if (score > bestScore) { bestScore = score; best = it; }
  }
  return bestScore >= 55 ? best : null;
}

const KUWO_MAP_CACHE = new Map(); // kuwo rid -> { nid, at, name, singer }

async function kuwoUrl(id, name, singer) {
  // 通道 1：官方 antiserver（2026-12 起对任意 rid 都返回同一首占位曲，仅作探测保留）
  const rid = 'MUSIC_' + String(id).replace(/^MUSIC_/, '');
  const u = 'http://antiserver.kuwo.cn/anti.s?type=convert_url&rid=' + encodeURIComponent(rid)
    + '&format=mp3&response=url';
  const r = await fetchText(u, { headers: { Referer: 'http://www.kuwo.cn/', 'User-Agent': UA_PC }, timeout: 4000 });
  if (r.ok) {
    const s = String(r.body || '').trim();
    if (/^https?:\/\//i.test(s) && !isPlaceholderUrl(s)) {
      return { ok: true, url: s.replace(/^http:/i, 'https:'), via: 'antiserver' };
    }
  }
  // 通道 2：官方直链已降级 → 用歌名/歌手在网易云映射同一首，再取网易云直链
  // 注意：绝不能用「同 id」去查别的平台；酷我 rid 与网易云 id 完全无关，
  // 实测拿酷我 rid 直查网易云会播出另一首歌（点 A 放 B）。
  if (!name) return { ok: false, error: '酷我官方直链已降级，且未提供歌名无法改走同曲' };
  const key = String(id);
  const cachedMap = KUWO_MAP_CACHE.get(key);
  if (cachedMap && Date.now() - cachedMap.at < 6 * 60 * 60 * 1000) {
    const rr = await neteaseUrl(cachedMap.nid);
    if (rr.ok) return { ok: true, url: rr.url, via: 'netease-map-cache', mapped: cachedMap };
  }
  const s = await neteaseSearch((name + ' ' + (singer || '')).trim(), 1, 30);
  const pick = pickBestNetease(s.list, name, singer);
  if (!pick) {
    // v2.0.10：带上候选条数，便于区分「网易云搜索没结果」与「有结果但歌手/歌名对不上」
    return { ok: false, error: '酷我直链已降级，网易云未找到同一首歌（候选 ' + (s.list ? s.list.length : 0) + ' 条）' };
  }
  const rr = await neteaseUrl(pick.id);
  if (!rr.ok) return { ok: false, error: '同曲改走网易云失败：' + (rr.error || '无直链') };
  KUWO_MAP_CACHE.set(key, { nid: pick.id, at: Date.now(), name: pick.name, singer: pick.singer });
  if (KUWO_MAP_CACHE.size > 600) {
    const cut = Date.now() - 6 * 60 * 60 * 1000;
    for (const [k, v] of KUWO_MAP_CACHE) if (v.at < cut) KUWO_MAP_CACHE.delete(k);
  }
  return { ok: true, url: rr.url, via: 'netease-map', mapped: { id: pick.id, name: pick.name, singer: pick.singer } };
}

// ---------- 网易云（备用 / 歌词） ----------
async function neteaseSearch(kw, page, limit) {
  const offset = ((page || 1) - 1) * limit;
  const u = 'https://music.163.com/api/search/get/web?csrf_token=&s=' + encodeURIComponent(kw)
    + '&type=1&offset=' + offset + '&total=true&limit=' + limit;
  const r = await fetchText(u, { headers: { Referer: 'https://music.163.com/', 'User-Agent': UA_PC }, timeout: 9000 });
  if (!r.ok) return { ok: false, error: 'netease search ' + r.error, list: [] };
  const j = looseJSON(r.body);
  const songs = j && j.result && Array.isArray(j.result.songs) ? j.result.songs : [];
  const list = songs.map((s) => ({
    id: String(s.id),
    name: s.name || '',
    singer: (s.artists || s.ar || []).map((a) => a.name).join('/'),
    albumName: (s.album && s.album.name) || '',
    interval: fmtInterval(Math.round((s.duration || 0) / 1000)),
    pic: (s.album && s.album.picUrl) || '',
    platform: 'netease',
  })).filter((x) => x.id && x.name);
  return { ok: true, list: list };
}

async function neteaseUrl(id) {
  // outer/url 会 302 到 CDN；版权受限时 302 到 /404
  const u = 'https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(id) + '.mp3';
  const r = await fetchText(u, {
    headers: { Referer: 'https://music.163.com/', 'User-Agent': UA_PC },
    redirect: 'manual',
    timeout: 9000,
  });
  if (!r.ok) return { ok: false, error: 'netease url ' + r.error };
  const loc = r.headers && r.headers.get ? r.headers.get('location') : '';
  if (loc && /\.(mp3|m4a|flac)/i.test(loc) && !/\/404/.test(loc)) {
    return { ok: true, url: String(loc).replace(/^http:/i, 'https:') };
  }
  // 没有 location 也尝试一次跟随重定向，确认最终落点
  const r2 = await fetchText(u, { headers: { Referer: 'https://music.163.com/', 'User-Agent': UA_PC }, timeout: 6000 });
  if (r2.ok && r2.body && /^https?:\/\//i.test(r2.body.trim())) {
    return { ok: true, url: r2.body.trim().replace(/^http:/i, 'https:'), via: 'outer' };
  }
  // 网易云直接不给（受限/无版权）→ 明确失败，交由客户端换源或换歌
  return { ok: false, error: '网易云无版权或无免费试听（outer/url 落 404）' };
}

async function neteaseLyricBySongId(id) {
  const u = 'https://music.163.com/api/song/lyric?id=' + encodeURIComponent(id) + '&lv=1&kv=1&tv=-1';
  const r = await fetchText(u, { headers: { Referer: 'https://music.163.com/', 'User-Agent': UA_PC }, timeout: 9000 });
  if (!r.ok) return '';
  const j = looseJSON(r.body);
  const lrc = j && j.lrc && j.lrc.lyric ? String(j.lrc.lyric) : '';
  return lrc && /\[\d{1,2}:\d{1,2}/.test(lrc) ? lrc : '';
}

// ---------- 路由 ----------
// v2.0.7：搜索改双源合并（platform=auto 为默认）
// 原因：酷我元数据准（原唱/歌手正确）但官方直链已降级，需要靠「歌名+歌手」映射到网易云播放；
//       网易云能播但华语独家缺版权（如周杰伦）。两源都拿、按平台分别取链，覆盖率与可播率同时最大化。
function dedupKey(it) {
  return normName(it.name) + '|' + normName(String(it.singer || '').split(/[\/,、&]/)[0]);
}

async function handleLxSearch(res, url) {
  const kw = (url.searchParams.get('kw') || url.searchParams.get('keyword') || '').trim();
  if (!kw) return send(res, 400, { ok: false, error: 'missing kw' });
  const page = Math.max(parseInt(url.searchParams.get('page') || '1', 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '25', 10) || 25, 1), 50);
  const pf = (url.searchParams.get('platform') || 'auto').toLowerCase();

  if (pf !== 'auto') {
    let primary = pf === 'netease' ? await neteaseSearch(kw, page, limit) : await kuwoSearch(kw, page, limit);
    let used = pf === 'netease' ? 'netease' : 'kuwo';
    if (!primary.ok || primary.list.length === 0) {
      const backup = pf === 'netease' ? await kuwoSearch(kw, page, limit) : await neteaseSearch(kw, page, limit);
      if (backup.ok && backup.list.length) {
        primary = backup;
        used = pf === 'netease' ? 'kuwo' : 'netease';
      }
    }
    if (!primary.list.length) {
      console.log('[lx] search miss kw=' + kw + ' err=' + (primary.error || 'no result'));
      return send(res, 200, { ok: true, platform: used, list: [], error: primary.error || '无结果' });
    }
    console.log('[lx] search ok kw=' + kw + ' platform=' + used + ' n=' + primary.list.length);
    return send(res, 200, { ok: true, platform: used, list: primary.list });
  }

  // auto：并行拉两源，网易云在前（可直接播放），酷我补充元数据更准的原唱
  const [ne, kwRes] = await Promise.all([neteaseSearch(kw, page, limit), kuwoSearch(kw, page, limit)]);
  const seen = new Set();
  const neArr = [];
  const kwArr = [];
  const take = (arr, tag, out) => {
    for (const it of arr || []) {
      const k = dedupKey(it);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(Object.assign({}, it, { platform: tag, source: tag }));
    }
  };
  take(ne.ok ? ne.list : [], 'netease', neArr);
  take(kwRes.ok ? kwRes.list : [], 'kuwo', kwArr);
  // 交错输出：两源各露头，避免限条数后只剩单一来源
  const list = [];
  let i = 0;
  let j = 0;
  while (list.length < limit && (i < neArr.length || j < kwArr.length)) {
    for (let x = 0; x < 2 && i < neArr.length && list.length < limit; x++) list.push(neArr[i++]);
    for (let x = 0; x < 2 && j < kwArr.length && list.length < limit; x++) list.push(kwArr[j++]);
  }
  if (!list.length) {
    console.log('[lx] search miss auto kw=' + kw + ' ne=' + (ne.error || 'empty') + ' kw=' + (kwRes.error || 'empty'));
    return send(res, 200, {
      ok: true, platform: 'auto', list: [],
      error: ne.error || kwRes.error || '无结果',
    });
  }
  console.log('[lx] search ok auto kw=' + kw + ' n=' + list.length
    + ' ne=' + neArr.length + ' kuwo=' + kwArr.length);
  return send(res, 200, { ok: true, platform: 'auto', list: list });
}

async function handleLxUrl(res, url) {
  const id = (url.searchParams.get('id') || '').trim();
  if (!id) return send(res, 400, { ok: false, error: 'missing id' });
  const pf = (url.searchParams.get('platform') || 'kuwo').toLowerCase();
  const name = (url.searchParams.get('name') || '').trim();
  const singer = (url.searchParams.get('singer') || '').trim();
  // v2.0.7：不再跨平台用同 id 兜底（酷我 rid ≠ 网易云 id，混用会播出不相干的歌）；
  // 酷我官方直链已降级，改按「歌名 + 歌手」映射到网易云同一首。
  const r = pf === 'netease' ? await neteaseUrl(id) : await kuwoUrl(id, name, singer);
  if (!r.ok) {
    console.log('[lx] url miss id=' + id + ' pf=' + pf + ' err=' + r.error);
    return send(res, 200, { ok: false, error: r.error, via: r.via || '' });
  }
  if (url.searchParams.get('proxy') === '1') {
    let q = '/api/lx/audio?id=' + encodeURIComponent(id) + '&platform=' + encodeURIComponent(pf);
    if (name) q += '&name=' + encodeURIComponent(name);
    if (singer) q += '&singer=' + encodeURIComponent(singer);
    return send(res, 200, { ok: true, url: q, direct: r.url, via: r.via || '', mapped: r.mapped || null });
  }
  return send(res, 200, { ok: true, url: r.url, via: r.via || '', mapped: r.mapped || null });
}

async function handleLxLyric(res, url) {
  const name = (url.searchParams.get('name') || '').trim();
  const singer = (url.searchParams.get('singer') || '').trim();
  const id = (url.searchParams.get('id') || '').trim();
  const pf = (url.searchParams.get('platform') || '').toLowerCase();
  let lrc = '';
  if (id && pf === 'netease') lrc = await neteaseLyricBySongId(id);
  if (!lrc && name) {
    // 用「歌名 + 歌手」在网易云定位一首，再取歌词
    const s = await neteaseSearch((name + ' ' + singer).trim(), 1, 3);
    const first = s.ok && s.list.length ? s.list[0] : null;
    if (first) lrc = await neteaseLyricBySongId(first.id);
  }
  if (!lrc) return send(res, 200, { ok: false, lrc: '', error: '暂无歌词' });
  return send(res, 200, { ok: true, lrc: lrc });
}

// =====================================================================
// 音频流反代 v2.0.7
// 背景：车机 Chrome74 WebView 直连 CDN（kw-bj.kuwo.cn 等）经常被运营商/车机 DNS
//       或 CDN 的 UA/Referer 策略挡住，表现就是「点了没声音、只提示加载失败」，
//       且 <audio> 的加载失败不会经过 JS Bridge，诊断日志里完全看不到。
// 做法：直链只在服务端解析与访问，车机拿 /api/lx/audio?id=..&platform=..，
//       服务端负责 UA/Referer、跟随重定向、透传 Range（拖动进度条需要）。
// =====================================================================
const AUDIO_CACHE = new Map(); // platform:id -> { url, at }
const AUDIO_TTL = 10 * 60 * 1000;

function audioCacheKey(pf, id) { return pf + ':' + id; }

async function resolveAudioUrl(id, platform, hint) {
  const pf = platform === 'netease' ? 'netease' : 'kuwo';
  const hName = (hint && hint.name || '').trim();
  const hSinger = (hint && hint.singer || '').trim();
  const key = audioCacheKey(pf, id);
  const hit = AUDIO_CACHE.get(key);
  if (hit && Date.now() - hit.at < AUDIO_TTL) return { ok: true, url: hit.url, cached: true, platform: pf };
  // 整体预算 9s：kuwoUrl / neteaseUrl 各自还有 9s 超时，若主备都慢，
  // 车机侧会等 18s+ 才拿到首个字节（实测首次请求曾拖到 40s 以上超时）。
  // 解析不出来就尽快报错，让客户端换直链或换歌，而不是一直转圈。
  const budget = new Promise((resolve) => setTimeout(
    () => resolve({ ok: false, error: '解析播放地址超时（12s）', timeout: true }), 12000));
  const work = (async () => {
    // 注意：绝不能拿酷我的 rid 去网易云查、或反过来 —— id 空间完全独立，
    // 实测用无效 rid 请求酷我 antiserver 会返回一首「不相干但可播」的 mp3，
    // 车机上表现就是「点了 A 歌在放 B 歌」。跨平台兜底只能按歌名走搜索层。
    const r = pf === 'netease' ? await neteaseUrl(id) : await kuwoUrl(id, hName, hSinger);
    if (r.ok && r.url) noteResolved(r.url, pf + ':' + id);
    return { ok: r.ok, url: r.url, error: r.error, cached: false, platform: pf, via: r.via || '' };
  })();
  const res = await Promise.race([work, budget]);
  if (res.ok) {
    AUDIO_CACHE.set(key, { url: res.url, at: Date.now() });
    if (AUDIO_CACHE.size > 500) {
      const cut = Date.now() - AUDIO_TTL;
      for (const [k, v] of AUDIO_CACHE) if (v.at < cut) AUDIO_CACHE.delete(k);
    }
  }
  return res;
}

// 探测上游音频：只要首块，不读完整个文件
function probeUpstream(targetUrl, timeout) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let u;
    try { u = new URL(targetUrl); } catch (e) { return resolve({ ok: false, error: 'bad url', ms: 0 }); }
    const mod = u.protocol === 'https:' ? require('https') : require('http');
    const isKuwo = /kuwo/i.test(u.hostname);
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        'User-Agent': UA_PC,
        'Referer': isKuwo ? 'http://www.kuwo.cn/' : 'https://music.163.com/',
        'Accept': '*/*',
        'Range': 'bytes=0-1023',
      },
      timeout: timeout || 12000,
    }, (r) => {
      const info = {
        ok: (r.statusCode || 0) < 400,
        statusCode: r.statusCode || 0,
        host: u.hostname,
        contentType: r.headers['content-type'] || '',
        contentLength: r.headers['content-length'] || '',
        contentRange: r.headers['content-range'] || '',
        ms: Date.now() - t0,
      };
      if (!info.ok) info.error = 'HTTP ' + info.statusCode;
      r.destroy();
      resolve(info);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ ok: false, error: (e && e.message) || String(e), ms: Date.now() - t0, host: u.hostname }));
    req.end();
  });
}

function pipeAudio(targetUrl, req, res, hop) {
  hop = hop || 0;
  if (hop > 5) return send(res, 502, { ok: false, error: '上游重定向过多' });
  let u;
  try { u = new URL(targetUrl); } catch (e) { return send(res, 400, { ok: false, error: 'bad upstream url' }); }
  const mod = u.protocol === 'https:' ? require('https') : require('http');
  const isKuwo = /kuwo/i.test(u.hostname);
  const headers = {
    'User-Agent': UA_PC,
    'Referer': isKuwo ? 'http://www.kuwo.cn/' : 'https://music.163.com/',
    'Accept': '*/*',
  };
  if (req.headers.range) headers['Range'] = req.headers.range;
  const up = mod.request({
    hostname: u.hostname,
    port: u.port || (u.protocol === 'https:' ? 443 : 80),
    path: u.pathname + u.search,
    method: req.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: headers,
    timeout: 20000,
  }, (ur) => {
    const code = ur.statusCode || 0;
    if ([301, 302, 303, 307, 308].indexOf(code) >= 0 && ur.headers.location) {
      ur.resume();
      let next;
      try { next = new URL(ur.headers.location, targetUrl).toString(); } catch (e) { next = ''; }
      if (!next) return send(res, 502, { ok: false, error: '上游重定向地址非法' });
      return pipeAudio(next, req, res, hop + 1);
    }
    const h = {
      'Content-Type': ur.headers['content-type'] || 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    };
    if (ur.headers['content-length']) h['Content-Length'] = ur.headers['content-length'];
    if (ur.headers['content-range']) h['Content-Range'] = ur.headers['content-range'];
    res.writeHead(code >= 400 ? code : (code === 206 ? 206 : 200), h);
    ur.pipe(res);
    ur.on('error', () => { try { res.destroy(); } catch (e) {} });
  });
  up.on('timeout', () => up.destroy(new Error('upstream timeout')));
  up.on('error', (e) => {
    console.log('[lx] audio upstream err=' + ((e && e.message) || e));
    if (!res.headersSent) send(res, 502, { ok: false, error: '上游音频不可达：' + ((e && e.message) || e) });
    else { try { res.destroy(); } catch (e2) {} }
  });
  up.end();
}

async function handleLxAudio(req, res, url) {
  const id = (url.searchParams.get('id') || '').trim();
  if (!id) return send(res, 400, { ok: false, error: 'missing id' });
  const pf = (url.searchParams.get('platform') || 'kuwo').toLowerCase();
  const hint = {
    name: (url.searchParams.get('name') || '').trim(),
    singer: (url.searchParams.get('singer') || '').trim(),
  };
  const r = await resolveAudioUrl(id, pf, hint);
  if (!r.ok) {
    console.log('[lx] audio resolve fail id=' + id + ' pf=' + pf + ' err=' + (r.error || ''));
    return send(res, 502, { ok: false, error: r.error || '未取到播放地址', stage: 'resolve' });
  }
  console.log('[lx] audio id=' + id + ' pf=' + r.platform + ' cached=' + (r.cached ? 1 : 0)
    + ' range=' + (req.headers.range || '-'));
  return pipeAudio(r.url, req, res);
}

async function handleLxProbe(res, url) {
  const id = (url.searchParams.get('id') || '').trim();
  const raw = (url.searchParams.get('url') || '').trim();
  const pf = (url.searchParams.get('platform') || 'kuwo').toLowerCase();
  let target = '';
  let resolveInfo = null;
  if (raw && /^https?:\/\//i.test(raw)) {
    target = raw;
  } else {
    if (!id) return send(res, 400, { ok: false, error: 'missing id or url' });
    resolveInfo = await resolveAudioUrl(id, pf, {
      name: (url.searchParams.get('name') || '').trim(),
      singer: (url.searchParams.get('singer') || '').trim(),
    });
    if (!resolveInfo.ok) return send(res, 200, { ok: false, stage: 'resolve', error: resolveInfo.error || '未取到播放地址' });
    target = resolveInfo.url;
  }
  const p = await probeUpstream(target);
  return send(res, 200, {
    ok: !!p.ok,
    stage: 'probe',
    platform: resolveInfo ? resolveInfo.platform : pf,
    cached: resolveInfo ? !!resolveInfo.cached : false,
    probe: p,
    error: p.ok ? '' : (p.error || '探测失败'),
  });
}

// ---------- 诊断上报 ----------
// v2.0.6：POST 不再要求 token（车机端上报头只带 Content-Type，历史上 100% 401）
function handleDiagPost(req, res) {
  readBody(req).then((raw) => {
    let obj;
    try { obj = JSON.parse(raw); } catch (e) { return send(res, 400, { ok: false, error: 'JSON 解析失败' }); }
    const id = newId();
    const rec = {
      id,
      receivedAt: new Date().toISOString(),
      version: obj.version || '',
      ua: obj.ua || '',
      loadStat: obj.loadStat || null,
      report: typeof obj.report === 'string' ? obj.report.slice(0, 200000) : '',
    };
    const day = id.slice(0, 8);
    const dir = path.join(DIAG_DIR, day);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(rec, null, 2));
    } catch (e) {
      return send(res, 500, { ok: false, error: '写入失败 ' + e.message });
    }
    console.log('[diag] ' + id + ' v=' + rec.version + ' bytes=' + raw.length);
    return send(res, 200, { ok: true, id });
  }).catch((e) => send(res, 400, { ok: false, error: e.message }));
}

function handleDiagList(req, res, url) {
  if (!authed(req, url)) return send(res, 401, { ok: false, error: 'token 无效' });
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '20', 10) || 20, 100);
  const out = [];
  let days = [];
  try { days = fs.readdirSync(DIAG_DIR).filter((x) => /^\d{8}$/.test(x)).sort().reverse(); } catch (e) {}
  for (const day of days) {
    let files = [];
    try { files = fs.readdirSync(path.join(DIAG_DIR, day)).filter((x) => x.endsWith('.json')).sort().reverse(); } catch (e) {}
    for (const f of files) {
      if (out.length >= limit) break;
      const p = path.join(DIAG_DIR, day, f);
      try {
        const j = JSON.parse(fs.readFileSync(p, 'utf8'));
        out.push({
          id: j.id, receivedAt: j.receivedAt, version: j.version,
          ua: (j.ua || '').slice(0, 160),
          sources: j.loadStat ? j.loadStat.sources : null,
          reportHead: (j.report || '').slice(0, 1200),
        });
      } catch (e) {}
    }
    if (out.length >= limit) break;
  }
  return send(res, 200, { ok: true, items: out });
}

function handleDiagGet(req, res, url) {
  if (!authed(req, url)) return send(res, 401, { ok: false, error: 'token 无效' });
  const id = url.searchParams.get('id') || '';
  if (!/^[\d-]+[0-9a-f]+$/.test(id)) return send(res, 400, { ok: false, error: 'id 非法' });
  const p = path.join(DIAG_DIR, id.slice(0, 8), id + '.json');
  try { return send(res, 200, JSON.parse(fs.readFileSync(p, 'utf8'))); }
  catch (e) { return send(res, 404, { ok: false, error: '未找到' }); }
}

// ---------- 多端同步 ----------
// v2.0.4：服务端兜底去重。旧版本对无 id 歌曲按本地随机标识判重，云端同一条歌被反复当成新歌
// 追加（曾出现收藏 785 条、去重后只有 1 条真实内容），这里按与前端一致的稳定键再清洗一遍，
// 无论哪个版本上传都不会把脏数据继续放大。
function syncKey(s) {
  if (!s || typeof s !== 'object') return '';
  const src = s.source ? String(s.source) : 'kw';
  const cands = [s.songmid, s.id, s.hash, s.songId, s.copyrightId];
  for (let i = 0; i < cands.length; i++) {
    const v = cands[i];
    if (v === undefined || v === null) continue;
    const t = String(v).trim();
    if (t === '' || t === '0' || t === 'undefined' || t === 'null') continue;
    return src + '|' + t;
  }
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ');
  const fp = norm(s.name) + '|' + norm(s.singer) + '|' + norm(s.albumName);
  return fp === '||' ? '' : src + '|fp:' + fp;
}
function dedupeSongs(list) {
  if (!Array.isArray(list)) return { list: [], removed: 0 };
  if (list.length < 2) return { list: list, removed: 0 };
  const seen = new Set();
  const out = [];
  for (const s of list) {
    const k = syncKey(s);
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    out.push(s);
  }
  return { list: out, removed: list.length - out.length };
}
function sanitizeSync(data) {
  const st = { favoritesRemoved: 0, playlistSongsRemoved: 0 };
  if (!data || typeof data !== 'object') return st;
  const fav = dedupeSongs(data.favorites);
  st.favoritesRemoved = fav.removed;
  data.favorites = fav.list;
  const pls = data.playlists;
  if (Array.isArray(pls)) {
    pls.forEach((pl) => {
      if (!pl || !Array.isArray(pl.songs)) return;
      const r = dedupeSongs(pl.songs);
      st.playlistSongsRemoved += r.removed;
      pl.songs = r.list;
    });
  } else if (pls && typeof pls === 'object') {
    Object.keys(pls).forEach((id) => {
      const pl = pls[id];
      if (!pl || !Array.isArray(pl.songs)) return;
      const r = dedupeSongs(pl.songs);
      st.playlistSongsRemoved += r.removed;
      pl.songs = r.list;
    });
  }
  return st;
}

function handleSync(req, res, url, method) {
  if (!authed(req, url)) return send(res, 401, { ok: false, error: 'token 无效' });
  if (method === 'GET') {
    let raw = '';
    try { raw = fs.readFileSync(SYNC_FILE, 'utf8'); } catch (e) { return send(res, 404, { ok: false, error: '尚未同步过' }); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(raw);
  }
  const t0 = Date.now();
  readBody(req).then((raw) => {
    let obj;
    try { obj = JSON.parse(raw); } catch (e) { return send(res, 400, { ok: false, error: 'JSON 解析失败' }); }
    const tParse = Date.now();
    let st = { favoritesRemoved: 0, playlistSongsRemoved: 0 };
    try { st = sanitizeSync(obj); } catch (e) {}
    const out = JSON.stringify(obj);
    const tmp = SYNC_FILE + '.tmp';
    fs.writeFileSync(tmp, out);
    fs.renameSync(tmp, SYNC_FILE);
    fs.writeFileSync(SYNC_FILE + '.meta.json', JSON.stringify({
      updatedAt: new Date().toISOString(), bytes: out.length,
    }));
    console.log('[sync] put bytes=' + out.length + ' in=' + raw.length +
      ' read_ms=' + (tParse - t0) + ' write_ms=' + (Date.now() - tParse) +
      ' dedup_fav=' + st.favoritesRemoved + ' dedup_pl=' + st.playlistSongsRemoved +
      ' total_ms=' + (Date.now() - t0));
    return send(res, 200, { ok: true, bytes: out.length, removed: st, updatedAt: new Date().toISOString() });
  }).catch((e) => send(res, 400, { ok: false, error: e.message }));
}

function handleSyncMeta(req, res, url) {
  if (!authed(req, url)) return send(res, 401, { ok: false, error: 'token 无效' });
  try { return send(res, 200, JSON.parse(fs.readFileSync(SYNC_FILE + '.meta.json', 'utf8'))); }
  catch (e) { return send(res, 200, { updatedAt: null }); }
}

// =====================================================================
// 多端同步 v2（V3.0.3）：条目级 Last-Write-Wins，集合 favorites / playlists / history / settings
//   数据文件 data/sync-v2.json：
//     { rev, updatedAt, items: { <col>: { <key>: { value, updatedAt, deleted, device, rev } } } }
//   - 每条目独立时间戳 updatedAt（毫秒）；服务端合并时「新者胜，相等保留已有」，删除写墓碑（deleted=true）
//   - rev 全局单调递增：客户端带 since=上次 rev 增量拉取（含自己刚推的，用于确认）
//   - 客户端（Android）本地 SQLite 同构存储，离线可读可写，联网后 POST items + since 一次完成推拉
// =====================================================================
const SYNC_COLS = ['favorites', 'playlists', 'history', 'settings'];
const SYNC2 = { rev: 0, updatedAt: null, items: {} };
const SYNC2_TOMBSTONE_MS = 30 * 24 * 3600 * 1000;
const SYNC2_MAX_PUSH = 5000;
const SYNC2_MAX_VALUE = 512 * 1024;

function sync2Load() {
  try {
    const j = JSON.parse(fs.readFileSync(SYNC2_FILE, 'utf8'));
    if (j && typeof j === 'object') {
      SYNC2.rev = Number(j.rev) || 0;
      SYNC2.updatedAt = j.updatedAt || null;
      SYNC2.items = j.items && typeof j.items === 'object' ? j.items : {};
    }
  } catch (e) { /* 首次启动无文件 */ }
  for (const col of SYNC_COLS) {
    if (!SYNC2.items[col] || typeof SYNC2.items[col] !== 'object') SYNC2.items[col] = {};
  }
}

function sync2Save() {
  // 清理 30 天前的墓碑（rev 单调不回退）
  const cut = Date.now() - SYNC2_TOMBSTONE_MS;
  for (const col of SYNC_COLS) {
    const bag = SYNC2.items[col];
    for (const key of Object.keys(bag)) {
      const it = bag[key];
      if (it && it.deleted && it.updatedAt < cut) delete bag[key];
    }
  }
  const tmp = SYNC2_FILE + '.tmp';
  const out = JSON.stringify({ rev: SYNC2.rev, updatedAt: SYNC2.updatedAt, items: SYNC2.items });
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, SYNC2_FILE);
}

/** 合并一批条目（LWW），返回实际生效条数 */
function sync2Apply(list) {
  let applied = 0;
  for (const it of list || []) {
    if (!it || typeof it !== 'object') continue;
    const col = String(it.col || '');
    if (SYNC_COLS.indexOf(col) < 0) continue;
    const key = String(it.key == null ? '' : it.key).slice(0, 256);
    if (!key) continue;
    const tsNum = Number(it.updatedAt);
    const updatedAt = isFinite(tsNum) && tsNum > 0 ? Math.floor(tsNum) : Date.now();
    const deleted = !!it.deleted;
    const device = String(it.device || '').slice(0, 64);
    const bag = SYNC2.items[col];
    const cur = bag[key];
    if (cur && updatedAt <= cur.updatedAt) continue; // 旧于或等于现有：忽略（LWW）
    let value = null;
    if (!deleted) {
      value = it.value === undefined ? null : it.value;
      if (value !== null) {
        let vs;
        try { vs = JSON.stringify(value); } catch (e) { continue; }
        if (vs.length > SYNC2_MAX_VALUE) continue;
      }
    }
    SYNC2.rev += 1;
    bag[key] = { value: value, updatedAt: updatedAt, deleted: deleted, device: device, rev: SYNC2.rev };
    applied += 1;
  }
  if (applied > 0) {
    SYNC2.updatedAt = new Date().toISOString();
    sync2Save();
  }
  return applied;
}

function sync2Changes(since) {
  const s = isFinite(Number(since)) ? Number(since) : 0;
  const out = [];
  for (const col of SYNC_COLS) {
    const bag = SYNC2.items[col] || {};
    for (const key of Object.keys(bag)) {
      const it = bag[key];
      if (it && it.rev > s) {
        out.push({ col: col, key: key, value: it.value, updatedAt: it.updatedAt, deleted: it.deleted, device: it.device, rev: it.rev });
      }
    }
  }
  out.sort((a, b) => a.rev - b.rev);
  return out;
}

function readJsonBody(req) {
  return readBody(req).then((raw) => {
    if (!raw) return {};
    return JSON.parse(raw);
  });
}

function handleSyncV2(req, res, url, method) {
  if (!authed(req, url)) return send(res, 401, { ok: false, error: 'token 无效' });
  if (method === 'GET') {
    const since = Number(url.searchParams.get('since') || 0) || 0;
    return send(res, 200, { ok: true, rev: SYNC2.rev, serverTime: Date.now(), changes: sync2Changes(since) });
  }
  if (method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' });
  readJsonBody(req).then((obj) => {
    if (!obj || typeof obj !== 'object') return send(res, 400, { ok: false, error: 'JSON 对象无效' });
    const device = String(obj.device || '').slice(0, 64);
    const items = Array.isArray(obj.items) ? obj.items.slice(0, SYNC2_MAX_PUSH) : [];
    if (device) for (const it of items) if (it && typeof it === 'object' && !it.device) it.device = device;
    const since = Number(obj.since || 0) || 0;
    const applied = sync2Apply(items);
    if (applied > 0) {
      console.log('[sync2] put device=' + (device || '-') + ' items=' + items.length + ' applied=' + applied
        + ' rev=' + SYNC2.rev + ' since=' + since + ' changes=' + (SYNC2.rev > since ? 'yes' : 'no'));
    }
    return send(res, 200, {
      ok: true, rev: SYNC2.rev, serverTime: Date.now(), applied: applied,
      changes: sync2Changes(since),
    });
  }).catch((e) => send(res, 400, { ok: false, error: 'JSON 解析失败：' + (e && e.message || e) }));
}

/** 歌曲稳定键（客户端 favorites / history 的 key 与之一致） */
function songKeyOf(s) {
  if (!s || typeof s !== 'object') return '';
  let pf = String(s.platform || s.source || '').toLowerCase();
  if (pf === 'kw') pf = 'kuwo';
  if (pf === 'wy') pf = 'netease';
  if (!pf) pf = 'x';
  const cands = [s.id, s.songId, s.songmid, s.hash, s.copyrightId];
  for (let i = 0; i < cands.length; i++) {
    const v = cands[i];
    if (v === undefined || v === null) continue;
    const t = String(v).trim();
    if (t === '' || t === '0' || t === 'undefined' || t === 'null') continue;
    return pf + '|' + t;
  }
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ');
  const fp = norm(s.name) + '|' + norm(s.singer) + '|' + norm(s.albumName || s.album);
  return fp === '||' ? '' : pf + '|fp:' + fp;
}

// ---------- 歌单 REST（/api/songlist）与 sync/v2 共用 playlists 集合 ----------
function liveValues(col) {
  const bag = SYNC2.items[col] || {};
  const out = [];
  for (const key of Object.keys(bag)) {
    const it = bag[key];
    if (it && !it.deleted) out.push({ key: key, value: it.value, updatedAt: it.updatedAt });
  }
  return out;
}

function handleSonglist(req, res, url, method) {
  if (!authed(req, url)) return send(res, 401, { ok: false, error: 'token 无效' });
  const bag = SYNC2.items.playlists;
  if (method === 'GET') {
    const list = liveValues('playlists').map((x) => Object.assign({ id: x.key }, x.value || {}))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return send(res, 200, { ok: true, rev: SYNC2.rev, playlists: list });
  }
  const finish = (obj, fn) => {
    const doWrite = (body) => {
      try {
        if (!body || typeof body !== 'object') return send(res, 400, { ok: false, error: 'JSON 对象无效' });
        const device = String(body.device || 'rest').slice(0, 64);
        let id = String(body.id || url.searchParams.get('id') || '').trim().slice(0, 96);
        const cur = id ? bag[id] : null;
        const existing = cur && !cur.deleted ? (cur.value || {}) : null;
        if (method === 'DELETE') {
          if (!id) return send(res, 400, { ok: false, error: 'missing id' });
          const ts = Math.max(Date.now(), (cur ? cur.updatedAt : 0) + 1);
          const n = sync2Apply([{ col: 'playlists', key: id, value: null, updatedAt: ts, deleted: true, device: device }]);
          return send(res, 200, { ok: true, id: id, deleted: true, applied: n });
        }
        const name = String(body.name || (existing && existing.name) || '').trim().slice(0, 120);
        if (!name) return send(res, 400, { ok: false, error: 'missing name' });
        if (!id) id = 'pl-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex');
        const songs = Array.isArray(body.songs) ? body.songs : (existing && Array.isArray(existing.songs) ? existing.songs : []);
        const ts = Math.max(Date.now(), (cur ? cur.updatedAt : 0) + 1, Number(body.updatedAt) > 0 && Number(body.updatedAt) > (cur ? cur.updatedAt : 0) ? Number(body.updatedAt) : 0);
        const value = {
          id: id, name: name, songs: songs,
          createdAt: (existing && existing.createdAt) || Number(body.createdAt) || ts,
          updatedAt: ts,
        };
        const n = sync2Apply([{ col: 'playlists', key: id, value: value, updatedAt: ts, deleted: false, device: device }]);
        return send(res, 200, { ok: true, id: id, updatedAt: ts, applied: n, playlist: value });
      } catch (e) {
        return send(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    };
    readJsonBody(req).then(doWrite).catch((e) => send(res, 400, { ok: false, error: 'JSON 解析失败：' + (e && e.message || e) }));
  };
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') return finish();
  return send(res, 405, { ok: false, error: 'method not allowed' });
}

// ---------- 播放历史 REST（/api/history）与 sync/v2 共用 history 集合 ----------
function handleHistory(req, res, url, method) {
  if (!authed(req, url)) return send(res, 401, { ok: false, error: 'token 无效' });
  const bag = SYNC2.items.history;
  if (method === 'GET') {
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 1), 500);
    const items = liveValues('history').map((x) => Object.assign({ key: x.key, updatedAt: x.updatedAt }, x.value || {}))
      .sort((a, b) => (Number(b.playedAt) || 0) - (Number(a.playedAt) || 0)).slice(0, limit);
    return send(res, 200, { ok: true, rev: SYNC2.rev, items: items });
  }
  readJsonBody(req).then((body) => {
    if (!body || typeof body !== 'object') return send(res, 400, { ok: false, error: 'JSON 对象无效' });
    const device = String(body.device || 'rest').slice(0, 64);
    if (method === 'DELETE') {
      const key = String(body.key || url.searchParams.get('key') || '').trim().slice(0, 256);
      if (!key) return send(res, 400, { ok: false, error: 'missing key' });
      const cur = bag[key];
      const ts = Math.max(Date.now(), (cur ? cur.updatedAt : 0) + 1);
      const n = sync2Apply([{ col: 'history', key: key, value: null, updatedAt: ts, deleted: true, device: device }]);
      return send(res, 200, { ok: true, key: key, deleted: true, applied: n });
    }
    if (method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' });
    const song = body.song && typeof body.song === 'object' ? body.song : null;
    if (!song) return send(res, 400, { ok: false, error: 'missing song' });
    const key = String(body.key || songKeyOf(song)).slice(0, 256);
    if (!key) return send(res, 400, { ok: false, error: '无法生成歌曲键' });
    const cur = bag[key];
    const prev = cur && !cur.deleted ? (cur.value || {}) : null;
    const now = Date.now();
    const playedAt = Number(body.playedAt) > 0 ? Number(body.playedAt) : now;
    const ts = Math.max(now, (cur ? cur.updatedAt : 0) + 1);
    const value = { song: song, playedAt: playedAt, playCount: (prev && Number(prev.playCount) || 0) + 1 };
    const n = sync2Apply([{ col: 'history', key: key, value: value, updatedAt: ts, deleted: false, device: device }]);
    return send(res, 200, { ok: true, key: key, playedAt: playedAt, playCount: value.playCount, applied: n });
  }).catch((e) => send(res, 400, { ok: false, error: 'JSON 解析失败：' + (e && e.message || e) }));
}

// ---------- 服务端统一取链（/api/music-url，V3.0.3） ----------
// 用途：客户端直连取链（音源脚本）全失败时的服务端兜底；只做「按歌名+歌手严格匹配 → 同曲直链」，
//       返回 /api/lx/audio 中继地址（车机只连自有域名）+ 直链。公开接口（与 /api/lx/* 一致）。
function pickBestKuwo(list, name, singer) {
  const nn = normName(name);
  if (!nn) return null;
  const singers = String(singer || '').split(/[\/,、&\s]+/).map((x) => normName(x)).filter((x) => x && x.length > 1);
  let best = null;
  let bestScore = 0;
  for (const it of list || []) {
    const cand = normName(it.name);
    let score = 0;
    if (cand === nn) score += 40;
    else if (cand.indexOf(nn) >= 0 || nn.indexOf(cand) >= 0) score += 20;
    else continue;
    const cs = normName(it.singer);
    let hit = false;
    for (const s of singers) if (s && cs.indexOf(s) >= 0) { hit = true; break; }
    if (hit) score += 35;
    else if (singers.length) score -= 20;
    if (score > bestScore) { bestScore = score; best = it; }
  }
  return bestScore >= 55 ? best : null;
}

function relayAudioPath(id, platform, name, singer) {
  let q = '/api/lx/audio?id=' + encodeURIComponent(id) + '&platform=' + encodeURIComponent(platform);
  if (name) q += '&name=' + encodeURIComponent(name);
  if (singer) q += '&singer=' + encodeURIComponent(singer);
  return q;
}

async function handleMusicUrl(req, res, url, method) {
  let p = {
    name: url.searchParams.get('name') || '',
    singer: url.searchParams.get('singer') || '',
    id: url.searchParams.get('id') || '',
    platform: (url.searchParams.get('platform') || '').toLowerCase(),
  };
  if (method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (body && typeof body === 'object') {
        if (body.name !== undefined) p.name = String(body.name || '');
        if (body.singer !== undefined) p.singer = String(body.singer || '');
        if (body.id !== undefined) p.id = String(body.id || '');
        if (body.platform !== undefined) p.platform = String(body.platform || '').toLowerCase();
      }
    } catch (e) { return send(res, 400, { ok: false, error: 'JSON 解析失败' }); }
  }
  const name = String(p.name || '').trim().slice(0, 120);
  const singer = String(p.singer || '').trim().slice(0, 120);
  const id = String(p.id || '').trim().slice(0, 64);
  let platform = p.platform;
  if (platform === 'kw') platform = 'kuwo';
  if (platform === 'wy') platform = 'netease';
  if (!id && !name) return send(res, 400, { ok: false, error: 'missing name or id' });
  const t0 = Date.now();
  const budget = new Promise((resolve) => setTimeout(
    () => resolve({ ok: false, error: '服务端取链超时（12s）', timeout: true }), 12000));
  const work = (async () => {
    let pick = null;
    if (id && (platform === 'netease' || platform === 'kuwo')) pick = { id: id, platform: platform, matched: null };
    if (!pick && name) {
      const kw = (name + ' ' + singer).trim();
      const [ne, kwRes] = await Promise.all([neteaseSearch(kw, 1, 10), kuwoSearch(kw, 1, 10)]);
      const bestNe = ne.ok ? pickBestNetease(ne.list, name, singer) : null;
      if (bestNe) pick = { id: bestNe.id, platform: 'netease', matched: bestNe };
      else if (kwRes.ok) {
        const bestKw = pickBestKuwo(kwRes.list, name, singer);
        if (bestKw) pick = { id: bestKw.id, platform: 'kuwo', matched: bestKw };
      }
    }
    if (!pick) return { ok: false, error: '未找到匹配歌曲（歌名+歌手严格匹配失败）' };
    const m = pick.matched || {};
    const r = await resolveAudioUrl(pick.id, pick.platform, { name: name || m.name || '', singer: singer || m.singer || '' });
    if (!r.ok) return { ok: false, platform: pick.platform, id: pick.id, error: r.error || '取链失败' };
    return {
      ok: true, platform: pick.platform, id: pick.id,
      matched: pick.matched ? { id: pick.matched.id, name: pick.matched.name, singer: pick.matched.singer, albumName: pick.matched.albumName || '' } : null,
      direct: r.url,
      relay: relayAudioPath(pick.id, pick.platform, name || m.name || '', singer || m.singer || ''),
      via: r.via || '',
    };
  })();
  const out = await Promise.race([work, budget]);
  out.ms = Date.now() - t0;
  return send(res, 200, out);
}

// ---------- 版本清单 ----------
function handleManifest(req, res, url, method) {
  if (method === 'PUT') {
    if (!authed(req, url)) return send(res, 401, { ok: false, error: 'token 无效' });
    return readBody(req).then((raw) => {
      let j;
      try { j = JSON.parse(raw); } catch (e) { return send(res, 400, { ok: false, error: 'JSON 解析失败' }); }
      fs.writeFileSync(MANIFEST_FILE, JSON.stringify(j, null, 2));
      return send(res, 200, { ok: true });
    }).catch((e) => send(res, 400, { ok: false, error: e.message }));
  }
  try {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(MANIFEST_FILE, 'utf8'));
  } catch (e) {
    return send(res, 404, { ok: false, error: '尚未发布清单' });
  }
}

// ---------- APK 下载 ----------
// v2.0.9：支持 Range 断点续传。
// 车机在国内网络拉 435KB 的包，链路抖动时经常中途断流；原实现一律返回 200 +
// 完整 Content-Length，系统 DownloadManager 无法续传，只能从头重下，
// 表现为「在线更新下载失败 / 卡在某个百分比」。这里按 RFC 7233 处理单段 Range。
function handleApk(req, res, p) {
  // p 为请求路径；带版本号路由取 data 目录下同名文件，别名路由仍指向固定别名文件
  const file = (p && p !== '/CarLXMusic-android.apk') ? path.join(DATA, path.basename(p)) : APK_FILE;
  let st;
  try { st = fs.statSync(file); } catch (e) { return send(res, 404, 'APK 尚未发布'); }
  const size = st.size;
  const base = {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Disposition': 'attachment; filename="' + path.basename(file) + '"',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=300',
    'Last-Modified': st.mtime.toUTCString(),
  };
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start = m[1] === '' ? null : parseInt(m[1], 10);
      let end = m[2] === '' ? null : parseInt(m[2], 10);
      if (start === null) { start = Math.max(0, size - end); end = size - 1; }
      else if (end === null || end >= size) { end = size - 1; }
      if (start > end || start >= size) {
        res.writeHead(416, Object.assign({ 'Content-Range': 'bytes */' + size }, base));
        return res.end();
      }
      res.writeHead(206, Object.assign({
        'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
        'Content-Length': end - start + 1,
      }, base));
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start: start, end: end }).pipe(res);
    }
  }
  res.writeHead(200, Object.assign({ 'Content-Length': size }, base));
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { return send(res, 400, { ok: false, error: 'bad url' }); }
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/health') {
    return send(res, 200, {
      ok: true, service: 'carlx-api', uptime: Math.round(process.uptime()),
      now: new Date().toISOString(),
      apk: fs.existsSync(APK_FILE) ? fs.statSync(APK_FILE).size : 0,
      lx: true,
      sync2: true,
    });
  }
  if (p === '/api/diag' && m === 'POST') return handleDiagPost(req, res);
  if (p === '/api/diag/list' && m === 'GET') return handleDiagList(req, res, url);
  if (p === '/api/diag/get' && m === 'GET') return handleDiagGet(req, res, url);
  if (p === '/api/sync') return handleSync(req, res, url, m);
  if (p === '/api/sync/meta') return handleSyncMeta(req, res, url);
  if (p === '/api/sync/v2') return handleSyncV2(req, res, url, m);
  if (p === '/api/songlist') return handleSonglist(req, res, url, m);
  if (p === '/api/history') return handleHistory(req, res, url, m);
  if (p === '/api/music-url' && (m === 'GET' || m === 'POST')) {
    return handleMusicUrl(req, res, url, m).catch((e) => send(res, 500, { ok: false, error: String(e && e.message || e) }));
  }
  if (p === '/app-update.json') return handleManifest(req, res, url, m);
  if ((p === '/CarLXMusic-android.apk' || APK_VERSIONED_RE.test(p)) && (m === 'GET' || m === 'HEAD')) return handleApk(req, res, p);

  // 自建音源代理（v2.0.6）
  if (p === '/api/lx/search' && m === 'GET') {
    return handleLxSearch(res, url).catch((e) => send(res, 500, { ok: false, error: String(e && e.message || e) }));
  }
  if (p === '/api/lx/url' && m === 'GET') {
    return handleLxUrl(res, url).catch((e) => send(res, 500, { ok: false, error: String(e && e.message || e) }));
  }
  if (p === '/api/lx/lyric' && m === 'GET') {
    return handleLxLyric(res, url).catch((e) => send(res, 500, { ok: false, error: String(e && e.message || e) }));
  }
  // v2.0.7：音频流反代 + 服务端直链探测
  if (p === '/api/lx/audio' && (m === 'GET' || m === 'HEAD')) {
    return handleLxAudio(req, res, url).catch((e) => send(res, 502, { ok: false, error: String(e && e.message || e) }));
  }
  if (p === '/api/lx/probe' && m === 'GET') {
    return handleLxProbe(res, url).catch((e) => send(res, 500, { ok: false, error: String(e && e.message || e) }));
  }

  if (p === '/' || p === '/index.html') {
    return send(res, 200, 'carlx-api is running\n\nget /api/health\n');
  }
  return send(res, 404, { ok: false, error: 'not found', path: p });
});

sync2Load();
server.listen(PORT, '0.0.0.0', () => {
  console.log('carlx-api listening on ' + PORT + ' tokenSet=' + (!!TOKEN) + ' lx=on sync2=on rev=' + SYNC2.rev);
});
