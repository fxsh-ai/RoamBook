# Roambook

Roambook is a travel map and trip journal web app built with React, Vite, MapLibre GL, and Cloudflare Pages Functions. It clusters photos from Google Takeout archives or Google Photos Picker sessions into trips, stores compressed photos in Cloudflare R2, and lets friends match overlapping trips and share selected photos.

## What it does

- The main shell in `src/app/App.tsx` renders an interactive MapLibre GL trip map under `Map`, `Trips`, and `Friends` tabs.
- Trip details and full-screen photos open as layered views backed by browser history in `src/app/useLayerRoute.ts`, so back gestures and the Escape key close one layer at a time.
- The workbench at `/workbench` in `src/workbench/WorkbenchApp.tsx` imports Google Takeout ZIP archives or folders and connects to Google Photos Picker sessions.
- `src/core/tripClusterer.ts` groups timestamped, geotagged photos into trips outside configured home bases, and `src/core/tripMatcher.ts` matches overlapping trips between friends.
- `src/core/imageCompressor.ts` compresses photos on the client before upload to Cloudflare R2, while metadata lives in Cloudflare D1.
- Shared trip photos remain private until the owner approves them in the `shared_trip_photos` table.

## Project layout

| Path | What it contains |
|---|---|
| `src/app/` | Contains the app shell, tab navigation, media queries, and history-backed layer routing. |
| `src/pages/` | Contains the trip list, trip detail, friends list, map overlays, and photo viewer screens. |
| `src/map/` | Contains the MapLibre GL map component and camera controls. |
| `src/core/` | Contains geolocation math, the ZIP reader, the Google Takeout parser, trip clustering, friend trip matching, and client-side image compression. |
| `src/workbench/` | Contains the developer ingestion workbench mounted at `/workbench` for testing Takeout scans, Google Photos Picker sessions, and uploads. |
| `src/components/`, `src/styles/`, `src/hooks/`, `src/animations/` | Contain shared UI components, tokens, hooks, and motion utilities synced from `app-kit`. |
| `functions/api/` | Contains Cloudflare Pages Functions for Google OAuth, home bases, trips, photo uploads and image delivery, Google Photos Picker sessions, friendships, and trip match requests. |
| `migrations/0001_initial.sql` | Defines the Cloudflare D1 SQLite schema for users, sessions, OAuth states, trips, photos, friendships, trip groups, match requests, and consent-gated shared photos. |
| `e2e/` | Contains Playwright end-to-end and visual hygiene audits. |

## Local setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.dev.vars.example` to `.dev.vars` and fill in your local values:
   ```bash
   cp .dev.vars.example .dev.vars
   ```
   Required variables in `.dev.vars`:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `SESSION_SECRET` with at least 32 random bytes in hex
   - `APP_ORIGIN`, set to `http://localhost:8788` for local Wrangler runs
3. Apply the local Cloudflare D1 schema migration:
   ```bash
   npm run db:migrate:local
   ```

## Running locally

Run the frontend alone with Vite:

```bash
npm run dev
```

Run the full stack with Cloudflare Pages Functions, local D1, and local R2 on `http://localhost:8788`:

```bash
npm run fullstack
```

Open `/workbench` in the browser to access the Takeout and Google Photos Picker ingestion workbench.

## Tests and checks

```bash
npm test
npm run typecheck
npm run lint
npm run build
npx playwright test
```
