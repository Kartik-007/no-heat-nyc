// Address display helpers shared by the server (pack template, drop-in centers) and the client (report heading,
// owner card).

const KEEP_UPPER = new Set(["FDR", "JFK", "MLK", "NYC", "NY", "US", "USA", "UN", "LGA", "LIC", "NYCHA", "PO", "NE", "NW", "SE", "SW", "PH", "BLDG"]);
// Street names whose inner capital is part of the name.
const MAC_NAMES: Record<string, string> = { macdougal: "MacDougal", macdonough: "MacDonough", macarthur: "MacArthur", macneil: "MacNeil" };

/** "2265 OLINVILLE AVENUE" -> "2265 Olinville Avenue"; "MC DONALD" -> "McDonald"; "O'BRIEN" -> "O'Brien"; "FDR" stays. */
function titleWords(part: string): string {
  return part
    .split(/(\s+)/)
    .map((w) => {
      if (/^\s+$/.test(w) || !w) return w;
      if (KEEP_UPPER.has(w.replace(/[.,]/g, ""))) return w;
      if (/^\p{Lu}\.?$/u.test(w)) return w; // an initial ("M L King") stays upper case
      // A unit or suite code ("200B", "4C", "PH2", "12-B") stays upper case; an ordinal ("116TH") does not.
      if (/^(?:\d+-?[A-Z]{1,2}|PH-?\w*|[A-Z]-?\d+)[,.]?$/.test(w) && !/^\d+(?:ST|ND|RD|TH)[,.]?$/.test(w)) return w;
      const mac = MAC_NAMES[w.toLowerCase().replace(/[,.]$/, "")];
      if (mac) return mac + w.slice(mac.length);
      return w.toLowerCase().replace(/(^|[-/'’])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());
    })
    .join("")
    .replace(/\bMc (\p{L})/gu, (_, c: string) => `Mc${c.toUpperCase()}`)
    .replace(/\bMc(\p{Ll})/gu, (_, c: string) => `Mc${c.toUpperCase()}`);
}

const allCaps = (p: string) => p === p.toUpperCase() && /\p{Lu}{2}/u.test(p);

/** "2265 OLINVILLE AVENUE, Bronx, NY, USA" -> "2265 Olinville Avenue, Bronx, NY" (the form the letter uses). */
export function displayAddress(label: string): string {
  const parts = label.split(",").map((p) => p.trim()).filter(Boolean);
  while (parts.length && /^(usa|united states)$/i.test(parts[parts.length - 1])) parts.pop();
  return parts
    .map((p) => (allCaps(p) && !/^NY(\s+\d{5}(-\d{4})?)?$/.test(p) ? titleWords(p) : p))
    .join(", ");
}

/** A drop-in center's address from the city dataset, without repeating the borough or zip the address already has. */
export function dropInAddress(r: { address?: string; borough?: string; postcode?: string }): string {
  const a = (r.address ?? "").replace(/Â? /g, " ").replace(/Â(?=\s)/g, "").replace(/\s*;\s*/g, ", ").replace(/\s+/g, " ").trim();
  // A part repeated next to itself ("…, Bronx, Bronx, NY") is shown once.
  const parts = a.split(",").map((p) => p.trim()).filter((p, i, all) => p && p.toLowerCase() !== all[i - 1]?.toLowerCase());
  const tail = r.postcode ? `NY ${r.postcode}` : "NY";
  if (!a) return [r.borough, tail].filter(Boolean).join(", ");
  // Already has a state or zip ("…, Jamaica, NY 11416"): keep it as is.
  if (/\bNY\b|\b\d{5}\b/.test(a)) return parts.join(", ");
  const hasBorough = !!r.borough && new RegExp(`(^|[,\\s])${r.borough.replace(/\s+/g, "\\s+")}\\s*$`, "i").test(a);
  return [a, hasBorough ? "" : r.borough, tail].filter(Boolean).join(", ");
}
