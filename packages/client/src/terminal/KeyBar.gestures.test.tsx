/**
 * B3, the key bar's shape and gestures (kelpi-docs `mobile-ui-rebuild/DESIGN.md` §4.1).
 *
 * A file of its own beside `KeyBar.test.tsx` for the reason `TerminalPane.touch.test.tsx` gives:
 * the C-lane file is long, and what B3 added is a different subject. That file owns the BYTES (a
 * real engine) and the C1 to C9 rules; this one owns what B3 put on top: the three zones, the set
 * per pane kind, the hold, the repeat, the swipe, the lock and the Ctrl panel. Everything here runs
 * against a recording `sendKey`, because what a gesture is decided to BE is the whole question,
 * and `KeyBar.test.tsx`'s engine block measures what each answer encodes to.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    KEY_ARROW_GAP_PX,
    KEY_BAR_GAP_PX,
    KEY_BAR_LEFT_KEYS,
    KEY_BAR_MIDDLE_KEYS,
    KEY_BAR_RIGHT_KEYS,
    KEY_CAP_HEIGHT_PX,
    KEY_CAP_PADDING_PX,
    KEY_CAP_WIDTH_PX,
    KEY_CORNER_ROOM_PX,
    KEY_HAPTIC_MS,
    KEY_HOLD_MS,
    KEY_MIDDLE_ATTR,
    KEY_PANEL_ATTR,
    KEY_PANEL_HISTORY_STATE,
    KEY_REPEAT_DELAY_MS,
    KEY_SWIPE_MIN_PX,
    KeyBar,
    MODIFIER_LOCK_WINDOW_MS,
    armedModifiers,
    classifyKeyGesture,
    keyBarMiddleFromIds,
    keyBarSetFor,
    nextModifierLatch,
    repeatIntervalMs,
    shiftApplies,
    spentLatches,
    type KeyBarKey,
    type KeyBarSet,
    type KeyPanelHistoryLike
} from './KeyBar';
import type { TerminalKeyInit } from './renderer';

// ── the pure rules ──────────────────────────────────────────────────────────────────

describe('keyBarSetFor: the middle follows the pane kind', () => {
    it('names the two agents and gives everything else the shell set', () => {
        expect(keyBarSetFor('claude')).toBe('claude');
        expect(keyBarSetFor('codex')).toBe('codex');
        expect(keyBarSetFor(null)).toBe('shell');
        expect(keyBarSetFor(undefined)).toBe('shell');
        // An agent this client has never heard of is still a terminal.
        expect(keyBarSetFor('gemini')).toBe('shell');
    });
});

describe('classifyKeyGesture: a tap stays a tap', () => {
    it('is a tap for anything under the swipe distance, whichever way it wobbled', () => {
        expect(classifyKeyGesture(0, 0)).toBe('tap');
        expect(classifyKeyGesture(10, -10)).toBe('tap');
        expect(classifyKeyGesture(0, -(KEY_SWIPE_MIN_PX - 1))).toBe('tap');
    });

    it('is a swipe up at the distance, mostly vertical', () => {
        expect(classifyKeyGesture(0, -KEY_SWIPE_MIN_PX)).toBe('up');
        expect(classifyKeyGesture(8, -30)).toBe('up');
    });

    it('is nothing for a drag that is mostly sideways, or down', () => {
        expect(classifyKeyGesture(30, -20)).toBe('none');
        expect(classifyKeyGesture(-40, 0)).toBe('none');
        expect(classifyKeyGesture(0, 30)).toBe('none');
        expect(classifyKeyGesture(Number.NaN, 0)).toBe('none');
    });
});

describe('repeatIntervalMs: 80 ms, then faster', () => {
    it('starts at 80 ms and steps down twice', () => {
        expect(repeatIntervalMs(0)).toBe(80);
        expect(repeatIntervalMs(7)).toBe(80);
        expect(repeatIntervalMs(8)).toBe(50);
        expect(repeatIntervalMs(19)).toBe(50);
        expect(repeatIntervalMs(20)).toBe(30);
        expect(repeatIntervalMs(500)).toBe(30);
    });
});

describe('modifier latches: one-shot, and a double tap locks', () => {
    it('goes off, once, locked inside the window, and off again', () => {
        expect(nextModifierLatch('off', null)).toBe('once');
        expect(nextModifierLatch('once', MODIFIER_LOCK_WINDOW_MS)).toBe('locked');
        expect(nextModifierLatch('once', MODIFIER_LOCK_WINDOW_MS + 1)).toBe('off');
        expect(nextModifierLatch('once', null)).toBe('off');
        expect(nextModifierLatch('locked', 10)).toBe('off');
    });

    it('spends a one-shot and keeps a lock, ⇧ included', () => {
        expect(spentLatches({ ctrl: 'once', alt: 'locked', shift: 'once' })).toEqual({ ctrl: 'off', alt: 'locked', shift: 'off' });
        expect(spentLatches({ ctrl: 'off', alt: 'off', shift: 'locked' })).toEqual({ ctrl: 'off', alt: 'off', shift: 'locked' });
        expect(armedModifiers({ ctrl: 'locked', alt: 'off', shift: 'off' })).toEqual({ ctrl: true, alt: false, shift: false });
        expect(armedModifiers({ ctrl: 'off', alt: 'once', shift: 'once' })).toEqual({ ctrl: false, alt: true, shift: true });
    });
});

describe('shiftApplies: ⇧ reaches the keys whose shifted form is a key of its own', () => {
    it('reaches Tab, the arrows, Home, End, PgUp, PgDn, Insert, Delete and the F-keys', () => {
        for (const key of ['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete', 'F1', 'F12']) {
            expect(`${key}: ${String(shiftApplies(key, false))}`).toBe(`${key}: true`);
        }
    });

    it('leaves Esc, Backspace and every printable alone, and Enter unless the kitty protocol is on', () => {
        for (const key of ['Escape', 'Backspace', 'a', '/', '|', 'j', 'F13']) expect(`${key}: ${String(shiftApplies(key, true))}`).toBe(`${key}: false`);
        expect(shiftApplies('Enter', false)).toBe(false);
        expect(shiftApplies('Enter', true)).toBe(true);
    });
});

// ── the component ───────────────────────────────────────────────────────────────────

/** A recording history: what the Ctrl panel pushes and pops, and a back gesture to raise. */
function fakeHistory(): KeyPanelHistoryLike & { pushed: unknown[]; backs: number; popstate(): void } {
    const listeners = new Set<() => void>();
    const fake = {
        pushed: [] as unknown[],
        backs: 0,
        pushState(data: unknown): void {
            fake.pushed.push(data);
        },
        back(): void {
            fake.backs += 1;
        },
        addEventListener(_type: 'popstate', listener: () => void): void {
            listeners.add(listener);
        },
        removeEventListener(_type: 'popstate', listener: () => void): void {
            listeners.delete(listener);
        },
        popstate(): void {
            for (const listener of [...listeners]) listener();
        }
    };
    return fake;
}

