#!/bin/bash
# Start AutoHydra: the virtual computer and the automation platform. Run from anywhere.
#
#   bash autohydra-vm/start.sh            desktop VM + control API + platform
#   bash autohydra-vm/start.sh --no-vm    platform only (no Docker Desktop needed)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
IMAGE="autohydra-vm:latest"
NAME="autohydra-vm"
NO_VM=0
for arg in "$@"; do
  case "$arg" in
    --no-vm) NO_VM=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

if [ "$NO_VM" -eq 1 ]; then
  # The platform auto-launches Docker on boot unless this is set.
  export PLATFORM_NO_VM=1
fi

API_PID=""

if [ "$NO_VM" -eq 0 ]; then
  if ! docker info >/dev/null 2>&1; then
    echo "Docker is not running. Start Docker Desktop, then re-run this script." >&2
    exit 1
  fi

  if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    echo "Building $IMAGE (first run only, a few minutes)..."
    docker build -t "$IMAGE" "$HERE"
  fi

  if docker container inspect "$NAME" >/dev/null 2>&1; then
    if [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" != "true" ]; then
      docker start "$NAME" >/dev/null
    fi
  else
    docker run -d --name "$NAME" --hostname autohydra-vm \
      -p 127.0.0.1:6080:6080 \
      -v autohydra-vm-home:/home/autohydra \
      "$IMAGE" >/dev/null
  fi

  echo "Waiting for the desktop container ..."
  for _ in $(seq 1 120); do
    if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)" = "true" ]; then
      break
    fi
    sleep 0.5
  done

  # The control API is a separate process; start it unless it is already up.
  # The live noVNC viewer itself starts on demand when the viewer page opens.
  # Any HTTP answer means it is up: the API answers 401 without a token.
  if ! curl -sS -o /dev/null "http://127.0.0.1:8790/health" 2>/dev/null; then
    node "$HERE/server/server.mjs" &
    API_PID=$!
  fi

  echo "Waiting for the VM control API ..."
  for _ in $(seq 1 120); do
    if curl -sS -o /dev/null "http://127.0.0.1:8790/health" 2>/dev/null; then
      echo "Desktop: http://127.0.0.1:8790/ (after signing in; live noVNC starts on first open)"
      break
    fi
    sleep 0.5
  done
else
  echo "--no-vm: skipping the desktop container and VM control API."
  echo "Workspace file tools and machine-scope host commands still work."
  echo "Workspace shell commands need Docker and the $IMAGE image; run without --no-vm once to build it."
fi

if ! curl -fsS -o /dev/null "http://127.0.0.1:11434/api/tags" 2>/dev/null; then
  echo "Note: Ollama is not running; local-model tasks will fail until you start it."
fi

cleanup() {
  if [ -n "${API_PID:-}" ]; then
    kill "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

echo "AutoHydra: http://127.0.0.1:8791"
echo "Sign your browser in from another terminal with:  ./hydra open"
node "$HERE/platform/server.mjs"