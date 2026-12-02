import { onScopeDispose, ref, watch } from "vue";

const socialNetworks = [
  "matrix", "mastodon", "github", "linkedin", "x", "telegram",
  "reddit", "whatsapp", "threads",
];

async function jsonOrEmpty(url, fallback = []) {
  try {
    const response = await fetch(url, { credentials: "include" });
    return response.ok ? await response.json() : fallback;
  } catch {
    return fallback;
  }
}

export function useUserProfileData(usernameSource) {
  const user = ref({});
  const kudos = ref([]);
  const badges = ref([]);
  const teams = ref([]);
  const teamDetail = ref(null);
  const teamKudos = ref([]);
  const followers = ref([]);
  const following = ref([]);
  const isFollowing = ref(false);
  const userNotFound = ref(false);
  const profileError = ref("");
  const loading = ref(true);
  const socialLoading = ref(false);
  const socialOverrides = ref({});
  let requestVersion = 0;

  async function loadNetwork(version, username) {
    if (!username) return;
    const encoded = encodeURIComponent(username);
    const [followersData, followingData, status] = await Promise.all([
      jsonOrEmpty(`/api/follow/${encoded}/followers`),
      jsonOrEmpty(`/api/follow/${encoded}/following`),
      jsonOrEmpty(`/api/follow/${encoded}/status`, {}),
    ]);
    if (version !== requestVersion) return;
    followers.value = Array.isArray(followersData) ? followersData : [];
    following.value = Array.isArray(followingData) ? followingData : [];
    isFollowing.value = !!status?.following;
  }

  async function refreshNetwork() {
    return loadNetwork(requestVersion, user.value.username);
  }

  watch(usernameSource, async (requestedUsername) => {
    const version = ++requestVersion;

    // Clear every user-scoped value before starting the next route request.
    user.value = {};
    kudos.value = [];
    badges.value = [];
    teams.value = [];
    teamDetail.value = null;
    teamKudos.value = [];
    followers.value = [];
    following.value = [];
    isFollowing.value = false;
    userNotFound.value = false;
    profileError.value = "";
    socialLoading.value = false;
    socialOverrides.value = {};
    loading.value = true;

    if (!requestedUsername) {
      userNotFound.value = true;
      loading.value = false;
      return;
    }

    try {
      const profileResponse = await fetch(
        `/api/users/${encodeURIComponent(requestedUsername)}`,
        { credentials: "include" }
      );
      if (version !== requestVersion) return;
      if (!profileResponse.ok) {
        if (profileResponse.status === 409) {
          const errorData = await profileResponse.json().catch(() => ({}));
          if (version === requestVersion) {
            profileError.value = errorData.error || "This username matches more than one account.";
          }
          return;
        }
        userNotFound.value = true;
        return;
      }

      const profileData = await profileResponse.json();
      const profileUser = profileData?.user || profileData;
      if (!profileUser?.username) {
        userNotFound.value = true;
        return;
      }

      // Use the server's canonical username for related API calls, regardless
      // of how the URL was cased.
      const canonical = encodeURIComponent(profileUser.username);
      socialLoading.value = true;
      const [userKudos, userBadges, userTeams, userTeamKudos, socialResponse] =
        await Promise.all([
          jsonOrEmpty(`/api/kudos/user/${canonical}`),
          jsonOrEmpty(`/api/badges/user/${canonical}`),
          jsonOrEmpty(`/api/teams/user/${canonical}`),
          jsonOrEmpty(`/api/teams/user/${canonical}/kudos`),
          jsonOrEmpty(`/api/users/${canonical}/social-handles`, {}),
        ]);
      if (version !== requestVersion) return;

      user.value = profileUser;
      kudos.value = Array.isArray(userKudos) ? userKudos : [];
      badges.value = Array.isArray(userBadges) ? userBadges : [];
      teams.value = Array.isArray(userTeams) ? userTeams : [];
      teamKudos.value = Array.isArray(userTeamKudos) ? userTeamKudos : [];
      if (profileUser.role === "TEAM") {
        teamDetail.value = await jsonOrEmpty(`/api/teams/${canonical}`, null);
        if (version !== requestVersion) return;
      }

      const nextSocial = Object.fromEntries(socialNetworks.map((network) => [network, ""]));
      for (const row of socialResponse?.handles || []) {
        if (Object.hasOwn(nextSocial, row.network)) {
          nextSocial[row.network] = row.handle || "";
        }
      }
      socialOverrides.value = nextSocial;
      socialLoading.value = false;
      await loadNetwork(version, profileUser.username);
    } catch (error) {
      if (version === requestVersion) {
        socialLoading.value = false;
        console.error("Failed to load user profile:", error);
        userNotFound.value = true;
      }
    } finally {
      if (version === requestVersion) loading.value = false;
    }
  }, { immediate: true });

  onScopeDispose(() => { requestVersion += 1; });

  return {
    user, kudos, badges, teams, teamDetail, teamKudos,
    followers, following, isFollowing, userNotFound, profileError, loading,
    socialLoading, socialOverrides, refreshNetwork,
  };
}
