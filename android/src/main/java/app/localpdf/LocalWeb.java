package app.localpdf;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.JavascriptInterface;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

final class LocalWeb extends WebView {
    static final String ORIGIN = "https://appassets.androidplatform.net";
    private final MainActivity activity;
    private final ImageExports images;
    private final ExportBridge bridge = new ExportBridge();
    private ValueCallback<Uri[]> chooser;

    LocalWeb(MainActivity activity, boolean convertImages, Uri readerSource) {
        super(activity);
        this.activity = activity;
        images = convertImages ? new ImageExports(activity) : null;
        setBackgroundColor(Ui.BG);
        WebSettings settings = getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setBlockNetworkLoads(true);
        settings.setSupportMultipleWindows(false);
        settings.setTextZoom(Math.round(100 * getResources().getConfiguration().fontScale));
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSafeBrowsingEnabled(false);

        // Service workers use a separate interception path from navigations.
        ServiceWorkerController serviceWorkers = ServiceWorkerController.getInstance();
        serviceWorkers.getServiceWorkerWebSettings().setBlockNetworkLoads(true);
        serviceWorkers.getServiceWorkerWebSettings().setAllowContentAccess(false);
        serviceWorkers.getServiceWorkerWebSettings().setAllowFileAccess(false);
        serviceWorkers.setServiceWorkerClient(new ServiceWorkerClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return responseFor(request.getUrl());
            }
        });

        // The bridge only writes to an app-owned temporary file. The user selects the final path.
        addJavascriptInterface(bridge, "LocalPdfExport");
        setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String path = url.getPath();
                if (images != null && path != null && isLocal(url) && "GET".equals(request.getMethod())) {
                    if (readerSource != null && path.equals("/android-conversion-source.pdf")) {
                        return PdfContent.open(activity.getContentResolver(), readerSource);
                    }
                    WebResourceResponse preview = images.preview(path);
                    if (preview != null) return preview;
                }
                return responseFor(url);
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!isLocal(uri)) return true;
                if (!request.isForMainFrame()) return false;
                String path = uri.getPath();
                if (path == null || path.equals("/") || path.equals("/index.html")) {
                    activity.showHome();
                    return true;
                }
                return !path.endsWith(".html") && !path.substring(1).matches("[a-z0-9-]+");
            }

            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                activity.showHome();
                Toast.makeText(activity, "Android ran out of resources for this tool. Try a smaller file.", Toast.LENGTH_LONG).show();
                return true;
            }
        });
        setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                String[] accepted = params.getAcceptTypes();
                // Android document providers sometimes report office and image files as generic blobs.
                // Let the tool validate the actual format after selection.
                intent.setType(accepted.length == 1 && accepted[0].matches("[a-zA-Z0-9.+-]+/[a-zA-Z0-9.*+-]+")
                        ? accepted[0] : "*/*");
                try {
                    activity.startActivityForResult(intent, MainActivity.PICK_WEB);
                } catch (RuntimeException error) {
                    finishPicker(Activity.RESULT_CANCELED, null);
                }
                return true;
            }
        });
        setDownloadListener((url, agent, disposition, mime, length) -> {
            // The injected script sends blob and data downloads before WebView handles them.
            Toast.makeText(activity, "Use the tool’s Save or Download button to export the file.", Toast.LENGTH_SHORT).show();
        });
    }

    void finishPicker(int result, Intent data) {
        ValueCallback<Uri[]> callback = chooser;
        chooser = null;
        if (callback == null) return;
        ArrayList<Uri> selected = new ArrayList<>();
        if (result == Activity.RESULT_OK && data != null) {
            ClipData files = data.getClipData();
            if (files != null) {
                for (int i = 0; i < files.getItemCount(); i++) {
                    Uri uri = files.getItemAt(i).getUri();
                    if (uri != null && "content".equals(uri.getScheme())) selected.add(uri);
                }
            } else {
                Uri uri = data.getData();
                if (uri != null && "content".equals(uri.getScheme())) selected.add(uri);
            }
        }
        callback.onReceiveValue(selected.isEmpty() ? null : selected.toArray(new Uri[0]));
    }

    void close() {
        bridge.abort();
        if (images != null) images.close();
        if (chooser != null) finishPicker(Activity.RESULT_CANCELED, null);
        removeJavascriptInterface("LocalPdfExport");
        stopLoading();
        destroy();
    }

    private static boolean isLocal(Uri uri) {
        return isOrigin(uri, "appassets.androidplatform.net");
    }

    static boolean isOrigin(Uri uri, String host) {
        return "https".equals(uri.getScheme()) && host.equals(uri.getHost())
                && uri.getPort() == -1 && uri.getUserInfo() == null;
    }

    private WebResourceResponse responseFor(Uri request) {
        if (!isLocal(request)) return empty(403, "Blocked");
        String name = request.getPath();
        if (name == null || name.contains("..") || name.contains("\\") || name.indexOf('\0') >= 0) {
            return empty(404, "Not found");
        }
        name = name.equals("/") ? "index.html" : name.substring(1);
        if (name.matches("[a-z0-9-]+")) name += ".html";
        if (name.equals("sw.js")) return empty(404, "Not found");
        return assetResponse(activity.getAssets(), name);
    }

    static WebResourceResponse assetResponse(AssetManager assets, String name) {
        try {
            InputStream file = assets.open("tools/" + name);
            String mime = mime(name);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cross-Origin-Opener-Policy", "same-origin");
            headers.put("Cross-Origin-Embedder-Policy", "require-corp");
            headers.put("Cross-Origin-Resource-Policy", "same-origin");
            headers.put("Content-Security-Policy", "default-src 'self' blob: data:; " +
                    "script-src 'self' blob: 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' blob:; " +
                    "connect-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; " +
                    "base-uri 'self'; form-action 'none'; frame-ancestors 'self'");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(mime, mime.startsWith("text/") || mime.equals("application/json")
                    ? "UTF-8" : null, 200, "OK", headers, file);
        } catch (IOException error) {
            return empty(404, "Not found");
        }
    }

    static WebResourceResponse empty(int code, String description) {
        return new WebResourceResponse("text/plain", "UTF-8", code, description, new HashMap<>(),
                new ByteArrayInputStream(description.getBytes(StandardCharsets.UTF_8)));
    }

    private static String mime(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".js") || name.endsWith(".mjs")) return "text/javascript";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".wasm")) return "application/wasm";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".svg")) return "image/svg+xml";
        if (name.endsWith(".webp")) return "image/webp";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
        if (name.endsWith(".woff2")) return "font/woff2";
        if (name.endsWith(".woff")) return "font/woff";
        if (name.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    final class ExportBridge {
        private static final long LIMIT = 512L * 1024 * 1024;
        private File file;
        private FileOutputStream stream;
        private String filename;
        private String mime;
        private long expected;
        private long written;

        @JavascriptInterface public void voice(String text, String language, boolean export) {
            if (text != null && text.length() <= 150_001) {
                activity.runOnUiThread(() -> activity.voice(LocalWeb.this, text, language, export));
            }
        }

        @JavascriptInterface public void stopVoice() {
            activity.runOnUiThread(() -> activity.stopVoice(LocalWeb.this));
        }

        @JavascriptInterface public synchronized boolean begin(String name, String contentType, long bytes) {
            if (stream != null || bytes < 0 || bytes > LIMIT || activity.savePending()) return false;
            filename = name == null ? "document" : name.replaceAll("[\\p{Cntrl}/\\\\]", "_").trim();
            if (filename.isEmpty() || filename.equals(".") || filename.equals("..")) filename = "document";
            if (filename.length() > 200) filename = filename.substring(0, 200);
            mime = contentType == null ? "" : contentType.split(";", 2)[0].toLowerCase(Locale.ROOT);
            if (!mime.matches("[a-z0-9.+-]+/[a-z0-9.+-]+")) mime = "application/octet-stream";
            try {
                file = File.createTempFile("web-export-", ".tmp", activity.getCacheDir());
                stream = new FileOutputStream(file);
                expected = bytes;
                written = 0;
                return true;
            } catch (IOException error) {
                abort();
                return false;
            }
        }

        @JavascriptInterface public synchronized boolean append(String encoded) {
            if (stream == null || encoded == null || encoded.length() > 350_000) return false;
            try {
                byte[] bytes = android.util.Base64.decode(encoded, android.util.Base64.DEFAULT);
                if (written + bytes.length > expected) throw new IOException("Exceeded length");
                stream.write(bytes);
                written += bytes.length;
                return true;
            } catch (IOException | IllegalArgumentException error) {
                abort();
                return false;
            }
        }

        private File finishFile() {
            if (stream == null || expected != written) {
                abort();
                return null;
            }
            try {
                stream.close();
                File ready = file;
                stream = null;
                file = null;
                return ready;
            } catch (IOException error) {
                abort();
                return null;
            }
        }

        @JavascriptInterface public synchronized boolean finish() {
            File ready = finishFile();
            if (ready == null) return false;
            String name = filename;
            String type = mime;
            activity.runOnUiThread(() -> activity.saveWeb(LocalWeb.this, ready, name, type));
            return true;
        }

        @JavascriptInterface public synchronized String finishImage() {
            if (images == null) return null;
            File ready = finishFile();
            if (ready == null) return null;
            String id = images.stage(ready, filename, mime);
            if (id == null) ready.delete();
            return id;
        }

        @JavascriptInterface public void clearImages() {
            if (images != null) images.clear();
        }

        @JavascriptInterface public String savedImages() {
            return images == null ? "[]" : images.savedImages();
        }

        @JavascriptInterface public boolean imageAction(String action, String ids) {
            if (images == null || ids == null || ids.length() > 1_000_000) return false;
            boolean gallery = "gallery".equals(action);
            boolean shareSaved = "share-saved".equals(action);
            if (!gallery && !shareSaved && !"share".equals(action)) return false;
            var selected = images.select(ids, shareSaved);
            if (selected.isEmpty() || (!gallery && selected.size() > 100)) return false;
            activity.runOnUiThread(() -> activity.imageAction(LocalWeb.this, images, selected, gallery));
            return true;
        }

        @JavascriptInterface public synchronized void abort() {
            try { if (stream != null) stream.close(); } catch (IOException ignored) {}
            if (file != null) file.delete();
            file = null;
            stream = null;
        }
    }
}
