import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/configure-analytics.py', import.meta.url));
const manifest = fileURLToPath(new URL('../../android/src/main/AndroidManifest.xml', import.meta.url));
const key = 'phc_test';

function configure(t) {
    const dir = mkdtempSync(join(tmpdir(), 'posthog-config-'));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const output = join(dir, 'AndroidManifest.xml');
    const config = join(dir, 'posthog-config.json');
    const run = (host, key) => spawnSync('python3', [script, dir, manifest, output], {
        env: { ...process.env, LOCALPDF_POSTHOG_HOST: host, LOCALPDF_POSTHOG_KEY: key },
        encoding: 'utf8',
    });
    return { run, output, config };
}

test('PostHog config packages the HTTPS batch URL and enables Android internet permission', t => {
    const { run, output, config } = configure(t);
    const result = run('https://eu.i.posthog.com/', key);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(config)), {
        endpoint: 'https://eu.i.posthog.com/batch/',
        key,
    });
    assert.match(readFileSync(output, 'utf8'), /android\.permission\.INTERNET/);

    for (const [host, token] of [['https://eu.i.posthog.com', ''], ['', key]]) {
        const result = run(host, token);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(existsSync(config), false);
        assert.equal(readFileSync(output, 'utf8'), readFileSync(manifest, 'utf8'));
    }
});

test('PostHog config rejects non-HTTPS and non-origin destinations and personal keys', t => {
    const { run, config } = configure(t);
    for (const [host, token] of [
        ['http://us.i.posthog.com', key],
        ['https://us.i.posthog.com/extra', key],
        ['https://us.i.posthog.com?private=value', key],
        ['https://us.i.posthog.com', 'phx_test'],
    ]) {
        assert.equal(run(host, token).status, 1);
        assert.equal(existsSync(config), false);
    }
});
