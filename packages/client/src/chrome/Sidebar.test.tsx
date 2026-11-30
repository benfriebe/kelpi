import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useChromeCaret } from '../app/caret-visuals';
import { Sidebar } from './index';
import type { ChromePane, ChromeSidebarEntry, ChromeWorkspace } from './types';

afterEach(cleanup);

const W1 = 'aaaaaaaa-0000-4000-8000-000000000001'; // alpha  (top level)
const W2 = 'aaaaaaaa-0000-4000-8000-000000000002'; // beta   (in squad)
const W3 = 'aaaaaaaa-0000-4000-8000-000000000003'; // gamma  (in squad)
const W4 = 'aaaaaaaa-0000-4000-8000-000000000004'; // delta  (top level)
const G1 = 'cccccccc-0000-4000-8000-000000000001';

function pane(id: string, overrides: Partial<ChromePane> = {}): ChromePane {
    return {
        id,
        type: 'shell',
        label: null,
        title: null,
        workingDirectory: '/Users/test/code',
        gitBranch: 'main',
        status: 'idle',
        agentSessionID: null,
        agentKind: null,
        agentStartedAt: null,
        backgroundTaskCount: 0,
        ...overrides
    };
}

function workspace(id: string, name: string, overrides: Partial<ChromeWorkspace> = {}): ChromeWorkspace {
    return {
        id,
        name,
        color: 'blue',
        icon: null,
        labels: [],
        panes: [pane(`${id}-p1`)],
        ...overrides
    };
}

/** alpha · delta · squad[beta, gamma] — the order a daemon snapshot actually produces. */
function entries(overrides: { collapsed?: boolean; alphaPanes?: readonly ChromePane[] } = {}): ChromeSidebarEntry[] {
    return [
        {
            kind: 'workspace',
            workspace: workspace(W1, 'alpha', {
                labels: ['infra', 'api', 'web', 'extra'],
                ...(overrides.alphaPanes === undefined ? {} : { panes: overrides.alphaPanes })
            })
        },
        { kind: 'workspace', workspace: workspace(W4, 'delta') },
        {
            kind: 'group',
            group: {
                id: G1,
                name: 'squad',
                color: 'green',
                icon: null,
                isCollapsed: overrides.collapsed ?? false
            },
            workspaces: [workspace(W2, 'beta'), workspace(W3, 'gamma')]
        }
    ];
}

function noopProps() {
    return { activeWorkspaceID: W1, filter: '', onFilterChange: vi.fn(), rowHeight: 20 };
}

/** Menu row labels with the `✓` tick stripped — the tick is read off `data-checked`. */
function menuLabels(scope: HTMLElement): string[] {
    return [...scope.querySelectorAll('[data-menu-item]')].map((el) =>
        (el.textContent ?? '').trim().replace(/^[✓✔–]\s*/, '')
    );
}

/** Reads the focus ring's `isFirstResponder` term, so a test can assert who owns the caret. */
function ChromeCaretProbe(): ReactElement {
    return <span data-testid="chrome-caret" data-held={useChromeCaret() ? 'true' : 'false'} />;
}

function rowIDs(): string[] {
    return screen
        .getAllByTestId('workspace-row')
        .map((row) => row.getAttribute('data-workspace-id') ?? '');
}

function rowOf(id: string): HTMLElement {
    const found = screen.getAllByTestId('workspace-row').find((row) => row.getAttribute('data-workspace-id') === id);
    if (found === undefined) throw new Error(`no row for ${id}`);
    return found;
}

function selectedRowIDs(): string[] {
    return screen
        .getAllByTestId('workspace-row')
        .filter((row) => row.getAttribute('data-selected') === 'true')
        .map((row) => row.getAttribute('data-workspace-id') ?? '');
}

/**
 * A double-click as a browser dispatches it, not a bare `dblclick`: two press, release, click
 * rounds, the second with `detail: 2`, then the `dblclick`. `betweenClicks` runs after the
 * first click (where a workspace switch would land); `afterFirstPress` right after the first
 * press (where a press would take the caret off a field).
 */
function doubleClickAsBrowser(
    element: HTMLElement,
    init: MouseEventInit = {},
    betweenClicks?: () => void,
    afterFirstPress?: () => void
): void {
    fireEvent.mouseDown(element, { ...init, detail: 1 });
    afterFirstPress?.();
    fireEvent.mouseUp(element, { ...init, detail: 1 });
    fireEvent.click(element, { ...init, detail: 1 });
    betweenClicks?.();
    fireEvent.mouseDown(element, { ...init, detail: 2 });
    fireEvent.mouseUp(element, { ...init, detail: 2 });
    fireEvent.click(element, { ...init, detail: 2 });
    fireEvent.doubleClick(element, { ...init, detail: 2 });
}

describe('rendering', () => {
    it('renders workspaces and groups in daemon order, with ⌘N badges from visibleWorkspaceOrder', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        expect(rowIDs()).toEqual([W1, W4, W2, W3]);
        expect(screen.getAllByTestId('cmd-badge').map((el) => el.textContent)).toEqual([
            '⌘1',
            '⌘2',
            '⌘3',
            '⌘4'
        ]);
        expect(screen.getByTestId('group-header')).toHaveProperty('dataset.collapsed', 'false');
    });

    it('marks the active row and indents group members', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const rows = screen.getAllByTestId('workspace-row');
        expect(rows.map((row) => row.dataset['active'])).toEqual(['true', 'false', 'false', 'false']);
        expect(rows.map((row) => row.dataset['depth'])).toEqual(['0', '0', '1', '1']);
    });

    it('shows at most three label chips plus an overflow count', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const alpha = screen.getAllByTestId('workspace-row')[0] as HTMLElement;
        expect(within(alpha).getAllByTestId('label-chip').map((chip) => chip.textContent)).toEqual([
            'infra',
            'api',
            'web'
        ]);
        expect(within(alpha).getByText('+1')).toBeDefined();
    });

    /**
     * §H5: a row is NAME + LABELS and nothing else.
     *
     * `WorkspaceRowView.swift:54-77` is `VStack(alignment: .leading, spacing: 3) { name; labels }`
     * — no branch chip, no pane count, no running/waiting counters. The port used to carry all
     * four on a third `text-[10px]` line, which added a whole text line to every row and cost the
     * sidebar the shipped app's density. This asserts what the Swift renders, so the line cannot
     * come back by accident: the alpha fixture has a `main` branch and a pane, and neither
     * reaches the row.
     */
    it('§H5: renders no third metadata line — no branch, no pane count, no counters', () => {
        render(
            <Sidebar
                {...noopProps()}
                entries={entries({
                    alphaPanes: [
                        pane('p-run', { status: 'running' }),
                        pane('p-wait', { status: 'waitingForInput' })
                    ]
                })}
            />
        );
        const alpha = screen.getAllByTestId('workspace-row')[0] as HTMLElement;
        for (const testid of ['row-branch', 'row-pane-count', 'row-running', 'row-waiting'])
            expect(within(alpha).queryByTestId(testid), testid).toBeNull();
        // The whole row says the name and the labels, and not "2 panes" or "● 1".
        expect(alpha.textContent).not.toMatch(/pane|●/);
        // The two children of the name column are exactly the name and the label strip.
        const column = alpha.querySelector('span.flex-col');
        expect(column?.children.length).toBe(2);
    });

    /**
     * …and the agent state a row DOES report is the one the Swift reports: the pulsing dot on
     * the avatar (§AGNT-103), with waiting beating running. That contract is untouched by §H5 —
     * the counters went, the dot stayed.
     */
    it('shows the agent dot with waiting beating running', () => {
        render(
            <Sidebar
                {...noopProps()}
                entries={entries({
                    alphaPanes: [
                        pane('p-run', { status: 'running' }),
                        pane('p-wait', { status: 'waitingForInput' })
                    ]
                })}
            />
        );
        const alpha = screen.getAllByTestId('workspace-row')[0] as HTMLElement;
        expect(within(alpha).getByTestId('status-dot').dataset['status']).toBe('waiting');
    });

    it('counts a workspace’s hand-set status into its dot and a collapsed group’s (agent-lifecycle §5.10)', () => {
        const flagged = entries({ collapsed: true });
        flagged[1] = { kind: 'workspace', workspace: workspace(W4, 'delta', { status: 'running' }) };
        const group = flagged[2];
        if (group?.kind !== 'group') throw new Error('fixture: squad is the third entry');
        flagged[2] = { ...group, workspaces: [workspace(W2, 'beta', { status: 'waitingForInput' }), workspace(W3, 'gamma')] };
        render(<Sidebar {...noopProps()} entries={flagged} />);
        const delta = screen.getAllByTestId('workspace-row')[1] as HTMLElement;
        expect(within(delta).getByTestId('status-dot').dataset['status']).toBe('running');
        expect(within(screen.getAllByTestId('workspace-row')[0] as HTMLElement).queryByTestId('status-dot')).toBeNull();
        // beta is hidden in the collapsed group, so the group's own dot answers for it.
        expect(within(screen.getByTestId('group-header')).getByTestId('status-dot').dataset['status']).toBe('waiting');
    });

    it('activates a workspace on click', () => {
        const onActivateWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onActivateWorkspace={onActivateWorkspace} />);
        fireEvent.click(screen.getAllByTestId('workspace-row')[1] as HTMLElement);
        expect(onActivateWorkspace).toHaveBeenCalledWith(W4);
    });
});

