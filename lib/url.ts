// URL normalisation shared by the fact-check (lane tags, allowed URLs) and the web cache (duplicate rows).

/** decodeURIComponent that never throws: a malformed "%" ("100%-no-heat") gives the text back as it is. */
export function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** Normalise a URL for an exact comparison: lower-case scheme and host, no "www.", no fragment, no tracking parameters, no trailing slash. */
export function normUrl(u: string): string | null {
  try {
    const x = new URL(u.trim());
    if (x.protocol !== "http:" && x.protocol !== "https:") return null;
    x.hash = "";
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$|ref$|ref_src$|igshid$|cmpid$)/i.test(k)) x.searchParams.delete(k);
    const path = x.pathname.replace(/\/+$/, "");
    const q = x.searchParams.toString();
    return `${x.protocol}//${x.host.toLowerCase().replace(/^www\./, "")}${path}${q ? `?${q}` : ""}`;
  } catch {
    return null;
  }
}
