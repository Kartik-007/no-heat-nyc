// Report a click to POST /api/track (counts only: the event name, nothing else). Fire and forget: sendBeacon where
// available, else a keepalive fetch. Never throws, never waits, and a failure is invisible to the person.
export function track(event: "pack.copy"): void {
  try {
    const body = JSON.stringify({ event });
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      if (navigator.sendBeacon("/api/track", new Blob([body], { type: "application/json" }))) return;
    }
    void fetch("/api/track", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => undefined);
  } catch {
    // counting must never affect the page
  }
}
