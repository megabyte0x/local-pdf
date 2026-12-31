import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(new URL('../preset-file.js', import.meta.url), 'utf8');

/** A tool page that already holds its file input, before the tool's own script has run. */
function page() {
    class Target extends EventTarget {}
    class Input extends Target {
        type = 'file';
        disabled = false;
        getAttribute() { return '.pdf'; }
    }
    const input = new Input();
    const document = Object.assign(new Target(), {
        readyState: 'interactive',
        documentElement: {},
        getElementById: () => input,
        querySelectorAll: () => [input],
    });
    const window = Object.assign(new Target(), {
        document, console, setTimeout, clearTimeout, URLSearchParams, Event, File,
        EventTarget: Target, HTMLInputElement: Input,
        MutationObserver: class { observe() {} disconnect() {} },
        DataTransfer: class {
            files = [];
            items = { add: (file) => this.files.push(file) };
        },
        location: { search: '?preset=1&name=Agreement.pdf' },
        fetch: async () => new Response('pdf'),
    });
    window.window = window;
    runInContext(source, createContext(window));
    return input;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the opened PDF waits for a tool whose script starts late', async () => {
    const input = page();
    await wait(400);
    const seen = [];
    input.addEventListener('change', () => seen.push(input.files[0].name));
    await wait(50);
    assert.deepEqual(seen, ['Agreement.pdf']);
});

test('the opened PDF is given once', async () => {
    const input = page();
    const seen = [];
    input.addEventListener('change', () => seen.push('first'));
    input.addEventListener('change', () => seen.push('second'));
    await wait(50);
    assert.deepEqual(seen, ['first', 'second']);
});
