// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0
//
// Merge user accounts whose usernames differ only in case.
//
// When openSUSE's login moved behind SUSE ID, the IdP started sending some
// usernames with different case ("Knurpht" instead of "knurpht"), and the
// exact-match login created a second account. Login now matches
// case-insensitively (findUserByUsername in backend/src/utils/user.js); this
// script cleans up the duplicates that were already created.
//
// For each group the oldest account is kept: it holds the person's history and
// is the spelling bots and links already use. Everything the newer accounts own
// moves onto it, then they are deleted. Badges are never dropped: if both
// accounts hold the same badge, the earlier grant is kept.
//
// Dry run by default. Stop kudos.service, take a backup, then:
//
//   cd /usr/lib/kudos
//   sudo -u kudos DATABASE_URL=file:///var/lib/kudos/kudos.db \
//     node backend/prisma/merge-case-duplicate-users.js            # report
//   sudo -u kudos DATABASE_URL=file:///var/lib/kudos/kudos.db \
//     node backend/prisma/merge-case-duplicate-users.js --apply    # merge

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const apply = process.argv.includes("--apply");

const ROLE_RANK = { USER: 0, ADMIN: 1 };

async function findGroups() {
  const users = await prisma.user.findMany({
    select: { id: true, username: true, role: true },
    orderBy: { id: "asc" },
  });
  const byKey = new Map();
  for (const u of users) {
    const key = u.username.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(u);
  }
  return [...byKey.values()].filter((g) => g.length > 1);
}

async function summarize(id) {
  const [given, received, badges, follows, teams] = await Promise.all([
    prisma.kudos.count({ where: { fromUserId: id } }),
    prisma.kudosRecipient.count({ where: { userId: id } }),
    prisma.userBadge.count({ where: { userId: id } }),
    prisma.follow.count({ where: { OR: [{ followerId: id }, { followingId: id }] } }),
    prisma.teamMember.count({ where: { userId: id } }),
  ]);
  return `kudos given ${given}, received ${received}, badges ${badges}, follows ${follows}, teams ${teams}`;
}

