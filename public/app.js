'use strict';

/* =====================================================================
 * app.js — 车规级洛雪音乐播放器（大屏触控）
 * ===================================================================== */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const LS_SETTINGS = 'car_lx_settings';
const LS_DATA = 'car_lx_data';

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
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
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
// 启动：加载音源
// =====================================================================
async function boot() {
  loadSettings();
  loadData();
  loadNet();
  loadSync();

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
    if (syncState.auto && syncConfigured()) setTimeout(() => syncNow(false), 1500);
  } catch (e) {
    $('#sidebar-status').textContent = '音源加载失败';
    console.error(e);
  }

  initClock();
  bindEvents();
  renderCitySelect();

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
    enabledScriptIds: state.enabledScriptIds ? Array.from(state.enabledScriptIds) : null,
  });
}

function loadData() {
  const d = loadJSON(LS_DATA, {});
  state.playlists = d.playlists || {};
  state.favorites = d.favorites || [];
}

function saveData() {
  saveJSON(LS_DATA, { playlists: state.playlists, favorites: state.favorites });
  scheduleAutoSync();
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
  $('#np-img').src = url;
  $('#np-art-big').src = url;
}
function clearArt() {
  $('#np-img').removeAttribute('src');
  $('#np-art-big').removeAttribute('src');
}

// =====================================================================
// 搜索
// =====================================================================
async function doSearch() {
  const kw = $('#search-input').value.trim();
  if (!kw) { toast('请输入关键词'); return; }

  const container = $('#search-results');
  $('#search-hint').style.display = 'none';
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

  const settled = await Promise.all(tasks);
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
    container.innerHTML = '<div class="loading">未找到相关歌曲'
      + (hint ? '（' + escapeHtml(hint) + '）' : '')
      + '。若一直失败，请到「设置 → 网络自检」检查联网或代理</div>';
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
  addBtn.title = '添加到列表';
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
  // 队列顺序播放
  if (state.currentIndex < state.queue.length - 1) {
    nextSong(1);
  } else {
    $('#btn-play').textContent = '▶';
  }
}

function setPlayingUI(playing) {
  $('#btn-play').textContent = playing ? '⏸' : '▶';
  $('#npb-play').textContent = playing ? '⏸' : '▶';
}

// =====================================================================
// 歌词
// =====================================================================
async function loadLyric(song) {
  state.lyrics = [];
  state.activeLyric = -1;
  const inner = $('#lyrics-inner');
  inner.innerHTML = '<div class="lyric-line">（无歌词）</div>';

  const src = LX.findSource(song.__sourceKey);
  if (!src || !src.actions.includes('lyric')) return;
  try {
    const raw = await LX.invokeRequest(src.scriptId, src.platform, 'lyric', { musicInfo: cleanSong(song) });
    let lrc = raw;
    if (raw && typeof raw === 'object') lrc = raw.lrc || raw.lyric || raw.text || '';
    if (typeof lrc === 'string' && lrc.trim()) {
      state.lyrics = parseLrc(lrc);
      renderLyrics();
    }
  } catch (e) { /* 无歌词 */ }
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
  inner.innerHTML = '';
  if (state.lyrics.length === 0) {
    inner.innerHTML = '<div class="lyric-line">（暂无歌词）</div>';
    return;
  }
  state.lyrics.forEach((l, i) => {
    const div = document.createElement('div');
    div.className = 'lyric-line';
    div.dataset.i = i;
    div.textContent = l.text;
    inner.appendChild(div);
  });
}