interface Bar {
    readonly sent: TerminalKeyInit[];
    readonly pasted: string[];
    readonly vibrations: number[];
    readonly history: ReturnType<typeof fakeHistory>;
    key(id: string): HTMLElement;
    panelKey(id: string): HTMLElement;
    panel(): HTMLElement | null;
    ids(): string[];
    rerender(set: KeyBarSet): void;
}

function mountBar(
    set: KeyBarSet = 'shell',
    options: { readonly onDone?: () => void; readonly middleKeys?: readonly KeyBarKey[]; readonly kitty?: () => boolean } = {}
): Bar {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const area = document.createElement('textarea');
    root.appendChild(area);
    const sent: TerminalKeyInit[] = [];
    const pasted: string[] = [];
    const vibrations: number[] = [];
    const history = fakeHistory();
    const captureRoot = { current: root };
    const element = (keySet: KeyBarSet): React.ReactElement => (
        <KeyBar
            paneID="bar"
            keySet={keySet}
            sendKey={(init) => {
                sent.push(init);
                return true;
            }}
            captureRoot={captureRoot}
            hideKeyboard={() => area.blur()}
            showKeyboard={() => area.focus()}
            pasteText={(text) => {
                pasted.push(text);
                return true;
            }}
            readClipboard={() => Promise.resolve('from the clipboard')}
            vibrate={(ms) => vibrations.push(ms)}
            panelHistory={history}
            onDone={options.onDone}
            middleKeys={options.middleKeys}
            kittyKeyboardActive={options.kitty}
        />
    );
    const view = render(element(set));
    const find = (selector: string): HTMLElement => {
        const found = view.container.querySelector(selector);
        if (found === null) throw new Error(`nothing matches ${selector}`);
        return found as HTMLElement;
    };
    return {
        sent,
        pasted,
        vibrations,
        history,
        key: (id) => find(`[data-terminal-key="${id}"]`),
        panelKey: (id) => find(`[data-terminal-panel-key="${id}"]`),
        panel: () => view.container.querySelector(`[${KEY_PANEL_ATTR}]`),
        ids: () => [...view.container.querySelectorAll('[data-terminal-key]')].map((el) => el.getAttribute('data-terminal-key') ?? ''),
        rerender: (next) => view.rerender(element(next))
    };
}

/** One pointer event at a client point (jsdom has no `PointerEvent`; see `KeyBar.test.tsx`). */
function pointer(target: HTMLElement, type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', x = 100, y = 100): void {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    act(() => {
        fireEvent(target, event);
    });
}

/** A tap as a phone raises it: down, up, then the click the bar must drop. */
function tap(target: HTMLElement): void {
    pointer(target, 'pointerdown');
    pointer(target, 'pointerup');
    act(() => {
        fireEvent.click(target);
    });
}

/** Down, a few moves to `dx`/`dy`, up there. */
function drag(target: HTMLElement, dx: number, dy: number): void {
    pointer(target, 'pointerdown');
    for (let step = 1; step <= 4; step += 1) pointer(target, 'pointermove', 100 + (dx * step) / 4, 100 + (dy * step) / 4);
    pointer(target, 'pointerup', 100 + dx, 100 + dy);
}

function advance(ms: number): void {
    act(() => {
        vi.advanceTimersByTime(ms);
    });
}

