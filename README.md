# YPuddin DSH Tools

`@ypuddin-neko/ypuddin-dsh-tools` 是 DSH Web 面板的个人工具箱插件:**一张卡片,多个独立功能**,每个都在 **设置 → YPuddin DSH Tools**（或 **插件 → `@ypuddin-neko/ypuddin-dsh-tools`** 详情页）单独开关。开启的功能会在设置侧栏出现自己的页面;关掉即整体移除,互不影响。

| 功能 | 默认 | 一句话 |
| --- | --- | --- |
| 远程访问 | 关 | IP 白名单的局域网访问代理(无 TLS,白名单即信任边界) |
| 沙盒升级修复 | 开 | 修第三方模型 full access 报错(#468/#340) + Windows 工作区沙盒 ACL 权限自动修复 |
| 原生功能优化 | 关 | 目录选择网页化(远端可用)+ 解锁发送图片大小上限 + 统计条加宽等修饰 |
| 插件管理 | 关 | 在面板里列出/启停/安装/卸载 DSH 插件 |
| MCP 管理 | 关 | 直连原生 `mcp-manager` 增删、启停、按需加载与重启 MCP 服务器，支持旧条目迁移 |
| Skills 管理 | 关 | 上传/删除技能(单文件 `.md` 或带资源的目录包) |
| Git 工具 | 关 | 输入框上方的分支卡片(切分支/提交/推送)+ 分支泳道图谱 |
| 文件工作台 | 关 | 向原生右侧栏注入「无头浏览器」「Git 工作区」「编辑文件」页签，并给文档预览加上一键编辑 |
| 活动面板 | **开** | 在原生会话面板中补充「产物」「来源」分栏，点击即可在原生右侧栏预览 |
| 必应搜索 | 关 | web_search 改用无头 Chrome 开 bing.com 获取结果(不承诺 Rewards 积分) |
| 宠物 | 关 | 全身桌宠,动作跟随当前会话状态(VPet 式序列帧引擎) |

一般功能开关**即改即生效**；子代理默认模型随新会话使用新的预设版本，装配级设置以对应页面说明为准。0.2.1 支持可替换插件的代码热更新；更新后按宿主提示刷新或重启。插件卡片会核对宿主与客户端版本，版本不一致时提示「重启 DSH 后生效」。

**兼容性**：插件 0.108.4 适配 DSH `0.3.0-rc.4`（适配 0.3.0 原生右侧栏扩展槽、原生会话面板扩展槽、原生子智能体默认模型双向同步、原生 `mcp-manager` 直连同步、轻量预设 v11 与标准预设工具对齐、Cordis 4.2 `Context.root`、路由认证与网页目录选择器），`engines.dsh` 与 DSH peer 范围均为 `>=0.3.0-rc.2 <0.3.1-0`。仍运行 0.2.2 的部署请保留插件 0.107.9；运行 0.2.1 的部署请保留插件 0.106.3；运行 0.2.0 的部署请保留插件 0.105.0；运行 0.1.7 的部署请保留插件 0.104.0。其他版本按[升级流程](docs/upgrade-process.md)验证。

0.101.0 的配置改为 Cordis `Config` volatile 字段，持久化由官方 `settings` / `configEditor` 服务负责。DSH 首启会将旧 `settings.yaml` 导入 profile 的 `cordis.patch.yml` 并保留 `.imported` 文件。升级前应备份整个 DSH_HOME，在隔离 profile 完成迁移后再切生产。

本版同时适配当前会话 `uiSession.adapter.current`、审批等待 `sessionStatus`、v4 工具结果、冷会话预设作用域、原生工作过程折叠条及右侧栏深浅主题。记忆来源使用独立的 `ypuddin-memory` 标记；三类 mem0 凭据在官方配置描述接口中也声明为 secret。

子代理默认模型直接与 DSH 0.3.0 原生「插件 → 子智能体」设置（`subagent-model-selection-settings`）双向同步；旧版写入预设的模型字段会在启动时迁移到原生设置并清理旧补丁。本插件独有的子代理默认思考档位仍通过官方配置编辑器写入预设（仅作用于新建会话），原配置恢复记录保存在 `<profile>/ypuddin-sub-tune.json`，撤销调优时仅恢复仍与插件写入值一致的字段。配置变化引起的后续写入离开原 HMR 事务后执行，避免嵌套事务拒绝。

开发入口：[代码与文件分布](docs/repository-layout.md) · [升级流程与功能矩阵](docs/upgrade-process.md)。

开发检查：`pnpm check:repo`、`pnpm typecheck`、`pnpm bundle`、`pnpm check:package`。测试脚本、夹具、验收模板、批次报告及输出统一保存在本机 `local-tests/`，不随Git或npm包分发；每次升级仍需按功能矩阵重新验收。

## 安装

仓库已包含构建产物 `lib/index.mjs`、`lib/client.js` 以及完整的星露谷主题与桌宠素材，可直接在 DSH 面板内一键安装、开箱即用（若个人 profile 下放了自定义 `theme-assets/` 或 `pet-assets/` 仍优先覆盖）：

- **在 DSH 面板（桌面版 / Web 版通用，推荐）**：打开左侧 **插件 → + 添加插件**，直接粘贴本仓库地址：
  ```text
  https://github.com/YPuddin-Neko/YPuddin-dsh-tools
  ```
- **或使用命令行安装**：
  ```sh
  # 直接从 GitHub 仓库安装（桌面版把 web 改为 desktop）
  dsh plugin --profile web add https://github.com/YPuddin-Neko/YPuddin-dsh-tools

  # 或安装已下载或自行打包的本地 .tgz 文件
  dsh plugin --profile web add ./ypuddin-neko-ypuddin-dsh-tools-0.108.4.tgz
  ```

安装启用后按提示刷新或重启一次 DSH 即可生效；「轻量模式」预设默认开启，新建会话时在模式菜单里直接选用即可。后续版本可直接在 **设置 → YPuddin DSH Tools**（或 **插件 → `@ypuddin-neko/ypuddin-dsh-tools`**）卡片底部点 **检查更新 / 一键更新**（带实时下载进度、SHA-256 校验与失败自动回滚）。

---

## 远程访问

远程访问代理要求 DSH 的 webserver 使用 `http://127.0.0.1`，本插件**从不改绑它**。0.2.1 新增的原生 TLS 或其他监听地址不走此代理。开启远程访问后,插件在 `0.0.0.0:<端口>` 起一个宿主侧 HTTP/WebSocket 反向代理:

- 只有源 IP 命中白名单(精确 IPv4/IPv6 或 CIDR,如 `192.168.1.0/24`)的连接才被接受,其余在 TCP accept 阶段直接销毁,面板一个字节都不外泄;
- 放行的请求转发到回环 webserver,HTTP / SSE / WebSocket 全通;
- 当请求的 `Host` 是本机自己的名字(回环、网卡 IP、主机名)时,代理把 `Host` 与 `Origin` 重写为回环再转发——DSH 把特权 `/api`(设置、模型发现、凭据)钉死在回环 `Host` 上,重写让白名单内的远程浏览器等价于本地浏览器;
- **防 DNS 重绑定不打折**:只接受"本机自己的名字"与当前代理端口,不合法的Host在代理入口直接拒绝;
- **非安全上下文补丁**:`http://<局域网 IP>` 不是浏览器 secure context,`crypto.randomUUID` 缺失会让所有 `/api` 调用挂掉;插件向 `index.html` 注入基于 `getRandomValues` 的 polyfill,局域网 HTTP 免 TLS 可用(在 localhost/HTTPS 下是 no-op);
- 转发前检查原始 Host/Origin；外来或不合法的来源在认证注入前拒绝，HTTP 与 WebSocket 使用同一规则。
- 撤销白名单地址时立即断开该地址已建立的 HTTP/SSE/WebSocket 连接。
- 失败关闭:白名单为空时即使开关打开也不起监听。

**谁能改什么**:远程访问的三项控制(启用/端口/白名单——"谁可以连进来")**只有坐在物理机前**才能修改,远程浏览器里渲染为只读;其余全部功能(以及 DSH 面板本身的模型、插件、工作区、会话)对白名单内的远程客户端完全开放。

**安全模型(分层、默认拒绝)**:

1. TCP accept 处的源 IP 白名单(本插件)——空名单谁也进不来,这是唯一的信任边界;
2. DSH 自身的 `/api` Host 栅栏(防 DNS 重绑定/跨站)——原样保留;
3. 访问控制本身只能在物理机上改。

白名单内的客户端被视为**等同本地**:能读写设置与凭据,和坐在机器前一样——这是有意的,因为进得来就已经能开会话跑命令,把配置藏在那条线下面毫无意义。**白名单不是身份认证,代理也不加 TLS**:只在可信局域网或 VPN 内使用;要更强的保护请在前面加带真实认证的 TLS 反代;永远不要把端口直接暴露到公网。

## 沙盒升级修复

DSH 在挂载了受限沙盒时会给 `bash` / `pwsh` / `write` / `edit`（以及启用后的 `apply_patch`）登记 `sandbox_permissions` + `justification` 参数——但这个枚举是注册表全局的,不随会话当前模式收窄。在 `danger-full-access`(或审批 `never`)下没有"更宽"可言,0.1.7 起允许重复声明当前模式（0.2.2-rc.5 仍保留此语义），但较窄/不支持的模式以及不完整的理由参数仍可能在执行前被拒:`not strictly wider` / `invalid justification`。较弱的第三方模型会投机地填这些字段 → 被拒 → 重试,造成重复工具调用和"full access 有时不干活"(DSH discussion #468 / #340)。

本功能**按会话**给这些工具套一层影子,其 `parameters` 从会话真实的沙盒模式和审批策略实时投影:

- `danger-full-access` 或审批 `never` → 从 schema 里移除升级字段,模型根本看不到;
- `workspace-write`(审批 `ask`)→ `sandbox_permissions.enum` 收窄到唯一真正更宽的 `danger-full-access`;
- 执行期兜底:不可达的升级参数被剥掉、按现行策略执行,不再报错;合法可达的升级原样透传给 DSH 自己的审批弹窗。

复用 DSH 自己的 `WIDER_MODES` 阶梯,与 harness 保持一致;不修改任何 DSH 核心包。默认开启,关掉即恢复原生行为。

**Windows 沙盒权限自动修复（并入本功能）**：在 Windows 上，非用户盘（如 `D:\`、`G:\`）的工作区目录常仅继承 `Authenticated Users: Modify`（缺少 `WRITE_OWNER`），或携带其他 AppContainer 应用留下的包 SID 允许项（`S-1-15-2-*`），导致每次新会话首次执行受限命令时出现 `windows-acl workspace grant failed: SetNamedSecurityInfoW failed (Win32 5)` 或目录读取被拒。开启本功能后，插件会在捕获这类工作区 ACL 错误时自动调用 DSH 内置的 `diagnose-windows-sandbox-acl.ps1`（严格限定 `-AllowRoot <工作区根>`、不提权、不删拒绝项，备份落盘到 `<DSH_HOME>/ypuddin-acl-backups/`），仅在脚本校验修复通过后原样在沙盒内重试一次；拒绝、失败或非工作区问题原样抛出，绝不绕过沙盒或循环重试。

*思路致谢社区插件 [`dsh-sandbox-escalation-fix`](https://github.com/JUSTMONIKA2022/dsh-sandbox-escalation-fix)(MIT),此处为并入工具箱的精简适配。*

## 视觉配置（0.103.0 起由官方管理）

在 DSH「设置 → 模型」中为支持看图的模型选择图片输入。插件不再提供视觉开关或把图片请求自动转给另一模型；发送图片前选择具备视觉能力的模型。

从旧版升级时，插件会将原先明确标记的视觉模型和选定的全局视觉模型保留为原生图片输入配置，撤销为自动转发临时加到其他模型上的图片标记。用户后来手动修改的输入类型保留。迁移成功后清空旧恢复记录；写入失败时保留记录并重试。

## 原生功能优化

对 DSH 原生行为的替代与修饰集合(设置字段沿用 `uiOptimize`):

- **工作区目录选择网页化**:DSH 默认的目录选择是宿主机上的原生弹窗(macOS `osascript` / Linux zenity)——从远程浏览器点「添加工作区」时,弹窗出现在宿主机屏幕上,网页端只能干等。开启本功能后,客户端将目录选择流程槽位切换到上游自带的网页目录浏览对话框,并由宿主确保文件系统原语可用,本地与远端统一在网页里选目录,关闭功能即恢复原生弹窗。
- **解锁发送图片大小上限**:`@deepseek-ai/dsh-attachment-local` 在 DSH 0.3.0 中默认单张图片上限为 50MiB（单边 65535px）,单条消息总图片上限为 200MiB。设置页填入更大的 MB 值(设置字段 `imageMaxMb`,上限 200),即覆盖 `attachment-local` 挂载的 `config.maxImageBytes`;同时把像素/尺寸/单条消息聚合上限对齐(`maxImageDimension` 65535、`maxImagePixels` 5 亿、`maxMessageImageBytes` = 单张字节数与 200MiB 取大,确保不触发 0.3.0 默认 300MiB 请求体容量校验)。填 0 或关闭本功能都会**逐字节**撤掉这行覆盖、恢复宿主默认上限。实现为 cordis.patch.yml 的 `{id: attachment-local, config}` 覆盖行,**装配级变更,改后需重启一次 DSH。**
- **标准模式工作区提示**（原生功能优化启用时默认开启）：提醒模型只在会话工作区执行写操作，越界先征得用户同意。不更改 DSH 权限；需要强制限制时选择「工作区内修改」，不要选择「完全控制」。
- **渲染图文字对比**（默认关）：开启后提供 `compare_render_png`。迭代检查时让 DSH 传入当前渲染图和同尺寸参考 PNG 的路径。本机只读计算透明边界、像素变化位置及比例，只返回文字，不给对话增加图片，不需要额外模型或并发。可只传一张检查是否空白。需要看差异时传 `preview: true`：自动裁出两版的变化区，左旧右新拼成一张 PNG，只返回本地文件路径。无变化不生成；需要视觉判断时再用原生读图打开该文件。
- **超长粘贴转附件**:粘贴的文字超过阈值(默认 4000 字,可调,下限 500)就自动变成 `pasted-<时间戳>.txt` 附件。值得做的原因在原生机制里:DSH 给模型的**文件附件从不带内容**,只有一行句柄——`[File "x.txt" (N bytes, sha256:…): verbatim read-only copy saved at "/path". Read that path with your file tools…]`(`@deepseek-ai/dsh-llm` 的 `fileHandleText`),而粘贴进输入框的文字是 `text` 部分、原封不动进上下文。同一段两万字:直接粘=立刻吃掉上下文,转附件=一行句柄 + agent 按需分块读。实现上不碰原生代码:document 捕获阶段拦 paste(原生粘贴挂在 Lexical 编辑器的冒泡阶段),合成 File 塞进 composer 那个隐藏的 `<input type="file" multiple>` 再派发 change,后面完全走原生通路(后台 Worker 上传、附件芯片、失败提示都是官方的)。剪贴板里带文件时整个让给原生;拿不到那个 input 就原样放过——宁可不转,也不吞用户粘的东西。
- **模型超时**(设置字段 `llmIdleTimeoutSec`,秒):本地慢模型把"等首个 token / 等后续输出"的上限调大。模型请求从上到下有**三道**超时,任何一道先到都以 TIMEOUT 结束并触发 DSH 重试:① 适配器的流空闲看门狗 `streamIdleTimeoutMs`(默认 300s,报错 `pi-ai stream idle timeout after Nms`);② OpenAI SDK 请求超时(pi-ai `timeoutMs`,默认 600s,只盖"发出请求到收到响应头");③ Node fetch(undici)的 `headersTimeout` / `bodyTimeout`(默认各 300s,报错被 openai-node 归成 `Request timed out.`)。llm-deck 这类 MLX / llama 后端把整段 prompt 预填完才 flush 响应头,32k 上下文的 27B 轻松超 300s——所以 0.52.0 只调第一层时,第三层照样在 300s 掐断、重试再预填再被掐,会话日志里那串每隔 301s 一次的 "Request timed out." 就是它(用户看到的"400 多 ms"是重试退避 `delayMs`,不是超时)。0.83.0 起三层一起走这一个数:前两层 `settings.mutate` 路径编辑(受 schema 校验、热应用、0 = unset 回默认);第三层给 undici 全局 dispatcher(`Symbol.for('undici.globalDispatcher.2')`)套一层 Proxy,只改 `dispatch` 往每个请求塞按请求的 `headersTimeout` / `bodyTimeout`(client-h1 里按请求值优先于 Client 默认),不整个换掉——DSH 自带的 http-proxy 在有代理环境时会装自己带路由 factory 的 Agent,换掉就把代理路由盖了;调用方自带这两个字段的请求尊重调用方;0 = 拆掉包装还原。全局 dispatcher 是 fetch 第一次被调用时才建的,插件启动时用 `fetch('data:,')` 触发初始化、不碰网络。毫秒值钉在 2^31−1 内(超过 Node 当 1ms 处理,超时反而立刻触发)。
- **原生右侧栏主题化**:0.1.5 新增的原生右侧栏(`ui-sidebar-right` + `ui-dockkit` + 文件树/文本预览)默认是直角深色面板,和主题化的对话区并排很割裂;星露谷主题按同一套木框语汇收编——面板套九宫木框、停靠标签条做成木质页签(选中压深 + 顶部橙线)、入口卡片迷你木框、文件树与文本预览的行去圆角改像素橙高亮。⚠️同前缀子串陷阱:`_panel` 会咬到 `panelBody`、`_entry` 会咬到 `entryIcon/entryText/entryTitle/entryDescription`(实测套出三层框),选择器逐个排除。
- **轨迹页主题化**:0.1.6 新增的「轨迹」标签(`ui-trajectory`:工具条 + 泳道图 + 事件账本)原生是圆角药丸与平色条。星露谷皮:时长 / 轮次 / 调用三钮做成迷你木框按钮(按下压深换橙字),搜索框套 textBox,泳道色条去圆角描暗边成像素条、轮次分界改木色虚线,账本行加虚线分隔、悬停 / 选中用像素橙,种类标签做成方角小牌按角色配游戏色(用户=对话框奶油、助手=木框橙、上下文=祝尼魔绿、系统=木色、工具=蓝)。锚点用工具条的 `:has(_searchInput)`、账本行自己的 `data-trajectory-row-key` / `data-kind`;⚠️工具条按钮只认 `button[class*='_toggle']`——`_toggleIcon` / `_actionIcon` / `_controlTrack` 同前缀,子串会给图标再套一层框。
- **顶部「对话 / 轨迹」页签主题化**:0.1.6 会话头部的两个页签(`header._tabs > button._tab[role=tab]`)原生是文字 + 2px 橙下划线;星露谷皮做成游戏菜单页签——每个一枚迷你木框,选中压深、橙字、加粗,原生下划线收掉。
- **轮次状态条主题化**:DSH 0.2.0 起,运行状态是对话末尾的 `[data-chat-running]`(鲸尾图标 + 蓝色流光字「深度求索中，用时 …」,只在会话运行时挂载;已完成轮次的标题是另一个元素,不受影响)。星露谷皮把它图标 + 文字那一行换成迷你木框小条 + 像素图标,图标和文案跟当前活动走——思考中(金星)/ 落笔中(卷轴)/ 翻找中(放大镜)/ 敲打中(锤子)/ 施工中(锤子,起伏)/ 取信中(信封)/ 叫帮手(祝尼魔)/ 干活中(宝箱)/ 等你回话(任务感叹号,跳),并保留官方耗时。活动来自和宠物同一份推导(`activity.ts`),`turn-status.ts` 在那一行打 `data-yp-activity` / `data-yp-label`,文案靠 `::after` 的 `attr()` 显示,官方鲸尾和流光层收起;推导不可用时不打标记,官方原样显示(颜色换成主题色)。皮一关标记即摘。
- **模型座窄列紧凑**:右侧栏展开后对话列可能只剩 ~400px,思考强度滑块座比它顶替掉的原生模型座宽,会把 composer 控件行挤到第二排;组件自己用 ResizeObserver 量 composer 卡片宽度,窄了在根上打 `data-narrow`,主题据此截断模型名并压低座位高度。不用 CSS 容器查询是因为 `container-type: inline-size` 会让卡片变成 containing block,把弹层拽歪。
- **已归档会话可删除**(`optArchiveDelete`,默认开):DSH 0.1.7 将归档会话合入左侧工作区列表。打开「视图选项 → 显示已归档 / 仅显示已归档」后,插件按每行的会话 ID 增加两步确认的「删除」钮(悬停显示磁盘占用),走 `/ypuddin/archived` 路由:`node:fs.rm` 会话自己的目录(三重校验:定位到的文件名是 `session[.vN].jsonl*`、目录名等于 id 的编码段、不是持久化根),删后从工作区摘除并从归档集合里剪掉;正在运行的会话拒绝。0.1.7 使用行的 `data-row-key` 提供的明确会话 ID,并核对归档集合;取消归档会立即移除删除按钮。⚠️旧「会话归档」页的祖传 bug 也在此了结:`sessionPersistence.list()` 0.1.5 起返回 `{ header, revision, sizeBytes }` 快照,旧代码按 `row.id` 读,把每个归档会话都判成"文件缺失",随后的"清理死条目"扫除就把它们从工作区摘掉、从归档集合删掉——会话凭空消失,文件还在盘上。现在列表**只读**,任何写操作只在删除确认之后发生。


已退役：**贴底跟随守卫**（0.106.1）由 DSH 0.2.1 的原生滚动跟随接管，旧配置字段保留读取兼容，不再改变滚动位置。**会话统计条加宽**与**状态栏动态化**(0.76.0 删除)——DSH 0.1.5 把统计行重做成药丸按钮 + 弹面板(`StatsPills`),旧定位器全落空;而新增的宿主包 `session/session-stats` 通过 `sessionStats` 投影提供全量日志的轮次/步数/耗时(分页无关、事件到就更新),正是这两项当初要补的洞,故不重写。

后续零碎的原生行为优化会归进这里,不单独立功能。

## 轻量模式预设（面向第三方 / 本地模型）

轻量模式与 DSH 0.3.0 标准预设工具集保持同步。保留文件读写与编辑、检索、Shell、按需文档处理（`tool-document`）、Cordis 运行时检查（`tool-cordis`）、插件管理（`tool-plugin-manager`，仅在宿主有 profile 上下文时启用）、时间与提醒、技能、目标、网页、计划、统一委派分组（子代理 + 工作流）与内置 DSH 文档技能，并补齐两个完整流程：

- **后台 Shell 管理**：`job_list`、`job_output`、`job_kill` 配合 Bash/PowerShell 的后台运行与超时转后台，模型可以读取结果和停止自己启动的任务。
- **产物交付**：`present` 把已存在的文件声明为交付产物，一次最多4个；文件的普通编辑和保存无需额外调用它。

与 0.3.0 标准预设一致，轻量模式注入当前时间，提供 `schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit` 四个提醒工具（宿主没有提醒服务时不注册），并挂载按需激活的 `tool-document`（仅在加载文档技能后进入工具清单，常态零开销）。

spawn/fork 子代理与工作流统一归入 `delegation` 分组（启用 `isolate: { workflowEngine: true }`），使用 `subagent` / `subagent_fork` 并立即返回名称，结束后通过宿主通知交付结果；`tool-subagent-control` 提供 `send_message`、`list_agents`、`wait_agent`（`interrupt` 照标准预设关闭），与内建的 Agent Team 共享任务板（`team_task_*`）无冲突。委派深度跟随 DSH 的子代理深度设置（默认1），开启 `modelSelection` 与 `modelDiscovery`。工作流使用原生 PTC 引擎；macOS/Linux使用Bash，Windows生成PowerShell配置。

轻量取舍仍在：面向小模型的执行提示（包括多步任务先用 `create_goal` 建立目标、说出下一步就在同一回复里调用工具），禁用 `applyPatch`、串行优先 `allowParallelInProgress: false`、工作区说明上限16KB、工具结果超过4KB时保留头2KB和尾512B、压缩阈值0.7、近期对话保留比例0.2。轻量预设显式给自动压缩设置4096 token headroom和8192 token摘要上限，避免模型把100K输出上限和131K上下文叠加后耗尽压缩预算。工具数和请求大小会受宿主配置、插件、权限和技能目录影响，不再承诺固定的token节省比例。

会话全文检索需要额外启用索引后端；LSP、完整交互终端和文档运行环境也有各自的宿主依赖，因此不默认加入轻量预设。已经由宿主或插件注册的全局工具仍会继承。

预设保存在 `<DSH_HOME>/.agent-presets/yp-lite/`，由插件通过 `agentPresets` 注册，官方不扫描这个旧目录。受管文件自动更新到 `yp-managed: v11`；想手改时先删除第一行标记，之后插件保留用户版本。关闭功能只移除仍带标记的生成文件，额外用户文件保留。运行中的会话持有当前预设版本；新建会话采用更新后的组装，只有空会话能直接切换预设。

## 思考强度的档位文案:星巴克杯型

### 档位比 DSH 的键多的模型(梯子模式)

DSH 的 `reasoningEfforts` **键名锁死在 pi-ai 那七个**(`off/minimal/low/medium/high/xhigh/max`),键的**值**才是发给模型的 wire 字符串。而本地模型可以报更多档——例如 `Solstice-AI-Qwen3.8-27B-Q4e` 报 11 档:`minimal / low / lmed / medium / mhigh / high / xhigh / uhigh / amax / swarm / deep-swarm`。多出来的档在 DSH 里没有自己的键,于是滑块走**梯子模式**:

- 梯子按**自愈后的模型**取,不是会话里存的 id:换掉端点上的模型后,老会话仍记着旧 id,座位已顶到新模型、档位表也是新的,而梯子若还按旧 id 去问,端点查无此模型 → 梯子为空 → 整条滑轨回落成七键 + 「默认」(用户看到的"档位少了几个");
- 座位一挂载(以及每次换模型)就问一次 `/ypuddin/effort-ladder`(GET,宿主侧路由),不等弹层打开——借了格的模型在梯子到位前只能按键名显示,触发钮会写着「超大杯」、点开却是「大杯」;拿模型自己报的完整梯子(llm-deck 的 `/v1/models` 直接带 `reasoning.efforts`,老版本退回 `/api/models` 的能力表)和当前键→wire 映射;**梯子不比键多、或端点不认识就原样退回七档**;
- 停靠点按完整梯子生成。有原生键的档直接选择；额外档位使用独立的 `yp-effort-v1-*` 路由，不修改基础模型映射，其他会话的档位保持不变。路由保存到配置，重启后仍可还原；基础端点和凭据修改会同步，删除基础模型时撤下对应路由。关闭插件后，已保存的路由仍可供原生模型选择器使用。
- **滑轨下面不铺档位名**:头部那行已经在显示当前档、拖动时逐档实时跟随,底下再铺一排是重复信息(Codex 的滑块底下也是干净的)。点轨道任意位置照样吸附到最近的档。
- ⚠️刻度的 React key 必须唯一:梯子模式下多个档共用同一个 pi-ai 键,拿 `effort` 当 key 会重复,React 对不上账——**换模型后旧刻度会残留在轨道里**(12 档切 4 档实测留下 5 个孤儿点,看着像"凭空多出小白点");
- **Codex 式排布**:弹层头部居中一摞——当前档位(带 `›`)+ 模型名,整块可点进模型列表(`width:fit-content` + 圆角,悬停底只包住文字那一摞——⚠️它和「返回」行共用一条 `width:100%` 的旧规则,不显式抵消就会横铺到刷新钮那边)(切换带 .17s 淡入上移过渡);右端一枚刷新钮。滑轨在下,档位文案再下;模型行不再是滑轨底下那条分隔行。把手是 Codex 那种大白圆 + 柔和投影。
- **模型名定宽 180px、超出左右往返滚动**:不截成省略号——组件量 `scrollWidth - clientWidth`,把滚动距离与时长(每 30px 约 1 秒、最少 3 秒)写成元素上的 CSS 变量,CSS 据此 `alternate` 平移内层 span;弹层每次打开都重量一次(关着时框宽是 0,量不出东西)。
- **刷新钮**(头部右端):主动让宿主重新探一次当前模型的能力并重拉梯子——端点上换了模型 / 加了档位后**不用重启 DSH**。走 `op: refresh`:没声明过档位的条目做一次全量探测并写入(没探到就什么都不写),已声明的只补梯顶 `max`;转圈期间禁用,失败在弹层里写明原因。实测给端点的梯子加一档,点一下刷新,滑轨当场从 12 格变 13 格。
- **一档一色**:星露谷皮的品质星按名次取 11 级色阶——铜 / 银 / 金 / 祖母绿 / 海蓝宝 / 蓝宝石 / 紫水晶 / 红宝石 / 铱 / 放射 / 棱彩,相邻两档不撞色(金属链只有 6 级不够长,中间用游戏宝石本体色补;蓝宝石那档游戏里没有,按同一套三色结构自配)。重着色的星**描边一律沿用金星那圈褐色**:品质星第 3 行是满宽横臂,描边用宝石本体的近黑色,32px 下在浅色凹槽上就是一道黑杠;**把手的星色跟着拖到哪档就换哪档**;每档一张 PNG,靠 `data-tier` 换 `background-image`,第一次拖到某档时浏览器才去取图、取回前把手是空的(一趟拖过 11 档空闪十来下,曾被误判成"换色太频繁"而把换色砍掉),现在座位一挂载就用 `.yp-seat::after` 的多重背景把 11 张星图全部预加载,换图命中内存缓存不空帧;
- **走过的刻度不画**:圆点只出现在把手**前方**(还没走到的档位),身后是干净的填充——Codex 的滑块就是这样。中间试过给走过的点加描边、好让它们在夜空填充上可见,结果满屏白点;正解是根本不画。
- 凹槽素材的中心 4×4 像素里最右一列本来就更暗(`165,140,114` 对 `189,172,143`),九宫 `border-image` 会把它拉伸成右侧一大片深色(看着像"高档位那半截没点亮");生成脚本把中心抹平成同一色,`fill` 照常留着——去掉 `fill` 会让两端的透明角露出底色、反而破了边框;
- **夜空随档位变**:填充不只是"露出多少",整片天跟着档位换样子——底色由深海蓝黑一路暖到品红紫(最容易一眼看出)、月相由一牙盈到满月(圆心按轨道中线算,顶档加呼吸日冕)、星星密度/亮度/闪速一起涨(顶档星色走棱彩轮转)、极光两条变三条、过三成浮出星云、过六成出斜向银河、流星一条变四条、顶档另有星尘从右向左飘;填充右缘做 14px 渐隐(硬裁会在把手前留一条竖线,星形把手有缺口遮不住)。**一切都是连续函数,拖动时没有任何东西凭空出没**:第一版让星密度阈值、极光条数、流星周期直接吃拖动位置,把手每挪 1px 整片天重掷骰子,用户录屏逐帧差分显示拖动时每帧上千像素在整条夜空里翻("一直在闪")。现在星星固定存在、各有点亮门槛、按 smoothstep 渐显;流星固定周期按强度调亮度;极光第三条/日冕/星尘/棱彩色都按连续权重淡入;透明度只做 24 级细量化(3 档量化会让成片像素同时跨阈值整块亮起、眨眼变硬切);驱动强度由 FxCanvas 随时间平滑逼近(τ=160ms),canvas 的填充边缘在非拖动时也缓动(τ≈70ms,与 CSS 填充层的 .22s 曲线对齐,两层不再错位);把手位置 `round(…, 1px)` 吸附整像素避免像素画重采样发抖,点档位由 6 级阶梯跳改为平滑缓动,换档时轻弹一下作反馈;
- 梯子里 pi-ai 没有的档位名给了中文:`lmed` 小中杯、`mhigh` 中大杯、`uhigh` 巨大杯、`amax` 巨无霸杯、`swarm` 协同思考、`deep-swarm` 深度协同思考(swarm 是多路并行推理,不是杯型,如实叫);没收录的原样显示模型报的名字。

**协议不限**:`reasoningEfforts` 是模型级字段,`openai-completions` / `openai-responses` / `anthropic-messages` 都吃——pi-ai 的 responses 适配器同样读它生成 `thinkingLevelMap`、请求里发 `reasoning: {effort, summary}`。探测与梯子路由早先写死只认 completions,导致 responses 路线的模型永远没人补档位、滑块只能显示"未提供思考强度档位";现在三种协议一视同仁。三个配套的坑:①**探测请求要带 API key**(`apiKeyEnv` → 环境变量,退回 `ctx.credentials.resolve`),商业网关不带就是 401,等于什么都读不到;②**compat 字段按协议裁剪**(DSH 的 COMPAT_GATES:`supportsReasoningEffort` / `thinkingFormat` 只属于 completions,responses 只收 `supportsDeveloperRole` / `supportsMaxOutputTokens` / `supportsStrictMode` / `supportsLongCacheRetention`)——写错一个字段,整条 settings 写入被校验拒绝回滚,探得的档位跟着一起丢;③缺省的 `reasoningEfforts` 读出来可能是 `undefined` 也可能是 `{}`,两者都要当"没声明"(`false` 才是用户明说的"非思考模型",跳过)。

**通用清单探测**:除 llm-deck(`/v1/models` 的 `reasoning`)和 llama.cpp(`/props` 的 `enable_thinking`)外,再认一种 OpenAI 风格的能力声明——条目里的 `reasoning.efforts` / `reasoning_efforts` 数组,或 `supported_parameters` 里出现 `reasoning`。前者按自报梯子填(梯顶补 `max`),后者只说"支持思考"没给梯子,就按 responses 的标准四档 minimal/low/medium/high 填。**读不出能力就一个字节都不写**:网关不报能力时猜一套档位,发出去就是 400。

**模型能力自动探测**顺带多做一件事:已有映射的 llm-deck 条目,若梯顶那档没有任何键指着且 `max` 空着,补一个 `max: <梯顶>`(上例即 `max: deep-swarm`),这样滑块天然有"拉满"格。只补这一处、幂等、不碰用户手写的键;映射里出现不在梯子上的值(用户自定义 wire)就整条跳过。

**触发与重试**:启动时扫一遍,`llm-pi-ai` 配置变化(添加/改模型)时再扫;仍没探到的条目按 1/5/15 分钟退避重扫三次——模型"先加进配置、后才在端点上加载"是 llm-deck 单模型服务的常态,错过添加那一刻不该就永远缺档。之后停下,等下一次配置变化重新武装,不无限轮询。探测只读、并行,同一供应商的 N 个模型共享一次 `/v1/models` 往返(按 URL 缓存),写回集中到每供应商一次 `mutate`(逐条写会用同一份旧数组互相覆盖)。llm-deck 的识别优先读 `/v1/models` 里内联的 `reasoning`(新版形状),读不到才按 `instance_id` 对 `/api/models` 的能力表(旧版)——早先只认旧版,新版端点上探测会早退成"只写房规不写档位",把通用清单探测也挡在门外。

pi-ai 七档 `off / minimal / low / medium / high / xhigh / max` 显示为 **关闭 / 超小杯 / 小杯 / 中杯 / 大杯 / 超大杯 / 特大杯**——罗永浩那个"我要中杯""这是中杯""这是大杯""这是超大杯"的梗。默认档 medium 正好是「中杯」。`off` 留「关闭」不玩梗,不喝就是不喝;`max` 是 Trenta 那档,叫「特大杯」。子代理下拉附原始档位名兜底(`中杯 = medium`);触发钮**不挂 hover tip**——钮面上已经写着模型和档位,再弹一个纯属噪音,而且梯子模式下它只能显示借用的键名(与实际 wire 不符);只在"点了没反应"时(子代理会话 / 目录未就绪)才用 title 解释原因。

## 活动面板（接入原生会话面板）

DSH 0.3.0 原生「会话面板」（`ui-session-panel`）已经提供环境、子智能体、共享任务、后台任务和电脑操作。本插件不再在顶部角钮处叠放独立抽屉，而是通过 `ctx.sessionPanelActivities.register(...)` 直接向原生会话面板补充两个独有分栏：

- **产物**（`yp-artifacts`）：本会话写入/修改/交付过的文件列表；
- **来源**（`yp-sources`）：模型读过/搜过的文件列表（`read`/`grep`/`glob` 等参数推导）。

两项均从会话日志实时推导（冷会话同样可见），点击条目直接通过 `dsh-resource://file/session/...` 在原生右侧栏打开预览。开关位于「工作台设置」页（`activityEnabled`，默认开）。

## 必应网页搜索(替代 DeepSeek 付费搜索)

开启「必应搜索」(工作台设置页)后，搜索使用工作台的 Chrome 打开 bing.com 获取网页结果，不调用付费搜索 API。浏览器保留登录态；**Microsoft Rewards 是否计分未经验证，不保证自动搜索获得积分**。

实现:注册一个 `WebSearchProvider`(id `bing`),`cordis.patch.yml` 里 `web` 行的 `searchProvider` 整键覆盖成它(补丁语义同子代理调优),关掉功能撤销插件自己的覆盖，恢复先前的用户配置或宿主默认值。结果从 `#b_results > li.b_algo` 解析,必应的跳转包装链接(`/ck/a?...&u=a1<base64url>`)解开成真实 URL。每次搜索开一个静默标签页、提取完即关;结果区偶发渲染不到位就 reload 重试一次再判空。

注意:①登录态存在 `$DSH_HOME/ypuddin-browser` 这个持久 profile 里,登一次长期有效;②必应偶尔会弹真人验证(异常访问拦截),在「浏览器」分页手动过一次就恢复;③这是网页抓取,必应改页面结构时提取可能失灵,到时候说一声我来适配。

## 工作台融入原生右侧栏(0.3.0+)

切换右侧标签或会话后，重新打开同一文件会回到原来的编辑标签，保留未保存的草稿。刷新页面后，编辑器从磁盘重新读取文件。关闭标签或刷新前请先保存。DSH 0.3.0-rc.4 的聊天模式仅开放网页搜索与抓取，浏览器工具开关只对支持该工具的预设生效。

DSH 0.3.0 的原生右侧栏（`ui-sidebar-right` + `ui-dockkit`）已原生提供文件树、多格式文档预览、真实 PTY 终端、Diff 审阅和子智能体会话。插件不再顶替顶栏角钮或弹出第二层右栏抽屉，而是通过原生 `ctx.sidebarRightTabs.register(...)` 和文档操作槽位将插件独有能力无缝接入：

- **无头浏览器**（`yp-browser`）：在原生右侧栏新建标签页打开多标签无头浏览器（带登录态持久化与智能体同源操控）；
- **Git 工作区**（`yp-git`）：提供暂存/取消暂存、着色 Unified Diff、仅提交已暂存以及最近 60 条提交历史 Diff，并与改动文件胶囊联动；
- **文档一键编辑**（`yp-editor`）：在原生文件预览工具栏（`sidebar.right.tab.document.actions`）注入「编辑」按钮，点击即可在右侧栏标签页内高亮编辑并原子保存（`Cmd/Ctrl+S`）。

关闭工作台功能即注销上述右侧栏扩展标签与按钮，原生右侧栏保持原样。

## 插件管理 / MCP 管理 / Skills 管理

三个独立功能，路由均只对本地/白名单层开放，功能关闭时一律 404。

**插件管理**——在原生「插件」管理页之外提供面向 `cordis.patch.yml` 直接子插件 id 的搜索、启停与 `pnpm add/remove` 管理入口。注意：启停针对的是**本地 id**（如 `tool-web`），不是 `include:` 全名。

**MCP 管理**——直接读写 DSH 0.3.0 原生 `mcp-manager` 设置命名空间（`servers.<name>`），并与原生 `ctx.mcpManager` 运行时状态实时同步：支持增删 `stdio` / `streamable-http` 服务器、启停开关（`enabled`）、按需加载模式（`eager` / `on-demand`）与单服重启（`restart`）。若检测到旧版 `cordis.patch.yml` 中的 `yp-mcp-*` 条目，面板提供一键迁移至原生配置。

**Skills 管理**——管理 `~/.agents/skills`:上传单文件技能(`.md`,frontmatter 必须带 `name` + `description`)或**目录包**(顶层必须有 `SKILL.md`,可携资源文件);也可删除。包内路径逐段白名单校验(拒绝绝对路径、`.`/`..`、越界解析),单次上传上限 16MB。删除按技能名整目录移除,名称同样过白名单。

## Git 工具

当前会话的工作区是 git 仓库时,输入框上方出现一张**分支卡片**(压在对话卡片顶端的搁板样式):

- 卡面:项目名 + 当前分支 + ↑↓(领先/落后上游,无上游时显示短 SHA)+ 改动数 + **提交**按钮 + **推送**按钮(有待推送时显示 ↑N);
- 菜单:本地/远程分支列表(点击切换,永不 `-f`,有未提交改动时由 git 自己拒绝并展示原因)、「查看 Git 图谱」入口、持久化的最近错误栏;列表按最近提交排序、本地/远程各最多 100 条(超出显示省略提示),超过 12 条时顶部出现筛选框,菜单窗口固定高度内滚动;
- **Git 图谱**:整仓分支泳道图——单条连续 SVG(无逐行接缝)、主干固定蓝色、first-parent 恒走自己泳道(不跳道)、合并行淡化、`--topo-order` 分页(200/页无限滚动),大仓库也能顺着时间线找变更;
- 提交 = `git add -A` + `git commit -m <消息>`;推送 = 有上游直接 `push`,无上游 `push -u origin <分支>`(60s 超时)。

**安全边界**:浏览器使用 `sessionId`，**工作目录由宿主自行解析**，跟随 0.2.1 的会话目录变化；客户端携带的目录仅用于核对是否过时，不能指定操作根目录。所有 git 均为 argv 直启(无 shell),分支名严格校验(拒绝首连字符、`..`、`@{`、`.lock`),提交消息作为单个 argv 传递(≤2000 字符),`GIT_TERMINAL_PROMPT=0` 杜绝凭据挂起。

## 会话归档(已退役)

0.91.0 删除。DSH 0.1.6 自带了「已归档会话」设置页(`ui-settings-unarchive-sessions`:按工作区 / 最近活动列出、可搜索、逐行取消归档),覆盖了这页当初要补的洞——本功能靠结构化探测注册表内部状态实现释放,每次升级都有断掉的风险,用户也反馈问题不少,故按统计行 / chat-nav 的先例退役而不重写。"删除并回收磁盘"以「原生功能优化 → 已归档会话可删除」的形式回来了(0.93.0,补在原生页的行里,见上)。旧配置里的 `archivedEnabled` 键会被 schema 丢弃,不报错。

## 文件工作台

对标 [`DSH-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) 的右缘工作台,五个页面一个抽屉(拉手「工作台」,宽度 320–980px 可拖、开合与宽度记忆,跟随**当前会话及其工作目录**；目录一律由宿主解析，与 Git 工具同一安全契约)。切换目录时保留原目录的未保存缓冲，旧文件的保存请求不会写入新目录的同名文件。UI 采用 better-sidebar 同款设计语言:顶部扁平标签条(活动填充 + 细分隔线)、28px 圆形图标钮、34px 行高文件树、圆角悬停行、沙箱状态线,全部配色走 DSH 原生 `--dsw-alias-*` 交互/状态令牌,深浅色同等可读。

### 文件

- **文件树**:懒加载展开、目录优先、扩展名**类型徽章**(TS/JS/MD/IMG/PDF/AV…按家族着色)、文件行显示大小(悬停含修改时间)、隐藏文件淡显、软链接按目标类型展示(失效标红)、单层 500 项上限;
- **多标签**:打开的文件排成标签条(脏点 • / 中键或 × 关闭),每会话记忆并恢复;
- **搜索**:同一个搜索框切「文件名 / 内容」——文件名=全树广度优先(跳过 `.git`/`node_modules` 与软链接目录,三重封顶);**内容**=逐文件扫描(≤512KB/文件、NUL 二进制跳过、行摘录),点结果直接打开并**跳到那一行**;
- **编辑器**:零依赖语法高亮(js/ts/py/rust/go/c 系/sh/json/yaml/css/html/md,>200KB 自动降级)、**行号**、`Cmd/Ctrl+F` 查找条(计数/上下跳)、**Ln:Col** 指示、Enter 自动缩进、括号引号自动闭合、Tab 缩进、`Cmd/Ctrl+S` 原子保存、脏标记 + 离开确认;严格 UTF-8 判定,1MB 上限；保存保留原文件权限，符号链接须打开目标文件后保存;
- **预览**:Markdown 编辑/预览切换(转义优先渲染,原文 HTML 显示为文本、链接仅 http(s)、图片不发请求;含 **Mermaid 图表**——遇 ```mermaid 围栏按需加载 mermaid 库[3.5MB 不进主 bundle,从插件 node_modules 运行时直供],`securityLevel:strict` + SVG 二次清洗去 script/foreignObject/on*,主题跟随深浅色);HTML 沙箱 iframe 预览(不透明源 + `sandbox allow-scripts` CSP);图片(棋盘格底)、**PDF**(浏览器原生查看器)、**视频/音频**(Range 206 流式,可拖进度条);
- **上传 / 下载**:文件上传(按钮或拖拽进树,拖到目录行=进该目录)+ **整个文件夹上传**(`webkitdirectory`,保留目录结构、自动建父目录),单文件 20MB、冲突先问再覆盖;任意文件原样流式下载;
- **右键 / ⋯ 菜单**:`@ 引用到输入框`、复制相对/绝对路径、下载、在此新建/上传、行内重命名、移动(输入新路径跨目录)、删除(菜单内二次确认,目录显式递归);
- **边界**:相对路径逐段校验 + 规范化前缀双保险;包含性为词法级(工作区内软链接可指向区外,与 better-sidebar 信任模型一致,路由整体在本地/白名单信任层之后)。

### Git(工作树 + 历史)

分支卡片(Git 工具功能)之外的工作树面板,顶部「工作树 / 历史」切换:
- **工作树**:**已暂存 / 更改 / 未跟踪**三段列表(逐文件或一键 +/−),点文件看**着色 unified diff**(新增绿/删除红/hunk 蓝,未跟踪文件 diff 对 /dev/null),放弃改动两步确认(未跟踪文件不受 discard 影响,删除走文件树),提交框**只提交已暂存**(`commitStaged`,区别于分支卡片的 `add -A` 便捷提交);
- **历史**:最近 60 条提交(短 sha/作者/时间/引用),点任一条进**该提交的着色 diff**(`git show --stat --patch`,sha 严格 hex 校验后走 `--`)。

### 浏览器

**多标签**内嵌浏览器:地址栏(仅 http/https,`javascript:`/`data:`/`file:` 拒绝)、面板级后退/前进/刷新、↗ 系统浏览器打开。

工作台使用独立的无头 Chrome/Edge，通过画面流和输入事件交互。登录态位于当前 `DSH_HOME` 下的浏览器 profile；页面在目标站的真实来源运行。密码、一次性验证码字段的值不会进入智能体文本快照。

工作台与画中画的画面和活动事件共用一条连接。DSH 标签切到后台时暂停这些订阅，切回时恢复当前画面，避免多个标签或窗口长期占用 HTTP 连接而拖慢导航、刷新和输入。

智能体按会话使用独立标签页；同一会话的操作串行执行。快照编号在更新后失效，取消工具调用后不再发送后续输入。已发出的点击或请求不能撤回。浏览器登录态仍为同一用户共享，各标签页并非独立账号沙箱。

兼容旧版的 HTML 代理接口保留响应级 `sandbox allow-scripts`，包括直接打开代理 URL，也不会取得 DSH 同源权限。

### 活动面板中的进程

点击进程行会打开工作台终端页中的对应后台任务输出，携带当前会话和 job ID，使用原生非消费式读取，不抢走模型的读取游标，也不新建 shell。任务已退出或宿主重启后，显示该会话保存的历史记录，并注明其可能不包含完整输出。

### 终端

**真 PTY 交互终端**(xterm 渲染,内联进 bundle;零原生依赖——宿主用系统 python3 的 `pty.fork` 起你的登录 shell,颜色/交互程序/提示符主题全都真实)。多终端标签、+ 新建、× 关闭;shell 工作目录=当前会话工作区;输出走 SSE(断线重连回放最近 256KB),输入按帧合并;**面板拖宽/切换回来自动重排尺寸**(xterm FitAddon + fd3 控制管道 `TIOCSWINSZ`+`SIGWINCH`,不需要 node-pty)。

**shell 由宿主决定、进程由宿主持有**(0.92.0,对齐 0.1.6 原生终端侧栏的三件事):「+ 新终端」点开是宿主已安装 shell 的选单(`GET ?op=shells` = `/etc/shells` ∩ 可执行,`$SHELL` 排第一;`create` 只接受这份名单里的路径,浏览器给不出的字串到不了 `exec`);**双击页签改名**(`PUT rename`,名字存宿主侧);**关掉工作台或刷新页面只是断开观看,shell 照跑**——下次打开终端页先 `GET ?op=list` 把还活着的 shell 全部接回(环形缓冲回放屏幕、名字照旧),只有页签上的 × 才结束进程。默认页签名 = shell 名 + 序号(`zsh 1` / `bash 1`)。

**Nerd Font 提示符图标**(powerlevel10k 之类的  分支 /  三角分隔):字体栈优先用浏览器本机已装的 Nerd Font(MesloLGS NF / JetBrainsMono NF 等按名回落),没有就通过 `@font-face` 从**宿主机直供**其安装的 `MesloLGS NF`(`GET ?op=font`,固定候选路径、无浏览器输入进文件系统)——远程浏览器(手机等)也能渲染出真图标而不是空方框;开终端前会等字体就绪(封顶 2.5s)再让 xterm 量格宽,宿主一个 Nerd Font 都没有时按普通等宽字体降级。**限制**:仅 macOS/Linux 宿主;DSH 退出时所有终端随之结束。

> 仍然不做的:Office 三件套预览、拖拽分栏/底部双工作台。需要它们直接装 better-sidebar,与本插件可共存。

## 宠物

全身立绘桌宠,住在页面右下角(可拖动,位置记忆),动作实时跟随**当前会话**的状态:

| 状态 | 触发 |
| --- | --- |
| `idle` | 待机 |
| `thinking` | agent 推理中(无工具在跑) |
| `tool`(细分 `tool-read/edit/run/web/agent`) | 工具执行中;`answering`(输出回复)也复用此动作 |
| `waiting` | 有待你批准/回答的交互 |
| `happy` | 任务完成后 2.5 秒 |
| `error` | agent 报错后 8 秒 |
| `sleeping` | 无会话活动 5 分钟 |
| `faint` / `full` | 断连(画面变灰)/ 上下文 ≥85%(无专属素材,回落 idle) |

状态切换为**帧边界硬切**(≤42ms 响应,统一画布保证零跳位);工具调用间隙有 1.5s 防抖,不会在工位和思考之间来回横跳。悬停有文字提示;点击预留了 `touch` 反应钩子(放入素材即激活)。

**状态信号从哪来**(`src/client/activity.ts`,宠物与主题的轮次状态条共用一份推导):DSH 0.1.5 把助手流内嵌进 `assistant/attempt` 后,`SessionSnapshot` 瘦成了 running / queue / openState / lastAgentError,原先读的 `partial.blocks`(思考 vs 出字)、`runningCalls`(在跑的工具)、`pending`(审批 / 提问等待)都不在快照上了——0.83.0 之前的宠物在 0.1.5 上整轮都是"思考"。现在:思考 / 出字与工具调用读 `ctx.uiConversation.binding(id).target('chat')` 的 `legacy.partial` / `legacy.runningCalls`(官方留给 StatsPills 的兼容投影,流式期间逐块更新),当前会话读 `ctx.uiSession.adapter.current`，等待读 `ctx.uiSession.sessionStatus` 的 `pendingInteraction`。

**素材协议**(`<profile>/pet-assets/`,丢文件 + 刷新页面即热换,无需重建插件):

```
pet-assets/
  anim.json            # {"fps": 24},2–30
  idle/loop/000.webp…  # 每状态一个文件夹,帧文件 png/apng/gif/webp
  happy/
    start/…            # 可选:进入时播一次
    loop/…             # 循环(状态文件夹下的裸文件也算 loop)
    end/…              # 可选:离开时播一次
```

- 文件夹名 = 状态名(上表);缺素材的状态回落到 `idle`;
- VPet 三段语法:`start` 一次 → `loop` 循环 → 离开播 `end`;
- 帧名按自然序排序;路径逐段白名单(≤3 段、无 `..`);
- 清单接口每次请求实时扫描,挂件在页面加载时拉取——**换素材后刷新页面**;
- 「宠物设置」页可调大小(120–600px)、不透明度、一键归位右下角。窗口空间不足时缩小显示，保留设定大小；恢复位置和拖动结束后会避开输入框及 Git 工具栏。

素材生产建议:**纯绿底竖版视频**(720×1280、24fps、5–8 秒,循环动作首尾姿势接近),色键/去绿边/循环接缝/统一画布由维护者的处理管线完成。

---

## 路由与信任层级

插件的所有 HTTP 路由(`/ypuddin/*`)共享同一套请求分级:**本地**(回环 `Host`)/**白名单远程**(远程访问放行的客户端)/**拒绝**(其余一切,含伪造 `Host` 的请求)。管理类路由(插件/MCP/Skills/Git/宠物素材)对前两层开放,远程访问自身的控制只对本地层开放;对应功能关闭时路由一律 404。

## 开发

```sh
pnpm install
pnpm bundle       # tsdown:lib/index.mjs(Host,ESM)+ lib/client.js(Client,CJS,minified)
```

- 源码一功能一文件:`src/<feature>.ts`(Host)与 `src/client/<feature>*.ts`(Client);
- Client 打包为 `window.__ModuleLoader__.load` 工厂形态,react-dom 内联并钉死 `NODE_ENV=production`;
- 代码更新由宿主的插件热更新机制处理，Host 与 Client 需使用同一次构建；无法热更新时按宿主提示重启 DSH。

## License

MIT
