export const MEDIA_HOSTS = Object.freeze({
  netflix: 'www.netflix.com',
  disney: 'www.disneyplus.com',
});

export const MEDIA_CHECK_SERVICES = Object.freeze(Object.keys(MEDIA_HOSTS));
export const MEDIA_SERVICES = Object.freeze([...MEDIA_CHECK_SERVICES, 'youtube']);
