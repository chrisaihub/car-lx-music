// carlx-api 统一后台（V3.0.3 同步 + V3.0.4 诊断）接口回归：
//   起一个真实 server.js 子进程（临时数据目录 + 固定测试令牌），覆盖
//   /api/sync/v2（条目级 LWW / 增量 rev / 墓碑 / 陈旧写忽略）、/api/songlist、/api/history、
//   /api/music-url、/api/diag（公开上报 + 令牌读取）、旧 /api/sync 兼容、重启持久化。
// 运行：node test/carlx-server.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = join(ROOT, 'deploy/carlx-api/server.js');
const TOKEN = 'test-token-v303';
const PORT = 18800 + Math.floor(Math.random() * 150);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), 'carlx-api-test-'));

let failed = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}: ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failed++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 用接近当前时间的时间戳（服务端会清理 30 天前的墓碑，测试里不能用 1970 年的小数字）
const T0 = Date.now() - 3600 * 1000;
const ts = (n) => T0 + n;

async function req(method, path, body, token = TOKEN) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['X-Carlx-Token'] = token;
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await r.json(); } catch (e) { /* 非 JSON */ }
  return { status: r.status, json };
}

function startServer() {
  const p = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(PORT), CARLX_TOKEN: TOKEN, CARLX_DATA_DIR: DATA },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stdout.on('data', () => {});
  p.stderr.on('data', (d) => process.stderr.write('[srv] ' + d));
  return p;
}

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return true;
    } catch (e) { /* retry */ }
    await sleep(60);
  }
  return false;
}

