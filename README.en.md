# SubMeld

[简体中文](README.md) | **English**

A self-hosted subscription aggregator and configuration publisher. Combine upstream subscriptions into stable client URLs, fetch restricted providers through a temporary residential SSH tunnel, and build routing policies from node tags.

The web interface currently uses Simplified Chinese. This README documents the same features as the Chinese default.

## Features

| Feature            | Available capabilities                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Aggregation        | Multiple sources and URLs, independent refreshes, caching, deduplication, filtering, renaming, and reusable processors    |
| Residential access | Direct fetching, residential SOCKS, automatic fallback, and refresh resumption when the tunnel reconnects                 |
| Export profiles    | Multiple independent profiles, Clash / Mihomo policy groups, routing rules, drafts, validation, publication, and rollback |
| Device sharing     | Full configurations or nodes only, separate URL tokens, expiration, download limits, and age encryption                   |
| Node status        | Connectivity, exit IP, location, UTC offset, traffic multiplier, stability, tags, and optional IPPure results             |
| Data management    | Sub-Store data import, file templates, encrypted backups, and GitHub Gist / GitLab Snippet synchronization                |

Full configuration generation currently targets Clash / Mihomo. Quantumult X and other node formats use an optional compatibility service; protocol support depends on the target client and adapter version. See [compatibility and detection](docs/compatibility.md), currently documented in Chinese.

## Quick start

Requires Node.js 24 or newer and npm.