describe('group collapse', () => {
    it('hides members, re-indexes ⌘N badges and reports the toggle', () => {
        const onToggleGroupCollapse = vi.fn();
        render(
            <Sidebar {...noopProps()} entries={entries()} onToggleGroupCollapse={onToggleGroupCollapse} />
        );
        fireEvent.click(screen.getByTestId('group-chevron'));

        expect(rowIDs()).toEqual([W1, W4]);
        expect(screen.getAllByTestId('cmd-badge').map((el) => el.textContent)).toEqual(['⌘1', '⌘2']);
        // No wire verb yet: the sidebar collapses locally AND raises the callback.
        expect(onToggleGroupCollapse).toHaveBeenCalledWith(G1, true);
    });

    it('starts collapsed when the daemon says so, and expands on click', () => {
        render(<Sidebar {...noopProps()} entries={entries({ collapsed: true })} />);
        expect(rowIDs()).toEqual([W1, W4]);
        fireEvent.click(screen.getByTestId('group-chevron'));
        expect(rowIDs()).toEqual([W1, W4, W2, W3]);
    });

    /**
     * §WS-112 — the daemon can expand a group by itself, and the sidebar has to show it.
     *
     * `set-active-workspace` opens a collapsed parent on the way in, so activating a workspace
     * hidden inside one (⌘1–9, the palette, a status-popover row) arrives with the group already
     * open. That broadcast reaches this component as a changed `isCollapsed` — and it used to be
     * ignored, because the local override the header click wrote won over the mirror forever.
     * The group stayed shut around the workspace the user had just jumped to.
     */
    it('follows the daemon back OPEN once its own optimistic collapse is confirmed', () => {
        const view = render(<Sidebar {...noopProps()} entries={entries()} />);
        fireEvent.click(screen.getByTestId('group-chevron'));
        expect(rowIDs()).toEqual([W1, W4]);

        // The daemon confirms the collapse this client asked for: the override has nothing left
        // to hide, so it retires.
        view.rerender(<Sidebar {...noopProps()} entries={entries({ collapsed: true })} />);
        expect(rowIDs()).toEqual([W1, W4]);

        // …and now the daemon expands on its own — an activation into a hidden member.
        view.rerender(<Sidebar {...noopProps()} entries={entries({ collapsed: false })} />);
        expect(rowIDs()).toEqual([W1, W4, W2, W3]);
        expect(screen.getByTestId('group-header')).toHaveProperty('dataset.collapsed', 'false');
    });

    it('still holds the optimistic answer while the round trip is in flight', () => {
        // The override's whole reason for existing: a re-render that arrives BEFORE the daemon
        // has answered (an agent tick, a title change) must not undo the click.
        const view = render(<Sidebar {...noopProps()} entries={entries()} />);
        fireEvent.click(screen.getByTestId('group-chevron'));
        view.rerender(<Sidebar {...noopProps()} entries={entries({ collapsed: false })} />);
        expect(rowIDs()).toEqual([W1, W4]);
    });
});

