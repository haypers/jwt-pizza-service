const express = require('express');
const { asyncHandler } = require('../endpointHelper.js');
const { DB, Role } = require('../database/database.js');
const { authRouter, setAuth } = require('./authRouter.js');
const { validatePassword, positiveId, normalizeEmail } = require('../security.js');

const userRouter = express.Router();

userRouter.docs = [
  {
    method: 'GET',
    path: '/api/user/me',
    requiresAuth: true,
    description: 'Get authenticated user',
    example: `curl -X GET localhost:3000/api/user/me -H 'Authorization: Bearer tttttt'`,
    response: { id: 1, name: 'pizza diner', email: 'user@example.com', roles: [{ role: 'diner' }] },
  },
  {
    method: 'PUT',
    path: '/api/user/:userId',
    requiresAuth: true,
    description: 'Update user',
    example: `curl -X PUT localhost:3000/api/user/1 -d '{"name":"pizza diner", "email":"user@example.com"}' -H 'Content-Type: application/json' -H 'Authorization: Bearer tttttt'`,
    response: { user: { id: 1, name: 'pizza diner', email: 'user@example.com', roles: [{ role: 'diner' }] }, token: 'tttttt' },
  },
  {
    method: 'GET',
    path: '/api/user?page=1&limit=10&name=*',
    requiresAuth: true,
    description: 'Gets a list of users',
    example: `curl -X GET localhost:3000/api/user -H 'Authorization: Bearer tttttt'`,
    response: {
      users: [
        {
          id: 1,
          name: 'pizza diner',
          email: 'user@example.com',
          roles: [{ role: 'diner' }],
        },
      ],
      more: true,
    },
  },
  {
    method: 'DELETE',
    path: '/api/user/:userId',
    requiresAuth: true,
    description: 'Deletes a user',
    example: `curl -X DELETE localhost:3000/api/user/1 -H 'Authorization: Bearer tttttt'`,
    response: { message: 'user deleted' },
  },
];

userRouter.get(
  '/me',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    res.json({ id: req.user.id, name: req.user.name, email: req.user.email, roles: req.user.roles });
  })
);

userRouter.put(
  '/:userId',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    const { name, email, password, currentPassword } = req.body ?? {};
    const userId = positiveId(req.params.userId);
    const user = req.user;
    if (!userId) {
      return res.status(400).json({ message: 'invalid user id' });
    }
    if (user.id !== userId && !user.isRole(Role.Admin)) {
      return res.status(403).json({ message: 'unauthorized' });
    }

    const isSelf = user.id === userId;
    const emailChanged = Boolean(email) && normalizeEmail(email) !== normalizeEmail(user.email);
    if (password) {
      const passwordError = validatePassword(password);
      if (passwordError) {
        return res.status(400).json({ message: passwordError });
      }
    }
    if (isSelf && (password || emailChanged)) {
      if (!currentPassword) {
        return res.status(400).json({ message: 'current password is required' });
      }
      try {
        await DB.getUser(user.email, currentPassword);
      } catch {
        return res.status(401).json({ message: 'invalid email or password' });
      }
    }

    const updatedUser = await DB.updateUser(userId, name, email, password);
    if (!isSelf) {
      return res.json({ user: updatedUser });
    }
    const auth = await setAuth(updatedUser);
    res.json({ user: updatedUser, token: auth });
  })
);

userRouter.delete(
  '/:userId',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      return res.status(403).json({ message: 'unauthorized' });
    }

    const userId = positiveId(req.params.userId);
    if (!userId) {
      return res.status(400).json({ message: 'invalid user id' });
    }

    await DB.deleteUser(userId);
    res.json({ message: 'user deleted' });
  })
);

userRouter.get(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      return res.status(403).json({ message: 'unauthorized' });
    }

    res.json(await DB.getUsers(req.query.page, req.query.limit, req.query.name));
  })
);

module.exports = userRouter;
