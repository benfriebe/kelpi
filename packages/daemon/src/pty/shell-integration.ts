/**
 * Shell integration: report zsh's working directory (OSC 7) and keep local Codex
 * sessions in the environment of the pane that started them (./codex.ts).
 *
 * A pane's `workingDirectory` only moves when the shell reports it (terminal-surface.md §7.2),
 * and a split copies it. Stock zsh reports nothing: Terminal.app's `/etc/zshrc_Apple_Terminal`
 * only runs under Terminal.app, and Ghostty, iTerm2 and Kitty each inject their own. Without
 * one, a split opened in `~` however far the shell had `cd`ed, and `pane list`, the footer and
 * repo auto-detect all saw the spawn directory forever.
 *
 * The injection is Ghostty's and Kitty's: zsh is started with `ZDOTDIR` pointing at a directory
 * the daemon owns, so zsh reads OUR `.zshenv` first. That file puts `ZDOTDIR` back the way it
 * found it (the original travels in `KELPI_ZSH_ZDOTDIR`), sources the user's own `.zshenv`,
 * and in an interactive shell installs the OSC 7 hooks. zsh then reads `.zprofile`, `.zshrc`
 * and `.zlogin` from the user's `ZDOTDIR` exactly as it would have. Before a Codex
 * command, preexec puts the launcher on the PATH chosen by the user's startup files.
 *
 * The file is written by the daemon under its data directory rather than shipped in the
 * bundle, so a dev daemon, a packaged one and a sandbox each have it without a packaging
 * step, and a shell kept by the terminal host across an app update never reads a path inside
 * a bundle that was replaced (it only reads the file once, at startup, anyway).
 *
 * Only zsh, the macOS default, gets directory reporting. Other shells get the launcher
 * on their initial PATH when Codex is already there.
 *
 * A second reader: the agent launcher (docs/agent-lifecycle.md §6.5.1) takes the integration's
 * FIRST report as "the rc files are done, the real prompt is next", because `precmd` runs right
 * before the first prompt and after `.zshrc`, where bracketed paste can come on half a second
 * early (Powerlevel10k's instant prompt). For that to hold, the `chpwd` report stays quiet until
 * the first `precmd` has run: a `cd` in `.zprofile` or `.zshrc` would otherwise report early. No
 * directory is lost by it, since that first `precmd` reports wherever the rc files left the shell.
 */

import fs from 'node:fs';
import path from 'node:path';
import { addCodexLauncher, CODEX_LAUNCHER } from './codex.js';

/** Daemon env: `0` stops the injection (the shell then reports nothing unless its rc does). */
export const SHELL_INTEGRATION_ENV = 'KELPID_SHELL_INTEGRATION';

/** The user's own `ZDOTDIR`, carried past our `.zshenv` (unset = they had none). */
export const ZSH_ZDOTDIR_ENV = 'KELPI_ZSH_ZDOTDIR';

export interface ShellIntegration {
    /** The directory zsh is pointed at with `ZDOTDIR`; holds our `.zshenv`. */
    readonly zshDir: string;
    /** Contains only the Codex launcher. */
    readonly codexDir?: string;
}

/**
 * Read by zsh in place of the user's `~/.zshenv` (or `$ZDOTDIR/.zshenv`).
 *
 * Every builtin is quoted so a user alias defined by their `.zshenv` cannot shadow it.
 *
 * The report runs at every prompt and on every `cd` after the first prompt: `precmd` catches a
 * directory a command changed, and `chpwd` catches the ones no prompt follows (`cd x && server`,
 * a zle widget that `cd`s and redraws). `chpwd` is quiet until the first `precmd` has run, so
 * the first report the shell sends is the one right before its first real prompt (the agent
 * launcher's signal, above). It stays quiet in a subshell, whose `cd` is not the shell's, and when
 * stdout is not the terminal, where the bytes would land in a file or a capture instead.
 *
 * The path is percent-encoded byte by byte (`no_multibyte`), because the daemon decodes it as
 * a `file://` URL (`parseOsc7`): a literal `%20` in a directory name must survive the trip.
 */
