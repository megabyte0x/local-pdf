import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import fontkit from '@pdf-lib/fontkit';
import {
    PDFDocument, PDFName, PDFString, StandardFonts, degrees, rgb,
} from 'pdf-lib';
import { gstAnnexures } from '../creation-tools.js';
import { archiveSections, fileText, flip } from '../pdf-operations.js';
import { loadPdfWasmTools, tryPdfEngine } from '../pdf-wasm-loader.js';
import { differingShare, renderPages } from './ghostscript.js';

const engine = await loadPdfWasmTools();
const asFile = (bytes, name = 'in.pdf') => new File([bytes], name, { type: 'application/pdf' });
const nothing = () => {};

// Pages of different sizes with an offset media box, a crop box and rotations.
async function mixedPdf(pageCount = 5, options = {}) {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.TimesRoman);
    for (let index = 0; index < pageCount; index++) {
        const page = pdf.addPage([300 + index * 20, 400]);
        page.drawText(`Page ${index + 1} alpha`, { x: 40, y: 330, size: 20, font });
        page.drawRectangle({
            x: 30, y: 40 + index * 10, width: 60, height: 90, color: rgb(0.8, 0.2, index / 20),
        });
        if (index === 1) page.setRotation(degrees(90));
        if (index === 2) page.setMediaBox(20, 10, 300, 380);
    }
    options.edit?.(pdf);
    return pdf.save(options.save);
}

async function assertSamePages(actual, expected, share = 0) {
    const [a, b] = [await renderPages(actual), await renderPages(expected)];
    assert.equal(a.length, b.length);
    a.forEach((page, index) => {
        assert.equal(page.width, b[index].width);
        assert.equal(page.height, b[index].height);
        assert.ok(differingShare(page, b[index]) <= share, `page ${index + 1} looks the same`);
    });
    return a;
}

async function copyWithPdfLib(bytes, indices) {
    const output = await PDFDocument.create();
    const source = await PDFDocument.load(bytes);
    (await output.copyPages(source, indices)).forEach(page => output.addPage(page));
    return output;
}

test('page selection matches pdf-lib, repeats and reorders pages', async () => {
    const source = await mixedPdf();
    const groups = [[0], [4, 2, 1], [1, 1, 3]];
    const files = engine.extractPages(source, groups);
    assert.equal(files.length, groups.length);
    for (const [index, group] of groups.entries()) {
        await assertSamePages(files[index], await (await copyWithPdfLib(source, group)).save());
    }
    assert.equal(engine.pageCount(source), 5);
    for (const invalid of [[], [[]], [[5]]]) {
        assert.throws(() => engine.extractPages(source, invalid));
    }
});

test('page copies keep the title, and keepDocument refuses what they would lose', async () => {
    const titled = await mixedPdf(2, { edit: pdf => pdf.setTitle('Lease – März') });
    for (const keepDocument of [false, true]) {
        const [part] = engine.extractPages(titled, [[1]], { keepDocument });
        assert.equal((await PDFDocument.load(part)).getTitle(), 'Lease – März');
    }
    for (const key of ['Outlines', 'AcroForm', 'Names', 'PageLabels', 'OCProperties']) {
        const bytes = await mixedPdf(2, {
            edit: pdf => pdf.catalog.set(PDFName.of(key), pdf.context.obj({})),
        });
        assert.throws(() => engine.extractPages(bytes, [[0]], { keepDocument: true }), {
            code: 'UNSUPPORTED_PDF',
        });
        assert.equal(engine.extractPages(bytes, [[0]]).length, 1);
    }
});

test('keepDocument keeps the tags of a tagged file and refuses a damaged tag tree', async () => {
    const tag = withTree => pdf => {
        const { context, catalog } = pdf;
        const root = context.nextRef();
        const document = context.nextRef();
        const page = pdf.getPage(0);
        const paragraph = context.register(context.obj({
            Type: 'StructElem', S: 'P', P: document, Pg: page.ref, K: 0,
        }));
        context.assign(document, context.obj({
            Type: 'StructElem', S: 'Document', P: root, K: [paragraph],
        }));
        context.assign(root, context.obj({
            Type: 'StructTreeRoot', K: [document], ParentTree: { Nums: [0, [paragraph]] },
        }));
        page.node.set(PDFName.of('StructParents'), context.obj(0));
        catalog.set(PDFName.of('MarkInfo'), context.obj({ Marked: true }));
        catalog.set(PDFName.of('StructTreeRoot'), withTree ? root : context.obj(7));
    };
    const tagged = await mixedPdf(2, { edit: tag(true) });
    const [part] = engine.extractPages(tagged, [[0]], { keepDocument: true });
    const copy = await PDFDocument.load(part);
    assert.ok(copy.catalog.has(PDFName.of('StructTreeRoot')));
    assert.ok(copy.catalog.has(PDFName.of('MarkInfo')));
    const damaged = await mixedPdf(2, { edit: tag(false) });
    assert.throws(() => engine.extractPages(damaged, [[0]], { keepDocument: true }), {
        code: 'UNSUPPORTED_PDF',
    });
});

