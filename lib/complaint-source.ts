// Shared by the server (city row, Claude's pack prompt) and the client (template pack): no server imports here.

/** Where the complaints came from, ready to print: "from 20 apartments", "from 20 apartments and building-wide",
 * "building-wide or no apartment given", or "" when there is nothing to say. Shared by the city row, Claude's pack prompt and the template. */
export function complaintSource(apartments?: number, buildingWide?: boolean): string {
  const n = apartments ?? 0;
  const apts = `${n} apartment${n === 1 ? "" : "s"}`;
  if (n > 0 && buildingWide) return `from ${apts} and building-wide`;
  if (n > 0) return `from ${apts}`;
  // No apartment was counted: some complaints are building-wide, the rest may simply have no apartment recorded.
  if (buildingWide) return "building-wide or no apartment given";
  return "";
}
