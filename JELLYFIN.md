# Personal Netflix on your ROG Ally — Jellyfin + MyROG

Jellyfin is a **free, open-source media server** that streams *your own* movie/TV library to any device. Unlike streaming sites, it never dies, never changes domain, has no ads or redirect popups, and works offline (flights, travel). This guide sets it up on the ROG Ally and puts a **Jellyfin tile in MyROG** so your library launches from the same grid as your games.

> What can you watch? Files you own: movies/shows you've bought (GOG, Blu-rays you ripped for personal use, home videos). Jellyfin is the server — it doesn't come with content. Put your files in a folder like `D:\Media\Movies`.

---

## Part 1 — Install Jellyfin (~10 minutes, once)

1. On the Ally, open **Edge** → go to **<https://jellyfin.org/downloads/>**
2. Under **Server**, choose **Windows** (Stable channel) and download the installer (`jellyfin_x.x.x.exe`).
3. Run the installer — accept the defaults. It installs to `C:\Program Files\Jellyfin` and starts immediately (a Jellyfin icon appears in the system tray, near the clock — you may need to click the `^` overflow).
4. Open **<http://localhost:8096>** in Edge — the setup wizard runs:
   - **Language** → pick yours.
   - **Admin account** → create a username + password. *Write it down — you'll need it.*
   - **Server name** → e.g. `Ally`.
   - **Add libraries** → Movies → browse to your movie folder (create one first, e.g. `D:\Media\Movies`, and drop a film in). Repeat for TV Shows if you have any.
   - **Remote access** → leave the defaults for now (Part 4 explains how to watch on other devices).
   - **Finish.** Your library is indexed — first scan of a big folder can take a few minutes.

That's it — the server is running. Skip to Part 3.

## Part 2 — (Optional) Auto-start Jellyfin with Windows

So you don't have to open it manually:

- **Easiest:** right-click the Jellyfin tray icon → enable **Start with Windows** / **Autostart** (wording varies by version).
- **Alternative (Task Scheduler):** *Task Scheduler → Create Task* → run as your user, "Run whether user is logged on or not" → Trigger: *At startup* (add a 30 s delay) → Action: program `C:\Program Files\Jellyfin\Jellyfin.exe`.

## Part 3 — Add Jellyfin to MyROG

MyROG **detects a running Jellyfin server automatically** and adds the tile for you:

- **If the launcher is already running:** restart it (close the window / stop it, then run `scripts\start-launcher.bat` again). On startup you should see a **"Jellyfin — Movies & TV"** tile appear under the **Media** category.
- **Without restarting:** ⚙ **Settings → Jellyfin media server → 📺 Find**. It probes the address and adds the tile (use this if Jellyfin runs on a different port or another PC — type e.g. `http://192.168.1.20:8096`).
- **Manual fallback:** 🌐 **Web** button → name `Jellyfin`, URL `http://127.0.0.1:8096` → Save.

Press the tile → Jellyfin opens **inside the launcher** → pick a movie → play. 🎮

## Part 4 — (Optional) Watch on your phone / TV

1. On the first run Windows may ask about firewall access — tick **Private networks** → **Allow**. (If you missed it: *Windows Security → Firewall → Allow an app* → Jellyfin.)
2. Find the Ally's IP (Win+R → `cmd` → `ipconfig` → IPv4, e.g. `192.168.1.35`).
3. On any device on the same Wi-Fi: browse to `http://<ally-ip>:8096`, or install the official apps from <https://jellyfin.org/apps> (Android, iOS, Android TV, Fire TV, Roku…) and point them at that address.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Video won't start / stutters **inside the MyROG tile** | ✎ Edit the tile → tick **▶ Play in a real browser window** → it opens in a clean Edge app window (always works). |
| A specific file (often HEVC/.mkv) fails or buffers | In Jellyfin: **Dashboard → Playback → Transcoding** → enable hardware acceleration. Or convert the file to H.264 .mp4. |
| Tile missing after restart | Settings → Jellyfin → **📺 Find** (or check Jellyfin is running: tray icon / <http://localhost:8096>). |
| Phone/TV can't connect | Firewall rule for port 8096 (Part 4), and both devices on the same Wi-Fi. |
| Forgot the admin password | On the Ally: `C:\ProgramData\Jellyfin\` — or re-run the wizard at <http://localhost:8096> (it only runs once; passwords live in the config — easiest is reinstall keeping data). |

## How the MyROG side works (for tinkerers)

- The launcher probes `http://127.0.0.1:8096/System/Info/Public` (Jellyfin's public API) **on every startup**. If it answers, a web tile is added — once per server address, and it never re-appears after you deliberately delete it (Settings → 📺 Find brings it back manually).
- The tile opens as a normal embedded iframe (Jellyfin doesn't block framing). If a future version ever sends `X-Frame-Options`, the probe detects it and creates the tile with **browser-window playback** instead.
- API: `POST /api/scan/jellyfin` `{url?}` → `{ ok, info:{name,version,frameBlocked}, added, tile }`. Setting: `jellyfinUrl` (⚙ Settings or `PATCH /api/settings`).