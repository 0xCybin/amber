use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;

/// Trimmed media info we hand to the UI. We don't expose raw yt-dlp formats;
/// the UI offers clean quality presets instead.
#[derive(Serialize)]
struct MediaInfo {
    title: String,
    uploader: String,
    duration: f64, // seconds; 0 if unknown / live
    thumbnail: String,
    webpage_url: String,
    platform: String,
    is_live: bool,
}

/// Progress event streamed to the UI during a download.
#[derive(Serialize, Clone)]
struct Progress {
    id: String,
    percent: f64,
    speed: String,
    eta: String,
}

/// Pull the most meaningful line out of yt-dlp's stderr for a clean UI message.
fn clean_err(stderr: &str) -> String {
    for line in stderr.lines().rev() {
        let l = line.trim();
        if l.contains("ERROR:") {
            return l.split("ERROR:").last().unwrap_or(l).trim().to_string();
        }
    }
    stderr
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("yt-dlp failed")
        .trim()
        .to_string()
}

/// Make a user-supplied file name safe for a Windows path and safe to drop into a
/// yt-dlp output template (escape `%` so it isn't read as a template field).
fn sanitize_name(s: &str) -> String {
    let bad = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
    let mut out: String = s
        .chars()
        .filter(|c| !bad.contains(c) && !c.is_control())
        .collect();
    out = out.trim().trim_end_matches('.').trim().to_string();
    if out.chars().count() > 120 {
        out = out.chars().take(120).collect();
    }
    out = out.replace('%', "%%");
    if out.trim().is_empty() {
        out = "amber".to_string();
    }
    out
}

/// Locate a bundled ffmpeg next to the app binary (production), else fall back to
/// `ffmpeg` on PATH (dev / when not bundled).
fn resolve_ffmpeg() -> String {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in ["ffmpeg.exe", "ffmpeg-x86_64-pc-windows-msvc.exe", "ffmpeg"] {
                let p = dir.join(name);
                if p.exists() {
                    return p.to_string_lossy().to_string();
                }
            }
        }
    }
    "ffmpeg".to_string()
}

/// Strip `<...>` tags (used to clean inline timing tags from auto-captions).
fn strip_tags(s: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.trim().to_string()
}

/// Turn an .srt into a plain, de-duplicated transcript.
fn srt_to_txt(srt: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for line in srt.lines() {
        let l = line.trim();
        if l.is_empty() || l.contains("-->") {
            continue;
        }
        if l == "WEBVTT" || l.starts_with("Kind:") || l.starts_with("Language:") || l.starts_with("NOTE") {
            continue; // vtt headers
        }
        if l.chars().all(|c| c.is_ascii_digit()) {
            continue; // cue number
        }
        let clean = strip_tags(l);
        if clean.is_empty() {
            continue;
        }
        if out.last().map(|p| p.as_str()) == Some(clean.as_str()) {
            continue; // rolling-caption duplicate
        }
        out.push(clean);
    }
    out.join("\n")
}

