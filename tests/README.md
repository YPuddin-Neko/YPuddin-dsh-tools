# 测试使用说明

| 目录/命令 | 用途 | 会启动宿主或调用外网吗 |
| --- | --- | --- |
| `pnpm test:repo` | 索引污染、忽略规则、凭据、环境标记 | 否；只创建并清理自己的临时 Git 夹具 |
| `pnpm test:migration` | 配置/协议/状态逻辑 | 否；受控依赖和模拟网络 |
| `tests/browser/` | 已启动的独立3197宿主的真实UI/管理操作 | 操作测试宿主，可能创建终端和浏览器 |
| `tests/integration/native-config-audit.mjs` | 实际宿主配置开关往返 | 写入测试配置 |
| `tests/integration/add-audit-provider.mjs` | 新模型自动探测 | 写入测试配置，访问本地9986夹具 |
| `pnpm test:bing` | 匿名必应网页解析 | 是；另建系统临时浏览器profile，不读取用户的DSH_HOME |

## 准备隔离环境

要求：项目开发依赖与兼容宿主 peers 已就绪；Node、Git、zstd；终端测试还需 Python3 和 `/bin/sh`；浏览器测试需 Chromium 系浏览器与 Playwright CLI。当前测试组合以 macOS 为已验证环境。

在插件仓库根目录执行，端口3197/3198/9986必须空闲。目录必须是不存在的 `audit-*` 目录；创建器拒绝覆盖，也拒绝放入已知运行中的数据根。它只创建夹具，不启动服务。

```sh
export YP_DSH_AUDIT_ROOT="$PWD/.local/audit-next"
# 可选：独立测试的素材来源，只建立读取链接，不复制登录态。
# export YP_DSH_THEME_ASSETS=/path/to/theme-assets
# export YP_DSH_PET_ASSETS=/path/to/pet-assets
node tests/fixtures/setup-audit.mjs "$YP_DSH_AUDIT_ROOT"
```

创建器写入根标记 `.yp-dsh-audit.json` 与工作区 `.audit/environment.json`；脚本核对标记后才做修改。标记含本机路径，只存在忽略的测试环境中。不要手写标记让生产环境冒充测试环境。

两个独立终端启动夹具与已准备好的测试宿主（`DSH_CHECKOUT` 指向另行准备的宿主源码）：

```sh
node tests/fixtures/audit-provider.mjs
```

```sh
DSH_HOME="$YP_DSH_AUDIT_ROOT/home" \
DSH_AGENTS_HOME="$YP_DSH_AUDIT_ROOT/agents" \
DSH_AUDIT_KEY=audit-local-fixture \
pnpm --dir "$DSH_CHECKOUT" dsh web --port 3197 --no-open
```

使用该进程打印的本次认证URL打开测试浏览器。`PLAYWRIGHT_CLI` 可指定CLI包装脚本的绝对路径，否则使用PATH里的 `playwright-cli`。运行器使用已经打开的CLI浏览器，因此先用同一个CLI的 `open` 打开认证URL；它只 `goto` 测试地址，不管理用户的其他浏览器。

在种子 Audit A 和 B 分别发送 `AUDIT_WRITE a`、`AUDIT_WRITE b`，等待 `AUDIT_DONE`。夹具会真实触发 read/write 工具，产物断言要求这些实际操作完成。然后重启**本次测试宿主**，验证冷会话读取；使用新认证URL继续。

```sh
pnpm test:browser 'http://127.0.0.1:3197/?token=<本次测试token>'
node tests/integration/add-audit-provider.mjs
node tests/integration/native-config-audit.mjs 'http://127.0.0.1:3197/?token=<本次测试token>'
```

`stardew-icons.browser.js` 是单独的视觉回归：需要已配置星露谷素材、中文界面、空的标准模式会话，运行于同一个有标记的3197环境。主题和宠物素材未提供时创建器默认关闭它们；不能据此宣称完成视觉验收。

原始结果和截图写到 `output/playwright/`。Playwright CLI出现 `### Error` 即失败，即使进程退出码是0；总运行器会检查这一点。测试完成只停止自己记录的进程，不按进程名批量kill。

## 维护

单元测试编译到 `.test-build/unit`，Bing测试编译到 `.test-build/bing`，互不清理对方目录。宿主会在启动时快照插件bundle，每次修改构建产物后都要重启本次测试宿主；刷新网页不能替代重启。

本轮文件整理仅验证脚本路径、环境创建、防误用检查及现有逻辑回归；完整浏览器功能结果来自 `docs/reports/` 对应批次，重跑后另存一份报告，不能复制旧勾选。
