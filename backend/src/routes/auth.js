// backend/src/routes/auth.js
// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

import express from "express";
import bcrypt from "bcryptjs";
import { Issuer, generators } from "openid-client";
import { isAdminUser } from "../utils/user.js";
import { resolveLoginUser, resolveUserByEmail } from "../utils/userLookup.js";

/**
 * Mounts authentication routes (LOCAL or OIDC) on the Express app.
 */
export async function mountAuth(app, prisma) {
  function normalizeClaim(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  }

  // --- Attach current user from session ---
  app.use(async (req, res, next) => {
    if (req.session?.userId) {
      req.currentUser = await prisma.user.findUnique({
        where: { id: req.session.userId },
      });
      if (req.currentUser && prisma.userAlias) {
        const sourceAlias = await prisma.userAlias.findUnique({
          where: { sourceUserId: req.currentUser.id },
          include: { canonicalUser: true },
        });
        if (sourceAlias?.canonicalUser) req.currentUser = sourceAlias.canonicalUser;
      }
      res.locals.currentUser = req.currentUser;
    } else {
      req.currentUser = null;
      res.locals.currentUser = null;
    }
    next();
  });

  // Helper to generate frontend redirect base URL
  function getFrontendBase() {
    return process.env.NODE_ENV === "production"
      ? process.env.BASE_URL
      : process.env.VITE_DEV_SERVER || "http://localhost:5173";  // dev
  }

  // ================================================================
  // OIDC AUTH MODE
  // ================================================================
  console.log("🔐 Using OIDC authentication mode");
  console.log("🌍 Discovering issuer:", process.env.OIDC_ISSUER_URL);
  
  let oidcClient = null;
  
  // Where to land after login, if the page that sent the user asked for it.
  // Only same-site paths are accepted: "//host" and "/\\host" are
  // protocol-relative URLs, which would make this an open redirect.
  function safeReturnTo(value) {
    if (typeof value !== "string" || value.length > 512) return null;
    if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
    if (/[\u0000-\u001f]/.test(value)) return null;
    return value;
  }

  /**
   * Attempts to discover the OIDC provider and initialize the client.
   * Schedules retries with exponential backoff on failure.
   */
  async function initializeOidcClient(retryCount = 0) {
    try {
      const issuer = await Issuer.discover(process.env.OIDC_ISSUER_URL);
      oidcClient = new issuer.Client({
        client_id: process.env.OIDC_CLIENT_ID,
        client_secret: process.env.OIDC_CLIENT_SECRET,
        redirect_uris: [process.env.OIDC_REDIRECT_URI],
        response_types: ["code"],
      });
      console.log("✅ OIDC provider discovered and client initialized:", issuer.issuer);
    } catch (err) {
      const maxRetries = 5;
      const backoffDelay = Math.pow(2, retryCount) * 1000; // 1s, 2s, 4s, ...
      console.error(`💥 OIDC discovery failed (attempt ${retryCount + 1}):`, err.message);
      
      if (retryCount < maxRetries) {
        console.log(`🔁 Retrying OIDC discovery in ${backoffDelay / 1000}s...`);
        setTimeout(() => initializeOidcClient(retryCount + 1), backoffDelay);
      } else {
        console.error("🚫 Max retries reached. OIDC client could not be initialized.");
      }
    }
  }
  
  // Start the initial discovery process without blocking the app startup.
  initializeOidcClient();

  // --- OIDC login --------------------------------------------------
  app.get("/api/login", async (req, res) => {
    try {
      if (!oidcClient) {
        return res.status(503).send("OIDC provider is currently unavailable. Please try again later.");
      }

      const code_verifier = generators.codeVerifier();
      const code_challenge = generators.codeChallenge(code_verifier);
      const state = generators.state();

      req.session.code_verifier = code_verifier;
      req.session.state = state;
      req.session.returnTo = safeReturnTo(req.query.returnTo);

      const authorizationUrl = oidcClient.authorizationUrl({
        scope: process.env.OIDC_SCOPES || "openid profile email",
        code_challenge,
        code_challenge_method: "S256",
        state,
      });

      console.log("🔗 Redirecting OIDC login to:", authorizationUrl);
      res.redirect(authorizationUrl);
    } catch (e) {
      console.error("💥 OIDC /api/login failed:", e);
      res.status(500).send("OIDC initialization error.");
    }
  });

  // --- OIDC callback ------------------------------------------------
  app.get("/auth/callback", async (req, res, next) => {
    try {
      if (!oidcClient) {
        return res.status(503).send("OIDC provider is currently unavailable. Cannot process callback.");
      }

      const params = oidcClient.callbackParams(req);

      const tokenSet = await oidcClient.callback(
        process.env.OIDC_REDIRECT_URI,
        params,
        {
          code_verifier: req.session.code_verifier,
          state: req.session.state,
        }
      );

      req.session.id_token = tokenSet.id_token;

      const userinfo = await oidcClient.userinfo(tokenSet.access_token);
      console.log("👤 UserInfo:", userinfo);

      const username =
        userinfo.preferred_username ||
        (userinfo.email
          ? userinfo.email.split("@")[0]
          : `user_${Math.random().toString(36).slice(2, 8)}`);

      const givenName = normalizeClaim(userinfo.given_name);
      const familyName = normalizeClaim(userinfo.family_name);
      const fullName =
        normalizeClaim(userinfo.name) ||
        normalizeClaim([givenName, familyName].filter(Boolean).join(" "));

      const loginMatch = await resolveLoginUser(prisma, {
        username,
        email: userinfo.email,
        emailVerified: userinfo.email_verified,
      });
      let user = loginMatch.user;
      const matchedByVerifiedEmail = loginMatch.matchedByVerifiedEmail;
      if (loginMatch.conflict) {
        return res.redirect(
          `${getFrontendBase()}/?error=${loginMatch.conflict}&username=${encodeURIComponent(username)}`
        );
      }

      // Teams and bots are User rows but not people's accounts. Binding the
      // session to one would hand the signing-in human whatever that row owns,
      // so refuse and let an admin rename the team. Reachable because a team
      // may be created under a name whose owner has never logged in here.
      if (user && (user.role === "TEAM" || user.role === "BOT")) {
        console.error(
          `🚫 OIDC login for '${username}' collides with an existing ${user.role} account`
        );
        return res.redirect(
          `${getFrontendBase()}/?error=username_conflict&username=${encodeURIComponent(username)}`
        );
      }

      if (!user) {
        const isAdmin = isAdminUser(username) || isAdminUser(userinfo.email);
        user = await prisma.user.create({
          data: {
            username,
            email: userinfo.email || null,
            fullName,
            givenName,
            familyName,
            role: isAdmin ? "ADMIN" : "USER",
          },
        });
        if (isAdmin) console.log(`👑 Created ADMIN user: ${username}`);
      } else {
        let email = user.email;
        if (userinfo.email && !matchedByVerifiedEmail) {
          const emailMatch = await resolveUserByEmail(prisma, userinfo.email);
          if (!emailMatch.matches || emailMatch.user?.id === user.id) {
            email = userinfo.email;
          }
        }

        await prisma.user.update({
          where: { id: user.id },
          data: {
            email,
            fullName: fullName || user.fullName,
            givenName: givenName || user.givenName,
            familyName: familyName || user.familyName,
          },
        });
      }

      req.session.userId = user.id;
      const returnTo = safeReturnTo(req.session.returnTo) || `/user/${user.username}`;
      delete req.session.returnTo;

      req.session.save(() => {
        const frontendBase = getFrontendBase();
        console.log(`🏁 OIDC login → Redirecting to ${frontendBase}${returnTo}`);

        res.redirect(`${frontendBase}${returnTo}`);
      });
    } catch (e) {
      if (e.code === "P2002") {
        const raced = await resolveLoginUser(prisma, {
          username,
          email: userinfo.email,
          emailVerified: userinfo.email_verified,
        });
        if (raced.user && !raced.conflict && raced.user.role !== "TEAM" && raced.user.role !== "BOT") {
          const user = raced.user;
          req.session.userId = user.id;
          const returnTo = safeReturnTo(req.session.returnTo) || `/user/${user.username}`;
          delete req.session.returnTo;
          return req.session.save(() => res.redirect(`${getFrontendBase()}${returnTo}`));
        }
        return res.redirect(
          `${getFrontendBase()}/?error=${raced.conflict || "username_conflict"}&username=${encodeURIComponent(username)}`
        );
      }
      console.error("💥 OIDC callback error:", e);
      next(e);
    }
  });

  // --- OIDC logout -------------------------------------------------
  app.post("/api/logout", express.json(), async (req, res) => {
    try {
      const idToken = req.session.id_token;
      const { post_logout_redirect_uri } = req.body;

      // If OIDC client is available, generate the OIDC logout URL.
      if (oidcClient && idToken) {
        const oidcLogoutUrl = oidcClient.endSessionUrl({
          id_token_hint: idToken,
          post_logout_redirect_uri: post_logout_redirect_uri || getFrontendBase(),
        });
        // Destroy session and respond with the OIDC redirect URL
        return req.session.destroy(() => {
          console.log(`👋 OIDC logout initiated, redirecting to provider.`);
          res.json({ redirect: oidcLogoutUrl });
        });
      }

      // Fallback: If no OIDC client or token, just destroy the local session.
      req.session.destroy(() => {
        console.log(`👋 Local session destroyed (OIDC provider unavailable or no token).`);
        res.json({ redirect: post_logout_redirect_uri || getFrontendBase() });
      });
    } catch (err) {
      console.error("💥 Logout failed:", err);
      req.session.destroy(() => res.json({ redirect: "/" }));
    }
  });

  // --- Who am I ----------------------------------------------------
  app.get("/api/whoami", async (req, res) => {
    if (!req.session.userId) {
      return res.json({ authenticated: false });
    }

    const user = await prisma.user.findUnique({
      where: { id: req.session.userId },
      select: {
        id: true,
        username: true,
        role: true,
        avatarUrl: true,
        fullName: true,
        givenName: true,
        familyName: true,
      },
    });

    if (!user) return res.json({ authenticated: false });

    res.json({ authenticated: true, ...user });
  });
}
