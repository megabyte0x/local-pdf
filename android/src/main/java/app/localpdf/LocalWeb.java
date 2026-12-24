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
    /** Serves the PDF a tool was opened with, only when one was given. */
    static final String PRESET_PATH = "/preset-source.pdf";
    static final String THEME_PARAMETER = "theme";
    private final MainActivity activity;
    private final String themeValue;
    private final ImageExports images;
    private final ExportBridge bridge = new ExportBridge();
    private ValueCallback<Uri[]> chooser;

    LocalWeb(MainActivity activity, Theme theme, boolean convertImages, Uri readerSource,
            Uri presetSource) {
        super(activity);
        this.activity = activity;
        themeValue = theme.queryValue();
        images = convertImages ? new ImageExports(activity) : null;
        setBackgroundColor(theme.bg);
        assert readerSource == null || PdfContent.isContentUri(readerSource);
        assert presetSource == null || PdfContent.isContentUri(presetSource);
        configureSettings(getSettings());
        configureServiceWorkers();
        // The bridge writes to an app-owned temporary file. The user selects the final path.
        addJavascriptInterface(bridge, "LocalPdfExport");
        setWebViewClient(toolClient(readerSource, presetSource));
        setWebChromeClient(fileChooserClient());
        setDownloadListener((url, agent, disposition, mime, length) -> {
            // The injected script handles blob and data downloads first.
            Toast.makeText(activity, "Use the tool’s Save or Download button to export the file.",
                    Toast.LENGTH_SHORT).show();
        });
        assert getSettings().getBlockNetworkLoads() && !getSettings().getAllowFileAccess();
    }

    private void configureSettings(WebSettings settings) {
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
    }

    private void configureServiceWorkers() {
        // Service workers use a separate interception path from navigations.
        ServiceWorkerController serviceWorkers = ServiceWorkerController.getInstance();
        serviceWorkers.getServiceWorkerWebSettings().setBlockNetworkLoads(true);
        serviceWorkers.getServiceWorkerWebSettings().setAllowContentAccess(false);
        serviceWorkers.getServiceWorkerWebSettings().setAllowFileAccess(false);
        serviceWorkers.setServiceWorkerClient(new ServiceWorkerClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return responseFor(request.getUrl());
            }
        });
    }

    /** Adds the resolved theme to a tool page address, keeping any existing query. */
    static Uri withTheme(Uri page, String theme) {
        assert Theme.LIGHT.equals(theme) || Theme.DARK.equals(theme) : theme;
        assert page.getQueryParameter(THEME_PARAMETER) == null : page;
        return page.buildUpon().appendQueryParameter(THEME_PARAMETER, theme).build();
    }

    private WebViewClient toolClient(Uri readerSource, Uri presetSource) {
        return new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view,
                    WebResourceRequest request) {
                Uri url = request.getUrl();
                String path = url.getPath();
                if (PRESET_PATH.equals(path) && isLocal(url) && "GET".equals(request.getMethod())) {
                    return presetSource == null ? empty(404, "Not found")
                            : PdfContent.open(activity.getContentResolver(), presetSource);
                }
                if (images != null
                        && path != null && isLocal(url) && "GET".equals(request.getMethod())) {
                    if (readerSource != null && path.equals("/android-conversion-source.pdf")) {
                        return PdfContent.open(activity.getContentResolver(), readerSource);
                    }
                    WebResourceResponse preview = images.preview(path);
                    if (preview != null) return preview;
                }
                return responseFor(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!isLocal(uri)) return true;
                if (!request.isForMainFrame()) return false;
                String path = uri.getPath();
                if (path == null || path.equals("/") || path.equals("/index.html")) {
                    activity.showHome();
                    return true;
                }
                String tool = path.substring(1).replaceFirst("\\.html$", "");
                if (tool.equals("local-tools")) tool += "?tool=" + uri.getQueryParameter("tool");
                if (activity.blockPremium(tool)) return true;
                boolean page = path.endsWith(".html") || path.substring(1).matches("[a-z0-9-]+");
                if (page && uri.getQueryParameter(THEME_PARAMETER) == null) {
                    // In-page links to another tool keep the app's light or dark choice.
                    view.loadUrl(withTheme(uri, themeValue).toString());
                    return true;
                }
                return !page;
            }

            @Override
            public boolean onRenderProcessGone(WebView view,
                    android.webkit.RenderProcessGoneDetail detail) {
                activity.showHome();
                Toast.makeText(activity, "Android ran out of resources for this tool. "
                        + "Try a smaller file.", Toast.LENGTH_LONG).show();
                return true;
            }
        };
    }

    private WebChromeClient fileChooserClient() {
        return new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                        params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                String[] accepted = params.getAcceptTypes();
                // Android document providers sometimes report office and image files as
                // generic blobs.
                // Let the tool validate the actual format after selection.
                intent.setType(accepted.length == 1
                        && accepted[0].matches("[a-zA-Z0-9.+-]+/[a-zA-Z0-9.*+-]+")
                        ? accepted[0] : "*/*");
                try {
                    activity.startActivityForResult(intent, MainActivity.PICK_WEB);
                } catch (RuntimeException error) {
                    finishPicker(Activity.RESULT_CANCELED, null);
                }
                return true;
            }
        };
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
                    "script-src 'self' blob: 'unsafe-inline' 'unsafe-eval'; " +
                    "style-src 'self' 'unsafe-inline' blob:; " +
                    "connect-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; " +
                    "base-uri 'self'; form-action 'none'; frame-ancestors 'self'");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(mime, mime.startsWith("text/")
                    || mime.equals("application/json")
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
        private static final long MAX_EXPORT_BYTES = 512L * 1024 * 1024;
        private static final int MAX_BASE64_CHUNK_CHARS = 350_000;
        private static final int MAX_IMAGE_IDS_CHARS = 1_000_000;
        private static final int MAX_SHARE_IMAGES = 100;
        private static final int MAX_FILENAME_CHARS = 200;
        private File file;
        private FileOutputStream stream;
        private String filename;
        private String mime;
        private long expectedBytes;
        private long writtenBytes;

        private boolean validExportState() {
            return stream == null
                    ? file == null && writtenBytes == 0 && expectedBytes == 0
                    : file != null && 0 <= writtenBytes && writtenBytes <= expectedBytes
                            && expectedBytes <= MAX_EXPORT_BYTES;
        }

        @JavascriptInterface public void voice(String text, String language, boolean export) {
            if (text != null && text.length() <= LocalSpeech.MAX_TEXT_UTF16_UNITS + 1) {
                activity.runOnUiThread(() -> activity.voice(LocalWeb.this, text, language, export));
            }
        }

        @JavascriptInterface public void stopVoice() {
            activity.runOnUiThread(() -> activity.stopVoice(LocalWeb.this));
        }

        @JavascriptInterface public void analytics(String event) {
            Analytics.Event type = switch (event == null ? "" : event) {
                case "screen_view" -> Analytics.Event.screen_view;
                case "tool_start" -> Analytics.Event.tool_start;
                case "tool_complete" -> Analytics.Event.tool_complete;
                case "tool_fail" -> Analytics.Event.tool_fail;
                default -> null;
            };
            if (type != null) activity.runOnUiThread(
                    () -> activity.recordWebAnalytics(LocalWeb.this, type));
        }

        @JavascriptInterface
        public synchronized boolean begin(String name, String contentType, long bytes) {
            assert validExportState();
            if (stream != null || bytes < 0 || bytes > MAX_EXPORT_BYTES || activity.savePending()) {
                return false;
            }
            filename = name == null ? "document" : name.replaceAll("[\\p{Cntrl}/\\\\]", "_").trim();
            if (filename.isEmpty() || filename.equals(".") || filename.equals("..")) {
                filename = "document";
            }
            if (filename.length() > MAX_FILENAME_CHARS) {
                filename = filename.substring(0, MAX_FILENAME_CHARS);
            }
            mime = contentType == null ? "" : contentType.split(";", 2)[0].toLowerCase(Locale.ROOT);
            if (!mime.matches("[a-z0-9.+-]+/[a-z0-9.+-]+")) mime = "application/octet-stream";
            try {
                file = File.createTempFile("web-export-", ".tmp", activity.getCacheDir());
                stream = new FileOutputStream(file);
                expectedBytes = bytes;
                assert validExportState();
                return true;
            } catch (IOException error) {
                abort();
                return false;
            }
        }

        @JavascriptInterface public synchronized boolean append(String encoded) {
            assert validExportState();
            if (stream == null || encoded == null || encoded.length() > MAX_BASE64_CHUNK_CHARS) {
                return false;
            }
            try {
                byte[] bytes = android.util.Base64.decode(encoded, android.util.Base64.DEFAULT);
                if (bytes.length > expectedBytes - writtenBytes) {
                    throw new IOException("Exceeded length");
                }
                stream.write(bytes);
                writtenBytes += bytes.length;
                assert validExportState();
                return true;
            } catch (IOException | IllegalArgumentException error) {
                abort();
                return false;
            }
        }

        private File finishFile() {
            assert validExportState();
            if (stream == null || expectedBytes != writtenBytes) {
                abort();
                return null;
            }
            try {
                stream.close();
                File ready = file;
                resetExport();
                assert validExportState() && stream == null;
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
            if (images == null || ids == null || ids.length() > MAX_IMAGE_IDS_CHARS) return false;
            boolean gallery = "gallery".equals(action);
            boolean shareSaved = "share-saved".equals(action);
            if (!gallery && !shareSaved && !"share".equals(action)) return false;
            var selected = images.select(ids, shareSaved);
            if (selected.isEmpty() || (!gallery && selected.size() > MAX_SHARE_IMAGES)) {
                return false;
            }
            activity.runOnUiThread(() -> activity.imageAction(LocalWeb.this, images,
                    selected, gallery));
            return true;
        }

        @JavascriptInterface public synchronized void abort() {
            try { if (stream != null) stream.close(); } catch (IOException ignored) {}
            if (file != null) file.delete();
            resetExport();
            assert validExportState();
        }

        private void resetExport() {
            file = null;
            stream = null;
            expectedBytes = 0;
            writtenBytes = 0;
        }
    }
}
