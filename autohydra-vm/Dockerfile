FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:1

RUN apt-get update && apt-get install -y --no-install-recommends \
      xfce4 xfce4-terminal xfce4-taskmanager thunar \
      xvfb x11vnc x11-utils novnc websockify dbus-x11 \
      chromium xdotool imagemagick xclip \
      fonts-dejavu fonts-liberation \
      curl ca-certificates sudo procps less nano \
    && rm -rf /var/lib/apt/lists/*

# Chromium inside a container cannot use its setuid sandbox; allow it to run.
RUN mkdir -p /etc/chromium.d && \
    printf 'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --disable-dev-shm-usage --test-type"\n' \
      > /etc/chromium.d/autohydra

RUN useradd -m -s /bin/bash -G sudo autohydra \
    && echo 'autohydra ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/autohydra \
    && chmod 0440 /etc/sudoers.d/autohydra

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY start-viewer.sh /usr/local/bin/start-viewer.sh
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/start-viewer.sh

USER autohydra
WORKDIR /home/autohydra
ENV HOME=/home/autohydra

EXPOSE 5900 6080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
