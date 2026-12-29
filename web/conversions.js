import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import DOMPurify from 'dompurify';
import { jsPDF } from 'jspdf';
import { encodeJpeg } from './jpeg-encoding.js';
import { loadPdfWasmTools, tryPdfEngine } from './pdf-wasm-loader.js';
import { escapeXml, fileText, openPdf, pdfBlob, renderPage } from './pdf-operations.js';

const CANVAS_QUALITY_DEFAULT = 0.9;
const IMAGE_SCALE_MAX = 0.75;
const PDF_PAGE_EDGE_PT_MAX = 14400;

const A4_WIDTH_PT = 595;
const A4_HEIGHT_PT = 842;
const TEXT_MARGIN_PT = 53;
const TITLE_FONT_SIZE_PT = 21;
const TITLE_LINE_STEP_PT = 32;
const HANDWRITING_FONT_SIZE_PT = 16;
const HANDWRITING_LINE_STEP_PT = 24;
const BODY_FONT_SIZE_PT = 11;
const BODY_LINE_STEP_PT = 18;

const HTML_RENDER_EDGE_PX_MAX = 1500;
const HTML_LAYOUT_WIDTH_PX = 900;
const SLIDE_WIDTH_IN = 13.33;
const SLIDE_HEIGHT_IN = 7.5;
const SLIDE_RENDER_EDGE_PX_MAX = 1600;
const POINTS_PER_INCH = 72;
const THUMBPRINT_EDGE_PX_MAX = 1600;
const RGBA_CHANNELS = 4;

const INK_RGB = {
    black: [20, 23, 25],
    blue: [34, 67, 176],
    red: [164, 36, 36],
    violet: [96, 43, 128],
};

function assert(condition, message) {
    if (!condition) {
        throw new Error(`Assertion failed: ${message}`);
    }
}

async function jpegDataUrl(canvas) {
    assert(canvas != null, 'jpegDataUrl requires a canvas');
    assert(canvas.width > 0 && canvas.height > 0, 'canvas must have positive dimensions');
    const jpeg = await encodeJpeg(canvas);
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(jpeg);
    });
}

function canvasToBlob(canvas, mimeType) {
    assert(canvas != null, 'canvasToBlob requires a canvas');
    assert(typeof mimeType === 'string' && mimeType.length > 0, 'mimeType is required');
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (blob) => {
                if (blob) {
                    resolve(blob);
                } else {
                    reject(new Error('Couldn’t render this page.'));
                }
            },
            mimeType,
            CANVAS_QUALITY_DEFAULT,
        );
    });
}

async function withImageCanvas(file, useCanvas) {
    assert(file != null, 'withImageCanvas requires a File');
    assert(typeof useCanvas === 'function', 'withImageCanvas requires a callback');
    const frame = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = frame.width;
    canvas.height = frame.height;
    try {
        const context = canvas.getContext('2d');
        assert(context != null, '2D canvas context must be available');
        context.drawImage(frame, 0, 0);
        return await useCanvas(canvas, context);
    } finally {
        frame.close();
        canvas.width = 0;
    }
}

async function embedImageFile(pdf, file, format) {
    assert(pdf != null && file != null, 'embedImageFile requires a PDFDocument and File');
    const image = format === 'jfif'
        ? await pdf.embedJpg(await file.arrayBuffer())
        : await withImageCanvas(file, async (canvas) => {
            const pngBlob = await canvasToBlob(canvas, 'image/png');
            return pdf.embedPng(await pngBlob.arrayBuffer());
        });
    assert(image.width > 0 && image.height > 0, 'embedded image must have positive dimensions');
    return image;
}

function imagePageSize({ width, height }) {
    assert(width > 0 && height > 0, 'image dimensions must be positive');
    const scale = Math.min(IMAGE_SCALE_MAX, PDF_PAGE_EDGE_PT_MAX / Math.max(width, height));
    const size = { widthPt: width * scale, heightPt: height * scale };
    assert(size.widthPt > 0 && size.heightPt > 0, 'PDF page dimensions must be positive');
    return size;
}

