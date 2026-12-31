'use strict';

/* =====================================================================
 * app.js — 车规级洛雪音乐播放器（大屏触控）
 * ===================================================================== */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const LS_SETTINGS = 'car_lx_settings';
// v2.0.9：本地设置结构版本。用于「音源开关」一次性迁移（见 loadSettings）
const SETTINGS_VER = 209;
const LS_DATA = 'car_lx_data';
const LS_SEARCH_HISTORY = 'car_lx_search_history';   // v2.0：搜索历史（纯 localStorage）
const LS_LYRIC_CACHE = 'car_lx_lyric_cache';         // v2.0：歌词缓存（歌手-歌名）
const LS_UPDATE = 'car_lx_update';                   // v2.0：更新检查记录

// ---------- 版本与在线更新（APK 无需重新打包，车机自己下载安装） ----------
const APP_VERSION = '3.0.0';
const APP_UA = 'CarLXMusic/3.0.0';
// 自建服务（树莓派 + Cloudflare Tunnel）：诊断上报 / 多端同步 / 版本清单 / APK 下载
const CARLX_API = 'https://carlx.chrishub.top';
// v2.0.12 安全修复：令牌不再硬编码进公开仓库（此前自 v2.0.5 起明文暴露）。
// APK 由壳层在页面加载前通过 evaluateJavascript 注入 window.CARLX_TOKEN；
// Web 版走同源部署，无需令牌（令牌校验只对同步读取侧生效，服务端未配置 TOKEN 时放行）。
const CARLX_TOKEN = (function () {
  try {
    if (typeof window === 'undefined') return '';
    if (window.CARLX_TOKEN) return window.CARLX_TOKEN;
    // v3.0.0：在线壳每次页面加载完成后才注入，可能晚于本脚本执行；原生桥可直接同步取
    if (window.NativeBridge && typeof window.NativeBridge.getToken === 'function') {
      return window.NativeBridge.getToken() || '';
    }
  } catch (e) {}
  return '';
})();
// 更新清单：Web 版与 index.html 同目录（public/app-update.json）
const UPDATE_MANIFEST = 'app-update.json';
// APK（file:// 环境）无法读取同级清单，走自建服务拉取远端清单
const UPDATE_MANIFEST_REMOTE = CARLX_API + '/app-update.json';
// 远端清单候选顺序：自建服务优先，GitHub raw 兜底
const UPDATE_MANIFEST_SOURCES = [CARLX_API + '/app-update.json', 'https://raw.githubusercontent.com/chrisaihub/car-lx-music/main/public/app-update.json'];
// 兜底：清单拉不到时使用内置信息（仅用于展示与手动更新入口，不参与“发现新版”判断）
const UPDATE_FALLBACK = {
  version: '3.0.0',
  versionCode: 300,
  apkUrl: CARLX_API + '/CarLXMusic-android.apk',
  changelog: 'v3.0.0：整合恢复 2.0.x 丢失功能（智能测速排序、跨源回退取链、音质自动降级、接口失效源默认关闭、播放诊断、深度诊断）+ APK 在线加载与离线模式提示。',
};

// v3.0.0（从 2.0.x 恢复）：取链后端已确认失效的公益聚合源，默认关闭避免点播必失败；
// 用户仍可在「设置 → 音源」里手动重新启用；跨源回退会自动兜底。
const KNOWN_BAD_SOURCES = [
  '非常刀 v5',
  '西瓜聚合',
  '全豆要-聚合音源-V4.1（酷狗挂了）',
  '裤佬SVIP音源(二改整合版) v3.0.0',
  '裤佬SVIP音源(二改整合版) v3.1.0',
  '杰翔聚合音源V2.3.0',
  '杰翔聚合音源V2.3.0（QQ用不了）',
];

// v2.0.7 音频路由：直链（CDN 可达时最快）↔ 自有域名音频反代（CDN 不可达时兜底）
const LS_AUDIO_ROUTE = 'car_lx_audio_route';

const SEARCH_HISTORY_MAX = 20;
const LYRIC_CACHE_MAX = 200;

// ---------- 全局状态 ----------
const state = {
  quality: '128k',
  volume: 80,
  resume: true,
  theme: 'auto',          // light / dark / auto
  lat: null,              // 手动或定位到的纬度（自动主题用）
  lng: null,              // 经度
  enabledScriptIds: null, // null = 全部启用；否则为 Set<number>
  srcResetFromVer: null,  // v2.0.9：本次启动是否做过音源开关迁移（记录原设置版本）
  appLoadErrors: [],      // v2.0.10：宿主层（loadScript 之外）抛出的加载异常，此前只 console.error
  queue: [],              // 播放队列
  currentIndex: -1,
  lyrics: [],
  activeLyric: -1,
  playlists: {},          // { id: { name, songs: [] } }
  favorites: [],          // 收藏歌曲
  view: 'search',
  nowPlayingOpen: false,
  modalTarget: null,      // 待添加到列表的歌曲
  sourceCount: 0,
  pendingSeek: 0,         // 恢复播放时待跳转的秒数
  playMode: 'order',      // order 列表循环 / single 单曲循环 / shuffle 随机
  detailId: null,         // 当前正在查看的列表详情 id
  updateInfo: null,       // 已发现的新版本信息
};

const audio = $('#audio');

// v2.0.3：同步运行标志与「同步期间自激抑制」标志，必须早于 saveData 声明
let syncRunning = false;
let autoSyncMuted = false;

// =====================================================================
// 工具函数
// =====================================================================
function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
}

let toastTimer = null;
function toast(msg, ms) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  const text = String(msg == null ? '' : msg);
  el.textContent = text;
  // v2.0.7：播放类报错信息更长（阶段/原因/已尝试），给足阅读时间并允许折行
  const long = text.length > 34;
  if (long) el.classList.add('long'); else el.classList.remove('long');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), Number(ms) || (long ? 5200 : 2200));
}

function loadJSON(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch (e) { return fallback; }
}
function saveJSON(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; }
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/**
 * 稳定判重键：source +（songmid / id / hash / songId）。
 * 都缺失时回退内容指纹（source|name|singer|albumName），内容也拿不到才用本地 _uid。
 * 全项目唯一实现，列表判重、收藏判重、多端同步合并都复用它。
 * v2.0.4 修复：以前无 id 歌曲直接回退 _uid，而 _uid 是本地随机生成的临时标识，
 * 从云端合入时每条都会重新生成新值 —— 云端同一条无 id 记录因此被反复判定为新歌，
 * 每次同步都追加一条，收藏一路膨胀到 785 条并让 PUT /api/sync 最终超时。
 */
function songKey(song) {
  if (!song || typeof song !== 'object') return '';
  const src = song.source ? String(song.source) : 'kw';
  const cands = [song.songmid, song.id, song.hash, song.songId, song.copyrightId];
  for (let i = 0; i < cands.length; i++) {
    const v = cands[i];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s === '' || s === '0' || s === 'undefined' || s === 'null') continue;
    return src + '|' + s;
  }
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ');
  const fp = norm(song.name) + '|' + norm(song.singer) + '|' + norm(song.albumName);
  if (fp !== '||') return src + '|fp:' + fp;
  return src + '|uid:' + (song._uid || '');
}

// 去掉歌曲对象上的内部字段，传给音源脚本
function cleanSong(song) {
  const c = {};
  for (const k in song) {
    if (k.startsWith('__') || k === '_uid') continue;
    c[k] = song[k];
  }
  return c;
}

// =====================================================================
// v2.0：搜索历史（纯 localStorage，零依赖）
// =====================================================================
function getSearchHistory() {
  const v = loadJSON(LS_SEARCH_HISTORY, []);
  if (!Array.isArray(v)) return [];
  const out = [];
  v.forEach((it) => {
    if (typeof it !== 'string') return;
    const k = it.trim();
    if (k && out.indexOf(k) < 0) out.push(k);
  });
  return out.slice(0, SEARCH_HISTORY_MAX);
}
function saveSearchHistory(list) {
  saveJSON(LS_SEARCH_HISTORY, list.slice(0, SEARCH_HISTORY_MAX));
}
// 写入历史：去重 + 最新在前 + 上限 20
function addSearchHistory(kw) {
  const k = String(kw || '').trim();
  if (!k) return;
  const list = getSearchHistory().filter((x) => x !== k);
  list.unshift(k);
  saveSearchHistory(list);
  renderSearchHistory(); // 保持当前显示状态，不在搜索过程中强行弹出
}
function removeSearchHistory(kw) {
  saveSearchHistory(getSearchHistory().filter((x) => x !== kw));
  renderSearchHistory(true);
}
function clearSearchHistory() {
  saveSearchHistory([]);
  renderSearchHistory(false);
  toast('已清空搜索历史');
}
/**
 * 渲染历史芯片。show=true 时显示历史区，false 时隐藏。
 * 每个芯片触控高度 ≥60px，右侧独立小 × 删除单条（不触发搜索）。
 */
function renderSearchHistory(show) {
  const box = $('#search-history');
  const chips = $('#history-chips');
  if (!box || !chips) return;
  // 不传 show 时沿用当前可见状态
  const visible = typeof show === 'boolean' ? show : !box.classList.contains('hidden');
  const list = getSearchHistory();
  chips.innerHTML = '';
  if (list.length === 0) { box.classList.add('hidden'); return; }
  list.forEach((kw) => {
    const chip = document.createElement('div');
    chip.className = 'history-chip';
    chip.setAttribute('role', 'button');
    chip.setAttribute('tabindex', '0');
    chip.title = kw;

    const txt = document.createElement('span');
    txt.className = 'chip-text';
    txt.textContent = kw;

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'chip-del';
    del.title = '删除该条历史';
    del.setAttribute('aria-label', '删除该条历史');
    del.textContent = '×';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      removeSearchHistory(kw);
    });

    chip.appendChild(txt);
    chip.appendChild(del);
    chip.addEventListener('click', () => searchFromHistory(kw));
    chips.appendChild(chip);
  });
  box.classList.toggle('hidden', !visible);
}
function searchFromHistory(kw) {
  const input = $('#search-input');
  if (input) input.value = kw;
  doSearch();
}

// =====================================================================
// 启动：加载音源
// =====================================================================
async function boot() {
  loadSettings();
  loadData();
  injectSyncUI();
  loadSync();
  loadUpdate();

  $('#sidebar-status').textContent = '加载音源中…';
  try {
    let ok = 0;
    if (window.CAR_LX_SOURCES && Array.isArray(window.CAR_LX_SOURCES)) {
      // APK 车机环境：音源已内嵌进安装包（file:// 下无法 fetch 本地文件）
      for (const s of window.CAR_LX_SOURCES) {
        try { LX.loadScript(s.name, s.code); ok++; }
        catch (e) {
          // v2.0.10：loadScript 内部 try 之外的异常（例如 scope.name 触发 Window 访问器
          // 抛 Illegal invocation）以前只 console.error，诊断报告因此显示「加载失败 无」，
          // 把「47 个脚本、执行成功 0」的真因掩盖了。这里必须落进诊断。
          if (state.appLoadErrors.length < 8) {
            state.appLoadErrors.push(s.name + ' [' + ((e && e.name) || 'Error') + '] '
              + ((e && e.message) || String(e)));
          }
          console.error('加载音源失败', s.name, e);
        }
      }
    } else {
      // Web 环境：从服务器拉取音源清单并逐个加载
      const res = await fetch('/api/sources');
      const data = await res.json();
      const files = data.files || [];
      files.sort(); // 固定顺序，保证 scriptId 稳定
      for (const f of files) {
        try {
          const r = await fetch('sources/' + encodeURIComponent(f));
          const code = await r.text();
          LX.loadScript(f, code);
          ok++;
        } catch (e) {
          if (state.appLoadErrors.length < 8) {
            state.appLoadErrors.push(f + ' [' + ((e && e.name) || 'Error') + '] '
              + ((e && e.message) || String(e)));
          }
          console.error('加载音源失败', f, e);
        }
      }
    }
    const all = LX.getSourceList();
    state.sourceCount = all.length;
    // v2.0.2：记录真实音源加载结果。以前 loadScript 内部吞掉异常，这里 ok++ 永远等于脚本总数，
    // 界面显示「46 个音源脚本已就绪」但实际一个来源都没注册 —— 搜索必然零结果却毫无提示。
    const st = (typeof LX.getLoadStat === 'function') ? LX.getLoadStat() : null;
    state.loadStat = st;
    if (st) {
      diagLog('SRC', '音源加载：脚本 ' + st.total + ' / 执行成功 ' + st.loaded
        + ' / 注册成功 ' + st.registeredScripts + ' / 可用来源 ' + st.sources);
      if (st.failed.length) {
        diagLog('SRC', '脚本加载失败 ' + st.failed.length + ' 个：'
          + st.failed.map((f) => f.name + ' [' + f.error + '] ' + f.message).join(' | '));
      }
      if (st.empty.length) {
        diagLog('SRC', '执行成功但未注册来源 ' + st.empty.length + ' 个：' + st.empty.join(' | '));
      }
    }
    if (st && st.sources === 0) {
      $('#sidebar-status').textContent = '音源全部不可用（' + st.total + ' 个脚本加载失败）';
    } else if (st && st.failed.length) {
      $('#sidebar-status').textContent = `${st.sources} 个来源可用 · ${st.failed.length} 个脚本不兼容`;
    } else {
      $('#sidebar-status').textContent = `${ok} 个音源脚本 · ${all.length} 个来源已就绪`;
    }
    ensureNewScriptsEnabled();
    reportSourceEnableStat();
    loadSmartRank();
    renderSourceSettings();
    renderPlaylists();
    restoreQueue();
    // 音源就绪后，若开启自动同步则后台拉取/推送一次
    if (SYNC_ENABLED && syncState.auto && syncConfigured()) setTimeout(() => syncNow(false), 1500);
  } catch (e) {
    $('#sidebar-status').textContent = '音源加载失败';
    console.error(e);
  }

  initClock();
  bindEvents();
  renderCitySelect();
  renderUpdateUI();
  renderSearchHistory(true);
  updatePlayModeUI();

  // 启动后 5 秒静默检查一次更新（失败静默，不打扰）
  setTimeout(() => { checkUpdate(true); }, 5000);

  // 支持 ?theme=light/dark/auto 与 #search / #playlists / #settings 直达（便于车机快捷入口/分享链接）
  const qp = new URLSearchParams(location.search);
  const qTheme = qp.get('theme');
  if (qTheme) applyTheme(qTheme);

  // 自动主题且未定位时，尝试获取当前位置（失败则自动回退默认北京）
  if (state.theme === 'auto' && !getPosition()) {
    requestLocation((lat, lng) => {
      if (lat != null) { setPosition(lat, lng); renderCitySelect(); }
    });
  }

  const hash = (location.hash || '').replace('#', '');
  if (hash === 'settings') switchView('settings');
  else if (hash === 'playlists') { switchView('playlists'); renderPlaylists(); }
}

// =====================================================================
// 设置持久化
// =====================================================================
function loadSettings() {
  const s = loadJSON(LS_SETTINGS, {});
  if (s.quality) state.quality = s.quality;
  if (typeof s.volume === 'number') state.volume = s.volume;
  if (s.theme) state.theme = s.theme;
  if (typeof s.lat === 'number') state.lat = s.lat;
  if (typeof s.lng === 'number') state.lng = s.lng;
  if (s.playMode === 'order' || s.playMode === 'single' || s.playMode === 'shuffle') state.playMode = s.playMode;
  // v2.0.9 一次性迁移：恢复被「测速自动关源」关掉的音源。
  // 背景：v2.0.4/v2.0.5 引入音源测速，applySpeedResult() 按「最快源×2」阈值自动关闭音源，
  // 并把结果写进 localStorage；弱网或关键词无结果时会把一批本可用的源误判为失效。
  // v2.0.6 起停用了自动关源，但**从不恢复已经被关掉的源**，ensureNewScriptsEnabled()
  // 也只补「新增脚本」。于是出现「2.0.0 新装能听 → 升级后一直搜不到、播不了」：
  // 即使后来修好了运行时（lx.utils / Promise.any），大部分脚本仍停在关闭状态。
  const settingsVer = typeof s.ver === 'number' ? s.ver : 0;
  if (settingsVer < SETTINGS_VER) {
    if (Array.isArray(s.enabledScriptIds)) state.srcResetFromVer = settingsVer;
    state.enabledScriptIds = null; // 恢复为「全部启用」
  } else if (Array.isArray(s.enabledScriptIds)) {
    state.enabledScriptIds = new Set(s.enabledScriptIds);
  }
  audio.volume = state.volume / 100;
  $('#volume-slider').value = state.volume;
  setQualityUI(state.quality);
  applyTheme(state.theme);
}