describe('context menus (portal-based)', () => {
    let restoreLayout: (() => void) | null = null;
    afterEach(() => {
        restoreLayout?.();
        restoreLayout = null;
    });

    it('opens on right-click and survives a 1s agent-status re-render (§15)', () => {
        const view = render(<Sidebar {...noopProps()} entries={entries()} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        expect(screen.getByTestId('context-menu')).toBeDefined();

        // Open a submenu too — the bug this guards against destroyed those as well.
        fireEvent.mouseEnter(screen.getByText('Color'));
        expect(screen.getByTestId('context-submenu')).toBeDefined();

        // The status tick: a new entries array with a changed pane status, exactly what a
        // delta produces every second while an agent runs.
        view.rerender(
            <Sidebar
                {...noopProps()}
                entries={entries({ alphaPanes: [pane('p-run', { status: 'running' })] })}
            />
        );

        expect(screen.getByTestId('context-menu')).toBeDefined();
        expect(screen.getByTestId('context-submenu')).toBeDefined();
    });

    it('opens clear of the row it acts on (run-B m7)', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const row = screen.getAllByTestId('workspace-row')[0] as HTMLElement;
        // jsdom has no box model, so the row is given one: 44px tall, 120px down the sidebar.
        row.getBoundingClientRect = () =>
            ({ top: 120, bottom: 164, left: 0, right: 240, width: 240, height: 44, x: 0, y: 120 }) as DOMRect;

        fireEvent.contextMenu(row, { clientX: 40, clientY: 140 });

        const menu = screen.getByTestId('context-menu');
        expect(Number.parseInt(menu.style.top, 10)).toBeGreaterThanOrEqual(164);
    });

    /**
     * #105: every sidebar menu was positioned by one 260px height estimate, so any click inside
     * the bottom 260px of the window was pushed up to `innerHeight - 260` whatever the menu
     * actually measured, and with a row rect in hand it flipped to `row.top - 264` instead.
     * In a short window that band is the whole window, which is what these two reproduce: a
     * right-click near the TOP of a 300px-tall window, with the panel given the real height of
     * the menu it opens.
     *
     * jsdom has no box model, so both boxes that decide the placement are stubbed: the row (as
     * the case above already does) and the panel, whose height is the thing the old code never
     * asked for.
     */
    function shortWindow(viewportHeight: number, menuHeight: number): void {
        const realHeight = globalThis.innerHeight;
        const realRect = Element.prototype.getBoundingClientRect;
        Object.defineProperty(globalThis, 'innerHeight', {
            value: viewportHeight,
            configurable: true,
            writable: true
        });
        Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
            if (this instanceof HTMLElement && this.dataset['testid'] === 'context-menu') {
                return {
                    top: 0,
                    bottom: menuHeight,
                    left: 0,
                    right: 190,
                    width: 190,
                    height: menuHeight,
                    x: 0,
                    y: 0,
                    toJSON: () => ({})
                } as DOMRect;
            }
            return realRect.call(this);
        };
        restoreLayout = () => {
            Element.prototype.getBoundingClientRect = realRect;
            Object.defineProperty(globalThis, 'innerHeight', {
                value: realHeight,
                configurable: true,
                writable: true
            });
        };
    }

    it('opens a workspace row menu at the row in a short window, not at the top of it (#105)', () => {
        // The nine-row workspace menu is 190px here; the window is 300px, so every click in it
        // used to be inside the old 260px band.
        shortWindow(300, 190);
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const row = screen.getAllByTestId('workspace-row')[0] as HTMLElement;
        row.getBoundingClientRect = () =>
            ({ top: 60, bottom: 84, left: 0, right: 240, width: 240, height: 24, x: 0, y: 60 }) as DOMRect;

        fireEvent.contextMenu(row, { clientX: 40, clientY: 72 });

        const top = Number.parseInt(screen.getByTestId('context-menu').style.top, 10);
        // 4px under the row (run-B m7), which is at the pointer and below it, not the 0 the
        // 260px estimate produced, 72px ABOVE the cursor with nothing in between.
        expect(top).toBe(88);
        expect(top).toBeGreaterThanOrEqual(72);
    });

    it('opens the background menu at the pointer in a short window (#105)', () => {
        // New Workspace / New Group: two rows, 62px, a quarter of what the estimate assumed.
        shortWindow(300, 62);
        render(<Sidebar {...noopProps()} entries={entries()} />);

        fireEvent.contextMenu(screen.getByTestId('sidebar-spacer'), { clientX: 40, clientY: 80 });

        // Exactly at the pointer: 80 + 62 is nowhere near the bottom of a 300px window, so
        // there is nothing to clamp. The estimate put it at 40.
        expect(screen.getByTestId('context-menu').style.top).toBe('80px');
    });

    it('leaves the footer chevron menu on its own upward drop (#105)', () => {
        // The one thing the measured clamp must NOT do is push a menu back down: the footer's
        // menu hangs UPWARD off a bar against the bottom edge, and it supplies its own height
        // (`FOOTER_MENU_ESTIMATED_HEIGHT`) because nothing can measure it before it exists.
        // The clamp is one-directional for exactly this reason, and this is what says so: the
        // chevron sits at 280 in a 300px window, so the two-row menu drops to 280 - 62 - 4.
        shortWindow(300, 62);
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const toggle = screen.getByTestId('sidebar-new-menu-toggle');
        toggle.getBoundingClientRect = () =>
            ({ top: 280, bottom: 289, left: 8, right: 17, width: 9, height: 9, x: 8, y: 280 }) as DOMRect;

        fireEvent.click(toggle);

        const menu = screen.getByTestId('context-menu');
        expect(menu.style.top).toBe('214px');
        expect(menu.style.left).toBe('8px');
    });

    it('closes on an outside mousedown', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.mouseDown(document.body);
        expect(screen.queryByTestId('context-menu')).toBeNull();
    });

    it('sets a color through the submenu', () => {
        const onSetWorkspaceColor = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onSetWorkspaceColor={onSetWorkspaceColor} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.mouseEnter(screen.getByText('Color'));
        // M3: the row READS `WorkspaceColor.displayName` — "Purple" — and still SENDS `purple`.
        fireEvent.click(within(screen.getByTestId('context-submenu')).getByText('Purple'));
        expect(onSetWorkspaceColor).toHaveBeenCalledWith(W1, 'purple');
        expect(screen.queryByTestId('context-menu')).toBeNull();
    });

    it('toggles a label preset from the Labels submenu', () => {
        const onToggleWorkspaceLabel = vi.fn();
        render(
            <Sidebar
                {...noopProps()}
                entries={entries()}
                labelPresets={[
                    { name: 'infra', color: { kind: 'named', color: 'blue' } },
                    { name: 'ops', color: { kind: 'named', color: 'red' } }
                ]}
                onToggleWorkspaceLabel={onToggleWorkspaceLabel}
            />
        );
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.mouseEnter(screen.getByText('Labels'));
        const submenu = screen.getByTestId('context-submenu');
        fireEvent.click(within(submenu).getByText('ops'));
        expect(onToggleWorkspaceLabel).toHaveBeenCalledWith(W1, 'ops', true);
    });

    /*
     * §N37, on §N36(2)'s boundary: the empty Labels submenu is user-facing COPY, so it says
     * "label" — the identifier under it (`no-labels`) and the props around it (`labelPresets`)
     * keep "preset". Pinned on both halves so the word cannot come back either way.
     */
    it('captions an empty Labels submenu "No labels", never "preset"', () => {
        render(<Sidebar {...noopProps()} entries={entries()} labelPresets={[]} />);
        // delta (W4) is the row with no labels of its own, so with no presets defined the
        // submenu has nothing to list.
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[1] as HTMLElement);
        fireEvent.mouseEnter(screen.getByText('Labels'));
        const submenu = screen.getByTestId('context-submenu');
        // The caption is inert (no `data-menu-item`), so it is read off the text, not off
        // `menuLabels`, which lists only the interactive rows.
        expect(within(submenu).getByText('No labels')).toBeTruthy();
        expect(within(submenu).queryByText('No presets')).toBeNull();
        expect((submenu.textContent ?? '').toLowerCase()).not.toContain('preset');
    });

    it('deletes only after the confirmation', () => {
        const onDeleteWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onDeleteWorkspace={onDeleteWorkspace} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.click(screen.getByText('Delete'));
        expect(onDeleteWorkspace).not.toHaveBeenCalled();

        const dialog = screen.getByTestId('confirm-dialog');
        fireEvent.click(within(dialog).getByText('Delete'));
        expect(onDeleteWorkspace).toHaveBeenCalledWith(W1);
        expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    });

    it('renames a group inline through the menu', () => {
        const onRenameGroup = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onRenameGroup={onRenameGroup} />);
        fireEvent.contextMenu(screen.getByTestId('group-header'));
        fireEvent.click(screen.getByText('Rename…'));

        const input = screen.getByLabelText('Rename squad') as HTMLInputElement;
        fireEvent.change(input, { target: { value: 'platform' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onRenameGroup).toHaveBeenCalledWith(G1, 'platform');
    });

    /**
     * Issue #174 - committing the rename hands the caret back, so the focused pane does not
     * keep a dimmed ring and a hollow cursor.
     *
     * Enter calls `commit()` directly and the parent's `commitWorkspaceRename` clears the
     * rename state, which UNMOUNTS the focused `<input>`. Removing a focused element dispatches
     * no `focusout` and no `blur`, so the ring's `isFirstResponder` term
     * (`app/caret-visuals.ts`) used to stick on "a chrome field has the caret" until something
     * unrelated took focus. Two things answer it now and this pins both: the editor blurs
     * before it unmounts (asserted as a real `focusout` on the input), and the term notices a
     * holder that has left the DOM (asserted one microtask after Enter, which is the frame the
     * user sees - the `focusout` path's own answer is deliberately one task later, so it
     * cannot stand in for the removal watch here). `grid/FocusRing.test.tsx` pins the removal
     * watch on its own, without an `InlineEditor` in the picture.
     */
    it('leaves no chrome caret behind when a rename commits on Enter (#174)', async () => {
        const onRenameWorkspace = vi.fn();
        render(
            <>
                <ChromeCaretProbe />
                <Sidebar {...noopProps()} entries={entries()} onRenameWorkspace={onRenameWorkspace} />
            </>
        );
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.click(screen.getByText('Rename…'));

        const input = screen.getByLabelText('Rename alpha') as HTMLInputElement;
        // The editor focuses itself on mount (§5.4), so this is a real caret, not a stub.
        expect(document.activeElement).toBe(input);
        expect(screen.getByTestId('chrome-caret').getAttribute('data-held')).toBe('true');

        fireEvent.change(input, { target: { value: 'renamed' } });
        const released: string[] = [];
        const watch = (event: Event): void => {
            if (event.target === input) released.push(event.type);
        };
        document.addEventListener('focusout', watch, true);
        await act(async () => {
            fireEvent.keyDown(input, { key: 'Enter' });
            await Promise.resolve();
        });
        document.removeEventListener('focusout', watch, true);

        expect(onRenameWorkspace).toHaveBeenCalledExactlyOnceWith(W1, 'renamed');
        // The editor let the caret go on its way out, rather than vanishing with it.
        expect(released).toEqual(['focusout']);
        expect(screen.queryByTestId('inline-editor')).toBeNull();
        expect(document.activeElement).toBe(document.body);
        expect(screen.getByTestId('chrome-caret').getAttribute('data-held')).toBe('false');
    });

    it('renames the active row on a double-click, and activates it once, not twice', () => {
        const onRenameWorkspace = vi.fn();
        const onActivateWorkspace = vi.fn();
        render(
            <Sidebar
                {...noopProps()}
                entries={entries()}
                onRenameWorkspace={onRenameWorkspace}
                onActivateWorkspace={onActivateWorkspace}
            />
        );
        doubleClickAsBrowser(rowOf(W1));

        expect(onActivateWorkspace).toHaveBeenCalledExactlyOnceWith(W1);
        const input = screen.getByLabelText('Rename alpha') as HTMLInputElement;
        expect(document.activeElement).toBe(input);
        fireEvent.change(input, { target: { value: 'renamed' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onRenameWorkspace).toHaveBeenCalledExactlyOnceWith(W1, 'renamed');
    });

    it('only switches to a row that was not active when the double-click began', () => {
        const onActivateWorkspace = vi.fn();
        const view = render(<Sidebar {...noopProps()} entries={entries()} onActivateWorkspace={onActivateWorkspace} />);
        // The first click switches, and the switch lands before the second click does: the row
        // is active by the time `dblclick` arrives, which is exactly what must not count.
        doubleClickAsBrowser(rowOf(W4), {}, () => {
            view.rerender(
                <Sidebar {...noopProps()} activeWorkspaceID={W4} entries={entries()} onActivateWorkspace={onActivateWorkspace} />
            );
        });
        expect(onActivateWorkspace).toHaveBeenCalledExactlyOnceWith(W4);
        expect(screen.queryByTestId('inline-editor')).toBeNull();

        // A second double-click, on the row that is active now, renames it.
        doubleClickAsBrowser(rowOf(W4));
        expect(screen.getByLabelText('Rename delta')).toBeTruthy();
    });

    it.each(['metaKey', 'ctrlKey'] as const)('a %s double-click on the active row is two toggles, not a rename', (key) => {
        const onActivateWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onActivateWorkspace={onActivateWorkspace} />);
        const row = rowOf(W1);
        doubleClickAsBrowser(row, { [key]: true }, () => {
            expect(row.getAttribute('data-selected')).toBe('true');
        });
        // The second click toggles it back out, as two toggle clicks always have.
        expect(row.getAttribute('data-selected')).toBe('false');
        expect(onActivateWorkspace).not.toHaveBeenCalled();
        expect(screen.queryByTestId('inline-editor')).toBeNull();
    });

    it('a shift double-click on the active row range-selects from the anchor, not a rename', () => {
        const onActivateWorkspace = vi.fn();
        render(
            <Sidebar {...noopProps()} activeWorkspaceID={W2} entries={entries()} onActivateWorkspace={onActivateWorkspace} />
        );
        fireEvent.click(rowOf(W1), { metaKey: true, detail: 1 }); // the anchor
        doubleClickAsBrowser(rowOf(W2), { shiftKey: true });
        expect(selectedRowIDs()).toEqual([W1, W4, W2]);
        expect(onActivateWorkspace).not.toHaveBeenCalled();
        expect(screen.queryByTestId('inline-editor')).toBeNull();
    });

    it('a double-click that begins while the row is renaming commits, and does not reopen the field', () => {
        const onRenameWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onRenameWorkspace={onRenameWorkspace} />);
        doubleClickAsBrowser(rowOf(W1));
        const input = screen.getByLabelText('Rename alpha') as HTMLInputElement;
        fireEvent.change(input, { target: { value: 'renamed' } });

        // In a browser the first press (on the avatar, say) takes the caret off the field and
        // commits it; jsdom moves no focus on a press, so the blur is raised by hand.
        doubleClickAsBrowser(rowOf(W1), {}, undefined, () => {
            fireEvent.blur(input);
        });
        expect(onRenameWorkspace).toHaveBeenCalledExactlyOnceWith(W1, 'renamed');
        expect(screen.queryByTestId('inline-editor')).toBeNull();
    });

    it('does not write the name the field opened with back over a newer one', () => {
        const onRenameWorkspace = vi.fn();
        const view = render(<Sidebar {...noopProps()} entries={entries()} onRenameWorkspace={onRenameWorkspace} />);
        fireEvent.contextMenu(rowOf(W1));
        fireEvent.click(screen.getByText('Rename…'));
        const input = screen.getByLabelText('Rename alpha') as HTMLInputElement;

        // The name changes under the open field (the echo of an earlier rename, or an agent).
        const renamed = entries().map((entry) =>
            entry.kind === 'workspace' && entry.workspace.id === W1
                ? { ...entry, workspace: { ...entry.workspace, name: 'alpha 2' } }
                : entry
        );
        view.rerender(<Sidebar {...noopProps()} entries={renamed} onRenameWorkspace={onRenameWorkspace} />);
        expect(input.value).toBe('alpha');

        // Untouched, so clicking away is a cancel, not a rename back to "alpha".
        fireEvent.blur(input);
        expect(onRenameWorkspace).not.toHaveBeenCalled();
        expect(screen.queryByTestId('inline-editor')).toBeNull();
    });

    it('commits an Escaped rename exactly once, and lets the caret go (#174)', () => {
        const onRenameWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onRenameWorkspace={onRenameWorkspace} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.click(screen.getByText('Rename…'));

        const input = screen.getByLabelText('Rename alpha') as HTMLInputElement;
        fireEvent.change(input, { target: { value: 'renamed' } });
        fireEvent.keyDown(input, { key: 'Escape' });

        // The blur on the way out must not turn a cancel into a commit.
        expect(onRenameWorkspace).not.toHaveBeenCalled();
        expect(screen.queryByTestId('inline-editor')).toBeNull();
        expect(document.activeElement).toBe(document.body);
    });

    // ── §WS-049: the row menu's "Profile ▸" ─────────────────────────────────────────

    it('builds the Profile submenu at right-click time, `default` first (§WS-049)', () => {
        const onSetWorkspaceProfile = vi.fn();
        render(
            <Sidebar
                {...noopProps()}
                entries={entries()}
                profiles={['work', 'personal']}
                onSetWorkspaceProfile={onSetWorkspaceProfile}
            />
        );
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.mouseEnter(screen.getByText('Profile'));
        const submenu = screen.getByTestId('context-submenu');
        expect(menuLabels(submenu)).toEqual(['default', 'work', 'personal']);
        // Unassigned = the built-in baseline, so `default` carries the tick.
        expect(submenu.querySelector('[data-menu-item="profile:default"]')?.getAttribute('data-checked')).toBe(
            'true'
        );

        fireEvent.click(within(submenu).getByText('work'));
        expect(onSetWorkspaceProfile).toHaveBeenCalledWith(W1, 'work');
    });

    it('keeps an assigned-but-missing profile in the list so the tick never vanishes (§WS-049)', () => {
        const onSetWorkspaceProfile = vi.fn();
        const withGhost = entries();
        withGhost[0] = {
            kind: 'workspace',
            workspace: workspace(W1, 'alpha', { profileName: 'ghost' })
        };
        render(
            <Sidebar
                {...noopProps()}
                entries={withGhost}
                profiles={['work']}
                onSetWorkspaceProfile={onSetWorkspaceProfile}
            />
        );
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.mouseEnter(screen.getByText('Profile'));
        const submenu = screen.getByTestId('context-submenu');
        expect(menuLabels(submenu)).toEqual(['default', 'work', 'ghost']);
        expect(submenu.querySelector('[data-menu-item="profile:ghost"]')?.getAttribute('data-checked')).toBe('true');

        // Choosing `default` CLEARS the assignment rather than storing the word.
        fireEvent.click(within(submenu).getByText('default'));
        expect(onSetWorkspaceProfile).toHaveBeenCalledWith(W1, null);
    });

    it('hides Profile entirely when assembly wired no handler', () => {
        render(<Sidebar {...noopProps()} entries={entries()} profiles={['work']} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        expect(screen.queryByText('Profile')).toBeNull();
    });

    // ── agent-lifecycle §7.6: muted workspaces ─────────────────────────────────────

    it('marks a muted row with the bell-slash, and only that row', () => {
        const withMuted = entries();
        withMuted[1] = { kind: 'workspace', workspace: workspace(W4, 'delta', { muted: true }) };
        const view = render(<Sidebar {...noopProps()} entries={withMuted} />);
        const icon = screen.getByTestId(`workspace-muted-${W4}`);
        expect(icon.getAttribute('title')).toBe('Notifications muted');
        expect(icon.querySelector('[data-icon="bell-slash"]')).not.toBeNull();
        expect(screen.queryByTestId(`workspace-muted-${W1}`)).toBeNull();
        // It sits before the ⌘N badge, inside the muted row.
        const row = screen.getAllByTestId('workspace-row').find((candidate) => candidate.getAttribute('data-workspace-id') === W4);
        expect(row?.contains(icon)).toBe(true);
        const badge = within(row as HTMLElement).queryByTestId('cmd-badge');
        if (badge !== null) {
            expect(icon.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }

        view.rerender(<Sidebar {...noopProps()} entries={entries()} />);
        expect(screen.queryByTestId(`workspace-muted-${W4}`)).toBeNull();
    });

    // ── workspace-feature.md §11: pull request status ─────────────────────────────────

    it('shows one PR glyph per row in the aggregate state, with a count and a summary', () => {
        const pr = (number: number, state: 'open' | 'draft' | 'merged' | 'closed') => ({
            number,
            title: `PR ${String(number)}`,
            url: `https://github.com/acme/widgets/pull/${String(number)}`,
            state,
            repoID: 'r1',
            associationID: 'a1',
            branch: 'feat-x'
        });
        const withPRs = entries();
        withPRs[1] = { kind: 'workspace', workspace: workspace(W4, 'delta', { muted: true, pullRequests: [pr(4, 'open'), pr(3, 'merged'), pr(2, 'merged')] }) };
        withPRs[0] = { kind: 'workspace', workspace: workspace(W1, 'alpha', { pullRequests: [pr(9, 'merged')] }) };
        const view = render(<Sidebar {...noopProps()} entries={withPRs} />);

        const many = screen.getByTestId(`workspace-pr-${W4}`);
        expect(many.getAttribute('data-pr-state')).toBe('open');
        expect(many.getAttribute('title')).toBe('3 pull requests: 1 open, 2 merged');
        expect(many.getAttribute('aria-label')).toBe('3 pull requests: 1 open, 2 merged');
        expect(many.querySelector('[data-icon="pull-request"]')).not.toBeNull();
        expect(many.textContent).toBe('3');
        // Before the muted bell, on the same row.
        const bell = screen.getByTestId(`workspace-muted-${W4}`);
        expect(many.compareDocumentPosition(bell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        const one = screen.getByTestId(`workspace-pr-${W1}`);
        expect(one.getAttribute('data-pr-state')).toBe('merged');
        expect(one.getAttribute('title')).toBe('Pull request #9 merged');
        expect(one.querySelector('[data-icon="pull-request-merged"]')).not.toBeNull();
        expect(one.textContent).toBe('');

        for (const [state, icon] of [['draft', 'pull-request-draft'], ['closed', 'pull-request-closed']] as const) {
            const single = entries();
            single[0] = { kind: 'workspace', workspace: workspace(W1, 'alpha', { pullRequests: [pr(1, state)] }) };
            view.rerender(<Sidebar {...noopProps()} entries={single} />);
            expect(screen.getByTestId(`workspace-pr-${W1}`).querySelector(`[data-icon="${icon}"]`)).not.toBeNull();
        }

        view.rerender(<Sidebar {...noopProps()} entries={entries()} />);
        expect(screen.queryByTestId(`workspace-pr-${W1}`)).toBeNull();
        expect(screen.queryByTestId(`workspace-pr-${W4}`)).toBeNull();
    });

    /** The open menu's top level in order: row ids, separators as `-`. */
    function topLevel(menu: HTMLElement): string[] {
        return [...menu.children].map((wrapper) => {
            const row = wrapper.firstElementChild;
            if (row?.getAttribute('role') === 'separator') return '-';
            return row?.getAttribute('data-menu-item') ?? '?';
        });
    }

    /** No separator first, last, or beside another. */
    function strayDividers(order: readonly string[]): string[] {
        return order.flatMap((id, index) =>
            id !== '-'
                ? []
                : index === 0 || index === order.length - 1 || order[index - 1] === '-'
                  ? [`separator at ${String(index)}`]
                  : []
        );
    }

    it('gives Mute Notifications its own section directly above the selection verbs', () => {
        render(
            <Sidebar
                {...noopProps()}
                entries={entries()}
                profiles={['work']}
                onSetWorkspaceProfile={vi.fn()}
                onSetWorkspaceMuted={vi.fn()}
            />
        );
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        const order = topLevel(screen.getByTestId('context-menu'));
        expect(order).toEqual(['rename', 'color', 'profile', 'icon', 'labels', 'move', '-', 'mute', '-', 'select-all', '-', 'delete']);
        expect(strayDividers(order)).toEqual([]);
    });

    it('leaves no doubled or dangling separator when the mute row, Profile or Deselect All come and go', () => {
        const variants: { name: string; props: Record<string, unknown>; select: boolean }[] = [
            { name: 'no handlers', props: {}, select: false },
            { name: 'mute only', props: { onSetWorkspaceMuted: vi.fn() }, select: false },
            { name: 'profile only', props: { profiles: ['work'], onSetWorkspaceProfile: vi.fn() }, select: false },
            { name: 'mute with a selection', props: { onSetWorkspaceMuted: vi.fn() }, select: true },
            { name: 'no mute with a selection', props: {}, select: true }
        ];
        for (const variant of variants) {
            render(<Sidebar {...noopProps()} entries={entries()} {...variant.props} />);
            // One other row selected puts Deselect All in the single-row menu.
            if (variant.select) fireEvent.click(screen.getAllByTestId('workspace-row')[1] as HTMLElement, { metaKey: true });
            fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
            const order = topLevel(screen.getByTestId('context-menu'));
            expect({ variant: variant.name, stray: strayDividers(order) }).toEqual({ variant: variant.name, stray: [] });
            expect(order.includes('mute')).toBe('onSetWorkspaceMuted' in variant.props);
            expect(order.includes('deselect-all')).toBe(variant.select);
            cleanup();
        }
    });

    it('keeps mute out of the multi-selection menu, which stays well-formed', () => {
        render(<Sidebar {...noopProps()} entries={entries()} onSetWorkspaceMuted={vi.fn()} />);
        fireEvent.click(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { metaKey: true });
        fireEvent.click(screen.getAllByTestId('workspace-row')[1] as HTMLElement, { metaKey: true });
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        const order = topLevel(screen.getByTestId('context-menu'));
        expect(order).not.toContain('mute');
        expect(strayDividers(order)).toEqual([]);
    });

    it('draws Mute Notifications as a trailing checkbox and sends the opposite state, staying open', () => {
        const onSetWorkspaceMuted = vi.fn();
        const withMuted = entries();
        withMuted[1] = { kind: 'workspace', workspace: workspace(W4, 'delta', { muted: true }) };
        render(<Sidebar {...noopProps()} entries={withMuted} onSetWorkspaceMuted={onSetWorkspaceMuted} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        const menu = screen.getByTestId('context-menu');
        const row = menu.querySelector('[data-menu-item="mute"]') as HTMLElement;
        expect(row.getAttribute('role')).toBe('menuitemcheckbox');
        expect(row.getAttribute('aria-checked')).toBe('false');
        expect(row.querySelector('[data-testid="menu-checkbox"]')?.getAttribute('data-state')).toBe('unchecked');
        // The box sits after the label, at the trailing edge, and there is no leading tick.
        expect(row.lastElementChild?.getAttribute('data-testid')).toBe('menu-checkbox');
        expect((row.textContent ?? '').trim()).toBe('Mute Notifications');
        fireEvent.click(row);
        expect(onSetWorkspaceMuted).toHaveBeenLastCalledWith(W1, true);
        // A setting, not a command: the menu stays up so the new state can be seen.
        expect(screen.queryByTestId('context-menu')).not.toBeNull();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByTestId('context-menu')).toBeNull();

        const muted = screen.getAllByTestId('workspace-row').find((candidate) => candidate.getAttribute('data-workspace-id') === W4);
        fireEvent.contextMenu(muted as HTMLElement);
        const again = screen.getByTestId('context-menu').querySelector('[data-menu-item="mute"]') as HTMLElement;
        expect(again.getAttribute('aria-checked')).toBe('true');
        expect(again.querySelector('[data-testid="menu-checkbox"]')?.getAttribute('data-state')).toBe('checked');
        fireEvent.click(again);
        expect(onSetWorkspaceMuted).toHaveBeenLastCalledWith(W4, false);
    });

    it('keeps the menu open across toggles, the box following the workspace\'s live state', () => {
        const calls: boolean[] = [];
        function Live(): ReactElement {
            const [muted, setMuted] = useState(false);
            const live = entries();
            live[0] = { kind: 'workspace', workspace: workspace(W1, 'alpha', { muted }) };
            return (
                <Sidebar
                    {...noopProps()}
                    entries={live}
                    onSetWorkspaceMuted={(_workspaceID, next) => {
                        calls.push(next);
                        // The daemon's delta, landing in the mirror the row menu reads.
                        setMuted(next);
                    }}
                />
            );
        }
        render(<Live />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        const box = (): string | null =>
            screen.getByTestId('context-menu').querySelector('[data-menu-item="mute"] [data-testid="menu-checkbox"]')?.getAttribute('data-state') ?? null;
        const mute = (): HTMLElement => screen.getByTestId('context-menu').querySelector('[data-menu-item="mute"]') as HTMLElement;
        expect(box()).toBe('unchecked');

        fireEvent.click(mute());
        expect(screen.queryByTestId('context-menu')).not.toBeNull();
        expect(box()).toBe('checked');
        expect(mute().getAttribute('aria-checked')).toBe('true');
        expect(document.activeElement).toBe(mute());

        // A second toggle, from the keyboard this time, flips it straight back.
        fireEvent.keyDown(document, { key: ' ' });
        expect(box()).toBe('unchecked');
        expect(calls).toEqual([true, false]);
        expect(screen.queryByTestId('context-menu')).not.toBeNull();

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByTestId('context-menu')).toBeNull();
    });

    // ── agent-lifecycle §5.10: a workspace's Status ▸ ─────────────────────────────

    it('offers the pane menu’s three statuses after Labels, ticking the current one', () => {
        const onSetWorkspaceStatus = vi.fn();
        const flagged = entries();
        flagged[1] = { kind: 'workspace', workspace: workspace(W4, 'delta', { status: 'waitingForInput' }) };
        render(<Sidebar {...noopProps()} entries={flagged} onSetWorkspaceStatus={onSetWorkspaceStatus} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[1] as HTMLElement);
        const order = topLevel(screen.getByTestId('context-menu'));
        expect(order.slice(order.indexOf('labels'), order.indexOf('labels') + 3)).toEqual(['labels', 'status', 'move']);
        expect(strayDividers(order)).toEqual([]);

        fireEvent.mouseEnter(screen.getByText('Status'));
        const submenu = screen.getByTestId('context-submenu');
        expect(menuLabels(submenu)).toEqual(['Idle', 'Running', 'Awaiting Input']);
        expect(submenu.querySelector('[data-menu-item="status:waitingForInput"]')?.getAttribute('data-checked')).toBe('true');
        fireEvent.click(within(submenu).getByText('Running'));
        expect(onSetWorkspaceStatus).toHaveBeenCalledWith(W4, 'running');
    });

    it('ticks Idle for a workspace that carries no status (an older daemon’s mirror)', () => {
        render(<Sidebar {...noopProps()} entries={entries()} onSetWorkspaceStatus={vi.fn()} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.mouseEnter(screen.getByText('Status'));
        const submenu = screen.getByTestId('context-submenu');
        expect(submenu.querySelector('[data-menu-item="status:idle"]')?.getAttribute('data-checked')).toBe('true');
    });

    it('keeps Status out of the multi-selection menu and hides it with no handler', () => {
        render(<Sidebar {...noopProps()} entries={entries()} onSetWorkspaceStatus={vi.fn()} />);
        fireEvent.click(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { metaKey: true });
        fireEvent.click(screen.getAllByTestId('workspace-row')[1] as HTMLElement, { metaKey: true });
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        expect(topLevel(screen.getByTestId('context-menu'))).not.toContain('status');
        cleanup();

        render(<Sidebar {...noopProps()} entries={entries()} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        expect(topLevel(screen.getByTestId('context-menu'))).not.toContain('status');
    });

    it('hides Mute Notifications when assembly wired no handler', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        expect(screen.queryByText('Mute Notifications')).toBeNull();
    });

    // ── §WS-065: the group menu's "Color ▸" ─────────────────────────────────────────

    it('offers None plus the ten colours on a group, unlike a workspace (§WS-065)', () => {
        const onSetGroupColor = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onSetGroupColor={onSetGroupColor} />);
        fireEvent.contextMenu(screen.getByTestId('group-header'));
        fireEvent.mouseEnter(screen.getByText('Color'));
        const submenu = screen.getByTestId('context-submenu');
        const labels = menuLabels(submenu);
        expect(labels[0]).toBe('None');
        expect(labels).toHaveLength(11);
        // squad is green in the fixture, so that is the row that ticks.
        expect(submenu.querySelector('[data-menu-item="color:green"]')?.getAttribute('data-checked')).toBe('true');
        // M3: every row after "None" is `displayName`, so the list reads as a menu rather than as
        // ten wire tokens.
        expect(labels.slice(1)).toEqual([
            'Red',
            'Orange',
            'Yellow',
            'Green',
            'Blue',
            'Purple',
            'Pink',
            'Gray',
            'Black',
            'White'
        ]);

        fireEvent.click(within(submenu).getByText('Purple'));
        expect(onSetGroupColor).toHaveBeenCalledWith(G1, 'purple');
    });

    it('clears a group colour through None (§WS-065)', () => {
        const onSetGroupColor = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onSetGroupColor={onSetGroupColor} />);
        fireEvent.contextMenu(screen.getByTestId('group-header'));
        fireEvent.mouseEnter(screen.getByText('Color'));
        fireEvent.click(within(screen.getByTestId('context-submenu')).getByText('None'));
        expect(onSetGroupColor).toHaveBeenCalledWith(G1, null);
    });

    it('offers New Workspace / New Group on the background, and New Group MINTS (`WorkspaceListView.swift:347-350`)', () => {
        // The background menu's New Group runs `createGroup(name: placeholder, autoRename: true)`
        // — the same one-shot the chevron, ⌘⇧G and File ▸ New Group run. It was the last route in
        // this client that opened a form for a group instead.
        const onNewGroupWithRename = vi.fn();
        const onCreateGroup = vi.fn();
        render(
            <Sidebar
                {...noopProps()}
                entries={entries()}
                onCreateGroup={onCreateGroup}
                onNewGroupWithRename={onNewGroupWithRename}
            />
        );
        fireEvent.contextMenu(screen.getByTestId('sidebar-spacer'));
        // Scoped to the menu: §WS-004's footer chevron offers the same two labels.
        fireEvent.click(within(screen.getByTestId('context-menu')).getByText('New Group'));
        expect(onNewGroupWithRename).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('new-group-sheet')).toBeNull();
        expect(onCreateGroup).not.toHaveBeenCalled();
    });

    it('…and falls back to the New Group sheet when assembly has not wired the one-shot', () => {
        const onCreateGroup = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onCreateGroup={onCreateGroup} />);
        fireEvent.contextMenu(screen.getByTestId('sidebar-spacer'));
        fireEvent.click(within(screen.getByTestId('context-menu')).getByText('New Group'));

        const input = screen.getByLabelText('New group name') as HTMLInputElement;
        fireEvent.change(input, { target: { value: 'platform' } });
        fireEvent.submit(screen.getByTestId('new-group-form'));
        // The second argument is the colour row's choice — `null` is its "None" option.
        expect(onCreateGroup).toHaveBeenCalledWith('platform', null);
    });
});

