import { afterEach, describe, expect, it, vi } from 'vitest';

import { phoneShowPane, phoneToRoot } from './workbench.mjs';

/**
 * `phoneToRoot`'s arithmetic, without a window (#205, #235 follow-up).
 *
 * Two things here can only be wrong quietly, which is why they are pinned rather than watched.
 *
 * The COUNT in the note is a count of taps, not of rounds. A round can end without tapping at all,
 * because the button had not painted inside that round's ceiling, and a count that included those
 * would report a phone that was merely slow as a phone whose taps were being swallowed. Those are
 * different faults and one of them is not a fault, so "the button painted at 6 s and the first tap
 * worked" has to write nothing.
 *
 * And the BUDGET is what keeps a cleanup honest. This runs in a `finally` that still has a config
 * to restore, a window to navigate and a daemon to stop after it, so the whole call is capped: the
 * worst case a scenario can pay is the cap, whatever the phone does.
 *
 * The clock is fake and so is the phone. `settleDom` is the only thing in the helper that takes
 * time, so the double below jumps the clock by exactly what the real one would have spent polling:
 * nothing when the predicate is already true, the wait when it can become true inside the ceiling,
 * and the whole ceiling when it cannot. That makes every assertion below about the helper's own
 * arithmetic rather than about a sleep.
 */

/**
 * A phone that paints its Back button at `buttonAtMs` and reaches a root on tap number
 * `tapThatLands`; `Infinity` for either is "never".
 */
function fakePhone({ shell = true, root = false, buttonAtMs = 0, tapThatLands = 1 } = {}) {
    const started = Date.now();
    const since = () => Date.now() - started;
    const settles = [];
    let taps = 0;
    let arrived = root;
    const has = (expression) => {
        if (expression.includes('phone-shell')) return shell;
        if (expression.includes('phone-back')) return !arrived && since() >= buttonAtMs;
        if (expression.includes('phone-root')) return arrived;
        throw new Error(`the helper looked at something this double does not model: ${expression}`);
    };
    const page = {
        eval: async (expression) => has(expression),
        click: async () => {
            taps += 1;
            if (taps >= tapThatLands) arrived = true;
        }
    };
    const d = {
        settleDom: async (_page, expression, { ceilingMs } = {}) => {
            settles.push({ expression, ceilingMs, at: since() });
            if (has(expression)) return true;
            // The only thing that becomes true on its own is the button; a root arrives
            // when a tap lands, so inside one round it either is there or it never will be.
            const wait = expression.includes('phone-back') ? buttonAtMs - since() : Infinity;
            vi.advanceTimersByTime(Math.min(wait, ceilingMs));
            return has(expression);
        }
    };
    return { page, d, settles, elapsed: since, get taps() { return taps; } };
}

const buttonSettles = (phone) => phone.settles.filter((settle) => settle.expression.includes('phone-back'));

describe('phoneToRoot', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('does nothing at all when there is no phone shell, or it is already on a root', async () => {
        vi.useFakeTimers();
        const note = vi.fn();
        const desktop = fakePhone({ shell: false });
        expect(await phoneToRoot(desktop.page, desktop.d, { note })).toBe(true);
        const home = fakePhone({ root: true });
        expect(await phoneToRoot(home.page, home.d, { note })).toBe(true);
        expect(desktop.taps + home.taps).toBe(0);
        expect(note).not.toHaveBeenCalled();
    });

    it('waits out a button that paints late and says nothing about the one tap it took', async () => {
        vi.useFakeTimers();
        const note = vi.fn();
        // Past the first round's 5 s ceiling, so the first round ends without tapping at all.
        const phone = fakePhone({ buttonAtMs: 6_000 });
        expect(await phoneToRoot(phone.page, phone.d, { note })).toBe(true);
        expect(phone.taps).toBe(1);
        // The round it lost is not a tap, and a slow phone is not a swallowed tap.
        expect(note).not.toHaveBeenCalled();
        expect(phone.elapsed()).toBe(6_000);
    });

    it('taps again when the first tap is eaten, and reports the count and the cause', async () => {
        vi.useFakeTimers();
        const note = vi.fn();
        const phone = fakePhone({ tapThatLands: 2 });
        expect(await phoneToRoot(phone.page, phone.d, { note })).toBe(true);
        expect(phone.taps).toBe(2);
        expect(note).toHaveBeenCalledOnce();
        const message = String(note.mock.calls[0][0]);
        expect(message).toContain('2 taps');
        expect(message).toContain('scrim');
        // The eaten tap cost one full first round and nothing more.
        expect(phone.elapsed()).toBe(5_000);
    });

    it('gives up on a button that never paints, inside the budget and without tapping', async () => {
        vi.useFakeTimers();
        const note = vi.fn();
        const phone = fakePhone({ buttonAtMs: Infinity });
        expect(await phoneToRoot(phone.page, phone.d, { note })).toBe(false);
        expect(phone.taps).toBe(0);
        expect(note).not.toHaveBeenCalled();
        // Three rounds, shortening, and the whole thing inside the cap rather than three times the
        // first round's ceiling: 9 s is what a cleanup pays for a phone that never offers the way
        // home, against the 15 s three full rounds would have cost.
        expect(buttonSettles(phone).map((settle) => settle.ceilingMs)).toEqual([5_000, 2_000, 2_000]);
        expect(phone.elapsed()).toBe(9_000);
        expect(phone.elapsed()).toBeLessThanOrEqual(12_000);
    });

    it('clamps the last round against the cap rather than overrunning it', async () => {
        vi.useFakeTimers();
        const note = vi.fn();
        // The worst case there is: a button slow enough to eat most of the first round AND a
        // root that never arrives, so every round spends both of its waits.
        const phone = fakePhone({ buttonAtMs: 4_000, tapThatLands: Infinity });
        expect(await phoneToRoot(phone.page, phone.d, { note })).toBe(false);
        expect(phone.taps).toBe(3);
        // Nothing is written for a call that never got to a root: the caller says that itself, and a
        // count of taps that achieved nothing would read as the retry having worked.
        expect(note).not.toHaveBeenCalled();
        // 4 s waiting for the button and 5 s for a root that never comes, then 2 + 2, and
        // the last round's wait cut to the 1 s left rather than its own 2 s ceiling.
        expect(phone.elapsed()).toBe(12_000);
    });
});

