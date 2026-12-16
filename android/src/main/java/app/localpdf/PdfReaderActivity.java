package app.localpdf;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

public class PdfReaderActivity extends Activity {
    private static final String READER_HOST = "reader.localpdf.invalid";
    private static final String VIEWER_PATH = "/pdfjs-viewer/android-reader.html";
    private static final String DOCUMENT_PATH = "/document.pdf";
    private WebView reader;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        PremiumAccess.startTrial(this);
        Intent intent = getIntent();
        Uri source = intent.getData();
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || !PdfContent.isContentUri(source)) {
            Toast.makeText(this, "Couldn’t open the PDF.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }

        assert reader == null;
        LinearLayout frame = Ui.column(this);
        frame.setBackgroundColor(Ui.BG);
        frame.addView(createHeader(source), new LinearLayout.LayoutParams(-1, -2));
        reader = createReader(source);
        frame.addView(reader, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(frame);
        Uri viewerUrl = new Uri.Builder().scheme("https").authority(READER_HOST).path(VIEWER_PATH)
                .appendQueryParameter("file", "https://" + READER_HOST + DOCUMENT_PATH).build();
        assert reader.getParent() == frame && LocalWeb.isOrigin(viewerUrl, READER_HOST);
        Analytics analytics = Analytics.get(this);
        analytics.record(Analytics.Event.screen_view, "reader");
        analytics.record(Analytics.Event.tool_start, "open-pdf");
        if (analytics.available()) reader.addJavascriptInterface(new ReaderAnalytics(), "LocalPdfReader");
        reader.loadUrl(viewerUrl.toString());
    }

    final class ReaderAnalytics {
        private boolean reported;

        @JavascriptInterface public synchronized void loaded(boolean success) {
            if (reported) return;
            reported = true;
            Analytics.get(PdfReaderActivity.this).record(success
                    ? Analytics.Event.tool_complete : Analytics.Event.tool_fail, "open-pdf");
        }
    }

    private LinearLayout createHeader(Uri source) {
        assert PdfContent.isContentUri(source);
        LinearLayout header = new LinearLayout(this);
        header.setGravity(android.view.Gravity.CENTER_VERTICAL);
        header.setPadding(Ui.dp(this, 12), Ui.dp(this, 5), Ui.dp(this, 12), Ui.dp(this, 7));
        TextView back = Ui.button(this, "‹  Back", false);
        back.setOnClickListener(view -> finish());
        header.addView(back);
        TextView title = Ui.text(this, "Local PDF", 16, Ui.TEXT, true);
        title.setPadding(Ui.dp(this, 13), 0, 0, 0);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        TextView convert = Ui.button(this, switch (java.util.Locale.getDefault().getLanguage()) {
            case "es" -> "Convertir";
            case "pt" -> "Converter";
            case "id", "in" -> "Konversi";
            default -> "Convert";
        }, false);
        convert.setOnClickListener(view -> {
            Intent target = new Intent(this, ConvertFromReaderActivity.class).setData(source)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(target);
        });
        header.addView(convert);
        assert back.hasOnClickListeners() && convert.hasOnClickListeners();
        return header;
    }

    private WebView createReader(Uri source) {
        assert PdfContent.isContentUri(source);
        WebView reader = new WebView(this);
        reader.setBackgroundColor(Ui.BG);
        WebSettings settings = reader.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setBlockNetworkLoads(true);
        reader.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view,
                    WebResourceRequest request) {
                Uri url = request.getUrl();
                if (!LocalWeb.isOrigin(url, READER_HOST) || !"GET".equals(request.getMethod())) {
                    return LocalWeb.empty(403, "Blocked");
                }
                String path = url.getPath();
                if (DOCUMENT_PATH.equals(path)) {
                    return PdfContent.open(getContentResolver(), source);
                }
                if (path != null
                        && !path.contains("..") && !path.contains("\\") && path.indexOf('\0') < 0
                        && (path.startsWith("/pdfjs-viewer/")
                                || "/android-webview-compat.js".equals(path))) {
                    return LocalWeb.assetResponse(getAssets(), path.substring(1));
                }
                return LocalWeb.empty(404, "Not found");
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                return !LocalWeb.isOrigin(url, READER_HOST) || !VIEWER_PATH.equals(url.getPath());
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                closeReader();
                Toast.makeText(PdfReaderActivity.this, "Couldn’t display the PDF.",
                        Toast.LENGTH_LONG).show();
                finish();
                return true;
            }
        });
        assert settings.getBlockNetworkLoads() && !settings.getAllowContentAccess();
        return reader;
    }

    private void closeReader() {
        if (reader == null) return;
        ((LinearLayout) reader.getParent()).removeView(reader);
        reader.destroy();
        reader = null;
    }

    @Override protected void onDestroy() {
        closeReader();
        super.onDestroy();
    }
}
