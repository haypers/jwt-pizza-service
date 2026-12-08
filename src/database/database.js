const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const config = require('../config.js');
const { StatusCodeError } = require('../endpointHelper.js');
const { Role } = require('../model/model.js');
const dbModel = require('./dbModel.js');
const logger = require('../logger.js');
const { pageLimit, normalizeEmail, BCRYPT_COST, MAX_ORDER_ITEMS } = require('../security.js');

// Cost 12 dummy so missing-user compares take the same time as real hashes.
const DUMMY_PASSWORD_HASH = '$2b$12$2e/L6CKF28R5EO7ZlLBtnODhtbieIDqQLFsDODCgfAd1y8eomlVFG';
const ID_LOOKUP = {
  menu: new Set(['id']),
  franchise: new Set(['id', 'name']),
};
class DB {
  constructor() {
    this.initialized = this.initializeDatabase();
  }

  async getMenu() {
    const connection = await this.getConnection();
    try {
      const rows = await this.query(connection, `SELECT * FROM menu`);
      return rows;
    } finally {
      this.releaseConnection(connection);
    }
  }

  async addMenuItem(item) {
    const connection = await this.getConnection();
    try {
      const addResult = await this.query(connection, `INSERT INTO menu (title, description, image, price) VALUES (?, ?, ?, ?)`, [item.title, item.description, item.image, item.price]);
      return { ...item, id: addResult.insertId };
    } finally {
      this.releaseConnection(connection);
    }
  }

  async addUser(user) {
    const connection = await this.getConnection();
    try {
      const email = normalizeEmail(user.email);
      const existing = await this.query(connection, `SELECT id FROM user WHERE email=?`, [email]);
      if (existing.length > 0) {
        throw new StatusCodeError('email already registered', 409);
      }

      const hashedPassword = await bcrypt.hash(user.password, BCRYPT_COST);

      const userResult = await this.query(connection, `INSERT INTO user (name, email, password) VALUES (?, ?, ?)`, [user.name, email, hashedPassword]);
      const userId = userResult.insertId;
      for (const role of user.roles) {
        switch (role.role) {
          case Role.Franchisee: {
            const franchiseId = await this.getID(connection, 'name', role.object, 'franchise');
            await this.query(connection, `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`, [userId, role.role, franchiseId]);
            break;
          }
          default: {
            await this.query(connection, `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`, [userId, role.role, 0]);
            break;
          }
        }
      }
      return { ...user, id: userId, email, password: undefined };
    } catch (err) {
      if (err?.code === 'ER_DUP_ENTRY') {
        throw new StatusCodeError('email already registered', 409);
      }
      throw err;
    } finally {
      this.releaseConnection(connection);
    }
  }

  async getUser(email, password) {
    const connection = await this.getConnection();
    try {
      const userResult = await this.query(connection, `SELECT * FROM user WHERE email=?`, [normalizeEmail(email)]);
      const user = userResult[0];
      const hash = user?.password ?? DUMMY_PASSWORD_HASH;
      const matches = Boolean(password) && (await bcrypt.compare(password, hash));
      if (!user || !matches) {
        throw new StatusCodeError('unknown user', 404);
      }

      return this.withRoles(connection, user);
    } finally {
      this.releaseConnection(connection);
    }
  }

  async getUserById(userId) {
    const connection = await this.getConnection();
    try {
      const userResult = await this.query(connection, `SELECT * FROM user WHERE id=?`, [userId]);
      const user = userResult[0];
      if (!user) {
        throw new StatusCodeError('unknown user', 404);
      }
      return this.withRoles(connection, user);
    } finally {
      this.releaseConnection(connection);
    }
  }

  async withRoles(connection, user) {
    const roleResult = await this.query(connection, `SELECT * FROM userRole WHERE userId=?`, [user.id]);
    const roles = roleResult.map((r) => {
      return { objectId: r.objectId || undefined, role: r.role };
    });
    return { ...user, roles: roles, password: undefined };
  }

  async updateUser(userId, name, email, password) {
    const connection = await this.getConnection();
    try {
      const assignments = [];
      const params = [];
      if (password) {
        assignments.push('password=?');
        params.push(await bcrypt.hash(password, BCRYPT_COST));
      }
      if (email) {
        assignments.push('email=?');
        params.push(normalizeEmail(email));
      }
      if (name) {
        assignments.push('name=?');
        params.push(name);
      }
      if (assignments.length > 0) {
        params.push(userId);
        await this.query(connection, `UPDATE user SET ${assignments.join(', ')} WHERE id=?`, params);
      }
      if (password) {
        await this.query(connection, `DELETE FROM auth WHERE userId=?`, [userId]);
      }
    } catch (err) {
      if (err?.code === 'ER_DUP_ENTRY') {
        throw new StatusCodeError('email already registered', 409);
      }
      throw err;
    } finally {
      this.releaseConnection(connection);
    }
    return this.getUserById(userId);
  }

