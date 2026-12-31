package com.carlx.music;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.URL;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import javax.net.ssl.SSLContext;

/**
 * 车载音乐主界面：全屏 WebView 承载车机 UI。
 *
 * 音源请求统一走原生 HTTP 层（JS Bridge），返回与 Node /api/proxy 一致的包装 JSON：
 *   { ok, statusCode, statusMessage, contentType, headers, body, error }
 * 这样 Web 版和 APK 版共用同一套前端解析逻辑。
 *
 * 可选 HTTP 代理（复用手机/服务器上的 Clash）：
 *   原生层所有请求（音源、同步）经 Proxy(Type.HTTP) 转发，车机无需安装 Clash 内核。
 */
public class MainActivity extends Activity {

    private static final String LOCAL_URL = "file:///android_asset/index.html";
    /** v3.0.0：在线版入口——网页更新即时生效，无需重装 APK（从 2.0.x 恢复） */
    private static final String REMOTE_URL = "https://carmusic.chrishub.top/";
    private static final String PREFS = "carlx_prefs";
    private static final String APP_VER = "3.0.0";
    private static final int REQ_STORAGE = 1;
    private static final int REQ_LOCATION = 2;
    private static final String KEY_PROXY_ON = "proxy_on";
    private static final String KEY_PROXY_HOST = "proxy_host";
    private static final String KEY_PROXY_PORT = "proxy_port";

    private WebView webView;
    private FrameLayout rootLayout;
    private TextView loadingText;
    private TextView offlineBanner;
    private boolean fellBackToLocal = false;
    private boolean checkingNet = false;
    private int loadRetryCount = 0;
    private boolean proxyOn = false;
    private String proxyHost = "";
    private int proxyPort = 7890;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        loadProxy();