function syncLyric(currentTime) {
  if (state.lyrics.length === 0) return;
  let idx = -1;
  for (let i = 0; i < state.lyrics.length; i++) {
    if (state.lyrics[i].t <= currentTime + 0.3) idx = i; else break;
  }
  if (idx !== state.activeLyric) {
    state.activeLyric = idx;
    $$('#lyrics-inner .lyric-line').forEach((el, i) => {
      el.classList.toggle('active', i === idx);
    });
    // 居中当前行
    const active = $('#lyrics-inner .lyric-line.active');
    if (active) {
      const target = active.offsetTop - $('#np-lyrics').clientHeight / 2 + active.clientHeight / 2;
      $('#lyrics-inner').style.transform = 'translateY(' + (-target) + 'px)';
    }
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

// ---------- 统一 HTTP 通道：APK 走原生桥（可走 Clash 代理），Web 走 server.js 代理 ----------
let httpSeq = 0;
function bridgeHttp(method, url, headers, body, timeout) {
  return new Promise((resolve, reject) => {
    const cbId = 'http' + (++httpSeq) + '_' + Math.random().toString(36).slice(2, 6);
    const cbs = (window.__lxHttpCallbacks = window.__lxHttpCallbacks || {});
    cbs[cbId] = (d) => { delete cbs[cbId]; d ? resolve(d) : reject(new Error('空响应')); };
    try {
      window.NativeBridge.httpRequest(method, url, JSON.stringify(headers || {}),
        body || '', String(timeout || 15000), cbId);
    } catch (e) { delete cbs[cbId]; reject(e); }
  });
}
async function httpJson(method, url, headers, body, timeout) {
  if (window.NativeBridge && window.NativeBridge.httpRequest) {
    return bridgeHttp(method, url, headers || {}, body || '', timeout);
  }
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
  const targets = [
    ['国内网络', 'https://www.baidu.com'],
    ['Gitee 同步', 'https://gitee.com/api/v5/gists'],
    ['GitHub（需代理）', 'https://api.github.com'],
  ];
  const lines = ['检测中…'];
  el.textContent = lines.join('\n');
  for (const it of targets) {
    const t0 = Date.now();
    try {
      const d = await httpJson('GET', it[1], {}, '', 8000);
      // 401/403 说明服务器已连通，只是未认证，网络本身没问题
      const reachable = d.statusCode > 0;
      lines.push(it[0] + ': ' + (reachable ? '连通' : '不通') + ' HTTP ' + d.statusCode
        + ' (' + (Date.now() - t0) + 'ms)' + (reachable ? '' : ' ' + (d.error || '')));
    } catch (e) { lines.push(it[0] + ': 不通 ' + (e.message || e)); }
    el.textContent = lines.join('\n');
  }
  let proxy = 'Web 模式（服务器代理）';
  if (window.NativeBridge && window.NativeBridge.getProxy) {
    try {
      const p = JSON.parse(window.NativeBridge.getProxy());
      proxy = p.on ? (p.host + ':' + p.port) : '未启用';
    } catch (e) {}
  }
  lines.push('当前代理: ' + proxy);
  el.textContent = lines.join('\n');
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

// 跨设备稳定标识：source + 歌曲 id
function stableId(song) {
  return (song.source || 'kw') + '|' + (song.id != null ? song.id : (song.songmid || ''));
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
  const songs = isFav ? state.favorites : (state.playlists[id] ? state.playlists[id].songs : []);

  $('#view-title').textContent = title;
  switchView('playlists');

  const c = $('#playlists-container');
  c.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'pl-detail-head';
  const back = document.createElement('button');
  back.className = 'back-btn';
  back.textContent = '‹';
  back.addEventListener('click', () => { $('#view-title').textContent = '我的列表'; renderPlaylists(); });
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
    list.innerHTML = '<div class="loading">列表为空，去搜索页添加歌曲吧</div>';
  } else {
    songs.forEach((song, i) => {
      const row = songRow(song);
      // 替换操作按钮：上移/下移/移除
      const acts = row.querySelector('.row-actions');
      acts.innerHTML = '';
      const up = document.createElement('button');
      up.textContent = '↑';
      up.addEventListener('click', () => moveSongInList(id, i, -1));
      const down = document.createElement('button');
      down.textContent = '↓';
      down.addEventListener('click', () => moveSongInList(id, i, 1));
      const rm = document.createElement('button');
      rm.textContent = '✕';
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
  return id === '__fav__' ? state.favorites : state.playlists[id].songs;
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

  const favOpt = mkOpt('❤️ 我的收藏');
  favOpt.addEventListener('click', () => {
    if (!state.favorites.some((s) => s._uid === song._uid)) {
      state.favorites.unshift(song);
      saveData();
      toast('已添加到收藏');
    } else {
      toast('已在收藏中');
    }
    closeModal();
  });
  body.appendChild(favOpt);

  Object.keys(state.playlists).forEach((id) => {
    const pl = state.playlists[id];
    const opt = mkOpt('📋 ' + pl.name);
    opt.addEventListener('click', () => {
      if (!pl.songs.some((s) => s._uid === song._uid)) {
        pl.songs.push(song);
        saveData();
        toast('已添加到「' + pl.name + '」');
      } else {
        toast('已在该列表中');
      }
      closeModal();
    });
    body.appendChild(opt);
  });

  if (Object.keys(state.playlists).length === 0) {
    const empty = document.createElement('div');
    empty.className = 'loading';
    empty.textContent = '暂无自定义列表，可到「我的列表」新建';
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
}

// =====================================================================
// 事件绑定
// =====================================================================
function bindEvents() {
  // 导航
  $$('#nav .nav-btn').forEach((b) => {
    b.addEventListener('click', () => {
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

  // 多端同步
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

  // 歌词
  $('#btn-lyrics').addEventListener('click', toggleNowPlaying);
  $('#np-close').addEventListener('click', toggleNowPlaying);
  $('#np-art').addEventListener('click', toggleNowPlaying);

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
    }
    syncLyric(cur);
  });
  audio.addEventListener('loadedmetadata', () => {
    const dur = audio.duration;
    $('#np-dur').textContent = fmtTime(dur);
  });

  // 关闭前保存进度
  window.addEventListener('beforeunload', () => persistQueue());
}

function toggleNowPlaying() {
  state.nowPlayingOpen = !state.nowPlayingOpen;
  $('#nowplaying').classList.toggle('hidden', !state.nowPlayingOpen);
  $('#btn-lyrics').classList.toggle('active', state.nowPlayingOpen);
  if (state.nowPlayingOpen) {
    const song = state.queue[state.currentIndex];
    if (song) { updateNowBar(song); loadArt(song); loadLyric(song); }
  }
}

// =====================================================================
// 启动
// =====================================================================
boot();
