// Shared by the data layer and the About sheet (no server-only imports here).

// Open violations that mean the owner failed to SUPPLY heat or hot water. Order numbers checked with citywide
// group-bys of open violations (Dec 2026), including every order whose text says "ADEQUATE SUPPLY OF HEAT" or
// "PROVIDE HOT WATER AT ALL":
//   664, 964 = §27-2028/2032 "provide an adequate supply of heat ... for the dwelling unit";
//   666, 966 = §27-2029 "provide an adequate supply of heat for the apartment";
//   670, 970 = §27-2031 "provide hot water at all hot water fixtures".
// Other orders citing those sections (674 heating-system device, 669/969 install hot water system, 1041/1061 cellar
// occupancy) and §27-2024 (577/877 hot water at one plumbing fixture) are counted as "other", not in the headline.
export const HEAT_ORDERS = ["664", "964", "666", "966"];
export const HOT_WATER_ORDERS = ["670", "970"];
const LEAD_SECTION = /^\s*(?:§|SECTION)\s*(27-\d{4})/i;
export function isOtherHeatingViolation(v: { ordernumber?: string; novdescription?: string }) {
  if (HEAT_ORDERS.includes(v.ordernumber ?? "") || HOT_WATER_ORDERS.includes(v.ordernumber ?? "")) return false;
  const d = v.novdescription ?? "";
  const sec = d.match(LEAD_SECTION)?.[1];
  if (!sec) return false;
  if (["27-2029", "27-2030", "27-2031", "27-2032", "27-2033"].includes(sec)) return true;
  return sec === "27-2024" && /HOT WATER/i.test(d);
}
