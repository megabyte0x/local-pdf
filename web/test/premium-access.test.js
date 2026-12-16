import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
