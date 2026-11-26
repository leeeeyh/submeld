# 安全报告 / Security reporting

## 简体中文

当前维护分支为 `main`。报告问题前请注明提交版本及部署方式。

请勿在公开 Issue、Pull Request、截图或日志中提交订阅链接、节点密码、分享令牌、管理密码、私钥或数据库。可以用虚构样本复现的问题，优先提供虚构样本。

发现可利用的安全漏洞时，请通过仓库 **Security → Advisories → Report a vulnerability** 私下报告。此入口需要仓库维护者先启用私密漏洞报告；如果尚未提供，请使用[维护者 GitHub 主页](https://github.com/leeeeyh)列出的联系方式，不要在公开 Issue 中披露利用步骤或凭据。

请提供受影响的提交、部署环境、预期与实际行为、最小复现步骤，以及已脱敏的影响说明。

管理页面和 API 默认监听回环地址。公网下载可以使用独立 Unix socket。分享 URL 是访问凭据：不要把实际链接提交到仓库。

## English

The maintained branch is `main`. Include the affected commit and deployment method in a report.

Do not post subscription URLs, node passwords, share tokens, management passwords, private keys, or databases in public issues, pull requests, screenshots, or logs. Use fictional fixtures when possible.

Report exploitable vulnerabilities privately through **Security → Advisories → Report a vulnerability** after private vulnerability reporting has been enabled by the maintainer. If that option is unavailable, use a contact channel listed on the [maintainer's GitHub profile](https://github.com/leeeeyh); do not publish exploit details or credentials in an issue.

Include the affected commit, environment, expected and observed behavior, minimal reproduction, and a redacted description of the impact.

Management binds to loopback by default. Public downloads can use an independent Unix socket. Share URLs are access credentials and must stay out of the repository.