// One PDF per image, joined by the engine; null when it can't take one of the images.
async function imagesWithEngine(files, update) {
    assert(files.length > 0, 'imagesWithEngine requires at least one file');
    const pages = [];
    for (const [index, file] of files.entries()) {
        update(`Adding image ${index + 1} of ${files.length}…`);
        const page = await withImageCanvas(file, (canvas, context) => tryPdfEngine((engine) => {
            const { widthPt, heightPt } = imagePageSize(canvas);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            return engine.imagePage(pixels, widthPt, heightPt);
        }));
        if (!page) {
            return null;
        }
        pages.push(page);
    }
    return pages.length === 1 ? pages[0] : tryPdfEngine((engine) => engine.mergePdfs(pages));
}

async function imagesWithPdfLib(files, format, update) {
    assert(files.length > 0, 'imagesWithPdfLib requires at least one file');
    const pdf = await PDFDocument.create();
    for (const [index, file] of files.entries()) {
        update(`Adding image ${index + 1} of ${files.length}…`);
        const image = await embedImageFile(pdf, file, format);
        const { widthPt, heightPt } = imagePageSize(image);
        pdf.addPage([widthPt, heightPt]).drawImage(image, {
            x: 0,
            y: 0,
            width: widthPt,
            height: heightPt,
        });
    }
    assert(pdf.getPageCount() === files.length, 'output PDF must contain one page per image');
    return pdf.save();
}

export async function imagesToPdf(files, format, update) {
    assert(Array.isArray(files) && files.length > 0, 'imagesToPdf requires at least one file');
    assert(typeof update === 'function', 'imagesToPdf update callback must be a function');
    // pdf-lib copies a JFIF file into the PDF without decoding it, which nothing here beats.
    const bytes = format === 'jfif' ? null : await imagesWithEngine(files, update);
    return pdfBlob(bytes ?? await imagesWithPdfLib(files, format, update));
}

function drawRuledPaper(page, topLineY) {
    assert(page != null, 'drawRuledPaper requires a PDFPage');
    assert(topLineY >= TEXT_MARGIN_PT, 'topLineY must be above the bottom margin');
    for (let lineY = topLineY - 4; lineY >= TEXT_MARGIN_PT - 4; lineY -= HANDWRITING_LINE_STEP_PT) {
        page.drawLine({
            start: { x: 35, y: lineY },
            end: { x: A4_WIDTH_PT - 32, y: lineY },
            color: rgb(0.82, 0.88, 0.94),
            thickness: 0.6,
        });
    }
    page.drawLine({
        start: { x: 45, y: TEXT_MARGIN_PT - 5 },
        end: { x: 45, y: A4_HEIGHT_PT - TEXT_MARGIN_PT + 6 },
        color: rgb(0.94, 0.72, 0.75),
        thickness: 0.75,
    });
}

function wrap(line, font, fontSizePt, maxWidthPt) {
    assert(font != null, 'wrap requires an embedded font');
    assert(fontSizePt > 0 && maxWidthPt > 0, 'fontSizePt and maxWidthPt must be positive');
    const result = [];
    let current = '';
    const fits = (candidate) => font.widthOfTextAtSize(candidate, fontSizePt) <= maxWidthPt;
    for (const word of line.split(/\s+/).filter(Boolean)) {
        const combined = current ? `${current} ${word}` : word;
        if (fits(combined)) {
            current = combined;
            continue;
        }
        if (current) {
            result.push(current);
        }
        current = '';
        for (const char of word) {
            if (current && !fits(current + char)) {
                result.push(current);
                current = '';
            }
            current += char;
        }
    }
    result.push(current);
    assert(result.length >= 1, 'wrap must always return at least one line');
    return result;
}

export async function textToPdf(text, options = {}) {
    if (!String(text).trim()) {
        throw new Error('Enter some text first.');
    }
    const { title = '', handwriting = false, ink = 'blue' } = options;
    const fontFile = handwriting ? 'Kalam-Regular.ttf' : 'NotoSans-Regular.ttf';
    const fontResponse = await fetch(`/local-fonts/${fontFile}`);
    if (!fontResponse.ok) {
        throw new Error(`Could not load local font (${fontResponse.status}).`);
    }
    const fontBytes = new Uint8Array(await fontResponse.arrayBuffer());
    const inkStyle = ink === 'blue' ? 'handwritingBlue' : 'handwriting';
    const drawn = await tryPdfEngine((engine) => engine.textPages(
        fontBytes,
        title,
        String(text).replace(/\r/g, ''),
        handwriting ? inkStyle : 'body',
    ));
    if (drawn) {
        return pdfBlob(drawn);
    }
    return shapedTextToPdf(text, fontBytes, { title, handwriting, ink });
}

