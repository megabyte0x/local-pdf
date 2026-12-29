import { PDFDocument } from 'pdf-lib';
import { analyzeSizeJavaScript, formatSizeAnalysis } from './pdf-size-js.js';
import { loadPdfWasmTools, tryPdfEngine } from './pdf-wasm-loader.js';

const PDF_MIME = 'application/pdf';
const ZIP_MIME = 'application/zip';
const PDFJS_BASE_PATH = '/pdfjs-viewer/';

const BYTES_PER_KIB = 1024;
const BYTES_PER_MIB = 1024 * 1024;
// The engine takes the limit as an unsigned 32-bit number.
const SPLIT_LIMIT_BYTES_MAX = 0xffff_ffff;
const RENDER_EDGE_PX_DEFAULT = 1500;
const RENDER_SCALE_MAX = 2.5;
const PIECE_CHARS_MIN = 12;
const EXCERPT_COUNT_QUERY_MAX = 5;
const EXCERPT_COUNT_SUMMARY_MAX = 7;

const XML_ENTITIES = {
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    '"': '&quot;',
    "'": '&apos;',
};

const STOP_WORDS = new Set([
    'about', 'also', 'and', 'are', 'but', 'can', 'could', 'does', 'for', 'from',
    'had', 'has', 'have', 'how', 'into', 'its', 'may', 'more', 'most', 'not',
    'only', 'other', 'our', 'shall', 'should', 'some', 'than', 'that', 'the',
    'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
    'through', 'was', 'were', 'what', 'when', 'where', 'which', 'while', 'who',
    'will', 'with', 'would', 'your',
]);

function assert(condition, message) {
    if (!condition) {
        throw new Error(`Assertion failed: ${message}`);
    }
}

export function pdfBlob(data) {
    assert(data != null, 'pdfBlob requires payload data');
    const blob = new Blob([data], { type: PDF_MIME });
    assert(blob.type === PDF_MIME, 'pdfBlob must produce application/pdf MIME type');
    return blob;
}

export function asBlob(value, type) {
    assert(value != null, 'asBlob requires a value');
    assert(typeof type === 'string' && type.length > 0, 'asBlob requires a MIME type');
    return new Blob([value], { type });
}

