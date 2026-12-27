<p align="center">
  <img src="docs/images/banner.png" alt="Agent Console: run a team of AI coding agents from one window" width="100%">
</p>

<p align="center">
  <b>A local Windows desktop app for running a team of AI coding agents (Claude Code, Codex CLI, Gemini CLI) side by side, keeping an eye on them, and talking to them from your phone.</b>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> · <a href="#talking-to-your-team-from-your-phone">Talk to them from your phone</a> · <a href="#security-and-privacy">Security</a> · <a href="LICENSE">MIT license</a>
</p>

---

## Contents

- [Why this exists](#why-this-exists)
- [Features at a glance](#features-at-a-glance)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Views and layouts](#views-and-layouts)
- [Agent status](#agent-status)
- [Pipeline Guardian](#pipeline-guardian)
- [Routing view](#routing-view)
- [Control endpoint (talk to your agents from anywhere)](#control-endpoint-talk-to-your-agents-from-anywhere)
- [Optional integrations](#optional-integrations)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Security and privacy](#security-and-privacy)
- [Development](#development)
- [FAQ](#faq)
- [Contributing](#contributing)
- [License](#license)

---

## Why this exists

It starts with one agent. Then a second one, because the first is busy. A week later you have nine terminal windows, one of them has been politely waiting for a `y/n` since lunch, and you do not know which.

One AI assistant in one chat window makes *you* the loop: you paste, it answers, you paste the error back. A small team of agents (a lead that plans and reviews, builders that write code, a reviewer, a researcher) can work through a whole task while you are away. The hard part is everything around the agents:

- 6 to 12 command-line agents means 6 to 12 terminal windows that get lost behind each other.
- You cannot tell at a glance who is working, who is waiting for a permission prompt, and who has hit a usage limit.
- When something in the pipeline silently stops (a log that stops moving, a service that is down, a task nobody picked up), nobody notices for hours.
- You want to send the lead a message from your phone without opening a remote desktop session.

Agent Console is the one window we built for that. It runs every agent in an embedded terminal, keeps them alive while you switch between them, shows their real state, watches the rest of your pipeline with read-only health checks, and exposes a small, locked-down local API so a chat bot can relay your messages into the right agent.

## Features at a glance

<p align="center">
  <img src="docs/images/grid-view.png" alt="Illustration: agents in a 2x2 grid with a grouped sidebar and a send bar" width="90%">
  <br><sub><i>Illustration of the terminal grid (not a screenshot).</i></sub>
</p>

| | |
|---|---|
| **One window, many agents** | Each agent gets its own embedded terminal, project folder, provider and model. Terminals keep running while you switch views. |
| **Grid layouts** | 1, 2, 4, 6 or 9 panes. Drag panes to swap them, drag agents from the sidebar into a pane, focus one pane with `Ctrl+Shift+F`. Layouts are remembered per config profile. |
| **Three providers** | Claude Code (`claude`), Codex CLI (`codex`), Gemini CLI (`gemini`, or `agy` as the executable). Per-pane model picker from `config/providers.json`. |
| **Real status** | `working`, `idle`, `needs you` (a prompt is waiting), `limit hit`, `exited`, `crash loop`. A strip under the top bar lists every agent that needs a human. |
| **Crash-loop protection** | Three unrequested non-zero exits in ten minutes pause automatic restarts with back-off (10, 20, 40, 60 minutes). |
| **Save all** | One click (or one API call) types a "save your state" line into every running agent before you restart the machine. |
| **Pipeline Guardian** | Read-only health checks for logs, pm2 apps, HTTP health endpoints, Windows scheduled tasks and a task board. No language model involved. |
| **Wake nudges** | Spots an agent that has an open task but has printed nothing for 20 minutes and, if you opt in, types a wake-up message into it. |
| **Phone relay** | A loopback-only, token-protected control endpoint lets a chat bot type one sanitized line into an agent's terminal. |
| **Themes** | Customize interface and terminal colors; export and import themes as JSON. |
| **Private by design** | Runs locally. No telemetry, no hosted service, no uploads. |

## How it works

```mermaid
flowchart LR
    subgraph Desktop["Agent Console (Electron)"]
        UI["Renderer<br/>sidebar · grid · Guardian · Routing"]
        Main["Main process"]
        PTY["PTY manager<br/>(node-pty)"]
        G["Guardian<br/>(read-only probes)"]
        CS["Control server<br/>127.0.0.1 + token"]
        UI <--> Main
        Main --> PTY
        Main --> G
        Main --> CS
    end
    PTY --> A1["Claude Code agent"]
    PTY --> A2["Codex CLI agent"]
    PTY --> A3["Gemini CLI agent"]
    G -. reads .-> Logs[("log files")]
    G -. reads .-> PM2[("pm2 apps")]
    G -. GET .-> HTTP[("health URLs")]
    G -. reads .-> Tasks[("scheduled tasks /<br/>task board")]
    Bot["Your chat bot<br/>(optional)"] -- "POST /agents/Lead/send" --> CS
```

- **Main process** loads your config, starts and stops agents, and owns every terminal.
- **PTY manager** runs each provider CLI in a real pseudo-terminal (xterm.js on screen), in the agent's own folder.
- **Guardian** runs read-only probes on a timer and builds one health snapshot.
- **Control server** is off by default. When on, it listens only on loopback with a random port and a fresh random token.

### Talking to your team from your phone

<p align="center">
  <img src="docs/images/relay.png" alt="Illustration: phone message goes through a relay bot to the lead agent's pane and a reply comes back" width="90%">
  <br><sub><i>Illustration of the relay flow (not a screenshot).</i></sub>
</p>

```mermaid
sequenceDiagram
    participant You as You (phone)
    participant Bot as Relay bot (your code)
    participant AC as Agent Console (127.0.0.1)
    participant Lead as Lead agent pane
    You->>Bot: "check the build"
    Bot->>AC: POST /agents/Lead/send {text, from}<br/>x-console-token
    AC->>AC: strip control chars, 1 line, rate limit
    AC->>Lead: types the line + Enter
    Lead-->>Bot: posts a reply with your bot's own tool
    Bot-->>You: "Build passed, deployed"
```

The console only *delivers* the line. Everything the agent then does is governed by the agent CLI's own permission system, exactly as if you had typed it.

## Quick start

### Requirements

- Windows 10 or 11
- At least one agent CLI installed and signed in, available on `PATH` (npm `.cmd` shims are fine):
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code): `claude`
  - [Codex CLI](https://github.com/openai/codex): `codex`
  - Gemini CLI: `gemini` (or `agy`)
- [Node.js](https://nodejs.org/) 22 or newer, with npm

### Install

There is no ready-made installer yet. You run it from source, or build an installer yourself with `npm run dist`.

```bash
git clone https://github.com/Korivash/agent-console-public.git
cd agent-console-public
npm install
npm start
```

### First launch

1. The setup screen detects which provider CLIs are installed.
2. Add an agent: name, project folder, provider, model and color.
3. Press **Start**. The agent's CLI opens in its own terminal pane.
4. Add more agents under **Settings > Manage agents**, then pick a grid layout (View 1 / 2 / 4 / 6 / 9).

Provider accounts, subscriptions and logins are handled by each CLI, never by Agent Console.

## Configuration

Your settings live in `%APPDATA%/agent-console/config.json`. [`config/example.json`](config/example.json) is a complete starting point with three generic agents:

```json
{
  "agents": [
    { "name": "Claude Agent", "provider": "Claude Code", "model": "sonnet", "cwd": "C:/work/project", "color": "#d97757" },
    { "name": "Codex Agent", "provider": "Codex", "model": "gpt-6-sol", "cwd": "C:/work/project", "color": "#6ea8fe" },
    { "name": "Gemini Agent", "provider": "Gemini", "model": "gemini", "cwd": "C:/work/project", "color": "#72c09a" }
  ],
  "plugins": { "crewBoard": false, "hubActivity": false, "pipelineBrain": false, "controlEndpoint": false, "guardian": false },
  "control": { "filePath": "" }
}
```

### Agent fields

| Field | Required | Description |
|---|---|---|
| `name` | yes | Unique display name; also used in the control API path. |
| `provider` | no | `Claude Code` (default), `Codex` or `Gemini`. |
| `model` | no | Model id passed as `--model <id>` unless you set `args`. |
| `cwd` | no | Folder the agent runs in. Defaults to `<agentsRoot>/<name>` when `agentsRoot` is set. |
| `color` | no | Accent color for the sidebar and pane header. |
| `group` | no | Sidebar group (for example `Lead`, `Build`, `Research`). |
| `exe` | no | Command name or full path, to override the provider's default executable. |
| `args` | no | Full argument list; replaces the generated `--model` arguments. |
| `startupPrompt` | no | A first message typed into the agent when it starts (for example "Read your task file and start"). |
| `permissionMode` | no | Claude Code only: appended as `--permission-mode <mode>`. |

### Top-level fields

| Field | Description |
|---|---|
| `agentsRoot` | Optional folder that holds one sub-folder per agent. |
| `startupPrompt` / `permissionMode` | Defaults for every agent. |
| `plugins` | Turns optional features on (all `false` by default). |
| `control.filePath` | Where the control endpoint writes its `{ port, token }` file (default `%APPDATA%/agent-console/control.json`). |
| `guardianConfig` | Path to a different Guardian file (default `config/guardian.json`). |
| `hub`, `paths` | File paths for the optional integrations below. Leave empty if you don't use them. |
| `departments` | Optional map from roster department to sidebar group: `{ "groups": { "SALES": "Sales" }, "fallback": "Other" }`. Defaults: Lead, Product, Media, Engineering, Ops/Research. |
| `loopKeywords` | Optional per-agent keywords used to filter `paths.loopLog`: `{ "AgentName": ["Keyword"] }`. |
| `researchDirs` | Optional per-agent research folders (must sit under `paths.researchRoot` or `paths.researchFeed`): `{ "AgentName": ["C:/path"] }`. |

### Models

The model picker in each pane header lists the models in [`config/providers.json`](config/providers.json). Add or rename models freely; each provider's `args` template uses `{model}`. A new model applies on the next start of that agent.

## Views and layouts

The top bar switches between **Terminals**, **Guardian**, **Routing** and (optional) **Brain**.

- **View 1 / 2 / 4 / 6 / 9** lays agents out as one pane, two side by side, 2x2, 3x2 or 3x3.
- Every pane has an agent picker. Drag a pane header onto another pane to swap them, or drag an agent from the sidebar into a pane.
- **Focus** (pane button, top bar or `Ctrl+Shift+F`) maximizes the selected pane; the same button returns to the grid.
- Changing the layout never starts or stops a terminal: existing terminals are moved between panes and re-fitted.

## Agent status

| Status | Meaning |
|---|---|
| `not started` | The agent has not been started in this session. |
| `working` | Output is flowing. |
| `idle` | Running, no recent output. |
| `needs you` | A permission or question prompt is on screen. |
| `limit hit` | The CLI reported a usage or rate limit, quota, overload, or a lost login. |
| `exited (code N)` | The session ended on its own. |
| `crash loop` | Three unrequested non-zero exits within ten minutes. Automatic starts pause for 10, 20, 40, then 60 minutes; the Start, Resume and Restart buttons keep working. |

Agents that need a human are listed in a strip under the top bar; click one to jump to its terminal. The window title shows the count.

## Pipeline Guardian

<p align="center">
  <img src="docs/images/guardian.png" alt="Illustration: Guardian health table with green, amber and red status pills and an alert banner" width="90%">
  <br><sub><i>Illustration of the Guardian view (not a screenshot).</i></sub>
</p>

The Guardian tab watches everything around your agents that must keep running, using **read-only probes and no language model**. Each component in [`config/guardian.json`](config/guardian.json) gets a color (green, yellow, red, grey = unknown) and the age of its last heartbeat. Add a component by adding an entry; no code change is needed.

### Component types

| Type | Checks | Fields |
|---|---|---|
| `file-age` | A log file that must keep changing. | `path`, `staleMin`, `warnMin` |
| `media-logs` | Daily `step-YYYY-MM-DD.log` files and their last `END step=... exit=N` line. | `dir`, `steps: [{ name, due }]` |
| `pm2` | pm2 apps that must be `online`. | `apps` |
| `sched-tasks` | Windows scheduled tasks and their last result. | `names`, `prefixes` |
| `http` | A URL that must answer. `expect: "health-json"` also requires `ok: true` and a ready flag. | `url`, `expect` |
| `crew-board` | READY tasks nobody picks up and RUNNING tasks without progress. | `readyWaitMin`, `runningStaleMin` |

Every component can have `everySec` (probe interval) and `restart` (a command shown with a **Copy** button). The app never restarts your services itself unless you explicitly set `autoRestart`.

```json
{
  "id": "api-health", "label": "API health", "team": "Ops",
  "type": "http", "url": "http://127.0.0.1:3000/health", "expect": "health-json",
  "everySec": 60, "restart": "pm2 restart api"
}
```

### Agents and wake nudges

The Guardian tab also lists each agent with its process state and the age of its last output. An agent with an open task that has printed nothing for `agents.asleepMin` minutes (default 20) is shown as **asleep**. **Wake** types `agents.wakeMessage` into its terminal. The per-agent **auto** box (off by default) does this automatically, at most once every `agents.autoWakeMinIntervalMin` minutes (default 30).

### Alerts

A banner under the top bar reports red components, crash-looping agents, CPU above `alerts.cpuLimitPct` for `alerts.cpuHoldMin` minutes, low disk (`alerts.diskMinGb`), and, if you configure them, an emergency file or a kill-switch file. The snapshot can be written to `output` every `tickSec` seconds so other tools (or your lead agent) can read it; leave `output` empty to keep it in memory.

## Routing view

The Routing tab answers "what did I ask for, and where did it go?": tasks you requested (id, title, assigned agent, state, age; closed ones stay visible for 48 hours), standing instructions from an optional owner-instructions file, and lines forwarded from the console. The lead's pane has a **Send to agent** box that forwards one line into another agent's terminal.

## Control endpoint (talk to your agents from anywhere)

Turn on `plugins.controlEndpoint`. On start the app:

1. listens on `127.0.0.1` on a **random port**,
2. generates a **new random token** (32 bytes) every launch,
3. writes `{ port, token, pid, startedAt }` to `control.filePath`.

Every request needs the `x-console-token` header **and** a matching `Host` header (`127.0.0.1:<port>` or `localhost:<port>`), which blocks DNS-rebinding tricks from web pages. POST bodies must be `application/json`.

| Method | Route | Body | Result |
|---|---|---|---|
| `GET` | `/agents` | | `[{ name, group, running, status, model, startedAt, exitCode }]` |
| `POST` | `/agents/<name>/send` | `{ "text": "<one line>", "from": "<label>" }` | Types the line into that terminal and presses Enter. Control characters are stripped, max 2100 chars, rate-limited; `409` if the agent isn't running. |
| `POST` | `/agents/<name>/restart` | `{}` (the lead needs `{ "includeLead": true }`) | Restarts one agent. |
| `POST` | `/agents/restart-all` | `{}` | Restarts running non-lead agents, 3 seconds apart. |
| `POST` | `/agents/save-all` | `{}` | Types a "save your state" line into every running agent. |

### Example (PowerShell)

```powershell
$c = Get-Content "$env:APPDATA\agent-console\control.json" | ConvertFrom-Json
$h = @{ "x-console-token" = $c.token }
Invoke-RestMethod "http://127.0.0.1:$($c.port)/agents" -Headers $h
Invoke-RestMethod "http://127.0.0.1:$($c.port)/agents/Lead/send" -Method Post -Headers $h `
  -ContentType "application/json" -Body '{"text":"Summarize what you did in the last hour","from":"phone"}'
```

### Example (Node.js)

```js
const c = JSON.parse(require('fs').readFileSync(process.env.APPDATA + '/agent-console/control.json', 'utf8'));
await fetch(`http://127.0.0.1:${c.port}/agents/Lead/send`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-console-token': c.token },
  body: JSON.stringify({ text: 'Run the test suite and report', from: 'chat-bot' }),
});
```

A chat bot (Discord, Slack, Telegram...) that only you can post to can call this to hand your messages to the lead. Make the bot accept messages from your own account only, and keep its token secret.

## Optional integrations

All off by default; enable only what you use and set their paths in `hub` / `paths`:

| Plugin | What it adds |
|---|---|
| `guardian` | The Guardian tab described above. |
| `crewBoard` | Shows each agent's current task from a command-line task board (`hub.crewTool`, `hub.crewAgents`). |
| `hubActivity` | Shows the latest activity rows per agent from a JSON status file (`hub.hubAgents`, `hub.hubStatus`). |
| `pipelineBrain` | A live, searchable timeline of everything a multi-agent pipeline logs (log lines, agent turns, proposals, digests), grouped by conversation. Built for an event-driven pipeline; adapt the parsers in `src/shared/brain.js` to your own log format. |
| `controlEndpoint` | The local control API above. |

With the plugins off, their tabs and buttons are hidden.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| `Ctrl+K` | Find an agent |
| `Ctrl+B` | Show or hide the agent list |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous agent |
| `Ctrl+Alt+1` / `2` / `4` / `6` / `9` | Grid layout |
| `Ctrl+1` ... `Ctrl+9` | Jump to pane n |
| `Ctrl+Shift+F` | Focus the selected pane / back to the grid |
| `Ctrl+Alt+L` | Focus the send box |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy / paste inside a terminal |

## Security and privacy

- **Local only.** No telemetry, no analytics, no hosted service, no uploads. Provider CLIs talk to their own providers under their own policies.
- **Loopback API.** The control endpoint binds to `127.0.0.1` only, uses a random port and a new 32-byte token per launch, compares tokens in constant time, checks the `Host` header, requires JSON bodies, rate-limits `/send`, and turns any input into one plain line (control characters, escape sequences and newlines removed).
- **Delivery, not execution.** The console never runs commands for a caller. It types a line into an agent; the agent CLI's own permission prompts and modes still apply.
- **Read-only health checks.** Guardian probes only read files, list processes, or send GET requests. Restart commands are shown, not run.
- **Your paths stay yours.** Optional integrations read only the paths you configure. Keep `config.json` and any personal profiles out of version control (see `.gitignore`).

## Development

```bash
npm install
npm start          # run the app
npm test           # unit tests (node --test)
npm run dist       # Windows installer (electron-builder, NSIS)
npm run portable   # portable build
```

Hidden-window helpers for UI work (they never start real agents or the control endpoint):

- `electron . --screenshot out.png --size 1400x850` captures the UI; add `--select <agent>`, `--config <file>`, `--shot-eval "<js>"` or `--shot-click "<selector>;<selector>"`.
- `electron . --selftest "<agent>" --config <file>` drives Start, Stop and Resume through the real renderer.
- When running from inside a Claude Code session, unset `CLAUDECODE` and `CLAUDE_CODE_*` first.

Project layout:

```
src/main       Electron main process: PTYs, Guardian, control server, config
src/renderer   UI: sidebar, grid, Guardian, Routing, Brain views
src/preload    the IPC bridge between the two
src/shared     pure logic shared by both (status detection, layouts, parsers)
config         example.json, providers.json, guardian.json
test           unit tests (node --test)
```

## FAQ

**Does it work on macOS or Linux?** It is built and tested on Windows. The core (Electron, node-pty, xterm.js) is cross-platform, but scheduled-task checks and some shortcuts are Windows-specific. Pull requests are welcome.

**Does it need API keys?** No. Each CLI uses its own login or subscription. Agent Console never sees your credentials.

**Can agents talk to each other?** Agents work on files in their folders; the lead can forward a line to another agent with **Send to agent** or through the control endpoint. How your team hands off work (task files, a task board, briefs) is up to you.

**Will it restart my production services?** No. Guardian shows restart commands with a Copy button. Nothing is run unless you explicitly enable `autoRestart` for a component.

**How many agents can I run?** As many as your machine and your subscriptions allow. In practice, heavy builds and test suites are what slow a machine down, not idle agents.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Please don't commit personal paths, tokens, credentials or private agent rosters.

## License

[MIT](LICENSE)
