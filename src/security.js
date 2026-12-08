const config = require('./config.js');

const AUTH_WINDOW_MS = 60 * 1000;
const AUTH_MAX_PER_WINDOW = 40;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAX = 10;
const DEFAULT_ORIGINS = ['https://pizza.ofthegoverned.com', 'http://localhost:5173', 'http://127.0.0.1:5173'];

const authHits = new Map();
const loginFailures = new Map();

function isTestEnv() {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
}

function allowedOrigins() {
  return config.corsOrigins ?? DEFAULT_ORIGINS;
}

function corsAndHeaders(req, res, next) {
  const origin = req.headers.origin;
  if (origin && allowedOrigins().includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
}

function clientKey(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function prune(map, now, windowMs) {
  for (const [key, entry] of map) {
    if (now - entry.start >= windowMs) {
      map.delete(key);
    }
  }
}

function authRateLimit(req, res, next) {
  if (isTestEnv()) {
    return next();
  }
  const now = Date.now();
  prune(authHits, now, AUTH_WINDOW_MS);
  const key = clientKey(req);
  const entry = authHits.get(key);
  if (!entry || now - entry.start >= AUTH_WINDOW_MS) {
    authHits.set(key, { start: now, count: 1 });
    return next();
  }
  entry.count += 1;
  if (entry.count > AUTH_MAX_PER_WINDOW) {
    return res.status(429).json({ message: 'too many requests' });
  }
  next();
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function isLoginLocked(email) {
  if (isTestEnv()) {
    return false;
  }
  const key = normalizeEmail(email);
  if (!key) {
    return false;
  }
  const entry = loginFailures.get(key);
  if (!entry) {
    return false;
  }
  if (Date.now() - entry.start >= LOGIN_FAIL_WINDOW_MS) {
    loginFailures.delete(key);
    return false;
  }
  return entry.count >= LOGIN_FAIL_MAX;
}

function recordFailedLogin(email) {
  if (isTestEnv()) {
    return;
  }
  const key = normalizeEmail(email);
  if (!key) {
    return;
  }
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now - entry.start >= LOGIN_FAIL_WINDOW_MS) {
    loginFailures.set(key, { start: now, count: 1 });
    return;
  }
  entry.count += 1;
}

function clearFailedLogin(email) {
  loginFailures.delete(normalizeEmail(email));
}

function chaosAllowed() {
  return isTestEnv() || config.allowChaos === true;
}

function pageLimit(page, limit, { defaultPage = 1, defaultLimit = 10, minPage = 1, maxLimit = 50 } = {}) {
  const pageNumber = Number.parseInt(page, 10);
  const limitNumber = Number.parseInt(limit, 10);
  const safePage = Number.isFinite(pageNumber) && pageNumber >= minPage ? pageNumber : defaultPage;
  const safeLimit = Number.isFinite(limitNumber) && limitNumber > 0 ? Math.min(limitNumber, maxLimit) : defaultLimit;
  return { page: safePage, limit: safeLimit };
}

module.exports = {
  corsAndHeaders,
  authRateLimit,
  isLoginLocked,
  recordFailedLogin,
  clearFailedLogin,
  chaosAllowed,
  pageLimit,
  isTestEnv,
};
