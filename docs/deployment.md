# 部署指南

## 本地运行

需要 Node.js 24 或更新版本。以下命令在仓库根目录执行。

```sh
npm ci
cp .env.example .env
npm start
```

默认地址为 `http://127.0.0.1:8787`，数据库为 `data/submeld.sqlite`。修改 `.env` 后重启服务生效。

健康检查入口为 `/healthz`。

```sh
curl --fail http://127.0.0.1:8787/healthz
```

本机使用 Clash Fake IP DNS 时，可设置 `SUBMELD_LOCAL_FAKE_IP=true`。该选项仅在回环监听且未配置公开地址时启用，HTTPS 使用原域名校验证书。

## Linux 与 Compose

```sh
cp .env.example .env
docker compose up -d --build
docker compose logs --tail=100
```

Compose 使用 Linux 主机网络，便于访问 VPS 回环地址上的反向 SOCKS 端口。数据持久化到 `submeld-data` 命名卷，更新代码后可重新构建。

```sh
git pull --ff-only
docker compose up -d --build
```

容器镜像包含应用、运行依赖和许可证。Mihomo、兼容服务和 MMDB 按功能需求另行提供。容器中的文件路径需要对应容器内部路径。macOS、Windows 的本机使用可按上一节运行 Node.js。

## 公开访问

将服务置于 HTTPS 反向代理后，并在 `.env` 设置公开根地址与管理密码。

```dotenv
SUBMELD_HOST=127.0.0.1
SUBMELD_PORT=8787
SUBMELD_PUBLIC_URL=https://submeld.example.com
SUBMELD_PASSWORD=replace-with-a-long-random-password
```

反向代理转发到 `http://127.0.0.1:8787`，并保留正确的外部请求来源信息。HTTPS 可由 Caddy、Nginx 等代理终止。绑定公网地址时，进程入口会要求设置管理密码。

管理界面和管理 API 使用登录会话。客户端配置与设备分享通过各自令牌访问。公开地址用于生成设备可访问的链接，需由实际客户端测试可达性。

### 仅公开分享，管理通过 SSH

应用继续监听服务器回环地址，管理页面通过 SSH 本地转发访问。管理地址与公开分享地址分别配置。

```dotenv
SUBMELD_HOST=127.0.0.1
SUBMELD_PORT=8787
SUBMELD_PUBLIC_URL=https://submeld.example.com
SUBMELD_ADMIN_URL=http://127.0.0.1:18787
SUBMELD_PUBLIC_SOCKET=/app/run/public.sock
SUBMELD_PASSWORD=replace-with-a-long-random-password
```

`SUBMELD_ADMIN_URL` 使用实际打开管理页面的地址，包含本地转发端口。登录 Cookie 和请求来源校验使用该地址，复制分享链接使用 `SUBMELD_PUBLIC_URL`。

管理端口仅监听回环地址、通过 SSH 隧道访问时，可将 `SUBMELD_PASSWORD` 留空以直接进入工作区。分享 URL 可直接供客户端下载，下载入口仅接受对应路径的 GET 和 HEAD。管理页面、API 和写操作在公开下载入口返回 404。

```sh
ssh -NT -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:18787:127.0.0.1:8787 user@your-vps
```

打开 `http://127.0.0.1:18787`。管理会话中的节点、配置和备份通过 SSH 隧道传输。

可选的公开 Unix socket 仅处理带令牌的分享、配置和文件下载，允许 GET 和 HEAD。管理 API、页面和静态资源在该入口返回 404。反向代理使用与应用共享的 socket 目录，例如以下 Caddy 配置。

```caddyfile
submeld.example.com {
    @downloads {
        path /share/* /sub/* /files/*
        method GET HEAD
    }
    handle @downloads {
        reverse_proxy unix//run/submeld/public.sock
    }
    handle {
        respond "Not Found" 404
    }
}
```

Docker 部署时将同一个宿主目录分别挂载到应用的 `/app/run` 和反向代理的 `/run/submeld`。目录需允许应用用户写入，反向代理用户需有权访问 socket。默认应用镜像以 UID 1000 运行。socket 权限为 0660。

独立管理页面、公开下载 socket 和家宽反向 SOCKS 各自提供对应入口。应用保持一份数据库和任务调度。

## 临时家宽通道

在家中的电脑上执行反向动态转发。

```sh
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=30   -R 127.0.0.1:1080 user@your-vps
```

`user@your-vps` 替换为自己的 SSH 目标。云端 SSH 服务需要允许远程转发。可将主机、用户和自定义 SSH 端口配置成 SSH Host 别名。

服务配置为 VPS 上的 SOCKS 入口。

```dotenv
SUBMELD_HOME_PROXY=socks5h://127.0.0.1:1080
SUBMELD_SSH_TARGET=user@your-vps
```

在来源编辑页选择「家宽」或「云端 → 家宽」后刷新。等待中的来源会在通道恢复后续刷，也可点击「通过家宽刷新」。页面的握手状态和来源实际拉取结果分别显示。

「拉取方式」与「节点检测方式」分别设置。提供商同时限制订阅下载和节点入口时，两项都选择「家宽」。检测复用上面的 SOCKS 入口，链路为 `服务器 → SSH → 家宽 → 被测节点 → 检测目标`。出口 IP、流媒体和 IPPure 属于被测节点的结果，延迟包含隧道耗时。

