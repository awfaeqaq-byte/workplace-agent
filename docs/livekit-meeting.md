# 让管家独立参加本机语音会议

Nexus 可以在这台电脑上启动一个临时 LiveKit 房间。管家以独立、可见的身份进入，只听已同意转写的发言人。每位发言人拥有单独的麦克风连接。会后，纪要中的行号可以展开到带姓名和时间的原话。

**适用范围**为本机工作区、同一场会议、一个管家，最多八位发言人。每个浏览器标签页最多发布一路声音。发言人用自己输入的姓名标记，姓名未经企业身份系统认证。如果大家共用一支话筒，请选「现场听会」。重复打开同一支物理麦克风可能重复收音。浏览器标签分轨不能分辨同一支话筒前的不同人。

已有的飞书、腾讯会议、Meet、Teams 或 Zoom 会议可使用「共享会议声音」，在浏览器选择已加入的会议标签并勾选音频。本机 LiveKit 入口不会自动加入这些外部房间。独立接入现有第三方会议的调研和限制见 [Vexa 兼容性说明](vexa.md)。

## 安装一次

在项目根目录按 [README](../README.md) 安装依赖。首次准备本机语音和会议组件时运行以下命令。已有可用的语音模型时可跳过第二行。

```sh
node scripts/install-livekit.mjs
node scripts/meeting-speech.mjs install --accurate --punctuation
node scripts/meeting-speech.mjs check
```

安装器只将会议程序写到项目的 `.local/livekit/`。下载与解包依赖 `curl` 和 `tar`，按当前平台核对固定发布包的 SHA-256，再检查二进制版本。不会注册系统服务。已有同平台、同版本的官方包，可运行 `node scripts/install-livekit.mjs --archive /path/to/archive` 离线安装。

| 平台 | 发行来源 | 验证范围 |
| --- | --- | --- |
| Apple Silicon，macOS 15 或 26 | [Homebrew livekit](https://formulae.brew.sh/formula/livekit) 的 ARM64 bottle | macOS 26 已验证下载包、启动、WebRTC 和中文纪要 |
| Linux 或 Windows，x64 和 ARM64 | [LiveKit Server 1.14.1](https://github.com/livekit/livekit/releases/tag/v1.14.1) | 固定了发布包及校验值，未在这些系统实测 |
| 其他环境 | 由管理员提供兼容的本机程序 | 启动 Nexus 前将 `NEXUS_LIVEKIT_BIN` 设为可信二进制的绝对路径。建议使用同一版本 |

## 进行一次会议

1. 打开本机「会议跟进」，点「设置邀请」，保留「结束时生成本机纪要」。确认有权交给当前岗位管家后，点「邀请入会」。
2. 选择「独立入会」，取得所有参会者同意后勾选声音授权。点「打开本机会议室」，再点「请管家入会」。此时麦克风仍关闭。
3. 发言人自己填写姓名、勾选转写同意并点「以本人身份开麦」。本机其他标签页可从同一工作区打开这场会议，选择独立入会，仅执行自己的开麦步骤。管家侧显示每人音轨的连接状态。
4. 核对「转写记录」中的原话。要完整保留最后一段，请先等它出现或直接点「结束并生成纪要」。发言人点击「关闭麦克风」即撤回当前连接，尚未提交的语音尾段将丢弃。
5. 点击「第 n 行」查看依据。机器转写需要复核，尤其是姓名、金额和时间。音轨不会直接触发对外操作或自动建职责。需要长期留存时自行选择保存或导出。

「停听并离会」会关闭本机房间和所有麦克风连接，已转写文字仍在当前 Nexus 会议内。可再次邀请或切换输入方式。「撤销会议授权」会停止整场接收并按 [会议规则](meeting-room.md) 清理暂存。

## 技术边界

- [授权及进程控制](../server/meetings/livekit.ts) 只接受本机请求，由现有会话、工作区、身份版本和本场授权共同校验。启动后再次校验，失败即关闭。每场使用随机房名和签名密钥，不接收用户传入的服务器地址。
- [浏览器连接](../src/livekit-session.ts) 使用 `livekit-client/core` 2.26.3 的两个独立 CoreRoom。管家不可发音、发数据或修改身份，发言人只能发布麦克风、不可订阅。默认关闭自动订阅及公共 ICE 服务，仅接受本场管家标记匹配且具有音频授权的麦克风。Chrome 的远程音轨经静音解码器交给 Web Audio，避免设备回放。
- 信令仅监听 `127.0.0.1:17880` 的 TCP，媒体仅监听 `127.0.0.1:17881` 的 UDP。禁用通配地址的 ICE TCP 监听，限制媒体 IP 仅为回环，前端 CSP 仅为本机加入固定信令端口。占用端口时不接管旧进程。
- 入场票据限一房，有效期 20 秒。已连接的客户端每 8 秒由 Nexus 复核权限，24 秒未续租时回收，清理检查间隔 2 秒。票据过期本身不会强制断开已建立的连接。整场关闭会停止服务并废弃签名密钥。即使 Nexus 进程被强制结束，[守护程序](../scripts/livekit-guard.mjs) 也会在 IPC 断开后结束自己启动的服务。
- 本机语音分段和纪要不需要外部账号。选择额外的联网整理功能时，按界面单独确认发送范围。LiveKit 的[服务端](https://github.com/livekit/livekit)、[浏览器 SDK](https://github.com/livekit/client-sdk-js) 和 [Node SDK](https://github.com/livekit/node-sdks) 均为 Apache 2.0。升级 SDK 时需复测轻量入口、授权和 WebRTC。

## 可重复验收

以下几组测试请按顺序运行。浏览器和生命周期测试要求这两个端口空闲。它们只操作隔离测试服务，不打开任何外部会议。

```sh
node --test test/livekit.test.ts
node test/livekit-lifecycle.mjs
node test/livekit-browser.mjs
npm run build
node test/meeting-livekit-e2e.mjs
```

| 检查 | 应观察到的结果 |
| --- | --- |
| 授权 | 非本机、失效身份、伪造媒体来源、未同意和过期会议被拒绝 |
| 生命周期 | 正常关闭、到期和测试主进程被强制结束后，都能重新绑定 TCP 与 UDP |
| 真实 WebRTC | 两个 Chromium 页面发布 440 Hz 和 750 Hz 合成音，管家分别收到，两名发言人无法互听。单人离开不影响另一人 |
| 真实中文纪要 | macOS 用系统 Tingting 合成两段不同的普通话，走隔离数据库、真实房间、AudioWorklet 和本机识别。核对决议、待办及两条逐字引用。测试不授予物理麦克风权限 |

本机若同时在开发前端，可用 `node_modules/.bin/vite build --outDir .local/livekit-test-dist` 后运行 `NEXUS_UI_DIR=.local/livekit-test-dist node test/meeting-livekit-e2e.mjs`。测试截图存于 `.local/research-check/meeting-livekit-voices.png` 和 `.local/research-check/meeting-livekit-minutes.png`。
