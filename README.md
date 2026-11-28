# Local PDF

Local PDF is an offline PDF toolkit, scanner, and reader for Android and iOS. The apps bundle BentoPDF, document conversion engines, OCR language packs, and a speech recognition model. Processing happens on the device without an account or a remote server.

- **Scan document** captures or imports pages and exports one PDF. Both platforms support rotation, color filters, review, reordering, and deletion. On iOS, VisionKit handles camera capture and perspective correction, and the page editor provides rectangular trimming. Use OCR to make pages searchable.
- **Open PDF** uses PDF.js on Android and PDFKit on iOS. Open from a file picker or hand a PDF to Local PDF from another app. Tap **Convert** in the reader to turn its pages into images.
- **PDF to images** batch-converts PDFs to JPG, PNG, or WebP. Choose pages, quality, and filters, or combine each document into a long image. Protected files prompt for their password. Preview, save to Gallery or Photos, and share the original exports. The converter supports English, Spanish, Portuguese, and Indonesian.
- **PDF to audio** reads selectable text and exports WAV using a device-installed offline voice. **Audio to PDF** transcribes with bundled Whisper Tiny. OCR supports English, Hindi, French, German, Spanish, Portuguese, Italian, and Indonesian.

PDF questions return passages with page references, and summaries extract key sentences. The whiteboard is single-device.

Android loads the bundle through a restricted WebView and has no internet permission. iOS serves the bundle to WebKit over IPv4 loopback to support on-device workers and WebAssembly. Tool pages block external requests. Files and Photos are system pickers on iOS. Choose locally available files and photos for offline use.

## Build for Android

Use Linux, JDK 17+, Node.js 24, Python 3, Android SDK platform 35, Android build tools 35.0.0, OpenSSL, curl, tar, rsync, and zip. Set `ANDROID_SDK_ROOT` if the SDK is elsewhere. Run `bash build.sh` to generate the signed APK under `out/`.

The build creates a local sideload signing key under `~/.config/local-pdf` if none exists. Preserve it to sign installable updates. You can supply `LOCALPDF_KEYSTORE` and `LOCALPDF_KEY_PASSWORD` for an existing key with alias `localpdf`.

## Build for iOS

Use macOS with Xcode 26, Node.js 24, Python 3, OpenSSL, curl, tar, rsync, and XcodeGen. Run `bash build-ios.sh`, then open `ios/LocalPDF.xcodeproj` using the LocalPDF scheme. The app targets iOS and iPadOS 17 or later. The camera scanner requires a supported device. Simulator users can import photos.

To build from the shell:

```sh
bash build-ios.sh -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

The TestFlight profile uses Expo EAS to archive the native target with Xcode 26.6. For the first release, an Apple Developer team member with signing access can run `npx eas-cli@23.2.0 credentials --platform ios` and configure the distribution certificate, provisioning profile, and App Store Connect API key for the `testflight` profile. The App Store Connect record must use the same bundle ID as the native target. Set `submit.testflight.ios.ascAppId` in `eas.json` to the record's numeric Apple ID for non-interactive submission.

```sh
npx eas-cli@23.2.0 build --platform ios --profile testflight
npx eas-cli@23.2.0 submit --platform ios --profile testflight --id BUILD_ID
```

Both platforms fetch pinned dependencies at build time. See [THIRD_PARTY.md](THIRD_PARTY.md) for upstream sources and license notices.
