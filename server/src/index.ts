import { appleConfigured, applePurchases, type AppleEnvironment, type ApplePurchases } from './apple.js';
import { isDeviceId, signer } from './entitlement.js';

interface Env extends AppleEnvironment {
    ENTITLEMENT_SIGNING_KEY: string;
}

const maximumBodyBytes = 16_384;
const verifyRoute = '/v1/apple/verify';
const refreshRoute = '/v1/apple/refresh';
const json = (data: object, status: number) => Response.json(data, {
    status, headers: { 'Cache-Control': 'no-store' },
});

async function parse(request: Request): Promise<Record<string, unknown>> {
    if (!request.body) throw new Error('Missing body');
    const reader = request.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let count = 0;
    let raw = '';
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        count += value.byteLength;
        if (count > maximumBodyBytes) {
            await reader.cancel();
            throw new Error('Body too large');
        }
        raw += decoder.decode(value, { stream: true });
    }
    const parsed: unknown = JSON.parse(raw + decoder.decode());
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON');
    return parsed as Record<string, unknown>;
}

export function handler(apple: (env: AppleEnvironment) => ApplePurchases | Promise<ApplePurchases>) {
    return async (request: Request, env: Env): Promise<Response> => {
        const { pathname } = new URL(request.url);
        if (pathname === '/healthz' || pathname === '/readyz') {
            if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
            if (pathname === '/healthz') return json({ status: 'ok' }, 200);
            if (appleConfigured(env)) {
                try {
                    signer(env.ENTITLEMENT_SIGNING_KEY);
                    return json({ status: 'ready' }, 200);
                } catch {
                    return json({ status: 'not_ready' }, 503);
                }
            }
            return json({ status: 'not_ready' }, 503);
        }
        if (pathname !== verifyRoute && pathname !== refreshRoute) return json({ error: 'not_found' }, 404);
        if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
        const data = await parse(request).catch(() => undefined);
        if (!data) return json({ error: 'invalid_request' }, 400);

        try {
            if (pathname === verifyRoute) {
                const { transaction, device } = data;
                if (typeof transaction !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(transaction) ||
                    !isDeviceId(device)) return json({ error: 'invalid_request' }, 400);
                const store = await apple(env);
                const purchase = await store.verify(transaction);
                if (!purchase) return json({ error: 'invalid_purchase' }, 403);
                if (await store.status(purchase) === 'revoked') return json({ error: 'purchase_revoked' }, 410);
                const expiresAt = purchase.environment === 'Sandbox' ? Math.floor(Date.now() / 1000) + 86_400 : undefined;
                const entitlement = signer(env.ENTITLEMENT_SIGNING_KEY).sign({ version: 1,
                    audience: env.APPLE_BUNDLE_ID, subject: device, transaction: purchase.transactionId,
                    environment: purchase.environment, expiresAt });
                return json({ entitlement }, 200);
            }

            if (typeof data.entitlement !== 'string') return json({ error: 'invalid_request' }, 400);
            const claims = signer(env.ENTITLEMENT_SIGNING_KEY).verify(data.entitlement, env.APPLE_BUNDLE_ID);
            if (!claims) return json({ error: 'invalid_entitlement' }, 403);
            const store = await apple(env);
            if (await store.status({ transactionId: claims.transaction, environment: claims.environment }) === 'revoked') {
                return json({ error: 'purchase_revoked' }, 410);
            }
            return json({ active: true }, 200);
        } catch {
            return json({ error: 'verification_unavailable' }, 503);
        }
    };
}

export default { fetch: handler(applePurchases) };
