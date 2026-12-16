"use client";

// Vercel Web Analytics (page views, cookieless). An address can end up in a page's web address (a shared link, the
// browser's own form fallback, a mistyped path), so no part of it is ever sent:
// - The React build of the package is used with a fixed route and path of "/" (the site has one page). That turns off
//   its automatic tracking, which would send the real pathname (from usePathname) as the page's route and path, and
//   sends exactly one page view with route "/" and path "/".
// - beforeSend replaces the event's URL with the site's origin plus "/": no path, query string or hash.
// The referrer (document.referrer) is sent as the browser reports it; it is set by the linking site's policy, not ours
// (usually just that site's name). Links between this site's own pages are dropped by the script.
import { Analytics, type BeforeSendEvent } from "@vercel/analytics/react";

export function redactUrl(raw: string): string | null {
  try {
    return `${new URL(raw).origin}/`;
  } catch {
    return null;
  }
}

function beforeSend(event: BeforeSendEvent): BeforeSendEvent | null {
  const url = redactUrl(event.url);
  return url ? { ...event, url } : null;
}

export default function SiteAnalytics() {
  return <Analytics route="/" path="/" framework="next" beforeSend={beforeSend} />;
}
