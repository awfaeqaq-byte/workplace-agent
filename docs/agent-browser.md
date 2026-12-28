# 浏览器工作区的读取、操作与接管

[DeskBrowser](../server/agent/browser.ts) 只接收外层创建的独立 Playwright BrowserContext。外层决定页面允许访问哪些站点、是否准许某项操作、谁正在接管，以及何时回收浏览器。这里不连接用户的日常浏览器或资料目录。

## 对照来源与实际接入

沿用[原复用记录](reuse.md)中的固定提交。Orca 代码和改造部分保留 [MIT 许可及 Lovecast Inc. 版权声明](../server/upstream/orca/LICENSE)。

| 来源 | 本项目采用的实现 | 调整与取舍 |
|---|---|---|
| Orca [DOM 补查探针](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/browser/agent-browser/observation/agent-browser-snapshot-dom-fallback-script.ts) | [browser-probe.mjs](../server/upstream/orca/browser-probe.mjs) 将上游模板中的函数体转为预先写定的函数，保留 1500 个元素的遍历上限、可见性检查、图标菜单、无 href 锚点与唯一定位 | 只查看当前页面，不接受外部选择器。补查最多返回 24 个候选，移除从隐藏文本生成标签的回退。 |
| Orca [候选选择器检查](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/browser/agent-browser/observation/agent-browser-snapshot-dom-fallback.ts)、[文本裁剪](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/shared/text/surrogate-safe-text-slice.ts) | [browser.ts](../server/upstream/orca/browser.ts) 摘用 isSafeSuggestedSelector、clipAtWord 等纯函数 | 选择器只供服务内部绑定元素。模型只收到编号，不能指定 CSS、脚本或浏览器调试命令。 |
| Orca [外部 Chromium 快照](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/orcad/browser-providers/chromium/external-chromium-snapshot-fallback.ts) 和 [密码处理](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/orcad/browser-providers/chromium/external-chromium-password-mask.ts) | 复用 sameCapturedTab，前后核对同一 Page、主文档代次和地址，变动后最多再取一次。真实元素来自已安装的 Playwright 1.66.1 的 ariaSnapshotJSON 和 getByRef | 省去 Electron、CLI 守护进程和整棵文本树的行级打码。仅从树中取控件类型、名称和引用。另读可见正文，排除输入值、文本区和可编辑正文。 |
| Orca [动作完成后的等待](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/browser/agent-browser/observation/agent-browser-action-effects.ts)、[DOM 静稳探针](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/browser/agent-browser/observation/agent-browser-dom-quiet.ts) | 直接适配 MutationObserver 计时逻辑，动作后等待页面短暂稳定，新标签出现时重新核对 | 采用 145 毫秒无变化、750 毫秒封顶的页面探针。长轮询站点无需等到全部网络请求停止。 |
| nanoMuse [BrowserAction](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/android/src/android/app/src/main/java/com/openminis/app/browser/BrowserAction.kt) | 对照页面操作跟随当前标签、打开新页时切换、需要本人输入时交回控制的行为 | 只参考交互约束。没有复制 GPL 代码，也没有引入脚本执行、读取 Cookie 或自定义请求的模型工具。 |

## 交互与边界

前端 [Workspace.tsx](../src/Workspace.tsx) 适配 Orca 的 `mapRemoteBrowserClientPoint` 与 `getWheelScrollDeltaY`，按画面实际尺寸换算点击和滚动，并将坐标限制在画幅内。模型将点击或填写控件时，服务端从 Playwright 当前绑定的真实元素取得位置，在对应画面帧附上短暂的高亮提示。用户主动点「接管」暂停，点「交还管家」恢复。

- 模型每次读取一张新快照。控件以 `[1] textbox 搜索网页` 等格式列出，之后是单独的正文区。每次最多 32 个可操作项和约 2400 个正文字符，长页面需要滚动。编号按此次浏览器生命周期递增。切页、导航、人工输入或重新读取后，旧编号失效。
- 控件填写和回车提交分开执行。调用方先用 `describe` 取得控件名称、类型、链接、表单目的地和附近文字，决定是否要交给本人。调用时再次核对真实元素、当前表单和页面代次。自动操作有中止信号，等待点击时被取消不会排队重试。已经交给网页的操作无法靠中止撤回。
- 起始导航与人工输入网址均通过外层地址校验。点击、重定向、弹窗和资源请求仍须遵守外层的网络策略。页面对话框默认取消。人工接管支持坐标、拖动、滚动、输入、有限按键、前进后退和标签页管理，展示当前页 JPEG 帧。独立上下文屏蔽常用文件选择和剪贴板接口。
- 下载从 Playwright 的可读流逐块计数。大于 8 MiB 的内容丢弃，合格字节只交给外层工作区保存，随后删除浏览器下载临时文件。最多同时处理三个下载。浏览器可能先在自身临时目录写入，临时磁盘配额由宿主隔离层负责。
- 若隔离环境禁用下载目录，页面已经触发的同源 Blob 与内嵌 data 链接仍可经过定额内存流交付。传输失败、地址失效或对象已被页面释放时显示失败，不重放 HTTP。跨系统 CDP 的网络附件须由传输代理交付，或让 Playwright 能读取远端临时下载。
- 内置的 DOM 读取函数是固定代码。页面正文、标签和文件名均属于不可信数据。此适配器无法判断网页是否诚实，也无法保证控件周边文本完整表达了交易后果。尤其是画布、自绘控件和未提供可访问名称的交互，请用人工接管。正文主要来自主文档，子帧内可访问的控件由 Playwright 提供。

