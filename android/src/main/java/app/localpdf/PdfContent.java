package app.localpdf;

import android.content.ContentResolver;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.WebResourceResponse;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

final class PdfContent {
    static boolean isContentUri(Uri uri) {
        return uri != null && "content".equals(uri.getScheme()) && uri.getAuthority() != null;
    }

    static WebResourceResponse open(ContentResolver resolver, Uri source) {
        AssetFileDescriptor descriptor = null;
        try {
            descriptor = resolver.openAssetFileDescriptor(source, "r");
            if (descriptor != null) {
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-store");
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("X-Local-PDF-Name", Uri.encode(nameOf(resolver, source)));
                long length = descriptor.getLength();
                if (length >= 0) headers.put("Content-Length", Long.toString(length));
                return new WebResourceResponse("application/pdf", null, 200, "OK", headers,
                        descriptor.createInputStream());
            }
        } catch (IOException | RuntimeException error) {
            if (descriptor != null) {
                try { descriptor.close(); } catch (IOException ignored) {}
            }
        }
        return LocalWeb.empty(404, "PDF unavailable");
    }

    private static String nameOf(ContentResolver resolver, Uri source) {
        try (Cursor cursor = resolver.query(source, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null && !name.trim().isEmpty()) return name.substring(0, Math.min(name.length(), 200));
            }
        } catch (RuntimeException ignored) {}
        return "document.pdf";
    }
}
