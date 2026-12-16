#!/bin/bash
# Starts the live viewer inside the container. Run by the control API, which
# pipes this launch's VNC password on stdin. Idempotent for the same password.
set -u
export DISPLAY=:1

IFS= read -r password || true
if [ -z "${password:-}" ]; then
  echo "no viewer password was given" >&2
  exit 2
fi

passfile=/tmp/.autohydra-vnc-pass
origins="${AUTOHYDRA_VIEWER_ORIGINS:-http://127.0.0.1:6080 http://localhost:6080}"
up() { curl -fsS -o /dev/null http://127.0.0.1:6080/vnc.html 2>/dev/null; }

if up && [ "$(cat "$passfile" 2>/dev/null)" = "$password" ] \
   && pgrep -f '^x11vnc -display :1.*-passwdfile' >/dev/null; then
  exit 0
fi

pkill -f '^[^ ]*python[^ ]* [^ ]*websockify --web=/usr/share/novnc' >/dev/null 2>&1 || true
pkill -f '^x11vnc -display :1' >/dev/null 2>&1 || true
for _ in $(seq 1 40); do
  pgrep -f '^x11vnc -display :1' >/dev/null || pgrep -f '^[^ ]*python[^ ]* [^ ]*websockify --web=/usr/share/novnc' >/dev/null || break
  sleep 0.25
done

rm -f "$passfile"
(umask 077; printf '%s\n' "$password" > "$passfile")

setsid x11vnc -display :1 -forever -shared -localhost -passwdfile "$passfile" \
  -rfbport 5900 -nobell -quiet >/tmp/x11vnc.log 2>&1 </dev/null &
# Only the noVNC page served here may open the socket.
setsid websockify --web=/usr/share/novnc \
  --auth-plugin=websockify.auth_plugins.ExpectOrigin \
  --auth-source="$origins" \
  6080 127.0.0.1:5900 >/tmp/novnc.log 2>&1 </dev/null &

for _ in $(seq 1 40); do
  up && exit 0
  sleep 0.25
done

echo "noVNC did not become ready; see /tmp/novnc.log" >&2
exit 1
