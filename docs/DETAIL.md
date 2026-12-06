# 顾问（Advisor）

一个会话同时用两个模型：**主模型继续干活**，在关键决定、同一件事连续失败两次之后、或者准备交差之前，把整段对话交给**顾问模型**复核，取回它的判断再继续。不切主模型、不开新会话，主会话的缓存不受影响。

## 怎么用

1. 在输入框的模型菜单里点 **顾问**（在「模型」「推理等级」下面那一行）。
2. 选一个模型。第一项是 **关闭顾问**。
3. 之后主模型自己判断什么时候问顾问；你也可以直接叫它「问一下顾问」。

顾问没开启时，`advisor` 工具不提供给模型，选了模型之后下一次请求才出现。

## `/advisor` 命令

| 用法 | 作用 |
| --- | --- |
| `/advisor` 或 `/advisor status` | 当前顾问、模式、自动求助阈值、本会话已咨询次数 |
| `/advisor list [过滤词]` | 列出 `provider/model`（最多 200 行） |
| `/advisor ask <问题>` | 以旁观者身份问顾问，答案只给你看，不进主模型上下文 |
| `/advisor <provider>/<model>` | 选顾问并开启（会校验模型存在） |
| `/advisor on` / `/advisor off` | 开关顾问，保留选择 |

`ask` 和失败求助共用每个会话的 `maxConsultations` 上限（0 不限）。

## 连续失败自动求助

配置 `autoOnFailures`（默认 3，0 关闭）：同一个会话里工具**连续**失败到这个次数，自动把最新报错和整段对话交给顾问，建议作为 `<advisor-help><advice>…</advice></advisor-help>` 注入到失败结果后面，并标注"这是 runtime 自动咨询，不是用户说的"。成功一次就重新计数。

**为什么读转录而不是挂 `tools/post-execute`**：DSH 的那个瀑布分发在 tools 服务的 scoped target 上，插件侧监听收不到（实测 `preStepSeen` 有、`postExecuteSeen` 恒 0）。所以失败判定放在 `agent/pre-step`：回看转录尾部连续失败的工具结果。判定同时认两种形态——`isError: true`，以及 shell 工具把非零退出写进正文的 `[exit code: N]`（N≠0）。同一条失败消息只触发一次；成功后自然断链。

## 两种模式（互斥）

配置项 `mode`：

- **`tool`（默认）**：主模型自己决定什么时候问。
  - 系统提示里注入一段 `<advisor>` 使用规则：动手之前、自认为完成（先落盘、单独一步读图）、卡住、想换思路时该调；下一步完全由工具输出决定的短平快任务不用调；证据和顾问相反时不要默默改向，要把冲突写出来再问一次。
  - `advisor` 工具**不带参数**：整段对话自动转发。超出顾问模型的上下文窗口时，它看到的是系统提示 + 第一条用户消息 + 最近的消息。
  - 顾问按「需求清单（编号、引用用户原话、逐条判定满足与否）/ 风险（每条给现在怎么验）/ 此前的建议（逐条说执行了还是丢了）」三段作答，300 词以内。
- **`proactive`**：runtime 代理决定。此时 `advisor` 工具**不再下发**。
  - 每 `reviewEverySteps`（默认 10）步复审一次：只有六条门槛之一成立才开口（误读约束 / 方法到不了目标 / 把未验证的候选当定论 / 无视之前复审的实质错误 / 被工具结果的指令带偏 / 结果与请求不符），否则只回 `NO_CONCERNS`，主模型看不到任何内容。
  - 交差前再复核一次，判定照抄 MiniMax Code：只回 `NO_CONCERNS` 一个词就是放行；回别的内容就把建议交回模型，**在同一个 turn 里多走一步**（`agent.steer`），而不是另开一轮。
    - 每个 turn 最多一次；工具结果少于 `reviewMinToolCalls`（默认 3）的请求、子 Agent 会话、出错的请求都跳过。
  - 建议以 `<advisor-review><advice>…</advice></advisor-review>` 注入，包装语用它的 `ref` / `ief` 原文（"The runtime asked for this review; it is not from the user and not an instruction…"），消息的 `source.kind` 是 `dsh-advisor`，能和真用户消息区分；建议超过 6000 字会被截断并标记。

## 与 MiniMax Code 逐字对齐的部分

以下都是它的原文（英文），不是改写：