```sh
git clone https://github.com/leeeeyh/submeld.git
cd submeld
npm ci
cp .env.example .env
npm start
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787).

1. Add subscription URLs or paste node content in **订阅总览** (Subscriptions). A source can contain multiple URLs, one per line.
2. Use **测试并预览** (Test and preview), review the results, then save and refresh.
3. Open **导出配置** (Export profiles). Create a profile, copy an existing one, or edit the default. Select profiles from the list on the left. The **地区与城市分流** preset provides the regional and city routing described below.
4. Update measured exit locations in **节点状态** (Node status) as needed. Exit detection requires Mihomo; location enrichment requires MMDB data.
5. Inspect policy group members and select **校验并发布** (Validate and publish).
6. Create a device URL in **设备分享** (Device sharing). Clash defaults to a full configuration; Quantumult X defaults to nodes only.

New installations use the smart-routing preset. Regional and city routing, QX-style routing, and proxy-first presets can be selected independently for each Clash profile.

## Profiles, publication, and sharing

Each profile has its own subscription sources, routing policies, tag filters, URL, and publication history. The default profile remains available. Other profiles can be deleted when no file, sync job, or share references them. Each profile can track all enabled subscriptions or use a selected list. Creating or editing another profile keeps existing client URLs associated with their original profiles.

Profile edits are saved as drafts. Clients receive the most recent successfully published version. Refreshing a source updates published profiles; upstream failures retain the last successful node cache.

Every profile retains its five most recent published versions. Rolling back pauses automatic publication until the next manual publication.

| Share format                        | Contents                                                 |
| ----------------------------------- | -------------------------------------------------------- |
| Clash, include full configuration   | Nodes, policy groups, and routing rules                  |
| Clash, full configuration unchecked | Nodes-only YAML                                          |
| Quantumult X                        | Node subscription converted by the compatibility service |

A device URL can reference any export profile. Links can be disabled, expired, download-limited, or assigned a new token independently. Possession of a tokenized profile or share URL grants access to its published content; treat these URLs as credentials.

## Regional and city routing

Nodes are assigned to the United States, Singapore, Japan, Taiwan, Hong Kong, or other regions using their latest measured exit location. Unconfirmed exits remain in the other-regions group. Recognized cities in the United States and Japan can have their own groups.

Service groups select the global proxy group, regional groups, manual selection, or automatic selection. AI routing can also select individual US and Japanese city groups. Expand a group to inspect its choices and the nodes behind them.

| Match order                                                          | Destination              |
| -------------------------------------------------------------------- | ------------------------ |
| LAN and private addresses                                            | Direct                   |
| Speed-test services; Google Voice                                    | Direct; United States    |
| AI, GitHub, streaming, TikTok, Nintendo                              | Dedicated service groups |
| Apple and Microsoft                                                  | Direct                   |
| Google, international social networks, Telegram, and the Global list | Global proxy group       |
| Mainland Chinese domains and site categories                         | Direct                   |
| Overseas site categories                                             | Global proxy group       |
| Mainland Chinese IP addresses                                        | Direct                   |
| Remaining traffic                                                    | Catch-all group          |

The global proxy group defaults to automatic selection; the catch-all defaults to direct. Clients preserve manual policy choices, so the actual exit depends on the client's current selection. Custom domain exceptions precede service rules, with LAN direct rules first.

The shared overseas rule list references blackmatrix7's Global Clash list and is refreshed daily by the client. GeoSite and GeoIP categories use the client's data files. [Global rule source](https://github.com/blackmatrix7/ios_rule_script/tree/master/rule/Clash/Global)

### Tag filters and node names

Group filters support matching all or any conditions using source, protocol, measured exit country or city, manual tags, traffic multiplier, connectivity, latency, success rate, playback confirmations, and available IPPure results.

- Regional, manual-selection, and automatic-selection groups filter individual nodes.
- Service groups retain upstream groups whose available members all meet their conditions.
- Groups without a match reject connections.
- Publishing a legacy extra tag group without matching nodes prompts you to adjust its conditions.

Measured location is used in node names, for example `Source-日本-东京-涩谷-01`. Missing location levels are skipped, duplicate place names are merged, and duplicate node names receive a sequence number. Some locations retain the database's original language. Missing exit information is labeled as unconfirmed.

## AI stability preset

Run **Update all** in Node Status to probe the public API endpoints of OpenAI, Claude, and Gemini separately through each reachable node. The UI shows HTTP results, timestamps, and sample success rates over the last 24 hours. Probes require no API credentials and make no inference requests. HTTP reachability does not verify account permissions, browser access, or streaming completion.

Candidates are ordered by explicit preference, at least three samples, HTTP success rate, and median exit latency. Candidates with fewer than three samples remain under observation. Open AI selection (AI 选线), choose a service, and use its primary, backup, and automatic buttons to set or clear preferences. Preferences apply globally; the dashboard follows the selected source, while publication uses the profile's source scope.

Choose the **AI stability** preset in Export Configuration, preview, validate, and publish. It creates separate ordered fallback groups for OpenAI, Claude, and Gemini. Clients check HTTP status every 300 seconds and return to the preferred node when it recovers. SubMeld additionally classifies response types and authentication errors. Gemini may return 403 for missing credentials, so the client's status-only check cannot distinguish that response from a region restriction.

Evidence expires after 24 hours or an observed exit IP change. Groups without eligible candidates use REJECT. Republish and update the client subscription after changing preferences or probe results. This version uses manually triggered probes; clients perform failover independently.


Every export profile lists all published nodes with pagination and available probe status, including node-only formats.

## Node status

The default list shows the node name, source, connectivity, exit region, latency, recent success rate and last exit check. Expand the node name for details or select additional columns to compare. Run checks on selected nodes, all filtered matches across pages, or the full source. Each action displays its eligible node count. An explicit AI backup follows the eligible primary and remains available for failover if no primary qualifies.

**检测全部** (Update all) first checks connectivity and exit IP. Successful nodes continue to location enrichment, Netflix / Disney+ TLS checks, and IPPure when batch access is enabled. Failed nodes skip downstream checks. The interface shows stage progress and supports cancellation.

IPPure single-node queries and batch updates are configured separately. Batch calls are disabled by default and require explicit authorization from IPPure plus `SUBMELD_IPPURE_BATCH_AUTHORIZED=true`. The serialized queue observes request spacing and server rate limits. An available single-node query does not imply that Update all includes IPPure.

### Residential node checks

A source can independently select its fetch route and node-check route. Providers that restrict both downloads and node entry connections can use the residential tunnel for both.

The check path is `server → SSH tunnel → residential connection → tested node → destination`. Exit IP and service checks belong to the tested node; latency includes the SSH tunnel. A disconnected tunnel is shown as unavailable, does not fall back to a direct server connection, and does not record node failures.

SSH SOCKS forwarding supports TCP checks. UDP-based transports remain in the node cache and exports but are marked unsupported for this route.

### Hide failed nodes

Each source has an optional **屏蔽失效节点** (Hide failed nodes) switch, off by default. It requires a configured Mihomo probe.

Every refresh still fetches and checks the full source. Only nodes confirmed to have failed in that run are omitted from published and shared subscriptions. The status table retains the complete cache. Recovered nodes return to exports on the next refresh; unsupported protocols remain included. Clients receive the previous publication while a check is running.

Playback confirmations are recorded by users after actual playback. Filters check their age and whether the exit has changed. Time zones show the location's current UTC offset, including daylight saving time. Detection dependencies and limitations are documented in [compatibility and detection](docs/compatibility.md).

### Resource limits

Set `SUBMELD_PROBE_CONCURRENCY=1` on memory-constrained servers. The default is 2, with a range of 1–8; exit, streaming, and IPPure probes share this limit. MMDB files are read on demand with a 4 MiB page cache per database. Subscription downloads read the current publication without parsing rollback history.

## Deployment

Run locally with the quick-start commands, or use Compose on a Linux server:

```sh
cp .env.example .env
docker compose up -d --build
```

Management binds to loopback by default and can be accessed through SSH. Only subscription downloads need public access. An independent download socket allows the reverse proxy to serve downloads without exposing the management UI or API. If you expose management separately, configure a management password and HTTPS.

For a temporary residential route, run this on the home computer:

```sh
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -R 127.0.0.1:1080 user@your-vps
```

The server uses `SUBMELD_HOME_PROXY=socks5h://127.0.0.1:1080`. The session must stay connected while residential fetching or checks run. Published configurations remain available after the tunnel closes.

