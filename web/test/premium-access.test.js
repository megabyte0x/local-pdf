import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../../', import.meta.url));

test('Android trial is available offline for exactly seven days', () => {
  const directory = mkdtempSync(join(tmpdir(), 'localpdf-trial-'));
  try {
    execFileSync('javac', ['-d', directory, 'android/src/main/java/app/localpdf/Trial.java',
      'android/test/app/localpdf/TrialTest.java'], { cwd, stdio: 'pipe' });
    execFileSync('java', ['-cp', directory, 'app.localpdf.TrialTest'], { stdio: 'pipe' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('both platform builds bundle the same premium catalog, without gating document access', () => {
  const directory = mkdtempSync(join(tmpdir(), 'localpdf-premium-'));
  try {
    const configs = ['android', 'ios'].map((platform) => {
      execFileSync('python3', ['scripts/configure-payments.py', platform, directory], { cwd, env: {} });
      return JSON.parse(readFileSync(join(directory, 'purchase-config.json'), 'utf8'));
    });
    assert.deepEqual(configs[0], configs[1]);
    assert(configs[0].premiumTools.includes('ocr-pdf'));
    const androidCatalog = readFileSync(join(cwd, 'android/src/main/java/app/localpdf/Tool.java'), 'utf8');
    for (const path of configs[0].premiumTools) assert(androidCatalog.includes(`${path}|`));
    for (const path of ['open-pdf', 'from-device', 'pdf-images', 'scan', 'merge-pdf', 'rotate-pdf']) {
      assert(!configs[0].premiumTools.includes(path), `${path} remains free`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the iOS build and both Wrangler environments default to the same StoreKit product', () => {
  const directory = mkdtempSync(join(tmpdir(), 'localpdf-storekit-'));
  try {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const key = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('base64');
    const env = { LOCALPDF_PAYMENTS_ORIGIN: 'https://example.test', LOCALPDF_ENTITLEMENT_PUBLIC_KEY: key };
    const command = ['scripts/configure-payments.py', 'ios', directory];
    const config = () => JSON.parse(readFileSync(join(directory, 'purchase-config.json'), 'utf8'));
    execFileSync('python3', command, { cwd, env });
    assert.equal(config().appleProductId, 'com.megabyte0x.localpdf.premium');
    const wrangler = readFileSync(join(cwd, 'server/wrangler.toml'), 'utf8');
    assert.deepEqual([...wrangler.matchAll(/^APPLE_PRODUCT_ID = "(.+)"$/gm)].map(match => match[1]),
      [config().appleProductId, config().appleProductId]);
    execFileSync('python3', command, { cwd, env: { ...env, LOCALPDF_APPLE_PRODUCT_ID: 'example.sandbox' } });
    assert.equal(config().appleProductId, 'example.sandbox');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
