/**
 * Deleting a workspace from a phone (`packages/client/src/phone/workspaces/PhoneWorkspaceDeleteSheet.tsx`,
 * `delete-workspace.ts`, `workspace-actions.ts`, the pill's card in `session/PhoneWorkspaceCard.tsx`):
 * all three ways in, each to the one confirmation, each a real delete on the sandbox's own daemon.
 *
 * WHY A SCENARIO and not the audit's phone lane: an audit phone step must leave the roster
 * byte-identical (`scripts/ui-audit/lib/shards.mjs`), and a delete cannot. So `phone-shell` only
 * opens and cancels Delete, and the deletes live here, where the runner boots a private sandbox
 * daemon and every workspace, repository and worktree is made under a temp directory of this run.
 * Nothing here reaches the owner's own Kelpi.
 *
 * Everything is real: the phone form factor from CDP device and touch emulation, Chromium's own
 * long press (a held touch fires its contextmenu at 500 ms, as Android's does), taps through the
 * touch pipeline, the daemon's `workspace-delete`, and git on disk.
 *
 *   1. the Workspaces list: a row's long press offers Delete workspace in red at the foot; it opens
 *      the confirmation in the sheet's place; Delete deletes, the row goes, and the snackbar says so
 *   2. the pill's long press: its card offers Delete; the confirmation lists the workspace's
 *      worktree with its three uncommitted changes, off; switched on it warns in red and the button
 *      becomes "Delete and remove worktree"; Delete lands on the Workspaces root with no history
 *      left, the workspace and its worktree are gone (CLI, disk and `git worktree list`), and the
 *      snackbar says the worktree went
 *   3. ⋯: Delete workspace opens the confirmation with the nested switch off ("they move up");
 *      Delete deletes the parent alone and its nested workspace moves up to the top level
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const covers = [
    'packages/client/src/phone/workspaces/delete-workspace.ts',
    'packages/client/src/phone/workspaces/PhoneWorkspaceDeleteSheet.tsx',
    'packages/client/src/phone/workspaces/workspace-actions.ts',
    'packages/client/src/phone/workspaces/PhoneWorkspaces.tsx',
    'packages/client/src/phone/session/PhoneWorkspaceCard.tsx',
    'packages/client/src/phone/session/PhoneSessionToolbar.tsx',
    'packages/client/src/phone/PhoneShell.tsx',
    'packages/client/src/phone/PhoneMenuSheet.tsx',
    'packages/client/src/features/workspaces-actions.ts',
    'packages/client/src/chrome/WorktreeCleanupList.tsx',
    'packages/daemon/src/handlers/app/workspaces.ts'
];

/** Touch input has to reach the window (see `placement.mjs`). */
export const windowPlacement = 'offscreen';

const PLACE_KEY = 'kelpi.phone.last-place';
const DANGER = 'rgb(229, 72, 77)';
const GIT_ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: 'kelpi-scenario',
    GIT_AUTHOR_EMAIL: 'scenario@example.com',
    GIT_COMMITTER_NAME: 'kelpi-scenario',
    GIT_COMMITTER_EMAIL: 'scenario@example.com'
};

function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
}

const sel = (id) => `[data-testid="${id}"]`;
const same = (a, b) => String(a ?? '').toUpperCase() === String(b ?? '').toUpperCase();

