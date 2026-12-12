import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertPdfImages, selectedPages } from '../image-conversion.js';
import { checkDictionary, label } from '../image-labels.js';

function fakeContext(canvas) {
    return {
        fillRect() {},
        drawImage() {},
        getImageData: (left, top, width, height) => {
            canvas.pixels ??= { data: new Uint8ClampedArray(width * height * 4).fill(200) };
            return canvas.pixels;
        },
        putImageData() {},
    };
}

function installDocument(t) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const canvases = [];
    Object.defineProperty(globalThis, 'document', {
        configurable: true, value: {
            createElement: () => {
                const canvas = {
                    getContext: () => fakeContext(canvas),
                    toBlob(callback, type) {
                        callback({ type, width: this.width, height: this.height });
                    },
                };
                canvases.push(canvas);
                return canvas;
            },
        },
    });
    t.after(() => previous
        ? Object.defineProperty(globalThis, 'document', previous)
        : delete globalThis.document);
    return canvases;
}

function fakePdf(dimensions, renderScales, pageRequests) {
    return {
        async getPage(n) {
            pageRequests.push(n);
            const [width, height] = dimensions[n - 1];
            return {
                getViewport: ({ scale }) => ({
                    width: width * scale, height: height * scale, scale,
                }),
                render({ viewport }) {
                    renderScales.push(viewport.scale);
                    return { promise: Promise.resolve() };
                },
                cleanup() {},
            };
        },
    };
}

async function convert(t, dimensions, overrides = {}) {
    const { layout = 'separate', dpi = '300', style = 'original', ...rest } = overrides;
    const canvases = installDocument(t);
    const renderScales = [];
    const pageRequests = [];
    const pdf = fakePdf(dimensions, renderScales, pageRequests);
    const outputs = [];
    const pages = rest.pages ?? dimensions.map((_, index) => index + 1);
    await convertPdfImages(pdf, pages, {
        dpi, layout, format: 'png', style, quality: 'high', ...rest.options,
    }, () => {}, (blob, page, effectiveDpi) => outputs.push({ ...blob, page, effectiveDpi }));
    return { outputs, renderScales, pageRequests, canvases };
}

test('separate US Letter pages render at 300 DPI', async t => {
    const { outputs, renderScales } = await convert(t, [[612, 792], [792, 612]]);
    assert.deepEqual(outputs, [
        { type: 'image/png', width: 2550, height: 3300, page: 1, effectiveDpi: null },
        { type: 'image/png', width: 3300, height: 2550, page: 2, effectiveDpi: null },
    ]);
    assert.deepEqual(renderScales, [300 / 72, 300 / 72]);
});

test('separate pages report both the area and edge caps', async t => {
    const { outputs: [area, edge] } = await convert(t, [[1200, 1200], [50, 4500]]);
    assert.ok(area.width * area.height <= 12_000_000);
    assert.ok(area.effectiveDpi > 200 && area.effectiveDpi < 300);
    assert.equal(edge.height, 8192);
    assert.equal(edge.effectiveDpi, 8192 / 4500 * 72);
});

test('long image uses a common resolution and reports the capped DPI', async t => {
    const dimensions = [[612, 792], [612, 792], [792, 612]];
    const { outputs: [long], renderScales } = await convert(t, dimensions, { layout: 'long' });
    assert.equal(long.page, null);
    assert.ok(long.width * long.height <= 12_000_000);
    assert.ok(long.height <= 8192);
    assert.ok(long.effectiveDpi < 300);
    assert.deepEqual(renderScales, Array(3).fill(renderScales[0]));
});

test('long image preserves requested DPI when it fits', async t => {
    const { outputs } = await convert(t, [[612, 792], [612, 792]], { layout: 'long', dpi: '150' });
    assert.deepEqual(outputs, [
        { type: 'image/png', width: 1275, height: 3300, page: null, effectiveDpi: null },
    ]);
});

test('empty page selection produces no output', async t => {
    const { outputs } = await convert(t, [], { layout: 'long' });
    assert.deepEqual(outputs, []);
});

test('a long image exceeding the edge limit even at one pixel per page is rejected', async t => {
    await assert.rejects(
        convert(t, Array(8193).fill([612, 792]), { layout: 'long' }),
        /tooManyPages/,
    );
});

test('a long image over the one-row-per-page bound is rejected before reading pages', async t => {
    const dimensions = Array(8193).fill([612, 792]);
    const pageRequests = [];
    installDocument(t);
    const pdf = fakePdf(dimensions, [], pageRequests);
    const options = {
        dpi: '300', layout: 'long', format: 'png', style: 'original', quality: 'high',
    };
    const pages = dimensions.map((_, index) => index + 1);
    await assert.rejects(convertPdfImages(pdf, pages, options, () => {}, () => {}), /tooManyPages/);
    assert.equal(pageRequests.length, 0);
});

test('a long image at the row bound is measured, then rejected by the edge limit', async t => {
    const { outputs } = await convert(t, Array(8192).fill([1, 1]), { layout: 'long', dpi: '72' });
    assert.equal(outputs.length, 1);
    assert.equal(outputs[0].height, 8192);
    await assert.rejects(
        convert(t, [...Array(8191).fill([1, 1]), [1, 3]], { layout: 'long', dpi: '72' }),
        /tooManyPages/,
    );
});

test('the pixel filter fallback applies black and white without a canvas filter', async t => {
    const { outputs, canvases } = await convert(t, [[1, 1]], { style: 'mono', dpi: '72' });
    assert.equal(outputs.length, 1);
    const filtered = canvases.find(canvas => canvas.pixels);
    assert.deepEqual([...filtered.pixels.data], [255, 255, 255, 200]);
});

test('page selection accepts ranges and normalizes order and duplicates', () => {
    assert.deepEqual(selectedPages('', 3), [1, 2, 3]);
    assert.deepEqual(selectedPages('  ', 0), []);
    assert.deepEqual(selectedPages('3, 1-2, 2–3', 3), [1, 2, 3]);
    assert.deepEqual(selectedPages('2 - 2', 2), [2]);
});

test('page selection rejects pages outside the document and malformed ranges', () => {
    for (const value of ['0', '4', '3-2', '1-4', 'a', '1,,2', '-1', '1.5']) {
        assert.equal(selectedPages(value, 3), null, value);
    }
    assert.equal(selectedPages('1', 0), null);
});

test('conversion rejects unknown options and unordered pages as programming errors', async t => {
    const cases = [
        { options: { quality: 'max' } },
        { options: { layout: 'grid' } },
        { options: { format: 'gif' } },
        { options: { style: 'neon' } },
        { pages: [2, 1] },
        { pages: [1, 1] },
        { pages: [0] },
    ];
    for (const overrides of cases) {
        await assert.rejects(convert(t, [[612, 792], [612, 792]], overrides), /assertion failed/);
    }
});

test('labels fill placeholders and every translation names the same placeholders', () => {
    assert.match(label('rendering', { name: 'a.pdf', page: 1, total: 2 }), /a\.pdf/);
    assert.throws(() => label('rendering', { name: 'a.pdf' }), /assertion failed/);
    assert.throws(() => label('missing-label'), /assertion failed/);
    assert.equal(checkDictionary({ saved: 'Saved {count}' }), true);
    assert.throws(() => checkDictionary({ saved: 'Saved' }), /placeholders match/);
    assert.throws(() => checkDictionary({ extra: 'x' }), /exists in English/);
});
