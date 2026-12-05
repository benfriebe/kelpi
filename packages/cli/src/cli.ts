import { handlePlugin } from './commands/plugin.js';
import { handleDocument } from './commands/document.js';
/**
 * The top-level dispatcher (cli.md §3).
 *
 * Quirks that are contract, not accidents:
 *   - no arguments at all prints the usage block to **stderr** and exits 1;
 *   - `--help` prints the same block, still to **stderr**, and exits 0;
 *   - `--version` prints `kelpi <version>` to stdout;
 *   - `--skill [<topic>]` prints the agent manual to stdout (`commands/skill.ts`);
 *   - an unknown subcommand prints `Unknown command: <x>` then the usage block, exit 1.
 *
 * A word that is not one of the `case`s below is offered to the daemon as a plugin's verb
 * (`commands/plugin-cli.ts`, #391); only when no plugin declares it is it unknown. The `case`
 * labels must match `BUILTIN_CLI_VERBS` in `@kelpi/protocol` (cli.test.ts checks).
 */

import { isHelpToken } from './args.js';
import { setEnv } from './env.js';
import { exit, printLine, writeErr } from './io.js';
import { handleDaemon } from './commands/daemon.js';
import { handleDoctor } from './commands/doctor.js';
import { handleEvent } from './commands/event.js';
import { handleGraft } from './commands/graft.js';
import { handleGroup } from './commands/group.js';
import { handleInstallHooks } from './commands/install-hooks.js';
import { handleLayout } from './commands/layout.js';
import { handleDiff, handleMarkdown, handleOpen } from './commands/openmd.js';
import { handlePane } from './commands/pane.js';
import { handleKill } from './commands/kill.js';
import { handlePs } from './commands/ps.js';
import { handleSkill } from './commands/skill.js';
import { handlePluginVerb, pluginVerbsHelp } from './commands/plugin-cli.js';
import { handleTab } from './commands/tab.js';
import { handleWeb } from './commands/web.js';
import { handleWorkspace } from './commands/workspace.js';
import { resolveTransport, setTransport } from './transport.js';
import { globalUsage } from './usage.js';
import { resolveCliIdentity } from './version.js';

/** Wire the process environment into the modules that cache it (also used by tests). */
export function configure(environment: NodeJS.ProcessEnv): void {
    setEnv(environment);
    setTransport(resolveTransport(environment));
}

export async function run(argv: readonly string[], environment: NodeJS.ProcessEnv = process.env): Promise<void> {
    configure(environment);
    const args = [...argv];
    const subcommand = args.shift();
    if (subcommand === undefined) {
        writeErr(globalUsage);
        exit(1);
    }

    if (subcommand === '--version' || subcommand === 'version') {
        printLine(`kelpi ${resolveCliIdentity(environment).version}`);
        exit(0);
    }
    if (subcommand === '--skill') return handleSkill(args);
    if (isHelpToken(subcommand)) {
        // Deliberately stderr, exit 0 (a shipped quirk).
        writeErr(globalUsage);
        writeErr(await pluginVerbsHelp());
        exit(0);
    }

    switch (subcommand) {
        case 'document':
            return handleDocument(args);
        case 'plugin':
            return handlePlugin(args);
        case 'event':
            return handleEvent(args);
        case 'pane':
            return handlePane(args);
        case 'workspace':
            return handleWorkspace(args);
        case 'group':
            return handleGroup(args);
        case 'tab':
            return handleTab(args);
        case 'layout':
            return handleLayout(args);
        case 'open':
            return handleOpen(args);
        case 'md':
            return handleMarkdown(args);
        case 'diff':
            return handleDiff(args);
        case 'graft':
            return handleGraft(args);
        case 'web':
            return handleWeb(args);
        case 'ps':
            return handlePs(args);
        case 'kill':
            return handleKill(args);
        case 'doctor':
            return handleDoctor(args);
        case 'daemon':
            return handleDaemon(args);
        case 'install-hooks':
            return handleInstallHooks(args);
        default:
            return handlePluginVerb(subcommand, args);
    }
}
