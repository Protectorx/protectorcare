# Self-hosted, in-region anti-malware scanner for ProtectorCare uploads.
# Combines the official ClamAV daemon with a tiny Node HTTP API in one image so it deploys as a
# single service (Fly.io / Cloud Run / any Docker host). Participant files are scanned locally and
# shared with NO third party — the opposite of VirusTotal's public API.
#
# The official clamav/clamav image is Alpine-based and already ships clamd + freshclam + the TCP
# listener on 3310. If you switch to a Debian-tagged variant, replace the apk line with apt-get.
FROM clamav/clamav:1.4

USER root

# Node runtime for the HTTP wrapper (clamd itself is native C, already present).
RUN apk add --no-cache nodejs npm

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY server.mjs ./
COPY clamd.conf /etc/clamav/clamd.conf
COPY start.sh /usr/local/bin/start.sh

RUN chmod +x /usr/local/bin/start.sh \
 && mkdir -p /run/clamav /var/lib/clamav \
 && chown -R clamav:clamav /run/clamav /var/lib/clamav /app

USER clamav

ENV PORT=8080 \
    CLAMD_HOST=127.0.0.1 \
    CLAMD_PORT=3310
EXPOSE 8080

# start-period is long: the first boot downloads the ~250 MB signature DB before clamd is ready.
HEALTHCHECK --interval=30s --timeout=10s --start-period=240s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/health >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/usr/local/bin/start.sh"]
