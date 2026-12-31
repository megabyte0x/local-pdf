import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(new URL('../android-export.js', import.meta.url), 'utf8');

/** One page or frame. `bridge` is the app's side, which iOS gives to the top page only. */
function page({ bridge, top, fileName } = {}) {
    const alerts = [];
    class Anchor {
        constructor(href, download) {
            Object.assign(this, { href, download });
        }
        hasAttribute(name) { return name === 'download' && this.download !== undefined; }
        click() {}
    }
    class Reader {
        async readAsDataURL(blob) {
            const bytes = Buffer.from(await blob.arrayBuffer());
            this.result = `data:;base64,${bytes.toString('base64')}`;
            this.onload();
        }
    }
    class Url extends URL {}
    const window = {
        Blob, URL: Url, fetch, FileReader: Reader, HTMLAnchorElement: Anchor,
        location: { origin: 'http://127.0.0.1:48765' },
        document: { addEventListener() {} },
        alert: (message) => alerts.push(message),
    };
    if (bridge) window.LocalPdfExport = bridge;
    window.window = window;
    window.top = top ?? window;
    window.frameElement = top ? { dataset: { fileName } } : null;
    runInContext(source, createContext(window));
    return { window, alerts, Anchor };
}

function app({ accepts = true } = {}) {
    const files = [];
    let open = null;
    return {
        files,
        begin: async (name, type, size) => {
            if (!accepts) return false;
            open = { name, type, size, data: '' };
            return true;
        },
        append: async (chunk) => { open.data += Buffer.from(chunk, 'base64'); return true; },
        finish: async () => { files.push(open); return true; },
        abort: async () => { open = null; },
    };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function download(view, text, name) {
    const blob = new Blob([text], { type: 'application/pdf' });
    new view.Anchor(view.window.URL.createObjectURL(blob), name).click();
}

test('a page saves a clicked download', async () => {
    const bridge = app();
    download(page({ bridge }), 'rotated', 'rotated.pdf');
    await settle();
    assert.deepEqual(bridge.files,
        [{ name: 'rotated.pdf', type: 'application/pdf', size: 7, data: 'rotated' }]);
});

test('a viewer frame saves through its page, which alone reaches the app', async () => {
    const bridge = app();
    const top = page({ bridge });
    const frame = page({ top: top.window });
    download(frame, 'signed', 'agreement.pdf');
    await settle();
    assert.equal(bridge.files[0]?.data, 'signed');
    assert.equal(bridge.files[0].name, 'agreement.pdf');
    assert.deepEqual(frame.alerts, []);
});

test('a frame reports a save that the app refuses', async () => {
    const bridge = app({ accepts: false });
    const frame = page({ top: page({ bridge }).window });
    download(frame, 'signed', 'agreement.pdf');
    await settle();
    assert.deepEqual(bridge.files, []);
    assert.equal(frame.alerts.length, 1);
});

test('a bundled FileSaver saves through the app from a frame too', async () => {
    const bridge = app();
    const frame = page({ top: page({ bridge }).window });
    frame.window.saveAs(new Blob(['stamped']), 'stamped.pdf');
    await settle();
    assert.deepEqual(bridge.files.map(({ name, data }) => [name, data]),
        [['stamped.pdf', 'stamped']]);
});

test('a PDF saved from a frame keeps the opened file\'s name', async () => {
    const bridge = app();
    const frame = page({ top: page({ bridge }).window, fileName: 'Lease.pdf' });
    download(frame, 'signed', 'document.pdf');
    await settle();
    frame.window.saveAs(new Blob(['notes']), 'comments.xlsx');
    await settle();
    assert.deepEqual(bridge.files.map(({ name }) => name), ['Lease.pdf', 'comments.xlsx']);
});
