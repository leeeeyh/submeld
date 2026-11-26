# 公开发布检查 / Public-release checks

本文件用于准备开源发布，不记录实际部署地址、凭据或内部审计结果。默认首页为中文 `README.md`，英文版本为 `README.en.md`，两者互相链接。

This guide contains reusable publication checks, not deployment credentials or private audit findings. `README.md` is the Chinese default; `README.en.md` is the English version.

## 仓库与历史 / Repository and history

- 检查当前文件和所有准备公开的分支、标签及提交历史；删除当前文件不会清除历史。
- 实际 `.env`、数据库、节点和订阅、导出配置、备份、SSH 密钥、地理数据库、日志及截图不应提交。`.env.example` 只能保留空值或虚构示例。
- 检查提交作者、提交说明、Issue、Pull Request、附件、Release 和 Actions 日志中的个人信息及部署信息。
- 使用秘密扫描工具检查历史；为非标准订阅令牌额外检查实际凭据。扫描无命中不等于不存在风险。
- 已提交的真实凭据应先撤销或轮换；是否改写历史另行决定。改写会改变提交 ID，需要协调已有克隆。

Review current files and all branches, tags, and commits that will become public. Ignore rules and deleting a file do not clean earlier commits. Check commit identity, discussions, attachments, releases, and Actions logs as well. Scan history for secrets, including provider-specific subscription tokens. Revoke or rotate exposed credentials before considering a coordinated history rewrite.

只读检查示例 / Read-only checks:

```sh
git status --short
git ls-files
git log --all --format='%h %an <%ae>'
gitleaks git . --redact --log-opts='--all'
```

## 文档与归属 / Documentation and attribution

- 中英文 README 的安装要求、已实现功能、检测边界和部署方式保持一致。
- 保留 MIT License、第三方说明和依赖的许可文本。可选程序、规则及地理数据遵循各自许可证；项目的 MIT License 不替代它们。
- 示例使用虚构域名、令牌和节点。截图只使用虚构样本。

Keep both READMEs aligned on installation, implemented capabilities, limitations, and deployment. Retain the MIT license and third-party notices. Dependencies, optional software, rules, and datasets keep their own licenses. Use fictional examples and screenshots.

## GitHub 设置 / GitHub settings

- 开启可用的 secret scanning 和 push protection，检查 Dependabot 告警。
- 为 `main` 配置合适的合并保护及必要检查。
- 检查 Actions 权限和仓库 Secrets；避免让不受信任的 Pull Request 访问部署凭据。
- 启用私密漏洞报告，使 `SECURITY.md` 中的报告入口可用。
- 将仓库设为 public 前，确认接受源码、可达历史与 Actions 日志对外可见，以及任何人可以 fork。

Enable available secret scanning, push protection, and dependency alerts. Configure appropriate protection for `main`, review Actions permissions and secrets, and keep deployment credentials away from untrusted pull requests. Enable private vulnerability reporting. Review the visibility consequences before making the repository public.

参考 / References:

- [GitHub: repository visibility](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)
- [GitHub: removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- [GitHub: private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/configuring-private-vulnerability-reporting-for-a-repository)
