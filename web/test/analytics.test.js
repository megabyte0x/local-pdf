import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../analytics.js', import.meta.url), 'utf8');

function adapter(bridge) {
    const calls = [];
    const window = bridge ? { LocalPdfExport: { analytics: (...args) => calls.push(args) } } : {};
    runInNewContext(source, { window, queueMicrotask });
    return { window, calls };
}

test('tool pages only dispatch fixed event names, without payloads', () => {
    const { window, calls } = adapter(true);
    window.recordLocalPdfAnalytics('tool_start', { filename: 'private.pdf', text: 'secret' });
    window.recordLocalPdfAnalytics('private.pdf');
    window.recordLocalPdfAnalytics({ event: 'tool_fail' });
    assert.deepEqual(calls, [['screen_view'], ['tool_start']]);
});

test('no analytics bridge is required in browser-only builds', () => {
    const { window } = adapter(false);
    assert.doesNotThrow(() => window.recordLocalPdfAnalytics('tool_start'));
});

test('Bento loader progress and duplicate completion emit only one event per boundary', async () => {
    const { window, calls } = adapter(true);
    const emit = window.recordBentoPdfAnalytics;
    emit('start');
    emit('start');
    emit('hide');
    emit('complete');
    emit('complete');
    await Promise.resolve();
    emit('start');
    emit('fail');
    emit('hide');
    assert.deepEqual(calls, [
        ['screen_view'], ['tool_start'], ['tool_complete'], ['tool_start'], ['tool_fail'],
    ]);
});
