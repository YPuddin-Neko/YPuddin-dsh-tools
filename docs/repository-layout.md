# 代码与文件分布

本项目是 DSH 插件，宿主和浏览器各有一个入口。保留现有 `src/` 宿主模块、`src/client/` 浏览器模块的边界；本次整理不搬动运行时代码，不把文件整理混入功能重写。

```text
YPuddin-dsh-tools/
├── src/                       宿主入口和宿主功能模块
│   ├── index.ts               注册 Config、路由、工具、后台同步
│   ├── settings*.ts           设置 schema、迁移兼容层
│   └── client/                浏览器入口、状态源、面板和主题
├── tests/
│   ├── unit/                  迁移逻辑、仓库边界和测试隔离检查
│   ├── browser/               真实浏览器功能脚本
│   ├── integration/           需要独立宿主或外网的测试
│   ├── fixtures/              独立测试环境、模型和 MCP 夹具
│   ├── support/               环境标记、路径校验
│   └── run-browser-audit.mjs   顺序执行浏览器测试，检查 CLI 的实际结果
├── scripts/                   仓库检查、主题素材生成工具
├── docs/
│   ├── repository-layout.md   本文件
│   ├── upgrade-process.md     后续升级的完整流程与功能矩阵
│   ├── templates/             升级验收报告模板
│   └── reports/               已完成批次的历史验收记录
├── cordis.patch.yml           插件安装模板，必须提交
├── package.json               插件元数据、npm 文件白名单、检查命令
├── pnpm-lock.yaml             开发依赖锁文件，必须提交
├── tsconfig.json              TypeScript 配置
└── tsdown.config.ts           宿主 ESM 与浏览器 CJS 构建配置
```

## 功能代码位置

| 功能 | 宿主 | 浏览器 |
| --- | --- | --- |
| 设置与版本 | `settings.ts`、`settings-compat.ts`、`config-route.ts`、`constants.ts` | `store.ts`、`card.ts`、`index.ts` |
| 原生优化/思考强度 | `native-optimize.ts`、`model-probe.ts`、`turn-times.ts` | `ui-optimize.ts`、`model-seat.ts`、`paste-file.ts`、`turn-status.ts` |
| 第三方模型/视觉/预设 | `sandbox-escalation.ts`、`vision.ts`、`sub-tune.ts`、`lite-preset.ts` | `vision.ts`、`ui-optimize-page.ts` |
| 插件/MCP/Skills | `plugins.ts`、`mcp.ts`、`skills.ts`、`manage-shared.ts` | `*-page.ts`、`manage-client.ts` |
| Git/文件/产物/终端 | `git.ts`、`workbench.ts`、`terminal.ts` | `git-ui.ts`、`git-graph.ts`、`diff-pill.ts`、`workbench*.ts` |
| 活动/归档 | `activity-feed.ts`、`session-result.ts`、`archive-delete.ts` | `activity.ts`、`activity-panel.ts`、`agent-pip.ts`、`archive-delete.ts` |
| 浏览器/搜索/远程 | `browser-host.ts`、`agent-browser.ts`、`web-search-bing.ts`、`remote-access.ts`、`hostnames.ts` | `workbench-web.ts`、`remote-access.ts` |
| 主题/宠物 | `theme-assets.ts`、`pet-assets.ts` | `theme-stardew.ts`、`stardew-icons.ts`、`themes.ts`、`pet.ts` |
| 记忆 | `memory.ts`、`memory-auto.ts`、`memory-tool.ts` | `memory-page.ts` |

后续拆分大文件应作为单独任务，保持入口与行为可验证；不要在升级同时重排全部实现文件，增加故障定位难度。

## Git、npm 与本机数据

| 内容 | GitHub 源码 | npm 包 | 本机保留 |
| --- | --- | --- | --- |
| `src/`、测试、工具、文档、锁文件 | 是 | 由 `package.json.files` 决定 | 是 |
| `lib/index.mjs`、类型声明、`lib/client.js` | 否，构建生成 | 是 | 是 |
| sourcemap、`.test-build/`、`output/`、`.playwright-cli/` | 否 | 否 | 是 |
| `.env*`、真实凭据、浏览器登录态、数据库、会话 | 否 | 否 | 是 |
| `.env.example`、安装模板 `cordis.patch.yml` | 是，内容必须脱敏 | 按白名单 | 是 |
| 主题游戏贴图、宠物素材、旧 `assets/`/`pet-src/` | 否 | 否 | 是 |
| 备份压缩包、导出的安装包、`.local/` 实验目录 | 否 | 否 | 是 |

忽略不等于删除。发现已跟踪的本机文件时，用指定路径的 `git rm --cached` 移出索引，保留磁盘文件；不要运行 `git clean`。`.gitignore` 也不会清除已经存在的 Git 历史。

`pnpm check:repo` 同时检查 Git 索引与当前文件：强制跟踪的忽略项、符号链接、DSH 自定义数据根以及常见密钥/token 格式。只输出路径和问题类型，不输出密钥内容。它不是完整的秘密扫描器，不检查所有历史提交，提交前仍需人工审阅差异。

`pnpm check:package` 在上述检查之后执行 `npm pack --dry-run --ignore-scripts --json`，核对实际包清单、必需文件和内容，不发布任何包。

## 本次整理范围

原有99个跟踪文件中未发现被忽略却仍在索引里的运行数据，没有跟踪符号链接。原始素材、备份、测试日志均保留在磁盘。新的测试代码从当前仓库定位夹具，以显式的 `YP_DSH_AUDIT_ROOT` 与生成标记代替开发机绝对路径。详细开发与验证步骤见 [升级流程](upgrade-process.md)。
