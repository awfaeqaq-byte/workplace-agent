# 从主对话查看任务进度

直接在主页对话框提问，或点「任务进度」。浏览任务的状态随对应消息更新。已经结束的浏览失败收在「近期记录」里。查看记录不会发起新调查，也不会把列表交给模型。

| 直接问管家 | 能看到什么 | 可以继续做什么 |
| --- | --- | --- |
| 你现在在忙什么？ | 进行中、待核对和最近结束的任务 | 回到原任务，或核对当前运行的云电脑操作 |
| 我还有什么没做完？ | 已启动的业务任务、岗位核查和云电脑操作，待核对的排在前面 | 打开跟进看本次依据，确认后再登记办结 |
| 谁回复了我？ | 本岗核查和已配对小组的委托进度 | 点一条记录，在主对话打开对应的原工单，查看答复和授权范围 |
| 你还记得我什么？ | 已授权引用的本人待办、关注和偏好 | 点已关联的职责看实时进度，点「管理记忆」修改或撤回 |

查询只识别独立问句。带有引号、写作要求或收件人的指令沿用原来的处理流程。小组委托与未启动的已存待办分别在「协作」和「记忆」里看。

「任务」里可以展开[后台服务](runtime-health.md)，核对调查、协作、文件监测、执行、复算、记忆、个人提醒和进度通知是否在运行。跨设备发送和撤回的恢复规则见[小组管家恢复](peer-recovery.md)。

云电脑出现中断时请查看[命令和浏览器的退出处理](desktop-recovery.md)。企业办理回执不明时按[原操作号核对](bridge-recovery.md)。

## 谁负责给出答案

```mermaid
flowchart LR
  A[主页提问或任务进度按钮] --> B[对话内任务面板]
  B -->|会话版本和工作区| C[业务任务摘要]
  B -->|仅已配对的本机| D[云电脑任务摘要]
  C --> E[持续调查和会后跟进]
  C --> F[执行委托和自动复算]
  C --> G[企业系统回执]
  C --> J[岗位协作状态]
  B -->|打开协作且已配对| K[小组中继状态]
  B -->|打开记忆| L[本人已保存的记忆]
  L -->|有登记回执| E
  J -->|收到答复且满足条件| M[仅复查本岗位依据]
  M --> E
  D --> H[当前身份版本的操作记录]
  B -->|确认停止并核对编号| I[当前浏览器操作或终端进程组]
  I -->|实际执行结果| H
```

[主对话](../src/Chat.tsx)识别独立的进度查询。[任务面板](../src/RuntimeTasks.tsx)按需查询业务、云电脑、小组和记忆，各自刷新并报告故障。普通消息、指定资料的分析、引用他人的问题仍沿用原对话入口。任务摘要不并入模型上下文或聊天记录。

| 操作 | 谁校验和执行 | 如何判断结果 |
| --- | --- | --- |
| 查询业务任务 | [业务摘要接口](../server/runtime/overview.ts)按当前岗位、会话版本和业务表权限读取 | 长期跟进有新发现时进入「待核对」，仍显示下次检查时间。会后事项要有有效办结凭证才显示办结 |
| 查云电脑、停止一项操作 | [本机接口](../server/desktop/http.ts)校验本机配对、工作区、岗位和版本，停止时核对执行中的编号 | 浏览器按实际页面或播放状态判断。终端等待进程组退出并刷新可见文件，退出码 0 只表示命令执行成功 |
| 审批和核实回执 | [执行详情](../src/HomeRun.tsx)与原服务复核。已撤回的跟进在[跟进详情](../src/HomeWatch.tsx)隐藏 | 等待审批、授权过期、回执不明各自显示。企业系统确认提交后仍需核对实际业务结果 |

## 如何从提醒直接处理一件事

| 打开的位置 | 只查询什么 | 变更时如何处理 |
| --- | --- | --- |
| 个人对话的企业工单 | [回执](../src/HomeReceipt.tsx)按原操作号查询。任务、工作概览和提醒共用[同一套判断](../server/bridge/progress.ts) | 暂停、失去授权或没有下一次查询时会说明原因。未拿到回执不能再次自动提交 |
| 个人对话的持续复算 | [复算卡片](../src/HomeCalculation.tsx)按原任务号读取结果和版本状态，不加载整份底稿 | 文件或工具换版后先隐藏过期结果。旧的停止确认失效。新结果经后台核验才显示 |
| 团队对话的会议邀请 | [邀请卡片](../src/HomeMeeting.tsx)只读指定邀请，先显示发起岗位、句数和期限 | [设备范围](../server/meetings/guests.ts)固定于邀请发出时。仅接受的设备可读原话。参会、复查和另立职责分别确认 |

