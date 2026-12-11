/**
 * Undo what a scenario changed about the WINDOW: its workbench placements and the phone's place.
 *
 * WHY THIS EXISTS (#205, #201). Both facts are the window's, not the plugin's or the daemon's, and
 * both live in `localStorage`, so `kelpi plugin remove` and `workspace delete` leave them exactly
 * where a scenario put them. In a battery, where every scenario shares one sandbox and one window,
 * that is the next scenario's starting state: `plugin-extensions` found a plugin still drawing the
 * sidebar `plugin-workbench` had selected (#201), and `plugin-document-features` opened the phone on
 * a remote host `plugin-browser-features` had already shut down (#205).
 *
 * ## One window, one store per daemon
 *
 * The workbench key is `kelpi.workbench.v1:<daemonID>` (`client/src/plugins/Workbench.tsx`), so a
 * window that has looked at a remote host holds SEVERAL of them, in the same origin: its own
 * daemon's, and one for every remote daemon whose workspace it selected. Only the first is the
 * window's own. The second is written when a scenario picks a plugin renderer for a REMOTE pane,
 * and it outlives the daemon it names - that sandbox is stopped and deleted on the way out, so
 * nothing can ever read the selection again.
 *
 * That is why the read-back below is SCOPED to one daemon's store. Scanning every key meant a
 * scenario with a remote could never pass its own read-back: three attempts, five seconds of settle
 * each, and a "was not restored" note about a store that was already correct. Other daemons' stores
 * are reported separately, as what they are.
 *
 * ## Two things are done rather than assumed
 *
 * Both were measured failing in a real window:
 *
 *  1. **⌘, is pressed until Settings answers.** The chord needs the window's key dispatcher to be
 *     listening, and a cleanup runs it straight after a `Page.navigate`, where the document is
 *     connected a frame before the dispatcher is. A chord that lands on nothing leaves nothing to
 *     wait for, which is the abort `click: no element matches settings-tab-button-plugins` recorded
 *     in three batteries.
 *  2. **The STORED selection is read back.** Setting a `<select>` and dispatching `change` is a
 *     React state update whose write lands a tick later, and a cleanup that closed Settings and
 *     moved on had no way of knowing whether it did. The check is the store, which is the thing the
 *     next window reads.
 *
 * The route is Settings ▸ Plugins, not the sidebar's or the pane's own picker: those are drawn only
 * while the plugin in question is the one drawing that surface, and by cleanup time it may not be.
 */

import fs from 'node:fs';

const PREFIX = 'kelpi.workbench.v1:';

/**
 * The daemon id this sandbox's window stores its workbench selections under.
 *
 * Read from the daemon's own identity file rather than asked over a wire: the plugin service writes
 * `<db path>.plugins/identity` at boot and reuses it for the process's life
 * (`daemon/src/plugins/service.ts`), and `KELPID_DB_PATH` is in the sandbox's env. Null when it
 * cannot be read, which the callers treat as "check every store", i.e. the old behaviour.
 */
export function daemonIDFromSandbox(sandbox) {
    try {
        const identity = fs.readFileSync(`${String(sandbox?.env?.KELPID_DB_PATH)}.plugins/identity`, 'utf8').trim();
        return /^[a-f0-9-]{36}$/.test(identity) ? identity : null;
    } catch {
        return null;
    }
}

/** Open Settings on its Plugins tab. True when the placements panel is on screen. */
export async function openPlacementSettings(page, d) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
        if (await page.eval(`!!document.querySelector('[data-testid="settings-tab-button-plugins"]')`)) break;
        await page.key('Comma', { modifiers: 4, key: ',' });
        if (await d.settleDom(page, `document.querySelector('[data-testid="settings-tab-button-plugins"]')`, { ceilingMs: 6_000 })) break;
    }
    if (!await page.eval(`!!document.querySelector('[data-testid="settings-tab-button-plugins"]')`)) return false;
    await page.click('[data-testid="settings-tab-button-plugins"]');
    return await d.settleDom(page, `document.querySelector('[data-testid="plugin-placements"]')`, { ceilingMs: 8_000 });
}