const keysOf = (sent: readonly TerminalKeyInit[]): string[] =>
    sent.map((init) => `${init.ctrlKey === true ? 'C-' : ''}${init.altKey === true ? 'A-' : ''}${init.shiftKey === true ? 'S-' : ''}${init.key}`);

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('the three zones and the sets', () => {
    it('keeps Esc and Ctrl on the left and the arrows and Enter on the right, outside the scroll', () => {
        expect(KEY_BAR_LEFT_KEYS.map((key) => key.id)).toEqual(['esc', 'ctrl']);
        expect(KEY_BAR_RIGHT_KEYS.map((key) => key.id)).toEqual(['left', 'down', 'up', 'right', 'enter']);
        const bar = mountBar('claude');
        const middle = document.querySelector(`[${KEY_MIDDLE_ATTR}]`) as HTMLElement;
        for (const id of ['esc', 'ctrl', 'left', 'down', 'up', 'right', 'enter']) expect(middle.contains(bar.key(id))).toBe(false);
    });

    /*
     * The customisable bar's defaults (2026-12-05): Tab first in every set (the owner's "add back
     * tab"), Claude's ⇧Tab key now Tab plus ⇧, and ⇧ beside Tab in the shell's.
     */
    it('shows each default set, Tab first, with Paste and the keyboard toggle at the end of every one', () => {
        expect(KEY_BAR_MIDDLE_KEYS.claude.map((key) => key.label)).toEqual([
            'Tab', '⇧', '⌃C', '/', '@', '⌃J', '⌃O', '⌃R', '!', 'PgUp', 'PgDn', 'Paste', 'Hide'
        ]);
        expect(KEY_BAR_MIDDLE_KEYS.codex.map((key) => key.label)).toEqual(['Tab', '⌃C', '/', '@', '⌃J', '⌃G', '⌃O', '⌃R', 'Paste', 'Hide']);
        expect(KEY_BAR_MIDDLE_KEYS.shell.map((key) => key.label)).toEqual([
            'Tab', '⇧', 'Alt', '|', '/', '-', '~', '`', '⌃R', '⌃D', '⌃Z', '⌃L', 'Home', 'End', 'PgUp', 'PgDn', 'Paste', 'Hide'
        ]);
        // No set leads with the old dedicated ⇧Tab key any more; it is in the catalog only.
        for (const set of ['claude', 'codex', 'shell'] as const) expect(KEY_BAR_MIDDLE_KEYS[set].map((key) => key.id)).not.toContain('shift-tab');
    });

    it('swaps the middle when the pane kind changes, and starts it at its first key', () => {
        const bar = mountBar('shell');
        expect(document.querySelector(`[${KEY_MIDDLE_ATTR}]`)?.getAttribute(KEY_MIDDLE_ATTR)).toBe('shell');
        expect(bar.ids()).toContain('alt');
        bar.rerender('claude');
        expect(document.querySelector(`[${KEY_MIDDLE_ATTR}]`)?.getAttribute(KEY_MIDDLE_ATTR)).toBe('claude');
        expect(bar.ids()).not.toContain('alt');
        expect(bar.ids().slice(0, 5)).toEqual(['esc', 'ctrl', 'tab', 'shift', 'ctrl-c']);
    });

    it('sends what each agent key is: ⇧ then Tab, ⌃C and @ as the keys a keyboard raises', () => {
        const bar = mountBar('claude');
        tap(bar.key('shift'));
        tap(bar.key('tab'));
        tap(bar.key('ctrl-c'));
        tap(bar.key('at'));
        expect(bar.sent).toEqual([
            expect.objectContaining({ key: 'Tab', code: 'Tab', shiftKey: true }),
            expect.objectContaining({ key: 'c', code: 'KeyC', ctrlKey: true }),
            expect.objectContaining({ key: '@', code: 'Digit2', shiftKey: true })
        ]);
        expect(keysOf(bar.sent)).toEqual(['S-Tab', 'C-c', 'S-@']);
    });

    it('keeps the one-gesture ⇧Tab in the Claude set: a swipe up on Tab, with ⇧ in its corner', () => {
        const bar = mountBar('claude');
        expect(bar.key('tab').textContent).toBe('Tab⇧');
        drag(bar.key('tab'), 2, -26);
        expect(bar.sent).toEqual([expect.objectContaining({ key: 'Tab', code: 'Tab', shiftKey: true })]);
        // …and a plain tap is a plain Tab.
        tap(bar.key('tab'));
        expect(keysOf(bar.sent)).toEqual(['S-Tab', 'Tab']);
    });
});

/** The customisable bar (2026-12-05): the host hands the bar the person's middle. */
describe('a customised middle', () => {
    const middleIds = (): string[] =>
        [...(document.querySelector(`[${KEY_MIDDLE_ATTR}]`)?.querySelectorAll('[data-terminal-key]') ?? [])].map((el) => el.getAttribute('data-terminal-key') ?? '');

    it('draws the middle it is given, in that order, between the same fixed ends', () => {
        const bar = mountBar('shell', { middleKeys: keyBarMiddleFromIds(['dollar', 'tab', 'f5', 'shift', 'hide-keyboard']) });
        expect(bar.ids()).toEqual(['esc', 'ctrl', 'dollar', 'tab', 'f5', 'shift', 'hide-keyboard', 'left', 'down', 'up', 'right', 'enter']);
        expect(middleIds()).toEqual(['dollar', 'tab', 'f5', 'shift', 'hide-keyboard']);
        tap(bar.key('dollar'));
        tap(bar.key('shift'));
        tap(bar.key('f5'));
        expect(bar.sent).toEqual([
            expect.objectContaining({ key: '$', code: 'Digit4', shiftKey: true }),
            expect.objectContaining({ key: 'F5', code: 'F5', shiftKey: true })
        ]);
    });

    it('draws an empty middle as the two fixed ends and nothing else', () => {
        const bar = mountBar('claude', { middleKeys: [] });
        expect(bar.ids()).toEqual(['esc', 'ctrl', 'left', 'down', 'up', 'right', 'enter']);
    });

    it('drops the keyboard toggle from a customised middle in compose mode, as from a default one', () => {
        const root = document.createElement('div');
        document.body.appendChild(root);
        render(
            <KeyBar
                paneID="compose"
                middleKeys={keyBarMiddleFromIds(['tab', 'hide-keyboard', 'paste'])}
                keyboardToggle={false}
                sendKey={() => true}
                captureRoot={{ current: root }}
                hideKeyboard={() => undefined}
                showKeyboard={() => undefined}
                pasteText={() => true}
                vibrate={null}
                panelHistory={null}
            />
        );
        expect(middleIds()).toEqual(['tab', 'paste']);
    });

    it('drops an id it does not know, a fixed end and a repeat, keeping the order of the rest', () => {
        expect(keyBarMiddleFromIds(['pipe', 'nonsense', 'esc', 'enter', 'up', 'pipe', 'tab']).map((key) => key.id)).toEqual(['pipe', 'tab']);
    });
});

