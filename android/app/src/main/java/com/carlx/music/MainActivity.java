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
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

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
    private static final String PREFS = "carlx_prefs";
    private static final String KEY_PROXY_ON = "proxy_on";
    private static final String KEY_PROXY_HOST = "proxy_host";
    private static final String KEY_PROXY_PORT = "proxy_port";

    private WebView webView;
    private boolean proxyOn = false;
    private String proxyHost = "";
    private int proxyPort = 7890;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        loadProxy();

        // Android 6~9 导出到公共下载目录需存储权限（10+ 走 MediaStore 无需）
        if (Build.VERSION.SDK_INT >= 23 && Build.VERSION.SDK_INT <= 28) {
            requestPermissions(new String[]{ "android.permission.WRITE_EXTERNAL_STORAGE" }, 1);
        }

        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // 车机允许自动播放
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " CarLXMusic/2.0");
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
                        final String result = doHttpRequest(method, url, headers, body, timeout);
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
                        final String result = doHttpRequest(method, url, h, body, "15000");
                        callJs(cbId, result);
                    }
                }).start();
            }
        }, "NativeBridge");

        webView.loadUrl(LOCAL_URL);
        setContentView(webView);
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

    private void callJs(final String cbId, final String json) {
        if (cbId == null || cbId.length() == 0) return;
        final String js = "window.__lxHttpCallbacks && window.__lxHttpCallbacks['" + cbId
                + "'] && window.__lxHttpCallbacks['" + cbId + "'](" + json + ")";
        webView.post(new Runnable() {
            @Override public void run() { webView.evaluateJavascript(js, null); }
        });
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
        } catch (Exception e) {
            try {
                String msg = e.getMessage() == null ? "network error" : e.getMessage();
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
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                values.put(MediaStore.Downloads.MIME_TYPE, "application/json");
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
            toast("歌单已导出到「下载」目录：" + filename);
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
