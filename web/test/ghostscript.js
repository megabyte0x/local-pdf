import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

const assets = new URL(
    '../../build/bentopdf-2.8.12/public/engines/ghostscript/assets/', import.meta.url,
);

// Renders every page to packed RGB with the bundled Ghostscript: `{ width, height, pixels }`.
export async function renderPages(pdfBytes, dpi = 72) {
    const { default: createGhostscript } = await import(pathToFileURL(
        fileURLToPath(new URL('gs.js', assets)),
    ).href);
    const gs = await createGhostscript({
        locateFile: name => fileURLToPath(new URL(name, assets)),
        print() {},
        printErr() {},
    });
    gs.FS.writeFile('/in.pdf', pdfBytes);
    const status = gs.callMain([
        '-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-sDEVICE=png16m', `-r${dpi}`,
        '-sOutputFile=/page-%d.png', '/in.pdf',
    ]);
    if (status !== 0) throw new Error(`Ghostscript failed (${status}).`);
    const count = gs.FS.readdir('/').filter(name => /^page-\d+\.png$/.test(name)).length;
    return Array.from({ length: count }, (_, index) => (
        decodeRgbPng(gs.FS.readFile(`/page-${index + 1}.png`))
    ));
}

// Decodes the 8-bit RGB, non-interlaced files that Ghostscript's png16m device writes.
function decodeRgbPng(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const [width, height] = [view.getUint32(16), view.getUint32(20)];
    if (bytes[24] !== 8 || bytes[25] !== 2 || bytes[28] !== 0) {
        throw new Error('Unexpected Ghostscript output.');
    }
    const chunks = [];
    for (let offset = 8; offset < bytes.byteLength;) {
        const length = view.getUint32(offset);
        if (Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString() === 'IDAT') {
            chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
        }
        offset += length + 12;
    }
    return { width, height, pixels: unfilter(inflateSync(Buffer.concat(chunks)), width, height) };
}

function unfilter(rows, width, height) {
    const stride = width * 3;
    const pixels = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = rows[y * (stride + 1)];
        for (let x = 0; x < stride; x++) {
            const at = y * stride + x;
            const left = x >= 3 ? pixels[at - 3] : 0;
            const up = y > 0 ? pixels[at - stride] : 0;
            const corner = x >= 3 && y > 0 ? pixels[at - stride - 3] : 0;
            const [toLeft, toUp, toCorner] = [
                Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner),
            ];
            const paeth = toLeft <= toUp && toLeft <= toCorner ? left
                : toUp <= toCorner ? up : corner;
            const predicted = [0, left, up, (left + up) >> 1, paeth][filter];
            pixels[at] = rows[y * (stride + 1) + 1 + x] + predicted;
        }
    }
    return pixels;
}

// Share of colour samples that differ by more than `tolerance`.
export function differingShare(a, b, tolerance = 32) {
    if (a.width !== b.width || a.height !== b.height) return 1;
    let different = 0;
    for (let index = 0; index < a.pixels.length; index++) {
        if (Math.abs(a.pixels[index] - b.pixels[index]) > tolerance) different++;
    }
    return different / a.pixels.length;
}
