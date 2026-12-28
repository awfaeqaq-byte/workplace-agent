# 云电脑中断后，如何核对任务与文件

适用于已配对的本机 macOS 工作台。打开[任务进度](runtime-tasks.md)查看原操作，再到「云电脑」核对当前网页和工作文件。**看到「已中断」时，先检查已经产生的文件和页面变化。** 停止进程不会撤销已经完成的写入。

| 遇到的情况 | 工作台如何处理 | 可核对的结果 |
| --- | --- | --- |
| 提交后网页断线 | 已受理且带操作编号的任务可继续执行。重复提交相同编号和内容只返回原回执 | 刷新后按原编号查看进度。修改过的命令不能使用原编号 |
| 点击停止 | 核对当前任务编号后取消。终端等待进程组结束，再刷新文件列表 | 旧任务的停止按钮不会影响下一条命令 |
| 执行服务异常退出 | 独立的守护进程在专用连接断开后停止这条命令及其子进程。重启后，仍在运行的旧记录显示为已中断 | 原步骤保留，命令不会自动重跑。检查产物后再决定是否重新发起 |
| 切换岗位 | 停止原桌面的活动，拒绝迟到的页面正文和文件内容，取消仍在等待派发的输入 | 切回原岗位可查看已有文件。中断的导入会清理本次未写完的新文件，不覆盖同名文件 |

## 验证

在项目根目录执行以下命令。测试使用临时工作区、独立的 PostgreSQL 和本地模拟网页。macOS 专属用例需要系统沙箱和 Chromium。

```sh
node --test --test-concurrency=1 test/desktop-*.test.ts test/runtime-turns.test.ts
```

- [进程组测试](../test/desktop-runner.test.ts)强制结束一次性测试服务所在的独立进程组。后台子进程即便提前关闭了输出，也不能再改写新任务的文件。
- [服务重启测试](../test/desktop-recovery.test.ts)在同一个临时数据库上重启执行服务，核对中断回执、同号重试、旧取消请求和最终文件内容。
- [岗位切换测试](../test/desktop-boundary.test.ts)让页面读取、滚轮定位与文件访问分别停在授权变化的时刻，检查旧请求收到工作区失效提示。

## 设计依据

[Orca 对已关闭窗格的检查](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/persistence/terminal-topology/pane-ownership/closed-pane-binding-fence.ts#L236-L249)防止迟到的操作重建已关闭的绑定。[nanoMuse 的命令取消](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/tools/shell.py#L366-L405)清理整组子进程。李博杰《深入理解 AI Agent》中文版第 6.2、10.4 节讨论了执行器的取消信号和子任务清理。

Nexus 在[请求入口](../server/desktop/http.ts)核对会话，在[画面输入](../server/desktop/display.ts)中再次确认当前文档和桌面仍有效。[每条命令的守护进程](../server/desktop/runner-guard.ts)只管理本次启动的进程组，重启时不会读取历史进程号来终止进程。
