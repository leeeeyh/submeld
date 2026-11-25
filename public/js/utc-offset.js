export function utcOffsetLabel(timeZone, at) {
  if (!timeZone) return null;
  try {
    const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(at)
      .find(({ type }) => type === 'timeZoneName')?.value;
    if (offset === 'GMT') return 'UTC+0';
    const parts = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offset);
    if (!parts) return null;
    const [, sign, hours, minutes] = parts;
    return `UTC${sign}${Number(hours)}${minutes === '00' ? '' : `:${minutes}`}`;
  } catch {
    return null;
  }
}
