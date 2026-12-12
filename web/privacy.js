import { PDFDocument } from 'pdf-lib';
import { encodeJpeg } from './jpeg-encoding.js';
import { openPdf, pdfBlob, renderPage } from './pdf-operations.js';

const REDACT_RENDER_EDGE_PX_MAX = 2200;
const REPORT_RENDER_EDGE_PX_MAX = 1100;
const LINE_BREAK_MIN_PT = 3;
const MIN_SUSPICIOUS_TEXT_CHARS = 4;
const MAX_SUSPICIOUS_ANGLE_RAD = 0.1;
const MIN_SUSPICIOUS_WIDTH_PX = 8;
const MIN_SUSPICIOUS_HEIGHT_PX = 3;
const SAMPLE_GRID_X = 10;
const SAMPLE_GRID_Y = 4;
const MIN_SAMPLE_PIXELS = 20;
const DARK_CHANNEL_MAX = 42;
const DARK_RATIO_MIN = 0.93;
const RGBA_CHANNELS = 4;

const PII_PATTERNS = [
    /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi,
    /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g,
    /\b[2-9][0-9]{3}[ -]?[0-9]{4}[ -]?[0-9]{4}\b/g,
    /(?<!\d)(?:\+91[ .-]?)?[6-9]\d{4}[ .-]?\d{5}(?!\d)/g,
    /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g,
];

function assert(condition, message) {
    if (!condition) {
        throw new Error(`Assertion failed: ${message}`);
    }
}

function runs(items) {
    assert(Array.isArray(items), 'runs requires an array of PDF text items');
    let line = [];
    const lines = [];
    let baselineY = 0;
    for (const item of items) {
        if (!item.str) {
            continue;
        }
        const thresholdPt = Math.max(LINE_BREAK_MIN_PT, item.height * 0.5);
        if (line.length > 0 && Math.abs(item.transform[5] - baselineY) > thresholdPt) {
            lines.push(line);
            line = [];
        }
        baselineY = item.transform[5];
        line.push(item);
        if (item.hasEOL) {
            lines.push(line);
            line = [];
        }
    }
    if (line.length > 0) {
        lines.push(line);
    }
    assert(lines.length <= items.length, 'line count cannot exceed text item count');
    return lines;
}

function box(item, viewport) {
    assert(item != null && Array.isArray(item.transform), 'box requires a PDF text item');
    assert(viewport != null && viewport.scale > 0, 'box requires a scaled viewport');
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const angle = Math.atan2(item.transform[1], item.transform[0]) -
        (Math.PI * viewport.rotation) / 180;
    return {
        x,
        y,
        angle,
        w: item.width * viewport.scale,
        h: item.height * viewport.scale,
    };
}

function redactLineOnCanvas(line, context, viewport) {
    assert(Array.isArray(line) && line.length > 0, 'redactLineOnCanvas requires a non-empty line');
    assert(context != null && viewport != null, 'canvas context and viewport are required');
    let text = '';
    const offsets = [];
    for (const item of line) {
        offsets.push(text.length);
        text += `${item.str} `;
    }
    assert(offsets.length === line.length, 'offset table must align 1:1 with line items');
    const mask = new Set();
    let lineMatches = 0;
    for (const pattern of PII_PATTERNS) {
        for (const match of text.matchAll(pattern)) {
            lineMatches += 1;
            const matchEnd = match.index + match[0].length;
            line.forEach((item, index) => {
                const start = offsets[index];
                const end = start + item.str.length;
                if (match.index < end && matchEnd > start) {
                    mask.add(item);
                }
            });
        }
    }
    for (const item of mask) {
        const rect = box(item, viewport);
        context.save();
        context.translate(rect.x, rect.y);
        context.rotate(-rect.angle);
        context.fillStyle = '#000';
        context.fillRect(-2, -rect.h * 1.25, rect.w + 4, rect.h * 1.7);
        context.restore();
    }
    assert(lineMatches >= 0, 'match count must be non-negative');
    return lineMatches;
}

export async function autoRedact(file, update) {
    assert(file != null, 'autoRedact requires a File');
    assert(typeof update === 'function', 'autoRedact update callback must be a function');
    const pdf = await openPdf(file);
    const output = await PDFDocument.create();
    let matches = 0;
    try {
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
            update(`Redacting page ${pageNumber} of ${pdf.numPages}…`);
            const page = await pdf.getPage(pageNumber);
            let canvas = null;
            try {
                const rendered = await renderPage(page, REDACT_RENDER_EDGE_PX_MAX);
                canvas = rendered.canvas;
                const { context, viewport } = rendered;
                const { items } = await page.getTextContent();
                for (const line of runs(items)) {
                    matches += redactLineOnCanvas(line, context, viewport);
                }
                const jpeg = await encodeJpeg(canvas);
                const embed = await output.embedJpg(await jpeg.arrayBuffer());
                const view = page.getViewport({ scale: 1 });
                output.addPage([view.width, view.height]).drawImage(embed, {
                    x: 0,
                    y: 0,
                    width: view.width,
                    height: view.height,
                });
            } finally {
                if (canvas) {
                    canvas.width = 0;
                }
                page.cleanup();
            }
        }
        if (matches === 0) {
            throw new Error(
                'No matching text found. Run OCR for scans and review the document manually.',
            );
        }
        assert(output.getPageCount() === pdf.numPages, 'redacted PDF must preserve page count');
        return {
            blob: pdfBlob(await output.save()),
            message: `Detected ${matches} pattern match(es). Review every page before sharing. ` +
                'The export contains rasterized pages.',
        };
    } finally {
        await pdf.destroy();
    }
}

