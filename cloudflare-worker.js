/**
 * 车载音乐 · 自有域名反向代理（Cloudflare Worker）
 *
 * 用途：把你的自定义域名（如 music.example.com）指向网页版分享链接，
 *      车机只需访问干净的自定义域名，无需记住带 sharecode 的长链接。
 *
 * 部署步骤：
 *   1) 域名 NS 接入 Cloudflare（免费），或在该域名下创建此 Worker 路由。
 *   2) Cloudflare 控制台 → Workers & Pages → Create Worker → 粘贴本文件全部内容 → Deploy。
 *   3) Worker → Settings → Triggers → Custom Domains → 添加 music.example.com。
 *   4) 车机浏览器收藏 https://music.example.com 即可。
 *
 * 注意：若将来重新发布后 sharecode 变化，只需改下面两个常量重新部署 Worker。
 *       正常情况下同一目录覆盖发布会保留原链接与 sharecode。
 */

const ORIGIN = 'https://car-lx-music.app.workbuddy.host';
const SHARECODE = 'R24HXIUL2U';

export default {
  async fetch(request) {
    const url = new URL(request.url);

    // 目标地址：保留路径与查询参数，并注入 sharecode 完成鉴权
    const target = new URL(url.pathname + url.search, ORIGIN);
    target.searchParams.set('sharecode', SHARECODE);

    // 用原始 request 重建请求：method / headers / body（含 POST 代理）自动透传
    const upstream = new Request(target.toString(), request);

    let resp;
    try {
      resp = await fetch(upstream, { redirect: 'manual' });
    } catch (e) {
      return new Response('上游连接失败：' + (e && e.message ? e.message : e), { status: 502 });
    }

    const respHeaders = new Headers(resp.headers);
    // 平台下发的 Cookie 绑定在 .app.workbuddy.host，自定义域名下无效；
    // 去掉 Domain 属性后浏览器会把它绑定到当前自定义域名，保持会话。
    const setCookie = respHeaders.get('set-cookie');
    if (setCookie) {
      respHeaders.set('set-cookie', setCookie.replace(/;\s*Domain=[^;]+/gi, ''));
    }

    return new Response(resp.body, {
      status: resp.status,
      statusText: resp.statusText,
      headers: respHeaders,
    });
  },
};
