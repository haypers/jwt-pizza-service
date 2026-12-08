const express = require('express');
const { DB, Role } = require('../database/database.js');
const { authRouter } = require('./authRouter.js');
const { StatusCodeError, asyncHandler } = require('../endpointHelper.js');
const { positiveId } = require('../security.js');

const franchiseRouter = express.Router();

franchiseRouter.docs = [
  {
    method: 'GET',
    path: '/api/franchise?page=0&limit=10&name=*',
    description: 'List all the franchises',
    example: `curl localhost:3000/api/franchise&page=0&limit=10&name=pizzaPocket`,
    response: { franchises: [{ id: 1, name: 'pizzaPocket', admins: [{ id: 4, name: 'pizza franchisee', email: 'user@example.com' }], stores: [{ id: 1, name: 'SLC', totalRevenue: 0 }] }], more: true },
  },
  {
    method: 'GET',
    path: '/api/franchise/:userId',
    requiresAuth: true,
    description: `List a user's franchises`,
    example: `curl localhost:3000/api/franchise/4  -H 'Authorization: Bearer tttttt'`,
    response: [{ id: 2, name: 'pizzaPocket', admins: [{ id: 4, name: 'pizza franchisee', email: 'user@example.com' }], stores: [{ id: 4, name: 'SLC', totalRevenue: 0 }] }],
  },
  {
    method: 'POST',
    path: '/api/franchise',
    requiresAuth: true,
    description: 'Create a new franchise',
    example: `curl -X POST localhost:3000/api/franchise -H 'Content-Type: application/json' -H 'Authorization: Bearer tttttt' -d '{"name": "pizzaPocket", "admins": [{"email": "user@example.com"}]}'`,
    response: { name: 'pizzaPocket', admins: [{ email: 'user@example.com', id: 4, name: 'pizza franchisee' }], id: 1 },
  },
  {
    method: 'DELETE',
    path: '/api/franchise/:franchiseId',
    requiresAuth: true,
    description: `Delete a franchise`,
    example: `curl -X DELETE localhost:3000/api/franchise/1 -H 'Authorization: Bearer tttttt'`,
    response: { message: 'franchise deleted' },
  },
  {
    method: 'POST',
    path: '/api/franchise/:franchiseId/store',
    requiresAuth: true,
    description: 'Create a new franchise store',
    example: `curl -X POST localhost:3000/api/franchise/1/store -H 'Content-Type: application/json' -d '{"franchiseId": 1, "name":"SLC"}' -H 'Authorization: Bearer tttttt'`,
    response: { id: 1, name: 'SLC', totalRevenue: 0 },
  },
  {
    method: 'DELETE',
    path: '/api/franchise/:franchiseId/store/:storeId',
    requiresAuth: true,
    description: `Delete a store`,
    example: `curl -X DELETE localhost:3000/api/franchise/1/store/1  -H 'Authorization: Bearer tttttt'`,
    response: { message: 'store deleted' },
  },
];

function canManageFranchise(user, franchise) {
  const admins = Array.isArray(franchise?.admins) ? franchise.admins : [];
  return user.isRole(Role.Admin) || admins.some((admin) => admin.id === user.id);
}

franchiseRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const [franchises, more] = await DB.getFranchises(req.user, req.query.page, req.query.limit, req.query.name);
    res.json({ franchises, more });
  })
);

franchiseRouter.get(
  '/:userId',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    const userId = positiveId(req.params.userId);
    if (!userId) {
      throw new StatusCodeError('unauthorized', 403);
    }
    if (req.user.id !== userId && !req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unauthorized', 403);
    }

    res.json(await DB.getUserFranchises(userId));
  })
);

franchiseRouter.post(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unable to create a franchise', 403);
    }

    const franchise = req.body ?? {};
    if (typeof franchise.name !== 'string' || !franchise.name.trim()) {
      throw new StatusCodeError('franchise name is required', 400);
    }
    if (!Array.isArray(franchise.admins) || franchise.admins.length === 0) {
      throw new StatusCodeError('franchise admins are required', 400);
    }

    res.send(await DB.createFranchise({ name: franchise.name.trim(), admins: franchise.admins }));
  })
);

franchiseRouter.delete(
  '/:franchiseId',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unable to delete a franchise', 403);
    }

    const franchiseId = positiveId(req.params.franchiseId);
    if (!franchiseId) {
      throw new StatusCodeError('unable to delete a franchise', 400);
    }
    await DB.deleteFranchise(franchiseId);
    res.json({ message: 'franchise deleted' });
  })
);

franchiseRouter.post(
  '/:franchiseId/store',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    const franchiseId = positiveId(req.params.franchiseId);
    if (!franchiseId) {
      throw new StatusCodeError('unable to create a store', 403);
    }
    const franchise = await DB.getFranchise({ id: franchiseId });
    if (!franchise || !canManageFranchise(req.user, franchise)) {
      throw new StatusCodeError('unable to create a store', 403);
    }

    const storeName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!storeName) {
      throw new StatusCodeError('store name is required', 400);
    }

    res.send(await DB.createStore(franchise.id, { name: storeName }));
  })
);

franchiseRouter.delete(
  '/:franchiseId/store/:storeId',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    const franchiseId = positiveId(req.params.franchiseId);
    const storeId = positiveId(req.params.storeId);
    if (!franchiseId || !storeId) {
      throw new StatusCodeError('unable to delete a store', 403);
    }
    const franchise = await DB.getFranchise({ id: franchiseId });
    if (!franchise || !canManageFranchise(req.user, franchise)) {
      throw new StatusCodeError('unable to delete a store', 403);
    }

    await DB.deleteStore(franchiseId, storeId);
    res.json({ message: 'store deleted' });
  })
);

module.exports = franchiseRouter;
