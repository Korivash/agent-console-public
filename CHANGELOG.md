# Changelog

## 0.4.0 - first public release
- Multi-agent terminal console for Claude Code, Codex and Gemini CLI agents: one pane per agent, grid layouts, start/stop/restart, save-all.
- Loopback control endpoint (token, rate limit) so a chat relay can type one sanitised line into an agent pane.
- Pipeline Guardian: read-only health checks (file age, pm2, HTTP, scheduled tasks, crew board) with alerts and wake nudges for opted-in agents.
- Crew board / hub activity / pipeline brain plugins (all off by default; see config/example.json).
