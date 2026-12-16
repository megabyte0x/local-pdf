import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import type { StoreEnvironment } from './apple.js';

export interface Claims {
    version: 1;
    audience: string;
    subject: string;
    transaction: string;
    environment: StoreEnvironment;
    expiresAt?: number;
}

const deviceId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const transactionId = /^[0-9]{1,32}$/;
const segment = /^[A-Za-z0-9_-]+$/;

export function isDeviceId(value: unknown): value is string {
    return typeof value === 'string' && deviceId.test(value);
}

export function isTransactionId(value: unknown): value is string {
    return typeof value === 'string' && transactionId.test(value);
}

export function signer(pem: string) {
    const privateKey = createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== 'ec' ||
        privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        throw new Error('Entitlement signing key must use P-256');
    }
    const publicKey = createPublicKey(privateKey);
    return {
        sign(claims: Claims) {
            const payload = Buffer.from(JSON.stringify(claims));
            return `${payload.toString('base64url')}.${sign('sha256', payload, privateKey).toString('base64url')}`;
        },
        verify(token: string, audience: string): Claims | undefined {
            const parts = token.split('.');
            if (parts.length !== 2 || !parts.every((value) => segment.test(value))) return;
            const payload = Buffer.from(parts[0], 'base64url');
            if (!verify('sha256', payload, publicKey, Buffer.from(parts[1], 'base64url'))) return;
            const claims: Claims = JSON.parse(payload.toString('utf8'));
            if (claims.version === 1 && claims.audience === audience && isDeviceId(claims.subject) &&
                isTransactionId(claims.transaction) && (claims.environment === 'Production' ||
                    (claims.environment === 'Sandbox' && Number.isSafeInteger(claims.expiresAt) &&
                        claims.expiresAt! > Date.now() / 1000))) return claims;
        },
    };
}
