---
name: antigravity-codex-dsh-desk
description: 打开子代理控制台（Codex + DSH DeepSeek/Qwen），查看 Codex 5h/一周余额与 DeepSeek 本地余额，切换各自插件开关、模型（含 Qwen）、推理强度、权限与卡死超时阈值，或调用 DSH 子代理执行任务。
---

# 子代理控制台（Codex + DSH / Qwen）

## 1. 打开控制台面板
当用户要求打开 Codex / DeepSeek / Qwen 设置、查看余额/额度、切换总开关或模型参数时，直接调用 `antigravity-codex-dsh-desk_desk` 服务器的 MCP 工具 `open_agent_desk`。用户也可从左侧边栏或右侧栏 `+` 菜单点击 **「子代理控制台」** 打开。

在 macOS 上用系统 zsh 入口执行两个代理，全部使用双横线参数：

```sh
run="$HOME/.gemini/config/plugins/antigravity-codex-dsh-desk/scripts/run-agent-macos"
"$run" codex --mode read-only --cwd "$PWD" --prompt-file task.md
"$run" dsh --mode read-only --cwd "$PWD" --prompt-file task.md --output-file result.md
```

macOS 的单次覆盖参数有 `--provider`（DSH）、`--model`、`--effort`、`--timeout`、`--total-timeout`、`--max-thinking-sec`（DSH）及 `--session-id`。若 DSH 返回 77，请让用户在本机终端确认本次账号调用。

## 2. 委派给 Codex 子代理

当用户要求调用 Codex 且面板开关已开启时，Mac 用上面的 `codex` 入口，Windows 用 `scripts/run-codex-sol.ps1`。脚本读取面板的模型、推理强度、极速模式和超时设置。

## 3. 委派给 DSH（DeepSeek / Qwen）子代理

当用户要求调用 DeepSeek、DSH 或千问（Qwen）作为子代理，且面板中 `dsh.enabled` 为开启状态时，Mac 用上面的 `dsh` 入口，Windows 用 `scripts/run-dsh-agent.ps1`。脚本读取面板的渠道、模型、推理强度、权限和超时设置，并为本次调用通过 `--patch` 注入 `desktop/cordis.patch.yml` 中配置的自定义渠道。

**默认不思考（`off`），缺额替补用 `low`**。日常独立执行任务用 `off`。调度方先完成分析、拆解和决策，任务书只写明确可执行的动作。Codex 额度不足时，由主模型先把较复杂的任务拆成 2–4 个小步骤，DSH 最多切到 `low`（轻思考）。把大任务交给 `high` 或 `max` 容易触发长时间思考。

显式传入的推理强度优先于面板档位，未设置时用 `off`。临时 `--patch` 将所选档位应用到 DeepSeek 官方 API Key、账号渠道，以及 Qwen、GLM 等第三方渠道中支持思考的目标模型。

**单轮思考超时熔断（退出码 `125`）**。连续思考超过面板阈值时，脚本终止进程树。默认阈值为 60 秒，面板可设为 `0` 关闭熔断。收到 `125` 后立即把任务拆得更细，用 `off` 档重新委派。

可并发运行 2–4 个短生命周期实例。只读任务使用 `read-only` 模式，写入任务分别使用独立路径，再统一汇总。

Windows 调用示例

```powershell
powershell -ExecutionPolicy Bypass -File (Join-Path $HOME ".gemini/config/plugins/antigravity-codex-dsh-desk/scripts/run-dsh-agent.ps1") `
  -WorkDir "<项目根目录>" `
  -PromptFile "<任务文件.md>" `
  -OutputFile "<输出文件.md>"
```

以下是 Windows 脚本的单次覆盖参数。

- `-Provider deepseek-official` 或 `-Provider qwen`
- `-Model deepseek-flash` / `-Model qwen3.8-flash` / `-Model qwen3.7-plus` 等
- `-Mode read-only` 或 `-Mode workspace-write`
- `-ReasoningEffort off` 或 `-ReasoningEffort low`
- `-TimeoutSec 240`
- `-MaxThinkingSec 60`（单轮思考超时，`0` 关闭熔断）
- `-SessionId <id>`（续聊）
