# Local PDF source and licenses

The mobile wrappers and added tool sources are distributed under AGPL-3.0-only. The build scripts retrieve the checksum-verified upstream BentoPDF release corresponding to the bundled base toolkit. See the BentoPDF source archive for its license text and dependency notices.

- BentoPDF 2.8.12, AGPL-3.0-only. https://github.com/alam00000/bentopdf/tree/v2.8.12
- BentoPDF PyMuPDF WASM 0.11.16 and Ghostscript WASM 0.1.1, AGPL-3.0-only. Build instructions and dependencies are listed in their published npm packages and source repositories. https://github.com/alam00000/bentopdf-pymupdf-wasm and https://github.com/alam00000/bentopdf-gs-wasm
- Coherent PDF JS 2.5.5, AGPL-3.0-or-later. https://github.com/coherentgraphics/coherentpdf.js
- LibreOffice WASM is packaged by BentoPDF. LibreOffice and the converter sources are available at https://github.com/LibreOffice/core and https://github.com/matbeedotcom/libreoffice-document-converter
- EmbedPDF and its PDFium-based editor binaries are from the BentoPDF release. https://github.com/embedpdf/embed-pdf-viewer
- Tesseract.js and OCR training assets, Apache-2.0. https://github.com/naptha/tesseract.js and https://github.com/tesseract-ocr/tessdata_fast
- core-js 3.51.0, MIT. https://github.com/zloirock/core-js/tree/v3.51.0
- pdf-common, AGPL-3.0-only (from-scratch Rust PDF, DEFLATE, crypto, ZIP, JPEG and PowerPoint crates). https://github.com/megabyte0x/pdf-common
- jSquash WebP 1.4.0, Apache-2.0, with libwebp under BSD-3-Clause. https://github.com/jamsinclair/jSquash/tree/main/packages/webp and https://chromium.googlesource.com/webm/libwebp/
- fflate 0.8.3, MIT, used to inspect PowerPoint archives in the web tests. https://github.com/101arrowz/fflate
- FlyingFox and FlyingSocks 0.23.0, MIT. https://github.com/swhitty/FlyingFox/tree/0.23.0
- Transformers.js and the bundled Whisper Tiny conversion, Apache-2.0. The original OpenAI Whisper project is MIT licensed. https://github.com/huggingface/transformers.js and https://huggingface.co/Xenova/whisper-tiny and https://github.com/openai/whisper
- Kalam and Noto Sans are distributed under the SIL Open Font License. https://github.com/google/fonts/tree/main/ofl/kalam and https://github.com/notofonts/noto-fonts

Scanner workflow references include Adobe Scan and OSS Document Scanner. The Android camera and crop code in Local PDF is independent. https://github.com/Akylas/OSS-DocumentScanner
