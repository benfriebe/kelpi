import fs from 'node:fs';
import path from 'node:path';

/** Shells without our zsh hook have to use the PATH available at spawn time. */
export function addCodexLauncher(env: Record<string, string>, codexDir: string): void {
    const inherited = env['PATH'];
    if (!env['KELPI_PANE_ID'] || env['KELPI_CODEX_ISOLATION'] === '0' || !inherited || codexDir.includes(':')) return;
    // Do not make Codex appear installed on a machine without it.
    for (const dir of inherited.split(':')) {
        if (!path.isAbsolute(dir) || dir === codexDir) continue;
        const file = path.join(dir, 'codex');
        try {
            if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
            fs.accessSync(file, fs.constants.X_OK);
        } catch {
            continue;
        }
        env['PATH'] = `${codexDir}:${inherited}`;
        return;
    }
}

/**
 * A local Codex TUI can share its app server with every other terminal. That
 * server runs hooks and shell tools with the FIRST terminal's KELPI_PANE_ID,
 * socket and profile (openai/codex#48500). Each new session then replaces the
 * first pane's resume id. There is no client identity on the hook, and several
 * panes can have the same cwd, so we have to fix this at launch.
 *
 * Resolve on the pane's PATH at invocation time, including changes made by its
 * rc files. Keep the launcher out of the child's PATH and exec the real binary
 * so it gets the original terminal, signals, arguments and exit status.
 */
export const CODEX_LAUNCHER = `#!/bin/sh
# Written by kelpid. Only interactive, local Codex sessions need a private server.
# Never export the prompt through a loop variable inherited from the user.
unset _kelpi_search _kelpi_clean _kelpi_separator _kelpi_dir _kelpi_positional _kelpi_value _kelpi_arg
_kelpi_search=$PATH:
_kelpi_clean=
_kelpi_separator=
while [ -n "$_kelpi_search" ]; do
    _kelpi_dir=\${_kelpi_search%%:*}
    _kelpi_search=\${_kelpi_search#*:}
    [ "\${_kelpi_dir:-.}/codex" -ef "$0" ] && continue
    _kelpi_clean=$_kelpi_clean$_kelpi_separator$_kelpi_dir
    _kelpi_separator=:
done
if [ -z "$_kelpi_clean" ]; then
    echo 'codex: command not found' >&2
    exit 127
fi
export PATH="$_kelpi_clean"

if [ -z "$KELPI_PANE_ID" ] || [ "$KELPI_CODEX_ISOLATION" = 0 ] || [ ! -t 0 ] || [ ! -t 1 ]; then
    exec codex "$@"
fi
# Only the first positional argument can select a subcommand. A profile,
# directory or session name can itself be e.g. "review".
_kelpi_positional=
_kelpi_value=
for _kelpi_arg do
    if [ -n "$_kelpi_value" ]; then _kelpi_value=; continue; fi
    case "$_kelpi_arg" in
        --) break ;;
        --no-daemon|--remote|--remote=*|--cloud|-h|--help|-V|--version) exec codex "$@" ;;
        -c|--config|--enable|--disable|-i|--image|-m|--model|-p|--profile|-C|--cd) _kelpi_value=1; continue ;;
        --local-provider|-s|--sandbox|--add-dir|-a|--ask-for-approval) _kelpi_value=1; continue ;;
        -*) continue ;;
    esac
    [ -n "$_kelpi_positional" ] && continue
    _kelpi_positional=1
    case "$_kelpi_arg" in
        agents|exec|e|review|login|logout|mcp|plugin|app-server|remote-control|app) exec codex "$@" ;;
        completion|update|doctor|sandbox|debug|queue|archive|delete|unarchive) exec codex "$@" ;;
        migrate-rollouts|migrate-nfs-db|exec-server|features|help) exec codex "$@" ;;
    esac
done

# Hook support predates --no-daemon. Probe only when actually starting a TUI,
# never on shell startup, and never let the probe consume the pane's input.
case "$(codex --help </dev/null 2>/dev/null)" in
    *--no-daemon*) set -- --no-daemon "$@" ;;
esac
exec codex "$@"
`;
