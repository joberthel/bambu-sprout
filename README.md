# Bambu Sprout

Open-source, cloud-independent remote dashboard (PWA) for **Bambu Lab P2S** (and LAN-enabled Bambu Lab 3D printers with AMS 2 Pro) running in **LAN & Developer Mode**.

## Architecture

Bambu Sprout runs as a single-origin gateway so remote access can be protected by one Cloudflare Zero Trust Access policy:

- **`apps/api`**: Fastify backend serving the built Vue 3 PWA (`/`), live WebSocket telemetry (`/ws`), Zod-validated control and unified Printer Storage endpoints covering **Internal Storage (Port 6000)** & **USB Stick (FTPS Port 990)** (`/api/...`), and proxying the `go2rtc` fMP4 live stream (`/api/camera/stream.mp4`) and snapshots (`/api/camera/snapshot.jpg`).
- **`apps/web`**: Mobile-first, installable Vue 3 + Tailwind CSS v4 + shadcn-vue PWA with live telemetry, fMP4 camera feed, job controls, XY/Z jog & temperature/fan drawer, HMS alert banner, AMS 2 Pro panel, and Printer Storage (Internal Storage & USB Stick) file & timelapse browser.
- **`go2rtc`** & **`cloudflared`**: Deployed alongside `bambu-app` via `docker-compose.yml` on a private Docker bridge network for RTSPS-to-fMP4 camera remuxing and Zero Trust remote access without exposing ports on your LAN.

## Printer Prerequisites (Bambu Lab P2S)

On the printer touchscreen (**Settings → Network / LAN**), enable:

1. **LAN Only Mode**
2. **Developer Mode** (required for LAN MQTT control commands)
3. **LAN Only Liveview** (required for local RTSPS camera streaming on port `322`)

Note your printer's **IP Address**, **Serial Number**, and **Access Code** from the network screen.

> **Camera note:** `go2rtc` remuxes the P2S RTSPS stream (port `322`) to fMP4 for mobile browsers and works alongside desktop viewers such as Bambu Studio. Bambu Sprout aborts upstream camera requests when tabs close or move to the background to save bandwidth and battery.

## Local Development

Install dependencies first (Node `>= 22`, `pnpm`):

```bash
pnpm install
```

### 1. Mock Simulator Mode (`BAMBU_MOCK=true`)

Develop and test the full dashboard without a physical printer. Runs a simulated P2S + AMS 2 Pro bridge (with storage capacity telemetry and a UI button to toggle sample HMS alerts) and a mock unified storage server covering Internal Storage & USB Stick files/timelapses:

```bash
BAMBU_MOCK=true pnpm dev
```

Printer credentials (`BAMBU_IP`, `BAMBU_SERIAL`, `BAMBU_ACCESS_CODE`) are not required in mock mode.

### 2. Live Read-Only Mode (`BAMBU_READ_ONLY=true`)

Connect to your real P2S for live MQTT telemetry, AMS 2 Pro status, Internal Storage (Port 6000) & USB Stick (FTPS Port 990) file listings, and camera streaming while blocking all mutating `/api/printer/*` endpoints with `403 Forbidden`:

```bash
cp .env.example .env
# Fill in BAMBU_IP, BAMBU_SERIAL, BAMBU_ACCESS_CODE (and GO2RTC_URL if running go2rtc locally)
BAMBU_READ_ONLY=true pnpm dev
```

### 3. Live Control Mode (`.env`)

Copy `.env.example` to `.env`, set `BAMBU_IP`, `BAMBU_SERIAL`, `BAMBU_ACCESS_CODE` (and `GO2RTC_URL=http://127.0.0.1:1984` if running `go2rtc`), then run:

```bash
pnpm dev
```

Vite serves the web UI at `http://localhost:5173` and proxies `/api` and `/ws` to Fastify on `http://localhost:3001`.

## Docker Compose & Cloudflare Zero Trust Deployment

The included `docker-compose.yml` runs `go2rtc`, `bambu-app`, and `cloudflared` on an isolated Docker Compose bridge network with **no published host ports**:

- `bambu-app` runs as non-root `USER node`, listens on `0.0.0.0:3001` inside the bridge network, serves the built PWA + API + WebSocket from a single origin, includes a Docker `HEALTHCHECK` against `/api/health`, and connects to `go2rtc` at `http://go2rtc:1984`.
- `cloudflared` forwards authenticated tunnel requests directly to `http://bambu-app:3001` over the bridge network.

### Setup Steps

1. Create `.env` from `.env.example` and configure:
   - `BAMBU_IP`, `BAMBU_SERIAL`, `BAMBU_ACCESS_CODE`
   - `CF_TUNNEL_TOKEN` (from your Cloudflare Zero Trust tunnel)
2. In the **Cloudflare Zero Trust Dashboard**:
   - Go to **Networks → Tunnels**, create a tunnel, and copy its token into `CF_TUNNEL_TOKEN`.
   - Add a **Public Hostname** (e.g., `printer.example.com`) pointing to Service: `http://bambu-app:3001`.
   - Ensure **WebSockets** are enabled for your zone (**Network → WebSockets**) so `/ws` live telemetry streams smoothly.
   - Under **Access → Applications**, create a **Self-hosted** Access policy protecting your hostname (e.g., email OTP or identity provider allowlist). Because everything is served from one origin, the PWA, REST controls, WebSocket telemetry, and camera stream are all gated by this policy.
3. Build and start the stack on your home server:
   ```bash
   docker compose up -d --build
   ```
4. Check container health:
   ```bash
   docker compose ps
   ```

### Installing as a Mobile PWA

Open your protected dashboard URL in Safari (iOS) or Chrome (Android) and choose **Add to Home Screen** / **Install App** for full-screen standalone mode with safe-area notch support.

## Quality & Security Scripts

- `pnpm dev` — Run `apps/api` (`tsx watch`) and `apps/web` (Vite) in parallel
- `pnpm build` — Build the Vue 3 PWA (`apps/web/dist`) and Fastify API (`apps/api/dist`)
- `pnpm lint` / `pnpm lint:fix` — Run ESLint (`@antfu/eslint-config`)
- `pnpm typecheck` — Run TypeScript strict typechecks across all workspaces
- `pnpm test` / `pnpm test:cov` — Run Vitest unit tests and v8 coverage (`>= 80%` thresholds)
- `pnpm audit` — Check workspace dependencies for known vulnerabilities
- `pinact run --check` — Verify GitHub Actions workflow dependencies remain pinned to commit SHAs
