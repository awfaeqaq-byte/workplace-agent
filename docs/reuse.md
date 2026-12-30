# Nexus 复用记录

## 个人助理主线

- [DeepSeek Harness 的近期消息裁剪](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/compaction/compaction-basic/src/recent-messages.ts)和[待办提醒](https://github.com/deepseek-ai/deepseek-harness/blob/feb0b027014cd3d3c504d49cf7a127e13a7af076/packages/todo/tool-todo/src/reminder.ts)中的首尾节选、倒序取整条消息和保留首项规则，改编为 [checkpoint.ts](../server/upstream/deepseek/checkpoint.ts)。保留该仓库的 [MIT 许可](../server/upstream/deepseek/HARNESS-LICENSE)。本项目以动作与回执为一对，按 UTF-16 长度计费，裁剪前先检查权限。没有接入模型摘要、外部文件归档或上游执行器。
- [OpenClaw 的最大边际相关性排序](https://github.com/openclaw/openclaw/blob/98f64c19afafd0109981e9721f9fc7ebae22d095/extensions/memory-core/src/memory/mmr.ts)移植到 [mmr.ts](../server/upstream/openclaw/mmr.ts)。保留 [MIT 许可](../server/upstream/openclaw/LICENSE)。复用相关度归一化、逐次选择和相似度惩罚，改用中文相邻双字和 Jaccard 相似度。上限为四条。记忆的来源、确认、同类偏好更新和到期由[本地收件箱](../server/companion/derive.ts)管理，未接入向量库或第三方记忆服务。

- [DeepSeek Super Agent 原型](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core) 的阶段优先级、待人处理事项的建立和撤回规则改编为 [coordination.ts](../server/upstream/deepseek/coordination.ts)，保留 [MIT 许可](../server/upstream/deepseek/LICENSE)。工作台用自己的 PostgreSQL 事务、动作工具和本人回执。没有引入上游的代码执行环境。
- [OpenClaw 会话路由](https://github.com/openclaw/openclaw/blob/98f64c19afafd0109981e9721f9fc7ebae22d095/src/routing/session-key.ts) 的账号、通道、对端与线程分区改编为 [session.ts](../server/upstream/openclaw/session.ts)，保留 [MIT 许可](../server/upstream/openclaw/LICENSE)。[委托绑定](../server/agency/coordination.ts) 再纳入登录、资料与模型配置版本。访问权限由工作台验证，会话键只负责分区。
- [新入口](super-agent.md) 中的计划与证据协议、审阅、结构化台账计算、持久化适配和前端由本项目实现。下文保留较早的复用历史。

## v0.14 历史记录

依据用户提供的《Nexus-Implementation-v0.14.html》O3a、O5a 和 H、R 两组对照。交付优先使用原稿能独立运行的函数、开源项目的实现和成熟基础设施。本文区分直接使用、改造、参考机制三类。浏览器左下角「演示指南 → 架构对照」可跳到对应场景。

## 从原稿直接取得的部分

收到的 HTML 包含演示脚本、标识、成本页及说明。O5a 所列的独立联调源码包未随文件提供，本机同名工程也未找到对应版本。当前服务、命令行入口和测试在此工作目录重新集成。文稿提到的 102 项检查属于原工程，当前测试单独统计。

|出处|保留内容|接入位置|
|---|---|---|
|第一个内联脚本 L105–236|会议发言筛选、提取、复核和会议状态，132 行|[原函数](../server/reference/meeting.mjs) → [授权、换版和归档](../server/flows/meeting.ts)|
|L344–483|星核统计、比较组、展会跟踪，140 行|[原函数](../server/reference/market.mjs) → [经营分析](../server/flows/market.ts)|
|L550–627|报价登记、复查、价格决策，78 行|[原函数](../server/reference/pricing.mjs) → [运价核算](../server/flows/pricing.ts)|
|A2a L693–735|9 组时间、事件标签、OA 回答和提示|[采购适配](../server/flows/supply.ts)，库存、授权和回执按当前事件计算|
|J6 下载项|原内嵌 HTML 解码后逐字节保留|[成本页](../public/Nexus-Cost.html)，运行中访问 [本机成本页](http://127.0.0.1:4321/Nexus-Cost.html)|
|原稿标识|10 个矩形的填色、旋转及几何属性|[Nexus 标识](../public/nexus.svg)，[工厂插画](../public/plant.svg) 为本次绘制|

前三段合计 350 行，仅加文件注释及模块导出。校验工具把附件当作数据读取，不执行附件中的脚本。原稿 SHA-256 为 `29414cc2257afb5b90a8e0c3feb5de30e24171c96b04738271a81f6777a1ab04`。在项目根目录执行下列命令可复查，参数指向原文件。

```powershell
node scripts/check-reference.mjs "完整路径\Nexus-Implementation-v0.14.html"
```

## 四组有源码对照的上游项目

- [Orca](https://github.com/stablyai/orca/tree/315b321db2af8bf26c64c1b16fc60ebf19a47392) 的 [运行历史](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-background-run-history.ts)、[建议状态](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-look-around-state.ts)、[建议字段](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/shared/bots/bot-look-around.ts) 保留相应纯函数，调整类型、导入和本地工具范围，去掉桌面应用依赖。见 [对应目录及 MIT 许可](../server/upstream/orca/) 和 [逐行核对记录](audit-integration.md)。
- [OpenClaw](https://github.com/openclaw/openclaw/blob/98f64c19afafd0109981e9721f9fc7ebae22d095/src/cron/default-proactive-job.ts) 的定时岗位任务改造成按委托开关的本地任务，保留周期起点、所有者及私有投递范围。见 [计划对象和时段判重](../server/upstream/openclaw/schedule.ts) 与 [MIT 许可](../server/upstream/openclaw/LICENSE)。
- [Hermes Proactive Radar](https://github.com/Naroh091/hermes-proactive-radar/blob/f045ed4bca412f6113b0e2be50aae360345af8df/radar/pipeline/process.py#L658-L700) 是第三方项目。把到期重查和工具限制改写为 [TypeScript 适配器](../server/upstream/radar/review.ts)，只开放本地只读与私稿动作。附 [MIT 许可](../server/upstream/radar/LICENSE)。
- [nanoMuse](https://github.com/nano-muse/nanoMuse/tree/85b5b789224bc308ec37446fdecffdcc2afab07e) 按下表对照观察、意图、引用及主题发现。此版本为 GPL 项目。这里只将行为与岗位需求逐项核对，用独立的本地实现验证差异，未打包上游源码或运行其外部服务。

### 云电脑如何读取当前网页

- **直接复用 Orca**　[上游无障碍树遍历](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/browser/cdp/snapshots/snapshot-ax-tree-walk.ts) 对应 [本地文件](../server/upstream/orca/snapshot-ax-tree-walk.ts)，保留 [MIT 许可](../server/upstream/orca/LICENSE)。[观察器](../server/desktop/observe.ts) 在当前画面的 Chrome 标签页取快照，将 Orca 的链接编号按浏览器内部节点标识与当前可见元素配对。
- **参考 nanoMuse**　参照 [浏览器工具](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/tools/browser.py) 的读取、按编号操作、再次读取流程。Nexus 仍使用同一个本机浏览器，沿用自己的输入接管、单次操作票据与身份检查。
- **Nexus 实现**　[对话分流](../src/desktop-navigation.ts) 在发送时绑定当前画面。明确标题在本机匹配，语义选择由 [Codex 协助](../server/desktop/assist.ts) 通过结构化输出指定一个候选编号或放弃。原页面、可见性、目标和权限在跳转前重新检查。结果依据实际新页面另行生成。模型没有通用鼠标、脚本或任意网址工具。见 [端到端测试](../test/desktop-dialogue.mjs)。

## 14 组设计对照

|设计|参考或复用点|本版落实与可验证的差异|
|---|---|---|
|H1|[nanoMuse 首次观察](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/server/public_watches.py#L168-L216)|[公告筛选](../server/samples.ts) 首次回看 7 天，排除超期、招聘和未授权客户。名册迟到后重新匹配同版公告。|
|H2|[nanoMuse 关注发现](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/server/watch_discovery.py#L179-L221)|[意图识别](../server/flows/memory.ts) 使用有限句式。转述、兴趣不启动跟踪。明确委托绑定当前主体与本周五，换样例、停止或超期失效。|
|H3|[nanoMuse 资源引用](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/harness/dsh-nanomuse/src/context-resource.ts#L165-L196)|[调查函数](../server/harness.ts) 和 [写前重验](../server/runner.ts) 核实编号、行、版本、完整原句，再要求主体、产线、品名和物料相符。|
|H5|[Orca 整理建议](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-memory-tidy-up-ops-prompt.ts#L43-L72)|[偏好合并](../server/flows/memory.ts) 将提案与提交拆开。本人改时或来源撤回时旧提案丢弃。|
|H6|[Orca 建议去重](../server/upstream/orca/suggestions.ts)|原状态机实际执行巡检、提出、忽略、过期、再次巡检。30 天抑制与已登记销售复查分别保存。|
|H8|[nanoMuse 数据源](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/server/public_sources.py#L193-L243)|[商机发现](../server/flows/discovery.ts) 对合成商机去重、核对集中度及外查许可。外查返回本地固定材料。|
|R1|[Orca 只读巡检](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-look-around-policy.ts#L276-L314) 与 OpenClaw|首次登记启用本人任务，同一时段不重跑。只读门 [support.ts](../server/upstream/orca/support.ts) 与私稿许可分开。使用演示时钟。|
|R2|[Radar 到期任务](../server/upstream/radar/review.ts)|[Worker](../server/runner.ts) 既消费回调也消费到期时间。两者同时出现合并为一轮。提前送来错误询价仍保留九点复查。|
|R3|[Persistent Agent](https://github.com/langchain-samples/Persistent-Agent/blob/main/docs/architecture.md)|[PostgreSQL 数据结构](../server/schema.sql) 把进度、偏好、草稿和证据分开。两个本地进程使用行锁和限期领取号，事务提交前再次验证。|
|R4|[Orca 权限边界](https://orca.dev/docs/bots/security)|[接入层](../server/api.ts)、[进度问答](../server/progress.ts) 和 [工作区](../server/store.ts) 按演示会话与角色返回。销售进度问答中主管及总监仅有合成汇总。可选身份为测试开关。|
|R5|[ego(lite) 工作空间](https://lite.ego.app/document/en/docs/space) · [Orca 与 nanoMuse 的浏览器对照](agent-browser.md)|[投标跟踪](../server/flows/bid.ts) 保留合成接管演练。[电脑模式](agent-workspace.md) 接入本机真实 Chromium、独立终端和临时文件。Orca 的网页探针、快照校验和坐标换算经过适配，nanoMuse 用于对照标签、操作和接管方式。|
|R6|[Magpie 路由](https://usemagpie.ai/docs/zh/start)|[路由演练](../server/flows/evaluation.ts) 先筛资料类型、用途、在线状态，再择成本。本机可选模型用 [Mastra 适配](../server/eval/local.ts)，只允许回环地址。|
|R8|[事务发件箱](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)|[状态保存](../server/flows.ts) 把动作记录与业务状态在一笔事务写入。投标、询价按动作编号对账，未知结果禁止盲重试。没有外部投递器。|
|R9|[Attendee 转写事件](https://github.com/attendee-labs/attendee/blob/main/docs/webhooks.md#payload-for-transcriptupdate-trigger)|[交期评审](../server/flows/meeting.ts) 分别验证入会、转写使用、合同查阅和意见披露，按分段编号去重。合成事件不录音、不入会。|

## 共用基础设施

- Fastify、Zod、React、Vite、Lucide 和 pg 使用锁定依赖。后端由 Node.js 24 运行，直接调用 `@embedded-postgres/windows-x64` 提供的 PostgreSQL 二进制，按目录独立初始化，不安装系统服务。
- [Node.js 许可](licenses/Node-LICENSE.txt) 与 [PostgreSQL 许可](licenses/PostgreSQL-COPYRIGHT.txt) 随离线包提供。第三方模块保留各自许可。模型权重与推理引擎独立于 Windows 演示包。
- 企业账号、私有数据、正式审批、SMTP 与平台回执都没有接入。私有数据的保密边界是本次合成演练的授权约束，不能用可切换的演示身份保护真实材料。没有进行多机容灾或业务收益验收。
