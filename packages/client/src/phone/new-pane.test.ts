import { describe, expect, it, vi } from 'vitest';

import type { KelpiRuntime } from '../state';
import { NOW, fakeCreateHost } from './create/testing';
import { agentInputReady, codexComposerShown, openPhoneAgentTab, openPhonePane, trustDialogShown } from './new-pane';

function fakeRuntime(replies: Record<string, unknown> = {}): { runtime: KelpiRuntime; calls: { command: string; input: unknown }[] } {
    const calls: { command: string; input: unknown }[] = [];
    const answer = (command: string) => (input: unknown): Promise<unknown> => {
        calls.push({ command, input });
        return Promise.resolve(replies[command] ?? { ok: true });
    };
    const runtime = {
        commands: {
            createPane: vi.fn(answer('createPane')),
            createScratchpad: vi.fn(answer('createScratchpad')),
            openDiff: vi.fn(answer('openDiff')),
            capturePane: vi.fn(answer('capturePane')),
            sendText: vi.fn(answer('sendText')),
            raw: vi.fn(answer('raw'))
        }
    };
    return { runtime: runtime as unknown as KelpiRuntime, calls };
}

const target = (runtime: KelpiRuntime) => ({ runtime, workspaceID: 'w1', anchorPaneID: 'p1', repoPath: '/home/me/code/kelpi' });
const noSleep = (): Promise<void> => Promise.resolve();

describe('openPhonePane', () => {
    it('opens a terminal in the workspace, focused', async () => {
        const { runtime, calls } = fakeRuntime();
        expect(await openPhonePane(target(runtime), 'terminal', noSleep)).toBeNull();
        expect(calls).toEqual([{ command: 'createPane', input: { workspace: 'w1' } }]);
    });

    it('starts an agent by typing its command, only once the new shell has drawn something', async () => {
        let screen = '';
        const { runtime, calls } = fakeRuntime({ createPane: { ok: true, pane_id: 'p9' } });
        (runtime.commands.capturePane as ReturnType<typeof vi.fn>).mockImplementation((input: unknown) => {
            calls.push({ command: 'capturePane', input });
            const reply = { ok: true, text: screen };
            screen = 'me@studio ~ % ';
            return Promise.resolve(reply);
        });
        expect(await openPhonePane(target(runtime), 'codex', noSleep)).toBeNull();
        expect(calls.map((call) => call.command)).toEqual(['createPane', 'capturePane', 'capturePane', 'sendText']);
        expect(calls.at(-1)?.input).toEqual({ target: 'p9', text: 'codex' });
    });

    it('waits for the phone to attach before its first look at the screen (a capture spawns the shell)', async () => {
        const slept: number[] = [];
        const { runtime, calls } = fakeRuntime({ createPane: { ok: true, pane_id: 'p9' }, capturePane: { ok: true, text: '$ ' } });
        await openPhonePane(target(runtime), 'claude', (ms) => {
            slept.push(ms);
            return Promise.resolve();
        });
        expect(slept[0]).toBeGreaterThanOrEqual(1000);
        expect(calls.map((call) => call.command)).toEqual(['createPane', 'capturePane', 'sendText']);
    });

    it('opens a scratchpad, a blank web page split off the pane on screen, and a diff of its folder', async () => {
        const { runtime, calls } = fakeRuntime();
        await openPhonePane(target(runtime), 'scratchpad', noSleep);
        await openPhonePane(target(runtime), 'web', noSleep);
        await openPhonePane(target(runtime), 'diff', noSleep);
        expect(calls[0]).toEqual({ command: 'createScratchpad', input: { workspaceID: 'w1' } });
        expect(calls[1]?.input).toMatchObject({ command: 'web-open', url: 'about:blank', pane_id: 'p1', target: 'p1', focus: true });
        // The pane on screen routes the diff to its workspace, and judges it (socket-handlers.md §8.2.1).
        expect(calls[2]).toEqual({ command: 'openDiff', input: { repoPath: '/home/me/code/kelpi', paneID: 'p1', focus: true } });
    });

    it('opens a web page in an empty workspace with no pane to split off', async () => {
        const { runtime, calls } = fakeRuntime();
        await openPhonePane({ runtime, workspaceID: 'w1', anchorPaneID: null, repoPath: null }, 'web', noSleep);
        expect(calls[0]?.input).not.toHaveProperty('pane_id');
    });

    it('says what went wrong instead of failing silently', async () => {
        const { runtime } = fakeRuntime({ createPane: { ok: false, error: 'workspace not found' } });
        expect(await openPhonePane(target(runtime), 'terminal', noSleep)).toBe('workspace not found');
        const empty = fakeRuntime().runtime;
        expect(await openPhonePane({ runtime: empty, workspaceID: 'w1', anchorPaneID: null, repoPath: null }, 'diff', noSleep)).toBe('This pane has no folder to diff.');
    });
});

