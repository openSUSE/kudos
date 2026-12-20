<template>
  <section class="notifications-view" aria-labelledby="notifications-title">
    <header class="page-heading">
      <div>
        <h1 id="notifications-title">{{ t("notifications.title") }}</h1>
        <p>{{ t("notifications.intro") }}</p>
      </div>
      <button
        v-if="auth.user && unreadCount > 0"
        class="btn"
        type="button"
        :disabled="markingAll"
        @click="markAll"
      >
        {{ t("notifications.mark_all_read") }}
      </button>
    </header>

    <!-- Reachable by URL before login; the header only links it when signed in. -->
    <div v-if="!auth.user" class="state-message login-prompt">
      <p>{{ t("notifications.login_required") }}</p>
      <a class="btn" :href="loginUrl">{{ t("notifications.login") }}</a>
    </div>

    <template v-else>
      <div class="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          :aria-selected="filter === 'all'"
          class="tab"
          :class="{ active: filter === 'all' }"
          @click="setFilter('all')"
        >
          {{ t("notifications.all") }}
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="filter === 'unread'"
          class="tab"
          :class="{ active: filter === 'unread' }"
          @click="setFilter('unread')"
        >
          {{ t("notifications.unread") }}
          <span v-if="unreadCount" class="tab-count">{{ unreadCount }}</span>
        </button>
      </div>

      <p v-if="loading" class="state-message" role="status" aria-live="polite">
        {{ t("notifications.loading") }}
      </p>
      <div v-else-if="error" class="state-message error" role="alert">
        <p>{{ t("notifications.load_error") }}</p>
        <button class="btn" type="button" @click="retry">{{ t("notifications.retry") }}</button>
      </div>
      <p v-else-if="items.length === 0" class="state-message" role="status">
        {{ filter === "unread" ? t("notifications.empty_unread") : t("notifications.empty") }}
      </p>

      <ol v-else class="notification-list" :aria-label="t('notifications.list_label')">
        <li v-for="n in items" :key="n.id">
          <article class="notification-card" :class="{ unread: !n.read }">
            <span
              class="row-icon"
              :style="{ borderColor: meta(n.type).accent }"
              aria-hidden="true"
            >{{ meta(n.type).icon }}</span>
            <div class="notification-copy">
              <p class="message">{{ n.message }}</p>
              <p class="meta">
                <span class="status" :class="n.read ? 'is-read' : 'is-unread'">
                  {{ n.read ? t("notifications.read") : t("notifications.unread") }}
                </span>
                <time :datetime="n.createdAt" :title="formatDate(n.createdAt)">
                  {{ relativeTime(n.createdAt) }}
                </time>
              </p>
            </div>
            <div class="actions">
              <router-link
                v-if="safeNotificationPath(n.link)"
                class="btn"
                :to="safeNotificationPath(n.link)"
                @click="markRead(n)"
              >
                {{ t("notifications.open") }}
              </router-link>
              <button
                v-if="!n.read"
                class="btn"
                type="button"
                :disabled="busyId === n.id"
                @click="markRead(n)"
              >
                {{ busyId === n.id ? t("notifications.saving") : t("notifications.mark_read") }}
              </button>
            </div>
          </article>
        </li>
      </ol>

      <div v-if="hasMore" class="more">
        <button class="btn" type="button" :disabled="loadingMore" @click="loadMore">
          {{ loadingMore ? t("notifications.loading") : t("notifications.load_more") }}
        </button>
      </div>
    </template>
  </section>
</template>

<script setup>
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useAuthStore } from "../store/auth";
import { useNotificationStore } from "../store/notifications";
import { safeNotificationPath } from "../utils/notificationLink.js";
import { notificationMeta } from "../utils/notificationMeta";
import { formatRelativeTime } from "../utils/time";

const { t, locale } = useI18n();
const auth = useAuthStore();
const store = useNotificationStore();