/// Run ffmpeg for post-processing (reframe / gif). Blocking.
fn run_ffmpeg(bin: &str, args: &[String]) -> Result<(), String> {
    let out = std::process::Command::new(bin)
        .args(args)
        .output()
        .map_err(|e| format!("ffmpeg not available: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr);
        Err(format!(
            "processing failed: {}",
            stderr
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("ffmpeg error")
                .trim()
        ))
    }
}

/// Resolve a small, directly-seekable stream URL for scrubbing preview.
#[tauri::command]
async fn preview_url(app: AppHandle, url: String) -> Result<String, String> {
    let out = app
        .shell()
        .sidecar("yt-dlp")
        .map_err(|e| e.to_string())?
        .args([
            "-f",
            "18/b[acodec!=none][vcodec!=none][protocol^=http][height<=480]/bv*[protocol^=http][ext=mp4][height<=480]/bv*[protocol^=http][height<=480]",
            "-g",
            "--no-playlist",
            "--no-warnings",
            "--color",
            "never",
            url.as_str(),
        ])
        .output()
        .await
        .map_err(|e| e.to_string())?;

    if !out.status.success() {
        return Err(clean_err(String::from_utf8_lossy(&out.stderr).as_ref()));
    }

    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find(|l| l.starts_with("http"))
        .map(|l| l.trim().to_string())
        .ok_or_else(|| "no preview stream available".to_string())
}

#[derive(Serialize)]
struct QueueItem {
    title: String,
    url: String,
}

/// Expand a link (single video OR a playlist/channel) into a flat list of videos.
#[tauri::command]
async fn expand_playlist(app: AppHandle, url: String) -> Result<Vec<QueueItem>, String> {
    let out = app
        .shell()
        .sidecar("yt-dlp")
        .map_err(|e| e.to_string())?
        .args([
            "--flat-playlist",
            "--print",
            "%(title)s\t%(webpage_url,url)s",
            "--no-warnings",
            "--color",
            "never",
            url.as_str(),
        ])
        .output()
        .await
        .map_err(|e| e.to_string())?;

    if !out.status.success() {
        return Err(clean_err(String::from_utf8_lossy(&out.stderr).as_ref()));
    }

    let text = String::from_utf8_lossy(&out.stdout);
    let items: Vec<QueueItem> = text
        .lines()
        .filter_map(|l| {
            let (t, u) = l.split_once('\t')?;
            let u = u.trim();
            if !u.starts_with("http") {
                return None;
            }
            let title = if t.trim().is_empty() || t.trim() == "NA" {
                u.to_string()
            } else {
                t.trim().to_string()
            };
            Some(QueueItem {
                title,
                url: u.to_string(),
            })
        })
        .collect();

    if items.is_empty() {
        return Err("No videos found at that link".to_string());
    }
    Ok(items)
}

#[tauri::command]
async fn fetch_info(app: AppHandle, url: String) -> Result<MediaInfo, String> {
    let out = app
        .shell()
        .sidecar("yt-dlp")
        .map_err(|e| e.to_string())?
        .args([
            "-J",
            "--no-playlist",
            "--no-warnings",
            "--color",
            "never",
            url.as_str(),
        ])
        .output()
        .await
        .map_err(|e| e.to_string())?;

    if !out.status.success() {
        return Err(clean_err(String::from_utf8_lossy(&out.stderr).as_ref()));
    }

    let v: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|_| "Could not read video info".to_string())?;

    Ok(MediaInfo {
        title: v["title"].as_str().unwrap_or("Untitled").to_string(),
        uploader: v["uploader"]
            .as_str()
            .or_else(|| v["channel"].as_str())
            .or_else(|| v["uploader_id"].as_str())
            .unwrap_or("")
            .to_string(),
        duration: v["duration"].as_f64().unwrap_or(0.0),
        thumbnail: v["thumbnail"].as_str().unwrap_or("").to_string(),
        webpage_url: v["webpage_url"].as_str().unwrap_or(&url).to_string(),
        platform: v["extractor_key"]
            .as_str()
            .or_else(|| v["extractor"].as_str())
            .unwrap_or("")
            .to_string(),
        is_live: v["is_live"].as_bool().unwrap_or(false),
    })
}

fn parse_progress(line: &str, id: &str) -> Option<Progress> {
    let line = line.trim();
    let rest = line.strip_prefix("[AMBERPCT]")?;
    let (pct, rest) = rest.split_once("[SPD]")?;
    let (spd, eta) = rest.split_once("[ETA]")?;
    let percent = pct.trim().trim_end_matches('%').trim().parse::<f64>().ok()?;
    Some(Progress {
        id: id.to_string(),
        percent,
        speed: spd.trim().to_string(),
        eta: eta.trim().to_string(),
    })
}