/** Whether the named slots hold a bundled view (or nothing) in one store, or in every store. */
const storedIsBundled = (slots, daemonID) => `(() => {
    const names = ${JSON.stringify(Object.keys(slots))};
    const only = ${JSON.stringify(daemonID === null || daemonID === undefined ? null : PREFIX + daemonID)};
    const keys = only === null ? Object.keys(localStorage).filter(key => key.startsWith(${JSON.stringify(PREFIX)})) : [only];
    for (const key of keys) {
        let saved;
        try { saved = JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}; } catch { return false; }
        for (const name of names) {
            const view = saved[name];
            if (typeof view === 'string' && view.length > 0 && !view.startsWith('kelpi.')) return false;
        }
    }
    return true;
})()`;

/** Every store, so a failure — or a leftover in another daemon's — can be read rather than guessed. */
const storedSelections = () => `(() => {
    const all = {};
    for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(${JSON.stringify(PREFIX)})) continue;
        const id = key.slice(${PREFIX.length});
        try { all[id] = JSON.parse(localStorage.getItem(key) ?? '{}'); } catch { all[id] = 'unreadable'; }
    }
    return JSON.stringify(all);
})()`;

/**
 * Select `slots` (a `{ 'sidebar.primary': 'kelpi.workspaces', … }` map) in Settings ▸ Plugins and
 * leave the overlay closed.
 *
 * `daemonID` scopes the read-back to one store, and should be the daemon whose workspace the window
 * is looking at: its own (`daemonIDFromSandbox`) normally, a remote's when the window has a remote
 * workspace selected. Returns `{ ok, detail, others }`: `ok` means that store now holds no plugin
 * view in any of those slots, and `others` names any OTHER daemon's store that still does, which is
 * a separate fact and never a failure here. Never throws — a cleanup step that takes a run down
 * with it is worse than the leak it was tidying.
 */
export async function restoreBundledSlots(page, d, slots, { daemonID = null, attempts = 3 } = {}) {
    let detail = 'Settings never opened on its Plugins tab';
    let ok = false;
    for (let attempt = 0; attempt < attempts && !ok; attempt += 1) {
        try {
            if (!await openPlacementSettings(page, d)) continue;
            for (const [slot, view] of Object.entries(slots)) {
                await page.eval(`(() => {
                    const select = document.querySelector(${JSON.stringify(`select[aria-label="${slot}"]`)});
                    if (select === null) return;
                    select.value = ${JSON.stringify(view)};
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                })()`);
            }
            ok = await d.settleDom(page, storedIsBundled(slots, daemonID), { ceilingMs: 5_000 });
            if (await page.eval(`!!document.querySelector('[data-testid="settings-close"]')`)) await page.click('[data-testid="settings-close"]');
            if (!ok) detail = `the placements were selected but the window never stored them: ${String(await page.eval(storedSelections()))}`;
        } catch (error) {
            detail = error instanceof Error ? error.message : String(error);
        }
    }
    // Reported, never failed: a store keyed by a daemon this sandbox has already stopped cannot be
    // read by anything again, and there is no window left that could be asked to change it.
    let others = null;
    if (ok && daemonID !== null) {
        try {
            const all = JSON.parse(String(await page.eval(storedSelections())));
            const stale = Object.entries(all)
                .filter(([id]) => id !== daemonID)
                .flatMap(([id, saved]) => Object.entries(saved ?? {})
                    .filter(([slot, view]) => slot in slots && typeof view === 'string' && view.length > 0 && !view.startsWith('kelpi.'))
                    .map(([slot, view]) => `${slot}=${String(view)} in the store for daemon ${id}`));
            if (stale.length > 0) others = stale.join('; ');
        } catch {
            /* the store is the caller's convenience here, never its verdict */
        }
    }
    return { ok, detail: ok ? null : detail, others };
}

