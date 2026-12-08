const request = require('supertest');
const express = require('express');
const { corsAndHeaders, authRateLimit, orderRateLimit, chaosAllowed, pageLimit, isTestEnv, clientKey, validatePassword, validateMenuItem, publicErrorMessage, positiveId, isLoginLocked, recordFailedLogin, clearFailedLogin, setForceLimits, resetLimits } = require('../src/security.js');

describe('security helpers', () => {
  test('isTestEnv is true under Jest', () => {
    expect(isTestEnv()).toBe(true);
  });

  test('chaosAllowed is true in the test environment', () => {
    expect(chaosAllowed()).toBe(true);
  });

  test('pageLimit caps oversized limits and defaults invalid pages', () => {
    expect(pageLimit('2', '10')).toEqual({ page: 2, limit: 10 });
    expect(pageLimit('nope', '999')).toEqual({ page: 1, limit: 50 });
    expect(pageLimit(0, 5, { defaultPage: 0, minPage: 0 })).toEqual({ page: 0, limit: 5 });
  });

  test('authRateLimit is skipped in tests', async () => {
    const app = express();
    app.use(authRateLimit);
    app.get('/', (_req, res) => res.json({ ok: true }));

    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  test('clientKey uses req.ip and ignores X-Forwarded-For', () => {
    expect(clientKey({ ip: '203.0.113.9', headers: { 'x-forwarded-for': '1.2.3.4' } })).toBe('203.0.113.9');
    expect(clientKey({ socket: { remoteAddress: '10.0.0.8' } })).toBe('10.0.0.8');
    expect(clientKey({})).toBe('unknown');
  });

  test('validatePassword rejects short and common passwords', () => {
    expect(validatePassword('short')).toBe('password must be at least 12 characters');
    expect(validatePassword('password1234')).toBe('password is too common');
    expect(validatePassword('correct-horse')).toBeNull();
  });

  test('validateMenuItem requires a local image and a positive price', () => {
    expect(validateMenuItem(null)).toBe('title, description, image, and price are required');
    expect(validateMenuItem({ title: '', description: 'B', image: 'pizza1.png', price: 1 })).toBe('title, description, image, and price are required');
    expect(validateMenuItem({ title: 'A', description: 'B', image: 'https://evil.test/x.png', price: 1 })).toBe('image must be a local image file name');
    expect(validateMenuItem({ title: 'A', description: 'B', image: 'pizza1.png', price: 0 })).toBe('price is invalid');
    expect(validateMenuItem({ title: 'A'.repeat(300), description: 'B', image: 'pizza1.png', price: 1 })).toBe('menu item fields are too long');
    expect(validateMenuItem({ title: 'A', description: 'B', image: 'pizza1.png', price: 0.0038 })).toBeNull();
  });

  test('publicErrorMessage hides generic errors and keeps StatusCodeError text', () => {
    expect(publicErrorMessage()).toEqual({ status: 500, message: 'unexpected error' });
    expect(publicErrorMessage(new Error('secret path'))).toEqual({ status: 500, message: 'unexpected error' });
    expect(publicErrorMessage({ type: 'entity.parse.failed' })).toEqual({ status: 400, message: 'invalid json' });
    expect(publicErrorMessage({ type: 'entity.too.large' })).toEqual({ status: 413, message: 'payload too large' });
    expect(publicErrorMessage({ statusCode: 403, message: 'unable to create a franchise' })).toEqual({
      status: 403,
      message: 'unable to create a franchise',
    });
  });

  test('positiveId rejects zero, negatives, and non-integers', () => {
    expect(positiveId('8')).toBe(8);
    expect(positiveId('0')).toBeNull();
    expect(positiveId('nope')).toBeNull();
  });

  test('OPTIONS requests are answered with 204', async () => {
    const app = express();
    app.use(corsAndHeaders);
    app.get('/', (_req, res) => res.json({ ok: true }));

    const res = await request(app).options('/').set('Origin', 'https://pizza.ofthegoverned.com');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://pizza.ofthegoverned.com');
  });

  test('authRateLimit returns 429 after the window is exceeded outside tests', async () => {
    setForceLimits(true);
    resetLimits();
    try {
      const app = express();
      app.set('trust proxy', 1);
      app.use(authRateLimit);
      app.get('/', (_req, res) => res.json({ ok: true }));

      let last;
      for (let i = 0; i < 41; i += 1) {
        last = await request(app).get('/');
      }
      expect(last.status).toBe(429);
      expect(last.body).toEqual({ message: 'too many requests' });
    } finally {
      setForceLimits(false);
      resetLimits();
    }
  });

  test('authRateLimit resets after the window expires', async () => {
    setForceLimits(true);
    resetLimits();
    const nowSpy = jest.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(1_000_000);
      const app = express();
      app.use(authRateLimit);
      app.get('/', (_req, res) => res.json({ ok: true }));
      for (let i = 0; i < 41; i += 1) {
        await request(app).get('/');
      }
      nowSpy.mockReturnValue(1_000_000 + 61_000);
      const res = await request(app).get('/');
      expect(res.status).toBe(200);
    } finally {
      nowSpy.mockRestore();
      setForceLimits(false);
      resetLimits();
    }
  });

  test('orderRateLimit returns 429 after the window is exceeded outside tests', async () => {
    setForceLimits(true);
    resetLimits();
    try {
      const app = express();
      app.use((req, _res, next) => {
        req.user = { id: 9 };
        next();
      });
      app.use(orderRateLimit);
      app.post('/', (_req, res) => res.json({ ok: true }));

      let last;
      for (let i = 0; i < 21; i += 1) {
        last = await request(app).post('/');
      }
      expect(last.status).toBe(429);
      expect(last.body).toEqual({ message: 'too many requests' });
    } finally {
      setForceLimits(false);
      resetLimits();
    }
  });

  test('login lockout is per client and email outside tests', () => {
    setForceLimits(true);
    resetLimits();
    try {
      const req = { ip: '198.51.100.10' };
      const email = `lockout-${Date.now()}@example.com`;
      expect(isLoginLocked(req, email)).toBe(false);
      for (let i = 0; i < 10; i += 1) {
        recordFailedLogin(req, email);
      }
      expect(isLoginLocked(req, email)).toBe(true);
      expect(isLoginLocked({ ip: '198.51.100.11' }, email)).toBe(false);
      clearFailedLogin(req, email);
      expect(isLoginLocked(req, email)).toBe(false);
    } finally {
      setForceLimits(false);
      resetLimits();
    }
  });

  test('login lockout expires after the failure window', () => {
    setForceLimits(true);
    resetLimits();
    const nowSpy = jest.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(1_000_000);
      const req = { ip: '198.51.100.10' };
      const email = 'expire@example.com';
      for (let i = 0; i < 10; i += 1) {
        recordFailedLogin(req, email);
      }
      expect(isLoginLocked(req, email)).toBe(true);
      nowSpy.mockReturnValue(1_000_000 + 15 * 60 * 1000);
      expect(isLoginLocked(req, email)).toBe(false);
    } finally {
      nowSpy.mockRestore();
      setForceLimits(false);
      resetLimits();
    }
  });

  test('login lockout does not follow the email across client IPs', () => {
    setForceLimits(true);
    resetLimits();
    try {
      const email = 'shared@example.com';
      for (let i = 0; i < 30; i += 1) {
        recordFailedLogin({ ip: `198.51.100.${i}` }, email);
      }
      expect(isLoginLocked({ ip: '203.0.113.1' }, email)).toBe(false);
    } finally {
      setForceLimits(false);
      resetLimits();
    }
  });
});
