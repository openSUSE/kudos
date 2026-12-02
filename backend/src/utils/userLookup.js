// Resolve public usernames consistently across SQLite's case-sensitive
// username index. Legacy case variants are reported as ambiguous instead of
// silently selecting one account and hiding the other's data.
function normalizeIdentity(value) {
  return String(value || "").normalize("NFKC").toLowerCase();
}

export const normalizeUsername = normalizeIdentity;

async function findUniqueMatch(prisma, model, field, value, normalize = normalizeIdentity) {
  const normalized = normalize(value);
  if (!normalized) return { record: null, ambiguous: false, matches: 0 };

  const rows = await prisma[model].findMany({
    select: { id: true, [field]: true },
  });
  const matches = rows.filter((row) => normalize(row[field]) === normalized);

  if (matches.length !== 1) {
    return {
      record: null,
      ambiguous: matches.length > 1,
      matches: matches.length,
    };
  }

  return {
    record: await prisma[model].findUnique({ where: { id: matches[0].id } }),
    ambiguous: false,
    matches: 1,
  };
}

export function resolveUserByUsername(prisma, username) {
  return resolveUserIdentity(prisma, username);
}

async function resolveUserIdentity(prisma, username) {
  const normalized = normalizeUsername(username);
  if (!normalized) return { user: null, userIds: [], ambiguous: false };

  const [users, aliases] = await Promise.all([
    prisma.user.findMany({ select: { id: true, username: true } }),
    prisma.userAlias
      ? prisma.userAlias.findMany({
          select: { username: true, canonicalUserId: true, sourceUserId: true },
        })
      : [],
  ]);

  const canonicalBySource = new Map(
    aliases.filter((alias) => alias.sourceUserId != null)
      .map((alias) => [alias.sourceUserId, alias.canonicalUserId])
  );
  const canonicalId = (userId) => {
    const seen = new Set();
    let currentId = userId;
    while (canonicalBySource.has(currentId)) {
      if (seen.has(currentId)) return null;
      seen.add(currentId);
      currentId = canonicalBySource.get(currentId);
    }
    return currentId;
  };

  const directMatches = users.filter((user) => normalizeUsername(user.username) === normalized);
  const aliasMatches = aliases.filter((alias) => normalizeUsername(alias.username) === normalized);
  const canonicalIds = new Set([
    ...directMatches.map((user) => canonicalId(user.id)),
    ...aliasMatches.map((alias) => canonicalId(alias.canonicalUserId)),
  ].filter((id) => id != null));

  // Every colliding direct row must be explicitly mapped to the same account.
  if (canonicalIds.size > 1) {
    return { user: null, userIds: [], ambiguous: true };
  }
  if (!canonicalIds.size) {
    return { user: null, userIds: [], ambiguous: false };
  }

  const canonicalUserId = [...canonicalIds][0];
  const user = await prisma.user.findUnique({ where: { id: canonicalUserId } });
  if (!user) return { user: null, userIds: [], ambiguous: true };

  const userIds = new Set([canonicalUserId]);
  for (const alias of aliases) {
    if (canonicalId(alias.canonicalUserId) === canonicalUserId && alias.sourceUserId != null) {
      userIds.add(alias.sourceUserId);
    }
  }
  return { user, userIds: [...userIds], ambiguous: false };
}

// Email is intentionally not unique in the schema. Callers may use a unique,
// verified match to reconnect an OIDC identity, but must reject duplicates.
export function resolveUserByEmail(prisma, email) {
  return findUniqueMatch(prisma, "user", "email", email, (value) =>
    normalizeIdentity(value).trim()
  ).then(
    ({ record, ambiguous, matches }) => ({ user: record, ambiguous, matches })
  );
}

export async function resolveLoginUser(prisma, { username, email, emailVerified }) {
  const byUsername = await resolveUserByUsername(prisma, username);
  if (byUsername.ambiguous) return { user: null, conflict: "username_conflict" };
  if (byUsername.user) {
    if (email && emailVerified === true) {
      const byEmail = await resolveUserByEmail(prisma, email);
      if (byEmail.matches === 1 && byEmail.user.id !== byUsername.user.id) {
        return { user: null, conflict: "email_conflict" };
      }
    }
    return { user: byUsername.user, conflict: null, matchedByVerifiedEmail: false };
  }

  if (!email) return { user: null, conflict: null, matchedByVerifiedEmail: false };

  const byEmail = await resolveUserByEmail(prisma, email);
  if (!byEmail.matches) {
    return { user: null, conflict: null, matchedByVerifiedEmail: false };
  }
  if (byEmail.matches === 1 && emailVerified === true && byEmail.user.role === "USER") {
    const canonical = await resolveUserByUsername(prisma, byEmail.user.username);
    if (canonical.ambiguous || !canonical.user) {
      return { user: null, conflict: "username_conflict", matchedByVerifiedEmail: false };
    }
    return { user: canonical.user, conflict: null, matchedByVerifiedEmail: true };
  }
  return { user: null, conflict: "email_conflict", matchedByVerifiedEmail: false };
}

