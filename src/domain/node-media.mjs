import { AI_SERVICES } from './node-ai.mjs';

export const MEDIA_HOSTS = Object.freeze({
  netflix: 'www.netflix.com',
  disney: 'www.disneyplus.com',
});

export const MEDIA_CHECK_SERVICES = Object.freeze(Object.keys(MEDIA_HOSTS));
export const SERVICE_CHECKS = Object.freeze([
  ...MEDIA_CHECK_SERVICES,
  ...AI_SERVICES.map(({ id }) => id),
]);
export const MEDIA_SERVICES = Object.freeze([...SERVICE_CHECKS, 'youtube']);
