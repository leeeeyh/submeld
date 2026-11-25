import lookupTimeZone from '@photostructure/tz-lookup';

export function timeZoneName(value) {
  if (typeof value !== 'string' || value.length > 128) return null;
  const name = value.trim();
  if (!/^[a-z][a-z0-9_+-]*(?:\/[a-z0-9_+-]+)*$/i.test(name)) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return name;
  } catch {
    return null;
  }
}

export function exitTimeZone(databaseValue, latitude, longitude) {
  const known = timeZoneName(databaseValue);
  if (known) return { timezone: known, timezoneSource: 'mmdb' };
  const estimated =
    Number.isFinite(latitude) && Number.isFinite(longitude)
      ? timeZoneName(lookupTimeZone(latitude, longitude))
      : null;
  return { timezone: estimated, timezoneSource: estimated ? 'coordinates' : null };
}
