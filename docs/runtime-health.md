# 后台究竟有没有在工作

在「管家主页」打开「任务进度」，选「任务」，展开后台服务。异常时入口会变色，展开后可以看到是哪一项在重试。先看对应事项的回执，再决定要不要重做。特别是企业系统已经收到申请、响应却没有回来的情况，请按原操作号核对。

## 三个判断分别回答什么

| 想确认的问题 | 从哪里看 | 如何理解 |
|---|---|---|
| 应用能否连到数据库 | `GET /v1/health` | 查询成功才能返回。原来的 `workers` 表示两个销售演练进程的状态 |
| 管家的后台循环是否正常 | 同一接口的 `runtime`，或登录后的「任务进度」 | 每个调度循环实际完成检查才计为正常。空队列也可正常。一个正常循环可以发现一件失败的任务 |
| 某件事有没有完成 | 在「任务进度」打开原记录 | 核实本轮依据、接收方、业务凭证和下次复查时间。企业系统受理、业务办结与本人核对是三个不同结果 |

[任务进度](runtime-tasks.md)里列出的检查是本服务级别的信号。它们无法保证某个站点可访问、浏览器已配对、模型已登录、另一台电脑在线或群消息已经送达。

## 服务从哪里得到状态

| 检查 | 实际观测位置 | 常规间隔 | 超过多久没有新结果标记检查延迟 |
|---|---|---:|---:|
| 主动调查 | [填充调查队列](../server/live/runtime.ts)，并发已满时允许正常返回 | 1 秒 | 15 秒 |
| 岗位协作 | [本地转交和答复复核](../server/live/http.ts)，每次检查单独计时 | 1 秒 | 45 秒 |
| 文件监测 | [文件来源](../server/live/changes.ts)，等待两个来源各自完成 | 2.5 秒 | 30 秒 |
| 执行队列 | [领取本岗委托](../server/kernel/runtime.ts)，任务执行和调度分开计时 | 1.2 秒 | 15 秒 |
| 持续复算 | [取下一项已授权复算](../server/kernel/watches.ts) | 2.5 秒 | 45 秒 |
| 记忆整理 | [整理到期记录](../server/companion/index.ts) | 15 秒 | 45 秒 |
| 个人提醒 | [提醒调度](../server/notices/index.ts)，只检查本地轮询，单个渠道的回执另行核对 | 8 秒 | 45 秒 |
| 进度通知 | [数据库订阅及同一连接的往返检查](../server/runtime/events.ts) | 15 秒 | 45 秒 |
| 企业回执核对（可选） | [回执队列](../server/bridge/outbox.ts)每轮扫描或完成一笔本岗核对 | 15 秒 | 45 秒 |

没有指定企业连接时保留八项检查。指定了 `NEXUS_BRIDGE_CONFIG` 但配置不可用时，第九项显示 `unavailable`，整体为 `degraded`。管理员修正配置后需重启。核对循环正常仅表示它在处理队列，某一张工单仍可能没有回执。

[状态计算](../server/runtime/health.ts)使用进程内时钟。刚启动还没有结果记为 `starting`。最近一次检查正常记为 `ok`，失败记为 `retrying`，超过上表期限记为 `delayed`。后两种都会让整体状态变成 `degraded`，所有检查正常才是 `ready`。某一来源很慢也可能出现延迟。新检查恢复正常后会自动清除提示。

`/v1/health` 只新增总体状态。经过工作区身份与版本校验的 `/v1/runtime/tasks` 另带 `runtime.checks`，只含组件标识与状态。没有工单号、队列长度、异常原文、最后业务操作时间或其他人的信息。诊断不会另行访问第三方服务。

## 多个管家如何轮到执行

主动调查与执行中心各保留两个并发位置，岗位答复和文件复算单独检查。假设销售已积压 A1、A2，法务也有一个到期的 B1。在两个岗位都未使用过本轮资源时，先领取最早的 A1，再轮到 B1。如果只有销售有活，A2 可以使用另一空位。已经在运行的操作不会为后来者被强行中断。

[领取逻辑](../server/runtime/dispatch.ts)只考虑已经到期的任务。在每个工作区与岗位的队列里按到期时间排序，各取队首参与分配。队首之间比较原到期时间与本岗上次获分配时间的较晚者。遇到被锁定的记录会跳过，其他队首优先。新到任务不会继承空闲时积累的优先权。长期跟进和执行任务的分配时间分开保存。

```mermaid
flowchart LR
  S[销售 A1、A2] --> R[候选队首 A1 与 B1]
  L[法务 B1] --> R
  R --> C[锁定一条到期记录]
  C --> V[在原岗位核实权限与版本]
  V --> T[同一事务提交领取时间和任务租约]
  T --> X[执行原任务]
  T --> N[空位继续比较 A2 与 B1]
```

分配时间仅供调度使用。普通岗位不能读取调度表。事务回滚不消耗轮次，重启保留顺序，删除工作区时随之清除。实际执行仍由原来的调查或执行模块负责，授权、结果、过期和重试规则没有下放给排队逻辑。