// Handles scripts that need shaping, and characters the bundled fonts lack.
async function shapedTextToPdf(text, fontBytes, { title, handwriting, ink }) {
    assert(fontBytes.byteLength > 0, 'shapedTextToPdf requires font bytes');
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(fontBytes, { subset: true });
    const color = handwriting && ink === 'blue' ? rgb(0.11, 0.24, 0.5) : rgb(0.09, 0.11, 0.14);
    const fontSizePt = handwriting ? HANDWRITING_FONT_SIZE_PT : BODY_FONT_SIZE_PT;
    const stepPt = handwriting ? HANDWRITING_LINE_STEP_PT : BODY_LINE_STEP_PT;
    const textWidthPt = A4_WIDTH_PT - 2 * TEXT_MARGIN_PT;
    assert(textWidthPt > 0, 'printable text width must be positive');

    let page = null;
    let cursorY = 0;
    const addPage = () => {
        page = pdf.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);
        cursorY = A4_HEIGHT_PT - TEXT_MARGIN_PT - fontSizePt;
        if (handwriting) {
            drawRuledPaper(page, cursorY);
        }
    };
    const draw = (line, sizePt, lineStepPt) => {
        if (cursorY < TEXT_MARGIN_PT) {
            addPage();
        }
        if (line) {
            page.drawText(line, { x: TEXT_MARGIN_PT, y: cursorY, size: sizePt, font, color });
        }
        cursorY -= lineStepPt;
    };

    addPage();
    if (title) {
        for (const line of wrap(title, font, TITLE_FONT_SIZE_PT, textWidthPt)) {
            draw(line, TITLE_FONT_SIZE_PT, TITLE_LINE_STEP_PT);
        }
    }
    for (const paragraph of String(text).replace(/\r/g, '').split('\n')) {
        for (const line of wrap(paragraph, font, fontSizePt, textWidthPt)) {
            draw(line, fontSizePt, stepPt);
        }
    }
    assert(pdf.getPageCount() >= 1, 'textToPdf must produce at least one page');
    return pdfBlob(await pdf.save());
}

export async function htmlPdf(html) {
    assert(typeof html === 'string', 'htmlPdf requires an HTML string');
    if (!html.trim()) {
        throw new Error('Select an HTML file or paste markup.');
    }
    const sanitized = DOMPurify.sanitize(html, {
        USE_PROFILES: { html: true },
        FORBID_TAGS: ['iframe', 'link', 'object', 'embed', 'form', 'base'],
    });
    const container = document.createElement('article');
    container.innerHTML = sanitized;
    Object.assign(container.style, {
        width: '720px',
        colorScheme: 'light',
        color: '#111',
        background: '#fff',
        fontFamily: 'sans-serif',
        lineHeight: '1.45',
        padding: '20px',
    });
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    await pdf.html(container, {
        x: 0,
        y: 0,
        width: 523,
        windowWidth: 720,
        margin: [36, 36, 36, 36],
        autoPaging: 'text',
        html2canvas: { backgroundColor: '#ffffff', useCORS: false, logging: false },
    });
    const blob = pdf.output('blob');
    assert(blob instanceof Blob, 'htmlPdf must produce a Blob');
    return blob;
}

function buildHtmlHeader(fileName) {
    assert(typeof fileName === 'string', 'buildHtmlHeader requires a file name');
    const style = [
        'body{margin:0;background:#ddd}',
        `main{max-width:${HTML_LAYOUT_WIDTH_PX}px;margin:auto}`,
        'section{position:relative;margin:12px 0}',
        'img{width:100%;display:block}',
        '.text{position:absolute;white-space:pre;color:transparent;line-height:1;user-select:text}',
        'a{position:absolute}',
    ].join('');
    const chunks = [
        '<!doctype html><html lang="en"><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        '<title>',
        escapeXml(fileName),
        `</title><style>${style}</style><main>`,
    ];
    assert(chunks.length > 0, 'HTML header chunks must not be empty');
    return chunks;
}

