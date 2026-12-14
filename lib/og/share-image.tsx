// Share card (Open Graph / Twitter): wordmark, headline and coral complaint dots on the app's dark background.
// No statistics on it, so it never goes stale.
import { ImageResponse } from "next/og";

export const SHARE_TITLE = "Is your landlord breaking the heat law right now?";
export const SHARE_SIZE = { width: 1200, height: 630 };

// Deterministic pseudo-random dots (same image on every build).
function dots(n: number) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  return Array.from({ length: n }, () => {
    // Denser toward the right, like the citywide map behind the landing text.
    const x = 520 + Math.pow(rnd(), 0.7) * 680;
    const y = rnd() * 630;
    const r = 3 + rnd() * 7;
    const o = 0.25 + rnd() * 0.7;
    return { x, y, r, o };
  });
}

export function renderShareImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", background: "#0b1320", color: "#eef3f8", fontFamily: "sans-serif" }}>
        {dots(170).map((d, i) => (
          <div
            key={i}
            style={{ position: "absolute", left: d.x, top: d.y, width: d.r * 2, height: d.r * 2, borderRadius: d.r, background: "#ff4a3d", opacity: d.o }}
          />
        ))}
        <div style={{ position: "absolute", inset: 0, display: "flex", background: "linear-gradient(90deg, #0b1320 0%, #0b1320ee 42%, #0b132055 75%, #0b132000 100%)" }} />
        <div style={{ position: "relative", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "64px 72px", width: 820 }}>
          <div style={{ display: "flex", fontSize: 44, fontWeight: 800, letterSpacing: -1 }}>
            No Heat&nbsp;<span style={{ color: "#ff4a3d" }}>NYC</span>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", fontSize: 76, fontWeight: 800, lineHeight: 1.04, letterSpacing: -2 }}>
            Is your landlord breaking the&nbsp;<span style={{ color: "#ff4a3d" }}>heat law</span>&nbsp;right now?
          </div>
          <div style={{ display: "flex", fontSize: 28, color: "#9fb0c4" }}>Type your NYC address. Know in seconds.</div>
        </div>
      </div>
    ),
    SHARE_SIZE,
  );
}
