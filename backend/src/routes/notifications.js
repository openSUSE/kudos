// backend/src/routes/notifications.js
// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Notification Routes
 * --------------------
 * Notification reads and updates are always scoped to the authenticated user.
 *
 * The original endpoints stay as they were merged:
 *   GET   /api/notifications          every row, newest first
 *   GET   /api/notifications/unread   the last 10 unread rows, read-only
 *   PATCH /api/notifications/:id/read mark one row read
 *
 * The frontend store adds a paged feed and explicit bulk actions:
 *   GET   /api/notifications/feed?limit=&before=&unread=&type=
 *   GET   /api/notifications/unread-count
 *   POST  /api/notifications/read-all
 *
 * Fetching never marks anything read; the client chooses when a row is read.
 */

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

// Only expose the fields the frontend uses. It also keeps `userId` and any
// future internal columns out of the response.
function serialize(notification) {
  return {
    id: notification.id,
    message: notification.message,
    type: notification.type,
    link: notification.link || null,
    read: notification.read,
    createdAt: notification.createdAt,
  };
}

export function mountNotificationsRoutes(app, prisma) {
  const currentUser = (req) => req.currentUser || req.user;

  app.get("/api/notifications", async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not authenticated" });

    try {
      const notes = await prisma.notification.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
      });
      return res.json(notes);
    } catch (err) {
      console.error("Failed to fetch notifications:", err);
      return res.status(500).json({ error: "Error fetching notifications" });
    }
  });

  // Polling is intentionally read-only. The history page (or opening a toast)
  // is where a notification becomes read.
  app.get("/api/notifications/unread", async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not authenticated" });

    try {
      const notes = await prisma.notification.findMany({
        where: { userId: user.id, read: false },
        orderBy: { createdAt: "desc" },
        take: 10,
      });
      return res.json(notes);
    } catch (err) {
      console.error("Failed to fetch unread notifications:", err);
      return res.status(500).json({ error: "Error fetching notifications" });
    }
  });

  // Paged feed for the history page and the 30 s poll. Newest first, keyed by
  // the autoincrement id; `unreadCount` is always the total unread so the
  // header badge does not change when an All/Unread tab filters the list.
  app.get("/api/notifications/feed", async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not authenticated" });

    const query = req.query || {};
    const parsedLimit = Number.parseInt(query.limit, 10);
    const limit = Math.min(
      Math.max(Number.isFinite(parsedLimit) ? parsedLimit : DEFAULT_LIMIT, 1),
      MAX_LIMIT
    );

    const before = Number.parseInt(query.before, 10);
    const unreadOnly = query.unread === "true" || query.unread === "1";
    const type = typeof query.type === "string" && query.type ? query.type : null;

    const where = { userId: user.id };
    if (unreadOnly) where.read = false;
    if (type) where.type = type;
    if (Number.isFinite(before)) where.id = { lt: before };

    try {
      const [items, unreadCount] = await Promise.all([
        prisma.notification.findMany({
          where,
          orderBy: { id: "desc" },
          take: limit,
        }),
        prisma.notification.count({ where: { userId: user.id, read: false } }),
      ]);

      return res.json({
        items: items.map(serialize),
        unreadCount,
        nextBefore: items.length === limit ? items[items.length - 1].id : null,
      });
    } catch (err) {
      console.error("Failed to fetch notification feed:", err);
      return res.status(500).json({ error: "Error fetching notifications" });
    }
  });

  // Cheap count behind the header badge.
  app.get("/api/notifications/unread-count", async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not authenticated" });

    try {
      const count = await prisma.notification.count({
        where: { userId: user.id, read: false },
      });
      return res.json({ count });
    } catch (err) {
      console.error("Failed to count unread notifications:", err);
      return res.status(500).json({ error: "Error counting notifications" });
    }
  });

  app.patch("/api/notifications/:id/read", async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not authenticated" });

    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid notification ID" });
    }

    try {
      const result = await prisma.notification.updateMany({
        where: { id, userId: user.id, read: false },
        data: { read: true },
      });
      if (!result.count) {
        // Do not disclose whether another user's notification exists.
        return res.status(404).json({ error: "Notification not found" });
      }
      return res.json({ read: true });
    } catch (err) {
      console.error("Failed to mark notification read:", err);
      return res.status(500).json({ error: "Error updating notification" });
    }
  });

  // One statement instead of the page looping over every unread row.
  app.post("/api/notifications/read-all", async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not authenticated" });

    try {
      await prisma.notification.updateMany({
        where: { userId: user.id, read: false },
        data: { read: true },
      });
      return res.json({ ok: true, unreadCount: 0 });
    } catch (err) {
      console.error("Failed to mark all notifications read:", err);
      return res.status(500).json({ error: "Error marking notifications read" });
    }
  });
}
