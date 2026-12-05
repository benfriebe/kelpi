# Kelpi plugins

Plugins add custom panes, replace workbench views and native pane renderers, register commands and
hooks, and provide services. `kelpi plugin --help` lists every action; results are JSON.

`plugin init`, `plugin validate` and `plugin pack` work locally, with no daemon. `plugin dev` and
`plugin install` run **trusted code** on the selected daemon's machine, with the user's access, and
the source or artifact must exist on that machine. Install only code the user trusts.

```bash
# Offline authoring. Templates: pane (default), sidebar, document, browser.
kelpi plugin init ./my-plugin --id example.my-plugin --template pane
kelpi plugin validate ./my-plugin
kelpi plugin pack ./my-plugin --out ./my-plugin.kelpi-plugin

# Against the intended daemon.
kelpi plugin install ./my-plugin.kelpi-plugin --trust
kelpi plugin open example.my-plugin example.my-plugin.home
kelpi plugin run example.my-plugin.summary
kelpi plugin dev ./my-plugin --trust

# Retained builds; a rollback preserves native panes and sessions.
kelpi plugin history example.my-plugin
kelpi plugin rollback example.my-plugin
kelpi plugin logs example.my-plugin
```

- `plugin pack` creates a local artifact; it does not publish or install it.
- `plugin dev` validates and applies stable changed revisions, keeps watching after an invalid edit
  or a failed update, and leaves the selected revision installed when stopped.
- `plugin reload` restarts the installed bytes without copying source edits.
- `plugin open` adds the view in the background, beside the calling pane; pass `--focus` only when
  the user asked to be taken there.
- Native document, terminal and browser replacements attach to existing native panes; the user
  selects them in Settings → Plugins → Workbench views.
- `plugin list` and `plugin contributions` show what is installed and what it adds;
  `plugin enable`, `plugin disable` and `plugin remove` manage it; `plugin settings` reads or sets a
  plugin's settings; `plugin watch` streams plugin events as JSON lines.
- `plugin services` lists services; `plugin service-call` calls one and `plugin service-select`
  picks its provider.
- A plugin can add its own `kelpi <verb>` commands (`contributes.cli`). `plugin validate` reports
  them, and `kelpi --help` lists the installed ones.

To develop beside the user's installed Kelpi, follow the
[private-instance guide](https://github.com/benfriebe/kelpi/blob/main/docs/plugin-development.md).
The [plugin reference](https://github.com/benfriebe/kelpi/blob/main/docs/plugins.md) covers trust,
dependencies and recovery.
