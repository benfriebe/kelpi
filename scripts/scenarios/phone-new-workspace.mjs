/**
 * New on a phone (`packages/client/src/phone/create/`): the bottom bar's New opens "What do you
 * want to do?". Its Workspace kind puts a workspace in a group or nests it under another, starts it
 * in a repository and makes it a git worktree on its own branch (`phone/new-workspace.ts`); its
 * Agent kind (issue #454) starts an agent with a prompt in a new worktree named after the prompt,
 * with the desktop sheet's agent fields (#452). Search finds what was made.
 *
 * Everything here is real: a bare `origin` and a clone of it under the sandbox root, a group whose
 * default repository is that clone with its worktree switch on, the phone form factor from CDP
 * device and touch emulation (no `?form=` override), taps through the touch pipeline, and git on
 * disk. A commit lands on origin AFTER the clone, so a worktree whose HEAD is that commit proves
 * the create fetched first.
 *
 *   1. the sheet opens in the last workspace's group, prefilled with its repository and a
 *      worktree off latest main, and the worktree and branch names follow the typed name; its
 *      Location picker is the app's own sheet stacked over New (device round 3), and the system's
 *      Back closes the picker and leaves New open
 *   2. Create makes the worktree workspace in the group and the phone shows it
 *   3. the same name again is refused inline, and the sheet stays open
 *   4. Nested under a top-level workspace (picked with two taps: the field, then the row) creates
 *      a child with no group and no repository
 *   5. Agent: the prompt has the caret as New opens; the Group chip names the repository's group
 *      and every chip is a 44 pt target; the Profile chip lists the config's profile; the Where
 *      editor opens on screen with no field taking the caret (device round 3: its keyboard covered
 *      it); Start makes a worktree named after the prompt in that group, off the fetched main, and
 *      starts the agent with the prompt sent, in a pane spawned under the chosen profile (a
 *      stand-in agent, `scripts/fixtures/fake-codex.cjs`, never a real one)
 *   6. Search: its field has the caret as it opens, and Return opens the top result
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const covers = [
    'packages/client/src/phone/create/',
    'packages/client/src/phone/search/',
    'packages/client/src/phone/new-workspace.ts',
    'packages/client/src/phone/new-pane.ts',
    'packages/client/src/phone/PhoneShell.tsx',
    'packages/client/src/phone/PhoneBottomBar.tsx',
    'packages/daemon/src/handlers/app/workspaces.ts',
    'scripts/fixtures/fake-codex.cjs'
];

/** Touch input has to reach the window (see `placement.mjs`). */
export const windowPlacement = 'offscreen';

const GROUP = 'App Team';
const PLACE_KEY = 'kelpi.phone.last-place';
/** The New sheet's memory (`create/create-memory.ts`): the place and profile a start used. */
const NEW_KEY = 'kelpi.phone.new';
/** A profile the sandbox's config defines for this scenario, and the variable it sets in a pane. */
const PROFILE = 'scenario-alt';
const PROFILE_VAR = 'KELPI_SCENARIO_PROFILE';
const PROFILE_VALUE = 'alt';
const FIXTURE = 'scripts/fixtures/fake-codex.cjs';
const PROMPT = 'Add a "rest days" field to each paddock';

/** A single-quoted shell word (the sandbox paths have no quotes, but a path is never trusted). */
const sq = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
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

function commit(dir, file, text, message) {
    fs.writeFileSync(path.join(dir, file), text);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', message);
    return git(dir, 'rev-parse', 'HEAD');
}

const sel = (id) => `[data-testid="${id}"]`;

