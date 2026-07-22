import { useCallback, useEffect, useRef, useState } from "react";

type Props = {
  duration: number;
  value: [number, number];
  onChange: (v: [number, number]) => void;
  onScrub?: (t: number) => void;
  playhead?: number;
  thumbnail?: string;
};

function fmt(s: number): string {
  if (s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export default function Timeline({
  duration,
  value,
  onChange,
  onScrub,
  playhead,
  thumbnail,
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<null | "start" | "end">(null);
  const [start, end] = value;
  const minGap = Math.min(1, duration);

  const timeAt = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      return ratio * duration;
    },
    [duration],
  );

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const t = timeAt(e.clientX);
      if (drag === "start") {
        const ns = Math.min(t, end - minGap);
        onChange([ns, end]);
        onScrub?.(ns);
      } else {
        const ne = Math.max(t, start + minGap);
        onChange([start, ne]);
        onScrub?.(ne);
      }
    };
    const up = () => setDrag(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [drag, start, end, minGap, onChange, onScrub, timeAt]);

  const leftPct = duration > 0 ? (start / duration) * 100 : 0;
  const rightPct = duration > 0 ? (end / duration) * 100 : 100;

  return (
    <div className="tl">
      <div className="tl-track" ref={trackRef}>
        {thumbnail && <img className="tl-thumb" src={thumbnail} alt="" draggable={false} />}
        <div className="tl-mask" style={{ left: 0, width: `${leftPct}%` }} />
        <div className="tl-mask" style={{ right: 0, width: `${100 - rightPct}%` }} />
        <div className="tl-sel" style={{ left: `${leftPct}%`, width: `${rightPct - leftPct}%` }} />
        {typeof playhead === "number" && duration > 0 && (
          <div
            className="tl-playhead"
            style={{ left: `${Math.min(100, Math.max(0, (playhead / duration) * 100))}%` }}
          />
        )}
        <div
          className={`tl-handle ${drag === "start" ? "on" : ""}`}
          style={{ left: `${leftPct}%` }}
          onPointerDown={(e) => {
            e.preventDefault();
            setDrag("start");
          }}
        >
          <span className="tl-tip">{fmt(start)}</span>
        </div>
        <div
          className={`tl-handle ${drag === "end" ? "on" : ""}`}
          style={{ left: `${rightPct}%` }}
          onPointerDown={(e) => {
            e.preventDefault();
            setDrag("end");
          }}
        >
          <span className="tl-tip">{fmt(end)}</span>
        </div>
      </div>
      <div className="tl-readout">
        <span>
          start <b>{fmt(start)}</b>
        </span>
        <span className="tl-len">clip {fmt(end - start)}</span>
        <span>
          end <b>{fmt(end)}</b>
        </span>
      </div>
    </div>
  );
}