[工单和复算的读取逻辑](../src/useRuntimeRecord.ts)在操作响应丢失后只回查状态。不会再次按下确认，也不会把结果自动发进模型对话。打开提醒不会替换输入框里未发送的文字。

## 另一页暂停或撤回后，这一页何时更新

在主对话中打开「任务进度」，或进入一条持续跟进、执行记录。同一岗位在其他页面修改任务时，已打开的面板会重新读取当前记录。回到页面、网络重连和定时检查都能补读。旧页面上仍可点击的记录，也要先在原服务核对权限和最新版本。

```mermaid
sequenceDiagram
  participant A as 另一个标签页或后台
  participant D as 工作区数据库
  participant S as 进度通知
  participant P as 当前页面
  A->>D: 暂停跟进
  D-->>S: 事务提交，通知相关岗位
  S-->>P: 仅通知任务有变化
  P->>D: 由原接口重新核对身份与版本
  D-->>P: 当前允许查看的进度
```

[事务通知](../server/runtime/changes.ts)覆盖长期跟进、岗位交接、对外办理、执行、文件复算和云电脑操作。回滚和续租不提醒。交接草稿不通知对方。私人复核只提醒发起岗位。云电脑操作只通知使用同一身份版本的本机已配对连接。

[通知连接](../server/runtime/streams.ts)只传空对象。服务用工作区、岗位和设备授权判断去向，设备到期或退出时终止连接。浏览器[合并短时间内的多次变更](../src/runtime-changes.ts)，正在读写时等当前请求完成，随后补读一次。收起任务面板不会继续查询该列表。独立的小组中继沿用自己的查询周期，外部系统不会收到刷新动作。

## 约定时间到了，资料却没更新

一条会后核查有三个独立问题。是否发过到期提醒？是否拿到这次约定的证据？负责人是否确认办结？[后台调度器](../server/live/store.ts)持有原职责的执行权，[核查逻辑](../server/live/review-recovery.ts)判断证据，[会议进度](../shared/meeting-progress.ts)按当前约定核验结果。

```mermaid
flowchart TD
  A[核查到期] --> B[保留首次提醒时间]
  B --> C{拿到当前资料的有效证据吗}
  C -->|是| D[保留核查记录，等待核对]
  C -->|否| E{只需本机资料吗}
  E -->|是| F[1 分钟后补查，再失败等 5 分钟]
  E -->|否| G[沿用原授权周期]
  F -->|取得依据| D
  F -->|两轮仍缺依据| H[告知检查来源，保留正常周期]
  H --> G
  G -->|取得依据| D
  D -->|本人确认并登记凭证| I[办结]
```

- 到期提醒用 `reviewedAt` 去重。核查记录由本轮 `run.reviewAt`、目标、资料版本和取证时间共同校验。缺少网页证据时，本机摘录不能代替外部核查。
- 对已接受事项，`followRecovery` 分别记录每个约定的取证情况。纯本地资料核对失败时，首次约 1 分钟后补查，再失败约 5 分钟后补查。正常周期先到时合并处理。需要外部来源的调查按原周期复查。改期、暂停、撤权或办结会阻止旧约定继续触发。
- `reviewRecovery` 记录约定、尝试次数和最近安排。补查与正常周期相遇时合并执行。服务重启后按持久记录恢复，后台服务或电脑关闭期间不运行。
- 本岗提前收到适用的答复时，可复核本岗资料并取消多余补查。工单里的答复仍受有效期和岗位权限约束。暂停、换源和改约后，旧结果不得替新约定交差。
- 跨电脑的小组委托单独处理。读取进度不会消耗授权，后台只按原委托的许可复核。中继暂时离线时，工作区仍可查看岗位记录。

## 跨岗位交接中途退出，重启后还会重复提交吗

在项目根目录运行 `node --test test/runtime-shift.test.ts`。测试用两个工作区、负责人和法务的独立身份、临时 PostgreSQL、合成 CSV 和本机工单服务。途中强制结束的是测试服务进程，数据库保持运行。

