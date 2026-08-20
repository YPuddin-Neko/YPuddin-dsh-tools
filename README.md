# YPuddin DSH Tools

`@ypuddin-neko/ypuddin-dsh-tools` 是 DSH Web 面板的个人工具箱插件:**一张卡片,九个独立功能**,每个都在 **设置 → 插件 → YPuddin DSH Tools** 单独开关。开启的功能会在设置侧栏出现自己的页面;关掉即整体移除,互不影响。

| 功能 | 默认 | 一句话 |
| --- | --- | --- |
| 远程访问 | 关 | IP 白名单的局域网访问代理(无 TLS,白名单即信任边界) |
| 沙盒升级修复 | 开 | 修第三方模型在 full access 下工具调用反复报错(#468/#340) |
| 视觉功能 | 关 | 每模型视觉开关 + 全局视觉模型改道,文本模型也能"看图" |
| 原生功能优化 | 关 | 目录选择网页化(远端可用)+ 统计条加宽等修饰 |
| 插件管理 | 关 | 在面板里列出/启停/安装/卸载 DSH 插件 |
| MCP 管理 | 关 | 在面板里增删 MCP 服务器(stdio / streamable-http) |
| Skills 管理 | 关 | 上传/删除技能(单文件 `.md` 或带资源的目录包) |
| Git 工具 | 关 | 输入框上方的分支卡片(切分支/提交/推送)+ 分支泳道图谱 |
| 宠物 | 关 | 全身桌宠,动作跟随当前会话状态(VPet 式序列帧引擎) |

所有设置**即改即生效**,无需重启 DSH;只有安装/升级插件本身后需要重启一次(卡片会提示「重启 DSH 后生效」直到你重启)。

**兼容性**:需要 DSH `0.1.0-rc.7+`(设置卡片使用 rc.7 的 keyed `settings.plugin.item` 插槽契约)。

## 安装

```sh
# 已发布的包
dsh plugin --profile web add @ypuddin-neko/ypuddin-dsh-tools

# 或从源码目录本地安装
dsh plugin --profile web add /path/to/YPuddin-dsh-tools
```

装好后重启一次运行中的 DSH Web 进程,Host 与 Client 两半即加载完成。

---

## 远程访问

DSH 的 webserver 保持只绑 `127.0.0.1`,本插件**从不改绑它**。开启远程访问后,插件在 `0.0.0.0:<端口>` 起一个宿主侧 HTTP/WebSocket 反向代理:

- 只有源 IP 命中白名单(精确 IPv4/IPv6 或 CIDR,如 `192.168.1.0/24`)的连接才被接受,其余在 TCP accept 阶段直接销毁,面板一个字节都不外泄;
- 放行的请求转发到回环 webserver,HTTP / SSE / WebSocket 全通;
- 当请求的 `Host` 是本机自己的名字(回环、网卡 IP、主机名)时,代理把 `Host` 与 `Origin` 重写为回环再转发——DSH 把特权 `/api`(设置、模型发现、凭据)钉死在回环 `Host` 上,重写让白名单内的远程浏览器等价于本地浏览器;
- **防 DNS 重绑定不打折**:只重写"本机自己的名字",攻击者的域名原样转发,依然被 DSH 的 `/api` Host 栅栏拒绝;
- **非安全上下文补丁**:`http://<局域网 IP>` 不是浏览器 secure context,`crypto.randomUUID` 缺失会让所有 `/api` 调用挂掉;插件向 `index.html` 注入基于 `getRandomValues` 的 polyfill,局域网 HTTP 免 TLS 可用(在 localhost/HTTPS 下是 no-op);
- 失败关闭:白名单为空时即使开关打开也不起监听。

**谁能改什么**:远程访问的三项控制(启用/端口/白名单——"谁可以连进来")**只有坐在物理机前**才能修改,远程浏览器里渲染为只读;其余全部功能(以及 DSH 面板本身的模型、插件、工作区、会话)对白名单内的远程客户端完全开放。

**安全模型(分层、默认拒绝)**:

1. TCP accept 处的源 IP 白名单(本插件)——空名单谁也进不来,这是唯一的信任边界;
2. DSH 自身的 `/api` Host 栅栏(防 DNS 重绑定/跨站)——原样保留;
3. 访问控制本身只能在物理机上改。

白名单内的客户端被视为**等同本地**:能读写设置与凭据,和坐在机器前一样——这是有意的,因为进得来就已经能开会话跑命令,把配置藏在那条线下面毫无意义。**白名单不是身份认证,代理也不加 TLS**:只在可信局域网或 VPN 内使用;要更强的保护请在前面加带真实认证的 TLS 反代;永远不要把端口直接暴露到公网。

## 沙盒升级修复

DSH 在挂载了受限沙盒时会给 `bash` / `pwsh` / `write` / `edit` 四个工具登记 `sandbox_permissions` + `justification` 参数——但这个枚举是注册表全局的,不随会话当前模式收窄。在 `danger-full-access`(或审批 `never`)下没有"更宽"可言,于是模型发起的任何升级都会在工具执行前被拒:`not strictly wider` / `invalid justification`。较弱的第三方模型会投机地填这些字段 → 被拒 → 重试,造成重复工具调用和"full access 有时不干活"(DSH discussion #468 / #340)。

本功能**按会话**给这四个工具套一层影子,其 `parameters` 从会话真实的沙盒模式和审批策略实时投影:

- `danger-full-access` 或审批 `never` → 从 schema 里移除升级字段,模型根本看不到;
- `workspace-write`(审批 `ask`)→ `sandbox_permissions.enum` 收窄到唯一真正更宽的 `danger-full-access`;
- 执行期兜底:不可达的升级参数被剥掉、按现行策略执行,不再报错;合法可达的升级原样透传给 DSH 自己的审批弹窗。

复用 DSH 自己的 `WIDER_MODES` 阶梯,与 harness 保持一致;不修改任何 DSH 核心包。默认开启,关掉即恢复原生行为。

*思路致谢社区插件 [`dsh-sandbox-escalation-fix`](https://github.com/JUSTMONIKA2022/dsh-sandbox-escalation-fix)(MIT),此处为并入工具箱的精简适配。*

## 视觉功能

原生 DSH 没有模型图像能力的 UI:能不能收图读的是 `llm-pi-ai` 供应商配置(`providers.<id>.models[].input`),用户自加的模型默认纯文本,图片消息直接被拒。

开启后设置侧栏出现「视觉功能」页:

- **全局视觉模型**——为不能看图的模型代答图片轮次的兜底模型;
- **各模型视觉开关**——标记你配置的哪些模型真的具备视觉。

功能开启且设置了全局视觉模型时,所有 pi-ai 模型的 `input` 都会被写入 `image`(DSH 因此放行图片消息),同时一个 `llm/stream` 监听器把目标**未标记视觉**的带图请求改道到全局视觉模型——不支持的模型永远不会真的收到图。关闭功能会恢复本功能写过的每一个 `input`(原始声明有记录,不会污染)。内置 `deepseek-official` 供应商不参与列表与改道(DSH rc.8 起它原生支持多模态,图片直接发给它即可)。

## 原生功能优化

对 DSH 原生行为的替代与修饰集合(设置字段沿用 `uiOptimize`):

- **工作区目录选择网页化**:DSH 默认的目录选择是宿主机上的原生弹窗(macOS `osascript` / Linux zenity)——从远程浏览器点「添加工作区」时,弹窗出现在宿主机屏幕上,网页端只能干等。开启本功能后,组装换成上游自带的 **browse 选择器对**(页内目录浏览对话框 + `host.listDirectory`/`createDirectory` 文件系统原语,支持新建文件夹),本地与远端统一在网页里选目录。实现为 cordis.patch.yml 覆盖(上游注释背书的钉定方式:禁用 auto 选择器行、插入 browse 两行),关闭功能即撤销这些行、恢复原生弹窗。**装配级变更,开关后需重启一次 DSH。**
- **会话统计条加宽**:轮次/耗时/token 一行放得下。

后续零碎的原生行为优化会归进这里,不单独立功能。

## 插件管理 / MCP 管理 / Skills 管理

三个独立功能,共享同一套地基:读写 profile 的 `cordis.patch.yml`(yaml 文档级编辑,保注释),DSH 的 chokidar 监听会热加载改动,**无需重启**。三者的路由都只对本地/白名单层开放,功能关闭时一律 404。

**插件管理**——列出 patch 中 `include:` 的直接子插件(匿名哈希容器已过滤),160+ 条可搜索;启/停写入显式 `{id, disabled}` 行(能重新启用 base 里默认禁用的条目);安装/卸载走 `pnpm add/remove`。注意:启停针对的是**本地 id**(如 `tool-web`),不是 `include:` 全名。

**MCP 管理**——增删 MCP 服务器。transport 支持 `stdio`(command/args/env)与 `streamable-http`(url/headers);`serverName` 限 `[A-Za-z0-9_-]{1,32}`。所有条目以 `yp-mcp-` 前缀写入,**列表与删除只认自家前缀**,不碰你手写的其它 MCP 配置。

**Skills 管理**——管理 `~/.agents/skills`:上传单文件技能(`.md`,frontmatter 必须带 `name` + `description`)或**目录包**(顶层必须有 `SKILL.md`,可携资源文件);也可删除。包内路径逐段白名单校验(拒绝绝对路径、`.`/`..`、越界解析),单次上传上限 16MB。删除按技能名整目录移除,名称同样过白名单。

## Git 工具

当前会话的工作区是 git 仓库时,输入框上方出现一张**分支卡片**(压在对话卡片顶端的搁板样式):

- 卡面:项目名 + 当前分支 + ↑↓(领先/落后上游,无上游时显示短 SHA)+ 改动数 + **提交**按钮 + **推送**按钮(有待推送时显示 ↑N);
- 菜单:本地/远程分支列表(点击切换,永不 `-f`,有未提交改动时由 git 自己拒绝并展示原因)、「查看 Git 图谱」入口、持久化的最近错误栏;列表按最近提交排序、本地/远程各最多 100 条(超出显示省略提示),超过 12 条时顶部出现筛选框,菜单窗口固定高度内滚动;
- **Git 图谱**:整仓分支泳道图——单条连续 SVG(无逐行接缝)、主干固定蓝色、first-parent 恒走自己泳道(不跳道)、合并行淡化、`--topo-order` 分页(200/页无限滚动),大仓库也能顺着时间线找变更;
- 提交 = `git add -A` + `git commit -m <消息>`;推送 = 有上游直接 `push`,无上游 `push -u origin <分支>`(60s 超时)。

**安全边界**:浏览器只发送 `sessionId`,**工作区路径由宿主自行解析**(sessions store → agents 注册表 → 会话持久化元数据),浏览器永远无法指名路径;所有 git 均为 argv 直启(无 shell),分支名严格校验(拒绝首连字符、`..`、`@{`、`.lock`),提交消息作为单个 argv 传递(≤2000 字符),`GIT_TERMINAL_PROMPT=0` 杜绝凭据挂起。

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
- 「宠物设置」页可调大小(120–600px)、不透明度、一键归位右下角。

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
- Host 每次请求从磁盘读 bundle(`cache-control: no-cache`):纯 Client 改动 `pnpm bundle` + 刷新页面即生效,Host 改动才需要重启 DSH。

## License

MIT
