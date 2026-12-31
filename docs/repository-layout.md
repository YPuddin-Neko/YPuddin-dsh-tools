# 代码与文件分布

本项目是 DSH 插件，宿主和浏览器各有一个入口。`src/` 保存宿主模块，`src/client/` 保存浏览器模块；运行时代码不因文件整理而重写。

```text
YPuddin-dsh-tools/
├── src/                       宿主入口和功能模块
│   └── client/                浏览器入口、状态源、面板和主题
├── scripts/                   仓库发布检查、主题素材生成工具
├── docs/
│   ├── repository-layout.md   公开的代码与目录说明
│   └── upgrade-process.md     公开的升级流程与功能验收要求
├── local-tests/               本机测试资料，整个目录不提交Git
│   ├── unit/、browser/、integration/、fixtures/、support/
│   ├── README.md、run.mjs      本机测试说明与执行入口
│   ├── templates/、reports/    验收模板和具体批次记录
│   ├── output/、.playwright-cli/、.build/
│   └── environments/          独立测试运行目录
├── cordis.patch.yml           插件安装模板，必须提交
├── package.json               插件元数据、npm文件白名单、公开检查命令
├── pnpm-lock.yaml             开发依赖锁文件，必须提交
├── tsconfig.json              TypeScript配置
└── tsdown.config.ts           宿主ESM与浏览器CJS构建配置
```

克隆公开仓库不会得到 `local-tests/`。维护者需单独保管和备份本机测试资料；执行升级时，另行取得资料或按升级流程重建测试，不能把缺少脚本视为验收通过。

## 功能代码位置

| 功能 | 宿主 | 浏览器（`src/client/`） |
| --- | --- | --- |
| 设置与版本 | `settings.ts`、`settings-compat.ts`、`config-route.ts`、`constants.ts`、`self-update.ts` | `store.ts`、`card.ts`、`index.ts` |
| 原生优化/思考强度 | `native-optimize.ts`、`model-probe.ts`、`effort-route.ts`、`turn-times.ts` | `ui-optimize.ts`、`model-seat.ts`、`paste-file.ts`、`turn-status.ts` |
| 第三方模型/视觉/预设 | `sandbox-escalation.ts`、`windows-sandbox-acl.ts`、`vision-retirement.ts`、`model-catalog.ts`、`sub-tune.ts`、`lite-preset.ts` | `ui-optimize-page.ts` |
| 插件/MCP/Skills | `plugins.ts`、`mcp.ts`、`skills.ts`、`manage-shared.ts` | `*-page.ts`、`manage-client.ts` |
| Git/文件/产物/终端 | `git.ts`、`workbench.ts`、`terminal.ts` | `git-ui.ts`、`git-graph.ts`、`diff-pill.ts`、`workbench*.ts`、`sidebar-right-bridge.ts`、`terminal-font.ts` |
| 活动/归档 | `activity-feed.ts`、`job-output.ts`、`session-result.ts`、`archive-delete.ts` | `activity.ts`、`activity-panel.ts`、`agent-pip.ts`、`archive-delete.ts` |
| 浏览器/搜索/远程 | `browser-host.ts`、`agent-browser.ts`、`web-search-bing.ts`、`remote-access.ts`、`hostnames.ts` | `workbench-web.ts`、`remote-access.ts` |
| 主题/宠物 | `theme-assets.ts`、`pet-assets.ts` | `theme-stardew.ts`、`stardew-icons.ts`、`themes.ts`、`pet.ts` |
| 记忆 | `memory.ts`、`memory-auto.ts`、`memory-tool.ts` | `memory-page.ts` |

## Git、npm与本机数据

| 内容 | GitHub源码 | npm包 | 本机保留 |
| --- | --- | --- | --- |
| 源码、通用工具、公开文档、锁文件 | 是 | 由 `package.json.files` 决定 | 是 |
| `lib/index.mjs`、`lib/index.d.mts`、`lib/client.js` | 是（支持 DSH 直接填 GitHub 仓库地址安装；`lib/*.map` 忽略） | 是 | 是 |
| `local-tests/` 的所有内容 | 否 | 否 | 是 |
| 真实凭据、浏览器登录态、数据库、会话 | 否 | 否 | 是 |
| `.env.example`、安装模板 `cordis.patch.yml` | 是，内容必须脱敏 | 按白名单 | 是 |
| 主题与宠物素材（`theme-assets/`、`pet-assets/`） | 是（开箱即用；用户目录存在同名目录时优先覆盖） | 是 | 是 |
| 旧 `assets/`/`pet-src/`、备份压缩包 | 否 | 否 | 是 |

忽略不等于删除。已跟踪的本机文件只用指定路径的 `git rm --cached` 移出索引，不运行 `git clean`。旧Git提交中的文件不会被忽略规则清除，移出当前版本不等于改写历史。

`pnpm check:repo` 检查Git索引与当前文件中的忽略项误跟踪、符号链接、DSH数据根和常见密钥格式；只输出路径和问题类型，不输出密钥内容。它不是完整的秘密扫描器，不检查所有历史提交。

`pnpm check:package` 进一步执行 `npm pack --dry-run --ignore-scripts --json`，核对实际包清单、必需文件和内容，不发布任何包。运行时与发布辅助脚本留在公开仓库，测试代码集中在本机目录。
