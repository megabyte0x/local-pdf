import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const validator = fileURLToPath(new URL('../../scripts/check-prebuilt-wasm.mjs', import.meta.url));
const candidate = fileURLToPath(new URL('../.rust-candidate-build/local_pdf_wasm.wasm', import.meta.url));

test('the EAS prebuilt validator accepts the built Local PDF WASM module', () => {
    assert.equal(spawnSync(process.execPath, [validator, candidate]).status, 0);
});

test('the EAS prebuilt validator rejects non-WASM and missing files', () => {
    assert.equal(spawnSync(process.execPath, [validator, validator]).status, 1);
    assert.equal(spawnSync(process.execPath, [validator, candidate + '.missing']).status, 1);
});
