import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mountUserRoutes } from "../src/routes/users.js";
import { mountUserProfileRoutes } from "../src/routes/user_profile.js";
import { mountKudosRoutes } from "../src/routes/kudos.js";
import { mountBadgesRoutes } from "../src/routes/badges.js";

const account = {
  id: 7,
  username: "SiskaIskandar",
  fullName: "Siska Iskandar",
  givenName: "Siska",
  familyName: "Iskandar",
  email: "siska@example.org",
  role: "USER",
  avatarUrl: "",
  createdAt: new Date("2025-01-01T00:00:00Z"),
  kudosGiven: [],
};

function createPrisma(users = [account]) {
  const calls = {};
  const prisma = {
    calls,
    user: {
      findMany: async () => users.map(({ id, username }) => ({ id, username })),
      findUnique: async ({ where }) => users.find((user) => user.id === where.id) || null,
    },
    userAlias: { findMany: async () => [] },
    kudosRecipient: {
      count: async () => 0,
      findMany: async () => [],
    },
    kudos: {
      count: async () => 0,
      findMany: async (args) => { calls.kudos = args; return []; },
    },
    userBadge: {
      count: async () => 0,
      findMany: async (args) => { calls.badges = args; return []; },
    },
  };
  return prisma;
}

async function withApi(prisma, callback) {
  const app = express();
  mountUserRoutes(app, prisma);
  mountUserProfileRoutes(app, prisma);
  mountKudosRoutes(app, prisma);
  mountBadgesRoutes(app, prisma);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("profile, Kudos, and earned badge APIs resolve a lowercase URL to the same account", async () => {
  const prisma = createPrisma();
  await withApi(prisma, async (base) => {
    const userResponse = await fetch(`${base}/api/users/siskaiskandar`);
    assert.equal(userResponse.status, 200);
    assert.equal((await userResponse.json()).username, "SiskaIskandar");

    const profileResponse = await fetch(`${base}/api/profile/SISKAISKANDAR`);
    assert.equal(profileResponse.status, 200);
    assert.equal((await profileResponse.json()).user.username, "SiskaIskandar");

    const kudosResponse = await fetch(`${base}/api/kudos/user/siskaiskandar`);
    assert.equal(kudosResponse.status, 200);
    assert.deepEqual(await kudosResponse.json(), []);
    assert.deepEqual(prisma.calls.kudos.where, {
      recipients: { some: { userId: { in: [account.id] } } },
    });

    const badgeResponse = await fetch(`${base}/api/badges/user/SISKAISKANDAR`);
    assert.equal(badgeResponse.status, 200);
    assert.deepEqual(await badgeResponse.json(), []);
    assert.deepEqual(prisma.calls.badges.where, { userId: { in: [account.id] } });
  });
});

test("profile, Kudos, and badge APIs reject legacy case-colliding rows instead of picking one", async () => {
  const prisma = createPrisma([
    account,
    { ...account, id: 8, username: "siskaiskandar" },
  ]);
  await withApi(prisma, async (base) => {
    for (const path of [
      "/api/users/SiskaIskandar",
      "/api/profile/siskaiskandar",
      "/api/kudos/user/SiskaIskandar",
      "/api/badges/user/siskaiskandar",
    ]) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 409, path);
    }
  });
});
