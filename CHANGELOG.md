# Changelog

## Unreleased
- The installer now includes `config/guardian.json`, so the Guardian tab has its default setup.
- Departments, loop-log keywords and per-agent research folders are now config-driven (`departments`, `loopKeywords`, `researchDirs`) instead of hard-coded; neutral default groups.
- Research path keys are now `paths.researchRoot` and `paths.researchFeed`.
- Kill-switch alert and routing view use neutral wording (`sources.instructionsTarget` names the instructions row target).
- Test fixtures use neutral example agents and departments.

## 0.4.0 - first public release
- Multi-agent terminal console for Claude Code, Codex and Gemini CLI agents: one pane per agent, grid layouts, start/stop/restart, save-all.
- Loopback control endpoint (token, rate limit) so a chat relay can type one sanitized line into an agent pane.
- Pipeline Guardian: read-only health checks (file age, pm2, HTTP, scheduled tasks, crew board) with alerts and wake nudges for opted-in agents.
- Crew board / hub activity / pipeline brain plugins (all off by default; see config/example.json).
