import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeJpeg } from '../jpeg-encoding.js';

function marker(bytes, id) {
  for (let offset = 2; offset < bytes.length && bytes[offset] === 255;) {
    if (bytes[offset + 1] === id) return bytes.subarray(offset);
    if (bytes[offset + 1] === 0xda || bytes[offset + 1] === 0xd9) break;
    offset += 2 + bytes[offset + 2] * 256 + bytes[offset + 3];
  }
  assert.fail(`Missing JPEG marker ${id.toString(16)}`);
}

test('MozJPEG emits baseline 4:4:4 JPEG with JFIF DPI', async () => {
  const source = { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(255) };
  const blob = await encodeJpeg(source, { dpi: 300, quality: .97 });
  assert.equal(blob.type, 'image/jpeg');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const jfif = marker(bytes, 0xe0);
  const sof = marker(bytes, 0xc0);
  assert.deepEqual([...jfif.subarray(4, 9)], [74, 70, 73, 70, 0]);
  assert.deepEqual([...jfif.subarray(11, 16)], [1, 1, 44, 1, 44]);
  assert.deepEqual([sof[11], sof[14], sof[17]], [0x11, 0x11, 0x11]);
});

test('canvas encoding fallback inserts density when the JPEG has no JFIF', async () => {
  const original = await encodeJpeg({ width: 1, height: 1, data: new Uint8ClampedArray(4).fill(255) });
  const bytes = new Uint8Array(await original.arrayBuffer());
  const jfif = marker(bytes, 0xe0);
  const offset = bytes.length - jfif.length;
  const fallbackBytes = [bytes.subarray(0, offset), jfif.subarray(2 + jfif[2] * 256 + jfif[3])];
  const canvas = {
    width: 1, height: 1,
    getContext() { throw new Error('pixel read unavailable'); },
    toBlob(callback, mime, quality) {
      assert.equal(mime, 'image/jpeg');
      assert.equal(quality, .85);
      callback(new Blob(fallbackBytes, { type: mime }));
    },
  };
  const blob = await encodeJpeg(canvas, { dpi: 150, quality: .85 });
  const density = marker(new Uint8Array(await blob.arrayBuffer()), 0xe0);
  assert.deepEqual([...density.subarray(11, 16)], [1, 0, 150, 0, 150]);
});

test('canvas fallback rewrites existing JFIF density after marker fill bytes', async () => {
    const source = { width: 1, height: 1, data: new Uint8ClampedArray(4).fill(255) };
    const original = await encodeJpeg(source);
    const bytes = new Uint8Array(await original.arrayBuffer());
    const jfifOffsetBytes = bytes.byteLength - marker(bytes, 0xe0).byteLength;
    const canvas = {
        width: 1,
        height: 1,
        getContext() { throw new Error('pixel read unavailable'); },
        toBlob(callback, type) {
            callback(new Blob([
                bytes.subarray(0, jfifOffsetBytes),
                Uint8Array.of(0xff),
                bytes.subarray(jfifOffsetBytes),
            ], { type }));
        },
    };
    const blob = await encodeJpeg(canvas, { dpi: 70_000 });
    const rewritten = new Uint8Array(await blob.arrayBuffer());
    assert.equal(rewritten.length, bytes.length + 1);
    const densityOffsetBytes = jfifOffsetBytes + 1 + 11;
    const density = rewritten.subarray(densityOffsetBytes, densityOffsetBytes + 5);
    assert.deepEqual([...density], [1, 255, 255, 255, 255]);
});

test('invalid or unavailable JPEG output is rejected', async () => {
  await assert.rejects(encodeJpeg({ width: 0, height: 0 }), /Could not encode JPEG/);
  await assert.rejects(encodeJpeg({
    width: 1, height: 1,
    getContext() { return null; },
    toBlob(callback) { callback(null); },
  }), /Could not encode JPEG/);
});