// ---------- 主题：夜间 / 白天 / 自动（按当地日出日落） ----------
// v2.0.3：城市改为「省级 → 市级」二级，去掉县区；仅用于日出日落与自动主题
const CITY_GROUPS = [
  { p: '直辖市', list: [
    ['北京', 39.9042, 116.4074], ['上海', 31.2304, 121.4737], ['天津', 39.3434, 117.3616], ['重庆', 29.5630, 106.5516],
  ] },
  { p: '河北', list: [
    ['石家庄', 38.0428, 114.5149], ['唐山', 39.6304, 118.1802], ['秦皇岛', 39.9354, 119.5999], ['邯郸', 36.6256, 114.5391],
    ['保定', 38.8740, 115.4646], ['张家口', 40.7677, 114.8865], ['承德', 40.9515, 117.9634], ['沧州', 38.3037, 116.8388],
    ['廊坊', 39.5379, 116.6836], ['衡水', 37.7392, 115.6706],
  ] },
  { p: '山西', list: [
    ['太原', 37.8706, 112.5489], ['大同', 40.0903, 113.3001], ['阳泉', 37.8569, 113.5805], ['长治', 36.1954, 113.1163],
    ['晋城', 35.4976, 112.8515], ['朔州', 39.3317, 112.4328], ['晋中', 37.6870, 112.7528], ['运城', 35.0263, 111.0039],
    ['忻州', 38.4167, 112.7341], ['临汾', 36.0880, 111.5190], ['吕梁', 37.5244, 111.1345],
  ] },
  { p: '内蒙古', list: [
    ['呼和浩特', 40.8414, 111.7519], ['包头', 40.6574, 109.8404], ['乌海', 39.6538, 106.7942], ['赤峰', 42.2586, 118.8878],
    ['通辽', 43.6529, 122.2446], ['鄂尔多斯', 39.6083, 109.7813], ['呼伦贝尔', 49.2122, 119.7362],
    ['巴彦淖尔', 40.7574, 107.3877], ['乌兰察布', 40.9945, 113.1326],
  ] },
  { p: '辽宁', list: [
    ['沈阳', 41.8057, 123.4315], ['大连', 38.9140, 121.6147], ['鞍山', 41.1086, 122.9946], ['抚顺', 41.8807, 123.9572],
    ['本溪', 41.2940, 123.7663], ['丹东', 40.0008, 124.3547], ['锦州', 41.0952, 121.1270], ['营口', 40.6674, 122.2350],
    ['阜新', 42.0216, 121.6703], ['辽阳', 41.2694, 123.1731], ['盘锦', 41.1198, 122.0708], ['铁岭', 42.2906, 123.8442],
    ['朝阳', 41.5767, 120.4511], ['葫芦岛', 40.7111, 120.8367],
  ] },
  { p: '吉林', list: [
    ['长春', 43.8171, 125.3235], ['吉林', 43.8378, 126.5496], ['四平', 43.1703, 124.3504], ['辽源', 42.8879, 125.1435],
    ['通化', 41.7284, 125.9397], ['白山', 41.9408, 126.4235], ['松原', 45.1411, 124.8253], ['白城', 45.6192, 122.8389],
    ['延吉', 42.9069, 129.5089],
  ] },
  { p: '黑龙江', list: [
    ['哈尔滨', 45.8038, 126.5350], ['齐齐哈尔', 47.3543, 123.9180], ['鸡西', 45.2952, 130.9693], ['鹤岗', 47.3498, 130.2976],
    ['双鸭山', 46.6466, 131.1591], ['大庆', 46.5893, 125.1040], ['伊春', 47.7276, 128.8411], ['佳木斯', 46.7997, 130.3189],
    ['七台河', 45.7706, 131.0033], ['牡丹江', 44.5514, 129.6331], ['黑河', 50.2458, 127.5286], ['绥化', 46.6537, 126.9686],
  ] },
  { p: '江苏', list: [
    ['南京', 32.0603, 118.7969], ['无锡', 31.4900, 120.3119], ['徐州', 34.2044, 117.2858], ['常州', 31.8107, 119.9739],
    ['苏州', 31.2989, 120.5853], ['南通', 31.9802, 120.8943], ['连云港', 34.5966, 119.2216], ['淮安', 33.6103, 119.0154],
    ['盐城', 33.3477, 120.1618], ['扬州', 32.3942, 119.4125], ['镇江', 32.1878, 119.4250], ['泰州', 32.4558, 119.9229],
    ['宿迁', 33.9631, 118.2757],
  ] },
  { p: '浙江', list: [
    ['杭州', 30.2741, 120.1551], ['宁波', 29.8683, 121.5440], ['温州', 27.9938, 120.6994], ['嘉兴', 30.7522, 120.7550],
    ['湖州', 30.8926, 120.0863], ['绍兴', 30.0023, 120.5810], ['金华', 29.0784, 119.6474], ['衢州', 28.9359, 118.8747],
    ['舟山', 29.9853, 122.2072], ['台州', 28.6564, 121.4208], ['丽水', 28.4672, 119.9228],
  ] },
  { p: '安徽', list: [
    ['合肥', 31.8206, 117.2272], ['芜湖', 31.3526, 118.4331], ['蚌埠', 32.9160, 117.3891], ['淮南', 32.6255, 116.9994],
    ['马鞍山', 31.6702, 118.5062], ['淮北', 33.9558, 116.7984], ['铜陵', 30.9446, 117.8121], ['安庆', 30.5435, 117.0633],
    ['黄山', 29.7147, 118.3376], ['滁州', 32.3018, 118.3160], ['阜阳', 32.8967, 115.8142], ['宿州', 33.6469, 116.9644],
    ['六安', 31.7529, 116.5089], ['亳州', 33.8445, 115.7786], ['池州', 30.6648, 117.4916], ['宣城', 30.9408, 118.7590],
  ] },
  { p: '福建', list: [
    ['福州', 26.0745, 119.2965], ['厦门', 24.4798, 118.0894], ['莆田', 25.4310, 119.0078], ['三明', 26.2639, 117.6394],
    ['泉州', 24.8741, 118.6757], ['漳州', 24.5108, 117.6471], ['南平', 26.6418, 118.1777], ['龙岩', 25.0751, 117.0173],
    ['宁德', 26.6656, 119.5274],
  ] },
  { p: '江西', list: [
    ['南昌', 28.6820, 115.8579], ['景德镇', 29.2687, 117.1784], ['萍乡', 27.6229, 113.8542], ['九江', 29.7055, 116.0019],
    ['新余', 27.8174, 114.9173], ['鹰潭', 28.2602, 117.0692], ['赣州', 25.8309, 114.9350], ['吉安', 27.1139, 114.9925],
    ['宜春', 27.8145, 114.4162], ['抚州', 27.9490, 116.3583], ['上饶', 28.4550, 117.9430],
  ] },
  { p: '山东', list: [
    ['济南', 36.6512, 117.1201], ['青岛', 36.0671, 120.3826], ['淄博', 36.8131, 118.0548], ['枣庄', 34.8107, 117.3239],
    ['东营', 37.4341, 118.6747], ['烟台', 37.4638, 121.4479], ['潍坊', 36.7069, 119.1618], ['济宁', 35.4149, 116.5871],
    ['泰安', 36.1937, 117.0883], ['威海', 37.5128, 122.1204], ['日照', 35.4164, 119.5269], ['临沂', 35.1042, 118.3564],
    ['德州', 37.4355, 116.3576], ['聊城', 36.4567, 115.9852], ['滨州', 37.3835, 117.9705], ['菏泽', 35.2332, 115.4806],
  ] },
  { p: '河南', list: [
    ['郑州', 34.7466, 113.6254], ['开封', 34.7975, 114.3076], ['洛阳', 34.6197, 112.4540], ['平顶山', 33.7662, 113.1926],
    ['安阳', 36.0999, 114.3931], ['新乡', 35.3027, 113.9268], ['焦作', 35.2159, 113.2418], ['濮阳', 35.7615, 115.0290],
    ['许昌', 34.0357, 113.8539], ['漯河', 33.5812, 114.0166], ['三门峡', 34.7732, 111.1944], ['南阳', 32.9908, 112.5285],
    ['商丘', 34.4143, 115.6564], ['信阳', 32.1470, 114.0913], ['周口', 33.6256, 114.6499], ['驻马店', 32.9802, 114.0221],
  ] },
  { p: '湖北', list: [
    ['武汉', 30.5928, 114.3055], ['黄石', 30.1997, 115.0389], ['十堰', 32.6294, 110.7981], ['宜昌', 30.6919, 111.2865],
    ['襄阳', 32.0090, 112.1226], ['鄂州', 30.3917, 114.8949], ['荆门', 31.0354, 112.1994], ['孝感', 30.9245, 113.9169],
    ['荆州', 30.3350, 112.2411], ['黄冈', 30.4461, 114.8723], ['咸宁', 29.8416, 114.3223], ['随州', 31.6902, 113.3825],
  ] },
  { p: '湖南', list: [
    ['长沙', 28.2282, 112.9388], ['株洲', 27.8274, 113.1341], ['湘潭', 27.8297, 112.9447], ['衡阳', 26.8934, 112.5720],
    ['邵阳', 27.2389, 111.4677], ['岳阳', 29.3570, 113.1290], ['常德', 29.0316, 111.6990], ['张家界', 29.1170, 110.4792],
    ['益阳', 28.5539, 112.3552], ['郴州', 25.7706, 113.0149], ['永州', 26.4204, 111.6081], ['怀化', 27.5549, 109.9784],
    ['娄底', 27.6972, 111.9944],
  ] },
  { p: '广东', list: [
    ['广州', 23.1291, 113.2644], ['深圳', 22.5431, 114.0579], ['珠海', 22.2710, 113.5767], ['汕头', 23.3541, 116.6819],
    ['佛山', 23.0215, 113.1214], ['韶关', 24.8100, 113.5972], ['湛江', 21.2707, 110.3594], ['肇庆', 23.0469, 112.4654],
    ['江门', 22.5789, 113.0815], ['茂名', 21.6633, 110.9255], ['惠州', 23.1115, 114.4152], ['梅州', 24.2884, 116.1178],
    ['汕尾', 22.7862, 115.3750], ['河源', 23.7440, 114.7003], ['阳江', 21.8591, 111.9822], ['清远', 23.6818, 113.0561],
    ['东莞', 23.0207, 113.7518], ['中山', 22.5176, 113.3926], ['潮州', 23.6567, 116.6323], ['揭阳', 23.5497, 116.3725],
    ['云浮', 22.9151, 112.0444],
  ] },
  { p: '广西', list: [
    ['南宁', 22.8170, 108.3665], ['柳州', 24.3264, 109.4281], ['桂林', 25.2736, 110.2900], ['梧州', 23.4770, 111.2791],
    ['北海', 21.4813, 109.1201], ['防城港', 21.6867, 108.3549], ['钦州', 21.9816, 108.6542], ['贵港', 23.1115, 109.5989],
    ['玉林', 22.6540, 110.1810], ['百色', 23.9021, 106.6161], ['贺州', 24.4039, 111.5666], ['河池', 24.6929, 108.0853],
    ['来宾', 23.7521, 109.2212], ['崇左', 22.3770, 107.3645],
  ] },
  { p: '海南', list: [
    ['海口', 20.0444, 110.1999], ['三亚', 18.2528, 109.5119], ['儋州', 19.5173, 109.5808],
  ] },
  { p: '四川', list: [
    ['成都', 30.5728, 104.0668], ['自贡', 29.3392, 104.7784], ['攀枝花', 26.5823, 101.7186], ['泸州', 28.8891, 105.4433],
    ['德阳', 31.1289, 104.3979], ['绵阳', 31.4675, 104.6796], ['广元', 32.4356, 105.8437], ['遂宁', 30.5328, 105.5930],
    ['内江', 29.5801, 105.0584], ['乐山', 29.5521, 103.7660], ['南充', 30.8373, 106.1106], ['眉山', 30.0484, 103.8316],
    ['宜宾', 28.7602, 104.6308], ['广安', 30.4564, 106.6333], ['达州', 31.2093, 107.4680], ['雅安', 30.0105, 103.0425],
    ['巴中', 31.8588, 106.7537], ['资阳', 30.1289, 104.6279],
  ] },
  { p: '贵州', list: [
    ['贵阳', 26.6470, 106.6302], ['六盘水', 26.5927, 104.8307], ['遵义', 27.7257, 106.9274], ['安顺', 26.2456, 105.9322],
    ['毕节', 27.3017, 105.2850], ['铜仁', 27.7183, 109.1916],
  ] },
  { p: '云南', list: [
    ['昆明', 25.0389, 102.7183], ['曲靖', 25.4899, 103.7961], ['玉溪', 24.3505, 102.5467], ['保山', 25.1120, 99.1611],
    ['昭通', 27.3380, 103.7170], ['丽江', 26.8721, 100.2330], ['普洱', 22.7770, 100.9720], ['临沧', 23.8842, 100.0888],
    ['大理', 25.6065, 100.2676], ['景洪', 22.0017, 100.7978],
  ] },
  { p: '西藏', list: [
    ['拉萨', 29.6520, 91.1721], ['日喀则', 29.2690, 88.8800], ['昌都', 31.1406, 97.1721], ['林芝', 29.6493, 94.3624],
  ] },
  { p: '陕西', list: [
    ['西安', 34.3416, 108.9398], ['铜川', 34.8967, 108.9452], ['宝鸡', 34.3619, 107.2371], ['咸阳', 34.3299, 108.7093],
    ['渭南', 34.4994, 109.5098], ['延安', 36.5853, 109.4898], ['汉中', 33.0776, 107.0238], ['榆林', 38.2854, 109.7344],
    ['安康', 32.6849, 109.0293], ['商洛', 33.8680, 109.9404],
  ] },
  { p: '甘肃', list: [
    ['兰州', 36.0611, 103.8343], ['嘉峪关', 39.7729, 98.2891], ['金昌', 38.5142, 102.1880], ['白银', 36.5447, 104.1387],
    ['天水', 34.5809, 105.7249], ['武威', 37.9283, 102.6380], ['张掖', 38.9256, 100.4498], ['平凉', 35.5428, 106.6650],
    ['酒泉', 39.7325, 98.4941], ['庆阳', 35.7090, 107.6380], ['定西', 35.5806, 104.6262], ['陇南', 33.4007, 104.9217],
  ] },
  { p: '青海', list: [
    ['西宁', 36.6171, 101.7782], ['海东', 36.5029, 102.1043], ['格尔木', 36.4067, 94.9027],
  ] },
  { p: '宁夏', list: [
    ['银川', 38.4872, 106.2309], ['石嘴山', 39.0134, 106.3831], ['吴忠', 37.9975, 106.1988], ['固原', 36.0046, 106.2425],
    ['中卫', 37.5149, 105.1896],
  ] },
  { p: '新疆', list: [
    ['乌鲁木齐', 43.8256, 87.6168], ['克拉玛依', 45.5798, 84.8891], ['吐鲁番', 42.9513, 89.1895], ['哈密', 42.8270, 93.5150],
    ['昌吉', 44.0112, 87.3082], ['库尔勒', 41.7259, 86.1746], ['阿克苏', 41.1675, 80.2605], ['喀什', 39.4704, 75.9898],
    ['伊宁', 43.9096, 81.3244], ['石河子', 44.3059, 86.0411],
  ] },
  { p: '港澳台', list: [
    ['香港', 22.3193, 114.1694], ['澳门', 22.1987, 113.5439], ['台北', 25.0330, 121.5654], ['高雄', 22.6273, 120.3014],
    ['台中', 24.1477, 120.6736],
  ] },
];
const CITY_AUTO = '自动定位';
const CITY_CUSTOM = '自定义…';

function cityOptionValue(province, name) { return province + '|' + name; }

function findCity(value) {
  for (let i = 0; i < CITY_GROUPS.length; i++) {
    const g = CITY_GROUPS[i];
    for (let j = 0; j < g.list.length; j++) {
      if (cityOptionValue(g.p, g.list[j][0]) === value) return { province: g.p, city: g.list[j] };
    }
  }
  return null;
}

function matchCityByPosition(pos) {
  for (let i = 0; i < CITY_GROUPS.length; i++) {
    const g = CITY_GROUPS[i];
    for (let j = 0; j < g.list.length; j++) {
      if (g.list[j][1] === pos.lat && g.list[j][2] === pos.lng) return cityOptionValue(g.p, g.list[j][0]);
    }
  }
  return '';
}

// 日出/日落（当地自午夜起的分钟数），NOAA 近似算法，精度约 ±2 分钟
function calcSunTimes(date, lat, lng) {
  const rad = Math.PI / 180;
  const start = new Date(date.getFullYear(), 0, 0);
  const day = Math.floor((date - start) / 86400000); // 0-based 年内第几天
  const decl = 23.44 * rad * Math.sin((2 * Math.PI / 365) * (day - 81)); // 太阳赤纬
  const cosHA = -Math.tan(lat * rad) * Math.tan(decl);
  if (cosHA > 1) return { polar: 'night' };  // 极夜
  if (cosHA < -1) return { polar: 'day' };   // 极昼
  const HA = Math.acos(cosHA) / rad;         // 时角（度）
  const B = (2 * Math.PI / 365) * (day - 81);
  const eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B); // 均时差（分）
  const solarNoon = 720 - 4 * lng - eot;     // UTC 分钟
  const tz = -date.getTimezoneOffset();      // 本地 - UTC（分钟）
  const norm = (m) => ((Math.round(m) % 1440) + 1440) % 1440;
  return { sunrise: norm(solarNoon - 4 * HA + tz), sunset: norm(solarNoon + 4 * HA + tz) };
}

function getPosition() {
  if (typeof state.lat === 'number' && typeof state.lng === 'number') return { lat: state.lat, lng: state.lng };
  return null;
}

function resolveTheme() {
  if (state.theme === 'auto') {
    const pos = getPosition() || { lat: 39.9042, lng: 116.4074 }; // 无定位时默认北京
    const s = calcSunTimes(new Date(), pos.lat, pos.lng);
    if (s && !s.polar) {
      const now = new Date();
      const m = now.getHours() * 60 + now.getMinutes();
      return (m >= s.sunrise && m < s.sunset) ? 'light' : 'dark';
    }
    if (s && s.polar === 'day') return 'light';
    return 'dark';
  }
  return state.theme;
}

function themeIcon(t) { return t === 'light' ? '☀️' : (t === 'auto' ? '🌗' : '🌙'); }

function fmtClock(mins) {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

function applyTheme(theme, save) {
  if (theme === 'light' || theme === 'dark' || theme === 'auto') state.theme = theme;
  document.documentElement.setAttribute('data-theme', resolveTheme());
  const btn = $('#btn-theme');
  if (btn) btn.textContent = themeIcon(state.theme);
  $$('#theme-seg button').forEach((b) => b.classList.toggle('active', b.dataset.t === state.theme));
  renderSunInfo();
  scheduleThemeCheck();
  if (save) saveSettings();
}

let themeTimer = null;
function scheduleThemeCheck() {
  if (themeTimer) { clearInterval(themeTimer); themeTimer = null; }
  if (state.theme !== 'auto') return;
  themeTimer = setInterval(() => {
    const resolved = resolveTheme();
    if (document.documentElement.getAttribute('data-theme') !== resolved) {
      document.documentElement.setAttribute('data-theme', resolved);
    }
  }, 30000);
}

function renderSunInfo() {
  const el = $('#sun-info');
  if (!el) return;
  if (state.theme !== 'auto') { el.textContent = '（仅自动模式生效）'; return; }
  const pos = getPosition();
  if (!pos) { el.textContent = '未定位，暂用北京'; return; }
  const s = calcSunTimes(new Date(), pos.lat, pos.lng);
  if (!s) { el.textContent = '—'; return; }
  if (s.polar === 'night') { el.textContent = '极夜（全天夜间）'; return; }
  if (s.polar === 'day') { el.textContent = '极昼（全天白天）'; return; }
  el.textContent = '日出 ' + fmtClock(s.sunrise) + ' · 日落 ' + fmtClock(s.sunset);
}

function renderCitySelect() {
  const sel = $('#city-select');
  if (!sel) return;
  sel.innerHTML = '';
  // 「常用」组：自动定位 + 自定义
  const common = document.createElement('optgroup');
  common.label = '常用';
  [CITY_AUTO, CITY_CUSTOM].forEach((name) => {
    const o = document.createElement('option');
    o.value = name;
    o.textContent = name;
    common.appendChild(o);
  });
  sel.appendChild(common);
  // 「省级 → 市级」二级分组
  CITY_GROUPS.forEach((g) => {
    const grp = document.createElement('optgroup');
    grp.label = g.p;
    g.list.forEach((c) => {
      const o = document.createElement('option');
      o.value = cityOptionValue(g.p, c[0]);
      o.textContent = c[0];
      grp.appendChild(o);
    });
    sel.appendChild(grp);
  });
  const pos = getPosition();
  if (pos) {
    const matched = matchCityByPosition(pos);
    sel.value = matched || CITY_AUTO;
  } else {
    sel.value = CITY_AUTO;
  }
}

// v2.0.3：定位优先走原生桥（GPS + 网络 + 最后已知位置），失败再退回浏览器定位。
// 老版本只声明了权限却从未申请运行时权限，Android 6+ 上 WebView 定位必然失败。
function requestLocation(cb) {
  const bridge = window.NativeBridge;
  let done = false;
  const finish = (lat, lng, from) => {
    if (done) return;
    done = true;
    if (lat != null && lng != null) diagLog('GEO', '定位成功（' + from + '）：' + lat + ',' + lng);
    else diagLog('GEO', '定位失败（' + from + '）');
    cb(lat, lng);
  };
  if (bridge && typeof bridge.getLocation === 'function') {
    try {
      bridge.getLocation(function (json) {
        let d = null;
        try { d = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { d = null; }
        if (d && d.ok && typeof d.lat === 'number' && typeof d.lng === 'number') {
          finish(d.lat, d.lng, d.provider || '原生');
        } else {
          webGeo(finish);
        }
      });
      return;
    } catch (e) { /* 落到浏览器定位 */ }
  }
  webGeo(finish);
}

function webGeo(finish) {
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (p) => finish(p.coords.latitude, p.coords.longitude, 'WebView'),
      () => finish(null, null, 'WebView'),
      { timeout: 8000, maximumAge: 600000 }
    );
  } else {
    finish(null, null, '无定位接口');
  }
}

function setPosition(lat, lng) {
  if (typeof lat === 'number' && typeof lng === 'number') {
    state.lat = lat;
    state.lng = lng;
  }
  applyTheme(state.theme, true);
}

function saveSettings() {
  saveJSON(LS_SETTINGS, {
    ver: SETTINGS_VER,
    quality: state.quality,
    volume: state.volume,
    theme: state.theme,
    lat: state.lat,
    lng: state.lng,
    playMode: state.playMode,
    enabledScriptIds: state.enabledScriptIds ? Array.from(state.enabledScriptIds) : null,
  });
}

function loadData() {
  const d = loadJSON(LS_DATA, {});
  // v2.0：老数据归一化，避免渲染时报错
  const rawPlaylists = d && typeof d === 'object' ? d.playlists : null;
  const out = {};
  if (rawPlaylists && typeof rawPlaylists === 'object' && !Array.isArray(rawPlaylists)) {
    Object.keys(rawPlaylists).forEach((id) => {
      const pl = rawPlaylists[id];
      if (!pl || typeof pl !== 'object' || Array.isArray(pl)) return;
      let name = typeof pl.name === 'string' ? pl.name.trim() : '';
      if (!name) name = '列表 ' + (Object.keys(out).length + 1);
      out[id] = { name: name, songs: normalizeSongList(pl.songs) };
    });
  } else if (Array.isArray(rawPlaylists)) {
    // 极端脏数据（数组形态）：重置为空对象，不抛错
    console.warn('[loadData] playlists 非对象，已重置');
  }
  state.playlists = out;
  state.favorites = normalizeSongList(d && d.favorites);
}

// 歌曲数组归一化：非数组补 []，非法项过滤，补 _uid
function normalizeSongList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((s) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return;
    const hasName = typeof s.name === 'string' && s.name.trim() !== '';
    const hasId = s.id != null || s.songmid != null || s.hash != null || s.songId != null;
    if (!hasName && !hasId) return;
    if (!s._uid) s._uid = uid();
    out.push(s);
  });
  return out;
}

function saveData() {
  const ok = saveJSON(LS_DATA, { playlists: state.playlists, favorites: state.favorites });
  if (!ok) {
    // 写入失败必须让用户知道（以前静默吞掉，导致“加歌成功但重开就没了”）
    toast('保存失败：本地存储空间不足');
  }
  if (!autoSyncMuted) scheduleAutoSync();
  return ok;
}

function isScriptEnabled(scriptId) {
  if (state.enabledScriptIds) return state.enabledScriptIds.has(scriptId);
  // v3.0.0（恢复 KNOWN_BAD_SOURCES）：未显式配置时，取链接口已失效的源默认关闭
  try {
    const sc = LX.getScripts().find((x) => x.id === scriptId);
    if (sc) {
      const bare = String(sc.name || '').replace(/\.js$/i, '').trim();
      if (KNOWN_BAD_SOURCES.indexOf(bare) >= 0) return false;
    }
  } catch (e) { /* 忽略：查询失败按默认启用 */ }
  return true;
}

// v2.0.6：新版本随包新增的音源脚本默认启用。
// 老逻辑下只要用户保存过一次开关（enabledScriptIds 非 null），
// 之后新增的 scriptId 就不在集合里 —— 新内置音源会被默认关闭，
// 表现为「更新后还是搜不到歌」。这里在加载完成后把缺失的 id 补进去。
function ensureNewScriptsEnabled() {
  if (!state.enabledScriptIds) return; // null = 全部启用，无需处理
  let added = 0;
  LX.getScripts().forEach((sc) => {
    if (!state.enabledScriptIds.has(sc.id)) { state.enabledScriptIds.add(sc.id); added++; }
  });
  if (added > 0) { saveSettings(); diagLog('SRC', '已默认启用新增音源脚本 ' + added + ' 个'); }
}

// v2.0.9：把「启用状态」纳入诊断 —— 加载成功 ≠ 被启用。
// 之前诊断只看注册来源数（187/233 之类），完全看不出大部分脚本其实被关掉了，
// 这也是「诊断显示一切正常、实际搜不到歌」的盲区。
function reportSourceEnableStat() {
  try {
    const scripts = LX.getScripts();
    const allSources = LX.getSourceList();
    const enabledScripts = scripts.filter((sc) => isScriptEnabled(sc.id)).length;
    const enabledSources = allSources.filter((s) => isScriptEnabled(s.scriptId)).length;
    const stat = {
      scripts: scripts.length, enabledScripts,
      sources: allSources.length, enabledSources,
      resetFromVer: state.srcResetFromVer,
    };
    state.enableStat = stat;
    diagLog('SRC', '启用状态 ' + enabledScripts + '/' + scripts.length + ' 个脚本 · '
      + enabledSources + '/' + allSources.length + ' 个来源'
      + (state.srcResetFromVer !== null && state.srcResetFromVer !== undefined
        ? '（设置版本 ' + state.srcResetFromVer + ' 升级，已恢复为全部启用）' : ''));
    return stat;
  } catch (e) {
    return null;
  }
}

// =====================================================================
// 音源（source）相关
// =====================================================================
function enabledSources() {
  return LX.getSourceList().filter((s) => isScriptEnabled(s.scriptId));
}

function searchActionOf(src) {
  if (src.actions.includes('search')) return 'search';
  if (src.actions.includes('musicSearch')) return 'musicSearch';
  return null;
}

