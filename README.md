# Agent Console

Agent Console is a local Windows desktop app for running several AI coding agent command line tools in one window. Each agent has its own folder, provider, model, and embedded terminal. Terminals continue running while you switch between agents, and the sidebar tells you at a glance which agent is working, waiting for an answer, blocked by a provider limit, or has exited.

## Screenshots

Screenshots will be added after the first release review.

## Install

Download the Windows installer or portable ZIP from a release, run the installer (or extract the ZIP), then open Agent Console. On first launch, add an agent by choosing a name, project folder, provider, model, and color. The setup screen detects Claude Code, Codex, Gemini CLI, and agy; install a provider CLI separately and make sure it is available on PATH (npm `.cmd` shims are fine). Add or remove agents later under Settings > Manage agents.

## Providers

- Claude Code: `claude`
- Codex: `codex`
- Gemini CLI: `gemini` (agy can be set as the executable in user config)

The app starts each configured command in its selected project folder. Provider accounts, subscriptions, and authentication are managed by their respective CLI tools. The model picker in each terminal header lists the models from `config/providers.json`; edit that file to add models. A model chosen there is applied on the next start of that agent.

## Views and layouts

The top bar switches between Brain (optional), Terminals, Guardian and Routing. In Terminals, View 1 / 2 / 4 / 6 / 9 lays the agents out as one pane, two side by side, 2x2, 3x2 or 3x3. Every pane in a grid has a picker; drag a pane header onto another pane to swap the two, or drag an agent from the list into a pane. Focus (pane button, top bar, or `Ctrl+Shift+F`) maximizes the selected pane; the same button brings the grid back. Layouts are remembered per config profile. Changing the layout never starts or stops a terminal: wrappers are moved between panes and re-fitted.

## Pipeline Guardian

The Guardian tab lists every 24/7 component from [`config/guardian.json`](config/guardian.json) with its last heartbeat age and a color (green / yellow / red / grey = unknown). Component types: `file-age` (a log that must keep changing), `media-logs` (daily `step-YYYY-MM-DD.log` files and their last `END step=... exit=N` line), `pm2` (apps that must be `online`), `sched-tasks` (Windows scheduled tasks and their last result), `http` (a URL that must answer; `expect: health-json` also needs `ok: true` and a ready bot) and `crew-board` (READY tasks nobody picks up, RUNNING tasks without progress). Add a component by adding an entry; no code change is needed. Every probe is read-only and no language model is involved.

The same tab shows each console agent with its process state and the age of its last output. An agent that has an open crew task but has printed nothing for `agents.asleepMin` minutes (20) is "asleep". Wake types `agents.wakeMessage` into that agent's terminal; the per-agent "auto" box (off by default) does the same automatically, at most once per `agents.autoWakeMinIntervalMin` minutes (30). Services are never restarted by the app: the restart command is shown with a Copy button. Mark critical services so their restarts always need the owner's OK.

The snapshot is written to `output` (empty = keep it in memory only; e.g. `C:/agent-console/guardian.json`) every `tickSec` seconds so the lead and the hourly oversight can read it. A banner under the top bar reports an active emergency file, a trading KILL file, CPU above 85% for five minutes, low disk, crash-looping agents and red components (`alerts` in the config). Hidden screenshot/selftest runs write the file into their temporary profile and never auto-wake.

The plugin is `plugins.guardian`; it is on automatically for configs that already use the crew board or Pipeline Brain. `guardianConfig` in the user config points at a different guardian file.

## Routing

The Routing tab shows what the owner asked for and where the lead sent it: crew tasks with `requested_by = owner` (id, title, assigned agent, state, age; closed ones stay for 48 h), entries from the trading desk's `owner-instructions.json`, and lines forwarded from the console. Task documents come from the hub's crew store (`sources.crewStore` in guardian.json, one node spawn) and fall back to `crew.mjs list` output without ages. The lead pane has a "Send to agent" box that forwards one line into another agent's terminal.

## Agent status