describe('drag & drop', () => {
    /**
     * Rows are 20px with the 4px content padding, so:
     *   alpha 4–24 · delta 24–44 · header 44–64 · beta 64–84 · gamma 84–104.
     * Dragging alpha to y=95 is gamma's bottom half → into `squad` at post-remove index 2.
     */
    it('live-applies a shadow order and commits exactly ONE move on release', () => {
        const onMoveWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onMoveWorkspace={onMoveWorkspace} />);

        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 95 });

        // Live-applied locally: alpha now renders as the group's last child…
        expect(rowIDs()).toEqual([W4, W2, W3, W1]);
        expect((screen.getAllByTestId('workspace-row')[3] as HTMLElement).dataset['depth']).toBe('1');
        // …and NOTHING has been sent to the daemon yet.
        expect(onMoveWorkspace).not.toHaveBeenCalled();

        fireEvent.mouseUp(window);
        expect(onMoveWorkspace).toHaveBeenCalledTimes(1);
        expect(onMoveWorkspace).toHaveBeenCalledWith({ workspaceID: W1, groupID: G1, index: 2 });
    });

    it('collapses a whole drag gesture into one commit, however many moves it took', () => {
        const onMoveWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onMoveWorkspace={onMoveWorkspace} />);

        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        for (const clientY of [30, 50, 70, 95, 70, 30]) fireEvent.mouseMove(window, { clientY });
        fireEvent.mouseUp(window);

        expect(onMoveWorkspace).toHaveBeenCalledTimes(1);
    });

    it('does not move below the 5px threshold, and commits nothing when the row lands home', () => {
        const onMoveWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onMoveWorkspace={onMoveWorkspace} />);

        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 13 });
        expect(rowIDs()).toEqual([W1, W4, W2, W3]);
        fireEvent.mouseUp(window);
        expect(onMoveWorkspace).not.toHaveBeenCalled();

        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 8 }); // back over alpha's own top half
        fireEvent.mouseUp(window);
        expect(onMoveWorkspace).not.toHaveBeenCalled();
    });

    it('the click that follows a drag does not activate the dragged row', () => {
        const onActivateWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onActivateWorkspace={onActivateWorkspace} />);

        const row = screen.getAllByTestId('workspace-row')[0] as HTMLElement;
        fireEvent.mouseDown(row, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 95 });
        fireEvent.mouseUp(window);
        fireEvent.click(row); // the browser's synthetic click after the gesture
        expect(onActivateWorkspace).not.toHaveBeenCalled();

        // …and the KELPIT click is a normal activation again.
        fireEvent.click(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        expect(onActivateWorkspace).toHaveBeenCalledTimes(1);
    });

    it('a group header target is preview-only during the drag, applied on release', () => {
        const onMoveWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onMoveWorkspace={onMoveWorkspace} />);

        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 58 }); // the header's bottom half

        // The order is NOT live-applied (the cursor transits headers constantly, §5.5) —
        // the header tints instead.
        expect(rowIDs()).toEqual([W1, W4, W2, W3]);
        expect(screen.getByTestId('group-header').dataset['dropPreview']).toBe('true');

        fireEvent.mouseUp(window);
        expect(screen.getByTestId('group-header').dataset['dropPreview']).toBe('false');
        expect(onMoveWorkspace).toHaveBeenCalledTimes(1);
        expect(onMoveWorkspace).toHaveBeenCalledWith({ workspaceID: W1, groupID: G1, index: 2 });
    });

    it('a group header drag moves the whole block once', () => {
        const onMoveGroup = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onMoveGroup={onMoveGroup} />);

        fireEvent.mouseDown(screen.getByTestId('group-header'), { clientY: 50 });
        fireEvent.mouseMove(window, { clientY: 6 }); // alpha's span, top half → index 0
        fireEvent.mouseUp(window);

        expect(onMoveGroup).toHaveBeenCalledTimes(1);
        expect(onMoveGroup).toHaveBeenCalledWith({ groupID: G1, index: 0 });
    });
});

