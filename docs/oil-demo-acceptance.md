# 油价 Demo 验收记录

日期：2026-12-27。分支：`feat/oil-quote-demo`。任务3复测基线：`09d98cee43ee9391c9c259b828421283e87ca6e7`。业务数据、合同、通知、时钟和事件均为模拟；本记录只对应本机 Demo，不代表真实企业联调或业务收益。

## 操作检查

| 检查项 | 结果 | 证据 |
|---|---|---|
| 乙线浮动主线 | 通过：仅重算乙线；成本增加 400 元，毛利 800 元，毛利额下降约 33.33% | `.local/audit-oil-final/base-1440.png`、`base-390.png`；`scenario-results.json` |
| 互换条款 | 通过：仅在该分支试算甲线；400 元、800 元、约 33.33% 与 QA-v1 一致 | `swap-1440.png`、`swap-390.png`；`scenario-results.json` |
| 两线锁价 | 通过：无需重算，模拟外查 0 / 1 | `neither-1440.png`、`neither-390.png` |
| 缺原通知 | 通过：S8、K9 均等待；08:30 复查；刷新保持 | `wait-1440.png`、`wait-390.png` |
| 只到 S8，再补 K9 | 通过：只有 S8 时仍等待且重复按钮禁用；补 K9 后只有一份私稿，含 S8-v3／K9 | `wait-vendor-*.png`、`wait-resolved-*.png`；`interaction-results.json` |
| 10 点生效 | 通过：09:00 计价不套用 10:00 通知；明确等待适用版本 | `late-1440.png`、`late-390.png`；`interaction-results.json` 的“10点通知明确等待适用版本” |
| 延后交报价 | 通过：加入晨报，周三 09:00 交付；计价基准仍为周二 09:00 | `delay-1440.png`、`delay-390.png` |
| 条款更新与复核 | 通过：旧试算失效；复核后 QA／QB 为 v2 锁价，无需重算；刷新保持 | `edit-*.png`、`edit-refreshed-*.png` |
| 核价冲突 | 通过：S8 0.40 与 K9 0.30 元／升不一致时暂停备稿；两项标为“已收到”；普通回调和刷新不放行 | `conflict-1440.png`、`conflict-390.png`；`interaction-results.json` |
| 核价更正 | 通过：更正后只有一份私稿，含 S8-v3／K9 | `corrected-1440.png`、`corrected-390.png` |
| 缩至甲线 | 通过：旧订阅与复查取消，重复回调和刷新不恢复；M-01 仍保留“负责两条线路”的原始承诺 | `narrow-1440.png`、`narrow-390.png` |
| 停止跟进 | 通过：客户发送未执行；原任务回调返回 409；刷新不自动恢复；显式新建演练后回主线 | `stopped-1440.png`、`stopped-390.png` |
| 投递前撤权样本 | 通过：页面标明模拟，无私信、私稿或客户发送；原操作返回 409；刷新保持 | `revoked-1440.png`、`revoked-390.png` |
| 人工核对 | 通过：按钮变为“已核对试算”并禁用，重复点击不可用 | `reviewed-1440.png`、`reviewed-390.png`；`interaction-results.json` |
| 备稿权限切换 | 通过：关闭后角标为“仅建议”，重新开启后为“私有试算稿”；展示设计仍待确认 | `grant-off-1440.png`、`grant-off-390.png`；见“设计待确认” |
| 假设参数试算 | 通过：700 升 × 0.25 元／升＝175 元；假设毛利 1,025 元；恢复原值回 400／800 | `hypothetical-1440.png`、`hypothetical-390.png` |
| 核价记录展开／收起 | 通过：可查看核对历史，状态不变化 | `interaction-results.json` |
| 重置场景 | 通过：确认弹窗说明影响范围；取消可返回，确认后恢复默认主线 | `reset-dialog-1440.png`、`reset-dialog-390.png` |
| 桌面与手机布局 | 通过：40 张稳定截图，1440／390px 均无横向溢出，脚本及控制台错误为 0 | `layout-results.json`、两份操作结果 JSON |
| 三分钟剧本一致性 | 通过：主线数字、证据顺序、人工决定、撤权刷新及真实／模拟边界均与业务稿和修正后页面一致；剧本未改 | `oil-demo-script.md`、`oil-quote-business-case.md`；主线、冲突及撤权截图 |

上述截图通配符仅指 `.local/audit-oil-final/` 下同名文件。主情景 8／8 通过；按钮与状态检查 48／48 通过，其中包含八个情景按钮分别重复点击后正文一致。停止和撤权后的两次 409 是预期结果。

## 自动检查

| 检查项 | 结果 | 证据 |
|---|---|---|
| 油价相关单元与 Runtime 测试 | 通过：79／79 | `node --test --test-concurrency=1 test/business.test.ts test/desks.test.ts test/runtime.test.ts` |
| 现有浏览器集成审计 | 通过：业务、隔离、并发、桌面与手机组均通过；新增“运价证据状态与不适用通知”通过 | `node test/audit-integration.mjs`；`test/audit-integration.mjs` 对应用价场景 |
| `npm run verify`：类型、lint、构建 | 通过 | 2026-12-27 完整命令输出 |
| `npm run verify`：完整测试 | 未全通过：387 通过、1 失败、1 跳过；唯一失败为已有 `agent-browser` 滚动用例 | `test/agent-browser.test.ts:66-93`；失败点为第 90 行缺“尾部材料” |
| 完整 `npm run acceptance` | 未全通过：34 组均执行，33 组通过、1 组失败；失败仅为 unit 中已有的 `agent-browser` 用例 | `.local/acceptance/summary.json`、`.local/acceptance/unit.log` |