// ── an agent in a new tab (the New sheet) ───────────────────────────────────────────────

describe('openPhoneAgentTab', () => {
    const W = 'AAAAAAAA-0000-4000-8000-000000000001';
    const P0 = 'DDDDDDDD-0000-4000-8000-000000000001';
    const P_NEW = 'DDDDDDDD-0000-4000-8000-000000000002';

    /** A host whose `workspace-tab-new` really opens the tab in its mirror, and whose screen the test writes. */
    function agentHost(settings: Record<string, unknown> = {}) {
        const fake = fakeCreateHost({
            key: 'origin',
            settings,
            build: (daemon) => daemon.dispatch({ type: 'create-workspace', id: W, paneID: P0, name: 'notes', color: 'green', now: NOW })
        });
        fake.answer('raw:workspace-tab-new', () => {
            fake.daemon.dispatch({
                type: 'create-tab',
                workspaceID: W,
                tabID: 'tab-2',
                focus: true,
                create: { type: 'create-pane', workspaceID: W, paneID: P_NEW, now: NOW, workingDirectory: '/Users/test', focus: true }
            });
            fake.sync();
            return { ok: true, workspace_id: W, tab_id: 'tab-2', pane_id: P_NEW, kind: 'terminal' };
        });
        const screens: string[] = [];
        fake.answer('capturePane', () => ({ ok: true, text: screens.length > 1 ? (screens.shift() ?? '') : (screens[0] ?? '') }));
        return { fake, screens };
    }

    /** Bind a session to the new pane, as Claude Code's SessionStart hook does. */
    function bindSession(fake: ReturnType<typeof agentHost>['fake']): void {
        const state = fake.daemon.getState();
        fake.host.runtime.store.getState().applySnapshot(50, {
            ...state,
            workspaces: state.workspaces.map((workspace) => ({
                ...workspace,
                panes: workspace.panes.map((pane) => (pane.id === P_NEW ? { ...pane, agentKind: 'claude', agentSessionID: 's-1' } : pane))
            }))
        } as never);
    }

    it('sends to the agent, never to the shell: the host’s own command alone, then the prompt pasted and Enter on its own', async () => {
        const { fake, screens } = agentHost({ agentClaudeCommand: 'claude --model opus' });
        screens.push('me@studio ~ % ', '╭ Claude Code ╮\n> ');
        const tabs: string[] = [];
        const result = await openPhoneAgentTab(
            { runtime: fake.host.runtime, workspaceID: W },
            { kind: 'claude', prompt: "logout it's $HOME\tand `x`", send: true },
            {
                onTab: (pane) => tabs.push(pane),
                sleep: () => {
                    bindSession(fake);
                    return Promise.resolve();
                }
            }
        );
        expect(result).toEqual({ ok: true, paneID: P_NEW, delivered: 'sent' });
        expect(tabs).toEqual([P_NEW]);
        expect(fake.sent('raw:workspace-tab-new')).toEqual([{ command: 'workspace-tab-new', workspace_id: W, kind: 'terminal' }]);
        // The prompt is pasted as it is: no shell ever reads it, so nothing in it needs quoting.
        expect(fake.sent('sendText')).toEqual([
            { target: P_NEW, text: 'claude --model opus' },
            { target: P_NEW, text: "logout it's $HOME\tand `x`", bare: true }
        ]);
        expect(fake.sent('sendKey')).toEqual([{ target: P_NEW, key: 'enter' }]);
        const order = fake.calls.map((call) => call.command).filter((command) => command === 'sendText' || command === 'sendKey');
        expect(order).toEqual(['sendText', 'sendText', 'sendKey']);
    });

    it('calls a send whose Enter failed a prefill: the prompt is in the agent’s input, unsent', async () => {
        const { fake, screens } = agentHost();
        screens.push('$ ', '› Ask Codex to do anything');
        fake.answer('sendKey', { ok: false, error: 'pane not found' });
        const result = await openPhoneAgentTab({ runtime: fake.host.runtime, workspaceID: W }, { kind: 'codex', prompt: 'Why?', send: true }, { sleep: noSleep });
        expect(result).toEqual({ ok: true, paneID: P_NEW, delivered: 'prefilled' });
    });

    it('types nothing before the phone has had the pane and its shell has drawn (the spawn gate)', async () => {
        const { fake, screens } = agentHost();
        screens.push('', '', '$ ');
        const order: string[] = [];
        await openPhoneAgentTab({ runtime: fake.host.runtime, workspaceID: W }, { kind: 'codex', prompt: '', send: true }, { onTab: () => order.push('tab'), sleep: noSleep });
        expect(order).toEqual(['tab']);
        const commands = fake.calls.map((call) => call.command);
        expect(commands.indexOf('sendText')).toBeGreaterThan(commands.lastIndexOf('capturePane'));
        expect(fake.sent('sendText')).toEqual([{ target: P_NEW, text: 'codex' }]);
    });

    it('prefills Codex once its composer is drawn and at rest, pasted unsent', async () => {
        const { fake, screens } = agentHost();
        screens.push('$ ', '$ codex', 'Trust this folder?\n› 1. Trust and continue', '› Ask Codex to do anything', '› Ask Codex to do anything');
        const result = await openPhoneAgentTab({ runtime: fake.host.runtime, workspaceID: W }, { kind: 'codex', prompt: 'Why?\nLook first.  ', send: false }, { sleep: noSleep });
        expect(result).toEqual({ ok: true, paneID: P_NEW, delivered: 'prefilled' });
        expect(fake.sent('sendText')).toEqual([
            { target: P_NEW, text: 'codex' },
            // Normalized as the daemon does: trailing whitespace gone, newline kept, no Enter.
            { target: P_NEW, text: 'Why?\nLook first.', bare: true }
        ]);
    });

    it('prefills Claude Code only once its SessionStart hook has bound a session to the pane', async () => {
        const { fake, screens } = agentHost();
        screens.push('$ ', '╭ Claude Code ╮\n> ');
        let looks = 0;
        const sleep = (): Promise<void> => {
            looks += 1;
            if (looks === 6) bindSession(fake);
            return Promise.resolve();
        };
        const result = await openPhoneAgentTab({ runtime: fake.host.runtime, workspaceID: W }, { kind: 'claude', prompt: 'Summarise', send: false }, { sleep });
        expect(result).toEqual({ ok: true, paneID: P_NEW, delivered: 'prefilled' });
        expect(looks).toBeGreaterThanOrEqual(6);
    });

    it('pastes nothing when the agent never shows its input, and says why', async () => {
        const { fake, screens } = agentHost();
        screens.push('$ ', 'zsh: command not found: claude\n$ ');
        let clock = 0;
        const result = await openPhoneAgentTab(
            { runtime: fake.host.runtime, workspaceID: W },
            { kind: 'claude', prompt: 'Summarise', send: false },
            {
                sleep: () => {
                    clock += 1_000;
                    return Promise.resolve();
                },
                now: () => clock
            }
        );
        expect(result).toEqual({ ok: false, opened: true, paneID: P_NEW, outcome: 'fallback', reason: 'timeout' });
        expect(fake.sent('sendText')).toEqual([{ target: P_NEW, text: 'claude' }]);
    });

    it('refuses before opening anything: a prompt the daemon would refuse, a tab the host would not open', async () => {
        const { fake } = agentHost();
        expect(await openPhoneAgentTab({ runtime: fake.host.runtime, workspaceID: W }, { kind: 'claude', prompt: 'a\u0000b', send: true }, { sleep: noSleep })).toEqual({
            ok: false,
            opened: false,
            error: 'agent_prompt may not contain a NUL character'
        });
        expect(fake.calls).toEqual([]);
        fake.answer('raw:workspace-tab-new', { ok: false, error: 'workspace-tab-new requires a known workspace_id' });
        expect(await openPhoneAgentTab({ runtime: fake.host.runtime, workspaceID: 'gone' }, { kind: 'claude', prompt: 'x', send: true }, { sleep: noSleep })).toEqual({
            ok: false,
            opened: false,
            error: 'workspace-tab-new requires a known workspace_id'
        });
    });
});

