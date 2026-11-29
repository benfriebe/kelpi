/**
 * #472 part 2, end to end: a pane only counts as watched while its window has focus, so a Stop on
 * the focused pane of a visible but unfocused window posts the waiting banner, and the same Stop
 * with the window focused does not (agent-lifecycle.md §7.1). Also #472's other promise about the
 * signal: a window focusing or blurring never re-asserts the active workspace, so a collapsed
 * sidebar group around it stays collapsed. And #483's resume, matched to its prompt (§5.11).
 *
 * WHAT IS REAL AND WHAT IS STOOD IN FOR. The lane's window is keyless: it never gets OS focus, so
 * the shell's `BrowserWindow` focus and blur events never fire, and its status socket reports the
 * window active on every connect (`packages/shell/src/audit-window.ts` ▸ `auditWindowReportsActive`).
 * The two signals are reached like this:
 *
 *   1. INSIDE THE SHELL (the page has `?shellWindow=`), the signal is the relayed `shell-activation`.
 *      SIMULATED: the shell's own hop, `window.on('focus' | 'blur')` → its status socket. A stand-in
 *      WS client attached with the run dir's token sends the same untargeted
 *      `shell-activation {active}` frame instead, as the §AGNT-056 audit step does.
 *      REAL from there on: the daemon's relay, the renderer applying it (`state/bridge.ts`),
 *      `reportedWindowFocus` (`state/activation.ts`), the `window-focus-report` it sends
 *      (`connection/commands.ts`), the daemon's per-session focus and `attends()` (`ws/sync.ts`),
 *      the notification decision (`handlers/app/events.ts`), the broadcast, and the shell's own
 *      native notification seam, counted by `harness.counters()`.
 *   2. IN A PLAIN BROWSER (the same window's page navigated to the daemon URL without
 *      `?shellWindow=`, as `plugin-browser-features` does), the signal is DOM focus.
 *      SIMULATED: the OS taking the window's focus away, IN THE PAGE (`pageBlur` / `pageFocus`
 *      below): `document.hasFocus()` reads false and the window hears `blur`, which is what a real
 *      blur gives a page, and the reverse. `harness.blur()` cannot stand in here. It blurs the web
 *      view, and on the lane's keyless window Chromium then reports the page HIDDEN as well
 *      (measured: `visibilityState` 'hidden' within 400 ms, both with and without `?shellWindow=`),
 *      which a real window losing focus never does. A hidden page is unattended for its own reason,
 *      so every check below would pass or fail on visibility, not focus, and the page coming back
 *      re-asserts its active workspace, which opens the collapsed group by design (§WS-112).
 *      Turning CDP focus emulation off alone changes nothing: the web view keeps its focus.
 *      REAL from there on: the page's `blur` / `focus` listeners and its `document.hasFocus()`
 *      reads, `watchDocumentFocus` (`state/window-focus.ts`), and everything after it as in 1.
 *
 * The agent itself is the real CLI on the pane route: `kelpi event start` / `stop` /
 * `permission-request` / `notification` / `resume`, with the hook payloads on stdin.
 *
 * NEGATIVE CONTROL, checked by hand when this scenario was written: with the window-focus line in
 * `attends()` (`packages/daemon/src/ws/sync.ts`) removed, the two "unfocused window gets the
 * banner" checks fail, because the pane counts as attended again and the Stop is suppressed.
 */

import fs from 'node:fs';
import path from 'node:path';

export const covers = [
    'packages/client/src/state/activation.ts',
    'packages/client/src/state/activation.test.ts',
    'packages/client/src/state/window-focus.ts',
    'packages/client/src/state/window-focus.test.ts',
    'packages/client/src/state/bridge.ts',
    'packages/client/src/connection/commands.ts',
    'packages/daemon/src/ws/sync.ts',
    'packages/daemon/src/handlers/app/events.ts',
    'packages/core/src/agent/machine.ts',
    'packages/client/src/main.tsx',
    'packages/client/src/state/notifications.ts'
];

const SESSION = 'focus-scenario-0000-0001';
const BANNER_BODY = 'Agent is waiting for input';