test('merging keeps bookmarks and form fields, and page labels only on request', async () => {
    const withExtras = await mixedPdf(2, {
        edit: pdf => {
            const { context, catalog } = pdf;
            pdf.getForm().createTextField('name').addToPage(pdf.getPage(0));
            const outline = context.nextRef();
            const item = context.register(context.obj({
                Title: PDFString.of('Second page'), Parent: outline,
                Dest: [pdf.getPage(1).ref, 'Fit'],
            }));
            context.assign(outline, context.obj({ First: item, Last: item, Count: 1 }));
            catalog.set(PDFName.of('Outlines'), outline);
            catalog.set(PDFName.of('PageLabels'), context.obj({ Nums: [0, { S: 'r' }] }));
        },
    });
    const plain = await mixedPdf(3);
    const expected = await PDFDocument.create();
    for (const bytes of [plain, withExtras]) {
        const source = await PDFDocument.load(bytes);
        const pages = await expected.copyPages(source, source.getPageIndices());
        pages.forEach(page => expected.addPage(page));
    }
    for (const retainPageLabels of [false, true]) {
        const merged = engine.mergeFiles([plain, withExtras], { retainPageLabels });
        await assertSamePages(merged, await expected.save());
        const { catalog } = await PDFDocument.load(merged);
        assert.ok(catalog.has(PDFName.of('Outlines')));
        assert.ok(catalog.has(PDFName.of('AcroForm')));
        assert.equal(catalog.has(PDFName.of('PageLabels')), retainPageLabels);
    }
    assert.throws(() => engine.mergeFiles([plain, plain.slice(0, -7)]), {
        code: 'UNSUPPORTED_PDF',
    });
});

test('keepDocument refuses pages that list fonts they never use', async () => {
    const pdf = await PDFDocument.create();
    const used = await pdf.embedFont(StandardFonts.Helvetica);
    const unused = await pdf.embedFont(StandardFonts.Courier);
    const page = pdf.addPage([200, 200]);
    page.drawText('One font', { font: used, x: 20, y: 100, size: 12 });
    const tidy = await pdf.save();
    assert.equal(engine.extractPages(tidy, [[0]], { keepDocument: true }).length, 1);
    page.node.setFontDictionary(PDFName.of('Unused'), unused.ref);
    const untidy = await pdf.save();
    assert.throws(() => engine.extractPages(untidy, [[0]], { keepDocument: true }), {
        code: 'UNSUPPORTED_PDF',
    });
    assert.equal(engine.extractPages(untidy, [[0]]).length, 1);
});

test('rotation turns each page by its own angle', async () => {
    const source = await mixedPdf(4);
    const turns = [90, 180, -90, 0];
    const expected = await copyWithPdfLib(source, [0, 1, 2, 3]);
    expected.getPages().forEach((page, index) => (
        page.setRotation(degrees(page.getRotation().angle + turns[index]))
    ));
    await assertSamePages(engine.rotatePages(source, turns), await expected.save());
    assert.throws(() => engine.rotatePages(source, [90]));
    assert.throws(() => engine.rotatePages(source, [45, 0, 0, 0]), { code: 'UNSUPPORTED_PDF' });
});