describe('the agent’s input', () => {
    it('knows Codex’s composer from a menu’s cursor, and a trust dialog when it sees one', () => {
        expect(codexComposerShown('› Ask Codex to do anything')).toBe(true);
        expect(codexComposerShown('› 1. Trust and continue')).toBe(false);
        expect(trustDialogShown('claude', 'Quick safety check: Is this a project you created or\n one you trust?')).toBe(true);
        expect(trustDialogShown('codex', 'Trust this folder? Codex can read')).toBe(true);
    });

    it('is Claude Code’s once its session is bound, the trust dialog’s words lingering or not', () => {
        expect(agentInputReady('claude', { agentKind: null, agentSessionID: null }, '> ')).toBe(false);
        expect(agentInputReady('claude', { agentKind: 'claude', agentSessionID: 's' }, '> ')).toBe(true);
        const lingering = 'Is this a project you created or one you trust?\n> ';
        expect(agentInputReady('claude', { agentKind: 'claude', agentSessionID: 's' }, lingering)).toBe(true);
    });

    it('is never a shell’s: a missing Codex with a prompt that looks like its composer is not ready', () => {
        expect(agentInputReady('codex', { agentKind: null, agentSessionID: null }, '› codex\nzsh: command not found: codex\n› ')).toBe(false);
        expect(agentInputReady('codex', { agentKind: null, agentSessionID: null }, '› Ask Codex to do anything')).toBe(true);
    });
});
