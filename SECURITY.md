# Security Policy

> **Language / زبان:** **English** | [**🇮🇷 نسخه فارسی (docs/fa/SECURITY.fa.md)**](./docs/fa/SECURITY.fa.md)

## Supported Versions

Only the latest release on the `main` branch receives security patches and dependency updates.

## Reporting a Vulnerability

**Please do NOT open public GitHub Issues for suspected security vulnerabilities.**

If you discover a security issue (authentication bypass, SSRF, XSS, secret exposure, webhook validation flaw, or Durable Object isolation bug), report it privately through **GitHub Security Advisories** ("Report a vulnerability" under the repository **Security** tab).

Include:
1. Affected Worker module, route, Pages Function, or frontend file path.
2. Clear reproduction steps or minimal proof-of-concept.
3. Expected vs. actual security boundary behavior.
4. Any suggested fix.

## Security Architecture on Cloudflare Edge

- **Telegram Mini App Authentication:** Strict HMAC-SHA256 `WebAppData` signature verification enforcing a `<= 300s` replay window.
- **Admin Panel Authentication:** Fast native `PBKDF2-SHA256` (`100,000` iterations) password hashing with backward compatibility for legacy `scrypt` hashes, constant-time timing parity on invalid usernames, persistent RFC 6238 TOTP 2FA challenges inside Durable Object SQLite (`admin_totp_challenges`) with recovery codes, `HttpOnly; SameSite=Strict` cookies (`Secure` on HTTPS), per-session `X-CSRF-Token`, strict `Origin` checks across Workers & Pages Service Bindings, and brute-force IP/account lockouts (`CF-Connecting-IP` aware).
- **Webhook Isolation:** Secret URL path segment + constant-time `X-Telegram-Bot-Api-Secret-Token` check + SQLite `processed_telegram_updates` deduplication.
- **Setup Wizard Lockdown (`/setup`):** Activates only when core secrets are unset; stores lock state and runtime configuration overrides in Durable Object storage (`subflow:setup_state:v1` and `subflow:persisted_env:v1`), strips plaintext `BOOTSTRAP_ADMIN_PASSWORD`, locks `/setup` permanently to HTTP `404` upon completion, enforces CSRF/session cookies (`sf_setup_session`) and sliding rate limits, and applies SSRF URL/redirect guards (`isSafeProviderHttpUrl` and `safeFetchWithRedirectGuard`) on setup connectivity checks.
- **SSRF & Outbound Transport Guard:** Blocks private/RFC1918, loopback, CGNAT, link-local, unique-local IPv6, IPv4-mapped IPv6, NAT64, and `6to4` private ranges via pure TypeScript CIDR inspection + DNS-over-HTTPS resolution and cross-origin redirect header stripping, paired with Cloudflare Workers' native egress blocks.
- **Zero-Leak Bundles & Immutable Audit Trail:** Automated SHA-256 CSP `<style>` emission across Worker static headers and Cloudflare Pages `_headers`, automated pre-deploy leak scanning (`npm run scan`), secret redaction in structured JSON logs, and `BEFORE UPDATE`/`BEFORE DELETE` immutability triggers on `audit_logs`.