/**
 * `phoneShowPane` against a double of the Panes popover: a button, a card that opens on the tab on
 * screen, pills that FILTER the grid (never switch tabs), and tiles. Pinned: a pane in the tab on
 * screen is two taps; one in another tab is found behind its pill; a pane that is not there at all
 * closes the popover again rather than leaving the caller under its scrim.
 */
function fakePanes({ tabs = { t1: ['p1', 'p2'] }, button = true } = {}) {
    const order = Object.keys(tabs);
    let open = false;
    let chosen = order[0];
    const taps = [];
    const present = (selector) => {
        if (selector === '[data-testid="phone-panes-button"]') return button;
        if (selector === '[data-testid="phone-panes"]') return open;
        const tile = /phone-pane-show-([\w-]+)"]$/.exec(selector);
        if (tile !== null) return open && (tabs[chosen] ?? []).includes(tile[1]);
        throw new Error(`the helper looked for something this double does not model: ${selector}`);
    };
    const page = {
        eval: async (expression) => {
            if (expression.includes('scrollIntoView')) return undefined;
            if (expression.includes('phone-panes-tab-')) return JSON.stringify(open && order.length > 1 ? order.map((id) => `phone-panes-tab-${id}`) : []);
            const quoted = /document\.querySelector\((".*")\) !== null/.exec(expression);
            if (quoted === null) throw new Error(`unexpected eval: ${expression}`);
            return present(JSON.parse(quoted[1]));
        },
        click: async (selector) => {
            taps.push(selector);
            if (selector === '[data-testid="phone-panes-button"]') open = !open;
            const pill = /phone-panes-tab-([\w-]+)"]$/.exec(selector);
            if (pill !== null) chosen = pill[1];
            if (/phone-pane-show-/.test(selector)) open = false;
        }
    };
    const d = {
        settleDom: async (_page, expression) => page.eval(expression)
    };
    return { page, d, taps, isOpen: () => open };
}

describe('phoneShowPane', () => {
    it('shows a pane in the tab on screen with two taps: Panes, then its tile', async () => {
        const phone = fakePanes();
        expect(await phoneShowPane(phone.page, phone.d, 'p2')).toBe(true);
        expect(phone.taps).toEqual(['[data-testid="phone-panes-button"]', '[data-testid="phone-panes"] [data-testid="phone-pane-show-p2"]']);
    });

    it('finds a pane in another tab behind its pill', async () => {
        const phone = fakePanes({ tabs: { t1: ['p1'], t2: ['p2'], t3: ['p3'] } });
        expect(await phoneShowPane(phone.page, phone.d, 'p3')).toBe(true);
        expect(phone.taps).toEqual([
            '[data-testid="phone-panes-button"]',
            '[data-testid="phone-panes-tab-t1"]',
            '[data-testid="phone-panes-tab-t2"]',
            '[data-testid="phone-panes-tab-t3"]',
            '[data-testid="phone-panes"] [data-testid="phone-pane-show-p3"]'
        ]);
    });

    it('closes the popover again when the pane is nowhere in it, and says so', async () => {
        const phone = fakePanes({ tabs: { t1: ['p1'], t2: ['p2'] } });
        expect(await phoneShowPane(phone.page, phone.d, 'gone')).toBe(false);
        expect(phone.isOpen()).toBe(false);
        expect(phone.taps.at(-1)).toBe('[data-testid="phone-panes-button"]');
    });

    it('says no, tapping nothing, when there is no Panes button (no session on screen)', async () => {
        const phone = fakePanes({ button: false });
        expect(await phoneShowPane(phone.page, phone.d, 'p1', { ceilingMs: 10 })).toBe(false);
        expect(phone.taps).toEqual([]);
    });

    it('taps with the caller’s own tap when one is given', async () => {
        const phone = fakePanes();
        const tap = vi.fn((selector) => phone.page.click(selector));
        expect(await phoneShowPane(phone.page, phone.d, 'p1', { tap })).toBe(true);
        expect(tap).toHaveBeenCalledTimes(2);
    });
});
