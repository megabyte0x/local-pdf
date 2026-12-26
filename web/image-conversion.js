import { encodeJpeg } from './jpeg-encoding.js';

export const formats = {
    jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
};

const quality = {
    low: .65,
    normal: .85,
    high: .97,
};
const filters = {
    original: 'none',
    mono: 'grayscale(1) contrast(10000%)',
    sepia: 'sepia(1)',
    contrast: 'contrast(1.75)',
};
const layouts = new Set(['separate', 'long']);

// Output canvas limits in pixels; pages are scaled down below the requested DPI to fit them.
const imagePixelsMax = 12_000_000;
const imageEdgePixelsMax = 8192;
const pointsPerInch = 72;
const dpiDefault = 300;
const rgbaBytesPerPixel = 4;

function assert(condition, message) {
    if (!condition) throw new Error(`assertion failed: ${message}`);
}

function isPageNumber(value) {
    return Number.isSafeInteger(value) && value >= 1;
}

export function selectedPages(value, total) {
    assert(typeof value === 'string', 'page range is text');
    assert(Number.isSafeInteger(total) && total >= 0, 'page total is a count');
    if (!value.trim()) return Array.from({ length: total }, (_, index) => index + 1);
    // Every accepted page lies in 1..total, so the set and the loops below are bounded by total.
    const unique = new Set();
    for (const part of value.split(',')) {
        const range = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
        if (!range) return null;
        const first = Number(range[1]);
        const last = range[2] === undefined ? first : Number(range[2]);
        if (first < 1 || last < first || last > total) return null;
        for (let page = first; page <= last; page++) unique.add(page);
    }
    const pages = [...unique].sort((a, b) => a - b);
    assert(pages.length >= 1 && pages.length <= total, 'selection is within the document');
    assert(pages[pages.length - 1] <= total, 'last selected page exists');
    return pages;
}

function makeCanvas(width, height) {
    assert(Number.isSafeInteger(width) && width >= 1, 'canvas width is whole pixels');
    assert(Number.isSafeInteger(height) && height >= 1, 'canvas height is whole pixels');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    return { canvas, context };
}

// Returns pixels per PDF point: the requested resolution, lowered to fit both canvas limits.
function fitScale(width, height, target) {
    assert(Number.isFinite(width) && width >= 0, 'page width is finite points');
    assert(Number.isFinite(height) && height >= 0, 'page height is finite points');
    assert(target > 0, 'target scale is positive');
    const scale = Math.min(
        target,
        imageEdgePixelsMax / Math.max(width, height),
        Math.sqrt(imagePixelsMax / (width * height)),
    );
    assert(scale > 0 && scale <= target, 'scale never exceeds the requested resolution');
    return scale;
}

function fittedSize({ width, height }, scale) {
    assert(scale > 0, 'scale is positive');
    const size = {
        width: Math.max(1, Math.floor(width * scale)),
        height: Math.max(1, Math.floor(height * scale)),
        factor: scale,
    };
    assert(size.width >= 1 && size.height >= 1, 'fitted size has whole pixels');
    return size;
}

async function drawPage(page, size, output, style, top = 0, direct = false) {
    assert(style in filters, 'image style is known');
    assert(top >= 0 && top + size.height <= output.canvas.height, 'page fits output height');
    assert(size.width <= output.canvas.width, 'page fits output width');
    const viewport = page.getViewport({ scale: size.factor });
    if (direct) {
        try {
            await page.render({
                canvas: output.canvas, canvasContext: output.context, viewport, background: '#fff',
            }).promise;
        } finally {
            page.cleanup();
        }
        return;
    }
    const { canvas, context } = makeCanvas(size.width, size.height);
    try {
        await page.render({ canvas, canvasContext: context, viewport, background: '#fff' })
            .promise;
        if ('filter' in output.context) output.context.filter = filters[style];
        else if (style !== 'original') filterPixels(context, canvas.width, canvas.height, style);
        const left = Math.floor((output.canvas.width - canvas.width) / 2);
        output.context.drawImage(canvas, left, top);
    } finally {
        // Shrinking the canvas frees its pixel buffer without waiting for garbage collection.
        canvas.width = 0;
        page.cleanup();
    }
}

function filterPixels(context, width, height, style) {
    assert(style === 'mono' || style === 'sepia' || style === 'contrast', 'pixel style');
    const pixels = context.getImageData(0, 0, width, height);
    const data = pixels.data;
    assert(data.length === width * height * rgbaBytesPerPixel, 'pixel buffer is RGBA');
    for (let index = 0; index < data.length; index += rgbaBytesPerPixel) {
        const [r, g, b] = [data[index], data[index + 1], data[index + 2]];
        if (style === 'mono') {
            const value = .2126 * r + .7152 * g + .0722 * b >= 128 ? 255 : 0;
            data[index] = data[index + 1] = data[index + 2] = value;
        } else if (style === 'sepia') {
            data[index] = .393 * r + .769 * g + .189 * b;
            data[index + 1] = .349 * r + .686 * g + .168 * b;
            data[index + 2] = .272 * r + .534 * g + .131 * b;
        } else {
            data[index] = (r - 128) * 1.75 + 128;
            data[index + 1] = (g - 128) * 1.75 + 128;
            data[index + 2] = (b - 128) * 1.75 + 128;
        }
    }
    context.putImageData(pixels, 0, 0);
}