function hasOverlappingDarkText(items, canvas, context, viewport) {
    assert(Array.isArray(items), 'hasOverlappingDarkText requires text items');
    assert(canvas.width > 0 && canvas.height > 0, 'rendered canvas must have positive dimensions');
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    assert(
        pixels.length === canvas.width * canvas.height * RGBA_CHANNELS,
        'pixel buffer length must match canvas RGBA dimensions',
    );
    for (const item of items) {
        if (!item.str || item.str.trim().length < MIN_SUSPICIOUS_TEXT_CHARS) {
            continue;
        }
        const rect = box(item, viewport);
        if (
            Math.abs(rect.angle) > MAX_SUSPICIOUS_ANGLE_RAD ||
            rect.w < MIN_SUSPICIOUS_WIDTH_PX ||
            rect.h < MIN_SUSPICIOUS_HEIGHT_PX
        ) {
            continue;
        }
        let darkCount = 0;
        let insideCount = 0;
        for (let sampleY = 1; sampleY <= SAMPLE_GRID_Y; sampleY++) {
            for (let sampleX = 1; sampleX <= SAMPLE_GRID_X; sampleX++) {
                const x = Math.round(rect.x + (rect.w * sampleX) / (SAMPLE_GRID_X + 1));
                const y = Math.round(rect.y - (rect.h * sampleY) / (SAMPLE_GRID_Y + 1));
                if (x < 0 || x >= canvas.width || y < 0 || y >= canvas.height) {
                    continue;
                }
                const offset = (y * canvas.width + x) * RGBA_CHANNELS;
                insideCount += 1;
                if (
                    pixels[offset] < DARK_CHANNEL_MAX &&
                    pixels[offset + 1] < DARK_CHANNEL_MAX &&
                    pixels[offset + 2] < DARK_CHANNEL_MAX
                ) {
                    darkCount += 1;
                }
            }
        }
        assert(darkCount <= insideCount, 'dark pixel count cannot exceed sampled pixels');
        if (insideCount >= MIN_SAMPLE_PIXELS && darkCount / insideCount >= DARK_RATIO_MIN) {
            return true;
        }
    }
    return false;
}

export async function redactionReport(file, update) {
    assert(file != null && typeof file.arrayBuffer === 'function', 'redactionReport needs a file');
    assert(typeof update === 'function', 'redactionReport update callback must be a function');
    const bytes = await file.arrayBuffer();
    const raw = new TextDecoder().decode(bytes);
    const lastXref = raw.lastIndexOf('startxref');
    const historical = /\/Prev\s+[0-9]+/.test(raw) ||
        (lastXref >= 0 && raw.indexOf('startxref') !== lastXref);
    const pdf = await openPdf(file);
    const alerts = [];
    if (historical) {
        alerts.push(
            'The file appears to contain multiple saved revisions. ' +
                'Earlier versions may contain prior content.',
        );
    }
    try {
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
            update(`Checking page ${pageNumber} of ${pdf.numPages}…`);
            const page = await pdf.getPage(pageNumber);
            let canvas = null;
            try {
                const annotations = await page.getAnnotations();
                if (annotations.some((annotation) => annotation.subtype === 'Redact')) {
                    alerts.push(`Page ${pageNumber}: unapplied redaction annotation found.`);
                }
                const { items } = await page.getTextContent();
                const hasLongText = items.some(
                    (item) => (item.str?.trim().length ?? 0) >= MIN_SUSPICIOUS_TEXT_CHARS,
                );
                if (hasLongText) {
                    const rendered = await renderPage(page, REPORT_RENDER_EDGE_PX_MAX);
                    canvas = rendered.canvas;
                    const overlaps = hasOverlappingDarkText(
                        items,
                        canvas,
                        rendered.context,
                        rendered.viewport,
                    );
                    if (overlaps) {
                        alerts.push(
                            `Page ${pageNumber}: selectable text overlaps a nearly solid ` +
                                'black area.',
                        );
                    }
                }
            } finally {
                if (canvas) {
                    canvas.width = 0;
                }
                page.cleanup();
            }
        }
    } finally {
        await pdf.destroy();
    }
    const body = alerts.join('\n\n') || 'No obvious redaction problems found.';
    return `${body}\n\n` +
        'This is a heuristic check. It can miss hidden text, partial masks, and earlier content.';
}
