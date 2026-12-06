#!/bin/bash
# Started on demand by the control API. Keep this idempotent: multiple viewer
# requests may race, and the container may already have both processes.
set -u
export DISPLAY=:1

if curl -fsS -o /dev/null http://127.0.0.1:6080/vnc.html 2>/dev/null; then
  exit 0
fi

pkill -f 'x11vnc -display :1' >/dev/null 2>&1 || true
pkill -f 'websockify --web=/usr/share/novnc' >/dev/null 2>&1 || true

setsid x11vnc -display :1 -forever -shared -nopw -rfbport 5900 -nobell -quiet \
  >/tmp/x11vnc.log 2>&1 </dev/null &
setsid websockify --web=/usr/share/novnc 6080 127.0.0.1:5900 \
  >/tmp/novnc.log 2>&1 </dev/null &

for _ in $(seq 1 40); do
  if curl -fsS -o /dev/null http://127.0.0.1:6080/vnc.html 2>/dev/null; then
    exit 0
  fi
  sleep 0.25
done

echo "noVNC did not become ready; see /tmp/novnc.log" >&2
exit 1
