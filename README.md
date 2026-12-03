# MyROG Launcher

An open, controller-first game launcher built for the **ASUS ROG Ally X (Ryzen AI Z2 Extreme)** — but it runs on any Windows machine (and even Linux/macOS for dev).

Add games from **any source**: Steam, Epic, GOG, emulators, mods, portable builds, or any `.exe` / shortcut / URI / command line on your device. Zero dependencies — plain Node.js + vanilla JS, no build step.

```
┌──────────────────────────────────────────────────────────┐
│  MYROG LAUNCHER   ROG ALLY X · Z2      🔍 search   [+ Add]│
│  [All] [★ Favorites] [Steam] [Emulator] [Other]    sort ▾ │
│  ┌────────┐ ┌────────┐ ┌────────┐                        │
│  │ cover  │ │ cover  │ │ cover  │   A = Play   X = Edit  │
│  │ title  │ │ title  │ │ title  │   Y = Fave   B = Back  │
│  └────────┘ └────────┘ └────────┘                        │
└──────────────────────────────────────────────────────────┘
```

## Quick start (on your ROG Ally X)

1. Install [Node.js LTS](https://nodejs.org) (only requirement — no `npm install` needed).
2. Copy this folder to your device (e.g. `C:\MyROG`).
3. Double-click **`scripts\start-launcher.bat`** — it starts the server and opens a chromeless kiosk window at `http://localhost:8383`.
4. *(Optional)* Double-click **`scripts\install-autostart.bat`** once to launch it automatically at Windows login.

Or manually:

```bat
cd C:\MyROG
node server.js
:: then open http://localhost:8383 (Edge app mode recommended:)
start msedge --app=http://localhost:8383
```

## Adding games from any source

| Source | How |
|---|---|
| **Steam (installed games)** | `Steam` button → scans `appmanifest_*.acf` + `libraryfolders.vdf` (multi-library), pulls official cover art. Choose *Steam URI* launch (`steam://rungameid/…`) or *direct .exe* launch when a candidate is found. |
| **Epic / GOG / Ubisoft / any launcher** | Add Game → type `uri` → e.g. `com.epicgames.launcher://apps/<appId>?action=launch&silent=true`, `uplay://launch/<id>/0`, `goggalaxy://…`. (Or point an `exe` tile at the game's own `.exe` if the store allows offline launch.) |
| **Any `.exe`, mod, portable build** | Add Game → type `exe` → paste a path, or use **Find…** to scan a folder for executables/shortcuts and bulk-import. `.lnk` shortcuts and `.bat` launchers are supported too. |
| **Emulators** | Add Game → type `command` → e.g. `"C:\Emulators\RetroArch\retroarch.exe" -L "cores\mgba_libretro.dll" "D:\ROMs\Pokémon.gba"`. Folder-scan your ROM/library directories and import each entry as its own tile. |
| **Streaming sites / web apps** | 🌐 **Web** button → paste a URL. Tiles open **inside the launcher** in a built-in browser overlay (Esc/B closes), with a **⚡ proxy player** that relays sites which block iframe embedding (movy.sx included). If a video *still* won't play, use **🌍 Browser window** (player bar or ✎ Edit) to launch it in a real Firefox/Edge/Chrome window — playback runs in the actual browser engine, and playtime is still tracked. |
| **Websites / cloud games (external)** | Add Game → type `uri` → any `https://…` link opens in your default browser. |

Every tile supports: cover image (URL or **upload**), launch arguments, working directory, category tags, favorites, notes, playtime tracking and live **RUNNING** state.

## Playing websites inside the launcher (proxy player)

Most streaming sites — **movy.sx** included — send `X-Frame-Options` / `Content-Security-Policy` headers that make Chrome refuse to render them in an iframe ("refused to connect"). No iframe attribute can override that, so the launcher ships a small **rewriting proxy** instead:

- Web tiles have a **view mode**: `⚡ proxy` (default for MOVY), `direct` (plain iframe) or `↗ external` (default browser).
- In **proxy** mode the tile's iframe loads `/webview/<tileId>/…`. The launcher relays every request to the site, **strips the framing headers**, and rewrites the HTML/CSS/HLS URLs (plus `href`/`src`/`action`/`poster`/`srcset`, `@import`, `url()`, `<meta refresh>`, playlist lines) so links, scripts, styles and video stay inside the proxy.
- **Embedded video players work**: third-party player iframes (the usual reason a movie won't load) are treated as *navigational* and always relayed through the proxy's `__u/` catch-all, so their own framing headers are stripped too. Nested documents get their own rewrite context, so a player-inside-a-player stays inside the launcher.
- An injected shim (`public/js/webview-shim.js`) keeps client-side navigation, `fetch`/XHR, forms, `window.open`, iframe/`video`/`source` `src`, dynamically-inserted nodes (via `MutationObserver`) and the History API pointed back through the proxy, and a per-tile **cookie jar** preserves logins/sessions. **POST/PUT/PATCH/DELETE** are forwarded, so logins and form submits work.
- The proxy sends a browser `User-Agent` and sets `Referer` to the origin's root — many media hosts hotlink-guard on these.
- A small **in-memory LRU cache** (≤48 MB) stores rewritten static assets (css/js/images/fonts) so repeat page loads are fast.
- **Staying inside the player**: the player iframe is sandboxed (no top-navigation escape — frame-busting scripts can't hijack the launcher), an in-place ⟳ reload never bounces you to the raw site URL, and a watchdog snaps the view back if a page somehow navigates out of the proxy (rate-limited, with a hint to use ↗ External after repeated escapes).
- **Referer fidelity**: proxied navigations and media carry the embedding page's URL as `Referer` upstream (`__mref` / `X-Myrog-Ref`), which is what hotlink-guarded stream hosts expect.
- Aborted upstream requests when you close/reload the player, and a **debug feed** at `GET /api/webview/debug` (cache/jar stats + the last 40 proxy events with timings and errors) — useful when a site misbehaves.
- Media and byte-range requests stream through untouched (seeking works); responses over 24 MiB are passed through without rewriting.
- If a video stream *still* refuses to play, open the tile's ✎ Edit and tick **"Route all media through launcher"** (`webProxyAll`) — this forces *every* request, including cross-origin stream hosts and playlist segments, through the proxy at the cost of extra bandwidth. **It is on by default for the MOVY tile**, since streaming sites routinely block requests that come from the launcher origin. Picking `⚡ proxy` in the form auto-ticks it.
- **🌍 Browser-window playback** (new in v1.3.0): if the proxy *still* can't play a site, press **🌍 Browser window** in the player bar (or ✎ Edit → "▶ Play in a real browser window"). The launcher hands the URL to a real browser engine on your machine — **Firefox `--kiosk`** (fullscreen) or **Edge/Chrome `--app=`** (chromeless app window) — and playback runs in that browser exactly like normal browsing: real codecs, real DRM paths, real cookies. The tile gets a 🖥 badge, playtime is still tracked, and the browser choice (auto / firefox / edge / chrome / default) plus fullscreen-kiosk are saved per tile. Detection order for *auto*: Firefox → Edge → Chrome → your default browser; missing browsers are skipped automatically. A launcher page can't literally *contain* a native browser window (that would mean shipping an Electron/CEF shell), but this is the same engine, one click away.
- `↗ External` remains as a last-resort fallback for anything the proxy can't handle.

## Personal Netflix: Jellyfin integration

Free streaming domains die, change and serve redirect ads. The durable answer for movies/TV on the Ally is **your own library** streamed by [Jellyfin](https://jellyfin.org) (free, open-source). MyROG v1.4.0 integrates it:

- The launcher probes `http://127.0.0.1:8096` on every startup — if a Jellyfin server answers, a **"Jellyfin — Movies & TV"** tile is added automatically (once per address; deleting it sticks).
- **⚙ Settings → Jellyfin media server → 📺 Find** scans manually (custom port or another PC on your network, e.g. `http://192.168.1.20:8096`).
- The tile plays inside the launcher; if a server ever blocks iframe embedding the probe detects it and the tile switches to 🌍 browser-window playback automatically.
- Full step-by-step install guide for the Ally: **[JELLYFIN.md](JELLYFIN.md)**.

> Note: this relays traffic through the launcher process on your own machine. It's meant for personal use with sites you're entitled to access; respect each site's terms of service and your local laws.

## Controller support (ROG Ally)

Works with the Ally's built-in gamepad in the browser (Edge/Chrome — Gamepad API):

| Button | Action |
|---|---|
| **A** | Play selected game |
| **X** | Edit tile |
| **Y** | Toggle favorite |
| **B** | Back / close |
| **Start** | Fullscreen |
| **View** | Toggle hints bar |
| **LB / RB** | Switch filter |
| **D-pad / stick** | Move selection |

Keyboard also works: arrows move, `Enter` play, `/` search, `N` new game, `E` edit, `F` favorite, `Esc` back.

## Features

- 🎮 Console-style dark UI with accent theming (ROG red default, changeable in Settings)
- 🌐 Embedded browser for web-app tiles (streaming sites, cloud games) with a built-in **rewriting proxy player** — plays sites that block iframe embedding (X-Frame-Options / CSP) right inside the launcher — plus **🌍 one-click real-browser playback** (Firefox kiosk / Edge-Chrome app window) and external-open fallback
- 📺 **Jellyfin integration** — auto-detects a Jellyfin media server on your machine and adds your personal movie/TV library as a tile (see [JELLYFIN.md](JELLYFIN.md))
- 🖥️ **Rainmeter skin** included (`rainmeter/`) — desktop widget showing what's running, last-played games and library stats, with one-click game launch
- 🕒 Library grid + "Recently played" strip, search, category filters, 5 sort modes
- ⏱ Playtime & launch tracking (accumulated per game, persisted)
- 🟢 Live running-process detection with pulsing badge on the tile
- 🖼 Cover art: Steam CDN auto-fill, URL, or local upload (stored in `data/covers`)
- 📥 Steam multi-library import with installed-state + size detection
- 📂 Folder scanner for `.exe` / `.lnk` (depth-8, junk-file heuristic badges)
- 🔋 Battery + clock widget in the header
- 💾 Everything persists to `data/library.json` / `data/settings.json` — plain JSON you can back up or edit

## Configuration

Environment variables:

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `8383` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address (set `127.0.0.1` to restrict to this machine only) |
| `MYROG_DATA` | `./data` | Library/settings/covers location |
| `MYROG_NO_DEMO` | — | Set `1` to skip the 3 sample demo tiles on first run |

First run seeds a starter library: three **Demo** tiles (CS2/Dota 2 cover art + one shell-command demo that shows the live RUNNING state) plus a **MOVY — Movies & TV** web tile (`https://www.movy.sx/`, plays **inside the launcher** via the ⚡ proxy player). Remove any of them via ✎ → Delete, or the demo tiles via **Settings → Remove demo tiles** — game files are never touched, only library entries.

> ⚠️ The server binds `0.0.0.0` by default so it's reachable on your network; it has no authentication. Use it on trusted networks, or set `HOST=127.0.0.1`.

## API (for tinkerers)

```
GET    /api/state                 library + settings + running processes
POST   /api/games                 add          { name, category, source:{type,target,args,cwd}, coverUrl }
POST   /api/games/bulk            import many  { games:[…] }  (dedupes by target)
PATCH  /api/games/:id             edit
DELETE /api/games/:id             remove entry (keeps files)
POST   /api/games/:id/launch      start it →  { pid }
POST   /api/games/:id/touch       record a play without spawning a process (web tiles)
POST   /api/scan/steam            { path } → parsed Steam library
POST   /api/scan/folder           { path, exts, max } → .exe/.lnk list
POST   /api/covers/:id            { dataUrl } → upload cover image
POST   /api/web/probe             { url } → { reachable, status, frameBlocked } — checks X-Frame-Options/CSP before you add a web tile
GET    /webview/:id/…             proxy player for a web tile — relays the site, strips framing headers, rewrites URLs (see below)
GET    /api/webview/debug         proxy diagnostics — cache/jar stats + recent proxy events (url, status, ms, errors)
GET    /api/browsers              browsers detected on this machine (firefox/edge/chrome paths + default availability)
POST   /api/scan/jellyfin         { url? } → probe for a Jellyfin media server; adds a "Media" tile when found
PATCH  /api/settings              { deviceLabel, accent, steamPath, defaultCategory }
DELETE /api/library               reset library
GET    /api/drives                available drive letters
GET    /api/widget                plain-text feed (KEY value per line) for Rainmeter/Conky/widgets — CORS enabled
```

`source.type` is one of: `exe` (file path incl. `.lnk`/`.bat`), `web` (http(s) URL, opens in the embedded browser), `uri` (`steam://`, `com.epicgames.launcher://`, `https://`, …), `command` (raw shell command line).

Web tiles also carry `webMode` (`proxy` | `direct` | `external`; the legacy `openExternal:true` maps to `external`), `webProxyAll` (route every media request through the launcher's proxy — the fix for streams that refuse to play) and, since v1.3.0, `browserApp` / `browserChoice` (`auto|firefox|edge|chrome|default`) / `browserKiosk` — with `browserApp:true`, `POST /api/games/:id/launch` spawns a real browser window (Firefox `--kiosk` / Edge-Chrome `--app`) instead of the embedded player and returns `{ ok, browser }`.

## Rainmeter integration

The `rainmeter/` folder contains a ready-made dashboard skin:

1. Copy `rainmeter/MyROG` into `%APPDATA%\Rainmeter\Skins\`
2. Rainmeter tray → **Refresh All** → enable **MyROG**
3. Done — the skin polls `GET /api/widget` every 5 s: LIVE/OFFLINE status, **NOW PLAYING**, last 3 played games (click ▶ to launch from the desktop), library stats.

Details: [`rainmeter/README.md`](rainmeter/README.md).

## Project layout

```
server.js            zero-dependency HTTP server + JSON/text API
lib/store.js         library/settings persistence (atomic JSON writes)
lib/launch.js        cross-platform process launching + playtime tracking
lib/scan.js          folder scanner (.exe/.lnk)
lib/steam.js         Steam library importer (multi-library, exe probing)
lib/kvs.js           Valve KeyValues (VDF/ACF) parser
public/              launcher UI (vanilla JS, no build step)
rainmeter/           Rainmeter dashboard skin + launch helpers
scripts/             Windows helpers (start, autostart)
data/                runtime data — gitignored
```

## License

MIT — do whatever you like. ROG / ROG Ally are trademarks of ASUS; this project is independent and not affiliated with ASUS or Valve.