export function escapeXml(text) {
    const raw = String(text);
    const escaped = raw.replace(/[<>&"']/g, (char) => XML_ENTITIES[char]);
    assert(typeof escaped === 'string', 'escapeXml must return a string');
    assert(escaped.length >= raw.length, 'escapeXml output cannot be shorter than input');
    return escaped;
}

export function filename(file) {
    assert(file != null, 'filename requires a file');
    assert(typeof file.name === 'string', 'filename requires a string file.name');
    return file.name.replace(/\.[^.]+$/, '');
}

export function size(bytes) {
    assert(Number.isFinite(bytes), 'size requires a finite byte count');
    assert(bytes >= 0, 'size requires a non-negative byte count');
    if (bytes >= BYTES_PER_MIB) {
        return `${(bytes / BYTES_PER_MIB).toFixed(2)} MB`;
    }
    return `${(bytes / BYTES_PER_KIB).toFixed(1)} KB`;
}

export async function openPdf(file, onPassword) {
    assert(file != null && typeof file.arrayBuffer === 'function', 'openPdf requires a File/Blob');
    assert(
        onPassword === undefined || typeof onPassword === 'function',
        'onPassword must be a function when provided',
    );
    const path = `${PDFJS_BASE_PATH}pdf.mjs`;
    const pdfjs = await import(/* @vite-ignore */ path);
    pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE_PATH}pdf.worker.mjs`;
    const task = pdfjs.getDocument({
        data: new Uint8Array(await file.arrayBuffer()),
        cMapUrl: `${PDFJS_BASE_PATH}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${PDFJS_BASE_PATH}standard_fonts/`,
        wasmUrl: `${PDFJS_BASE_PATH}wasm/`,
        iccUrl: `${PDFJS_BASE_PATH}iccs/`,
        isEvalSupported: false,
    });
    if (onPassword) {
        task.onPassword = async (retry, reason) => {
            try {
                const incorrect = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
                const password = await onPassword(incorrect);
                retry(password ?? new Error('Password entry cancelled'));
            } catch (error) {
                retry(error);
            }
        };
    }
    try {
        const pdf = await task.promise;
        assert(Number.isInteger(pdf.numPages) && pdf.numPages >= 0, 'PDF numPages must be valid');
        return pdf;
    } catch (error) {
        await task.destroy();
        throw error;
    }
}

export async function pdfText(pdf, update = () => {}) {
    assert(pdf != null && Number.isInteger(pdf.numPages), 'pdfText requires an open PDF');
    assert(typeof update === 'function', 'pdfText update callback must be a function');
    const pages = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        update(`Reading page ${pageNumber} of ${pdf.numPages}…`);
        const page = await pdf.getPage(pageNumber);
        try {
            const { items } = await page.getTextContent();
            const joined = items
                .map((item) => (item.str || '') + (item.hasEOL ? '\n' : ' '))
                .join('')
                .trim();
            pages.push(joined);
        } finally {
            page.cleanup();
        }
    }
    assert(pages.length === pdf.numPages, 'pdfText must return one entry per page');
    return pages;
}

// The selectable text of every page of a file. PDF.js reads what the engine refuses:
// right-to-left text, fonts without Unicode values, and damaged or encrypted files.
export async function fileText(file, update = () => {}) {
    assert(file != null && typeof file.arrayBuffer === 'function', 'fileText requires a File');
    assert(typeof update === 'function', 'fileText update callback must be a function');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pages = await tryPdfEngine(engine => engine.readText(bytes));
    if (pages) {
        return pages;
    }
    const pdf = await openPdf(file);
    try {
        return await pdfText(pdf, update);
    } finally {
        await pdf.destroy();
    }
}

export async function renderPage(page, max = RENDER_EDGE_PX_DEFAULT) {
    assert(page != null, 'renderPage requires a PDF page');
    assert(Number.isFinite(max) && max > 0, 'renderPage max edge must be positive');
    const base = page.getViewport({ scale: 1 });
    const longestEdgePt = Math.max(base.width, base.height);
    assert(longestEdgePt > 0, 'PDF page viewport must have positive dimensions');
    const scale = Math.min(RENDER_SCALE_MAX, max / longestEdgePt);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    assert(canvas.width > 0 && canvas.height > 0, 'rendered canvas dimensions must be positive');
    const context = canvas.getContext('2d', { willReadFrequently: false });
    assert(context != null, '2D canvas context must be available');
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    return { canvas, context, viewport };
}

export async function flip(file, direction) {
    assert(file != null && typeof file.arrayBuffer === 'function', 'flip requires a File/Blob');
    assert(
        direction === 'horizontal' || direction === 'vertical',
        'flip direction must be horizontal or vertical',
    );
    const bytes = new Uint8Array(await file.arrayBuffer());
    const flipped = await tryPdfEngine(engine => engine.flipPages(bytes, direction === 'vertical'));
    if (flipped) {
        return pdfBlob(flipped);
    }
    const input = await PDFDocument.load(bytes);
    const output = await PDFDocument.create();
    const pageCount = input.getPageCount();
    const horizontal = direction !== 'vertical';
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
        const original = input.getPage(pageIndex);
        const { width, height } = original.getSize();
        const page = output.addPage([width, height]);
        page.setRotation(original.getRotation());
        if (!original.node.Contents()) {
            continue;
        }
        const embed = await output.embedPage(original);
        page.drawPage(embed, {
            x: horizontal ? width : 0,
            y: horizontal ? 0 : height,
            xScale: horizontal ? -1 : 1,
            yScale: horizontal ? 1 : -1,
        });
    }
    assert(output.getPageCount() === pageCount, 'flipped PDF must preserve page count');
    return pdfBlob(await output.save());
}

async function section(source, startIndex, endIndex) {
    assert(source != null, 'section requires a source PDFDocument');
    assert(
        Number.isInteger(startIndex) && Number.isInteger(endIndex) && startIndex < endIndex,
        'section requires a non-empty [startIndex, endIndex) page range',
    );
    const pdf = await PDFDocument.create();
    const indices = Array.from(
        { length: endIndex - startIndex },
        (_, offset) => startIndex + offset,
    );
    const pages = await pdf.copyPages(source, indices);
    for (const page of pages) {
        pdf.addPage(page);
    }
    assert(pdf.getPageCount() === endIndex - startIndex, 'section page count must match range');
    return pdf.save();
}

async function findSizeSectionEnd(source, firstIndex, pageCount, limitBytes, initialPayload) {
    assert(firstIndex >= 0 && firstIndex < pageCount, 'firstIndex must be in bounds');
    assert(limitBytes > 0, 'limitBytes must be positive');
    let low = firstIndex + 2;
    let high = pageCount;
    let end = firstIndex + 1;
    let payload = initialPayload;
    // Binary search halves [low, high] each iteration, so it terminates within log2(pages) + 2.
    const stepsMax = Math.ceil(Math.log2(pageCount + 1)) + 2;
    let steps = 0;
    while (low <= high) {
        steps += 1;
        assert(steps <= stepsMax, 'size split binary search exceeded proven step bound');
        const next = Math.floor((low + high) / 2);
        const bytes = await section(source, firstIndex, next);
        if (bytes.byteLength <= limitBytes) {
            end = next;
            payload = bytes;
            low = next + 1;
        } else {
            high = next - 1;
        }
    }
    assert(end > firstIndex && end <= pageCount, 'size section end must make forward progress');
    return { end, payload };
}

function oversizeWarning(pageNumber, sizeBytes) {
    assert(Number.isInteger(pageNumber) && pageNumber >= 1, 'pageNumber must be positive');
    return `Page ${pageNumber} exceeds the limit by itself (${size(sizeBytes)}).`;
}

function withWarnings(entries, warnings) {
    assert(Array.isArray(entries) && Array.isArray(warnings), 'entries and warnings are lists');
    if (warnings.length > 0) {
        entries.push({ name: 'oversize-pages.txt', data: warnings.join('\n') });
    }
    return entries;
}

function splitLimitBytes(option) {
    const limitBytes = Math.floor(Number(option) * BYTES_PER_KIB);
    if (!(limitBytes > 0)) {
        throw new Error('Enter a positive part size.');
    }
    return Math.min(limitBytes, SPLIT_LIMIT_BYTES_MAX);
}

function nameSizeParts(parts, limitBytes) {
    assert(parts.length > 0, 'a split PDF has at least one part');
    const entries = [];
    const warnings = [];
    let start = 0;
    for (const { end, data } of parts) {
        assert(end > start, 'parts must advance');
        if (data.byteLength > limitBytes) {
            warnings.push(oversizeWarning(start + 1, data.byteLength));
        }
        entries.push({ name: `pages-${start + 1}-${end}.pdf`, data });
        start = end;
    }
    return withWarnings(entries, warnings);
}

async function archiveBySize(source, pageCount, limitBytes, update) {
    assert(pageCount >= 0, 'pageCount must be non-negative');
    assert(typeof update === 'function', 'update callback must be a function');
    const entries = [];
    const warnings = [];
    for (let firstIndex = 0; firstIndex < pageCount;) {
        update(`Packaging from page ${firstIndex + 1}…`);
        let end = firstIndex + 1;
        let payload = await section(source, firstIndex, end);
        if (payload.byteLength > limitBytes) {
            warnings.push(oversizeWarning(firstIndex + 1, payload.byteLength));
        } else {
            const fitted = await findSizeSectionEnd(
                source,
                firstIndex,
                pageCount,
                limitBytes,
                payload,
            );
            end = fitted.end;
            payload = fitted.payload;
        }
        assert(end > firstIndex, 'archiveBySize must advance at least one page per part');
        entries.push({ name: `pages-${firstIndex + 1}-${end}.pdf`, data: payload });
        firstIndex = end;
    }
    return withWarnings(entries, warnings);
}

async function collectBookmarkBoundaries(pdf) {
    assert(pdf != null, 'collectBookmarkBoundaries requires an open PDF');
    const outline = (await pdf.getOutline()) || [];
    const boundaries = [];
    // Resolve outline entries sequentially to keep PDF.js worker IPC bounded.
    for (const entry of outline) {
        const dest = typeof entry.dest === 'string'
            ? await pdf.getDestination(entry.dest)
            : entry.dest;
        if (!dest || dest.length === 0) {
            continue;
        }
        const pageIndex = typeof dest[0] === 'number'
            ? dest[0]
            : await pdf.getPageIndex(dest[0]);
        if (pageIndex !== null) {
            boundaries.push(pageIndex);
        }
    }
    assert(boundaries.length <= outline.length, 'boundaries cannot exceed outline entries');
    return boundaries;
}

async function collectSectionBoundaries(file, mode, option, update) {
    assert(mode === 'text' || mode === 'bookmarks', 'boundary mode must be text or bookmarks');
    assert(typeof update === 'function', 'update callback must be a function');
    if (mode === 'text') {
        const query = String(option).trim().toLocaleLowerCase();
        if (!query) {
            throw new Error('Enter text to find.');
        }
        const content = await fileText(file, update);
        return content.flatMap(
            (pageText, index) => (pageText.toLocaleLowerCase().includes(query) ? [index] : []),
        );
    }
    const pdf = await openPdf(file);
    try {
        return await collectBookmarkBoundaries(pdf);
    } finally {
        await pdf.destroy();
    }
}

async function boundarySections(pageCount, file, mode, option, update) {
    assert(pageCount >= 0, 'pageCount must be non-negative');
    const rawBoundaries = await collectSectionBoundaries(file, mode, option, update);
    if (rawBoundaries.length === 0) {
        const message = mode === 'text'
            ? 'No pages match that text.'
            : 'This PDF has no usable top-level bookmarks.';
        throw new Error(message);
    }
    const boundaries = Array.from(new Set([0, ...rawBoundaries, pageCount]))
        .filter((index) => index >= 0 && index <= pageCount)
        .sort((a, b) => a - b);
    assert(boundaries.length >= 2, 'split boundaries must span at least one section');
    return boundaries.slice(1).map((end, index) => {
        assert(boundaries[index] < end, 'sorted unique boundaries must be strictly increasing');
        return { start: boundaries[index], end };
    });
}

async function sectionFiles(sections, bytes, loadSource) {
    assert(sections.length > 0, 'sectionFiles requires at least one section');
    const groups = sections.map(({ start, end }) => (
        Array.from({ length: end - start }, (_, offset) => start + offset)
    ));
    const files = await tryPdfEngine(engine => engine.extractPages(bytes, groups));
    if (files) {
        return files;
    }
    const source = await loadSource();
    const fallback = [];
    for (const { start, end } of sections) {
        fallback.push(await section(source, start, end));
    }
    return fallback;
}

async function sizeEntries(bytes, option, update, loadSource) {
    const limitBytes = splitLimitBytes(option);
    const parts = await tryPdfEngine(engine => engine.splitBySize(bytes, limitBytes));
    if (parts) {
        return nameSizeParts(parts, limitBytes);
    }
    const source = await loadSource();
    return archiveBySize(source, source.getPageCount(), limitBytes, update);
}

export async function archiveSections(file, mode, option, update) {
    assert(file != null && typeof file.arrayBuffer === 'function', 'archiveSections needs a file');
    assert(
        mode === 'size' || mode === 'text' || mode === 'bookmarks',
        'archiveSections mode must be size, text, or bookmarks',
    );
    const bytes = new Uint8Array(await file.arrayBuffer());
    let source = null;
    const loadSource = async () => (source ??= await PDFDocument.load(bytes));
    let entries;
    if (mode === 'size') {
        entries = await sizeEntries(bytes, option, update, loadSource);
    } else {
        const pageCount = await tryPdfEngine(engine => engine.pageCount(bytes)) ??
            (await loadSource()).getPageCount();
        const sections = await boundarySections(pageCount, file, mode, option, update);
        const files = await sectionFiles(sections, bytes, loadSource);
        entries = sections.map(({ start, end }, index) => (
            { name: `pages-${start + 1}-${end}.pdf`, data: files[index] }
        ));
    }
    const { buildZip } = await loadPdfWasmTools();
    return new Blob([buildZip(entries)], { type: ZIP_MIME });
}

export async function analyzeSize(file) {
    assert(file != null && typeof file.arrayBuffer === 'function', 'analyzeSize requires a file');
    try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const { analyzeSize: analyzeWasm } = await loadPdfWasmTools();
        const formatted = formatSizeAnalysis(file, analyzeWasm(bytes));
        assert(typeof formatted === 'string' && formatted.length > 0, 'size output must be text');
        return formatted;
    } catch {
        // Fall back to the pure-JS analyzer when WASM rejects encrypted/repaired PDFs.
        const fallback = await analyzeSizeJavaScript(file);
        assert(typeof fallback === 'string' && fallback.length > 0, 'fallback output must be text');
        return fallback;
    }
}

export function pieces(text) {
    assert(text !== undefined, 'pieces requires a text input');
    const result = String(text)
        .trim()
        .split(/\n+|(?<=[.!?])\s+(?=[\p{Lu}\d])/u)
        .map((segment) => segment.trim())
        .filter((segment) => segment.length >= PIECE_CHARS_MIN);
    assert(Array.isArray(result), 'pieces must return an array');
    return result;
}

function words(text) {
    assert(typeof text === 'string', 'words requires a string input');
    const matches = text.toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
    const filtered = matches.filter((word) => !STOP_WORDS.has(word));
    assert(filtered.length <= matches.length, 'filtered words cannot exceed matched tokens');
    return filtered;
}

function buildTermCounts(lines, query) {
    assert(Array.isArray(lines), 'buildTermCounts requires a lines array');
    const terms = new Map();
    const tokens = query ? words(query) : lines.flatMap((entry) => words(entry.line));
    for (const term of tokens) {
        terms.set(term, (terms.get(term) || 0) + 1);
    }
    assert(terms.size <= tokens.length, 'unique terms cannot exceed total tokens');
    return terms;
}

export function excerpts(pages, query) {
    assert(Array.isArray(pages), 'excerpts requires an array of page strings');
    const lines = pages.flatMap(
        (text, pageIndex) => pieces(text).map((line) => ({ line, page: pageIndex + 1 })),
    );
    if (lines.length === 0) {
        throw new Error('No selectable text found. Run OCR on scanned PDFs first.');
    }
    const terms = buildTermCounts(lines, query);
    const ranked = lines.map((entry, order) => {
        const unique = [...new Set(words(entry.line))];
        const rawScore = unique.reduce(
            (acc, word) => acc + (query ? terms.get(word) || 0 : Math.log(terms.get(word) || 1)),
            0,
        );
        const score = query ? rawScore : rawScore / Math.sqrt(unique.length || 1);
        return { ...entry, order, score };
    });
    const maxResults = query ? EXCERPT_COUNT_QUERY_MAX : EXCERPT_COUNT_SUMMARY_MAX;
    const chosen = ranked
        .filter((entry) => !query || entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, maxResults);
    assert(chosen.length <= maxResults, 'chosen excerpts must respect result limit');
    if (!query) {
        chosen.sort((a, b) => a.order - b.order);
    }
    if (chosen.length === 0) {
        return 'No relevant passages found. Try specific words from the document.';
    }
    return chosen.map(({ line, page }) => `Page ${page} · ${line}`).join('\n\n');
}