// =====================================================================
// 播放地址解析（v2.0.7 重构：分阶段、可兜底、可解释）
// ---------------------------------------------------------------------
// v2.0.6 及以前：一次 LX.invokeRequest 拿直链，失败就 toast「无法播放：xxx」。
// 实际故障点至少有 5 个不同层面，混在一句报错里根本没法排查：
//   ① 音源脚本没加载/被关掉（根本没注册处理器）
//   ② 音源搜索能返回，但 musicUrl 动作接口失效（第三方接口 404/521/域名 NXDOMAIN）
//   ③ 音源返回了地址，但地址不是 http(s)（脚本内部异常）
//   ④ 地址是好的，但车机连不上 CDN 域名（DNS / TLS / 运营商拦截）← 最常见且最隐蔽
//   ⑤ 音频流取到了，但格式/编码不被 Chrome74 解码器支持
// 现在统一走「候选地址列表」：直链 ↔ 自有域名反代互相兜底，逐条真实试播（等
// loadedmetadata 而不是只看 audio.play() 有没有抛错），把每次尝试的结论都记进诊断日志。
// =====================================================================

// 自有域名的音频反代地址（服务端替车机去 CDN 取流，支持 Range/拖动）
const LX_AUDIO = CARLX_API + '/api/lx/audio';

function songPlatformOf(song) {
  const meta = (song && song.meta) || {};
  const p = String(meta.platform || (song && song.platform) || '').toLowerCase();
  if (p === 'netease' || p === 'neteasecloud' || p === 'wy') return 'netease';
  if (p === 'kuwo' || p === 'kw') return 'kuwo';
  return p || 'kuwo';
}

function songIdOf(song) {
  const meta = (song && song.meta) || {};
  const cands = [meta.songId, meta.id, meta.songmid, meta.copyrightId,
    song && song.songmid, song && song.id, song && song.songId];
  for (let i = 0; i < cands.length; i++) {
    const v = cands[i];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (!s || s === '0' || s === 'undefined' || s === 'null') continue;
    return s;
  }
  return '';
}

// v2.0.7：反代地址带上歌名与歌手。酷我官方直链已降级，服务端要靠「歌名+歌手」
// 把它映射到网易云同一首再取流；不带这两个参数就只能返回「无可用音源」。
function proxyAudioUrl(id, platform, song) {
  let u = LX_AUDIO + '?id=' + encodeURIComponent(id) + '&platform=' + encodeURIComponent(platform || 'kuwo');
  const name = (song && song.name) || '';
  const singer = (song && song.singer) || (song && song.artist) || '';
  if (name) u += '&name=' + encodeURIComponent(name);
  if (singer) u += '&singer=' + encodeURIComponent(singer);
  return u;
}

// 音频路由偏好：auto（自建源走反代、其他源走直链）/ direct / proxy
function audioRouteMode() {
  const v = loadJSON(LS_AUDIO_ROUTE, 'auto');
  return (v === 'direct' || v === 'proxy') ? v : 'auto';
}

function playErrorText(stage, detail) {
  return '【' + stage + '】' + (detail || '');
}

// 取链阶段：把各种失败翻译成人能看懂的一句话
// v3.0.0（恢复 2.0.x 的 tryResolveMusicUrl）：单源取链带「音质自动降级」——
// 选定音质取不到就依次退到 320k → 128k，只要拿到 http(s) 地址即可播。
async function fetchDirectUrl(song, src) {
  const t0 = Date.now();
  const order = [];
  if (state.quality) order.push(state.quality);
  ['320k', '128k'].forEach((q) => { if (order.indexOf(q) < 0) order.push(q); });
  let lastErr = null;
  for (let qi = 0; qi < order.length; qi++) {
    const q = order[qi];
    let url;
    try {
      url = await LX.invokeRequest(src.scriptId, src.platform, 'musicUrl', {
        musicInfo: cleanSong(song),
        type: q,
      });
    } catch (e) {
      const msg = (e && e.message) || String(e);
      const ms = Date.now() - t0;
      if (/未注册|no handler|handler/i.test(msg)) {
        throw { stage: '音源无取链能力', detail: (src.name || '音源') + ' 未注册 musicUrl（脚本可能加载失败）' };
      }
      lastErr = /超时|timeout/i.test(msg)
        ? { stage: '取链超时', detail: (src.name || '音源') + ' ' + Math.round(ms / 1000) + 's 未响应' }
        : { stage: '取链报错', detail: (src.name || '音源') + '：' + msg };
      continue; // 换下一档音质再试
    }
    if (url && typeof url === 'string' && /^https?:/i.test(url)) {
      if (q !== state.quality) toast('「' + state.quality + '」音质不可用，已自动降级为 ' + q + ' 播放');
      return {
        // http → https 升级：https 页面下避免混合内容拦截（老车机常见播放失败原因）
        url: url.replace(/^http:\/\//i, 'https://'),
        ms: Date.now() - t0,
        label: '直链·' + (src.name || '音源') + (q !== state.quality ? '·' + q : ''),
      };
    }
    lastErr = { stage: '链接无效', detail: (src.name || '音源') + ' 返回的不是 http(s) 地址（' + String(url).slice(0, 40) + '）' };
  }
  throw lastErr || { stage: '取链失败', detail: (src.name || '音源') + ' 未返回可用地址' };
}

/**
 * 生成候选播放地址列表（按优先级）。
 * 自建源：反代优先（车机连 CDN 的概率性故障直接被绕过），直链兜底。
 * 其他源：直链优先（快），反代兜底（只要能拿到酷我/网易 id 就能救回来）。
 */
async function buildPlayCandidates(song) {
  const src = LX.findSource(song.__sourceKey);
  const platform = songPlatformOf(song);
  const id = songIdOf(song);
  const self = isSelfSource(src);
  const mode = audioRouteMode();
  const cands = [];
  const notes = [];   // 取链过程中的失败说明，最终拼进报错

  // 反代候选（需要 id）
  const proxyCand = (id && (platform === 'kuwo' || platform === 'netease'))
    ? { url: proxyAudioUrl(id, platform, song), label: '反代·' + platform + '#' + id, kind: 'proxy' }
    : null;

  const directAllowed = mode !== 'proxy';
  const proxyAllowed = mode !== 'direct';


  // 只有用户显式选择「反代」时才把反代排最前；auto 一律直链优先（直链首字节 0.1s 级，
  // 反代要走树莓派中转，秒级且受上行带宽限制）。车机连不上 CDN 时直链几秒内报
  // MEDIA_ERR_NETWORK，再自动换反代即可，不必让所有歌曲都先走慢的那条路。
  if (mode === 'proxy' && proxyCand && proxyAllowed) cands.push(proxyCand);

  if (directAllowed) {
    if (src && src.actions.indexOf('musicUrl') >= 0) {
      try {
        const r = await fetchDirectUrl(song, src);
        // 自建源返回的直链本身就是 CDN 地址，与反代同源，去重
        if (!(proxyCand && r.url === proxyCand.url)) cands.push({ url: r.url, label: r.label, kind: 'direct' });
      } catch (e) {
        notes.push(playErrorText(e.stage || '取链失败', e.detail || ''));
      }
    } else if (!src) {
      notes.push(playErrorText('音源未启用', '找不到来源 ' + (song.__sourceKey || '?') + '，可能在设置里被关闭了'));
    } else {
      notes.push(playErrorText('音源无取链能力', (src.name || '音源') + ' 没有 musicUrl 动作'));
    }
  }

  // 反代兜底（非自建源，或自建源在 proxy 模式下）
  if (proxyCand && proxyAllowed && cands.every((c) => c.kind !== 'proxy')) cands.push(proxyCand);

  // v3.0.0（恢复 2.0.x 的跨源回退）：本源既取不到直链、又没有反代可用时，
  // 自动去其他音源搜同一首歌再取链——公益接口经常整源失效，单靠本源必然点播失败。
  if (cands.length === 0) {
    const fb = await crossSourceResolve(song);
    if (fb && fb.candidate) {
      cands.push(fb.candidate);
      notes.push(playErrorText('已跨源回退', '本源失败，改用「' + (fb.song && fb.song.__sourceName || '其他音源') + '」'));
    }
  }

  return { cands: cands, notes: notes, platform: platform, id: id, self: self, src: src, mode: mode };
}

// v3.0.0（恢复 2.0.x）：跨源回退——换其他音源搜同一首歌，再按音质阶梯取链
async function crossSourceResolve(song) {
  const name = (song && song.name) || '';
  if (!name) return null;
  const singer = String((song.singer || song.artist || '')).split('/')[0].trim();
  const kw = (name + ' ' + singer).trim();
  const pool = smartPool().filter((s) => s.key !== song.__sourceKey);
  if (!pool.length) return null;
  // 优先用测速最快、且不是自建源的源（自建源已经先试过了）
  const ranked = pool.slice().sort((a, b) => {
    const ma = (smartRank.stats[a.key] && smartRank.stats[a.key].ms) || 9e9;
    const mb = (smartRank.stats[b.key] && smartRank.stats[b.key].ms) || 9e9;
    return ma - mb;
  });
  for (const s of ranked.slice(0, 6)) {
    try {
      const raw = await Promise.race([
        LX.invokeRequest(s.scriptId, s.platform, searchActionOf(s), {
          keyword: kw, text: kw, key: kw, search: kw, page: 1, limit: 5, type: 'music',
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('超时')), 8000)),
      ]);
      const list = normalizeSearchList(raw);
      if (!list || !list.length) continue;
      const item = list.find((x) => (x.name || '').indexOf(name) >= 0
        && (singer ? (x.singer || '').indexOf(singer) >= 0 : true)) || list[0];
      const probe = Object.assign({}, item, {
        __sourceKey: s.key, __scriptId: s.scriptId, __sourceName: s.name,
      });
      const r = await fetchDirectUrl(probe, s);
      if (r && r.url) {
        diagLog('PLAY', '跨源回退成功：' + s.name + ' → ' + (item.name || name));
        return { candidate: { url: r.url, label: '跨源·' + (s.name || '音源'), kind: 'cross' }, song: probe };
      }
    } catch (e) { /* 换下一个音源 */ }
  }
  return null;
}

// 真实试播：等 loadedmetadata 才算成功，error 事件按 MEDIA_ERR_* 细分
function mediaErrorInfo(audioEl, url) {
  const err = audioEl && audioEl.error;
  const code = err ? err.code : 0;
  const host = (function () {
    const m = /^https?:\/\/([^\/?#]+)/i.exec(String(url || ''));
    return m ? m[1] : '';
  })();
  const suffix = host ? '（' + host + '）' : '';
  if (code === 1) return { stage: '音频加载被中断', detail: '加载过程中被中止' + suffix };
  if (code === 2) return { stage: '音频网络错误', detail: '连不上音频服务器' + suffix + '，多为车机 DNS/证书/运营商拦截' };
  if (code === 3) return { stage: '音频解码失败', detail: '音频数据无法解码' + suffix + '，可能返回了错误页而非音频' };
  if (code === 4) return { stage: '音频源不可用', detail: '无法加载该地址' + suffix + '（404/跨域/证书/格式不支持）' };
  return { stage: '音频加载失败', detail: '未知原因' + suffix };
}

function loadAudioUrl(url, timeoutMs) {
  const to = timeoutMs || 15000;
  return new Promise((resolve, reject) => {
    let done = false;
    const t0 = Date.now();
    const cleanup = () => {
      audio.removeEventListener('loadedmetadata', onMeta);
      audio.removeEventListener('error', onErr);
      clearTimeout(timer);
    };
    const onMeta = () => {
      if (done) return;
      done = true; cleanup();
      resolve({ ms: Date.now() - t0, duration: isFinite(audio.duration) ? audio.duration : 0 });
    };
    const onErr = () => {
      if (done) return;
      done = true; cleanup();
      reject(mediaErrorInfo(audio, url));
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true; cleanup();
      reject({ stage: '音频加载超时', detail: Math.round(to / 1000) + 's 内没有开始播放' });
    }, to);
    audio.addEventListener('loadedmetadata', onMeta);
    audio.addEventListener('error', onErr);
    try {
      audio.src = url;
      audio.load();
    } catch (e) {
      done = true; cleanup();
      reject({ stage: '音频地址被拒绝', detail: (e && e.message) || String(e) });
      return;
    }
    // play() 被自动播放策略拦截不算播放失败，metadata 到齐即视为可用
    try { const p = audio.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  });
}

async function resolveUrl(song) {
  const plan = await buildPlayCandidates(song);
  if (!plan.cands.length) {
    const reason = plan.notes.length ? plan.notes.join('；') : '没有可用播放地址';
    throw new Error(playErrorText('无可用播放地址', reason));
  }
  return plan.cands[0].url;
}

async function loadArt(song) {
  const meta = song.meta || {};
  const pic = meta.picture || meta.pic || meta.cover || meta.img || song.pic || song.cover || song.image;
  if (pic && /^https?:/i.test(pic)) { setArt(pic); return; }
  const src = LX.findSource(song.__sourceKey);
  if (src && src.actions.includes('pic')) {
    try {
      const url = await LX.invokeRequest(src.scriptId, src.platform, 'pic', { musicInfo: cleanSong(song) });
      if (url && /^https?:/i.test(url)) setArt(url);
    } catch (e) { /* 忽略 */ }
  }
}

function setArt(url) {
  const small = $('#np-img');
  const big = $('#np-art-big');
  const bg = $('#np-bg-img');
  if (small) small.src = url;
  if (big) big.src = url;
  // v2.0：唱片背后同封面模糊放大背景，随歌曲切换更新
  if (bg) {
    if (bg.tagName === 'IMG') bg.src = url;
    else bg.style.backgroundImage = 'url("' + String(url).replace(/"/g, '%22') + '")';
  }
}
function clearArt() {
  const small = $('#np-img');
  const big = $('#np-art-big');
  const bg = $('#np-bg-img');
  if (small) small.removeAttribute('src');
  if (big) big.removeAttribute('src');
  if (bg) { if (bg.tagName === 'IMG') bg.removeAttribute('src'); else bg.style.backgroundImage = 'none'; }
}

// =====================================================================
// 搜索
// =====================================================================
// v2.0.6：搜索改为「先到先显示」。
// 车机实测：全部启用时并发上百个音源，旧逻辑必须等最慢的那个超时（最长 25s）才渲染，
// 即使首选音源 0.5s 就返回了 25 首，用户界面也一直停在「正在搜索…」。
// 现在：任意音源返回即增量渲染；自建源（ChrisHub）优先起跑；单源 12s 截断；
//       并发限制 16，避免老内核与原生桥一次性被上百个请求压死。
const SEARCH_SRC_TIMEOUT = 12000;   // 单个音源搜索超时
const SEARCH_TOTAL_TIMEOUT = 25000; // 整体兜底超时
const SEARCH_POOL = 16;             // 并发音源数
let searchSeq = 0;                  // 搜索序号：新搜索发起后丢弃旧结果

// =====================================================================
// v3.0.0 智能音源优选（恢复自 2.0.x 丢失的 smartRank）
// 后台测速排序 → 搜索「先快后全」：第一波只打最快的 N 个源，
// 第一波无结果再自动扩展其余全部音源，全程静默无需人工操作。
// =====================================================================
const LS_SRC_RANK = 'car_lx_src_rank';
const SMART_TOP_N = 3;
const smartRank = { ts: 0, stats: {}, active: [] };

function loadSmartRank() {
  const s = loadJSON(LS_SRC_RANK, {});
  if (s && typeof s.ts === 'number') {
    smartRank.ts = s.ts;
    smartRank.stats = s.stats || {};
    smartRank.active = Array.isArray(s.active) ? s.active : [];
  }
}
function saveSmartRank() {
  saveJSON(LS_SRC_RANK, { ts: smartRank.ts, stats: smartRank.stats, active: smartRank.active });
}
function smartPool() { return enabledSources().filter((s) => searchActionOf(s)); }

// 第一波音源：自建源 + 测速最快的前 N 个（尚无测速数据时=全部，与旧行为一致）
function smartActiveSources() {
  const pool = smartPool();
  const self = pool.filter(isSelfSource);
  if (!smartRank.active.length) return pool.slice();
  const act = pool.filter((s) => smartRank.active.indexOf(s.key) >= 0);
  const merged = self.concat(act.filter((s) => !isSelfSource(s)));
  return merged.length ? merged : pool.slice();
}

// 第二波音源：第一波无结果时再拉起的其余源
function smartRestSources() {
  if (!smartRank.active.length) return [];
  const active = smartActiveSources();
  return smartPool().filter((s) => active.indexOf(s) < 0);
}

// 由测速结果（testSourceSpeed 的 items，按 scriptId 索引）更新优选榜
function smartRankApplySpeed(items) {
  try {
    if (!items) return;
    const pool = smartPool();
    if (!pool.length) return;
    const stats = Object.assign({}, smartRank.stats);
    const ranked = [];
    pool.forEach((s) => {
      const it = items[String(s.scriptId)];
      if (it && it.ok) {
        stats[s.key] = { ms: it.ms, count: 1, failed: false };
        ranked.push(s);
      } else if (stats[s.key] && !(it && it.ok)) {
        stats[s.key] = { ms: 9e9, count: 0, failed: true };
      }
    });
    ranked.sort((a, b) => stats[a.key].ms - stats[b.key].ms);
    if (!ranked.length) return;
    smartRank.ts = Date.now();
    smartRank.stats = stats;
    smartRank.active = ranked.slice(0, SMART_TOP_N).map((s) => s.key);
    saveSmartRank();
    diagLog('SRC', '智能排序已更新：优选 ' + smartRank.active.length + ' 个最快源（最快 '
      + stats[ranked[0].key].ms + 'ms）');
  } catch (e) { /* 排序失败不影响搜索 */ }
}

// 自建源判定：走自有后端（carlx.chrishub.top/api/lx），只要有它就能搜到歌
function isSelfSource(src) {
  return /chrishub|自建源/i.test(String((src && src.scriptName) || '') + '|' + String((src && src.name) || ''));
}

async function doSearch() {
  const kw = $('#search-input').value.trim();
  if (!kw) { toast('请输入关键词'); return; }

  const container = $('#search-results');
  $('#search-hint').style.display = 'none';
  renderSearchHistory(false); // 搜索中先收起历史区
  addSearchHistory(kw);       // v2.0：有效关键词写入历史（含从历史点进来）
  container.innerHTML = '<div class="loading">正在搜索…</div>';

  const srcs = enabledSources().filter((s) => searchActionOf(s));
  if (srcs.length === 0) {
    container.innerHTML = '<div class="loading">没有启用支持搜索的音源，请到「设置」开启</div>';
    return;
  }

  const token = ++searchSeq;
  const errors = [];
  const collected = [];
  const seen = new Set();
  let rendered = 0;
  let lastRenderAt = 0;
  let closed = false;

  // 增量渲染（节流 800ms：既让首个音源的结果尽快出现，又避免频繁重绘把列表滚动位置打乱）
  function paint(force) {
    if (closed && !force) return;
    if (!collected.length) return;
    const now = Date.now();
    if (!force && now - lastRenderAt < 800) return;
    lastRenderAt = now;
    renderRows(container, collected);
    rendered++;
  }

  async function runOne(s) {
    if (closed || token !== searchSeq) return;
    try {
      const raw = await Promise.race([
        LX.invokeRequest(s.scriptId, s.platform, searchActionOf(s), {
          keyword: kw, text: kw, key: kw, search: kw, page: 1, limit: 25, type: 'music',
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('单源超时(' + (SEARCH_SRC_TIMEOUT / 1000) + 's)')), SEARCH_SRC_TIMEOUT)),
      ]);
      if (closed || token !== searchSeq) return;
      const items = normalizeSearchList(raw);
      let added = 0;
      items.forEach((item) => {
        const k = (item.name || '') + '|' + (item.singer || '');
        if (seen.has(k)) return;
        seen.add(k);
        collected.push(Object.assign({}, item, {
          _uid: uid(),
          __sourceKey: s.key,
          __scriptId: s.scriptId,
          __sourceName: s.name,
        }));
        added++;
      });
      if (added > 0) {
        diagLog('SRC', '搜索命中：' + s.name + ' +' + added);
        paint(false);
      }
    } catch (e) {
      const m = e && e.message ? e.message : (typeof e === 'string' ? e : '');
      if (m && errors.length < 5) errors.push(m);
    }
  }

  // 工作池：最多 SEARCH_POOL 个音源同时在跑，跑完这一批即返回
  async function runWave(list) {
    let cursor = 0;
    const workers = [];
    const workerCount = Math.min(SEARCH_POOL, list.length);
    for (let i = 0; i < workerCount; i++) {
      workers.push((async () => {
        while (!closed && token === searchSeq) {
          const idx = cursor++;
          if (idx >= list.length) return;
          await runOne(list[idx]);
        }
      })());
    }
    await Promise.all(workers);
  }

  let timedOut = false;
  const deadline = Date.now() + SEARCH_TOTAL_TIMEOUT;
  const withDeadline = (p) => Promise.race([
    p,
    new Promise((resolve) => {
      setTimeout(() => { timedOut = true; resolve(); }, Math.max(1000, deadline - Date.now()));
    }),
  ]);

  // v3.0.0 两波搜索（恢复智能排序）：
  // 第一波 = 自建源 + 测速最快的前 N 个；有结果即止，避免一上来并发打几十个源。
  // 第二波 = 第一波 0 结果时，自动扩展其余全部音源。
  const wave1 = smartActiveSources();
  const wave2 = smartRestSources();
  await withDeadline(runWave(wave1));
  if (collected.length === 0 && wave2.length > 0 && token === searchSeq && !timedOut) {
    diagLog('SRC', '第一波（' + wave1.length + ' 个优选源）0 结果，自动扩展第二波 ' + wave2.length + ' 个源');
    container.innerHTML = '<div class="loading">优选音源无结果，正在扩展搜索全部音源…</div>';
    await withDeadline(runWave(wave2));
  }
  const stale = token !== searchSeq; // 期间用户已发起新搜索，本次结果作废
  closed = true;
  if (stale) return;

  if (collected.length === 0) {
    const hint = errors.slice(0, 2).join('；');
    container.innerHTML = '<div class="loading">'
      + (timedOut ? '搜索超时（' + (SEARCH_TOTAL_TIMEOUT / 1000) + 's 内音源无响应）' : '未找到相关歌曲')
      + (hint ? '（' + escapeHtml(hint) + '）' : '')
      + '。若一直失败，请到「设置 → 网络自检」检查联网或代理</div>';
    renderSearchHistory(true); // 无结果时展示历史，方便换个词再搜
    return;
  }

  // 全部结束后按累计结果做一次完整渲染（保证去重后的顺序稳定）
  const finalList = collected;
  renderRows(container, finalList);
  diagLog('SRC', '搜索完成：' + kw + ' 共 ' + finalList.length + ' 条，刷新 ' + rendered + ' 次'
    + (timedOut ? '（整体超时，未等全部音源）' : ''));
}

// 归一化各音源不同的搜索结果结构：数组 / {list:[]} / {data:[]} 等
function normalizeSearchList(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    for (const key of ['list', 'data', 'result', 'songs', 'items']) {
      if (Array.isArray(raw[key])) return raw[key];
    }
    if (raw.data && typeof raw.data === 'object') {
      for (const key of ['list', 'songs', 'items', 'data']) {
        if (Array.isArray(raw.data[key])) return raw.data[key];
      }
    }
  }
  return [];
}