  async getUsers(page = 1, limit = 10, nameFilter = '*') {
    const connection = await this.getConnection();
    const { page: pageNumber, limit: limitNumber } = pageLimit(page, limit);
    const offset = this.getOffset(pageNumber, limitNumber);
    const filter = String(nameFilter ?? '*').replace(/\*/g, '%');

    try {
      let users = await this.query(connection, `SELECT id, name, email FROM user WHERE name LIKE ? LIMIT ${limitNumber + 1} OFFSET ${offset}`, [filter]);

      const more = users.length > limitNumber;
      if (more) {
        users = users.slice(0, limitNumber);
      }

      for (const user of users) {
        const roleResult = await this.query(connection, `SELECT * FROM userRole WHERE userId=?`, [user.id]);
        user.roles = roleResult.map((role) => {
          return { objectId: role.objectId || undefined, role: role.role };
        });
      }

      return { users, more };
    } finally {
      this.releaseConnection(connection);
    }
  }

  async deleteUser(userId) {
    const connection = await this.getConnection();
    try {
      await this.query(connection, `DELETE FROM auth WHERE userId=?`, [userId]);
      await this.query(connection, `DELETE FROM userRole WHERE userId=?`, [userId]);
      await this.query(connection, `DELETE FROM user WHERE id=?`, [userId]);
    } finally {
      this.releaseConnection(connection);
    }
  }

  async loginUser(userId, token) {
    token = this.getTokenSignature(token);
    const connection = await this.getConnection();
    try {
      await this.query(connection, `INSERT INTO auth (token, userId) VALUES (?, ?) ON DUPLICATE KEY UPDATE token=token`, [token, userId]);
    } finally {
      this.releaseConnection(connection);
    }
  }

  async isLoggedIn(token) {
    token = this.getTokenSignature(token);
    const connection = await this.getConnection();
    try {
      const authResult = await this.query(connection, `SELECT userId FROM auth WHERE token=?`, [token]);
      return authResult.length > 0;
    } finally {
      this.releaseConnection(connection);
    }
  }

  async logoutUser(token) {
    token = this.getTokenSignature(token);
    const connection = await this.getConnection();
    try {
      await this.query(connection, `DELETE FROM auth WHERE token=?`, [token]);
    } finally {
      this.releaseConnection(connection);
    }
  }

  async getOrders(user, page = 1) {
    const connection = await this.getConnection();
    try {
      const { page: pageNumber } = pageLimit(page, config.db.listPerPage);
      const offset = this.getOffset(pageNumber, config.db.listPerPage);
      const orders = await this.query(connection, `SELECT id, franchiseId, storeId, date FROM dinerOrder WHERE dinerId=? LIMIT ${offset},${config.db.listPerPage}`, [user.id]);
      for (const order of orders) {
        let items = await this.query(connection, `SELECT id, menuId, description, price FROM orderItem WHERE orderId=?`, [order.id]);
        order.items = items;
      }
      return { dinerId: user.id, orders: orders, page };
    } finally {
      this.releaseConnection(connection);
    }
  }

  async addDinerOrder(user, order) {
    const connection = await this.getConnection();
    try {
      const items = Array.isArray(order.items) ? order.items : [];
      if (items.length === 0) {
        throw new StatusCodeError('order requires items', 400);
      }
      if (items.length > MAX_ORDER_ITEMS) {
        throw new StatusCodeError('order has too many items', 400);
      }

      const franchiseId = Number(order.franchiseId);
      const storeId = Number(order.storeId);
      if (!Number.isInteger(franchiseId) || franchiseId < 1 || !Number.isInteger(storeId) || storeId < 1) {
        throw new StatusCodeError('unknown store', 400);
      }
      const storeRows = await this.query(connection, `SELECT id FROM store WHERE id=? AND franchiseId=?`, [storeId, franchiseId]);
      if (storeRows.length === 0) {
        throw new StatusCodeError('unknown store', 400);
      }

      const orderResult = await this.query(connection, `INSERT INTO dinerOrder (dinerId, franchiseId, storeId, date) VALUES (?, ?, ?, now())`, [user.id, franchiseId, storeId]);
      const orderId = orderResult.insertId;
      const pricedItems = [];
      for (const item of items) {
        const menuRows = await this.query(connection, `SELECT id, description, price FROM menu WHERE id=?`, [item.menuId]);
        if (menuRows.length === 0) {
          throw new StatusCodeError('unknown menu item', 400);
        }
        const menuItem = menuRows[0];
        const price = Number(menuItem.price);
        const description = menuItem.description;
        await this.query(connection, `INSERT INTO orderItem (orderId, menuId, description, price) VALUES (?, ?, ?, ?)`, [orderId, menuItem.id, description, price]);
        pricedItems.push({ menuId: menuItem.id, description, price });
      }
      return { ...order, items: pricedItems, id: orderId };
    } finally {
      this.releaseConnection(connection);
    }
  }

