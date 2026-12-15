package com.carlx.music;

import android.app.Activity;
import android.content.ContentValues;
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
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/**
 * 车载音乐主界面：全屏 WebView 承载车机 UI。
 *
 * 音源脚本的跨域请求通过自定义域名 lx-local-proxy 交给原生层转发
 * （shouldInterceptRequest + HttpURLConnection），从而免去浏览器 CORS 限制，
 * APK 无需电脑/Node 服务器即可独立运行。
 */
public class MainActivity extends Activity {

    private static final String PROXY_HOST = "lx-local-proxy";
    private static final String LOCAL_URL = "file:///android_asset/index.html";

    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Android 6~9 导出到公共下载目录需存储权限（10+ 走 MediaStore 无需）
        if (Build.VERSION.SDK_INT >= 23 && Build.VERSION.SDK_INT <= 28) {
            requestPermissions(new String[]{ "android.permission.WRITE_EXTERNAL_STORAGE" }, 1);
        }

        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // 车机允许自动播放
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW); // 允许 http 音源
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " CarLXMusic/1.0");
        s.setGeolocationEnabled(true); // 自动主题需要定位

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (PROXY_HOST.equals(uri.getHost())) {
                    return proxyRequest(uri);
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

        // 导出歌单：前端调用 NativeBridge.saveFile(filename, content) 写文件到下载目录
        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void saveFile(String filename, String content) {
                saveExportFile(filename, content);
            }
            @JavascriptInterface
            public void webdavRequest(final String method, final String url, final String auth, final String body, final String cbId) {
                new Thread(new Runnable() {
                    @Override public void run() {
                        final String result = doWebdavRequest(method, url, auth, body);
                        webView.post(new Runnable() {
                            @Override public void run() {
                                String js = "window.__wdCallbacks && window.__wdCallbacks['" + cbId + "'] && window.__wdCallbacks['" + cbId + "'](null," + result + ")";
                                webView.evaluateJavascript(js, null);
                            }
                        });
                    }
                }).start();
            }
        }, "NativeBridge");

        webView.loadUrl(LOCAL_URL);
        setContentView(webView);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    /** 把 lx-local-proxy 的 GET 请求翻译成真实 HTTP 请求（跟随重定向、自动解压、加 CORS 头） */
    private WebResourceResponse proxyRequest(Uri uri) {
        try {
            String target = uri.getQueryParameter("url");
            if (target == null || target.length() == 0) {
                return jsonResponse(400, "{\"ok\":false,\"error\":\"missing url\"}");
            }
            String method = uri.getQueryParameter("method");
            if (method == null || method.length() == 0) method = "GET";
            method = method.toUpperCase();

            String headersJson = uri.getQueryParameter("headers");
            String bodyStr = uri.getQueryParameter("body");
            int timeout = 15000;
            try { timeout = Integer.parseInt(uri.getQueryParameter("timeout")); } catch (Exception ignore) {}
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
            // 以下头由连接层控制，转发会被拒绝或干扰透明解压
            headers.remove("host");
            headers.remove("Host");
            headers.remove("accept-encoding");
            headers.remove("Accept-Encoding");
            headers.remove("content-length");
            headers.remove("Content-Length");

            byte[] bodyBytes = null;
            if (bodyStr != null && bodyStr.length() > 0
                    && !"GET".equals(method) && !"HEAD".equals(method)) {
                bodyBytes = bodyStr.getBytes("UTF-8");
            }

            String currentUrl = target;
            int redirects = 0;
            while (true) {
                HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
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
                    conn.setRequestProperty("User-Agent",
                            "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36");
                }
                if (bodyBytes != null) {
                    conn.setDoOutput(true);
                    OutputStream os = conn.getOutputStream();
                    os.write(bodyBytes);
                    os.flush();
                    os.close();
                }

                int code = conn.getResponseCode();
                String location = conn.getHeaderField("Location");
                if ((code == 301 || code == 302 || code == 303 || code == 307 || code == 308)
                        && location != null && redirects < 6) {
                    try {
                        currentUrl = new URL(new URL(currentUrl), location).toString();
                    } catch (Exception e) {
                        currentUrl = location;
                    }
                    if (code == 303) { method = "GET"; bodyBytes = null; }
                    redirects++;
                    try { conn.disconnect(); } catch (Exception ignore) {}
                    continue;
                }

                InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                if (in == null) in = new ByteArrayInputStream(new byte[0]);

                String ctype = conn.getContentType();
                String mime = "text/plain";
                String enc = "UTF-8";
                if (ctype != null) {
                    int semi = ctype.indexOf(';');
                    mime = semi > 0 ? ctype.substring(0, semi).trim() : ctype.trim();
                    int ci = ctype.indexOf("charset=");
                    if (ci > 0) {
                        enc = ctype.substring(ci + 8).replace("\"", "").trim();
                        int sp = enc.indexOf(';');
                        if (sp > 0) enc = enc.substring(0, sp).trim();
                        if (enc.length() == 0) enc = "UTF-8";
                    }
                }

                Map<String, String> respHeaders = new HashMap<String, String>();
                for (Map.Entry<String, List<String>> h : conn.getHeaderFields().entrySet()) {
                    if (h.getKey() == null || h.getValue() == null || h.getValue().isEmpty()) continue;
                    respHeaders.put(h.getKey(), h.getValue().get(0));
                }
                respHeaders.put("Access-Control-Allow-Origin", "*");

                return new WebResourceResponse(mime, enc, code, "OK", respHeaders, in);
            }
        } catch (Exception e) {
            String msg = e.getMessage() == null ? "proxy error" : e.getMessage().replace("\"", "'");
            return jsonResponse(502, "{\"ok\":false,\"error\":\"" + msg + "\"}");
        }
    }

    private WebResourceResponse jsonResponse(int code, String json) {
        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Content-Type", "application/json");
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
                fos.write(data);
                fos.flush();
                fos.close();
            }
            toast("歌单已导出到「下载」目录：" + filename);
        } catch (Exception e) {
            toast("导出失败：" + (e.getMessage() == null ? "未知错误" : e.getMessage()));
        }
    }

    /** 原生 WebDAV 请求（多端同步用，坚果云等国内可达；免浏览器 CORS） */
    private String doWebdavRequest(String method, String url, String auth, String body) {
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(20000);
            if (auth != null && auth.length() > 0) conn.setRequestProperty("Authorization", auth);
            if ("PUT".equals(method) || "POST".equals(method)) {
                conn.setDoOutput(true);
                byte[] data = body == null ? new byte[0] : body.getBytes("UTF-8");
                OutputStream os = conn.getOutputStream();
                os.write(data);
                os.flush();
                os.close();
            }
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            if (in != null) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                try { in.close(); } catch (Exception ignore) {}
            }
            JSONObject o = new JSONObject();
            o.put("ok", code >= 200 && code < 300);
            o.put("status", code);
            o.put("body", new String(bos.toByteArray(), "UTF-8"));
            return o.toString();
        } catch (Exception e) {
            String msg = e.getMessage() == null ? "network error" : e.getMessage();
            return "{\"ok\":false,\"status\":0,\"error\":\"" + msg.replace("\"", "'") + "\"}";
        }
    }

    private void toast(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                android.widget.Toast.makeText(MainActivity.this, msg,
                        android.widget.Toast.LENGTH_LONG).show();
            }
        });
    }
}
