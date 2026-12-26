package app.localpdf;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.File;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

public class MainActivity extends Activity {
    static final int PICK_WEB = 10;
    private static final int SAVE_WEB = 11;
    private static final int SHARE = 12;
    private static final int OPEN_PDF = 13;
    private static final int PHOTO_PERMISSION = 20;
    private static final String STATE_TOOL = "tool";
    private static final String STATE_SAVE = "save";
    private static final String STATE_TAB = "tab";
    private static final Executor FILES = Executors.newSingleThreadExecutor();
    private Theme theme;
    private PremiumAccess premium;
    private LocalWeb web;
    private String toolPath;
    private volatile File pendingSave;
    private LocalSpeech speech;
    private LocalWeb permissionSender;
    private Runnable afterPhotoPermission;
    /** The PDF this window works on when the reader opened it, otherwise null. */
    private Uri readerPdf;
    /** The one tool to open for readerPdf, or null to list the tools for it. */
    private String readerTool;
    private NavBar.Tab tab = NavBar.Tab.HOME;
    private View screen;
    private FrameLayout shell;
    private FrameLayout tabContent;
    private NavBar navBar;
    /** Kept so the search and filters survive tab switches. */
    private ToolsView toolsView;
    private OnBackInvokedCallback backCallback;
    private boolean backRegistered;

