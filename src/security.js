const config = require('./config.js');

const AUTH_WINDOW_MS = 60 * 1000;
const AUTH_MAX_PER_WINDOW = 40;
const ORDER_WINDOW_MS = 60 * 1000;
const ORDER_MAX_PER_WINDOW = 20;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAX_PER_CLIENT = 10;
const MIN_PASSWORD_LENGTH = 12;
const BCRYPT_COST = 12;
const MAX_ORDER_ITEMS = 20;
const MENU_IMAGE = /^[A-Za-z0-9._-]+\.(png|jpg|jpeg|gif|webp)$/i;
const WEAK_PASSWORDS = new Set(['admin', 'diner', 'password', 'password123', 'password1234', 'changeme', 'letmein']);
const DEFAULT_ORIGINS = ['https://pizza.ofthegoverned.com', 'http://localhost:5173', 'http://127.0.0.1:5173'];

const authHits = new Map();
const orderHits = new Map();
const loginFailuresByClient = new Map();

let forceLimits = false;

function isTestEnv() {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
}

function setForceLimits(enabled) {
  forceLimits = Boolean(enabled);
}

function resetLimits() {
  authHits.clear();
  orderHits.clear();
  loginFailuresByClient.clear();
}

function limitsEnabled() {
  return forceLimits || !isTestEnv();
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
  res.setHeader('Cache-Control', 'no-store');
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
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function prune(map, now, windowMs) {
  for (const [key, entry] of map) {
    if (now - entry.start >= windowMs) {
      map.delete(key);
    }
  }
}

function hitLimit(map, key, now, windowMs, max) {
  prune(map, now, windowMs);
  const entry = map.get(key);
  if (!entry || now - entry.start >= windowMs) {
    map.set(key, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}

function authRateLimit(req, res, next) {
  if (!limitsEnabled()) {
    return next();
  }
  if (hitLimit(authHits, clientKey(req), Date.now(), AUTH_WINDOW_MS, AUTH_MAX_PER_WINDOW)) {
    return res.status(429).json({ message: 'too many requests' });
  }
  next();
}

function orderRateLimit(req, res, next) {
  if (!limitsEnabled()) {
    return next();
  }
  const userPart = req.user?.id ?? 'anon';
  const key = `${clientKey(req)}:${userPart}`;
  if (hitLimit(orderHits, key, Date.now(), ORDER_WINDOW_MS, ORDER_MAX_PER_WINDOW)) {
    return res.status(429).json({ message: 'too many requests' });
  }
  next();
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function failureKey(req, email) {
  return `${clientKey(req)}:${normalizeEmail(email)}`;
}

function lockedEntry(map, key, max) {
  if (!key) {
    return false;
  }
  const entry = map.get(key);
  if (!entry) {
    return false;
  }
  if (Date.now() - entry.start >= LOGIN_FAIL_WINDOW_MS) {
    map.delete(key);
    return false;
  }
  return entry.count >= max;
}

function isLoginLocked(req, email) {
  if (!limitsEnabled()) {
    return false;
  }
  return lockedEntry(loginFailuresByClient, failureKey(req, email), LOGIN_FAIL_MAX_PER_CLIENT);
}

function bumpFailure(map, key) {
  if (!key) {
    return;
  }
  const now = Date.now();
  const entry = map.get(key);
  if (!entry || now - entry.start >= LOGIN_FAIL_WINDOW_MS) {
    map.set(key, { start: now, count: 1 });
    return;
  }
  entry.count += 1;
}

function recordFailedLogin(req, email) {
  if (!limitsEnabled()) {
    return;
  }
  bumpFailure(loginFailuresByClient, failureKey(req, email));
}

function clearFailedLogin(req, email) {
  loginFailuresByClient.delete(failureKey(req, email));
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

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return 'password must be at least 12 characters';
  }
  if (WEAK_PASSWORDS.has(password.trim().toLowerCase())) {
    return 'password is too common';
  }
  return null;
}

function validateMenuItem(item) {
  if (!item || typeof item !== 'object') {
    return 'title, description, image, and price are required';
  }
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  const description = typeof item.description === 'string' ? item.description.trim() : '';
  const image = typeof item.image === 'string' ? item.image.trim() : '';
  const price = Number(item.price);
  if (!title || !description || !image) {
    return 'title, description, image, and price are required';
  }
  if (title.length > 255 || description.length > 2000 || image.length > 1024) {
    return 'menu item fields are too long';
  }
  if (!MENU_IMAGE.test(image)) {
    return 'image must be a local image file name';
  }
  if (!Number.isFinite(price) || price <= 0 || price > 100) {
    return 'price is invalid';
  }
  return null;
}

function positiveId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) {
    return null;
  }
  return id;
}

function publicErrorMessage(err) {
  if (!err) {
    return { status: 500, message: 'unexpected error' };
  }
  if (err.type === 'entity.parse.failed') {
    return { status: 400, message: 'invalid json' };
  }
  if (err.type === 'entity.too.large') {
    return { status: 413, message: 'payload too large' };
  }
  if (typeof err.statusCode === 'number') {
    return { status: err.statusCode, message: err.message };
  }
  return { status: 500, message: 'unexpected error' };
}

module.exports = {
  corsAndHeaders,
  authRateLimit,
  orderRateLimit,
  isLoginLocked,
  recordFailedLogin,
  clearFailedLogin,
  chaosAllowed,
  pageLimit,
  isTestEnv,
  clientKey,
  normalizeEmail,
  validatePassword,
  validateMenuItem,
  positiveId,
  publicErrorMessage,
  MIN_PASSWORD_LENGTH,
  BCRYPT_COST,
  MAX_ORDER_ITEMS,
  setForceLimits,
  resetLimits,
};