function songRow(song) {
  const div = document.createElement('div');
  div.className = 'row';
  div.dataset.uid = song._uid;

  const meta = song.meta || {};
  const pic = meta.picture || meta.pic || song.pic || song.cover || '';

  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  if (pic) { const img = document.createElement('img'); img.src = pic; img.alt = ''; thumb.appendChild(img); }
  else thumb.textContent = '🎵';

  const info = document.createElement('div');
  info.className = 'row-info';
  const title = document.createElement('div');
  title.className = 'row-title';
  title.textContent = song.name || '未知歌曲';
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  sub.textContent = (song.singer || '未知歌手') + (song.albumName ? ' · ' + song.albumName : '');
  info.appendChild(title);
  info.appendChild(sub);

  const metaDiv = document.createElement('div');
  metaDiv.className = 'row-meta';
  metaDiv.textContent = song.interval || song.__sourceName || '';

  const actions = document.createElement('div');
  actions.className = 'row-actions';
  const playBtn = document.createElement('button');
  playBtn.textContent = '▶';
  playBtn.title = '播放';
  playBtn.addEventListener('click', () => playSong(song));
  const addBtn = document.createElement('button');
  addBtn.textContent = '＋';
  addBtn.title = '加入列表';
  addBtn.setAttribute('aria-label', '加入列表');
  addBtn.addEventListener('click', () => openAddToModal(song));
  actions.appendChild(playBtn);
  actions.appendChild(addBtn);

  div.appendChild(thumb);
  div.appendChild(info);
  div.appendChild(metaDiv);
  div.appendChild(actions);
  return div;
}

function renderRows(container, songs) {
  container.innerHTML = '';
  songs.forEach((s) => container.appendChild(songRow(s)));
  markPlayingRow();
}

function markPlayingRow() {
  $$('.row').forEach((el) => el.classList.remove('playing'));
  const cur = state.queue[state.currentIndex];
  if (cur) {
    const el = document.querySelector('.row[data-uid="' + cur._uid + '"]');
    if (el) el.classList.add('playing');
  }
}

// =====================================================================
// 播放
// =====================================================================
function playSong(song) {
  state.queue = [song];
  state.currentIndex = 0;
  markPlayingRow();
  loadAndPlay(song);
  persistQueue();
}

function playQueue(songs, startIndex) {
  state.queue = songs.slice();
  state.currentIndex = startIndex;
  const song = state.queue[startIndex];
  if (!song) return;
  loadAndPlay(song);
  persistQueue();
}

async function loadAndPlay(song) {
  updateNowBar(song);
  markPlayingRow();
  playTrace = { song: song, at: Date.now(), attempts: [], ok: false };
  let plan = null;
  try {
    plan = await buildPlayCandidates(song);
  } catch (e) {
    toast(playErrorText('取链异常', (e && e.message) || String(e)), 6000);
    $('#btn-play').textContent = '▶';
    loadArt(song);
    loadLyric(song);
    return;
  }

  const tried = plan.notes.slice();   // 取链阶段的失败说明
  for (let i = 0; i < plan.cands.length; i++) {
    const c = plan.cands[i];
    try {
      const r = await loadAudioUrl(c.url, 10000);
      // 成功：记录并收尾
      playTrace.ok = true;
      playTrace.url = c.url;
      playTrace.route = c.kind;
      playTrace.attempts.push({ label: c.label, ok: true, ms: r.ms });
      diagLog('PLAY', '播放成功【' + c.label + '】' + (r.ms) + 'ms'
        + (r.duration ? ' 时长' + Math.round(r.duration) + 's' : ''));
      state.pendingSeek = 0;
      audio.currentTime = 0;
      try { await audio.play(); } catch (pe) { $('#btn-play').textContent = '▶'; }
      loadArt(song);
      loadLyric(song);
      return;
    } catch (e) {
      const stage = (e && e.stage) || '音频加载失败';
      const detail = (e && e.detail) || (e && e.message) || String(e);
      tried.push(playErrorText(stage, detail));
      playTrace.attempts.push({ label: c.label, ok: false, stage: stage, detail: detail });
      diagLog('PLAY', '播放失败【' + c.label + '】' + stage + '：' + detail);
      // 音频网络/源不可用 → 自动切到另一种路由再试一次（反代 ↔ 直链）
      try { audio.pause(); } catch (e2) {}
      try { audio.removeAttribute('src'); audio.load(); } catch (e3) {}
    }
  }

  // v3.0.0（恢复 2.0.x 的跨源回退）：候选全部失败 → 换其他音源搜同一首歌再取链试播一次
  if (!plan.cands.some((c) => c.kind === 'cross')) {
    try {
      const fb = await crossSourceResolve(song);
      if (fb && fb.candidate) {
        try {
          const r = await loadAudioUrl(fb.candidate.url, 10000);
          playTrace.ok = true;
          playTrace.url = fb.candidate.url;
          playTrace.route = 'cross';
          playTrace.attempts.push({ label: fb.candidate.label, ok: true, ms: r.ms });
          diagLog('PLAY', '跨源回退播放成功【' + fb.candidate.label + '】' + r.ms + 'ms');
          toast('原音源失败，已自动切换「' + ((fb.song && fb.song.__sourceName) || '其他音源') + '」播放');
          state.pendingSeek = 0;
          audio.currentTime = 0;
          try { await audio.play(); } catch (pe) { $('#btn-play').textContent = '▶'; }
          loadArt(song);
          loadLyric(song);
          return;
        } catch (e2) {
          tried.push(playErrorText('跨源回退', ((e2 && e2.stage) || '失败') + ' ' + ((e2 && e2.detail) || '')));
          diagLog('PLAY', '跨源回退试播失败：' + ((e2 && e2.detail) || ''));
        }
      }
    } catch (e) { /* 忽略 */ }
  }

  // 全部候选失败：给出分阶段结论 + 已尝试清单 + 可操作建议
  $('#btn-play').textContent = '▶';
  const first = tried[0] || '';
  const head = tried.length > 1 ? '全部播放途径失败' : '播放失败';
  let advice = '';
  if (/音频网络错误|音频源不可用|音频加载超时/.test(tried.join('|'))) {
    advice = '；建议在设置里把「音频路由」切到反代';
  } else if (/取链/.test(tried.join('|'))) {
    advice = '；该音源取链接口已失效，换一首或换音源';
  }
  const msg = head + '：' + (first || '未知原因')
    + (tried.length > 1 ? '｜另一路也失败：' + tried[1] : '') + advice;
  toast(msg, 8000);
  diagLog('PLAY', '播放彻底失败 ' + msg);
  loadArt(song);
  loadLyric(song);
}

// 最近一次播放尝试的完整轨迹（诊断报告直接引用，排查不用再靠猜）
let playTrace = null;

function updateNowBar(song) {
  $('#np-title').textContent = song.name || '未知歌曲';
  $('#np-artist').textContent = song.singer || '';
  $('#np-big-title').textContent = song.name || '未知歌曲';
  $('#np-big-artist').textContent = song.singer || '';
  $('#np-dur').textContent = song.interval || '--:--';
  // v2.0 全屏播放页：时间与进度重置、收藏态同步
  const durBig = $('#np-dur-big');
  if (durBig) durBig.textContent = song.interval || '--:--';
  const curBig = $('#np-cur-big');
  if (curBig) curBig.textContent = '00:00';
  setBigProgress(0);
  updateFavUI(song);
  clearArt();
}

function nextSong(step) {
  if (state.queue.length === 0) return;
  let i = state.currentIndex + step;
  if (i < 0) i = 0;
  if (i >= state.queue.length) i = state.queue.length - 1;
  state.currentIndex = i;
  loadAndPlay(state.queue[i]);
  persistQueue();
}

function onAudioEnded() {
  if (state.queue.length === 0) return;
  // 单曲循环
  if (state.playMode === 'single') {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }
  // 随机播放：随机换一首（队列只有一首时等同重播）
  if (state.playMode === 'shuffle' && state.queue.length > 1) {
    let i = state.currentIndex;
    while (i === state.currentIndex) i = Math.floor(Math.random() * state.queue.length);
    state.currentIndex = i;
    loadAndPlay(state.queue[i]);
    persistQueue();
    return;
  }
  // 列表循环
  if (state.currentIndex < state.queue.length - 1) {
    nextSong(1);
  } else if (state.queue.length > 1) {
    state.currentIndex = 0;
    loadAndPlay(state.queue[0]);
    persistQueue();
  } else {
    $('#btn-play').textContent = '▶';
    $('#npb-play').textContent = '▶';
  }
}

function setPlayingUI(playing) {
  $('#btn-play').textContent = playing ? '⏸' : '▶';
  $('#npb-play').textContent = playing ? '⏸' : '▶';
  // 唱片旋转：播放时匀速旋转，暂停时停住并保留当前角度（CSS animation-play-state）
  const np = $('#nowplaying');
  if (np) np.classList.toggle('spinning', !!playing);
}

// 全屏播放页大进度条
function setBigProgress(pct) {
  const p = Math.max(0, Math.min(100, isFinite(pct) ? pct : 0));
  const fill = $('#npb-progress-fill');
  const knob = $('#npb-progress-knob');
  if (fill) fill.style.width = p + '%';
  if (knob) knob.style.left = p + '%';
}

// =====================================================================
// 歌词（v2.0：音源 lyric → lrclib.net 免费公开库回退 + localStorage 缓存）
// =====================================================================
let lyricSeq = 0;            // 请求序号：切歌后丢弃旧的异步结果
let lyricHoldUntil = 0;      // 手动滚动后的静默期（期间不自动居中）
let lyricNeedsRecenter = false;
let lyricSongKey = '';       // 当前歌词已加载的歌曲（歌手-歌名），避免重开播放页重复请求

function lyricCacheKey(song) {
  const singer = String(song && song.singer ? song.singer : '').trim();
  const name = String(song && song.name ? song.name : '').trim();
  return singer + '-' + name;
}

function getLyricCache() {
  const v = loadJSON(LS_LYRIC_CACHE, []);
  if (!Array.isArray(v)) return [];
  return v.filter((it) => it && typeof it === 'object'
    && typeof it.key === 'string' && typeof it.lrc === 'string');
}

// 先进先出：最新写入放最前，超过 200 条时淘汰最旧的
function putLyricCache(key, lrc) {
  if (!key || !lrc) return;
  const list = getLyricCache().filter((it) => it.key !== key);
  list.unshift({ key: key, lrc: String(lrc), t: Date.now() });
  while (list.length > LYRIC_CACHE_MAX) list.pop();
  saveJSON(LS_LYRIC_CACHE, list);
}

function findLyricCache(key) {
  if (!key) return '';
  const hit = getLyricCache().find((it) => it.key === key);
  return hit ? hit.lrc : '';
}

// 歌曲时长（秒）：兼容 interval "03:45" / duration 数字（秒或毫秒）
function songDurationSec(song) {
  if (!song) return 0;
  const iv = song.interval != null ? song.interval : song.duration;
  if (typeof iv === 'number' && isFinite(iv) && iv > 0) {
    return iv > 7200 ? Math.round(iv / 1000) : Math.round(iv);
  }
  const m = String(iv == null ? '' : iv).match(/(\d{1,3}):(\d{2})/);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  return 0;
}

/**
 * lrclib.net 免费公开歌词库（无需任何密钥，零付费）。
 * 必须带 User-Agent；请求走项目已有的代理封装（Web → /api/proxy，APK → NativeBridge），不硬编码直连。
 */
async function fetchLrclibLyric(song) {
  const artist = String(song && song.singer ? song.singer : '')
    .split(/[、,，&/;；]/)[0].trim();
  const track = String(song && song.name ? song.name : '').trim();
  if (!artist || !track) return '';
  const dur = songDurationSec(song);
  let url = 'https://lrclib.net/api/get?artist_name=' + encodeURIComponent(artist)
    + '&track_name=' + encodeURIComponent(track);
  if (dur > 0) url += '&duration=' + dur;
  try {
    // 头部键名用小写，server.js 代理才会采用我们传入的 User-Agent
    const d = await httpJson('GET', url, {
      'user-agent': APP_UA + ' (https://github.com/chrisaihub/car-lx-music)',
      'accept': 'application/json',
    }, '', 8000);
    if (!d || d.ok === false) return '';
    if (d.statusCode && d.statusCode >= 400) return '';
    const body = parseJsonBody(d);
    if (!body) return '';
    return body.syncedLyrics || body.plainLyrics || '';
  } catch (e) {
    return '';
  }
}

function setLyricPlaceholder(text) {
  const inner = $('#lyrics-inner');
  if (!inner) return;
  inner.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'lyric-line placeholder';
  div.textContent = text;
  inner.appendChild(div);
  const box = $('#np-lyrics');
  if (box) box.scrollTop = 0;
}

async function loadLyric(song) {
  const token = ++lyricSeq;
  // 切歌时重置歌词状态，避免上一首的歌词残留
  state.lyrics = [];
  state.activeLyric = -1;
  lyricNeedsRecenter = false;
  lyricHoldUntil = 0;
  setLyricPlaceholder('歌词加载中…');

  const key = lyricCacheKey(song);
  lyricSongKey = key;
  let lrc = '';

  // 1) 本地缓存（歌手-歌名）
  lrc = findLyricCache(key);

  // 2) 音源 lyric 动作
  if (!lrc) {
    const src = LX.findSource(song.__sourceKey);
    if (src && src.actions.includes('lyric')) {
      try {
        const raw = await LX.invokeRequest(src.scriptId, src.platform, 'lyric', { musicInfo: cleanSong(song) });
        if (token !== lyricSeq) return;
        let text = raw;
        if (raw && typeof raw === 'object') text = raw.lrc || raw.lyric || raw.text || '';
        if (typeof text === 'string' && text.trim()) lrc = text;
      } catch (e) { /* 音源无歌词，继续走 lrclib */ }
    }
  }
  if (token !== lyricSeq) return;

  // 3) 免费公开歌词库 lrclib.net 回退
  if (!lrc) {
    lrc = await fetchLrclibLyric(song);
    if (token !== lyricSeq) return;
  }

  // 4) 仍然没有 → 「暂无歌词」
  if (!lrc) {
    state.lyrics = [];
    state.activeLyric = -1;
    setLyricPlaceholder('暂无歌词');
    return;
  }

  putLyricCache(key, lrc);

  let lines = parseLrc(lrc);
  if (lines.length === 0) {
    // 无时间轴的纯文本歌词：逐行展示，不做高亮滚动
    lines = String(lrc).split(/\r?\n/)
      .map((t) => t.replace(/\[[^\]]*\]/g, '').trim())
      .filter((t) => t)
      .map((t) => ({ t: -1, text: t }));
  }
  if (token !== lyricSeq) return;
  state.lyrics = lines;
  state.activeLyric = -1;
  renderLyrics();
  syncLyric(audio.currentTime);
}

function parseLrc(lrc) {
  const lines = [];
  const re = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  String(lrc).split(/\r?\n/).forEach((raw) => {
    if (!raw) return;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) return;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(raw))) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const frac = m[3] ? parseInt(m[3].padEnd(3, '0'), 10) : 0;
      lines.push({ t: min * 60 + sec + frac / 1000, text });
    }
  });
  lines.sort((a, b) => a.t - b.t);
  return lines;
}

function renderLyrics() {
  const inner = $('#lyrics-inner');
  if (!inner) return;
  inner.innerHTML = '';
  if (state.lyrics.length === 0) {
    setLyricPlaceholder('暂无歌词');
    return;
  }
  const synced = state.lyrics.length > 0 && state.lyrics[0].t >= 0;
  state.lyrics.forEach((l, i) => {
    const div = document.createElement('div');
    div.className = 'lyric-line' + (synced ? '' : ' plain');
    div.dataset.i = i;
    div.textContent = l.text;
    if (synced) {
      // 点击歌词行 → 跳到该行时间点播放
      div.addEventListener('click', () => {
        if (!isFinite(l.t) || l.t < 0) return;
        try { audio.currentTime = l.t; } catch (e) { return; }
        lyricHoldUntil = 0; // 点击跳转属于主动操作，立即恢复自动居中
        state.activeLyric = -1;
        syncLyric(l.t);
        if (audio.paused && audio.src) audio.play().catch(() => {});
      });
    }
    inner.appendChild(div);
  });
}

// 把第 idx 行滚到歌词区正中（用于自动跟随，也可用于手动滚动后的复位）
function centerLyricLine(idx, smooth) {
  const box = $('#np-lyrics');
  const inner = $('#lyrics-inner');
  if (!box || !inner) return;
  const el = inner.querySelectorAll('.lyric-line')[idx];
  if (!el) return;
  const boxRect = box.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const delta = (elRect.top + elRect.height / 2) - (boxRect.top + boxRect.height / 2);
  let top = box.scrollTop + delta;
  const maxTop = Math.max(0, box.scrollHeight - box.clientHeight);
  if (top < 0) top = 0;
  if (top > maxTop) top = maxTop;
  if (typeof box.scrollTo === 'function') {
    try { box.scrollTo({ top: top, behavior: smooth ? 'smooth' : 'auto' }); return; } catch (e) { /* 老内核不支持对象参数 */ }
  }
  box.scrollTop = top;
}

// 用户手动滚动歌词：进入静默期，松手后仍停在原位（不回弹），静默期结束再回到当前行附近
function markLyricManualScroll() {
  lyricHoldUntil = Date.now() + 4000;
  lyricNeedsRecenter = true;
}

function syncLyric(currentTime) {
  if (state.lyrics.length === 0) return;
  if (state.lyrics[0].t < 0) return; // 无时间轴歌词不跟随
  let idx = -1;
  for (let i = 0; i < state.lyrics.length; i++) {
    if (state.lyrics[i].t <= currentTime + 0.3) idx = i; else break;
  }
  const prev = state.activeLyric;
  if (idx !== prev) {
    state.activeLyric = idx;
    $$('#lyrics-inner .lyric-line').forEach((el, i) => {
      el.classList.toggle('active', i === idx);
    });
  }
  if (idx < 0) return;
  if (Date.now() < lyricHoldUntil) { lyricNeedsRecenter = true; return; }
  if (idx !== prev || lyricNeedsRecenter) {
    centerLyricLine(idx, prev >= 0);
    lyricNeedsRecenter = false;
  }
}

// =====================================================================
// 自定义列表（歌单 + 收藏）
// =====================================================================

// ---------- 导出为洛雪音乐列表文件（playListPart 格式，桌面/手机版均可导入） ----------
function toLxSong(song) {
  const meta = song.meta || {};
  return {
    name: song.name || '',
    singer: song.singer || '',
    source: song.source || 'kw',
    songmid: String(song.id != null ? song.id : (song.songmid || '')),
    interval: song.interval || '',
    albumName: song.albumName || '',
    img: meta.picture || meta.pic || song.pic || song.cover || '',
    types: [],
    _types: {},
  };
}

function safeFilename(name) {
  return String(name || '歌单').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80);
}

function buildLxExport(name, songs) {
  return {
    type: 'playListPart',
    version: 1,
    data: {
      id: 'playlist_' + Date.now().toString(36),
      name: name,
      list: songs.map(toLxSong),
    },
  };
}

