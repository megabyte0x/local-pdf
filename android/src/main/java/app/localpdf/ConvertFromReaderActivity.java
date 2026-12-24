package app.localpdf;

import android.net.Uri;

/**
 * Tools for a PDF opened in the reader. With EXTRA_TOOL it opens that tool with the file
 * loaded; without it, it lists the tools for that file.
 */
public class ConvertFromReaderActivity extends MainActivity {
    static final String EXTRA_TOOL = "app.localpdf.TOOL";

    @Override Uri readerSource() {
        Uri source = getIntent().getData();
        return PdfContent.isContentUri(source) ? source : null;
    }

    @Override String readerTool() {
        String path = getIntent().getStringExtra(EXTRA_TOOL);
        return path != null && Tool.find(path) != null ? path : null;
    }
}