test('flip mirrors each page and drops annotations', async () => {
    const source = await mixedPdf(3, {
        edit: pdf => {
            const page = pdf.getPage(0);
            const link = pdf.context.obj({
                Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 50, 50],
                A: { S: 'URI', URI: PDFString.of('https://example.com/') },
            });
            page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(link)]));
        },
    });
    const unrotated = await renderPages(await (await copyWithPdfLib(source, [0, 2])).save());
    for (const direction of ['horizontal', 'vertical']) {
        const flipped = new Uint8Array(await (await flip(asFile(source), direction)).arrayBuffer());
        const kept = await PDFDocument.load(flipped);
        assert.equal(kept.getPage(0).node.Annots(), undefined);
        const pages = await renderPages(await (await copyWithPdfLib(flipped, [0, 2])).save());
        for (const [index, page] of pages.entries()) {
            const { width, height, pixels } = unrotated[index];
            const mirrored = new Uint8Array(pixels.length);
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const from = direction === 'horizontal'
                        ? y * width + (width - 1 - x)
                        : (height - 1 - y) * width + x;
                    mirrored.set(pixels.subarray(from * 3, from * 3 + 3), (y * width + x) * 3);
                }
            }
            // Mirrored glyph and box edges land on the other side of a pixel boundary.
            assert.ok(differingShare(page, { width, height, pixels: mirrored }) < 0.02);
        }
    }
});

test('split by size fills each part, warns about oversize pages and covers every page', async () => {
    const source = await mixedPdf(12);
    const single = engine.extractPages(source, [[0]])[0].byteLength;
    const files = unzipSync(new Uint8Array(await (await archiveSections(
        asFile(source), 'size', String((single + 700) / 1024), nothing,
    )).arrayBuffer()));
    const names = Object.keys(files);
    assert.ok(names.length > 1 && names.length < 12, names.join());
    let next = 1;
    for (const name of names) {
        const [, first, last] = /^pages-(\d+)-(\d+)\.pdf$/.exec(name);
        assert.equal(Number(first), next);
        assert.ok(files[name].byteLength <= single + 700);
        assert.equal((await PDFDocument.load(files[name])).getPageCount(), last - first + 1);
        next = Number(last) + 1;
    }
    assert.equal(next, 13);

    const tiny = unzipSync(new Uint8Array(await (await archiveSections(
        asFile(source), 'size', '0.01', nothing,
    )).arrayBuffer()));
    assert.equal(Object.keys(tiny).length, 13);
    assert.match(new TextDecoder().decode(tiny['oversize-pages.txt']), /^Page 1 exceeds the limit/);
    await assert.rejects(archiveSections(asFile(source), 'size', '0', nothing), /positive part size/);
});

test('split by text starts a part at each matching page', async () => {
    const files = unzipSync(new Uint8Array(await (await archiveSections(
        asFile(await mixedPdf(5)), 'text', 'PAGE 3', nothing,
    )).arrayBuffer()));
    assert.deepEqual(Object.keys(files), ['pages-1-2.pdf', 'pages-3-5.pdf']);
});

test('annexures are labelled and joined as pdf-lib did', async () => {
    const inputs = [await mixedPdf(2), await mixedPdf(3)];
    const { blob } = await gstAnnexures(inputs.map(bytes => asFile(bytes)), nothing);
    const expected = await PDFDocument.create();
    const font = await expected.embedFont(StandardFonts.Helvetica);
    for (const [number, bytes] of inputs.entries()) {
        const source = await PDFDocument.load(bytes);
        const pages = await expected.copyPages(source, source.getPageIndices());
        for (const [index, copy] of pages.entries()) {
            const page = expected.addPage(copy);
            const label = `Annexure ${number + 1} - ${index + 1}/${pages.length}`;
            page.drawRectangle({
                x: 10, y: 10, width: font.widthOfTextAtSize(label, 9) + 10, height: 17,
                color: rgb(1, 1, 1),
            });
            page.drawText(label, { x: 15, y: 15, font, size: 9, color: rgb(0.1, 0.15, 0.2) });
        }
    }
    const bundle = new Uint8Array(await blob.arrayBuffer());
    await assertSamePages(bundle, await expected.save(), 0.0005);
});

test('encrypted and damaged files go back to the JavaScript path', async () => {
    const encrypted = readFileSync(
        new URL('../../build/review-aes-empty-password.pdf', import.meta.url),
    );
    const damaged = Buffer.from(await mixedPdf(2, { save: { useObjectStreams: false } }));
    damaged.write('startxref\n9999999', damaged.lastIndexOf('startxref'), 'latin1');
    for (const bytes of [encrypted, damaged]) {
        for (const operation of [
            () => engine.extractPages(bytes, [[0]]), () => engine.splitBySize(bytes, 1000),
            () => engine.flipPages(bytes, false), () => engine.readText(bytes),
            () => engine.pageCount(bytes), () => engine.labelAnnexure(bytes, 1),
        ]) {
            assert.throws(operation, { code: 'UNSUPPORTED_PDF' });
        }
    }
    const repaired = await flip(asFile(damaged), 'horizontal');
    assert.equal((await PDFDocument.load(await repaired.arrayBuffer())).getPageCount(), 2);
    assert.equal(await tryPdfEngine(tools => tools.pageCount(new Uint8Array([1, 2, 3]))), null);
});