function downloadJSON(filename, content) {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function exportPlaylist(id) {
  const isFav = id === '__fav__';
  const name = isFav ? '我的收藏' : (state.playlists[id] ? state.playlists[id].name : '歌单');
  const songs = isFav ? state.favorites : (state.playlists[id] ? state.playlists[id].songs : []);
  if (!songs || !songs.length) { toast('列表为空，无可导出'); return; }
  const content = JSON.stringify(buildLxExport(name, songs), null, 2);
  const filename = 'lx_list_part_' + safeFilename(name) + '.json';
  if (window.NativeBridge && window.NativeBridge.saveFile) {
    window.NativeBridge.saveFile(filename, content); // APK：写文件到车机下载目录
  } else {
    downloadJSON(filename, content); // Web：浏览器下载
    toast('已导出：' + filename);
  }
}

/* =====================================================================
 * v2.0.1 诊断模块：车机上出问题时，让应用自己说清楚「断在哪一层」
 *   - 所有原生桥调用 / HTTP 请求都留痕（内存环形缓冲，最多 DIAG_MAX 条）
 *   - 设置页可实时查看、复制、导出 TXT
 * ===================================================================== */
const DIAG_MAX = 300;
const diagBuf = [];
function diagTs() {
  const d = new Date();
  const p = (n, w) => String(n).padStart(w || 2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + p(d.getMilliseconds(), 3);
}
function diagLog(tag, msg) {
  const line = diagTs() + ' [' + tag + '] ' + msg;
  diagBuf.push(line);
  if (diagBuf.length > DIAG_MAX) diagBuf.shift();
  try { console.log(line); } catch (e) {}
  const box = $('#diag-log');
  if (box) {
    box.textContent = diagBuf.slice(-80).join('\n');
    box.scrollTop = box.scrollHeight;
  }
  return line;
}
function diagBridgeCaps() {
  const nb = window.NativeBridge;
  if (!nb) return '无（Web 模式）';
  const keys = [];
  for (const k in nb) {
    try { if (typeof nb[k] === 'function') keys.push(k); } catch (e) {}
  }
  return '有 [' + keys.join(', ') + ']';
}
function diagEnv() {
  const L = [];
  L.push('时间: ' + new Date().toString());
  L.push('版本: v' + APP_VERSION + ' (UA=' + APP_UA + ')');
  L.push('运行环境: ' + (window.NativeBridge ? 'APK 原生壳' : 'Web 浏览器'));
  L.push('原生桥: ' + diagBridgeCaps());
  L.push('UA(实际): ' + navigator.userAgent);
  L.push('在线: ' + (navigator.onLine ? '是' : '否')
    + ' / 屏幕: ' + window.innerWidth + 'x' + window.innerHeight + ' @' + (window.devicePixelRatio || 1));
  L.push('页面: ' + location.href);
  if (window.NativeBridge && window.NativeBridge.diagInfo) {
    try { L.push('系统: ' + window.NativeBridge.diagInfo()); } catch (e) { L.push('系统: 读取失败 ' + (e.message || e)); }
  }
  L.push('语法: ' + diagKernel());
  return L;
}
function diagKernel() {
  const ua = navigator.userAgent || '';
  const m = /Chrome\/(\d+)/.exec(ua);
  const chrome = m ? m[1] : '未知';
  const isWv = /; wv\)/.test(ua);
  // 能力探测：只有真正被引擎解析通过才算支持，比猜内核版本可靠
  const probe = (name, src) => {
    try { new Function(src); return name + ':支持'; } catch (e) { return name + ':不支持(' + ((e && e.name) || '错误') + ')'; }
  };
  const feats = [
    probe('可选链?.', 'var a={};a?.b;'),
    probe('空值合并??', 'var a=null;var b=a??1;'),
    probe('async/await', 'async function f(){await 1;}'),
    probe('Object.assign', 'Object.assign({},{});'),
  ];
  return '内核: Chrome/' + chrome + (isWv ? ' (WebView)' : '') + ' / ' + feats.join(', ');
}

function diagSourceSection() {
  const L = [];
  const st = state.loadStat || (window.LX && typeof window.LX.getLoadStat === 'function' ? window.LX.getLoadStat() : null);
  if (!st) { L.push('（LX 运行时未就绪，无法读取音源加载统计）'); return L; }
  L.push('脚本总数: ' + st.total + ' / 执行成功: ' + st.loaded
    + ' / 注册成功: ' + st.registeredScripts + ' / 可用来源: ' + st.sources);
  const es = state.enableStat || (window.LX && typeof window.LX.getScripts === 'function' ? reportSourceEnableStat() : null);
  if (es) {
    L.push('启用状态: 脚本 ' + es.enabledScripts + '/' + es.scripts + ' · 来源 ' + es.enabledSources + '/' + es.sources
      + (es.enabledScripts < es.scripts ? '   ← 有脚本处于关闭状态，搜不到歌时先看这里（设置→音源→全部启用）' : ''));
    if (es.resetFromVer !== null && es.resetFromVer !== undefined) {
      L.push('本版已执行音源开关迁移：原设置版本 ' + es.resetFromVer + ' → 现为全部启用');
    }
  }
  if (st.failed.length) {
    L.push('加载失败 ' + st.failed.length + ' 个（多半是老内核不支持新语法）:');
    st.failed.forEach((f) => L.push('  - ' + f.name + ' [' + f.error + '] ' + f.message));
  } else {
    L.push('加载失败: 无');
  }
  if (st.empty.length) {
    L.push('执行成功但未注册任何来源 ' + st.empty.length + ' 个:');
    st.empty.forEach((n) => L.push('  - ' + n));
  }
  if (state.appLoadErrors && state.appLoadErrors.length) {
    L.push('宿主层加载异常 ' + state.appLoadErrors.length + ' 个（不计入上面的运行时统计，属运行环境兼容问题）:');
    state.appLoadErrors.forEach((x) => L.push('  - ' + x));
  }
  if (!st.failed.length && !st.empty.length && st.sources === 0) {
    L.push('异常：全部脚本都「成功」但可用来源为 0，请检查 bundle 是否被打入 APK。');
  }
  return L;
}

function diagReport() {
  const L = ['===== CarLXMusic 诊断报告 ====='];
  diagEnv().forEach((x) => L.push(x));
  L.push('', '===== 音源加载统计 =====');
  diagSourceSection().forEach((x) => L.push(x));
  L.push('', '===== 调用日志（' + diagBuf.length + ' 条）=====');
  diagBuf.forEach((x) => L.push(x));
  return L.join('\n');
}
function diagSave() {
  const text = diagReport();
  const name = 'carlx-diag-' + Date.now() + '.txt';
  if (window.NativeBridge && window.NativeBridge.saveFile) {
    try { window.NativeBridge.saveFile(name, text); toast('诊断报告已保存：' + name); }
    catch (e) { toast('保存失败：' + (e.message || e)); }
  } else {
    try {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast('诊断报告已下载：' + name);
    } catch (e) { toast('导出失败：' + (e.message || e)); }
  }
}
function diagCopy() {
  const text = diagReport();
  const fallback = () => {
    // file:// 下 navigator.clipboard 常不可用，退化为把报告显示在页面上供长按选择
    const el = $('#net-diag-result');
    if (el) {
      el.textContent = text;
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (e) {}
    }
    toast('已显示在页面，可长按全选复制');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast('诊断报告已复制'), fallback);
  } else {
    fallback();
  }
}

// ---------- 统一 HTTP 通道：APK 走原生桥（可走 Clash 代理），Web 走 server.js 代理 ----------
let httpSeq = 0;
function bridgeHttp(method, url, headers, body, timeout) {
  const to = Number(timeout) || 15000;
  return new Promise((resolve, reject) => {
    const cbId = 'http' + (++httpSeq) + '_' + Math.random().toString(36).slice(2, 6);
    const cbs = (window.__lxHttpCallbacks = window.__lxHttpCallbacks || {});
    const t0 = Date.now();
    let settled = false;
    let timer = null;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      delete cbs[cbId];
      fn(arg);
    };
    // 兜底：原生层即使永不回调，上层也必须拿到结果，避免「检测中」永久卡死
    timer = setTimeout(() => {
      diagLog('HTTP', '超时兜底：' + (to + 3000) + 'ms 未回调 ' + method + ' ' + url);
      finish(reject, new Error('原生桥超时无响应（' + to + 'ms 未回调）'));
    }, to + 3000);
    cbs[cbId] = (d) => {
      const ms = Date.now() - t0;
      if (!d) { diagLog('HTTP', '空回调 ' + method + ' ' + url); finish(reject, new Error('空响应')); return; }
      diagLog('HTTP', method + ' ' + url + ' → HTTP ' + (d.statusCode || 0) + ' / ' + ms + 'ms'
        + (d.error ? ' / err=' + d.error : ''));
      finish(resolve, d);
    };
    diagLog('HTTP', '发起 ' + method + ' ' + url);
    try {
      window.NativeBridge.httpRequest(method, url, JSON.stringify(headers || {}),
        body || '', String(to), cbId);
    } catch (e) {
      diagLog('HTTP', '调用原生桥抛错 ' + (e.message || e));
      finish(reject, e);
    }
  });
}
/**
 * 原生底层探测（DNS / TCP / TLS 分段计时）。Android 侧为异步回调，这里包成 Promise。
 * 返回值：{ ok, ip, dnsMs, tcpMs, tlsMs, protocol, error }
 */
function nativeProbe(host) {
  return new Promise((resolve) => {
    const cbId = 'probe' + (++httpSeq) + '_' + Math.random().toString(36).slice(2, 6);
    const cbs = (window.__lxHttpCallbacks = window.__lxHttpCallbacks || {});
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true; delete cbs[cbId];
      resolve({ ok: false, error: '探测超时（9s 无回调）' });
    }, 9000);
    cbs[cbId] = (d) => {
      if (done) return;
      done = true; clearTimeout(timer); delete cbs[cbId];
      resolve(d || { ok: false, error: '空响应' });
    };
    try {
      window.NativeBridge.probe(host, cbId);
    } catch (e) {
      done = true; clearTimeout(timer); delete cbs[cbId];
      resolve({ ok: false, error: '调用抛错 ' + (e.message || e) });
    }
  });
}
function fmtProbe(host, r) {
  if (!r) return host + ' → 无结果';
  if (!r.ok) {
    const parts = [];
    if (r.dnsMs != null) parts.push('DNS ' + r.dnsMs + 'ms');
    if (r.tcpMs != null) parts.push('TCP ' + r.tcpMs + 'ms');
    parts.push('失败: ' + (r.error || '未知'));
    return host + ' → ' + parts.join(' / ');
  }
  return host + ' → ' + r.ip + ' / DNS ' + r.dnsMs + 'ms / TCP ' + r.tcpMs + 'ms / TLS '
    + r.tlsMs + 'ms (' + r.protocol + ')';
}
async function httpJson(method, url, headers, body, timeout) {
  if (window.NativeBridge && window.NativeBridge.httpRequest) {
    return bridgeHttp(method, url, headers || {}, body || '', timeout);
  }
  diagLog('HTTP', '发起(Web代理) ' + method + ' ' + url);
  const r = await fetch('/api/proxy', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, method, headers: headers || {}, body: body || '', timeout: timeout || 15000 }),
  });
  return r.json();
}
function parseJsonBody(d) {
  if (d == null) return null;
  if (d.body && typeof d.body === 'object') return d.body;
  try { return JSON.parse(d.body || 'null'); } catch (e) { return null; }
}

// ---------- v2.0.3：代理功能整块移除，只保留「网络自检」 ----------
// ---------- 音源搜索实测：直接打一发真实搜索，看每个音源到底能不能出结果 ----------
async function diagSourceLive(lines, show) {
  // v2.0.6：自建源优先实测并保证在样本内——它是判断「到底还能不能用」的关键
  const liveAll = enabledSources().filter((s) => searchActionOf(s));
  const srcs = liveAll.filter(isSelfSource).concat(liveAll.filter((s) => !isSelfSource(s))).slice(0, 6);
  if (!srcs.length) {
    lines.push('没有启用任何支持搜索的音源，无法实测');
    show();
    return { ok: 0, bad: 0 };
  }
  const kw = '周杰伦';
  let ok = 0;
  let bad = 0;
  for (const s of srcs) {
    const t0 = Date.now();
    let line;
    try {
      const raw = await Promise.race([
        LX.invokeRequest(s.scriptId, s.platform, searchActionOf(s), {
          keyword: kw, text: kw, key: kw, search: kw, page: 1, limit: 10, type: 'music',
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('超时 10s')), 10000)),
      ]);
      const list = normalizeSearchList(raw) || [];
      if (list.length > 0) {
        ok++;
        line = s.name + ' → ' + list.length + ' 条 (' + (Date.now() - t0) + 'ms)';
      } else {
        bad++;
        line = s.name + ' → 0 条（接口通但无结果）(' + (Date.now() - t0) + 'ms)';
      }
    } catch (e) {
      bad++;
      line = s.name + ' → 失败 ' + ((e && e.message) || e) + ' (' + (Date.now() - t0) + 'ms)';
    }
    lines.push(line);
    diagLog('SRC', '搜索实测 ' + line);
    show();
  }
  return { ok: ok, bad: bad };
}

// ---------- 音频链路实测（v2.0.7 新增） ----------
// 搜索通了不等于能播：车机连不上 CDN、TLS 握手失败、返回错误页而不是音频流，
// 这些在旧版诊断里全都看不到（<audio> 的错误不经过 JS Bridge）。
// 这里用服务端 /api/lx/probe 取回「上游直链到底通不通」，再用原生桥实测
// 反代地址能否拉到字节，两路结论合起来就能定位是 CDN 问题还是车机问题。
async function diagAudioLink(lines, show) {
  const song = (state.queue && state.queue[state.currentIndex]) || null;
  const platform = song ? songPlatformOf(song) : 'kuwo';
  const id = song ? songIdOf(song) : '';
  const probeId = id || '228908';   // 没有当前歌曲时用固定样本（晴天）
  // 酷我 rid 需要靠「歌名+歌手」映射到网易云同曲才能取流，诊断样本也带上
  const probeSong = song || { name: '晴天', singer: '周杰伦' };
  lines.push('', '── 音频链路实测 ──');
  lines.push('样本：' + (song ? (song.name || '未命名') + ' / ' + (song.singer || '') : '固定样本 晴天')
    + '  platform=' + platform + ' id=' + probeId);
  lines.push('音频路由设置：' + audioRouteMode());
  show();

  let probeOk = false;
  let proxyOk = false;
  let proxyStatus = 0;
  let proxyCt = '';

  // 1) 服务端探测：上游直链在「树莓派侧」是否可取
  try {
    const t0 = Date.now();
    const d = await httpJson('GET', CARLX_API + '/api/lx/probe?id=' + encodeURIComponent(probeId)
      + '&platform=' + platform
      + '&name=' + encodeURIComponent((probeSong && probeSong.name) || '')
      + '&singer=' + encodeURIComponent((probeSong && probeSong.singer) || ''), {}, '', 25000);
    const j = parseJsonBody(d) || {};
    if (j.ok && j.probe) {
      probeOk = true;
      lines.push('服务端取直链：成功 ' + (j.probe.host || '') + ' HTTP ' + (j.probe.statusCode || 0)
        + ' ' + (j.probe.contentType || '') + ' ' + (j.probe.contentRange || j.probe.contentLength || '')
        + ' (' + (j.probe.ms || 0) + 'ms 探测 / ' + (Date.now() - t0) + 'ms 往返)');
    } else {
      lines.push('服务端取直链：失败 [' + (j.stage || 'probe') + '] ' + (j.error || ('HTTP ' + ((d && d.statusCode) || 0))));
    }
    diagLog('AUDIO', lines[lines.length - 1]);
  } catch (e) {
    lines.push('服务端取直链：请求失败 ' + ((e && e.message) || e));
  }
  show();

  // 2) 车机侧实测：反代地址能不能真的拉到音频字节（走原生桥，带 Range）
  const proxyUrl = proxyAudioUrl(probeId, platform, probeSong);
  try {
    const t0 = Date.now();
    const d = await httpJson('GET', proxyUrl, { Range: 'bytes=0-2047' }, '', 25000);
    proxyStatus = (d && d.statusCode) || 0;
    proxyOk = proxyStatus >= 200 && proxyStatus < 400;
    proxyCt = (d && d.headers && (d.headers['content-type'] || d.headers['Content-Type'])) || '';
    lines.push('车机取反代音频：' + (proxyOk ? '成功' : '失败') + ' HTTP ' + proxyStatus
      + (proxyCt ? ' ' + proxyCt : '') + ' (' + (Date.now() - t0) + 'ms)'
      + (proxyOk ? '' : ' ' + ((d && d.error) || '')));
    diagLog('AUDIO', lines[lines.length - 1]);
    if (proxyOk && /octet-stream|json|html/i.test(proxyCt)) {
      lines.push('⚠ 反代返回的不是音频类型，可能是服务端上游取流失败，需要看服务端日志');
    }
  } catch (e) {
    lines.push('车机取反代音频：异常 ' + ((e && e.message) || e));
  }
  show();

  // 3) 最近一次播放的真实轨迹（比任何推测都准）
  if (playTrace && playTrace.attempts && playTrace.attempts.length) {
    lines.push('最近一次播放：' + (playTrace.ok ? '成功' : '失败')
      + '（' + (playTrace.song && playTrace.song.name || '?') + '）');
    playTrace.attempts.forEach((a) => {
      lines.push('  · ' + a.label + ' → ' + (a.ok ? '成功 ' + a.ms + 'ms' : (a.stage + '：' + a.detail)));
    });
  } else {
    lines.push('最近一次播放：本次启动后还没有播放过');
  }
  show();
  return { probeOk: probeOk, proxyOk: proxyOk, proxyStatus: proxyStatus, proxyCt: proxyCt };
}

// ---------- 诊断报告自动上报 ----------
// 车机上导出文件、复制长文本都很麻烦，出问题时直接把报告传到自有域名边缘 KV，
// 维护端用 token 读回即可，不需要用户做任何搬运。
const DIAG_UPLOAD_URL = CARLX_API + '/api/diag';
let diagLastId = '';
async function diagUpload(silent) {
  const payload = {
    version: APP_VERSION,
    ua: navigator.userAgent || '',
    loadStat: state.loadStat || null,
    report: diagReport(),
  };
  let body = '';
  try { body = JSON.stringify(payload); }
  catch (e) { toast('上报失败：报告序列化异常'); return ''; }
  const setStatus = (t) => { const el = $('#diag-upload-status'); if (el) el.textContent = t; };
  setStatus('正在上报…');
  try {
    const d = await httpJson('POST', DIAG_UPLOAD_URL, { 'Content-Type': 'application/json' }, body, 20000);
    const j = parseJsonBody(d) || {};
    if (j.ok && j.id) {
      diagLastId = j.id;
      diagLog('DIAG', '诊断报告已上报，编号 ' + j.id);
      setStatus('已上报 #' + j.id + ' · ' + new Date().toLocaleTimeString());
      toast('诊断报告已上报 #' + j.id);
      return j.id;
    }
    throw new Error(j.error || ('HTTP ' + ((d && d.statusCode) || 0)));
  } catch (e) {
    const m = (e && e.message) || String(e);
    diagLog('DIAG', '诊断上报失败 ' + m);
    setStatus('上报失败：' + m);
    if (!silent) toast('上报失败：' + m);
    return '';
  }
}

async function netDiag() {
  const el = $('#net-diag-result');
  if (!el) return;
  const lines = [];
  const show = () => { el.textContent = lines.join('\n'); };
  el.textContent = '检测中…';
  diagLog('DIAG', '开始网络自检');

  lines.push('── 环境信息 ──');
  diagEnv().forEach((x) => lines.push(x));
  show();

  // 1) 原生底层探测：DNS / TCP / TLS 分段计时，用来判断到底断在哪一步
  lines.push('', '── 底层探测（原生）──');
  show();
  if (window.NativeBridge && window.NativeBridge.probe) {
    for (const host of ['www.baidu.com', 'carlx.chrishub.top']) {
      const t0 = Date.now();
      const r = await nativeProbe(host);
      const line = fmtProbe(host, r) + '  [' + (Date.now() - t0) + 'ms]';
      lines.push(line);
      diagLog('PROBE', line);
      show();
    }
  } else {
    lines.push('当前环境没有原生 probe 接口（Web 模式属正常）');
    show();
  }

  // 2) 应用层 HTTP：走应用正式请求通道，反映真实业务链路
  lines.push('', '── HTTP 请求（应用通道）──');
  show();
  const targets = [
    ['国内网络', 'https://www.baidu.com'],
    ['音乐后端', CARLX_API + '/api/health'],
    ['版本清单', CARLX_API + '/app-update.json'],
    ['APK 下载', CARLX_API + '/CarLXMusic-android.apk'],
  ];
  const failed = [];
  for (const it of targets) {
    const t0 = Date.now();
    try {
      const d = await httpJson('GET', it[1], {}, '', 8000);
      // 401/403 说明服务器已连通，只是未认证，网络本身没问题
      const reachable = !!(d && d.statusCode > 0);
      lines.push(it[0] + ': ' + (reachable ? '连通' : '不通') + ' HTTP ' + (d ? d.statusCode : 0)
        + ' (' + (Date.now() - t0) + 'ms)' + (reachable ? '' : ' ' + ((d && d.error) || '')));
      if (!reachable) failed.push(it[0]);
    } catch (e) {
      lines.push(it[0] + ': 不通 ' + (e.message || e) + ' (' + (Date.now() - t0) + 'ms)');
      failed.push(it[0]);
    }
    show();
  }

  // 3) 音源加载统计 + 真实搜索实测（v2.0.2 新增）
  // 以前只有通用站点探测：网络全绿、音源脚本在老内核里全部 SyntaxError 时，
  // 自检依旧报「一切正常」，把排查方向完全带偏。
  lines.push('', '── 音源加载统计 ──');
  diagSourceSection().forEach((x) => lines.push(x));
  show();

  lines.push('', '── 音源搜索实测（关键词：周杰伦）──');
  show();
  const live = await diagSourceLive(lines, show);

  // v2.0.7：搜索通了不代表能播，单独实测音频链路
  const audioLink = await diagAudioLink(lines, show);

  // 4) 结论与下一步提示
  lines.push('', '── 结论 ──');
  if (!window.NativeBridge) {
    lines.push('Web 模式：请求经服务器代理转发，车机版请以 APK 环境为准。');
  } else if (!window.NativeBridge.httpRequest) {
    lines.push('严重：原生桥缺少 httpRequest，APK 内所有联网请求都会失败。');
  }
  lines.push(failed.length
    ? ('异常项: ' + failed.join('、') + '（网络层未打通，先在车机上确认蜂窝/WiFi 与代理）')
    : '通用站点全部连通，网络层正常。');

  const st = state.loadStat;
  // v2.0.7：结论分层（加载层 / 搜索层 / 播放层），不再用一句「音源失效」盖住所有情况
  if (st && st.sources === 0) {
    lines.push('【加载层】' + st.total + ' 个音源脚本一个来源都没注册成功，搜索必然 0 结果。');
    if (st.failed.length) lines.push('  其中 ' + st.failed.length + ' 个脚本执行报错，老内核不支持新语法（?. / ??）或缺少 Node 风格 crypto/Buffer 是最常见原因。');
  } else if (live.ok === 0 && live.bad > 0) {
    lines.push('【搜索层】音源脚本已加载（' + (st ? st.sources : '?') + ' 个来源），但实测搜索全部无结果。');
    lines.push('  这一层失败属于「各音源自己的接口问题」，与车机网络无关；具体是哪些源、报什么错，见上方实测行。');
  } else if (live.ok > 0) {
    lines.push('【搜索层】实测 ' + live.ok + ' 个音源可正常返回结果，搜索链路是通的。');
  }
  if (audioLink) {
    if (audioLink.probeOk && audioLink.proxyOk) {
      lines.push('【播放层】上游可取流，车机也能通过自有域名反代拿到音频字节，播放链路正常。');
    } else if (audioLink.probeOk && !audioLink.proxyOk) {
      lines.push('【播放层】服务端能取到音频，但车机拉反代失败（HTTP ' + audioLink.proxyStatus + '）。'
        + '问题在车机到自有域名的这一段，检查代理设置或换网络试试。');
    } else if (!audioLink.probeOk && audioLink.proxyOk) {
      lines.push('【播放层】服务端取直链失败，但车机反代有响应——多为该曲目本身无版权/无免费资源，换一首再试。');
    } else {
      lines.push('【播放层】服务端取直链与车机反代均失败：先看服务端日志确认酷我/网易是否变更了接口。');
    }
  }
  lines.push('报告会自动上报云端，维护端可直接读取，无需手动复制或导出。');
  show();
  diagLog('DIAG', '自检完成，异常项 ' + (failed.length ? failed.join('、') : '无')
    + ' / 可用来源 ' + (st ? st.sources : '?') + ' / 实测成功 ' + live.ok);
  await diagUpload(true);
}

