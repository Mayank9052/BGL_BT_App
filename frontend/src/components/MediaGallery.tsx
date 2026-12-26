// [BTL-2026-12-15] Shared media gallery:
//   <MediaStack>    – compact cell: first thumbnail + "+N" badge, click opens the gallery.
//   <MediaLightbox> – full-screen viewer with ‹ › arrows, ← → / Esc keys,
//                     swipe on mobile, "3 / 12" counter and a thumbnail strip.
import { useCallback, useEffect, useRef, useState } from "react";

export interface MediaItem { url: string; name: string; type: string | null; }

const isImg = (t: string | null) => !!t?.startsWith("image/");
const isVid = (t: string | null) => !!t?.startsWith("video/");
const icon = (t: string | null) =>
  !t ? "📎" : t.startsWith("image/") ? "🖼" : t.includes("pdf") ? "📄" : t.startsWith("video/") ? "🎬" : "📎";

// ─── Lightbox ───────────────────────────────────────────────────────────────
export function MediaLightbox({ items, start = 0, onClose }:
  { items: MediaItem[]; start?: number; onClose: () => void }) {
  const total = items.length;
  const [idx, setIdx] = useState(() => Math.min(Math.max(start, 0), Math.max(total - 1, 0)));
  const stripRef = useRef<HTMLDivElement>(null);
  const touchX = useRef<number | null>(null);

  const go = useCallback((d: number) => {
    if (total < 2) return;
    setIdx((i) => (i + d + total) % total);
  }, [total]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prevOverflow; };
  }, [go, onClose]);

  // keep the active thumbnail visible
  useEffect(() => {
    const el = stripRef.current?.children[idx] as HTMLElement | undefined;
    el?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [idx]);

  if (total === 0) return null;
  const m = items[idx];

  const arrow = (side: "left" | "right"): React.CSSProperties => ({
    position: "absolute", top: "50%", [side]: 18, transform: "translateY(-50%)",
    width: 48, height: 48, borderRadius: "50%", border: "1px solid rgba(255,255,255,0.25)",
    background: "rgba(255,255,255,0.12)", color: "#fff", fontSize: 28, lineHeight: "44px",
    cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
    backdropFilter: "blur(4px)", zIndex: 2,
  });

  return (
    <div onClick={onClose}
      onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => {
        if (touchX.current == null) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
        touchX.current = null;
      }}
      style={{ position: "fixed", inset: 0, background: "rgba(5,12,24,0.94)", zIndex: 10000,
        display: "flex", flexDirection: "column" }}>

      {/* top bar */}
      <div onClick={(e) => e.stopPropagation()}
        style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 18px", color: "#e2e8f0" }}>
        <span style={{ background: "rgba(255,255,255,0.12)", borderRadius: 20, padding: "4px 12px",
          fontSize: 13, fontWeight: 700, whiteSpace: "nowrap" }}>{idx + 1} / {total}</span>
        <span title={m.name} style={{ flex: 1, minWidth: 0, fontSize: 13, overflow: "hidden",
          textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: 0.85 }}>{m.name}</span>
        <a href={m.url} target="_blank" rel="noopener noreferrer"
          style={{ color: "#fff", fontSize: 12, fontWeight: 600, textDecoration: "none",
            border: "1px solid rgba(255,255,255,0.25)", borderRadius: 6, padding: "6px 12px", whiteSpace: "nowrap" }}>
          Open ↗</a>
        <button type="button" onClick={onClose} aria-label="Close"
          style={{ background: "rgba(255,255,255,0.12)", border: "1px solid rgba(255,255,255,0.25)",
            color: "#fff", fontSize: 16, cursor: "pointer", borderRadius: 6, width: 34, height: 34 }}>✕</button>
      </div>

      {/* stage */}
      <div style={{ flex: 1, minHeight: 0, position: "relative", display: "flex",
        alignItems: "center", justifyContent: "center", padding: "0 76px" }}>
        {total > 1 && <button type="button" aria-label="Previous" style={arrow("left")}
          onClick={(e) => { e.stopPropagation(); go(-1); }}>‹</button>}
        <div onClick={(e) => e.stopPropagation()} key={m.url}
          style={{ maxWidth: "100%", maxHeight: "100%", display: "flex", animation: "mgFade .18s ease" }}>
          {isImg(m.type)
            ? <img src={m.url} alt={m.name} style={{ maxWidth: "100%", maxHeight: "calc(100vh - 190px)",
                objectFit: "contain", borderRadius: 8, boxShadow: "0 10px 40px rgba(0,0,0,0.5)" }} />
            : isVid(m.type)
            ? <video src={m.url} controls autoPlay style={{ maxWidth: "100%", maxHeight: "calc(100vh - 190px)", borderRadius: 8 }} />
            : <div style={{ background: "#fff", borderRadius: 12, padding: "40px 56px", textAlign: "center", minWidth: 280 }}>
                <div style={{ fontSize: 52, marginBottom: 14 }}>{icon(m.type)}</div>
                <p style={{ fontWeight: 600, marginBottom: 18, color: "#0a2540", wordBreak: "break-word" }}>{m.name}</p>
                <a href={m.url} target="_blank" rel="noopener noreferrer"
                  style={{ display: "inline-block", background: "#1e3a5f", color: "#fff",
                    padding: "11px 28px", borderRadius: 8, textDecoration: "none", fontWeight: 600 }}>Open / Download ↗</a>
              </div>}
        </div>
        {total > 1 && <button type="button" aria-label="Next" style={arrow("right")}
          onClick={(e) => { e.stopPropagation(); go(1); }}>›</button>}
      </div>

      {/* thumbnail strip */}
      {total > 1 && (
        <div ref={stripRef} onClick={(e) => e.stopPropagation()}
          style={{ display: "flex", gap: 8, overflowX: "auto", padding: "12px 18px 16px",
            justifyContent: total <= 12 ? "center" : "flex-start", scrollbarWidth: "thin" }}>
          {items.map((t, i) => (
            <button key={t.url + i} type="button" onClick={() => setIdx(i)} title={t.name}
              style={{ flex: "0 0 auto", width: 64, height: 64, padding: 0, borderRadius: 6, overflow: "hidden",
                cursor: "pointer", background: "#1e293b",
                border: i === idx ? "2px solid #38bdf8" : "2px solid transparent",
                opacity: i === idx ? 1 : 0.55, transition: "opacity .15s, border-color .15s" }}>
              {isImg(t.type)
                ? <img src={t.url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                : <span style={{ fontSize: 26, lineHeight: "60px", color: "#fff" }}>{icon(t.type)}</span>}
            </button>
          ))}
        </div>
      )}
      <style>{"@keyframes mgFade{from{opacity:.25;transform:scale(.985)}to{opacity:1;transform:none}}"}</style>
    </div>
  );
}

