# Kelpi document panes

`kelpi document` reads and edits the file open in a document pane (what `kelpi open notes.md` or
`kelpi open data.csv` creates) without going around the pane. Results are JSON, and a failure exits
non-zero. `kelpi document --help` lists every flag.

`kelpi open` prints no pane id for these panes: find it with `kelpi pane list --json` (the entry
whose `type` is `markdown` or `csv`).

## Text documents

```bash
kelpi document get <pane-id>                                  # a snapshot, with its revision
kelpi document watch <pane-id>                                # JSON lines as it changes
kelpi document mode <pane-id> edit|view --revision <token>
kelpi document edit <pane-id> --revision <token> (--text <text> | --file <path>)
kelpi document save <pane-id> --revision <token>
kelpi document refresh <pane-id> --revision <token>
```

Every mutation needs the revision from the `get` or `watch` snapshot before it. A stale revision is
rejected without replacing the newer text, and a write is never retried for you: read the current
state again and decide. `document edit` takes exactly one of `--text` or `--file`.

## CSV tables

These take no revision; `document csv-edit` is guarded by a `generation` instead.

```bash
kelpi document csv-state <pane-id>
kelpi document rows <pane-id> --start 0 --count 100 [--column-start N] [--column-count M]
kelpi document csv-edit <pane-id> --generation <gen> \
  --ops '[{"op":"set-cell","row":1,"column":0,"value":"done"}]'
kelpi document sort <pane-id> (--column <id> [--direction asc|desc] | --clear)
kelpi document find <pane-id> --query <text>
kelpi document header-row <pane-id> on|off
```

- `document rows` and `document csv-state` return the `generation` that `document csv-edit` needs.
  Rows come back in the pane's view order; edits address logical rows and stable column ids.
- A `document csv-edit` batch is applied or rejected whole and must stay under 256 KiB: split a
  larger one, or pass `--ops-file <path>`.
- `document rows` refuses more than 500 rows or 256 columns in one call.
- `document sort` and `document find` reply only once the whole file is sorted or searched, which
  can take up to 10 minutes on a large file. The other actions wait 35 seconds.