## 换页、接管与中断

单独问「你能上网吗？」时，管家根据当前会话与资料来源在本机回答。普通对话无需为此新建浏览器、访问站点或调用模型。可浏览时，可以直接发「用百度搜机械臂报价」。带有具体任务的句子仍走正常的权限和任务判断。登录、验证及其他需要本人确认的步骤请接管独立浏览器。

| 遇到的情况 | 管家怎样处理 | 可以怎么继续 |
|---|---|---|
| 列表复用了原来的按钮，或内嵌表单刷新 | 读取时核对无障碍名称、控件和文档。自动输入前再次检查焦点，自动点击时核对原控件是否收到操作 | 重新读取，按新画面选择记录 |
| 操作等待超时或被停止 | 作废原编号，不自动补点。已经交给网站的操作可能生效 | 先核对页面和网站记录，再决定是否重试 |
| 浏览器标签崩溃 | 原文档、依据和控件作废。只有明确的刷新或打开请求才重新创建页面 | 刷新公开地址，或重新输入允许的地址。不会重放表单提交 |
| 画面已经变更 | 取消旧操作并提示核对。新画面会自动载入，未发送的同页文字仍留在输入框 | 核对目标后重新点选或发送。操作成功会清除该提示 |
| 切换身份或临时桌面到期 | 撤销控制权并关闭原会话。已保存的岗位文件仍按原身份隔离 | 用当前身份重新打开工作区。页面现场、登录和未完成操作不会跨身份恢复 |

接管窗口通过 `GET /v1/workspace/frame` 获得带有 `X-Nexus-Frame` 的 JPEG。界面把实际绘制画面的编号放进 `POST /v1/workspace/input` 的可选 `frame` 字段。按下指针和开始写文字时记住当时的编号，后来的画面不能替换它。旧版客户端仍可省略该字段，保留身份、控制权及服务端排队时的文档检查，但无法识别抵达服务端以前的画面延迟。

[画面核对](../server/agent/browser-frames.ts)仅在接管期间保留最近 24 张图的控件核对信息。点击、拖放与标签页操作超出窗口后须使用最近的画面。普通键入只检查文档和控制权，避免长文字因连续刷新失效。列表或表单局部更新时只核对点击位置及拖放终点，输入值不参与比对。自绘画布、内嵌网页内部和超出采集范围的控件只能依赖文档层面的检查。网站在输入送达后自行执行的脚本仍可能改变结果。

本轮另对照了 Orca `ca1d259f` 的 `cdp-ref-resolution.ts`、nanoMuse `4c70250` 的 `nanomuse/tools/browser.py` 和《AI Agents in Depth》中文版 PDF 第 183、277、293 页，重点核查页面身份、操作前后状态与取消后的清理。

## 独立回归

- `node --test test/agent-http.test.ts test/local-web-http.test.ts` 使用临时 PostgreSQL、独立 Chromium 与本机响应，覆盖接管排队、截图延迟、岗位切换和用户授权。
- `node test/workspace-ui.mjs` 让旧画面晚到，并在按下与松开指针之间刷新同一地址，检查旧点击和草稿都没有发送到新页面。
- macOS 或 Linux 上运行 `npm run build && node --test test/agent-frame-browser.mjs`，可用真实本机 HTTP 服务、临时数据库和两个独立的浏览器环境核对旧点击被拒、新画面直接重试成功、目标只访问一次且提示自动清除。测试页面完全由本机提供。

运行 `node --test test/agent-browser.test.ts`。测试启动独立无头进程和临时上下文，禁止外网，所有测试页面及附件由本地测试夹具提供。优先使用 Playwright 托管的 Chromium，其次使用 Chromium 兼容的已安装浏览器二进制，均不使用现有浏览器会话。覆盖输入值隔离、无 href 链接、框架内表单、手工操作、多标签、弹窗、JPEG、附件与 Blob、8 MiB 上限、导航失效和中止点击。测试不运行 Nexus 主服务或语言模型，不能替代 Linux 隔离容器与网络代理的联调。
