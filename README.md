# amber

**Save any video, or just the ten seconds worth keeping.** A small, honest tool by [Cybin](https://github.com/0xCybin) that grabs videos and clips from YouTube, TikTok, Instagram, X, Reddit, Twitch and more, right on your own machine. No ads, no pop-ups, no "download" button that installs something else. Paste a link, pick what you want, done.

![amber](docs/amber-app.png)

You know the sketchy video download sites. Ten fake download buttons, a fake virus warning, a popup that installs a browser you never asked for, and half the time it does not even work. They are like that for a reason: they run the download on their own server and pay for the bandwidth with ads and worse. amber does not. It runs on your computer, pulls straight from the source, and has nothing to sell you.

## What it does

- **Save a whole video** at the quality you pick, up to 4K, or just the audio as MP3 or M4A.
- **Clip the part you want.** Scrub a real preview of the video, set your start and end down to the frame, and save only that slice instead of the whole thing.
- **Reframe for social.** One click turns a clip into vertical 9:16, square 1:1, or 4:5 for TikTok, Reels, Shorts or the feed, cropped to fill or with soft blurred bars. Mute it if you want.
- **Make a GIF** out of any clip.
- **Grab the extras.** Optionally pull the subtitles, a plain transcript, or the cover thumbnail alongside the video.
- **Do a whole playlist.** Paste a playlist or channel link (or a stack of links) and queue them all.
- **Name the file** whatever you like, and it remembers your recent downloads.

The engine keeps itself up to date so downloads keep working as sites change. Everything lands in a folder called `Amber` in your Downloads.

![clipping in amber](docs/amber-clip.png)

## Download

**[Download amber for Windows](https://github.com/0xCybin/amber/releases/latest)** from the Releases page, run the installer, and that is it. The downloader engine and ffmpeg are built in, so there is nothing else to set up.

If Windows shows a blue "Windows protected your PC" box, click **More info**, then **Run anyway**. That box shows up for any small tool that is not signed by a giant company. amber is open source, so you can read every line first.

## Please use it right

amber is a friendly front end for [yt-dlp](https://github.com/yt-dlp/yt-dlp), which does the actual downloading. Use it for things you are allowed to save: your own uploads, Creative Commons and public domain video, and videos you just want to watch offline. Do not use it to pirate other people's work or to break a site's terms of service. That part is on you.

## Building it yourself

amber is a [Tauri](https://tauri.app) app, a Rust core with a React front end. You need Node and the Rust toolchain.

```
npm install
npm run fetch-binaries   # pulls yt-dlp + ffmpeg into src-tauri/binaries
npm run tauri dev        # run it in dev
npm run tauri build      # build the installer
```

## Credits

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) does the downloading.
- [ffmpeg](https://ffmpeg.org) does the merging, clipping, reframing and GIFs.

## License

MIT. See [LICENSE](LICENSE).
