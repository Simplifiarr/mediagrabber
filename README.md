<div align="center">

<img src="public/logo.png" alt="MediaGrabber" width="360" />

# MediaGrabber — Simplifiarr fork

Paste a link or follow a channel, and the file lands in the right Jellyfin library with its metadata.

</div>

This is a fork of [ai-mayhemyt/mediagrabber](https://github.com/ai-mayhemyt/mediagrabber), simplified for a home Jellyfin setup and laid out like [Simplifiarr](https://github.com/Simplifiarr)'s drive profiles. The app shows its version as `v2.1-fork-<platform>` and **updates only from this fork's `mediagrabber` branch**. The original project's npm package, Snap, `.deb`, release zips and binaries do **not** contain these changes.

## What it does

- **Home page:** a *Grab a link* box (YouTube, YouTube Music, Spotify) and your **feeds**: YouTube channels and Spotify playlists or artists. Each feed card shows the latest items, marks the ones already saved, and has an **Auto-grab** switch (checked every 15 minutes).
- **Tags decide where things go.** Every grab and every feed has a tag. The tag picks the folder (a drive's folder for that tag), the format (video or audio) and the layout Jellyfin expects:

  | Tag | Format | Saved as | Jellyfin library type |
  |---|---|---|---|
  | YouTube, TV | video | `Show\Season <Year>\Title.mp4` + `.nfo`, channel poster/fanart | Shows |
  | Movies | video | `Title (Year)\…mp4` + `.nfo` + `poster.jpg` | Movies |
  | Music Videos | video | `Artist\Title.mp4` + `.nfo` | Music Videos |
  | Music | audio | `Artist\Album\NN - Title.mp3` (track number when known), tags + cover embedded | Music |
  | Audiobooks | audio | `Author\Title\Title.mp3` | Books |
  | Podcasts | audio | `Show\Title.mp3` | Music or Books |
  | Custom tags (e.g. Simplifiarr custom libraries) | from the library kind | as Movies or Shows | as above |

- **Library folders** (Settings, and step 2 of the setup wizard): drives with a folder per tag and a default drive per tag. *Import from Simplifiarr* reads Simplifiarr's drive profiles and custom libraries (it finds the running Simplifiarr through its Windows service).
- Metadata comes from the source (yt-dlp, spotdl); no API keys are needed, except Spotify **artist** feeds (free Client ID/Secret from developer.spotify.com, entered on the Home page).

## Requirements (Windows 10/11)

Node.js 22, Git, FFmpeg, **Python 3.10 or newer** (spotdl does not run on 3.9), Deno, and the downloaders `yt-dlp`, `spotdl`, `gallery-dl`. The installer below sets all of these up with WinGet and pip.

## Install

```powershell
git clone -b mediagrabber https://github.com/Simplifiarr/mediagrabber.git C:\MediaGrabber
cd C:\MediaGrabber
Set-ExecutionPolicy -Scope Process Bypass
.\deploy\install-windows.ps1 -Service
```

It installs the tools, builds the app, and (with `-Service`) installs it as a Windows service on port 3000 (see below). Data (accounts, settings, queue) lives in `%LOCALAPPDATA%\MediaGrabber`.

Manual build and start, from the checkout:

```powershell
npm install --no-package-lock --legacy-peer-deps --include=dev
npm run build
npm run build:server
.\deploy\start-windows.bat --port 3000
```

`--include=dev` matters: the build needs dev tools (esbuild), and `NODE_ENV=production` in `.env` would otherwise drop them.

### Run as a Windows service

Started by hand, MediaGrabber stops when its window closes or the PC restarts, and an update from the app can't bring it back. As a service it starts with Windows (before anyone signs in), runs with no window, and comes back by itself after updates and crashes:

```powershell
.\deploy\service-windows.ps1 -Install     # asks for admin rights
.\deploy\service-windows.ps1 -Status
.\deploy\service-windows.ps1 -Restart
.\deploy\service-windows.ps1 -Uninstall
```

It runs as your Windows account (no password stored), so it uses the same tools, settings and library folders as a server started by hand. It can't reach mapped network drives. Output goes to `logs\server-3000.log`. The same option is in **Utilities → Server Manager → Run as a Windows Service**.

## First run

Open `http://localhost:3000`. The setup wizard walks through:

1. **Admin account.**
2. **Media libraries:** *Import from Simplifiarr* (or add drives by hand), pick a default drive per tag, press **Save**. Set a gallery folder if you use Instagram/TikTok/X.
3. **Download quality.**
4. **Alerts & Jellyfin:** phone alerts, an optional Discord/ntfy webhook, and your Jellyfin URL + API key so libraries refresh after downloads.

In Jellyfin, add a library for each tag folder you use, with the library type from the table above, and keep the **Nfo** metadata reader enabled.

## Everyday use

- **Grab a link:** paste it on Home, pick the tag (and a drive if the tag has several), press Grab.
- **Follow:** paste a YouTube `@handle` or channel link, or a Spotify playlist/artist link, pick a tag, press Follow. Turn on **Auto-grab** on the card to download new items automatically. For a Spotify playlist, only tracks added after you follow it are auto-grabbed.
- **Phone:** open MediaGrabber through an **https** address (for example Tailscale `tailscale serve`), install it (Android: *Install app*; iPhone: *Share → Add to Home Screen*), then Settings → **Enable Alerts**.

## When something goes wrong

- **"Sign in to confirm you're not a bot"** (YouTube): wait an hour (it is often a temporary rate limit), or add sign-in cookies: Settings → *Sign-in Cookies* has the steps.
- **Spotify downloads fail:** check `spotdl --version` runs on Python 3.10+.
- **Jellyfin can't play a file ("access denied"):** files are given the library folder's permissions when they are moved in; run the app's latest version.
- **Old downloads in the wrong layout:** Utilities → *Organize a library folder* (Preview, then Apply), or `pwsh -File deploy\jellyfin-backfill.ps1` (dry run, then `-Apply`; `-MusicTarget <folder>` moves music into another library folder). Only MediaGrabber's own downloads are moved.
- **Duplicate copies:** Utilities → *Deduplicate Files* compares only files MediaGrabber downloaded, never other tools' files.

## Updating

- **In the app:** Utilities → Version Manager → *Install* (pulls this fork, fast-forward only, then rebuilds).
- **By hand:** `git pull` on the `mediagrabber` branch, then the build commands above, then restart.

## Notes

- Windows only. The Linux script (`grab`) and Linux installers come from the original project and don't have the fork's tags, layouts or fixes.
- `WINDOWS.md` and `LINUX.md` describe the original project. The Linux/Snap/`.deb` files are kept to be brought up to date later.
- `jellyfin-plugin/` is the original project's Jellyfin plugin, kept for possible later use; the app no longer offers it.

## License

MIT, see [LICENSE](LICENSE). Original work by ai-mayhemyt and MediaGrabber contributors.
