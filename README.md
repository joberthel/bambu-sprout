# Bambu Sprout

Open-source, cloud-independent remote dashboard (PWA) for Bambu Lab 3D printers running in **LAN & Developer Mode**.

## Architecture

- **`apps/api`**: Fastify gateway serving the built PWA, WebSocket telemetry (`/ws`), printer control & SD card endpoints (`/api/...`), and proxying the `go2rtc` fMP4 camera stream (`/api/camera/stream.mp4`).
- **`apps/web`**: Mobile-first Vue 3 + Tailwind CSS v4 + shadcn-vue PWA.
- **`go2rtc`** & **`cloudflared`**: Deployed via `docker-compose.yml` for RTSPS-to-fMP4 remuxing and Cloudflare Zero Trust access.

## Local Development

1. Install dependencies:
   ```bash
   pnpm install
   ```
2. Copy `.env.example` to `.env` and fill in your printer credentials (`BAMBU_IP`, `BAMBU_SERIAL`, `BAMBU_ACCESS_CODE`).
3. Start API and web dev servers in parallel:
   ```bash
   pnpm dev
   ```

## Scripts

- `pnpm dev` — Run `apps/api` (`tsx watch`) and `apps/web` (Vite) in parallel
- `pnpm build` — Build PWA and API for production
- `pnpm lint` / `pnpm lint:fix` — Run ESLint (`@antfu/eslint-config`)
- `pnpm typecheck` — Run TypeScript typechecks across workspaces
- `pnpm test` / `pnpm test:cov` — Run Vitest unit tests and v8 coverage (`>= 80%`)
