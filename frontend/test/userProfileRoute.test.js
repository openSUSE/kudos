import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, nextTick, ref } from "vue";
import { useUserProfileData } from "../src/composables/useUserProfileData.js";

const response = (data, ok = true) => ({ ok, json: async () => data });

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.fail("Timed out waiting for profile route data");
}

function profileResponse(username) {
  return response({ username, role: "USER", kudosGiven: [], avatarUrl: "" });
}

test("navigating from a missing username to a valid mixed-case username loads the canonical profile", async (t) => {
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  globalThis.fetch = async (url) => {
    requestedUrls.push(url);
    if (url.endsWith("/api/users/missing")) return response({}, false);
    if (url === "/api/users/siskaiskandar") return profileResponse("SiskaIskandar");
    if (url.endsWith("/social-handles")) return response({ handles: [] });
    if (url.includes("/api/follow/")) return response([]);
    return response([]);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const routeUsername = ref("missing");
  const scope = effectScope();
  const data = scope.run(() => useUserProfileData(() => routeUsername.value));
  t.after(() => scope.stop());
  await waitFor(() => !data.loading.value);
  assert.equal(data.userNotFound.value, true);

  routeUsername.value = "siskaiskandar";
  await nextTick();
  await waitFor(() => !data.loading.value);

  assert.equal(data.userNotFound.value, false);
  assert.equal(data.user.value.username, "SiskaIskandar");
  assert.ok(requestedUrls.includes("/api/kudos/user/SiskaIskandar"));
  assert.ok(requestedUrls.includes("/api/badges/user/SiskaIskandar"));
});

test("rapid route changes ignore an older response that arrives after the newer profile", async (t) => {
  const originalFetch = globalThis.fetch;
  let finishSlowProfile;
  globalThis.fetch = async (url) => {
    if (url === "/api/users/slow") {
      return new Promise((resolve) => { finishSlowProfile = resolve; });
    }
    if (url === "/api/users/current") return profileResponse("Current");
    if (url.endsWith("/social-handles")) return response({ handles: [] });
    if (url.includes("/api/follow/")) return response([]);
    return response([]);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const routeUsername = ref("slow");
  const scope = effectScope();
  const data = scope.run(() => useUserProfileData(() => routeUsername.value));
  t.after(() => scope.stop());
  await waitFor(() => typeof finishSlowProfile === "function");

  routeUsername.value = "current";
  await nextTick();
  await waitFor(() => !data.loading.value);
  assert.equal(data.user.value.username, "Current");

  finishSlowProfile(response({}, false));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(data.user.value.username, "Current");
  assert.equal(data.userNotFound.value, false);
});