function appendHtmlTextLayer(chunks, items, viewport) {
    assert(Array.isArray(chunks) && Array.isArray(items), 'text layer requires chunk/item arrays');
    assert(viewport.width > 0 && viewport.height > 0, 'viewport dimensions must be positive');
    for (const item of items) {
        if (!item.str) {
            continue;
        }
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        const fontPx = Math.abs(item.height * viewport.scale);
        const leftPct = (x / viewport.width) * 100;
        const topPct = ((y - fontPx) / viewport.height) * 100;
        const fontVw = (fontPx / viewport.width) * 100;
        const fontMaxPx = (fontPx / viewport.width) * HTML_LAYOUT_WIDTH_PX;
        chunks.push(
            `<span class="text" style="left:${leftPct}%;top:${topPct}%;` +
                `font-size:clamp(4px,${fontVw}vw,${fontMaxPx}px)">`,
            escapeXml(item.str),
            '</span>',
        );
    }
}

function appendHtmlLinkLayer(chunks, annotations, viewport) {
    assert(Array.isArray(chunks) && Array.isArray(annotations), 'link layer requires arrays');
    assert(viewport.width > 0 && viewport.height > 0, 'viewport dimensions must be positive');
    for (const item of annotations) {
        if (!item.url || !/^https?:\/\//i.test(item.url) || !item.rect) {
            continue;
        }
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(item.rect);
        const leftPct = (Math.min(x1, x2) / viewport.width) * 100;
        const topPct = (Math.min(y1, y2) / viewport.height) * 100;
        const widthPct = (Math.abs(x2 - x1) / viewport.width) * 100;
        const heightPct = (Math.abs(y2 - y1) / viewport.height) * 100;
        chunks.push(
            `<a aria-label="PDF link" href="${escapeXml(item.url)}" rel="noreferrer" ` +
                `style="left:${leftPct}%;top:${topPct}%;width:${widthPct}%;height:${heightPct}%">` +
                '</a>',
        );
    }
}

export async function pdfHtml(file, update) {
    assert(file != null && typeof file.name === 'string', 'pdfHtml requires a File');
    assert(typeof update === 'function', 'pdfHtml update callback must be a function');
    const pdf = await openPdf(file);
    const chunks = buildHtmlHeader(file.name);
    try {
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
            update(`Rendering page ${pageNumber} of ${pdf.numPages}…`);
            const page = await pdf.getPage(pageNumber);
            let canvas = null;
            try {
                const rendered = await renderPage(page, HTML_RENDER_EDGE_PX_MAX);
                canvas = rendered.canvas;
                const { viewport } = rendered;
                const imageUrl = await jpegDataUrl(canvas);
                chunks.push('<section><img alt="', `Page ${pageNumber}`, '" src="', imageUrl, '">');
                const { items } = await page.getTextContent();
                appendHtmlTextLayer(chunks, items, viewport);
                appendHtmlLinkLayer(chunks, await page.getAnnotations(), viewport);
                chunks.push('</section>');
            } finally {
                if (canvas) {
                    canvas.width = 0;
                }
                page.cleanup();
            }
        }
        chunks.push('</main></html>');
        return new Blob(chunks, { type: 'text/html' });
    } finally {
        await pdf.destroy();
    }
}

async function addEditableSlide(slide, page, budget) {
    assert(slide != null && page != null, 'addEditableSlide requires a slide and PDF page');
    const viewport = page.getViewport({ scale: 1 });
    assert(viewport.width > 0 && viewport.height > 0, 'page viewport must have positive size');
    const scale = Math.min(SLIDE_WIDTH_IN / viewport.width, SLIDE_HEIGHT_IN / viewport.height);
    const offsetX = (SLIDE_WIDTH_IN - viewport.width * scale) / 2;
    const offsetY = (SLIDE_HEIGHT_IN - viewport.height * scale) / 2;
    const { items } = await page.getTextContent();
    if (!Array.isArray(items) || items.length > budget.itemsLeft) {
        throw new RangeError('Too many PDF text items.');
    }
    budget.itemsLeft -= items.length;
    for (const item of items) {
        if (!item.str) {
            continue;
        }
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        const fontPt = Math.max(4, Math.abs(item.height * scale * POINTS_PER_INCH));
        slide.addText(item.str, {
            x: offsetX + x * scale,
            y: offsetY + y * scale - fontPt / POINTS_PER_INCH,
            w: Math.max(0.03, item.width * scale * 1.14),
            h: fontPt / 57,
        }, fontPt);
    }
}