// Move everything `dup` owns onto `keep`, then delete `dup`.
async function merge(tx, keep, dup) {
  const K = keep.id;
  const D = dup.id;

  // Kudos sent.
  await tx.kudos.updateMany({ where: { fromUserId: D }, data: { fromUserId: K } });

  // Kudos received; drop the duplicate row if one kudo thanked both accounts.
  for (const r of await tx.kudosRecipient.findMany({ where: { userId: D } })) {
    const both = await tx.kudosRecipient.findFirst({ where: { kudosId: r.kudosId, userId: K } });
    if (both) await tx.kudosRecipient.delete({ where: { id: r.id } });
    else await tx.kudosRecipient.update({ where: { id: r.id }, data: { userId: K } });
  }

  // Badges; when both hold one, keep the earliest grant date.
  for (const b of await tx.userBadge.findMany({ where: { userId: D } })) {
    const held = await tx.userBadge.findUnique({
      where: { userId_badgeId: { userId: K, badgeId: b.badgeId } },
    });
    if (!held) {
      await tx.userBadge.update({ where: { id: b.id }, data: { userId: K } });
      continue;
    }
    if (b.grantedAt < held.grantedAt) {
      await tx.userBadge.update({
        where: { id: held.id },
        data: { grantedAt: b.grantedAt, eventId: b.eventId ?? held.eventId },
      });
    }
    await tx.userBadge.delete({ where: { id: b.id } });
  }

  // Follows, in both directions, without duplicates or self-follows.
  for (const f of await tx.follow.findMany({ where: { OR: [{ followerId: D }, { followingId: D }] } })) {
    const followerId = f.followerId === D ? K : f.followerId;
    const followingId = f.followingId === D ? K : f.followingId;
    await tx.follow.delete({
      where: { followerId_followingId: { followerId: f.followerId, followingId: f.followingId } },
    });
    if (followerId === followingId) continue;
    await tx.follow.upsert({
      where: { followerId_followingId: { followerId, followingId } },
      create: { followerId, followingId, createdAt: f.createdAt },
      update: {},
    });
  }

  // Social handles the kept account does not have yet.
  for (const h of await tx.userSocialHandle.findMany({ where: { userId: D } })) {
    const held = await tx.userSocialHandle.findFirst({ where: { userId: K, network: h.network } });
    if (held) await tx.userSocialHandle.delete({ where: { id: h.id } });
    else await tx.userSocialHandle.update({ where: { id: h.id }, data: { userId: K } });
  }

  // Team memberships; if both are in a team, the kept account's row stays.
  for (const m of await tx.teamMember.findMany({ where: { userId: D } })) {
    const held = await tx.teamMember.findUnique({
      where: { teamUserId_userId: { teamUserId: m.teamUserId, userId: K } },
    });
    if (held) await tx.teamMember.delete({ where: { id: m.id } });
    else await tx.teamMember.update({ where: { id: m.id }, data: { userId: K } });
  }
  await tx.teamMember.updateMany({ where: { approvedById: D }, data: { approvedById: K } });
  await tx.teamMember.updateMany({ where: { invitedById: D }, data: { invitedById: K } });
  await tx.teamProfile.updateMany({ where: { createdById: D }, data: { createdById: K } });
  await tx.teamEvent.updateMany({ where: { actorId: D }, data: { actorId: K } });
  await tx.teamEvent.updateMany({ where: { targetId: D }, data: { targetId: K } });

  await tx.notification.updateMany({ where: { userId: D }, data: { userId: K } });
  await tx.badgeEvent.updateMany({ where: { createdBy: dup.username }, data: { createdBy: keep.username } });

  // Profile: the newer account came from the latest IdP login, so its email and
  // names are the fresher ones. Keep the higher role and the existing avatar.
  const fresh = await tx.user.findUnique({ where: { id: D } });
  const kept = await tx.user.findUnique({ where: { id: K } });
  await tx.user.delete({ where: { id: D } });
  await tx.user.update({
    where: { id: K },
    data: {
      email: fresh.email || kept.email,
      fullName: fresh.fullName || kept.fullName,
      givenName: fresh.givenName || kept.givenName,
      familyName: fresh.familyName || kept.familyName,
      avatarUrl: kept.avatarUrl || fresh.avatarUrl,
      role: (ROLE_RANK[fresh.role] ?? -1) > (ROLE_RANK[kept.role] ?? -1) ? fresh.role : kept.role,
    },
  });
}

async function main() {
  const groups = await findGroups();
  if (!groups.length) {
    console.log("No case-duplicate usernames found.");
    return;
  }

  let skipped = 0;
  for (const [keep, ...dups] of groups) {
    console.log(`\n${keep.username} (#${keep.id}, ${keep.role}) — keep: ${await summarize(keep.id)}`);
    for (const d of dups) {
      console.log(`  ${d.username} (#${d.id}, ${d.role}) — merge: ${await summarize(d.id)}`);
    }

    // Teams and bots are not people's accounts; a name clash there needs a
    // human decision (rename), not a merge.
    const odd = [keep, ...dups].find((u) => u.role === "TEAM" || u.role === "BOT");
    if (odd) {
      console.log(`  ⚠️  skipped: '${odd.username}' is a ${odd.role}, resolve by hand`);
      skipped++;
      continue;
    }

    if (apply) {
      await prisma.$transaction(async (tx) => {
        for (const d of dups) await merge(tx, keep, d);
      });
      console.log(`  ✅ merged into ${keep.username}`);
    }
  }

  console.log(
    `\n${groups.length} group(s), ${skipped} skipped.` +
      (apply ? "" : " Dry run — re-run with --apply to merge.")
  );
}

main()
  .catch((e) => {
    console.error("💥", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