Each agent shows one of: `not started`, `working`, `idle`, `needs you` (a permission or question prompt is on screen), `limit hit` (the CLI reported a usage/rate limit, quota, overload, or lost login), or `exited (code N)` (the session ended on its own), or `crash loop` (three unrequested non-zero exits within ten minutes: automatic starts pause for 10, 20, 40 then 60 minutes while the Start/Resume/Restart buttons keep working). Agents that need a human are listed in the strip under the top bar; click one to jump to its terminal. The window title shows the count.

## Configuration

Settings live at `%APPDATA%/agent-console/config.json`. See [`config/example.json`](config/example.json) for three generic sample agents and optional integration configuration. Per agent you can set `name`, `cwd`, `provider`, `model`, `color`, and optionally `exe` (full path or command name), `args` (replaces the generated `--model` arguments), `startupPrompt`, and `group`. Agent folders and command line sessions are local. Theme and layout settings are stored in Electron's local user data folder.

Crew board, hub activity, Pipeline Brain, and the loopback control endpoint are optional integrations. They are disabled by default; enable only the plugins you use and provide their file paths in your user config. With the plugins off, the Brain tab and hub buttons are hidden.

## Control endpoint

When `plugins.controlEndpoint` is on, the app listens on `127.0.0.1` on a random port and writes `{ port, token, pid, startedAt }` to `control.filePath` (default `%APPDATA%/agent-console/control.json`). Every request needs the `x-console-token` header and a matching `Host`. Routes: `GET /agents` (name, group, running, status, model, startedAt, exitCode), `POST /agents/<name>/restart` (the lead needs `{ "includeLead": true }`), `POST /agents/restart-all` (running non-lead agents, 3 s apart), `POST /agents/<name>/send` with `{ "text": "<one line>", "from": "<label>" }` - types that single line into the agent's terminal and presses Enter (control characters stripped, max 2100 chars, 409 when the agent is not running; shown in the Routing view). a Discord relay bot can use it to hand the owner's messages to the lead.

## Themes

Open Settings to select or customize interface and terminal colors. Themes can be exported and imported as JSON.

## Keyboard

`Ctrl+K` find agent, `Ctrl+B` show/hide the agent list, `Ctrl+Tab` / `Ctrl+Shift+Tab` cycle agents, `Ctrl+Alt+1` / `2` / `4` / `6` / `9` grid layout, `Ctrl+1` .. `Ctrl+9` jump to pane n, `Ctrl+Shift+F` focus the selected pane / back to the grid, `Ctrl+Alt+L` focus the send box, `Ctrl+Shift+C` / `Ctrl+Shift+V` copy and paste inside a terminal.

## Privacy

Agent Console runs locally. It does not send telemetry, upload prompts, or connect to a hosted service. Provider CLIs may communicate with their providers according to their own policies. Optional integrations read only the local paths you configure. The optional control endpoint binds to loopback only.

## Development

Install Node.js and run `npm install`, then `npm start`. Run `npm test` for unit tests. `npm run dist` builds a Windows installer and `npm run portable` builds a portable ZIP locally.

Hidden-window dev aids (never shown, never start real agents or the control endpoint): `electron . --screenshot out.png --size 1400x850` captures the UI; add `--select <agent>` to open that agent, `--shot-eval "<js>"` to run a snippet first (for example `document.querySelector('#btn-settings').click()`), and `--config <file>` to use another config (a missing file shows the first-run setup). `--shot-click "<css selector>;<css selector>"` clicks elements with real input events (not `element.click()`) before the capture, and `window.__ac` (`setMode`, `toggleFocus`, `focusPane`, `layout()`, `guardian()`) is available to `--shot-eval` in hidden runs. `electron . --selftest "<agent>" --config <file>` drives Start/Stop/Resume through the real renderer. Unset `CLAUDECODE` and `CLAUDE_CODE_*` in the shell first when running from inside a Claude Code session.

## License

MIT, see [LICENSE](LICENSE).
