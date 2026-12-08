const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const config = require('../src/config.js');

jest.mock('../src/database/database.js', () => ({
  Role: { Diner: 'diner', Franchisee: 'franchisee', Admin: 'admin' },
  DB: {
    addUser: jest.fn(),
    getUser: jest.fn(),
    updateUser: jest.fn(),
    getUsers: jest.fn(),
    deleteUser: jest.fn(),
    loginUser: jest.fn(),
    logoutUser: jest.fn(),
    isLoggedIn: jest.fn(),
    getUserById: jest.fn(),
  },
}));

const { DB } = require('../src/database/database.js');
const { setAuthUser } = require('../src/routes/authRouter.js');
const userRouter = require('../src/routes/userRouter.js');

const diner = {
  id: 2,
  name: 'pizza diner',
  email: 'd@jwt.com',
  roles: [{ role: 'diner' }],
};

const admin = {
  id: 1,
  name: '常用名字',
  email: 'a@jwt.com',
  roles: [{ role: 'admin' }],
};

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(setAuthUser);
  app.use('/api/user', userRouter);
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode ?? 500).json({ message: err.message });
  });
  return app;
}

function signUser(user) {
  return jwt.sign(user, config.jwtSecret);
}

function bearer(token) {
  return { Authorization: `Bearer ${token}` };
}

function tokenPayload(user) {
  return { ...user, iat: expect.any(Number), exp: expect.any(Number) };
}

function expectNoUserDbAccess() {
  expect(DB.addUser).not.toHaveBeenCalled();
  expect(DB.getUser).not.toHaveBeenCalled();
  expect(DB.updateUser).not.toHaveBeenCalled();
  expect(DB.getUsers).not.toHaveBeenCalled();
  expect(DB.deleteUser).not.toHaveBeenCalled();
  expect(DB.loginUser).not.toHaveBeenCalled();
  expect(DB.logoutUser).not.toHaveBeenCalled();
}

