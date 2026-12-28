# 主动调查的租约过期与重启恢复

周三 15 点要核对交期。14:59 手动复查，15:01 才收到报告。**15 点的计划仍要补查一次**，因为手动复查可能只拿到了 15 点前的材料。若服务离线数周，恢复时合并领取前错过的时段，只查一次。固定间隔仍从本轮结束计时。见[复查计划](live-calendar.md)。

## 对照与复现

[Orca 的时段判定](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-look-around-schedule.ts#L34-L69)和[中断检查](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/bot-look-around-runner.ts#L185-L212)区分已检查和待补查的时段。[nanoMuse 的交付记录](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/server/outbox.py#L34-L41)将领取、完成和来源确认分开。《AI Agents in Depth》中文版 §5.1.5、§10.5.1 说明怎样依据已保存的结果恢复，并把版本检查和写入放在同一个原子操作中。

| 用临时 PostgreSQL 复现的故障 | [Nexus 的处理](../server/live/store.ts) |
| --- | --- |
| 旧任务在租约有效时开始等锁，过期后仍能续期或交付 | 取得职责行锁后才看数据库时钟。若等待文件或回调时又过期，最终写入会失败，报告、回调处理和审计一并回滚 |
| 提前调查跨过周计划，原先直接排到下周 | 按领取时刻计算下一日历时刻。文件换版时丢弃过期报告，文件触发的冷却时间单独保留 |
| 关停时文件换版，任务误记失败 | 中断后重新排队，不消耗补查次数。重启重新核实版本，文件删除或授权失效则暂停 |
| 队首授权失效，其他工作区的到期任务也得等 | 单次领取最多检查 8 个候选，每项使用独立事务。积压留待下一轮。空闲扫描用固定的语句开始时刻，让到期索引跳过未来排期 |

## 复测

在项目根目录执行。三条命令均使用独立临时数据库和合成材料，关闭模型。后两项使用真实时钟，请保持电脑唤醒。

```sh
node --test test/live-scheduler.test.ts
node test/live-scheduler-wall-clock.mjs
node test/live-scheduler-crash.mjs
```

- 快速测试用两个数据库连接制造锁等待，另用进程内测试时钟覆盖日历边界，并核对空闲扫描读取的行数。
- 实时时钟测试约需 45 至 105 秒。两个[运行实例](../server/live/runtime.ts)竞争同一职责，检查 30 秒租期内能否自动续期、跨过周计划能否补查，以及数据库重启后是否重复执行。
- 崩溃测试约需 35 秒。强制结束已取证、尚未交付的测试子进程，暂停其中一项，更新材料并重启数据库。原租约自然到期后，未暂停项只保存一份新版报告，另一项等本人恢复。

这里验证的是同一台电脑上共享 PostgreSQL 的调度和交付。崩溃前已读的材料可能重读。数据库回滚无法撤销外部请求，以上测试也不保证离线时准点执行或跨机器的外部操作只发生一次。

## 本机 CSV 的交付与重启

[Orca 的按记录读取](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/ai-vault/parsing/session-scanner-jsonl-reader.ts#L171-L219)区分完整记录和未完成尾行。[nanoMuse 的文件身份核对](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/tools/files.py#L236-L277)逐层核实链接、设备号、文件号、大小及时间。结合教材 §10.5.1 关于并发提交的讨论，Nexus 在读取时记录文件版本，并在等待职责或回调行锁后再次核对。

| 复现的故障 | 处理结果 |
| --- | --- |
| 半行或孤立表头得到一份成功的文字报告 | 表格无法复算时保留上次成功结果并显示原因。没有末尾换行的近期写入会先等待稳定，读取与解析在事务外进行 |
| 读取 91% 后文件换为 97%，数据库等锁期间仍提交 91% | 除完整读取外，提交前最多再等 200 毫秒核对文件元数据。版本不符或无法确认时，旧报告、企业回调及其审计一起撤回。读文件和数据库提交无法构成跨系统的原子操作，仍建议导出方采用完整文件替换 |
| 停机期间文件被删，原采样器只看新文件的时间 | 对勾选提前复查的职责，重启时比较已保存的版本指纹，识别消失或替换。不会扫描其他文件名 |
| 答复晚于上次调查，但在复核前又换版 | 本机职责重读版本。涉及外部资料的旧快照不再用于验收，也不会因此增加一次搜索 |

在仓库根目录运行以下检查，文件及数据库均在新建临时目录中。第二项使用实际时钟，约需 35 秒。

```sh
node --test test/live-feed-consistency.test.ts
node test/live-feed-wall-clock.mjs
```

对持续写入程序的建议及共用项目目录时的适用范围见[稳定更新本机 CSV](live.md#稳定更新本机-csv)。

## 跨岗工单与工作文件授权

销售预览后请法务核实合同。如果在十分钟内点击确认，等到数据库允许发送时预览已经过期，**法务收件箱应保持为空**。销售刷新后仍能看到原职责，需重选岗位并重新预览。浏览器测试在「发起核查」表单内核对自动选中的职责 ID，避免把「允许哪个岗位提问」误当作职责选择框。

[Orca 投递时复查授权](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/bots/sharing/bot-team-share-deliveries.ts#L149-L191)，[读取文件时绑定原窗口与版本](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/media/preview-grant-range-read.ts#L27-L64)。[nanoMuse 恢复未确认的投递](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/server/service.py#L2060-L2126)时区分在途工作与完成记录。结合教材 §4.7、§10.4.5、§10.5.1，Nexus 分别校验这张工单、这台设备和本轮复核能否继续。

| 实际故障 | 恢复结果 |
| --- | --- |
| 请求在有效时到达，等行锁期间预览、工单或原设备过期 | [发送和生成草稿](../server/live/handoff.ts)在锁内检查时限。预览或工单过期返回 404，设备过期返回 401。旧请求不再交付内容 |
| 锁住进度资料，自动答复误转人工 | [投递器](../server/live/handoff-relay.ts)保留有效授权，先尝试下一件。每次最多尝试 8 件。重启后，授权已过期而工单仍有效的可由对方人工受理。已撤回和到期工单不再发送 |
| 等文件锁时授权失效，同岗另一设备仍在线 | [文件读取](../server/live/work-files.ts)、续租和最终写入核对原设备。失去授权的职责暂停。新设备须重新选定文件并确认后恢复，重放旧创建请求不会更换授权 |
| [复核](../server/live/handoff-review.ts)写到一半原调查到点，或工单、租约、参与设备到期 | 整批复核和本岗报告一起回滚。仍符合条件的答复可随到期调查一起复核，失去岗位授权的答复停止自动复核 |

在安装了依赖和 Chrome 或 Playwright Chromium 的测试副本中运行。第一条命令将临时记录的剩余有效期缩短到 0.4 至 1.5 秒，使用真实时钟，通过 `pg_blocking_pids` 确认请求在有效期间已经等锁。故障注入会在写入答复后、消耗一次性授权前故意抛错，再关闭应用与数据库，跨过有效期后重启核对回执。此时可见后台重试提示。第二条命令会构建前端并写入副本的 `.local/acceptance`。

```sh
node --test --test-concurrency=1 test/handoff-*.test.ts test/live-handoff*.test.ts test/live-work-*.test.ts
npm run acceptance -- build live-agency-local codex-live-check team-handoff-browser live-work-source-browser meeting-guests-browser
```

这些测试只使用本机合成岗位和文件。撤回会阻止后续读取，不能删除对方此前另存的内容。一次性答复的原子性限于同一数据库内的工单与授权。

## 混合负载长时验收

[Orca 的长时采样](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/config/scripts/performance/fleet-gate/fleet-gate-app-memory-soak.mjs)先确认预定工作确实执行，再看资源读数。[nanoMuse 的交付测试](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/tests/test_scheduled_outbox.py)分别核对重启后待处理和已完成的记录。按教材 §7.2.2、§7.4.2、§7.8 的方法，[长时验收脚本](../test/runtime-endurance.mjs)逐项检查每一轮，[临时库记录](../test/fixtures/runtime-endurance-ledger.mjs)独立保留超过十轮的领取和交付摘要。

在已装项目依赖的根目录使用 Node.js 24.2 或以上版本。允许本机回环监听，保持电脑唤醒。默认 90 秒，可选 80 至 86,400 秒，初始化、收尾和重启另计。下面先运行 90 秒，再用相同负载验证旧端口被占用时的恢复。最后一行是 4 小时的长测。

```sh
node test/runtime-endurance.mjs --seconds 90
node test/runtime-endurance.mjs --seconds 90 --relocate
node test/runtime-endurance.mjs --seconds 14400
```

两个临时工作区实际请求本机 HTTP 服务，两个调度实例共用新建的 PostgreSQL。每 15 秒编辑同名的不同文件，并发提交相同修订的复查请求，另有每分钟自主复查。测试交替暂停一份文件，模拟专属 CSV 缺失并等候一分钟自动补查。结束前追踪超阈值事项到期，登记合成凭证，再次重启后核对回执。

首次暂停期间、此后每约十分钟和收尾时，脚本在同一 Node.js 进程内关闭并重建 Fastify 服务和调度实例，停止并重新启动临时 PostgreSQL。强制终止进程另见上方崩溃测试。90 秒短测应完成 5 轮双工作区负载、10 次并发冲突、1 次自动补查和 2 次重启。

加上 `--relocate` 后，[测试工具](../test/fixtures/runtime-port-recovery.mjs)在临时库停机后还原旧进程记录，另起一个本机监听器占用原端口。每次重启都必须换到新端口，不允许向原端口建立连接。最终 `relocations` 应与 `restarts` 相等，业务回执仍按原规则对账。这里只复现中断后的文件与端口状态，未对主机实际断电。

输出为逐行 JSON。进程正常退出且末行 `event` 为 `pass` 才通过。检查 `duplicates`、`omissions`、`timeouts` 是否为零，`failures` 是有意制造的缺失文件次数，须与 `retries` 相同。空负载、重复接管、错版材料、丢失回执和领取迟到超过 6 秒均失败。HTTP 响应、排队和执行的分位数以毫秒计。`node` 统计测试进程及同进程服务的内存和 CPU，`sessions` 与 `db_kib` 分别统计 PostgreSQL 连接数与数据库大小。读数不含浏览器或外部模型，测试不估计线上容量。