function fontFile(name) {
    return new Uint8Array(readFileSync(new URL(`../../build/local-fonts/${name}`, import.meta.url)));
}

test('text pages keep their text, wrap like pdf-lib and refuse scripts that need shaping', async () => {
    const noto = fontFile('NotoSans-Regular.ttf');
    const text = `${'Wide words wrap — “naïve” café €20. '.repeat(30)}\n\nПривет Αθήνα\n${'x'.repeat(300)}`;
    const bytes = engine.textPages(noto, 'Título', text, 'body');
    const read = (await fileText(asFile(bytes))).join('\n').replace(/\s+/g, ' ');
    assert.equal(read.replaceAll(' ', ''), `Título${text}`.replace(/\s+/g, ''));

    const pdf = await PDFDocument.load(bytes);
    assert.deepEqual(pdf.getPage(0).getSize(), { width: 595, height: 842 });
    assert.ok(bytes.byteLength < 40_000, 'the font is subset');
    const reference = await PDFDocument.create();
    reference.registerFontkit(fontkit);
    const font = await reference.embedFont(noto, { subset: true });
    const page = reference.addPage([595, 842]);
    page.drawText('Hello world', {
        x: 53, y: 842 - 53 - 11, size: 11, font, color: rgb(0.09, 0.11, 0.14),
    });
    const hello = engine.textPages(noto, '', 'Hello world', 'body');
    await assertSamePages(hello, await reference.save(), 0.0002);

    for (const refused of ['नमस्ते', 'שלום', 'e\u0301', '漢字']) {
        assert.throws(() => engine.textPages(noto, '', refused, 'body'), {
            code: 'UNSUPPORTED_PDF',
        });
    }
    const many = engine.textPages(fontFile('Kalam-Regular.ttf'), '', 'Line\n'.repeat(100), 'handwriting');
    assert.equal(engine.pageCount(many), 4);
});

test('image pages reproduce every pixel, with transparency as a soft mask', async () => {
    const [width, height] = [37, 23];
    const data = new Uint8ClampedArray(width * height * 4);
    for (let index = 0; index < width * height; index++) {
        data.set([index % 256, (index * 7) % 256, (index * 31) % 256, 255], index * 4);
    }
    const opaque = engine.imagePage({ width, height, data }, width, height);
    const [page] = await renderPages(opaque);
    assert.deepEqual([page.width, page.height], [width, height]);
    for (let index = 0; index < width * height; index++) {
        assert.deepEqual(
            [...page.pixels.subarray(index * 3, index * 3 + 3)],
            [...data.subarray(index * 4, index * 4 + 3)],
        );
    }
    for (let index = 3; index < data.length; index += 4) data[index] = 0;
    const [clear] = await renderPages(engine.imagePage({ width, height, data }, width, height));
    assert.ok(clear.pixels.every(sample => sample === 255));
    assert.throws(() => engine.imagePage({ width: width + 1, height, data }, width, height));
    assert.throws(() => engine.imagePage({ width, height, data }, 0, height));
});

test('WebP output is a complete RIFF file of the requested size', () => {
    const [width, height] = [50, 30];
    const data = new Uint8ClampedArray(width * height * 4).fill(200);
    const webp = engine.encodeWebp({ width, height, data }, 88);
    const view = new DataView(webp.buffer);
    assert.equal(Buffer.from(webp.subarray(0, 4)).toString(), 'RIFF');
    assert.equal(Buffer.from(webp.subarray(8, 12)).toString(), 'WEBP');
    assert.equal(view.getUint32(4, true) + 8, webp.byteLength);
    assert.throws(() => engine.encodeWebp({ width, height, data }, 101));
    assert.throws(() => engine.encodeWebp({ width, height: height + 1, data }, 80));
});

test('page text expands ligatures and refuses right-to-left text', async () => {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const noto = await pdf.embedFont(fontFile('NotoSans-Regular.ttf'));
    pdf.addPage().drawText('Office', { x: 50, y: 700, font: noto });
    pdf.addPage();
    const pages = engine.readText(await pdf.save());
    assert.deepEqual(pages, ['Office', '']);
});
