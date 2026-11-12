/** Format a build timestamp in fixed Pacific Standard Time (UTC−08:00). */
export function formatApplicationVersion(date = new Date()) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw new RangeError('A valid build date is required.');
  const pst = new Date(date.getTime() - 8 * 60 * 60 * 1000);
  const pad = value => String(value).padStart(2, '0');
  return `${pad(pst.getUTCMonth() + 1)}.${pad(pst.getUTCDate())}.${String(pst.getUTCFullYear()).padStart(4, '0')}-${pad(pst.getUTCHours())}-${pad(pst.getUTCMinutes())}`;
}