/**
 * Device round 3, the owner's "more room for the key bar's scrolling middle": in raw mode at 393
 * pt the middle was 65 px, ONE of Claude Code's keys, because round 1's Done was a 50 px word after
 * Enter. jsdom lays nothing out, so the drawn widths are read off the styles and the middle's room
 * is the arithmetic the bar is built from; the round's screenshots measure the same 112 px in a
 * real browser.
 */
describe('room for the middle (device round 3)', () => {
    const capOf = (button: HTMLElement): HTMLElement => button.firstElementChild as HTMLElement;

    it('draws the fixed ends at their narrowest: Esc and Ctrl 36, the arrows a 28 px cluster, Enter and Done 34', () => {
        const bar = mountBar('claude', { onDone: () => undefined });
        expect(['esc', 'ctrl'].map((id) => capOf(bar.key(id)).style.minWidth)).toEqual(['36px', '36px']);
        expect(['left', 'down', 'up', 'right'].map((id) => capOf(bar.key(id)).style.minWidth)).toEqual(['28px', '28px', '28px', '28px']);
        expect(capOf(bar.key('enter')).style.minWidth).toBe('34px');
        expect(capOf(bar.key('done')).style.minWidth).toBe('34px');
        // Every key keeps a target the bar's full height, Done's included.
        for (const id of ['esc', 'ctrl', 'left', 'enter', 'done']) {
            expect(bar.key(id).className).toContain('h-full');
            expect(capOf(bar.key(id)).style.height).toBe(`${String(KEY_CAP_HEIGHT_PX)}px`);
        }
        // The four arrows are one cluster, closer together than the rest of the bar's keys.
        const cluster = bar.key('left').parentElement as HTMLElement;
        expect(['down', 'up', 'right'].every((id) => cluster.contains(bar.key(id)))).toBe(true);
        expect(cluster.contains(bar.key('enter'))).toBe(false);
        expect(cluster.style.gap).toBe(`${String(KEY_ARROW_GAP_PX)}px`);
        expect((bar.key('enter').parentElement as HTMLElement).style.gap).toBe(`${String(KEY_BAR_GAP_PX)}px`);
        expect((bar.key('esc').parentElement as HTMLElement).style.gap).toBe(`${String(KEY_BAR_GAP_PX)}px`);
    });

    it('pads a word by 4 px, and gives a word with a corner symbol a column for it', () => {
        const bar = mountBar('shell');
        expect(capOf(bar.key('alt')).style.padding).toBe(`0px ${String(KEY_CAP_PADDING_PX)}px`);
        // Tab carries ⇧ in its corner: the word keeps clear of it.
        expect(capOf(bar.key('tab')).style.paddingRight).toBe('10px');
        expect(capOf(bar.key('tab')).style.paddingLeft).toBe(`${String(KEY_CAP_PADDING_PX)}px`);
        // A one-glyph key's corner already sits in its floor's room.
        expect(capOf(bar.key('pipe')).style.paddingRight).toBe(`${String(KEY_CAP_PADDING_PX)}px`);
    });

    it('leaves the middle 112 px at 393 pt in raw mode: two and a half keys or more of every default set', () => {
        const { modifier, arrow, enter } = KEY_CAP_WIDTH_PX;
        const gap = KEY_BAR_GAP_PX;
        // The bar's two sides, Esc and Ctrl, the two zone gaps and the middle's two dividers, the
        // arrow cluster, Enter and Done.
        const left = gap + modifier + gap + modifier + gap + 1;
        const right = 1 + gap + (4 * arrow + 3 * KEY_ARROW_GAP_PX) + gap + enter + gap + enter + gap;
        const middle = 393 - left - right;
        expect(middle).toBe(112);
        /*
         * Every default set opens on Tab (its 26 px word, 4 px before it, the 10 px column for the ⇧
         * in its corner and the 1 px border either side) and then keys at the 34 px floor (⇧, ⌃C,
         * Alt, `/`). With the middle's own padding and gaps that is Tab, a second key whole and
         * most of a third: about 2.8 keys (Claude Code's: Tab, ⇧ and ⌃C; the shell's: Tab, ⇧ and
         * Alt; Codex's: Tab, ⌃C and `/`). Round 1 was 65 px, one key; the ⇧Tab-first set was 2.6.
         */
        const tab = 26 + KEY_CAP_PADDING_PX + KEY_CORNER_ROOM_PX + 2;
        const floor = KEY_CAP_WIDTH_PX.key;
        const third = middle - (gap + tab + gap + floor + gap);
        expect(third).toBeGreaterThanOrEqual(floor / 2);
        expect(2 + Math.min(1, third / floor)).toBeGreaterThanOrEqual(2.5);
        for (const set of ['claude', 'codex', 'shell'] as const) {
            const [first, second, next] = KEY_BAR_MIDDLE_KEYS[set];
            expect(`${set}: ${String(first?.id)}`).toBe(`${set}: tab`);
            // The second and third keys are a glyph or two, drawn at the floor.
            for (const key of [second, next]) expect(`${set}/${String(key?.id)}: ${String(Array.from(key?.label ?? '').length <= 3)}`).toBe(`${set}/${String(key?.id)}: true`);
        }
        // Out of raw mode there is no Done: one more key's room.
        expect(middle + gap + enter).toBe(149);
    });

    it('makes Done a check named Done, which leaves raw mode on a click and never ticks on touch-down', () => {
        const onDone = vi.fn();
        const bar = mountBar('claude', { onDone });
        const done = bar.key('done');
        expect(done.getAttribute('aria-label')).toBe('Done');
        expect(done.getAttribute('title')?.length ?? 0).toBeGreaterThan(0);
        // A glyph, not the word: the button reads "Done" to a screen reader and draws a check.
        expect(done.textContent).toBe('');
        expect(done.querySelector('svg')).not.toBeNull();
        expect(bar.ids().slice(-3)).toEqual(['right', 'enter', 'done']);
        pointer(done, 'pointerdown');
        // The haptic rule (device round 2): a key ticks when it acts, never on touch-down.
        expect(bar.vibrations).toEqual([]);
        expect(onDone).not.toHaveBeenCalled();
        pointer(done, 'pointerup');
        act(() => {
            fireEvent.click(done);
        });
        expect(onDone).toHaveBeenCalledTimes(1);
        expect(bar.sent).toEqual([]);
    });

    it('draws no Done out of raw mode', () => {
        const bar = mountBar('claude');
        expect(bar.ids()).not.toContain('done');
    });
});

