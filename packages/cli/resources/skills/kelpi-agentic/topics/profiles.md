# Kelpi workspace profiles

A workspace profile is a named set of environment variables that Kelpi injects into every pane
spawned in a workspace. The main use is running several Claude Code accounts side by side: one
workspace per `CLAUDE_CONFIG_DIR`.

Profiles are defined in `~/.config/kelpi/config`, one variable per line (repeated lines with the
same name merge; later lines win). Settings → Profiles writes the same lines.

```
profile = work:CLAUDE_CONFIG_DIR=~/.claude-accounts/work
profile = personal:CLAUDE_CONFIG_DIR=~/.claude-accounts/personal
```

Assign one with `kelpi workspace create --profile <name>` or
`kelpi workspace profile <name-or-id> <profile>`. Every pane spawned in that workspace from then on
gets those variables plus `KELPI_PROFILE=<name>`. The injection survives a restart: restored panes
respawn with the profile's environment, so resumed agent sessions (`claude --resume`) stay on their
workspace's account.

- **Spawn-time only.** Assigning a profile never touches live terminals: open a fresh pane
  afterwards. For the same reason, a pane moved with `kelpi pane move-to-workspace` keeps the
  environment it was born with, even when the destination has another profile. A workspace created
  with `--profile` spawns its first pane already on it.
- **The `default` profile.** A workspace with no assignment is on the built-in `default` profile, so
  every pane always carries `KELPI_PROFILE`. It always exists, cannot be renamed or deleted, and
  variables added to it (`profile = default:KEY=value`) apply to every unassigned workspace.
  `kelpi workspace profile <ws> default` and `kelpi workspace profile <ws> --clear` are the same.
- Definitions are re-read from the config file on every spawn, so an edit applies to new panes
  without restarting Kelpi.
- Profile names cannot contain `:` or `=`; values may contain both. Quotes in a value are literal.
  A leading `~` in a value is expanded.
- `KELPI_PANE_ID` and `PATH` are reserved: profile entries for them are ignored.
- Assigning a profile that has no definition is allowed. Panes then get only `KELPI_PROFILE=<name>`,
  and a warning is logged.
- `kelpi workspace profile` is fire-and-forget: an unknown or ambiguous workspace name is a silent
  no-op. Use the workspace id to be sure; a UUID always wins over a name.
