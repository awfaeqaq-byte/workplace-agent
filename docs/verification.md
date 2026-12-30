# 技术方案与版本验收

本页按 v0.18 的 Harness、Runtime、企业场景应用三方分工组织。参照代码用于解释实现来源，本工程用自己的数据、进程和浏览器验证。验收范围见 [条目表](acceptance.md)，版本为 0.15.0-rc.2。

## 从故障反查代码和测试

参考版本为 Orca `ca1d259`、nanoMuse `4c70250` 和李博杰《深入理解 AI Agent》v3.0。两列上游链接指向各自处理相近问题的源码。业务判断、界面行为和重试次数由 Nexus 定义。

| 想验证的行为 | Orca | nanoMuse | Nexus 实现和复现 | 教材章节 |
|---|---|---|---|---|
| 模型没按格式答，能否继续对话 | [文本请求][o-text] | [推理执行][m-run] | [选取资料](../server/chat/assistant.ts)与[云电脑首轮](../server/desktop/choice.ts)分别处理格式错误。[回放](../test/desktop-format-recovery.test.ts)核实取消后不会再次发送 | 4.2.2、5.1.5 |
| 问「为什么」时沿用哪条记忆 | [回合记忆][o-memory] | [上下文构造][m-context] | [召回](../server/companion/chat.ts)核对上一轮模型和原始引用。用[两个相近的编号](../test/recall-context.test.ts)检查是否串用 | 2.7、3.1 |
| 页面重排以后怎么办 | [页面观察][o-ax] | [浏览工具][m-browser] | [执行循环](../server/desktop/agent-browser.ts)重新读同一页，再由模型选链接。[变更目标](../test/deskloop-recovery.test.ts)后不沿用旧编号 | 6.4.1–6.4.3 |
| 接管时先滚动再点击 | [输入队列][o-input] | [浏览器画面][m-view] | [屏幕](../src/DesktopScreen.tsx)按顺序传递输入。用[延迟回执](../test/screenui-interactions.mjs)检查旧画面和排队输入 | 6.2.10、6.4 |
| 收到的任务和承诺会不会丢 | [活跃事项][o-active] | [目标跟进][m-goal] | [主页](../src/home-progress.ts)按原记录合并摘要，按实际时间展开排期。[同一职责多个到期日](../test/home-progress.test.ts)都要可查 | 6.2.10 |
| 约定到期但没有取到证据 | [巡检失败处理][o-retry] | [目标核验][m-eval] | [补查](../server/live/review-recovery.ts)分开记录每项约定。用[租约回放](../test/watch-follow-lease.test.ts)核对暂停、恢复和换源 | 5.1.5、6.2.10 |
| 断线后旧通知会不会覆盖新数据 | [工作区变更][o-events] | [会话状态][m-store] | [事件订阅](../server/runtime/events.ts)要求重连先核实身份。[断线测试](../test/runtime-event-recovery.test.ts)检查重连和单个连接故障 | 6.2.1–6.2.3 |
| 对方的管家是否会自动发消息 | [群组请求归属][o-peer] | [发件箱][m-outbox] | [追问](../server/peers/follow-up.ts)核对原消息。用[离线取消和重连](../test/peerflow-recovery.test.ts)检查人工接手后不再补发 | 10.4.2 |
| 同一场会有两份合同，只改其中一份 | [群组请求归属][o-peer] | [聊天承诺][m-promise] | [改期](../server/meetings/followup.ts)匹配承诺对象和原时间。[两份合同测试](../test/meetinglogic-promises.test.ts)同时检查转述与撤回 | 3.1.6、6.2.10 |
| 工单已提交，关停时没收到回执 | [跨渠道回执][o-receipts] | [发件箱][m-outbox] | [发件记录](../server/bridge/outbox.ts)保留原编号。[故障恢复](../test/bridge-stop.test.ts)只查原单，避免重复提交 | 4.6、5.1.5 |
| 样例触发了实表里没有的计算分支 | [工具与任务][o-skills] | [目标核验][m-eval] | [试跑](../server/kernel/sandbox.ts)同时记录样例读取的字段。[删掉退款列](../test/toolmaker-columns.test.ts)应提示缺列 | 5.2.2、7.1.2 |
| 设备降价或询盘增长，是否足以支持建议 | [主动检查][o-look] | [公开来源][m-sources] | 对照[设备残值](../test/equipment-evidence.test.ts)和[商机反例](../test/research-crm-evidence.test.ts)。单客增量不足以说明普遍需求增长 | 3.3.3、9.3.1 |

