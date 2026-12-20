// backend/src/utils/user.js
// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

import crypto from "crypto";

/**
 * Generate a valid avatar URL for a user.
 * Order of preference:
 *  1. user.avatarUrl (custom/local)
 *  2. Gravatar (if email present)
 *  3. Dicebear identicon fallback
 */
export function getAvatarUrl(user) {
  if (!user) return "/avatars/default.png";

  if (user.avatarUrl && user.avatarUrl.trim() !== "") {
    return user.avatarUrl;
  }

  if (user.email) {
    const hash = crypto
      .createHash("md5")
      .update(user.email.trim().toLowerCase())
      .digest("hex");
    return `https://www.gravatar.com/avatar/${hash}?d=identicon`;
  }

  return `https://api.dicebear.com/9.x/identicon/svg?seed=${encodeURIComponent(
    user.username || "unknown"
  )}`;
}

/**
 * Remove sensitive fields and ensure avatar URL fallback.
 */
export function sanitizeUser(user) {
  if (!user) return null;
  const { email, passwordHash, botSecret, emailNotifications, ...safe } = user;
  return { ...safe, avatarUrl: getAvatarUrl(user) };
}

/**
 * Check if a username or email is listed as an admin in .env
 * (case-insensitive).
 */
export function isAdminUser(identifier) {
  if (!identifier) return false;

  const adminList = (process.env.ADMIN_USERS || "")
    .split(",")
    .map((u) => u.trim().toLowerCase())
    .filter(Boolean);

  const normalized = identifier.trim().toLowerCase();
  return adminList.includes(normalized);
}

/**
 * Find the user whose username matches case-insensitively.
 *
 * Usernames come from the identity provider, bots and admins with whatever
 * case they were typed in, and SQLite compares them case-sensitively. When
 * openSUSE's login moved behind SUSE ID, some people started arriving as
 * "Knurpht" instead of "knurpht" and an exact lookup gave them a second, empty
 * account. Every path that might create a user goes through here first, so
 * one person keeps one account however the name is cased.
 *
 * Prisma's `mode: "insensitive"` is PostgreSQL-only, hence the raw query.
 * NOCASE folds ASCII only, which covers the usernames our IdP issues. If
 * duplicates already exist, the oldest row wins: it is the one holding the
 * person's history (see backend/prisma/merge-case-duplicate-users.js).
 */
export async function findUserByUsername(prisma, username) {
  const name = String(username || "").trim();
  if (!name) return null;

  const rows = await prisma.$queryRaw`
    SELECT id FROM User WHERE username = ${name} COLLATE NOCASE ORDER BY id LIMIT 1
  `;
  if (!rows.length) return null;
  return prisma.user.findUnique({ where: { id: Number(rows[0].id) } });
}