describe('a tap, a click, and the click after a tap', () => {
    it('answers the release, and drops the click the browser raises after it', () => {
        const bar = mountBar();
        tap(bar.key('esc'));
        expect(keysOf(bar.sent)).toEqual(['Escape']);
    });

    it('presses a key that is only clicked (a screen reader), once', () => {
        const bar = mountBar();
        act(() => {
            fireEvent.click(bar.key('esc'));
        });
        expect(keysOf(bar.sent)).toEqual(['Escape']);
    });

    it('sends nothing for a touch the browser took (pointercancel)', () => {
        const bar = mountBar();
        pointer(bar.key('slash'), 'pointerdown');
        pointer(bar.key('slash'), 'pointercancel');
        advance(2_000);
        expect(bar.sent).toEqual([]);
    });

    it('draws the pressed state while the finger is down, and ticks the haptic only when the key acts', () => {
        const bar = mountBar();
        pointer(bar.key('esc'), 'pointerdown');
        expect(bar.key('esc').hasAttribute('data-pressed')).toBe(true);
        // A finger landing may be the start of a scroll of the middle: no tick yet.
        expect(bar.vibrations).toEqual([]);
        pointer(bar.key('esc'), 'pointerup');
        expect(bar.key('esc').hasAttribute('data-pressed')).toBe(false);
        expect(bar.vibrations).toEqual([KEY_HAPTIC_MS]);
    });

    it('does not tick for a touch the browser took to scroll the middle (device round 2)', () => {
        const bar = mountBar();
        for (const id of ['tab', 'slash', 'pipe']) {
            pointer(bar.key(id), 'pointerdown');
            pointer(bar.key(id), 'pointercancel');
        }
        advance(2_000);
        expect(bar.sent).toEqual([]);
        expect(bar.vibrations).toEqual([]);
    });

    it('ticks once when a held arrow starts repeating, not once per repeat', () => {
        const bar = mountBar();
        pointer(bar.key('left'), 'pointerdown');
        expect(bar.vibrations).toEqual([]);
        advance(2_000);
        expect(bar.sent.length).toBeGreaterThan(3);
        pointer(bar.key('left'), 'pointerup');
        expect(bar.vibrations).toEqual([KEY_HAPTIC_MS]);
    });

    it('treats a wobble under the swipe distance as a tap', () => {
        const bar = mountBar();
        drag(bar.key('slash'), 6, -9);
        expect(keysOf(bar.sent)).toEqual(['/']);
    });
});

describe('Enter, and holding it for a newline', () => {
    it('sends Enter on a tap', () => {
        const bar = mountBar();
        tap(bar.key('enter'));
        expect(bar.sent).toEqual([expect.objectContaining({ key: 'Enter', code: 'Enter' })]);
    });

    it('sends ⌃J once at the hold, shows it, and sends nothing on release', () => {
        const bar = mountBar();
        pointer(bar.key('enter'), 'pointerdown');
        advance(KEY_HOLD_MS - 1);
        expect(bar.sent).toEqual([]);
        advance(1);
        expect(bar.sent).toEqual([expect.objectContaining({ key: 'j', code: 'KeyJ', ctrlKey: true })]);
        expect(bar.key('enter').textContent).toBe('⌃J');
        advance(2_000);
        pointer(bar.key('enter'), 'pointerup');
        act(() => {
            fireEvent.click(bar.key('enter'));
        });
        expect(bar.sent).toHaveLength(1);
        expect(bar.key('enter').textContent).toBe('⏎');
    });
});

describe('arrows repeat when held', () => {
    it('sends one arrow on a tap and nothing more', () => {
        const bar = mountBar();
        tap(bar.key('up'));
        advance(2_000);
        expect(keysOf(bar.sent)).toEqual(['ArrowUp']);
    });

    it('starts after 400 ms, repeats every 80 ms, then faster, and stops on release', () => {
        const bar = mountBar();
        pointer(bar.key('left'), 'pointerdown');
        advance(KEY_REPEAT_DELAY_MS - 1);
        expect(bar.sent).toHaveLength(0);
        advance(1);
        expect(bar.sent).toHaveLength(1);
        advance(80);
        expect(bar.sent).toHaveLength(2);
        advance(80 * 6);
        expect(bar.sent).toHaveLength(8);
        // The ninth repeat is the first at 50 ms.
        advance(50);
        expect(bar.sent).toHaveLength(9);
        pointer(bar.key('left'), 'pointerup');
        advance(1_000);
        expect(bar.sent).toHaveLength(9);
        expect(new Set(keysOf(bar.sent))).toEqual(new Set(['ArrowLeft']));
    });

    it('applies a one-shot Ctrl to every repeat of the hold, and spends it', () => {
        const bar = mountBar();
        tap(bar.key('ctrl'));
        pointer(bar.key('right'), 'pointerdown');
        advance(KEY_REPEAT_DELAY_MS + 80);
        pointer(bar.key('right'), 'pointerup');
        expect(keysOf(bar.sent)).toEqual(['C-ArrowRight', 'C-ArrowRight']);
        expect(bar.key('ctrl').getAttribute('data-modifier-state')).toBe('off');
    });

    it('does not start a repeat for a finger that moved off', () => {
        const bar = mountBar();
        pointer(bar.key('down'), 'pointerdown');
        pointer(bar.key('down'), 'pointermove', 130, 100);
        advance(2_000);
        expect(bar.sent).toEqual([]);
    });
});