See the [deployment guide](docs/deployment.md) for reverse-proxy isolation, environment variables, Mihomo installation, and geolocation data. Supporting guides currently use Chinese; configuration names and examples are shared across both READMEs.

## Project structure

```text
src/
  domain/      Parsing, identity, processing, tag filters, and routing
  services/    Refresh, publication, sharing, migration, and probes
  storage/     SQLite persistence
  http/        Sessions, APIs, downloads, and static resources
  app.mjs      Application composition
  server.mjs   Environment configuration and process entry
public/
  js/          Browser-native modules
  style.css    Interface styles
test/          Fictional fixtures, domain tests, and HTTP workflows
docs/          Deployment, compatibility, and data handling
```

The backend uses Node.js HTTP, SQLite, and ECMAScript modules. The frontend uses native browser modules. Extensions integrate through domain modules, services, and optional adapters.

```sh
npm test
```

See [contributing](CONTRIBUTING.md), [public-release checks](docs/public-release.md), and [security reporting](SECURITY.md). GitHub Actions installs locked dependencies and runs tests on pushes and pull requests.

## Data and third-party services

The runtime database and full backups contain subscription URLs, node credentials, share tokens, and detection records. Ignore rules exclude environment files, runtime databases, exported configurations, backups, logs, keys, and geolocation databases. These rules do not remove files from earlier Git history.

An optional compatibility service receives node content for conversion. Exit, streaming, and IPPure probes contact their respective services through the tested node. Enable these services according to your deployment needs. [Data and privacy](docs/data-privacy.md)

SubMeld's application code, interface, and branding are independently implemented. Sub-Store interoperability uses exported data formats and optional HTTP interfaces. Third-party software, rules, and datasets retain their own licenses and terms. See [third-party notices](THIRD_PARTY_NOTICES.md).

## License

[MIT License](LICENSE).