  async createFranchise(franchise) {
    const connection = await this.getConnection();
    try {
      for (const admin of franchise.admins) {
        const adminUser = await this.query(connection, `SELECT id, name FROM user WHERE email=?`, [admin.email]);
        if (adminUser.length == 0) {
          throw new StatusCodeError(`unknown user for franchise admin ${admin.email} provided`, 404);
        }
        admin.id = adminUser[0].id;
        admin.name = adminUser[0].name;
      }

      const franchiseResult = await this.query(connection, `INSERT INTO franchise (name) VALUES (?)`, [franchise.name]);
      franchise.id = franchiseResult.insertId;

      for (const admin of franchise.admins) {
        await this.query(connection, `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`, [admin.id, Role.Franchisee, franchise.id]);
      }

      return franchise;
    } finally {
      this.releaseConnection(connection);
    }
  }

  async deleteFranchise(franchiseId) {
    const connection = await this.getConnection();
    try {
      await connection.beginTransaction();
      try {
        await this.query(connection, `DELETE FROM store WHERE franchiseId=?`, [franchiseId]);
        await this.query(connection, `DELETE FROM userRole WHERE objectId=? AND role=?`, [franchiseId, Role.Franchisee]);
        await this.query(connection, `DELETE FROM franchise WHERE id=?`, [franchiseId]);
        await connection.commit();
      } catch {
        await connection.rollback();
        throw new StatusCodeError('unable to delete franchise', 500);
      }
    } finally {
      this.releaseConnection(connection);
    }
  }

  async getFranchises(authUser, page = 0, limit = 10, nameFilter = '*') {
    const connection = await this.getConnection();
    const { page: pageNumber, limit: limitNumber } = pageLimit(page, limit, { defaultPage: 0, minPage: 0 });
    const offset = pageNumber * limitNumber;
    nameFilter = String(nameFilter ?? '*').replace(/\*/g, '%');

    try {
      let franchises = await this.query(connection, `SELECT id, name FROM franchise WHERE name LIKE ? LIMIT ${limitNumber + 1} OFFSET ${offset}`, [nameFilter]);

      const more = franchises.length > limitNumber;
      if (more) {
        franchises = franchises.slice(0, limitNumber);
      }

      for (const franchise of franchises) {
        if (authUser?.isRole(Role.Admin)) {
          await this.getFranchise(franchise);
        } else {
          franchise.stores = await this.query(connection, `SELECT id, name FROM store WHERE franchiseId=?`, [franchise.id]);
        }
      }
      return [franchises, more];
    } finally {
      this.releaseConnection(connection);
    }
  }

  async getUserFranchises(userId) {
    const connection = await this.getConnection();
    try {
      let franchiseIds = await this.query(connection, `SELECT objectId FROM userRole WHERE role='franchisee' AND userId=?`, [userId]);
      if (franchiseIds.length === 0) {
        return [];
      }

      franchiseIds = franchiseIds.map((v) => Number(v.objectId)).filter((id) => Number.isFinite(id));
      if (franchiseIds.length === 0) {
        return [];
      }
      const placeholders = franchiseIds.map(() => '?').join(',');
      const franchises = await this.query(connection, `SELECT id, name FROM franchise WHERE id IN (${placeholders})`, franchiseIds);
      for (const franchise of franchises) {
        await this.getFranchise(franchise);
      }
      return franchises;
    } finally {
      this.releaseConnection(connection);
    }
  }

