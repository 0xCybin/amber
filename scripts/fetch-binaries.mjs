// Fetches the bundled binaries (yt-dlp, ffmpeg, ffprobe) into src-tauri/binaries/.
// These are gitignored so they never bloat the repo. Run once before building.
//
//   npm run fetch-binaries
//
// Windows only for now. On other platforms, place yt-dlp, ffmpeg and ffprobe in
// src-tauri/binaries/ named <name>-<rust-target-triple>[.exe].

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, copyFileSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const TRIPLE = "x86_64-pc-windows-msvc";
const BIN = join("src-tauri", "binaries");
mkdirSync(BIN, { recursive: true });

if (process.platform !== "win32") {
  console.error(
    "fetch-binaries currently targets Windows. On other platforms, place\n" +
      "yt-dlp, ffmpeg and ffprobe in src-tauri/binaries/ named <name>-<target-triple>.",
  );
  process.exit(1);
}

const sh = (cmd) => execSync(cmd, { stdio: "inherit" });

// yt-dlp
const ytdlp = join(BIN, `yt-dlp-${TRIPLE}.exe`);
if (!existsSync(ytdlp)) {
  console.log("Downloading yt-dlp...");
  sh(`curl -L -o "${ytdlp}" https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe`);
}

// ffmpeg + ffprobe (gyan.dev static essentials build)
const ffmpeg = join(BIN, `ffmpeg-${TRIPLE}.exe`);
const ffprobe = join(BIN, `ffprobe-${TRIPLE}.exe`);
if (!existsSync(ffmpeg) || !existsSync(ffprobe)) {
  console.log("Downloading ffmpeg (this one is big)...");
  const zip = join(BIN, "ffmpeg.zip");
  const ex = join(BIN, "ffx");
  sh(`curl -L -o "${zip}" https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip`);
  sh(`powershell -NoProfile -Command "Expand-Archive -Path '${zip}' -DestinationPath '${ex}' -Force"`);
  const build = readdirSync(ex).find((d) => d.startsWith("ffmpeg-"));
  const srcBin = join(ex, build, "bin");
  copyFileSync(join(srcBin, "ffmpeg.exe"), ffmpeg);
  copyFileSync(join(srcBin, "ffprobe.exe"), ffprobe);
  rmSync(zip, { force: true });
  rmSync(ex, { recursive: true, force: true });
}

console.log("Binaries ready in src-tauri/binaries/");