#[tauri::command]
async fn download(
    app: AppHandle,
    url: String,
    format: String,
    out_dir: String,
    clip: Option<[f64; 2]>,
    filename: Option<String>,
    export: String,
    reframe_style: Option<String>,
    aspect: Option<String>,
    mute: bool,
    subs: bool,
    transcript: bool,
    thumbnail: bool,
    id: String,
) -> Result<String, String> {
    // Resolve output folder (default: <Downloads>/Amber).
    let base = if out_dir.trim().is_empty() {
        app.path()
            .download_dir()
            .map_err(|e| e.to_string())?
            .join("Amber")
    } else {
        std::path::PathBuf::from(out_dir)
    };
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;

    let ffmpeg = resolve_ffmpeg();
    let mut args: Vec<String> = Vec::new();

    match format.as_str() {
        "audio-mp3" => {
            for a in ["-x", "--audio-format", "mp3", "--audio-quality", "0"] {
                args.push(a.into());
            }
        }
        "audio-m4a" => {
            for a in ["-x", "--audio-format", "m4a"] {
                args.push(a.into());
            }
        }
        "best" => {
            for a in ["-f", "bv*+ba/b", "--merge-output-format", "mp4"] {
                args.push(a.into());
            }
        }
        h => {
            args.push("-f".into());
            args.push(format!("bv*[height<={h}]+ba/b[height<={h}]"));
            args.push("--merge-output-format".into());
            args.push("mp4".into());
        }
    }

    if let Some([start, end]) = clip {
        args.push("--download-sections".into());
        args.push(format!("*{start}-{end}"));
        args.push("--force-keyframes-at-cuts".into());
    }

    // Point yt-dlp at the bundled ffmpeg (for merging / clip cuts) when present.
    if ffmpeg != "ffmpeg" {
        if let Some(dir) = std::path::Path::new(&ffmpeg).parent() {
            args.push("--ffmpeg-location".into());
            args.push(dir.to_string_lossy().to_string());
        }
    }

    let post = export == "vertical" || export == "gif";
    let base_str = base
        .to_string_lossy()
        .trim_end_matches(['/', '\\'])
        .to_string();

    // Concrete output name (post-processing needs a real name, not a template).
    let name = match &filename {
        Some(f) if !f.trim().is_empty() => sanitize_name(f),
        _ if post => format!("amber_{}", id.replace('-', "").chars().take(8).collect::<String>()),
        _ => "%(title).120s [%(id)s]".to_string(),
    };

    // For post-processing, download to a temp file then ffmpeg to the final name.
    let out_tmpl = if post {
        format!("{}/.amber_src_{}.%(ext)s", base_str, id)
    } else {
        format!("{}/{}.%(ext)s", base_str, name)
    };
    for a in [
        "-o",
        &out_tmpl,
        "--no-playlist",
        "--newline",
        "--color",
        "never",
        "--progress-template",
        "download:[AMBERPCT]%(progress._percent_str)s[SPD]%(progress._speed_str)s[ETA]%(progress._eta_str)s",
    ] {
        args.push(a.into());
    }

    // Extras ride alongside a normal video/audio download (not vertical/gif).
    if !post {
        if thumbnail {
            args.push("--write-thumbnail".into());
        }
        if subs || transcript {
            for a in [
                "--write-subs",
                "--write-auto-subs",
                "--sub-langs",
                "en",
                "--convert-subs",
                "srt",
            ] {
                args.push(a.into());
            }
        }
    }

    args.push(url);

    let (mut rx, _child) = app
        .shell()
        .sidecar("yt-dlp")
        .map_err(|e| e.to_string())?
        .args(args)
        .spawn()
        .map_err(|e| e.to_string())?;

    let mut err_acc = String::new();
    let mut code: Option<i32> = None;

    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(bytes) => {
                let line = String::from_utf8_lossy(&bytes);
                if let Some(p) = parse_progress(&line, &id) {
                    let _ = app.emit("download-progress", p);
                }
            }
            CommandEvent::Stderr(bytes) => {
                let line = String::from_utf8_lossy(&bytes);
                err_acc.push_str(&line);
                err_acc.push('\n');
            }
            CommandEvent::Terminated(payload) => {
                code = payload.code;
            }
            _ => {}
        }
    }

    if code != Some(0) {
        return Err(clean_err(&err_acc));
    }

    if !post {
        if transcript {
            let match_name = name.replace("%%", "%");
            if let Ok(rd) = std::fs::read_dir(&base) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    let fname = p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_string();
                    if fname.starts_with(&match_name)
                        && (fname.ends_with(".srt") || fname.ends_with(".vtt"))
                    {
                        if let Ok(srt) = std::fs::read_to_string(&p) {
                            let _ = std::fs::write(
                                base.join(format!("{}.txt", match_name)),
                                srt_to_txt(&srt),
                            );
                        }
                        if !subs {
                            let _ = std::fs::remove_file(&p);
                        }
                        break;
                    }
                }
            }
        }
        return Ok(base_str);
    }

    // Locate the temp source file (extension can vary), then transform it.
    let prefix = format!(".amber_src_{}", id);
    let src = std::fs::read_dir(&base)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with(&prefix))
                .unwrap_or(false)
        })
        .ok_or_else(|| "downloaded file not found for processing".to_string())?;

    let _ = app.emit(
        "download-progress",
        Progress {
            id: id.clone(),
            percent: 100.0,
            speed: "processing".into(),
            eta: String::new(),
        },
    );

    let (tw, th) = match aspect.as_deref() {
        Some("1:1") => (1080, 1080),
        Some("4:5") => (1080, 1350),
        _ => (1080, 1920), // 9:16
    };
    let final_ext = if export == "gif" { "gif" } else { "mp4" };
    let final_path = format!("{}/{}.{}", base_str, name, final_ext);
    let src_str = src.to_string_lossy().to_string();

    let mut ff_args: Vec<String> = vec!["-i".into(), src_str];
    if export == "gif" {
        ff_args.push("-vf".into());
        ff_args.push("fps=15,scale=480:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer".into());
    } else if reframe_style.as_deref() == Some("blur") {
        ff_args.push("-filter_complex".into());
        ff_args.push(format!(
            "[0:v]scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},gblur=sigma=20[bg];[0:v]scale={tw}:{th}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v]"
        ));
        ff_args.push("-map".into());
        ff_args.push("[v]".into());
        if !mute {
            ff_args.push("-map".into());
            ff_args.push("0:a?".into());
        }
        for a in ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"] {
            ff_args.push(a.into());
        }
        if mute {
            ff_args.push("-an".into());
        } else {
            ff_args.push("-c:a".into());
            ff_args.push("aac".into());
        }
        ff_args.push("-movflags".into());
        ff_args.push("+faststart".into());
    } else {
        ff_args.push("-vf".into());
        ff_args.push(format!(
            "scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},setsar=1"
        ));
        for a in ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"] {
            ff_args.push(a.into());
        }
        if mute {
            ff_args.push("-an".into());
        } else {
            ff_args.push("-c:a".into());
            ff_args.push("aac".into());
        }
        ff_args.push("-movflags".into());
        ff_args.push("+faststart".into());
    }
    ff_args.push("-y".into());
    ff_args.push(final_path);

    let ff_res = run_ffmpeg(&ffmpeg, &ff_args);
    let _ = std::fs::remove_file(&src);
    ff_res?;

    Ok(base_str)
}

/// Open a folder in the OS file manager.
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let mut cmd = std::process::Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(target_os = "linux")]
    let mut cmd = std::process::Command::new("xdg-open");

    // explorer.exe returns a non-zero exit code even on success, so just spawn.
    cmd.arg(&path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Self-update the yt-dlp engine (works when installed to a writable location).
#[tauri::command]
async fn update_engine(app: AppHandle) -> Result<String, String> {
    let out = app
        .shell()
        .sidecar("yt-dlp")
        .map_err(|e| e.to_string())?
        .args(["-U"])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout)
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("Engine checked")
            .trim()
            .to_string())
    } else {
        Err(clean_err(String::from_utf8_lossy(&out.stderr).as_ref()))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            fetch_info,
            download,
            preview_url,
            open_folder,
            update_engine,
            expand_playlist
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