家宽检测使用 Mihomo 的 [dialer-proxy](https://wiki.metacubex.one/config/proxies/dialer-proxy/) 建立代理链，仅写入临时检测配置，发布订阅不会加入家宽代理。SSH 动态转发支持 TCP；Hysteria、Hysteria 2、TUIC、WireGuard 和 QUIC 传输不通过此通道检测。通道不可用时提示错误，不直接连接受限节点、不增加失败样本，已发布配置继续使用。

成功刷新后，客户端从已发布缓存下载配置。家中电脑可结束 SSH 会话。家中电脑的系统代理和 TUN 会影响上游看到的实际出口。

反向动态转发的语法见 [OpenSSH 手册](https://man.openbsd.org/ssh#R)。

## 环境变量

完整空白模板见仓库根目录的 [.env.example](../.env.example)。

### 服务与家宽

| 变量                    | 默认值或作用                                |
| ----------------------- | ------------------------------------------- |
| `SUBMELD_HOST`          | `127.0.0.1`                                 |
| `SUBMELD_PORT`          | `8787`                                      |
| `SUBMELD_DATABASE`      | `data/submeld.sqlite`                       |
| `SUBMELD_PUBLIC_URL`    | 对外访问的根地址，通常使用 HTTPS            |
| `SUBMELD_ADMIN_URL`     | 管理页面的来源地址，可设为 SSH 本地转发地址 |
| `SUBMELD_PUBLIC_SOCKET` | 可选下载专用 Unix socket 路径               |
| `SUBMELD_PASSWORD`      | 管理密码                                    |
| `SUBMELD_LOCAL_FAKE_IP` | `false`，本机 HTTPS 上游的 Fake IP 兼容     |
| `SUBMELD_HOME_PROXY`    | `socks5h://127.0.0.1:1080`                  |
| `SUBMELD_SSH_TARGET`    | 连接页中生成 SSH 命令所用的目标             |

### 配置校验与节点状态

| 变量                              | 作用                                              |
| --------------------------------- | ------------------------------------------------- |
| `SUBMELD_MIHOMO_BIN`              | Mihomo 可执行文件，用于完整配置校验和独立节点检测 |
| `SUBMELD_MIHOMO_DATA`             | 发布校验所用的 GeoSite、GeoIP 和规则缓存目录      |
| `SUBMELD_PROBE_CONCURRENCY`       | 节点检测并发，默认 2，范围 1–8；小内存机器建议 1  |
| `SUBMELD_MMDB_COUNTRY_PATH`       | 国家 MMDB                                         |
| `SUBMELD_MMDB_CITY_PATH`          | 城市 MMDB，可提供省州、城市、时区和估算坐标       |
| `SUBMELD_MMDB_ASN_PATH`           | ASN MMDB                                          |
| `SUBMELD_IPPURE_BATCH_AUTHORIZED` | `false`，取得 IPPure 批量授权后显式启用           |

配置 Mihomo 时，为部署平台提供对应系统和架构的程序，并赋予执行权限。以 Node.js 直接运行时可将其放在本机受控目录，容器部署需要提供 Linux 版本。

地理数据库单独下载和更新，按数据库提供方的条款使用。替换 MMDB 文件后，下次查询会重新打开。DB-IP City Lite 可作为城市数据源。[DB-IP 下载](https://db-ip.com/db/download/ip-to-city-lite)

### 兼容服务与进阶检测

| 变量                      | 作用                                          |
| ------------------------- | --------------------------------------------- |
| `SUBMELD_COMPAT_URL`      | 私有兼容服务地址，包含服务要求的 API 路径前缀 |
| `SUBMELD_COMPAT_TOKEN`    | 可选 Bearer 令牌                              |
| `SUBMELD_HTTP_META_URL`   | HTTP-META 服务地址                            |
| `SUBMELD_HTTP_META_TOKEN` | HTTP-META 的完整 Authorization 值             |
| `SUBMELD_PROBE_URL`       | HTTP-META 使用的 HTTPS 测试地址               |

兼容服务与 HTTP-META 的功能覆盖见[兼容说明](compatibility.md)。

### 同步与通知

| 变量                    | 作用                       |
| ----------------------- | -------------------------- |
| `SUBMELD_GITHUB_TOKEN`  | 写入 GitHub Gist 的凭据    |
| `SUBMELD_GITLAB_TOKEN`  | 写入 GitLab Snippet 的凭据 |
| `SUBMELD_WEBHOOK_URL`   | 状态通知地址               |
| `SUBMELD_WEBHOOK_TOKEN` | 可选 Webhook Bearer 令牌   |

## 备份与迁移

在界面导出设置备份或完整加密备份。完整备份包含来源节点快照、已发布产物、节点标签和原有链接，备份口令至少为 12 个字符。

恢复前可以预览内容和冲突，覆盖数据时使用界面的确认流程。环境凭据、MMDB、外部程序与外部服务配置按部署环境分别迁移。

版本更新前可导出完整备份。共享文件系统中读取 SQLite 时，需要同时考虑其 WAL 状态，界面备份会通过应用读取一致的数据。

### 小内存服务器

设置 `SUBMELD_PROBE_CONCURRENCY=1` 可降低出口、流媒体和 IPPure 检测叠加时的进程峰值。城市、国家和 ASN MMDB 均按需读取，每份数据库最多保留 4 MiB 页缓存，不把整个文件常驻在 Node.js 内存中。文件替换后会重新打开，并在旧查询完成后关闭原句柄。下载入口使用与发布事务同步的当前产物索引，回滚历史保留在管理快照中。
