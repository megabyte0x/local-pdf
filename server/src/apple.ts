import { createPrivateKey, sign } from 'node:crypto';
import type { JWSTransactionDecodedPayload } from '@apple/app-store-server-library';
import { isTransactionId } from './entitlement.js';

export interface AppleEnvironment {
    APPLE_ENVIRONMENT: 'Sandbox' | 'Production';
    APPLE_ALLOW_SANDBOX?: string;
    APPLE_BUNDLE_ID: string;
    APPLE_PRODUCT_ID: string;
    APPLE_APP_ID: string;
    APPLE_ROOT_CA_DER_BASE64: string;
    APPLE_PRIVATE_KEY: string;
    APPLE_KEY_ID: string;
    APPLE_ISSUER_ID: string;
}

export type StoreEnvironment = 'Sandbox' | 'Production';

export interface ApplePurchase {
    transactionId: string;
    environment: StoreEnvironment;
}

export interface ApplePurchases {
    verify(transaction: string): Promise<ApplePurchase | undefined>;
    status(purchase: ApplePurchase): Promise<'active' | 'revoked'>;
}

export function appleConfigured(env: AppleEnvironment): boolean {
    const appId = Number(env.APPLE_APP_ID);
    return (env.APPLE_ENVIRONMENT === 'Sandbox' ||
        (env.APPLE_ENVIRONMENT === 'Production' && Number.isSafeInteger(appId) && appId > 0)) &&
        [env.APPLE_BUNDLE_ID, env.APPLE_PRODUCT_ID, env.APPLE_ROOT_CA_DER_BASE64,
            env.APPLE_PRIVATE_KEY, env.APPLE_KEY_ID, env.APPLE_ISSUER_ID].every(Boolean);
}

export async function applePurchases(env: AppleEnvironment): Promise<ApplePurchases> {
    if (!appleConfigured(env)) {
        throw new Error('App Store verification is not configured');
    }
    const library = await import('@apple/app-store-server-library');
    const stores = new Map([[env.APPLE_ENVIRONMENT, appleStore(env.APPLE_ENVIRONMENT, env, library)]]);
    if (env.APPLE_ENVIRONMENT === 'Production' && env.APPLE_ALLOW_SANDBOX === 'true') {
        stores.set('Sandbox', appleStore('Sandbox', env, library));
    }
    return {
        async verify(jws) {
            for (const [environment, store] of stores) {
                const transactionId = await store.verify(jws);
                if (transactionId) return { transactionId, environment };
            }
        },
        async status({ environment, transactionId }) {
            const store = stores.get(environment);
            if (!store) throw new Error('Apple environment is not supported');
            return store.status(transactionId);
        },
    };
}

function appleStore(mode: StoreEnvironment, env: AppleEnvironment,
    { Environment, SignedDataVerifier, Type, VerificationException }: typeof import('@apple/app-store-server-library')) {
    const environment = mode === 'Production' ? Environment.PRODUCTION : Environment.SANDBOX;
    const appId = mode === 'Production' ? Number(env.APPLE_APP_ID) : undefined;
    const verifier = new SignedDataVerifier([Buffer.from(env.APPLE_ROOT_CA_DER_BASE64, 'base64')],
        false, environment, env.APPLE_BUNDLE_ID, appId);
    const host = mode === 'Production' ? 'https://api.storekit.apple.com' : 'https://api.storekit-sandbox.apple.com';
    const matches = (purchase: JWSTransactionDecodedPayload) => purchase.bundleId === env.APPLE_BUNDLE_ID &&
        purchase.productId === env.APPLE_PRODUCT_ID && purchase.type === Type.NON_CONSUMABLE &&
        purchase.environment === environment;

    return {
        async verify(jws: string) {
            try {
                const purchase = await verifier.verifyAndDecodeTransaction(jws);
                if (matches(purchase) && isTransactionId(purchase.transactionId)) return purchase.transactionId;
            } catch (error) {
                if (!(error instanceof VerificationException)) throw error;
            }
        },
        async status(transactionId: string): Promise<'active' | 'revoked'> {
            const response = await fetch(`${host}/inApps/v1/transactions/${transactionId}`, {
                headers: { Authorization: `Bearer ${appleBearerToken(env)}`, Accept: 'application/json' },
                redirect: 'error', signal: AbortSignal.timeout(12_000),
            });
            if (!response.ok) throw new Error('Apple transaction lookup failed');
            const { signedTransactionInfo } = await response.json() as { signedTransactionInfo?: string };
            if (typeof signedTransactionInfo !== 'string') throw new Error('Apple returned no transaction');
            const purchase = await verifier.verifyAndDecodeTransaction(signedTransactionInfo);
            if (!matches(purchase) || purchase.transactionId !== transactionId) {
                throw new Error('Apple returned a mismatched transaction');
            }
            return purchase.revocationDate === undefined ? 'active' : 'revoked';
        },
    };
}

function appleBearerToken(env: AppleEnvironment) {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const header = encode({ alg: 'ES256', kid: env.APPLE_KEY_ID, typ: 'JWT' });
    const claims = encode({ iss: env.APPLE_ISSUER_ID, iat: now, exp: now + 300,
        aud: 'appstoreconnect-v1', bid: env.APPLE_BUNDLE_ID });
    const jwt = `${header}.${claims}`;
    const signature = sign('sha256', Buffer.from(jwt), { key: createPrivateKey(env.APPLE_PRIVATE_KEY),
        dsaEncoding: 'ieee-p1363' });
    return `${jwt}.${signature.toString('base64url')}`;
}