[后台检查](../server/runtime/polling.ts)把调查、答复、文件监测、执行、复算、记忆整理和已配置的企业回执查询的定时行为放到同一处。每个队列同时只检查一次。在一次检查期间收到多次唤醒，会在其结束后补查一次。电脑休眠期间错过的定时器不会叠加。连续失败时，检查间隔逐步拉长并稍作错开，前五项上限 8 秒，记忆整理和企业回执查询上限 30 秒。成功后恢复常规间隔。这个重试只用于查找可办的任务，不能代替用户授权或重新发送回执不明的业务请求。

## 三种故障怎么恢复

1. **子进程还在，已经停止响应。** [进程管理器](../server/runtime/workers.ts)每两秒按进程实例检查一次。已启动的进程连续三次未应答才收回。即使仍能应答，连续 30 次没有完成新一轮工作也会被标为异常，60 次会被回收。父进程休眠错过的间隔不补记成多次失败。替换失败时逐步延长重试间隔，最长 30 秒。
2. **数据库订阅掉线。** 每轮只持有一条监听连接。握手或往返查询超过八秒就销毁本轮连接，失败后从 1.5 秒开始退避到 30 秒。重连成功会让浏览器重新验证身份并读取现状。补读不会重放原始操作。断线期间可能收到的撤权同样需要重新核验。
3. **操作开始时有权，提交时已经到期。** [设备校验](../server/team/session.ts)先取得行锁再对照数据库时间。[岗位事务](../server/store.ts)提交前按同一有效期再查一次。到期则不交付结果，未提交的本地写入回滚。外部服务已接收的请求无法靠本地回滚撤销。

## 启动器也能看出后台故障吗

在项目目录执行 `node scripts/codex-chat.mjs --status` 检查本机版。检查指定预览可在命令前设置对应的 `NEXUS_PREVIEW_PORT`，并加上 `--preview`。这两个操作只读当前工作区的状态，不会启动、重新配对或停止应用。

| 读数 | 下一步 |
| --- | --- |
| 后台 2/2，调度正常 | 两个进程与调度都在工作。具体业务结果仍到原事项查看 |
| 后台 2/2，调度异常 | 状态检查返回非零。仍能打开可用的页面。查看「任务进度」里的具体异常，不要重复提交 |
| 调度启动中 | 等第一轮检查结束再判断。检查不会插手运行中的任务 |
| 未报告调度状态 | 旧服务只返回进程数。无法从这里判断各个调度循环是否正常 |
| 运行版本与现有源码不同 | 旧预览继续使用原版本。准备好停止当前工作时再切换版本，刷新网页不能替换运行中的服务 |

[服务检查与本机入口](../scripts/service-http.mjs)共用就绪判断。旧服务没有调度字段时兼容进程检查，Codex 预览还会单独核对源代码与正在运行的版本。[隔离预览测试](../test/codex-preview.mjs)让复算队列暂时无法查询，同时保留正常的首页、两个进程和同一服务实例，验证状态检查失败、原界面可打开且修复后无需重启。

## 借鉴了哪些机制

