const express = require('express');
const config = require('../config.js');
const { Role, DB } = require('../database/database.js');
const { authRouter } = require('./authRouter.js');
const { asyncHandler, StatusCodeError } = require('../endpointHelper.js');
const metrics = require('../metrics.js');
const logger = require('../logger.js');
const security = require('../security.js');
const { orderRateLimit, validateMenuItem, MAX_ORDER_ITEMS } = security;

const orderRouter = express.Router();

orderRouter.docs = [
  {
    method: 'GET',
    path: '/api/order/menu',
    description: 'Get the pizza menu',
    example: `curl localhost:3000/api/order/menu`,
    response: [{ id: 1, title: 'Veggie', image: 'pizza1.png', price: 0.0038, description: 'A garden of delight' }],
  },
  {
    method: 'PUT',
    path: '/api/order/menu',
    requiresAuth: true,
    description: 'Add an item to the menu',
    example: `curl -X PUT localhost:3000/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Student", "description": "No topping, no sauce, just carbs", "image":"pizza9.png", "price": 0.0001 }'  -H 'Authorization: Bearer tttttt'`,
    response: [{ id: 1, title: 'Student', description: 'No topping, no sauce, just carbs', image: 'pizza9.png', price: 0.0001 }],
  },
  {
    method: 'GET',
    path: '/api/order',
    requiresAuth: true,
    description: 'Get the orders for the authenticated user',
    example: `curl -X GET localhost:3000/api/order  -H 'Authorization: Bearer tttttt'`,
    response: { dinerId: 4, orders: [{ id: 1, franchiseId: 1, storeId: 1, date: '2024-06-05T05:14:40.000Z', items: [{ id: 1, menuId: 1, description: 'Veggie', price: 0.05 }] }], page: 1 },
  },
  {
    method: 'POST',
    path: '/api/order',
    requiresAuth: true,
    description: 'Create a order for the authenticated user',
    example: `curl -X POST localhost:3000/api/order -H 'Content-Type: application/json' -d '{"franchiseId": 1, "storeId":1, "items":[{ "menuId": 1, "description": "Veggie", "price": 0.05 }]}'  -H 'Authorization: Bearer tttttt'`,
    response: { order: { franchiseId: 1, storeId: 1, items: [{ menuId: 1, description: 'Veggie', price: 0.05 }], id: 1 }, jwt: '1111111111' },
  },
  {
    method: 'PUT',
    path: '/api/order/chaos/:state',
    requiresAuth: true,
    description: 'Enable or disable chaos testing (admin only). When enabled, about half of order creations fail with a 500',
    example: `curl -X PUT localhost:3000/api/order/chaos/true -H 'Authorization: Bearer tttttt'`,
    response: { chaos: true },
  },
];

orderRouter.get(
  '/menu',
  asyncHandler(async (req, res) => {
    res.send(await DB.getMenu());
  })
);

orderRouter.put(
  '/menu',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unable to add menu item', 403);
    }

    const menuError = validateMenuItem(req.body);
    if (menuError) {
      throw new StatusCodeError(menuError, 400);
    }

    const addMenuItemReq = {
      title: req.body.title.trim(),
      description: req.body.description.trim(),
      image: req.body.image.trim(),
      price: Number(req.body.price),
    };
    await DB.addMenuItem(addMenuItemReq);
    res.send(await DB.getMenu());
  })
);

orderRouter.get(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    res.json(await DB.getOrders(req.user, req.query.page));
  })
);

let enableChaos = false;
orderRouter.put(
  '/chaos/:state',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unauthorized', 403);
    }
    if (!security.chaosAllowed()) {
      throw new StatusCodeError('unauthorized', 403);
    }
    enableChaos = req.params.state === 'true';
    res.json({ chaos: enableChaos });
  })
);

orderRouter.post('/', (req, res, next) => {
  if (enableChaos && Math.random() < 0.5) {
    throw new StatusCodeError('Chaos monkey', 500);
  }
  next();
});

orderRouter.post(
  '/',
  authRouter.authenticateToken,
  orderRateLimit,
  asyncHandler(async (req, res) => {
    const orderReq = req.body ?? {};
    const items = Array.isArray(orderReq.items) ? orderReq.items : [];
    if (items.length > MAX_ORDER_ITEMS) {
      throw new StatusCodeError('order has too many items', 400);
    }
    const order = await DB.addDinerOrder(req.user, orderReq);
    const pricedItems = order.items ?? [];
    const price = pricedItems.reduce((total, item) => total + Number(item.price || 0), 0);
    const start = Date.now();
    const factoryReqBody = { diner: { id: req.user.id, name: req.user.name, email: req.user.email }, order };
    let r;
    let j;
    try {
      r = await fetch(`${config.factory.url}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${config.factory.apiKey}` },
        body: JSON.stringify(factoryReqBody),
      });
      j = await r.json();
    } catch (err) {
      const statusCode = err.statusCode ?? 500;
      metrics.pizzaPurchase(false, Date.now() - start, pricedItems.length, price);
      logger.factoryLogger(factoryReqBody, { error: err.message }, statusCode);
      throw err;
    }
    metrics.pizzaPurchase(r.ok, Date.now() - start, pricedItems.length, price);
    logger.factoryLogger(factoryReqBody, j, r.status);
    if (r.ok) {
      res.send({ order, followLinkToEndChaos: j.reportUrl, jwt: j.jwt });
    } else {
      res.status(500).send({ message: 'Failed to fulfill order at factory', followLinkToEndChaos: j.reportUrl });
    }
  })
);

module.exports = orderRouter;