describe('drag auto-scroll (§5.5)', () => {
    /**
     * Ten top-level rows of 20px under the 4px content padding (4..204) in a faked 100px
     * viewport, so the list scrolls 104px and the bottom band is client y 60..100. jsdom lays
     * nothing out, so the zones come from `rowHeight` and the cursor's content y is
     * `clientY + scrollTop`. Every row may be nested onto: the host wires `onNestWorkspaces` and
     * the dragged row has no children.
     */
    const ids = Array.from({ length: 10 }, (_, index) => `bbbbbbbb-0000-4000-8000-0000000000${String(index + 10)}`);
    const many = (): ChromeSidebarEntry[] =>
        ids.map((id, index) => ({ kind: 'workspace', workspace: workspace(id, `w${String(index + 1)}`) }));

    afterEach(() => {
        vi.useRealTimers();
    });

    function mount(
        contentHeight: number,
        entries: () => ChromeSidebarEntry[] = many
    ): {
        list: HTMLElement;
        onMoveWorkspace: ReturnType<typeof vi.fn>;
        onNestWorkspaces: ReturnType<typeof vi.fn>;
        rerenderWithFreshProps: () => void;
    } {
        vi.useFakeTimers();
        const onMoveWorkspace = vi.fn();
        const onNestWorkspaces = vi.fn();
        const element = (): ReactElement => (
            <Sidebar
                {...noopProps()}
                activeWorkspaceID={ids[0] as string}
                entries={entries()}
                onMoveWorkspace={onMoveWorkspace}
                onNestWorkspaces={onNestWorkspaces}
            />
        );
        const { rerender } = render(element());
        const list = screen.getByTestId('sidebar').querySelector<HTMLElement>('[role="listbox"]');
        if (list === null) throw new Error('no list');
        const viewport = 100;
        let scrollTop = 0;
        Object.defineProperty(list, 'getBoundingClientRect', {
            configurable: true,
            value: () => ({ top: 0, bottom: viewport, height: viewport, left: 0, right: 240, width: 240, x: 0, y: 0 })
        });
        Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => viewport });
        Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => contentHeight });
        Object.defineProperty(list, 'scrollTop', {
            configurable: true,
            get: () => scrollTop,
            set: (value: number) => {
                scrollTop = Math.min(Math.max(0, value), Math.max(0, contentHeight - viewport));
            }
        });
        // A parent render, as the 1 s agent-status tick does: every prop object is new.
        const rerenderWithFreshProps = (): void => {
            rerender(element());
        };
        return { list, onMoveWorkspace, onNestWorkspaces, rerenderWithFreshProps };
    }

    function tick(): void {
        act(() => {
            vi.advanceTimersByTime(15);
        });
    }

    function nestPreviews(): string[] {
        return screen
            .getAllByTestId('workspace-row')
            .filter((element) => element.dataset['dropPreview'] === 'true')
            .map((element) => element.dataset['workspaceId'] ?? '');
    }

    it('never nests while the list scrolls under a still pointer, and the release moves', () => {
        const { list, onMoveWorkspace, onNestWorkspaces } = mount(204);
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        // The entering move itself, before any tick: content y 72 is w4's middle third
        // (64..84, middle 70.67..77.33), which would nest but must read the slot before it.
        fireEvent.mouseMove(window, { clientY: 72 });
        expect(list.dataset['dragTarget']).toBe('topLevel:2');
        expect(nestPreviews()).toEqual([]);
        const seen = new Set<string>();
        for (let index = 0; index < 25; index += 1) {
            expect(list.dataset['dragTarget']).not.toMatch(/^ontoWorkspace/);
            expect(nestPreviews()).toEqual([]);
            seen.add(list.dataset['dragTarget'] ?? '');
            tick();
        }
        // The sweep really scrolled, through several rows' middle thirds.
        expect(list.scrollTop).toBe(75);
        expect(seen.size).toBeGreaterThan(3);
        fireEvent.mouseUp(window);
        expect(onNestWorkspaces).not.toHaveBeenCalled();
        expect(onMoveWorkspace).toHaveBeenCalledTimes(1);
    });

    it('nests again once the list hits its end, without another pointer move', () => {
        const { list, onMoveWorkspace, onNestWorkspaces } = mount(204);
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 70 });
        for (let index = 0; index < 60; index += 1) tick();
        expect(list.scrollTop).toBe(104);
        // Content y 174 is the middle of the row in slot 8 (164..184): w9, the dragged w1 now
        // sitting just above it.
        expect(list.dataset['dragY']).toBe('174');
        expect(list.dataset['dragTarget']).toBe(`ontoWorkspace:${ids[8] as string}`);
        expect(nestPreviews()).toEqual([ids[8]]);
        fireEvent.mouseUp(window);
        expect(onMoveWorkspace).not.toHaveBeenCalled();
        expect(onNestWorkspaces).toHaveBeenCalledWith({ workspaceIDs: [ids[0]], parentID: ids[8], index: 0 });
    });

    it('keeps scrolling under a still pointer across a parent re-render (#415)', () => {
        const { list, rerenderWithFreshProps } = mount(204);
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 72 });
        for (let index = 0; index < 5; index += 1) tick();
        expect(list.scrollTop).toBe(15);
        rerenderWithFreshProps();
        for (let index = 0; index < 5; index += 1) tick();
        expect(list.scrollTop).toBe(30);
        rerenderWithFreshProps();
        rerenderWithFreshProps();
        for (let index = 0; index < 5; index += 1) tick();
        expect(list.scrollTop).toBe(45);
        fireEvent.mouseUp(window);
        // The release still stops it, re-render or not.
        for (let index = 0; index < 5; index += 1) tick();
        expect(list.scrollTop).toBe(45);
    });

    it('a press under the drag threshold never scrolls, parent re-render or not (#415)', () => {
        const { list, rerenderWithFreshProps } = mount(204);
        // Pressed IN the bottom band and moved 3px: under the 5px threshold, so no drag yet.
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[3] as HTMLElement, { clientY: 70 });
        fireEvent.mouseMove(window, { clientY: 73 });
        rerenderWithFreshProps();
        for (let index = 0; index < 5; index += 1) tick();
        expect(list.scrollTop).toBe(0);
        expect(list.dataset['dragAutoscroll']).not.toBe('true');
        fireEvent.mouseUp(window);
    });

    it('a press after a gesture whose mouseup was lost does not inherit its auto-scroll (#415)', () => {
        const { list } = mount(204);
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 72 });
        tick();
        expect(list.dataset['dragAutoscroll']).toBe('true');
        const scrolled = list.scrollTop;
        // No mouseup: the next press replaces the drag while the pointer is still in the band.
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[4] as HTMLElement, { clientY: 80 });
        for (let index = 0; index < 5; index += 1) tick();
        expect(list.scrollTop).toBe(scrolled);
        expect(list.dataset['dragAutoscroll']).toBe('false');
        fireEvent.mouseUp(window);
    });

    it('an unmount mid-sweep leaves no auto-scroll interval running (#415)', () => {
        const { list, rerenderWithFreshProps } = mount(204);
        const idle = vi.getTimerCount();
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        fireEvent.mouseMove(window, { clientY: 72 });
        rerenderWithFreshProps();
        tick();
        expect(list.dataset['dragAutoscroll']).toBe('true');
        expect(vi.getTimerCount()).toBeGreaterThan(idle);
        cleanup();
        // Whatever else the unmount leaves (springs, retire timers) runs out; the interval would not.
        act(() => {
            vi.advanceTimersByTime(5000);
        });
        expect(vi.getTimerCount()).toBe(0);
    });

    /**
     * #416: `ids[0..5]` top level (4..124), the group's header (124..144, bottom half 134..144),
     * then the group's members when it is expanded, then the rest of `ids` top level.
     */
    const groupID = 'cccccccc-0000-4000-8000-000000000416';
    const withGroup =
        (collapsed: boolean, membersFrom = 6, membersTo = 8) =>
        (): ChromeSidebarEntry[] => [
            ...ids.slice(0, membersFrom).map((id, index) => ({
                kind: 'workspace' as const,
                workspace: workspace(id, `w${String(index + 1)}`)
            })),
            {
                kind: 'group',
                group: { id: groupID, name: 'squad', color: null, icon: null, isCollapsed: collapsed },
                workspaces: ids
                    .slice(membersFrom, membersTo)
                    .map((id, index) => workspace(id, `m${String(index + 1)}`))
            },
            ...ids.slice(membersTo).map((id, index) => ({
                kind: 'workspace' as const,
                workspace: workspace(id, `w${String(membersTo + index + 1)}`)
            }))
        ];
    function headerTinted(): boolean {
        return screen.getByTestId('group-header').dataset['dropPreview'] === 'true';
    }

    it('a header passing under the band offers the slot under it, not an append, and the release lands there (#416)', () => {
        const { list, onMoveWorkspace } = mount(224, withGroup(false));
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        list.scrollTop = 50;
        // Content y 138: the header's bottom half, entered from the band with the list able to scroll.
        fireEvent.mouseMove(window, { clientY: 88 });
        expect(list.dataset['dragY']).toBe('138');
        expect(list.dataset['dragTarget']).toBe(`intoGroup:${groupID}:0`);
        expect(headerTinted()).toBe(false);
        fireEvent.mouseUp(window);
        expect(onMoveWorkspace).toHaveBeenCalledWith({ workspaceID: ids[0], groupID, index: 0 });
    });

    it('a collapsed header passing under the band offers the slot after the group (#416)', () => {
        const { list, onMoveWorkspace } = mount(184, withGroup(true));
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        list.scrollTop = 50;
        fireEvent.mouseMove(window, { clientY: 88 });
        expect(list.dataset['dragY']).toBe('138');
        // Top level once w1 is out: [w2..w6, squad, w9, w10], so after the group is 6.
        expect(list.dataset['dragTarget']).toBe('topLevel:6');
        expect(headerTinted()).toBe(false);
        fireEvent.mouseUp(window);
        expect(onMoveWorkspace).toHaveBeenCalledWith({ workspaceID: ids[0], groupID: null, index: 6 });
    });

    it('a whole sweep past a header never offers ontoGroupHeader nor tints it (#416)', () => {
        for (const [collapsed, contentHeight] of [
            [false, 224],
            [true, 184]
        ] as const) {
            const { list } = mount(contentHeight, withGroup(collapsed));
            fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
            fireEvent.mouseMove(window, { clientY: 88 });
            // Reverting the resolver's header branch makes this read ontoGroupHeader mid-sweep,
            // so the sweep does carry the header past the pointer.
            let ticks = 0;
            for (; ticks < 60 && list.dataset['dragAutoscroll'] === 'true'; ticks += 1) {
                expect(list.dataset['dragTarget']).not.toMatch(/^ontoGroupHeader/);
                expect(headerTinted()).toBe(false);
                tick();
            }
            expect(ticks).toBeGreaterThan(10);
            expect(list.dataset['dragAutoscroll']).toBe('false');
            fireEvent.mouseUp(window);
            cleanup();
            vi.useRealTimers();
        }
    });

    it('a header in the band once the list cannot scroll appends again (#416)', () => {
        // The group last: w1..w9 top level (4..184), the collapsed header 184..204.
        const { list } = mount(204, withGroup(true, 9, 10));
        fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
        list.scrollTop = 104;
        fireEvent.mouseMove(window, { clientY: 90 });
        expect(list.dataset['dragY']).toBe('194');
        expect(list.dataset['dragTarget']).toBe(`ontoGroupHeader:${groupID}`);
        expect(headerTinted()).toBe(true);
        fireEvent.mouseUp(window);
    });

    it('nests as before outside the band, or in a band the list cannot scroll toward', () => {
        for (const contentHeight of [204, 100]) {
            const { list, onNestWorkspaces } = mount(contentHeight);
            fireEvent.mouseDown(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { clientY: 10 });
            // Clear of both bands: w3's middle third (44..64).
            fireEvent.mouseMove(window, { clientY: 54 });
            expect(list.dataset['dragTarget']).toBe(`ontoWorkspace:${ids[2] as string}`);
            // The top band at scrollTop 0: nothing to scroll toward, so w2's middle still nests.
            fireEvent.mouseMove(window, { clientY: 34 });
            expect(list.dataset['dragTarget']).toBe(`ontoWorkspace:${ids[1] as string}`);
            tick();
            expect(list.scrollTop).toBe(0);
            fireEvent.mouseUp(window);
            expect(onNestWorkspaces).toHaveBeenCalledWith({ workspaceIDs: [ids[0]], parentID: ids[1], index: 0 });
            cleanup();
            vi.useRealTimers();
        }
    });
});

