import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import logo from "./assets/amber-logo.png";
import Timeline from "./components/Timeline";

type MediaInfo = {
  title: string;
  uploader: string;
  duration: number;
  thumbnail: string;
  webpage_url: string;
  platform: string;
  is_live: boolean;
};

type Progress = { id: string; percent: number; speed: string; eta: string };

const VIDEO_PRESETS = [
  { key: "best", label: "Best", sub: "max quality" },
  { key: "1080", label: "1080p", sub: "full HD" },
  { key: "720", label: "720p", sub: "HD" },
  { key: "480", label: "480p", sub: "lighter" },
];
const AUDIO_PRESETS = [
  { key: "audio-mp3", label: "MP3", sub: "audio only" },
  { key: "audio-m4a", label: "M4A", sub: "audio only" },
];
const EXPORTS = [
  { key: "video", label: "Video", sub: "normal file" },
  { key: "vertical", label: "Reframe", sub: "vertical, square" },
  { key: "gif", label: "GIF", sub: "looping" },
] as const;

function fmtDuration(s: number): string {
  if (!s || s <= 0) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

function extForFormat(f: string): string {
  if (f === "audio-mp3") return "mp3";
  if (f === "audio-m4a") return "m4a";
  return "mp4";
}

function fmtPrecise(s: number): string {
  if (s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec.toFixed(1).padStart(4, "0")}`;
}

type HistEntry = { title: string; url: string; dir: string; when: number; label: string };

type QItem = {
  id: string;
  title: string;
  url: string;
  status: "queued" | "active" | "done" | "failed";
  pct: number;
};

function relTime(t: number): string {
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function App() {
  const [url, setUrl] = useState("");
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [format, setFormat] = useState("best");
  const [mode, setMode] = useState<"full" | "clip">("full");
  const [clip, setClip] = useState<[number, number]>([0, 0]);
  const [filename, setFilename] = useState("");
  const [exportAs, setExportAs] = useState<"video" | "vertical" | "gif">("video");
  const [reframeStyle, setReframeStyle] = useState<"crop" | "blur">("crop");
  const [aspect, setAspect] = useState<"9:16" | "1:1" | "4:5">("9:16");
  const [mute, setMute] = useState(false);
  const [subs, setSubs] = useState(false);
  const [transcript, setTranscript] = useState(false);
  const [thumb, setThumb] = useState(false);

  const [previewUrl, setPreviewUrl] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewErr, setPreviewErr] = useState("");
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);

  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [savedDir, setSavedDir] = useState("");
  const [engineMsg, setEngineMsg] = useState("");
  const [history, setHistory] = useState<HistEntry[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [batchFormat, setBatchFormat] = useState("best");
  const [queue, setQueue] = useState<QItem[]>([]);
  const [building, setBuilding] = useState(false);
  const [running, setRunning] = useState(false);

  const jobRef = useRef<string>("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const playSelRef = useRef(false);

  useEffect(() => {
    const un = listen<Progress>("download-progress", (e) => {
      if (e.payload.id === jobRef.current) setProgress(e.payload);
      setQueue((prev) =>
        prev.some((q) => q.id === e.payload.id)
          ? prev.map((q) => (q.id === e.payload.id ? { ...q, pct: e.payload.percent } : q))
          : prev,
      );
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  // Auto-fill the URL box from the clipboard on launch and when the window regains focus.
  useEffect(() => {
    const fill = async () => {
      try {
        const t = (await readText())?.trim() ?? "";
        if (/^https?:\/\//i.test(t)) setUrl((prev) => (prev ? prev : t));
      } catch {
        /* clipboard unavailable */
      }
    };
    fill();
    window.addEventListener("focus", fill);
    return () => window.removeEventListener("focus", fill);
  }, []);

  // Quietly self-heal the engine once a day (yt-dlp changes often to keep up with sites).
  useEffect(() => {
    const last = Number(localStorage.getItem("amber.engineCheck") || 0);
    if (Date.now() - last > 86400000) {
      localStorage.setItem("amber.engineCheck", String(Date.now()));
      invoke("update_engine").catch(() => {});
    }
  }, []);

  useEffect(() => {
    try {
      const h = JSON.parse(localStorage.getItem("amber.history") || "[]");
      if (Array.isArray(h)) setHistory(h);
    } catch {
      /* ignore */
    }
  }, []);

  const clipAvailable = !!info && info.duration > 0 && !info.is_live;

  // Lazily resolve the preview stream the first time Clip mode is opened.
  useEffect(() => {
    if (mode !== "clip" || !clipAvailable || !info) return;
    if (previewUrl || previewLoading || previewErr) return;
    setPreviewLoading(true);
    invoke<string>("preview_url", { url: info.webpage_url })
      .then((u) => setPreviewUrl(u))
      .catch((e) => setPreviewErr(String(e)))
      .finally(() => setPreviewLoading(false));
  }, [mode, clipAvailable, info, previewUrl, previewLoading, previewErr]);

  function resetOutcome() {
    setProgress(null);
    setSavedDir("");
  }

  async function fetchInfo() {
    const u = url.trim();
    if (!u) return;
    setInfo(null);
    setError("");
    setPreviewUrl("");
    setPreviewErr("");
    resetOutcome();
    setLoading(true);
    try {
      const data = await invoke<MediaInfo>("fetch_info", { url: u });
      setInfo(data);
      setFilename(data.title || "");
      if (data.duration > 0) setClip([0, Math.min(30, data.duration)]);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  function seek(t: number) {
    const v = videoRef.current;
    const ct = Math.max(0, Math.min(t, info?.duration ?? t));
    if (v && isFinite(ct)) {
      try {
        v.currentTime = ct;
      } catch {
        /* not seekable yet */
      }
    }
    setPlayhead(ct);
  }

  function nudge(delta: number) {
    const v = videoRef.current;
    if (v && !v.paused) v.pause();
    seek(playhead + delta);
  }

  function setInHere() {
    setClip([Math.max(0, Math.min(playhead, clip[1] - 0.1)), clip[1]]);
  }

  function setOutHere() {
    const dur = info?.duration ?? playhead;
    setClip([clip[0], Math.min(dur, Math.max(playhead, clip[0] + 0.1))]);
  }

  function playPause() {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      playSelRef.current = false;
      v.muted = false;
      v.play();
    } else {
      v.pause();
    }
  }

  function playSelection() {
    const v = videoRef.current;
    if (!v) return;
    seek(clip[0]);
    playSelRef.current = true;
    v.muted = false;
    v.play();
  }

  async function startDownload() {
    if (!info) return;
    const id = crypto.randomUUID();
    jobRef.current = id;
    setDownloading(true);
    setError("");
    setSavedDir("");
    setProgress({ id, percent: 0, speed: "", eta: "" });
    const clipArg = mode === "clip" && clipAvailable ? clip : null;
    try {
      const dir = await invoke<string>("download", {
        url: info.webpage_url,
        format,
        outDir: "",
        clip: clipArg,
        filename: filename.trim() || null,
        export: exportAs,
        reframeStyle,
        aspect,
        mute,
        subs,
        transcript,
        thumbnail: thumb,
        id,
      });
      setSavedDir(dir);
      const fmtLabel =
        format === "best"
          ? "Best"
          : format === "audio-mp3"
            ? "MP3"
            : format === "audio-m4a"
              ? "M4A"
              : `${format}p`;
      const label =
        exportAs === "gif"
          ? "GIF"
          : exportAs === "vertical"
            ? `Reframe ${aspect}`
            : (mode === "clip" && clipAvailable ? "Clip · " : "") + fmtLabel;
      addToHistory({ title: info.title, url: info.webpage_url, dir, when: Date.now(), label });
    } catch (e) {
      setError(String(e));
    } finally {
      setDownloading(false);
    }
  }

  async function openFolder() {
    try {
      await invoke("open_folder", { path: savedDir });
    } catch (e) {
      setError("Could not open folder: " + String(e));
    }
  }

  async function updateEngine() {
    setEngineMsg("Checking…");
    try {
      setEngineMsg(await invoke<string>("update_engine"));
    } catch {
      setEngineMsg("Update failed");
    }
    setTimeout(() => setEngineMsg(""), 6000);
  }

  function addToHistory(entry: HistEntry) {
    setHistory((prev) => {
      const next = [entry, ...prev].slice(0, 50);
      localStorage.setItem("amber.history", JSON.stringify(next));
      return next;
    });
  }

  function clearHistory() {
    setHistory([]);
    localStorage.removeItem("amber.history");
  }

  async function buildQueue() {
    const lines = batchText
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => /^https?:\/\//i.test(s));
    if (!lines.length) return;
    setBuilding(true);
    setError("");
    const items: QItem[] = [];
    for (const line of lines) {
      try {
        const entries = await invoke<{ title: string; url: string }[]>("expand_playlist", {
          url: line,
        });
        for (const e of entries)
          items.push({
            id: crypto.randomUUID(),
            title: e.title,
            url: e.url,
            status: "queued",
            pct: 0,
          });
      } catch {
        /* skip links that fail to resolve */
      }
    }
    setQueue(items);
    setBuilding(false);
    if (!items.length) setError("No videos found in those links.");
  }

  async function runQueue() {
    setRunning(true);
    for (const item of queue) {
      setQueue((prev) => prev.map((q) => (q.id === item.id ? { ...q, status: "active" } : q)));
      try {
        await invoke("download", {
          url: item.url,
          format: batchFormat,
          outDir: "",
          clip: null,
          filename: null,
          export: "video",
          reframeStyle: null,
          aspect: null,
          mute: false,
          subs: false,
          transcript: false,
          thumbnail: false,
          id: item.id,
        });
        setQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, status: "done", pct: 100 } : q)),
        );
      } catch {
        setQueue((prev) => prev.map((q) => (q.id === item.id ? { ...q, status: "failed" } : q)));
      }
    }
    setRunning(false);
  }

  function switchMode(m: "full" | "clip") {
    setMode(m);
    resetOutcome();
  }

  function chooseExport(e: "video" | "vertical" | "gif") {
    setExportAs(e);
    if (e !== "video" && format.startsWith("audio")) setFormat("best");
    resetOutcome();
  }

  const pct = progress ? Math.min(100, Math.max(0, progress.percent)) : 0;
  const showControls = mode === "full" || clipAvailable;
  const actionLabel =
    exportAs === "gif"
      ? "Create GIF"
      : exportAs === "vertical"
        ? "Reframe"
        : mode === "clip"
          ? "Download clip"
          : "Download";
  const outExt = exportAs === "gif" ? "gif" : exportAs === "vertical" ? "mp4" : extForFormat(format);

  const qualityPicker = (
    <div className="quality">
      <div className="q-group">
        <span className="q-label">Video</span>
        <div className="q-grid">
          {VIDEO_PRESETS.map((p) => (
            <button
              key={p.key}
              className={`chip ${format === p.key ? "on" : ""}`}
              onClick={() => setFormat(p.key)}
            >
              <span className="chip-label">{p.label}</span>
              <span className="chip-sub">{p.sub}</span>
            </button>
          ))}
        </div>
      </div>
      {exportAs === "video" && (
        <div className="q-group">
          <span className="q-label">Audio</span>
          <div className="q-grid">
            {AUDIO_PRESETS.map((p) => (
              <button
                key={p.key}
                className={`chip ${format === p.key ? "on" : ""}`}
                onClick={() => setFormat(p.key)}
              >
                <span className="chip-label">{p.label}</span>
                <span className="chip-sub">{p.sub}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      className="app"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const data = (
          e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain")
        ).trim();
        const first = data.split(/\s+/)[0];
        if (/^https?:\/\//i.test(first)) setUrl(first);
      }}
    >
      <header className="topbar" data-tauri-drag-region>
        <img src={logo} className="brand-mark" alt="Amber" />
        <div className="brand-text">
          <span className="wordmark">amber</span>
        </div>
        <div className="header-actions">
          <button className="history-btn" onClick={() => setBatchMode((b) => !b)}>
            {batchMode ? "Single" : "Batch"}
          </button>
          <button className="history-btn" onClick={() => setShowHistory(true)}>
            History
          </button>
        </div>
      </header>

      <main className="stage">
        {batchMode ? (
          <section className="batch panel">
            <textarea
              className="input batch-input"
              placeholder="Paste video links or a playlist link, one per line"
              value={batchText}
              spellCheck={false}
              onChange={(e) => setBatchText(e.currentTarget.value)}
            />
            <div className="batch-row">
              <div className="q-grid batch-quality">
                {VIDEO_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    className={`chip ${batchFormat === p.key ? "on" : ""}`}
                    onClick={() => setBatchFormat(p.key)}
                  >
                    <span className="chip-label">{p.label}</span>
                    <span className="chip-sub">{p.sub}</span>
                  </button>
                ))}
              </div>
              <button className="btn-ghost" onClick={buildQueue} disabled={building}>
                {building ? "Building…" : "Build queue"}
              </button>
            </div>
            {queue.length > 0 && (
              <div className="queue">
                {queue.map((q) => (
                  <div className="q-row" key={q.id}>
                    <span className="q-title" title={q.title}>
                      {q.title}
                    </span>
                    <span className={`q-status ${q.status}`}>
                      {q.status === "active" ? `${q.pct.toFixed(0)}%` : q.status}
                    </span>
                  </div>
                ))}
                <button className="btn run-queue" onClick={runQueue} disabled={running}>
                  {running ? "Downloading…" : `Download all (${queue.length})`}
                </button>
              </div>
            )}
          </section>
        ) : (
          <>
        <section className="urlbar panel">
          <input
            className="input url-input"
            placeholder="Paste a video or stream link…"
            value={url}
            spellCheck={false}
            onChange={(e) => setUrl(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && fetchInfo()}
          />
          <button className="btn" onClick={fetchInfo} disabled={loading || !url.trim()}>
            {loading ? "Reading…" : "Fetch"}
          </button>
        </section>

        {error && <div className="error-note">{error}</div>}

        {!info && !loading && !error && (
          <div className="empty">
            <img src={logo} className="empty-mark" alt="" />
            <p className="empty-title">Paste a link to begin</p>
            <p className="hint">
              YouTube, TikTok, Instagram, X, Reddit, Twitch and more. Runs entirely on your
              machine. No ads, no tracking.
            </p>
          </div>
        )}

        {info && (
          <section className="media panel">
            <div className="media-head">
              {info.thumbnail ? (
                <img className="thumb" src={info.thumbnail} alt="" />
              ) : (
                <div className="thumb thumb-empty" />
              )}
              <div className="meta">
                <h2 className="title" title={info.title}>
                  {info.title}
                </h2>
                <div className="meta-row">
                  {info.uploader && <span className="uploader">{info.uploader}</span>}
                  {info.platform && <span className="badge">{info.platform}</span>}
                  {info.is_live ? (
                    <span className="badge live">LIVE</span>
                  ) : (
                    info.duration > 0 && <span className="dur">{fmtDuration(info.duration)}</span>
                  )}
                </div>
              </div>
            </div>

            <div className="seg">
              <button
                className={`seg-btn ${mode === "full" ? "on" : ""}`}
                onClick={() => switchMode("full")}
              >
                Full
              </button>
              <button
                className={`seg-btn ${mode === "clip" ? "on" : ""}`}
                onClick={() => switchMode("clip")}
              >
                Clip
              </button>
            </div>

            {mode === "clip" &&
              (clipAvailable ? (
                <>
                  <div className="preview">
                    {previewUrl && !previewErr ? (
                      <video
                        ref={videoRef}
                        src={previewUrl}
                        muted
                        playsInline
                        preload="auto"
                        className="preview-vid"
                        onLoadedMetadata={() => seek(clip[0])}
                        onPlay={() => setPlaying(true)}
                        onPause={() => setPlaying(false)}
                        onError={() => setPreviewErr("Preview not available for this source")}
                        onTimeUpdate={(e) => {
                          const ct = e.currentTarget.currentTime;
                          setPlayhead(ct);
                          if (playSelRef.current && ct >= clip[1]) {
                            e.currentTarget.pause();
                            playSelRef.current = false;
                          }
                        }}
                      />
                    ) : (
                      <div className="preview-vid preview-empty">
                        {previewErr ? "Preview not available for this source" : "Loading preview…"}
                      </div>
                    )}
                    {previewUrl && (
                      <div className="transport">
                        <span className="transport-time">{fmtPrecise(playhead)}</span>
                        <div className="transport-nudge">
                          <button className="tbtn" onClick={() => nudge(-1)}>
                            −1s
                          </button>
                          <button className="tbtn" onClick={() => nudge(-0.1)}>
                            −0.1
                          </button>
                          <button className="tbtn tbtn-play" onClick={playPause}>
                            {playing ? "⏸" : "▶"}
                          </button>
                          <button className="tbtn" onClick={() => nudge(0.1)}>
                            +0.1
                          </button>
                          <button className="tbtn" onClick={() => nudge(1)}>
                            +1s
                          </button>
                        </div>
                        <div className="transport-set">
                          <button className="btn-ghost tset" onClick={setInHere}>
                            Set In
                          </button>
                          <button className="btn-ghost tset" onClick={playSelection}>
                            Play clip
                          </button>
                          <button className="btn-ghost tset" onClick={setOutHere}>
                            Set Out
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  <Timeline
                    duration={info.duration}
                    value={clip}
                    onChange={setClip}
                    onScrub={seek}
                    playhead={playhead}
                    thumbnail={info.thumbnail}
                  />
                </>
              ) : (
                <div className="clip-placeholder hint">
                  Clip mode needs a known length, which live streams don't have. Grab the full
                  stream instead.
                </div>
              ))}

            {showControls && (
              <>
                <div className="q-group">
                  <span className="q-label">Export as</span>
                  <div className="export-row">
                    {EXPORTS.map((e) => (
                      <button
                        key={e.key}
                        className={`chip ${exportAs === e.key ? "on" : ""}`}
                        onClick={() => chooseExport(e.key)}
                      >
                        <span className="chip-label">{e.label}</span>
                        <span className="chip-sub">{e.sub}</span>
                      </button>
                    ))}
                  </div>
                  {exportAs === "vertical" && (
                    <div className="reframe-opts">
                      <div className="seg reframe-seg">
                        {(["9:16", "1:1", "4:5"] as const).map((a) => (
                          <button
                            key={a}
                            className={`seg-btn ${aspect === a ? "on" : ""}`}
                            onClick={() => setAspect(a)}
                          >
                            {a}
                          </button>
                        ))}
                      </div>
                      <div className="seg">
                        <button
                          className={`seg-btn ${reframeStyle === "crop" ? "on" : ""}`}
                          onClick={() => setReframeStyle("crop")}
                        >
                          Fill
                        </button>
                        <button
                          className={`seg-btn ${reframeStyle === "blur" ? "on" : ""}`}
                          onClick={() => setReframeStyle("blur")}
                        >
                          Blur
                        </button>
                      </div>
                      <label className="mute-toggle">
                        <input
                          type="checkbox"
                          checked={mute}
                          onChange={(e) => setMute(e.currentTarget.checked)}
                        />
                        Mute
                      </label>
                    </div>
                  )}
                </div>

                {qualityPicker}

                {exportAs === "video" && (
                  <div className="q-group">
                    <span className="q-label">Extras</span>
                    <div className="q-grid extras-grid">
                      <button className={`chip ${subs ? "on" : ""}`} onClick={() => setSubs(!subs)}>
                        <span className="chip-label">Subtitles</span>
                        <span className="chip-sub">.srt</span>
                      </button>
                      <button
                        className={`chip ${transcript ? "on" : ""}`}
                        onClick={() => setTranscript(!transcript)}
                      >
                        <span className="chip-label">Transcript</span>
                        <span className="chip-sub">.txt</span>
                      </button>
                      <button className={`chip ${thumb ? "on" : ""}`} onClick={() => setThumb(!thumb)}>
                        <span className="chip-label">Thumbnail</span>
                        <span className="chip-sub">image</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="filename-row">
                  <span className="q-label">Save as</span>
                  <input
                    className="input filename-input"
                    value={filename}
                    spellCheck={false}
                    placeholder="File name"
                    onChange={(e) => setFilename(e.currentTarget.value)}
                  />
                  <span className="filename-ext">.{outExt}</span>
                </div>

                {savedDir ? (
                  <div className="done">
                    <span className="done-msg">Set in amber ✦ saved to your Amber folder</span>
                    <button className="btn-ghost" onClick={openFolder}>
                      Open folder
                    </button>
                  </div>
                ) : downloading ? (
                  <div className="progress">
                    <div className="track">
                      <div className="fill" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="progress-meta">
                      <span>{pct.toFixed(0)}%</span>
                      <span className="hint">
                        {progress?.speed} {progress?.eta && `· ${progress.eta} left`}
                      </span>
                    </div>
                  </div>
                ) : (
                  <button className="btn download-btn" onClick={startDownload}>
                    {actionLabel}
                  </button>
                )}
              </>
            )}
          </section>
        )}
          </>
        )}
      </main>

      <footer className="foot">
        <span className="hint">
          Amber by Cybin · for content you own, Creative Commons, and personal offline use
        </span>
        <button className="engine-btn" onClick={updateEngine}>
          {engineMsg || "Update engine"}
        </button>
      </footer>

      {showHistory && (
        <div className="drawer-scrim" onClick={() => setShowHistory(false)}>
          <div className="drawer panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <span className="drawer-title">Recent downloads</span>
              <button className="btn-ghost tset" onClick={() => setShowHistory(false)}>
                Close
              </button>
            </div>
            {history.length === 0 ? (
              <p className="hint">Nothing here yet.</p>
            ) : (
              <div className="hist-list">
                {history.map((h, i) => (
                  <div className="hist-row" key={i}>
                    <div className="hist-meta">
                      <span className="hist-title" title={h.title}>
                        {h.title}
                      </span>
                      <span className="hint">
                        {h.label} · {relTime(h.when)}
                      </span>
                    </div>
                    <div className="hist-actions">
                      <button
                        className="btn-ghost tset"
                        onClick={() => invoke("open_folder", { path: h.dir })}
                      >
                        Open
                      </button>
                      <button
                        className="btn-ghost tset"
                        onClick={() => {
                          setUrl(h.url);
                          setShowHistory(false);
                        }}
                      >
                        Re-grab
                      </button>
                    </div>
                  </div>
                ))}
                <button className="btn-ghost clear-hist" onClick={clearHistory}>
                  Clear history
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