        // Android 6~9 导出到公共下载目录需存储权限（10+ 走 MediaStore 无需）
        if (Build.VERSION.SDK_INT >= 23 && Build.VERSION.SDK_INT <= 28) {
            requestPermissions(new String[]{ "android.permission.WRITE_EXTERNAL_STORAGE" }, REQ_STORAGE);
        }
        // v2.0.3：定位运行时权限（老版本只声明不申请，Android 6+ 定位一直失败）
        requestLocationPermission();

        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // 车机允许自动播放
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " CarLXMusic/" + APP_VER);
        s.setGeolocationEnabled(true); // 自动主题需要定位

        // 兼容旧版前端：lx-local-proxy 的 GET 请求也翻译成包装 JSON
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleExternalUrl(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleExternalUrl(request.getUrl() == null ? "" : request.getUrl().toString());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("lx-local-proxy".equals(uri.getHost())) {
                    String method = uri.getQueryParameter("method");
                    if (method == null || method.length() == 0) method = "GET";
                    String result = doHttpRequest(method, uri.getQueryParameter("url"),
                            uri.getQueryParameter("headers"), uri.getQueryParameter("body"),
                            uri.getQueryParameter("timeout"));
                    return jsonResponse(200, result);
                }
                return null;
            }

            /** 页面加载完成 → 隐藏「正在连接」遮罩，并重新注入令牌（页面重载后 window 是全新的） */
            @Override
            public void onPageFinished(WebView view, String url) {
                if (loadingText != null) loadingText.setVisibility(View.GONE);
                if (offlineBanner != null && url != null && url.startsWith("http") && !fellBackToLocal) {
                    offlineBanner.setVisibility(View.GONE);
                }
                injectToken();
            }

            /** 主页面加载失败 → 先探测真实网络：可达则重试，不可达才切兜底并显式提示离线模式 */
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
                if (Build.VERSION.SDK_INT >= 23 && request.isForMainFrame() && !fellBackToLocal) {
                    handleMainFrameError();
                }
            }

            /** Android 5.x（API 21/22）走旧回调 */
            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (Build.VERSION.SDK_INT < 23 && !fellBackToLocal) {
                    handleMainFrameError();
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin,
                    android.webkit.GeolocationPermissions.Callback callback) {
                callback.invoke(origin, true, false); // 允许定位
            }
        });

        // JS Bridge：写文件 / 通用 HTTP / 同步代理配置 / WebDAV（兼容旧前端）
        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void saveFile(String filename, String content) {
                saveExportFile(filename, content);
            }

            /** 统一 HTTP 请求入口：所有第三方 API 与云同步都经此通道，可走 HTTP 代理 */
            @JavascriptInterface
            public void httpRequest(final String method, final String url, final String headers,
                                    final String body, final String timeout, final String cbId) {
                new Thread(new Runnable() {
                    @Override public void run() {
                        // v2.0.1：任何异常（含 Error）都必须回一次 JS，否则前端会永久等待
                        String result;
                        try {
                            result = doHttpRequest(method, url, headers, body, timeout);
                        } catch (Throwable t) {
                            result = errorJson(t);
                        }
                        callJs(cbId, result);
                    }
                }).start();
            }

            @JavascriptInterface
            public void setProxy(String enabled, String host, String port) {
                proxyOn = "1".equals(enabled) || "true".equalsIgnoreCase(enabled);
                proxyHost = host == null ? "" : host.trim();
                try { proxyPort = Integer.parseInt(port == null ? "" : port.trim()); }
                catch (Exception ignore) { proxyPort = 7890; }
                SharedPreferences.Editor ed = getSharedPreferences(PREFS, 0).edit();
                ed.putBoolean(KEY_PROXY_ON, proxyOn);
                ed.putString(KEY_PROXY_HOST, proxyHost);
                ed.putInt(KEY_PROXY_PORT, proxyPort);
                ed.apply();
            }

            @JavascriptInterface
            public String getProxy() {
                try {
                    JSONObject o = new JSONObject();
                    o.put("on", proxyOn);
                    o.put("host", proxyHost);
                    o.put("port", proxyPort);
                    return o.toString();
                } catch (Exception e) { return "{\"on\":false}"; }
            }

            /** v2.0：交给系统浏览器 / 下载器 / 安装器处理（APK 在线更新用） */
            @JavascriptInterface
            public void openUrl(final String url) {
                runOnUiThread(new Runnable() {
                    @Override public void run() { openExternal(url); }
                });
            }

            /**
             * v2.0.7：应用内下载更新包，下载完成后自动拉起系统安装器。
             * 旧版「立即更新」只是把 APK 地址丢给系统浏览器，车机没有浏览器或
             * 浏览器下载目录找不到文件时等于没法更新（用户最后只能 U 盘拷）。
             * 这里改用系统 DownloadManager：后台下载、通知栏可见、完成后
             * 用 DownloadManager 自己的 content:// URI 触发安装（不需要 FileProvider）。
             */
            @JavascriptInterface
            public void downloadApk(final String url, final String fileName) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        try {
                            startApkDownload(url, fileName);
                        } catch (Throwable t) {
                            toast("下载启动失败：" + t.getClass().getSimpleName() + " " + t.getMessage());
                        }
                    }
                });
            }

            @JavascriptInterface
            public void webdavRequest(final String method, final String url, final String auth,
                                      final String body, final String cbId) {
                new Thread(new Runnable() {
                    @Override public void run() {
                        String h = "{}";
                        if (auth != null && auth.length() > 0) {
                            try { h = new JSONObject().put("Authorization", auth).toString(); }
                            catch (Exception ignore) {}
                        }
                        String result;
                        try {
                            result = doHttpRequest(method, url, h, body, "15000");
                        } catch (Throwable t) {
                            result = errorJson(t);
                        }
                        callJs(cbId, result);
                    }
                }).start();
            }

            /**
             * v2.0.1 诊断：系统与运行环境信息（一次性字符串，前端直接打印）
             */
            @JavascriptInterface
            public String diagInfo() {
                try {
                    JSONObject o = new JSONObject();
                    o.put("model", Build.MODEL);
                    o.put("brand", Build.BRAND);
                    o.put("android", Build.VERSION.RELEASE);
                    o.put("sdk", Build.VERSION.SDK_INT);
                    o.put("app", APP_VER);
                    o.put("proxyOn", proxyOn);
                    o.put("proxy", proxyHost + ":" + proxyPort);
                    o.put("time", new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
                            .format(new java.util.Date()));
                    o.put("tz", java.util.TimeZone.getDefault().getID());
                    return o.toString();
                } catch (Throwable t) {
                    return "{\"error\":\"" + t.getClass().getSimpleName() + "\"}";
                }
            }

            /**
             * v2.0.1 诊断：底层网络分段探测（DNS / TCP / TLS），异步回调，避免阻塞 JS 线程。
             * 回调内容：{ ok, dnsMs, ip, tcpMs, tlsMs, protocol, error }
             */
            @JavascriptInterface
            public void probe(final String host, final String cbId) {
                new Thread(new Runnable() {
                    @Override public void run() {
                        callJs(cbId, probeHost(host));
                    }
                }).start();
            }

            /**
             * v2.0.3 定位：GPS / 网络 / 最后已知位置依次兜底，异步回调
             * 回调内容：{ ok, lat, lng, provider, acc, ageMs } 或 { ok:false, error }
             */
            @JavascriptInterface
            public void getLocation(final String cbId) {
                new Thread(new Runnable() {
                    @Override public void run() {
                        String result;
                        try {
                            result = fetchLocation();
                        } catch (Throwable t) {
                            result = locError((t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
                        }
                        callJs(cbId, result);
                    }
                }).start();
            }
            /** v3.0.0：同步令牌（页面重载后异步注入可能来不及，前端可直接同步取） */
            @JavascriptInterface
            public String getToken() {
                String t = carlxToken();
                return t == null ? "" : t;
            }
        }, "NativeBridge");

        // v3.0.0：在线优先加载线上最新版（网页更新即时生效，无需重装 APK）。
        // 加载失败 → onReceivedError → handleMainFrameError() 探活：可达重试，不通才切内置兜底并提示离线模式。
        rootLayout = new FrameLayout(this);
        rootLayout.addView(webView);

        loadingText = new TextView(this);
        loadingText.setText("🎵\n车载音乐 · 正在连接…\n\n（网络较慢时请稍等几秒）");
        loadingText.setTextColor(0xFF93A0B4);
        loadingText.setTextSize(17);
        loadingText.setLineSpacing(6, 1);
        loadingText.setGravity(Gravity.CENTER);
        loadingText.setBackgroundColor(0xFF0A0D14);
        rootLayout.addView(loadingText, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        offlineBanner = new TextView(this);
        offlineBanner.setText("离线模式 · 当前为内置旧版，联网后重启应用即恢复最新版");
        offlineBanner.setTextColor(0xFFFFE08A);
        offlineBanner.setTextSize(14);
        offlineBanner.setGravity(Gravity.CENTER);
        offlineBanner.setBackgroundColor(0xE6402A00);
        offlineBanner.setPadding(16, 10, 16, 10);
        offlineBanner.setVisibility(View.GONE);
        rootLayout.addView(offlineBanner, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP));

        setContentView(rootLayout);
        webView.loadUrl(REMOTE_URL);

        // v2.0.12 安全修复：同步令牌由壳层注入（不再硬编码进公开仓库的 app.js）。
        // 令牌值编译期由 build-apk.sh 从 android/signing/carlx-token.txt 读入（见 -D CARLX_TOKEN）。
        try {
            String token = carlxToken();
            if (token != null && token.length() > 0) {
                final String js = "window.CARLX_TOKEN=" + JSONObject.quote(token) + ";";
                webView.post(new Runnable() {
                    @Override public void run() {
                        try { webView.evaluateJavascript(js, null); } catch (Throwable ignore) {}
                    }
                });
            }
        } catch (Throwable ignore) {}
    }

    /** 读取注入用令牌：BuildConfig 字段优先，缺省回退环境同源的 asset 明文（由构建脚本生成/删除） */
    private String carlxToken() {
        try {
            return getAssets().open("carlx-token.txt") != null ? readAssetText("carlx-token.txt") : "";
        } catch (Throwable t) { return ""; }
    }

    private String readAssetText(String name) {
        try {
            java.io.InputStream is = getAssets().open(name);
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096]; int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            is.close();
            return bos.toString("UTF-8").trim();
        } catch (Throwable t) { return ""; }
    }

    /** v3.0.0：每次页面加载完成后重新注入令牌（页面重载后 window 是全新的，onCreate 那次注入会丢） */
    private void injectToken() {
        try {
            final String token = carlxToken();
            if (token == null || token.length() == 0) return;
            final String js = "window.CARLX_TOKEN=" + JSONObject.quote(token) + ";";
            webView.post(new Runnable() {
                @Override public void run() {
                    try { webView.evaluateJavascript(js, null); } catch (Throwable ignore) {}
                }
            });
        } catch (Throwable ignore) {}
    }

    /**
     * v3.0.0：主页面加载失败 → 先用原生 HTTP 探活：站点可达（只是 WebView 慢/偶发失败）→ 重试最多 2 次；
     * 站点不可达 或 重试用尽 → 切到内置兜底页，并顶部挂「离线模式」横幅（不再静默退回旧版让人误以为功能没了）。
     */
    private void handleMainFrameError() {
        if (checkingNet || fellBackToLocal) return;
        checkingNet = true;
        new Thread(new Runnable() {
            @Override public void run() {
                String r = doHttpRequest("GET", REMOTE_URL, "{}", "", "8000");
                boolean netOk = false;
                try { netOk = new JSONObject(r).optInt("statusCode", 0) > 0; } catch (Exception ignore) {}
                final boolean ok = netOk;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        checkingNet = false;
                        if (ok && loadRetryCount < 2) {
                            loadRetryCount++;
                            toast("网络较慢，正在重试连接（第 " + loadRetryCount + " 次）…");
                            webView.loadUrl(REMOTE_URL);
                            return;
                        }
                        fellBackToLocal = true;
                        if (loadingText != null) loadingText.setVisibility(View.GONE);
                        if (offlineBanner != null) {
                            offlineBanner.setText(ok
                                    ? "加载失败 · 当前为内置旧版，联网后重启应用即恢复最新版"
                                    : "离线模式 · 当前为内置旧版，联网后重启应用即恢复最新版");
                            offlineBanner.setVisibility(View.VISIBLE);
                        }
                        toast(ok
                                ? "线上版加载较慢，已切到内置版本；联网后重启恢复最新版"
                                : "当前无网络，已进入离线模式；联网后重启应用恢复在线");
                        webView.loadUrl(LOCAL_URL);
                    }
                });
            }
        }).start();
    }

    /**
     * v2.0：WebView 内点击链接的去向判断。
     * 返回 true 表示已交给系统处理（WebView 不再自行加载）。
     *  - .apk 下载链接：交给系统下载器/安装器（application/vnd.android.package-archive）
     *  - 非本站域名（非 file:///android_asset、非 localhost）的 http(s) 链接：交给系统浏览器
     * 注意：lx-local-proxy 与本站页面路由仍由 WebView 自行处理，代理逻辑不受影响。
     */
    private boolean handleExternalUrl(String url) {
        if (url == null || url.length() == 0) return false;
        String lower = url.toLowerCase(Locale.US);
        String pathOnly = lower;
        int q = pathOnly.indexOf('?');
        if (q > 0) pathOnly = pathOnly.substring(0, q);

        if (pathOnly.endsWith(".apk")) {
            openExternal(url);
            return true;
        }
        if (!(lower.startsWith("http://") || lower.startsWith("https://"))) {
            return false; // file://、lx-local-proxy、about: 等继续由 WebView 处理
        }
        if (lower.startsWith("file:///android_asset/")) return false;

        String host = "";
        try { host = Uri.parse(url).getHost(); } catch (Exception ignore) {}
        if (host == null) host = "";
        host = host.toLowerCase(Locale.US);
        boolean localHost = host.length() == 0 || "localhost".equals(host)
                || "127.0.0.1".equals(host) || "lx-local-proxy".equals(host);
        if (localHost) return false;

        openExternal(url);
        return true;
    }

    /** 用系统 Intent 打开链接；.apk 显式声明安装包类型，让系统下载器/安装器接住 */
    private void openExternal(String url) {
        if (url == null || url.length() == 0) return;
        try {
            String lower = url.toLowerCase(Locale.US);
            Intent intent;
            if (lower.contains(".apk")) {
                intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.setType("application/vnd.android.package-archive");
            } else {
                intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            toast("无法打开链接：" + (e.getMessage() == null ? "未知错误" : e.getMessage()));
        }
    }

    private void loadProxy() {
        SharedPreferences p = getSharedPreferences(PREFS, 0);
        proxyOn = p.getBoolean(KEY_PROXY_ON, false);
        proxyHost = p.getString(KEY_PROXY_HOST, "");
        proxyPort = p.getInt(KEY_PROXY_PORT, 7890);
    }

    /**
     * v2.0.7：用系统 DownloadManager 下载更新包，完成后自动拉起安装器。
     * 不依赖浏览器、不需要 FileProvider，也不写私有目录（避免用户找不到文件）。
     */
    private void startApkDownload(final String url, final String fileName) {
        if (url == null || url.length() == 0) { toast("更新地址缺失"); return; }
        final android.app.DownloadManager dm =
                (android.app.DownloadManager) getSystemService(android.content.Context.DOWNLOAD_SERVICE);
        if (dm == null) { toast("系统下载服务不可用，已改用浏览器"); openExternal(url); return; }
        String name = fileName == null || fileName.length() == 0 ? "CarLXMusic-update.apk" : fileName;
        if (!name.toLowerCase(Locale.US).endsWith(".apk")) name = name + ".apk";
        try {
            android.app.DownloadManager.Request r =
                    new android.app.DownloadManager.Request(Uri.parse(url));
            r.setTitle("CarLXMusic 更新");
            r.setDescription("正在下载 " + name);
            r.setMimeType("application/vnd.android.package-archive");
            r.setNotificationVisibility(
                    android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            r.setAllowedOverMetered(true);
            r.setAllowedOverRoaming(true);
            final long id = dm.enqueue(r);

            android.content.BroadcastReceiver recv = new android.content.BroadcastReceiver() {
                @Override public void onReceive(android.content.Context c, Intent i) {
                    long got = i.getLongExtra(android.app.DownloadManager.EXTRA_DOWNLOAD_ID, -1);
                    if (got != id) return;
                    try { c.unregisterReceiver(this); } catch (Throwable ignore) {}
                    try {
                        Uri apkUri = dm.getUriForDownloadedFile(id);
                        if (apkUri == null) { toast("下载失败，请检查网络后重试"); return; }
                        Intent it = new Intent(Intent.ACTION_VIEW);
                        it.setDataAndType(apkUri, "application/vnd.android.package-archive");
                        it.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(it);
                    } catch (Throwable t) {
                        toast("无法拉起安装：" + (t.getMessage() == null ? "未知错误" : t.getMessage()));
                    }
                }
            };
            registerReceiver(recv,
                    new android.content.IntentFilter(android.app.DownloadManager.ACTION_DOWNLOAD_COMPLETE));
            toast("已开始下载更新包，完成后自动弹出安装");
        } catch (Throwable t) {
            toast("下载启动失败，已改用浏览器：" + (t.getMessage() == null ? "" : t.getMessage()));
            openExternal(url);
        }
    }

    /** v2.0.1：把任何 Throwable 包装成前端认识的 JSON，保证回调一定有内容 */
    private String errorJson(Throwable t) {
        JSONObject o = new JSONObject();
        try {
            String msg = t == null ? "unknown"
                    : (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
            if (msg.length() > 300) msg = msg.substring(0, 300);
            o.put("ok", false);
            o.put("statusCode", 0);
            o.put("error", msg);
        } catch (Exception ignore) {}
        return o.toString();
    }

    /** v2.0.3：申请定位运行时权限（已授权则跳过） */
    private void requestLocationPermission() {
        try {
            if (Build.VERSION.SDK_INT >= 23
                    && checkSelfPermission("android.permission.ACCESS_FINE_LOCATION")
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{
                        "android.permission.ACCESS_FINE_LOCATION",
                        "android.permission.ACCESS_COARSE_LOCATION"}, REQ_LOCATION);
            }
        } catch (Throwable ignore) {}
    }

    private String locError(String msg) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", false);
            o.put("error", msg == null ? "定位失败" : msg);
        } catch (Exception ignore) {}
        return o.toString();
    }

    /**
     * v2.0.3：取一次定位。先看最后已知位置，再对 GPS / 网络 provider 各订阅一次位置更新，
     * 最多等 8 秒，谁先回来用谁（车机自带 GPS，通常 1~3 秒内就有结果）。
     */
    private String fetchLocation() {
        try {
            if (Build.VERSION.SDK_INT >= 23
                    && checkSelfPermission("android.permission.ACCESS_FINE_LOCATION")
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(new Runnable() {
                    @Override public void run() { requestLocationPermission(); }
                });
                return locError("未授权定位（已弹出授权框，授权后重试）");
            }

            android.location.LocationManager lm =
                    (android.location.LocationManager) getSystemService(LOCATION_SERVICE);
            if (lm == null) return locError("系统定位服务不可用");

            final android.location.Location[] box = new android.location.Location[1];
            final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);

            android.location.LocationListener li = new android.location.LocationListener() {
                @Override public void onLocationChanged(android.location.Location loc) {
                    if (loc != null) { box[0] = loc; latch.countDown(); }
                }
                @Override public void onProviderEnabled(String provider) {}
                @Override public void onProviderDisabled(String provider) {}
                @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
            };

            // 先用最后已知位置兜底（车机刚开机时可能立刻有值）
            for (String p : new String[]{ android.location.LocationManager.GPS_PROVIDER,
                    android.location.LocationManager.NETWORK_PROVIDER }) {
                try {
                    if (!lm.isProviderEnabled(p)) continue;
                    android.location.Location last = lm.getLastKnownLocation(p);
                    if (last != null && (box[0] == null || last.getTime() > box[0].getTime())) box[0] = last;
                } catch (Throwable ignore) {}
            }

            // 再订阅一次实时更新，最多等 8 秒
            boolean listening = false;
            for (String p : new String[]{ android.location.LocationManager.GPS_PROVIDER,
                    android.location.LocationManager.NETWORK_PROVIDER,
                    android.location.LocationManager.PASSIVE_PROVIDER }) {
                try {
                    if (!lm.isProviderEnabled(p)) continue;
                    lm.requestLocationUpdates(p, 0L, 0f, li, getMainLooper());
                    listening = true;
                } catch (Throwable ignore) {}
            }
            if (listening) {
                try { latch.await(8, java.util.concurrent.TimeUnit.SECONDS); } catch (Exception ignore) {}
                try { lm.removeUpdates(li); } catch (Throwable ignore) {}
            }

            android.location.Location loc = box[0];
            if (loc == null) return locError("8 秒内未取到定位（确认车机 GPS 已定位或网络定位可用）");

            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("lat", loc.getLatitude());
            o.put("lng", loc.getLongitude());
            String prov = loc.getProvider() == null ? "" : loc.getProvider();
            o.put("provider", "gps".equals(prov) ? "GPS" : (prov.length() > 0 ? prov : "系统"));
            if (loc.hasAccuracy()) o.put("acc", Math.round(loc.getAccuracy()));
            o.put("ageMs", System.currentTimeMillis() - loc.getTime());
            return o.toString();
        } catch (Throwable t) {
            return locError(t.getClass().getSimpleName());
        }
    }

    /** v2.0.1：底层分段探测，DNS 解析 / TCP 443 / TLS 握手逐段计时，定位网络断点 */
    private String probeHost(String host) {
        JSONObject o = new JSONObject();
        long t0All = System.currentTimeMillis();
        java.net.Socket socket = null;
        javax.net.ssl.SSLSocket ssl = null;
        try {
            if (host == null || host.length() == 0) {
                o.put("ok", false);
                o.put("error", "missing host");
                return o.toString();
            }
            long t0 = System.currentTimeMillis();
            java.net.InetAddress[] addrs = java.net.InetAddress.getAllByName(host);
            o.put("dnsMs", System.currentTimeMillis() - t0);
            String ip = (addrs != null && addrs.length > 0) ? addrs[0].getHostAddress() : "";
            o.put("ip", ip);

            long t1 = System.currentTimeMillis();
            socket = new java.net.Socket();
            socket.connect(new InetSocketAddress(ip.length() > 0 ? ip : host, 443), 5000);
            o.put("tcpMs", System.currentTimeMillis() - t1);

            long t2 = System.currentTimeMillis();
            ssl = (javax.net.ssl.SSLSocket) javax.net.ssl.SSLContext.getDefault()
                    .getSocketFactory().createSocket(socket, host, 443, true);
            ssl.startHandshake();
            o.put("tlsMs", System.currentTimeMillis() - t2);
            o.put("protocol", ssl.getSession().getProtocol());
            o.put("ok", true);
        } catch (Throwable e) {
            try {
                o.put("ok", false);
                String msg = e.getMessage() == null ? "" : e.getMessage();
                o.put("error", e.getClass().getSimpleName() + (msg.length() > 0 ? ": " + msg : ""));
            } catch (Exception ignore) {}
        } finally {
            try { if (ssl != null) ssl.close(); } catch (Exception ignore) {}
            try { if (socket != null) socket.close(); } catch (Exception ignore) {}
            try { o.put("totalMs", System.currentTimeMillis() - t0All); } catch (Exception ignore) {}
        }
        return o.toString();
    }

    private void callJs(final String cbId, final String json) {
        if (cbId == null || cbId.length() == 0) return;
        final String safe = (json == null || json.length() == 0) ? "null" : json;
        final String js = "window.__lxHttpCallbacks && window.__lxHttpCallbacks['" + cbId
                + "'] && window.__lxHttpCallbacks['" + cbId + "'](" + safe + ")";
        try {
            webView.post(new Runnable() {
                @Override public void run() {
                    try { webView.evaluateJavascript(js, null); } catch (Throwable ignore) {}
                }
            });
        } catch (Throwable ignore) {}
    }

    /** 统一 HTTP 请求：跟随重定向、解压、代理、超时，返回前端一致的包装 JSON 字符串 */
    private String doHttpRequest(String method, String url, String headersJson, String bodyStr, String timeoutStr) {
        JSONObject out = new JSONObject();
        try {
            if (url == null || url.length() == 0) {
                out.put("ok", false); out.put("statusCode", 0); out.put("error", "missing url");
                return out.toString();
            }
            if (method == null || method.length() == 0) method = "GET";
            method = method.toUpperCase(Locale.US);

            int timeout = 15000;
            try { timeout = Integer.parseInt(timeoutStr); } catch (Exception ignore) {}
            if (timeout <= 0) timeout = 15000;

            Map<String, String> headers = new HashMap<String, String>();
            if (headersJson != null && headersJson.length() > 0) {
                try {
                    JSONObject jo = new JSONObject(headersJson);
                    Iterator<String> it = jo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        Object v = jo.opt(k);
                        if (v != null) headers.put(k, String.valueOf(v));
                    }
                } catch (Exception ignore) {}
            }
            headers.remove("host"); headers.remove("Host");
            headers.remove("accept-encoding"); headers.remove("Accept-Encoding");
            headers.remove("content-length"); headers.remove("Content-Length");

            byte[] bodyBytes = null;
            if (bodyStr != null && bodyStr.length() > 0
                    && !"GET".equals(method) && !"HEAD".equals(method)) {
                bodyBytes = bodyStr.getBytes("UTF-8");
            }

            String currentUrl = url;
            int redirects = 0;
            while (true) {
                HttpURLConnection conn = openConnection(currentUrl);
                conn.setRequestMethod(method);
                conn.setConnectTimeout(timeout);
                conn.setReadTimeout(timeout);
                conn.setInstanceFollowRedirects(false);
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    try { conn.setRequestProperty(e.getKey(), e.getValue()); } catch (Exception ignore) {}
                }
                if (!headers.containsKey("Accept") && !headers.containsKey("accept")) {
                    conn.setRequestProperty("Accept", "*/*");
                }
                if (!headers.containsKey("User-Agent") && !headers.containsKey("user-agent")) {
                    conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) AppleWebKit/537.36");
                }
                if (bodyBytes != null) {
                    conn.setDoOutput(true);
                    OutputStream os = conn.getOutputStream();
                    os.write(bodyBytes); os.flush(); os.close();
                }

                int code = conn.getResponseCode();
                String location = conn.getHeaderField("Location");
                if ((code == 301 || code == 302 || code == 303 || code == 307 || code == 308)
                        && location != null && redirects < 6) {
                    try { currentUrl = new URL(new URL(currentUrl), location).toString(); }
                    catch (Exception e) { currentUrl = location; }
                    if (code == 303) { method = "GET"; bodyBytes = null; }
                    redirects++;
                    try { conn.disconnect(); } catch (Exception ignore) {}
                    continue;
                }

                InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                if (in != null) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    try { in.close(); } catch (Exception ignore) {}
                }

                String ctype = conn.getContentType();
                String mime = "text/plain";
                String enc = "UTF-8";
                if (ctype != null) {
                    int semi = ctype.indexOf(';');
                    mime = semi > 0 ? ctype.substring(0, semi).trim() : ctype.trim();
                    int ci = ctype.toLowerCase(Locale.US).indexOf("charset=");
                    if (ci > 0) {
                        enc = ctype.substring(ci + 8).replace("\"", "").trim();
                        int sp = enc.indexOf(';');
                        if (sp > 0) enc = enc.substring(0, sp).trim();
                        if (enc.length() == 0) enc = "UTF-8";
                    }
                }

                JSONObject respHeaders = new JSONObject();
                for (Map.Entry<String, List<String>> h : conn.getHeaderFields().entrySet()) {
                    if (h.getKey() == null || h.getValue() == null || h.getValue().isEmpty()) continue;
                    try { respHeaders.put(h.getKey(), h.getValue().get(0)); } catch (Exception ignore) {}
                }

                out.put("ok", code >= 200 && code < 400);
                out.put("statusCode", code);
                out.put("statusMessage", conn.getResponseMessage() == null ? "" : conn.getResponseMessage());
                out.put("contentType", mime);
                out.put("headers", respHeaders);
                out.put("body", new String(bos.toByteArray(), enc));
                if (code >= 400) out.put("error", "HTTP " + code);
                return out.toString();
            }
        } catch (Throwable e) {
            // v2.0.1：catch Throwable 并且带上异常类名
            // （UnknownHostException=DNS、SSLHandshakeException=证书/TLS、SocketTimeout=超时，一眼能认出断点）
            try {
                String raw = e.getMessage() == null ? "" : e.getMessage();
                String msg = e.getClass().getSimpleName() + (raw.length() > 0 ? ": " + raw : "");
                out.put("ok", false);
                out.put("statusCode", 0);
                out.put("error", msg.length() > 300 ? msg.substring(0, 300) : msg);
            } catch (Exception ignore) {}
            return out.toString();
        }
    }

    private HttpURLConnection openConnection(String urlStr) throws Exception {
        URL u = new URL(urlStr);
        HttpURLConnection conn;
        if (proxyOn && proxyHost.length() > 0 && proxyPort > 0) {
            Proxy p = new Proxy(Proxy.Type.HTTP, new InetSocketAddress(proxyHost, proxyPort));
            conn = (HttpURLConnection) u.openConnection(p);
        } else {
            conn = (HttpURLConnection) u.openConnection();
        }
        // 老车机强制启用 TLS 1.2（保留证书校验，不关闭安全验证）
        try {
            if ("https".equalsIgnoreCase(u.getProtocol())) {
                SSLContext sc = SSLContext.getInstance("TLSv1.2");
                sc.init(null, null, null);
                ((javax.net.ssl.HttpsURLConnection) conn).setSSLSocketFactory(sc.getSocketFactory());
            }
        } catch (Exception ignore) {}
        return conn;
    }

    private WebResourceResponse jsonResponse(int code, String json) {
        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Content-Type", "application/json; charset=utf-8");
        headers.put("Access-Control-Allow-Origin", "*");
        return new WebResourceResponse("application/json", "UTF-8", code, "OK", headers,
                new ByteArrayInputStream(json.getBytes()));
    }

    /** 把导出内容写入公共「下载」目录（Android 10+ 用 MediaStore，9 及以下直接写文件） */
    private void saveExportFile(String filename, String content) {
        try {
            byte[] data = content.getBytes("UTF-8");
            boolean isJson = filename != null && filename.toLowerCase(Locale.US).endsWith(".json");
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                values.put(MediaStore.Downloads.MIME_TYPE, isJson ? "application/json" : "text/plain");
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri != null) {
                    OutputStream os = getContentResolver().openOutputStream(uri);
                    if (os != null) { os.write(data); os.flush(); os.close(); }
                }
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists()) dir.mkdirs();
                File f = new File(dir, filename);
                FileOutputStream fos = new FileOutputStream(f);
                fos.write(data); fos.flush(); fos.close();
            }
            toast((isJson ? "歌单已导出到「下载」目录：" : "已保存到「下载」目录：") + filename);
        } catch (Exception e) {
            toast("导出失败：" + (e.getMessage() == null ? "未知错误" : e.getMessage()));
        }
    }

    private void toast(final String msg) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                android.widget.Toast.makeText(MainActivity.this, msg, android.widget.Toast.LENGTH_LONG).show();
            }
        });
    }
}