describe('filter field', () => {
    it('renders a flat list with the group caption and no ⌘N badges', () => {
        render(<Sidebar {...noopProps()} entries={entries()} filter="ta" />);
        expect(screen.getByTestId('sidebar-filtered')).toBeDefined();
        expect(rowIDs()).toEqual([W4, W2]);
        expect(screen.queryAllByTestId('cmd-badge')).toHaveLength(0);
        expect(screen.getByText('in squad')).toBeDefined();
    });

    it('descends into a collapsed group (find-anything)', () => {
        render(<Sidebar {...noopProps()} entries={entries({ collapsed: true })} filter="beta" />);
        expect(rowIDs()).toEqual([W2]);
    });

    it('Enter activates the first match and clears the filter', () => {
        const onActivateWorkspace = vi.fn();
        const onFilterChange = vi.fn();
        render(
            <Sidebar
                {...noopProps()}
                entries={entries()}
                filter="ta"
                onFilterChange={onFilterChange}
                onActivateWorkspace={onActivateWorkspace}
            />
        );
        fireEvent.keyDown(screen.getByLabelText('Filter workspaces or labels'), { key: 'Enter' });
        expect(onActivateWorkspace).toHaveBeenCalledWith(W4);
        expect(onFilterChange).toHaveBeenCalledWith('');
    });

    it('shows the empty state', () => {
        render(<Sidebar {...noopProps()} entries={entries()} filter="zzz" />);
        expect(screen.getByText('No matches')).toBeDefined();
        expect(screen.queryAllByTestId('workspace-row')).toHaveLength(0);
    });
});

