import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { buildSlides } from '../conversions.js';
import { loadPdfWasmTools, loadPdfWasmExports } from '../pdf-wasm-loader.js';

const pixels = new Uint8ClampedArray(64 * 32 * 4);
for (let i = 0; i < 64 * 32; i++) {
    pixels.set([(i % 64) * 4, (i >> 6) * 8, 127, i % 256], i * 4);
}

function installCanvas(t) {
    const document = globalThis.document;
    t.after(() => { globalThis.document = document; });
    globalThis.document = {
        createElement: () => ({
            getContext: () => ({
                fillRect() {}, drawImage() {},
                getImageData: () => ({ data: pixels }),
            }),
        }),
    };
}

const page = {
    getViewport: () => ({
        width: 64, height: 32, convertToViewportPoint: (x, y) => [x, 32 - y],
    }),
    getTextContent: () => ({ items: [
        { str: 'A & Ω', transform: [1, 0, 0, 1, 4, 20], height: 1, width: 10 },
    ] }),
    render: () => ({ promise: Promise.resolve() }),
    cleanup() {},
};
const pdf = { numPages: 1, getPage: () => page };

function checkRect(xml, inches) {
    const [x, y, w, h] = inches.map(value => Math.round(value * 914400));
    assert.ok(xml.includes(`<a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/>`));
}

test('editable WASM slides keep PDF positions, text, font, margins and page order', async () => {
    const empty = { ...page, getTextContent: () => ({ items: [] }) };
    const blob = await buildSlides({ numPages: 2, getPage: n => n === 1 ? page : empty },
        'editable', () => {});
    const parts = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    const xml = path => new TextDecoder().decode(parts[path]);
    assert.match(xml('ppt/presentation.xml'), /cx="12192000" cy="6858000"/);
    const slide = xml('ppt/slides/slide1.xml');
    assert.match(slide, /A &amp; Ω/);
    assert.match(slide, /typeface="Arial"/);
    assert.match(slide, /wrap="none" lIns="0" tIns="0" rIns="0" bIns="0".*anchor="t"/);
    const scale = 13.33 / 64;
    assert.ok(slide.includes(`sz="${Math.round(scale * 7200)}"`));
    checkRect(slide, [4 * scale, (7.5 - 32 * scale) / 2 + 11 * scale, 11.4 * scale, scale * 72 / 57]);
    assert.ok(parts['ppt/slides/slide2.xml']);
    assert.doesNotMatch(xml('ppt/slides/slide2.xml'), /<a:t>/);
});

test('image WASM slide centers the original quality-95 JPEG without recompression', async t => {
    installCanvas(t);
    const blob = await buildSlides(pdf, 'image', () => {});
    const parts = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    const slide = new TextDecoder().decode(parts['ppt/slides/slide1.xml']);
    checkRect(slide, [0, (7.5 - 13.33 / 2) / 2, 13.33, 13.33 / 2]);
    assert.match(slide, /<p:pic>/);
    const image = Object.keys(parts).find(key => key.startsWith('ppt/media/'));
    const tools = await loadPdfWasmTools();
    assert.deepEqual(parts[image], tools.encodeJpeg(pixels, 64, 32, { quality: 95 }));
});

test('PPTX limits reject invalid dimensions, malformed decks and truncated input', async () => {
    const { createPresentation } = await loadPdfWasmTools();
    assert.throws(() => createPresentation(513));
    const deck = createPresentation(1);
    deck.addSlide();
    const rect = { x: 0, y: 0, w: 1, h: 1 };
    assert.throws(() => deck.addText('bad', { ...rect, x: NaN }, 12));
    assert.throws(() => deck.addText('a'.repeat(32768), rect, 12));
    deck.addImage(new Uint8Array([1, 2]), rect);
    assert.throws(() => deck.write());
    const wasm = await loadPdfWasmExports();
    const ptr = wasm.zip_build_alloc(16);
    try {
        new Uint32Array(wasm.memory.buffer, ptr, 2).set([1, 1]);
        for (let size = 0; size <= 8; size++) {
            assert.notEqual(wasm.pptx_build_run(ptr, size, ptr + 8), 0);
        }
    } finally {
        wasm.zip_build_dealloc(ptr, 16);
    }
});