| 操作 | 通过条件 |
| --- | --- |
| 负责人授权读取同一份设备底稿 | 调查与复算读同一版，两台新机初始报价合计 212,830 元 |
| 仅将验收和维保问题交给法务 | 法务看不到报价与底稿，另一工作区连问题也看不到。答复的复核记录指向原版调查 |
| 更新第一台报价 | 两项后台任务改读同一份新版文件，合计变为 157,830 元，旧复核依据保持不变 |
| 本人批准后，工单服务已经收到提交，管家尚未保存回执时进程退出 | 重启只按原动作号查一次。再次使用旧批准会被拒绝，两次重启合计只有一次提交、一次查询 |
| 撤回原调查 | 收回相关交接和工单正文。单独获准的持续复算仍然有效 |

这项验收检查的是报价合计和授权边界。它不证明设备一定值得购买，也没有接入工厂传感器或真实采购系统。

## 接口约定

- `GET /v1/runtime/tasks` 返回 [RuntimeOverview](../shared/runtime-overview.ts)。请求带上当前 `x-session-revision`。前端统一通过 `workspaceFetch` 绑定工作区。只读列表不包含原指令、文件内容、审批参数、会议原文或企业消息。默认展示 200 项。运行中、待核对以及等待企业回执的任务都保留，这些任务合计可以超过 200 项。省略其他历史时返回 `truncated`。企业动作先取本岗仍可读的最近 60 条，再加上尚在提交、已受理、结果未明和有效期内的预览。撤权后清空正文的凭证不占可读名额。旧调查缺少独立更新时间时采用最近核查或创建时间。
- 「企业回执」在对话内只读一笔，`GET /v1/bridge/receipt?id=动作号` 不加载其他工单、职责正文或审计清单。批准、作废和查回执由用户点击触发，共用企业连接已有的版本和授权校验。浏览器没收到响应时只读原记录。参见[办理与对账](bridge.md)。
- [岗位协作](../server/peers/overview.ts)沿用业务任务接口和本岗数据权限。小组委托另从 `GET /v1/chat/peers/tasks` 获取，要求原个人工作区、浏览器配对和有效身份。列表只传状态和原工单链接，不传姓名、问题、答复或设备凭据。中继未提供答复时间时采用创建或本机复核时间。
- `GET /v1/companion/recall` 以当前本人授权为准，最多显示 12 条，优先显示到期事项。[记忆回顾](../server/companion/recall.ts)按原登记回执读取状态，同一职责合并展示。暂停、撤销、改题或办结的跟进不再出现在此视图，原文仍可在收件箱管理。未授权时只返回关闭状态和空列表。原有对话记忆设置保持不变。
- `POST /v1/chat/desktop` 只在支持云电脑的本机服务上可用。查询 `op=state` 可得到能力标记。读取和选链使用 `taskSupported`，打开网页和视频操作使用 `operationsSupported`，终端执行使用 `terminalTaskSupported`。旧版请求仍沿用原票据流程。
- `op=tasks` 只取本次身份版本最近 12 项，查询本身不会打开桌面。用 `op=task` 或 `op=cancel` 指定原操作的 `id`。终端的首次执行仍须核对命令并主动确认。没有新增跨部门的批量停止权限。
- [操作记录](../server/runtime/turns.ts)以租户、通道、岗位、身份版本及操作编号隔离。首次写入与重复提交由数据库唯一键裁决，参数指纹留在服务端。对外返回 `id / kind / state / step / updatedAt`。进程重启或记录超过 180 秒未更新时，原来运行中的短操作按中断展示。长期任务仍用原有的持久调度器。
- 重连后只查询回执。已经打开的网页或写出的文件会保留。历史条目没有完整网页快照、命令或输出。一次进度查询也不能重新授权操作。

## 参考设计与本项目的取舍

下表基于指定代码快照和李博杰《深入理解 AI Agent》v3.0。引用的是设计依据，两套上游程序都不属于运行依赖。