describe('selection', () => {
    it('cmd-click multi-selects and shows the selection header', () => {
        const onActivateWorkspace = vi.fn();
        render(<Sidebar {...noopProps()} entries={entries()} onActivateWorkspace={onActivateWorkspace} />);
        fireEvent.click(screen.getAllByTestId('workspace-row')[1] as HTMLElement, { metaKey: true });
        expect(onActivateWorkspace).not.toHaveBeenCalled();
        expect(screen.getByTestId('selection-header').textContent).toContain('1 selected');

        fireEvent.click(screen.getByText('Clear'));
        expect(screen.queryByTestId('selection-header')).toBeNull();
    });
});

// ── the sidebar sweep: selection edges and the group glyph ───────────────────────────

describe('selection edges', () => {
    function selectedIDs(): string[] {
        return screen
            .getAllByTestId('workspace-row')
            .filter((row) => row.dataset['selected'] === 'true')
            .map((row) => row.dataset['workspaceId'] ?? '');
    }

    it('ranges from an explicit anchor that a toggle-OFF moves too (§WS-044/§WS-046)', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const rows = (): HTMLElement[] => screen.getAllByTestId('workspace-row');

        // Anchor at alpha, then range to gamma: the whole visible run.
        fireEvent.click(rows()[0] as HTMLElement, { metaKey: true });
        fireEvent.click(rows()[3] as HTMLElement, { shiftKey: true });
        expect(selectedIDs()).toEqual([W1, W4, W2, W3]);

        // A range extension does NOT move the anchor, so shrinking the range re-ranges from
        // alpha rather than walking away from it.
        fireEvent.click(rows()[1] as HTMLElement, { shiftKey: true });
        expect(selectedIDs()).toEqual([W1, W4]);

        // Toggling delta OFF moves the anchor onto delta — the rule the insertion-order
        // inference got wrong, because it left the anchor on whatever remained last.
        fireEvent.click(rows()[1] as HTMLElement, { metaKey: true });
        expect(selectedIDs()).toEqual([W1]);
        fireEvent.click(rows()[3] as HTMLElement, { shiftKey: true });
        expect(selectedIDs()).toEqual([W4, W2, W3]);
    });

    it('shift-clicking with nothing selected falls back to the active workspace (§WS-044)', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        // `activeWorkspaceID` is alpha, so the range runs alpha → beta.
        fireEvent.click(screen.getAllByTestId('workspace-row')[2] as HTMLElement, { shiftKey: true });
        expect(selectedIDs()).toEqual([W1, W4, W2]);
    });

    it('clears the selection when the filter field is submitted (§WS-011)', () => {
        const onActivateWorkspace = vi.fn();
        const onFilterChange = vi.fn();
        const view = render(
            <Sidebar
                {...noopProps()}
                onFilterChange={onFilterChange}
                entries={entries()}
                onActivateWorkspace={onActivateWorkspace}
            />
        );
        fireEvent.click(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { metaKey: true });
        fireEvent.click(screen.getAllByTestId('workspace-row')[1] as HTMLElement, { metaKey: true });
        expect(selectedIDs()).toEqual([W1, W4]);

        view.rerender(
            <Sidebar
                {...noopProps()}
                filter="gam"
                onFilterChange={onFilterChange}
                entries={entries()}
                onActivateWorkspace={onActivateWorkspace}
            />
        );
        fireEvent.keyDown(screen.getByLabelText('Filter workspaces or labels'), { key: 'Enter' });
        expect(onActivateWorkspace).toHaveBeenCalledWith(W3);
        expect(onFilterChange).toHaveBeenLastCalledWith('');

        view.rerender(<Sidebar {...noopProps()} onFilterChange={onFilterChange} entries={entries()} />);
        expect(selectedIDs()).toEqual([]);
    });

    it('clears the selection when a filtered row is plain-clicked (§WS-018)', () => {
        const onFilterChange = vi.fn();
        const onActivateWorkspace = vi.fn();
        const view = render(
            <Sidebar
                {...noopProps()}
                onFilterChange={onFilterChange}
                entries={entries()}
                onActivateWorkspace={onActivateWorkspace}
            />
        );
        fireEvent.click(screen.getAllByTestId('workspace-row')[0] as HTMLElement, { metaKey: true });
        fireEvent.click(screen.getAllByTestId('workspace-row')[1] as HTMLElement, { metaKey: true });

        view.rerender(
            <Sidebar
                {...noopProps()}
                filter="gam"
                onFilterChange={onFilterChange}
                entries={entries()}
                onActivateWorkspace={onActivateWorkspace}
            />
        );
        fireEvent.click(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        expect(onActivateWorkspace).toHaveBeenCalledWith(W3);
        expect(onFilterChange).toHaveBeenLastCalledWith('');

        view.rerender(<Sidebar {...noopProps()} onFilterChange={onFilterChange} entries={entries()} />);
        expect(selectedIDs()).toEqual([]);
    });
});

describe('group glyph and menus', () => {
    it('fills the folder once a group has a colour, and outlines it when it has none (§WS-036)', () => {
        const view = render(<Sidebar {...noopProps()} entries={entries()} />);
        const folder = (): HTMLElement | null =>
            screen.getByTestId('group-header').querySelector('[data-icon="folder"]');
        expect(folder()?.getAttribute('data-filled')).toBe('true');

        const colourless = entries();
        colourless[2] = {
            kind: 'group',
            group: { id: G1, name: 'squad', color: null, icon: null, isCollapsed: false },
            workspaces: [workspace(W2, 'beta'), workspace(W3, 'gamma')]
        };
        view.rerender(<Sidebar {...noopProps()} entries={colourless} />);
        expect(folder()?.getAttribute('data-filled')).toBeNull();
    });

    it('says "Reset to Folder" on a group and "Reset to Letter" on a workspace (§WS-066)', () => {
        render(<Sidebar {...noopProps()} entries={entries()} onSetGroupIcon={vi.fn()} />);
        fireEvent.contextMenu(screen.getByTestId('group-header'));
        fireEvent.mouseEnter(screen.getByText('Change Icon'));
        expect(within(screen.getByTestId('context-submenu')).getByText('Reset to Folder')).toBeTruthy();

        fireEvent.mouseDown(document.body);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        fireEvent.mouseEnter(screen.getByText('Change Icon'));
        expect(within(screen.getByTestId('context-submenu')).getByText('Reset to Letter')).toBeTruthy();
    });
});