/**
 * Put the phone shell back on a ROOT (Inbox or Workspaces), while it is still mounted.
 *
 * `phone/place.ts` remembers `{host, workspaceID}` in `localStorage` while a session is open, and a
 * remembered place means the NEXT phone window opens on that session instead of on the root every
 * phone scenario starts from, frequently on a remote host the scenario that left it has since
 * shut down. Going back to a root is what clears it (`phone/view.ts`), so this is the product's
 * own undo rather than a poke at storage. A no-op on a desktop window and on a root, where the
 * session's Back is not drawn.
 *
 * Call it BEFORE the device metrics are cleared: once the window is wide again the phone shell is
 * unmounted, nothing is listening, and the remembered place stays where it was.
 *
 * ## Why it taps more than once
 *
 * Back is one step back (`phone/nav.ts`): from the layout grid it goes to one pane, and from
 * Settings over a session it goes to the session, so those need a second tap. And the button is in
 * the toolbar's corner, where a sheet's `fixed inset-0` scrim lies over it (`phone/kit/Sheet.tsx`:
 * the scrim is what "tap outside" hits), so a scenario that reaches this with a sheet still on
 * screen spends its first tap closing that sheet: the tap is consumed by a real control, the shell
 * stays where it was, and the only symptom is the note the caller writes and a phone place the
 * next scenario opens on (#205).
 *
 * Measured rather than supposed (on the shell before the rebuild, whose Home button sat under a
 * sheet's scrim the same way). In a `plugin-document-features plugin-remote` chain on 2026-09-18,
 * one run in four read `document.elementFromPoint` at the button's own centre as
 * `phone-pane-sheet-scrim` with `phone-pane-sheet` still in the DOM; after the tap the sheet was
 * gone, the button was the hit-test target again, and the shell was still on the pane screen with
 * the place still set. The same scenario alone passed six runs out of six, which is what made this
 * look like a flake for as long as it did.
 *
 * A person whose tap dismissed a sheet taps again, so this does too: up to three rounds of "wait
 * for the button, tap it, wait for a root", each round re-checking the two states that mean the
 * work is already done. The cost is paid only by a round that fails, and the alternative
 * (waiting for the button to be the hit-test target before tapping at all) would deadlock against
 * exactly the case this exists for, since nothing else in the cleanup path closes that sheet.
 *
 * ## …and says so when it did
 *
 * A retry that nobody can see is a fix that stops being true quietly: a first tap that is ALWAYS
 * eaten would read as a clean run forever, and the thing this exists to catch would be back with
 * no symptom at all. So `note` is called whenever more than one tap was DELIVERED, and every
 * caller passes its recorder's, which puts the count in the run's notes beside the rest of its
 * cleanup. Nothing is written for the ordinary single-tap case.
 *
 * Taps, not rounds. A round can end without tapping at all, because the button had not painted
 * inside that round's ceiling, and counting those would report a phone that was merely slow as a
 * phone whose taps were being swallowed: two different faults, one of which is not a fault. The
 * count is therefore incremented at the `page.click` and nowhere else, and the sentence names the
 * causes this guard exists for (a sheet's scrim over Back, or a level above the session) as the
 * known ones rather than asserting either was observed, since from here a swallowed tap and a tap
 * that went back one level look identical.
 *
 * ## Bounded, because this runs in a cleanup
 *
 * Rounds get shorter ({@link ROOT_ROUND_MS}) and the whole call is capped at
 * {@link ROOT_BUDGET_MS}. Three full-length rounds would have been 30 s of settle in a block
 * that still has a config to restore, a window to navigate and a daemon to stop after it: the
 * first round can afford to wait for a phone that is still painting, and a button that is not
 * there by then is not going to be there in another five seconds either.
 */
const ROOT_ROUND_MS = [5_000, 2_000, 2_000];
const ROOT_BUDGET_MS = 12_000;

export async function phoneToRoot(page, d, { note = null } = {}) {
    const deadline = Date.now() + ROOT_BUDGET_MS;
    const left = (ceilingMs) => Math.min(ceilingMs, deadline - Date.now());
    let taps = 0;
    for (let round = 0; round < ROOT_ROUND_MS.length; round += 1) {
        if (!await page.eval(`!!document.querySelector('[data-testid="phone-shell"]')`)) return true;
        if (await page.eval(`!!document.querySelector('[data-testid="phone-root"]')`)) return true;
        const ceilingMs = left(ROOT_ROUND_MS[round]);
        if (ceilingMs <= 0) break;
        if (!await d.settleDom(page, `document.querySelector('[data-testid="phone-back"]')`, { ceilingMs })) continue;
        await page.click('[data-testid="phone-back"]');
        taps += 1;
        const rootMs = left(ROOT_ROUND_MS[round]);
        if (rootMs > 0 && await d.settleDom(page, `document.querySelector('[data-testid="phone-root"]')`, { ceilingMs: rootMs })) {
            if (taps > 1) {
                note?.(`the phone took ${String(taps)} taps to reach a root; the earlier ones closed a sheet or went back one level, which is what a sheet's scrim over Back, or the layout grid, looks like from here`);
            }
            return true;
        }
    }
    return false;
}

