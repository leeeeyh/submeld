# 兼容性和可选服务

## 格式验证

测试中的节点、凭据和域名均为虚构样本。结果用于检查输入字段、产物结构和 API 契约，各客户端和厂商仍有各自的版本差异。

| 范围                                                                                                                        | 实现         | 验证                                                     |
| --------------------------------------------------------------------------------------------------------------------------- | ------------ | -------------------------------------------------------- |
| Clash / Mihomo YAML、节点 JSON、本地文本                                                                                    | SubMeld      | 自动测试覆盖输入和基本输出结构                           |
| SS、SSR、VMess、VLESS、Trojan、Hysteria、Hysteria 2、AnyTLS、TUIC、HTTPS、SOCKS5                                            | SubMeld      | 自动测试覆盖至少一条本地造例，另有 Base64 混合输入       |
| 完整 Mihomo 配置、节点 YAML、节点 JSON                                                                                      | SubMeld      | 自动测试覆盖策略引用、去重、规则生成和输出类型           |
| Quantumult X 文本 → Mihomo、旧脚本处理                                                                                      | 可选兼容服务 | 独立节点样本经服务转换和重命名，结果由 SubMeld 校验      |
| ClashMeta、Clash、Surge、SurgeMac、Quantumult X、Loon、Stash、Shadowrocket、Egern、Surfboard、sing-box、V2Ray、节点分享链接 | 可选兼容服务 | 用同一份独立节点样本检查 13 种输出                       |
| Clash、Surge、Quantumult X、Loon 规则输出                                                                                   | 可选兼容服务 | 用独立域名规则检查 4 种输出                              |
| GitHub Secret Gist、GitLab 私有 Snippet                                                                                     | SubMeld      | 模拟各自的发布响应、访问范围及认证头                     |
| HTTP-META 和 Webhook                                                                                                        | 可选外部服务 | 模拟请求和响应契约，验证结果分类、失败处理和测试进程清理 |
| GeoIP Country、ASN                                                                                                          | 本地 MMDB    | 使用 MaxMind 的测试数据库核对国家与 ASN                  |

默认自动测试只访问本机测试数据。可启动单独的兼容实例，再用以下命令验证真实转换。使用测试环境或明确可用于此目的的私有实例。

```sh
SUBMELD_TEST_COMPAT_URL=http://127.0.0.1:8989/ node --test test/compatibility.test.mjs
```

兼容服务启用时，可用 `SUBMELD_COMPAT_TOKEN` 设置 Bearer 令牌，测试时对应 `SUBMELD_TEST_COMPAT_TOKEN`。

## 处理模块

把一组常用的过滤、重命名、排序或批量属性操作保存为模块。在模块管理页输入本地节点可以预览结果，把模块加到订阅或导出配置即可重用。原生模块的步骤使用 SubMeld 自己的处理器，例如：

```json
[
  { "type": "keep", "value": "大阪|Osaka" },
  { "type": "rename", "value": "Edge$", "replacement": "中转" }
]
```

兼容模块可以引用旧处理步骤和脚本。它们由 `SUBMELD_COMPAT_URL` 指向的可选服务执行。该服务会收到传入的节点凭据和脚本内容，使用自己信任的私有实例。需要运行脚本时，按兼容服务要求配置它的后端路径，并将路径包含在 `SUBMELD_COMPAT_URL` 中。[脚本运行条件](https://sub-store-org.github.io/doc/guide/troubleshooting)

## 节点测试和地区查询

- 设置 `SUBMELD_HTTP_META_URL` 连接已有 HTTP-META 实例。实例配置了认证时，用 `SUBMELD_HTTP_META_TOKEN` 提供完整的 Authorization 值。SubMeld 为选中的节点发起临时测试，完成后停止本次测试启动的进程。HTTPS 测试目标可通过 `SUBMELD_PROBE_URL` 设置，UDP 由 HTTP-META 执行。
- 设置 `SUBMELD_MMDB_COUNTRY_PATH` 或 `SUBMELD_MMDB_ASN_PATH` 指向本地数据库。查询接受 IPv4 和 IPv6，文件替换后下一次查询会重新打开数据库。
- 设置 `SUBMELD_WEBHOOK_URL` 开启推送，可选 `SUBMELD_WEBHOOK_TOKEN` 设置 Bearer 令牌。事件包含资源类型、ID、名称、状态和时间。刷新、同步或发布出现失败时会推送，同一资源随后成功会推送恢复。

## 同步链接

- GitHub Secret Gist 是持链接可见的内容。SubMeld 复制的是稳定的 raw 链接，适合支持匿名订阅下载的客户端。
- GitLab 私有 Snippet 在打开时要求 GitLab 账户授权。SubMeld 提供 GitLab 页面链接，客户端可以继续用 SubMeld 管理的订阅链接直接更新。

参考：[Sub-Store 格式说明](https://sub-store-org.github.io/doc/reference/formats) · [HTTP-META 接口](https://github.com/xream/http-meta#usage) · [MaxMind 测试数据库](https://github.com/maxmind/MaxMind-DB/tree/main/test-data) · [GitHub Gist](https://docs.github.com/en/get-started/writing-on-github/editing-and-sharing-content-with-gists/creating-gists) · [GitLab Snippets](https://docs.gitlab.com/user/snippets/)
