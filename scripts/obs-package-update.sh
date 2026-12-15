#!/bin/bash
# Copyright © 2025–present Lubos Kocman and openSUSE contributors
# SPDX-License-Identifier: Apache-2.0
#
# Proposes updates of the kudos packages on src.opensuse.org to the latest
# commit of openSUSE/kudos main, as pull requests from OBS_BOT_USER's forks
# (made on first use; reruns refresh the open pull request). A maintainer
# reviews and merges; OBS builds through scmsync and production picks the
# build up with its regular `zypper dup`. Run by
# .github/workflows/obs-package.yml after every merge to main; works the same
# locally with DRY_RUN=1 (needs git-lfs, python3, curl, diffutils,
# obs-service-obs_scm, obs-service-set_version and obs-service-node_modules
# 2.4.x: newer versions refuse the --cpio layout kudos-node-modules uses).
#
#   kudos/kudos               every new commit
#   kudos/kudos-node-modules  only when package-lock.json changed; kudos then
#                             requires the matching kudos-node-modules(lock),
#                             so that pull request has to be merged first
#
#   OBS_PACKAGES   which packages (default: "kudos-node-modules kudos")
#   OBS_BOT_USER   account that forks and proposes (not needed with DRY_RUN)
#   OBS_BOT_TOKEN  its src.opensuse.org token, repository: Read and Write
#   DRY_RUN=1      prepare the commits and show them; no push, no pull request
set -euo pipefail

GITEA=https://src.opensuse.org
ORG=kudos
UPSTREAM=https://github.com/openSUSE/kudos
PACKAGES="${OBS_PACKAGES:-kudos-node-modules kudos}"
if [ -z "${DRY_RUN:-}" ]; then
    : "${OBS_BOT_USER:?set OBS_BOT_USER}" "${OBS_BOT_TOKEN:?set OBS_BOT_TOKEN (or DRY_RUN=1)}"
fi
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

LATEST=$(git ls-remote "$UPSTREAM.git" refs/heads/main | cut -f1)
curl -fsSL "https://raw.githubusercontent.com/openSUSE/kudos/$LATEST/package-lock.json" >"$WORK/package-lock.json"
# What kudos-node-modules is built from right now; kudos requires the same.
curl -fsSL "$GITEA/api/v1/repos/$ORG/kudos-node-modules/raw/package-lock.json?ref=main" >"$WORK/node-modules-lock.json"

api() {
    # On errors Gitea says why (e.g. a missing token scope); show that even
    # when the caller discards the output.
    local out
    if ! out=$(curl -sS --fail-with-body -H "Authorization: token $OBS_BOT_TOKEN" -H "Content-Type: application/json" "$@"); then
        echo "src.opensuse.org: $out" >&2
        return 22
    fi
    printf '%s\n' "$out"
}

