import crypto from 'node:crypto';
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { verifyAllowedOrigin } from '../src/api/middleware/csrf.js';
import { sanitizeIpCandidate } from '../src/api/middleware/rate-limit.js';
import { hashPassword, verifyPassword, encryptAtRest, decryptAtRest } from '../src/core/security/crypto.js';
import { buildOtpAuthUri, generateHotpCode, generateTotpSecret } from '../src/core/security/totp.js';
import { resolveAndValidateSafeUrl, safeFetchWithRedirectGuard } from '../src/providers/http-helpers.js';
import { SubFlowCoreDO } from '../src/worker.js';
import { TEST_BOT_TOKEN, TEST_SECRET_32, buildSignedTelegramInitData, buildWiredTestServices } from './helpers.js';

describe('Auth, TOTP persistence, Cryptography, CSRF & SSRF security', () => {
  it('verifies Telegram initData HMAC-SHA256 and enforces 300s replay window', async () => {
    const id = env.SUBFLOW_CORE.idFromName('auth-initdata');
    const stub = env.SUBFLOW_CORE.get(id);

    const out = await runInDurableObject(stub, async (inst: SubFlowCoreDO) => {
      const svc = buildWiredTestServices(inst.sqlite, inst.db);
      const validInit = buildSignedTelegramInitData(TEST_BOT_TOKEN, {
        id: 20202,
        username: 'sara',
        first_name: 'سارا',
      });
      const verified = svc.authService.verifyTelegramInitData(validInit);

      const expiredInit = buildSignedTelegramInitData(
        TEST_BOT_TOKEN,
        { id: 20202, username: 'sara' },
        Math.floor(Date.now() / 1000) - 600,
      );
      let expiredRejected = false;
      try {
        svc.authService.verifyTelegramInitData(expiredInit);
      } catch {
        expiredRejected = true;
      }

      const tamperedInit = validInit.replace('sara', 'mallory');
      let tamperedRejected = false;
      try {
        svc.authService.verifyTelegramInitData(tamperedInit);
      } catch {
        tamperedRejected = true;
      }

      return {
        verifiedId: verified.user.id,
        expiredRejected,
        tamperedRejected,
      };
    });

    expect(out.verifiedId).toBe(20202);
    expect(out.expiredRejected).toBe(true);
    expect(out.tamperedRejected).toBe(true);
  });

  it('supports PBKDF2 fast Workers hashing + legacy scrypt hashes and persistent TOTP challenges across DO instances', async () => {
    const pbkdf = hashPassword('MyPass987654!');
    expect(pbkdf.startsWith('pbkdf2$100000$')).toBe(true);
    expect(verifyPassword('MyPass987654!', pbkdf)).toBe(true);
    expect(verifyPassword('WrongPass', pbkdf)).toBe(false);

    const scryptSalt = 'aabbccddeeff00112233445566778899';
    const legacyHash = `${scryptSalt}:${crypto.scryptSync('LegacyPass123!', scryptSalt, 64, { N: 16384, r: 8, p: 1 }).toString('hex')}`;
    expect(verifyPassword('LegacyPass123!', legacyHash)).toBe(true);

    const enc = encryptAtRest('secret-api-key', TEST_SECRET_32);
    expect(decryptAtRest(enc, TEST_SECRET_32)).toBe('secret-api-key');

    const id = env.SUBFLOW_CORE.idFromName('auth-totp-persist');
    const stub = env.SUBFLOW_CORE.get(id);

    const result = await runInDurableObject(stub, async (inst: SubFlowCoreDO) => {
      const svcA = buildWiredTestServices(inst.sqlite, inst.db);
      const step1 = svcA.authService.startAdminLogin('admin', 'AdminStrongPassword123!', {
        ipAddress: '203.0.113.10',
      });
      expect(step1.outcome).toBe('authenticated');
      if (step1.outcome !== 'authenticated') throw new Error('Expected authenticated');

      // Enable TOTP 2FA on admin
      const enroll = svcA.authService.beginTotpEnrollment(step1.admin.id, 'panel.test');
      const now = Date.now();
      const totpCode = generateHotpCode(enroll.secretBase32, Math.floor(now / 30_000));
      expect(buildOtpAuthUri({ issuer: 'panel.test', accountName: 'admin', secretBase32: enroll.secretBase32 })).toContain(
        'otpauth://totp/',
      );
      const enabled = svcA.authService.confirmTotpEnrollment(step1.admin.id, totpCode, { ipAddress: '203.0.113.10' });
      expect(enabled.recoveryCodes.length).toBeGreaterThan(0);

      // Start login with svcA, finish TOTP verification with a brand new AuthService instance (simulating DO eviction)
      const challengeRes = svcA.authService.startAdminLogin('admin', 'AdminStrongPassword123!', {
        ipAddress: '203.0.113.10',
      });
      expect(challengeRes.outcome).toBe('totp_required');
      if (challengeRes.outcome !== 'totp_required') throw new Error('Expected totp_required');

      const svcB = buildWiredTestServices(inst.sqlite, inst.db);
      // Advance 1 TOTP step (+30s) so code differs from confirmation step (replay protection!)
      const laterMs = now + 31_000;
      const nextCode = generateHotpCode(enroll.secretBase32, Math.floor(laterMs / 30_000));
      const step2 = svcB.authService.completeTotpLogin(
        challengeRes.challengeToken,
        nextCode,
        { ipAddress: '203.0.113.10' },
        laterMs,
      );

      return {
        outcome: step2.outcome,
        secretGenerated: generateTotpSecret().length >= 16,
      };
    });

    expect(result.outcome).toBe('authenticated');
    expect(result.secretGenerated).toBe(true);
  });

  it('enforces CSRF Origin checks and IPv4/IPv6 sanitization', () => {
    expect(sanitizeIpCandidate('2001:db8::1')).toBe('2001:db8::1');
    expect(sanitizeIpCandidate('::ffff:198.51.100.2')).toBe('198.51.100.2');
    expect(sanitizeIpCandidate('not-an-ip')).toBeNull();

    expect(
      verifyAllowedOrigin('https://panel.example.com', undefined, {
        panelDomain: 'panel.example.com',
        isProduction: true,
      }),
    ).toBe(true);

    expect(
      verifyAllowedOrigin('https://evil.example.com', undefined, {
        panelDomain: 'panel.example.com',
        isProduction: true,
      }),
    ).toBe(false);

    // When panelDomain is placeholder localhost, allow same-edge https origin (e.g. *.workers.dev / *.pages.dev)
    expect(
      verifyAllowedOrigin('https://subflow-admin.pages.dev', undefined, {
        panelDomain: 'localhost',
        isProduction: true,
        requestHost: 'subflow-admin.pages.dev',
      }),
    ).toBe(true);
  });

  it('blocks private IPv4/IPv6/NAT64/6to4 SSRF URLs and strips headers on cross-origin redirects', async () => {
    await expect(resolveAndValidateSafeUrl('http://[::ffff:127.0.0.1]/admin')).rejects.toThrow();
    await expect(resolveAndValidateSafeUrl('http://[fc00::1]/api')).rejects.toThrow();
    await expect(resolveAndValidateSafeUrl('http://100.64.0.1/panel')).rejects.toThrow();
    await expect(resolveAndValidateSafeUrl('https://user:pass@public.example.com')).rejects.toThrow();

    const seenHeaders: Array<{ url: string; auth: string | null }> = [];
    const res = await safeFetchWithRedirectGuard(
      'https://panel-a.example.com/start',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer secret-token', 'X-Custom': 'keep' },
      },
      2,
      {
        lookup: async () => [{ address: '1.1.1.1', family: 4 }],
        fetchImpl: async (url, init) => {
          const h = new Headers(init.headers);
          seenHeaders.push({ url, auth: h.get('Authorization') });
          if (url.includes('panel-a.example.com')) {
            return new Response(null, {
              status: 302,
              headers: { Location: 'https://panel-b.example.com/end' },
            });
          }
          return new Response('ok', { status: 200 });
        },
      },
    );

    expect(res.status).toBe(200);
    expect(seenHeaders[0]?.auth).toBe('Bearer secret-token');
    expect(seenHeaders[1]?.auth).toBeNull();
  });
});
