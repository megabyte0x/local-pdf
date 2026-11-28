package app.localpdf;

import android.net.Uri;

public class ConvertFromReaderActivity extends MainActivity {
    @Override Uri readerSource() {
        Uri source = getIntent().getData();
        return PdfContent.isContentUri(source) ? source : null;
    }
}
