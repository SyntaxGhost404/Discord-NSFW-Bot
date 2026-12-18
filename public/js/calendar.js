// Treat publication dates as calendar days. A timestamp with an offset
// describes the site's day, which can differ from the reader's or UTC's.
export function calendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  // Date rolls e.g. February 30 into March, so check the round trip.
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}
