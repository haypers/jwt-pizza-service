const express = require('express');
const jwt = require('jsonwebtoken');
const config = require('../config.js');
const { asyncHandler } = require('../endpointHelper.js');
const { DB, Role } = require('../database/database.js');
const metrics = require('../metrics.js');
const { authRateLimit, isLoginLocked, recordFailedLogin, clearFailedLogin, normalizeEmail, validatePassword } = require('../security.js');

const JWT_SIGN_OPTIONS = { algorithm: 'HS256', expiresIn: '8h' };
const JWT_VERIFY_OPTIONS = { algorithms: ['HS256'] };

const authRouter = express.Router();

authRouter.docs = [
  {
    method: 'POST',
    path: '/api/auth',
    description: 'Register a new user',
    example: `curl -X POST localhost:3000/api/auth -d '{"name":"pizza diner", "email":"user@example.com", "password":"your-password"}' -H 'Content-Type: application/json'`,
    response: { user: { id: 2, name: 'pizza diner', email: 'user@example.com', roles: [{ role: 'diner' }] }, token: 'tttttt' },
  },
  {
    method: 'PUT',
    path: '/api/auth',
    description: 'Login existing user',
    example: `curl -X PUT localhost:3000/api/auth -d '{"email":"user@example.com", "password":"your-password"}' -H 'Content-Type: application/json'`,
    response: { user: { id: 1, name: 'pizza diner', email: 'user@example.com', roles: [{ role: 'diner' }] }, token: 'tttttt' },
  },
  {
    method: 'DELETE',
    path: '/api/auth',
    requiresAuth: true,
    description: 'Logout a user',
    example: `curl -X DELETE localhost:3000/api/auth -H 'Authorization: Bearer tttttt'`,
    response: { message: 'logout successful' },
  },
];

function attachRole(user) {
  const roles = Array.isArray(user.roles) ? user.roles : [];
  const safeUser = { id: user.id, name: user.name, email: user.email, roles };
  safeUser.isRole = (role) => !!roles.find((entry) => entry.role === role);
  return safeUser;
}

async function setAuthUser(req, res, next) {
  const token = readAuthToken(req);
  if (token) {
    try {
      if (await DB.isLoggedIn(token)) {
        const payload = jwt.verify(token, config.jwtSecret, JWT_VERIFY_OPTIONS);
        const dbUser = await DB.getUserById(payload.id);
        req.user = attachRole(dbUser);
        metrics.userActive(req.user.id);
      }
    } catch {
      req.user = null;
      try {
        await DB.logoutUser(token);
      } catch {
        // Token revoke is best-effort when the JWT is already invalid.
      }
    }
  }
  next();
}

authRouter.authenticateToken = (req, res, next) => {
  if (!req.user) {
    return res.status(401).send({ message: 'unauthorized' });
  }
  next();
};

authRouter.post(
  '/',
  authRateLimit,
  asyncHandler(async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    if (!name || !email || !password) {
      return res.status(400).json({ message: 'name, email, and password are required' });
    }
    const passwordError = validatePassword(password);
    if (passwordError) {
      return res.status(400).json({ message: passwordError });
    }
    let user;
    try {
      user = await DB.addUser({ name, email, password, roles: [{ role: Role.Diner }] });
    } catch (err) {
      if (err.statusCode === 409) {
        return res.status(400).json({ message: 'unable to register' });
      }
      throw err;
    }
    const auth = await setAuth(user);
    metrics.userActive(user.id);
    res.json({ user: user, token: auth });
  })
);

authRouter.put(
  '/',
  authRateLimit,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    if (!email || !password) {
      return res.status(400).json({ message: 'email and password are required' });
    }
    if (isLoginLocked(req, email)) {
      metrics.authAttempt(false);
      return res.status(429).json({ message: 'too many login attempts' });
    }
    let user;
    try {
      user = await DB.getUser(email, password);
    } catch (err) {
      recordFailedLogin(req, email);
      metrics.authAttempt(false);
      if (err.statusCode === 404) {
        return res.status(401).json({ message: 'invalid email or password' });
      }
      throw err;
    }
    clearFailedLogin(req, email);
    metrics.authAttempt(true);
    const auth = await setAuth(user);
    metrics.userActive(user.id);
    res.json({ user: user, token: auth });
  })
);

authRouter.delete(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    await clearAuth(req);
    metrics.userInactive(req.user.id);
    res.json({ message: 'logout successful' });
  })
);

async function setAuth(user) {
  const payload = { id: user.id, name: user.name, email: user.email, roles: user.roles };
  const token = jwt.sign(payload, config.jwtSecret, JWT_SIGN_OPTIONS);
  await DB.loginUser(user.id, token);
  return token;
}

async function clearAuth(req) {
  const token = readAuthToken(req);
  if (token) {
    await DB.logoutUser(token);
  }
}

function readAuthToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') {
    return null;
  }
  const [scheme, token] = authHeader.trim().split(/\s+/);
  if (scheme && token && /^Bearer$/i.test(scheme)) {
    return token;
  }
  return null;
}

module.exports = { authRouter, setAuthUser, setAuth };