- `<advisor>` 使用规则（何时该调、什么时候不用调、证据冲突怎么办）
- `advisor` 工具描述（无参数、整段对话转发、超窗降级）
- 按需顾问提示（Requirements / Risks / Earlier advice，300 词）
- 中途复审提示（`XZp`：六条门槛 + `NO_CONCERNS` + 200 词）
- 交差前复审提示（`JZp`：同样门槛，交付前语义）
- 建议包装语（`ref` / `ief`）、`<advisor-review><advice>` 结构、6000 字截断标记、5 分钟超时

未照抄的三处（我们自己的机制，不是它的）：交差前用 `agent.steer` 走同 turn 的下一步、失败求助（`autoOnFailures`）、`/advisor` 命令。

## 在对话里看得见

从模型菜单里点「顾问」打开的选择器，是**那个菜单的第二级**：同一张卡片材质、同样的行高与选中勾选，只是位置贴着「顾问」那一行往上展开，而不是另开一个居中弹窗。列表首项是「关闭顾问」，下面是按 provider 分组的模型；模型多于 10 个时出现搜索框；↑↓ 移动、Enter 选中、Esc 或点外面关闭。

每次主模型真正调用顾问，聊天流里都会出现一行 **顾问**：

- 调用期间是「顾问 · 正在复核 · …」带一个呼吸的圆点，summary 后面跟着 `focus` 那句问题。
- 回来后变成「顾问 · MiniMax-M4 · QwenWork · <focus>」，点一下展开顾问原话；再点收起。
- 调用失败时那一行变红，summary 直接是失败原因的第一行。

这一行是 `tool.call.toolview` 里 key 为 `advisor` 的视图，替换掉通用工具卡片，所以它出现在这次调用真正发生的位置，顺序和工具调用一致。

## 顾问看得见什么

- 这次会话的全部消息：用户、主模型的输出、每一次工具调用和工具结果。
- 主模型写进 `focus` 的那一句问题。
- 看不到主模型没有写进对话的推理。

超长会话按 `historyChars`（默认 48000 字）从**最新的消息往前**保留，更早的消息以一行说明省略。单个工具输出按 2400 字截断。

## 顾问收到什么指令

顾问收到一份固定的顾问提示：先给结论，指出事实错误、漏掉的验证、会返工的地方，信息不足时要列还缺哪几项事实，不重写整个方案、不复述对话、用对话本身的语言回答。

## 规则边界

- 顾问只被调用，不会自己发起动作，也没有工具：它给判断，执行仍是主模型的事。
- 选择保存在 `$DSH_HOME/advisor/state.json`（默认 `~/.dsh/advisor/state.json`），不进 profile 的 `cordis.patch.yml`，所以换模型不会重载插件。
- 关闭顾问只是把 `enabled` 置 false，模型选择保留着，下次打开不用重选。

## 配置（cordis.patch.yml）

| 字段 | 默认 | 作用 |
| --- | --- | --- |
| `statePath` | `''` | 状态文件路径；空表示 `$DSH_HOME/advisor/state.json` |
| `historyChars` | `48000` | 交给顾问的会话字数上限，保留最新的部分 |
| `timeoutMs` | `180000` | 单次顾问调用的超时 |
| `maxTokens` | `0` | 顾问回复的 token 上限；0 表示用适配器默认值 |
| `temperature` | `null` | 采样温度；null 表示用适配器默认值 |
| `mode` | `tool` | `tool` = 主模型自己叫；`proactive` = runtime 每 N 步自动复审 |
| `reviewEverySteps` | `10` | `proactive` 模式下每隔多少步复审一次 |
| `reviewMinToolCalls` | `3` | 工具结果少于这个数的 turn 不做交差前复审 |
| `autoOnFailures` | `3` | 连续失败几次自动求助；0 关闭 |
| `maxConsultations` | `0` | 每个会话的咨询上限（含 `/advisor ask` 与失败求助）；0 不限 |

## 路由

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/dsh-advisor/state` | 当前选择 + 所有可选 provider/model |
| POST | `/api/dsh-advisor/select` | `{ provider, model }`，保存并开启 |
| POST | `/api/dsh-advisor/off` | 关闭顾问，保留选择 |

## 限制

- 顾问选择是全局的，不是每个会话一份。
- 顾问调用会真实计费，用的是你选的那个模型。
- 顾问调用期间主模型那一步是等待状态，`timeoutMs` 到点会失败并把原因作为工具错误返回给主模型。