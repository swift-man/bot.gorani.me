export const day = 86400000;

// Include the end date and exclude its six-month anniversary, clamped to month-end.
export function activityStart(end) {
  const date = new Date(end);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 5, 0));
  last.setUTCDate(Math.min(date.getUTCDate(), last.getUTCDate()) + 1);
  return last.getTime();
}
