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
| **Streaming sites / web apps** | 🌐 **Web** button → paste a URL. Tiles open **inside the launcher** in a built-in browser overlay (Esc/B closes). Sites that block iframe embedding (most streaming sites — movy.sx included) show **"refused to connect"**; use the form's **Test embeddability** button to check, and tick **Open externally** to launch it in your default browser instead. |
| **Websites / cloud games (external)** | Add Game → type `uri` → any `https://…` link opens in your default browser. |

Every tile supports: cover image (URL or **upload**), launch arguments, working directory, category tags, favorites, notes, playtime tracking and live **RUNNING** state.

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
- 🌐 Embedded browser for web-app tiles (streaming sites, cloud games) with external-open fallback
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

First run seeds a starter library: three **Demo** tiles (CS2/Dota 2 cover art + one shell-command demo that shows the live RUNNING state) plus a **MOVY — Movies & TV** web tile (`https://www.movy.sx/`, opens in the embedded browser). Remove any of them via ✎ → Delete, or the demo tiles via **Settings → Remove demo tiles** — game files are never touched, only library entries.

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
PATCH  /api/settings              { deviceLabel, accent, steamPath, defaultCategory }
DELETE /api/library               reset library
GET    /api/drives                available drive letters
GET    /api/widget                plain-text feed (KEY value per line) for Rainmeter/Conky/widgets — CORS enabled
```

`source.type` is one of: `exe` (file path incl. `.lnk`/`.bat`), `web` (http(s) URL, opens in the embedded browser), `uri` (`steam://`, `com.epicgames.launcher://`, `https://`, …), `command` (raw shell command line).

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