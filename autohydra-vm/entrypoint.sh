#!/bin/bash
set -e

export DISPLAY=:1
export HOME=/home/autohydra

# Docker restarts can leave the old X lock/socket behind in the container layer.
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1 2>/dev/null || true
mkdir -p /tmp/.X11-unix 2>/dev/null || true
chmod 1777 /tmp/.X11-unix 2>/dev/null || true

Xvfb :1 -screen 0 1440x900x24 -nolisten tcp &
XVFB_PID=$!

for _ in $(seq 1 50); do
  xdpyinfo -display :1 >/dev/null 2>&1 && break
  sleep 0.2
done
if ! xdpyinfo -display :1 >/dev/null 2>&1; then
  echo "Xvfb failed to start" >&2
  exit 1
fi

# One session bus for the desktop.
eval "$(dbus-launch --sh-syntax)"

xfce4-session >/tmp/xfce.log 2>&1 &

echo "autohydra-vm desktop ready on :1 (live viewer starts on first open)"

cleanup() {
  pkill -f 'websockify --web=/usr/share/novnc' 2>/dev/null || true
  pkill -f 'x11vnc -display :1' 2>/dev/null || true
  kill "$XVFB_PID" 2>/dev/null || true
  rm -f /tmp/.X1-lock /tmp/.X11-unix/X1 2>/dev/null || true
}
trap cleanup TERM INT
wait