describe('a swipe up sends the alternate', () => {
    it.each([
        ['up', 'PageUp'],
        ['down', 'PageDown'],
        ['left', 'Home'],
        ['right', 'End']
    ])('off the %s arrow: %s', (id, key) => {
        const bar = mountBar();
        drag(bar.key(id), 0, -30);
        expect(bar.sent).toEqual([expect.objectContaining({ key, code: key })]);
    });

    it.each([
        ['slash', '\\', 'Backslash', false],
        ['minus', '_', 'Minus', true],
        ['pipe', '&', 'Digit7', true],
        ['tilde', '`', 'Backquote', false],
        ['tab', 'Tab', 'Tab', true]
    ])('off %s: the symbol in its corner, %s', (id, key, code, shiftKey) => {
        const bar = mountBar();
        drag(bar.key(id), 3, -24);
        expect(bar.sent).toEqual([expect.objectContaining({ key, code, ...(shiftKey ? { shiftKey: true } : {}) })]);
    });

    it('paints the alternate small in the corner of a symbol key, and not on the arrows', () => {
        const bar = mountBar();
        expect(bar.key('slash').textContent).toBe('/\\');
        expect(bar.key('pipe').textContent).toBe('|&');
        expect(bar.key('up').textContent).toBe('↑');
    });

    it('sends nothing for a sideways drag or a swipe down', () => {
        const bar = mountBar();
        drag(bar.key('slash'), 40, -10);
        drag(bar.key('slash'), 0, 40);
        drag(bar.key('esc'), 0, -40);
        expect(bar.sent).toEqual([]);
    });
});

describe('modifiers: one-shot, and a double tap locks', () => {
    it('a single tap is one-shot: tinted, spent by the next key', () => {
        const bar = mountBar();
        tap(bar.key('ctrl'));
        expect(bar.key('ctrl').getAttribute('data-modifier-state')).toBe('once');
        expect(bar.key('ctrl').getAttribute('aria-pressed')).toBe('true');
        tap(bar.key('up'));
        tap(bar.key('up'));
        expect(keysOf(bar.sent)).toEqual(['C-ArrowUp', 'ArrowUp']);
        expect(bar.key('ctrl').getAttribute('data-modifier-state')).toBe('off');
    });

    it('a double tap within the window locks it, filled, for every key until it is tapped off', () => {
        const bar = mountBar();
        tap(bar.key('ctrl'));
        tap(bar.key('ctrl'));
        expect(bar.key('ctrl').getAttribute('data-modifier-state')).toBe('locked');
        tap(bar.key('up'));
        tap(bar.key('ctrl-r'));
        tap(bar.key('left'));
        expect(keysOf(bar.sent)).toEqual(['C-ArrowUp', 'C-r', 'C-ArrowLeft']);
        expect(bar.key('ctrl').getAttribute('data-modifier-state')).toBe('locked');
        tap(bar.key('ctrl'));
        expect(bar.key('ctrl').getAttribute('data-modifier-state')).toBe('off');
        tap(bar.key('up'));
        expect(keysOf(bar.sent).at(-1)).toBe('ArrowUp');
    });

    it('a locked modifier applies to the soft keyboard too, and stays locked', () => {
        const bar = mountBar();
        tap(bar.key('alt'));
        tap(bar.key('alt'));
        const area = document.querySelector('textarea') as HTMLTextAreaElement;
        for (const letter of ['b', 'f']) {
            act(() => {
                fireEvent.keyDown(area, { key: 'Unidentified', code: '', keyCode: 229 });
                fireEvent(area, new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: letter, inputType: 'insertText' }));
            });
        }
        expect(keysOf(bar.sent)).toEqual(['A-b', 'A-f']);
        expect(bar.key('alt').getAttribute('data-modifier-state')).toBe('locked');
    });

    it('a locked modifier does not re-apply itself to the bar’s own key (no loop)', () => {
        // The bar's key walks past the bar's own capture listener on its way to the engine. With a
        // lock, that listener would otherwise find Ctrl armed and re-raise the key forever.
        const root = document.createElement('div');
        document.body.appendChild(root);
        const area = document.createElement('textarea');
        root.appendChild(area);
        const sent: TerminalKeyInit[] = [];
        render(
            <KeyBar
                paneID="loop"
                sendKey={(init) => {
                    sent.push(init);
                    // What `renderer.dispatchKey` does: a keydown on the engine's input.
                    area.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
                    return true;
                }}
                captureRoot={{ current: root }}
                hideKeyboard={() => undefined}
                showKeyboard={() => undefined}
                pasteText={() => true}
                vibrate={null}
                panelHistory={null}
            />
        );
        const key = (id: string): HTMLElement => document.querySelector(`[data-terminal-key="${id}"]`) as HTMLElement;
        tap(key('ctrl'));
        tap(key('ctrl'));
        tap(key('up'));
        expect(keysOf(sent)).toEqual(['C-ArrowUp']);
    });
});

/**
 * ⇧, the customisable bar's third sticky modifier (2026-12-05): the owner's "shift tab should be a
 * modifier + tab". The same latch as Ctrl and Alt, applied only where a shifted key is a key of
 * its own (`shiftApplies`). `KeyBar.test.tsx` measures the bytes each answer encodes to.
 */