    @Override protected void onCreate(Bundle state) {
        theme = Theme.applyTo(this);
        super.onCreate(state);
        theme.styleBars(getWindow());
        premium = new PremiumAccess(this);
        speech = new LocalSpeech(this, FILES);
        readerPdf = readerSource();
        readerTool = readerPdf == null ? null : readerTool();
        if (state != null && state.getString(STATE_SAVE) != null) {
            pendingSave = new File(getCacheDir(), state.getString(STATE_SAVE));
        }
        if (state != null) tab = parseTab(state.getString(STATE_TAB));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backCallback = this::backFromCallback;
        }
        Tool tool = readerTool != null ? Tool.find(readerTool)
                : state == null ? null : Tool.find(state.getString(STATE_TOOL));
        if (tool == null) showHome();
        else open(tool);
    }

    /** The PDF passed in by the reader; subclasses override. */
    Uri readerSource() { return null; }

    /** The tool to open for readerSource(), or null to list tools; subclasses override. */
    String readerTool() { return null; }

    private static NavBar.Tab parseTab(String name) {
        for (NavBar.Tab candidate : NavBar.Tab.values()) {
            if (candidate.name().equals(name)) return candidate;
        }
        return NavBar.Tab.HOME;
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString(STATE_TOOL, toolPath);
        state.putString(STATE_TAB, tab.name());
        if (pendingSave != null) state.putString(STATE_SAVE, pendingSave.getName());
    }

    @Override protected void onRestart() {
        super.onRestart();
        if (Theme.resolve(this).dark != theme.dark) {
            recreate();
            return;
        }
        // The trial and the analytics choice can change while another screen is open.
        if (screen == shell && shell != null && tab != NavBar.Tab.TOOLS) selectTab(tab);
    }

    private void open(Tool tool) {
        assert tool != null;
        if (blockPremium(tool.path)) {
            if (screen == null) showHome();
            return;
        }
        if (tool.path.equals("scan")) {
            startActivity(new Intent(this, ScanActivity.class));
            return;
        }
        if (tool.path.equals("open-pdf")) {
            pickPdf(OPEN_PDF);
            return;
        }
        if (tool.path.equals("from-device")) {
            Analytics.get(this).record(Analytics.Event.tool_start, tool.path);
            if (readerPdf != null) sharePdf(readerPdf);
            else pickPdf(SHARE);
            return;
        }
        disposeWeb();
        toolPath = tool.path;
        LinearLayout frame = Ui.column(this);
        frame.setBackgroundColor(theme.bg);
        Ui.fitSystemBars(frame, true, true);
        frame.addView(topBar(tool.title, null, this::leaveTool),
                new LinearLayout.LayoutParams(-1, -2));
        boolean convertImages = Tool.PDF_IMAGES.equals(toolPath);
        if (convertImages) FILES.execute(() -> ImageExports.expire(getApplicationContext()));
        web = new LocalWeb(this, theme, convertImages, convertImages ? readerPdf : null,
                convertImages ? null : readerPdf);
        frame.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        setScreen(frame);
        web.loadUrl(toolUrl(tool).toString());
    }

    /** The tool page address with the theme, and the opened PDF when there is one. */
    private Uri toolUrl(Tool tool) {
        Uri.Builder url = Uri.parse(LocalWeb.ORIGIN + "/" + tool.url()).buildUpon();
        if (readerPdf != null) {
            if (Tool.PDF_IMAGES.equals(tool.path)) {
                url.appendQueryParameter("reader", "1");
            } else {
                url.appendQueryParameter("preset", "1").appendQueryParameter("name",
                        PdfContent.displayName(getContentResolver(), readerPdf));
            }
        }
        return LocalWeb.withTheme(url.build(), theme.queryValue());
    }

    private void pickPdf(int request) {
        assert request == OPEN_PDF || request == SHARE;
        Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        pick.setType("application/pdf");
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        pick.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        try {
            startActivityForResult(pick, request);
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "Android’s file picker is unavailable.",
                    Toast.LENGTH_LONG).show();
        }
    }

    boolean blockPremium(String path) {
        if (!premium.locked(path)) return false;
        Tool tool = Tool.find(path);
        startActivity(ProActivity.intent(this, tool == null ? null : tool.title));
        return true;
    }

    private void leaveTool() {
        if (readerPdf == null) showTabs();
        else if (readerTool == null) showFileTools();
        else finish();
    }

    /** Shows Home; with a PDF from the reader, shows its tools or closes. */
    void showHome() {
        if (readerPdf != null) {
            if (readerTool == null) showFileTools();
            else finish();
            return;
        }
        tab = NavBar.Tab.HOME;
        showTabs();
    }

    private void showTabs() {
        assert readerPdf == null;
        disposeWeb();
        toolPath = null;
        if (shell == null) buildShell();
        setScreen(shell);
        selectTab(tab);
    }

    private void buildShell() {
        assert shell == null;
        shell = new FrameLayout(this);
        shell.setBackground(Ui.backdrop(theme));
        tabContent = new FrameLayout(this);
        shell.addView(tabContent, new FrameLayout.LayoutParams(-1, -1));
        navBar = new NavBar(this, theme, this::selectTab);
        // The bar floats over the tab, which scrolls beneath it.
        FrameLayout.LayoutParams navSize = new FrameLayout.LayoutParams(-1, -2,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        navSize.leftMargin = dp(NavBar.SIDE_MARGIN_DP);
        navSize.rightMargin = dp(NavBar.SIDE_MARGIN_DP);
        navSize.bottomMargin = dp(NavBar.BOTTOM_MARGIN_DP);
        shell.addView(navBar, navSize);
        navBar.addOnLayoutChangeListener((view, left, top, right, bottom,
                oldLeft, oldTop, oldRight, oldBottom) -> {
            if (bottom - top != oldBottom - oldTop) clearNavBar();
        });
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            shell.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = Ui.systemBars(insets);
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                // The bottom bar steps aside while the keyboard is up.
                boolean typing = ime.bottom > bars.bottom;
                view.setPadding(bars.left, 0, bars.right, 0);
                tabContent.setPadding(0, bars.top, 0, typing ? ime.bottom : 0);
                FrameLayout.LayoutParams size =
                        (FrameLayout.LayoutParams) navBar.getLayoutParams();
                size.bottomMargin = dp(NavBar.BOTTOM_MARGIN_DP) + bars.bottom;
                navBar.setLayoutParams(size);
                navBar.setVisibility(typing ? View.GONE : View.VISIBLE);
                clearNavBar();
                return insets;
            });
        } else {
            shell.setFitsSystemWindows(true);
        }
    }

    /** Lets the current tab scroll under the floating bar while its last row still clears it. */
    private void clearNavBar() {
        if (tabContent == null || navBar == null || tabContent.getChildCount() == 0) return;
        int clearancePx = navBar.getVisibility() == View.VISIBLE ? navBar.clearancePx() : 0;
        View page = tabContent.getChildAt(0);
        if (page instanceof ToolsView) {
            ((ToolsView) page).clearBottom(clearancePx);
        } else if (page instanceof ScrollView) {
            ScrollView scroll = (ScrollView) page;
            scroll.setClipToPadding(false);
            scroll.setPadding(scroll.getPaddingLeft(), scroll.getPaddingTop(),
                    scroll.getPaddingRight(), clearancePx);
        } else {
            assert false : "a tab page that cannot clear the bar";
        }
    }

    private void selectTab(NavBar.Tab next) {
        assert next != null && shell != null && readerPdf == null;
        tab = next;
        if (toolsView != null && next != NavBar.Tab.TOOLS) toolsView.hideKeyboard();
        tabContent.removeAllViews();
        View page = switch (next) {
            case HOME -> homeView();
            case TOOLS -> toolsView("Tools");
            case SETTINGS -> settingsView();
        };
        tabContent.addView(page, new FrameLayout.LayoutParams(-1, -1));
        clearNavBar();
        navBar.select(next);
        updateBack();
        if (next == NavBar.Tab.HOME) {
            Analytics.get(this).record(Analytics.Event.screen_view, "home");
        }
    }

    private HomeView homeView() {
        Analytics analytics = Analytics.get(this);
        return new HomeView(this, theme, premium.trialDaysLeft(),
                analytics.available() && !analytics.decided(), new HomeView.Actions() {
                    @Override public void openTool(Tool tool) { open(tool); }
                    @Override public void allTools() { selectTab(NavBar.Tab.TOOLS); }
                    @Override public void showPro() { showProScreen(); }
                    @Override public void decideAnalytics(boolean allow) {
                        analytics.setEnabled(allow);
                        selectTab(NavBar.Tab.HOME);
                    }
                });
    }

    private ToolsView toolsView(String title) {
        if (toolsView == null) toolsView = new ToolsView(this, theme, premium, title, this::open);
        if (toolsView.getParent() instanceof ViewGroup) {
            ((ViewGroup) toolsView.getParent()).removeView(toolsView);
        }
        return toolsView;
    }

    private SettingsView settingsView() {
        return new SettingsView(this, theme, Theme.appearance(this), premium.trialDaysLeft(),
                versionName(), new SettingsView.Actions() {
                    @Override public void setAppearance(String appearance) {
                        Theme.setAppearance(MainActivity.this, appearance);
                        recreate();
                    }
                    @Override public void showPro() { showProScreen(); }
                    @Override public void openPrivacyPolicy() { openPrivacy(); }
                    @Override public void showLicenses() { about(); }
                });
    }

    /** The tools for a PDF opened in the reader, under a bar that returns to it. */
    private void showFileTools() {
        assert readerPdf != null && readerTool == null;
        disposeWeb();
        toolPath = null;
        LinearLayout frame = Ui.column(this);
        frame.setBackground(Ui.backdrop(theme));
        Ui.fitSystemBars(frame, true, true);
        frame.addView(topBar("Tools for this PDF",
                PdfContent.displayName(getContentResolver(), readerPdf), this::finish),
                new LinearLayout.LayoutParams(-1, -2));
        frame.addView(toolsView(null), new LinearLayout.LayoutParams(-1, 0, 1));
        setScreen(frame);
    }

    private LinearLayout topBar(String title, String subtitle, Runnable back) {
        assert title != null && back != null;
        LinearLayout bar = Ui.row(this);
        bar.setPadding(dp(4), dp(6), dp(16), dp(8));
        FrameLayout backButton = new FrameLayout(this);
        backButton.setContentDescription("Back");
        backButton.setFocusable(true);
        Ui.setButtonRole(backButton);
        backButton.setBackground(Ui.glass(this, theme, Ui.PILL_RADIUS_DP));
        Ui.pressable(backButton, theme);
        backButton.setOnClickListener(view -> back.run());
        backButton.addView(new Icon(this, Icon.Glyph.BACK, theme.text),
                new FrameLayout.LayoutParams(dp(22), dp(22), Gravity.CENTER));
        bar.addView(backButton, new LinearLayout.LayoutParams(dp(Ui.MIN_TOUCH_DP),
                dp(Ui.MIN_TOUCH_DP)));
        LinearLayout copy = Ui.column(this);
        TextView label = Ui.heading(this, theme.text, title, 16);
        label.setSingleLine(true);
        label.setEllipsize(android.text.TextUtils.TruncateAt.END);
        copy.addView(label);
        if (subtitle != null) {
            TextView detail = Ui.text(this, subtitle, 12, theme.muted, false);
            detail.setSingleLine(true);
            detail.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
            copy.addView(detail);
        }
        LinearLayout.LayoutParams copySize = new LinearLayout.LayoutParams(0, -2, 1);
        copySize.leftMargin = dp(4);
        bar.addView(copy, copySize);
        return bar;
    }

    private void setScreen(View next) {
        assert next != null;
        if (next.getParent() instanceof ViewGroup) ((ViewGroup) next.getParent()).removeView(next);
        setContentView(next);
        screen = next;
        theme.styleBars(getWindow(), Ui.hasBackdrop(next));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) next.requestApplyInsets();
        updateBack();
    }

    private void showProScreen() {
        startActivity(ProActivity.intent(this, null));
    }

    private void openPrivacy() {
        Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(SettingsView.PRIVACY_URL))
                .addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            startActivity(view);
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "No browser is available to open the privacy policy.",
                    Toast.LENGTH_LONG).show();
        }
    }

    private String versionName() {
        try {
            String name = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            return name == null ? "Unknown" : name;
        } catch (PackageManager.NameNotFoundException error) {
            return "Unknown";
        }
    }

    /** Whether Back stays inside this window: closing a tool, or returning to Home. */
    private boolean backStaysInside() {
        return web != null || (readerPdf == null && screen == shell && shell != null
                && tab != NavBar.Tab.HOME);
    }

    private boolean handleBack() {
        if (web != null) {
            leaveTool();
            return true;
        }
        if (backStaysInside()) {
            selectTab(NavBar.Tab.HOME);
            return true;
        }
        return false;
    }

    private void backFromCallback() {
        if (!handleBack()) finish();
    }

    /** Registers the Android 13+ back callback only while Back stays inside this window. */
    private void updateBack() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || backCallback == null) return;
        boolean needed = backStaysInside() && !isFinishing();
        if (needed == backRegistered) return;
        if (needed) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCallback);
        } else {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        backRegistered = needed;
    }

    private void disposeWeb() {
        if (web == null) return;
        LocalWeb old = web;
        web = null;
        speech.stop();
        if (old.getParent() instanceof ViewGroup) ((ViewGroup) old.getParent()).removeView(old);
        old.close();
        updateBack();
    }

    @Override public void onBackPressed() {
        if (!handleBack()) super.onBackPressed();
    }

    @Override protected void onDestroy() {
        disposeWeb();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backRegistered) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
            backRegistered = false;
        }
        speech.close();
        if (isFinishing() && pendingSave != null) pendingSave.delete();
        super.onDestroy();
    }

    boolean savePending() { return pendingSave != null; }

    void imageAction(LocalWeb sender, ImageExports store, List<ImageExports.Image> images,
            boolean gallery) {
        if (sender != web || isFinishing()) return;
        if (!gallery) {
            try {
                startActivity(store.share(images));
                store.retain(images);
                imageStatus(sender, "done", 0, 0);
            } catch (RuntimeException error) {
                imageStatus(sender, "unavailable", 0, 0);
            }
            return;
        }
        Runnable save = () -> saveImages(sender, store, images);
        if (Build.VERSION.SDK_INT == 28
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
            permissionSender = sender;
            afterPhotoPermission = save;
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                    PHOTO_PERMISSION);
        } else save.run();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != PHOTO_PERMISSION) return;
        Runnable save = afterPhotoPermission;
        LocalWeb sender = permissionSender;
        afterPhotoPermission = null;
        permissionSender = null;
        if (save == null || sender != web || isFinishing()) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) save.run();
        else imageStatus(sender, "permission", 0, 0);
    }

    private void saveImages(LocalWeb sender, ImageExports store, List<ImageExports.Image> images) {
        store.retainForSave(images);
        FILES.execute(() -> {
            int saved = 0;
            try {
                for (ImageExports.Image image : images) {
                    try {
                        store.save(image);
                        saved++;
                    } catch (IOException | JSONException | RuntimeException ignored) {}
                }
            } finally {
                store.releaseAfterSave(images);
            }
            int count = saved;
            runOnUiThread(() -> imageStatus(sender, "done", count, images.size() - count));
        });
    }

    private void imageStatus(LocalWeb sender, String status, int saved, int failed) {
        if (sender == web && !isFinishing()) sender.evaluateJavascript(
                "window.onImageAction?.(" + JSONObject.quote(status) + "," + saved
                        + "," + failed + ")", null);
    }

    void voice(LocalWeb sender, String text, String language, boolean export) {
        if (sender != web || isFinishing()) return;
        speech.request(sender, text, language, export, message -> {
            if (sender == web) sender.evaluateJavascript(
                    "window.onLocalSpeechStatus?.("
                            + org.json.JSONObject.quote(message) + ")", null);
        });
    }

    void stopVoice(LocalWeb sender) {
        if (sender == web) speech.stop();
    }

    void saveWeb(LocalWeb sender, File source, String name, String mime) {
        if (isFinishing() || sender != web || pendingSave != null) {
            source.delete();
            return;
        }
        pendingSave = source;
        try {
            OutputFiles.choose(this, SAVE_WEB, name, mime);
        } catch (RuntimeException error) {
            pendingSave = null;
            source.delete();
            Toast.makeText(this, "Android’s file picker is unavailable.", Toast.LENGTH_LONG).show();
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_WEB && web != null) web.finishPicker(result, data);
        if (request == OPEN_PDF && result == RESULT_OK && data != null && data.getData() != null) {
            Intent read = new Intent(Intent.ACTION_VIEW).setClass(this, PdfReaderActivity.class)
                    .setDataAndType(data.getData(), "application/pdf")
                    .putExtra(PdfReaderActivity.EXTRA_SHOW_ACTIONS, true)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(read);
        }
        if (request == SAVE_WEB) {
            File file = pendingSave;
            pendingSave = null;
            if (file == null) return;
            if (result == RESULT_OK && data != null && data.getData() != null) {
                OutputFiles.write(this, FILES, file, data.getData(), () -> {});
            } else file.delete();
        }
        if (request == SHARE && result == RESULT_OK && data != null && data.getData() != null) {
            sharePdf(data.getData());
        }
    }

    private void sharePdf(Uri uri) {
        assert uri != null;
        Intent share = new Intent(Intent.ACTION_SEND);
        share.setType("application/pdf");
        share.putExtra(Intent.EXTRA_STREAM, uri);
        share.setClipData(android.content.ClipData.newRawUri("PDF", uri));
        share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(Intent.createChooser(share, "Share PDF"));
            Analytics.get(this).record(Analytics.Event.tool_complete, "from-device");
        } catch (android.content.ActivityNotFoundException error) {
            Analytics.get(this).record(Analytics.Event.tool_fail, "from-device");
            Toast.makeText(this, "Couldn’t share the PDF.", Toast.LENGTH_LONG).show();
        }
    }


    private void about() {
        new AlertDialog.Builder(this).setTitle("Open-source licenses")
                .setMessage("PDF tools and camera scanning run on this device. "
                        + "Files are saved to the location you select.\n\n"
                        + "PDF tools are built on BentoPDF 2.8.12 (AGPL-3.0). "
                        + "OCR is powered by Tesseract. "
                        + "License and corresponding source are included with the distribution.")
                .setPositiveButton("Done", null).show();
    }

    void recordWebAnalytics(LocalWeb sender, Analytics.Event event) {
        if (sender == web && !isFinishing()) Analytics.get(this).record(event, toolPath);
    }

    private int dp(float value) { return Ui.dp(this, value); }
}
