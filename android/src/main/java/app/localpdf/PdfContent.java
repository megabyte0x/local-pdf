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
    private static final int MAX_DISPLAY_NAME_UTF16_UNITS = 200;

    static boolean isContentUri(Uri uri) {
        return uri != null && "content".equals(uri.getScheme()) && uri.getAuthority() != null;
    }

    static WebResourceResponse open(ContentResolver resolver, Uri source) {
        assert isContentUri(source);
        AssetFileDescriptor descriptor = null;
        try {
            descriptor = resolver.openAssetFileDescriptor(source, "r");
            if (descriptor != null) {
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-store");
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("X-Local-PDF-Name", Uri.encode(nameOf(resolver, source)));
                long lengthBytes = descriptor.getLength();
                if (lengthBytes >= 0) headers.put("Content-Length", Long.toString(lengthBytes));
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

    /** The provider's display name, bounded in length, or document.pdf when it has none. */
    static String displayName(ContentResolver resolver, Uri source) {
        assert isContentUri(source);
        return nameOf(resolver, source);
    }

    /** The provider's reported size in bytes, or -1 when unknown. */
    static long sizeBytes(ContentResolver resolver, Uri source) {
        assert isContentUri(source);
        try (Cursor cursor = resolver.query(source,
                new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                long size = cursor.getLong(0);
                return size >= 0 ? size : -1;
            }
        } catch (RuntimeException ignored) {}
        return -1;
    }

    private static String nameOf(ContentResolver resolver, Uri source) {
        try (Cursor cursor = resolver.query(source,
                new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null && !name.trim().isEmpty()) {
                    return name.substring(0, Math.min(name.length(), MAX_DISPLAY_NAME_UTF16_UNITS));
                }
            }
        } catch (RuntimeException ignored) {}
        return "document.pdf";
    }
}
