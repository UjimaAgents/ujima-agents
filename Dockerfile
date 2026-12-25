# syntax=docker/dockerfile:1
#
# Ujima Agents — multi-arch Docker image
#
# Build args:
#   UJIMA_VERSION   version tag (e.g. 0.0.51)
#
# The platform tarball must be in docker-build/ujima-*.tar.gz
# (downloaded by the release workflow before this step).

ARG UJIMA_VERSION
ARG TARGETARCH

# ── Stage 1a: Extract amd64 tarball ────────────────────────────────────
FROM scratch AS tarball-amd64
COPY docker-build/ujima-*-linux-x64.tar.gz /tmp/ujima.tar.gz

# ── Stage 1b: Extract arm64 tarball ────────────────────────────────────
FROM scratch AS tarball-arm64
COPY docker-build/ujima-*-linux-arm64.tar.gz /tmp/ujima.tar.gz

# ── Stage 1: Select correct tarball ────────────────────────────────────
FROM tarball-${TARGETARCH} AS tarball

# ── Stage 2: Runtime image ─────────────────────────────────────────────
FROM debian:bookworm-slim

ARG UJIMA_VERSION

LABEL org.opencontainers.image.title="Ujima Agents"
LABEL org.opencontainers.image.description="Framework for building Slack-like teams of AI agents"
LABEL org.opencontainers.image.version="${UJIMA_VERSION}"
LABEL org.opencontainers.image.source="https://github.com/UjimaAgents/ujima-agents"
LABEL org.opencontainers.image.licenses="MIT"

# Install runtime dependencies (glibc, ca-certificates for HTTPS)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

# Copy and extract the platform tarball
COPY --from=tarball /tmp/ujima.tar.gz /tmp/
RUN tar xzf /tmp/ujima.tar.gz -C /opt && \
    rm /tmp/ujima.tar.gz && \
    ln -s /opt/ujima/ujima /usr/local/bin/ujima

# The web UI proxies every API call, so only its port faces outside. The API
# stays on 127.0.0.1:7511 in the container, because it refuses other addresses
# without TLS.
ENV UJIMA_HOME=/data \
    WEB_HOST=0.0.0.0
VOLUME /data
EXPOSE 3452

ENTRYPOINT ["ujima"]
CMD ["start", "--no-open"]
