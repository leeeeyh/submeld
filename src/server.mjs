import { createApp } from './app.mjs';
import { createDownloadServer, listenDownloadSocket } from './http/download-server.mjs';

const env = process.env;
const host = env.SUBMELD_HOST || '127.0.0.1';
const port = Number(env.SUBMELD_PORT || 8787);
const password = env.SUBMELD_PASSWORD || '';
const localOnly = ['127.0.0.1', '::1', 'localhost'].includes(host);
const publicBase = env.SUBMELD_PUBLIC_URL;
if (!localOnly && !password) {
  console.error('监听公网地址前，请设置 SUBMELD_PASSWORD');
  process.exit(1);
}

const server = createApp({
  password,
  publicBase,
  adminBase: env.SUBMELD_ADMIN_URL,
  allowFakeIp: localOnly && !publicBase && env.SUBMELD_LOCAL_FAKE_IP === 'true',
  dataPath: env.SUBMELD_DATABASE,
  homeProxy: env.SUBMELD_HOME_PROXY,
  sshTarget: env.SUBMELD_SSH_TARGET,
  compatibilityUrl: env.SUBMELD_COMPAT_URL,
  compatibilityToken: env.SUBMELD_COMPAT_TOKEN,
  mihomoBinary: env.SUBMELD_MIHOMO_BIN,
  mihomoDataDirectory: env.SUBMELD_MIHOMO_DATA,
  probeConcurrency: Number(env.SUBMELD_PROBE_CONCURRENCY ?? 2),
  advancedOptions: {
    ipPureBatchAuthorized: env.SUBMELD_IPPURE_BATCH_AUTHORIZED === 'true',
    httpMetaUrl: env.SUBMELD_HTTP_META_URL,
    httpMetaToken: env.SUBMELD_HTTP_META_TOKEN,
    probeUrl: env.SUBMELD_PROBE_URL,
    countryDbPath: env.SUBMELD_MMDB_COUNTRY_PATH,
    cityDbPath: env.SUBMELD_MMDB_CITY_PATH,
    asnDbPath: env.SUBMELD_MMDB_ASN_PATH,
    webhookUrl: env.SUBMELD_WEBHOOK_URL,
    webhookToken: env.SUBMELD_WEBHOOK_TOKEN,
  },
  credentials: { gist: env.SUBMELD_GITHUB_TOKEN, gitlab: env.SUBMELD_GITLAB_TOKEN },
});

server.listen(port, host, () => {
  const { address, port: actualPort } = server.address();
  console.log(`SubMeld http://${address.includes(':') ? `[${address}]` : address}:${actualPort}`);
});
let downloads;
if (env.SUBMELD_PUBLIC_SOCKET) {
  downloads = createDownloadServer(server);
  await listenDownloadSocket(downloads, env.SUBMELD_PUBLIC_SOCKET);
  console.log('SubMeld public download socket ready');
}

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    if (downloads) downloads.close(() => server.close());
    else server.close();
  });
}
