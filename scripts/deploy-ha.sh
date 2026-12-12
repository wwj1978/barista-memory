#!/usr/bin/env bash
#
# Deploy the local Home Assistant add-on (PD01) over SSH.
#
# The add-on has no `image:`, so Home Assistant builds it on the host from
# /local_apps/barista_memory_pd01. Home Assistant wants config.yaml next to the
# Dockerfile; the repository keeps it in hassio/barista-memory/. This script
# flattens the two from `git archive HEAD` (so only committed files travel),
# sends them with tar (the SSH add-on has no rsync), and has Home Assistant
# update or rebuild the add-on. See deploy/HA-LOCAL.md.
#
#   scripts/deploy-ha.sh             deploy HEAD and update the add-on
#   scripts/deploy-ha.sh --no-update send the files only
#   scripts/deploy-ha.sh --dry-run   show what would be sent
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$HERE/.env" ] && { set -a; . "$HERE/.env"; set +a; }
HA_SSH="${HA_SSH:-hassio}"                       # an alias in ~/.ssh/config
HA_DIR="${HA_ADDON_DIR:-/local_apps/barista_memory_pd01}"
HA_SLUG="${HA_ADDON_SLUG:-local_barista_memory_pd01}"

update=1; dry=0
for arg in "$@"; do
  case "$arg" in
    --no-update) update=0 ;;
    --dry-run) dry=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

cd "$HERE"
if [ -n "$(git status --porcelain)" ]; then
  echo "working tree is not clean; commit or stash first" >&2; exit 1
fi
if [ "$(git rev-parse HEAD)" != "$(git rev-parse '@{upstream}')" ]; then
  echo "HEAD is not pushed; run git push first" >&2; exit 1
fi

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
git archive HEAD src web assets Dockerfile run.sh package.json package-lock.json tsconfig.json | tar -x -C "$stage"
git archive HEAD hassio/barista-memory | tar -x -C "$stage"
cp -R "$stage/hassio/barista-memory/." "$stage/"
rm -rf "$stage/hassio"

version="$(sed -n 's/^version: *"\{0,1\}\([^"]*\)"\{0,1\} *$/\1/p' "$stage/config.yaml")"
[ -n "$version" ] || { echo "no version in config.yaml" >&2; exit 1; }
echo "deploying $(git rev-parse --short HEAD), add-on version $version"

if [ "$dry" = 1 ]; then
  (cd "$stage" && find . -type f | sort | sed 's#^\./##' | head -40)
  echo "... $(find "$stage" -type f | wc -l | tr -d ' ') files in all (dry run, nothing sent)"
  exit 0
fi

have="$(ssh -o BatchMode=yes "$HA_SSH" "ha addons info $HA_SLUG 2>/dev/null | sed -n 's/^version: *//p'" || true)"
if [ "$have" = "$version" ] && [ "$update" = 1 ]; then
  echo "version $version is already installed; will rebuild instead of update (bump version in config.yaml to avoid that)"
fi

# Old sources go first so a file deleted in git does not linger in the build.
ssh -o BatchMode=yes "$HA_SSH" "mkdir -p '$HA_DIR' && cd '$HA_DIR' && rm -rf src web assets translations"
COPYFILE_DISABLE=1 tar -C "$stage" -cf - . | ssh -o BatchMode=yes "$HA_SSH" "tar -C '$HA_DIR' -xf -"
echo "files sent to $HA_SSH:$HA_DIR"

[ "$update" = 1 ] || exit 0
if [ "$have" = "$version" ]; then
  ssh "$HA_SSH" "ha addons rebuild $HA_SLUG"
else
  ssh "$HA_SSH" "ha store reload >/dev/null && sleep 8 && ha addons update $HA_SLUG"
fi
now="$(ssh "$HA_SSH" "ha addons info $HA_SLUG | sed -n 's/^\(state\|version\): *//p'" | paste -sd' ' -)"
echo "add-on now: $now"