// ─── Compact cell: 1 thumbnail + "+N" ───────────────────────────────────────
export function MediaStack({ items, size = 46 }: { items: MediaItem[]; size?: number }) {
  const [open, setOpen] = useState<number | null>(null);
  if (items.length === 0) return <span style={{ color: "#cbd5e1", fontSize: 11 }}>—</span>;
  const first = items[0];
  const more = items.length - 1;
  return (
    <>
      {open != null && <MediaLightbox items={items} start={open} onClose={() => setOpen(null)} />}
      <button type="button" onClick={() => setOpen(0)}
        title={items.length > 1 ? `View all ${items.length} files` : first.name}
        style={{ position: "relative", width: size, height: size, padding: 0, borderRadius: 7,
          border: "1px solid #e2e8f0", background: "#f1f5f9", cursor: "pointer", overflow: "visible",
          boxShadow: more > 0 ? "3px 3px 0 -1px #fff, 3px 3px 0 0 #cbd5e1, 6px 6px 0 -1px #fff, 6px 6px 0 0 #e2e8f0" : "none" }}>
        <span style={{ display: "block", width: "100%", height: "100%", borderRadius: 6, overflow: "hidden" }}>
          {isImg(first.type)
            ? <img src={first.url} alt={first.name} loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
            : <span style={{ fontSize: 22, lineHeight: `${size - 2}px` }}>{icon(first.type)}</span>}
        </span>
        {more > 0 && (
          <span style={{ position: "absolute", right: -8, bottom: -8, minWidth: 24, height: 22, padding: "0 6px",
            borderRadius: 11, background: "#0a2540", color: "#fff", fontSize: 11, fontWeight: 800,
            display: "flex", alignItems: "center", justifyContent: "center", border: "2px solid #fff" }}>
            +{more}</span>
        )}
      </button>
    </>
  );
}