  async getFranchise(franchise) {
    const connection = await this.getConnection();
    try {
      franchise.admins = await this.query(connection, `SELECT u.id, u.name, u.email FROM userRole AS ur JOIN user AS u ON u.id=ur.userId WHERE ur.objectId=? AND ur.role='franchisee'`, [franchise.id]);

      franchise.stores = await this.query(connection, `SELECT s.id, s.name, COALESCE(SUM(oi.price), 0) AS totalRevenue FROM dinerOrder AS do JOIN orderItem AS oi ON do.id=oi.orderId RIGHT JOIN store AS s ON s.id=do.storeId WHERE s.franchiseId=? GROUP BY s.id`, [franchise.id]);

      return franchise;
    } finally {
      this.releaseConnection(connection);
    }
  }

  async createStore(franchiseId, store) {
    const connection = await this.getConnection();
    try {
      const insertResult = await this.query(connection, `INSERT INTO store (franchiseId, name) VALUES (?, ?)`, [franchiseId, store.name]);
      return { id: insertResult.insertId, franchiseId, name: store.name };
    } finally {
      this.releaseConnection(connection);
    }
  }

  async deleteStore(franchiseId, storeId) {
    const connection = await this.getConnection();
    try {
      await this.query(connection, `DELETE FROM store WHERE franchiseId=? AND id=?`, [franchiseId, storeId]);
    } finally {
      this.releaseConnection(connection);
    }
  }

  getOffset(currentPage = 1, listPerPage) {
    const page = Number(currentPage);
    const size = Number(listPerPage);
    if (!Number.isFinite(page) || !Number.isFinite(size)) {
      return 0;
    }
    return Math.max(0, (page - 1) * size);
  }

  getTokenSignature(token) {
    const parts = token.split('.');
    if (parts.length > 2) {
      return parts[2];
    }
    return '';
  }

  async query(connection, sql, params) {
    logger.dbLogger(sql, params);
    const [results] = await connection.execute(sql, params);
    return results;
  }

  async getID(connection, key, value, table) {
    if (!ID_LOOKUP[table]?.has(key)) {
      throw new Error('No ID found');
    }
    const [rows] = await connection.execute(`SELECT id FROM ${table} WHERE ${key}=?`, [value]);
    if (rows.length > 0) {
      return rows[0].id;
    }
    throw new Error('No ID found');
  }

  releaseConnection(connection) {
    if (!connection) {
      return;
    }
    // mysql2/promise always defines Connection.release(), but it only works for
    // pooled connections whose inner core connection also has release().
    const inner = connection.connection;
    if (typeof connection.release === 'function' && inner && typeof inner.release === 'function') {
      connection.release();
      return;
    }
    if (typeof connection.end === 'function') {
      connection.end();
    }
  }

  async getConnection() {
    await this.initialized;
    if (this.pool) {
      return this.pool.getConnection();
    }
    return this._getConnection();
  }

  async _getConnection(setUse = true) {
    const connection = await mysql.createConnection({
      host: config.db.connection.host,
      user: config.db.connection.user,
      password: config.db.connection.password,
      connectTimeout: config.db.connection.connectTimeout,
      decimalNumbers: true,
    });
    if (setUse) {
      await connection.query(`USE ${config.db.connection.database}`);
    }
    return connection;
  }

  async initializeDatabase() {
    try {
      const connection = await this._getConnection(false);
      try {
        const dbExists = await this.checkDatabaseExists(connection);
        console.log(dbExists ? 'Database exists' : 'Database does not exist, creating it');

        await connection.query(`CREATE DATABASE IF NOT EXISTS ${config.db.connection.database}`);
        await connection.query(`USE ${config.db.connection.database}`);

        if (!dbExists) {
          console.log('Successfully created database');
        }

        for (const statement of dbModel.tableCreateStatements) {
          await connection.query(statement);
        }

        if (!dbExists && config.seedDefaultAdmin !== false) {
          const defaultAdmin = { name: '常用名字', email: 'a@jwt.com', password: 'admin', roles: [{ role: Role.Admin }] };
          this.addUser(defaultAdmin);
        }
      } finally {
        this.releaseConnection(connection);
      }

      if (typeof mysql.createPool === 'function') {
        this.pool = mysql.createPool({
          host: config.db.connection.host,
          user: config.db.connection.user,
          password: config.db.connection.password,
          database: config.db.connection.database,
          connectTimeout: config.db.connection.connectTimeout,
          decimalNumbers: true,
          waitForConnections: true,
          connectionLimit: 10,
          queueLimit: 50,
        });
      }
    } catch (err) {
      console.error(JSON.stringify({ message: 'Error initializing database', exception: err.message, host: config.db.connection.host }));
    }
  }

  async checkDatabaseExists(connection) {
    const [rows] = await connection.execute(`SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?`, [config.db.connection.database]);
    return rows.length > 0;
  }
}

const db = new DB();
module.exports = { Role, DB: db };
