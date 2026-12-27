
const __diag=[];
function diagLog(t,m){__diag.push(t+': '+m);}
const window={};
const document={querySelector:()=>null,createElement:()=>({click(){},remove(){},setAttribute(){},style:{}}),body:{appendChild(){}}};
const localStorage={_d:{},getItem(k){return this._d[k]||null;},setItem(k,v){this._d[k]=v;},removeItem(k){delete this._d[k];}};
let updateState={lastCheck:0,info:null};
const state={};
function saveJSON(){} function loadJSON(){return null;}

const APP_VERSION = '2.0.11';

const CARLX_API = 'https://carlx.chrishub.top';

const UPDATE_MANIFEST = 'app-update.json';

const UPDATE_MANIFEST_REMOTE = CARLX_API + '/app-update.json';

const UPDATE_MANIFEST_SOURCES = [CARLX_API + '/app-update.json', 'https://raw.githubusercontent.com/chrisaihub/car-lx-music/main/public/app-update.json'];

const UPDATE_FALLBACK = {
  version: '2.0.9',
  versionCode: 209,
  apkUrl: CARLX_API + '/CarLXMusic-android.apk',
  changelog: 'v2.0.9：修复「2.0.0 能听、升级后一直搜不到/播不了」的历史遗留 —— 2.0.4/2.0.5 的测速自动关源把大批音源关闭并写进本地设置，2.0.6 只停用了自动关源却从不恢复。本版升级时一次性把音源开关恢复为全部启用，并把「已启用脚本/来源数」纳入诊断，一眼看出是不是被关了。',
};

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

function versionCodeOf(v) {
  const parts = String(v == null ? '' : v).replace(/^v/i, '').split('.')
    .map((x) => parseInt(x, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts[0] * 10000 + parts[1] * 100 + parts[2];
}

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

function androidCodeOfVersion(v) {
  const p = String(v == null ? '' : v).replace(/^v/i, '').split('.')
    .map((x) => parseInt(x, 10) || 0);
  while (p.length < 2) p.push(0);
  // major*100 + minor*10 + patch 近似（2.0.7 → 207），与工程内 versionCode 规则一致
  return p[0] * 100 + p[1] * 10 + (p[2] || 0);
}

const APP_ANDROID_CODE = androidCodeOfVersion(APP_VERSION);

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
}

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

// ---- 场景测试 ----
async function scenario(name, bridge){
  window.NativeBridge = bridge;
  __diag.length=0;
  const t0=Date.now();
  let res;
  try{ res = await fetchUpdateManifest(); }catch(e){ res={error:String(e && e.message || e)}; }
  const ms=Date.now()-t0;
  let vererd=null;
  if(res && res.info) vererd = isNewerVersion(res.info);
  console.log(JSON.stringify({name, ms, gotInfo: res && !!res.info, source: res && res.source, errors: res && res.errors, newer: vererd, diag: __diag.slice(-3)}));
}

module.exports={fetchUpdateManifest,isNewerVersion,bridgeHttp,getDiag:()=>__diag};

(async()=>{
  // A: 桥永不回调 -> 必须超时返回，不能永久挂起
  await scenario('A-bridge-never-callback', { httpRequest(){ /* never */ } });
  // B: 桥回调网络错误
  await scenario('B-bridge-error', { httpRequest(m,u,h,b,t,cb){ setTimeout(()=>{ window.__lxHttpCallbacks[cb]({statusCode:0,error:'getaddrinfo failed'}); },20); } });
  // C: 桥回调 2.0.10 清单
  await scenario('C-bridge-200-2.0.10', { httpRequest(m,u,h,b,t,cb){ setTimeout(()=>{ window.__lxHttpCallbacks[cb]({statusCode:200,body:JSON.stringify({version:'2.0.10',versionCode:210,apkUrl:'x',size:435172,sha256:'abc',changelog:'t'})}); },20); } });
})();