// ── §WS-052: "Move to Group ▸ New Group…" ───────────────────────────────────────────

describe('move to group', () => {
    /** Open the Move to Group submenu on a row and hand back its scope. */
    function openMoveSubmenu(rowIndex: number, extra: Record<string, unknown> = {}): HTMLElement {
        render(<Sidebar {...noopProps()} entries={entries()} {...extra} />);
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[rowIndex] as HTMLElement);
        fireEvent.mouseEnter(screen.getByText('Move to Group'));
        return screen.getByTestId('context-submenu');
    }

    it('offers "New Group…" after the existing destinations', () => {
        const onCreateGroupWithWorkspace = vi.fn();
        // Row 0 is `alpha`, a top-level workspace: no "Remove from Group", one group to move to.
        const submenu = openMoveSubmenu(0, { onCreateGroupWithWorkspace });
        expect(menuLabels(submenu)).toEqual(['squad', 'New Group…']);

        fireEvent.click(within(submenu).getByText('New Group…'));
        expect(onCreateGroupWithWorkspace).toHaveBeenCalledWith(W1);
        // It is a real menu activation: the whole menu closes behind it, like every other row.
        expect(screen.queryByTestId('context-menu')).toBeNull();
    });

    it('keeps "Remove from Group" first for a grouped row, with New Group… still last', () => {
        // Row 2 is `beta`, inside `squad` — so the un-group verb leads and `squad` is dimmed.
        const submenu = openMoveSubmenu(2, { onCreateGroupWithWorkspace: vi.fn() });
        expect(menuLabels(submenu)).toEqual(['Remove from Group', 'squad', 'New Group…']);
        expect(
            (within(submenu).getByText('squad').closest('[data-menu-item]') as HTMLElement).getAttribute(
                'aria-disabled'
            )
        ).toBe('true');
    });

    it('separates the destinations from the two verbs either side of them', () => {
        const submenu = openMoveSubmenu(2, { onCreateGroupWithWorkspace: vi.fn() });
        // One rule under "Remove from Group", one over "New Group…" — the Swift's own dividers.
        expect(submenu.querySelectorAll('[role="separator"]').length).toBe(2);
    });

    it('drops the entry entirely when assembly has not wired it', () => {
        // The submenu is then exactly what it was before §WS-052, rather than an inert row.
        expect(menuLabels(openMoveSubmenu(0))).toEqual(['squad']);
    });
});

// ── §WS-004: the footer bar and its chevron menu ────────────────────────────────────
//
// `WorkspaceListView.swift:394-446`: one `HStack(spacing: 6)` under `.padding(12)` — a plain
// "+ New Workspace" button, a small `chevron.down` MENU offering New Workspace / New Group, a
// spacer, and an 11pt monospaced `⌘N` hint. What is NOT in it matters as much as what is:
// there is no second "New Group" text button and no settings gear.

/** The footer row — the always-present bar, not the create form that replaces it. */
function footerRow(): HTMLElement {
    return screen.getByTestId('sidebar-new-workspace').parentElement as HTMLElement;
}

function openFooterMenu(): HTMLElement {
    fireEvent.click(screen.getByTestId('sidebar-new-menu-toggle'));
    return screen.getByTestId('context-menu');
}

describe('the footer bar (§WS-004)', () => {
    it('carries exactly the Swift’s controls: "+ New Workspace", a chevron, a ⌘N hint', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const row = footerRow();
        const buttons = [...row.querySelectorAll('button')];
        expect(buttons.map((button) => button.getAttribute('data-testid'))).toEqual([
            'sidebar-new-workspace',
            'sidebar-new-menu-toggle'
        ]);
        expect((buttons[0]?.textContent ?? '').trim()).toBe('New Workspace');
        expect(buttons[0]?.querySelector('[data-icon="plus"]')).not.toBeNull();
        expect(buttons[1]?.querySelector('[data-icon="chevron-down"]')).not.toBeNull();
        expect(screen.getByTestId('sidebar-new-workspace-hint').textContent).toBe('⌘N');
    });

    it('has NO separate New Group button in the footer', () => {
        render(<Sidebar {...noopProps()} entries={entries()} onCreateGroup={vi.fn()} />);
        // The label exists only inside the chevron menu, which is closed.
        expect(within(footerRow()).queryByText('New Group')).toBeNull();
        expect(screen.queryByTestId('context-menu')).toBeNull();
    });

    it('has NO settings gear, even when assembly wires onOpenSettings', () => {
        // `onOpenSettings` is still read — the Labels submenu's "Manage Labels…" deep link uses
        // it — so its presence must not put a control back in the footer. Settings keeps ⌘,,
        // the ••• menu's "Settings…" row (§APP-053) and the command palette.
        render(<Sidebar {...noopProps()} entries={entries()} onOpenSettings={vi.fn()} />);
        expect(screen.queryByTestId('sidebar-settings')).toBeNull();
        expect(footerRow().querySelector('[data-icon="gear"]')).toBeNull();
    });

    it('spends the Swift’s numbers: 12px bar padding, 6px between the controls', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const row = footerRow();
        expect(row.style.gap).toBe('6px');
        expect((row.parentElement as HTMLElement).style.padding).toBe('12px');
    });

    it('puts the ⌘N hint at the trailing edge, outside the button it belongs to', () => {
        // It used to ride INSIDE the button, because trailing it after a "New Group" button
        // read as New Group's shortcut (the run-B nit). That button is gone.
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const hint = screen.getByTestId('sidebar-new-workspace-hint');
        expect(screen.getByTestId('sidebar-new-workspace').contains(hint)).toBe(false);
        expect(hint.parentElement).toBe(footerRow());
        expect(hint.className).toContain('ml-auto');
        expect(hint.className).toContain('font-mono');
        expect(hint.className).toContain('text-[11px]');
    });

    it('opens the New Workspace form from the + button', () => {
        render(<Sidebar {...noopProps()} entries={entries()} onCreateWorkspace={vi.fn()} />);
        fireEvent.click(screen.getByTestId('sidebar-new-workspace'));
        expect(screen.getByTestId('new-workspace-form')).toBeDefined();
    });
});

describe('the footer chevron menu (§WS-004)', () => {
    it('opens on click with exactly two rows, and closes on a second click', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        const toggle = screen.getByTestId('sidebar-new-menu-toggle');
        expect(toggle.getAttribute('aria-haspopup')).toBe('menu');
        expect(toggle.getAttribute('aria-expanded')).toBe('false');

        expect(menuLabels(openFooterMenu())).toEqual(['New Workspace', 'New Group']);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');

        fireEvent.click(toggle);
        expect(screen.queryByTestId('context-menu')).toBeNull();
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });

    it('"New Workspace" opens the same form the + button does', () => {
        render(<Sidebar {...noopProps()} entries={entries()} onCreateWorkspace={vi.fn()} />);
        fireEvent.click(within(openFooterMenu()).getByText('New Workspace'));
        expect(screen.getByTestId('new-workspace-form')).toBeDefined();
        expect(screen.queryByTestId('context-menu')).toBeNull();
    });

    it('"New Group" runs ⌘⇧G’s own one-shot, not the form', () => {
        // `WorkspaceListView.swift:414-417` — `createGroup(name:autoRename:)`, the same call the
        // chord and File ▸ New Group make (§WS-123): mint, inline rename, reveal.
        const onNewGroupWithRename = vi.fn();
        const onCreateGroup = vi.fn();
        render(
            <Sidebar
                {...noopProps()}
                entries={entries()}
                onCreateGroup={onCreateGroup}
                onNewGroupWithRename={onNewGroupWithRename}
            />
        );
        fireEvent.click(within(openFooterMenu()).getByText('New Group'));
        expect(onNewGroupWithRename).toHaveBeenCalledTimes(1);
        // The form is what it must NOT do — a name typed up front is the divergence this closed.
        expect(screen.queryByTestId('new-group-form')).toBeNull();
        expect(onCreateGroup).not.toHaveBeenCalled();
    });

    it('falls back to the New Group form when assembly has not wired the one-shot', () => {
        render(<Sidebar {...noopProps()} entries={entries()} onCreateGroup={vi.fn()} />);
        fireEvent.click(within(openFooterMenu()).getByText('New Group'));
        expect(screen.getByTestId('new-group-form')).toBeDefined();
    });

    it('takes the keyboard on open, so the first row is one Enter away', () => {
        const onNewGroupWithRename = vi.fn();
        render(
            <Sidebar {...noopProps()} entries={entries()} onNewGroupWithRename={onNewGroupWithRename} />
        );
        const menu = openFooterMenu();
        const rows = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
        expect(document.activeElement).toBe(rows[0]);

        // Enter on a focused button IS a click; jsdom does not synthesise it, so the assertion
        // is that activating the FOCUSED row runs that row's action.
        rows[1]?.focus();
        fireEvent.click(document.activeElement as HTMLElement);
        expect(onNewGroupWithRename).toHaveBeenCalledTimes(1);
    });

    it('dismisses on Escape and hands the keyboard back to the chevron', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        openFooterMenu();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByTestId('context-menu')).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('sidebar-new-menu-toggle'));
    });

    it('dismisses on an outside click', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        openFooterMenu();
        fireEvent.mouseDown(document.body);
        expect(screen.queryByTestId('context-menu')).toBeNull();
    });

    it('is one menu at a time — a row’s context menu replaces it', () => {
        render(<Sidebar {...noopProps()} entries={entries()} />);
        openFooterMenu();
        fireEvent.contextMenu(screen.getAllByTestId('workspace-row')[0] as HTMLElement);
        expect(screen.getAllByTestId('context-menu')).toHaveLength(1);
        expect(menuLabels(screen.getByTestId('context-menu'))).toContain('Rename…');
    });
});
