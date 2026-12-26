/* ============================================================
 * ChrisHub 自建音源 v1.0 —— car-lx-music 2.0.6 内置
 * ------------------------------------------------------------
 * 背景（2026-12-26 车机诊断）：
 *   第三方聚合音源大量依赖的域名（api.qs.la 等）已 NXDOMAIN，
 *   其余接口多数 404 / 521 / 超时，46 个脚本里 35 个仍能注册，
 *   但实测搜索成功 0 个。车机表现为「网络全绿却搜不到任何歌」。
 *
 * 方案：
 *   本音源不走第三方域名，直接请求自有后端 carlx.chrishub.top 的
 *   /api/lx/* —— 由树莓派侧完成上游解析（酷我为主、网易云兜底），
 *   车机只拿标准 JSON。好处：
 *     1. 上游接口变更只需改服务端，不用重发 APK；
 *     2. 规避车机老内核（Chrome 74）的语法 / TLS / DNS 限制；
 *     3. 封面缺失也不影响播放与歌词。
 *
 * 接口约定（见树莓派 /home/chris/data/carlx-api/server.js）：
 *   GET /api/lx/search?kw=&page=&limit=&platform=  -> {ok, platform, list[]}
 *   GET /api/lx/url?id=&platform=                  -> {ok, url}
 *   GET /api/lx/lyric?name=&singer=&id=&platform=  -> {ok, lrc}
 * ============================================================ */
const API_BASE = 'https://carlx.chrishub.top/api/lx'
const REQ_TIMEOUT = 20000

const { EVENT_NAMES, request, on, send } = globalThis.lx

function httpGet(path) {
  return new Promise(function (resolve, reject) {
    request(API_BASE + path, { method: 'get', timeout: REQ_TIMEOUT }, function (err, resp, body) {
      if (err) {
        reject(new Error('自建源网络异常：' + ((err && err.message) || err)))
        return
      }
      let data = body
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data)
        } catch (e) {
          reject(new Error('自建源响应解析失败'))
          return
        }
      }
      if (!data || typeof data !== 'object') {
        reject(new Error('自建源响应为空'))
        return
      }
      resolve(data)
    })
  })
}

function pickKeyword(info) {
  if (!info) return ''
  return String(info.keyword || info.text || info.key || info.search || '').trim()
}

function handleSearch(info) {
  const kw = pickKeyword(info)
  if (!kw) return Promise.resolve([])
  const page = Number(info.page) > 0 ? Math.floor(Number(info.page)) : 1
  // v2.0.7：platform=auto 双源合并（网易云可直接播放 + 酷我元数据更准），
  // 服务端交错输出，前端无需感知来源，取链时按每条自己的 platform 走。
  const url = '/search?kw=' + encodeURIComponent(kw)
    + '&page=' + page + '&limit=25&platform=auto'
  return httpGet(url).then(function (d) {
    const list = Array.isArray(d.list) ? d.list : []
    return list.map(function (it) {
      return {
        name: it.name || '',
        singer: it.singer || '',
        albumName: it.albumName || '',
        interval: it.interval || '',
        pic: it.pic || '',
        // 自建源的平台标识固定为 kuwo（服务端实际可能回落网易云，
        // 由服务端在 /url 时按同一 platform 值自行兜底，前端不必感知）
        meta: {
          songId: it.id,
          // 每条结果带着自己的来源平台（netease / kuwo），取链时按它走，不跨平台用同 id
          platform: it.platform || it.source || 'kuwo',
          albumName: it.albumName || '',
          qualitys: ['128k', '320k'],
        },
      }
    }).filter(function (x) { return x.name })
  })
}

function songKeyOf(music) {
  const meta = music && music.meta ? music.meta : {}
  const id = meta.songId || music.songId || music.id || music.songmid || ''
  return { id: String(id || ''), platform: String(meta.platform || 'kuwo') }
}

function handleUrl(info) {
  const music = (info && info.musicInfo) || {}
  const k = songKeyOf(music)
  if (!k.id) return Promise.reject(new Error('缺少歌曲标识，无法取播放地址'))
  // v2.0.7：必须带歌名与歌手。酷我官方直链已整体降级（任何 rid 都返回同一首占位曲），
  // 服务端要用「歌名+歌手」把它映射到网易云同一首再取链，否则只能报「无可用音源」。
  const url = '/url?id=' + encodeURIComponent(k.id) + '&platform=' + encodeURIComponent(k.platform)
    + '&name=' + encodeURIComponent(music.name || '')
    + '&singer=' + encodeURIComponent(music.singer || '')
  return httpGet(url).then(function (d) {
    if (!d.ok || !d.url) throw new Error(d.error || '未获取到播放地址')
    return d.url
  })
}

function handleLyric(info) {
  const music = (info && info.musicInfo) || {}
  const k = songKeyOf(music)
  const url = '/lyric?name=' + encodeURIComponent(music.name || '')
    + '&singer=' + encodeURIComponent(music.singer || '')
    + '&id=' + encodeURIComponent(k.id)
    + '&platform=' + encodeURIComponent(k.platform)
  return httpGet(url).then(function (d) {
    return { lyric: (d && d.lrc) || '' }
  })
}

on(EVENT_NAMES.request, function (payload) {
  const action = payload && payload.action
  if (action === 'musicSearch') return handleSearch(payload.info)
  if (action === 'musicUrl') return handleUrl(payload.info)
  if (action === 'lyric') return handleLyric(payload.info)
  return Promise.reject(new Error('自建源不支持该操作：' + action))
})

send(EVENT_NAMES.inited, {
  status: true,
  openDevTools: false,
  sources: {
    kuwo: {
      name: 'ChrisHub 自建源',
      type: 'music',
      actions: ['musicSearch', 'musicUrl', 'lyric'],
      qualitys: ['128k', '320k'],
    },
    netease: {
      name: 'ChrisHub 自建源',
      type: 'music',
      actions: ['musicSearch', 'musicUrl', 'lyric'],
      qualitys: ['128k', '320k'],
    },
  },
})