export default async function ({ page, cli, sandbox, rec, d, sleep, repoRoot }) {
    if (sandbox === undefined || sandbox === null || cli === undefined || cli === null) {
        rec.check('this scenario boots its own sandbox (it drives the CLI and git)', false, 'run without --attach');
        return;
    }

    // ── fixtures ─────────────────────────────────────────────────────────────────────────────
    const root = fs.realpathSync(fs.mkdtempSync(path.join(sandbox.root, 'phone-new-ws-')));
    const origin = path.join(root, 'origin.git');
    const seed = path.join(root, 'seed');
    const repo = path.join(root, 'app');
    git(root, 'init', '-q', '--bare', '--initial-branch=main', origin);
    git(root, 'clone', '-q', origin, seed);
    git(seed, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    commit(seed, 'README.md', '# app\n', 'first');
    git(seed, 'push', '-q', 'origin', 'main');
    git(root, 'clone', '-q', origin, repo);
    const latestSha = commit(seed, 'CHANGELOG.md', 'latest\n', 'latest on origin');
    git(seed, 'push', '-q', 'origin', 'main');

    const listed = async () => JSON.parse(await cli.ok(['workspace', 'list', '--json']));
    const byName = async (name) => (await listed()).find((workspace) => workspace.name === name);
    const created = [];

    await cli.ok(['group', 'create', GROUP]);
    // Before the group has a repository, so these two are plain workspaces.
    const dev = JSON.parse(await cli.ok(['workspace', 'create', '--name', 'dev', '--group', GROUP, '--focus', '--json']));
    const docs = JSON.parse(await cli.ok(['workspace', 'create', '--name', 'docs', '--json']));
    created.push(dev.workspace_id, docs.workspace_id);
    await cli.ok(['group', 'set-repo', GROUP, repo, '--worktree']);
    rec.check('fixture: dev in the group, docs at top level, the group defaulting to the clone with its worktree switch on', true);

    const sheet = async () =>
        JSON.parse(
            String(
                await page.eval(`(() => {
                    const q = (id) => document.querySelector('[data-testid="' + id + '"]');
                    const picker = q('phone-new-workspace-placement-picker');
                    return JSON.stringify({
                        open: q('phone-create-sheet') !== null,
                        placement: q('phone-new-workspace-placement')?.getAttribute('data-value') ?? null,
                        placementLabel: q('phone-new-workspace-placement-value')?.textContent ?? null,
                        // The Location picker's rows, while it is open.
                        options: picker === null ? null : Array.from(picker.querySelectorAll('[role="option"]')).map((o) => o.getAttribute('data-label')),
                        repo: q('phone-new-workspace-repo-value')?.textContent ?? null,
                        worktree: q('phone-new-workspace-worktree')?.checked ?? null,
                        updateMain: q('phone-new-workspace-update-main')?.checked ?? null,
                        worktreeName: q('phone-new-workspace-worktree-name')?.value ?? null,
                        branch: q('phone-new-workspace-branch')?.value ?? null,
                        preview: q('phone-new-workspace-preview')?.innerText ?? null,
                        error: q('phone-new-workspace-error')?.innerText ?? null,
                        button: q('phone-new-workspace-create')?.textContent ?? null,
                        panel: (() => { const r = q('phone-create-sheet-panel')?.getBoundingClientRect(); return r ? [r.width, r.height] : null; })(),
                        createVisible: (() => {
                            const b = q('phone-new-workspace-create')?.getBoundingClientRect();
                            return b !== undefined && b.height > 0 && b.top >= 0 && b.bottom <= window.innerHeight;
                        })()
                    });
                })()`)
            )
        );
    /** From the session the phone is in: Back to its root, then the bottom bar's New. */
    const openNew = async () => {
        if (await page.eval(`document.querySelector('${sel('phone-back')}') !== null`)) await page.tap(sel('phone-back'));
        await d.settleDom(page, `document.querySelector('${sel('phone-new')}') !== null`, { ceilingMs: 5_000 });
        await page.tap(sel('phone-new'));
        return d.settleDom(page, `document.querySelector('${sel('phone-create-kind-workspace')}') !== null`, { ceilingMs: 5_000 });
    };
    /** New, then Workspace. */
    const openSheet = async () => {
        await openNew();
        await page.tap(sel('phone-create-kind-workspace'));
        return d.settleDom(page, `document.querySelector('${sel('phone-new-workspace-form')}') !== null`, { ceilingMs: 5_000 });
    };
    /** A picker's sheet (`kit/PickerSheet.tsx`), stacked over New, is open. */
    const pickerOpen = (id) => `document.querySelector('${sel(`${id}-picker`)}') !== null`;
    /** A row of `id`'s open picker, by its value (a CSS string, so quoted as one). */
    const pickerRow = (id, value) => `${sel(`${id}-picker`)} [role="option"][data-value="${String(value).replace(/["\\]/g, '\\$&')}"]`;
    /**
     * Pick the way a person does: a tap on the chip (or field) opens the app's own picker sheet
     * over New, and a tap on the row picks it and closes the picker (device round 3: the system's
     * own picker dialog is gone). The row is brought into the list's view first, as a thumb would.
     */
    const choose = async (id, value) => {
        const at = await page.tap(sel(id));
        if (!(await d.settleDom(page, pickerOpen(id), { ceilingMs: 5_000 }))) {
            const seen = await page.eval(`JSON.stringify({
                hit: document.elementFromPoint(${at.x}, ${at.y})?.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
                picker: document.querySelector('[data-testid="phone-shell"]')?.getAttribute('data-phone-picker') ?? null,
                sheet: document.querySelector('[data-testid="phone-shell"]')?.getAttribute('data-phone-sheet') ?? null,
                expanded: document.querySelector('${sel(id)}')?.getAttribute('aria-expanded') ?? null,
                depth: window.history.state?.['kelpi.phone.nav'] ?? 0
            })`);
            throw new Error(`${id}: its picker did not open on a tap at ${JSON.stringify(at)}: ${String(seen)}`);
        }
        await page.eval(`document.querySelector(${JSON.stringify(pickerRow(id, value))})?.scrollIntoView({ block: 'center' })`);
        await page.tap(pickerRow(id, value));
        if (!(await d.settleDom(page, `!(${pickerOpen(id)})`, { ceilingMs: 5_000 }))) throw new Error(`${id}: its picker did not close on the row's tap`);
    };
    /** How deep the phone's stack is in the browser's history (`nav-history.ts`). */
    const depth = async () => Number(await page.eval(`window.history.state?.['kelpi.phone.nav'] ?? 0`));
    const typeName = async (text) => {
        await page.tap(sel('phone-new-workspace-name'));
        await page.eval(`document.querySelector('${sel('phone-new-workspace-name')}').select()`);
        await page.insertText(text);
    };
    const closed = () => d.settleDom(page, `document.querySelector('${sel('phone-create-sheet')}') === null`, { ceilingMs: 60_000 });
    const focused = () => page.eval(`document.activeElement?.getAttribute('data-testid') ?? null`);

    // A stand-in for the agent: both commands point at the fake, each launch with its own directory.
    const agentRoot = fs.realpathSync(fs.mkdtempSync(path.join(sandbox.root, 'phone-agent-')));
    const launches = path.join(agentRoot, 'launches.txt');
    fs.writeFileSync(launches, '');
    const wrapper = path.join(agentRoot, 'fake-agent');
    fs.writeFileSync(
        wrapper,
        '#!/bin/sh\n' +
            '# Test fixture: the fake agent, with a state directory of its own for this launch.\n' +
            `dir=${sq(path.join(agentRoot, 'launch-'))}"$$"\n` +
            `echo "$dir" >> ${sq(launches)}\n` +
            '# The profile the pane was spawned under: its name, and the variable the profile sets.\n' +
            `printf '%s %s' "\${KELPI_PROFILE:-none}" "\${${PROFILE_VAR}:-unset}" > "$dir.profile"\n` +
            `KELPI_FAKE_AGENT_DIR="$dir" exec ${sq(process.execPath)} ${sq(path.join(repoRoot, FIXTURE))} "$@"\n`,
        { mode: 0o755 }
    );
    const launchDirs = () => fs.readFileSync(launches, 'utf8').split('\n').filter(Boolean);
    const launchProfile = (dir) => {
        try {
            return fs.readFileSync(`${dir}.profile`, 'utf8');
        } catch {
            return null;
        }
    };
    const fakeState = (dir) => {
        try {
            return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
        } catch {
            return null;
        }
    };
    const originalConfig = fs.readFileSync(sandbox.configPath, 'utf8');
    fs.writeFileSync(
        sandbox.configPath,
        `${originalConfig.replace(/\n?$/, '\n')}agent-claude-command = ${wrapper}\nagent-codex-command = ${wrapper}\nprofile = ${PROFILE}:${PROFILE_VAR}=${PROFILE_VALUE}\n`
    );

    const savedPlace = await page.eval(`localStorage.getItem('${PLACE_KEY}')`);
    const savedNew = await page.eval(`localStorage.getItem('${NEW_KEY}')`);
    try {
        await page.eval(`localStorage.setItem('${PLACE_KEY}', JSON.stringify({ host: 'origin', workspaceID: '${dev.workspace_id}' }))`);
        await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        rec.check(
            'the window is a phone, on dev',
            await d.settleDom(page, `document.documentElement.dataset.formFactor === 'phone' && document.querySelector('${sel('phone-switcher-pill-title')}')?.textContent === 'dev'`, { ceilingMs: 10_000 })
        );

        // ── 1 · the sheet, prefilled from the group ──────────────────────────────────────────
        rec.check('New, then New workspace, opens the sheet', await openSheet());
        const prefilled = await d.settle(async () => (await sheet()).worktree === true, { ceilingMs: 5_000, intervalMs: 150 });
        const first = await sheet();
        rec.check(
            'it opens in dev’s group, with the group’s repository and a worktree off the latest main',
            prefilled && first.placementLabel === GROUP && first.repo === 'app' && first.updateMain === true,
            JSON.stringify(first)
        );
        rec.check('the sheet fits the phone’s width', first.panel !== null && first.panel[0] <= 390, JSON.stringify(first.panel));
        await sleep(200);
        await rec.shot(page, 'phone-new-workspace-prefilled');

        // Location is the app's own picker, a sheet over New with a history entry of its own.
        const newDepth = await depth();
        await page.tap(sel('phone-new-workspace-placement'));
        const pickerShown = await d.settleDom(page, pickerOpen('phone-new-workspace-placement'), { ceilingMs: 5_000 });
        const listed = await sheet();
        const picker = JSON.parse(
            String(
                await page.eval(`(() => {
                    const q = (id) => document.querySelector('[data-testid="' + id + '"]');
                    const root = q('phone-new-workspace-placement-picker');
                    const current = root?.querySelector('[role="option"][aria-selected="true"]') ?? null;
                    const rows = Array.from(root?.querySelectorAll('[role="option"]') ?? []);
                    return JSON.stringify({
                        title: q('phone-new-workspace-placement-picker-panel')?.getAttribute('aria-label') ?? null,
                        current: current?.getAttribute('data-label') ?? null,
                        checked: current !== null && current.querySelector('[data-glyph="check"]') !== null,
                        rowHeights: rows.map((row) => Math.round(row.getBoundingClientRect().height)),
                        sections: Array.from(root?.querySelectorAll('[data-testid="phone-new-workspace-placement-picker-section"]') ?? []).map((s) => s.textContent),
                        typing: document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement
                    });
                })()`)
            )
        );
        // The sandbox's own first workspace is listed too, so this asks for ours rather than the whole list.
        rec.check(
            'Location opens the app’s own picker over New: No group, then the group, and both workspaces as parents, under section headers',
            pickerShown &&
                listed.options !== null &&
                listed.options[0] === 'No group' &&
                listed.options[1] === GROUP &&
                listed.options.includes(`dev (${GROUP})`) &&
                listed.options.includes('docs') &&
                picker.sections.join('|') === 'In group|Nested under',
            JSON.stringify({ options: listed.options, picker })
        );
        rec.check(
            'the picker is titled Location, ✓s the group in use, has 48 pt rows, and raised no keyboard',
            picker.title === 'Location' && picker.current === GROUP && picker.checked && picker.rowHeights.length > 0 && picker.rowHeights.every((height) => height >= 48) && !picker.typing,
            JSON.stringify(picker)
        );
        const pickerDepth = await depth();
        rec.check('the picker is an entry of its own in the history', pickerDepth === newDepth + 1, JSON.stringify({ pickerDepth, newDepth }));
        await sleep(200);
        await rec.shot(page, 'phone-new-workspace-location-picker');
        // The system's Back: the picker goes, New stays.
        await page.eval(`window.history.back()`);
        const pickerGone = await d.settleDom(page, `!(${pickerOpen('phone-new-workspace-placement')})`, { ceilingMs: 5_000 });
        const backDepth = await depth();
        rec.check(
            'Back closes the picker and leaves New open, on the sheet’s own history entry',
            pickerGone && (await sheet()).open === true && backDepth === newDepth,
            JSON.stringify({ backDepth, newDepth })
        );

        await typeName('Fix Login');
        const followed = await sheet();
        rec.check('with the worktree’s fields open, Create is still on screen without scrolling', followed.createVisible === true, JSON.stringify(followed));
        rec.check(
            'the worktree and branch follow the name, and the preview names the folder',
            followed.worktreeName === 'fix-login' && followed.branch === 'fix-login' && (followed.preview ?? '').includes('fix-login'),
            JSON.stringify(followed)
        );
        await page.eval(`document.activeElement?.blur()`);
        await sleep(200);
        await rec.shot(page, 'phone-new-workspace-worktree-filled');

        // ── 2 · Create ───────────────────────────────────────────────────────────────────────
        await page.tap(sel('phone-new-workspace-create'));
        rec.check('Create closes the sheet once the worktree is made', await closed(), JSON.stringify(await sheet()));
        const fix = await byName('Fix Login');
        if (fix !== undefined) created.push(fix.id);
        const fixRepo = fix?.repos?.[0];
        rec.check(
            'the workspace is in the group, on branch fix-login, as a worktree of the clone',
            fix?.group_name === GROUP && fixRepo?.branch === 'fix-login' && fixRepo?.repo_path === repo,
            JSON.stringify(fix)
        );
        const worktreePath = fixRepo?.worktree_path ?? '';
        if (worktreePath !== '' && fs.existsSync(path.join(worktreePath, '.git'))) {
            rec.check('the worktree was cut from origin’s latest main', git(worktreePath, 'rev-parse', 'HEAD') === latestSha, worktreePath);
        } else {
            rec.check('the worktree exists on disk', false, worktreePath);
        }
        rec.check(
            'the phone shows the new workspace',
            await d.settleDom(page, `document.querySelector('${sel('phone-switcher-pill-title')}')?.textContent === 'Fix Login'`, { ceilingMs: 10_000 })
        );
        await sleep(300);
        await rec.shot(page, 'phone-new-workspace-created');

        // ── 3 · a refusal stays in the sheet ─────────────────────────────────────────────────
        rec.check('the sheet opens again', await openSheet());
        await d.settle(async () => (await sheet()).worktree === true, { ceilingMs: 5_000, intervalMs: 150 });
        await typeName('Fix Login');
        await page.tap(sel('phone-new-workspace-create'));
        const refused = await d.settle(async () => (await sheet()).error !== null, { ceilingMs: 30_000, intervalMs: 200 });
        const refusal = await sheet();
        rec.check('the same branch again is refused inline, with the sheet still open', refused && refusal.open && refusal.button === 'Create', JSON.stringify(refusal));
        await page.eval(`document.activeElement?.blur()`);
        await sleep(200);
        await rec.shot(page, 'phone-new-workspace-refused');

        // ── 4 · nested under a top-level workspace ───────────────────────────────────────────
        await choose('phone-new-workspace-placement', `parent:${docs.workspace_id}`);
        const nestedSheet = await sheet();
        rec.check(
            'nested under docs (top level) nothing is prefilled, and the refusal of the last draft is gone',
            nestedSheet.placementLabel === 'docs' && nestedSheet.repo === 'None' && nestedSheet.worktree === null && nestedSheet.error === null,
            JSON.stringify(nestedSheet)
        );
        await typeName('docs child');
        await page.eval(`document.activeElement?.blur()`);
        await sleep(200);
        await rec.shot(page, 'phone-new-workspace-nested');
        await page.tap(sel('phone-new-workspace-create'));
        rec.check('Create closes the sheet', await closed(), JSON.stringify(await sheet()));
        const child = await d.settle(async () => (await byName('docs child')) !== undefined, { ceilingMs: 10_000, intervalMs: 200 });
        const childRow = await byName('docs child');
        if (childRow !== undefined) created.push(childRow.id);
        rec.check(
            'the child is nested under docs, with no group and no repository',
            child && (childRow?.parent_id ?? '').toUpperCase() === String(docs.workspace_id).toUpperCase() && (childRow?.group_name ?? null) === null && (childRow?.repos?.length ?? 0) === 0,
            JSON.stringify(childRow)
        );
        // Created workspaces open their session; Back is the way to the list that now holds them.
        if (await d.settleDom(page, `document.querySelector('${sel('phone-back')}') !== null`, { ceilingMs: 5_000 })) await page.tap(sel('phone-back'));
        await d.settleDom(page, `document.querySelector('${sel('phone-root-workspaces')}') !== null`, { ceilingMs: 5_000 });
        await page.tap(sel('phone-root-workspaces'));
        await sleep(400);
        await rec.shot(page, 'phone-workspaces-after');

        // ── 5 · Agent: a prompt, a new worktree named after it, the agent started with it ────
        await openNew();
        const agentOpen = await d.settleDom(page, `document.querySelector('${sel('phone-create-prompt')}') !== null`, { ceilingMs: 5_000 });
        rec.check('New opens on Agent, with the caret in the prompt (focused in the opening tap)', agentOpen && (await focused()) === 'phone-create-prompt', String(await focused()));
        await page.insertText(PROMPT);
        const chips = async () =>
            JSON.parse(
                String(
                    await page.eval(`(() => {
                        const q = (id) => document.querySelector('[data-testid="' + id + '"]');
                        const start = q('phone-create-start')?.getBoundingClientRect();
                        const editor = q('phone-create-where-editor')?.getBoundingClientRect();
                        const active = document.activeElement;
                        return JSON.stringify({
                            open: q('phone-create-sheet') !== null,
                            group: q('phone-create-place-value')?.textContent ?? null,
                            repo: q('phone-create-repo-value')?.textContent ?? null,
                            where: q('phone-create-where-chip')?.textContent ?? null,
                            agent: q('phone-create-agent-kind-value')?.textContent ?? null,
                            profile: q('phone-create-profile-value')?.textContent ?? null,
                            // The Profile picker's rows, while it is open.
                            profiles: Array.from(q('phone-create-profile-picker')?.querySelectorAll('[role="option"]') ?? []).map((o) => o.getAttribute('data-value')),
                            send: q('phone-create-send')?.checked ?? null,
                            name: q('phone-create-name')?.value ?? null,
                            error: q('phone-create-error')?.innerText ?? null,
                            startVisible: start !== undefined && start.height > 0 && start.bottom <= window.innerHeight,
                            editorVisible: editor !== undefined && editor.height > 0 && editor.top >= 0 && editor.bottom <= window.innerHeight,
                            typing: active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.getAttribute('data-testid') : null,
                            chipHeights: Array.from(document.querySelectorAll('[data-testid="phone-create-chips"] > *')).map((c) => Math.round(c.getBoundingClientRect().height))
                        });
                    })()`)
                )
            );
        const agentReady = await d.settle(async () => (await chips()).repo === 'app', { ceilingMs: 5_000, intervalMs: 150 });
        const agentChips = await chips();
        rec.check(
            'the chips open on the group and its repository, a new worktree from main and Claude Code, Send the prompt now on, and Start on screen',
            agentReady &&
                agentChips.group === GROUP &&
                agentChips.where === 'innew worktree from main' &&
                agentChips.agent === 'Claude Code' &&
                agentChips.send === true &&
                agentChips.startVisible === true,
            JSON.stringify(agentChips)
        );
        rec.check('every chip is a 44 pt thumb target', agentChips.chipHeights.length >= 5 && agentChips.chipHeights.every((height) => height >= 44), JSON.stringify(agentChips.chipHeights));
        // The config's profile reaches the phone through the settings snapshot, `default` first.
        await d.settleDom(page, `document.querySelector('${sel('phone-create-profile')}') !== null`, { ceilingMs: 10_000 });
        await page.tap(sel('phone-create-profile'));
        const profiled = await d.settle(async () => (await chips()).profiles.includes(PROFILE), { ceilingMs: 10_000, intervalMs: 200 });
        const profileChips = await chips();
        rec.check('the Profile chip opens a picker listing default, then the config’s profile', profiled && profileChips.profiles[0] === 'default', JSON.stringify(profileChips));
        await sleep(200);
        await rec.shot(page, 'phone-new-agent-profile-picker');
        await page.tap(sel('phone-create-profile-picker-close'));
        await d.settleDom(page, `!(${pickerOpen('phone-create-profile')})`, { ceilingMs: 5_000 });
        await choose('phone-create-profile', PROFILE);
        const profilePicked = await chips();
        rec.check('a tap on its row picks the profile and closes the picker', profilePicked.profile === PROFILE, JSON.stringify(profilePicked));
        await page.tap(sel('phone-create-where-chip'));
        const named = await d.settle(async () => (await chips()).name === 'add-rest-days-field', { ceilingMs: 3_000, intervalMs: 100 });
        const editing = await chips();
        rec.check('the Where chip shows the name the prompt gave the worktree and its branch', named, JSON.stringify(editing));
        // Device round 3: the editor is opened to be read, so the keyboard must not come up over it.
        rec.check('the Where editor opens on screen with no field taking the caret (no keyboard)', editing.typing === null && editing.editorVisible === true, JSON.stringify(editing));
        await sleep(200);
        await rec.shot(page, 'phone-new-agent');
        const launchesBefore = launchDirs().length;
        await page.tap(sel('phone-create-start'));
        rec.check('Start closes the sheet once the worktree is made', await closed(), JSON.stringify(await chips()));
        const agentMade = await d.settle(async () => (await byName('add-rest-days-field')) !== undefined, { ceilingMs: 10_000, intervalMs: 200 });
        const agentRow = await byName('add-rest-days-field');
        if (agentRow !== undefined) created.push(agentRow.id);
        const agentRepo = agentRow?.repos?.[0];
        rec.check(
            'the agent’s workspace is in the repository’s group, on a branch named after the prompt, as a worktree of the clone',
            agentMade && agentRow?.group_name === GROUP && agentRepo?.branch === 'add-rest-days-field' && agentRepo?.repo_path === repo,
            JSON.stringify(agentRow)
        );
        const agentTree = agentRepo?.worktree_path ?? '';
        rec.check(
            'its worktree was cut from origin’s latest main',
            agentTree !== '' && fs.existsSync(path.join(agentTree, '.git')) && git(agentTree, 'rev-parse', 'HEAD') === latestSha,
            agentTree
        );
        rec.check(
            'the phone shows the agent’s workspace',
            await d.settleDom(page, `document.querySelector('${sel('phone-switcher-pill-title')}')?.textContent === 'add-rest-days-field'`, { ceilingMs: 10_000 })
        );
        const launched = await d.settle(async () => launchDirs().length === launchesBefore + 1 && fakeState(launchDirs()[launchesBefore] ?? '') !== null, {
            ceilingMs: 20_000,
            intervalMs: 200
        });
        const launchState = launched ? fakeState(launchDirs()[launchesBefore] ?? '') : null;
        rec.check(
            'the agent started in it with the prompt on its launch line (send_prompt), and nothing pasted',
            launched && JSON.stringify(launchState?.argv) === JSON.stringify([`${PROMPT} `]) && launchState?.pastes === 0,
            JSON.stringify(launchState)
        );
        const spawnedUnder = launched ? launchProfile(launchDirs()[launchesBefore] ?? '') : null;
        rec.check('the agent’s pane was spawned under the profile the chip chose', spawnedUnder === `${PROFILE} ${PROFILE_VALUE}`, String(spawnedUnder));
        await sleep(400);
        await rec.shot(page, 'phone-new-agent-started');

        // ── 6 · Search finds it, from the field at the bottom ────────────────────────────────
        if (await page.eval(`document.querySelector('${sel('phone-back')}') !== null`)) await page.tap(sel('phone-back'));
        await d.settleDom(page, `document.querySelector('${sel('phone-search')}') !== null`, { ceilingMs: 5_000 });
        await page.tap(sel('phone-search'));
        const searchOpen = await d.settleDom(page, `document.querySelector('${sel('phone-search-field')}') !== null`, { ceilingMs: 5_000 });
        rec.check('Search opens with the caret in its field (focused in the opening tap)', searchOpen && (await focused()) === 'phone-search-field', String(await focused()));
        await page.insertText('rest days');
        const topIsAgent = await d.settleDom(
            page,
            `(() => { const top = document.querySelector('[role="option"][aria-selected="true"]'); return top?.getAttribute('data-kind') === 'workspace' && (top?.textContent ?? '').includes('add-rest-days-field') && top?.querySelector('[data-testid="phone-search-go"]') !== null; })()`,
            { ceilingMs: 5_000 }
        );
        rec.check('the agent’s workspace is the top result, with its Go chip', topIsAgent);
        await page.eval(`document.activeElement?.blur()`);
        await sleep(200);
        await rec.shot(page, 'phone-search-result');
        await page.tap(sel('phone-search-field'));
        await page.key('Enter');
        rec.check(
            'Return opens it',
            await d.settleDom(page, `document.querySelector('${sel('phone-switcher-pill-title')}')?.textContent === 'add-rest-days-field'`, { ceilingMs: 10_000 })
        );
        if (await d.settleDom(page, `document.querySelector('${sel('phone-back')}') !== null`, { ceilingMs: 5_000 })) await page.tap(sel('phone-back'));
    } finally {
        fs.writeFileSync(sandbox.configPath, originalConfig);
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 });
        await page.send('Emulation.clearDeviceMetricsOverride');
        await page.eval(savedPlace === null ? `localStorage.removeItem('${PLACE_KEY}')` : `localStorage.setItem('${PLACE_KEY}', ${JSON.stringify(savedPlace)})`);
        // The bottom bar's choice is the phone's too: the next phone scenario opens on the Inbox.
        await page.eval(`localStorage.removeItem('kelpi.phone.root')`);
        await page.eval(savedNew === null ? `localStorage.removeItem('${NEW_KEY}')` : `localStorage.setItem('${NEW_KEY}', ${JSON.stringify(savedNew)})`);
        for (const id of created.reverse()) await cli.run(['workspace', 'delete', id, '--force']);
    }
}