| 设计问题 | 参考项目 | 教材依据 | Nexus 的选择 |
| --- | --- | --- | --- |
| 来源静止时何时唤醒 | [Orca 等待与结束事件](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/automations/bot-waits.ts)区分等待与结束。[nanoMuse 跟进规则](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/harness/dsh-nanomuse/src/goal-follow-up.ts)核对跟踪状态、日期和重复提醒 | §6.2 异步事件与执行时机 | 到期可以唤醒。首次提醒和核查成功各有记录，本地补查有上限，外部请求遵守原授权 |
| 记住什么，何时忘记 | [nanoMuse 承诺保留规则](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/harness/dsh-nanomuse/src/chat-commitments.ts)检查日期与有效期。[Orca 当前工作视图](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-active-work.ts)优先显示需要人处理的任务 | §3.1 用户记忆系统 | 保留本人确认的原文，每次打开再查当前职责，按有效期移除，避免把旧状态写进长期记忆 |
| 同事答复后能做什么 | [Orca 组内请求](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-group-peer-requests.ts)复核原会话与成员范围 | §10.4 协作分工，§10.5 协作失败模式 | 岗位核查回原职责验证，小组回原委托核对。接收答复、批准行动和确认办结分别处理 |
| 断网后能不能重发 | [nanoMuse 的持久操作记录](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/harness/dsh-nanomuse/src/persistent-turns.ts)按归属与操作编号查旧结果，识别已失去执行器的任务 | §4.6 幂等与取消，§5.1.5 故障恢复 | 操作先登记，断线查原编号。浏览器文档已经失效时不自动重放点击 |
| 如何让其他页面跟上 | [Orca 工作区变更](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/runtime/workspaces/catalog/workspace-change-notices.ts)先让旧视图失效。[nanoMuse 会话刷新](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/web/src/store.tsx#L697-L713)在重连时读取当前会话 | §4.6 幂等与取消，§7.8 可观测性 | 提交后按岗位唤醒。列表和原职责分别查权限，刷新不会重做任务 |
| 岗位有两台设备时提醒谁 | [Orca 按工作区解析接收方](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/ipc/notifications/notification-owner-routing.ts#L21-L58)，[nanoMuse 把待答问题指回原会话](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/server/service.py#L1985-L2017) | §6.2 异步事件，§10.5 协作失败模式 | 本次邀请的接收设备在发出时就已确定。接受后只允许这台设备查看，其他设备立即回查。复查详情仍在法务自己的工作区 |
| 操作返回时读者已开始下一步 | [Orca 保持读者当前阅读位置](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/renderer/src/components/bots/chats/use-bot-transcript-reader-anchor.ts#L146-L211)，[nanoMuse 列表随内容变化更新](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/web/src/screens/ChatScreen.tsx#L150-L193) | §6.2 交互与执行环境 | 桌面收起后若焦点已经转到下一项操作，输入框不再抢回焦点。新卡片到达后只在仍被选中时定位一次 |
| 列表应该返回多少信息 | [Orca 的列表与回执视图](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/cli/orchestration/tasks/task-agent-views.ts)按用途筛选字段。[nanoMuse 的任务接口](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/harness/dsh-nanomuse/src/persistent-task-endpoint.ts)检查归属 | §2.6 状态栏，§7.8 可观测性，§7.10.5 数据保护 | 每个模块提供必要状态，原文和审批留在获授权的业务详情内 |
| 停止指令何时生效 | [Orca 的对话任务面板](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/mobile/src/session/native-chat/input/live-rail/MobileNativeChatRunningSheet.tsx)识别可单独停止的任务。[终端等待逻辑](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/runtime/terminal/wait/setup-terminal-completion.ts)按句柄等退出。[nanoMuse 的命令执行器](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/tools/shell.py)处理进程组与退出码 | §4.6 取消语义，§6.2 交互与执行环境 | 只停止确认的操作。停止后如实显示网页跳转和保留下来的文件，回执不明时提示核对 |

## 本机复测

```sh
npm run typecheck
npm run lint
node --test --test-concurrency=1 test/runtime-turns.test.ts test/runtime-overview.test.ts test/desktop-operations.test.ts
node --test --test-concurrency=1 test/live-review-recovery.test.ts test/meeting-progress.test.ts test/companion-recall.test.ts test/peer-{handoffs,tasks,task-http}.test.ts
npm run build
node test/continuity-browser.mjs
node test/peer-chat.mjs
node test/meeting-progress-browser.mjs
node --test test/runtime-changes.test.ts test/runtime-events.test.ts test/runtime-streams.test.ts
node test/runtime-changes-browser.mjs
node test/runtime-overview-browser.mjs
node test/runtime-details-browser.mjs
node test/runtime-receipt-browser.mjs
node test/runtime-calculation-browser.mjs
node test/runtime-invitation-browser.mjs
node test/desktop-tasks.mjs
node test/desktop-workbench.mjs
```

浏览器测试使用一次性数据库和独立端口。Mac 上会实际启动隔离的终端进程。网页、模型答复和外部工具回执使用本地测试数据。核对中断响应后命令只执行一次、旧任务无法停止新任务、跨标签页查询会刷新、单源故障仍能看到另一组结果，以及会后待核对、已办结和撤回后的详情。