describe('⇧: the third sticky modifier', () => {
    const area = (): HTMLTextAreaElement => document.querySelector('textarea') as HTMLTextAreaElement;

    it('latches like Ctrl: one-shot, tinted, spent by the next key', () => {
        const bar = mountBar();
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
        expect(bar.key('shift').getAttribute('aria-pressed')).toBe('false');
        tap(bar.key('shift'));
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('once');
        expect(bar.key('shift').getAttribute('aria-pressed')).toBe('true');
        tap(bar.key('tab'));
        tap(bar.key('tab'));
        expect(keysOf(bar.sent)).toEqual(['S-Tab', 'Tab']);
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
        expect(bar.key('shift').getAttribute('aria-label')).toBe('Shift');
    });

    it('a double tap locks it for every key until it is tapped off, and a slow second tap releases it', () => {
        const bar = mountBar();
        tap(bar.key('shift'));
        tap(bar.key('shift'));
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('locked');
        expect(bar.key('shift').getAttribute('title')).toBe('Shift is locked; tap to release it');
        for (const id of ['up', 'down', 'home', 'end', 'pgup', 'pgdn']) tap(bar.key(id));
        expect(keysOf(bar.sent)).toEqual(['S-ArrowUp', 'S-ArrowDown', 'S-Home', 'S-End', 'S-PageUp', 'S-PageDown']);
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('locked');
        tap(bar.key('shift'));
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
        tap(bar.key('up'));
        expect(keysOf(bar.sent).at(-1)).toBe('ArrowUp');
        // A second tap after the lock window is the cancel, as for Ctrl.
        tap(bar.key('shift'));
        advance(MODIFIER_LOCK_WINDOW_MS + 1);
        tap(bar.key('shift'));
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
    });

    it('reaches a held arrow’s every repeat, and the PgUp swiped off ↑', () => {
        const bar = mountBar();
        tap(bar.key('shift'));
        pointer(bar.key('left'), 'pointerdown');
        advance(KEY_REPEAT_DELAY_MS + 80);
        pointer(bar.key('left'), 'pointerup');
        expect(keysOf(bar.sent)).toEqual(['S-ArrowLeft', 'S-ArrowLeft']);
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
        tap(bar.key('shift'));
        drag(bar.key('up'), 0, -30);
        expect(keysOf(bar.sent).at(-1)).toBe('S-PageUp');
    });

    it('leaves a symbol, a ⌃ key, Esc and Enter as they are, and a one-shot is spent by each', () => {
        const bar = mountBar();
        for (const id of ['slash', 'pipe', 'ctrl-r', 'esc', 'enter']) {
            tap(bar.key('shift'));
            tap(bar.key(id));
            expect(`${id}: ${bar.key('shift').getAttribute('data-modifier-state') ?? ''}`).toBe(`${id}: off`);
        }
        // `|` keeps its OWN shift (it is Shift+Backslash); nothing else gains one.
        expect(keysOf(bar.sent)).toEqual(['/', 'S-|', 'C-r', 'Escape', 'Enter']);
    });

    it('reaches Enter only while the pane’s application has negotiated the kitty protocol', () => {
        let kitty = false;
        const bar = mountBar('shell', { kitty: () => kitty });
        tap(bar.key('shift'));
        tap(bar.key('enter'));
        kitty = true;
        tap(bar.key('shift'));
        tap(bar.key('enter'));
        expect(keysOf(bar.sent)).toEqual(['Enter', 'S-Enter']);
    });

    it('composes with Ctrl and Alt: ⌃⇧Tab, then ⌃ alone on a letter', () => {
        const bar = mountBar();
        tap(bar.key('ctrl'));
        tap(bar.key('shift'));
        tap(bar.key('tab'));
        expect(keysOf(bar.sent)).toEqual(['C-S-Tab']);
        expect([bar.key('ctrl'), bar.key('shift')].map((el) => el.getAttribute('data-modifier-state'))).toEqual(['off', 'off']);
        tap(bar.key('ctrl'));
        tap(bar.key('shift'));
        act(() => {
            fireEvent.keyDown(area(), { key: 'Unidentified', code: '', keyCode: 229 });
            fireEvent(area(), new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'c', inputType: 'insertText' }));
        });
        expect(keysOf(bar.sent).at(-1)).toBe('C-c');
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
    });

    it('reaches the software keyboard’s Tab and arrows, which arrive with no code, and a key with a code', () => {
        const bar = mountBar();
        tap(bar.key('shift'));
        act(() => {
            fireEvent.keyDown(area(), { key: 'Tab', code: '', keyCode: 9 });
        });
        tap(bar.key('shift'));
        act(() => {
            fireEvent.keyDown(area(), { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 });
        });
        expect(bar.sent).toEqual([
            expect.objectContaining({ key: 'Tab', code: 'Tab', shiftKey: true }),
            expect.objectContaining({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true })
        ]);
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
    });

    it('leaves the software keyboard’s letters to it (it has its own ⇧), spending a one-shot on them', () => {
        const bar = mountBar();
        const typed: (string | null)[] = [];
        area().addEventListener('beforeinput', (event) => typed.push((event as InputEvent).data));
        tap(bar.key('shift'));
        let delivered = false;
        act(() => {
            fireEvent.keyDown(area(), { key: 'Unidentified', code: '', keyCode: 229 });
            delivered = fireEvent(area(), new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'a', inputType: 'insertText' }));
        });
        expect(delivered).toBe(true);
        expect(typed).toEqual(['a']);
        expect(bar.sent).toEqual([]);
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
        // A physical letter with a code is left alone the same way.
        tap(bar.key('shift'));
        act(() => {
            delivered = fireEvent.keyDown(area(), { key: 'x', code: 'KeyX', keyCode: 88 });
        });
        expect(delivered).toBe(true);
        expect(bar.sent).toEqual([]);
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('off');
    });

    it('a locked ⇧ survives a letter, and still reaches the next Tab', () => {
        const bar = mountBar();
        tap(bar.key('shift'));
        tap(bar.key('shift'));
        act(() => {
            fireEvent(area(), new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'q', inputType: 'insertText' }));
        });
        expect(bar.key('shift').getAttribute('data-modifier-state')).toBe('locked');
        tap(bar.key('tab'));
        expect(keysOf(bar.sent)).toEqual(['S-Tab']);
    });
});

