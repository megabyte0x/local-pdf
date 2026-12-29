import assert from 'node:assert/strict';
import test from 'node:test';
import { convertPdfImages } from './image-conversion.js';

function mockPdf(pages, failOnRender = 0) {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases = [];
  const renders = [];
  let renderCount = 0;
  let cleanups = 0;
  const renderError = new Error('mock render failed');

  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const calls = { fills: [], draws: [], contextOptions: null };
      const context = {
        filter: 'none',
        fillStyle: '',
        fillRect(...args) { calls.fills.push(args); },
        drawImage(...args) { calls.draws.push(args); },
        getImageData() { return { data: new Uint8ClampedArray(0) }; },
        putImageData() {},
      };
      const canvas = {
        width: 0,
        height: 0,
        calls,
        context,
        getContext(_kind, options) {
          calls.contextOptions = options ?? calls.contextOptions;
          return context;
        },
        toBlob(callback, type) { callback(new Blob(['mock image'], { type })); },
      };
      canvases.push(canvas);
      return canvas;
    },
  };

  return {
    canvases,
    renders,
    pdf: {
      numPages: pages.length,
      async getPage(pageNumber) {
        const { width, height, rotation = 0 } = pages[pageNumber - 1];
        return {
          getViewport({ scale }) {
            const rotated = rotation % 180 !== 0;
            return {
              width: (rotated ? height : width) * scale,
              height: (rotated ? width : height) * scale,
              rotation,
              scale,
            };
          },
          render(args) {
            renderCount++;
            renders.push({ ...args, targetSize: [args.canvas.width, args.canvas.height] });
            return { promise: renderCount === failOnRender ? Promise.reject(renderError) : Promise.resolve() };
          },
          cleanup() { cleanups++; },
        };
      },
    },
    cleanups: () => cleanups,
    restoreDocument() {
      if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
      else delete globalThis.document;
    },
  };
}

const capture = outputs => async (blob, page, effectiveDpi) => outputs.push({ blob, page, effectiveDpi });

test('original single-page conversion renders to its final white, resized canvas', async t => {
  const mock = mockPdf([{ width: 3000, height: 16000, rotation: 90 }]);
  t.after(mock.restoreDocument);
  const outputs = [];

  await convertPdfImages(mock.pdf, [1],
    { dpi: '72', quality: 'low', layout: 'separate', style: 'original', format: 'png' }, () => {}, capture(outputs));

  assert.equal(mock.canvases.length, 1);
  assert.strictEqual(mock.renders[0].canvas, mock.canvases[0]);
  assert.deepEqual(mock.renders[0].targetSize, [8000, 1500]);
  assert.deepEqual(mock.renders[0].viewport, { width: 8000, height: 1500, rotation: 90, scale: 0.5 });
  assert.equal(mock.renders[0].background, '#fff');
  assert.deepEqual(mock.canvases[0].calls.contextOptions, { alpha: false });
  assert.deepEqual(mock.canvases[0].calls.fills, [[0, 0, 8000, 1500]]);
  assert.equal(mock.canvases[0].calls.draws.length, 0);
  assert.equal(mock.canvases[0].width, 0);
  assert.equal(mock.cleanups(), 1);
  assert.equal(outputs[0].blob.type, 'image/png');
  assert.equal(outputs[0].page, 1);
  assert.equal(outputs[0].effectiveDpi, 36);
});

test('filtered pages keep the intermediate canvas and filter pass', async t => {
  const mock = mockPdf([{ width: 100, height: 200 }]);
  t.after(mock.restoreDocument);
  const outputs = [];

  await convertPdfImages(mock.pdf, [1],
    { quality: 'low', layout: 'separate', style: 'sepia', format: 'png' }, () => {}, capture(outputs));

  assert.equal(mock.canvases.length, 2);
  assert.strictEqual(mock.renders[0].canvas, mock.canvases[1]);
  assert.equal(mock.canvases[0].context.filter, 'sepia(1)');
  assert.deepEqual(mock.canvases[0].calls.draws.map(([, x, y]) => [x, y]), [[0, 0]]);
  assert.equal(mock.canvases[1].width, 0);
  assert.equal(mock.canvases[0].width, 0);
  assert.equal(mock.cleanups(), 1);
  assert.equal(outputs[0].page, 1);
});

test('long images preserve page centering and vertical placement', async t => {
  const mock = mockPdf([{ width: 100, height: 200 }, { width: 200, height: 100 }]);
  t.after(mock.restoreDocument);
  const outputs = [];

  await convertPdfImages(mock.pdf, [1, 2],
    { dpi: '72', quality: 'low', layout: 'long', style: 'original', format: 'png' }, () => {}, capture(outputs));

  assert.equal(mock.canvases.length, 3);
  assert.deepEqual(mock.canvases[0].calls.fills, [[0, 0, 200, 300]]);
  assert.deepEqual(mock.canvases[0].calls.draws.map(([, x, y]) => [x, y]), [[50, 0], [0, 200]]);
  assert.strictEqual(mock.renders[0].canvas, mock.canvases[1]);
  assert.strictEqual(mock.renders[1].canvas, mock.canvases[2]);
  assert.deepEqual(mock.canvases.map(canvas => canvas.width), [0, 0, 0]);
  assert.equal(mock.cleanups(), 4);
  assert.equal(outputs[0].page, null);
});

test('render failure releases the direct output canvas and page', async t => {
  const mock = mockPdf([{ width: 100, height: 200 }], 1);
  t.after(mock.restoreDocument);

  await assert.rejects(convertPdfImages(mock.pdf, [1],
    { quality: 'low', layout: 'separate', style: 'original', format: 'png' }, () => {}, async () => {}),
  /mock render failed/);

  assert.equal(mock.canvases.length, 1);
  assert.strictEqual(mock.renders[0].canvas, mock.canvases[0]);
  assert.equal(mock.canvases[0].width, 0);
  assert.equal(mock.cleanups(), 1);
});

test('filtered render failure releases both canvases and the page', async t => {
  const mock = mockPdf([{ width: 100, height: 200 }], 1);
  t.after(mock.restoreDocument);

  await assert.rejects(convertPdfImages(mock.pdf, [1],
    { quality: 'low', layout: 'separate', style: 'sepia', format: 'png' }, () => {}, async () => {}),
  /mock render failed/);

  assert.equal(mock.canvases.length, 2);
  assert.strictEqual(mock.renders[0].canvas, mock.canvases[1]);
  assert.deepEqual(mock.canvases.map(canvas => canvas.width), [0, 0]);
  assert.equal(mock.cleanups(), 1);
});