export const ZSHENV = `# Kelpi shell integration for zsh. Written by kelpid; edits are overwritten.
#
# Kelpi starts zsh with ZDOTDIR pointing here. This file puts ZDOTDIR back, sources
# your own .zshenv, and has an interactive shell report its working directory to
# Kelpi (OSC 7) so a split opens where you are. It also keeps local Codex hooks
# in this pane. Set KELPI_CODEX_ISOLATION=0 to skip that or set
# KELPID_SHELL_INTEGRATION=0 in the daemon's environment to turn both off.

if [[ -o interactive && -n "\${KELPI_CODEX_BIN-}" ]]; then
    'builtin' 'typeset' -g _kelpi_codex_dir="$KELPI_CODEX_BIN"
fi
'builtin' 'unset' 'KELPI_CODEX_BIN'

if [[ -n "\${KELPI_ZSH_ZDOTDIR+X}" ]]; then
    'builtin' 'export' ZDOTDIR="$KELPI_ZSH_ZDOTDIR"
    'builtin' 'unset' 'KELPI_ZSH_ZDOTDIR'
else
    'builtin' 'unset' 'ZDOTDIR'
fi

{
    # zsh reads an unset ZDOTDIR as $HOME.
    'builtin' 'typeset' _kelpi_file="\${ZDOTDIR-$HOME}/.zshenv"
    [[ ! -r "$_kelpi_file" ]] || 'builtin' 'source' '--' "$_kelpi_file"
} always {
    'builtin' 'unset' '_kelpi_file'
    if [[ -o interactive ]]; then
        _kelpi_report_pwd() {
            'builtin' 'emulate' -L zsh -o extended_glob -o no_multibyte
            (( ZSH_SUBSHELL == 0 )) && [[ -t 1 ]] || 'builtin' 'return' 0
            'builtin' 'local' -a match mbegin mend
            'builtin' 'local' url_path="\${PWD//(#b)([^A-Za-z0-9\\/._~-])/%\${(l:2::0:)$(( [##16] #match ))}}"
            'builtin' 'print' -rn -- $'\\e]7;file://'"$HOST$url_path"$'\\a'
        }
        _kelpi_prepare_codex() {
            # A project loader can change PATH at any prompt, after our precmd.
            # Check after it runs. Never execute the user's Codex to find it.
            [[ "$1" == *codex* && -n "\${KELPI_PANE_ID-}" && "\${KELPI_CODEX_ISOLATION-}" != 0 &&
               "\${PATH-}" != "$_kelpi_codex_dir":* ]] || 'builtin' 'return' 0
            'builtin' 'emulate' -L zsh
            if [[ -x "$_kelpi_codex_dir/codex" ]] && 'builtin' 'whence' -p 'codex' >/dev/null; then
                path=("$_kelpi_codex_dir" "\${(@)path:#\${(b)_kelpi_codex_dir}}")
            fi
        }
        _kelpi_precmd_pwd() {
            'builtin' 'typeset' -g _kelpi_prompted=1
            _kelpi_report_pwd
        }
        # Quiet until the first prompt, which reports wherever the rc files left the shell.
        _kelpi_chpwd_pwd() {
            [[ -n "\${_kelpi_prompted-}" ]] || 'builtin' 'return' 0
            _kelpi_report_pwd
        }
        'builtin' 'autoload' -Uz -- add-zsh-hook
        add-zsh-hook precmd _kelpi_precmd_pwd
        add-zsh-hook chpwd _kelpi_chpwd_pwd
        if [[ -n "\${_kelpi_codex_dir-}" && "$_kelpi_codex_dir" != *:* ]]; then
            add-zsh-hook preexec _kelpi_prepare_codex
        fi
    fi
}
`;

/**
 * Write the integration files under `root` (idempotent; a file already holding this build's
 * content is left alone). Throws when the directory cannot be written: the caller reports it
 * and spawns without the integration.
 */
export function installShellIntegration(root: string, onLauncherError?: (error: unknown) => void): ShellIntegration {
    const zshDir = path.resolve(root, 'zsh');
    const codexDir = path.resolve(root, 'codex-bin');
    writeIfChanged(path.join(zshDir, '.zshenv'), ZSHENV);
    try {
        writeIfChanged(path.join(codexDir, 'codex'), CODEX_LAUNCHER, 0o755);
        return { zshDir, codexDir };
    } catch (error) {
        // A launcher failure must not cost zsh its directory and readiness reports.
        onLauncherError?.(error);
        return { zshDir };
    }
}

/**
 * Only zsh reports the first prompt for the agent launcher.
 */
export function shellGetsIntegration(shellPath: string): boolean {
    return path.basename(shellPath) === 'zsh';
}

export function applyShellIntegration(
    shellPath: string,
    env: Record<string, string>,
    integration: ShellIntegration
): void {
    delete env['KELPI_CODEX_BIN'];
    if (!shellGetsIntegration(shellPath)) {
        if (integration.codexDir) addCodexLauncher(env, integration.codexDir);
        return;
    }
    if (integration.codexDir) env['KELPI_CODEX_BIN'] = integration.codexDir;
    const original = env['ZDOTDIR'];
    delete env[ZSH_ZDOTDIR_ENV];
    // A daemon started from a shell whose `.zshenv` never ran (zsh -f) can carry our own
    // directory as ZDOTDIR; that is not the user's and must not be handed back as theirs.
    if (original !== undefined && original !== integration.zshDir) env[ZSH_ZDOTDIR_ENV] = original;
    env['ZDOTDIR'] = integration.zshDir;
}

function writeIfChanged(file: string, content: string, mode = 0o644): void {
    try {
        if (fs.readFileSync(file, 'utf8') === content) {
            if (mode & 0o100) fs.accessSync(file, fs.constants.X_OK);
            return;
        }
    } catch {
        // Missing or unreadable: write it.
    }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // Rename into place, so a shell starting while another daemon rewrites the file never
    // sources half of it.
    const staging = `${file}.tmp-${String(process.pid)}`;
    fs.writeFileSync(staging, content, { mode });
    try {
        fs.renameSync(staging, file);
    } catch (error) {
        fs.rmSync(staging, { force: true });
        throw error;
    }
}
