// backend/src/routes/follow.js
// SPDX-License-Identifier: Apache-2.0

import express from "express";
import { sanitizeUser } from "../utils/user.js";
import { resolveUserByUsername, sendAmbiguousUsername } from "../utils/userLookup.js";

export function mountFollowRoutes(app, prisma) {
  const router = express.Router();

  /**
   * POST /api/follow/:username  (Follow user)
   */
  router.post("/:username", async (req, res) => {
    const target = req.params.username;

    if (!req.currentUser) return res.status(401).json({ error: "Not logged in" });
    const [currentResolution, targetResolution] = await Promise.all([
      resolveUserByUsername(prisma, req.currentUser.username),
      resolveUserByUsername(prisma, target),
    ]);
    if (currentResolution.ambiguous || targetResolution.ambiguous) return sendAmbiguousUsername(res);
    const targetUser = targetResolution.user;
    const currentIds = currentResolution.userIds.length ? currentResolution.userIds : [req.currentUser.id];
    const currentId = currentResolution.user?.id || req.currentUser.id;
    const targetId = targetUser?.id;

    if (currentIds.includes(targetId))
      return res.status(400).json({ error: "Cannot follow yourself" });

    if (!currentId || !targetId)
      return res.status(404).json({ error: "User not found" });

    const existing = await prisma.follow.findFirst({
      where: { followerId: { in: currentIds }, followingId: { in: targetResolution.userIds } },
    });
    if (existing) return res.json({ ok: true });

    await prisma.follow.create({
      data: {
        followerId: currentId,
        followingId: targetId
      }
    });

    res.json({ ok: true });
  });

  /**
   * DELETE /api/follow/:username  (Unfollow user)
   */
  router.delete("/:username", async (req, res) => {
    const target = req.params.username;

    if (!req.currentUser) return res.status(401).json({ error: "Not logged in" });
    const [currentResolution, targetResolution] = await Promise.all([
      resolveUserByUsername(prisma, req.currentUser.username),
      resolveUserByUsername(prisma, target),
    ]);
    if (currentResolution.ambiguous || targetResolution.ambiguous) return sendAmbiguousUsername(res);
    const currentIds = currentResolution.userIds.length ? currentResolution.userIds : [req.currentUser.id];
    const targetIds = targetResolution.userIds;

    if (!currentIds.length || !targetIds.length)
      return res.status(404).json({ error: "User not found" });

    await prisma.follow.deleteMany({
      where: {
        followerId: { in: currentIds },
        followingId: { in: targetIds }
      }
    });

    res.json({ ok: true });
  });

  /**
   * GET /api/follow/:username/followers
   * List users who follow :username
   */
  router.get("/:username/followers", async (req, res) => {
    const username = req.params.username;
    const { user, userIds, ambiguous } = await resolveUserByUsername(prisma, username);
    if (ambiguous) return sendAmbiguousUsername(res);
    const userId = user?.id;

    if (!userId) return res.json([]);

    const rows = await prisma.follow.findMany({
      where: { followingId: { in: userIds } },
      include: { follower: true }
    });

    const unique = new Map();
    for (const row of rows) {
      const resolution = await resolveUserByUsername(prisma, row.follower.username);
      if (!resolution.ambiguous) unique.set(resolution.user?.id || row.follower.id, resolution.user || row.follower);
    }
    res.json([...unique.values()].map(sanitizeUser));
  });

  /**
   * GET /api/follow/:username/following
   * List users :username is following
   */
  router.get("/:username/following", async (req, res) => {
    const username = req.params.username;
    const { user, userIds, ambiguous } = await resolveUserByUsername(prisma, username);
    if (ambiguous) return sendAmbiguousUsername(res);
    const userId = user?.id;

    if (!userId) return res.json([]);

    const rows = await prisma.follow.findMany({
      where: { followerId: { in: userIds } },
      include: { following: true }
    });

    const unique = new Map();
    for (const row of rows) {
      const resolution = await resolveUserByUsername(prisma, row.following.username);
      if (!resolution.ambiguous) unique.set(resolution.user?.id || row.following.id, resolution.user || row.following);
    }
    res.json([...unique.values()].map(sanitizeUser));
  });

  /**
   * GET /api/follow/:username/status
   * Is logged-in user following :username?
   */
  router.get("/:username/status", async (req, res) => {
    const target = req.params.username;

    if (!req.currentUser) return res.json({ loggedIn: false, following: false });
    const [currentResolution, targetResolution] = await Promise.all([
      resolveUserByUsername(prisma, req.currentUser.username),
      resolveUserByUsername(prisma, target),
    ]);
    if (currentResolution.ambiguous || targetResolution.ambiguous) return sendAmbiguousUsername(res);
    const currentIds = currentResolution.userIds.length ? currentResolution.userIds : [req.currentUser.id];
    const targetIds = targetResolution.userIds;

    if (!currentIds.length || !targetIds.length)
      return res.json({ loggedIn: true, following: false });

    const link = await prisma.follow.findFirst({
      where: {
        followerId: { in: currentIds },
        followingId: { in: targetIds }
      }
    });

    res.json({
      loggedIn: true,
      following: !!link
    });
  });

  app.use("/api/follow", router);
}
