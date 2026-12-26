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
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.util.Locale;

public class PdfReaderActivity extends Activity {
    private static final String READER_HOST = "reader.localpdf.invalid";
    private static final String VIEWER_PATH = "/pdfjs-viewer/android-reader.html";
    private static final String DOCUMENT_PATH = "/document.pdf";
    /** Set by Home so the actions sheet opens once, right after a file is picked. */
    static final String EXTRA_SHOW_ACTIONS = "app.localpdf.SHOW_ACTIONS";
    private static final long KILOBYTE = 1024;
    private WebView reader;
    private Theme theme;
    private PremiumAccess premium;
    private ActionsSheet actions;
    private Uri source;

    @Override protected void onCreate(Bundle state) {
        theme = Theme.applyTo(this);
        super.onCreate(state);
        theme.styleBars(getWindow());
        premium = new PremiumAccess(this);
        Intent intent = getIntent();
        source = intent.getData();
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || !PdfContent.isContentUri(source)) {
            Toast.makeText(this, "Couldn’t open the PDF.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }

        assert reader == null;
        LinearLayout frame = Ui.column(this);
        frame.setBackgroundColor(theme.bg);
        Ui.fitSystemBars(frame, true, true);
        frame.addView(createHeader(source), new LinearLayout.LayoutParams(-1, -2));
        reader = createReader(source);
        frame.addView(reader, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(frame);
        actions = new ActionsSheet(this, theme, premium, this::pick);
        if (state == null && intent.getBooleanExtra(EXTRA_SHOW_ACTIONS, false)) {
            frame.post(actions::show);
        }
        Uri viewerUrl = new Uri.Builder().scheme("https").authority(READER_HOST).path(VIEWER_PATH)
                .appendQueryParameter("file", "https://" + READER_HOST + DOCUMENT_PATH)
                .appendQueryParameter(LocalWeb.THEME_PARAMETER, theme.queryValue()).build();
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
        LinearLayout header = Ui.row(this);
        header.setPadding(dp(4), dp(6), dp(12), dp(8));
        header.addView(iconButton(Icon.Glyph.BACK, "Back", this::finish));
        LinearLayout copy = Ui.column(this);
        String name = PdfContent.displayName(getContentResolver(), source);
        TextView title = Ui.text(this, name, 16, theme.text, true);
        title.setSingleLine(true);
        title.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        copy.addView(title);
        long size = PdfContent.sizeBytes(getContentResolver(), source);
        if (size >= 0) copy.addView(Ui.text(this, formatSize(size), 12, theme.muted, false));
        LinearLayout.LayoutParams copySize = new LinearLayout.LayoutParams(0, -2, 1);
        copySize.leftMargin = dp(4);
        header.addView(copy, copySize);
        header.addView(iconButton(Icon.Glyph.SHARE, "Share", this::share));
        TextView open = Ui.button(this, theme, "Actions", true);
        open.setOnClickListener(view -> actions.show());
        LinearLayout.LayoutParams openSize = new LinearLayout.LayoutParams(-2, -2);
        openSize.leftMargin = dp(4);
        header.addView(open, openSize);
        assert open.hasOnClickListeners();
        return header;
    }

    private FrameLayout iconButton(Icon.Glyph glyph, String label, Runnable action) {
        FrameLayout button = new FrameLayout(this);
        button.setContentDescription(label);
        button.setFocusable(true);
        Ui.setButtonRole(button);
        button.setBackground(Ui.glass(this, theme, Ui.PILL_RADIUS_DP));
        Ui.pressable(button, theme);
        button.setOnClickListener(view -> action.run());
        button.addView(new Icon(this, glyph, theme.text),
                new FrameLayout.LayoutParams(dp(22), dp(22), Gravity.CENTER));
        button.setLayoutParams(new LinearLayout.LayoutParams(dp(Ui.MIN_TOUCH_DP),
                dp(Ui.MIN_TOUCH_DP)));
        return button;
    }

    static String formatSize(long bytes) {
        assert bytes >= 0;
        if (bytes < KILOBYTE) return bytes + " B";
        if (bytes < KILOBYTE * KILOBYTE) return Math.max(1, bytes / KILOBYTE) + " KB";
        double megabytes = bytes / (double) (KILOBYTE * KILOBYTE);
        return String.format(Locale.getDefault(), "%.1f MB", megabytes);
    }

    /** Opens the chosen action with this PDF already loaded, or the Pro screen if locked. */
    private void pick(String path) {
        assert source != null;
        Intent target = new Intent(this, ConvertFromReaderActivity.class).setData(source)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (!ActionsSheet.MORE_TOOLS.equals(path)) {
            Tool tool = Tool.find(path);
            assert tool != null : path;
            if (premium.locked(path)) {
                startActivity(ProActivity.intent(this, tool.title));
                return;
            }
            target.putExtra(ConvertFromReaderActivity.EXTRA_TOOL, path);
        }
        startActivity(target);
    }

    private void share() {
        Intent share = new Intent(Intent.ACTION_SEND).setType("application/pdf")
                .putExtra(Intent.EXTRA_STREAM, source)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        share.setClipData(android.content.ClipData.newRawUri("PDF", source));
        try {
            startActivity(Intent.createChooser(share, "Share PDF"));
        } catch (android.content.ActivityNotFoundException error) {
            Toast.makeText(this, "Couldn’t share the PDF.", Toast.LENGTH_LONG).show();
        }
    }

    private int dp(float value) { return Ui.dp(this, value); }

    private WebView createReader(Uri source) {
        assert PdfContent.isContentUri(source);
        WebView reader = new WebView(this);
        reader.setBackgroundColor(theme.reader);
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

    @Override protected void onResume() {
        super.onResume();
        if (!isFinishing() && Theme.resolve(this).dark != theme.dark) recreate();
    }

    @Override protected void onDestroy() {
        if (actions != null) actions.dismiss();
        closeReader();
        super.onDestroy();
    }
}