export function sendAmbiguousUsername(res) {
  return res.status(409).json({
    error: "Username is ambiguous; an administrator must resolve the duplicate accounts.",
  });
}

export async function requireUniqueUser(prisma, username) {
  const result = await resolveUserByUsername(prisma, username);
  if (result.ambiguous) {
    const error = new Error("Username is ambiguous");
    error.code = "AMBIGUOUS_USERNAME";
    throw error;
  }
  return result.user;
}

export function isAmbiguousUsernameError(error) {
  return error?.code === "AMBIGUOUS_USERNAME";
}

export async function addConfirmedUsernameAlias(
  prisma,
  { username, canonicalUserId, sourceUserId = null, confirmedBy }
) {
  const aliasUsername = String(username || "").trim();
  if (!aliasUsername || !confirmedBy || !Number.isInteger(canonicalUserId)) {
    const error = new Error("Username, canonical user ID, and confirmer are required");
    error.code = "INVALID_ALIAS";
    throw error;
  }

  return prisma.$transaction(async (tx) => {
    const canonical = await tx.user.findUnique({ where: { id: canonicalUserId } });
    if (!canonical) {
      const error = new Error("Canonical user not found");
      error.code = "ALIAS_USER_NOT_FOUND";
      throw error;
    }

    const [users, aliases] = await Promise.all([
      tx.user.findMany({ select: { id: true, username: true, role: true } }),
      tx.userAlias.findMany({
        select: { id: true, username: true, canonicalUserId: true, sourceUserId: true },
      }),
    ]);
    const normalized = normalizeUsername(aliasUsername);
    const directMatches = users.filter((user) => normalizeUsername(user.username) === normalized);
    const aliasMatches = aliases.filter((alias) => normalizeUsername(alias.username) === normalized);
    const source = sourceUserId == null ? null : users.find((user) => user.id === sourceUserId);
    const alreadyConfirmedSourceIds = new Set(
      aliases
        .filter((alias) => alias.canonicalUserId === canonicalUserId && alias.sourceUserId != null)
        .map((alias) => alias.sourceUserId)
    );

    if (sourceUserId != null && (!source || source.username !== aliasUsername || source.id === canonicalUserId)) {
      const error = new Error("Source user must be the exact existing account represented by this alias");
      error.code = "INVALID_ALIAS_SOURCE";
      throw error;
    }
    if (source && source.role !== canonical.role) {
      const error = new Error("Alias source and canonical account roles must match");
      error.code = "ALIAS_ROLE_MISMATCH";
      throw error;
    }
    if (directMatches.some((match) =>
      match.id !== sourceUserId &&
      match.id !== canonicalUserId &&
      !alreadyConfirmedSourceIds.has(match.id)
    )) {
      const error = new Error("Other case-colliding users must be explicitly reconciled first");
      error.code = "ALIAS_COLLISION_UNCONFIRMED";
      throw error;
    }
    if (directMatches.some((match) => match.id === canonicalUserId) && sourceUserId == null) {
      const error = new Error("An existing username collision requires an explicit source user ID");
      error.code = "ALIAS_SOURCE_REQUIRED";
      throw error;
    }
    if (aliasMatches.length) {
      const exact = aliasMatches.find((alias) => alias.username === aliasUsername);
      if (exact) {
        if (exact.canonicalUserId === canonicalUserId && exact.sourceUserId === sourceUserId) {
          return exact;
        }
        const error = new Error("This exact alias is already assigned to another account");
        error.code = "ALIAS_COLLISION_UNCONFIRMED";
        throw error;
      }
      if (aliasMatches.some((alias) => alias.canonicalUserId !== canonicalUserId)) {
        const error = new Error("Case-colliding aliases must resolve to the same canonical account");
        error.code = "ALIAS_COLLISION_UNCONFIRMED";
        throw error;
      }
    }
    if (sourceUserId != null && aliases.some((alias) => alias.sourceUserId === sourceUserId)) {
      const error = new Error("Source user is already assigned to an alias mapping");
      error.code = "ALIAS_SOURCE_ALREADY_MAPPED";
      throw error;
    }
    if (aliases.some((alias) => alias.sourceUserId === canonicalUserId)) {
      const error = new Error("Canonical user cannot itself be an alias source");
      error.code = "ALIAS_CHAIN_NOT_ALLOWED";
      throw error;
    }

    return tx.userAlias.create({
      data: {
        username: aliasUsername,
        canonicalUserId,
        sourceUserId,
        confirmedBy: String(confirmedBy),
      },
    });
  });
}
