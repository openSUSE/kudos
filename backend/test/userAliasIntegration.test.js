import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { addConfirmedUsernameAlias } from "../src/utils/userLookup.js";
import { mountUserRoutes } from "../src/routes/users.js";
import { mountUserProfileRoutes } from "../src/routes/user_profile.js";
import { mountKudosRoutes } from "../src/routes/kudos.js";
import { mountBadgesRoutes } from "../src/routes/badges.js";
import { mountFollowRoutes } from "../src/routes/follow.js";
import { mountTeamRoutes } from "../src/routes/teams.js";
import { mountAdminRoutes } from "../src/routes/admin.js";
import { withTemporaryDatabase } from "./helpers/temporaryDatabase.js";

async function withApi(prisma, callback) {
  const app = express();
  app.use(express.json());
  mountUserRoutes(app, prisma);
  mountUserProfileRoutes(app, prisma);
  mountKudosRoutes(app, prisma);
  mountBadgesRoutes(app, prisma);
  mountFollowRoutes(app, prisma);
  mountTeamRoutes(app, prisma);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function withAliasAdminApi(prisma, currentUser, callback) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.currentUser = currentUser;
    next();
  });
  mountAdminRoutes(app, prisma);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("confirmed aliases unify profile recognition while retaining source IDs and relationships", async () => {
  await withTemporaryDatabase(async (prisma, pushSchema) => {
    const canonical = await prisma.user.create({ data: { username: "SiskaIskandar" } });
    const source = await prisma.user.create({
      data: { username: "siskaiskandar", email: "shared@example.org" },
    });
    const sender = await prisma.user.create({ data: { username: "recognizer" } });
    const team = await prisma.user.create({
      data: {
        username: "docs-team",
        role: "TEAM",
        fullName: "Docs Team",
        teamProfile: { create: { createdById: sender.id } },
      },
    });
    const category = await prisma.kudosCategory.create({
      data: { code: "thanks", label: "Thanks", icon: "💚" },
    });
    const badgeOne = await prisma.badge.create({
      data: { slug: "member", title: "Member", description: "Member", picture: "/member.png" },
    });
    const badgeTwo = await prisma.badge.create({
      data: { slug: "wiki", title: "Wiki", description: "Wiki", picture: "/wiki.png" },
    });

    const kudos = async (slug, fromUserId, userIds) => prisma.kudos.create({
      data: {
        slug,
        fromUserId,
        categoryId: category.id,
        message: slug,
        recipients: { create: userIds.map((userId) => ({ userId })) },
      },
    });
    const duplicateReceived = await kudos("received-twice", sender.id, [canonical.id, source.id]);
    await kudos("received-source", sender.id, [source.id]);
    await kudos("received-canonical", sender.id, [canonical.id]);
    await kudos("given-source", source.id, [sender.id]);
    await kudos("given-canonical", canonical.id, [sender.id]);

    await prisma.userBadge.create({ data: { userId: canonical.id, badgeId: badgeOne.id } });
    await prisma.userBadge.create({ data: { userId: source.id, badgeId: badgeOne.id } });
    await prisma.userBadge.create({ data: { userId: source.id, badgeId: badgeTwo.id } });
    await prisma.teamMember.create({
      data: { teamUserId: team.id, userId: canonical.id, state: "ACTIVE", approvedAt: new Date("2025-01-01") },
    });
    await prisma.teamMember.create({
      data: { teamUserId: team.id, userId: source.id, state: "ACTIVE", approvedAt: new Date("2025-02-01") },
    });
    await prisma.follow.create({ data: { followerId: canonical.id, followingId: sender.id } });
    await prisma.follow.create({ data: { followerId: source.id, followingId: sender.id } });

    const countsBefore = {
      kudos: await prisma.kudos.count(),
      recipients: await prisma.kudosRecipient.count(),
      awards: await prisma.userBadge.count(),
      memberships: await prisma.teamMember.count(),
      follows: await prisma.follow.count(),
    };

    // Simulate a pre-alias installation: remove only the newly introduced
    // table from this disposable database, then apply the schema additively.
    await prisma.$executeRawUnsafe('DROP TABLE "UserAlias"');
    pushSchema();
    assert.deepEqual({
      kudos: await prisma.kudos.count(),
      recipients: await prisma.kudosRecipient.count(),
      awards: await prisma.userBadge.count(),
      memberships: await prisma.teamMember.count(),
      follows: await prisma.follow.count(),
    }, countsBefore);
    assert.equal(await prisma.userAlias.count(), 0);

    await withApi(prisma, async (base) => {
      for (const name of ["SiskaIskandar", "siskaiskandar"]) {
        assert.equal((await fetch(`${base}/api/users/${name}`)).status, 409);
        assert.equal((await fetch(`${base}/api/kudos/user/${name}`)).status, 409);
        assert.equal((await fetch(`${base}/api/badges/user/${name}`)).status, 409);
      }
    });

    const aliasBody = {
      username: source.username,
      canonicalUserId: canonical.id,
      sourceUserId: source.id,
      confirmedSamePerson: true,
    };
    await withAliasAdminApi(prisma, null, async (base) => {
      assert.equal((await fetch(`${base}/api/admin/user-aliases`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(aliasBody),
      })).status, 403);
    });
    await withAliasAdminApi(prisma, { id: sender.id, username: sender.username, role: "BOT" }, async (base) => {
      assert.equal((await fetch(`${base}/api/admin/user-aliases`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(aliasBody),
      })).status, 403);
    });
    await withAliasAdminApi(prisma, { id: sender.id, username: sender.username, role: "ADMIN" }, async (base) => {
      assert.equal((await fetch(`${base}/api/admin/user-aliases`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...aliasBody, confirmedSamePerson: false }),
      })).status, 400);
      const response = await fetch(`${base}/api/admin/user-aliases`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(aliasBody),
      });
      assert.equal(response.status, 201);
      assert.equal((await response.json()).confirmedBy, sender.username);
    });

    const aliasRow = await prisma.userAlias.findUnique({ where: { sourceUserId: source.id } });
    assert.equal(aliasRow.canonicalUserId, canonical.id);
    assert.ok(await prisma.user.findUnique({ where: { id: source.id } }));
    assert.ok(await prisma.kudosRecipient.findFirst({ where: { kudosId: duplicateReceived.id, userId: source.id } }));
    assert.ok(await prisma.userBadge.findUnique({ where: { userId_badgeId: { userId: source.id, badgeId: badgeOne.id } } }));
    assert.ok(await prisma.teamMember.findUnique({ where: { teamUserId_userId: { teamUserId: team.id, userId: source.id } } }));
    assert.ok(await prisma.follow.findUnique({ where: { followerId_followingId: { followerId: source.id, followingId: sender.id } } }));

    const responses = {};
    await withApi(prisma, async (base) => {
      for (const name of ["SiskaIskandar", "siskaiskandar"]) {
        const [profile, kudosResponse, badgesResponse, userResponse, teamsResponse, followsResponse] = await Promise.all([
          fetch(`${base}/api/profile/${name}`),
          fetch(`${base}/api/kudos/user/${name}`),
          fetch(`${base}/api/badges/user/${name}`),
          fetch(`${base}/api/users/${name}`),
          fetch(`${base}/api/teams/user/${name}`),
          fetch(`${base}/api/follow/${name}/following`),
        ]);
        assert.equal(profile.status, 200);
        assert.equal(kudosResponse.status, 200);
        assert.equal(badgesResponse.status, 200);
        responses[name] = {
          profile: await profile.json(),
          kudos: await kudosResponse.json(),
          badges: await badgesResponse.json(),
          user: await userResponse.json(),
          teams: await teamsResponse.json(),
          following: await followsResponse.json(),
        };
      }
    });

    for (const property of ["profile", "kudos", "badges", "user", "teams", "following"]) {
      assert.deepEqual(responses.SiskaIskandar[property], responses.siskaiskandar[property]);
    }
    assert.equal(responses.siskaiskandar.profile.user.username, canonical.username);
    assert.equal(responses.siskaiskandar.profile.stats.receivedKudos, 3);
    assert.equal(responses.siskaiskandar.profile.stats.givenKudos, 2);
    assert.equal(responses.siskaiskandar.profile.stats.earnedBadges, 2);
    assert.deepEqual(
      responses.siskaiskandar.kudos.map((item) => item.id).sort(),
      ["received-twice", "received-source", "received-canonical"].map((slug) =>
        responses.siskaiskandar.kudos.find((item) => item.slug === slug)?.id
      ).sort()
    );
    assert.equal(new Set(responses.siskaiskandar.kudos.map((item) => item.id)).size, 3);
    assert.equal(responses.siskaiskandar.badges.length, 2);
    assert.equal(responses.siskaiskandar.user.kudosGiven.length, 2);
    assert.equal(responses.siskaiskandar.teams.length, 1);
    assert.equal(responses.siskaiskandar.following.length, 1);

    const countsAfter = {
      kudos: await prisma.kudos.count(),
      recipients: await prisma.kudosRecipient.count(),
      awards: await prisma.userBadge.count(),
      memberships: await prisma.teamMember.count(),
      follows: await prisma.follow.count(),
    };
    assert.deepEqual(countsAfter, countsBefore);

    const unrelated = await prisma.user.create({ data: { username: "SISKAISKANDAR" } });
    assert.ok(unrelated.id !== canonical.id);
    await withApi(prisma, async (base) => {
      assert.equal((await fetch(`${base}/api/users/siskaiskandar`)).status, 409);
    });
    await addConfirmedUsernameAlias(prisma, {
      username: unrelated.username,
      canonicalUserId: canonical.id,
      sourceUserId: unrelated.id,
      confirmedBy: "maintainer",
    });
    await withApi(prisma, async (base) => {
      assert.equal((await fetch(`${base}/api/users/siskaiskandar`)).status, 200);
    });

    const conflicting = await prisma.user.create({ data: { username: "SiskaISKANDAR" } });
    const aliasCountBeforeConflict = await prisma.userAlias.count();
    await assert.rejects(addConfirmedUsernameAlias(prisma, {
      username: conflicting.username,
      canonicalUserId: sender.id,
      sourceUserId: conflicting.id,
      confirmedBy: "maintainer",
    }), { code: "ALIAS_COLLISION_UNCONFIRMED" });
    assert.equal(await prisma.userAlias.count(), aliasCountBeforeConflict);
  });
});
