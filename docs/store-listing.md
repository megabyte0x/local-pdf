# Local PDF store listing drafts (English)

These are drafts for the App Store and Google Play, not published listings. Verify the copy against the build submitted to each store, including the supported features and any pricing or availability details.

## Apple App Store

The text for the next version (suggested number: 1.1.0) lives in [`store.config.json`](../store.config.json),
in the form that `eas metadata:push` reads. Nothing is pushed by a build or a merge.

| Field | Limit | Used |
|---|---|---|
| Name | 30 characters | 26 |
| Subtitle | 30 characters | 27 |
| Promotional text | 170 characters | 150 |
| Description | 4,000 characters | 1393 |
| Keywords | 100 bytes | 93 |
| What's new | 4,000 characters | 294 |

All web addresses sit together at the end of the `en-US` block, so a new domain is one edit.

### Fields that the file can't carry

Enter these in App Store Connect.

- **Product page header, screenshots and app previews:** upload the files made for this version.
- **In-app purchase name:** Local PDF Pro
- **In-app purchase description (45 characters):** Unlocks OCR, auto-redact, summaries and more
- **In-app purchase image:** 1024 x 1024 pixels, no transparency.
- **Accessibility:** declare a feature only after trying the app's common tasks with it.

### Notes for App Review

Local PDF works without an account, a server or a sign-in. Its tool pages are bundled web pages that the app
serves to itself on 127.0.0.1, and a content rule blocks every other address.

To try it: open Files, share any PDF to Local PDF (or tap Open PDF), then pick an action such as Compress.
To scan, tap Scan, then Add pages. The camera needs a real device; Import Photos works everywhere.

The in-app purchase com.megabyte0x.localpdf.premium is a one-time unlock. The tools in it are open for 7 days
from the first launch. Tap "See Pro" on Home, or Settings, then Trial, to see the purchase screen.
The app contacts a server only for that purchase, and for anonymous usage counts if the person allows them.

## Google Play

### App name

Local PDF

### Short description

Scan, merge, compress, and convert PDFs offline. No file uploads.

### Full description

Local PDF is an offline PDF toolkit, document scanner, and reader for Android. Process PDFs on your phone or tablet without uploading documents or creating an account.

- Scan documents with the camera or import photos. Rotate, reorder, and review your pages before saving a PDF.
- Make a scanned PDF searchable with on-device optical character recognition (OCR).
- Merge PDFs or selected page ranges into one document. Extract individual pages or compress a PDF when you need a smaller file.
- Convert PDF pages to JPG, PNG, or WebP. Export selected pages, combine them into a long image, or save them to Gallery.
- Open PDFs from your device or share them to Local PDF from another app.

Use files already downloaded to your device when working offline. Save results locally or choose where to share them. Local PDF is open source: github.com/megabyte0x/local-pdf
