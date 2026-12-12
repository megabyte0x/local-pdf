import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertPdfImages } from '../image-conversion.js';

async function convert(t, dimensions, { layout = 'separate', dpi = '300' } = {}) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: {
      createElement: () => ({
        getContext: () => ({ fillRect() {}, drawImage() {} }),
        toBlob(callback, type) { callback({ type, width: this.width, height: this.height }); },
      }),
    },
  });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : delete globalThis.document);
  const renderScales = [];
  const pdf = {
    async getPage(n) {
      const [width, height] = dimensions[n - 1];
      return {
        getViewport: ({ scale }) => ({ width: width * scale, height: height * scale, scale }),
        render({ viewport }) {
          renderScales.push(viewport.scale);
          return { promise: Promise.resolve() };
        },
        cleanup() {},
      };
    },
  };
  const outputs = [];
  await convertPdfImages(pdf, dimensions.map((_, index) => index + 1), {
    dpi, layout, format: 'png', style: 'original', quality: 'high',
  }, () => {}, (blob, page, effectiveDpi) => outputs.push({ ...blob, page, effectiveDpi }));
  return { outputs, renderScales };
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
  const { outputs: [long], renderScales } = await convert(t, [[612, 792], [612, 792], [792, 612]], { layout: 'long' });
  assert.equal(long.page, null);
  assert.ok(long.width * long.height <= 12_000_000);
  assert.ok(long.height <= 8192);
  assert.ok(long.effectiveDpi < 300);
  assert.deepEqual(renderScales, Array(3).fill(renderScales[0]));
});

test('long image preserves requested DPI when it fits', async t => {
  const { outputs } = await convert(t, [[612, 792], [612, 792]], { layout: 'long', dpi: '150' });
  assert.deepEqual(outputs, [{ type: 'image/png', width: 1275, height: 3300, page: null, effectiveDpi: null }]);
});

test('empty page selection produces no output', async t => {
  const { outputs } = await convert(t, [], { layout: 'long' });
  assert.deepEqual(outputs, []);
});

test('a long image exceeding the edge limit even at one pixel per page is rejected', async t => {
  await assert.rejects(convert(t, Array(8193).fill([612, 792]), { layout: 'long' }), /tooManyPages/);
});