| 依据 | 对 Nexus 的具体取舍 |
|---|---|
| [Orca 分离终端状态查询和重启](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/cli/terminals/terminal-daemon.ts#L78-L95)，[nanoMuse 探测本地服务版本](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/server/__init__.py#L51-L74) | 查询时核对当前实例、入口、进程、调度和版本。出现不一致只报告，不接管其他工作区 |
| [Orca 的轮转读取](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/runtime/rpc/terminal/terminal-multiplex-round-robin.ts)和 [nanoMuse 的到期核查](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/goals/store.py#L511-L537) | 前者在多条终端流间轮转，后者核对到期批次。Nexus 将轮次绑定到工作区和岗位，同一事务登记领取时间与租约 |
| [Orca 的调度器](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/runtime/orchestration/federation/relay/federation-relay-scheduler.ts)和 [nanoMuse 的后台任务](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/background.py) | 参考待补查标记和持有运行中任务的做法，结合教材 §5.1.5 的退避原则。关闭要等待所有未交还的租约，旧执行者与接替者分别收尾 |
| Orca 的 [连接心跳](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/runtime/rpc/transports/websocket/remote-runtime-server-heartbeat.ts) 和 [插件重启](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/plugins/workers/worker-supervision/plugin-worker-restart-loop.ts) | 参考连续丢失判定和可取消退避。Nexus 同时核对进程应答与业务循环进度，并按已配置功能展示八项基础检查和一项可选检查 |
| nanoMuse 的 [连接恢复与清理](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/web/src/api.ts) 和 [交付记录](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/server/outbox.py) | 区分失联、身份失效和已经完成的操作。Nexus 恢复数据库订阅后只重读有权查看的状态 |
| [Orca 的文件授权](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/runtime/terminal/artifacts/file-grants.ts)、[nanoMuse 的工具授权](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/bridge/tokens.py) | 在用到授权时判断是否到期。Nexus 对跨越数据库锁的操作增加了取锁后和提交前检查 |
| 《AI Agents in Depth》中文版 §4.6、§7.8 | 把重复执行、取消和可观测性拆成可复现实验。到期、迟到和外部回执需要单独判断 |

## 如何复验

```sh
node --test test/runtime-dispatch.test.ts test/runtime-polling.test.ts
node test/runtime-dispatch-load.mjs
```

负载脚本在临时数据库中建立 128 个工作区。两个队列分别放入 20,000 项未来任务、1,024 项到期任务，连续领取两轮，打印空闲和积压时的耗时。它衡量排队与领取，不调用模型，不据此推算生产支持人数。

在项目根目录使用隔离验收。测试只在新建的临时数据库中断开自身的监听连接、暂时改变复算查询所需的列，验证页面保留草稿、识别异常并自动恢复。不要在使用中的数据库手动制造故障。

```sh
npm run acceptance -- build service-http service-check service-workers runtime-health-browser
node --test --test-concurrency=1 test/runtime-workers.test.ts test/runtime-events.test.ts test/runtime-health.test.ts test/runtime-authority.test.ts
```

需要测跨周期和中途重启时，继续看[调度与长时间验收](runtime-scheduler.md)。跨设备委托断线的处理见[小组管家恢复](peer-recovery.md)。

## 为什么同一个工作区不会开两份

[启动入口](../server/main.ts)在初始化数据库之前接管退出信号，在应用和工作进程都已启动后以原子替换方式发布运行记录。收到停止请求后，按应用、工作进程、数据库、运行记录的顺序收尾。最后才放开工作区。

[目录占用](../server/runtime/ownership.ts)参考了 Orca 的 [Mac 应用发布锁](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/daemon/executable-host/macos/macos-bundle-publish-lock.ts)与 nanoMuse 的[跨进程文件锁](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/llm/chatgpt.py)。Nexus 在工作区本地使用 [Node 自带的 SQLite](https://nodejs.org/download/release/v24.2.0/docs/api/sqlite.html) 打开零字节的 `runtime.lock`，以[写事务的排他性](https://www.sqlite.org/lang_transaction.html)覆盖启动到停机的全过程。锁文件不建表、不存用户数据，正常关机后仍保留。它是否存在不能用来判断进程是否运行。不要删除或替换运行中的锁文件，也不要把该目录放在不保证本机文件锁语义的共享盘。

业务资料仍保存在 PostgreSQL。[连接管理](../server/postgres.ts)保留[会话级咨询锁](https://www.postgresql.org/docs/current/explicit-locking.html)，兼容已有服务。如果持锁连接断开，原服务停止，不能一边继续分配任务一边尝试抢回工作区。收尾时仅为安全关闭本次数据库检查原进程号和锁的归属。其他实例已经持有数据库时，跳过数据库关停。应用异常退出后，下一次启动按持久记录恢复可重试任务。

### 电脑重启后，数据库原来的端口被占用怎么办

工作区先取得本机目录锁，再用 PostgreSQL 自带的 [`pg_ctl status`](https://www.postgresql.org/docs/17/app-pg-ctl.html) 检查该数据目录。只有退出码 3 确认数据库已停，才允许在端口被占用时改用空闲的回环端口。PostgreSQL 自行处理上次留下的 `postmaster.pid`。读取状态出错或超时时，启动器保留原连接配置并报错。没有必要手动删锁文件。

[Orca 的旧实例发现](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/daemon/providers/routing/daemon-legacy-adapters.ts#L94-L142)在端点失联后还会核对进程是否存活。[nanoMuse 的任务宿主判断](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/goals/shadow.py#L86-L115)保留可能仍然存活的任务。Nexus 把这条原则落实到数据库所属目录。按《深入理解 AI Agent》第 10.5 节区分恢复运行与验证结果的做法，[重启测试](../test/service-ownership.test.ts)还检查原数据是否读回、占用旧端口的程序有没有收到连接，以及状态损坏时文件有没有被改写。需要连带核对未办结业务时可运行[长时间换端口测试](runtime-scheduler.md#混合负载长时验收)。

[业务恢复联测](../test/runtime-database-recovery.mjs)使用全新临时目录，先核对实际连接的数据库路径。在一笔事务尚未提交时，对该临时库执行 [PostgreSQL 的立即停机](https://www.postgresql.org/docs/17/app-pg-ctl.html)。测试随后还原旧进程记录，另起监听器占用原端口。恢复后检查已提交的文件和两项职责是否还在、未提交变更是否回滚、重复的创建请求是否返回同一编号。两个调度实例启动后只允许交付一次，暂停项应继续等待。最后再次重启并核对结果。这个测试覆盖数据库恢复，不涉及真实主机断电或系统开机自启。

```sh
node --test test/service-ownership.test.ts
npm run acceptance -- build service-lifecycle service-workers service-check runtime-database-recovery
```