# Run the manual services from _service, as `osc service manualrun` does:
# each writes to its own directory and its files replace the package's.
run_services() {
    # The snapshots are only LFS pointers here and get regenerated; the
    # node_modules service would otherwise try to read the old cpio.
    rm -f ./*.obscpio
    python3 - <<'EOF'
import os, shutil, subprocess, tempfile
import xml.etree.ElementTree as ET

for svc in ET.parse("_service").getroot().iter("service"):
    if svc.get("mode") != "manual":
        continue
    name = svc.get("name")
    out = tempfile.mkdtemp()
    cmd = [f"/usr/lib/obs/service/{name}"]
    for p in svc.iter("param"):
        cmd += [f"--{p.get('name')}", p.text or ""]
    print("running", name, flush=True)
    subprocess.run(cmd + ["--outdir", out], check=True)
    for f in os.listdir(out):
        shutil.copy2(os.path.join(out, f), f)
    shutil.rmtree(out)
EOF
}

# What changed between the package's package-lock.json and upstream's, for
# the .changes entry and the pull request. Writes the entry's bullet lines to
# $WORK/bumps and review warnings (new licenses, Prisma) to $WORK/review.
lock_diff() {
    OLD="$1" NEW="$2" PKGJSON="$3" BUMPS="$WORK/bumps" REVIEW="$WORK/review" python3 - <<'EOF'
import json, os

def load(path):
    pkgs = json.load(open(path)).get("packages", {})
    return {k: v for k, v in pkgs.items() if k}

old, new = load(os.environ["OLD"]), load(os.environ["NEW"])
pj = json.load(open(os.environ["PKGJSON"]))
direct = {f"node_modules/{n}" for key in ("dependencies", "devDependencies", "optionalDependencies")
          for n in pj.get(key, {})}

def name(key):
    return key.rsplit("node_modules/", 1)[-1]

bumps, others = [], 0
for key in sorted(set(old) | set(new)):
    a, b = old.get(key, {}).get("version"), new.get(key, {}).get("version")
    if a == b:
        continue
    if key in direct:
        bumps.append(f"  * {name(key)} {a or 'new'} -> {b or 'removed'}")
    else:
        others += 1
if others:
    bumps.append(f"  * {others} indirect dependency change(s)")

licenses = lambda pkgs: {v.get("license") or "MISSING" for v in pkgs.values()}
review = []
added = sorted(licenses(new) - licenses(old))
if added:
    review.append("New license expressions in the tree; update License: and the "
                  "Legal-Review-Notice in the spec (see CLAUDE.md): " + ", ".join(added))
for engine in ("node_modules/prisma", "node_modules/@prisma/engines"):
    a, b = old.get(engine, {}).get("version"), new.get(engine, {}).get("version")
    if a != b:
        review.append(f"{name(engine)} {a} -> {b}: the bundled Prisma engines "
                      "(libquery_engine, schema-engine, *.wasm) must be replaced "
                      "by hand to match.")

open(os.environ["BUMPS"], "w").write("\n".join(bumps) + "\n")
open(os.environ["REVIEW"], "w").write("\n".join(review) + ("\n" if review else ""))
EOF
}

prepend_changes() {
    local pkg="$1" text="$2"
    {
        printf -- '-------------------------------------------------------------------\n'
        printf '%s - %s\n\n' "$(LC_ALL=C date -u '+%a %b %d %H:%M:%S UTC %Y')" "${CHANGES_AUTHOR:-Lubos.Kocman@suse.com}"
        printf '%s\n\n' "$text"
        cat "$pkg.changes"
    } >"$pkg.changes.new"
    mv "$pkg.changes.new" "$pkg.changes"
}

# Push the branch to the bot's fork and open or refresh the pull request.
propose() {
    local pkg="$1" title="$2" body="$3"
    local branch="$pkg-update"
    if [ -n "${DRY_RUN:-}" ]; then
        printf '%s\n\n%s\n' "$title" "$body"
        echo "DRY_RUN: not pushing to $GITEA/${OBS_BOT_USER:-<bot>}/$pkg, no pull request."
        return
    fi
    if ! api "$GITEA/api/v1/repos/$OBS_BOT_USER/$pkg" >/dev/null 2>&1; then
        api -X POST -d '{}' "$GITEA/api/v1/repos/$ORG/$pkg/forks" >/dev/null
        echo "Forked $ORG/$pkg to $OBS_BOT_USER"
    fi
    local auth
    auth=$(printf '%s:%s' "$OBS_BOT_USER" "$OBS_BOT_TOKEN" | base64 -w0)
    [ -n "${GITHUB_ACTIONS:-}" ] && echo "::add-mask::$auth"
    # The token goes in a header for this one push (git-lfs uses it too),
    # never into a remote URL or .git/config.
    # The LFS upload of a snapshot sometimes gets a 502 from the server; a
    # retry a little later goes through.
    local try
    for try in 1 2 3; do
        git -c http.extraHeader="Authorization: Basic $auth" \
            push -q --force "$GITEA/$OBS_BOT_USER/$pkg.git" "HEAD:$branch" && break
        [ "$try" = 3 ] && return 1
        echo "Push failed, retrying in $((try * 30))s"
        sleep $((try * 30))
    done

    local payload open
    payload=$(TITLE="$title" BODY="$body" HEAD="$OBS_BOT_USER:$branch" python3 -c '
import json, os
print(json.dumps({"title": os.environ["TITLE"], "body": os.environ["BODY"], "head": os.environ["HEAD"], "base": "main"}))')
    open=$(api "$GITEA/api/v1/repos/$ORG/$pkg/pulls?state=open&limit=50" | BOT="$OBS_BOT_USER" BRANCH="$branch" python3 -c '
import json, os, sys
for pr in json.load(sys.stdin):
    head = pr["head"]
    if head["ref"] == os.environ["BRANCH"] and (head.get("repo") or {}).get("owner", {}).get("login") == os.environ["BOT"]:
        print(pr["number"])
        break')
    if [ -n "$open" ]; then
        # The force-push already updated it; keep title and text current.
        api -X PATCH -d "$payload" "$GITEA/api/v1/repos/$ORG/$pkg/pulls/$open" >/dev/null
        echo "Updated $GITEA/$ORG/$pkg/pulls/$open"
    else
        open=$(api -X POST -d "$payload" "$GITEA/api/v1/repos/$ORG/$pkg/pulls" | python3 -c 'import json, sys; print(json.load(sys.stdin)["number"])')
        echo "Opened $GITEA/$ORG/$pkg/pulls/$open"
    fi
}

for PKG in $PACKAGES; do
    echo "=== $PKG"
    cd "$WORK"
    # Large files stay LFS pointers: snapshots are regenerated anyway. The
    # services find the spec by the directory's name, as in an osc checkout.
    GIT_LFS_SKIP_SMUDGE=1 git clone -q "$GITEA/$ORG/$PKG.git" "$WORK/$PKG"
    cd "$WORK/$PKG"
    git lfs install --local >/dev/null
    git switch -q -c "$PKG-update"

    if [ "$LATEST" = "$(sed -n 's/^commit: //p' "$PKG.obsinfo")" ]; then
        echo "Up to date (${LATEST:0:12})."
        continue
    fi
    if [ "$PKG" = kudos-node-modules ] && cmp -s package-lock.json "$WORK/package-lock.json"; then
        echo "package-lock.json unchanged, nothing to rebuild."
        continue
    fi

    cp package-lock.json "$WORK/old-lock.json" 2>/dev/null || echo '{}' >"$WORK/old-lock.json"
    run_services
    VERSION=$(sed -n 's/^version: //p' "$PKG.obsinfo")
    SNAPSHOT="$UPSTREAM/commit/$(sed -n 's/^commit: //p' "$PKG.obsinfo")"
    REVIEW=""
    LINKED=""

    if [ "$PKG" = kudos-node-modules ]; then
        lock_diff "$WORK/old-lock.json" package-lock.json package.json
        REVIEW=$(cat "$WORK/review")
        prepend_changes "$PKG" "$(printf -- '- Update to kudos %s (package-lock.json changed):\n%s%s' \
            "$VERSION" "$(cat "$WORK/bumps")" \
            "$([ -z "$REVIEW" ] && printf '\n- License unchanged.')")"
    elif ! cmp -s package-lock.json "$WORK/node-modules-lock.json"; then
        LINKED="package-lock.json changed: merge the open kudos-node-modules pull request first, kudos requires the matching kudos-node-modules(lock)."
    fi
    # obs_scm's changesgenerate writes the kudos entry itself, one line per
    # commit; fold Weblate's many per-language commits into one line.
    if [ "$PKG" = kudos ]; then
        python3 - "$PKG.changes" <<'EOF'
import re, sys
path = sys.argv[1]
text = open(path).read()
sep = "-" * 67 + "\n"
first, _, rest = text[len(sep):].partition(sep)
langs, lines = [], []
for line in first.splitlines(keepends=True):
    m = re.fullmatch(r"  \* Translated using Weblate \((.+)\)\n", line)
    if m:
        if not langs:
            lines.append(None)  # where the summary goes
        if m.group(1) not in langs:
            langs.append(m.group(1))
    else:
        lines.append(line)
summary = "  * Update translations: " + ", ".join(sorted(langs)) + "\n"
first = "".join(summary if l is None else l for l in lines)
open(path, "w").write(sep + first + (sep + rest if rest else ""))
EOF
    fi

    if [ -z "$(git status --porcelain)" ]; then
        echo "Up to date."
        continue
    fi
    git add -A
    git -c user.name="${GIT_AUTHOR_NAME:-Kudos package bot}" -c user.email="${GIT_AUTHOR_EMAIL:-noreply@opensuse.org}" \
        commit -q -m "Update to $VERSION" -m "Snapshot of $SNAPSHOT"
    git show --stat --format='%s%n%n%b' HEAD

    CHANGES=$(awk 'NR > 1 && /^-{67}$/ { exit } { print }' "$PKG.changes")
    TITLE="Update to $VERSION"
    BODY="Automated update to upstream main, $SNAPSHOT."
    NOTES=$(printf '%s\n%s\n' "$LINKED" "$REVIEW" | sed '/^$/d; s/^/- /')
    if [ -n "$NOTES" ]; then
        # Not mergeable as is; keep it from being merged by accident.
        TITLE="WIP: $TITLE"
        BODY+=$'\n\n**Needs a maintainer:**\n\n'"$NOTES"
    fi
    BODY+=$'\n\nReview the .changes entry before merging:\n\n```\n'"$CHANGES"$'\n```\n'
    propose "$PKG" "$TITLE" "$BODY"
done
