const request = require('supertest');
const express = require('express');
const { corsAndHeaders, authRateLimit, chaosAllowed, pageLimit, isTestEnv } = require('../src/security.js');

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

  test('OPTIONS requests are answered with 204', async () => {
    const app = express();
    app.use(corsAndHeaders);
    app.get('/', (_req, res) => res.json({ ok: true }));

    const res = await request(app).options('/').set('Origin', 'https://pizza.ofthegoverned.com');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://pizza.ofthegoverned.com');
  });
});