// =====================================================================
// v3.0.0：深度诊断（恢复 2.0.x 的 deepNetDiag）——全部已启用音源并行实测，不抽样
// =====================================================================
async function deepNetDiag() {
  const el = $('#net-diag-result');
  if (!el) return;
  const lines = [];
  const t0 = Date.now();
  const add = (s) => { lines.push(s); el.textContent = lines.join('\n'); };
  const short = (e) => {
    const m = (e && e.message) ? e.message : String(e || '');
    return m.length > 90 ? m.slice(0, 90) + '…' : m;
  };
  const isApk = !!(window.NativeBridge && window.NativeBridge.httpRequest);

  add('== 深度网络诊断 ==');
  add(new Date().toLocaleString());
  add('环境: ' + (isApk ? 'APK 原生通道' : '浏览器通道'));
  add('UA: ' + navigator.userAgent.slice(0, 100));
  add('');

  // ① 页面源站
  let t = Date.now();
  try {
    const r = await fetch('/?_diag=' + t, { cache: 'no-store' });
    add('① 页面源站: HTTP ' + r.status + ' (' + (Date.now() - t) + 'ms)');
  } catch (e) { add('① 页面源站: ❌ ' + short(e)); }

  // ② 音频中继通道（本应用走自建服务的反代）
  t = Date.now();
  try {
    const d = await httpJson('GET', CARLX_API + '/api/health', {}, '', 8000);
    add('② 自建服务: HTTP ' + (d ? d.statusCode : 0) + ' (' + (Date.now() - t) + 'ms)');
  } catch (e) { add('② 自建服务: ❌ ' + short(e)); }

  // ③ 国内目标
  t = Date.now();
  try {
    const d = await httpJson('GET', 'https://www.baidu.com', { 'User-Agent': 'Mozilla/5.0' }, '', 10000);
    add('③ 国内通道(百度): HTTP ' + d.statusCode + ' (' + (Date.now() - t) + 'ms)');
  } catch (e) { add('③ 国内通道(百度): ❌ ' + short(e)); }

  // ④ 海外目标
  t = Date.now();
  try {
    const d = await httpJson('GET', 'https://api.github.com', {}, '', 10000);
    add('④ 海外通道(GitHub): HTTP ' + (d ? d.statusCode : 0) + ' (' + (Date.now() - t) + 'ms)');
  } catch (e) { add('④ 海外通道(GitHub): ❌ ' + short(e)); }

  // ⑤ 全部已启用可搜索音源并行实测（不抽样）
  let srcs = [];
  try { srcs = enabledSources().filter((s) => searchActionOf(s)); } catch (e) {}
  add('⑤ 全源搜索实测（关键词「周杰伦」，' + srcs.length + ' 个音源并行）:');
  if (!srcs.length) {
    add('   ⚠ 无已启用的可搜索音源（音源未加载完或全部关闭）');
  } else {
    let ok5 = 0, zero5 = 0, fail5 = 0;
    await Promise.all(srcs.map(async (s) => {
      const st = Date.now();
      try {
        const raw = await Promise.race([
          LX.invokeRequest(s.scriptId, s.platform, searchActionOf(s), {
            keyword: '周杰伦', text: '周杰伦', key: '周杰伦', search: '周杰伦', page: 1, limit: 10, type: 'music',
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('超时')), 12000)),
        ]);
        const n = normalizeSearchList(raw).length;
        if (n > 0) { ok5++; add('   · ' + s.name + ': ✅ ' + n + ' 首 (' + (Date.now() - st) + 'ms)'); }
        else { zero5++; add('   · ' + s.name + ': ⚠ 0 首 (' + (Date.now() - st) + 'ms)'); }
      } catch (e) {
        fail5++;
        add('   · ' + s.name + ': ❌ ' + short(e) + ' (' + (Date.now() - st) + 'ms)');
      }
    }));
    add('   汇总: ' + ok5 + ' 个可用 · ' + zero5 + ' 个无结果 · ' + fail5 + ' 个失败');
  }

  // ⑥ 音源加载统计
  try {
    const nSrc = LX.getSourceList ? LX.getSourceList().length : 0;
    const nBundle = (window.CAR_LX_SOURCES && window.CAR_LX_SOURCES.length) || 0;
    add('⑥ 音源加载: 内嵌脚本包 ' + nBundle + ' 个 · 成功注册来源 ' + nSrc + ' 个');
  } catch (e) { add('⑥ 音源加载: 统计失败 ' + short(e)); }

  add('');
  add('== 完成，总耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's ==');
  add('复制此报告可发给开发者，也可点「导出报告」保存 txt');
}

// =====================================================================
// v3.0.0：播放诊断（恢复 2.0.x 的 playDiag）
// 真实取一首歌 → 解析播放地址 → 直连 / 反代两路分别用 Audio 实测
// =====================================================================
async function playDiag() {
  const el = $('#net-diag-result');
  if (!el) return;
  const lines = [];
  const t0 = Date.now();
  const add = (s) => { lines.push(s); el.textContent = lines.join('\n'); };
  const short = (e) => {
    const m = (e && e.message) ? e.message : String(e || '');
    return m.length > 90 ? m.slice(0, 90) + '…' : m;
  };
  add('== 播放诊断 ==');
  add(new Date().toLocaleString());

  // ① 找一个真实样本（最多试 5 个音源）
  let song = null;
  const pool = smartActiveSources();
  if (!pool.length) { add('① ❌ 无启用的可搜索音源'); return; }
  for (let i = 0; i < Math.min(pool.length, 5) && !song; i++) {
    const s = pool[i];
    try {
      const raw = await Promise.race([
        LX.invokeRequest(s.scriptId, s.platform, searchActionOf(s), {
          keyword: '周杰伦', text: '周杰伦', key: '周杰伦', search: '周杰伦', page: 1, limit: 5, type: 'music',
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('超时')), 8000)),
      ]);
      const list = normalizeSearchList(raw);
      if (list.length > 0) {
        song = list[0];
        song.__sourceKey = s.key; song.__scriptId = s.scriptId; song.__sourceName = s.name;
      }
    } catch (e) { /* 换下一个音源 */ }
  }
  if (!song) { add('① ❌ 前 5 个音源均无搜索结果，无法生成测试样本'); add('== 播放诊断中止 =='); return; }
  add('① 样本: 《' + (song.name || '?') + '》' + (song.singer || '') + ' · 音源: ' + (song.__sourceName || ''));

  // ② 取播放地址（含音质降级 / 跨源回退）
  let url = null;
  try {
    url = await resolveUrl(song);
    add('② 取链: ✅ ' + url.slice(0, 80) + (url.length > 80 ? '…' : ''));
  } catch (e) {
    add('② 取链: ❌ ' + short(e));
    add('== 播放诊断中止 ==');
    return;
  }

  // 用真实 audio 元素实测直连与反代
  const testAudio = (u, label) => new Promise((resolve) => {
    const a = new Audio();
    a.preload = 'auto';
    let done = false;
    const finish = (ok, info) => {
      if (done) return; done = true;
      clearTimeout(timer);
      try { a.pause(); a.src = ''; } catch (x) {}
      resolve(label + ': ' + (ok ? '✅ ' + (info || '可加载、可解码') : '❌ ' + (info || '失败')));
    };
    const timer = setTimeout(() => finish(false, '8 秒超时（网络慢或被拦截）'), 8000);
    a.oncanplay = () => finish(true);
    a.onplaying = () => finish(true);
    a.onerror = () => {
      const c = a.error ? a.error.code : 0;
      const map = { 1: '加载被中止', 2: '网络错误（CDN拒绝/云加速拦截/断流）', 3: '解码失败（格式不支持）', 4: '音频格式不支持' };
      finish(false, 'MediaError ' + c + ' · ' + (map[c] || '未知错误'));
    };
    a.src = u;
    try { a.load(); a.volume = 0; a.play().catch(() => {}); } catch (e) { finish(false, short(e)); }
  });

  add(await testAudio(url, '③ 直连音频 CDN'));

  // ④ 反代地址（有 id 才测）
  const id = songIdOf(song);
  const platform = songPlatformOf(song);
  if (id) {
    add(await testAudio(proxyAudioUrl(id, platform, song), '④ 自有服务反代'));
  } else {
    add('④ 自有服务反代: 跳过（该样本无平台 ID）');
  }

  add('');
  add('说明: ③❌④✅ = 车机直连 CDN 被拦，播放时会自动走 ④；');
  add('       ③④都❌ = 上游本身无流或网络受限，换一首再试；');
  add('       ②❌ = 音源取链接口失效，换音源或稍后重试。');
  add('== 完成，总耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's ==');
}

// ---------- 同步能力入口开关（仅 APK 可用，公网网页版不含任何凭据表单） ----------
// 公网网页版在源码与运行期 DOM 中都不出现账号/令牌/密码输入框，
// 避免被安全引擎判定为「诱骗访问者透露个人信息」的页面。
// 同步能力只注入到 Android APK：MainActivity 会在 WebView 的 UA 后追加 CarLXMusic。
const SYNC_ENABLED = /CarLXMusic/i.test(navigator.userAgent || '');

const SYNC_UI_HTML = ''
  + '<div class="settings-group" id="sync-group">'
  + '<div class="settings-title">多端同步（仅 APK）</div>'
  + '<div class="settings-desc">v2.0.3 起同步直连自有服务，不用再填任何第三方令牌；多端装同一个包即可互通。</div>'
  + '<div class="settings-row"><label>服务状态</label><div class="settings-desc" id="sync-service">检测中…</div></div>'
  + '<div class="settings-row"><label>自动同步</label>'
  + '<label class="switch"><input type="checkbox" id="sync-auto" /><span class="slider"></span></label></div>'
  + '<div class="settings-row"><label>操作</label>'
  + '<div class="btn-row"><button id="btn-sync-now" class="primary">立即同步</button><button id="btn-sync-unbind" class="ghost">清除同步记录</button></div>'
  + '</div>'
  + '<div class="settings-desc" id="sync-status">未同步</div>'
  + '</div>';

function injectSyncUI() {
  if (!SYNC_ENABLED) return;
  const scroll = $('#view-settings .settings-scroll');
  if (!scroll || document.getElementById('sync-group')) return;
  const groups = Array.prototype.slice.call(scroll.querySelectorAll('.settings-group'));
  const anchor = groups.find((g) => {
    const t = g.querySelector('.settings-title');
    return t && t.textContent.indexOf('关于') >= 0;
  });
  if (anchor) anchor.insertAdjacentHTML('beforebegin', SYNC_UI_HTML);
  else scroll.insertAdjacentHTML('beforeend', SYNC_UI_HTML);
}

// ---------- 多端同步（v2.0.3：直连自有服务，不再依赖 Gitee / 坚果云 / GitHub） ----------
const LS_SYNC = 'car_lx_sync';
const CARLX_SYNC_URL = CARLX_API + '/api/sync';

const syncState = {
  lastSync: 0,
  auto: true,
  lastHash: '', // v2.0.4：上一次成功上传内容的指纹，内容没变就不再 PUT
  failCount: 0, // v2.0.5：连续失败次数，用于自动同步指数退避
};

// v2.0.5：读、写分开设超时。车机走 4G/车机热点时上行（PUT）明显比下行慢，
// 以前 GET/PUT 共用 20 秒，是「上传其实已落盘、前端却判超时失败」的主要来源。
const SYNC_GET_TIMEOUT = 30000;   // 拉取远端
const SYNC_PUT_TIMEOUT = 60000;   // 上传本地
const SYNC_BACKOFF_BASE = 4000;   // 自动同步基础间隔
const SYNC_BACKOFF_MAX = 60000;   // 退避上限

function loadSync() {
  const s = loadJSON(LS_SYNC, {});
  syncState.lastSync = s.lastSync || 0;
  syncState.auto = s.auto === undefined ? true : !!s.auto;
  syncState.lastHash = typeof s.lastHash === 'string' ? s.lastHash : '';
  syncState.failCount = 0;
  if ($('#sync-auto')) $('#sync-auto').checked = syncState.auto;
  renderSyncUI();
}
function saveSync() {
  saveJSON(LS_SYNC, { lastSync: syncState.lastSync, auto: syncState.auto, lastHash: syncState.lastHash || '' });
}

// 自动同步的下一次间隔：成功即回到基础间隔，失败按 4/8/16/32/60 秒退避
function nextSyncDelay() {
  if (syncState.failCount <= 0) return SYNC_BACKOFF_BASE;
  const d = SYNC_BACKOFF_BASE * Math.pow(2, syncState.failCount);
  return Math.min(d, SYNC_BACKOFF_MAX);
}

// 跨设备稳定标识：统一复用 songKey（source + songmid/id/hash/songId，缺失回退内容指纹）
function stableId(song) {
  return songKey(song);
}
// v2.0.4：上传时把 songmid / hash / songId 一并带上。
// 以前只带 id，本地歌有 songmid 而云端记录没有，两端算出的键不同，
// 同一条歌会以「本机 songmid 版 + 云端 id 版」两条并存，跨端同步永远对不上。
function toSyncSong(song) {
  const meta = song.meta || {};
  return {
    name: song.name || '', singer: song.singer || '', albumName: song.albumName || '',
    id: song.id != null ? song.id : '',
    songmid: song.songmid != null ? song.songmid : '',
    hash: song.hash != null ? song.hash : '',
    songId: song.songId != null ? song.songId : '',
    source: song.source || 'kw', interval: song.interval || '',
    meta: { picture: meta.picture || meta.pic || song.pic || '' },
  };
}
// 同步回来的歌曲重新挂载本地音源（scriptId 因加载顺序而异，需本地重匹配）
function attachSource(song) {
  const src = enabledSources().find((x) => x.platform === song.source && x.actions.includes('musicUrl'));
  if (src) { song.__sourceKey = src.key; song.__scriptId = src.scriptId; song.__sourceName = src.name; }
  song._uid = uid();
}
function fromSyncSong(s) {
  const song = {
    name: s.name, singer: s.singer, albumName: s.albumName, id: s.id,
    songmid: s.songmid || '', hash: s.hash || '', songId: s.songId || '',
    source: s.source, interval: s.interval, meta: s.meta || {},
  };
  attachSource(song);
  return song;
}

// v2.0.4：清掉本地已存在的重复项（旧版本判重缺陷留下的脏数据）；返回是否有改动
function dedupeById(list) {
  if (!Array.isArray(list) || list.length < 2) return list || [];
  const seen = new Set();
  const out = [];
  list.forEach((s) => {
    const k = stableId(s);
    if (k && seen.has(k)) return;
    if (k) seen.add(k);
    out.push(s);
  });
  return out;
}
function dedupeLocal() {
  let changed = false;
  if (Array.isArray(state.favorites)) {
    const fav = dedupeById(state.favorites);
    if (fav.length !== state.favorites.length) { state.favorites = fav; changed = true; }
  }
  Object.keys(state.playlists || {}).forEach((id) => {
    const pl = state.playlists[id];
    if (!pl || !Array.isArray(pl.songs)) return;
    const songs = dedupeById(pl.songs);
    if (songs.length !== pl.songs.length) { pl.songs = songs; changed = true; }
  });
  return changed;
}

function buildSyncData() {
  const playlists = {};
  Object.keys(state.playlists).forEach((id) => {
    playlists[id] = { name: state.playlists[id].name, songs: (state.playlists[id].songs || []).map(toSyncSong) };
  });
  return { v: 1, updatedAt: Date.now(), favorites: state.favorites.map(toSyncSong), playlists: playlists };
}

// ---------- 统一读写远端（自有服务，token 内置在包里） ----------
async function readRemote() {
  const d = await httpJson('GET', CARLX_SYNC_URL, { 'X-Carlx-Token': CARLX_TOKEN }, '', SYNC_GET_TIMEOUT);
  if (!d || !d.ok) {
    const code = d ? d.statusCode : 0;
    if (code === 404 || code === 0) return null; // 云端还没有数据
    throw new Error((d && d.error) || ('HTTP ' + code));
  }
  try { return d.body ? JSON.parse(d.body) : null; } catch (e) { return null; }
}

async function writeRemote(content) {
  const d = await httpJson('PUT', CARLX_SYNC_URL, {
    'Content-Type': 'application/json', 'X-Carlx-Token': CARLX_TOKEN,
  }, content, SYNC_PUT_TIMEOUT);
  const j = parseJsonBody(d) || {};
  if (!d || !d.ok) throw new Error((d && d.error) || ('HTTP ' + (d ? d.statusCode : 0)));
  if (j.ok === false) throw new Error(j.error || '上传失败');
}

function syncConfigured() {
  return true; // v2.0.3：服务地址与 token 已内置，无需配置
}

// v2.0.4：内容指纹（用于判断「本地数据和上次上传的是否完全一致」）
function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(16) + ':' + str.length;
}
// 只对实际数据算指纹，排除每次都会变的 updatedAt
function syncContentHash() {
  const d = buildSyncData();
  return hash32(JSON.stringify({ v: d.v, favorites: d.favorites, playlists: d.playlists }));
}

// 合并远端数据（增量 union，按稳定 id 去重；不传播删除，避免误删）
function mergeRemote(remote) {
  if (!remote || !Array.isArray(remote.favorites)) return;
  dedupeLocal(); // v2.0.4：先把本地历史重复项清掉，再合并远端
  const favIds = new Set(state.favorites.map(stableId));
  (remote.favorites || []).forEach((s) => {
    if (s && !favIds.has(stableId(s))) { state.favorites.push(fromSyncSong(s)); favIds.add(stableId(s)); }
  });
  Object.keys(remote.playlists || {}).forEach((rid) => {
    const rp = remote.playlists[rid];
    if (!rp || !rp.name) return;
    let localId = null;
    for (const lid in state.playlists) { if (state.playlists[lid].name === rp.name) { localId = lid; break; } }
    if (!localId) { localId = 'pl_' + uid(); state.playlists[localId] = { name: rp.name, songs: [] }; }
    const ids = new Set((state.playlists[localId].songs || []).map(stableId));
    (rp.songs || []).forEach((s) => {
      if (s && !ids.has(stableId(s))) { state.playlists[localId].songs.push(fromSyncSong(s)); ids.add(stableId(s)); }
    });
  });
  saveData();
}

async function syncNow(manual) {
  if (!SYNC_ENABLED) return;  // 公网网页版不提供同步能力
  if (syncRunning) return;    // 并发锁：避免自动同步自激成死循环
  if ($('#sync-auto')) syncState.auto = $('#sync-auto').checked;
  saveSync();
  const statusEl = $('#sync-status');
  syncRunning = true;
  autoSyncMuted = true;
  if (statusEl) statusEl.textContent = '同步中…';
  try {
    const remote = await readRemote();
    if (remote) mergeRemote(remote);
    else if (dedupeLocal()) saveData(); // 云端还没有数据时也要清一次本地重复
    const data = buildSyncData();
    const content = JSON.stringify(data);
    // v2.0.4：内容与上次成功上传的一致就不再 PUT。
    // 以前自动同步每 4 秒无脑上传一次，数据膨胀后单次请求 20 秒级超时，越传越慢形成雪崩。
    const hash = syncContentHash();
    if (hash === syncState.lastHash) {
      syncState.lastSync = Date.now();
      syncState.failCount = 0;
      saveSync();
      renderSyncUI();
      if (manual) toast('已是最新，无需上传');
      return;
    }
    try {
      await writeRemote(content);
    } catch (putErr) {
      // v2.0.5：PUT 超时/中断不等于没写进去。回读一次核对 updatedAt，
      // 云端已经是本次内容就按成功处理，不再给用户报「同步失败」。
      const landed = await confirmRemoteWritten(data.updatedAt);
      if (!landed) throw putErr;
      diagLog('SYNC', 'PUT 报错但回读确认已落盘：' + (putErr && putErr.message ? putErr.message : putErr));
    }
    syncState.lastHash = hash;
    syncState.lastSync = Date.now();
    syncState.failCount = 0;
    saveSync();
    renderSyncUI();
    renderPlaylists();
    if (manual) toast('同步完成');
  } catch (e) {
    syncState.failCount = Math.min(syncState.failCount + 1, 5);
    if (statusEl) statusEl.textContent = '同步失败：' + (e && e.message ? e.message : e)
      + '（' + Math.round(nextSyncDelay() / 1000) + ' 秒后自动重试）';
    if (manual) toast('同步失败：' + (e && e.message ? e.message : e));
  } finally {
    syncRunning = false;
    autoSyncMuted = false;
    // 只在失败时按退避间隔重排；成功则等下一次数据变化（saveData）再触发，
    // 避免后台变成「每 4 秒一轮 GET」的常驻轮询。
    if (syncState.auto && syncState.failCount > 0) scheduleAutoSync();
  }
}

// v2.0.5：回读确认——云端记录的 updatedAt 不早于本次提交时间，说明写入已经生效
async function confirmRemoteWritten(localUpdatedAt) {
  try {
    const remote = await readRemote();
    if (!remote || !remote.updatedAt) return false;
    return Number(remote.updatedAt) >= Number(localUpdatedAt) - 2000;
  } catch (e) {
    return false;
  }
}

