'use strict';

/* =====================================================================
 * app.js — 车规级洛雪音乐播放器（大屏触控）
 * ===================================================================== */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const LS_SETTINGS = 'car_lx_settings';
const LS_DATA = 'car_lx_data';
const LS_SEARCH_HISTORY = 'car_lx_search_history';   // v2.0：搜索历史（纯 localStorage）
const LS_LYRIC_CACHE = 'car_lx_lyric_cache';         // v2.0：歌词缓存（歌手-歌名）
const LS_UPDATE = 'car_lx_update';                   // v2.0：更新检查记录

// ---------- 版本与在线更新（APK 无需重新打包，车机自己下载安装） ----------
const APP_VERSION = '2.0.1';
const APP_UA = 'CarLXMusic/2.0.1';
// 更新清单：Web 版与 index.html 同目录（public/app-update.json）
const UPDATE_MANIFEST = 'app-update.json';
// APK（file:// 环境）无法读取同级清单，走统一的代理通道拉取远端清单（免费公开仓库，零付费）
const UPDATE_MANIFEST_REMOTE = 'https://raw.githubusercontent.com/chrisaihub/car-lx-music/main/public/app-update.json';
// 远端清单候选顺序：自有域名优先（国内直连稳定、零成本），GitHub raw 兜底
const UPDATE_MANIFEST_SOURCES = ['https://carmusic.chrishub.top/app-update.json', UPDATE_MANIFEST_REMOTE];
// 兜底：清单拉不到时使用内置信息（仅用于展示与手动更新入口，不参与“发现新版”判断）
const UPDATE_FALLBACK = {
  version: '2.0.1',
  versionCode: 201,
  apkUrl: 'https://github.com/chrisaihub/car-lx-music/releases/latest/download/CarLXMusic-android.apk',
  changelog: 'v2.0.1：修复 APK 联网/搜索卡死（原生桥超时兜底、异常必回调、TLS 兼容），新增诊断日志与网络自检增强。',
};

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
function toast(msg) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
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
 * 稳定判重键：source +（songmid / id / hash / songId），都缺失时回退 _uid。
 * 全项目唯一实现，列表判重、收藏判重、多端同步合并都复用它。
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
  loadNet();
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
        catch (e) { console.error('加载音源失败', s.name, e); }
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
          console.error('加载音源失败', f, e);
        }
      }
    }
    const all = LX.getSourceList();
    state.sourceCount = all.length;
    $('#sidebar-status').textContent = `${ok} 个音源脚本 · ${all.length} 个来源已就绪`;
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
  if (typeof s.resume === 'boolean') state.resume = s.resume;
  if (s.theme) state.theme = s.theme;
  if (typeof s.lat === 'number') state.lat = s.lat;
  if (typeof s.lng === 'number') state.lng = s.lng;
  if (s.playMode === 'order' || s.playMode === 'single' || s.playMode === 'shuffle') state.playMode = s.playMode;
  if (Array.isArray(s.enabledScriptIds)) state.enabledScriptIds = new Set(s.enabledScriptIds);
  audio.volume = state.volume / 100;
  $('#volume-slider').value = state.volume;
  $('#resume-toggle').checked = state.resume;
  setQualityUI(state.quality);
  applyTheme(state.theme);
}

// ---------- 主题：夜间 / 白天 / 自动（按当地日出日落） ----------
const CITY_PRESETS = [
  ['自动定位', null, null],
  ['北京', 39.9042, 116.4074],
  ['上海', 31.2304, 121.4737],
  ['广州', 23.1291, 113.2644],
  ['深圳', 22.5431, 114.0579],
  ['成都', 30.5728, 104.0668],
  ['重庆', 29.4316, 106.9123],
  ['杭州', 30.2741, 120.1551],
  ['武汉', 30.5928, 114.3055],
  ['西安', 34.3416, 108.9398],
  ['南京', 32.0603, 118.7969],
  ['天津', 39.3434, 117.3616],
  ['苏州', 31.2989, 120.5853],
  ['长沙', 28.2282, 112.9388],
  ['郑州', 34.7466, 113.6254],
  ['青岛', 36.0671, 120.3826],
  ['沈阳', 41.8057, 123.4315],
  ['哈尔滨', 45.8038, 126.535],
  ['昆明', 25.0389, 102.7183],
  ['乌鲁木齐', 43.8256, 87.6168],
  ['拉萨', 29.652, 91.1721],
  ['贵阳', 26.647, 106.6302],
  ['南宁', 22.817, 108.3665],
  ['福州', 26.0745, 119.2965],
  ['厦门', 24.4798, 118.0894],
  ['济南', 36.6512, 117.1201],
  ['自定义…', null, null],
];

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
  CITY_PRESETS.forEach((c) => {
    const o = document.createElement('option');
    o.value = c[0];
    o.textContent = c[0];
    sel.appendChild(o);
  });
  const pos = getPosition();
  if (pos) {
    const match = CITY_PRESETS.find((c) => c[1] === pos.lat && c[2] === pos.lng);
    sel.value = match ? match[0] : '自动定位';
  } else {
    sel.value = '自动定位';
  }
}

