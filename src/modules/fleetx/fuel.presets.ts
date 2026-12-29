const dayMs = 86_400_000;

/** Rolling calendar windows use IST and include today, matching the UI presets. */
export function automaticFuelQueries(now: number): Record<string, string>[] {
  const today = new Date(now + 19_800_000).toISOString().slice(0, 10);
  const windows = [1, 7, 30].map(days => ({
    from: new Date(Date.parse(today) - (days - 1) * dayMs).toISOString().slice(0, 10),
    to: today,
  }));
  // Save all primary reports before spending time on secondary analytics.
  return ['vehicles', 'summary', 'consumption', 'analytics']
    .flatMap(view => windows.map(range => ({ ...range, view })));
}

/** Today stays minute-by-minute; multi-day rolling reports refresh every five minutes. */
export function fuelReportTtl(start: number, end: number, now: number) {
  if (end < now - dayMs) return dayMs;
  return end - start >= dayMs ? 5 * 60_000 : 60_000;
}
