#!/usr/bin/env bash
# One-time migration from the old starnet-vm names to autohydra-vm.
#
# Run this AFTER building autohydra-vm:latest and BEFORE starting the new
# container. It copies the old container home to the new volume, rewrites
# workspace paths in platform.json, and removes disposable old sandboxes.
#
# Usage:
#   bash scripts/migrate-to-autohydra.sh              # dry run
#   bash scripts/migrate-to-autohydra.sh --apply      # perform migration
#   bash scripts/migrate-to-autohydra.sh --apply --skip-volume
#
# The old container, image and volume are intentionally kept as a rollback.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OLD_IMAGE="${OLD_IMAGE:-starnet-vm:latest}"
OLD_CONTAINER="${OLD_CONTAINER:-starnet-vm}"
OLD_VOLUME="${OLD_VOLUME:-starnet-vm-home}"
NEW_IMAGE="${NEW_IMAGE:-autohydra-vm:latest}"
NEW_CONTAINER="${NEW_CONTAINER:-autohydra-vm}"
NEW_VOLUME="${NEW_VOLUME:-autohydra-vm-home}"
NEW_USER="${NEW_USER:-autohydra}"

APPLY=0
SKIP_VOLUME=0
FORCE_VOLUME=0

for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --skip-volume) SKIP_VOLUME=1 ;;
    --force-volume) FORCE_VOLUME=1 ;;
    -h|--help)
      sed -n '2,18p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

say() { printf '%s\n' "$*"; }
run() {
  if [ "$APPLY" -eq 1 ]; then
    "$@"
  else
    printf '  [dry-run] %s\n' "$*"
  fi
}

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is not available" >&2
  exit 1
fi

say "Migration: $OLD_CONTAINER -> $NEW_CONTAINER"
say "Volume:    $OLD_VOLUME -> $NEW_VOLUME"
say "Mode:      $([ "$APPLY" -eq 1 ] && echo APPLY || echo DRY-RUN)"
say ""

if [ "$SKIP_VOLUME" -eq 0 ]; then
  if ! docker image inspect "$NEW_IMAGE" >/dev/null 2>&1; then
    echo "New image $NEW_IMAGE does not exist. Build autohydra-vm first." >&2
    exit 1
  fi
  if ! docker volume inspect "$OLD_VOLUME" >/dev/null 2>&1; then
    say "Old volume $OLD_VOLUME does not exist; creating a fresh new volume."
  fi

  NEW_UID="$(docker run --rm --entrypoint id "$NEW_IMAGE" -u "$NEW_USER" 2>/dev/null || true)"
  NEW_GID="$(docker run --rm --entrypoint id "$NEW_IMAGE" -g "$NEW_USER" 2>/dev/null || true)"
  if ! printf '%s' "$NEW_UID" | grep -Eq '^[0-9]+$' || ! printf '%s' "$NEW_GID" | grep -Eq '^[0-9]+$'; then
    echo "Could not determine the $NEW_USER UID/GID in $NEW_IMAGE." >&2
    exit 1
  fi
  UID_GID="$NEW_UID:$NEW_GID"
  say "New account ownership: $UID_GID"

  if docker volume inspect "$NEW_VOLUME" >/dev/null 2>&1; then
    if [ "$FORCE_VOLUME" -eq 1 ]; then
      say "Removing existing $NEW_VOLUME because --force-volume was given."
      if docker ps -a --format '{{.Names}}' | grep -qx "$NEW_CONTAINER"; then
        run docker rm -f "$NEW_CONTAINER"
      fi
      run docker volume rm "$NEW_VOLUME"
    else
      say "New volume $NEW_VOLUME already exists; skipping volume copy."
      say "Use --force-volume to replace it."
      SKIP_VOLUME=1
    fi
  fi

  if [ "$SKIP_VOLUME" -eq 0 ]; then
    run docker volume create "$NEW_VOLUME"
    if docker volume inspect "$OLD_VOLUME" >/dev/null 2>&1; then
      run docker run --rm --user root --entrypoint sh \
        -v "$OLD_VOLUME:/from:ro" \
        -v "$NEW_VOLUME:/to" \
        "$NEW_IMAGE" \
        -c "cp -a /from/. /to/ && chown -R $UID_GID /to"
    fi
  fi
fi

if docker ps --format '{{.Names}}' | grep -qx "$OLD_CONTAINER"; then
  say "Stopping old container $OLD_CONTAINER (kept for rollback)."
  run docker stop "$OLD_CONTAINER"
fi

say "Removing disposable old sandbox containers (starnet-ws-*)."
while IFS= read -r name; do
  if [ -n "$name" ]; then
    run docker rm -f "$name"
  fi
done < <(docker ps -a --filter 'name=starnet-ws-' --format '{{.Names}}' 2>/dev/null || true)

if [ "$APPLY" -eq 1 ]; then
  node "$ROOT/scripts/migrate-workspace-paths.mjs" --apply
else
  node "$ROOT/scripts/migrate-workspace-paths.mjs"
fi

say ""
say "Migration steps completed."
say "Rollback resources, if still present:"
say "  $OLD_CONTAINER, $OLD_IMAGE, $OLD_VOLUME"
say "Start the new stack with:"
say "  bash $ROOT/autohydra-vm/start.sh"