describe('the Ctrl panel', () => {
    function openPanel(bar: Bar): void {
        pointer(bar.key('ctrl'), 'pointerdown');
        advance(KEY_HOLD_MS);
        pointer(bar.key('ctrl'), 'pointerup');
    }

    it('opens on a long press of Ctrl, without touching the latch, and pushes one history entry', () => {
        const bar = mountBar();
        openPanel(bar);
        expect(bar.panel()).not.toBeNull();
        expect(bar.panel()?.getAttribute('role')).toBe('dialog');
        expect(bar.key('ctrl').getAttribute('data-modifier-state')).toBe('off');
        expect(bar.key('ctrl').getAttribute('aria-expanded')).toBe('true');
        expect(bar.history.pushed).toEqual([{ [KEY_PANEL_HISTORY_STATE]: true }]);
        expect(bar.sent).toEqual([]);
    });

    it('holds the ⌃ combos, Alt, Paste and F1 to F12, and no commands for a shell', () => {
        const bar = mountBar('shell');
        openPanel(bar);
        const ids = [...(bar.panel()?.querySelectorAll('[data-terminal-panel-key]') ?? [])].map((el) => el.getAttribute('data-terminal-panel-key'));
        for (const id of ['ctrl-c', 'ctrl-d', 'ctrl-z', 'ctrl-l', 'ctrl-r', 'ctrl-a', 'ctrl-e', 'ctrl-k', 'ctrl-u', 'ctrl-w', 'alt', 'paste']) {
            expect(ids).toContain(id);
        }
        for (let index = 1; index <= 12; index += 1) expect(ids).toContain(`f${String(index)}`);
        expect(ids.filter((id) => id?.startsWith('cmd-') === true)).toEqual([]);
    });

    it.each([
        ['claude', ['cmd-clear', 'cmd-compact', 'cmd-model', 'cmd-resume', 'cmd-review']],
        ['codex', ['cmd-new', 'cmd-model', 'cmd-status']]
    ] as const)('offers the %s pane its slash commands', (set, commands) => {
        const bar = mountBar(set);
        openPanel(bar);
        const ids = [...(bar.panel()?.querySelectorAll('[data-terminal-panel-key]') ?? [])].map((el) => el.getAttribute('data-terminal-panel-key'));
        expect(ids.filter((id) => id?.startsWith('cmd-') === true)).toEqual(commands);
    });

    it('closes on a choice, sends it, and takes its history entry off', () => {
        const bar = mountBar();
        openPanel(bar);
        act(() => {
            fireEvent.click(bar.panelKey('ctrl-a'));
        });
        expect(bar.panel()).toBeNull();
        expect(keysOf(bar.sent)).toEqual(['C-a']);
        expect(bar.history.backs).toBe(1);
    });

    it('types a slash command key by key, never pressing Enter', () => {
        const bar = mountBar('claude');
        openPanel(bar);
        act(() => {
            fireEvent.click(bar.panelKey('cmd-clear'));
        });
        expect(keysOf(bar.sent)).toEqual(['/', 'c', 'l', 'e', 'a', 'r']);
        expect(bar.sent.map((init) => init.code)).toEqual(['Slash', 'KeyC', 'KeyL', 'KeyE', 'KeyA', 'KeyR']);
        expect(bar.panel()).toBeNull();
    });

    it('sends an F-key, and latches Alt from the panel', () => {
        const bar = mountBar('claude');
        openPanel(bar);
        act(() => {
            fireEvent.click(bar.panelKey('f5'));
        });
        expect(bar.sent).toEqual([expect.objectContaining({ key: 'F5', code: 'F5' })]);
        openPanel(bar);
        act(() => {
            fireEvent.click(bar.panelKey('alt'));
        });
        tap(bar.key('left'));
        expect(keysOf(bar.sent).at(-1)).toBe('A-ArrowLeft');
    });

    it('pastes from the panel', async () => {
        const bar = mountBar();
        openPanel(bar);
        act(() => {
            fireEvent.click(bar.panelKey('paste'));
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(bar.pasted).toEqual(['from the clipboard']);
    });

    it('closes on a tap outside it, which goes nowhere else', () => {
        const bar = mountBar();
        openPanel(bar);
        const scrim = document.querySelector('[data-testid="terminal-key-panel-scrim-bar"]') as HTMLElement;
        const outside = vi.fn();
        document.body.addEventListener('pointerdown', outside);
        pointer(scrim, 'pointerdown');
        expect(bar.panel()).toBeNull();
        expect(outside).not.toHaveBeenCalled();
        expect(bar.history.backs).toBe(1);
        expect(bar.sent).toEqual([]);
    });

    it('closes on the system back gesture, without popping a second entry', () => {
        const bar = mountBar();
        openPanel(bar);
        act(() => bar.history.popstate());
        expect(bar.panel()).toBeNull();
        expect(bar.history.backs).toBe(0);
    });

    it('does not open for a press that moved, or a short one', () => {
        const bar = mountBar();
        pointer(bar.key('ctrl'), 'pointerdown');
        pointer(bar.key('ctrl'), 'pointermove', 100, 120);
        advance(KEY_HOLD_MS * 2);
        expect(bar.panel()).toBeNull();
        pointer(bar.key('ctrl'), 'pointerup', 100, 120);
        tap(bar.key('ctrl'));
        expect(bar.panel()).toBeNull();
    });
});