let srv = startServer();
try {
  check('服务启动', await waitUp());

  // ---------- 1. 健康检查 + 鉴权 ----------
  const h = await req('GET', '/api/health', undefined, null);
  check('health ok + sync2 标记', h.status === 200 && h.json.ok === true && h.json.sync2 === true, JSON.stringify(h.json));

  const noTok = await req('GET', '/api/sync/v2?since=0', undefined, null);
  check('sync/v2 无令牌 401', noTok.status === 401);
  const badTok = await req('GET', '/api/sync/v2?since=0', undefined, 'wrong-token');
  check('sync/v2 错令牌 401', badTok.status === 401);
  const empty0 = await req('GET', '/api/sync/v2?since=0');
  check('sync/v2 初始为空', empty0.status === 200 && empty0.json.rev === 0 && empty0.json.changes.length === 0, JSON.stringify(empty0.json));

  // ---------- 2. 设备 A 收藏一首歌 → 设备 B 拉取可见 ----------
  const favA = { name: '晴天', singer: '周杰伦', platform: 'kuwo', id: '228908', sourceName: '酷我' };
  const pushA = await req('POST', '/api/sync/v2', {
    device: 'device-A', since: 0,
    items: [{ col: 'favorites', key: 'kuwo|228908', value: favA, updatedAt: ts(1000) }],
  });
  check('A 推收藏 applied=1 rev=1', pushA.json.applied === 1 && pushA.json.rev === 1, JSON.stringify(pushA.json).slice(0, 160));
  check('A 响应含刚推的条目（rev1）', pushA.json.changes.length === 1 && pushA.json.changes[0].key === 'kuwo|228908' && pushA.json.changes[0].rev === 1 && pushA.json.changes[0].device === 'device-A');

  const pullB = await req('GET', '/api/sync/v2?since=0');
  const bItem = pullB.json.changes.find((c) => c.col === 'favorites' && c.key === 'kuwo|228908');
  check('B 首次拉取看到 A 的收藏', !!bItem && bItem.value.name === '晴天' && bItem.deleted === false && bItem.updatedAt === ts(1000));

  // ---------- 3. B 取消收藏（墓碑）→ A 增量拉取可见 ----------
  const delB = await req('POST', '/api/sync/v2', {
    device: 'device-B', since: 1,
    items: [{ col: 'favorites', key: 'kuwo|228908', value: null, updatedAt: ts(2000), deleted: true }],
  });
  check('B 删收藏 applied=1 rev=2', delB.json.applied === 1 && delB.json.rev === 2, JSON.stringify(delB.json).slice(0, 140));
  const aInc = await req('GET', '/api/sync/v2?since=1');
  const tomb = aInc.json.changes.find((c) => c.key === 'kuwo|228908');
  check('A 增量(since=1)只拿到墓碑', aInc.json.changes.length === 1 && !!tomb && tomb.deleted === true && tomb.updatedAt === ts(2000) && tomb.value === null);

  // ---------- 4. 陈旧写（时间戳落后）被忽略 ----------
  const stale = await req('POST', '/api/sync/v2', {
    device: 'device-A', since: 0,
    items: [{ col: 'favorites', key: 'kuwo|228908', value: favA, updatedAt: ts(1500) }],
  });
  check('陈旧写(1500 < 2000)被忽略', stale.json.applied === 0 && stale.json.rev === 2, JSON.stringify(stale.json).slice(0, 120));
  const still = await req('GET', '/api/sync/v2?since=0');
  const stillItem = still.json.changes.find((c) => c.key === 'kuwo|228908');
  check('墓碑未被陈旧写复活', !!stillItem && stillItem.deleted === true && stillItem.updatedAt === ts(2000));

  // ---------- 5. 并发冲突：LWW 新者胜 ----------
  await req('POST', '/api/sync/v2', { device: 'device-A', items: [{ col: 'settings', key: 'quality', value: 'flac', updatedAt: ts(5000) }] });
  const older = await req('POST', '/api/sync/v2', { device: 'device-B', items: [{ col: 'settings', key: 'quality', value: '128k', updatedAt: ts(4000) }] });
  check('较旧设置写被忽略', older.json.applied === 0);
  const newer = await req('POST', '/api/sync/v2', { device: 'device-B', items: [{ col: 'settings', key: 'quality', value: '320k', updatedAt: ts(6000) }] });
  check('较新设置写生效', newer.json.applied === 1);
  const setNow = await req('GET', '/api/sync/v2?since=0');
  const q = setNow.json.changes.find((c) => c.col === 'settings' && c.key === 'quality');
  check('设置最终值=320k (LWW 6000)', !!q && q.value === '320k' && q.updatedAt === ts(6000));

  // ---------- 6. 非法条目被过滤 ----------
  const bad = await req('POST', '/api/sync/v2', {
    device: 'device-A',
    items: [
      { col: 'unknown', key: 'x', value: 1, updatedAt: ts(7000) },
      { col: 'favorites', key: '', value: 1, updatedAt: ts(7000) },
      null,
      { col: 'settings', key: 'auto_download', value: false, updatedAt: ts(7000) },
    ],
  });
  check('非法集合/空 key/null 被忽略，合法项生效', bad.json.applied === 1, JSON.stringify(bad.json).slice(0, 120));

  // ---------- 7. /api/songlist REST 与 sync/v2 同一份数据 ----------
  const revBefore = (await req('GET', '/api/sync/v2?since=0')).json.rev;
  const plSongs = [{ name: '晴天', singer: '周杰伦', platform: 'kuwo', id: '228908' }, { name: '发如雪', singer: '周杰伦', platform: 'kuwo', id: '118990' }];
  const plPut = await req('PUT', '/api/songlist', { name: '开车听', songs: plSongs });
  const plId = plPut.json.id;
  check('PUT /api/songlist 创建歌单', plPut.status === 200 && plPut.json.ok === true && /^pl-/.test(plId || ''), JSON.stringify(plPut.json).slice(0, 140));
  const plGet = await req('GET', '/api/songlist');
  const pl = (plGet.json.playlists || []).find((p) => p.id === plId);
  check('GET /api/songlist 可见且含 2 首', !!pl && pl.name === '开车听' && pl.songs.length === 2);
  const plSync = await req('GET', `/api/sync/v2?since=${revBefore}`);
  check('歌单同时出现在 sync/v2 增量(playlists)', plSync.json.changes.some((c) => c.col === 'playlists' && c.key === plId && !c.deleted));
  const plRename = await req('PUT', '/api/songlist', { id: plId, name: '开车听·改', songs: plSongs });
  check('PUT 带 id=更新同一歌单', plRename.json.ok === true && plRename.json.id === plId);
  const plGet2 = await req('GET', '/api/songlist');
  const pl2 = (plGet2.json.playlists || []).find((p) => p.id === plId);
  check('改名后名称生效', !!pl2 && pl2.name === '开车听·改');
  const plDel = await req('DELETE', `/api/songlist?id=${encodeURIComponent(plId)}`);
  check('DELETE /api/songlist', plDel.json.ok === true && plDel.json.deleted === true);
  const plGet3 = await req('GET', '/api/songlist');
  check('删除后列表不再返回', !(plGet3.json.playlists || []).some((p) => p.id === plId));

  // ---------- 8. /api/history REST ----------
  const song = { name: '晴天', singer: '周杰伦', platform: 'kuwo', id: '228908' };
  const h1 = await req('POST', '/api/history', { song, playedAt: 111000 });
  check('POST /api/history 首次 playCount=1', h1.json.ok === true && h1.json.playCount === 1 && h1.json.key === 'kuwo|228908', JSON.stringify(h1.json));
  const h2 = await req('POST', '/api/history', { song, playedAt: 222000 });
  check('POST /api/history 再次 playCount=2', h2.json.ok === true && h2.json.playCount === 2);
  const hg = await req('GET', '/api/history?limit=10');
  const hi = (hg.json.items || []).find((x) => x.key === 'kuwo|228908');
  check('GET /api/history 可见且 playedAt=222000', !!hi && hi.playCount === 2 && hi.playedAt === 222000);
  const hSync = await req('GET', '/api/sync/v2?since=0');
  check('历史同时出现在 sync/v2 (history)', hSync.json.changes.some((c) => c.col === 'history' && c.key === 'kuwo|228908' && c.value && c.value.playCount === 2));

  // ---------- 9. 旧 /api/sync 仍兼容 ----------
  const legacyPut = await req('PUT', '/api/sync', { favorites: [{ name: '老接口', id: '1' }], playlists: [] });
  check('旧 PUT /api/sync 仍可用', legacyPut.status === 200 && legacyPut.json.ok === true, JSON.stringify(legacyPut.json).slice(0, 120));
  const legacyGet = await req('GET', '/api/sync');
  check('旧 GET /api/sync 返回原结构', legacyGet.status === 200 && legacyGet.json.favorites && legacyGet.json.favorites[0].name === '老接口');

  // ---------- 10. /api/music-url ----------
  const mu400 = await req('GET', '/api/music-url', undefined, null);
  check('/api/music-url 缺参 400', mu400.status === 400);
  // 真网调用（软校验：网络不通不判 FAIL，只要求协议完整；通了则校验 relay 形状）
  const muLive = await req('POST', '/api/music-url', { name: '晴天', singer: '周杰伦' }, null);
  const mj = muLive.json || {};
  check('/api/music-url 协议完整', muLive.status === 200 && typeof mj.ok === 'boolean' && typeof mj.ms === 'number', JSON.stringify(mj).slice(0, 220));
  if (mj.ok) {
    check('/api/music-url 命中返回 relay(/api/lx/audio) + direct', String(mj.relay || '').startsWith('/api/lx/audio?id=') && /^https?:\/\//.test(String(mj.direct || '')), `platform=${mj.platform} id=${mj.id} via=${mj.via} ms=${mj.ms}`);
  } else {
    console.log('INFO: 真网取链未命中（不判 FAIL）：' + (mj.error || ''));
  }

  // ---------- 10b. /api/diag 诊断上报（V3.0.4：POST 公开，列表/详情需令牌） ----------
  const diagPost = await req('POST', '/api/diag', {
    version: '3.0.4',
    ua: 'CarLXMusic-Native/3.0.4 (Android; car-lx-music) TEST',
    loadStat: { total: 56, loaded: 46, registeredScripts: 40, sources: 208, skipped: 10, failed: 1 },
    report: '== 深度网络诊断（五层）==\n① 应用源站: HTTP 200\n== 结论 ==\n测试报告',
  }, null);
  const diagId = diagPost.json && diagPost.json.id;
  check('/api/diag POST 无需令牌即成功并返回编号', diagPost.status === 200 && diagPost.json.ok === true && /^[\d-]+[0-9a-f]+$/.test(String(diagId || '')), JSON.stringify(diagPost.json));
  const diagListNoTok = await req('GET', '/api/diag/list', undefined, null);
  check('/api/diag/list 无令牌 401', diagListNoTok.status === 401);
  const diagList = await req('GET', '/api/diag/list?limit=5');
  const dl = (diagList.json && diagList.json.items || []).find((x) => x.id === diagId);
  check('/api/diag/list 含刚上报记录（版本/来源数/报告头）', diagList.status === 200 && !!dl && dl.version === '3.0.4' && dl.sources === 208 && String(dl.reportHead || '').includes('深度网络诊断'), JSON.stringify(dl || {}).slice(0, 160));
  const diagGet = await req('GET', `/api/diag/get?id=${encodeURIComponent(String(diagId || ''))}`);
  check('/api/diag/get 取回完整报告 + loadStat', diagGet.status === 200 && String(diagGet.json.report || '').includes('== 结论 ==') && diagGet.json.loadStat && diagGet.json.loadStat.loaded === 46, JSON.stringify(diagGet.json).slice(0, 160));

  // ---------- 11. 重启持久化 ----------
  const revBeforeRestart = (await req('GET', '/api/sync/v2?since=0')).json.rev;
  srv.kill('SIGTERM');
  await sleep(400);
  srv = startServer();
  check('重启后服务恢复', await waitUp());
  const after = await req('GET', '/api/sync/v2?since=0');
  check('重启后 rev 与条目保留', after.json.rev === revBeforeRestart && after.json.changes.some((c) => c.col === 'settings' && c.key === 'quality' && c.value === '320k'),
    `rev=${after.json.rev}/${revBeforeRestart}`);
  const afterHist = await req('GET', '/api/history?limit=5');
  check('重启后历史保留', (afterHist.json.items || []).some((x) => x.key === 'kuwo|228908'));

  console.log(failed === 0 ? '\nPASS: carlx-api（v3.0.3 同步 + v3.0.4 诊断）全部接口测试通过' : `\nFAIL: ${failed} 项未通过`);
} catch (e) {
  console.error('carlx-server test error:', e);
  failed += 1;
} finally {
  try { srv.kill('SIGTERM'); } catch (e) {}
  await sleep(200);
  try { rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
}
if (typeof process.reallyExit === 'function') process.reallyExit(failed === 0 ? 0 : 1);
process.exit(failed === 0 ? 0 : 1);