export default async function ({ page, cli, sandbox, rec, d, sleep }) {
    if (sandbox === undefined || sandbox === null || cli === undefined || cli === null) {
        rec.check('this scenario boots its own sandbox (it deletes workspaces and worktrees)', false, 'run without --attach');
        return;
    }

    // ── fixtures, all under this run's temp directory ────────────────────────────────────────
    const sandboxRoot = fs.realpathSync(sandbox.root);
    const root = fs.realpathSync(fs.mkdtempSync(path.join(sandboxRoot, 'phone-delete-ws-')));
    const repo = path.join(root, 'app');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '--initial-branch=main');
    fs.writeFileSync(path.join(repo, 'README.md'), '# app\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');

    const listed = async () => JSON.parse(await cli.ok(['workspace', 'list', '--json']));
    const byID = async (id) => (await listed()).find((workspace) => same(workspace.id, id));
    const created = [];
    const make = async (args) => {
        const reply = JSON.parse(await cli.ok(['workspace', 'create', ...args, '--json']));
        created.push(reply.workspace_id);
        return reply.workspace_id;
    };

    const keep = await make(['--name', 'keep', '--focus']);
    const scratch = await make(['--name', 'scratch']);
    const parent = await make(['--name', 'parent']);
    const child = await make(['--name', 'child', '--parent', parent]);
    const flaky = await make(['--name', 'flaky tests', '--worktree', 'flaky-tests', '--repo', repo, '--no-update-main']);
    const flakyRow = await byID(flaky);
    const worktreePath = flakyRow?.repos?.[0]?.worktree_path ?? '';
    const realWorktree = worktreePath !== '' && fs.existsSync(worktreePath) ? fs.realpathSync(worktreePath) : '';
    // The worktree is this run's alone: under the sandbox's temp root, never in anyone's repos.
    const contained = realWorktree !== '' && realWorktree.startsWith(sandboxRoot + path.sep);
    rec.check('fixture: flaky tests is a worktree workspace whose worktree lives under the sandbox’s temp directory', contained, `${worktreePath} (root ${sandboxRoot})`);
    if (!contained) {
        for (const id of created.reverse()) await cli.run(['workspace', 'delete', id, '--force']);
        return;
    }
    fs.appendFileSync(path.join(realWorktree, 'README.md'), 'an edit\n');
    fs.writeFileSync(path.join(realWorktree, 'notes.txt'), 'a draft\n');
    fs.writeFileSync(path.join(realWorktree, 'todo.txt'), 'later\n');
    const dirty = git(realWorktree, 'status', '--porcelain').split('\n').filter(Boolean).length;
    rec.check('fixture: three uncommitted changes in the worktree', dirty === 3, String(dirty));
    const childRow = await byID(child);
    rec.check('fixture: child is nested under parent', same(childRow?.parent_id, parent), JSON.stringify(childRow));

    /** How deep the phone's stack is in the browser's history (`nav-history.ts`). */
    const depth = async () => Number(await page.eval(`window.history.state?.['kelpi.phone.nav'] ?? 0`));
    const screenOf = async () => String(await page.eval(`document.querySelector('${sel('phone-shell')}')?.getAttribute('data-phone-screen') ?? ''`));
    const text = async (id) => String(await page.eval(`(document.querySelector('${sel(id)}')?.textContent ?? '').trim()`));
    const present = (id) => `document.querySelector('${sel(id)}') !== null`;
    const absent = (id) => `document.querySelector('${sel(id)}') === null`;
    /** The Workspaces root, from wherever the phone is. */
    const toWorkspaces = async () => {
        if (await page.eval(present('phone-back'))) await page.tap(sel('phone-back'));
        await d.settleDom(page, present('phone-root-workspaces'), { ceilingMs: 5_000 });
        await page.tap(sel('phone-root-workspaces'));
        return d.settleDom(page, `document.querySelector('${sel('phone-shell')}')?.getAttribute('data-phone-screen') === 'workspaces'`, { ceilingMs: 5_000 });
    };
    const row = (id) => sel(`phone-workspace-row-${String(id)}`);
    const reveal = (id) => page.eval(`document.querySelector(${JSON.stringify(row(id))})?.scrollIntoView({ block: 'center' })`);
    /** A workspace's session, from the Workspaces root. */
    const openWorkspace = async (id, name) => {
        await toWorkspaces();
        await reveal(id);
        await sleep(200);
        await page.tap(row(id));
        return d.settleDom(page, `document.querySelector('${sel('phone-switcher-pill-title')}')?.textContent === ${JSON.stringify(name)}`, { ceilingMs: 10_000 });
    };
    /** The confirmation, read in one go. */
    const readConfirm = async () =>
        JSON.parse(
            String(
                await page.eval(`(() => {
                    const q = (id) => document.querySelector('[data-testid="' + id + '"]');
                    const confirm = q('phone-workspace-delete-confirm');
                    const box = confirm?.getBoundingClientRect();
                    return JSON.stringify({
                        open: confirm !== null,
                        title: (q('phone-workspace-delete-title')?.textContent ?? '').trim(),
                        message: (q('phone-workspace-delete-message')?.textContent ?? '').trim(),
                        confirm: confirm === null ? null : (confirm.textContent ?? '').trim(),
                        confirmBackground: confirm === null ? null : getComputedStyle(confirm).backgroundColor,
                        confirmOnScreen: box !== undefined && box.height >= 44 && box.bottom <= window.innerHeight,
                        nested: q('phone-workspace-delete-nested')?.getAttribute('aria-checked') ?? null,
                        nestedNote: (q('phone-workspace-delete-nested-note')?.textContent ?? '').trim(),
                        worktreeRow: q('phone-workspace-delete-worktree-row')?.getAttribute('data-path') ?? null,
                        worktreeSwitch: q('phone-workspace-delete-worktree-switch')?.getAttribute('aria-checked') ?? null,
                        worktreeStatus: (q('phone-workspace-delete-worktree-status')?.textContent ?? '').trim(),
                        worktreeTone: q('phone-workspace-delete-worktree-status')?.getAttribute('data-tone') ?? null,
                        branches: q('phone-workspace-delete-branches')?.getAttribute('aria-checked') ?? null,
                        sheet: q('phone-shell')?.getAttribute('data-phone-sheet') ?? ''
                    });
                })()`)
            )
        );
    const snackbar = (expected) => d.settleDom(page, `(document.querySelector('${sel('phone-snackbar-text')}')?.textContent ?? '').trim() === ${JSON.stringify(expected)}`, { ceilingMs: 15_000 });
    const gone = (id) => d.settle(async () => (await byID(id)) === undefined, { ceilingMs: 20_000, intervalMs: 200 });

    const savedPlace = await page.eval(`localStorage.getItem('${PLACE_KEY}')`);
    try {
        await page.eval(`localStorage.setItem('${PLACE_KEY}', JSON.stringify({ host: 'origin', workspaceID: '${keep}' }))`);
        await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        rec.check(
            'the window is a phone, on keep',
            await d.settleDom(page, `document.documentElement.dataset.formFactor === 'phone' && document.querySelector('${sel('phone-switcher-pill-title')}')?.textContent === 'keep'`, { ceilingMs: 10_000 })
        );

        // ── 1 · the list's long press ────────────────────────────────────────────────────────
        rec.check('the Workspaces root', await toWorkspaces());
        await reveal(scratch);
        await sleep(300);
        // Chromium's hold here raises no contextmenu, so its lift clicks whatever is under the
        // finger by then: the sheet's scrim. The sheet must survive that (`kit/parts.tsx`).
        await page.longPress(row(scratch), { ms: 700 });
        const sheetOpen = await d.settleDom(page, present('phone-workspace-actions-delete'), { ceilingMs: 5_000 });
        const listDelete = JSON.parse(
            String(
                await page.eval(`(() => {
                    const el = document.querySelector('${sel('phone-workspace-actions-delete')}');
                    const items = Array.from(document.querySelectorAll('${sel('phone-workspace-actions-items')} button')).map((b) => b.getAttribute('data-testid'));
                    return JSON.stringify({ disabled: el?.disabled ?? null, color: el === null ? null : getComputedStyle(el).color, label: (el?.textContent ?? '').trim(), last: items.at(-1) ?? null });
                })()`)
            )
        );
        rec.check(
            'a row’s long press offers Delete workspace, in red, live, at the foot of its actions',
            sheetOpen && listDelete.disabled === false && listDelete.color === DANGER && listDelete.label === 'Delete workspace' && listDelete.last === 'phone-workspace-actions-delete',
            JSON.stringify(listDelete)
        );
        await sleep(200);
        await rec.shot(page, 'phone-delete-list-sheet');
        const listDepth = await depth();
        await page.tap(sel('phone-workspace-actions-delete'));
        await d.settleDom(page, present('phone-workspace-delete-confirm'), { ceilingMs: 5_000 });
        const plain = await readConfirm();
        rec.check(
            'Delete opens the confirmation in the sheet’s place: “scratch” named, its pane counted, a solid red Delete workspace on screen',
            plain.sheet === 'workspace-delete' &&
                (await depth()) === listDepth &&
                (await page.eval(absent('phone-workspace-actions'))) === true &&
                plain.title === 'Delete “scratch”?' &&
                plain.message === 'Its 1 pane closes. This can’t be undone.' &&
                plain.confirm === 'Delete workspace' &&
                plain.confirmBackground === DANGER &&
                plain.confirmOnScreen,
            JSON.stringify(plain)
        );
        await sleep(300);
        await rec.shot(page, 'phone-delete-confirm-plain');
        await page.tap(sel('phone-workspace-delete-confirm'));
        rec.check('the confirmation closes and the phone stays on the list', (await d.settleDom(page, absent('phone-workspace-delete'), { ceilingMs: 5_000 })) && (await screenOf()) === 'workspaces');
        rec.check('the daemon deleted scratch', await gone(scratch));
        rec.check('its row goes', await d.settleDom(page, `document.querySelector(${JSON.stringify(row(scratch))}) === null`, { ceilingMs: 10_000 }));
        rec.check('the snackbar says Deleted “scratch”, with no Undo', (await snackbar('Deleted “scratch”')) && (await page.eval(absent('phone-snackbar-action'))) === true, await text('phone-snackbar-text'));
        await sleep(200);
        await rec.shot(page, 'phone-delete-list-snackbar');

        // ── 2 · the pill's card, and the worktree with uncommitted changes ───────────────────
        rec.check('flaky tests opens from its row', await openWorkspace(flaky, 'flaky tests'));
        await sleep(400);
        const sessionDepth = await depth();
        await page.longPress(sel('phone-switcher-pill'), { ms: 700 });
        const cardOpen = await d.settleDom(page, present('phone-workspace-card'), { ceilingMs: 5_000 });
        const cardRows = JSON.parse(String(await page.eval(`JSON.stringify(Array.from(document.querySelectorAll('${sel('phone-workspace-card-items')} button')).map((b) => b.getAttribute('data-testid')))`)));
        rec.check(
            'the pill’s long press opens the card (one history entry, no switcher) with Delete workspace last',
            cardOpen && (await depth()) === sessionDepth + 1 && (await page.eval(absent('phone-switcher'))) === true && cardRows.at(-1) === 'phone-workspace-card-delete' && !cardRows.includes('phone-workspace-card-open'),
            JSON.stringify(cardRows)
        );
        await sleep(200);
        await rec.shot(page, 'phone-delete-pill-card');
        await page.tap(sel('phone-workspace-card-delete'));
        await d.settleDom(page, present('phone-workspace-delete-confirm'), { ceilingMs: 5_000 });
        const previewed = await d.settleDom(page, present('phone-workspace-delete-worktree-row'), { ceilingMs: 15_000 });
        const asked = await readConfirm();
        rec.check(
            'the confirmation takes the card’s place and lists the worktree, its switch off while it has uncommitted changes',
            previewed &&
                asked.title === 'Delete “flaky tests”?' &&
                (await depth()) === sessionDepth + 1 &&
                (await page.eval(absent('phone-workspace-card'))) === true &&
                asked.worktreeRow !== null &&
                fs.realpathSync(asked.worktreeRow) === realWorktree &&
                asked.worktreeSwitch === 'false' &&
                /uncommitted/i.test(asked.worktreeStatus) &&
                asked.confirm === 'Delete workspace',
            JSON.stringify(asked)
        );
        await page.tap(sel('phone-workspace-delete-worktree-switch'));
        const switchedOn = await d.settle(async () => (await readConfirm()).worktreeSwitch === 'true', { ceilingMs: 3_000, intervalMs: 100 });
        const forcing = await readConfirm();
        rec.check(
            'switched on, the worktree’s line turns red and the button says Delete and remove worktree',
            switchedOn && forcing.worktreeTone === 'destructive' && forcing.confirm === 'Delete and remove worktree' && forcing.confirmOnScreen,
            JSON.stringify(forcing)
        );
        await sleep(300);
        await rec.shot(page, 'phone-delete-confirm-worktree');
        await page.tap(sel('phone-workspace-delete-confirm'));
        const landed = await d.settleDom(page, `document.querySelector('${sel('phone-shell')}')?.getAttribute('data-phone-screen') === 'workspaces'`, { ceilingMs: 5_000 });
        await sleep(400);
        rec.check('deleting the workspace on screen lands on the Workspaces root with no history left', landed && (await depth()) === 0, JSON.stringify({ screen: await screenOf(), depth: await depth() }));
        rec.check('the daemon deleted flaky tests', await gone(flaky));
        const removed = await d.settle(async () => !fs.existsSync(realWorktree), { ceilingMs: 20_000, intervalMs: 200 });
        const worktrees = git(repo, 'worktree', 'list', '--porcelain');
        rec.check('its worktree is gone from disk and from git’s list, uncommitted changes and all', removed && !worktrees.includes(realWorktree), worktrees);
        // The branch has no commits of its own, so it counts as merged: the branch switch decides.
        const branchLeft = await d.settle(async () => (git(repo, 'branch', '--list', 'flaky-tests') !== '') === (forcing.branches !== 'true'), { ceilingMs: 10_000, intervalMs: 200 });
        rec.check(
            'its branch goes with it when the branch switch is on (the sandbox’s default), and stays when it is off',
            (forcing.branches === 'true' || forcing.branches === 'false') && branchLeft,
            JSON.stringify({ branches: forcing.branches, branch: git(repo, 'branch', '--list', 'flaky-tests') })
        );
        rec.check('the snackbar says the worktree went', await snackbar('Deleted “flaky tests” and removed its worktree'), await text('phone-snackbar-text'));
        await sleep(200);
        await rec.shot(page, 'phone-delete-worktree-snackbar');

        // ── 3 · ⋯, with a nested workspace left in place ─────────────────────────────────────
        rec.check('parent opens from its row', await openWorkspace(parent, 'parent'));
        await sleep(400);
        await page.tap(sel('phone-more'));
        await d.settleDom(page, present('phone-menu-delete-workspace'), { ceilingMs: 5_000 });
        const menuIDs = JSON.parse(String(await page.eval(`JSON.stringify(Array.from(document.querySelectorAll('${sel('phone-menu-items')} button')).map((b) => b.getAttribute('data-testid')))`)));
        rec.check(
            '⋯ offers Delete workspace right after Close pane',
            menuIDs.indexOf('phone-menu-delete-workspace') === menuIDs.indexOf('phone-menu-close-pane') + 1 && menuIDs.includes('phone-menu-close-pane'),
            JSON.stringify(menuIDs)
        );
        await sleep(200);
        await rec.shot(page, 'phone-delete-menu');
        await page.tap(sel('phone-menu-delete-workspace'));
        await d.settleDom(page, present('phone-workspace-delete-confirm'), { ceilingMs: 5_000 });
        const nested = await readConfirm();
        rec.check(
            'the confirmation offers its nested workspace, off: they move up to take its place',
            nested.title === 'Delete “parent”?' && nested.nested === 'false' && nested.nestedNote === 'Off: they move up to take its place' && (await page.eval(absent('phone-menu'))) === true,
            JSON.stringify(nested)
        );
        await sleep(300);
        await rec.shot(page, 'phone-delete-confirm-nested');
        await page.tap(sel('phone-workspace-delete-confirm'));
        await d.settleDom(page, `document.querySelector('${sel('phone-shell')}')?.getAttribute('data-phone-screen') === 'workspaces'`, { ceilingMs: 5_000 });
        rec.check('the daemon deleted parent', await gone(parent));
        const movedUp = await d.settle(async () => {
            const row = await byID(child);
            return row !== undefined && (row.parent_id ?? null) === null;
        }, { ceilingMs: 10_000, intervalMs: 200 });
        rec.check('child is still there, moved up to the top level', movedUp, JSON.stringify(await byID(child)));
        rec.check('the snackbar names parent alone', await snackbar('Deleted “parent”'), await text('phone-snackbar-text'));
        rec.check('keep was never touched', (await byID(keep)) !== undefined);
    } finally {
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 });
        await page.send('Emulation.clearDeviceMetricsOverride');
        await page.eval(savedPlace === null ? `localStorage.removeItem('${PLACE_KEY}')` : `localStorage.setItem('${PLACE_KEY}', ${JSON.stringify(savedPlace)})`);
        // The bottom bar's choice is the phone's too: the next phone scenario opens on the Inbox.
        await page.eval(`localStorage.removeItem('kelpi.phone.root')`);
        // Only what this run made, and only what is left of it.
        for (const id of created.reverse()) {
            if ((await byID(id)) !== undefined) await cli.run(['workspace', 'delete', id, '--force']);
        }
    }
}