describe('userRouter', () => {
  let app;

  beforeEach(() => {
    DB.addUser.mockReset();
    DB.getUser.mockReset();
    DB.updateUser.mockReset();
    DB.getUsers.mockReset();
    DB.deleteUser.mockReset();
    DB.loginUser.mockReset();
    DB.logoutUser.mockReset();
    DB.isLoggedIn.mockReset();
    DB.getUserById.mockReset();
    DB.getUser.mockReset();
    DB.getUserById.mockImplementation(async (id) => {
      if (id === diner.id) {
        return diner;
      }
      if (id === admin.id) {
        return admin;
      }
      const err = new Error('unknown user');
      err.statusCode = 404;
      throw err;
    });
    DB.logoutUser.mockResolvedValue(undefined);
    app = createApp();
  });

  describe('GET /api/user/me', () => {
    test('returns 401 unauthorized when no token is sent', async () => {
      const response = await request(app).get('/api/user/me');

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.isLoggedIn).not.toHaveBeenCalled();
      expectNoUserDbAccess();
    });

    test('returns 401 when the token is not a logged-in session', async () => {
      DB.isLoggedIn.mockResolvedValue(false);
      const token = signUser(diner);

      const response = await request(app).get('/api/user/me').set(bearer(token));

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.isLoggedIn).toHaveBeenCalledWith(token);
      expectNoUserDbAccess();
    });

    test('returns the authenticated user identity from a valid logged-in token', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(diner);

      const response = await request(app).get('/api/user/me').set(bearer(token));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ id: diner.id, name: diner.name, email: diner.email, roles: diner.roles });
      expect(DB.isLoggedIn).toHaveBeenCalledTimes(1);
      expect(DB.isLoggedIn).toHaveBeenCalledWith(token);
      expect(DB.getUserById).toHaveBeenCalledWith(diner.id);
    });
  });

  describe('PUT /api/user/:userId', () => {
    test('returns 401 and does not call updateUser when no token is sent', async () => {
      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .send({ name: 'updated diner', email: 'updated@jwt.com', password: 'new-secret' });

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.isLoggedIn).not.toHaveBeenCalled();
      expect(DB.updateUser).not.toHaveBeenCalled();
      expect(DB.loginUser).not.toHaveBeenCalled();
    });

    test('returns 401 and does not call updateUser when the session is logged out', async () => {
      DB.isLoggedIn.mockResolvedValue(false);
      const token = signUser(diner);

      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .set(bearer(token))
        .send({ name: 'updated diner', email: 'updated@jwt.com', password: 'new-secret' });

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.isLoggedIn).toHaveBeenCalledWith(token);
      expect(DB.updateUser).not.toHaveBeenCalled();
      expect(DB.loginUser).not.toHaveBeenCalled();
    });

    test('updates the caller and signs the token for the user updateUser returns', async () => {
      const updatedUser = {
        id: 50,
        name: 'updated diner',
        email: 'updated@jwt.com',
        roles: [{ role: 'diner' }],
      };
      DB.isLoggedIn.mockResolvedValue(true);
      DB.getUser.mockResolvedValue(diner);
      DB.updateUser.mockResolvedValue(updatedUser);
      DB.loginUser.mockResolvedValue(undefined);
      const token = signUser(diner);
      const body = {
        name: 'updated diner',
        email: 'updated@jwt.com',
        password: 'correct-horse',
        currentPassword: 'old-password-1',
      };

      const response = await request(app).put(`/api/user/${diner.id}`).set(bearer(token)).send(body);

      expect(response.status).toBe(200);
      expect(response.body.user).toEqual(updatedUser);
      expect(DB.getUser).toHaveBeenCalledWith(diner.email, 'old-password-1');
      expect(DB.updateUser).toHaveBeenCalledTimes(1);
      expect(DB.updateUser).toHaveBeenCalledWith(diner.id, body.name, body.email, body.password);
      expect(DB.updateUser.mock.calls[0][0]).not.toBe(updatedUser.id);
      expect(jwt.verify(response.body.token, config.jwtSecret)).toEqual(tokenPayload(updatedUser));
      expect(DB.loginUser).toHaveBeenCalledTimes(1);
      expect(DB.loginUser).toHaveBeenCalledWith(updatedUser.id, response.body.token);
      expect(DB.loginUser.mock.calls[0][0]).not.toBe(diner.id);
    });

    test('does not issue a token when an admin updates another user', async () => {
      const updatedUser = {
        id: 77,
        name: 'renamed diner',
        email: 'renamed@jwt.com',
        roles: [{ role: 'diner' }],
      };
      DB.isLoggedIn.mockResolvedValue(true);
      DB.updateUser.mockResolvedValue(updatedUser);
      DB.loginUser.mockResolvedValue(undefined);
      const token = signUser(admin);
      const body = { name: 'renamed diner', email: 'renamed@jwt.com', password: 'correct-horse' };

      const response = await request(app).put(`/api/user/${diner.id}`).set(bearer(token)).send(body);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ user: updatedUser });
      expect(response.body.token).toBeUndefined();
      expect(DB.updateUser).toHaveBeenCalledTimes(1);
      expect(DB.updateUser).toHaveBeenCalledWith(diner.id, body.name, body.email, body.password);
      expect(DB.getUser).not.toHaveBeenCalled();
      expect(DB.loginUser).not.toHaveBeenCalled();
    });

    test('rejects a non-numeric user id', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(admin);

      const response = await request(app)
        .put('/api/user/abc')
        .set(bearer(token))
        .send({ name: 'renamed diner', email: 'renamed@jwt.com' });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ message: 'invalid user id' });
      expect(DB.updateUser).not.toHaveBeenCalled();
      expect(DB.loginUser).not.toHaveBeenCalled();
    });

    test('returns 400 when a non-admin sends a non-numeric user id', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(diner);

      const response = await request(app)
        .put('/api/user/abc')
        .set(bearer(token))
        .send({ name: 'nope', email: 'nope@jwt.com' });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ message: 'invalid user id' });
      expect(DB.updateUser).not.toHaveBeenCalled();
      expect(DB.loginUser).not.toHaveBeenCalled();
    });

    test.each([
      ['password is omitted', { name: 'kept name', email: 'd@jwt.com' }, 'kept name', 'd@jwt.com', undefined],
      ['name, email, and password are omitted', {}, undefined, undefined, undefined],
    ])(
      'does not require a password when %s and still sends those values to updateUser',
      async (_label, body, name, email, password) => {
        const updatedUser = {
          id: 50,
          name: 'from-db',
          email: 'from-db@jwt.com',
          roles: [{ role: 'diner' }],
        };
        DB.isLoggedIn.mockResolvedValue(true);
        DB.updateUser.mockResolvedValue(updatedUser);
        DB.loginUser.mockResolvedValue(undefined);
        const token = signUser(diner);

        const response = await request(app).put(`/api/user/${diner.id}`).set(bearer(token)).send(body);

        expect(response.status).toBe(200);
        expect(response.body.user).toEqual(updatedUser);
        expect(DB.updateUser).toHaveBeenCalledTimes(1);
        expect(DB.updateUser).toHaveBeenCalledWith(diner.id, name, email, password);
        expect(DB.loginUser).toHaveBeenCalledWith(updatedUser.id, response.body.token);
      }
    );

    test('requires the current password when the caller changes their password', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(diner);

      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .set(bearer(token))
        .send({ password: 'correct-horse' });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ message: 'current password is required' });
      expect(DB.updateUser).not.toHaveBeenCalled();
    });

    test('requires the current password when the caller changes their email', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(diner);

      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .set(bearer(token))
        .send({ email: 'new-diner@jwt.com' });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ message: 'current password is required' });
      expect(DB.getUser).not.toHaveBeenCalled();
      expect(DB.updateUser).not.toHaveBeenCalled();
    });

    test('updates email when the current password is correct', async () => {
      const updatedUser = {
        id: diner.id,
        name: diner.name,
        email: 'new-diner@jwt.com',
        roles: diner.roles,
      };
      DB.isLoggedIn.mockResolvedValue(true);
      DB.getUser.mockResolvedValue(diner);
      DB.updateUser.mockResolvedValue(updatedUser);
      DB.loginUser.mockResolvedValue(undefined);
      const token = signUser(diner);

      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .set(bearer(token))
        .send({ email: 'new-diner@jwt.com', currentPassword: 'old-password-1' });

      expect(response.status).toBe(200);
      expect(response.body.user).toEqual(updatedUser);
      expect(DB.getUser).toHaveBeenCalledWith(diner.email, 'old-password-1');
      expect(DB.updateUser).toHaveBeenCalledWith(diner.id, undefined, 'new-diner@jwt.com', undefined);
    });

    test('rejects a short password on update', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(diner);

      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .set(bearer(token))
        .send({ password: 'short', currentPassword: 'old-password-1' });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ message: 'password must be at least 12 characters' });
      expect(DB.updateUser).not.toHaveBeenCalled();
    });

    test('rejects an incorrect current password', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      DB.getUser.mockRejectedValue(new Error('unknown user'));
      const token = signUser(diner);

      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .set(bearer(token))
        .send({ password: 'correct-horse', currentPassword: 'wrong-password' });

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ message: 'invalid email or password' });
      expect(DB.updateUser).not.toHaveBeenCalled();
    });

    test('returns 403 unauthorized when a non-admin updates a different user', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(diner);
      const otherUserId = 99;

      const response = await request(app)
        .put(`/api/user/${otherUserId}`)
        .set(bearer(token))
        .send({ name: 'nope', email: 'nope@jwt.com', password: 'nope' });

      expect(response.status).toBe(403);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.updateUser).not.toHaveBeenCalled();
      expect(DB.loginUser).not.toHaveBeenCalled();
    });

    test('propagates status and message when DB.updateUser rejects', async () => {
      const dbError = new Error('email already used');
      dbError.statusCode = 409;
      DB.isLoggedIn.mockResolvedValue(true);
      DB.getUser.mockResolvedValue(diner);
      DB.updateUser.mockRejectedValue(dbError);
      const token = signUser(diner);

      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .set(bearer(token))
        .send({ name: diner.name, email: 'taken@jwt.com', currentPassword: 'old-password-1' });

      expect(response.status).toBe(409);
      expect(response.body).toEqual({ message: 'email already used' });
      expect(DB.updateUser).toHaveBeenCalledWith(diner.id, diner.name, 'taken@jwt.com', undefined);
      expect(DB.loginUser).not.toHaveBeenCalled();
    });

    test('uses 500 when a rejected update has no statusCode', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      DB.getUser.mockResolvedValue(diner);
      DB.updateUser.mockRejectedValue(new Error('connection lost'));
      const token = signUser(diner);

      const response = await request(app)
        .put(`/api/user/${diner.id}`)
        .set(bearer(token))
        .send({ name: 'n', email: 'e@jwt.com', currentPassword: 'old-password-1' });

      expect(response.status).toBe(500);
      expect(response.body).toEqual({ message: 'connection lost' });
      expect(DB.updateUser).toHaveBeenCalledWith(diner.id, 'n', 'e@jwt.com', undefined);
      expect(DB.loginUser).not.toHaveBeenCalled();
    });

    test('returns the loginUser error after updateUser has already succeeded', async () => {
      const updatedUser = {
        id: 50,
        name: 'updated diner',
        email: 'updated@jwt.com',
        roles: [{ role: 'diner' }],
      };
      const loginError = new Error('session store down');
      loginError.statusCode = 503;
      DB.isLoggedIn.mockResolvedValue(true);
      DB.updateUser.mockResolvedValue(updatedUser);
      DB.loginUser.mockRejectedValue(loginError);
      DB.getUser.mockResolvedValue(diner);
      const token = signUser(diner);
      const body = {
        name: 'updated diner',
        email: 'updated@jwt.com',
        password: 'correct-horse',
        currentPassword: 'old-password-1',
      };

      const response = await request(app).put(`/api/user/${diner.id}`).set(bearer(token)).send(body);

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ message: 'session store down' });
      expect(DB.updateUser).toHaveBeenCalledTimes(1);
      expect(DB.updateUser).toHaveBeenCalledWith(diner.id, body.name, body.email, body.password);
      expect(DB.loginUser).toHaveBeenCalledTimes(1);
      const [storedUserId, storedToken] = DB.loginUser.mock.calls[0];
      expect(storedUserId).toBe(updatedUser.id);
      expect(jwt.verify(storedToken, config.jwtSecret)).toEqual(tokenPayload(updatedUser));
      expect(DB.updateUser.mock.invocationCallOrder[0]).toBeLessThan(DB.loginUser.mock.invocationCallOrder[0]);
    });
  });

  describe('DELETE /api/user/:userId', () => {
    test('returns 401 unauthorized without auth and does not touch the database', async () => {
      const response = await request(app).delete('/api/user/2');

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.isLoggedIn).not.toHaveBeenCalled();
      expectNoUserDbAccess();
    });

    test('returns 403 when a diner deletes a user', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(diner);

      const response = await request(app).delete(`/api/user/${diner.id}`).set(bearer(token));

      expect(response.status).toBe(403);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.isLoggedIn).toHaveBeenCalledWith(token);
      expect(DB.deleteUser).not.toHaveBeenCalled();
    });

    test('rejects a non-numeric user id on delete', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(admin);

      const response = await request(app).delete('/api/user/abc').set(bearer(token));

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ message: 'invalid user id' });
      expect(DB.deleteUser).not.toHaveBeenCalled();
    });

    test('deletes the requested user for an admin', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      DB.deleteUser.mockResolvedValue(undefined);
      const token = signUser(admin);

      const response = await request(app).delete(`/api/user/${diner.id}`).set(bearer(token));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ message: 'user deleted' });
      expect(DB.deleteUser).toHaveBeenCalledTimes(1);
      expect(DB.deleteUser).toHaveBeenCalledWith(diner.id);
    });

    test('returns the deleteUser error status after the admin check', async () => {
      const dbError = new Error('user delete failed');
      dbError.statusCode = 503;
      DB.isLoggedIn.mockResolvedValue(true);
      DB.deleteUser.mockRejectedValue(dbError);
      const token = signUser(admin);

      const response = await request(app).delete(`/api/user/${diner.id}`).set(bearer(token));

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ message: 'user delete failed' });
      expect(DB.deleteUser).toHaveBeenCalledWith(diner.id);
    });
  });

  describe('GET /api/user', () => {
    test('returns 401 unauthorized without auth and does not touch the database', async () => {
      const response = await request(app).get('/api/user');

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.isLoggedIn).not.toHaveBeenCalled();
      expectNoUserDbAccess();
    });

    test('returns 403 when a diner lists users', async () => {
      DB.isLoggedIn.mockResolvedValue(true);
      const token = signUser(diner);

      const response = await request(app).get('/api/user?page=1&limit=10&name=*').set(bearer(token));

      expect(response.status).toBe(403);
      expect(response.body).toEqual({ message: 'unauthorized' });
      expect(DB.isLoggedIn).toHaveBeenCalledWith(token);
      expect(DB.getUsers).not.toHaveBeenCalled();
    });

    test('returns a page of users for an admin', async () => {
      const users = [
        { id: 3, name: 'Kai Chen', email: 'd@jwt.com', roles: [{ role: 'diner' }] },
        { id: 5, name: 'Buddy', email: 'b@jwt.com', roles: [{ role: 'admin' }] },
      ];
      DB.isLoggedIn.mockResolvedValue(true);
      DB.getUsers.mockResolvedValue({ users, more: true });
      const token = signUser(admin);

      const response = await request(app).get('/api/user?page=1&limit=10&name=*').set(bearer(token));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ users, more: true });
      expect(response.body.users.every((user) => !Object.hasOwn(user, 'password'))).toBe(true);
      expect(DB.getUsers).toHaveBeenCalledTimes(1);
      expect(DB.getUsers).toHaveBeenCalledWith('1', '10', '*');
    });

    test('returns the getUsers error status after the admin check', async () => {
      const dbError = new Error('user list failed');
      dbError.statusCode = 503;
      DB.isLoggedIn.mockResolvedValue(true);
      DB.getUsers.mockRejectedValue(dbError);
      const token = signUser(admin);

      const response = await request(app).get('/api/user').set(bearer(token));

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ message: 'user list failed' });
      expect(DB.getUsers).toHaveBeenCalledWith(undefined, undefined, undefined);
    });
  });
});