本机运行 `npm run acceptance build home-browser chatux-recovery screenui-interactions entry-quickfind peerux-browser taskux-browser meetingux-recovery-browser` 可复测主页、草稿、输入顺序、联系人、任务进度与会议存档。使用临时工作区和合成数据。涉及模型的用例采用模拟响应，结果不评价真实模型的选路准确率。

[o-text]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/acp/text-task/acp-text-task-policy.ts
[o-memory]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-turn-memory-update.ts
[o-ax]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/browser/cdp/snapshots/snapshot-ax-tree-walk.ts
[o-input]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/renderer/src/components/browser-pane/stream-remote/remote-browser-input-queue.ts
[o-active]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-active-work.ts
[o-retry]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-look-around-failures.ts
[o-events]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/runtime/workspaces/catalog/workspace-change-notices.ts
[o-peer]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-group-peer-requests.ts
[o-receipts]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/external-conversations/external-conversation-delivery-receipts.ts
[o-skills]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-worker-turn-skills.ts
[o-look]: https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-look-around-prompt.ts
[m-run]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/harness/dsh-nanomuse/src/coding-runner.ts
[m-context]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/agent/context.py
[m-browser]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/tools/browser.py
[m-view]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/web/src/components/BrowserViewer.tsx
[m-goal]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/harness/dsh-nanomuse/src/goal-follow-up.ts
[m-eval]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/goals/evaluation.py
[m-store]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/web/src/store.tsx
[m-outbox]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/server/outbox.py
[m-promise]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/harness/dsh-nanomuse/src/chat-commitments.ts
[m-sources]: https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/server/public_sources.py

## 本版验证入口

[Agent Harness 核查路径与复现方法](harness.md)涵盖客户跟进、跨轮授权、公开原文、试算和电脑操作回执。

