FROM node:24-bookworm-slim AS builder
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY apps/slicer/package.json apps/slicer/tsconfig.json ./apps/slicer/
RUN pnpm install --frozen-lockfile --filter @bambu-sprout/slicer...
COPY apps/slicer ./apps/slicer
RUN pnpm --filter @bambu-sprout/slicer build
RUN pnpm --filter @bambu-sprout/slicer --prod deploy /prod/slicer

FROM ubuntu:24.04 AS runtime
ENV DEBIAN_FRONTEND=noninteractive
ENV NODE_ENV=production
ENV PORT=3002
ENV HOST=0.0.0.0
ENV BAMBU_STUDIO_BIN=/opt/bambu-studio/AppRun
ENV BAMBU_PROFILES_DIR=/opt/bambu-studio/resources/profiles/BBL
ENV BAMBU_USE_XVFB=true

ARG BAMBU_STUDIO_URL=""

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    jq \
    xvfb \
    xauth \
    libgl1 \
    libgl1-mesa-dri \
    libglu1-mesa \
    libegl1 \
    libgomp1 \
    libgtk-3-0t64 \
    libwebkit2gtk-4.1-0 \
    libnss3 \
    libasound2t64 \
    libfuse2t64 \
    libxkbcommon0 \
    libxcb-icccm4 \
    libxcb-image0 \
    libxcb-keysyms1 \
    libxcb-render-util0 \
    libxcb-xinerama0 \
    libxcb-cursor0 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /usr/local/bin/node /usr/local/bin/node

# Download & extract Bambu Studio Linux AppImage (FUSE-free execution via AppRun)
RUN set -eux; \
    url="$BAMBU_STUDIO_URL"; \
    if [ -z "$url" ]; then \
      release_json="$(curl -fsSL https://api.github.com/repos/bambulab/BambuStudio/releases/latest)"; \
      url="$(printf '%s' "$release_json" \
        | jq -r '[.assets[] | select(.name | test("(ubu24|ubu22|ubuntu|linux).*\\.AppImage$"; "i")) | .browser_download_url] | (map(select(test("ubu24"; "i"))) + .)[0] // empty')"; \
    fi; \
    test -n "$url"; \
    curl -fsSL -o /tmp/bambu-studio.AppImage "$url"; \
    chmod +x /tmp/bambu-studio.AppImage; \
    cd /tmp && /tmp/bambu-studio.AppImage --appimage-extract; \
    mv /tmp/squashfs-root /opt/bambu-studio; \
    chmod -R a+rX /opt/bambu-studio; \
    rm -f /tmp/bambu-studio.AppImage

RUN useradd --create-home --shell /bin/bash slicer
WORKDIR /app
COPY --from=builder --chown=slicer:slicer /prod/slicer/package.json ./package.json
COPY --from=builder --chown=slicer:slicer /prod/slicer/node_modules ./node_modules
COPY --from=builder --chown=slicer:slicer /app/apps/slicer/dist ./dist

USER slicer
EXPOSE 3002
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3002}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "dist/server.js"]
