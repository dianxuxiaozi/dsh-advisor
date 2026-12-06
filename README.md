# dsh-advisor

**One session, two models.** A cheap main model does the work; a stronger model
reviews it — on demand, every few steps, before delivery, or when tools keep
failing. For [DeepSeek Harness](https://github.com/deepseek-ai) (dsh) 0.2.x.

[简体中文](docs/DETAIL.md)

---

## Why

A strong model on every turn is expensive. A cheap model alone drifts: it misreads
a constraint, repeats a failing approach, declares half-finished work done. An
advisor is the middle path — the cheap model keeps the session, and a stronger
one is consulted only where judgement matters.

This is the same idea as MiniMax Code's advisor and Claude Code's `advisor` tool,
implemented entirely on the client side: **no provider-side advisor API**, so you
can pair any model with any model.

## What it does

| | |
| --- | --- |
| `tool` mode | The main model decides when to consult. A `<advisor>` rule is injected into its system prompt explaining when a consultation is worth the cost. |
| `proactive` mode | The *runtime* decides. Reviews every N steps and once before the turn closes; the main model gets no advisor tool at all. |
| Delivery review | Before a turn ends, the advisor checks the reply. Advice comes back as a steer inside the same turn, never as a new one. |
| Failure help | After N consecutive tool failures, the advisor is asked automatically and the advice is attached to the failing step. |
| `/advisor` | Pick a model, list the catalog, ask a question yourself, on/off, status. |

The advisor **never executes anything**. It has no tools, cannot read files, and
cannot run commands. It sees the transcript and returns prose.

## Install

```bash
git clone https://github.com/dianxuxiaozi/dsh-advisor.git
cd dsh-advisor
dsh plugin --profile web add .
```

Or from the Web GUI: **Plugins → Add plugin → pick this directory**.

Then pick the advisor model in the composer's model menu (**顾问 / Advisor** row,
below the model and reasoning rows), or with `/advisor <provider>/<model>`.

## Configure

```yaml
- id: dsh-advisor
  name: 'dsh-advisor'
  config:
    mode: proactive          # tool | proactive
    reviewEverySteps: 5      # proactive review cadence
    reviewTimeoutMs: 90000   # background reviews get a short budget
    timeoutMs: 300000        # user/failure consultations get the full budget
    autoOnFailures: 2        # 0 disables
    reviewMinToolCalls: 1    # turns with fewer tool results are not reviewed
    maxConsultations: 20     # per session, /advisor ask + failure help; 0 unlimited
    historyChars: 24000      # transcript budget, newest kept + the opening request
    maxTokens: 0             # 0 = adapter default
    temperature: null        # null = adapter default
```

The model choice itself is saved to `$DSH_HOME/advisor/state.json` — not to the
profile patch, so switching models does not reload the plugin.

## Choosing a pairing

The point is a *stronger* advisor than the main model. If you run a cheap model
as the main one, point the advisor at the strongest model you have access to;
`proactive` then buys you frontier-model judgement at cheap-model prices.

Cost scales with `reviewEverySteps`: every 5 steps of real work = one extra
strong-model call. A short task may cost two.

## What you see

Each consultation appears in the conversation as a **顾问 / Advisor** row:
running, then settled with the advisor's model name and the advice behind a
disclosure, or red with the reason when it failed.

## Tests

```bash
npm test
```

No credentials needed — both suites run against stubs.

## Credits

Prompt design follows MiniMax Code's advisor (`<advisor>` guide, the
Requirements / Risks / Earlier advice shape, the six review gates, the
`<advisor-review>` wrapper, the 6000-character cut). The dsh integration follows
[openadvisor](https://github.com/TryLoveMe/openadvisor)'s approach to the
`agent/turn-stopping` + `agent.steer` contract.

## License

MIT
