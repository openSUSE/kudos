import assert from "node:assert/strict";
import test from "node:test";
import { mountNotificationsRoutes } from "./notifications.js";

function setup({
  user = { id: 7 },
  notifications = [],
  updateCount = 1,
  unreadCount = 0,
} = {}) {
  const routes = new Map();
  const calls = [];
  const prisma = {
    notification: {
      findMany: async (args) => { calls.push(["findMany", args]); return notifications; },
      updateMany: async (args) => { calls.push(["updateMany", args]); return { count: updateCount }; },
      count: async (args) => { calls.push(["count", args]); return unreadCount; },
    },
  };
  mountNotificationsRoutes({
    get: (path, handler) => routes.set("GET " + path, handler),
    patch: (path, handler) => routes.set("PATCH " + path, handler),
    post: (path, handler) => routes.set("POST " + path, handler),
  }, prisma);
  async function request(method, path, req = {}) {
    const response = { statusCode: 200, body: undefined,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
      send(body) { this.body = body; return this; },
    };
    await routes.get(method + " " + path)({ currentUser: user, params: {}, ...req }, response);
    return response;
  }
  return { calls, request };
}

test("history is scoped to the current user and ordered newest first", async () => {
  const rows = [{ id: 2 }, { id: 1 }];
  const { calls, request } = setup({ notifications: rows });
  const response = await request("GET", "/api/notifications");
  assert.deepEqual(response.body, rows);
  assert.deepEqual(calls[0], ["findMany", { where: { userId: 7 }, orderBy: { createdAt: "desc" } }]);
  assert.equal(calls.some(([name]) => name === "updateMany"), false);
});

test("unread polling does not mark notifications read", async () => {
  const { calls, request } = setup();
  await request("GET", "/api/notifications/unread");
  assert.deepEqual(calls[0], ["findMany", {
    where: { userId: 7, read: false }, orderBy: { createdAt: "desc" }, take: 10,
  }]);
  assert.equal(calls.some(([name]) => name === "updateMany"), false);
});

test("feed pages newest first and reports the total unread count", async () => {
  const rows = [{
    id: 12, userId: 7, message: "hello", type: "kudos", link: "/kudos",
    read: false, createdAt: new Date("2026-01-01T00:00:00Z"),
  }];
  const { calls, request } = setup({ notifications: rows, unreadCount: 4 });
  const response = await request("GET", "/api/notifications/feed", {
    query: { limit: "10", before: "20", unread: "true", type: "kudos" },
  });

  assert.deepEqual(calls[0], ["findMany", {
    where: { userId: 7, read: false, type: "kudos", id: { lt: 20 } },
    orderBy: { id: "desc" },
    take: 10,
  }]);
  assert.deepEqual(calls[1], ["count", { where: { userId: 7, read: false } }]);
  assert.equal(response.body.unreadCount, 4);
  assert.equal(response.body.items.length, 1);
  assert.equal(response.body.items[0].id, 12);
  assert.equal(response.body.items[0].userId, undefined);
  assert.equal(response.body.nextBefore, null);
});

test("feed exposes the next cursor when a full page comes back", async () => {
  const rows = [{ id: 9 }, { id: 8 }];
  const { request } = setup({ notifications: rows });
  const response = await request("GET", "/api/notifications/feed", {
    query: { limit: "2" },
  });
  assert.equal(response.body.nextBefore, 8);
});

test("feed clamps the limit to the supported range", async () => {
  for (const [input, expected] of [["999", 50], ["0", 1], ["nope", 10]]) {
    const { calls, request } = setup();
    await request("GET", "/api/notifications/feed", { query: { limit: input } });
    assert.equal(calls[0][1].take, expected);
  }
});

test("unread-count returns the scoped count", async () => {
  const { calls, request } = setup({ unreadCount: 6 });
  const response = await request("GET", "/api/notifications/unread-count");
  assert.deepEqual(calls[0], ["count", { where: { userId: 7, read: false } }]);
  assert.deepEqual(response.body, { count: 6 });
});

test("mark read scopes the update to the current user", async () => {
  const { calls, request } = setup();
  const response = await request("PATCH", "/api/notifications/:id/read", { params: { id: "42" } });
  assert.deepEqual(calls[0], ["updateMany", {
    where: { id: 42, userId: 7, read: false }, data: { read: true },
  }]);
  assert.deepEqual(response.body, { read: true });
});

test("read-all updates only the current user's unread rows", async () => {
  const { calls, request } = setup();
  const response = await request("POST", "/api/notifications/read-all");
  assert.deepEqual(calls[0], ["updateMany", {
    where: { userId: 7, read: false }, data: { read: true },
  }]);
  assert.deepEqual(response.body, { ok: true, unreadCount: 0 });
});

test("unauthenticated requests are rejected", async () => {
  const { calls, request } = setup({ user: null });
  const response = await request("GET", "/api/notifications");
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
});

test("unauthenticated feed requests are rejected", async () => {
  const { calls, request } = setup({ user: null });
  const response = await request("GET", "/api/notifications/feed");
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
});

test("invalid IDs are rejected without a database update", async () => {
  const { calls, request } = setup();
  const response = await request("PATCH", "/api/notifications/:id/read", { params: { id: "not-an-id" } });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("unknown notification IDs are reported as not found", async () => {
  const { request } = setup({ updateCount: 0 });
  const response = await request("PATCH", "/api/notifications/:id/read", { params: { id: "42" } });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.body, { error: "Notification not found" });
});