function requestLocation(cb) {
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (p) => cb(p.coords.latitude, p.coords.longitude),
      () => cb(null, null),
      { timeout: 8000, maximumAge: 600000 }
    );
  } else {
    cb(null, null);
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
    quality: state.quality,
    volume: state.volume,
    resume: state.resume,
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
  scheduleAutoSync();
  return ok;
}

function isScriptEnabled(scriptId) {
  return state.enabledScriptIds ? state.enabledScriptIds.has(scriptId) : true;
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

async function resolveUrl(song) {
  const src = LX.findSource(song.__sourceKey);
  if (!src) throw new Error('音源不存在或已关闭');
  const url = await LX.invokeRequest(src.scriptId, src.platform, 'musicUrl', {
    musicInfo: cleanSong(song),
    type: state.quality,
  });
  if (!url || typeof url !== 'string' || !/^https?:/i.test(url)) {
    throw new Error('未返回有效播放链接');
  }
  return url;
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

  const errors = [];
  const tasks = srcs.map((s) =>
    LX.invokeRequest(s.scriptId, s.platform, searchActionOf(s), {
      keyword: kw, text: kw, key: kw, search: kw, page: 1, limit: 25, type: 'music',
    })
      .then((raw) => normalizeSearchList(raw).map((item) => ({
        ...item,
        _uid: uid(),
        __sourceKey: s.key,
        __scriptId: s.scriptId,
        __sourceName: s.name,
      })))
      .catch((e) => {
        if (errors.length < 3) {
          const m = e && e.message ? e.message : (typeof e === 'string' ? e : '');
          if (m) errors.push(m);
        }
        return [];
      })
  );

  // v2.0.1：整体保底超时。个别音源脚本自身卡住不返回时，不能让整个搜索无限期停在「正在搜索…」
  let timedOut = false;
  const settled = await Promise.race([
    Promise.all(tasks),
    new Promise((resolve) => {
      setTimeout(() => { timedOut = true; resolve(tasks.map(() => [])); }, 25000);
    }),
  ]);
  const all = [];
  settled.forEach((arr) => all.push(...arr));

  // 去重：歌名+歌手
  const seen = new Set();
  const results = all.filter((s) => {
    const k = (s.name || '') + '|' + (s.singer || '');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  if (results.length === 0) {
    const hint = errors.slice(0, 2).join('；');
    container.innerHTML = '<div class="loading">'
      + (timedOut ? '搜索超时（25s 内音源无响应）' : '未找到相关歌曲')
      + (hint ? '（' + escapeHtml(hint) + '）' : '')
      + '。若一直失败，请到「设置 → 网络自检」检查联网或代理</div>';
    renderSearchHistory(true); // 无结果时展示历史，方便换个词再搜
    return;
  }
  renderRows(container, results);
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
  try {
    const url = await resolveUrl(song);
    audio.src = url;
    audio.currentTime = state.pendingSeek > 0 ? state.pendingSeek : 0;
    state.pendingSeek = 0;
    try {
      await audio.play();
    } catch (pe) {
      // 自动播放被浏览器/车机拦截时，静默等待用户手动点播放
      $('#btn-play').textContent = '▶';
    }
  } catch (e) {
    toast('无法播放：' + (e && e.message ? e.message : '未知错误'));
    $('#btn-play').textContent = '▶';
  }
  loadArt(song);
  loadLyric(song);
}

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
function diagProxyText() {
  let proxy = 'Web 模式（服务器代理）';
  if (window.NativeBridge && window.NativeBridge.getProxy) {
    try {
      const p = JSON.parse(window.NativeBridge.getProxy());
      proxy = p.on ? (p.host + ':' + p.port) : '未启用';
    } catch (e) { proxy = '读取失败'; }
  }
  return proxy + (netState.on ? ' / 界面勾选: 开' : ' / 界面勾选: 关');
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
  L.push('代理: ' + diagProxyText());
  return L;
}
function diagReport() {
  const L = ['===== CarLXMusic 诊断报告 ====='];
  diagEnv().forEach((x) => L.push(x));
  L.push('===== 调用日志（' + diagBuf.length + ' 条）=====');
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

// ---------- 网络代理（复用手机 / 服务器上的 Clash）+ 一键自检 ----------
const LS_NET = 'car_lx_net';
const netState = { on: false, host: '', port: '7890' };
function loadNet() {
  const s = loadJSON(LS_NET, {});
  netState.on = !!s.on;
  netState.host = s.host || '';
  netState.port = s.port || '7890';
  if ($('#proxy-on')) $('#proxy-on').checked = netState.on;
  if ($('#proxy-host')) $('#proxy-host').value = netState.host;
  if ($('#proxy-port')) $('#proxy-port').value = netState.port;
  applyProxy();
}
function saveNet() { saveJSON(LS_NET, netState); }
function applyProxy() {
  if (window.NativeBridge && window.NativeBridge.setProxy) {
    try { window.NativeBridge.setProxy(netState.on ? '1' : '0', netState.host, netState.port); } catch (e) {}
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
    for (const host of ['www.baidu.com', 'carmusic.chrishub.top', 'api.github.com']) {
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
    ['自有域名', 'https://carmusic.chrishub.top/app-update.json'],
    ['Gitee 同步', 'https://gitee.com/api/v5/gists'],
    ['GitHub（需代理）', 'https://api.github.com'],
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

  // 3) 结论与下一步提示
  lines.push('', '── 结论 ──');
  if (!window.NativeBridge) {
    lines.push('Web 模式：请求经服务器代理转发，车机版请以 APK 环境为准。');
  } else if (!window.NativeBridge.httpRequest) {
    lines.push('严重：原生桥缺少 httpRequest，APK 内所有联网请求都会失败。');
  }
  lines.push('代理: ' + diagProxyText());
  lines.push(failed.length
    ? ('异常项: ' + failed.join('、') + '（网络层未打通，先在车机上确认蜂窝/WiFi 与代理）')
    : '全部连通，网络层正常；若仍搜不到歌，问题在音源解析而非网络。');
  lines.push('可点「复制报告」「导出报告」把上述内容发出来进一步定位。');
  show();
  diagLog('DIAG', '自检完成，异常项 ' + (failed.length ? failed.join('、') : '无'));
}

// ---------- 同步能力入口开关（仅 APK 可用，公网网页版不含任何凭据表单） ----------
// 公网网页版在源码与运行期 DOM 中都不出现账号/令牌/密码输入框，
// 避免被安全引擎判定为「诱骗访问者透露个人信息」的页面。
// 同步能力只注入到 Android APK：MainActivity 会在 WebView 的 UA 后追加 CarLXMusic。
const SYNC_ENABLED = /CarLXMusic/i.test(navigator.userAgent || '');

const SYNC_UI_HTML = ''
  + '<div class="settings-group" id="sync-group">'
  + '<div class="settings-title">多端同步（仅 APK）</div>'
  + '<div class="settings-desc">仅在本机安装的 APK 内可用；Gitee 免费且国内直连（推荐），坚果云/WebDAV 与 GitHub 可选。</div>'
  + '<div class="settings-row"><label>后端</label>'
  + '<div class="seg" id="sync-backend-seg">'
  + '<button data-b="gitee">Gitee</button><button data-b="webdav">坚果云</button><button data-b="gist">GitHub</button>'
  + '</div></div>'
  + '<div id="sync-gitee-fields">'
  + '<div class="settings-row"><label>私人令牌</label><input id="sync-gitee-token" type="password" class="sync-input" placeholder="Gitee 私人访问令牌（勾选 gist 权限）" /></div>'
  + '</div>'
  + '<div id="sync-wd-fields">'
  + '<div class="settings-row"><label>WebDAV 地址</label><input id="sync-wd-base" class="sync-input" placeholder="https://dav.jianguoyun.com/dav/" /></div>'
  + '<div class="settings-row"><label>文件路径</label><input id="sync-wd-path" class="sync-input" placeholder="/car-lx-music-sync.json" /></div>'
  + '<div class="settings-row"><label>账号</label><input id="sync-wd-user" class="sync-input" placeholder="坚果云邮箱" /></div>'
  + '<div class="settings-row"><label>应用密码</label><input id="sync-wd-pass" type="password" class="sync-input" placeholder="坚果云应用密码" /></div>'
  + '</div>'
  + '<div id="sync-gist-fields" class="hidden">'
  + '<div class="settings-row"><label>GitHub Token</label><input id="sync-token" type="password" class="sync-input" placeholder="ghp_…" /></div>'
  + '</div>'
  + '<div class="settings-row"><label>自动同步</label>'
  + '<div class="switch"><input type="checkbox" id="sync-auto" /><span class="slider"></span></div></div>'
  + '<div class="settings-row"><label>操作</label>'
  + '<div class="btn-row"><button id="btn-sync-now" class="primary">立即同步</button><button id="btn-sync-unbind" class="ghost">解除绑定</button></div>'
  + '</div>'
  + '<div class="settings-desc" id="sync-status">未配置</div>'
  + '<div class="settings-desc">凭证仅存本机浏览器；多端填同一账号即可互通。</div>'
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

// ---------- 多端同步（Gitee 免费国内直连 / WebDAV / GitHub Gist） ----------
const LS_SYNC = 'car_lx_sync';
const SYNC_FILENAME = 'car-lx-music-sync.json';
const GITEE_API = 'https://gitee.com/api/v5/gists';
const GIST_API = 'https://api.github.com/gists';

const syncState = {
  backend: 'gitee', // gitee | webdav | gist
  giteeToken: '',
  giteeId: '',
  wdBase: 'https://dav.jianguoyun.com/dav/',  // 坚果云 WebDAV 根地址
  wdPath: '/' + SYNC_FILENAME,
  wdUser: '',
  wdPass: '',
  token: '',        // GitHub Token
  gistId: '',
  lastSync: 0,
  auto: false,
};

function b64(s) {
  try { return btoa(unescape(encodeURIComponent(s))); } catch (e) { return btoa(s); }
}

function loadSync() {
  const s = loadJSON(LS_SYNC, {});
  syncState.backend = ['gitee', 'webdav', 'gist'].indexOf(s.backend) >= 0 ? s.backend : 'gitee';
  syncState.giteeToken = s.giteeToken || '';
  syncState.giteeId = s.giteeId || '';
  syncState.wdBase = s.wdBase || 'https://dav.jianguoyun.com/dav/';
  syncState.wdPath = s.wdPath || ('/' + SYNC_FILENAME);
  syncState.wdUser = s.wdUser || '';
  syncState.wdPass = s.wdPass || '';
  syncState.token = s.token || '';
  syncState.gistId = s.gistId || '';
  syncState.lastSync = s.lastSync || 0;
  syncState.auto = !!s.auto;
  if ($('#sync-gitee-token')) $('#sync-gitee-token').value = syncState.giteeToken;
  if ($('#sync-wd-base')) $('#sync-wd-base').value = syncState.wdBase;
  if ($('#sync-wd-path')) $('#sync-wd-path').value = syncState.wdPath;
  if ($('#sync-wd-user')) $('#sync-wd-user').value = syncState.wdUser;
  if ($('#sync-wd-pass')) $('#sync-wd-pass').value = syncState.wdPass;
  if ($('#sync-token')) $('#sync-token').value = syncState.token;
  if ($('#sync-auto')) $('#sync-auto').checked = syncState.auto;
  renderSyncUI();
}
function saveSync() {
  saveJSON(LS_SYNC, {
    backend: syncState.backend, giteeToken: syncState.giteeToken, giteeId: syncState.giteeId,
    wdBase: syncState.wdBase, wdPath: syncState.wdPath, wdUser: syncState.wdUser, wdPass: syncState.wdPass,
    token: syncState.token, gistId: syncState.gistId, lastSync: syncState.lastSync, auto: syncState.auto,
  });
}

// 跨设备稳定标识：统一复用 songKey（source + songmid/id/hash/songId，缺失回退 _uid）
function stableId(song) {
  return songKey(song);
}
function toSyncSong(song) {
  const meta = song.meta || {};
  return {
    name: song.name || '', singer: song.singer || '', albumName: song.albumName || '',
    id: song.id != null ? song.id : '', source: song.source || 'kw', interval: song.interval || '',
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
  const song = { name: s.name, singer: s.singer, albumName: s.albumName, id: s.id, source: s.source, interval: s.interval, meta: s.meta || {} };
  attachSource(song);
  return song;
}

function buildSyncData() {
  const playlists = {};
  Object.keys(state.playlists).forEach((id) => {
    playlists[id] = { name: state.playlists[id].name, songs: (state.playlists[id].songs || []).map(toSyncSong) };
  });
  return { v: 1, updatedAt: Date.now(), favorites: state.favorites.map(toSyncSong), playlists: playlists };
}

// ---------- WebDAV 后端（坚果云等，国内直连，车机无需翻墙） ----------
function wdAuth() { return 'Basic ' + b64(syncState.wdUser + ':' + syncState.wdPass); }
function wdUrl() {
  const base = syncState.wdBase.replace(/\/+$/, '');
  const p = syncState.wdPath.indexOf('/') === 0 ? syncState.wdPath : '/' + syncState.wdPath;
  return base + p;
}

// 车机 APK：走原生桥（无 CORS、无 URL 长度限制）；Web：走 server.js /api/webdav 代理
const wdCallbacks = {};
window.__wdCallbacks = wdCallbacks;
function bridgeWebdav(method, url, auth, body) {
  return new Promise((resolve, reject) => {
    const cbId = 'cb' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    wdCallbacks[cbId] = (err, data) => { delete wdCallbacks[cbId]; err ? reject(new Error(err)) : resolve(data); };
    window.NativeBridge.webdavRequest(method, url, auth, body || '', cbId);
  });
}

async function webdavRequest(method, body) {
  const url = wdUrl();
  const auth = wdAuth();
  if (window.NativeBridge && window.NativeBridge.webdavRequest) {
    const d = await bridgeWebdav(method, url, auth, body || '');
    return { ok: d.ok, status: d.status, body: d.body, error: d.error };
  }
  const r = await fetch('/api/webdav', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: method, url: url, auth: auth, body: body || '' }),
  });
  const d = await r.json();
  return { ok: d.ok, status: d.status, body: d.body, error: d.error };
}

// ---------- 统一读写远端 ----------
async function readRemote() {
  if (syncState.backend === 'gitee') {
    if (!syncState.giteeId) return null;
    try { const raw = await giteeRead(); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  if (syncState.backend === 'gist') {
    if (!syncState.gistId) return null;
    try { const raw = await gistRead(); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  const d = await webdavRequest('GET', '');
  if (!d.ok) {
    if (d.status === 404 || d.status === 0) return null; // 文件尚未创建
    throw new Error(d.error || ('HTTP ' + d.status));
  }
  try { return d.body ? JSON.parse(d.body) : null; } catch (e) { return null; }
}

async function writeRemote(content) {
  if (syncState.backend === 'gitee') {
    if (!syncState.giteeId) syncState.giteeId = await giteeCreate(content);
    else await giteeUpdate(content);
    return;
  }
  if (syncState.backend === 'gist') {
    if (!syncState.gistId) syncState.gistId = await gistCreate(content);
    else await gistUpdate(content);
    return;
  }
  const d = await webdavRequest('PUT', content);
  if (!d.ok) throw new Error(d.error || ('HTTP ' + d.status));
}

function syncConfigured() {
  if (syncState.backend === 'gitee') return !!syncState.giteeToken;
  if (syncState.backend === 'gist') return !!syncState.token;
  return !!(syncState.wdBase && syncState.wdUser && syncState.wdPass);
}

function ghHeaders() {
  return {
    'Authorization': 'Bearer ' + syncState.token,
    'Accept': 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}
async function gistCreate(content) {
  const d = await httpJson('POST', GIST_API, ghHeaders(), JSON.stringify({
    description: '车载音乐多端同步', public: false, files: { [SYNC_FILENAME]: { content: content } },
  }), 20000);
  if (!d.ok) throw new Error('创建失败 HTTP ' + d.statusCode + (d.error ? ' ' + d.error : ''));
  const j = parseJsonBody(d);
  if (!j || !j.id) throw new Error('创建失败：未返回 ID');
  return j.id;
}
async function gistRead() {
  const d = await httpJson('GET', GIST_API + '/' + syncState.gistId, ghHeaders(), '', 20000);
  if (!d.ok) throw new Error('读取失败 HTTP ' + d.statusCode + (d.error ? ' ' + d.error : ''));
  const j = parseJsonBody(d);
  const f = j && j.files && j.files[SYNC_FILENAME];
  return f ? f.content : '';
}
async function gistUpdate(content) {
  const d = await httpJson('PATCH', GIST_API + '/' + syncState.gistId, ghHeaders(),
    JSON.stringify({ files: { [SYNC_FILENAME]: { content: content } } }), 20000);
  if (!d.ok) throw new Error('上传失败 HTTP ' + d.statusCode + (d.error ? ' ' + d.error : ''));
}

// ---------- Gitee Gist 后端（免费、国内直连；token 放 body/query，官方用法） ----------
async function giteeCreate(content) {
  const d = await httpJson('POST', GITEE_API, { 'Content-Type': 'application/json' }, JSON.stringify({
    access_token: syncState.giteeToken,
    files: { [SYNC_FILENAME]: { content: content } },
    description: '车载音乐多端同步',
    public: false, // Gitee Gist 默认私有
  }), 20000);
  if (!d.ok) throw new Error('创建失败 HTTP ' + d.statusCode + (d.error ? ' ' + d.error : ''));
  const j = parseJsonBody(d);
  if (!j || !j.id) throw new Error('创建失败：' + (j && j.message ? j.message : '未返回 ID'));
  return j.id;
}
async function giteeRead() {
  const url = GITEE_API + '/' + encodeURIComponent(syncState.giteeId)
    + '?access_token=' + encodeURIComponent(syncState.giteeToken);
  const d = await httpJson('GET', url, {}, '', 20000);
  if (!d.ok) throw new Error('读取失败 HTTP ' + d.statusCode + (d.error ? ' ' + d.error : ''));
  const j = parseJsonBody(d);
  const f = j && j.files && j.files[SYNC_FILENAME];
  return f ? f.content : '';
}
async function giteeUpdate(content) {
  const d = await httpJson('PATCH', GITEE_API + '/' + encodeURIComponent(syncState.giteeId),
    { 'Content-Type': 'application/json' }, JSON.stringify({
      access_token: syncState.giteeToken,
      files: { [SYNC_FILENAME]: { content: content } },
    }), 20000);
  if (!d.ok) throw new Error('上传失败 HTTP ' + d.statusCode + (d.error ? ' ' + d.error : ''));
}

// 合并远端数据（增量 union，按稳定 id 去重；不传播删除，避免误删）
function mergeRemote(remote) {
  if (!remote || !Array.isArray(remote.favorites)) return;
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
  if (!SYNC_ENABLED) return; // 公网网页版不提供同步能力
  // 读取表单
  const activeBackend = $('#sync-backend-seg button.active');
  if (activeBackend) syncState.backend = activeBackend.dataset.b;
  syncState.wdBase = $('#sync-wd-base').value.trim();
  syncState.wdPath = $('#sync-wd-path').value.trim();
  syncState.wdUser = $('#sync-wd-user').value.trim();
  syncState.wdPass = $('#sync-wd-pass').value.trim();
  if ($('#sync-gitee-token')) syncState.giteeToken = $('#sync-gitee-token').value.trim();
  if ($('#sync-token')) syncState.token = $('#sync-token').value.trim();
  syncState.auto = $('#sync-auto').checked;
  saveSync();

  if (!syncConfigured()) {
    if (manual) {
      toast(syncState.backend === 'gitee' ? '请填写 Gitee 私人令牌'
        : syncState.backend === 'gist' ? '请填写 GitHub Token' : '请填写坚果云账号/应用密码');
    }
    return;
  }
  const statusEl = $('#sync-status');
  statusEl.textContent = '同步中…';
  try {
    const remote = await readRemote();
    if (remote) mergeRemote(remote);
    const content = JSON.stringify(buildSyncData());
    await writeRemote(content);
    syncState.lastSync = Date.now();
    saveSync();
    renderSyncUI();
    renderPlaylists();
    if (manual) toast('同步完成');
  } catch (e) {
    statusEl.textContent = '同步失败：' + (e && e.message ? e.message : e);
    if (manual) toast('同步失败：' + (e && e.message ? e.message : e));
  }
}

function renderSyncUI() {
  if (!SYNC_ENABLED) return; // 公网网页版不提供同步能力
  $$('#sync-backend-seg button').forEach((b) => b.classList.toggle('active', b.dataset.b === syncState.backend));
  const wd = $('#sync-wd-fields');
  const gist = $('#sync-gist-fields');
  const gitee = $('#sync-gitee-fields');
  if (wd) wd.classList.toggle('hidden', syncState.backend !== 'webdav');
  if (gist) gist.classList.toggle('hidden', syncState.backend !== 'gist');
  if (gitee) gitee.classList.toggle('hidden', syncState.backend !== 'gitee');
  const el = $('#sync-status');
  if (!el) return;
  if (!syncConfigured()) { el.textContent = '未配置：填入账号后点「立即同步」'; return; }
  if (syncState.lastSync) { el.textContent = '已绑定 · 上次同步 ' + new Date(syncState.lastSync).toLocaleString(); }
  else { el.textContent = '已配置，点「立即同步」开始'; }
}

let syncTimer = null;
function scheduleAutoSync() {
  if (!syncState.auto || !syncConfigured()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(false), 4000);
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
    c.appendChild(row);
  });
}

function setQualityUI(q) {
  $$('#quality-seg button').forEach((b) => b.classList.toggle('active', b.dataset.q === q));
}

// =====================================================================
// 队列持久化（记住进度）
// =====================================================================
function persistQueue() {
  if (!state.resume) return;
  saveJSON('car_lx_queue', {
    queue: state.queue,
    index: state.currentIndex,
    time: audio.currentTime || 0,
  });
}

function restoreQueue() {
  if (!state.resume) return;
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
    if (name === '自动定位') {
      $('#sun-info').textContent = '正在定位…';
      requestLocation((lat, lng) => {
        if (lat != null) { setPosition(lat, lng); renderCitySelect(); toast('已定位到当前位置'); }
        else { renderCitySelect(); toast('定位失败，自动主题将使用默认北京'); }
      });
    } else if (name === '自定义…') {
      const v = prompt('输入经纬度（格式：纬度,经度，例如 39.90,116.41）');
      if (v) {
        const parts = v.split(/[,，\s]+/).map(parseFloat).filter((n) => isFinite(n));
        if (parts.length >= 2) setPosition(parts[0], parts[1]);
        else toast('格式错误');
      }
      renderCitySelect();
    } else {
      const preset = CITY_PRESETS.find((c) => c[0] === name);
      if (preset && preset[1] != null) setPosition(preset[1], preset[2]);
    }
  });

  // 搜索
  $('#btn-search').addEventListener('click', doSearch);
  $('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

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

  // 记住进度
  $('#resume-toggle').addEventListener('change', (e) => {
    state.resume = e.target.checked;
    saveSettings();
    if (state.resume) persistQueue();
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

  // 网络代理 / 自检
  $('#proxy-on').addEventListener('change', (e) => {
    netState.on = e.target.checked; saveNet(); applyProxy();
  });
  $('#proxy-host').addEventListener('change', (e) => {
    netState.host = e.target.value.trim(); saveNet(); applyProxy();
  });
  $('#proxy-port').addEventListener('change', (e) => {
    netState.port = e.target.value.trim() || '7890'; saveNet(); applyProxy();
  });
  $('#btn-net-diag').addEventListener('click', () => { netDiag(); });
  const btnDiagCopy = $('#btn-diag-copy');
  if (btnDiagCopy) btnDiagCopy.addEventListener('click', () => { diagCopy(); });
  const btnDiagSave = $('#btn-diag-save');
  if (btnDiagSave) btnDiagSave.addEventListener('click', () => { diagSave(); });
  diagLog('BOOT', 'v' + APP_VERSION + ' 启动 / 原生桥 ' + (window.NativeBridge ? '可用' : '无') + ' / 在线 ' + (navigator.onLine ? '是' : '否'));

  // 多端同步
  if (SYNC_ENABLED) {
    $$('#sync-backend-seg button').forEach((b) => {
      b.addEventListener('click', () => { syncState.backend = b.dataset.b; saveSync(); renderSyncUI(); });
    });
    ['#sync-wd-base', '#sync-wd-path', '#sync-wd-user', '#sync-wd-pass'].forEach((sel) => {
      $(sel).addEventListener('change', () => saveSync());
    });
    $('#btn-sync-now').addEventListener('click', () => syncNow(true));
    $('#btn-sync-unbind').addEventListener('click', () => {
      if (!confirm('解除绑定会忘记本机云端 ID（不删除云端数据）。确定？')) return;
      syncState.gistId = '';
      syncState.giteeId = '';
      syncState.lastSync = 0;
      saveSync();
      renderSyncUI();
      toast('已解除绑定');
    });
    $('#sync-gitee-token').addEventListener('change', (e) => {
      syncState.giteeToken = e.target.value.trim();
      saveSync();
      renderSyncUI();
    });
    $('#sync-token').addEventListener('change', (e) => {
      syncState.token = e.target.value.trim();
      saveSync();
      renderSyncUI();
    });
    $('#sync-auto').addEventListener('change', (e) => {
      syncState.auto = e.target.checked;
      saveSync();
      if (syncState.auto && syncConfigured()) scheduleAutoSync();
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
    doUpd.addEventListener('click', () => {
      const url = (updateState.info && updateState.info.apkUrl) || UPDATE_FALLBACK.apkUrl;
      openUpdateUrl(url);
    });
  }

  // 弹层
  $('#modal-cancel').addEventListener('click', closeModal);
  $('.modal-mask').addEventListener('click', closeModal);

  // 音频事件
  audio.addEventListener('play', () => setPlayingUI(true));
  audio.addEventListener('pause', () => setPlayingUI(false));
  audio.addEventListener('ended', onAudioEnded);
  audio.addEventListener('error', () => { toast('音频加载失败，请尝试其他音质或音源'); $('#btn-play').textContent = '▶'; });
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

// 版本号 → 可比较数字：1.2.3 → 10203
function versionCodeOf(v) {
  const parts = String(v == null ? '' : v).replace(/^v/i, '').split('.')
    .map((x) => parseInt(x, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts[0] * 10000 + parts[1] * 100 + parts[2];
}

function isNewerVersion(remote) {
  if (!remote) return false;
  const r = remote.versionCode ? Number(remote.versionCode) : versionCodeOf(remote.version);
  return r > versionCodeOf(APP_VERSION);
}

// 拉取更新清单：优先自有域名（国内直连稳定，零成本），再回退 GitHub raw
// Web：同目录相对路径 → 自有域名 → raw；APK：自有域名 → raw（原生桥走绝对地址）
async function fetchUpdateManifest() {
  const inApp = !!(window.NativeBridge && window.NativeBridge.httpRequest);
  if (!inApp) {
    try {
      const r = await fetch(UPDATE_MANIFEST + '?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) {
        const body = await r.json();
        if (body && body.version) return body;
      }
    } catch (e) { /* 落到自有域名清单 */ }
  }
  for (const url of UPDATE_MANIFEST_SOURCES) {
    try {
      const d = await httpJson('GET', url + '?t=' + Date.now(), { 'accept': 'application/json' }, '', 8000);
      const body = parseJsonBody(d);
      if (body && body.version) return body;
    } catch (e) { /* 换下一个源 */ }
  }
  return null;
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

async function checkUpdate(silent) {
  const res = $('#update-result');
  const doBtn = $('#btn-do-update');
  if (!silent && res) res.textContent = '正在检查…';
  let info = null;
  try {
    info = await fetchUpdateManifest();
  } catch (e) { info = null; }

  if (!info) {
    // 静默检查失败：不打扰用户
    if (!silent && res) res.textContent = '检查失败：网络不可用，请稍后重试';
    return;
  }

  updateState.lastCheck = Date.now();
  updateState.info = info;
  saveUpdate();
  renderUpdateUI();

  if (isNewerVersion(info)) {
    if (res) {
      const changelog = String(info.changelog || '优化体验并修复已知问题').trim();
      res.textContent = '发现新版本 v' + info.version + '：' + changelog;
    }
    if (doBtn) doBtn.classList.remove('hidden');
  } else {
    if (res) res.textContent = '已是最新版本（v' + APP_VERSION + '）';
    if (doBtn) doBtn.classList.add('hidden');
  }
}

// =====================================================================
// 启动
// =====================================================================
boot();
