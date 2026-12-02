// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import { createAppRouter } from "./router/index.js";
import { useAuthStore } from "./store/auth.js";

import "./assets/themes/pixel-background.css";
import "./assets/themes/theme-dark.css";
import "./assets/themes/theme-winter.css";
import { seasonalTheme } from "./utils/seasonalTheme.js";

// 🎨 There is no theme picker: the site is purple (dark), and winter from
// November to February.
document.documentElement.className = seasonalTheme();

// Forget the choice saved by the old theme toggle.
document.cookie = "theme=; path=/; max-age=0";
localStorage.removeItem("theme");

import { i18n } from './i18n.js';

const app = createApp(App);
const pinia = createPinia();
app.use(pinia);
app.use(i18n);

(async () => {
  const auth = useAuthStore();
  await auth.fetchWhoAmI(); // Wait for user session to be loaded

  const router = await createAppRouter(auth);
  app.use(router);
  app.mount("#app");
})();