/**
 * Put a workspace's row on screen, wherever it lives, and say whether it is there.
 *
 * The Workspaces root lists every host's workspaces at once, so all this has to do is get to that
 * root (Back from a session the phone reopened on, then the bottom bar) and scroll the row under
 * the thumb. The row carries `data-workspace-id`, which is what a scenario's
 * `[data-testid="phone-shell"] [data-workspace-id="…"]` taps. A row inside a folded group is not
 * drawn. The phone keeps its own folds (`workspaces/folds.ts`), starting from the daemon's, so a
 * group the audit's phone never touched is folded exactly when the desktop's sidebar has it so.
 */
export async function phoneRevealWorkspace(page, d, workspaceID, { ceilingMs = 8_000 } = {}) {
    const row = `[data-testid="phone-shell"] [data-testid^="phone-workspace-row-"][data-workspace-id="${workspaceID}"]`;
    const has = `document.querySelector(${JSON.stringify(row)}) !== null`;
    // A phone that reopened inside a session is one tap from its root (a no-op when it is there).
    if (!await d.settleDom(page, `document.querySelector('[data-testid="phone-root"]') !== null`, { ceilingMs: 2_000 })) {
        await phoneToRoot(page, d);
    }
    if (!await d.settleDom(page, `document.querySelector('[data-testid="phone-root-workspaces"]') !== null`, { ceilingMs })) return false;
    await page.eval(`document.querySelector('[data-testid="phone-root-workspaces"]')?.click()`);
    if (!await d.settleDom(page, has, { ceilingMs })) return false;
    // Under the thumb: the root runs past the fold, where a touch goes nowhere.
    await page.eval(`document.querySelector(${JSON.stringify(row)})?.scrollIntoView({ block: 'center' })`);
    return true;
}

/**
 * Show a pane of the workspace on screen the way a person does (the Panes design, 2026-12-11):
 * the toolbar's Panes button, then the pane's tile in its popover. The popover opens on the tab
 * on screen; a pane in another tab is behind that tab's pill, so the pills are tried in turn (a
 * pill only filters the grid, it never switches tabs) until the tile is there. The tile's tap
 * selects its tab when that is not the one on screen.
 *
 * `tap` is the caller's own tap (`page.click` by default; a scenario that taps "as a finger" passes
 * its own). Says whether the tile was found and tapped; a popover left open by a miss is closed
 * with the button again, so the caller is never left under a scrim.
 */
export async function phoneShowPane(page, d, paneID, { tap = null, ceilingMs = 8_000 } = {}) {
    const press = tap ?? ((selector) => page.click(selector));
    const tile = `[data-testid="phone-panes"] [data-testid="phone-pane-show-${paneID}"]`;
    const has = (selector) => `document.querySelector(${JSON.stringify(selector)}) !== null`;
    const tapTile = async () => {
        await page.eval(`document.querySelector(${JSON.stringify(tile)})?.scrollIntoView({ block: 'nearest' })`);
        await press(tile, `the pane's tile in Panes`);
        return true;
    };
    if (!await page.eval(has('[data-testid="phone-panes"]'))) {
        if (!await d.settleDom(page, has('[data-testid="phone-panes-button"]'), { ceilingMs })) return false;
        await press('[data-testid="phone-panes-button"]', 'the toolbar’s Panes');
        if (!await d.settleDom(page, has('[data-testid="phone-panes"]'), { ceilingMs })) return false;
    }
    if (await d.settleDom(page, has(tile), { ceilingMs: 1_500 })) return await tapTile();
    const pills = JSON.parse(String(await page.eval(`JSON.stringify(Array.from(document.querySelectorAll('[data-testid="phone-panes"] [data-testid^="phone-panes-tab-"]')).map((el) => el.getAttribute('data-testid')))`)));
    for (const pill of pills) {
        await press(`[data-testid="${pill}"]`, 'a tab’s pill in Panes');
        if (await d.settleDom(page, has(tile), { ceilingMs: 1_500 })) return await tapTile();
    }
    await press('[data-testid="phone-panes-button"]', 'the toolbar’s Panes, to close it');
    return false;
}