任务3完整复跑使用 Node.js 24.4.1；34组全部执行，未运行0组。unit 为389项中387通过、1失败、1跳过，行／分支／函数覆盖率分别为89.34%／85.69%／88.49%。与上一轮相比没有新增失败。

### 完整 acceptance 分组结果

| 检查项 | 结果 | 证据 |
|---|---|---|
| typecheck | 通过 | `.local/acceptance/typecheck.log` |
| lint | 通过 | `.local/acceptance/lint.log` |
| build | 通过 | `.local/acceptance/build.log` |
| unit | 失败：387通过、1失败、1跳过；失败为已有滚动用例 | `.local/acceptance/unit.log` |
| replay | 通过 | `.local/acceptance/replay.log` |
| browser | 通过 | `.local/acceptance/browser.log` |
| workspace-ui | 通过 | `.local/acceptance/workspace-ui.log` |
| codex-live-check | 通过 | `.local/acceptance/codex-live-check.log` |
| codex-studio-audit | 通过 | `.local/acceptance/codex-studio-audit.log` |
| codex-studio-browser | 通过 | `.local/acceptance/codex-studio-browser.log` |
| codex-privacy-audit | 通过 | `.local/acceptance/codex-privacy-audit.log` |
| codex-deployment-audit | 通过 | `.local/acceptance/codex-deployment-audit.log` |
| codex-load-audit | 通过 | `.local/acceptance/codex-load-audit.log` |
| codex-recovery-audit | 通过 | `.local/acceptance/codex-recovery-audit.log` |
| codex-reconnect-audit | 通过 | `.local/acceptance/codex-reconnect-audit.log` |
| codex-live-reconnect | 通过 | `.local/acceptance/codex-live-reconnect.log` |
| codex-team-audit | 通过 | `.local/acceptance/codex-team-audit.log` |
| codex-ops-audit | 通过 | `.local/acceptance/codex-ops-audit.log` |
| codex-watch-audit | 通过 | `.local/acceptance/codex-watch-audit.log` |
| codex-research-audit | 通过 | `.local/acceptance/codex-research-audit.log` |
| codex-research-crm-browser | 通过 | `.local/acceptance/codex-research-crm-browser.log` |
| codex-research-policy-pages | 通过 | `.local/acceptance/codex-research-policy-pages.log` |
| codex-research-bid | 通过 | `.local/acceptance/codex-research-bid.log` |
| companion-browser | 通过 | `.local/acceptance/companion-browser.log` |
| team-browser | 通过 | `.local/acceptance/team-browser.log` |
| meeting-room-browser | 通过 | `.local/acceptance/meeting-room-browser.log` |
| meeting-guests-browser | 通过 | `.local/acceptance/meeting-guests-browser.log` |
| team-handoff-browser | 通过 | `.local/acceptance/team-handoff-browser.log` |
| live-policy-browser | 通过 | `.local/acceptance/live-policy-browser.log` |
| computer-form | 通过 | `.local/acceptance/computer-form.log` |
| computer-report | 通过 | `.local/acceptance/computer-report.log` |
| computer-workspace | 通过 | `.local/acceptance/computer-workspace.log` |
| bridge-web | 通过 | `.local/acceptance/bridge-web.log` |
| service-check | 通过 | `.local/acceptance/service-check.log` |

首次运行浏览器集成审计时，匹配项目锁文件的 Chromium 尚未安装，浏览器组未执行；按 README 安装后完整重跑通过。该次环境未就绪不计为产品失败。

## 已有 `agent-browser` 失败：只读排查

- 实测视区高 610px，首次向下滚动 458px 后，“下方操作”位于视区内，“尾部材料”顶部约为 608.875px、底部约为 630.875px；第一次观察只读到按钮。
- 第二次向下滚动后，尾部文字顶部约为 571.875px，`observe()` 可同时读到按钮和尾部材料。
- 直接原因是单次 75% 视区滚动没有把测试尾部完整带入可读视区，不是油价页面或本次修改引入。滚动实现见 `server/agent/browser.ts:508-515`，当前视区正文筛选见 `server/agent/browser.ts:160-181`；`docs/agent-browser.md:21` 也明确长页面需要滚动。
- 分支责任核对：`36e7ab0..09d98ce` 对 `test/agent-browser.test.ts` 和 `server/agent/browser.ts` 无差异，本分支没有修改这两处。
- 建议修复范围：`test/agent-browser.test.ts:87-92`。第一次滚动后检查按钮，再滚动一次检查尾部；随后按需要返回顶部。是否采用由队长决定，本轮未修改该测试或 `server/agent/browser.ts`。

## 设计待确认（本轮未改）

| 检查项 | 结果 | 证据 |
|---|---|---|
| 关闭备稿后的展示方式 | 待确认：角标已变为“仅建议”，完整稿件样式的卡片仍保留；需决定是改为简明结果还是保留建议卡 | `src/flows/Pricing.tsx` 的 Verified 卡片；`grant-off-*.png` |
| 冲突中的“08:10 两个回调”按钮 | 待确认：按钮可点击但状态不变；需决定禁用还是保留作去重演示 | `interaction-results.json` 的“普通回调不能解决冲突”；`conflict-*.png` |
| 条款更新的信息位置 | 待确认：合同换版提示目前位于“供油商原文”卡片；需决定是否移到线路合同区域 | `src/flows/Pricing.tsx` 的供油商原文条件文案；`edit-*.png` |

## 边界

真实规则、状态机、权限判断、409 拒绝和本机持久化已运行。真实模型判断、企业身份源、真实通知、客户发送、外部写入和预期业务价值均未在本轮验证。
