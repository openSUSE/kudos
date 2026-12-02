import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveLoginUser,
  resolveUserByEmail,
  resolveUserByUsername,
} from "../src/utils/userLookup.js";

function mockPrisma(users, aliases = []) {
  return {
    user: {
      findMany: async () => users.map(({ id, username, email }) => ({ id, username, email })),
      findUnique: async ({ where }) => users.find((user) => user.id === where.id) || null,
    },
    userAlias: { findMany: async () => aliases },
  };
}

test("username lookup ignores case and returns the stored canonical account", async () => {
  const expected = { id: 7, username: "SiskaIskandar", email: "siska@example.org" };
  const result = await resolveUserByUsername(mockPrisma([expected]), "siskaiskandar");

  assert.equal(result.ambiguous, false);
  assert.deepEqual(result.user, expected);
});

test("case variants already stored as separate rows are reported as ambiguous", async () => {
  const result = await resolveUserByUsername(mockPrisma([
    { id: 7, username: "SiskaIskandar", email: "siska@example.org" },
    { id: 8, username: "siskaiskandar", email: "siska@example.org" },
  ]), "SISKAISKANDAR");

  assert.equal(result.user, null);
  assert.equal(result.ambiguous, true);
});

test("a confirmed source account and alias name resolve to the canonical profile and both IDs", async () => {
  const canonical = { id: 7, username: "SiskaIskandar" };
  const source = { id: 8, username: "siskaiskandar" };
  const secondSource = { id: 9, username: "SISKAISKANDAR" };
  const prisma = mockPrisma([canonical, source, secondSource], [
    {
      username: source.username,
      canonicalUserId: canonical.id,
      sourceUserId: source.id,
    },
    {
      username: secondSource.username,
      canonicalUserId: canonical.id,
      sourceUserId: secondSource.id,
    },
  ]);

  for (const username of ["SiskaIskandar", "siskaiskandar"]) {
    const result = await resolveUserByUsername(prisma, username);
    assert.equal(result.ambiguous, false);
    assert.equal(result.user.id, canonical.id);
    assert.deepEqual(result.userIds.sort(), [canonical.id, source.id, secondSource.id]);
  }
});

test("confirmed aliases do not hide an unconfirmed third case-colliding account", async () => {
  const canonical = { id: 7, username: "SiskaIskandar" };
  const source = { id: 8, username: "siskaiskandar" };
  const unrelated = { id: 9, username: "SISKAISKANDAR" };
  const result = await resolveUserByUsername(mockPrisma([canonical, source, unrelated], [{
    username: source.username,
    canonicalUserId: canonical.id,
    sourceUserId: source.id,
  }]), "siskaiskandar");

  assert.equal(result.user, null);
  assert.equal(result.ambiguous, true);
});

test("duplicate email addresses are ambiguous and are never treated as a merge key", async () => {
  const result = await resolveUserByEmail(mockPrisma([
    { id: 7, username: "siska", email: "siska@example.org" },
    { id: 8, username: "siska-old", email: "SISKA@example.org" },
  ]), "siska@example.org");

  assert.equal(result.user, null);
  assert.equal(result.ambiguous, true);
  assert.equal(result.matches, 2);
});

test("a unique verified email can reconnect to its existing person account", async () => {
  const expected = { id: 7, username: "siska", email: "siska@example.org", role: "USER" };
  const result = await resolveLoginUser(mockPrisma([expected]), {
    username: "new-siska-handle",
    email: "SISKA@example.org",
    emailVerified: true,
  });

  assert.equal(result.conflict, null);
  assert.equal(result.matchedByVerifiedEmail, true);
  assert.deepEqual(result.user, expected);
});

test("a new login cannot choose between accounts sharing an email", async () => {
  const result = await resolveLoginUser(mockPrisma([
    { id: 7, username: "siska", email: "siska@example.org", role: "USER" },
    { id: 8, username: "siska-old", email: "siska@example.org", role: "USER" },
  ]), {
    username: "new-siska-handle",
    email: "siska@example.org",
    emailVerified: true,
  });

  assert.equal(result.user, null);
  assert.equal(result.conflict, "email_conflict");
});

test("a username match cannot override a different verified email account", async () => {
  const result = await resolveLoginUser(mockPrisma([
    { id: 7, username: "siska", email: "old@example.org", role: "USER" },
    { id: 8, username: "another-user", email: "new@example.org", role: "USER" },
  ]), {
    username: "SISKA",
    email: "new@example.org",
    emailVerified: true,
  });

  assert.equal(result.user, null);
  assert.equal(result.conflict, "email_conflict");
});
