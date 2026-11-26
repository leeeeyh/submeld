# 第三方软件、规则与数据

SubMeld 应用代码采用仓库根目录的 MIT License。下列依赖、规则和数据按各自许可证及服务条款使用。

## 直接依赖

版本由 `package-lock.json` 锁定，依赖包内附有各自的许可文本。

| 依赖                       | 用途              | 许可证       | 上游                                                        |
| -------------------------- | ----------------- | ------------ | ----------------------------------------------------------- |
| @fontsource-variable/geist | 本地 Geist 字体   | OFL-1.1      | [Fontsource](https://github.com/fontsource/font-files)      |
| @phosphor-icons/web        | 界面图标          | MIT          | [Phosphor](https://github.com/phosphor-icons/web)           |
| @photostructure/tz-lookup  | 坐标转时区        | CC0-1.0      | [tz-lookup](https://github.com/photostructure/tz-lookup)    |
| age-encryption             | age 产物加密      | BSD-3-Clause | [typage](https://github.com/FiloSottile/typage)             |
| ipaddr.js                  | IP 地址分类       | MIT          | [ipaddr.js](https://github.com/whitequark/ipaddr.js)        |
| mmdb-lib                   | MMDB 格式对照测试 | MIT          | [mmdb-lib](https://github.com/runk/mmdb-lib)                |
| socks                      | SOCKS 连接        | MIT          | [socks](https://github.com/JoshGlazebrook/socks)            |
| socks-proxy-agent          | SOCKS HTTP 请求   | MIT          | [proxy-agents](https://github.com/TooTallNate/proxy-agents) |
| yaml                       | YAML 解析与输出   | ISC          | [yaml](https://github.com/eemeli/yaml)                      |

`mmdb-lib` 仅用于开发测试；生产安装 `npm ci --omit=dev` 不包含此包。MMDB 查询由 SubMeld 的按需读取模块实现。

## 规则与检测服务

- 通用海外规则引用 blackmatrix7 的 Global Clash 列表，规则由客户端获取。规则仓库和许可说明见 [ios_rule_script](https://github.com/blackmatrix7/ios_rule_script)。
- GeoSite、GeoIP 和 MMDB 按部署需要单独提供，数据由各自提供方维护。可选城市数据源见 [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite)。
- 出口检测使用 [ipify](https://www.ipify.org/)，可选 IP 质量查询使用 [IPPure](https://ippure.com/MyIP-Info-API.html)。
- Netflix 和 Disney+ 是对应服务提供方的商标，界面名称用于标识检测目标。

## 可选外部程序与互操作

- [Mihomo](https://github.com/MetaCubeX/mihomo) 用于配置校验和独立节点检测，由部署者另行安装。
- [Sub-Store](https://github.com/sub-store-org/Sub-Store) 可作为外部兼容服务。SubMeld 通过导出数据格式和 HTTP 接口互操作。
- [HTTP-META](https://github.com/xream/http-meta) 可作为外部节点检测服务。

仓库源码和默认安装依赖包含上表的 npm 包。Mihomo、Sub-Store、HTTP-META、实际订阅及地理数据库由部署环境分别配置。
