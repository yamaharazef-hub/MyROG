# MyROG × Rainmeter integration

A ready-to-install **Rainmeter skin** that turns your desktop into a MyROG control panel:

- **● LIVE / OFFLINE** indicator (follows the local API poll)
- **NOW PLAYING** — what the launcher is currently running (turns green when a game is live)
- **RECENTLY PLAYED** — last 3 games; click a row (or its ▶) to **launch it straight from the desktop**
- **Library stats** — total games + favorites
- Buttons: **↗ OPEN LIBRARY** (opens the launcher UI) and **⟳** (refresh skin)

## Files

| File | Purpose |
|---|---|
| `MyROG/MyROG.ini` | The dashboard skin (320×296, dark ROG-red theme, draggable) |
| `MyROG/launch-game.vbs` | Hidden helper: `POST /api/games/<id>/launch` via MSXML (no console window) |
| `MyROG/launch-game.bat` | Same request, but shows the curl output — handy for manual testing |

## Requirements

- [Rainmeter](https://www.rainmeter.net) (any recent 4.x)
- MyROG Launcher running on `http://localhost:8383` (`node server.js` or `scripts\start-launcher.bat`)

## Install

1. Start the MyROG Launcher.
2. Copy the **`MyROG`** folder into your skins directory:
   - `%APPDATA%\Rainmeter\Skins\` **or** `Documents\Rainmeter\Skins\`
3. Right-click the Rainmeter tray icon → **Refresh All** → **Manage** → enable **MyROG**.
4. Drag it wherever you like. Right-click the skin for its menu:
   Refresh / Open Library / Deactivate.

## How it works

The skin fetches `http://localhost:8383/api/widget` every 5 seconds with a single
WebParser parent measure; child measures regex each line:

```
MYROG 1
DEVICE ROG Ally X · Z2
TOTAL 12
FAVORITES 3
RUNNING Elden Ring
RUNNINGID 4f27c1a2-...
RUNNERS 1
LAST1 Elden Ring
LAST1ID 4f27c1a2-...
LAST2 ...
TOP1 ...
```

▶ buttons run `wscript.exe launch-game.vbs <gameId>`, which POSTs
`/api/games/<id>/launch` — the same endpoint the launcher UI uses, so playtime
tracking and the RUNNING badge work identically. If the launcher is down, the
helper opens the library URL in your browser as a fallback.

## Customizing

- **Port changed?** Edit `[Variables] Port=` in `MyROG.ini` *and* the URL inside
  `launch-game.vbs` / `launch-game.bat`.
- **Colors / size**: everything is in `[Variables]` (RGB triplets) and the meter
  `Y=` positions; the panel is `Rectangle 0,0,320,296,12` in `[MeterBG]`.
- **Skin only shows what's running?** Hide the "recently played" meters.

The `/api/widget` endpoint is plain text with CORS enabled, so you can also feed
it to other tools (Conky, custom scripts, web dashboards).