async function addImageSlide(slide, page) {
    assert(slide != null && page != null, 'addImageSlide requires a slide and PDF page');
    const { canvas } = await renderPage(page, SLIDE_RENDER_EDGE_PX_MAX);
    try {
        assert(canvas.width > 0 && canvas.height > 0, 'rendered slide canvas must be positive');
        const scale = Math.min(SLIDE_WIDTH_IN / canvas.width, SLIDE_HEIGHT_IN / canvas.height);
        const widthIn = canvas.width * scale;
        const heightIn = canvas.height * scale;
        const jpeg = await encodeJpeg(canvas);
        if (jpeg.size > 12 << 20) throw new RangeError('Slide image too large.');
        slide.addImage(new Uint8Array(await jpeg.arrayBuffer()), {
            x: (SLIDE_WIDTH_IN - widthIn) / 2,
            y: (SLIDE_HEIGHT_IN - heightIn) / 2,
            w: widthIn,
            h: heightIn,
        });
    } finally {
        canvas.width = 0;
    }
}

export async function pdfPptx(file, mode, update) {
    assert(file != null, 'pdfPptx requires a File');
    assert(mode === 'image' || mode === 'editable', 'pdfPptx mode must be image or editable');
    assert(typeof update === 'function', 'pdfPptx update callback must be a function');
    const pdf = await openPdf(file);
    try {
        return await buildSlides(pdf, mode, update);
    } finally {
        await pdf.destroy();
    }
}

