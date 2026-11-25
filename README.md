# SubMeld（合流）

自托管订阅聚合。多条上游订阅合成一条稳定的 Clash / Mihomo 链接，可以临时借用家中的电脑拉取上游。

## 开始使用

需要 Node.js 24 或更新版本。

```sh
npm ci
npm start
```

打开 [本机工作区](http://127.0.0.1:8787)，粘贴订阅链接或节点内容。可先点「测试并预览」查看格式、协议分布、失败原因和处理步骤。保存并刷新后，默认配置会自动发布，在「订阅总览」复制 Clash 链接即可导入。

一个订阅可配置多条链接，每条独立刷新和缓存。点击订阅名称可查看实际拉取方式、耗时、上次成功时间和跳过的节点。若某条上游暂时失败，其余来源可以继续更新。更换上游期间，原有分享链接仍可提供最后发布的配置。

本机若使用 Clash Fake IP DNS，可在 `.env` 设置 `SUBMELD_LOCAL_FAKE_IP=true` 后重启。选项适用于回环监听、未设置公开地址的本机实例。HTTPS 仍使用原上游域名校验证书。

## 家宽刷新

在家里的电脑上建立反向 SOCKS 连接。

```sh
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -R 127.0.0.1:1080 user@your-vps
```

将 `user@your-vps` 换成自己的 SSH 目标，或配置 `SUBMELD_SSH_TARGET` 后从连接页复制。云端 SSH 需要允许远程转发，SOCKS 入口默认监听 VPS 回环地址。SSH 使用自定义端口时，可以在家中电脑的 SSH 配置里设置 Host 别名。

在订阅编辑页选「家宽」或「云端 → 家宽」。等候中的链接会在检测到通道恢复后自动续刷，也可以点「通过家宽刷新」。页面分别显示 SOCKS 握手和上游拉取结果。发布后的配置从缓存提供，家宽连接可在刷新完成后关闭。家中电脑的系统代理和 TUN 会影响实际出口，厂商要求家宽时应让对应域名直连。

## 发布、分流与设备分享

- **发布。** 订阅刷新后自动更新已发布配置。更改导出设置会保存为草稿，草稿可预览，手动校验后生效。最多保留最近 5 个版本。回滚后暂停自动发布，手动发布可恢复。预览、客户端下载和同步使用当前已发布版本。
- **校验。** 内置校验检查组和规则的引用。设置 `SUBMELD_MIHOMO_BIN` 可再运行 Mihomo 的 `-t`，设置 `SUBMELD_MIHOMO_DATA` 可复用 GeoSite 和 GeoIP 缓存目录。页面记录每次发布使用的校验方式。Mihomo 首次使用分流地理数据时可能下载数据库。
- **分流。** 智能分流包含自动测速、地区测速、国内直连，以及 AI、Telegram、流媒体独立组。自定义分流可以指定默认线路、启用故障切换和添加按顺序匹配的域名例外。域名查询能解释配置中的域名规则，涉及 GeoSite、GeoIP 的最终结果取决于客户端数据和解析地址。
- **QX 风格分流。** 为 Google Voice、Google、GitHub、国际社交、YouTube、Netflix、Disney+、TikTok、Spotify 等服务提供独立策略组。Google Voice 优先选美国组，Apple、Microsoft、Speedtest 和「漏网之鱼」默认直连，已识别的国际流量由海外代理接管。可在「自定义分流」覆盖每组的默认线路。
- **分享。** 给每个设备创建独立链接，分别设定到期、下载次数、停用及可选 age 加密。设备链接和配置主链接可以分别管理。
- **备份。** 设置备份适合选择性导入。完整备份使用口令加密，包含节点缓存、已发布版本和原有链接。恢复前会预览记录，覆盖已有数据需要确认。环境凭据、外部服务与活动历史需要各自配置或保存。

## 部署

Linux 上可以直接运行 Node.js，也可以用 Compose。

```sh
cp .env.example .env
docker compose up -d --build
```

Compose 使用 Linux 主机网络，服务可以通过回环地址访问反向 SSH 端口。默认监听 `127.0.0.1:8787`。公开访问时，通过 HTTPS 反代该端口，并在 `.env` 配置 `SUBMELD_PUBLIC_URL` 为站点根地址，以及 `SUBMELD_PASSWORD` 为管理密码。启用 Mihomo 进程校验时，设置当前系统或容器内可执行文件的路径。SQLite 数据与完整备份包含订阅凭据，分享链接也可读取发布数据。

## 兼容与进阶工具

SubMeld 的应用代码、界面、品牌与测试样本独立实现。与 Sub-Store 的互操作通过用户导出的数据格式及可选的远端 HTTP 接口实现。仓库与安装包不包含 Sub-Store 的程序或素材。

- 导入 Sub-Store JSON 前可预览订阅、组合、文件、分享、脚本模块、归档和同步任务。旧自动任务需要复核凭据后启用。迁移前需要检查预览中的警告和旧客户端 URL。保留原域名时才能继续使用原域名上的链接。
- 原生处理支持常见节点 URI、Clash YAML、Base64、HTTP/inline proxy-provider，以及节点筛选、排序、改名、去重和属性设置。常用步骤可存为处理模块。QX、Surge、Loon、Shadowrocket、sing-box 等额外格式和旧脚本通过你自行配置的兼容服务处理。
- 文件可托管本地文本、远程规则和自定义 Mihomo 模板。定时同步支持 GitHub Secret Gist（持链接可见）和 GitLab 私有 Snippet（账户授权）。
- HTTP-META 节点探测、MMDB 国家和 ASN 查询、Webhook 状态通知按需配置。新增配置项见 [.env.example](.env.example)，客户端与服务覆盖情况见 [兼容矩阵](docs/compatibility.md)。

在「节点状态」可查看所有已启用订阅的缓存节点。宽表可横向滚动，订阅、节点名、连通性、出口 IP、归属地和协议位于前六列。设置 `SUBMELD_MIHOMO_BIN` 后，点击「更新全部」会先通过 ipify 检测每个节点的连通性和出口。通过的节点继续更新归属地、流媒体 TLS 连通性，以及已启用的 IPPure 查询。连通失败的节点跳过后续查询。也可切换订阅或勾选节点后更新。页面显示各阶段进度和跳过数量，支持停止。探测使用独立的 Mihomo 进程，ipify 会看到每次请求的出口 IP。出口检测结果在服务进程内保留最多 24 小时。[ipify API](https://www.ipify.org/)

每个节点行显示所有标签，包括从原名识别的厂商流量倍率、手动标签、流媒体检测和近 24 小时的出口检测样本。可批量编辑手动标签，也可按标签、最高倍率、已确认播放和出口国家或地区筛选。稳定性显示样本数、成功比例和成功样本的中位耗时。手动标签、检测样本、流媒体结果和播放确认均保存在本地数据库，完整加密备份包含这些记录。

流媒体自动探测覆盖 Netflix 和 Disney+ 的 TLS 连通性。请在客户端实际播放后，点击相应服务列记录播放确认和地区。确认与探测记录会保留时间，并在过期或检测到出口变化时标记过期。完整 Mihomo 配置可用这些标签建立策略组，组合最高倍率、实测国家或地区、已确认播放和手动标签。可在「导出配置」预览匹配节点数，再发布。筛选条件没有匹配节点时，发布会提示调整条件。

设置 `SUBMELD_MMDB_CITY_PATH` 可通过本地 MMDB 补充出口的省州、城市与估算坐标。时区优先使用数据库记录，缺失时根据坐标在本地估算。表格以 `UTC+8` 等形式显示当地当前偏移，包含夏令时。邮编和精度半径在数据库有记录时显示。国家和网络运营方也可分别从 `SUBMELD_MMDB_COUNTRY_PATH` 和 `SUBMELD_MMDB_ASN_PATH` 读取。可使用 DB-IP City Lite 的 MMDB 文件，定期更新能让归属地更接近当前分配情况。[DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite)

在「进阶工具」打开批量入口 IP 查询，选择已经刷新的订阅，即可查看其中节点的 A / AAAA 记录。重复主机只解析一次。查询读取节点快照，导出配置不会被改写。配置 MMDB 后可同时查看归属地与 ASN。默认使用系统 DNS，常见 Fake IP 段会单独标注。手动选用 Google 公共 DNS 时，只向该服务传送入口域名。结果描述 DNS 解析时的入口地址，实际出口需要通过节点发起连接确认。

在「节点状态」的节点行可手动查询 IPPure，查看它测到的出口 IP、风险分、住宅和广播标记。风险分越低，表示 IPPure 评估的风险越低。IPv6 出口仍可显示 IPPure 提供的网络标记。「进阶工具」也提供包含地区与 ASN 的单节点详情。已取得 IPPure 批量授权的部署可设置 `SUBMELD_IPPURE_BATCH_AUTHORIZED=true`，用同一个「更新全部」按钮串行查询，每次只发送一个 IPPure 请求。收到服务端限流响应时，页面提示限流并结束该项队列。手动结果在当前页面内存中展示，批量结果短暂保存在服务内存中。[我的 IP 信息 API](https://ippure.com/MyIP-Info-API.html) · [IPPure 使用条款](https://ippure.com/terms-privacy)

## 代码结构

```text
src/domain/    节点解析、处理、路由规则与配置生成
src/services/  单条链接刷新、版本发布、分享、迁移、备份与进阶服务
src/storage/   SQLite 持久化及版本写入
src/http/      登录、API 与下载响应
public/        页面、表单及诊断界面
test/          独立样本、HTTP 工作流与兼容测试
```

```sh
npm test
```

参考 [Mihomo 策略组](https://wiki.metacubex.one/en/config/proxy-groups/) · [OpenSSH 反向转发](https://man.openbsd.org/ssh#R) · [Sub-Store 格式说明](https://sub-store-org.github.io/doc/reference/formats)。
