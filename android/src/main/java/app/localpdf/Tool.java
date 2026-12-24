package app.localpdf;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

final class Tool {
    static final String PDF_IMAGES = "pdf-images";
    static final String[] GROUPS = {
        "All", "Open", "Organize", "Edit", "Convert", "Protect", "Analyze", "Create", "More"
    };
    static final List<Tool> ALL = new ArrayList<>();

    static {
        group("Open", """
            open-pdf|Open a PDF|Read a PDF from your device|hidden
            """);
        group("Organize", """
            merge-pdf|Merge PDFs|Combine files into one PDF
            split-pdf|Split PDF|Separate a PDF into multiple files
            compress-pdf|Compress PDF|Reduce the file size
            organize-pdf|Organize pages|Reorder and duplicate pages
            rotate-pdf|Rotate pages|Turn selected pages
            crop-pdf|Crop PDF|Trim page margins
            fix-page-size|Resize PDF|Set a paper size
            extract-pages|Extract pages|Save selected pages separately
            delete-pages|Delete pages|Remove unwanted pages
            pdf-to-zip|PDF to ZIP|Put individual pages in an archive
            n-up-pdf|Pages per sheet|Arrange multiple pages on one sheet
            local-tools?tool=flip|Flip PDF|Mirror pages horizontally or vertically
            alternate-merge|Alternate mix|Merge pages from two documents in turn
            divide-pages|Split pages in half|Cut each page into two
            local-tools?tool=split-size|Split by size|Group pages into files under a size limit
            local-tools?tool=split-bookmarks|Split by bookmarks|Separate a PDF by top-level bookmarks
            local-tools?tool=split-text|Split by text|Start a new file when text matches
            compress-pdf-to-50kb|Compress to 50 KB|Try to reach a target file size|hidden
            compress-pdf-to-100kb|Compress to 100 KB|Try to reach a target file size|hidden
            compress-pdf-to-200kb|Compress to 200 KB|Try to reach a target file size|hidden
            compress-pdf-to-300kb|Compress to 300 KB|Try to reach a target file size|hidden
            compress-pdf-to-500kb|Compress to 500 KB|Try to reach a target file size|hidden
            compress-pdf-to-1mb|Compress to 1 MB|Try to reach a target file size|hidden
            compress-pdf-to-2mb|Compress to 2 MB|Try to reach a target file size|hidden
            """);
        group("Edit", """
            edit-pdf|Edit and annotate|Add text, highlight, draw, or add images
            edit-pdf-text|Edit PDF text|Change existing text
            sign-pdf|Sign PDF|Draw, type, or import a signature
            add-watermark|Add watermark|Stamp text or an image on pages
            page-numbers|Page numbers|Add sequential numbers
            header-footer|Headers and footers|Add text above or below pages
            flatten-pdf|Flatten PDF|Flatten forms and annotations
            invert-colors|Invert colors|Reverse the page colors
            bates-numbering|Bates numbering|Apply document-wide identifiers
            edit-metadata|Edit metadata|Change title, author, or keywords
            form-filler|Fill PDF forms|Complete interactive fields
            edit-pdf|Redact PDF|Apply permanent redactions in the editor|hidden
            pdf-workflow|PDF workflow|Chain PDF operations
            """);
        group("Convert", """
            image-to-pdf|Images to PDF|Convert JPG, PNG, and other images
            word-to-pdf|Word to PDF|Convert Word documents
            excel-to-pdf|Excel to PDF|Convert spreadsheets
            powerpoint-to-pdf|PowerPoint to PDF|Convert presentations
            local-tools?tool=html-pdf|HTML to PDF|Convert an HTML file or paste markup
            markdown-to-pdf|Markdown to PDF|Render a Markdown file
            csv-to-pdf|CSV to PDF|Render tabular data
            txt-to-pdf|Text to PDF|Convert plain text
            epub-to-pdf|EPUB to PDF|Convert an EPUB ebook
            mobi-to-pdf|MOBI to PDF|Convert a MOBI ebook
            png-to-pdf|PNG to PDF|Convert PNG images|hidden
            local-tools?tool=jfif-pdf|JFIF to PDF|Convert JFIF images without recompression
            local-tools?tool=gif-pdf|GIF to PDF|Convert the first frame of each GIF
            webp-to-pdf|WebP to PDF|Convert WebP images
            tiff-to-pdf|TIFF to PDF|Convert TIFF images
            bmp-to-pdf|BMP to PDF|Convert BMP images
            svg-to-pdf|SVG to PDF|Convert SVG drawings
            pdf-to-word|PDF to Word|Export a Word document
            pdf-to-excel|PDF to Excel|Export tabular data
            local-tools?tool=pdf-pptx|PDF to PowerPoint|Export pages as slides
            local-tools?tool=pdf-html|PDF to HTML|Export pages as an HTML document
            local-tools?tool=pdf-epub|PDF to EPUB|Make a text-based ebook
            local-tools?tool=pdf-audio|PDF to audio|Read a PDF with an offline Android voice
            local-tools?tool=audio-pdf|Audio to PDF|Transcribe an audio recording on-device
            pdf-images|PDF to images|Batch export JPG, JPEG, PNG, or WebP to Gallery
            pdf-to-tiff|PDF to TIFF|Save pages as TIFF images
            pdf-to-csv|PDF to CSV|Export structured text as CSV
            pdf-to-text|Extract text|Save selectable text from a PDF
            extract-images|Extract images|Save embedded images
            """);
        group("Protect", """
            protect-pdf|Password protect|Encrypt a PDF with a password
            unlock-pdf|Remove password|Open and decrypt using the current password
            remove-restrictions|Remove restrictions|Clear permissions from a PDF you can open
            view-metadata|Privacy scanner|Inspect embedded document metadata
            sanitize-pdf|Sanitize PDF|Remove hidden data and unwanted actions
            local-tools?tool=fingerprint|Fingerprint PDF|Calculate a SHA-256 file fingerprint
            local-tools?tool=auto-redact|Auto-redact personal data|Mask matches for common personal identifiers
            local-tools?tool=redaction-check|Redaction checker|Check for text or unapplied marks
            """);
        group("Analyze", """
            ocr-pdf|OCR PDF|Turn scanned pages into searchable text
            compare-pdfs|Compare PDFs|See differences between two files
            repair-pdf|Repair PDF|Try to open and rewrite a damaged document
            local-tools?tool=size|PDF size analyzer|See the size and page count
            local-tools?tool=search|Find answers in a PDF|Find relevant passages with page references
            local-tools?tool=summary|Summarize PDF|Extract key sentences on-device
            """);
        group("Create", """
            scan|Scan document|Capture paper with your camera
            local-tools?tool=create|Create PDF|Write and save a text document
            local-tools?tool=handwriting|Text to handwriting|Create a PDF with a handwritten style
            local-tools?tool=pdf-handwriting|PDF to handwriting|Copy PDF text onto ruled pages
            local-tools?tool=handwriting-ocr|Notes to typed PDF|Recognize and review text from an image
            local-tools?tool=thumbmark|Thumbprint maker|Create a transparent PNG from an ink print
            local-tools?tool=resume|Resume builder|Export a PDF or LaTeX file
            local-tools?tool=whiteboard|Whiteboard|Draw and save an image on this device
            form-creator|Create a PDF form|Build fillable PDF fields
            add-blank-page|Add blank pages|Insert a blank page in a document
            """);
        group("More", """
            pdf-to-svg|PDF to SVG|Export vector pages
            pdf-to-pdfa|PDF to PDF/A|Prepare a file for archiving
            heic-to-pdf|HEIC to PDF|Convert HEIC photos
            email-to-pdf|Email to PDF|Convert EML or MSG files
            rtf-to-pdf|RTF to PDF|Convert rich-text files
            odt-to-pdf|ODT to PDF|Convert OpenDocument text files
            reverse-pages|Reverse pages|Reverse the page order
            remove-blank-pages|Remove blank pages|Keep pages with content
            remove-annotations|Remove annotations|Clear PDF markup
            add-attachments|Add attachments|Embed files in a PDF
            extract-attachments|Extract attachments|Save files embedded in a PDF
            add-stamps|Add stamps|Place approval and review stamps
            bookmark|Edit bookmarks|Organize a PDF outline
            page-dimensions|Page dimensions|Inspect the size of each page
            local-tools?tool=gst-invoice|GST invoice|Create a tax invoice PDF
            local-tools?tool=gst-annexures|GST filing prep|Label and merge PDF annexures
            local-tools?tool=pos|POS billing|Manage products and save PDF receipts
            from-device|Share a PDF|Open the Android share sheet with a file
            """);
    }