async function encode(canvas, format, encoding, dpi) {
    assert(format in formats, 'image format is known');
    assert(encoding > 0 && encoding <= 1, 'encoding quality is a fraction');
    if (format === 'jpg') return encodeJpeg(canvas, { quality: encoding, dpi });
    const mime = formats[format];
    const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, encoding));
    if (blob?.type === mime) return blob;
    if (format !== 'webp') throw new Error('encode');
    // toBlob falls back to PNG when WebP is unsupported; use the bundled offline encoder.
    const { default: encodeWebP } = await import('@jsquash/webp/encode.js');
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const bytes = await encodeWebP(pixels, { quality: Math.round(encoding * 100) });
    return new Blob([bytes], { type: mime });
}

async function outputImage(image, settings, scale, pageNumber, output) {
    const effectiveDpi = scale * pointsPerInch;
    const blob = await encode(image.canvas, settings.format, settings.encoding, effectiveDpi);
    await output(blob, pageNumber, scale < settings.target ? effectiveDpi : null);
}

function conversionSettings(options) {
    assert(options.quality in quality, 'quality is known');
    assert(layouts.has(options.layout), 'layout is known');
    const dpi = Number(options.dpi) || dpiDefault;
    assert(Number.isFinite(dpi) && dpi > 0, 'resolution is positive DPI');
    const settings = {
        encoding: quality[options.quality],
        target: dpi / pointsPerInch,
        format: options.format,
        style: options.style,
    };
    assert(settings.format in formats, 'format is known');
    assert(settings.style in filters, 'style is known');
    return settings;
}

async function measureLongImage(pdf, pages, target) {
    const measurements = [];
    for (const pageNumber of pages) {
        const page = await pdf.getPage(pageNumber);
        measurements.push(page.getViewport({ scale: 1 }));
        page.cleanup();
    }
    assert(measurements.length === pages.length, 'every page is measured');
    const totalHeight = measurements.reduce((sum, size) => sum + size.height, 0);
    const maxWidth = measurements.reduce((width, size) => Math.max(width, size.width), 0);
    const scale = fitScale(maxWidth, totalHeight, target);
    const sizes = measurements.map(size => fittedSize(size, scale));
    const width = sizes.reduce((largest, size) => Math.max(largest, size.width), 0);
    const height = sizes.reduce((sum, size) => sum + size.height, 0);
    // Each page is at least one pixel tall, so rounding can still exceed the limits.
    const fits = Math.max(width, height) <= imageEdgePixelsMax && width * height <= imagePixelsMax;
    if (!fits) throw new Error('tooManyPages');
    assert(height >= pages.length, 'every page has at least one row');
    return { scale, sizes, width, height };
}

async function convertLongImage(pdf, pages, settings, progress, output) {
    if (!pages.length) return;
    // Every page needs at least one pixel row, so this bound rejects before measuring pages.
    if (pages.length > imageEdgePixelsMax) throw new Error('tooManyPages');
    const { scale, sizes, width, height } = await measureLongImage(pdf, pages, settings.target);
    const image = makeCanvas(width, height);
    try {
        let top = 0;
        for (const [index, pageNumber] of pages.entries()) {
            progress(index + 1);
            const page = await pdf.getPage(pageNumber);
            await drawPage(page, sizes[index], image, settings.style, top);
            top += sizes[index].height;
        }
        assert(top === height, 'pages fill the long image exactly');
        await outputImage(image, settings, scale, null, output);
    } finally {
        image.canvas.width = 0;
    }
}

async function convertSeparateImages(pdf, pages, settings, progress, output) {
    for (const [index, pageNumber] of pages.entries()) {
        progress(index + 1);
        const page = await pdf.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        const scale = fitScale(base.width, base.height, settings.target);
        const size = fittedSize(base, scale);
        assert(Math.max(size.width, size.height) <= imageEdgePixelsMax, 'page edge fits');
        assert(size.width * size.height <= imagePixelsMax, 'page area fits');
        const image = makeCanvas(size.width, size.height);
        try {
            await drawPage(page, size, image, settings.style, 0, settings.style === 'original');
            await outputImage(image, settings, scale, pageNumber, output);
        } finally {
            image.canvas.width = 0;
        }
    }
}

export async function convertPdfImages(pdf, pages, options, progress, output) {
    assert(Array.isArray(pages), 'pages is a list');
    const ascending = pages.every((page, index) => index === 0 || page > pages[index - 1]);
    assert(pages.every(isPageNumber), 'pages are page numbers');
    assert(ascending, 'pages are unique and ascending');
    const settings = conversionSettings(options);
    if (options.layout === 'long') {
        await convertLongImage(pdf, pages, settings, progress, output);
    } else {
        await convertSeparateImages(pdf, pages, settings, progress, output);
    }
}
