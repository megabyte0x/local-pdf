import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import test from 'node:test';
import worker, { handler } from '../src/index.js';
import type { ApplePurchases } from '../src/apple.js';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const device = '2d350637-4695-4774-9b82-4409f99ea176';
const env = {
    APPLE_ENVIRONMENT: 'Sandbox' as const, APPLE_BUNDLE_ID: 'com.megabyte0x.localpdf',
    APPLE_APP_ID: '', APPLE_PRODUCT_ID: 'premium', APPLE_ROOT_CA_DER_BASE64: '',
    APPLE_PRIVATE_KEY: '', APPLE_KEY_ID: '', APPLE_ISSUER_ID: '',
    ENTITLEMENT_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

function api(store: Partial<ApplePurchases> = {}) {
    const fetch = handler(() => ({
        verify: async (value) => value === 'header.payload.signature'
            ? { transactionId: '1234567', environment: 'Production' } : undefined,
        status: async () => 'active',
        ...store,
    }));
    return (action: string, body: unknown) => fetch(new Request(`https://example.test/v1/apple/${action}`, {
        method: 'POST', body: JSON.stringify(body),
    }), env);
}

test('verified StoreKit purchase produces a device-bound entitlement verifiable offline', async () => {
    const call = api();
    const purchase = await call('verify', { device, transaction: 'header.payload.signature' });
    assert.equal(purchase.status, 200);
    assert.equal(purchase.headers.get('cache-control'), 'no-store');
    const { entitlement } = await purchase.json() as { entitlement: string };
    const [data, signature] = entitlement.split('.').map((part) => Buffer.from(part, 'base64url'));
    assert(verify('sha256', data, publicKey, signature));
    assert.deepEqual(JSON.parse(data.toString()), {
        version: 1, audience: env.APPLE_BUNDLE_ID, subject: device, transaction: '1234567', environment: 'Production',
    });
    assert.equal((await call('refresh', { entitlement })).status, 200);
    const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(data.toString()), transaction: '123' }));
    assert.equal((await call('refresh', {
        entitlement: `${tampered.toString('base64url')}.${signature.toString('base64url')}`,
    })).status, 403);
});

test('sandbox transactions get a time-limited grant and keep the sandbox environment on refresh', async () => {
    const call = api({
        verify: async () => ({ transactionId: '7654321', environment: 'Sandbox' }),
        status: async (purchase) => {
            assert.deepEqual(purchase, { transactionId: '7654321', environment: 'Sandbox' });
            return 'active';
        },
    });
    const result = await call('verify', { device, transaction: 'header.payload.signature' });
    assert.equal(result.status, 200);
    const { entitlement } = await result.json() as { entitlement: string };
    const claims = JSON.parse(Buffer.from(entitlement.split('.')[0], 'base64url').toString());
    assert.equal(claims.environment, 'Sandbox');
    const ttl = claims.expiresAt - Math.floor(Date.now() / 1000);
    assert(ttl > 86_390 && ttl <= 86_400);
    assert.equal((await call('refresh', { entitlement })).status, 200);
});

test('refunded purchases neither grant nor retain a fresh verification', async () => {
    const purchase = await api()('verify', { device, transaction: 'header.payload.signature' });
    const { entitlement } = await purchase.json() as { entitlement: string };
    const refunded = api({ status: async () => 'revoked' });
    assert.equal((await refunded('verify', { device, transaction: 'header.payload.signature' })).status, 410);
    assert.equal((await refunded('refresh', { entitlement })).status, 410);
});

test('invalid input and store outages do not grant entitlement or signal revocation', async () => {
    const call = api({ status: async () => { throw new Error('Unavailable'); } });
    assert.equal((await call('verify', { device, transaction: 'header.payload.forged' })).status, 403);
    assert.equal((await call('verify', { device: 'invalid', transaction: 'header.payload.signature' })).status, 400);
    assert.equal((await call('verify', { device, transaction: 'x'.repeat(17000) })).status, 400);
    assert.equal((await call('verify', { device, transaction: 'header.payload.signature' })).status, 503);
    assert.equal((await call('refresh', { entitlement: 'some.bad.token' })).status, 403);
});

test('health stays up but readiness and purchases fail closed without Apple credentials', async () => {
    const production = { ...env, APPLE_ENVIRONMENT: 'Production' as const, APPLE_APP_ID: '123456' };
    const call = (path: string, bindings = production, init?: RequestInit) =>
        worker.fetch(new Request(`https://example.test${path}`, init), bindings);
    const health = await call('/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });
    const readiness = await call('/readyz');
    assert.equal(readiness.status, 503);
    assert.deepEqual(await readiness.json(), { status: 'not_ready' });
    const purchase = await call('/v1/apple/verify', production, {
        method: 'POST', body: JSON.stringify({ device, transaction: 'header.payload.signature' }),
    });
    assert.equal(purchase.status, 503);
    assert.deepEqual(await purchase.json(), { error: 'verification_unavailable' });

    const configured = {
        ...production, APPLE_ROOT_CA_DER_BASE64: 'root', APPLE_PRIVATE_KEY: 'apple-key',
        APPLE_KEY_ID: 'key-id', APPLE_ISSUER_ID: 'issuer-id',
    };
    assert.equal((await call('/readyz', configured)).status, 200);
    assert.equal((await call('/readyz', { ...configured, ENTITLEMENT_SIGNING_KEY: 'invalid' })).status, 503);
    assert.equal((await call('/readyz', { ...configured, APPLE_APP_ID: '' })).status, 503);
});