    static Tool find(String path) {
        for (Tool tool : ALL) if (tool.path.equals(path)) return tool;
        return null;
    }

    final String group;
    final String path;
    final String title;
    final String description;
    /** A search-only alias: found by search, left out of browsing lists. */
    final boolean hidden;

    private Tool(String group, String path, String title, String description, boolean hidden) {
        this.group = group;
        this.path = path;
        this.title = title;
        this.description = description;
        this.hidden = hidden;
    }

    final boolean matches(String filter, String search) {
        if (!filter.equals("All") && !filter.equals(group)) return false;
        String haystack = (title + " " + description + " " + path).toLowerCase(Locale.ROOT);
        for (String word : search.trim().toLowerCase(Locale.ROOT).split("\\s+")) {
            if (!haystack.contains(word)) return false;
        }
        return true;
    }

    String url() {
        int query = path.indexOf('?');
        return query < 0 ? path + ".html"
                : path.substring(0, query) + ".html" + path.substring(query);
    }

    private static void group(String name, String definition) {
        for (String row : definition.trim().split("\\n")) {
            String[] parts = row.trim().split("\\|", 4);
            assert parts.length == 3 || (parts.length == 4 && parts[3].equals("hidden")) : row;
            ALL.add(new Tool(name, parts[0], parts[1], parts[2], parts.length == 4));
        }
    }
}