export default async function ({ page, harness, cli, rec, d, sleep, sandbox }) {
    if (sandbox === null) {
        rec.check('this scenario needs its own sandbox (it stands in for the shell on the daemon socket)', false, 'run without --attach');
        return;
    }
    const json = async (args) => JSON.parse(await cli.ok(args));
    const paneStatus = async (paneID) => (await json(['pane', 'list', '--json'])).find((pane) => pane.id === paneID)?.status ?? null;

    // ── the stand-in for the shell's status connection ──────────────────────────────
    const tokenFile = fs.readdirSync(sandbox.runDir).find((file) => file.endsWith('.token'));
    const token = fs.readFileSync(path.join(sandbox.runDir, tokenFile), 'utf8').trim();
    const socket = new WebSocket(`${sandbox.base.replace(/^http/, 'ws')}/ws?token=${token}`);
    const groups = new Map();
    const pending = new Map();
    let sequence = 0;
    const ready = new Promise((resolve, reject) => {
        socket.addEventListener('open', () =>
            socket.send(JSON.stringify({ type: 'hello', protocolVersion: 4, token, client: { kind: 'browser', name: 'focus-scenario-shell' } }))
        );
        socket.addEventListener('error', reject, { once: true });
        socket.addEventListener('message', (event) => {
            let message;
            try {
                message = JSON.parse(String(event.data));
            } catch {
                return;
            }
            if (message.type === 'welcome') resolve();
            if (message.type === 'snapshot') for (const group of message.state?.groups ?? []) groups.set(group.id, group);
            if (message.type === 'delta') {
                for (const change of message.events ?? []) {
                    if (change.kind === 'group-upserted') groups.set(change.id, change.group);
                    if (change.kind === 'group-removed') groups.delete(change.id);
                }
            }
            if (message.type === 'command-reply') pending.get(message.id)?.(message.reply);
        });
    });
    const command = (payload) =>
        new Promise((resolve) => {
            const id = `focus-${String((sequence += 1))}`;
            pending.set(id, (reply) => {
                pending.delete(id);
                resolve(reply);
            });
            socket.send(JSON.stringify({ type: 'command', id, payload }));
        });
    /**
     * The page losing and regaining its own focus while it stays on screen (see the header for why
     * not `harness.blur()`). An own `hasFocus` shadows `Document.prototype.hasFocus` until it is
     * deleted again.
     */
    /**
     * #363: count the Web Notifications the page itself creates. The renderer's manager keeps the
     * constructor it found at startup, so the spy sits on `Notification.prototype.onclick`, which
     * the manager sets on every banner it creates, and passes the value on to the real setter.
     */
    const spyOnPageNotifications = () =>
        page.eval(`(() => {
            if (window.__kelpiWebNotifications !== undefined) { window.__kelpiWebNotifications.length = 0; return true; }
            window.__kelpiWebNotifications = [];
            const real = Object.getOwnPropertyDescriptor(Notification.prototype, 'onclick');
            Object.defineProperty(Notification.prototype, 'onclick', {
                configurable: true,
                enumerable: real.enumerable,
                get() { return real.get.call(this); },
                set(value) { window.__kelpiWebNotifications.push(this.tag); real.set.call(this, value); }
            });
            return true;
        })()`);
    const pageNotifications = async () => JSON.parse(String(await page.eval('JSON.stringify(window.__kelpiWebNotifications ?? null)')));
    const pageBlur = async () => {
        await page.eval(`(() => { Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false }); window.dispatchEvent(new FocusEvent('blur')); return true; })()`);
        await sleep(300);
    };
    const pageFocus = async () => {
        await page.eval(`(() => { delete document.hasFocus; window.dispatchEvent(new FocusEvent('focus')); return true; })()`);
        await sleep(300);
    };
    /** The shell's `shell-activation`, sent by the stand-in; the page's report follows within a frame or two. */
    const activate = async (active) => {
        socket.send(JSON.stringify({ type: 'shell-activation', active }));
        await sleep(500);
    };

    /**
     * One agent turn on `paneID`: start, then stop. Returns how many notifications the shell posted
     * meanwhile, and -1 when the last one is not this pane's waiting banner.
     */
    const turnBanners = async (paneID, { expectBanner }) => {
        const before = (await harness.counters()).notifications;
        await cli.ok(['event', 'start'], { paneID, stdin: JSON.stringify({ session_id: SESSION }) });
        await cli.ok(['event', 'stop'], { paneID, stdin: JSON.stringify({ session_id: SESSION }) });
        if (expectBanner) {
            await d.settle(async () => (await harness.counters()).notifications > before, { ceilingMs: 5_000, intervalMs: 100 });
        } else {
            // The decision is synchronous in the daemon; a banner would arrive well inside this.
            await sleep(1_500);
        }
        const after = await harness.counters();
        const posted = after.notifications - before;
        if (posted > 0 && (after.lastNotification?.paneID !== paneID || after.lastNotification?.body !== BANNER_BODY)) return -1;
        return posted;
    };

    const originalURL = await page.eval('location.href');
    let workspaceID = null;
    let groupName = null;
    let navigated = false;
    try {
        await ready;
        rec.check('the stand-in shell is attached to the daemon', true);

        const created = await json(['workspace', 'create', '--focus', '--name', 'Focus472', '--json']);
        workspaceID = created.workspace_id ?? created.id;
        await d.settleDom(page, `document.querySelector('[data-workspace-id="${workspaceID}"]')`, { ceilingMs: 10_000 });
        const paneID = (await json(['pane', 'list', '--workspace', 'Focus472', '--json']))[0]?.id;
        await d.settleDom(page, `document.querySelectorAll('[data-pane-id="${paneID}"] [data-pane-surface] textarea').length > 0`, { ceilingMs: 30_000 });
        await harness.focus();
        await d.focusPaneBody(page, paneID);
        await cli.ok(['event', 'session-start'], { paneID, stdin: JSON.stringify({ session_id: SESSION }) });
        const focused = (await json(['pane', 'list', '--workspace', 'Focus472', '--json'])).find((pane) => pane.is_focused)?.id;
        rec.check(
            'precondition: the agent pane is the focused pane of the active workspace, in a visible page',
            focused === paneID && (await page.eval(`document.visibilityState`)) === 'visible',
            JSON.stringify({ focused, paneID, visibility: await page.eval('document.visibilityState') })
        );

        // ── 1. inside the shell: the relayed shell-activation ──────────────────────────
        await activate(true);
        rec.check('shell, window focused: a Stop on the focused pane posts no banner', (await turnBanners(paneID, { expectBanner: false })) === 0);

        // DOM focus leaving the page is NOT the window losing focus inside the shell: clicking into
        // a native web pane does exactly this while the user never left Kelpi.
        await pageBlur();
        rec.check(
            'shell, page blurred but the window still active: still no banner (DOM focus is not the signal here)',
            (await turnBanners(paneID, { expectBanner: false })) === 0
        );
        await pageFocus();

        await activate(false);
        await spyOnPageNotifications();
        const unfocused = await turnBanners(paneID, { expectBanner: true });
        rec.check('shell, window visible but unfocused: the same Stop posts the waiting banner', unfocused === 1, `banners: ${String(unfocused)}`);
        // #363: the shell's native banner is the only one. The page inside the shell window posts
        // no Web Notification copy of it, which macOS would show as a second banner.
        const shellPageCopies = await pageNotifications();
        rec.check(
            'shell: the page in the shell window posts no second, Web Notification copy of that banner',
            Array.isArray(shellPageCopies) && shellPageCopies.length === 0,
            JSON.stringify(shellPageCopies)
        );
        rec.check('shell, and the pane is waiting', (await paneStatus(paneID)) === 'waitingForInput');

        await activate(true);
        rec.check('shell, window focused again: no banner again', (await turnBanners(paneID, { expectBanner: false })) === 0);

        // ── 2. a collapsed group around the active workspace stays collapsed ───────────
        groupName = 'Focus472 Group';
        await cli.ok(['group', 'create', groupName]);
        await cli.ok(['workspace', 'move', workspaceID, '--group', groupName]);
        const groupID = await d.settle(async () => (await json(['group', 'list', '--json'])).some((group) => group.name === groupName), { ceilingMs: 5_000 })
            ? (await json(['group', 'list', '--json'])).find((group) => group.name === groupName)?.id
            : undefined;
        const collapsedReply = await command({ command: 'set-group-collapsed', group_id: groupID, collapsed: true });
        const collapsed = () => groups.get(groupID)?.isCollapsed === true;
        await d.settle(async () => collapsed(), { ceilingMs: 5_000, intervalMs: 100 });
        await sleep(1_000);
        rec.check(
            'precondition: the group holding the active workspace is collapsed, and stays so on its own',
            collapsedReply?.ok === true && collapsed(),
            JSON.stringify({ reply: collapsedReply, group: groups.get(groupID) })
        );
        await activate(false);
        await activate(true);
        await activate(false);
        await activate(true);
        rec.check('shell: two blurs and focuses later the group is still collapsed', collapsed(), JSON.stringify(groups.get(groupID)));

        // ── 3. #483: a resume answers the prompt it came from, and only that one ─────────
        await activate(false);
        const tool = { tool_name: 'Bash', tool_input: { command: 'echo focus472', description: 'Echo' } };
        await cli.ok(['event', 'start'], { paneID, stdin: JSON.stringify({ session_id: SESSION }) });
        await cli.ok(['event', 'permission-request'], { paneID, stdin: JSON.stringify({ session_id: SESSION, ...tool }) });
        await cli.ok(['event', 'notification'], {
            paneID,
            stdin: JSON.stringify({ session_id: SESSION, message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' })
        });
        rec.check('the permission prompt leaves the pane waiting', (await paneStatus(paneID)) === 'waitingForInput');
        await cli.ok(['event', 'resume'], {
            paneID,
            stdin: JSON.stringify({ session_id: SESSION, tool_name: 'Read', tool_input: { file_path: '/tmp/other' }, agent_id: 'sub-b' })
        });
        await sleep(500);
        rec.check('a resume for another agent\'s tool leaves it waiting', (await paneStatus(paneID)) === 'waitingForInput');
        await cli.ok(['event', 'resume'], { paneID, stdin: JSON.stringify({ session_id: SESSION, ...tool, tool_response: { stdout: 'focus472' } }) });
        rec.check(
            'the resume for the prompted tool puts it back to running',
            await d.settle(async () => (await paneStatus(paneID)) === 'running', { ceilingMs: 5_000, intervalMs: 100 })
        );
        await cli.ok(['event', 'stop'], { paneID, stdin: JSON.stringify({ session_id: SESSION }) });
        await activate(true);

        // ── 4. in a plain browser: the page's own focus ─────────────────────────────────
        await page.send('Page.navigate', { url: `${sandbox.base}/?token=${token}` });
        navigated = true;
        await d.settleDom(page, `document.querySelector('[data-testid="kelpi-app"]')?.getAttribute('data-connection') === 'connected'`, { ceilingMs: 20_000 });
        await d.settleDom(page, `document.querySelectorAll('[data-pane-id="${paneID}"] [data-pane-surface] textarea').length > 0`, { ceilingMs: 30_000 });
        await harness.focus();
        await d.focusPaneBody(page, paneID);
        rec.check('browser: the page has its own focus', (await page.eval('document.hasFocus()')) === true);
        // A freshly loaded page asserts its active workspace (and the click a focus), which opens
        // the group by design (§WS-112). Collapse it again; only focus changes follow.
        await command({ command: 'set-group-collapsed', group_id: groupID, collapsed: true });
        await d.settle(async () => collapsed(), { ceilingMs: 5_000, intervalMs: 100 });
        await sleep(1_000);
        rec.check('browser precondition: the group is collapsed again, and stays so on its own', collapsed(), JSON.stringify(groups.get(groupID)));
        rec.check('browser, page focused: a Stop on the focused pane posts no banner', (await turnBanners(paneID, { expectBanner: false })) === 0);

        await pageBlur();
        rec.check('browser: the page reads unfocused while still visible', (await page.eval('!document.hasFocus() && document.visibilityState === "visible"')) === true);
        await spyOnPageNotifications();
        const browserBanner = await turnBanners(paneID, { expectBanner: true });
        rec.check('browser, page visible but unfocused: the Stop posts the waiting banner', browserBanner === 1, `banners: ${String(browserBanner)}`);
        // A browser tab has no shell to post for it, so there the page's own manager is the presenter.
        const browserPageCopies = await pageNotifications();
        rec.check(
            'browser: the page posts the banner itself, as a Web Notification',
            Array.isArray(browserPageCopies) && browserPageCopies.length === 1,
            JSON.stringify(browserPageCopies)
        );
        rec.check('browser: the collapsed group stayed collapsed across that blur', collapsed(), JSON.stringify(groups.get(groupID)));

        await pageFocus();
        rec.check('browser, page focused again: no banner again', (await turnBanners(paneID, { expectBanner: false })) === 0);
        rec.check('browser: and the group is still collapsed after the focus', collapsed(), JSON.stringify(groups.get(groupID)));
    } finally {
        // The sandbox and its window are shared with every scenario after this one.
        const safely = async (what, step) => {
            try {
                await step();
            } catch (error) {
                rec.note(`cleanup: ${what}: ${error instanceof Error ? error.message : String(error)}`);
            }
        };
        if (navigated) {
            await safely('the window returns to the shell page', async () => {
                await page.send('Page.navigate', { url: originalURL });
                await d.settleDom(page, `document.querySelector('[data-testid="kelpi-app"]')?.getAttribute('data-connection') === 'connected'`, { ceilingMs: 20_000 });
            });
        }
        await safely('the window reads active again', async () => {
            if (socket.readyState === WebSocket.OPEN) await activate(true);
        });
        await safely('the page has focus again', async () => {
            await page.eval(`(() => { delete document.hasFocus; return true; })()`);
            await harness.focus();
        });
        if (workspaceID !== null) await safely('the workspace is deleted', () => cli.run(['workspace', 'delete', workspaceID, '--force']));
        if (groupName !== null) await safely('the group is deleted', () => cli.run(['group', 'delete', groupName]));
        socket.close();
    }
}
