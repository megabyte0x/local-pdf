# Local PDF

Local PDF is an open-source, offline PDF toolkit, document scanner, and PDF reader for Android and iOS. Merge or compress PDFs, extract pages, scan documents to searchable PDFs with OCR, and convert PDF pages to JPG, PNG, or WebP. Documents are processed on your device without an account or file uploads.

**PDF guides:** [Merge PDFs](landing/merge-pdfs.html) · [Extract pages](landing/extract-pdf-pages.html) · [Convert PDF to images](landing/pdf-to-images.html) · [Scan to a searchable PDF](landing/scan-to-pdf.html) · [Compare offline and online PDF tools](landing/offline-vs-online-pdf-tools.html)

Browse the [landing page source](landing/), read the [store listing drafts](docs/store-listing.md), or [report an issue or suggest an improvement](https://github.com/megabyte0x/local-pdf/issues).

- **Scan document** captures or imports pages and exports one PDF. Both platforms support rotation, color filters, review, reordering, and deletion. On iOS, VisionKit handles camera capture and perspective correction, and the page editor provides rectangular trimming. Use OCR to make pages searchable.
- **Open PDF** uses PDF.js on Android and PDFKit on iOS. Open from a file picker or hand a PDF to Local PDF from another app. Tap **Convert** in the reader to turn its pages into images.
- **PDF to images** batch-converts PDFs to JPG, PNG, or WebP. Choose pages, quality, and filters, or combine each document into a long image. Protected files prompt for their password. Preview, save to Gallery or Photos, and share the original exports. The converter supports English, Spanish, Portuguese, and Indonesian.
- **PDF to audio** reads selectable text and exports WAV using a device-installed offline voice. **Audio to PDF** transcribes with bundled Whisper Tiny. OCR supports English, Hindi, French, German, Spanish, Portuguese, Italian, and Indonesian.

The apps bundle BentoPDF, document conversion engines, OCR language packs, and a speech recognition model. PDF questions return passages with page references, and summaries extract key sentences. The whiteboard is single-device.

Android loads the bundle through a restricted WebView. iOS serves the bundle to WebKit over IPv4 loopback to support on-device workers and WebAssembly. Tool pages block external requests. Files and Photos are system pickers on iOS. Choose locally available files and photos for offline use.

## Optional anonymous analytics

Analytics is disabled unless both of these build-time values are set when running `bash build.sh`, `bash build-aab.sh`, or `bash build-web.sh ios`:

- `LOCALPDF_POSTHOG_KEY`: the PostHog **project API key** (project token starting with `phc_`). It is bundled in the app; never use a personal API key.
- `LOCALPDF_POSTHOG_HOST`: the HTTPS **event ingestion origin**, without a path, such as `https://us.i.posthog.com` or `https://eu.i.posthog.com` (use the project's region).

Before setting these values, enable **Discard client IP data** (disable IP data capture) in PostHog under **Settings → Project → Privacy → IP data capture**. Do not enable collection through a proxy or CDN that retains client IPs or derives identifiers from request metadata. Builds missing either value have no analytics prompt, and Android does not request internet permission.

After consent, the native app POSTs up to 20 events to `/batch/` with no PostHog SDK. The only usage data is the allowlisted event name and surface. Each event uses the same literal `anonymous` distinct ID, disables person profile processing and GeoIP enrichment, and supplies no timestamp or IP field. As a result, use event counts and breakdowns by surface, not unique-user or retention metrics. A 2xx response acknowledges the batch; redirects are not followed. Failed batches can be retried from a bounded, in-memory queue.

The app sends no document contents, filenames, free text, or device, account, or installation identifiers. Document tools remain offline even with analytics enabled. Users can withdraw consent in **Settings** (**About Local PDF → Settings** on Android), which cancels pending transmission and discards queued events.

## Build for Android

Use Linux, JDK 17+, Node.js 24, Python 3, Android SDK platform 36, Android build tools 35.0.0, OpenSSL, curl, patch, tar, rsync, and zip. Install Rust with rustup (the repository pins the toolchain and `wasm32-unknown-unknown` target in `rust-toolchain.toml`). Set `ANDROID_SDK_ROOT` if the SDK is elsewhere. Run `bash build.sh` to generate the signed APK under `out/`.

The build creates a local sideload signing key under `~/.config/local-pdf` if none exists. Preserve it to sign installable updates. You can supply `LOCALPDF_KEYSTORE` and `LOCALPDF_KEY_PASSWORD` for an existing key with alias `localpdf`.

To build a signed Android App Bundle locally, install `unzip` and run `bash build-aab.sh`. Set `BUNDLETOOL_JAR` to the bundletool-all JAR or install `bundletool` on PATH. The script writes `out/Local-PDF-<version>.aab`. Use the registered Play upload keystore with the same signing environment variables for a real release; a locally generated key is for testing unless registered with Play. The script does not upload anything. Draft listing assets are in `play-store/` and the privacy policy is in `landing/privacy.html`.

## Build for iOS

Use macOS with Xcode 26, Node.js 24, Python 3, OpenSSL, curl, tar, rsync, XcodeGen, and Rust via rustup (the repository pins the toolchain and `wasm32-unknown-unknown` target in `rust-toolchain.toml`). Run `bash build-ios.sh`, then open `ios/LocalPDF.xcodeproj` using the LocalPDF scheme. The app targets iOS and iPadOS 17 or later. The camera scanner requires a supported device. Simulator users can import photos.

To build from the shell:

```sh
bash build-ios.sh -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

The Rust workspace takes the `pdfc-*` crates from crates.io at one exact version, so builds need no access to another repository. See [THIRD_PARTY.md](THIRD_PARTY.md) for upstream sources and license notices.

Both Android and iOS bundle the `pdf-common` Rust/WASM engine (`local_pdf_wasm.wasm`). It merges, splits, extracts, deletes, reorders, reverses, rotates and flips pages, labels annexures, reads page text, turns text and images into PDFs, encodes JPEG and WebP, builds ZIP, EPUB and PowerPoint files, analyzes PDF size and computes MD5 fingerprints. Files the engine declines, such as encrypted or damaged PDFs, go to the JavaScript library that did the job before. Image slides center a JPEG of each rendered page. Editable slides position Arial text boxes from PDF.js text items. See [Rust/WASM processing](rust/README.md) for scope, tests, and measurements.

## Release from GitHub

The [Mobile releases workflow](.github/workflows/release.yml) runs automatically for `android-vX.Y.Z` and `ios-vX.Y.Z` tags. An `android-vX.Y.Z` tag publishes the signed APK, while an `ios-vX.Y.Z` tag submits a build to TestFlight and creates a GitHub prerelease. Pushes to `main`, including merged pull requests, do not start a release. To submit the current iOS version from `main`, run the workflow manually on `main`.

### Set up release credentials

- Android uses the existing sideload signing key so installed copies can upgrade. Add the base64-encoded keystore as the GitHub Actions secret `LOCALPDF_ANDROID_KEYSTORE_BASE64` and its password as `LOCALPDF_ANDROID_KEY_PASSWORD`. The keystore must contain the `localpdf` alias with the same key and store password. From a trusted machine where the original build created the keys, run the following in a clone of the GitHub repository to upload both secrets without printing them.

  ```sh
  base64 < ~/.config/local-pdf/signing.jks | gh secret set LOCALPDF_ANDROID_KEYSTORE_BASE64
  gh secret set LOCALPDF_ANDROID_KEY_PASSWORD < ~/.config/local-pdf/signing.jks.password
  ```

- iOS uses Expo EAS with Xcode 26.6. Add an Expo access token with build and submit access to this project as the GitHub Actions secret `LOCALPDF_EXPO_TOKEN`. Set the GitHub Actions variable `LOCALPDF_ASC_APP_ID` to the numeric Apple ID of the App Store Connect record for `com.megabyte0x.localpdf`. Run `npx eas-cli@23.2.0 credentials --platform ios` and select `testflight` to configure the Apple distribution certificate, provisioning profile, and App Store Connect API key on EAS.

### Cut a release

- Android. Set `versionName` and increase `versionCode` in the Android manifest. Commit it and push a matching tag such as `android-v1.0.3`. GitHub publishes the verified, signed APK and its SHA-256 checksum for sideloading.
- iOS. Run the Mobile releases workflow manually on `main` to upload the current version. When changing `MARKETING_VERSION`, update the XcodeGen specification and regenerate and commit the Xcode project. EAS increments the iOS build number. The GitHub Actions summary records the Expo build ID, version, and source commit. In App Store Connect, confirm Apple processing, any export compliance requirements, and tester access before sharing the TestFlight install link.

```sh
# Publish an Android release after committing the matching version.
git tag android-v1.0.3
git push origin android-v1.0.3
```

For an iOS submission failure after a successful build, check App Store Connect for the upload before retrying. To reuse the binary, find its EAS build ID in the workflow summary and dispatch the workflow with that ID on the same tag or on `main` while it still points to the same commit.

```sh
gh workflow run release.yml --ref ios-v1.0.0 -f ios_build_id=BUILD_ID
```
