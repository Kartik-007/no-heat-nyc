import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

// Home-screen icon: the coral thermometer from app/icon.svg on the app's dark background (scaled from 32 to 180).
export default function AppleIcon() {
  const k = 180 / 32;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", background: "#0b1320" }}>
        <div style={{ position: "absolute", left: 12.5 * k, top: 4 * k, width: 7 * k, height: 18 * k, borderRadius: 3.5 * k, background: "#ff4a3d" }} />
        <div style={{ position: "absolute", left: (16 - 6.5) * k, top: (22.5 - 6.5) * k, width: 13 * k, height: 13 * k, borderRadius: 6.5 * k, background: "#ff4a3d" }} />
      </div>
    ),
    size,
  );
}
