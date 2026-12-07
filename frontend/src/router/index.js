// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

import { createRouter, createWebHistory } from "vue-router";
import { useAuthStore } from "../store/auth.js";

// 🧭 Lazy-loaded route components
const HomeView = () => import("../views/HomeView.vue");
const KudosView = () => import("../views/KudosView.vue");
const BadgesView = () => import("../views/BadgesView.vue");
const RecentBadgeAchievementsView = () => import("../views/RecentBadgeAchievementsView.vue");
const StatsView = () => import("../views/StatsView.vue");
const AdminView = () => import("../views/AdminView.vue");

const routesBase = [
  { path: "/", name: "home", component: HomeView, meta: { title: "Home · openSUSE Kudos" } },
  { path: "/kudos", name: "kudos", component: KudosView, meta: { title: "All Kudos · openSUSE Kudos" } },
  { path: "/kudo/:id", name: "KudoView", component: () => import("../views/KudoView.vue") },
  { path: "/kudo/:slug/share", redirect: to => ({ path: `/kudo/${to.params.slug}` }) },
  { path: "/kudo/:slug/print", redirect: to => ({ path: `/kudo/${to.params.slug}/share` }) },
  { path: "/kudos/new", name: "KudoCreate", component: () => import("../views/KudoCreateView.vue") },
  { path: "/kudos/new/:username", name: "KudoCreateForUser", component: () => import("../views/KudoCreateView.vue") },
  { path: "/teams", name: "teams", component: () => import("../views/TeamsView.vue"), meta: { title: "Teams · openSUSE Kudos" } },
  { path: "/notifications", name: "notifications", component: () => import("../views/NotificationsView.vue"), meta: { title: "Notifications · openSUSE Kudos" } },
  { path: "/badges", name: "badges", component: BadgesView, meta: { title: "Badges · openSUSE Kudos" } },
  { path: "/badges/recent", name: "RecentBadgeAchievements", component: RecentBadgeAchievementsView, meta: { title: "Recent Badge Achievements · openSUSE Kudos" } },
  { path: "/stats", name: "stats", component: StatsView, meta: { title: "Stats · openSUSE Kudos" } },
  { path: "/badge/:slug", name: "BadgeView", component: () => import("../views/BadgeView.vue") },
  { path: "/badge/:slug/earned-by/:username/share", redirect: to => ({ path: `/badge/${to.params.slug}/earned-by/${to.params.username}`, query: { from: 'share' } }) },
  { path: "/badge/:slug/earned-by/:username", name: "BadgeAchievementView", component: () => import("../views/BadgeAchievementView.vue") },
  { path: "/c/:token", name: "EventClaim", component: () => import("../views/EventClaimView.vue"), meta: { title: "Claim your badge · openSUSE Kudos" } },
  { path: "/c/:token/display", name: "EventDisplay", component: () => import("../views/EventDisplayView.vue"), meta: { title: "openSUSE Kudos", bare: true } },
  { path: "/events", name: "events", component: () => import("../views/EventsView.vue"), meta: { title: "Events · openSUSE Kudos", roles: ["ADMIN", "STEWARD"] } },
  { path: "/admin", name: "admin", component: AdminView, meta: { title: "Admin · openSUSE Kudos", roles: ["ADMIN", "BOT"] } },
  { path: "/preferences", name: "preferences", component: () => import("../views/PreferencesView.vue"), meta: { title: "Preferences · openSUSE Kudos" } },
  { path: "/user/:username", name: "UserProfile", component: () => import("../views/UserProfileView.vue") },
  { path: "/:pathMatch(.*)*", redirect: "/" },
];

/**
 * Creates the router *after* fetching auth mode from backend.
 */
export async function createAppRouter(auth) {
  const routes = [...routesBase];

  console.log("🔐 Using OIDC authentication mode in frontend router");
  const router = createRouter({
    history: createWebHistory(import.meta.env.BASE_URL),
    routes,
    scrollBehavior() {
      return { top: 0 };
    },
  });

  // 🔐 Pages limited to some roles list them in meta.roles. The backend
  // checks again; this only keeps others off a page that can't load.
  router.beforeEach((to, from, next) => {
    document.title = to.meta.title || "openSUSE Kudos";

    if (to.meta.roles && !to.meta.roles.includes(auth.user?.role)) {
      return next("/login");
    }
    next();
  });

  return router;
}
