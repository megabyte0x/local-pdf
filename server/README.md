# Local PDF purchase verification

The iOS app offers one StoreKit non-consumable for lifetime access to premium tools. New installs get a 7-day local trial with no automatic charge. The PDF reader, basic tools, scanning and sharing do not require a purchase, account, or network connection. Android shares the trial and premium catalog, but does not sell an unlock yet. Do not ship this Android build as a paid release.

## App Store Connect

1. Enable the paid apps agreement, tax and banking, and configure the `com.megabyte0x.localpdf.premium` non-consumable for `com.megabyte0x.localpdf`. Use India as the base territory and let Apple equalize other storefronts. Confirm the available India price points before promising ₹200. The app displays StoreKit's localized price. Include the local trial and locked-tool behavior in App Review notes.
2. Get the app's numeric Apple ID, and create an **In-App Purchase** key under Users and Access → Integrations. The Worker needs its key ID, issuer ID, and `.p8` private key. This is not an EAS/App Store Connect submission key. Use [Apple Root CA - G3](https://www.apple.com/certificateauthority/) as the trust anchor (`base64 -w0 AppleRootCA-G3.cer` on Linux).
3. Test purchase, relaunch offline, restore on a fresh install, and refund/revoke in Sandbox using a TestFlight build before submitting. A local Xcode StoreKit configuration does not use the App Store Server API.

## Cloudflare

Use a team-owned Workers account and an HTTPS Worker origin. The default Wrangler configuration is Sandbox; the `production` environment validates production transactions and also accepts independently verified Sandbox transactions for TestFlight/App Review. Sandbox grants expire after 24 hours and may be restored online. Production grants do not expire offline. Keep separate Worker signing keys if pointing different app builds at separate Workers.

For the production release, run `npx wrangler deploy --env production` from `server/`. Set `APPLE_APP_ID`, `APPLE_ROOT_CA_DER_BASE64`, and the In-App Purchase credentials (`APPLE_ISSUER_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`) with `wrangler secret put <NAME> --env production`. For local Sandbox work, use the corresponding Sandbox bindings. `APPLE_PRODUCT_ID` defaults to `com.megabyte0x.localpdf.premium` in both environments. Generate a dedicated P-256 entitlement key (`openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256`), store it securely as `ENTITLEMENT_SIGNING_KEY`, and retain it across deploys. Changing the only trust key invalidates old cached entitlements on app builds using the new public key until purchases are restored.

`GET /healthz` returns 200 for a running Worker. `GET /readyz` checks that the Apple bindings are present and the signing key is usable; it returns 503 until then. Readiness does not test a live Apple transaction. Leave iOS purchase configuration unset until the Worker is ready for Sandbox verification.

For the iOS EAS build environment, set these public values before building:

| Variable | Value |
| --- | --- |
| `LOCALPDF_PAYMENTS_ORIGIN` | `https://localpdf-purchases-production.harpocrates.workers.dev` |
| `LOCALPDF_APPLE_PRODUCT_ID` | Optional product override; defaults to `com.megabyte0x.localpdf.premium`. If overridden, use the same `APPLE_PRODUCT_ID` in Wrangler. |
| `LOCALPDF_ENTITLEMENT_PUBLIC_KEY` | `BCrcfXtk3yNw8Aiwt9nYsHByNTqimRG89l9tkqbZJBBrl84IPk5uCxR8MhQvYxfGZRfDAOz5OGYMIKwQX+w+0EI=` |

With OpenSSL, use `openssl pkey -in <secure-private-key-path> -pubout -outform DER | tail -c 65 | openssl base64 -A` to export the X9.63 public key. Set the origin and entitlement key together, or leave all values unset. An unconfigured build offers trial/free access but does not show a buy button.

The app sends the StoreKit-signed transaction and a random installation ID to `/v1/apple/verify` over HTTPS. The Worker verifies Apple's JWS, rechecks the transaction with Apple's authenticated API, and returns `base64url(JSON claims).base64url(DER ECDSA signature)`. `/v1/apple/refresh` rechecks a previously granted transaction. A verified revocation clears cached access; a network or store outage does not. The Worker does not need D1 or KV for this flow and does not receive document data. Configure production rate limits against an abuse budget before enabling public checkout.

## Local checks

```sh
npm ci
npm run check
npm test
```

The Worker unit tests run offline against a mocked Apple gateway. The actual StoreKit, certificate verification against Apple's live chain, and App Store Server API flow require Sandbox credentials and an iOS device or TestFlight build.