export async function buildSlides(pdf, mode, update) {
    if (mode !== 'image' && mode !== 'editable') throw new Error('Invalid slide mode.');
    const { createPresentation } = await loadPdfWasmTools();
    const pageCount = pdf.numPages;
    const pptx = createPresentation(pageCount);
    const budget = { itemsLeft: 65536 };
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
        update(`Making slide ${pageNumber} of ${pageCount}…`);
        const page = await pdf.getPage(pageNumber);
        try {
            pptx.addSlide();
            if (mode === 'editable') {
                await addEditableSlide(pptx, page, budget);
            } else {
                await addImageSlide(pptx, page);
            }
        } finally {
            page.cleanup();
        }
    }
    return new Blob([pptx.write()], {
        type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
}

function buildEpubPageXhtml(pageNumber, pageText) {
    assert(Number.isInteger(pageNumber) && pageNumber >= 1, 'pageNumber must be >= 1');
    assert(typeof pageText === 'string', 'pageText must be a string');
    const body = pageText
        .split('\n')
        .filter(Boolean)
        .map((line) => `<p>${escapeXml(line)}</p>`)
        .join('');
    return [
        '<?xml version="1.0"?>',
        '<html xmlns="http://www.w3.org/1999/xhtml">',
        `<head><title>Page ${pageNumber}</title></head>`,
        `<body><h1>Page ${pageNumber}</h1>${body}</body></html>`,
    ].join('');
}

function buildEpubPackageOpf(id, escapedTitle, manifest, spine) {
    assert(typeof id === 'string' && id.length > 0, 'EPUB package requires a UUID');
    assert(Array.isArray(manifest) && Array.isArray(spine), 'manifest and spine must be arrays');
    const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    return [
        '<?xml version="1.0"?>',
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">',
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
        `<dc:identifier id="uid">urn:uuid:${id}</dc:identifier>`,
        `<dc:title>${escapedTitle}</dc:title>`,
        '<dc:language>und</dc:language>',
        `<meta property="dcterms:modified">${modified}</meta>`,
        '</metadata>',
        '<manifest>',
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
        manifest.join(''),
        '</manifest>',
        `<spine>${spine.join('')}</spine>`,
        '</package>',
    ].join('');
}

export async function pdfEpub(file, update) {
    assert(file != null && typeof file.name === 'string', 'pdfEpub requires a File');
    assert(typeof update === 'function', 'pdfEpub update callback must be a function');
    const pages = await fileText(file, update);
    if (!pages.some(Boolean)) {
        throw new Error('No selectable text found. Run OCR first.');
    }
    const id = crypto.randomUUID();
    const title = escapeXml(file.name.replace(/\.pdf$/i, ''));
    const containerXml = [
        '<?xml version="1.0"?>',
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
        '<rootfiles>',
        '<rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/>',
        '</rootfiles></container>',
    ].join('');
    const entries = [
        { name: 'mimetype', data: 'application/epub+zip', compression: 0 },
        { name: 'META-INF/container.xml', data: containerXml },
    ];
    const manifest = [];
    const spine = [];
    const links = [];
    for (let index = 0; index < pages.length; index++) {
        const pageNumber = index + 1;
        const key = `p${pageNumber}`;
        manifest.push(
            `<item id="${key}" href="${key}.xhtml" media-type="application/xhtml+xml"/>`,
        );
        spine.push(`<itemref idref="${key}"/>`);
        links.push(`<li><a href="${key}.xhtml">Page ${pageNumber}</a></li>`);
        entries.push({
            name: `EPUB/${key}.xhtml`,
            data: buildEpubPageXhtml(pageNumber, pages[index]),
        });
    }
    const navXhtml = [
        '<?xml version="1.0"?>',
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">',
        `<head><title>${title}</title></head>`,
        `<body><nav epub:type="toc"><h1>Contents</h1><ol>${links.join('')}</ol></nav>`,
        '</body></html>',
    ].join('');
    entries.push({ name: 'EPUB/nav.xhtml', data: navXhtml });
    entries.push({
        name: 'EPUB/book.opf',
        data: buildEpubPackageOpf(id, title, manifest, spine),
    });
    assert(entries.length === pages.length + 4, 'EPUB zip must contain all expected entries');
    const { buildZip } = await loadPdfWasmTools();
    return new Blob([buildZip(entries)], { type: 'application/epub+zip' });
}

function computeThumbprintIntensity(r, g, b, ink) {
    assert(r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255, 'RGB must be 0..255');
    assert(typeof ink === 'string', 'ink must be a string');
    if (ink === 'black') {
        return r * 0.21 + g * 0.72 + b * 0.07;
    }
    const channelDelta = ink === 'red'
        ? r - Math.max(g, b)
        : Math.max(b, ink === 'violet' ? r : 0) - g;
    return 255 - Math.max(0, channelDelta) * 2.2;
}

export async function thumbprint(file, ink, threshold) {
    assert(file != null, 'thumbprint requires an image File');
    const limit = Number(threshold);
    assert(Number.isFinite(limit), 'thumbprint threshold must be finite');
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    try {
        const longestEdgePx = Math.max(bitmap.width, bitmap.height);
        assert(longestEdgePx > 0, 'thumbprint bitmap must have positive dimensions');
        const scale = Math.min(1, THUMBPRINT_EDGE_PX_MAX / longestEdgePx);
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        assert(context != null, '2D canvas context must be available');
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const data = image.data;
        assert(
            data.length === canvas.width * canvas.height * RGBA_CHANNELS,
            'image data length must match RGBA buffer size',
        );
        const color = INK_RGB[ink] || INK_RGB.black;
        const [inkR, inkG, inkB] = color;
        for (let offset = 0; offset < data.length; offset += RGBA_CHANNELS) {
            const intensity = computeThumbprintIntensity(
                data[offset],
                data[offset + 1],
                data[offset + 2],
                ink,
            );
            const alpha = Math.min(255, Math.max(0, (limit - intensity) * 4));
            data[offset] = inkR;
            data[offset + 1] = inkG;
            data[offset + 2] = inkB;
            data[offset + 3] = alpha;
        }
        context.putImageData(image, 0, 0);
        return await canvasToBlob(canvas, 'image/png');
    } finally {
        bitmap.close();
        canvas.width = 0;
    }
}