const items = computed(() => store.items);
const unreadCount = computed(() => store.unreadCount);
const loading = computed(() => store.loading);
const loadingMore = computed(() => store.loadingMore);
const error = computed(() => store.error);
const hasMore = computed(() => store.hasMore);
const filter = computed(() => store.filter);

const markingAll = ref(false);
const busyId = ref(null);

const loginUrl = `${import.meta.env.VITE_API_BASE}/login?returnTo=${encodeURIComponent("/notifications")}`;
const meta = notificationMeta;

function relativeTime(value) {
  return formatRelativeTime(value, locale.value);
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale.value || undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

async function setFilter(value) {
  await store.setFilter(value);
}

async function loadMore() {
  await store.fetchList();
}

async function retry() {
  await store.fetchList({ reset: true });
}

async function markRead(notification) {
  if (notification.read || busyId.value !== null) return;
  busyId.value = notification.id;
  try {
    await store.markRead(notification.id);
  } finally {
    busyId.value = null;
  }
}

async function markAll() {
  markingAll.value = true;
  try {
    await store.markAllRead();
  } finally {
    markingAll.value = false;
  }
}

onMounted(() => {
  if (!auth.user) return;
  store.fetchList({ reset: true });
  store.fetchCount();
});
</script>

<style scoped>
.notifications-view {
  max-width: 960px;
  margin: 0 auto;
  padding: 1.5rem;
}

.page-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 1.5rem;
}

.page-heading h1 { margin: 0; }
.page-heading p { color: var(--text-secondary); }

.tabs {
  display: flex;
  gap: 0.5rem;
  margin-bottom: 1rem;
  border-bottom: 1px solid var(--divider);
}

.tab {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.5rem 0.9rem;
  border: none;
  border-bottom: 3px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
}

.tab:hover {
  color: var(--text-primary);
}

.tab.active {
  color: var(--text-primary);
  border-bottom-color: var(--geeko-green);
}

.tab-count {
  min-width: 1.4em;
  padding: 0 0.35em;
  border-radius: 999px;
  background: var(--count-bg);
  color: #fff;
  font-size: 0.75em;
  line-height: 1.5em;
  text-align: center;
}

.notification-list {
  display: grid;
  gap: 0.75rem;
  list-style: none;
  margin: 0;
  padding: 0;
}

.notification-card {
  display: flex;
  align-items: flex-start;
  gap: 0.85rem;
  padding: 1rem;
  border: 1px solid var(--divider);
  border-left: 4px solid var(--divider);
  background: var(--card-bg);
  box-shadow: var(--card-shadow);
}

.notification-card.unread {
  border-left-color: var(--butterfly-blue);
  background: var(--card-hover-bg);
}

.row-icon {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2.2rem;
  height: 2.2rem;
  border: 2px solid var(--divider);
  border-radius: 50%;
  font-size: 1.1rem;
}

.notification-copy { min-width: 0; flex: 1; }
.message { margin: 0 0 0.5rem; white-space: pre-wrap; overflow-wrap: anywhere; }
.meta { display: flex; flex-wrap: wrap; gap: 0.75rem; margin: 0; color: var(--text-muted); font-size: 0.9rem; }
.status { font-weight: 700; }
.status.is-unread { color: var(--butterfly-blue); }
.status.is-read { color: var(--text-secondary); }
.actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.5rem; }

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0.35rem 0.75rem;
  border: 1px solid var(--divider);
  background: var(--card-bg);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
}

.btn:hover:not(:disabled) { border-color: var(--geeko-green); color: var(--geeko-green); }
.btn:disabled { cursor: wait; opacity: 0.65; }

.state-message { padding: 1.25rem; border: 1px solid var(--divider); background: var(--card-bg); }
.login-prompt { display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem; }
.login-prompt p { margin: 0; }
.error { color: var(--radish-red); }

.more { display: flex; justify-content: center; margin-top: 1rem; }

@media (max-width: 600px) {
  .notifications-view { padding: 1rem; }
  .page-heading, .notification-card { flex-direction: column; }
  .actions { width: 100%; justify-content: flex-start; }
}
</style>