| 关注点 | 正式回归 | 关键断言 |
|---|---|---|
| Excel 本次导入 | [离线解码与选表](../test/workbook-browser.mjs)、[拖放与重算](../test/sheet-drafts.mjs)、[原稿保护](../test/draft-files.mjs) | 只取所选可见表。超限及含公式时停止，不截断。核对真实上传范围，导入和换表不创建任务 |
| 单次试查 | [接口范围](../test/live-inspection.test.ts)、[试查与草稿](../test/live-inspection-browser.mjs) | 五台合成设备可逐台复核与导出。改写草稿后重算，本次不调用模型、不联网、不登记持续任务，受限身份拒绝访问 |
| 从分析继续跟进 | [依据回查](../test/studio-references.mjs)、[资料与授权](../test/studio-followup.mjs) | 仅传递原始输入或版本提示，用户重新确认计划。同名文件替换、身份变化或过期时不沿用旧权限 |
| 约定时间 | [日历计划](../test/live-calendar.test.ts)、[时区选择](../test/live-calendar-browser.mjs)、[实钟唤醒](../test/live-calendar-wakeup.mjs) | 提前核对不推迟约定。日历按保存时区计算。实钟专项另跑 `node test/live-calendar-wakeup.mjs` |
| 会后履约核查 | [确认和办结](../test/meeting-followup-browser.mjs) | 本人确认后只登记一次，原话可追溯，改期和处理状态同步回纪要。实钟专项可设置 `NEXUS_TEST_MEETING_DUE=1` 运行 |
| 执行中心草稿 | [表格和文件导入](../test/studio-start.mjs) | 使用示例不覆盖未提交的草稿，导入与输入并发时保留新文字，缺少模型时可改用本地核算 |
| 入口和复查记录 | [意图分流](../test/workbench-routing.mjs)、[历史定位](../test/review-feed-browser.mjs) | 先展示操作范围，跳转保持草稿，只在原岗位定位到当轮结果 |
| 多设备参会 | [原话范围](../test/meeting-guests-browser.mjs)、[双端对话](../test/runtime-invitation-browser.mjs) | 同岗两端同收邀请，选段只给接受的一端。撤回后旧响应、结束会议和主持设备退出都不能再显示原话 |
| 直接处理提醒 | [工单回执](../test/runtime-receipt-browser.mjs)、[复算](../test/runtime-calculation-browser.mjs)、[双窗口分页](../test/notices-volume-browser.mjs) | 打开一条记录保留对话草稿，文件换版即隐藏旧金额，旧停止确认作废，丢失操作响应只读回查 |
| 数据库突然停机 | [临时数据库恢复](../test/runtime-database-recovery.mjs)、[工作区所有权](../test/service-ownership.test.ts) | 保留已提交的任务，回滚未提交变更。旧端口被占时读回原始文件，两个调度实例只交付一次，暂停项保持暂停 |
| 设备复算与跨岗位交接 | [完整联测](../test/runtime-shift.test.ts)、[逐步判据](runtime-tasks.md#跨岗位交接中途退出重启后还会重复提交吗) | 同版复算、最小披露、旧版依据留存。进程在提交后中断，重启只按原号读回执 |
| 站内提醒 | [双窗口和分页](../test/notices-volume-browser.mjs)、[已读记录](../test/notices-volume.test.ts) | 201 条仍能找到最老的未答事项。跨窗口同步已读、撤回，重开时迟到响应不能覆盖首页 |
| 文件持续跟进 | [工作文件](../test/live-work-files.test.ts)、[完整操作](../test/live-work-source-browser.mjs) | 同一份文件更新才延续基线。授权或文件失效时暂停。复查中途换版会丢弃旧结果 |
| 建议登记与回执 | [收件箱](../test/companion-duty-browser.mjs) | 双标签并发创建一次，重访直接定位原职责。同名建议不能互相代替 |
| 本机网页 | [同批对照](../test/local-web-comparison.test.ts)、[真实界面](../test/local-web-review.mjs) | 只并排展示两段已读正文或视频简介，禁止把推荐栏当作简介 |
| 听会中离开 | [页面切换](../test/meeting-leave-browser.mjs)、[实时音轨](../test/meeting-leave-livekit.mjs) | 离开时能取消，确认退出后停止收音，迟到的旧回执不会重开音轨 |
| 会后跟进 | [历史迁移](../test/meeting-minutes-migration.mjs)、[跟进回查](../test/meeting-minutes-followup.mjs) | 核对原话和职责，重复提交不重复创建 |
| 本机服务 | [连接与超时](../test/service-http.mjs)、[启动和停机](../test/service-check.mjs) | 遇到端口过渡期断开可重试。拒绝重定向和错误实例，不向其他进程发送控制请求 |
| 首页与会话 | [多屏工作台](../test/workbench-browser.mjs)、[请求守卫](../test/workspace-stamp.test.ts) | 14 档宽度、退出弹层焦点、当前岗位投影、同名同版本重建会话后拒绝旧提交 |
| 提交与结果 | [工具识别](../test/overview.test.ts)、[两批结果](../test/result-comparison.test.ts) | 同版重复不推荐、权限隔离、前次结果按需读取、同名组比较、缺失值不补零。保存工具不清除原试算对比 |
| 未完成的编辑 | [岗位答复](../test/team-handoff-browser.mjs)、[工作文件](../test/workspace-ui.mjs) | 短暂断线后仅恢复同一版草稿，重新受理清空旧意见。文件被另一窗口更新后可回看草稿，不覆盖新版 |
| 对话与提醒 | [对话交互](../test/chat-ui.mjs)、[收件箱](../test/companion-browser.mjs) | 对话转交、网络不确定时只读核对、到点恢复、改期、撤回和跨会话清理 |
| 会议与参与者 | [会中与会后](../test/meeting-triage-browser.mjs)、[会议邀请](../test/meeting-guests-browser.mjs)、[收尾重试](../test/meeting-recovery-browser.mjs) | 原文定位、逐条确认、换会隔离、结束响应丢失和同会撤权 |
| 听会与纪要 | [本机分轨会议](../test/meeting-livekit-e2e.mjs)、[普通话转写](../test/meeting-audio-browser.mjs)、[腾讯会议与麦克风](../test/mac-dual-browser.mjs)、[纪要和存档](../test/meeting-minutes-browser.mjs) | 两名合成发言人的音频通过真实 WebRTC 和本机识别，核对责任、最后一句和引用。Mac 双路回放使用模拟应用、麦克风和识别结果，验证授权、单独关麦和双方尾段进入同一份纪要 |
| 跨岗复查 | [调查复核](../test/live-handoff-review.test.ts)、[并发](../test/codex-load-audit.mjs) | 仅一次本岗复核、保留既定复查时间、暂停撤权后停止、答复不越界 |
| 决策试算 | [模拟生产线](../test/live-agency-local.mjs) | 净投入、节省、回本时间和可调整周期。检验后续跟进、凭证和权限 |
| 多设备 | [成员与设备](../test/team-browser.mjs) | 并发领取后须重新选择岗位，网络异常隐藏凭证，撤权后停止显示旧内容 |

## 整体结构

```mermaid
flowchart TB
    P[本人或获准设备] --> AUTH[身份校验 · 团队 / 岗位 / 设备]
    AUTH --> T[本岗主页和收件箱]
    T --> H[识别需求 · 本人确认范围]
    H --> J[长期职责]
    H --> R[一次委托]
    I[岗位内资料 / 文件 / 业务回调] --> W[版本及时间触发]
    E[授权公开资料] --> W
    J --> W
    W --> D[调查 · 主体与适用性 · 反证 · 差异]
    D --> C[事项和下次复查]
    C --> W
    D --> F[静默 / 提醒 / 私稿]
    R --> S[在权限范围选工具和材料]
    S --> Q[QuickJS 试算和样例核对]
    Q --> K[本人审核的版本化工具]
    K --> V[绑定单份工作文件]
    V --> X[独立复算租约]
    X --> F
    D -->|只引用授权摘要| S
    S -->|参数和一次批准| M[MCP 服务]
    M --> B[回执 / 待核实]
    F --> O[本人选择必要的摘录]
    O -->|受理与答复| A[接收方独立工作区]
    O -->|核对版本和批准| G[企业连接发件箱]
    G --> B
    F --> T
    B --> T
```

会议是授权材料来源之一。发起人提交已确认的字幕，受邀岗位接受后读取已同意的片段，各自核对承诺、责任人和改期。本人确认后的职责独立运行，撤回共享不替对方改动已经独立确认的职责。星核使用同一组入口，不能以管理身份直接读取部门底稿。

## 一项功能同时看参考和实现

| 设计问题 | 参考机制 | 本工程所做的决定 | 可复验证据 |
|---|---|---|---|
| Harness 如何从对话产生跟进 | [nanoMuse 对跟踪意图的识别](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/server/watch_discovery.py) | [意图入口](../src/watch-intent.ts)和[个人收件箱](../server/companion/derive.ts)区分本人、转述与临时偏好。确认后另选来源和范围 | [隔离与撤回](../test/codex-privacy-audit.mjs) |
| Harness 应该继续查什么 | [nanoMuse 公开主题跟踪](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/server/public_watches.py)与[来源扩展](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/server/public_sources.py) | [调查计划](../server/live/plan.ts)只在授权范围补证。[同规格核验](../server/live/research-spec.ts)和[经营试算](../server/live/discovery.ts)可因成本、时效或撤销信息翻转 | [价格、反证与恢复](../test/codex-research-audit.mjs) |
| Harness 应该保留什么 | [Orca 记忆整理](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-memory-tidy-up-ops-prompt.ts) | [职责记录](../server/live/notebook.ts)与[本人记忆](../server/companion/store.ts)分开。清除记忆时同步核查依赖的历史引用 | [记忆、时限和静默](../test/codex-privacy-audit.mjs) |
| Runtime 怎样持续工作 | [Orca 轮巡](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-look-around-runner.ts)及[提示状态](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-look-around-state.ts) | [调查](../server/live/store.ts)与[复算](../server/kernel/watches.ts)各有期限与租约。来源没有新版本时也能到点复查。指标恢复后切断旧忽略期，接受的事项继续保留 | [真实时钟](../test/codex-interval-audit.mjs)、[进程中断](../test/codex-recovery-audit.mjs)、[再次恶化](../test/live-research-recovery.test.ts) |
| Runtime 如何使用工具与电脑 | [Orca 的 Bot 入口](https://orca.dev/docs/bots)和[可配置执行程序](https://orca.dev/docs/agents/supported) | [执行中心](../server/kernel/agent.ts)记录实际动作。[工作目录](../server/agent/files.ts)和[工具目录](../server/kernel/catalog.ts)分开授权。试算程序没有宿主权限。点击导出时在同一事务写文件和登记版本 | [执行中心](../test/codex-studio-browser.mjs)、[事务故障](../test/kernel-flow.test.ts)、[电脑与工单](../test/codex-ops-audit.mjs) |
| 多个岗位是否必须共享底稿 | v0.18 岗位权限和最小披露设计 | [同租户成员表](../server/team/roster.ts)同时约束[协作](../server/live/handoff.ts)和[会议](../server/meetings/http.ts)。发送前再次检查，未入组和最后一台设备失效的岗位不能接单 | [跨组织](../test/codex-team-audit.mjs)、[成员失效](../test/team-handoff-browser.mjs)、[会议邀请](../test/meeting-guests-browser.mjs) |
| 脱离网页后怎样证明办妥 | v0.18 办理、接管和对账设计 | [企业连接](bridge.md)按唯一动作号核对业务端回执。[MCP](../server/kernel/mcp.ts)先登记尝试，只发一次。无法取得可靠结果时另记人工核实。业务是否结案还需满足该事项的完成条件 | [企业连接](../test/bridge.test.ts)、[待核实与设备撤销](../test/codex-recovery-audit.mjs) |

## 企业场景应用如何验收

| 路径 | 使用的材料 | 必须能改变结论的条件 |
|---|---|---|
| 设备更新 | 合成生产记录和两份独立检索响应 | 报价下调可改善首年差额，旧设备残值下调会抵消收益。任一来源撤销或型号、负载、币种不匹配时停止采用旧价 |
| 销售跟进 | 两个完整 90 天窗口、去重询盘和公告摘录 | 同时看分母、总量与非展会记录。单看占比不可推出行业增长。两处转载只准备一份建议 |
| 法务复核 | 政策文本、内部制度、实施页面和人工检查 | 区分草案与生效日期。遗漏一页、测试版本或存在反例均不能通过。版本变化后原有核验失效 |
| [投标结果](research-bid.md) | 本人提供的投标凭据与授权公告档案 | 项目、标段、完整主体须一致。候选、正式结果、更正、撤销分开记录。准备私稿不能代表已提交确认函 |
| 会议转职责 | 合成字幕和真实独立会话 | 邀请前无原文，同意后仅看选段，更正后旧时间不能继续触发。停止共享后不再读取 |
| 受控办理 | 工作文件、已接受的事项与回环工单服务 | 修改底稿后旧批准作废。受控表单与业务工单分别批准，回执也分别保存 |

### 技术方案中仍只供演练的部分

| 方案条目 | 试用版实际提供 | 后续接入或业务验收 |
|---|---|---|
| A4、A5 经营判断 | 授权导入的 CRM 按项目去重，对比前后两个 90 天的询盘和总量，区分占比变化与绝对增量 | 五区三季汇总、展会后 30 天转化和渠道利润仍是演练 |
| A8、R7a 责任与库存 | 当前责任人选择摘录，发出核查，接收岗位单独受理和答复 | 多人合并库存承诺、主管审批后转移业务责任依赖正式 OA 和库存系统 |
| A10b 投标 | 读入投标凭据和有权使用的完整公告快照，复查新版本和更正，证据冲突停稿 | 真实采购平台分页游标、增量抓取、回函提交和回执验真尚未接通 |
| H7、R9 会议 | 本机 LiveKit 独立入会、授权听会、纪要与选段跟进。详见[会议入口与证据](meeting-room.md) | 外部平台需人先入会。真实客户端音频与授权要在目标机器验证。未实现替员工在第三方平台独立入会、发言或发消息 |

### 断网和重连

[设备与重连测试](../test/codex-reconnect-audit.mjs)模拟服务已受理但成功响应丢失。连接中断时暂时遮住工作台，核实同一身份后恢复当前页面。在执行中心，原样重试同一委托会沿用原操作号。管理员撤销设备后，重连将卸载原工作区。主页、对话、新职责及本次输入的部分文字可以在同一页面的内存中短暂保留，刷新或关闭浏览器不会恢复草稿。落库完成的事项与未提交的草稿分别处理。

[主动调查的重连测试](../test/codex-live-reconnect.mjs)在第一次登记、弹窗新建和配对设备同时编辑时中断连接。服务已受理时按原操作号查询，只显示对应职责。未收到时保留目标和原资料，等本人核对后提交。另测删除、撤权和参数变化，旧请求不能恢复读取。详见[接口重试约定](live.md#断线时如何避免重复调查)。

## 复测

在全新的工程目录安装依赖。验收命令关闭本机模型并清除继承的业务配置。普通测试使用本机固定响应测试端，部分协议测试会启用指向临时回环地址的替身引擎。整个过程不要求模型权重或生产账号。

```sh
npm ci
npm run acceptance

# 可选，另花一个真实的 15 分钟周期
node test/codex-interval-audit.mjs

# 可选，用 8 个合成团队的 32 个岗位同时复测，见 .local/qa-codex-load-32.md
node test/codex-load-audit.mjs --32-roles

# 依赖公告需可访问软件包仓库
npm audit
```

完整运行在 `.local/acceptance/summary.json` 记录每组状态及耗时，各组有独立日志。部分复测写入 `partial.json`，如 `npm run acceptance build codex-load-audit`。生成的截图和测试报告仅供试验，不随源码打包。覆盖率来自 Node 测试实际加载的源文件，排除依赖和测试目录。浏览器交互、模型能力和业务效果不计入该百分比。

## 可部署范围

- **单机已覆盖** 实际 React 界面、Fastify API、嵌入式 PostgreSQL、Chromium、QuickJS、真实关闭网页和服务重启。macOS / Linux 的虚拟工作目录保存在数据库，不能直接访问宿主桌面。Windows / WSL 的旧路径另测。
- **受控服务已覆盖** 本地 HTTP、MCP 目录与调用、工单、模拟搜索材料及模型协议异常。无真实客户、发信、扣款、下单、生产控制或对外业务提交。受控服务回复的价格不能当成实时市场价格。
- **仍需现场验证** 组织身份源、各平台 OAuth、正式 CRM、会议平台、企业网络、模型质量和规模上限。每岗一名成员，实际多人同岗位需要单独做员工目录和个人数据分区。普通重启会保留任务。离线恢复会让旧凭据失效，导入工具默认停用，执行和持续复算记录不随逻辑备份还原。
- **运维和数据** 服务依赖受控系统账号。数据库连接口令保存在本机数据目录的 `connection.json`，服务运行时另有 `service.json`。保护目录、磁盘与离线备份。任何另存、下载或已被对方阅读的内容，都不能通过撤权自动追回。
