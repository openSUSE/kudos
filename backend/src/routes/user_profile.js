// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

import express from "express";
import { sanitizeUser } from "../utils/user.js";
import { resolveUserByUsername, sendAmbiguousUsername } from "../utils/userLookup.js";

export function mountUserProfileRoutes(app, prisma) {
  const router = express.Router();

  // 👤 Get detailed user profile + stats
  router.get("/:username", async (req, res) => {
    try {
      const { username } = req.params;

      // ────────────────────────────────────────────────
      // 🔍 Fetch base user record
      // ────────────────────────────────────────────────
      const { user, userIds, ambiguous } = await resolveUserByUsername(prisma, username);
      if (ambiguous) return sendAmbiguousUsername(res);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      const profileUser = await prisma.user.findUnique({
        where: { id: user.id },
        select: {
          id: true,
          username: true,
          fullName: true,
          givenName: true,
          familyName: true,
          email: true,
          role: true,
          avatarUrl: true,
          createdAt: true,
        },
      });

      // ────────────────────────────────────────────────
      // 📊 Parallel stats lookup
      // ────────────────────────────────────────────────
      const [receivedRows, givenKudos, badgeRows] = await Promise.all([
        prisma.kudosRecipient.findMany({
          where: { userId: { in: userIds } },
          select: { kudosId: true },
        }),
        prisma.kudos.count({ where: { fromUserId: { in: userIds } } }),
        prisma.userBadge.findMany({
          where: { userId: { in: userIds } },
          select: { badgeId: true },
        }),
      ]);
      const receivedKudos = new Set(receivedRows.map((row) => row.kudosId)).size;
      const earnedBadges = new Set(badgeRows.map((row) => row.badgeId)).size;

      // ────────────────────────────────────────────────
      // 🏅 Fetch recent badges (last 30 days)
      // ────────────────────────────────────────────────
      const recentBadges = await prisma.userBadge.findMany({
        where: {
          userId: { in: userIds },
          grantedAt: {
            gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), // last 30 days
          },
        },
        include: { badge: true },
        orderBy: { grantedAt: "desc" },
      });
      const seenRecentBadgeIds = new Set();
      const uniqueRecentBadges = recentBadges.filter((award) => {
        if (seenRecentBadgeIds.has(award.badgeId)) return false;
        seenRecentBadgeIds.add(award.badgeId);
        return true;
      }).slice(0, 10);

      // ────────────────────────────────────────────────
      // 💚 Fetch recent kudos received
      // ────────────────────────────────────────────────
      const recentKudos = await prisma.kudosRecipient.findMany({
        where: { userId: { in: userIds } },
        include: {
          kudos: {
            include: {
              fromUser: true,
              category: true,
            },
          },
        },
        orderBy: { kudos: { createdAt: "desc" } },
      });
      const uniqueRecentKudos = [...new Map(
        recentKudos.map((recipient) => [recipient.kudos.id, recipient])
      ).values()].slice(0, 10);

      // ────────────────────────────────────────────────
      // 🧹 Clean and return everything
      // ────────────────────────────────────────────────
      const profile = {
        user: sanitizeUser(profileUser),
        stats: {
          receivedKudos,
          givenKudos,
          earnedBadges,
        },
        recentBadges: uniqueRecentBadges.map((b) => ({
          ...b.badge,
          grantedAt: b.grantedAt,
        })),
        recentKudos: uniqueRecentKudos.map((r) => ({
          id: r.kudos.id,
          slug: r.kudos.slug,
          message: r.kudos.message,
          category: r.kudos.category,
          fromUser: sanitizeUser(r.kudos.fromUser),
          createdAt: r.kudos.createdAt,
        })),
      };

      res.json(profile);
    } catch (err) {
      console.error("💥 Failed to fetch user profile:", err);
      res.status(500).json({ error: "Failed to fetch user profile" });
    }
  });

  app.use("/api/profile", router);
}