function renderSyncUI() {
  if (!SYNC_ENABLED) return; // 公网网页版不提供同步能力
  const el = $('#sync-status');
  if (el) {
    el.textContent = syncState.lastSync
      ? '上次同步 ' + new Date(syncState.lastSync).toLocaleString()
      : '未同步，点「立即同步」上传本机数据';
  }
  const sv = $('#sync-service');
  if (sv && !sv.dataset.checked) {
    sv.dataset.checked = '1';
    sv.textContent = '检测中…';
    httpJson('GET', CARLX_API + '/api/health', {}, '', 8000).then((d) => {
      sv.textContent = (d && d.statusCode === 200) ? '正常 · ' + CARLX_API : '不可用（检查车机网络）';
    }).catch(() => { sv.textContent = '不可用（检查车机网络）'; });
  }
}

let syncTimer = null;
function scheduleAutoSync() {
  if (!syncState.auto || !syncConfigured()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(false), nextSyncDelay());
}

function renderPlaylists() {
  const c = $('#playlists-container');
  c.innerHTML = '';

  // 收藏卡
  const favCard = document.createElement('div');
  favCard.className = 'pl-card';
  favCard.innerHTML =
    '<div class="pl-name">❤️ 我的收藏</div>' +
    '<div class="pl-count">' + state.favorites.length + ' 首</div>';
  const favActions = document.createElement('div');
  favActions.className = 'pl-actions';
  const favOpen = document.createElement('button');
  favOpen.textContent = '查看';
  favOpen.addEventListener('click', () => openPlaylistDetail('__fav__'));
  const favExport = document.createElement('button');
  favExport.textContent = '导出';
  favExport.addEventListener('click', () => exportPlaylist('__fav__'));
  favActions.appendChild(favOpen);
  favActions.appendChild(favExport);
  favCard.appendChild(favActions);
  c.appendChild(favCard);

  Object.keys(state.playlists).forEach((id) => {
    const pl = state.playlists[id];
    const card = document.createElement('div');
    card.className = 'pl-card';
    card.innerHTML =
      '<div class="pl-name">📋 ' + escapeHtml(pl.name) + '</div>' +
      '<div class="pl-count">' + (pl.songs ? pl.songs.length : 0) + ' 首</div>';
    const acts = document.createElement('div');
    acts.className = 'pl-actions';
    const open = document.createElement('button');
    open.textContent = '查看';
    open.addEventListener('click', () => openPlaylistDetail(id));
    const exportBtn = document.createElement('button');
    exportBtn.textContent = '导出';
    exportBtn.addEventListener('click', () => exportPlaylist(id));
    const rename = document.createElement('button');
    rename.textContent = '改名';
    rename.addEventListener('click', () => renamePlaylist(id));
    const del = document.createElement('button');
    del.textContent = '删除';
    del.style.background = 'rgba(239,68,68,.15)';
    del.addEventListener('click', () => deletePlaylist(id));
    acts.appendChild(open);
    acts.appendChild(exportBtn);
    acts.appendChild(rename);
    acts.appendChild(del);
    card.appendChild(acts);
    c.appendChild(card);
  });
}

function newPlaylist() {
  const name = prompt('请输入列表名称：', '我的歌单 ' + (Object.keys(state.playlists).length + 1));
  if (!name || !name.trim()) return;
  const id = 'pl_' + uid();
  state.playlists[id] = { name: name.trim(), songs: [] };
  saveData();
  renderPlaylists();
  toast('已创建「' + name.trim() + '」');
}

function renamePlaylist(id) {
  const pl = state.playlists[id];
  const name = prompt('新的列表名称：', pl.name);
  if (!name || !name.trim()) return;
  pl.name = name.trim();
  saveData();
  renderPlaylists();
}

function deletePlaylist(id) {
  const pl = state.playlists[id];
  if (!confirm('确定删除列表「' + pl.name + '」？')) return;
  delete state.playlists[id];
  saveData();
  renderPlaylists();
}

function openPlaylistDetail(id) {
  const isFav = id === '__fav__';
  const title = isFav ? '我的收藏' : (state.playlists[id] ? state.playlists[id].name : '');
  const songs = getListSongs(id);

  // 先切视图，再写标题：switchView 会重置 #view-title，顺序反了标题就会被覆盖
  switchView('playlists');
  const titleEl = $('#view-title');
  if (titleEl) titleEl.textContent = title;
  state.detailId = id;

  const c = $('#playlists-container');
  c.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'pl-detail-head';
  const back = document.createElement('button');
  back.className = 'back-btn';
  back.textContent = '‹';
  back.addEventListener('click', () => {
    state.detailId = null;
    if (titleEl) titleEl.textContent = '我的列表';
    renderPlaylists();
  });
  const t = document.createElement('div');
  t.className = 'pl-detail-title';
  t.textContent = title + '（' + songs.length + '）';
  const playAll = document.createElement('button');
  playAll.className = 'primary';
  playAll.style.minHeight = '60px';
  playAll.textContent = '播放全部';
  playAll.addEventListener('click', () => { if (songs.length) playQueue(songs, 0); });
  const exportBtn = document.createElement('button');
  exportBtn.className = 'ghost';
  exportBtn.style.minHeight = '60px';
  exportBtn.textContent = '导出';
  exportBtn.addEventListener('click', () => exportPlaylist(id));
  head.appendChild(back);
  head.appendChild(t);
  head.appendChild(exportBtn);
  head.appendChild(playAll);
  c.appendChild(head);

  const list = document.createElement('div');
  list.className = 'list';
  if (songs.length === 0) {
    list.innerHTML = '<div class="loading">列表还没有歌曲：在「搜索」结果行点「＋」，或播放页点「加入列表」即可加入</div>';
  } else {
    songs.forEach((song, i) => {
      const row = songRow(song);
      // 替换操作按钮：上移/下移/移除
      const acts = row.querySelector('.row-actions');
      acts.innerHTML = '';
      const up = document.createElement('button');
      up.textContent = '↑';
      up.title = '上移';
      up.addEventListener('click', () => moveSongInList(id, i, -1));
      const down = document.createElement('button');
      down.textContent = '↓';
      down.title = '下移';
      down.addEventListener('click', () => moveSongInList(id, i, 1));
      const rm = document.createElement('button');
      rm.textContent = '✕';
      rm.title = '从列表移除';
      rm.addEventListener('click', () => removeSongFromList(id, i));
      acts.appendChild(up);
      acts.appendChild(down);
      acts.appendChild(rm);
      list.appendChild(row);
    });
  }
  c.appendChild(list);
}

function moveSongInList(id, i, dir) {
  const songs = getListSongs(id);
  const j = i + dir;
  if (j < 0 || j >= songs.length) return;
  const tmp = songs[i];
  songs[i] = songs[j];
  songs[j] = tmp;
  saveData();
  openPlaylistDetail(id);
}

function removeSongFromList(id, i) {
  const songs = getListSongs(id);
  songs.splice(i, 1);
  saveData();
  openPlaylistDetail(id);
}

function getListSongs(id) {
  if (id === '__fav__') return state.favorites;
  const pl = state.playlists[id];
  if (!pl) return [];
  if (!Array.isArray(pl.songs)) pl.songs = [];
  return pl.songs;
}

// 加歌成功后刷新计数：列表首页卡片 + 当前列表详情
function refreshPlaylistCounts() {
  renderPlaylists();
  if (state.view === 'playlists' && state.detailId && state.playlists[state.detailId]) {
    openPlaylistDetail(state.detailId);
  }
}

// 把一首歌加入指定列表；返回是否真正加入
function addSongToPlaylist(listId, song) {
  const pl = state.playlists[listId];
  if (!pl || !song) return false;
  if (!Array.isArray(pl.songs)) pl.songs = [];
  const key = songKey(song);
  if (pl.songs.some((s) => songKey(s) === key)) return false;
  pl.songs.push(song);
  saveData();
  return true;
}

// 加入收藏；返回是否真正加入
function addSongToFavorites(song) {
  if (!song) return false;
  const key = songKey(song);
  if (state.favorites.some((s) => songKey(s) === key)) return false;
  state.favorites.unshift(song);
  saveData();
  return true;
}

// 添加到列表弹层
function openAddToModal(song) {
  state.modalTarget = song;
  const body = $('#modal-body');
  body.innerHTML = '';

  const mkOpt = (label, sel) => {
    const b = document.createElement('button');
    b.className = 'modal-option' + (sel ? ' sel' : '');
    b.textContent = label;
    return b;
  };

  // 我的收藏
  const favOpt = mkOpt('❤️ 我的收藏');
  favOpt.addEventListener('click', () => {
    if (addSongToFavorites(song)) {
      toast('已加入「我的收藏」');
      refreshPlaylistCounts();
    } else {
      toast('该歌曲已在列表中');
    }
    closeModal();
  });
  body.appendChild(favOpt);

  // 已有列表
  Object.keys(state.playlists).forEach((id) => {
    const pl = state.playlists[id];
    const opt = mkOpt('📋 ' + pl.name);
    opt.addEventListener('click', () => {
      if (addSongToPlaylist(id, song)) {
        toast('已加入「' + pl.name + '」');
        refreshPlaylistCounts();
      } else {
        toast('该歌曲已在列表中');
      }
      closeModal();
    });
    body.appendChild(opt);
  });

  // 新建列表后直接加入（不再需要先去「我的列表」创建）
  const createOpt = mkOpt('＋ 新建列表并加入');
  createOpt.classList.add('modal-create');
  createOpt.addEventListener('click', () => {
    const def = '我的歌单 ' + (Object.keys(state.playlists).length + 1);
    const name = prompt('请输入新列表名称：', def);
    if (!name || !name.trim()) return; // 取消则留在弹层
    const listName = name.trim();
    const id = 'pl_' + uid();
    state.playlists[id] = { name: listName, songs: [] };
    const ok = addSongToPlaylist(id, song);
    saveData();
    toast(ok ? '已加入「' + listName + '」' : '该歌曲已在列表中');
    refreshPlaylistCounts();
    closeModal();
  });
  body.appendChild(createOpt);

  if (Object.keys(state.playlists).length === 0) {
    const empty = document.createElement('div');
    empty.className = 'loading';
    empty.textContent = '暂无自定义列表，可直接点上方「新建列表并加入」';
    body.appendChild(empty);
  }

  $('#modal').classList.remove('hidden');
}

function closeModal() {
  $('#modal').classList.add('hidden');
  state.modalTarget = null;
}

// =====================================================================
// 音源测速（v2.0.3）：并发实测每个音源的搜索延迟，自动启用在线的低延迟音源
// =====================================================================
const LS_SPEED = 'car_lx_speed';
const SPEED_TIMEOUT = 8000;   // 单个音源测速超时
const SPEED_GOOD = 3000;      // 显示为「快」的阈值
const SPEED_MAX_KEEP = 5000;  // 绝对上限：比这更慢的就不启用了
let speedState = loadJSON(LS_SPEED, { at: 0, items: {} });
let speedRunning = false;

function setSpeedStatus(t) {
  const el = $('#src-speed-status');
  if (el) el.textContent = t;
}

function speedTestTargets() {
  const out = [];
  LX.getScripts().forEach((sc) => {
    const src = LX.getSourceList().find((s) => s.scriptId === sc.id && searchActionOf(s));
    if (src) out.push({ sc: sc, src: src });
  });
  return out;
}

async function measureOneSource(src) {
  const t0 = Date.now();
  try {
    const raw = await Promise.race([
      LX.invokeRequest(src.scriptId, src.platform, searchActionOf(src), {
        keyword: '晴天', text: '晴天', key: '晴天', search: '晴天', page: 1, limit: 3, type: 'music',
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('超时')), SPEED_TIMEOUT)),
    ]);
    const list = normalizeSearchList(raw) || [];
    return { ms: Date.now() - t0, ok: list.length > 0 };
  } catch (e) {
    return { ms: -1, ok: false, error: (e && e.message) || String(e) };
  }
}

// 按测速结果重算启用列表：可用且延迟合格的启用，失败或过慢的关掉；
// 没参与测速（例如不支持搜索）的音源保持原状态，不误伤。
function applySpeedResult(items) {
  const okIds = Object.keys(items).filter((k) => items[k].ok);
  if (!okIds.length) return false;
  const times = okIds.map((k) => items[k].ms);
  const best = Math.min.apply(null, times);
  const threshold = Math.min(Math.max(best * 2, 2500), SPEED_MAX_KEEP);
  const tested = new Set(Object.keys(items).map(String));
  const next = new Set();
  LX.getScripts().forEach((sc) => {
    const key = String(sc.id);
    if (!tested.has(key)) { if (isScriptEnabled(sc.id)) next.add(sc.id); return; }
    const it = items[key];
    if (it && it.ok && it.ms <= threshold) next.add(sc.id);
  });
  if (!next.size) return false; // 一个都不剩就保持原样，避免「全关」导致没声音
  state.enabledScriptIds = next;
  saveSettings();
  return true;
}

async function testSourceSpeed(silent) {
  if (speedRunning) return null;
  const targets = speedTestTargets();
  if (!targets.length) { setSpeedStatus('没有可测速的音源'); return null; }
  speedRunning = true;
  setSpeedStatus('测速中…');
  const items = {};
  await Promise.all(targets.map(async (t) => { items[t.sc.id] = await measureOneSource(t.src); }));
  speedState = { at: Date.now(), items: items };
  saveJSON(LS_SPEED, speedState);
  smartRankApplySpeed(items);   // v3.0.0：测速结果同步更新「搜索优选榜」
  speedRunning = false;
  // v2.0.6：测速结果只作参考展示，不再自动关闭音源。
  // 旧逻辑按「最快源×2」的阈值自动关源，车机弱网下会把一批本可用的源关掉；
  // 关键词无结果时又会把「接口通但暂无结果」误判成源失效，越测越少，
  // 最终表现为「全部音源测速失败，保持原有设置」，用户彻底搜不到歌。
  // 音源开关始终交还给用户手动决定。
  renderSourceSettings();
  const okIds = Object.keys(items).filter((k) => items[k].ok);
  const best = okIds.length ? Math.min.apply(null, okIds.map((k) => items[k].ms)) : 0;
  const summary = okIds.length
    ? ('已测 ' + Object.keys(items).length + ' 个 · 可用 ' + okIds.length + ' 个 · 最快 ' + best + 'ms · 未改动音源开关')
    : '全部音源测速失败（多为第三方接口失效，不影响自建源）· 未改动音源开关';
  setSpeedStatus(summary);
  diagLog('SRC', '测速：' + summary);
  if (!silent) toast(summary);
  return items;
}

// =====================================================================
// 设置视图
// =====================================================================
function renderSourceSettings() {
  const c = $('#source-list');
  c.innerHTML = '';
  const scripts = LX.getScripts();
  scripts.forEach((sc) => {
    const srcs = LX.getSourceList().filter((s) => s.scriptId === sc.id);
    if (srcs.length === 0) return;
    const row = document.createElement('div');
    row.className = 'src-row';

    const name = document.createElement('div');
    name.className = 'src-name';
    const platformNames = srcs.map((s) => s.name).join(' · ');
    name.textContent = sc.name.replace(/\.js$/, '');
    const tag = document.createElement('div');
    tag.className = 'src-tag';
    tag.textContent = platformNames;

    const sw = document.createElement('label');
    sw.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isScriptEnabled(sc.id);
    cb.addEventListener('change', () => {
      if (!state.enabledScriptIds) state.enabledScriptIds = new Set(scripts.map((x) => x.id));
      if (cb.checked) state.enabledScriptIds.add(sc.id);
      else state.enabledScriptIds.delete(sc.id);
      saveSettings();
    });
    const slider = document.createElement('span');
    slider.className = 'slider';
    sw.appendChild(cb);
    sw.appendChild(slider);

    row.appendChild(name);
    row.appendChild(tag);
    row.appendChild(sw);
    // v2.0.3：测速结果直接标在音源行上，一眼看出哪个快、哪个挂
    const hit = speedState && speedState.items ? speedState.items[String(sc.id)] : null;
    if (hit) {
      const lat = document.createElement('div');
      lat.className = 'src-lat' + (hit.ok ? (hit.ms <= SPEED_GOOD ? ' good' : '') : ' bad');
      lat.textContent = hit.ok ? hit.ms + 'ms' : '失败';
      row.appendChild(lat);
    }
    c.appendChild(row);
  });
}

function setQualityUI(q) {
  $$('#quality-seg button').forEach((b) => b.classList.toggle('active', b.dataset.q === q));
}

// =====================================================================
// 队列持久化（v2.0.3：始终记住进度，不再提供开关）
// =====================================================================
function persistQueue() {
  saveJSON('car_lx_queue', {
    queue: state.queue,
    index: state.currentIndex,
    time: audio.currentTime || 0,
  });
}

function restoreQueue() {
  const q = loadJSON('car_lx_queue', null);
  if (!q || !Array.isArray(q.queue) || q.queue.length === 0) return;
  state.queue = q.queue;
  state.currentIndex = q.index >= 0 && q.index < q.queue.length ? q.index : 0;
  const song = state.queue[state.currentIndex];
  if (song) {
    updateNowBar(song);
    markPlayingRow();
    if (typeof q.time === 'number' && q.time > 0) {
      state.pendingSeek = q.time;
      $('#np-cur').textContent = fmtTime(q.time);
    }
    // 不自动播放（浏览器策略），等待用户点击播放
    loadArt(song);
    loadLyric(song);
  }
}

