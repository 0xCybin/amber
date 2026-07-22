# Amber — design spec

A local, clip-first video downloader by Cybin. Paste any video or stream link and
grab either the whole thing or just the moment you want. Runs entirely on your
machine: no server, no ads, no tracking.

## Why this exists

The popular "clean" web downloaders (cobalt and friends) run server-side, so
YouTube blocks their datacenter IPs and they break. The sketchy sites monetize with
ads and malware because they pay for bandwidth. A **local** app sidesteps both: it
downloads from your own home IP (so it keeps working) and has nothing to monetize.

Downloaders are a crowded space, so Amber is not "just another clean wrapper." Its
wedge is **clips**: scrub to the exact moment, export just that range, one-click
reframe to vertical for Shorts/TikTok, or a GIF. Almost no polished GUI does this,
even though yt-dlp supports it under the hood.

## Users

- Creators / clippers who want the 15-second moment, not the 2-hour file.
- Anyone who wants a trustworthy way to save their own uploads, Creative Commons
  content, or videos for offline personal viewing.

## Architecture

- **Shell:** Tauri v2 (Rust) — tiny native app, cross-platform, bundles binaries.
- **UI:** React + TypeScript + Vite. Web tech because the clip UI is video-heavy.
- **Engine:** `yt-dlp` bundled as a Tauri sidecar (`binaries/yt-dlp-<triple>.exe`).
  Handles extraction across YouTube, TikTok, Instagram, X, Reddit, Twitch, etc.
- **Media processing:** `ffmpeg` (merge, clip re-encode, vertical reframe, GIF).

### Rust commands (`src-tauri/src/lib.rs`)

- `fetch_info(url)` → runs `yt-dlp -J`, returns a trimmed `MediaInfo`
  (title, uploader, duration, thumbnail, platform, is_live). Raw formats are not
  exposed; the UI offers clean quality presets instead.
- `download(url, format, out_dir, clip, id)` → spawns yt-dlp, streams progress to
  the UI via `download-progress` events, returns the output folder path.
  - Format presets → yt-dlp selectors: `best` = `bv*+ba/b`; `1080/720/480` =
    `bv*[height<=N]+ba/b[height<=N]`; `audio-mp3` / `audio-m4a` = `-x`.
  - Clip mode → `--download-sections *start-end --force-keyframes-at-cuts`.
  - Progress parsed from a custom `--progress-template` prefixed `[AMBERPCT]`.
  - Default output folder: `<Downloads>/Amber`.

## Design system (the Cybin touch)

Warm dark chrome so the amber glows. Palette pulled straight from the moth-in-amber
mark. Tokens live in `src/styles/theme.css`.

- Amber core `#f3a83c`, bright `#ffc463`, deep resin `#7a3e0a`, moth ink `#1a1206`,
  cream highlight `#fff3d6`.
- Warm near-black surfaces, translucent amber-tinted glass panels, soft amber glow.
- Type: Fraunces (display / wordmark), Inter (UI). Progress = amber filling a track.
- Motif: a clip is a moment "set in amber." Sibling to Molt (the moth sheds → Molt;
  the moth is kept → Amber).

## v1 features

| Feature | Status |
|---|---|
| Paste URL → fetch info (multi-platform) | done |
| Quality presets (Best/1080/720/480, MP3, M4A) | done |
| Full download with live progress | done |
| Default to `<Downloads>/Amber`, open folder when done | done |
| Clip mode: scrubber timeline + section export | next |
| Vertical reframe (9:16) for Shorts/TikTok | next |
| GIF export | next |
| Bundle ffmpeg as a sidecar (currently uses system ffmpeg) | polish |

## Roadmap (post-v1)

- Frame-accurate live video preview in the scrubber (v1 uses storyboard thumbnails).
- Smart-crop reframe (subject tracking) instead of center-crop.
- Playlists / batch queue.
- Subtitles + transcript export.

## Legal framing

Amber is a front-end over yt-dlp, which lives openly on GitHub. The tool is
dual-use. The README and app frame it around legitimate use: content you own,
Creative Commons material, and personal offline viewing. It is never marketed for
piracy.