// =====================================================================
// 时钟
// =====================================================================
function initClock() {
  const tick = () => {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    $('#clock').textContent = hh + ':' + mm;
  };
  tick();
  setInterval(tick, 10000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// =====================================================================
// 视图切换
// =====================================================================
function switchView(view) {
  state.view = view;
  $$('#nav .nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.remove('active'));
  $('#view-' + view).classList.add('active');
  const titles = { search: '搜索', playlists: '我的列表', settings: '设置' };
  $('#view-title').textContent = titles[view] || '';
  // 搜索页且还没有结果时，直接展示历史区
  if (view === 'search') {
    const results = $('#search-results');
    const empty = !results || !results.querySelector('.row');
    renderSearchHistory(empty);
  }
}

// =====================================================================
// 事件绑定
// =====================================================================
function bindEvents() {
  // 导航
  $$('#nav .nav-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.detailId = null;
      switchView(b.dataset.view);
      if (b.dataset.view === 'playlists') { $('#view-title').textContent = '我的列表'; renderPlaylists(); }
      if (b.dataset.view === 'settings') renderSourceSettings();
    });
  });
  $('#btn-settings').addEventListener('click', () => switchView('settings'));

  // 主题切换（顶部快捷按钮循环三态 + 设置分段按钮）
  const THEME_ORDER = ['dark', 'light', 'auto'];
  $('#btn-theme').addEventListener('click', () => {
    const i = THEME_ORDER.indexOf(state.theme);
    applyTheme(THEME_ORDER[(i + 1) % THEME_ORDER.length], true);
  });
  $$('#theme-seg button').forEach((b) => {
    b.addEventListener('click', () => applyTheme(b.dataset.t, true));
  });
  // 位置选择（自动主题用）
  $('#city-select').addEventListener('change', (e) => {
    const name = e.target.value;
    if (name === CITY_AUTO) {
      $('#sun-info').textContent = '正在定位…';
      requestLocation((lat, lng) => {
        if (lat != null) { setPosition(lat, lng); renderCitySelect(); toast('已定位到当前位置'); }
        else { renderCitySelect(); toast('定位失败，自动主题将使用默认北京'); }
      });
    } else if (name === CITY_CUSTOM) {
      const v = prompt('输入经纬度（格式：纬度,经度，例如 39.90,116.41）');
      if (v) {
        const parts = v.split(/[,，\s]+/).map(parseFloat).filter((n) => isFinite(n));
        if (parts.length >= 2) setPosition(parts[0], parts[1]);
        else toast('格式错误');
      }
      renderCitySelect();
    } else {
      const found = findCity(name);
      if (found && found.city[1] != null) setPosition(found.city[1], found.city[2]);
    }
  });

  // 搜索
  $('#btn-search').addEventListener('click', doSearch);
  $('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
  // v2.0.4：聚焦搜索框时恢复「最近搜索」区。以前只有刚搜完才显示，
  // 切到别的页面再回来、或重启后点输入框都看不到历史，等于白存。
  $('#search-input').addEventListener('focus', () => { renderSearchHistory(true); });
  $('#search-input').addEventListener('click', () => { renderSearchHistory(true); });

  // 播放控制
  $('#btn-play').addEventListener('click', () => {
    if (audio.paused) {
      if (!audio.src && state.queue[state.currentIndex]) {
        loadAndPlay(state.queue[state.currentIndex]);
        return;
      }
      audio.play();
    } else {
      audio.pause();
    }
  });
  $('#npb-play').addEventListener('click', () => $('#btn-play').click());
  $('#btn-prev').addEventListener('click', () => nextSong(-1));
  $('#btn-next').addEventListener('click', () => nextSong(1));
  $('#npb-prev').addEventListener('click', () => nextSong(-1));
  $('#npb-next').addEventListener('click', () => nextSong(1));

  // 进度条
  const progress = $('#np-progress');
  let seeking = false;
  progress.addEventListener('pointerdown', (e) => {
    seeking = true;
    seek(e);
  });
  progress.addEventListener('pointermove', (e) => { if (seeking) seek(e); });
  progress.addEventListener('pointerup', (e) => { if (seeking) { seek(e); seeking = false; } });
  progress.addEventListener('pointerleave', () => { seeking = false; });
  function seek(e) {
    if (!audio.duration) return;
    const rect = progress.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    audio.currentTime = ratio * audio.duration;
  }

  // 音量
  $('#volume-slider').addEventListener('input', (e) => {
    state.volume = parseInt(e.target.value, 10);
    audio.volume = state.volume / 100;
    saveSettings();
  });

  // 音质
  $$('#quality-seg button').forEach((b) => {
    b.addEventListener('click', () => {
      state.quality = b.dataset.q;
      setQualityUI(state.quality);
      saveSettings();
      toast('音质已切换为 ' + b.textContent);
    });
  });

  // 音源全部启用/关闭
  $('#btn-sources-all').addEventListener('click', () => {
    state.enabledScriptIds = null;
    saveSettings();
    renderSourceSettings();
    toast('已全部启用');
  });
  $('#btn-sources-none').addEventListener('click', () => {
    state.enabledScriptIds = new Set(); // 空集合 = 全部关闭
    saveSettings();
    renderSourceSettings();
    toast('已全部关闭');
  });

  // 清空数据
  $('#btn-clear-data').addEventListener('click', () => {
    if (!confirm('确定清空所有本地数据（列表、收藏、播放记录）？')) return;
    localStorage.removeItem(LS_DATA);
    localStorage.removeItem('car_lx_queue');
    state.playlists = {};
    state.favorites = [];
    state.queue = [];
    state.currentIndex = -1;
    renderPlaylists();
    toast('已清空');
  });

  // 新建列表
  $('#btn-new-list').addEventListener('click', newPlaylist);

  // 网络自检（v2.0.3：代理已移除）
  $('#btn-net-diag').addEventListener('click', () => { netDiag(); });
  const btnDeepDiag = $('#btn-deep-diag');
  if (btnDeepDiag) btnDeepDiag.addEventListener('click', () => { deepNetDiag(); });
  const btnPlayDiag = $('#btn-play-diag');
  if (btnPlayDiag) btnPlayDiag.addEventListener('click', () => { playDiag(); });
  const btnDiagCopy = $('#btn-diag-copy');
  if (btnDiagCopy) btnDiagCopy.addEventListener('click', () => { diagCopy(); });
  const btnDiagSave = $('#btn-diag-save');
  if (btnDiagSave) btnDiagSave.addEventListener('click', () => { diagSave(); });
  const btnDiagUpload = $('#btn-diag-upload');
  if (btnDiagUpload) btnDiagUpload.addEventListener('click', () => { diagUpload(false); });
  diagLog('BOOT', 'v' + APP_VERSION + ' 启动 / 原生桥 ' + (window.NativeBridge ? '可用' : '无') + ' / 在线 ' + (navigator.onLine ? '是' : '否'));

  // 音源测速（v2.0.3）：手动按钮 + 启动后自动跑一次
  const btnSpeed = $('#btn-source-speed');
  if (btnSpeed) btnSpeed.addEventListener('click', () => { testSourceSpeed(false); });
  if (speedState && speedState.at) {
    setSpeedStatus('上次测速 ' + new Date(speedState.at).toLocaleString());
  }
  setTimeout(() => { testSourceSpeed(true); }, 6000);

  // 多端同步
  if (SYNC_ENABLED) {
    $('#btn-sync-now').addEventListener('click', () => syncNow(true));
    $('#btn-sync-unbind').addEventListener('click', () => {
      if (!confirm('清除本机同步记录？云端数据不受影响。')) return;
      syncState.lastSync = 0;
      saveSync();
      renderSyncUI();
      toast('已清除同步记录');
    });
    $('#sync-auto').addEventListener('change', (e) => {
      syncState.auto = e.target.checked;
      saveSync();
      if (syncState.auto) {
        scheduleAutoSync();
        // 重新开启时立刻按上次同步时间刷新文案，避免残留「自动同步已关闭」
        renderSyncUI();
        toast('已开启自动同步');
      } else {
        // v2.0.3 修复：关闭时立即取消已排队的自动同步，避免关掉后仍触发一次上传
        clearTimeout(syncTimer);
        const st = $('#sync-status');
        if (st) st.textContent = '自动同步已关闭（可手动点「立即同步」）';
        toast('已关闭自动同步');
      }
    });
  }

  // 歌词 / 全屏播放页
  $('#btn-lyrics').addEventListener('click', toggleNowPlaying);
  $('#np-close').addEventListener('click', toggleNowPlaying);
  $('#np-art').addEventListener('click', toggleNowPlaying);

  // 全屏播放页大进度条拖动
  const bigBar = $('#npb-progress');
  if (bigBar) {
    let bigSeeking = false;
    const bigSeek = (e) => {
      if (!audio.duration) return;
      const rect = bigBar.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      audio.currentTime = ratio * audio.duration;
      setBigProgress(ratio * 100);
    };
    bigBar.addEventListener('pointerdown', (e) => {
      bigSeeking = true;
      try { bigBar.setPointerCapture(e.pointerId); } catch (err) { /* 老内核忽略 */ }
      bigSeek(e);
    });
    bigBar.addEventListener('pointermove', (e) => { if (bigSeeking) bigSeek(e); });
    bigBar.addEventListener('pointerup', (e) => { if (bigSeeking) { bigSeek(e); bigSeeking = false; } });
    bigBar.addEventListener('pointercancel', () => { bigSeeking = false; });
  }

  // 播放模式（顺序 → 单曲 → 随机）
  const modeBtn = $('#npb-mode');
  if (modeBtn) {
    modeBtn.addEventListener('click', () => {
      state.playMode = state.playMode === 'order' ? 'single' : (state.playMode === 'single' ? 'shuffle' : 'order');
      saveSettings();
      updatePlayModeUI();
      const label = { order: '列表循环', single: '单曲循环', shuffle: '随机播放' }[state.playMode];
      toast('播放模式：' + label);
    });
  }

  // 全屏收藏
  const favBtn = $('#npb-fav');
  if (favBtn) {
    favBtn.addEventListener('click', () => {
      const song = state.queue[state.currentIndex];
      if (!song) { toast('当前没有播放歌曲'); return; }
      if (addSongToFavorites(song)) {
        toast('已加入「我的收藏」');
        refreshPlaylistCounts();
      } else {
        toast('该歌曲已在列表中');
      }
      updateFavUI(song);
    });
  }

  // 全屏加入列表
  const addBtnBig = $('#npb-add');
  if (addBtnBig) {
    addBtnBig.addEventListener('click', () => {
      const song = state.queue[state.currentIndex];
      if (!song) { toast('当前没有播放歌曲'); return; }
      openAddToModal(song);
    });
  }

  // 歌词区：手动滚动期间不自动居中，松手后停在原位
  const lyricBox = $('#np-lyrics');
  if (lyricBox) {
    ['wheel', 'touchmove', 'pointerdown'].forEach((ev) => {
      lyricBox.addEventListener(ev, markLyricManualScroll, { passive: true });
    });
  }

  // 搜索历史：清空
  const hClear = $('#history-clear');
  if (hClear) {
    hClear.addEventListener('click', () => {
      clearSearchHistory();
    });
  }

  // 检查更新
  const chkBtn = $('#btn-check-update');
  if (chkBtn) chkBtn.addEventListener('click', () => checkUpdate(false));
  const doUpd = $('#btn-do-update');
  if (doUpd) {
    doUpd.addEventListener('click', () => downloadAndInstall());
  }

  // v2.0.7：音频路由选择（车机连不上 CDN 时手动切反代）
  const routeSel = $('#sel-audio-route');
  if (routeSel) {
    routeSel.value = audioRouteMode();
    const desc = $('#audio-route-desc');
    const setDesc = (v) => {
      if (!desc) return;
      desc.textContent = v === 'proxy'
        ? '全部音频经自有服务转发：能绕过车机 DNS/证书/CND 限制，但多一跳，首次播放稍慢。'
        : v === 'direct'
          ? '直接连音乐站 CDN：速度最快，但车机连不上 CDN 时会提示音频网络错误。'
          : '自动：自建源走反代，其他音源走直链，一路失败自动换另一路。';
    };
    setDesc(routeSel.value);
    routeSel.addEventListener('change', () => {
      saveJSON(LS_AUDIO_ROUTE, routeSel.value);
      setDesc(routeSel.value);
      toast('音频路由已切换：' + routeSel.options[routeSel.selectedIndex].text);
    });
  }

  // 弹层
  $('#modal-cancel').addEventListener('click', closeModal);
  $('.modal-mask').addEventListener('click', closeModal);

  // 音频事件
  audio.addEventListener('play', () => setPlayingUI(true));
  audio.addEventListener('pause', () => setPlayingUI(false));
  audio.addEventListener('ended', onAudioEnded);
  // v2.0.7：播放期错误按 MEDIA_ERR_* 细分（loadAudioUrl 已处理首帧加载错误，
  // 这里兜住播放中途掉流的情况，例如车机在网络切换时 CDN 连接被断）
  audio.addEventListener('error', () => {
    const info = mediaErrorInfo(audio, audio.currentSrc || audio.src);
    diagLog('PLAY', '播放中断 ' + info.stage + '：' + info.detail);
    toast(playErrorText(info.stage, info.detail), 6000);
    $('#btn-play').textContent = '▶';
    setPlayingUI(false);
  });
  audio.addEventListener('timeupdate', () => {
    const cur = audio.currentTime;
    const dur = audio.duration;
    $('#np-cur').textContent = fmtTime(cur);
    if (dur) {
      const pct = (cur / dur) * 100;
      $('#np-progress-fill').style.width = pct + '%';
      $('#np-progress-knob').style.left = pct + '%';
      // v2.0 全屏播放页大进度条同步
      const curBig = $('#np-cur-big');
      if (curBig) curBig.textContent = fmtTime(cur);
      setBigProgress(pct);
    }
    syncLyric(cur);
  });
  audio.addEventListener('loadedmetadata', () => {
    const dur = audio.duration;
    $('#np-dur').textContent = fmtTime(dur);
    const durBig = $('#np-dur-big');
    if (durBig) durBig.textContent = fmtTime(dur);
  });

  // 关闭前保存进度
  window.addEventListener('beforeunload', () => persistQueue());
}

function toggleNowPlaying() {
  state.nowPlayingOpen = !state.nowPlayingOpen;
  const np = $('#nowplaying');
  if (np) np.classList.toggle('hidden', !state.nowPlayingOpen);
  $('#btn-lyrics').classList.toggle('active', state.nowPlayingOpen);
  if (!state.nowPlayingOpen) return;

  const song = state.queue[state.currentIndex];
  if (!song) return;
  updateNowBar(song);
  loadArt(song);
  updatePlayModeUI();
  updateFavUI(song);
  // 播放中：唱片旋转；暂停：停住并保留角度
  if (np) np.classList.toggle('spinning', !audio.paused);

  if (lyricSongKey !== lyricCacheKey(song)) {
    loadLyric(song);
  } else {
    // 歌词已在内存里：只把视图复位到当前行
    lyricNeedsRecenter = true;
    syncLyric(audio.currentTime);
  }
}

// 播放模式按钮状态
function updatePlayModeUI() {
  const btn = $('#npb-mode');
  if (!btn) return;
  const map = {
    order: { icon: '🔁', title: '播放模式：列表循环' },
    single: { icon: '🔂', title: '播放模式：单曲循环' },
    shuffle: { icon: '🔀', title: '播放模式：随机播放' },
  };
  const cur = map[state.playMode] || map.order;
  btn.textContent = cur.icon;
  btn.title = cur.title;
  btn.setAttribute('aria-label', cur.title);
}

// 收藏按钮状态：当前曲已在收藏里则点亮
function updateFavUI(song) {
  const btn = $('#npb-fav');
  if (!btn) return;
  let on = false;
  if (song) {
    const key = songKey(song);
    on = state.favorites.some((s) => songKey(s) === key);
  }
  btn.classList.toggle('on', on);
  btn.textContent = on ? '❤️' : '🤍';
  btn.title = on ? '已收藏' : '收藏';
}

// =====================================================================
// 在线更新（网页版改 public 重新发布即生效；APK 由车机自己下载安装，无需 U 盘拷贝）
// =====================================================================
const updateState = { lastCheck: 0, info: null };

function loadUpdate() {
  const s = loadJSON(LS_UPDATE, {});
  if (s && typeof s === 'object') {
    updateState.lastCheck = typeof s.lastCheck === 'number' ? s.lastCheck : 0;
    updateState.info = s.info && typeof s.info === 'object' ? s.info : null;
  }
}

function saveUpdate() {
  saveJSON(LS_UPDATE, { lastCheck: updateState.lastCheck, info: updateState.info });
}

// 版本号 → 可比较数字：1.2.3 → 10203（语义化版本专用）
function versionCodeOf(v) {
  const parts = String(v == null ? '' : v).replace(/^v/i, '').split('.')
    .map((x) => parseInt(x, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts[0] * 10000 + parts[1] * 100 + parts[2];
}

/**
 * 版本比较（v2.0.7 修复致命 bug）
 * ---------------------------------------------------------------------
 * 旧实现：remote.versionCode ? Number(remote.versionCode) : versionCodeOf(remote.version)
 * 而清单里的 versionCode 是 Android 的整数进位号（2.0.6 → 206），
 * APP_VERSION 走的是语义化转数字（2.0.5 → 20005）。
 * 结果 206 > 20005 永远为假 —— 无论远端发什么版本，车机都显示「已是最新版本」，
 * 这就是点了在线更新却查不到 2.0.6 包的原因（用户只能 U 盘拷）。
 * 修复：一律先按语义化 version 比较；只有两边版本号缺失时才退回整数 versionCode，
 *       且整数仅在「同一种编码口径」下比较，绝不跨口径混比。
 */
function isNewerVersion(remote) {
  if (!remote) return false;
  const rv = String(remote.version || '').trim();
  const lv = String(APP_VERSION || '').trim();
  if (rv) {
    const rNum = versionCodeOf(rv);
    const lNum = versionCodeOf(lv);
    if (rNum > lNum) return true;
    if (rNum < lNum) return false;
    // 语义化相等时，若远端 versionCode 明显更大（同一口径，如 206 vs 205），也算更新
    const rc = Number(remote.versionCode);
    const lc = Number(String(APP_ANDROID_CODE || '').replace(/\D/g, ''));
    if (isFinite(rc) && isFinite(lc) && rc > 0 && lc > 0 && rc > lc) return true;
    return false;
  }
  const rc = Number(remote.versionCode);
  return isFinite(rc) && rc > 0 && rc > androidCodeOfVersion(APP_VERSION);
}

// 语义化版本 → Android 整数 code（2.0.7 → 207），用于与 manifest.versionCode 同口径比较
function androidCodeOfVersion(v) {
  const p = String(v == null ? '' : v).replace(/^v/i, '').split('.')
    .map((x) => parseInt(x, 10) || 0);
  while (p.length < 2) p.push(0);
  // major*100 + minor*10 + patch 近似（2.0.7 → 207），与工程内 versionCode 规则一致
  return p[0] * 100 + p[1] * 10 + (p[2] || 0);
}
const APP_ANDROID_CODE = androidCodeOfVersion(APP_VERSION);

// 拉取更新清单：优先自有域名（国内直连稳定，零成本），再回退 GitHub raw
// Web：同目录相对路径 → 自有域名 → raw；APK：自有域名 → raw（原生桥走绝对地址）
async function fetchUpdateManifest() {
  const inApp = !!(window.NativeBridge && window.NativeBridge.httpRequest);
  const errors = [];
  if (!inApp) {
    try {
      const r = await fetch(UPDATE_MANIFEST + '?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) {
        const body = await r.json();
        if (body && body.version) return { info: body, source: '同目录', errors: errors };
      } else {
        errors.push('同目录 HTTP ' + r.status);
      }
    } catch (e) {
      errors.push('同目录 ' + ((e && e.message) || e));
    }
  }
  // v2.0.11：并行竞速。以前串行拉两个源，各自 8s 请求 + 3s 兜底 = 最坏 22s
  // 界面只停在「正在检查…」，车机上很容易被当成「按了没反应」。现在取最先成功的那个。
  return await new Promise((resolve) => {
    let pending = UPDATE_MANIFEST_SOURCES.length;
    let settled = false;
    const errs = {};
    const done = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    UPDATE_MANIFEST_SOURCES.forEach((url, idx) => {
      const short = url.indexOf('raw.githubusercontent') >= 0 ? 'GitHub raw' : '自有服务';
      httpJson('GET', url + '?t=' + Date.now(), { 'accept': 'application/json' }, '', 8000)
        .then((d) => {
          const body = parseJsonBody(d);
          if (body && body.version) {
            done({ info: body, source: short, errors: errors.slice() });
            return;
          }
          errs[idx] = short + ' 返回内容无 version（HTTP ' + ((d && d.statusCode) || 0) + '）';
        })
        .catch((e) => {
          errs[idx] = short + ' ' + ((e && e.message) || e);
        })
        .then(() => {
          pending--;
          if (pending === 0) {
            const list = Object.keys(errs).sort().map((k) => errs[k]);
            done({ info: null, source: '', errors: errors.concat(list) });
          }
        });
    });
  });
}

function fmtDateTime(ts) {
  if (!ts) return '从未检查';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function renderUpdateUI() {
  const ver = $('#app-version');
  if (ver) ver.textContent = 'v' + APP_VERSION;
  const at = $('#update-checked-at');
  if (at) at.textContent = updateState.lastCheck ? fmtDateTime(updateState.lastCheck) : '从未检查';
  // about-txt 版本号动态渲染（v2.0.12：修复「关于」文案写死旧版本号不随版本走）
  const about = $('#about-txt');
  if (about) about.textContent = '车规级洛雪音乐 · 大屏触控版 v' + APP_VERSION;
}

// 打开 APK 下载地址：APK 内由系统浏览器/下载器接管（MainActivity.shouldOverrideUrlLoading），Web 直接新窗口
function openUpdateUrl(url) {
  if (!url) { toast('更新地址缺失'); return; }
  try {
    if (window.NativeBridge && window.NativeBridge.openUrl) {
      window.NativeBridge.openUrl(url);
      return;
    }
  } catch (e) { /* 落到下面 */ }
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 0);
}

/**
 * v2.0.7：下载并安装更新包。
 * APK 内优先走原生 DownloadManager（后台下载 + 完成后自动拉起安装器），
 * 只有原生接口缺失时才退回浏览器下载 —— 车机上没有浏览器或找不到文件的情况太常见。
 */
async function downloadAndInstall() {
  const info = updateState.info || {};
  const url = info.apkUrl || UPDATE_FALLBACK.apkUrl;
  const ver = info.version || UPDATE_FALLBACK.version;
  const prog = $('#update-progress');
  const setP = (t) => { if (prog) prog.textContent = t; };
  const name = 'CarLXMusic-' + ver + '.apk';
  setP('准备下载 ' + name + ' …');
  if (window.NativeBridge && window.NativeBridge.downloadApk) {
    try {
      window.NativeBridge.downloadApk(url, name);
      setP('下载中：' + name + '（通知栏可见，完成后自动弹出安装；若未弹出，到「文件管理 → 下载」里点该 apk）');
      diagLog('UPD', '应用内下载 ' + ver + ' → ' + url);
      return;
    } catch (e) {
      diagLog('UPD', '应用内下载失败 ' + ((e && e.message) || e));
      setP('应用内下载失败，改用浏览器：' + ((e && e.message) || e));
    }
  }
  // 兜底：交给系统浏览器/下载器
  openUpdateUrl(url);
  setP('已交给系统浏览器下载：' + url);
  diagLog('UPD', '浏览器下载 ' + ver + ' → ' + url);
}

let updateChecking = false;   // v2.0.11：防重复点击，避免并发请求互相覆盖界面文字
async function checkUpdate(silent) {
  if (updateChecking) {
    if (!silent) toast('正在检查，请稍候…');
    return;
  }
  updateChecking = true;
  const res = $('#update-result');
  const detail = $('#update-detail');
  const doBtn = $('#btn-do-update');
  const chkBtn = $('#btn-check-update');
  // v2.0.11：点击瞬间必须给出可见反馈（toast + 置灰），不能只有一行小字在变
  if (!silent) {
    toast('正在检查更新…');
    if (chkBtn) { chkBtn.disabled = true; }
  } else if (chkBtn) {
    chkBtn.disabled = true;
  }
  if (!silent && res) res.textContent = '正在检查…';
  if (detail) detail.textContent = '';

  let got = { info: null, source: '', errors: [] };
  try {
    got = await fetchUpdateManifest();
  } catch (e) {
    got = { info: null, source: '', errors: [String((e && e.message) || e)] };
  } finally {
    updateChecking = false;
    if (chkBtn) { chkBtn.disabled = false; }
  }
  const info = got.info;

  if (!info) {
    // 静默检查失败：不打扰用户，但把失败原因留在界面上，方便按提示排查
    if (res) res.textContent = silent ? '检查失败（可手动重试）' : '检查失败：网络不可用，请稍后重试';
    if (detail) detail.textContent = got.errors.length ? '失败明细：' + got.errors.join('；') : '';
    diagLog('UPD', '拉取清单失败：' + (got.errors.join('；') || '未知'));
    if (!silent) toast('检查失败：网络不可用');
    return;
  }

  updateState.lastCheck = Date.now();
  updateState.info = info;
  saveUpdate();
  renderUpdateUI();

  const newer = isNewerVersion(info);
  diagLog('UPD', '清单来源 ' + got.source + ' 远端 v' + info.version + '(code ' + info.versionCode + ')'
    + ' / 本机 v' + APP_VERSION + ' → ' + (newer ? '有更新' : '已最新'));

  if (newer) {
    if (res) {
      const changelog = String(info.changelog || '优化体验并修复已知问题').trim();
      res.textContent = '发现新版本 v' + info.version + '：' + changelog;
    }
    if (detail) {
      const sizeTxt = info.size ? ' · ' + Math.round(Number(info.size) / 1024) + ' KB' : '';
      detail.textContent = '清单来源：' + got.source + sizeTxt
        + (info.sha256 ? ' · SHA256 ' + String(info.sha256).slice(0, 12) + '…' : '');
    }
    if (doBtn) doBtn.classList.remove('hidden');
    toast('发现新版本 v' + info.version);
  } else {
    if (res) res.textContent = '已是最新版本（v' + APP_VERSION + '）';
    if (detail) {
      detail.textContent = '远端清单：v' + info.version + '(code ' + info.versionCode + ')'
        + ' · 来源 ' + got.source + (got.errors.length ? ' · 其他源失败：' + got.errors.join('；') : '');
    }
    if (doBtn) doBtn.classList.add('hidden');
    if (!silent) toast('已是最新版本 v' + APP_VERSION);
  }
}

// =====================================================================
// 启动
// =====================================================================
boot();
