/**
 * The phone lane's Chat steps (phone UI phase 2, CHAT-VIEW.md §5 and §6, wave 2 integration):
 * `phone-chat`, `phone-chat-tray`, T7's `phone-chat-attach`, T9's `phone-chat-attach-files`, `phone-chat-long`, T8's
 * `phone-chat-threads` and `phone-chat-perf`, and T6's `phone-chat-files`, built by `buildFlows`
 * (`audit.mjs`) from here so the 2 MB harness grows by one import.
 *
 * Every step drives the REAL daemon and the real phone shell in the audit's own window, emulated
 * at 390x844 as the other phone steps are:
 *
 *   - the agent is a fake: a SYNTHETIC transcript written by T1's fixture builders into the
 *     sandbox's own `~/.claude/projects/` (`chat-audit.mjs`), and the hooks a real Claude Code
 *     would send, through the sandbox CLI (`kelpi event … --agent claude` with the hook's JSON on
 *     stdin), into a pane of the step's own. No real transcript is read or copied;
 *   - the "Mac" is a second client of the same daemon (`openMacClient`): it attaches the pane at
 *     150x40 and reads back the PTY's grid from every replay, which is how C6 is measured.
 *
 * Contract, as the other phone steps keep it: each step creates ONE pane in the workspace on
 * screen and closes it, focuses it and hands the focus back, restores every phone memory it
 * touched (the remembered place, the agent view), clears the emulation in a `finally`, and
 * asserts that the roster, the focused pane and the active workspace are what it found.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { claudeTranscriptFile, countItems, jpegMarkers, lineReaderScript, loadAttachWriter, loadChatFixtures, openMacClient, permissionMenuScript } from './chat-audit.mjs';
import { WS_PROTOCOL_VERSION } from './stack.mjs';

/** The Mac's grid in every step: wider and taller than any phone. */
const MAC = { cols: 150, rows: 40 };
/** `SIZE_RELEASE_GRACE_MS` in `packages/daemon/src/ws/sync.ts`: how long an owner that shows no terminal keeps size control. */
const SIZE_RELEASE_GRACE_MS = 2000;
const AGENT_VIEW_KEY = 'kelpi.phone.agent-view';
/** T8: this phone's Chat text size (`phone/chat/text-size.ts`). */
const CHAT_SIZE_KEY = 'kelpi.phone.chat-size';

/** `phone-chat-files`: the line the agent's Read of the code starts at, and the line its Edit changed. */
const CODE_READ_LINE = 40;
const CODE_CHANGE_LINE = 63;

/** A synthetic one-colour PNG of a given size: the picture the image viewer follows. */
function solidPng(width, height, [r, g, b]) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) row.set([r, g, b], 1 + x * 3);
    const raw = Buffer.concat(Array.from({ length: height }, () => row));
    const chunk = (type, data) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(body) >>> 0);
        return Buffer.concat([length, body, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8; // bit depth
    header[9] = 2; // truecolour
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * @param ctx      `{ page, runtime, cli, sandbox, repoRoot }` from `buildFlows`
 * @param helpers  `{ emulatePhone, clearPhoneEmulation, focusPaneBody, sleep, paneIDsExpr }` from `audit.mjs`
 */
export function chatFlows(ctx, helpers) {
    const { cli, sandbox, repoRoot } = ctx;
    const { emulatePhone, clearPhoneEmulation, focusPaneBody, sleep, paneIDsExpr } = helpers;
    const viewOf = () => ctx.runtime.page ?? ctx.page;

    /** A pane of the step's own in the workspace on screen, and what to hand back. */
    async function provision(view, label) {
        const readRoster = async () =>
            JSON.parse(
                String(
                    await view.eval(
                        `JSON.stringify({
                            panes: (${paneIDsExpr}).sort(),
                            focused: document.querySelector('[data-pane-id][data-focused="true"]')?.getAttribute('data-pane-id') ?? '',
                            workspace: document.querySelector('[data-testid="workspace-row"][data-active="true"]')?.getAttribute('data-workspace-id') ?? ''
                        })`
                    )
                )
            );
        const roster = await readRoster();
        if (roster.workspace === '') throw new Error(`${label}: no workspace row is marked active`);
        const created = await cli.json(['pane', 'create', '--workspace', roster.workspace, '--json']);
        const paneID = String(created.pane_id ?? created.id ?? '');
        if (paneID === '') throw new Error(`${label}: pane create answered ${JSON.stringify(created)}`);
        await view.waitFor(`document.querySelector('[data-testid="pane-body-${paneID}"]') !== null`, {
            timeoutMs: 10_000,
            label: `${label}: the new pane on the desktop`
        });
        const agentView = await view.eval(`(() => { try { return localStorage.getItem(${JSON.stringify(AGENT_VIEW_KEY)}); } catch { return null; } })()`);
        return { paneID, roster, readRoster, agentView };
    }

    /** Hand back what `provision` took: the focus, the pane, the agent view. */
    async function release(view, recorder, held) {
        await clearPhoneEmulation(view).catch(() => {});
        await view
            .eval(
                `(() => { try { ${held.agentView === null ? `localStorage.removeItem(${JSON.stringify(AGENT_VIEW_KEY)})` : `localStorage.setItem(${JSON.stringify(AGENT_VIEW_KEY)}, ${JSON.stringify(held.agentView)})`}; return 'ok'; } catch (error) { return String(error); } })()`
            )
            .catch(() => {});
        await view.waitFor(`document.querySelector('[data-testid="top-bar"]') !== null && document.querySelector('[data-testid="phone-shell"]') === null`, {
            timeoutMs: 10_000,
            label: 'the desktop tree to come back'
        });
        if (held.roster.focused !== '') await focusPaneBody(view, held.roster.focused).catch(() => {});
        await cli.run(['pane', 'close', '--target', held.paneID]).catch(() => {});
        await view
            .waitFor(`document.querySelector('[data-testid="pane-body-${held.paneID}"]') === null`, { timeoutMs: 10_000, label: 'the step pane to close' })
            .catch(() => {});
        await sleep(400);
        const after = await held.readRoster();
        recorder.note(`roster before: ${JSON.stringify(held.roster)} after: ${JSON.stringify(after)}`);
        recorder.check(
            'with the emulation cleared the desktop is back, and the roster, the focused pane and the active workspace are what they were',
            JSON.stringify(after) === JSON.stringify(held.roster),
            `before=${JSON.stringify(held.roster)} after=${JSON.stringify(after)}`
        );
    }

    /** The hook a real Claude Code would send, through the sandbox CLI. */
    const hook = (paneID, verb, json) => cli.run(['event', verb, '--agent', 'claude'], { paneID, stdin: JSON.stringify(json) });

    /** A synthetic session file, written whole, and the hook that names it to the pane. */
    async function startSession(recorder, paneID, sessionID, cwd, lines) {
        const file = claudeTranscriptFile(sandbox.home, cwd, sessionID);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${lines.join('\n')}\n`);
        const started = await hook(paneID, 'session-start', { session_id: sessionID, transcript_path: file, cwd, hook_event_name: 'SessionStart', source: 'startup' });
        recorder.check('the sandbox CLI delivered session-start with the transcript path', started.code === 0, started.stderr || started.stdout);
        return file;
    }

    /** What the phone shows of the chat, in one round trip. */
    const readChat = async (view, paneID) =>
        JSON.parse(
            String(
                await view.eval(
                    `(() => {
                        const session = document.querySelector('[data-testid="phone-session"]');
                        const chat = document.querySelector('[data-testid="phone-session-chat-view"][data-pane-id="${paneID}"] [data-testid="phone-chat-view"]');
                        const list = chat === null ? null : chat.querySelector('[data-testid="phone-chat-list"]');
                        const tray = document.querySelector('[data-testid="phone-tray"]');
                        const card = chat === null ? null : chat.querySelector('[data-chat-part="pending"]');
                        const box = (el) => { if (el === null) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) }; };
                        return JSON.stringify({
                            view: session === null ? '(none)' : (session.getAttribute('data-session-view') ?? ''),
                            chat: chat !== null,
                            status: chat === null ? '(none)' : (chat.getAttribute('data-chat-status') ?? ''),
                            items: Number(chat?.getAttribute('data-chat-items') ?? -1),
                            rows: Number(list?.getAttribute('data-rows') ?? -1),
                            mountedStart: Number(list?.getAttribute('data-mounted-start') ?? -1),
                            mountedEnd: Number(list?.getAttribute('data-mounted-end') ?? -1),
                            mounted: list === null ? -1 : list.querySelectorAll('[data-row-key]').length,
                            start: chat?.querySelector('[data-testid="phone-chat-start"]')?.getAttribute('data-start') ?? null,
                            title: (document.querySelector('[data-testid="phone-pane-title"]')?.textContent ?? '').trim(),
                            place: document.querySelector('[data-testid="phone-place-toggle"]')?.getAttribute('data-place') ?? null,
                            terminal: document.querySelector('[data-pane-id="${paneID}"][data-terminal-status]')?.getAttribute('data-terminal-status') ?? null,
                            dock: document.querySelector('[data-testid="phone-dock"]')?.getAttribute('data-dock') ?? null,
                            pending: card !== null,
                            card: box(card),
                            tray: box(tray),
                            list: box(list),
                            fresh: document.querySelector('[data-testid="phone-chat-new"]')?.textContent?.trim() ?? null
                        });
                    })()`
                )
            )
        );

    /** The page's own WebSocket messages for one pane: PTY attach traffic and the transcript verbs. */
    async function watchFrames(view, paneID) {
        const frames = [];
        await view.send('Network.enable');
        const off = view.on('Network.webSocketFrameSent', ({ response }) => {
            if (response?.opcode !== 1) return;
            try {
                const message = JSON.parse(response.payloadData);
                if (message.paneID === paneID && (message.type === 'attach-pane' || message.type === 'detach-pane' || message.type === 'resize-pane')) {
                    frames.push({ t: Date.now(), type: message.type, cols: message.cols ?? null, rows: message.rows ?? null });
                    return;
                }
                const payload = message.type === 'command' ? message.payload : null;
                if (payload !== null && typeof payload?.command === 'string' && payload.command.startsWith('transcript-') && payload.pane_id === paneID) {
                    frames.push({ t: Date.now(), type: payload.command, before: payload.before ?? null, part: payload.part ?? null });
                }
            } catch {
                // a frame that is not one of ours
            }
        });
        return {
            frames,
            since: (mark, type) => frames.filter((frame) => frame.t >= mark && (type === undefined || frame.type === type)),
            async stop() {
                off();
                await view.send('Network.disable').catch(() => {});
            }
        };
    }

    /** Wait for the Mac client to be told this grid (a replay states the PTY's size). */
    const macGridIs = async (mac, cols, rows, ms = 6000) => {
        const deadline = Date.now() + ms;
        for (;;) {
            const grid = mac.grid();
            if (grid !== null && grid.cols === cols && grid.rows === rows) return true;
            if (Date.now() > deadline) return false;
            await sleep(100);
        }
    };
    const macGridLeaves = async (mac, cols, rows, ms = 6000) => {
        const deadline = Date.now() + ms;
        for (;;) {
            const grid = mac.grid();
            if (grid !== null && (grid.cols !== cols || grid.rows !== rows)) return grid;
            if (Date.now() > deadline) return null;
            await sleep(100);
        }
    };

    /** Open the phone on the step's pane, in Chat. */
    async function openPhoneOn(view, paneID) {
        await focusPaneBody(view, paneID);
        await emulatePhone(view);
        await view.waitFor(`document.querySelector('[data-testid="phone-shell"]') !== null`, { timeoutMs: 10_000, label: 'the phone shell' });
        await view.waitFor(`document.querySelector('[data-testid="phone-session-chat-view"][data-pane-id="${paneID}"] [data-testid="phone-chat-view"][data-chat-status="ready"]') !== null`, {
            timeoutMs: 15_000,
            label: 'the pane in Chat, its window read'
        });
    }

    /** Append records to the file, as the agent writes them. */
    const append = (file, lines) => fs.appendFileSync(file, `${lines.join('\n')}\n`);

    /**
     * Every turn's Worked row on screen, in order: its key, its kind (`fold`, or the quiet
     * `duration` line, which is also the newest finished turn's summary), whether it is a button,
     * has `aria-expanded` or a chevron, the words it shows and the words a screen reader hears
     * instead (the quiet line's `.sr-only`, "Worked 52 seconds, 6 steps").
     */
    const readWorkedRows = async (view) =>
        JSON.parse(
            String(
                await view.eval(
                    `JSON.stringify(Array.from(document.querySelectorAll('[data-testid="phone-chat-list"] [data-row-key^="worked:"]')).map((row) => {
                        const shown = row.cloneNode(true);
                        for (const hidden of Array.from(shown.querySelectorAll('.sr-only'))) hidden.remove();
                        return {
                            key: row.getAttribute('data-row-key'),
                            kind: row.getAttribute('data-row-kind'),
                            button: row.querySelector('button, [role="button"]') !== null,
                            expandable: row.querySelector('[aria-expanded]') !== null,
                            chevron: row.querySelector('[data-glyph^="chevron"], svg') !== null,
                            open: row.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded') ?? null,
                            text: (shown.textContent ?? '').trim(),
                            spoken: row.querySelector('.sr-only')?.textContent ?? null
                        };
                    }))`
                )
            )
        );

    /**
     * The step rows of the turn that ends in the Worked row `workedKey` (its tool and thinking rows
     * on screen, between its prompt and that row), each with its glyph, its height and its words, and
     * whether it is a file card: what must not change when either of the turn's handles opens or
     * closes its fold (the owner's report of 2026-12-05, "tapping the 'worked 15s' makes all the
     * icons above the messages change").
     */
    const readSteps = async (view, workedKey) =>
        JSON.parse(
            String(
                await view.eval(
                    `(() => {
                        const rows = Array.from(document.querySelectorAll('[data-testid="phone-chat-list"] [data-row-key]'));
                        const end = rows.findIndex((row) => row.getAttribute('data-row-key') === ${JSON.stringify(workedKey)});
                        let start = end;
                        while (start > 0 && rows[start].getAttribute('data-row-kind') !== 'prompt') start -= 1;
                        const steps = end < 0 ? [] : rows.slice(start, end).filter((row) => ['tool', 'thinking'].includes(row.getAttribute('data-row-kind') ?? ''));
                        return JSON.stringify(steps.map((row) => ({
                            key: row.getAttribute('data-row-key'),
                            glyph: row.querySelector('[data-glyph]')?.getAttribute('data-glyph') ?? null,
                            height: Math.round(row.getBoundingClientRect().height * 10) / 10,
                            text: (row.textContent ?? '').trim(),
                            card: row.querySelector('[data-chat-part="file-card"]') !== null
                        })));
                    })()`
                )
            )
        );

    /**
     * The steps that showed before a fold moved, as they are after: each still there, in the same
     * order among them, with the same glyph and words, within half a pixel of its height, and none a
     * card. Null when they are; else what differs, in words.
     */
    const stepsChanged = (before, after) => {
        const kept = after.filter((step) => before.some((was) => was.key === step.key));
        if (kept.length !== before.length) return `${String(before.length - kept.length)} of ${String(before.length)} gone`;
        for (const [index, was] of before.entries()) {
            const now = kept[index];
            if (now.key !== was.key) return `order: ${String(now.key)} where ${String(was.key)} was`;
            if (now.glyph !== was.glyph) return `${String(was.key)}: glyph ${String(was.glyph)} became ${String(now.glyph)}`;
            if (now.text !== was.text) return `${String(was.key)}: "${was.text}" became "${now.text}"`;
            if (Math.abs(now.height - was.height) > 0.5) return `${String(was.key)}: ${String(was.height)} px became ${String(now.height)} px`;
        }
        const card = after.find((step) => step.card);
        return card === undefined ? null : `${String(card.key)} is a card`;
    };

    /**
     * Tap a fold, by its row key, as a person does, and measure its row's screen top on every
     * frame from just before the tap until well after it settles (§5.3: the row you tap never
     * moves). `worst` is the furthest it was from where it started on any frame; `moved` is
     * where it ended up. A frame without the row (it went, or was drawn elsewhere and not yet
     * back) counts as `missing`.
     */
    async function tapFoldMeasured(view, key, label) {
        const row = `[data-testid="phone-chat-list"] [data-row-key=${JSON.stringify(key)}]`;
        const button = `${row} button[data-chat-part="fold"]`;
        await view.eval(`document.querySelector(${JSON.stringify(row)})?.scrollIntoView({ block: 'center' })`);
        await sleep(250);
        await view.eval(
            `(() => {
                const top = () => { const el = document.querySelector(${JSON.stringify(row)}); return el === null ? null : el.getBoundingClientRect().top; };
                const list = document.querySelector('[data-testid="phone-chat-list"]');
                const probe = { before: top(), samples: [], trace: [], done: false };
                // Every frame's top, and each change of where the row, the scroll and the list's height stood.
                const tick = (now) => {
                    if (probe.done) return;
                    const at = top();
                    probe.samples.push(at);
                    const state = [at === null ? null : Math.round(at * 10) / 10, Math.round(list.scrollTop * 10) / 10, list.scrollHeight];
                    const last = probe.trace.at(-1);
                    if (last === undefined || last[1] !== state[0] || last[2] !== state[1] || last[3] !== state[2]) probe.trace.push([Math.round(now), ...state]);
                    requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
                window.__kelpiFoldProbe = probe;
                return true;
            })()`
        );
        const was = String(await view.eval(`document.querySelector(${JSON.stringify(button)})?.getAttribute('aria-expanded') ?? ''`));
        await view.tap(button);
        const want = was === 'true' ? 'false' : 'true';
        const flipped = await view
            .waitFor(`document.querySelector(${JSON.stringify(button)})?.getAttribute('aria-expanded') === ${JSON.stringify(want)}`, { timeoutMs: 5000, label })
            .then(() => true, () => false);
        await sleep(900);
        const probe = JSON.parse(
            String(
                await view.eval(
                    `(() => {
                        const probe = window.__kelpiFoldProbe;
                        probe.done = true;
                        delete window.__kelpiFoldProbe;
                        const el = document.querySelector(${JSON.stringify(row)});
                        const seen = probe.samples.filter((top) => top !== null);
                        return JSON.stringify({
                            before: probe.before,
                            after: el === null ? null : el.getBoundingClientRect().top,
                            frames: probe.samples.length,
                            missing: probe.samples.length - seen.length,
                            worst: probe.before === null ? null : seen.reduce((most, top) => Math.max(most, Math.abs(top - probe.before)), 0),
                            trace: probe.trace.slice(0, 40)
                        });
                    })()`
                )
            )
        );
        const moved = probe.before === null || probe.after === null ? null : Math.round(Math.abs(probe.after - probe.before) * 100) / 100;
        const worst = probe.worst === null ? null : Math.round(probe.worst * 100) / 100;
        return { label, opened: want === 'true', flipped, before: probe.before, after: probe.after, moved, worst, frames: probe.frames, missing: probe.missing, trace: probe.trace };
    }

    /**
     * `tapFoldMeasured` for a part of a row that holds its own place (`data-hold-key`, a "Files
     * changed" toggle): tap it, and measure ITS screen top on every frame, as the fold's row is.
     */
    async function tapPartMeasured(view, holdKey, label) {
        const part = `[data-testid="phone-chat-list"] [data-hold-key=${JSON.stringify(holdKey)}]`;
        await view.eval(`document.querySelector(${JSON.stringify(part)})?.scrollIntoView({ block: 'center' })`);
        await sleep(250);
        await view.eval(
            `(() => {
                const top = () => { const el = document.querySelector(${JSON.stringify(part)}); return el === null ? null : el.getBoundingClientRect().top; };
                const probe = { before: top(), samples: [], done: false };
                const tick = () => {
                    if (probe.done) return;
                    probe.samples.push(top());
                    requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
                window.__kelpiPartProbe = probe;
                return true;
            })()`
        );
        const was = String(await view.eval(`document.querySelector(${JSON.stringify(part)})?.getAttribute('aria-expanded') ?? ''`));
        await view.tap(part);
        const want = was === 'true' ? 'false' : 'true';
        const flipped = await view
            .waitFor(`document.querySelector(${JSON.stringify(part)})?.getAttribute('aria-expanded') === ${JSON.stringify(want)}`, { timeoutMs: 5000, label })
            .then(() => true, () => false);
        await sleep(900);
        const probe = JSON.parse(
            String(
                await view.eval(
                    `(() => {
                        const probe = window.__kelpiPartProbe;
                        probe.done = true;
                        delete window.__kelpiPartProbe;
                        const el = document.querySelector(${JSON.stringify(part)});
                        const seen = probe.samples.filter((top) => top !== null);
                        return JSON.stringify({
                            before: probe.before,
                            after: el === null ? null : el.getBoundingClientRect().top,
                            frames: probe.samples.length,
                            missing: probe.samples.length - seen.length,
                            worst: probe.before === null ? null : seen.reduce((most, top) => Math.max(most, Math.abs(top - probe.before)), 0)
                        });
                    })()`
                )
            )
        );
        const moved = probe.before === null || probe.after === null ? null : Math.round(Math.abs(probe.after - probe.before) * 100) / 100;
        const worst = probe.worst === null ? null : Math.round(probe.worst * 100) / 100;
        return { label, opened: want === 'true', flipped, before: probe.before, after: probe.after, moved, worst, frames: probe.frames, missing: probe.missing };
    }

    /** A tap that kept its row in place: it flipped, and on no frame was the row gone or more than 1 px away. */
    const heldInPlace = (tap) => tap.flipped && tap.missing === 0 && tap.moved !== null && tap.moved <= 1 && tap.worst !== null && tap.worst <= 1;
    const tapWords = (tap) => `${tap.opened ? 'open' : 'close'}: moved ${String(tap.moved)} px, worst ${String(tap.worst)} px over ${String(tap.frames)} frames (missing ${String(tap.missing)}, flipped ${String(tap.flipped)})`;

    return [
        /**
         * The Chat place end to end against the real daemon (§5.1 to §5.3, C1, C6).
         */
        {
            id: 'phone-chat',
            expect:
                'An agent pane whose hooks named its transcript opens on the phone in CHAT (C1), with the header saying the agent and the transcript\'s title ("Claude · Round grazing days down") and the toggle on Chat. The window renders the newest turns; the pasted picture is a thumbnail loaded through `/transcript-assets/c/<credential>/…?size=thumb` (never the token); paging back loads the earlier turns down to "Start of the conversation" without moving the reader; a command\'s row opens on its first lines and Show all fetches the whole output with `transcript-item`; the agent\'s appends arrive live; a tap on the picture opens the image viewer with the full picture, and Back closes it into Chat. A turn that did no steps ends in a quiet "Worked 6s" line, not a fold, and nothing says "0 steps". The finished newest turn ends in its summary, "Worked 52s · 6 steps", the same kind of quiet line: not a button, no chevron, no aria-expanded, heard as "Worked 52 seconds, 6 steps", and a tap on it opens and moves nothing (the owner\'s report: a tap on it opened steps far above it, off screen). "3 earlier steps" is the newest turn\'s only fold: it alone opens and closes the turn in place, its row moving 1 px or less on every frame, and opened it draws each of its six steps once right under it and says only "3 earlier steps", while the summary stays the same line. An earlier turn\'s Worked fold, under its prompt, still opens and closes in place. Every step row that showed before the fold is tapped keeps its glyph (a Read its file\'s kind), its height and its words after the fold opens and after it closes again, and none is ever a file card (the owner\'s report: opening Worked turned the steps above it into cards). A SYNTHETIC turn that merged 60 files through Bash (its `bashEditDiff`) and made three edits ends in a "Files changed" strip of three chips with their real lines (PLAN.md +14, grazing.js +3 −1, rotation.md new), no "+0" anywhere, and the 60 as one quieter chip, last, "60 files changed by commands", whose tap lists them in place and closes again, the chip moving 1 px or less on every frame. C6: while Chat shows the phone sends NO attach-pane and NO resize for the pane and the Mac\'s 150x40 grid holds; Terminal attaches it; after the phone takes size control the PTY is the phone\'s; and going back to Chat detaches it and puts the pane back at the Mac\'s 150x40 at once; once the phone has shown no terminal for the 2 s grace, size control itself is the Mac\'s again (the Mac client\'s last `size-control` names the Mac, so it has no take-back chip; terminal-surface.md §5.1). The choice is remembered per agent kind.',
            async run(recorder) {
                const view = viewOf();
                const fixtures = await loadChatFixtures(sandbox.root, repoRoot);
                const held = await provision(view, 'phone-chat');
                const { paneID } = held;
                let mac = null;
                let frames = null;
                try {
                    // ── the agent's session: four turns, a picture in the third, a long log in the fourth ──
                    const sessionID = '3d6f0a1e-5b2c-4c7d-9e8f-0a1b2c3d4e5f';
                    const cwd = '/work/paddock-map';
                    const c = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-chat', sessionId: sessionID, cwd });
                    const picture = fixtures.paddockPng(900, 600);
                    c.title('Round grazing days down');
                    c.prompt('Sketch the paddock map');
                    c.reply([{ type: 'text', text: 'Sketched the five paddocks.' }]);
                    c.turnDuration(20_000, 1);
                    c.prompt('Mark the water troughs');
                    c.reply([{ type: 'text', text: 'Marked three troughs.' }]);
                    c.turnDuration(15_000, 1);
                    c.prompt('Label each paddock on this map', { images: [picture] });
                    const read = c.reply([
                        { type: 'text', text: 'I will read the grazing code first.' },
                        { type: 'tool_use', name: 'Read', input: { file_path: '/work/paddock-map/src/grazing.js' } }
                    ]);
                    c.results([{ toolId: read.toolIds[0], content: fixtures.outputLines(30, 'grazing'), toolUseResult: fixtures.claudeResults.readText('/work/paddock-map/src/grazing.js', 1, 30, 30) }]);
                    c.reply([{ type: 'text', text: 'Labels added.' }]);
                    c.turnDuration(40_000, 4);
                    c.prompt('Now run the tests');
                    const tests = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run the grazing tests' } }]);
                    c.results([{ toolId: tests.toolIds[0], content: fixtures.outputLines(200, 'test'), toolUseResult: fixtures.claudeResults.bash(fixtures.outputLines(200, 'test')) }]);
                    c.reply([{ type: 'text', text: 'All 200 tests pass.' }]);
                    c.turnDuration(12_000, 2);
                    const file = await startSession(recorder, paneID, sessionID, cwd, c.lines);
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });

                    // ── the Mac: a second client that sizes the pane at 150x40 ─────────────
                    mac = await openMacClient({ base: sandbox.base, runDir: sandbox.runDir, paneID, ...MAC, protocolVersion: WS_PROTOCOL_VERSION });
                    const macSized = await macGridIs(mac, MAC.cols, MAC.rows);
                    recorder.check('the Mac client sizes the pane: the PTY is at its 150x40', macSized, JSON.stringify(mac.grids()));

                    frames = await watchFrames(view, paneID);
                    const opened = Date.now();
                    await openPhoneOn(view, paneID);
                    const first = await readChat(view, paneID);
                    recorder.note(`Chat on open: ${JSON.stringify(first)}`);
                    await recorder.shot(view, 'phone-chat-open');

                    // C1 and the header.
                    recorder.check(
                        'C1: an agent pane with a transcript opens in Chat, the toggle on Chat',
                        first.view === 'chat' && first.chat === true && first.place === 'chat',
                        `view=${first.view} chat=${String(first.chat)} place=${String(first.place)}`
                    );
                    recorder.check('the header says the agent and the transcript\'s title', first.title === 'Claude · Round grazing days down', JSON.stringify(first.title));

                    // The window renders.
                    const rendered = JSON.parse(
                        String(
                            await view.eval(
                                `JSON.stringify(Array.from(document.querySelectorAll('[data-testid="phone-chat-list"] [data-chat-part="prompt"], [data-testid="phone-chat-list"] [data-chat-part="agent-text"]')).map((el) => (el.textContent ?? '').trim().slice(0, 60)))`
                            )
                        )
                    );
                    recorder.note(`prompts and replies on screen: ${JSON.stringify(rendered)}`);
                    recorder.check(
                        'the window renders the newest turns: their prompts and the agent\'s replies',
                        rendered.some((text) => text.includes('Now run the tests')) &&
                            rendered.some((text) => text.includes('All 200 tests pass.')) &&
                            rendered.some((text) => text.includes('Label each paddock on this map')),
                        JSON.stringify(rendered)
                    );

                    // C6: nothing attached, nothing sized, the Mac's grid holds.
                    await sleep(1200);
                    const ptyWhileChat = frames.since(opened).filter((frame) => frame.type === 'attach-pane' || frame.type === 'resize-pane');
                    recorder.check(
                        'C6: while Chat shows, the phone sends no attach-pane and no resize for the pane, and mounts no terminal',
                        ptyWhileChat.length === 0 && first.terminal === null,
                        `pty frames=${JSON.stringify(ptyWhileChat)} terminal=${String(first.terminal)}`
                    );
                    recorder.check('C6: the Mac\'s pane keeps its 150x40 while the phone reads Chat', mac.grid()?.cols === MAC.cols && mac.grid()?.rows === MAC.rows, JSON.stringify(mac.grid()));

                    // The thumbnail, through the route, on the asset credential.
                    const thumb = await view.waitFor(
                        `(() => { const img = document.querySelector('[data-testid="phone-chat-list"] [data-chat-part="prompt"] [data-chat-part="image"] img'); return img !== null && img.complete && img.naturalWidth > 0 ? JSON.stringify({ src: img.getAttribute('src'), w: img.naturalWidth, h: img.naturalHeight }) : ''; })()`,
                        { timeoutMs: 10_000, label: 'the pasted picture\'s thumbnail to load' }
                    ).catch(() => '');
                    const thumbInfo = thumb === '' ? null : JSON.parse(String(thumb));
                    recorder.note(`thumbnail: ${JSON.stringify(thumbInfo)}`);
                    recorder.check(
                        'the pasted picture is a thumbnail loaded through the transcript route, on the asset credential and never the token',
                        thumbInfo !== null &&
                            String(thumbInfo.src).includes('/transcript-assets/c/') &&
                            String(thumbInfo.src).includes('size=thumb') &&
                            !String(thumbInfo.src).includes(mac.token) &&
                            thumbInfo.w > 0 &&
                            thumbInfo.w <= 640,
                        JSON.stringify(thumbInfo)
                    );

                    // Show all: the command's row opens on its first lines; Show all asks transcript-item.
                    const bashRow = `[data-testid="phone-chat-list"] [data-chat-part="tool"][data-tool="shell"] button[aria-expanded]`;
                    await view.eval(`document.querySelector('${bashRow}')?.scrollIntoView({ block: 'center' })`);
                    await sleep(200);
                    await view.tap(bashRow);
                    await view.waitFor(`document.querySelector('[data-testid="phone-chat-list"] [data-chat-part="tool"][data-tool="shell"] [data-chat-part="output"]') !== null`, {
                        timeoutMs: 8000,
                        label: 'the command row opened'
                    });
                    const showAll = `[data-testid="phone-chat-list"] [data-chat-part="tool"][data-tool="shell"] [data-chat-part="output"] > button`;
                    const showAllWords = String(await view.eval(`document.querySelector('${showAll}')?.textContent ?? ''`));
                    const itemMark = Date.now();
                    await view.eval(`document.querySelector('${showAll}')?.scrollIntoView({ block: 'center' })`);
                    await sleep(200);
                    await view.tap(showAll);
                    const all = await view
                        .waitFor(
                            `(() => { const pre = document.querySelector('[data-testid="phone-chat-list"] [data-chat-part="output-all"]'); return pre === null ? '' : String(pre.textContent.split('\\n').filter((line) => line.length > 0).length); })()`,
                            { timeoutMs: 8000, label: 'the whole output' }
                        )
                        .catch(() => '0');
                    const itemFrames = frames.since(itemMark, 'transcript-item');
                    recorder.check(
                        'Show all on a command row fetches the whole output with transcript-item (200 lines past the 12 + 4 preview)',
                        /Show all 200 lines/.test(showAllWords) && Number(all) === 200 && itemFrames.length === 1 && itemFrames[0]?.part === 'output',
                        `button=${JSON.stringify(showAllWords)} lines=${String(all)} frames=${JSON.stringify(itemFrames)}`
                    );
                    await recorder.shot(view, 'phone-chat-show-all');

                    // Paging back, keeping the reader's place.
                    const pageMark = Date.now();
                    const anchorBefore = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const list = document.querySelector('[data-testid="phone-chat-list"]');
                                    list.scrollTop = 0;
                                    const top = list.getBoundingClientRect().top;
                                    const row = Array.from(list.querySelectorAll('[data-row-key]')).find((el) => el.getBoundingClientRect().bottom > top);
                                    return JSON.stringify({ key: row?.getAttribute('data-row-key') ?? '', top: row === undefined ? 0 : row.getBoundingClientRect().top - top });
                                })()`
                            )
                        )
                    );
                    const paged = await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-start"][data-start="start"]') !== null`, { timeoutMs: 10_000, label: 'the start of the conversation' })
                        .then(() => true, () => false);
                    await sleep(300);
                    const anchorAfter = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const list = document.querySelector('[data-testid="phone-chat-list"]');
                                    const row = Array.from(list.querySelectorAll('[data-row-key]')).find((el) => el.getAttribute('data-row-key') === ${JSON.stringify(anchorBefore.key)});
                                    return JSON.stringify({ top: row === undefined ? null : row.getBoundingClientRect().top - list.getBoundingClientRect().top, text: list.textContent.includes('Sketch the paddock map') });
                                })()`
                            )
                        )
                    );
                    // A window shorter than a screen asks for the page before as it opens (§5.3); a
                    // longer one asks when the reader reaches the top. Either is the same request.
                    const pageFrames = frames.since(opened, 'transcript-window').filter((frame) => frame.before !== null);
                    const pagedAfterScroll = frames.since(pageMark, 'transcript-window').some((frame) => frame.before !== null);
                    recorder.note(`paging: before ${JSON.stringify(anchorBefore)} after ${JSON.stringify(anchorAfter)} frames ${JSON.stringify(pageFrames)} (after the scroll: ${String(pagedAfterScroll)})`);
                    recorder.check(
                        'paging back loads the earlier turns (transcript-window with before) down to "Start of the conversation"',
                        paged && anchorAfter.text === true && pageFrames.length >= 1,
                        `start=${String(paged)} earliest=${String(anchorAfter.text)} pages=${String(pageFrames.length)}`
                    );
                    // One check either way, so every run has the same list: the place is measured page
                    // by page in phone-chat-long, and here whenever the page came after the scroll.
                    recorder.check(
                        'an older page arriving above the reader does not move the row they were on',
                        !pagedAfterScroll || (anchorBefore.key !== '' && anchorAfter.top !== null && Math.abs(anchorAfter.top - anchorBefore.top) <= 2),
                        pagedAfterScroll ? `row ${anchorBefore.key}: ${String(anchorBefore.top)} → ${String(anchorAfter.top)}` : 'the page before arrived as the window opened (shorter than a screen)'
                    );

                    // A live append, as the agent writes it.
                    await view.eval(`(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); list.scrollTop = list.scrollHeight; return true; })()`);
                    await sleep(300);
                    let mark = c.lines.length;
                    c.prompt('Round the grazing days down');
                    append(file, c.lines.slice(mark));
                    await hook(paneID, 'start', { session_id: sessionID, transcript_path: file, hook_event_name: 'UserPromptSubmit' });
                    mark = c.lines.length;
                    c.reply([{ type: 'text', text: 'Rounded down: 3.7 days is now 3.' }]);
                    c.turnDuration(6_000, 1);
                    append(file, c.lines.slice(mark));
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });
                    const live = await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-list"]')?.textContent.includes('Rounded down: 3.7 days is now 3.') === true`, { timeoutMs: 10_000, label: 'the live append' })
                        .then(() => true, () => false);
                    recorder.check('the agent\'s appends arrive live, with no reload: its new prompt and reply are on screen', live);
                    await recorder.shot(view, 'phone-chat-live');

                    // The image viewer: the full picture, and Back closes it into Chat.
                    const tile = `[data-testid="phone-chat-list"] [data-chat-part="prompt"] [data-chat-part="image"] button`;
                    await view.eval(`document.querySelector('${tile}')?.scrollIntoView({ block: 'center' })`);
                    await sleep(300);
                    await view.tap(tile);
                    const full = await view
                        .waitFor(
                            `(() => { const img = document.querySelector('[data-testid="phone-chat-lightbox-stage"] img:not([aria-hidden])'); return img !== null && img.complete && img.naturalWidth > 0 && String(img.getAttribute('src')).includes('size=full') ? JSON.stringify({ w: img.naturalWidth, h: img.naturalHeight }) : ''; })()`,
                            { timeoutMs: 10_000, label: 'the full picture in the viewer' }
                        )
                        .catch(() => '');
                    await recorder.shot(view, 'phone-chat-lightbox');
                    recorder.check('a tap on the picture opens the image viewer with the full picture (size=full, 900 px wide)', full !== '' && JSON.parse(String(full)).w === 900, String(full));
                    await view.eval('history.back()');
                    const closed = await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-lightbox"]') === null && document.querySelector('[data-testid="phone-session"]')?.getAttribute('data-session-view') === 'chat'`, {
                            timeoutMs: 8000,
                            label: 'Back to close the viewer'
                        })
                        .then(() => true, () => false);
                    recorder.check('Back closes the image viewer, into Chat', closed);

                    // ── Folds (§2.3, §5.3): a fold with nothing in it is not a fold, and the row you tap never moves ──
                    // The live turn above did no steps: its Worked row is a quiet line, not "0 steps".
                    const quiet = (await readWorkedRows(view)).at(-1) ?? null;
                    const zeroSteps = (await view.eval(`document.querySelector('[data-testid="phone-chat-list"]')?.textContent.includes('0 steps') === true`)) === true;
                    recorder.note(`the newest Worked row after the live turn: ${JSON.stringify(quiet)}`);
                    recorder.check(
                        'a turn that did no steps ends in a quiet "Worked 6s" line: not a button, no chevron, and nothing on screen says "0 steps"',
                        quiet !== null && quiet.kind === 'duration' && quiet.button === false && !quiet.expandable && !quiet.chevron && quiet.text === 'Worked 6s' && !zeroSteps,
                        `row=${JSON.stringify(quiet)} "0 steps" on screen=${String(zeroSteps)}`
                    );

                    // A turn with steps to hide: six, so three are under "3 earlier steps".
                    mark = c.lines.length;
                    c.prompt('Check every paddock file');
                    append(file, c.lines.slice(mark));
                    await hook(paneID, 'start', { session_id: sessionID, transcript_path: file, hook_event_name: 'UserPromptSubmit' });
                    mark = c.lines.length;
                    for (const [index, name] of ['north', 'river', 'gate', 'hill'].entries()) {
                        const filePath = `/work/paddock-map/data/${name}.json`;
                        const blocks = [{ type: 'tool_use', name: 'Read', input: { file_path: filePath } }];
                        const readCall = c.reply(index === 0 ? [{ type: 'text', text: 'I will check each paddock file.' }, ...blocks] : blocks);
                        c.results([{ toolId: readCall.toolIds[0], content: fixtures.outputLines(8, name), toolUseResult: fixtures.claudeResults.readText(filePath, 1, 8, 8) }]);
                    }
                    const search = c.reply([{ type: 'tool_use', name: 'Grep', input: { pattern: 'restDays', path: '/work/paddock-map/src' } }]);
                    c.results([{ toolId: search.toolIds[0], content: 'src/grazing.js\nsrc/rotation.js' }]);
                    const checkRun = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm run check', description: 'Check the paddock data' } }]);
                    c.results([{ toolId: checkRun.toolIds[0], content: 'ok', toolUseResult: fixtures.claudeResults.bash('ok\n') }]);
                    c.reply([{ type: 'text', text: 'Every paddock file checks out.' }]);
                    c.turnDuration(52_000, 14);
                    append(file, c.lines.slice(mark));
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });
                    await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-list"]')?.textContent.includes('Every paddock file checks out.') === true`, { timeoutMs: 10_000, label: 'the six-step turn' })
                        .catch(() => {});
                    await view.eval(`(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); list.scrollTop = list.scrollHeight; return true; })()`);
                    await sleep(500);
                    const worked = await readWorkedRows(view);
                    recorder.note(`Worked rows: ${JSON.stringify(worked)}`);
                    // The newest turn's row under its key is its summary; the earlier turns' are folds.
                    const newest = worked.at(-1) ?? null;
                    const earlierWorked = worked.filter((row) => row.kind === 'fold' && row.key !== newest?.key).at(-1) ?? null;
                    recorder.check(
                        'the finished newest turn ends in its summary "Worked 52s · 6 steps": a quiet line, not a button, no chevron, no aria-expanded, heard as "Worked 52 seconds, 6 steps"',
                        newest !== null &&
                            newest.kind === 'duration' &&
                            !newest.button &&
                            !newest.expandable &&
                            !newest.chevron &&
                            newest.text === 'Worked 52s · 6 steps' &&
                            newest.spoken === 'Worked 52 seconds, 6 steps',
                        JSON.stringify(newest)
                    );
                    // A tap on the summary opens nothing and moves nothing.
                    const rowKeys = async () => JSON.parse(String(await view.eval(`JSON.stringify(Array.from(document.querySelectorAll('[data-testid="phone-chat-list"] [data-row-key]')).map((row) => row.getAttribute('data-row-key')))`)));
                    const summaryLine = `[data-testid="phone-chat-list"] [data-row-key=${JSON.stringify(newest?.key ?? '')}] [data-chat-part="duration"]`;
                    const summaryTop = async () => Number(await view.eval(`document.querySelector(${JSON.stringify(summaryLine)})?.getBoundingClientRect().top ?? -1`));
                    const earlierFold = '[data-testid="phone-chat-list"] [data-row-key^="earlier:"] button[data-chat-part="fold"]';
                    await view.eval(`document.querySelector(${JSON.stringify(summaryLine)})?.scrollIntoView({ block: 'center' })`);
                    await sleep(250);
                    const summaryTap = { keysBefore: await rowKeys(), topBefore: await summaryTop(), tapped: false, keysAfter: [], topAfter: -1, earlierAfter: '' };
                    if (newest !== null) {
                        await view.tap(summaryLine);
                        summaryTap.tapped = true;
                    }
                    await sleep(500);
                    summaryTap.keysAfter = await rowKeys();
                    summaryTap.topAfter = await summaryTop();
                    summaryTap.earlierAfter = String(await view.eval(`document.querySelector(${JSON.stringify(earlierFold)})?.getAttribute('aria-expanded') ?? ''`));
                    recorder.check(
                        'a tap on the newest turn\'s summary opens nothing and moves nothing: the same rows, the line where it was, and "3 earlier steps" still closed',
                        summaryTap.tapped &&
                            JSON.stringify(summaryTap.keysAfter) === JSON.stringify(summaryTap.keysBefore) &&
                            summaryTap.topBefore >= 0 &&
                            Math.abs(summaryTap.topAfter - summaryTap.topBefore) <= 1 &&
                            summaryTap.earlierAfter === 'false',
                        `rows ${String(summaryTap.keysBefore.length)} then ${String(summaryTap.keysAfter.length)}, top ${String(summaryTap.topBefore)} then ${String(summaryTap.topAfter)}, "3 earlier steps" aria-expanded ${summaryTap.earlierAfter}`
                    );
                    // "3 earlier steps", the newest turn's only fold, alone opens and closes it.
                    const earlierSteps = String(await view.eval(`document.querySelector('[data-testid="phone-chat-list"] [data-row-key^="earlier:"]')?.getAttribute('data-row-key') ?? ''`));
                    const summaryNow = async () => (await readWorkedRows(view)).find((row) => row.key === newest?.key) ?? null;
                    const stepsClosed = newest === null ? [] : await readSteps(view, newest.key);
                    const stepsOpen = earlierSteps === '' ? null : await tapFoldMeasured(view, earlierSteps, '"3 earlier steps" to open');
                    const stepsEarlierOpen = newest === null ? [] : await readSteps(view, newest.key);
                    const summaryOpen = await summaryNow();
                    const openedTurn = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const rows = Array.from(document.querySelectorAll('[data-testid="phone-chat-list"] [data-row-key]'));
                                    const keys = rows.map((row) => row.getAttribute('data-row-key'));
                                    const end = keys.indexOf(${JSON.stringify(newest?.key ?? '')});
                                    let start = end;
                                    while (start > 0 && rows[start].getAttribute('data-row-kind') !== 'prompt') start -= 1;
                                    const kinds = end < 0 ? [] : rows.slice(start, end + 1).map((row) => row.getAttribute('data-row-kind'));
                                    const head = rows.find((row) => (row.getAttribute('data-row-key') ?? '').startsWith('earlier:'))?.querySelector('button[data-chat-part="fold"]') ?? null;
                                    return JSON.stringify({
                                        kinds,
                                        unique: new Set(keys).size === keys.length,
                                        earlier: head !== null,
                                        earlierOpen: head?.getAttribute('aria-expanded') ?? null,
                                        earlierText: (head?.textContent ?? '').trim()
                                    });
                                })()`
                            )
                        )
                    );
                    await recorder.shot(view, 'phone-chat-earlier-steps-open');
                    const stepsClose = earlierSteps === '' ? null : await tapFoldMeasured(view, earlierSteps, '"3 earlier steps" to close');
                    const stepsEarlierClosed = newest === null ? [] : await readSteps(view, newest.key);
                    const summaryClosed = await summaryNow();
                    recorder.note(`"3 earlier steps": ${stepsOpen === null ? 'none' : tapWords(stepsOpen)}; ${stepsClose === null ? 'none' : tapWords(stepsClose)}; opened rows ${JSON.stringify(openedTurn)}`);
                    recorder.note(`the newest turn's steps on screen, closed: ${JSON.stringify(stepsClosed.map(({ key, glyph, height }) => ({ key, glyph, height })))}`);
                    const earlierOpenChange = stepsChanged(stepsClosed, stepsEarlierOpen);
                    const earlierCloseChange = stepsChanged(stepsClosed, stepsEarlierClosed);
                    recorder.check(
                        'every step row that showed keeps its glyph, its height and its words when "3 earlier steps" opens, and again when it closes; none is a card, and a Read shows its file\'s kind',
                        stepsClosed.length === 3 &&
                            stepsClosed.filter((step) => step.glyph === 'code').length === 1 &&
                            earlierOpenChange === null &&
                            earlierCloseChange === null &&
                            stepsEarlierOpen.length === 6 &&
                            JSON.stringify(stepsEarlierClosed) === JSON.stringify(stepsClosed),
                        `closed ${String(stepsClosed.length)} [${stepsClosed.map((step) => `${String(step.glyph)} ${String(step.height)}px`).join(', ')}], opened ${String(stepsEarlierOpen.length)}: ${earlierOpenChange ?? 'unchanged'}; closed again ${String(stepsEarlierClosed.length)}: ${earlierCloseChange ?? 'unchanged'}`
                    );
                    recorder.check(
                        '"3 earlier steps" alone opens and closes the newest turn in place: its row, the one tapped, moves 1 px or less on every frame, both ways',
                        stepsOpen !== null && stepsClose !== null && heldInPlace(stepsOpen) && heldInPlace(stepsClose),
                        stepsOpen === null || stepsClose === null ? `no "earlier steps" fold: ${JSON.stringify(worked)}` : `${tapWords(stepsOpen)}; ${tapWords(stepsClose)}`
                    );
                    recorder.check(
                        'opened, the newest turn draws its six steps under "3 earlier steps", each once, and it says only "3 earlier steps"; its summary at the end is the same quiet line, open and closed, still not a button',
                        openedTurn.kinds.filter((kind) => kind === 'tool').length === 6 &&
                            openedTurn.kinds.at(-1) === 'duration' &&
                            openedTurn.kinds[1] === 'fold' &&
                            openedTurn.unique &&
                            openedTurn.earlier &&
                            openedTurn.earlierOpen === 'true' &&
                            openedTurn.earlierText === '3 earlier steps' &&
                            JSON.stringify(summaryOpen) === JSON.stringify(newest) &&
                            JSON.stringify(summaryClosed) === JSON.stringify(newest),
                        JSON.stringify({ openedTurn, summaryOpen, summaryClosed })
                    );
                    const earlierOpen = earlierWorked === null ? null : await tapFoldMeasured(view, earlierWorked.key, 'an earlier turn\'s Worked fold to open');
                    await recorder.shot(view, 'phone-chat-earlier-open');
                    const earlierClose = earlierWorked === null ? null : await tapFoldMeasured(view, earlierWorked.key, 'an earlier turn\'s Worked fold to close');
                    recorder.note(`earlier Worked fold (${String(earlierWorked?.text)}): ${earlierOpen === null ? 'none' : tapWords(earlierOpen)}; ${earlierClose === null ? 'none' : tapWords(earlierClose)}`);
                    recorder.check(
                        'an earlier turn\'s Worked fold ("Now run the tests", its long output open inside) is still a toggle under its prompt, and opens and closes in place: its row moves 1 px or less on every frame',
                        earlierWorked !== null &&
                            earlierWorked.button &&
                            earlierWorked.expandable &&
                            earlierOpen !== null &&
                            earlierClose !== null &&
                            heldInPlace(earlierOpen) &&
                            heldInPlace(earlierClose),
                        earlierOpen === null || earlierClose === null ? `no earlier fold: ${JSON.stringify(worked)}` : `${tapWords(earlierOpen)}; ${tapWords(earlierClose)}`
                    );
                    recorder.artifact(
                        'phone-chat-folds.json',
                        JSON.stringify({ quiet, worked, summaryTap, openedTurn, summaryOpen, summaryClosed, stepsClosed, stepsEarlierOpen, stepsEarlierClosed, stepsOpen, stepsClose, earlierOpen, earlierClose }, null, 2)
                    );

                    // ── "Files changed" (the owner's report): a `git merge` through Bash changed 60 files, and three edits ──
                    // SYNTHETIC: the merge's bashEditDiff names 60 invented paths, the first five with hunks.
                    mark = c.lines.length;
                    c.prompt('Merge the rotation branch, then fix the plan and the grazing maths');
                    append(file, c.lines.slice(mark));
                    await hook(paneID, 'start', { session_id: sessionID, transcript_path: file, hook_event_name: 'UserPromptSubmit' });
                    mark = c.lines.length;
                    const mergeFolders = ['src/paddocks', 'src/mobs', 'src/rotation', 'docs/plans', 'test/grazing', 'web/map'];
                    const mergeNames = ['north', 'river', 'gate', 'hill', 'creek', 'ridge', 'flat', 'dam', 'spring', 'oak'];
                    const merged = Array.from({ length: 60 }, (_, index) => {
                        const folder = mergeFolders[index % mergeFolders.length];
                        return `/work/paddock-map/${folder}/${mergeNames[Math.floor(index / mergeFolders.length)]}.${folder.startsWith('docs') ? 'md' : 'js'}`;
                    });
                    const mergeRun = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'git merge rotation-2', description: 'Merge the rotation branch' } }]);
                    c.results([{ toolId: mergeRun.toolIds[0], content: 'Merge made by the ort strategy.', toolUseResult: fixtures.claudeResults.bashChanged('Merge made by the ort strategy.\n', merged, { created: [merged[1]] }) }]);
                    const planPath = '/work/paddock-map/PLAN.md';
                    const grazingPath = '/work/paddock-map/src/grazing.js';
                    const rotationPath = '/work/paddock-map/docs/rotation.md';
                    const stripHunk = (start, minus, plus) => ({ oldStart: start, oldLines: minus.length + 1, newStart: start, newLines: plus.length + 1, lines: [' // paddock', ...minus.map((line) => `-${line}`), ...plus.map((line) => `+${line}`)] });
                    const stripEdits = c.reply([
                        { type: 'text', text: 'Merged. Now the plan and the grazing maths.' },
                        { type: 'tool_use', name: 'Edit', input: { file_path: planPath, old_string: 'a', new_string: 'b' } },
                        { type: 'tool_use', name: 'Edit', input: { file_path: grazingPath, old_string: 'c', new_string: 'd' } },
                        { type: 'tool_use', name: 'Write', input: { file_path: rotationPath, content: '# Rotation\n\nNorth, then River.\n' } }
                    ]);
                    c.results([
                        { toolId: stripEdits.toolIds[0], content: 'ok', toolUseResult: fixtures.claudeResults.edit(planPath, 'a', 'b', [stripHunk(3, [], Array.from({ length: 14 }, (_, step) => `- step ${step + 1}`))]) },
                        { toolId: stripEdits.toolIds[1], content: 'ok', toolUseResult: fixtures.claudeResults.edit(grazingPath, 'c', 'd', [stripHunk(40, ['return days;'], ['const whole = Math.floor(days);', 'if (whole < 0) return 0;', 'return whole;'])]) },
                        { toolId: stripEdits.toolIds[2], content: 'ok', toolUseResult: fixtures.claudeResults.writeCreate(rotationPath, '# Rotation\n\nNorth, then River.\n') }
                    ]);
                    c.reply([{ type: 'text', text: 'Merged rotation-2 and fixed the plan and the grazing maths.' }]);
                    c.turnDuration(3_120_000, 13);
                    append(file, c.lines.slice(mark));
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });
                    await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-list"]')?.textContent.includes('Merged rotation-2 and fixed the plan') === true`, { timeoutMs: 10_000, label: 'the merge turn' })
                        .catch(() => {});
                    await view.eval(`(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); list.scrollTop = list.scrollHeight; return true; })()`);
                    await sleep(500);
                    const readStrip = async () =>
                        JSON.parse(
                            String(
                                await view.eval(
                                    `(() => {
                                        const strips = Array.from(document.querySelectorAll('[data-testid="phone-chat-list"] [data-chat-part="files"]'));
                                        const strip = strips.at(-1);
                                        if (strip === undefined) return JSON.stringify(null);
                                        const buttons = Array.from(strip.querySelectorAll('button'));
                                        const commands = strip.querySelector('[data-chat-part="files-commands"]');
                                        return JSON.stringify({
                                            chips: Array.from(strip.querySelectorAll('[data-chat-part="file-chip"]')).map((chip) => chip.textContent.trim()),
                                            more: strip.querySelector('[data-chat-part="files-more"]')?.textContent ?? null,
                                            commands: commands === null ? null : { text: commands.textContent.trim(), expanded: commands.getAttribute('aria-expanded'), last: buttons.filter((b) => b.closest('[data-chat-part="command-files"]') === null).at(-1) === commands, dashed: getComputedStyle(commands.firstElementChild).borderTopStyle, hold: commands.getAttribute('data-hold-key') },
                                            listed: strip.querySelectorAll('[data-chat-part="command-file"]').length,
                                            zero: strip.textContent.includes('+0'),
                                            text: strip.textContent.slice(0, 400)
                                        });
                                    })()`
                                )
                            )
                        );
                    const stripShape = await readStrip();
                    recorder.note(`the merge turn's strip: ${JSON.stringify(stripShape)}`);
                    await recorder.shot(view, 'phone-chat-files-strip');
                    recorder.check(
                        'a turn that merged 60 files through Bash and made three edits shows three chips with their real lines (PLAN.md +14, grazing.js +3 −1, rotation.md new), and no "+0" anywhere in its strip',
                        stripShape !== null && JSON.stringify(stripShape.chips) === JSON.stringify(['PLAN.md+14', 'grazing.js+3 −1', 'rotation.mdnew']) && stripShape.zero === false && stripShape.more === null,
                        JSON.stringify(stripShape)
                    );
                    recorder.check(
                        'the merge\'s 60 files are one quieter chip, last: "60 files changed by commands", dashed and closed, with none of its files drawn as chips',
                        stripShape?.commands?.text === '60 files changed by commands' && stripShape.commands.expanded === 'false' && stripShape.commands.last === true && stripShape.commands.dashed === 'dashed' && stripShape.listed === 0,
                        JSON.stringify(stripShape?.commands ?? null)
                    );
                    const commandsHold = stripShape?.commands?.hold ?? '';
                    const listOpen = commandsHold === '' ? null : await tapPartMeasured(view, commandsHold, 'the commands chip to open its list');
                    const stripOpened = await readStrip();
                    await recorder.shot(view, 'phone-chat-files-strip-open');
                    const listClose = commandsHold === '' ? null : await tapPartMeasured(view, commandsHold, 'the commands chip to close its list');
                    const stripClosed = await readStrip();
                    recorder.note(`the commands chip: ${listOpen === null ? 'none' : tapWords(listOpen)}; ${listClose === null ? 'none' : tapWords(listClose)}; listed open ${String(stripOpened?.listed)}, closed ${String(stripClosed?.listed)}`);
                    recorder.check(
                        'a tap on the commands chip lists its 60 files in place and a second tap closes the list, the chip moving 1 px or less on every frame, both ways',
                        listOpen !== null && listClose !== null && heldInPlace(listOpen) && heldInPlace(listClose) && stripOpened?.listed === 60 && stripClosed?.listed === 0,
                        listOpen === null || listClose === null ? 'no commands chip' : `${tapWords(listOpen)}; ${tapWords(listClose)}; listed ${String(stripOpened?.listed)} then ${String(stripClosed?.listed)}`
                    );
                    recorder.artifact('phone-chat-files-strip.json', JSON.stringify({ stripShape, listOpen, listClose, stripOpened, stripClosed }, null, 2));

                    // C6, both ways: Terminal attaches; the phone sizes it; Chat gives the Mac its grid back.
                    const terminalMark = Date.now();
                    await view.tap('[data-testid="phone-place-terminal"]');
                    await view.waitFor(`document.querySelector('[data-pane-id="${paneID}"][data-terminal-status="live"]') !== null`, { timeoutMs: 15_000, label: 'the terminal, live' });
                    const inTerminal = await readChat(view, paneID);
                    const attached = frames.since(terminalMark, 'attach-pane');
                    const memoryTerminal = await view.eval(`localStorage.getItem(${JSON.stringify(AGENT_VIEW_KEY)})`);
                    recorder.check(
                        'the toggle to Terminal shows the terminal and attaches the pane (one attach-pane), and is remembered for Claude',
                        inTerminal.view === 'terminal' && attached.length === 1 && String(memoryTerminal).includes('"claude":"terminal"'),
                        `view=${inTerminal.view} attaches=${JSON.stringify(attached)} memory=${String(memoryTerminal)}`
                    );
                    await view.tap('[data-testid="phone-more"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-menu-take-size-control"]') !== null`, { timeoutMs: 8000, label: 'Take size control in the pane\'s actions' });
                    await view.tap('[data-testid="phone-menu-take-size-control"]');
                    const phoneGrid = await macGridLeaves(mac, MAC.cols, MAC.rows);
                    recorder.note(`the PTY after the phone took size control: ${JSON.stringify(phoneGrid)}`);
                    recorder.check('in Terminal the phone can size the pane: after Take size control the PTY is the phone\'s grid, not the Mac\'s', phoneGrid !== null && phoneGrid.cols < MAC.cols, JSON.stringify(phoneGrid));
                    await recorder.shot(view, 'phone-chat-terminal');

                    // The Mac's chip state while the phone sizes the pane: someone else owns.
                    const ownerInTerminal = mac.sizeOwner();
                    const backMark = Date.now();
                    await view.tap('[data-testid="phone-place-chat"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-session"]')?.getAttribute('data-session-view') === 'chat'`, { timeoutMs: 8000, label: 'Chat again' });
                    const returned = await macGridIs(mac, MAC.cols, MAC.rows);
                    await sleep(800);
                    const detached = frames.since(backMark, 'detach-pane');
                    const reattached = frames.since(backMark).filter((frame) => frame.type === 'attach-pane' || frame.type === 'resize-pane');
                    const memoryChat = await view.eval(`localStorage.getItem(${JSON.stringify(AGENT_VIEW_KEY)})`);
                    const back = await readChat(view, paneID);
                    recorder.check(
                        'the toggle back to Chat detaches the pane (one detach-pane, then nothing attached or sized) and is remembered',
                        back.view === 'chat' && detached.length === 1 && reattached.length === 0 && back.terminal === null && String(memoryChat).includes('"claude":"chat"'),
                        `view=${back.view} detaches=${detached.length} after=${JSON.stringify(reattached)} terminal=${String(back.terminal)} memory=${String(memoryChat)}`
                    );
                    recorder.check(
                        'C6: going back to Chat puts the pane back at the Mac\'s 150x40 at once, with no take-back on the Mac',
                        returned,
                        JSON.stringify(mac.grids().slice(-4))
                    );
                    // §5.1: the phone in Chat renders no terminal, so after the grace size control
                    // itself returns to the Mac: its last size-control names the Mac, which is the
                    // state in which the Mac draws no take-back chip.
                    const ownerDeadline = backMark + SIZE_RELEASE_GRACE_MS + 6000;
                    while (mac.sizeOwner() !== mac.clientID() && Date.now() < ownerDeadline) await sleep(100);
                    const sizeOwnerBack = mac.clientID() !== null && mac.sizeOwner() === mac.clientID();
                    recorder.note(`size control in Terminal: ${String(ownerInTerminal)}; after Chat: ${String(mac.sizeOwner())} (Mac ${String(mac.clientID())}), ${String(Date.now() - backMark)} ms after the toggle`);
                    recorder.check(
                        'back in Chat with no terminal shown, size control returns to the Mac after the grace: the Mac client\'s size-control named the phone in Terminal and names the Mac now, so its chip is gone',
                        ownerInTerminal !== null && ownerInTerminal !== mac.clientID() && sizeOwnerBack,
                        `in Terminal=${String(ownerInTerminal)} now=${String(mac.sizeOwner())} mac=${String(mac.clientID())}`
                    );
                    recorder.artifact('phone-chat-frames.json', JSON.stringify(frames.frames, null, 2));
                } finally {
                    await frames?.stop().catch(() => {});
                    mac?.close();
                    await release(view, recorder, held);
                }
            }
        },

        /**
         * The pending call over the real tray (§5.4): the amber card only while the pane waits.
         */
        {
            id: 'phone-chat-tray',
            expect:
                'A pane whose transcript ends in an Edit the agent has called and not had answered shows that call as an ordinary running row while the pane works, and NO pending card. When the agent stops on its permission menu (the menu on the pane\'s screen and the Notification hook), the real prompt tray rises over the dock with the menu\'s answers, and Chat shows the call last as the amber "Waiting for you" card with its diff, sitting just above the tray and on screen. Answering in the tray sends the menu its key; when the result lands and the turn ends, the card and the tray go, the Edit row is finished, and the reply is on screen. With a second short turn the conversation is shorter than the screen (its rows at the foot of the list), and the first turn\'s Worked fold opens and closes in place there too, its row moving 1 px or less on every frame.',
            async run(recorder) {
                const view = viewOf();
                const fixtures = await loadChatFixtures(sandbox.root, repoRoot);
                const held = await provision(view, 'phone-chat-tray');
                const { paneID } = held;
                const logFile = path.join(sandbox.root, `chat-tray-menu-${paneID.slice(0, 8)}.log`);
                const scriptFile = path.join(sandbox.root, 'chat-tray-menu.mjs');
                try {
                    fs.writeFileSync(scriptFile, permissionMenuScript());
                    const sessionID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
                    const cwd = '/work/paddock-map';
                    const c = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-tray', sessionId: sessionID, cwd });
                    c.title('Round grazing days down');
                    c.prompt('Round the grazing days down');
                    const call = c.reply([
                        { type: 'text', text: 'I will change the rounding in grazing.js.' },
                        { type: 'tool_use', name: 'Edit', input: { file_path: '/work/paddock-map/src/grazing.js', old_string: '  return Math.round(days);', new_string: '  return Math.floor(days);' } }
                    ]);
                    const editID = call.toolIds[0];
                    const file = await startSession(recorder, paneID, sessionID, cwd, c.lines);
                    await hook(paneID, 'start', { session_id: sessionID, transcript_path: file, hook_event_name: 'UserPromptSubmit' });

                    await openPhoneOn(view, paneID);
                    const working = await readChat(view, paneID);
                    recorder.note(`while the agent works: ${JSON.stringify(working)}`);
                    recorder.check(
                        'while the pane works, the called Edit is NOT a pending card (the file names it, but nobody has been asked)',
                        working.view === 'chat' && working.pending === false && working.dock !== 'tray',
                        `pending=${String(working.pending)} dock=${String(working.dock)}`
                    );

                    // The agent stops on its menu: on the screen, and the Notification hook.
                    await cli.ok(['pane', 'send', '--target', paneID, `clear; ${process.execPath} ${scriptFile} ${logFile}`]);
                    const ready = await (async () => {
                        for (let i = 0; i < 60; i += 1) {
                            if (fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('READY')) return true;
                            await sleep(100);
                        }
                        return false;
                    })();
                    recorder.check('the fake agent\'s permission menu is on the pane\'s screen, waiting for a key', ready);
                    await hook(paneID, 'notification', {
                        session_id: sessionID,
                        transcript_path: file,
                        hook_event_name: 'Notification',
                        message: 'Claude needs your permission to use Edit',
                        notification_type: 'permission_prompt'
                    });
                    const waiting = await view
                        .waitFor(
                            `(() => { const card = document.querySelector('[data-testid="phone-chat-list"] [data-chat-part="pending"]'); const tray = document.querySelector('[data-testid="phone-tray"]'); return card !== null && tray !== null && document.querySelector('[data-testid="phone-tray-answer-1"]') !== null; })()`,
                            { timeoutMs: 15_000, label: 'the tray and the pending card' }
                        )
                        .then(() => true, () => false);
                    await sleep(600);
                    const asked = await readChat(view, paneID);
                    const cardText = String(await view.eval(`document.querySelector('[data-testid="phone-chat-list"] [data-chat-part="pending"]')?.textContent ?? ''`));
                    const cardBorder = String(await view.eval(`(() => { const el = document.querySelector('[data-testid="phone-chat-list"] [data-chat-part="pending"]'); return el === null ? '' : getComputedStyle(el).borderTopColor; })()`));
                    recorder.note(`while it waits: ${JSON.stringify(asked)} card=${JSON.stringify(cardText.slice(0, 160))} border=${cardBorder}`);
                    await recorder.shot(view, 'phone-chat-tray');
                    recorder.check(
                        'while the pane waits on its menu, the real prompt tray rises over the dock with the menu\'s answers',
                        waiting && asked.dock === 'tray' && asked.tray !== null,
                        `dock=${String(asked.dock)} tray=${JSON.stringify(asked.tray)}`
                    );
                    recorder.check(
                        'and Chat shows the call last as the amber "Waiting for you" card, with the Edit\'s diff',
                        asked.pending && /Waiting for you/i.test(cardText) && cardText.includes('Math.floor(days)') && cardBorder !== '' && cardBorder !== 'rgba(0, 0, 0, 0)',
                        `text=${JSON.stringify(cardText.slice(0, 120))} border=${cardBorder}`
                    );
                    recorder.check(
                        'the card sits just above the tray, on screen: not under it, not off the top',
                        asked.card !== null && asked.tray !== null && asked.list !== null && asked.card.bottom <= asked.tray.top + 2 && asked.card.top >= asked.list.top - 2 && asked.tray.top - asked.card.bottom <= 120,
                        `card=${JSON.stringify(asked.card)} tray=${JSON.stringify(asked.tray)} list=${JSON.stringify(asked.list)}`
                    );

                    // Answer in the tray; the agent carries on and finishes.
                    await view.tap('[data-testid="phone-tray-answer-1"]');
                    const answered = await (async () => {
                        for (let i = 0; i < 60; i += 1) {
                            const text = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
                            const match = /ANSWER "(.*)"/.exec(text);
                            if (match !== null) return match[1];
                            await sleep(100);
                        }
                        return null;
                    })();
                    recorder.check('the tray\'s first answer reaches the menu as its key, 1', answered === '1', String(answered));
                    const mark = c.lines.length;
                    c.results([
                        {
                            toolId: editID,
                            content: 'The file /work/paddock-map/src/grazing.js has been updated.',
                            toolUseResult: fixtures.claudeResults.edit('/work/paddock-map/src/grazing.js', '  return Math.round(days);', '  return Math.floor(days);', [
                                { oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, lines: ['-  return Math.round(days);', '+  return Math.floor(days);'] }
                            ])
                        }
                    ]);
                    c.reply([{ type: 'text', text: 'Grazing days now round down.' }]);
                    c.turnDuration(9_000, 2);
                    append(file, c.lines.slice(mark));
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });
                    const gone = await view
                        .waitFor(
                            `document.querySelector('[data-testid="phone-chat-list"] [data-chat-part="pending"]') === null && document.querySelector('[data-testid="phone-tray"]') === null && document.querySelector('[data-testid="phone-chat-list"]')?.textContent.includes('Grazing days now round down.') === true`,
                            { timeoutMs: 15_000, label: 'the card and the tray to go' }
                        )
                        .then(() => true, () => false);
                    const after = await readChat(view, paneID);
                    const editStatus = String(await view.eval(`document.querySelector('[data-testid="phone-chat-list"] [data-chat-part="tool"][data-tool="edit"]')?.getAttribute('data-status') ?? '(folded)'`));
                    recorder.note(`after the answer: ${JSON.stringify(after)} edit=${editStatus}`);
                    await recorder.shot(view, 'phone-chat-tray-answered');
                    recorder.check(
                        'answered: the card and the tray go, the Edit row is finished, and the reply is on screen',
                        gone && after.pending === false && after.dock !== 'tray' && (editStatus === 'ok' || editStatus === '(folded)'),
                        `gone=${String(gone)} pending=${String(after.pending)} dock=${String(after.dock)} edit=${editStatus}`
                    );

                    // ── A conversation shorter than the screen (§5.3): its rows sit at the foot of the
                    // list, so what opens below a fold would push the fold up. The list makes room instead.
                    const more = c.lines.length;
                    c.prompt('Thanks. And the rest days?');
                    append(file, c.lines.slice(more));
                    await hook(paneID, 'start', { session_id: sessionID, transcript_path: file, hook_event_name: 'UserPromptSubmit' });
                    const reply = c.lines.length;
                    c.reply([{ type: 'text', text: 'Rest days are unchanged.' }]);
                    c.turnDuration(3_000, 1);
                    append(file, c.lines.slice(reply));
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });
                    await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-list"]')?.textContent.includes('Rest days are unchanged.') === true`, { timeoutMs: 10_000, label: 'the second turn' })
                        .catch(() => {});
                    await sleep(500);
                    const size = JSON.parse(String(await view.eval(`(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); return JSON.stringify({ scrollHeight: list.scrollHeight, clientHeight: list.clientHeight }); })()`)));
                    const trayWorked = await readWorkedRows(view);
                    const firstFold = trayWorked.find((row) => row.kind === 'fold') ?? null;
                    const shortOpen = firstFold === null ? null : await tapFoldMeasured(view, firstFold.key, 'the first turn\'s Worked fold to open');
                    await recorder.shot(view, 'phone-chat-short-open');
                    const shortClose = firstFold === null ? null : await tapFoldMeasured(view, firstFold.key, 'the first turn\'s Worked fold to close');
                    recorder.note(`a short conversation (${JSON.stringify(size)}), Worked rows ${JSON.stringify(trayWorked)}: ${shortOpen === null ? 'none' : tapWords(shortOpen)}; ${shortClose === null ? 'none' : tapWords(shortClose)}`);
                    recorder.check(
                        'in a conversation shorter than the screen, the earlier turn\'s Worked fold opens and closes in place: its row moves 1 px or less on every frame',
                        size.scrollHeight <= size.clientHeight && shortOpen !== null && shortClose !== null && heldInPlace(shortOpen) && heldInPlace(shortClose),
                        shortOpen === null || shortClose === null ? `no fold: ${JSON.stringify(trayWorked)}` : `short=${String(size.scrollHeight <= size.clientHeight)} ${tapWords(shortOpen)}; ${tapWords(shortClose)}`
                    );
                    recorder.artifact('phone-chat-tray-folds.json', JSON.stringify({ size, trayWorked, shortOpen, shortClose }, null, 2));
                } finally {
                    await cli.run(['pane', 'send-key', '--target', paneID, 'ctrl-c']).catch(() => {});
                    await release(view, recorder, held);
                }
            }
        },

        /**
         * Photos from the composer (§5.5): a synthetic phone photo, picked, prepared on the phone,
         * uploaded to the host, and sent as `<path> <text>`.
         */
        {
            id: 'phone-chat-attach',
            expect:
                'On a Claude pane in Chat the composer has a + (Photos or Files, T9) whose Photos is the system photo picker (a file input taking image/*, several at once). A SYNTHETIC 4032 x 3024 phone photo, stored sideways with EXIF orientation 6, a camera maker and a GPS position, is picked into it: a chip appears and reaches ✓ (uploaded) through `paste-image` with `type: false`, the hint under the field says the photos went to the host and the agent gets their paths, nothing has been typed into the pane yet, and the chat (long enough to scroll) is still at its end with the taller dock under it. On Send the pane receives exactly "<path> <text>" (the path the host minted under its temp folder, then the words) and Enter; Chat shows the sent bubble with the photo\'s thumbnail at once; the chip and the draft\'s record of it are gone. The file the host wrote is a JPEG of 1176 x 1568 (upright, 1568 on its long edge), its stored top-left corner turned to the top right, with no EXIF, no GPS, no maker and no APP segment but JFIF, mode 0600.',
            async run(recorder) {
                const view = viewOf();
                const fixtures = await loadChatFixtures(sandbox.root, repoRoot);
                const writer = await loadAttachWriter(sandbox.root, repoRoot);
                const held = await provision(view, 'phone-chat-attach');
                const { paneID } = held;
                const remembered = await view.eval(
                    `JSON.stringify({ composer: localStorage.getItem('kelpi.phone.composer'), last: localStorage.getItem('kelpi.phone.last-agent-pane') })`
                );
                const logFile = path.join(sandbox.root, `chat-attach-line-${paneID.slice(0, 8)}.log`);
                const scriptFile = path.join(sandbox.root, 'chat-attach-line.mjs');
                const photoFile = path.join(sandbox.root, 'chat-attach-gate.jpg');
                const words = 'Which way does this gate open?';
                const make = 'Synthetic Camera Co';
                let uploaded = null;
                try {
                    fs.writeFileSync(scriptFile, lineReaderScript());
                    const sessionID = '5c4b3a29-1807-4f6e-9d5c-4b3a29180716';
                    const cwd = '/work/paddock-map';
                    const c = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-attach', sessionId: sessionID, cwd });
                    c.title('Map the north block');
                    // Enough turns that the list scrolls, so holding its end means something.
                    for (const paddock of ['North', 'Creek', 'Hill', 'Gate', 'Ridge', 'Flat']) {
                        c.prompt(`Draw the ${paddock} paddock's fence line on the map.`);
                        c.reply([{ type: 'text', text: `Drew the ${paddock} fence line from the survey points, and labelled its two gates on the shared fences.` }]);
                        c.turnDuration(30_000, 2);
                    }
                    c.prompt("Add the gates to the map. I'll send photos.");
                    c.reply([{ type: 'text', text: 'Ready. Send a photo of each gate and I will place it.' }]);
                    c.turnDuration(65_000, 4);
                    await startSession(recorder, paneID, sessionID, cwd, c.lines);

                    // The pane stands in for the agent's input line: it reads one line, as typed.
                    await cli.ok(['pane', 'send', '--target', paneID, `clear; ${process.execPath} ${scriptFile} ${logFile}`]);
                    const reading = await (async () => {
                        for (let i = 0; i < 60; i += 1) {
                            if (fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('READY')) return true;
                            await sleep(100);
                        }
                        return false;
                    })();
                    recorder.check("the pane's line reader is running, waiting for one line", reading);

                    await openPhoneOn(view, paneID);
                    const offered = JSON.parse(
                        String(
                            await view.eval(`(() => {
                                const input = document.querySelector('[data-testid="phone-composer-file"]');
                                return JSON.stringify({
                                    plus: document.querySelector('[data-testid="phone-composer-attach"]')?.getAttribute('aria-label') ?? null,
                                    type: input?.type ?? null, accept: input?.accept ?? null, multiple: input?.multiple ?? null
                                });
                            })()`)
                        )
                    );
                    recorder.check(
                        "the composer over Chat offers + (photos or files; T9), and its photo picker is the system's, images, several at once",
                        offered.plus === 'Attach photos or files' && offered.type === 'file' && offered.accept === 'image/*' && offered.multiple === true,
                        JSON.stringify(offered)
                    );

                    // A synthetic phone photo: drawn in the page, stored sideways, with what a camera adds.
                    const drawn = String(
                        await view.eval(`(async () => {
                            const canvas = document.createElement('canvas');
                            canvas.width = 4032;
                            canvas.height = 3024;
                            const g = canvas.getContext('2d');
                            const sky = g.createLinearGradient(0, 0, 0, 3024);
                            sky.addColorStop(0, '#8fb6d9'); sky.addColorStop(0.55, '#d7e4ec'); sky.addColorStop(0.56, '#7f9d55'); sky.addColorStop(1, '#5d7a3a');
                            g.fillStyle = sky; g.fillRect(0, 0, 4032, 3024);
                            g.fillStyle = '#6b5236'; g.fillRect(800, 1300, 160, 1300); g.fillRect(3070, 1300, 160, 1300);
                            g.strokeStyle = '#c9cdd0'; g.lineWidth = 90;
                            for (const y of [1500, 1800, 2100, 2400]) { g.beginPath(); g.moveTo(960, y); g.lineTo(3070, y); g.stroke(); }
                            // The stored top-left corner, to see where it is turned to.
                            g.fillStyle = '#e0201c'; g.fillRect(0, 0, 600, 600);
                            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
                            const bytes = new Uint8Array(await blob.arrayBuffer());
                            let binary = '';
                            for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
                            return btoa(binary);
                        })()`, { timeoutMs: 60_000 })
                    );
                    const photo = writer.insertExif(new Uint8Array(Buffer.from(drawn, 'base64')), { orientation: 6, gps: { latitude: -43.5321, longitude: 172.6362 }, make });
                    fs.writeFileSync(photoFile, photo);
                    const source = jpegMarkers(Buffer.from(photo));
                    recorder.check(
                        'the synthetic photo carries what a phone writes: EXIF with orientation 6, a maker and a GPS position, at 4032 x 3024',
                        writer.readJpegOrientation(photo) === 6 && writer.jpegMetadata(photo).gps === true && Buffer.from(photo).includes(make) && source?.frame?.width === 4032 && source?.frame?.height === 3024,
                        JSON.stringify({ orientation: writer.readJpegOrientation(photo), gps: writer.jpegMetadata(photo).gps, frame: source?.frame, bytes: photo.length })
                    );

                    // Picked, as the system picker hands a file to the input.
                    const { root } = await view.send('DOM.getDocument', { depth: 0 });
                    const { nodeId } = await view.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-testid="phone-composer-file"]' });
                    await view.send('DOM.setFileInputFiles', { nodeId, files: [photoFile] });
                    const done = await view
                        .waitFor(`document.querySelector('[data-testid="phone-attach-chip"][data-state="uploaded"]') !== null`, { timeoutMs: 30_000, label: 'the chip to reach uploaded' })
                        .then(() => true, () => false);
                    const record = JSON.parse(String(await view.eval(`localStorage.getItem('kelpi.phone.composer') ?? '{}'`)))[`origin/${paneID}`] ?? null;
                    uploaded = record?.attachments?.[0]?.path ?? null;
                    const hint = String(await view.eval(`document.querySelector('[data-testid="phone-attach-hint"]')?.textContent ?? ''`));
                    const typedEarly = fs.readFileSync(logFile, 'utf8').includes('LINE');
                    recorder.note(`chip uploaded=${String(done)} path=${String(uploaded)} hint=${JSON.stringify(hint)} record=${JSON.stringify(record?.attachments?.map((entry) => ({ ...entry, thumb: `${String(entry.thumb.length)} chars` })))}`);
                    await recorder.shot(view, 'phone-chat-attach-chip');
                    recorder.check(
                        "the photo's chip reaches ✓: the host wrote it under its own temp folder and said where, and the draft keeps the path and a small thumbnail",
                        done && typeof uploaded === 'string' && /kelpi-clipboard-images\/phone-[0-9a-f-]+\.jpg$/.test(uploaded) && typeof record?.attachments?.[0]?.thumb === 'string' && record.attachments[0].thumb.startsWith('data:image/jpeg;base64,') && record.attachments[0].thumb.length <= 20_000,
                        `done=${String(done)} path=${String(uploaded)}`
                    );
                    recorder.check('the hint says where the photo went and that the agent gets the path', /^Sent to .+ · Claude gets the paths$/.test(hint), hint);
                    recorder.check('nothing reached the pane before Send', !typedEarly);
                    const gap = JSON.parse(
                        String(
                            await view.eval(
                                `(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); return JSON.stringify(list === null ? null : { gap: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight), scrolls: list.scrollHeight > list.clientHeight + 4 }); })()`
                            )
                        )
                    );
                    recorder.check(
                        'the chat stays at its end as the chips row grows the dock under it: the last message is not left under the dock',
                        gap !== null && gap.scrolls && gap.gap >= 0 && gap.gap <= 2,
                        JSON.stringify(gap)
                    );

                    // ── what the host wrote: upright, 1568 on the long edge, no metadata ──
                    const written = uploaded !== null && fs.existsSync(uploaded) ? fs.readFileSync(uploaded) : null;
                    const markers = written === null ? null : jpegMarkers(written);
                    const mode = written === null ? null : (fs.statSync(uploaded).mode & 0o777).toString(8);
                    recorder.note(`written: ${JSON.stringify({ bytes: written?.length ?? null, mode, markers })}`);
                    recorder.check(
                        'the file on the host is a JPEG of 1176 x 1568: upright, and 1568 on its long edge',
                        markers !== null && markers.frame?.width === 1176 && markers.frame?.height === 1568,
                        JSON.stringify(markers?.frame ?? null)
                    );
                    recorder.check(
                        'and it carries no EXIF, no GPS, no maker and no APP segment but JFIF: the location never left the phone',
                        markers !== null &&
                            markers.segments.every((segment) => !/^ffe[1-9a-f]$/.test(segment.marker) && segment.marker !== 'fffe') &&
                            !markers.header.includes('Exif') &&
                            !markers.header.includes(make) &&
                            !markers.header.includes('GPS'),
                        JSON.stringify(markers?.segments.map((segment) => `${segment.marker}:${segment.head}`) ?? null)
                    );
                    recorder.check('the host wrote it for its owner only (mode 0600)', mode === '600', String(mode));
                    const corners = written === null ? null : JSON.parse(
                        String(
                            await view.eval(`(async () => {
                                const image = new Image();
                                image.src = 'data:image/jpeg;base64,${written.toString('base64')}';
                                await image.decode();
                                const canvas = document.createElement('canvas');
                                canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
                                const g = canvas.getContext('2d');
                                g.drawImage(image, 0, 0);
                                const at = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3));
                                const w = canvas.width, h = canvas.height;
                                return JSON.stringify({ topRight: at(w - 60, 60), topLeft: at(60, 60), bottomRight: at(w - 60, h - 60) });
                            })()`, { timeoutMs: 30_000 })
                        )
                    );
                    const red = (rgb) => rgb !== undefined && rgb[0] > 180 && rgb[1] < 90 && rgb[2] < 90;
                    recorder.check(
                        "the photo was turned by its orientation before the EXIF went: the stored top-left corner is now the top right",
                        corners !== null && red(corners.topRight) && !red(corners.topLeft) && !red(corners.bottomRight),
                        JSON.stringify(corners)
                    );

                    // ── Send: the path, then the words, then Enter ──
                    await view.tap('[data-testid="phone-composer-field"]');
                    await view.insertText(words);
                    await view.waitFor(`document.querySelector('[data-testid="phone-composer-send"]')?.disabled === false`, { timeoutMs: 5_000, label: 'Send to be ready' }).catch(() => {});
                    await view.tap('[data-testid="phone-composer-send"]');
                    const bubble = await view
                        .waitFor(`document.querySelector('[data-chat-part="sending"][data-photos="1"] [data-chat-part="sending-photo"] img') !== null`, { timeoutMs: 5_000, label: 'the sent bubble with its photo' })
                        .then(() => true, () => false);
                    await recorder.shot(view, 'phone-chat-attach-sent');
                    recorder.check("Chat shows the sent message at once as a bubble with the photo's thumbnail over the words", bubble);
                    const line = await (async () => {
                        for (let i = 0; i < 120; i += 1) {
                            const text = fs.readFileSync(logFile, 'utf8');
                            const match = /LINE (.*)/.exec(text);
                            if (match !== null) return JSON.parse(match[1]);
                            await sleep(100);
                        }
                        return null;
                    })();
                    recorder.note(`the pane received: ${JSON.stringify(line)}`);
                    recorder.check('the pane receives "<path> <text>" and Enter: the photo\'s path on the host, then the words', line !== null && uploaded !== null && line === `${uploaded} ${words}`, JSON.stringify(line));
                    const after = JSON.parse(
                        String(
                            await view.eval(`JSON.stringify({ chips: document.querySelectorAll('[data-testid="phone-attach-chip"]').length, record: (JSON.parse(localStorage.getItem('kelpi.phone.composer') ?? '{}')['origin/${paneID}'] ?? null) })`)
                        )
                    );
                    recorder.check(
                        'after the send the chip is gone, and so is the draft\'s record of the photo',
                        after.chips === 0 && (after.record === null || ((after.record.attachments ?? []).length === 0 && (after.record.sendingAttachments ?? []).length === 0)),
                        JSON.stringify({ chips: after.chips, attachments: after.record?.attachments?.length ?? 0, sending: after.record?.sendingAttachments?.length ?? 0 })
                    );
                } finally {
                    await cli.run(['pane', 'send-key', '--target', paneID, 'ctrl-c']).catch(() => {});
                    // The photo the step made and the one the host wrote for it; nothing else.
                    for (const file of [photoFile, uploaded]) if (typeof file === 'string') fs.rmSync(file, { force: true });
                    const was = JSON.parse(String(remembered));
                    await view
                        .eval(
                            `(() => { const put = (key, value) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); put('kelpi.phone.composer', ${JSON.stringify(was.composer)}); put('kelpi.phone.last-agent-pane', ${JSON.stringify(was.last)}); return 'ok'; })()`
                        )
                        .catch(() => {});
                    await release(view, recorder, held);
                }
            }
        },

        /**
         * Files from the composer (T9): the +'s Files, a synthetic PDF and a text file picked
         * through the system's chooser, uploaded unchanged with `upload-file`, sent as
         * `<path> <path> <text>`, and drawn by Chat as file chips, at once and again when the
         * transcript's own prompt arrives.
         */
        {
            id: 'phone-chat-attach-files',
            expect:
                "On a Claude pane in Chat the composer's + opens a sheet of the app's own offering Photos and Files. Files opens the system's file chooser on an input with no accept, several at once. A SYNTHETIC PDF named with a space (\"Gate survey.pdf\") and a SYNTHETIC text file are chosen: two file chips appear, each with its kind, name and size, and reach ✓ through `upload-file`; nothing is typed into the pane yet. The host wrote each unchanged, with the right bytes, as `<tmp>/kelpi-phone-files/<uuid>/<its own name>`, the file mode 0600 and its folder 0700. On Send the pane receives exactly \"<path> <path> <text>\" (each path shell-escaped as it was pasted) and Enter, with no wait for pictures; Chat shows the sent bubble with two file chips at once. When the transcript's own prompt naming those paths arrives, Chat draws it as a bubble with the two file chips and the words, and no upload path is anywhere in the chat's text.",
            async run(recorder) {
                const view = viewOf();
                const fixtures = await loadChatFixtures(sandbox.root, repoRoot);
                const held = await provision(view, 'phone-chat-attach-files');
                const { paneID } = held;
                const remembered = await view.eval(
                    `JSON.stringify({ composer: localStorage.getItem('kelpi.phone.composer'), last: localStorage.getItem('kelpi.phone.last-agent-pane') })`
                );
                const logFile = path.join(sandbox.root, `chat-attach-files-line-${paneID.slice(0, 8)}.log`);
                const scriptFile = path.join(sandbox.root, 'chat-attach-line.mjs');
                // Synthetic files, made here: a PDF with a space in its name, and a text file.
                const sourceDir = fs.mkdtempSync(path.join(sandbox.root, 'chat-attach-files-'));
                const pdfFile = path.join(sourceDir, 'Gate survey.pdf');
                const textFile = path.join(sourceDir, 'notes.txt');
                const pdfBytes = Buffer.from(
                    '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n% synthetic, made by the phone-chat-attach-files step\n'
                );
                const textBytes = Buffer.from('The north gate opens to the left.\nThe creek gate is chained.\n');
                const words = 'Which gate is in the survey?';
                // The composer's escape set (`app/open-file.ts` `shellEscapePath`), for what the pane receives.
                const escape = (target) => target.replace(/([ \t\\()[\]{}<>"'`!#$&;|*?])/g, '\\$1');
                let uploads = [];
                let offChooser = () => {};
                try {
                    fs.writeFileSync(pdfFile, pdfBytes);
                    fs.writeFileSync(textFile, textBytes);
                    fs.writeFileSync(scriptFile, lineReaderScript());
                    const sessionID = '7d6c5b4a-2918-4f7e-8d6c-5b4a29180727';
                    const cwd = '/work/paddock-map';
                    const c = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-attach-files', sessionId: sessionID, cwd });
                    c.title('Map the north block');
                    for (const paddock of ['North', 'Creek', 'Hill', 'Gate']) {
                        c.prompt(`Draw the ${paddock} paddock's fence line on the map.`);
                        c.reply([{ type: 'text', text: `Drew the ${paddock} fence line from the survey points.` }]);
                        c.turnDuration(30_000, 2);
                    }
                    const file = await startSession(recorder, paneID, sessionID, cwd, c.lines);

                    // The pane stands in for the agent's input line: it reads one line, as typed.
                    await cli.ok(['pane', 'send', '--target', paneID, `clear; ${process.execPath} ${scriptFile} ${logFile}`]);
                    const reading = await (async () => {
                        for (let i = 0; i < 60; i += 1) {
                            if (fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('READY')) return true;
                            await sleep(100);
                        }
                        return false;
                    })();
                    recorder.check("the pane's line reader is running, waiting for one line", reading);

                    await openPhoneOn(view, paneID);

                    // ── the +: a sheet of the app's own, Photos or Files ──
                    await view.tap('[data-testid="phone-composer-attach"]');
                    const sheet = await view
                        .waitFor(`document.querySelectorAll('[data-testid="phone-attach-menu-option"]').length === 2`, { timeoutMs: 5_000, label: "the +'s sheet" })
                        .then(() => true, () => false);
                    // Let the sheet finish rising before a row of it is tapped.
                    await sleep(500);
                    const offered = JSON.parse(
                        String(
                            await view.eval(`JSON.stringify({
                                options: Array.from(document.querySelectorAll('[data-testid="phone-attach-menu-option"]')).map((option) => option.getAttribute('data-label')),
                                photos: document.querySelector('[data-testid="phone-composer-file"]')?.getAttribute('accept') ?? null,
                                files: (() => { const input = document.querySelector('[data-testid="phone-composer-any-file"]'); return input === null ? null : { accept: input.getAttribute('accept'), multiple: input.multiple }; })()
                            })`)
                        )
                    );
                    await recorder.shot(view, 'phone-chat-attach-files-sheet');
                    recorder.check(
                        "the + opens the app's own sheet offering Photos and Files; Files is an input with no accept, several at once",
                        sheet && JSON.stringify(offered.options) === JSON.stringify(['Photos', 'Files']) && offered.photos === 'image/*' && offered.files !== null && offered.files.accept === null && offered.files.multiple === true,
                        JSON.stringify(offered)
                    );

                    // Files opens the system's chooser: intercepted, and answered as the chooser would.
                    await view.send('Page.enable');
                    await view.send('Page.setInterceptFileChooserDialog', { enabled: true });
                    const chooser = new Promise((resolve) => {
                        offChooser = view.on('Page.fileChooserOpened', (params) => resolve(params));
                    });
                    await view.tap('[data-testid="phone-attach-menu-option"][data-value="files"]');
                    const opened = await Promise.race([chooser, sleep(5_000).then(() => null)]);
                    offChooser();
                    await view.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
                    const { root } = await view.send('DOM.getDocument', { depth: 0 });
                    const { nodeId } = await view.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-testid="phone-composer-any-file"]' });
                    const { node } = await view.send('DOM.describeNode', { nodeId });
                    recorder.check(
                        "Files opens the system's chooser, for several files, on the input with no accept, and the sheet closes",
                        opened !== null && opened.mode === 'selectMultiple' && opened.backendNodeId === node.backendNodeId &&
                            (await view.eval(`document.querySelector('[data-testid="phone-attach-menu"]') === null`)) === true,
                        JSON.stringify({ opened, input: node.backendNodeId })
                    );
                    await view.send('DOM.setFileInputFiles', { nodeId, files: [pdfFile, textFile] });

                    const done = await view
                        .waitFor(`document.querySelectorAll('[data-testid="phone-attach-chip"][data-kind="file"][data-state="uploaded"]').length === 2`, { timeoutMs: 30_000, label: 'both file chips to reach uploaded' })
                        .then(() => true, () => false);
                    const chipsShown = JSON.parse(
                        String(
                            await view.eval(`JSON.stringify(Array.from(document.querySelectorAll('[data-testid="phone-attach-chip"]')).map((chip) => ({
                                kind: chip.getAttribute('data-kind'),
                                icon: chip.querySelector('[data-file-kind]')?.getAttribute('data-file-kind') ?? null,
                                name: chip.querySelector('[data-testid="phone-attach-file-name"]')?.textContent ?? null,
                                detail: chip.querySelector('[data-testid="phone-attach-file-detail"]')?.textContent ?? null
                            })))`)
                        )
                    );
                    const record = JSON.parse(String(await view.eval(`localStorage.getItem('kelpi.phone.composer') ?? '{}'`)))[`origin/${paneID}`] ?? null;
                    uploads = (record?.attachments ?? []).map((entry) => entry.path).filter((entry) => typeof entry === 'string');
                    const typedEarly = fs.readFileSync(logFile, 'utf8').includes('LINE');
                    recorder.note(`chips=${JSON.stringify(chipsShown)} uploads=${JSON.stringify(uploads)}`);
                    await recorder.shot(view, 'phone-chat-attach-files-chips');
                    recorder.check(
                        'two file chips reach ✓, each with its kind, its own name and its size',
                        done &&
                            JSON.stringify(chipsShown) ===
                                JSON.stringify([
                                    { kind: 'file', icon: 'pdf', name: 'Gate survey.pdf', detail: `PDF · ${String(pdfBytes.length)} bytes` },
                                    { kind: 'file', icon: 'text', name: 'notes.txt', detail: `TXT · ${String(textBytes.length)} bytes` }
                                ]),
                        JSON.stringify(chipsShown)
                    );
                    recorder.check('nothing reached the pane before Send', !typedEarly);

                    // ── what the host wrote: each file unchanged, under its own name, owner-only ──
                    const written = uploads.map((upload) => ({
                        upload,
                        shape: /\/kelpi-phone-files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^/]+$/.test(upload),
                        bytes: fs.existsSync(upload) ? fs.readFileSync(upload) : null,
                        mode: fs.existsSync(upload) ? (fs.statSync(upload).mode & 0o777).toString(8) : null,
                        folder: fs.existsSync(path.dirname(upload)) ? (fs.statSync(path.dirname(upload)).mode & 0o777).toString(8) : null
                    }));
                    recorder.note(`written: ${JSON.stringify(written.map((entry) => ({ ...entry, bytes: entry.bytes?.length ?? null })))}`);
                    recorder.check(
                        "the host wrote each file under its temp folder as kelpi-phone-files/<uuid>/<its own name>, a folder of its own each",
                        written.length === 2 && written.every((entry) => entry.shape) && path.basename(uploads[0]) === 'Gate survey.pdf' && path.basename(uploads[1]) === 'notes.txt' && path.dirname(uploads[0]) !== path.dirname(uploads[1]),
                        JSON.stringify(uploads)
                    );
                    recorder.check(
                        'with the bytes unchanged',
                        written.length === 2 && written[0].bytes !== null && written[0].bytes.equals(pdfBytes) && written[1].bytes !== null && written[1].bytes.equals(textBytes)
                    );
                    recorder.check(
                        'for its owner only: each file 0600, each folder 0700',
                        written.length === 2 && written.every((entry) => entry.mode === '600' && entry.folder === '700'),
                        JSON.stringify(written.map((entry) => [entry.mode, entry.folder]))
                    );

                    // ── Send: the paths, then the words, then Enter ──
                    await view.tap('[data-testid="phone-composer-field"]');
                    await view.insertText(words);
                    await view.waitFor(`document.querySelector('[data-testid="phone-composer-send"]')?.disabled === false`, { timeoutMs: 5_000, label: 'Send to be ready' }).catch(() => {});
                    const sentAt = Date.now();
                    await view.tap('[data-testid="phone-composer-send"]');
                    const bubble = await view
                        .waitFor(`document.querySelectorAll('[data-chat-part="sending"][data-files="2"] [data-chat-part="file-chip"]').length === 2`, { timeoutMs: 5_000, label: 'the sent bubble with its file chips' })
                        .then(() => true, () => false);
                    const bubbleChips = JSON.parse(
                        String(await view.eval(`JSON.stringify(Array.from(document.querySelectorAll('[data-chat-part="sending"] [data-chat-part="file-chip"]')).map((chip) => chip.getAttribute('aria-label')))`))
                    );
                    await recorder.shot(view, 'phone-chat-attach-files-sent');
                    recorder.check(
                        'Chat shows the sent message at once as a bubble with a file chip for each, named and sized',
                        bubble && JSON.stringify(bubbleChips) === JSON.stringify([`File: Gate survey.pdf, ${String(pdfBytes.length)} bytes`, `File: notes.txt, ${String(textBytes.length)} bytes`]),
                        JSON.stringify(bubbleChips)
                    );
                    const line = await (async () => {
                        for (let i = 0; i < 120; i += 1) {
                            const text = fs.readFileSync(logFile, 'utf8');
                            const match = /LINE (.*)/.exec(text);
                            if (match !== null) return JSON.parse(match[1]);
                            await sleep(100);
                        }
                        return null;
                    })();
                    const tookMs = Date.now() - sentAt;
                    const expected = uploads.length === 2 ? `${escape(uploads[0])} ${escape(uploads[1])} ${words}` : null;
                    recorder.note(`the pane received ${JSON.stringify(line)} ${String(tookMs)} ms after Send`);
                    recorder.check('the pane receives "<path> <path> <text>" and Enter: each file\'s path as it was pasted, shell-escaped, then the words', line !== null && line === expected, `${JSON.stringify(line)} vs ${JSON.stringify(expected)}`);
                    recorder.check('with no wait for pictures: the line arrived well inside the 2.5 s a picture may take', line !== null && tookMs < 2_000, `${String(tookMs)} ms`);

                    // ── the transcript catches up: its prompt names the paths, Chat draws chips ──
                    const mark = c.lines.length;
                    c.prompt(String(line));
                    append(file, c.lines.slice(mark));
                    // The host's temp folder, which every upload path starts with.
                    const tmpRoot = uploads[0] === undefined ? 'kelpi-phone-files' : path.dirname(path.dirname(path.dirname(uploads[0])));
                    const drawn = await view
                        .waitFor(
                            `(() => { const bubbles = document.querySelectorAll('[data-testid="phone-chat-list"] [data-chat-part="prompt"]'); const last = bubbles[bubbles.length - 1]; return last !== undefined && last.querySelectorAll('[data-chat-part="file-chip"]').length === 2 && document.querySelector('[data-chat-part="sending"]') === null; })()`,
                            { timeoutMs: 15_000, label: "the transcript's prompt drawn with its file chips" }
                        )
                        .then(() => true, () => false);
                    const prompt = JSON.parse(
                        String(
                            await view.eval(`(() => {
                                const bubbles = document.querySelectorAll('[data-testid="phone-chat-list"] [data-chat-part="prompt"]');
                                const last = bubbles[bubbles.length - 1];
                                const list = document.querySelector('[data-testid="phone-chat-list"]');
                                return JSON.stringify({
                                    chips: last === undefined ? [] : Array.from(last.querySelectorAll('[data-chat-part="file-chip"]')).map((chip) => [chip.getAttribute('data-kind'), chip.getAttribute('aria-label')]),
                                    words: last?.querySelector('p')?.textContent ?? null,
                                    paths: (list?.textContent ?? '').includes('kelpi-phone-files') || (list?.textContent ?? '').includes(${JSON.stringify(tmpRoot)})
                                });
                            })()`)
                        )
                    );
                    await recorder.shot(view, 'phone-chat-attach-files-prompt');
                    recorder.check(
                        "when the transcript's own prompt arrives it takes the bubble's place, drawn as two file chips and the words",
                        drawn &&
                            JSON.stringify(prompt.chips) === JSON.stringify([['pdf', `File: Gate survey.pdf, ${String(pdfBytes.length)} bytes`], ['text', `File: notes.txt, ${String(textBytes.length)} bytes`]]) &&
                            prompt.words === `You said: ${words}`,
                        JSON.stringify(prompt)
                    );
                    recorder.check('no upload path is anywhere in the chat\'s text', prompt.paths === false);
                } finally {
                    offChooser();
                    await view.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
                    await cli.run(['pane', 'send-key', '--target', paneID, 'ctrl-c']).catch(() => {});
                    // The files the step made and the folders the host wrote them in; nothing else.
                    fs.rmSync(sourceDir, { recursive: true, force: true });
                    for (const upload of uploads) if (/\/kelpi-phone-files\/[0-9a-f-]{36}\/[^/]+$/.test(upload)) fs.rmSync(path.dirname(upload), { recursive: true, force: true });
                    const was = JSON.parse(String(remembered));
                    await view
                        .eval(
                            `(() => { const put = (key, value) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); put('kelpi.phone.composer', ${JSON.stringify(was.composer)}); put('kelpi.phone.last-agent-pane', ${JSON.stringify(was.last)}); return 'ok'; })()`
                        )
                        .catch(() => {});
                    await release(view, recorder, held);
                }
            }
        },

        /**
         * A long session (§5.7): 5,000 items, bounded mounted rows, the reader's place kept.
         */
        {
            id: 'phone-chat-long',
            expect:
                'A transcript of over 5,000 items opens in Chat on its newest window only (the phone holds a window, not the file). Paging back to the start of the conversation, a screen at a time, never mounts more than 1,000 rows however many the conversation has (and holds fewer mounted than it has, dropping the newest when the reader is far back), and every page that arrives above the reader leaves the row they were reading where it was. Scrolled away from the end, a live append does not move the reader: a pill says how many are new, and a tap on it goes to the end, where the new reply is.',
            async run(recorder) {
                const view = viewOf();
                const fixtures = await loadChatFixtures(sandbox.root, repoRoot);
                const held = await provision(view, 'phone-chat-long');
                const { paneID } = held;
                try {
                    // ── 5,000 items: turns of a prompt, four notes from a scout, fifteen commands, a reply ──
                    const sessionID = '5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9';
                    const cwd = '/work/paddock-map';
                    const c = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-long', sessionId: sessionID, cwd });
                    c.title('A long day on the paddock map');
                    let turns = 0;
                    const turn = () => {
                        turns += 1;
                        c.prompt(`Tidy paddock ${String(turns)}`);
                        for (let note = 1; note <= 4; note += 1) c.peer('scout', `Paddock ${String(turns)}, note ${String(note)}: the fence is fine.`);
                        for (let step = 1; step <= 15; step += 1) {
                            const run = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: `grep -c grass paddock-${String(turns)}-${String(step)}.txt` } }]);
                            c.results([{ toolId: run.toolIds[0], content: String(step), toolUseResult: fixtures.claudeResults.bash(`${String(step)}\n`) }]);
                        }
                        c.reply([{ type: 'text', text: `Paddock ${String(turns)} tidied.` }]);
                        c.turnDuration(30_000, 16);
                        // Claude Code writes an `ai-title` every turn or two; one in ten is plenty.
                        if (turns % 10 === 0) c.title('A long day on the paddock map');
                    };
                    while (turns < 400) {
                        for (let i = 0; i < 20; i += 1) turn();
                        if (countItems(fixtures, c.lines) >= 5000) break;
                    }
                    const total = countItems(fixtures, c.lines);
                    recorder.note(`the transcript: ${String(turns)} turns, ${String(total)} items, ${String(c.lines.length)} records`);
                    recorder.check('the synthetic transcript holds at least 5,000 items', total >= 5000, `${String(total)} items in ${String(turns)} turns`);
                    const file = await startSession(recorder, paneID, sessionID, cwd, c.lines);
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });

                    await view.eval(
                        `(() => { window.__chatLongTasks = []; try { window.__chatLongTasksProbe = new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__chatLongTasks?.push(Math.round(entry.duration)); }); window.__chatLongTasksProbe.observe({ type: 'longtask', buffered: false }); } catch {} return true; })()`
                    );
                    const openedAt = Date.now();
                    await openPhoneOn(view, paneID);
                    const openedMs = Date.now() - openedAt;
                    const first = await readChat(view, paneID);
                    recorder.note(`on open (${String(openedMs)} ms): ${JSON.stringify(first)}`);
                    await recorder.shot(view, 'phone-chat-long-open');
                    // A window shorter than a screen asks for the one before as it opens, so "the
                    // newest turns" is a window or two of at most 200 items each, never the file.
                    recorder.check(
                        'it opens on the newest turns only (a window or two of at most 200 items), not the whole file',
                        first.view === 'chat' && first.items > 0 && first.items <= 400 && first.mounted > 0 && first.mounted <= 200,
                        `items=${String(first.items)} of ${String(total)} rows=${String(first.rows)} mounted=${String(first.mounted)} in ${String(openedMs)} ms`
                    );
                    recorder.check('the header names the long session by the title its newest records carry', first.title === 'Claude · A long day on the paddock map', JSON.stringify(first.title));

                    // ── page back to the start, a screen at a time ──────────────────────────
                    const samples = [];
                    const moved = [];
                    let maxMounted = first.mounted;
                    let reachedStart = false;
                    const deadline = Date.now() + 240_000;
                    for (let page = 0; page < 600 && Date.now() < deadline; page += 1) {
                        const before = JSON.parse(
                            String(
                                await view.eval(
                                    `(() => {
                                        const list = document.querySelector('[data-testid="phone-chat-list"]');
                                        const chat = list.closest('[data-testid="phone-chat-view"]');
                                        list.scrollTop = 0;
                                        const top = list.getBoundingClientRect().top;
                                        const row = Array.from(list.querySelectorAll('[data-row-key]')).find((el) => el.getBoundingClientRect().bottom > top + 1);
                                        return JSON.stringify({
                                            key: row?.getAttribute('data-row-key') ?? '',
                                            top: row === undefined ? 0 : Math.round((row.getBoundingClientRect().top - top) * 10) / 10,
                                            items: Number(chat.getAttribute('data-chat-items')),
                                            rows: Number(list.getAttribute('data-rows')),
                                            start: Number(list.getAttribute('data-mounted-start')),
                                            atStart: document.querySelector('[data-testid="phone-chat-start"][data-start="start"]') !== null,
                                            scroll: [Math.round(list.scrollTop), list.scrollHeight, list.clientHeight]
                                        });
                                    })()`
                                )
                            )
                        );
                        if (before.atStart && before.start === 0) {
                            reachedStart = true;
                            break;
                        }
                        const t0 = Date.now();
                        let after = null;
                        const trail = [];
                        for (let poll = 0; poll < 80; poll += 1) {
                            await sleep(50);
                            after = JSON.parse(
                                String(
                                    await view.eval(
                                        `(() => {
                                            const list = document.querySelector('[data-testid="phone-chat-list"]');
                                            const chat = list.closest('[data-testid="phone-chat-view"]');
                                            const row = Array.from(list.querySelectorAll('[data-row-key]')).find((el) => el.getAttribute('data-row-key') === ${JSON.stringify(before.key)});
                                            return JSON.stringify({
                                                top: row === undefined ? null : Math.round((row.getBoundingClientRect().top - list.getBoundingClientRect().top) * 10) / 10,
                                                items: Number(chat.getAttribute('data-chat-items')),
                                                rows: Number(list.getAttribute('data-rows')),
                                                start: Number(list.getAttribute('data-mounted-start')),
                                                mounted: list.querySelectorAll('[data-row-key]').length,
                                                loading: document.querySelector('[data-testid="phone-chat-start"][data-start="loading"]') !== null,
                                                scrollTop: Math.round(list.scrollTop)
                                            });
                                        })()`
                                    )
                                )
                            );
                            trail.push([after.top, after.items, after.loading ? 1 : 0, after.scrollTop]);
                            if ((after.items !== before.items || after.start !== before.start) && !after.loading) break;
                        }
                        if (after === null) continue;
                        // Let the layout and the anchoring settle before the row is measured.
                        await sleep(80);
                        const settled = JSON.parse(
                            String(
                                await view.eval(
                                    `(() => {
                                        const list = document.querySelector('[data-testid="phone-chat-list"]');
                                        const row = Array.from(list.querySelectorAll('[data-row-key]')).find((el) => el.getAttribute('data-row-key') === ${JSON.stringify(before.key)});
                                        return JSON.stringify({ top: row === undefined ? null : Math.round((row.getBoundingClientRect().top - list.getBoundingClientRect().top) * 10) / 10, mounted: list.querySelectorAll('[data-row-key]').length, scroll: [Math.round(list.scrollTop), list.scrollHeight, list.clientHeight] });
                                    })()`
                                )
                            )
                        );
                        const sample = { page, ms: Date.now() - t0, key: before.key, before: before.top, after: settled.top, items: after.items, rows: after.rows, start: after.start, mounted: settled.mounted, scrollBefore: before.scroll, scrollAfter: settled.scroll, polls: trail };
                        samples.push(sample);
                        maxMounted = Math.max(maxMounted, settled.mounted, after.mounted);
                        if (settled.top === null || Math.abs(settled.top - before.top) > 2) moved.push(sample);
                    }
                    const last = await readChat(view, paneID);
                    recorder.artifact('phone-chat-long-pages.jsonl', samples.map((sample) => JSON.stringify(sample)).join('\n'));
                    const pageMs = samples.map((sample) => sample.ms).sort((a, b) => a - b);
                    recorder.note(
                        `paged ${String(samples.length)} times: items ${String(last.items)}, rows ${String(last.rows)}, mounted ${String(last.mounted)} (max ${String(maxMounted)}); per page p50 ${String(pageMs[Math.floor(pageMs.length / 2)] ?? 0)} ms, p95 ${String(pageMs[Math.floor(pageMs.length * 0.95)] ?? 0)} ms`
                    );
                    await recorder.shot(view, 'phone-chat-long-start');
                    // Exactly the transcript's items: none lost and none drawn twice across the pages
                    // (T8: the count was capped at the reducer's 5,000 before, and the check allowed slack).
                    recorder.check(
                        'paging back reaches the start of the conversation with every item read, each once',
                        reachedStart && last.items === total && last.start === 'start',
                        `start=${String(reachedStart)} items=${String(last.items)} of ${String(total)}`
                    );
                    recorder.check(
                        'mounted rows stay bounded: never more than 1,000, and fewer than the conversation has once it has more',
                        maxMounted <= 1000 && last.mounted <= 1000 && (last.rows <= 1000 || last.mounted < last.rows),
                        `max mounted ${String(maxMounted)}, now ${String(last.mounted)} of ${String(last.rows)} rows`
                    );
                    recorder.check(
                        'every page that arrives above the reader leaves the row they were on where it was (within 2 px)',
                        samples.length > 0 && moved.length === 0,
                        moved.length === 0 ? `${String(samples.length)} pages, none moved the reader` : `${String(moved.length)} of ${String(samples.length)} moved it: ${JSON.stringify(moved.slice(0, 4))}`
                    );

                    // ── scrolled away from the end, a live append does not move the reader ──
                    const away = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const list = document.querySelector('[data-testid="phone-chat-list"]');
                                    list.scrollTop = Math.round(list.scrollHeight / 2);
                                    const top = list.getBoundingClientRect().top;
                                    const row = Array.from(list.querySelectorAll('[data-row-key]')).find((el) => el.getBoundingClientRect().bottom > top + 1);
                                    return JSON.stringify({ key: row?.getAttribute('data-row-key') ?? '', top: row === undefined ? 0 : Math.round((row.getBoundingClientRect().top - top) * 10) / 10 });
                                })()`
                            )
                        )
                    );
                    await sleep(400);
                    const mark = c.lines.length;
                    c.prompt('One more paddock');
                    c.reply([{ type: 'text', text: 'The last paddock is tidy too.' }]);
                    c.turnDuration(5_000, 1);
                    append(file, c.lines.slice(mark));
                    const pill = await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-new"]')?.textContent?.trim() ?? ''`, { timeoutMs: 10_000, label: 'the new-items pill' })
                        .catch(() => '');
                    const stayed = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const list = document.querySelector('[data-testid="phone-chat-list"]');
                                    const row = Array.from(list.querySelectorAll('[data-row-key]')).find((el) => el.getAttribute('data-row-key') === ${JSON.stringify(away.key)});
                                    return JSON.stringify({ top: row === undefined ? null : Math.round((row.getBoundingClientRect().top - list.getBoundingClientRect().top) * 10) / 10 });
                                })()`
                            )
                        )
                    );
                    recorder.check(
                        'scrolled away from the end, a live append leaves the reader where they were and a pill says what is new',
                        /new/.test(String(pill)) && stayed.top !== null && Math.abs(stayed.top - away.top) <= 2,
                        `pill=${JSON.stringify(pill)} row ${away.key}: ${String(away.top)} → ${String(stayed.top)}`
                    );
                    await recorder.shot(view, 'phone-chat-long-pill');
                    await view.tap('[data-testid="phone-chat-new"]');
                    const atEnd = await view
                        .waitFor(
                            `(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); return list !== null && list.textContent.includes('The last paddock is tidy too.') && list.scrollHeight - list.scrollTop - list.clientHeight < 48 && document.querySelector('[data-testid="phone-chat-new"]') === null; })()`,
                            { timeoutMs: 8000, label: 'the end, after the pill' }
                        )
                        .then(() => true, () => false);
                    const end = await readChat(view, paneID);
                    recorder.check(
                        'a tap on the pill goes to the end, where the new reply is, still with no more than 1,000 rows mounted',
                        atEnd && end.mounted <= 1000 && end.mountedEnd === end.rows,
                        `atEnd=${String(atEnd)} mounted=${String(end.mounted)} range=${String(end.mountedStart)}..${String(end.mountedEnd)} of ${String(end.rows)}`
                    );
                    const longTasks = JSON.parse(String(await view.eval(`JSON.stringify(window.__chatLongTasks ?? [])`)));
                    recorder.note(
                        `long tasks over the whole step: ${String(longTasks.length)}, worst ${String(longTasks.length === 0 ? 0 : Math.max(...longTasks))} ms (a hidden window under load; recorded, not asserted)`
                    );
                } finally {
                    await view.eval(`(() => { window.__chatLongTasksProbe?.disconnect(); delete window.__chatLongTasksProbe; delete window.__chatLongTasks; return true; })()`).catch(() => {});
                    await release(view, recorder, held);
                }
            }
        },

        /**
         * T8: a subagent's chat pushed and popped, Find in Chat, the chat's text size, and C10's
         * Finished card from the transcript.
         */
        {
            id: 'phone-chat-threads',
            expect:
                'A finished Agent row (Claude\'s Agent call whose result names its agent id) says the subagent\'s kind, steps and time, and its chevron pushes that subagent\'s chat as one history entry: read only (no dock), titled "Explore · subagent", read from `subagents/agent-<id>.jsonl` beside the session through every verb\'s `thread`. Back returns to the pane\'s chat, which stayed mounted and following under it, with the row the reader tapped where it was. Find… from ⋯ opens the chat\'s own Find bar with its field focused, and a query found only in an earlier, folded turn\'s command output opens that fold and that row, scrolls the row into view, rings it and marks the words. A+ twice in ⋯ makes the chat\'s text 17 px, kept on the phone as `kelpi.phone.chat-size`, and a chat mounted afresh (Terminal and back) opens at 17 px. C10: with the pane\'s Stop heard without the agent\'s words, the Inbox\'s Finished card shows the transcript\'s last reply, not the screen.',
            async run(recorder) {
                const view = viewOf();
                const fixtures = await loadChatFixtures(sandbox.root, repoRoot);
                const held = await provision(view, 'phone-chat-threads');
                const { paneID } = held;
                const sizeBefore = await view.eval(`(() => { try { return localStorage.getItem(${JSON.stringify(CHAT_SIZE_KEY)}); } catch { return null; } })()`);
                try {
                    // ── the session: a folded turn with a fence check, then a turn that ran a subagent ──
                    const sessionID = '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';
                    const agentID = 'a7f3c2e1b9d84f60';
                    const cwd = '/work/paddock-map';
                    const c = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-threads', sessionId: sessionID, cwd });
                    c.title('Fence survey');
                    c.prompt('Check every fence');
                    const check = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'fence-check --all', description: 'Check the fences' } }]);
                    c.results([{ toolId: check.toolIds[0], content: 'north gate: loose wire\nsouth fence ok', toolUseResult: fixtures.claudeResults.bash('north gate: loose wire\nsouth fence ok\n') }]);
                    c.reply([{ type: 'text', text: 'One loose wire.' }]);
                    c.turnDuration(20_000, 1);
                    c.prompt('Explore the rotation code');
                    const spawn = c.reply([{ type: 'tool_use', name: 'Agent', input: { description: 'Explore the rotation code', prompt: 'Find where rotation is decided', subagent_type: 'Explore' } }]);
                    c.results([{ toolId: spawn.toolIds[0], content: [{ type: 'text', text: 'Rotation is decided in grazing.js.' }], toolUseResult: fixtures.claudeResults.agent(agentID, 3, 95_000) }]);
                    const lastWords = 'The scout found where rotation is decided.';
                    c.reply([{ type: 'text', text: lastWords }]);
                    c.turnDuration(100_000, 1);
                    const file = await startSession(recorder, paneID, sessionID, cwd, c.lines);
                    // The subagent's own transcript, beside the session, as Claude Code keeps it.
                    const sub = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-scout', sessionId: sessionID, cwd, agentId: agentID });
                    sub.prompt('Find where rotation is decided');
                    const grep = sub.reply([{ type: 'tool_use', name: 'Grep', input: { pattern: 'rotate', path: 'src' } }]);
                    sub.results([{ toolId: grep.toolIds[0], content: 'src/grazing.js:12:function rotate()' }]);
                    const scoutWords = 'Rotation is decided in grazing.js, in rotate().';
                    sub.reply([{ type: 'text', text: scoutWords }]);
                    const subFile = path.join(path.dirname(file), sessionID, 'subagents', `agent-${agentID}.jsonl`);
                    fs.mkdirSync(path.dirname(subFile), { recursive: true });
                    fs.writeFileSync(subFile, `${sub.lines.join('\n')}\n`);
                    // C10's case: a Stop that carries no words of the agent's.
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });

                    await openPhoneOn(view, paneID);
                    const agentRow = `[data-testid="phone-chat-list"] [data-row-key=${JSON.stringify(spawn.toolIds[0])}]`;
                    await view.waitFor(`document.querySelector(${JSON.stringify(`${agentRow} button`)}) !== null`, { timeoutMs: 10_000, label: 'the Agent row' });
                    const row = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const row = document.querySelector(${JSON.stringify(agentRow)});
                                    const list = document.querySelector('[data-testid="phone-chat-list"]');
                                    list.__t8 = 'kept';
                                    return JSON.stringify({ label: row.querySelector('button')?.getAttribute('aria-label') ?? '', report: row.querySelector('[data-chat-part="subagent-report"]')?.textContent ?? null, top: Math.round((row.getBoundingClientRect().top - list.getBoundingClientRect().top) * 10) / 10, depth: history.state?.['kelpi.phone.nav'] ?? null });
                                })()`
                            )
                        )
                    );
                    recorder.note(`the Agent row: ${JSON.stringify(row)}`);
                    recorder.check(
                        "the parent's Agent row says the subagent's kind, steps and time, with its report under it",
                        /^Agent: Explore the rotation code, Explore · 3 steps · 1m 35s\. Open the subagent's chat\.$/.test(row.label) && row.report === 'Rotation is decided in grazing.js.',
                        JSON.stringify(row)
                    );

                    // ── push the subagent's chat, and come back ─────────────────────────────
                    await view.tap(`${agentRow} button`);
                    const thread = `[data-testid="phone-chat-thread"][data-thread="${agentID}"]`;
                    const pushed = await view
                        .waitFor(`(() => { const t = document.querySelector(${JSON.stringify(thread)}); return t !== null && (t.querySelector('[data-testid="phone-chat-list"]')?.textContent ?? '').includes(${JSON.stringify(scoutWords)}); })()`, {
                            timeoutMs: 10_000,
                            label: "the subagent's chat"
                        })
                        .then(() => true, () => false);
                    const inThread = JSON.parse(
                        String(
                            await view.eval(
                                `JSON.stringify({ title: document.querySelector('[data-testid="phone-chat-thread-title"]')?.textContent ?? '', status: document.querySelector('[data-testid="phone-chat-thread-status"]')?.textContent ?? '', dock: document.querySelector(${JSON.stringify(`${thread} [data-testid="phone-dock"]`)}) !== null, depth: history.state?.['kelpi.phone.nav'] ?? null })`
                            )
                        )
                    );
                    recorder.note(`the subagent's chat: ${JSON.stringify(inThread)}`);
                    await recorder.shot(view, 'phone-chat-threads-subagent');
                    recorder.check(
                        "the Agent row pushes the subagent's chat, read from its own transcript: one history entry, titled for it, with no dock",
                        pushed && inThread.title === 'Explore · subagent' && inThread.status.startsWith('Finished · 3 steps') && inThread.dock === false && inThread.depth === row.depth + 1,
                        JSON.stringify(inThread)
                    );
                    await view.eval('history.back()');
                    const back = await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-thread"]') === null`, { timeoutMs: 8000, label: 'the subagent chat to go' })
                        .then(() => true, () => false);
                    await sleep(300);
                    const after = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const row = document.querySelector(${JSON.stringify(agentRow)});
                                    const list = document.querySelector('[data-testid="phone-chat-list"]');
                                    return JSON.stringify({ kept: list?.__t8 === 'kept', top: row === null ? null : Math.round((row.getBoundingClientRect().top - list.getBoundingClientRect().top) * 10) / 10, depth: history.state?.['kelpi.phone.nav'] ?? null, view: document.querySelector('[data-testid="phone-session"]')?.getAttribute('data-session-view') ?? null });
                                })()`
                            )
                        )
                    );
                    recorder.check(
                        "Back returns to the pane's chat, which stayed mounted under it, with the tapped row where it was (within 2 px)",
                        back && after.view === 'chat' && after.kept && after.top !== null && Math.abs(after.top - row.top) <= 2 && after.depth === row.depth,
                        JSON.stringify(after)
                    );

                    // ── Find in Chat ─────────────────────────────────────────────────────────
                    await view.tap('[data-testid="phone-more"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-menu-find"]') !== null`, { timeoutMs: 5000, label: 'the pane actions' });
                    await view.tap('[data-testid="phone-menu-find"]');
                    const focused = await view
                        .waitFor(`document.activeElement?.getAttribute('data-testid') === 'phone-chat-find-field'`, { timeoutMs: 5000, label: "Find's field focused" })
                        .then(() => true, () => false);
                    await view.type('north gate');
                    const found = await view
                        .waitFor(`document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent === '1 of 1' && document.querySelector('[data-find-current="true"]') !== null`, { timeoutMs: 8000, label: 'the match' })
                        .then(() => true, () => false);
                    await sleep(400);
                    const match = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const list = document.querySelector('[data-testid="phone-chat-list"]');
                                    const row = document.querySelector('[data-find-current="true"]');
                                    const box = list.getBoundingClientRect();
                                    const r = row === null ? null : row.getBoundingClientRect();
                                    return JSON.stringify({
                                        key: row?.getAttribute('data-row-key') ?? null,
                                        output: row?.querySelector('[data-chat-part="output"]')?.textContent ?? '',
                                        onScreen: r !== null && r.top >= box.top - 1 && r.bottom <= box.bottom + 1,
                                        marked: typeof CSS !== 'undefined' && CSS.highlights !== undefined ? CSS.highlights.has('kelpi-chat-find-current') : null
                                    });
                                })()`
                            )
                        )
                    );
                    recorder.note(`find: focused=${String(focused)} ${JSON.stringify(match)}`);
                    await recorder.shot(view, 'phone-chat-threads-find');
                    recorder.check(
                        "Find… opens the chat's own Find bar with its field focused, and a match in an earlier turn's folded output is opened, scrolled on screen, ringed and marked",
                        focused && found && match.key === check.toolIds[0] && match.output.includes('north gate: loose wire') && match.onScreen && match.marked !== false,
                        JSON.stringify(match)
                    );
                    await view.tap('[data-testid="phone-chat-find-done"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-chat-find"]') === null`, { timeoutMs: 5000, label: 'Find to close' }).catch(() => {});

                    // ── the chat's text size ─────────────────────────────────────────────────
                    await view.tap('[data-testid="phone-more"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-menu-chat-text-size-up"]') !== null`, { timeoutMs: 5000, label: 'the text size row' });
                    await view.tap('[data-testid="phone-menu-chat-text-size-up"]');
                    await view.tap('[data-testid="phone-menu-chat-text-size-up"]');
                    await sleep(200);
                    const sized = JSON.parse(
                        String(
                            await view.eval(
                                `JSON.stringify({ value: document.querySelector('[data-testid="phone-menu-chat-text-size-value"]')?.textContent ?? '', list: document.querySelector('[data-testid="phone-chat-list"]')?.getAttribute('data-text-size') ?? null, stored: localStorage.getItem(${JSON.stringify(CHAT_SIZE_KEY)}) })`
                            )
                        )
                    );
                    await recorder.shot(view, 'phone-chat-threads-text-size');
                    await view.tap('[data-testid="phone-menu-close"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-menu-chat-text-size-up"]') === null`, { timeoutMs: 5000, label: 'the sheet to close' }).catch(() => {});
                    // Mounted afresh: Terminal, then Chat again.
                    await view.tap('[data-testid="phone-place-terminal"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-session"]')?.getAttribute('data-session-view') === 'terminal'`, { timeoutMs: 8000, label: 'Terminal' });
                    await view.tap('[data-testid="phone-place-chat"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-chat-list"]') !== null`, { timeoutMs: 8000, label: 'Chat again' });
                    const remounted = String(await view.eval(`document.querySelector('[data-testid="phone-chat-list"]')?.getAttribute('data-text-size') ?? ''`));
                    recorder.check(
                        "A+ twice in ⋯ makes the chat's text 17 px, kept on the phone, and a chat mounted afresh opens at it",
                        sized.value === '17 px' && sized.list === '17' && sized.stored === '17' && remounted === '17',
                        `${JSON.stringify(sized)} remounted=${remounted}`
                    );

                    // ── C10: the Inbox's Finished card, from the transcript ─────────────────
                    await view.tap('[data-testid="phone-back"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-root"]') !== null`, { timeoutMs: 8000, label: 'a root' });
                    if (String(await view.eval(`document.querySelector('[data-testid="phone-root"]')?.getAttribute('data-phone-root') ?? ''`)) !== 'inbox') {
                        await view.tap('[data-testid="phone-root-inbox"]');
                    }
                    const card = await view
                        .waitFor(
                            `(() => { const card = document.querySelector('[data-testid="phone-finished-card-${paneID}"]'); return card !== null && card.getAttribute('data-excerpt-source') === 'transcript' ? JSON.stringify({ source: card.getAttribute('data-excerpt-source'), text: document.querySelector('[data-testid="phone-finished-excerpt-${paneID}"]')?.textContent ?? '' }) : ''; })()`,
                            { timeoutMs: 10_000, label: "the Finished card's words from the transcript" }
                        )
                        .catch(() => '');
                    const cardInfo = card === '' ? JSON.parse(String(await view.eval(`JSON.stringify({ source: document.querySelector('[data-testid="phone-finished-card-${paneID}"]')?.getAttribute('data-excerpt-source') ?? null, text: document.querySelector('[data-testid="phone-finished-excerpt-${paneID}"]')?.textContent ?? null })`))) : JSON.parse(String(card));
                    await recorder.shot(view, 'phone-chat-threads-inbox');
                    recorder.check(
                        "C10: with no words of the agent's heard in its Stop, the Finished card shows the transcript's last reply",
                        cardInfo.source === 'transcript' && cardInfo.text === lastWords,
                        JSON.stringify(cardInfo)
                    );
                } finally {
                    await view
                        .eval(
                            `(() => { try { ${sizeBefore === null ? `localStorage.removeItem(${JSON.stringify(CHAT_SIZE_KEY)})` : `localStorage.setItem(${JSON.stringify(CHAT_SIZE_KEY)}, ${JSON.stringify(sizeBefore)})`}; return 'ok'; } catch (error) { return String(error); } })()`
                        )
                        .catch(() => {});
                    await release(view, recorder, held);
                }
            }
        },

        /**
         * T8: the long-session performance pass (§5.7), recorded under a mid-range phone profile.
         */
        {
            id: 'phone-chat-perf',
            expect:
                'Under CDP CPU throttling 4x (a mid-range phone), a 5,200-item chat opens on its newest window, pages back, takes a live append, finds across what it holds and changes its text size within a phone\'s budget, and a 100 MB transcript\'s newest window is read by the daemon and drawn by the phone the same way. Every number is in `phone-chat-perf.json`; the checks are budgets with room, so a slow machine is not a failure and a regression of several times is.',
            async run(recorder) {
                const view = viewOf();
                const fixtures = await loadChatFixtures(sandbox.root, repoRoot);
                const held = await provision(view, 'phone-chat-perf');
                const { paneID } = held;
                let second = null;
                const report = { throttle: 4 };
                const metrics = async () => Object.fromEntries((await view.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
                const cost = (a, b) => ({
                    taskMs: Math.round((b.TaskDuration - a.TaskDuration) * 1000),
                    scriptMs: Math.round((b.ScriptDuration - a.ScriptDuration) * 1000),
                    layoutMs: Math.round((b.LayoutDuration - a.LayoutDuration) * 1000),
                    styleMs: Math.round((b.RecalcStyleDuration - a.RecalcStyleDuration) * 1000)
                });
                const measure = async (label, act, until, timeoutMs = 30_000) => {
                    const before = await metrics();
                    const t0 = Date.now();
                    await act();
                    const ok = await view.waitFor(until, { timeoutMs, label }).then(() => true, () => false);
                    const ms = Date.now() - t0;
                    const after = await metrics();
                    return { ok, ms, ...cost(before, after), heapMB: Math.round(after.JSHeapUsedSize / 1e5) / 10 };
                };
                const pct = (values, p) => {
                    const sorted = [...values].sort((a, b) => a - b);
                    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
                };
                try {
                    await view.send('Performance.enable').catch(() => {});
                    // ── 5,200 items, phone-chat-long's fixture ─────────────────────────────
                    const sessionID = '9c0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
                    const cwd = '/work/paddock-map';
                    const c = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-perf', sessionId: sessionID, cwd });
                    c.title('A long day on the paddock map');
                    let turns = 0;
                    const turn = () => {
                        turns += 1;
                        c.prompt(`Tidy paddock ${String(turns)}`);
                        for (let note = 1; note <= 4; note += 1) c.peer('scout', `Paddock ${String(turns)}, note ${String(note)}: the fence is fine.`);
                        for (let step = 1; step <= 15; step += 1) {
                            const run = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: `grep -c grass paddock-${String(turns)}-${String(step)}.txt` } }]);
                            c.results([{ toolId: run.toolIds[0], content: String(step), toolUseResult: fixtures.claudeResults.bash(`${String(step)}\n`) }]);
                        }
                        c.reply([{ type: 'text', text: `Paddock ${String(turns)} tidied.` }]);
                        c.turnDuration(30_000, 16);
                    };
                    while (countItems(fixtures, c.lines) < 5000) for (let i = 0; i < 20; i += 1) turn();
                    report.items = countItems(fixtures, c.lines);
                    const file = await startSession(recorder, paneID, sessionID, cwd, c.lines);
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });
                    await view.eval(
                        `(() => { window.__chatPerfTasks = []; try { window.__chatPerfTasksProbe = new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__chatPerfTasks?.push(Math.round(entry.duration)); }); window.__chatPerfTasksProbe.observe({ type: 'longtask', buffered: false }); } catch {} return true; })()`
                    );
                    await view.send('Emulation.setCPUThrottlingRate', { rate: 4 });
                    report.open = await measure('the long chat, open', () => openPhoneOn(view, paneID), `document.querySelectorAll('[data-testid="phone-chat-list"] [data-row-key]').length > 0`);
                    await sleep(500);
                    // Paging back, a screen at a time.
                    const pages = [];
                    for (let page = 0; page < 8; page += 1) {
                        const items = Number(await view.eval(`Number(document.querySelector('[data-testid="phone-chat-view"]')?.getAttribute('data-chat-items') ?? 0)`));
                        const start = Number(await view.eval(`Number(document.querySelector('[data-testid="phone-chat-list"]')?.getAttribute('data-mounted-start') ?? 0)`));
                        const sample = await measure(
                            `page ${String(page)}`,
                            () => view.eval(`(() => { document.querySelector('[data-testid="phone-chat-list"]').scrollTop = 0; return true; })()`),
                            `(() => { const chat = document.querySelector('[data-testid="phone-chat-view"]'); const list = document.querySelector('[data-testid="phone-chat-list"]'); return (Number(chat.getAttribute('data-chat-items')) !== ${String(items)} || Number(list.getAttribute('data-mounted-start')) !== ${String(start)}) && document.querySelector('[data-testid="phone-chat-start"][data-start="loading"]') === null; })()`,
                            10_000
                        );
                        pages.push(sample);
                        await sleep(150);
                    }
                    report.pages = pages;
                    // A live append at the end.
                    await view.eval(`(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); list.scrollTop = list.scrollHeight; return true; })()`);
                    report.append = await measure(
                        'a live append',
                        async () => {
                            const mark = c.lines.length;
                            c.prompt('One more paddock');
                            c.reply([{ type: 'text', text: 'The very last paddock is tidy.' }]);
                            c.turnDuration(5_000, 1);
                            append(file, c.lines.slice(mark));
                        },
                        `(document.querySelector('[data-testid="phone-chat-list"]')?.textContent ?? '').includes('The very last paddock is tidy.')`
                    );
                    // Find across what is held: a word in every reply, then steps back through it.
                    await view.tap('[data-testid="phone-more"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-menu-find"]') !== null`, { timeoutMs: 5000, label: 'the pane actions' });
                    await view.tap('[data-testid="phone-menu-find"]');
                    await view.waitFor(`document.activeElement?.getAttribute('data-testid') === 'phone-chat-find-field'`, { timeoutMs: 5000, label: "Find's field" }).catch(() => {});
                    report.find = await measure('find "tidied"', () => view.type('tidied', { perKeyMs: 0 }), `/ of /.test(document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent ?? '')`);
                    const steps = [];
                    for (let at = 0; at < 6; at += 1) {
                        const was = String(await view.eval(`document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent ?? ''`));
                        steps.push(await measure(`find step ${String(at)}`, () => view.tap('[data-testid="phone-chat-find-previous"]'), `(document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent ?? '') !== ${JSON.stringify(was)} && document.querySelector('[data-find-current="true"]') !== null`, 10_000));
                    }
                    report.findSteps = steps;
                    report.findCount = String(await view.eval(`document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent ?? ''`));
                    await view.tap('[data-testid="phone-chat-find-done"]');
                    // The text size, A+ in ⋯.
                    await view.tap('[data-testid="phone-more"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-menu-chat-text-size-up"]') !== null`, { timeoutMs: 5000, label: 'the text size row' });
                    report.textSize = await measure('A+', () => view.tap('[data-testid="phone-menu-chat-text-size-up"]'), `document.querySelector('[data-testid="phone-chat-list"]')?.getAttribute('data-text-size') === '16'`);
                    await view.tap('[data-testid="phone-menu-chat-text-size-down"]');
                    await view.tap('[data-testid="phone-menu-close"]');
                    report.mounted = Number(await view.eval(`document.querySelectorAll('[data-testid="phone-chat-list"] [data-row-key]').length`));

                    // ── the whole conversation held: every page read, up to 1,000 rows mounted ──
                    const allStart = Date.now();
                    for (let page = 0; page < 400 && Date.now() - allStart < 180_000; page += 1) {
                        const state = JSON.parse(
                            String(
                                await view.eval(
                                    `(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); list.scrollTop = 0; return JSON.stringify({ start: document.querySelector('[data-testid="phone-chat-start"][data-start="start"]') !== null, mounted: Number(list.getAttribute('data-mounted-start')) }); })()`
                                )
                            )
                        );
                        if (state.start && state.mounted === 0) break;
                        await sleep(120);
                    }
                    const held5200 = JSON.parse(
                        String(
                            await view.eval(
                                `JSON.stringify({ items: Number(document.querySelector('[data-testid="phone-chat-view"]')?.getAttribute('data-chat-items') ?? 0), rows: Number(document.querySelector('[data-testid="phone-chat-list"]')?.getAttribute('data-rows') ?? 0), mounted: document.querySelectorAll('[data-testid="phone-chat-list"] [data-row-key]').length })`
                            )
                        )
                    );
                    report.full = { ...held5200, pagedInMs: Date.now() - allStart };
                    // A+ with the most rows mounted.
                    await view.eval(`(() => { const list = document.querySelector('[data-testid="phone-chat-list"]'); list.scrollTop = 0; return true; })()`);
                    await sleep(300);
                    report.full.mountedForSize = Number(await view.eval(`document.querySelectorAll('[data-testid="phone-chat-list"] [data-row-key]').length`));
                    await view.tap('[data-testid="phone-more"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-menu-chat-text-size-up"]') !== null`, { timeoutMs: 5000, label: 'the text size row' });
                    report.full.textSize = await measure('A+ over the most rows mounted', () => view.tap('[data-testid="phone-menu-chat-text-size-up"]'), `document.querySelector('[data-testid="phone-chat-list"]')?.getAttribute('data-text-size') === '16'`);
                    await view.tap('[data-testid="phone-menu-chat-text-size-down"]');
                    await view.tap('[data-testid="phone-menu-close"]');
                    // An append while the reader is at the top of 5,200 items: the pill, nothing moved.
                    report.full.append = await measure(
                        'an append to 5,200 held items',
                        async () => {
                            const mark = c.lines.length;
                            c.prompt('And one after that');
                            c.reply([{ type: 'text', text: 'That one is tidy as well.' }]);
                            c.turnDuration(4_000, 1);
                            append(file, c.lines.slice(mark));
                        },
                        `document.querySelector('[data-testid="phone-chat-new"]') !== null`
                    );
                    // Find over all of them, then a step that lands at the far end.
                    await view.tap('[data-testid="phone-more"]');
                    await view.waitFor(`document.querySelector('[data-testid="phone-menu-find"]') !== null`, { timeoutMs: 5000, label: 'the pane actions' });
                    await view.tap('[data-testid="phone-menu-find"]');
                    await view.waitFor(`document.activeElement?.getAttribute('data-testid') === 'phone-chat-find-field'`, { timeoutMs: 5000, label: "Find's field" }).catch(() => {});
                    report.full.find = await measure('find "fence" in 5,200 items', () => view.type('fence', { perKeyMs: 0 }), `/ of /.test(document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent ?? '')`);
                    report.full.findCount = String(await view.eval(`document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent ?? ''`));
                    const farFrom = String(await view.eval(`document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent ?? ''`));
                    report.full.findWrap = await measure(
                        'a find step round to the other end',
                        () => view.tap('[data-testid="phone-chat-find-next"]'),
                        `(document.querySelector('[data-testid="phone-chat-find-count"]')?.textContent ?? '') !== ${JSON.stringify(farFrom)} && document.querySelector('[data-find-current="true"]') !== null`,
                        10_000
                    );
                    await view.tap('[data-testid="phone-chat-find-done"]');
                    report.longTasks = JSON.parse(String(await view.eval(`JSON.stringify(window.__chatPerfTasks ?? [])`)));

                    // ── a 100 MB transcript, in a pane of its own ─────────────────────────
                    await view.send('Emulation.setCPUThrottlingRate', { rate: 1 });
                    await clearPhoneEmulation(view).catch(() => {});
                    const created = await cli.json(['pane', 'create', '--workspace', held.roster.workspace, '--json']);
                    second = String(created.pane_id ?? created.id ?? '');
                    await view.waitFor(`document.querySelector('[data-testid="pane-body-${second}"]') !== null`, { timeoutMs: 10_000, label: 'the second pane' });
                    const bigSession = new fixtures.ClaudeTranscriptBuilder({ seed: 'L0' }).sessionId;
                    const bigCwd = '/Users/drover/paddock-map';
                    const bigFile = claudeTranscriptFile(sandbox.home, bigCwd, bigSession);
                    fs.mkdirSync(path.dirname(bigFile), { recursive: true });
                    const written = await fixtures.writeLargeClaudeTranscript(bigFile, 100 * 1024 * 1024);
                    report.big = { bytes: written.bytes, turns: written.turns };
                    const nodeRead = [];
                    for (let at = 0; at < 3; at += 1) {
                        const t0 = performance.now();
                        const read = await fixtures.readTranscriptWindow(bigFile, 'claude', {});
                        nodeRead.push(Math.round((performance.now() - t0) * 10) / 10);
                        if (at === 0) report.big.windowItems = read.ok ? read.window.items.length : null;
                    }
                    report.big.daemonWindowMs = nodeRead;
                    const started = await hook(second, 'session-start', { session_id: bigSession, transcript_path: bigFile, cwd: bigCwd, hook_event_name: 'SessionStart', source: 'resume' });
                    recorder.check('the sandbox CLI named the 100 MB transcript to the second pane', started.code === 0, started.stderr || started.stdout);
                    await hook(second, 'stop', { session_id: bigSession, transcript_path: bigFile, hook_event_name: 'Stop' });
                    await view.send('Emulation.setCPUThrottlingRate', { rate: 4 });
                    report.big.open = await measure(
                        'the 100 MB transcript, open',
                        () => openPhoneOn(view, second),
                        `(document.querySelector('[data-testid="phone-session-chat-view"][data-pane-id="${second}"] [data-testid="phone-chat-list"]')?.textContent ?? '').includes(${JSON.stringify(`Paddock ${String(written.turns - 1)} is labelled.`)})`
                    );
                    const bigPages = [];
                    for (let page = 0; page < 4; page += 1) {
                        const items = Number(await view.eval(`Number(document.querySelector('[data-testid="phone-chat-view"]')?.getAttribute('data-chat-items') ?? 0)`));
                        bigPages.push(
                            await measure(
                                `100 MB page ${String(page)}`,
                                () => view.eval(`(() => { document.querySelector('[data-testid="phone-chat-list"]').scrollTop = 0; return true; })()`),
                                `Number(document.querySelector('[data-testid="phone-chat-view"]')?.getAttribute('data-chat-items') ?? 0) > ${String(items)} && document.querySelector('[data-testid="phone-chat-start"][data-start="loading"]') === null`,
                                10_000
                            )
                        );
                        await sleep(150);
                    }
                    report.big.pages = bigPages;
                    await view.send('Emulation.setCPUThrottlingRate', { rate: 1 });

                    // ── what it says ───────────────────────────────────────────────────────
                    recorder.artifact('phone-chat-perf.json', JSON.stringify(report, null, 2));
                    const pageMs = pages.map((sample) => sample.ms);
                    const stepMs = steps.map((sample) => sample.ms);
                    recorder.note(
                        `4x: ${String(report.items)} items; open ${String(report.open.ms)} ms (task ${String(report.open.taskMs)}, script ${String(report.open.scriptMs)}); page p50 ${String(pct(pageMs, 0.5))} p95 ${String(pct(pageMs, 0.95))} ms; append ${String(report.append.ms)} ms; find ${String(report.find.ms)} ms (${report.findCount}); find step p50 ${String(pct(stepMs, 0.5))} ms; A+ ${String(report.textSize.ms)} ms; mounted ${String(report.mounted)}; heap ${String(report.textSize.heapMB)} MB; long tasks ${String(report.longTasks.length)} (worst ${String(Math.max(0, ...report.longTasks))} ms)`
                    );
                    recorder.note(
                        `5,200 held (${String(report.full.items)} items, ${String(report.full.rows)} rows, ${String(report.full.mounted)} mounted, paged in ${String(report.full.pagedInMs)} ms): append ${String(report.full.append.ms)} ms (task ${String(report.full.append.taskMs)}, script ${String(report.full.append.scriptMs)}); find ${String(report.full.find.ms)} ms (task ${String(report.full.find.taskMs)}, ${report.full.findCount}); a step round the ends ${String(report.full.findWrap.ms)} ms (task ${String(report.full.findWrap.taskMs)}); A+ over ${String(report.full.mountedForSize)} mounted ${String(report.full.textSize.ms)} ms (task ${String(report.full.textSize.taskMs)}, layout ${String(report.full.textSize.layoutMs)}); heap ${String(report.full.textSize.heapMB)} MB`
                    );
                    recorder.note(
                        `100 MB (${String(report.big.bytes)} bytes, ${String(report.big.turns)} turns): node window ${JSON.stringify(report.big.daemonWindowMs)} ms for ${String(report.big.windowItems)} items; phone open ${String(report.big.open.ms)} ms (task ${String(report.big.open.taskMs)}); pages ${JSON.stringify(bigPages.map((sample) => sample.ms))} ms`
                    );
                    recorder.check(
                        'at 4x, the 5,200-item chat opens, pages, appends, finds and resizes within a phone\'s budget (open under 4 s, a page p95 under 2.5 s, an append under 3 s, a find under 2 s, a find step under 1.5 s, A+ under 1.5 s)',
                        report.open.ok && report.open.ms < 4000 && pages.every((sample) => sample.ok) && pct(pageMs, 0.95) < 2500 && report.append.ok && report.append.ms < 3000 && report.find.ok && report.find.ms < 2000 && steps.every((sample) => sample.ok) && pct(stepMs, 0.95) < 1500 && report.textSize.ok && report.textSize.ms < 1500,
                        JSON.stringify({ open: report.open, pageMs, append: report.append.ms, find: report.find.ms, stepMs, textSize: report.textSize.ms })
                    );
                    recorder.check(
                        'with all 5,200 items held at 4x: an append under 2 s, a find under 2.5 s, a step round to the far end under 2.5 s, A+ over the most rows mounted under 2.5 s, and never more than 1,000 rows mounted',
                        report.full.items >= 5200 &&
                            report.full.mounted <= 1000 &&
                            report.full.append.ok &&
                            report.full.append.ms < 2000 &&
                            report.full.find.ok &&
                            report.full.find.ms < 2500 &&
                            report.full.findWrap.ok &&
                            report.full.findWrap.ms < 2500 &&
                            report.full.textSize.ok &&
                            report.full.textSize.ms < 2500,
                        JSON.stringify(report.full)
                    );
                    recorder.check(
                        "a 100 MB transcript's newest window is read in under 200 ms and drawn by the phone at 4x in under 4 s, and its pages come in under 2.5 s",
                        Math.min(...report.big.daemonWindowMs) < 200 && report.big.open.ok && report.big.open.ms < 4000 && bigPages.every((sample) => sample.ok && sample.ms < 2500),
                        JSON.stringify(report.big)
                    );
                } finally {
                    await view.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
                    await view.eval(`(() => { window.__chatPerfTasksProbe?.disconnect(); delete window.__chatPerfTasksProbe; delete window.__chatPerfTasks; return true; })()`).catch(() => {});
                    if (second !== null) {
                        await clearPhoneEmulation(view).catch(() => {});
                        await cli.run(['pane', 'close', '--target', second]).catch(() => {});
                        await view.waitFor(`document.querySelector('[data-testid="pane-body-${second}"]') === null`, { timeoutMs: 10_000, label: 'the second pane to close' }).catch(() => {});
                    }
                    await release(view, recorder, held);
                }
            }
        },

        /**
         * T6, the file viewer (CHAT-VIEW.md §3.4, §5.2, C5): a file step's row opens the file in a
         * viewer pane the Mac never sees, Back returns, and the Mac's roster and layout are as
         * they were. And its polish: the markdown in phone type, a table with no desktop status
         * bar, code opened at the line the chat named, Find, and a picture that follows its file.
         */
        {
            id: 'phone-chat-files',
            expect:
                'A finished turn whose agent read a markdown plan and then rewrote it shows its steps as file rows, each with its file\'s kind for its icon (the doc, the table, the code, the picture), never as cards (the owner\'s report of 2026-12-05), and the doc as a "Files changed" chip. A tap on the doc\'s Read row (inside the turn\'s fold) pushes the file viewer over Chat ("‹ Chat", the file\'s name, "docs · written by Claude", "Markdown preview · read only" and "Open on the Mac" in the foot) showing the file through the existing markdown preview, read from a VIEWER PANE that `transcript-file` opened for the phone outside every layout: the phone sends one `transcript-file` naming the path the transcript holds. The preview is set in the phone\'s type, measured inside its frame: 15 px text, a 22 px title with no rule, 17 px heads, 13.5 px tables, 16 by 18 px of padding. Back closes it into Chat and sends `viewer-close`; the chip opens it again, and the system\'s back gesture (one history entry) closes it too. The table the agent read, opened from its Read row, shows the grid with none of the desktop\'s status bar (no size, Undo, Redo, Header or Go to row field), and its ⋯ has "First row is a header", ticked, and Go to row…. The code the agent read from line 40 opens there from the Read\'s row, and from the Edit\'s diff header at the change (line 63), each under three whole lines of context, its number marked and on screen. Find… from ⋯ opens a bar whose 16 px field holds the caret, finds "graze" ("1 of 9"), steps to "2 of 9" with the match selected, and Done closes it. The picture the agent read, opened by its path from its Read row, follows the file: rewritten in place at 128 × 80, the daemon tells this phone (`image-changed` for its viewer pane) and the image pane shows the new one. Throughout, the Mac (a second client of the daemon) is told nothing about the viewer panes, the picture\'s change included: no message names them, no layout or focus change arrives, and the CLI\'s pane roster is exactly what it was.',
            async run(recorder) {
                const view = viewOf();
                const fixtures = await loadChatFixtures(sandbox.root, repoRoot);
                const held = await provision(view, 'phone-chat-files');
                const { paneID } = held;
                let mac = null;
                let offFrames = null;
                let offReceived = null;
                const work = fs.realpathSync(fs.mkdtempSync(path.join(sandbox.root, 'chat-files-')));
                try {
                    // ── a workspace of the step's own, and the doc the agent writes in it ─────────
                    const doc = path.join(work, 'docs', 'rotation.md');
                    const body = [
                        '# Rotation plan, week of 15 Dec',
                        '',
                        'Three mobs over six paddocks. Moves happen at 7am.',
                        '',
                        '## Moves',
                        '',
                        '| Paddock | Mob | In | Days |',
                        '| --- | --- | --- | --- |',
                        '| Creek | B | 15 Dec | 8 |',
                        '| Hill | A | 15 Dec | 3 |',
                        '| North | A | 19 Dec | 12 |',
                        '',
                        '## Checks',
                        '',
                        '- Water at Creek trough before Mob B moves in',
                        '- Weigh Mob A on the 18th',
                        ''
                    ].join('\n');
                    fs.mkdirSync(path.dirname(doc), { recursive: true });
                    fs.writeFileSync(doc, body);
                    const sessionID = '6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d';
                    const c = new fixtures.ClaudeTranscriptBuilder({ seed: 'audit-files', sessionId: sessionID, cwd: work });
                    c.title('Rotation plan doc');
                    c.prompt("Update the rotation plan doc for next week. Keep it short.");
                    // Eight steps, so the finished turn folds the first five ("5 earlier steps") and
                    // shows its last three as rows; opened, every file step is a row that opens its
                    // file, as it is closed. First the plan as it was (SYNTHETIC, last week's).
                    const OLD_PLAN = ['# Rotation plan, week of 8 Dec', '', 'Two mobs over five paddocks.'];
                    const readDoc = c.reply([{ type: 'tool_use', name: 'Read', input: { file_path: doc } }]);
                    c.results([{ toolId: readDoc.toolIds[0], content: OLD_PLAN.join('\n'), toolUseResult: fixtures.claudeResults.readText(doc, 1, OLD_PLAN.length, OLD_PLAN.length) }]);
                    const csv = path.join(work, 'data', 'paddocks.csv');
                    fs.mkdirSync(path.dirname(csv), { recursive: true });
                    fs.writeFileSync(csv, 'paddock,mob,days\nCreek,B,8\nHill,A,3\nNorth,A,12\n');
                    const read = c.reply([{ type: 'tool_use', name: 'Read', input: { file_path: csv } }]);
                    c.results([{ toolId: read.toolIds[0], content: 'paddock,mob,days', toolUseResult: fixtures.claudeResults.readText(csv, 1, 4, 4) }]);
                    const grep = c.reply([{ type: 'tool_use', name: 'Grep', input: { pattern: 'nextMove' } }]);
                    c.results([{ toolId: grep.toolIds[0], content: 'src/rotation.js\nsrc/plan.js' }]);
                    // Code the agent read part of (lines 40 to 59) and edited at line 63: the viewer
                    // opens it at the Read's first line from its row, at the change from the diff.
                    const code = path.join(work, 'src', 'rotation.js');
                    const CHANGED = '    return Math.min(30, Math.floor(left / mob.demand));';
                    const codeLines = Array.from({ length: 90 }, (_unused, index) => {
                        const n = index + 1;
                        if (n === CODE_CHANGE_LINE) return CHANGED;
                        if (n % 10 === 5) return `export function graze${String(n)}(paddock, mob) { return paddock.cover - mob.demand; }`;
                        return `// rotation rule ${String(n)}: a paddock rests until its cover is back over 1,800 kg/ha`;
                    });
                    fs.mkdirSync(path.dirname(code), { recursive: true });
                    fs.writeFileSync(code, `${codeLines.join('\n')}\n`);
                    const readCode = c.reply([{ type: 'tool_use', name: 'Read', input: { file_path: code, offset: CODE_READ_LINE, limit: 20 } }]);
                    c.results([{ toolId: readCode.toolIds[0], content: codeLines.slice(CODE_READ_LINE - 1, CODE_READ_LINE + 19).join('\n'), toolUseResult: fixtures.claudeResults.readText(code, CODE_READ_LINE, 20, 90) }]);
                    const before = '    return Math.floor(left / mob.demand);';
                    const edit = c.reply([{ type: 'tool_use', name: 'Edit', input: { file_path: code, old_string: before, new_string: CHANGED } }]);
                    const context = (from, to) => codeLines.slice(from - 1, to).map((line) => ` ${line}`);
                    c.results([
                        {
                            toolId: edit.toolIds[0],
                            content: `The file ${code} has been updated.`,
                            toolUseResult: fixtures.claudeResults.edit(code, before, CHANGED, [
                                { oldStart: 60, oldLines: 7, newStart: 60, newLines: 7, lines: [...context(60, 62), `-${before}`, `+${CHANGED}`, ...context(64, 66)] }
                            ])
                        }
                    ]);
                    // A picture the agent read: opened by its path, the image viewer follows it.
                    const shot = path.join(work, 'shots', 'map.png');
                    const firstShot = solidPng(64, 40, [40, 110, 70]);
                    fs.mkdirSync(path.dirname(shot), { recursive: true });
                    fs.writeFileSync(shot, firstShot);
                    const readShot = c.reply([{ type: 'tool_use', name: 'Read', input: { file_path: shot } }]);
                    c.results([
                        {
                            toolId: readShot.toolIds[0],
                            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: firstShot.toString('base64') } }],
                            toolUseResult: fixtures.claudeResults.readImage(firstShot)
                        }
                    ]);
                    // The plan rewritten over last week's: the newest diff, so it opens (C3), and the
                    // doc's provenance is "written" (the last thing the agent did to it).
                    const bodyLines = body.replace(/\n$/, '').split('\n');
                    const write = c.reply([{ type: 'tool_use', name: 'Write', input: { file_path: doc, content: body } }]);
                    c.results([
                        {
                            toolId: write.toolIds[0],
                            content: `The file ${doc} has been updated successfully.`,
                            toolUseResult: fixtures.claudeResults.writeUpdate(doc, body, [
                                { oldStart: 1, oldLines: OLD_PLAN.length, newStart: 1, newLines: bodyLines.length, lines: [...OLD_PLAN.map((line) => `-${line}`), ...bodyLines.map((line) => `+${line}`)] }
                            ])
                        }
                    ]);
                    const tests = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }]);
                    c.results([{ toolId: tests.toolIds[0], content: 'Tests  12 passed (12)', toolUseResult: fixtures.claudeResults.bash('Tests  12 passed (12)\n') }]);
                    c.reply([{ type: 'text', text: 'The plan is in docs/rotation.md: three mobs, and North comes back on the 19th.' }]);
                    c.turnDuration(190_000, 8);
                    const file = await startSession(recorder, paneID, sessionID, work, c.lines);
                    await hook(paneID, 'stop', { session_id: sessionID, transcript_path: file, hook_event_name: 'Stop' });

                    // ── the Mac: a second client, and the roster as the CLI sees it ─────────────
                    mac = await openMacClient({ base: sandbox.base, runDir: sandbox.runDir, paneID, ...MAC, protocolVersion: WS_PROTOCOL_VERSION, name: 'audit-mac-files' });
                    await macGridIs(mac, MAC.cols, MAC.rows);
                    const roster = async () => (await cli.json(['pane', 'list', '--json'])).map((pane) => `${String(pane.workspace_id ?? pane.workspace_name ?? '')}/${String(pane.id)}/${String(pane.type)}`).sort();
                    const rosterBefore = await roster();

                    // The phone's own commands for files and viewers.
                    const sent = [];
                    await view.send('Network.enable');
                    offFrames = view.on('Network.webSocketFrameSent', ({ response }) => {
                        if (response?.opcode !== 1) return;
                        try {
                            const message = JSON.parse(response.payloadData);
                            const payload = message.type === 'command' ? message.payload : null;
                            if (payload !== null && (payload?.command === 'transcript-file' || String(payload?.command).startsWith('viewer-'))) {
                                sent.push({ command: payload.command, pane: payload.pane_id, path: payload.path ?? null });
                            }
                        } catch {
                            // not one of ours
                        }
                    });
                    // What the phone is told about its viewers (an image viewer's `image-changed`).
                    const received = [];
                    offReceived = view.on('Network.webSocketFrameReceived', ({ response }) => {
                        if (response?.opcode !== 1) return;
                        try {
                            const message = JSON.parse(response.payloadData);
                            if (message?.type === 'image-changed') received.push({ type: message.type, paneID: message.paneID });
                        } catch {
                            // not one of ours
                        }
                    });

                    await openPhoneOn(view, paneID);
                    const macMark = mac.messages().length;

                    // ── the doc's Read row, inside the turn's fold ─────────────────────────────
                    // The turn is the newest: its only fold is "5 earlier steps" (its Worked line at
                    // the end is a summary, not a button).
                    const fold = '[data-testid="phone-chat-list"] [data-row-key^="earlier:"] button[data-chat-part="fold"]';
                    /** A step's row by its summary, and what a tap on it does (`data-opens`: the file, or its diff). */
                    const rowFor = (summary, opens) => `[data-testid="phone-chat-list"] [data-chat-part="tool"] button[data-opens="${opens}"][aria-label^=${JSON.stringify(`${summary},`)}]`;
                    await view.waitFor(`document.querySelector('${fold}') !== null`, { timeoutMs: 8000, label: 'the turn\'s "5 earlier steps"' });
                    await view.eval(`document.querySelector('${fold}')?.scrollIntoView({ block: 'center' })`);
                    await sleep(250);
                    await view.tap(fold);
                    const docRow = rowFor('Read rotation.md', 'file');
                    await view.waitFor(`document.querySelector(${JSON.stringify(docRow)}) !== null`, { timeoutMs: 8000, label: "the doc's Read row" });
                    await view.eval(`document.querySelector(${JSON.stringify(docRow)})?.scrollIntoView({ block: 'center' })`);
                    await sleep(250);
                    await recorder.shot(view, 'phone-chat-files-rows');
                    // Every file step is a row with its file's kind for its icon, and none is a card.
                    const fileRows = JSON.parse(
                        String(
                            await view.eval(
                                `JSON.stringify({
                                    rows: Array.from(document.querySelectorAll('[data-testid="phone-chat-list"] [data-chat-part="tool"] button[data-opens]')).map((button) => [
                                        (button.getAttribute('aria-label') ?? '').split(',')[0],
                                        button.getAttribute('data-opens'),
                                        button.querySelector('[data-glyph]')?.getAttribute('data-glyph') ?? null
                                    ]),
                                    cards: document.querySelectorAll('[data-testid="phone-chat-list"] [data-chat-part="file-card"]').length
                                })`
                            )
                        )
                    );
                    const glyphOf = (summary) => fileRows.rows.find((row) => row[0] === summary) ?? null;
                    recorder.check(
                        "the turn's file steps are rows with their file's kind for an icon (the doc, the table, the code, the picture), a Read's tap opens its file, and none is a card",
                        JSON.stringify(glyphOf('Read rotation.md')) === JSON.stringify(['Read rotation.md', 'file', 'doc']) &&
                            JSON.stringify(glyphOf('Read paddocks.csv')) === JSON.stringify(['Read paddocks.csv', 'file', 'table']) &&
                            JSON.stringify(glyphOf('Read rotation.js')) === JSON.stringify(['Read rotation.js', 'file', 'code']) &&
                            JSON.stringify(glyphOf('Edited rotation.js')) === JSON.stringify(['Edited rotation.js', 'diff', 'code']) &&
                            JSON.stringify(glyphOf('Read map.png')) === JSON.stringify(['Read map.png', 'file', 'image']) &&
                            fileRows.cards === 0,
                        JSON.stringify(fileRows)
                    );
                    await view.tap(docRow);
                    const readViewer = async () =>
                        JSON.parse(
                            String(
                                await view.eval(
                                    `(() => {
                                        const v = document.querySelector('[data-testid="phone-file-viewer"]');
                                        const frame = v === null ? null : v.querySelector('iframe[data-testid^="content-iframe-"]');
                                        const doc = frame === null ? '' : String(frame.getAttribute('srcdoc') ?? '');
                                        return JSON.stringify({
                                            open: v !== null,
                                            state: v?.getAttribute('data-state') ?? null,
                                            viewer: v?.getAttribute('data-viewer') ?? null,
                                            pane: v?.getAttribute('data-viewer-pane') ?? null,
                                            title: (document.querySelector('[data-testid="phone-file-viewer-title"]')?.textContent ?? '').trim(),
                                            subtitle: (document.querySelector('[data-testid="phone-file-viewer-subtitle"]')?.textContent ?? '').trim(),
                                            kind: (document.querySelector('[data-testid="phone-file-viewer-kind"]')?.textContent ?? '').trim(),
                                            back: (document.querySelector('[data-testid="phone-file-viewer-back"]')?.textContent ?? '').trim(),
                                            mac: document.querySelector('[data-testid="phone-file-viewer-mac"]') !== null,
                                            framed: doc.includes('Rotation plan, week of 15 Dec') && doc.includes('<table')
                                        });
                                    })()`
                                )
                            )
                        );
                    await view
                        .waitFor(
                            `(() => { const f = document.querySelector('[data-testid="phone-file-viewer"] iframe[data-testid^="content-iframe-"]'); return f !== null && String(f.getAttribute('srcdoc') ?? '').includes('Rotation plan, week of 15 Dec'); })()`,
                            { timeoutMs: 10_000, label: 'the markdown preview in the file viewer' }
                        )
                        .catch(() => {});
                    await sleep(500);
                    const shown = await readViewer();
                    recorder.note(`viewer: ${JSON.stringify(shown)}; sent: ${JSON.stringify(sent)}`);
                    await recorder.shot(view, 'phone-chat-files-viewer');
                    recorder.check(
                        "a tap on the doc's Read row pushes the file viewer over Chat with the markdown preview of the file the agent wrote",
                        shown.open && shown.state === 'ready' && shown.viewer === 'markdown' && shown.framed && shown.pane !== '',
                        JSON.stringify(shown)
                    );
                    recorder.check(
                        'the viewer says "‹ Chat", the file\'s name, where it came from, what it is, and offers Open on the Mac',
                        shown.back === 'Chat' && shown.title === 'rotation.md' && shown.subtitle === 'docs · written by Claude' && shown.kind === 'Markdown preview · read only' && shown.mac,
                        JSON.stringify(shown)
                    );
                    const opens = sent.filter((frame) => frame.command === 'transcript-file');
                    recorder.check(
                        'the phone asked for it once, by pane and the path the transcript holds (transcript-file)',
                        opens.length === 1 && opens[0]?.pane === paneID && opens[0]?.path === doc,
                        JSON.stringify(sent)
                    );

                    // ── the markdown in phone type (mockup 05), measured inside the frame ───
                    const frameSelector = '[data-testid="phone-file-viewer"] iframe[data-testid^="content-iframe-"]';
                    const typeSet = await view
                        .evalInFrame(
                            frameSelector,
                            `(() => {
                                const px = (el, prop) => el === null ? null : getComputedStyle(el).getPropertyValue(prop);
                                const body = document.body;
                                const h1 = document.querySelector('h1');
                                const h2 = document.querySelector('h2');
                                const table = document.querySelector('table');
                                return JSON.stringify({
                                    body: px(body, 'font-size'),
                                    line: px(body, 'line-height'),
                                    padLeft: px(body, 'padding-left'),
                                    padTop: px(body, 'padding-top'),
                                    h1: px(h1, 'font-size'),
                                    h1Rule: px(h1, 'border-bottom-style'),
                                    h2: px(h2, 'font-size'),
                                    table: px(table, 'font-size'),
                                    sheet: document.querySelector('style[data-kelpi-document-style]') !== null
                                });
                            })()`
                        )
                        .then((text) => JSON.parse(String(text)), (error) => ({ error: String(error) }));
                    recorder.note(`the viewer's markdown, measured in its frame: ${JSON.stringify(typeSet)}`);
                    recorder.check(
                        "the markdown is set in the phone's type, not the desktop preview's: 15 px text, a 22 px title with no rule, 17 px heads, 13.5 px tables, 16 by 18 px of padding",
                        typeSet.sheet === true &&
                            typeSet.body === '15px' &&
                            typeSet.h1 === '22px' &&
                            typeSet.h1Rule === 'none' &&
                            typeSet.h2 === '17px' &&
                            typeSet.table === '13.5px' &&
                            typeSet.padLeft === '18px' &&
                            typeSet.padTop === '16px',
                        JSON.stringify(typeSet)
                    );

                    // ── Back ──────────────────────────────────────────────────────────────
                    await view.tap('[data-testid="phone-file-viewer-back"]');
                    const backed = await view
                        .waitFor(
                            `document.querySelector('[data-testid="phone-file-viewer"]') === null && document.querySelector('[data-testid="phone-session"]')?.getAttribute('data-session-view') === 'chat' && document.querySelector('[data-testid="phone-chat-view"][data-chat-status="ready"]') !== null`,
                            { timeoutMs: 8000, label: 'Back into Chat' }
                        )
                        .then(() => true, () => false);
                    await sleep(400);
                    const closes = sent.filter((frame) => frame.command === 'viewer-close');
                    recorder.check('Back closes the viewer into Chat, and the phone closes its viewer pane (viewer-close)', backed && closes.length === 1 && closes[0]?.pane === shown.pane, JSON.stringify(sent));
                    await recorder.shot(view, 'phone-chat-files-back');

                    // ── the chip, and the system's back gesture ────────────────────────────
                    const chip = '[data-testid="phone-chat-list"] [data-chat-part="files"] button[aria-label^="rotation.md"]';
                    await view.eval(`document.querySelector('${chip}')?.scrollIntoView({ block: 'center' })`);
                    await sleep(250);
                    await view.tap(chip);
                    const again = await view
                        .waitFor(`document.querySelector('[data-testid="phone-file-viewer"]')?.getAttribute('data-state') === 'ready'`, { timeoutMs: 10_000, label: 'the chip opens the viewer' })
                        .then(() => true, () => false);
                    await view.eval('history.back()');
                    const gestured = await view
                        .waitFor(`document.querySelector('[data-testid="phone-file-viewer"]') === null && document.querySelector('[data-testid="phone-session"]')?.getAttribute('data-session-view') === 'chat'`, {
                            timeoutMs: 8000,
                            label: 'the back gesture closes it'
                        })
                        .then(() => true, () => false);
                    recorder.check("the Files changed chip opens it too, and the system's back (one history entry) closes it into Chat", again && gestured, `again=${String(again)} back=${String(gestured)}`);
                    await sleep(400);

                    // ── the viewer polish: a table, code at its line, Find, a picture that follows ──
                    /** The turn's fold open, so the steps it holds are drawn (as the rows they are anywhere). */
                    const foldOpen = async () => {
                        const expanded = await view.eval(`document.querySelector('${fold}')?.getAttribute('aria-expanded') ?? ''`);
                        if (expanded === 'true') return;
                        await view.eval(`document.querySelector('${fold}')?.scrollIntoView({ block: 'center' })`);
                        await sleep(250);
                        await view.tap(fold);
                        await sleep(400);
                    };
                    const tapPart = async (selector, label) => {
                        await view.waitFor(`document.querySelector(${JSON.stringify(selector)}) !== null`, { timeoutMs: 8000, label });
                        await view.eval(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`);
                        await sleep(250);
                        await view.tap(selector);
                    };
                    const viewerOf = (kind, inner) =>
                        view
                            .waitFor(`document.querySelector('[data-testid="phone-file-viewer"][data-state="ready"][data-viewer="${kind}"] ${inner}') !== null`, { timeoutMs: 10_000, label: `the ${kind} viewer` })
                            .then(() => true, () => false);
                    const backToChat = async () => {
                        await view.tap('[data-testid="phone-file-viewer-back"]');
                        await view.waitFor(`document.querySelector('[data-testid="phone-file-viewer"]') === null`, { timeoutMs: 8000, label: 'Back into Chat' }).catch(() => {});
                        await sleep(300);
                    };

                    // A table: the grid without the desktop's status bar; ⋯ has its header row and Go to row.
                    await foldOpen();
                    await tapPart(rowFor('Read paddocks.csv', 'file'), "the table's Read row");
                    const gridShown = await viewerOf('csv', '[data-testid^="csv-grid-"]');
                    await sleep(500);
                    const table = JSON.parse(
                        String(
                            await view.eval(
                                `(() => {
                                    const v = document.querySelector('[data-testid="phone-file-viewer"]');
                                    const has = (selector) => v !== null && v.querySelector(selector) !== null;
                                    return JSON.stringify({
                                        grid: has('[data-testid^="csv-grid-"]'),
                                        status: has('[data-testid^="csv-status-"]'),
                                        undo: has('[data-testid^="csv-undo-"]'),
                                        redo: has('[data-testid^="csv-redo-"]'),
                                        header: has('[data-testid^="csv-header-toggle-"]'),
                                        goto: has('[data-testid^="csv-goto-"]'),
                                        firstCell: (v?.querySelector('[data-testid="csv-cell-1-0"]')?.textContent ?? '').trim()
                                    });
                                })()`
                            )
                        )
                    );
                    await recorder.shot(view, 'phone-chat-files-csv');
                    recorder.check(
                        "a table shows the grid without the desktop's status bar: no size, no Undo or Redo, no Header toggle, no Go to row field",
                        gridShown && table.grid && table.firstCell === 'Creek' && !table.status && !table.undo && !table.redo && !table.header && !table.goto,
                        JSON.stringify(table)
                    );
                    await view.tap('[data-testid="phone-file-viewer-menu"]');
                    await sleep(300);
                    const tableMenu = JSON.parse(
                        String(
                            await view.eval(
                                `JSON.stringify({
                                    header: document.querySelector('[data-testid="phone-file-viewer-header-row"]')?.getAttribute('aria-checked') ?? null,
                                    headerWords: (document.querySelector('[data-testid="phone-file-viewer-header-row"]')?.textContent ?? '').trim(),
                                    goTo: (document.querySelector('[data-testid="phone-file-viewer-go-to-row"]')?.textContent ?? '').trim()
                                })`
                            )
                        )
                    );
                    await recorder.shot(view, 'phone-chat-files-csv-menu');
                    recorder.check(
                        "the table's ⋯ has \"First row is a header\", ticked as the grid has it, and Go to row…",
                        tableMenu.header === 'true' && tableMenu.headerWords === 'First row is a header' && tableMenu.goTo === 'Go to row…',
                        JSON.stringify(tableMenu)
                    );
                    await view.tap('[data-testid="phone-file-viewer-menu"]');
                    await sleep(200);
                    await backToChat();

                    /** Where a code viewer opened, whether its line is on screen, and the three lines above it. */
                    const readLine = async () =>
                        JSON.parse(
                            String(
                                await view.eval(
                                    `(() => {
                                        const v = document.querySelector('[data-testid="phone-file-viewer"]');
                                        const area = v?.querySelector('[data-testid="phone-file-viewer-text"] textarea') ?? null;
                                        const mark = v?.querySelector('[data-testid="phone-file-viewer-text"] [data-marked="true"]') ?? null;
                                        const a = area?.getBoundingClientRect();
                                        const m = mark?.getBoundingClientRect();
                                        const open = Number(v?.getAttribute('data-open-line') ?? 0);
                                        const gutter = v?.querySelector('[data-testid="content-gutter-' + (v?.getAttribute('data-viewer-pane') ?? '') + '"]') ?? null;
                                        const context = Array.from(gutter?.querySelectorAll('div > div') ?? []).find((row) => (row.textContent ?? '').trim() === String(open - 3));
                                        const c = context?.getBoundingClientRect();
                                        return JSON.stringify({
                                            open: v?.getAttribute('data-open-line') ?? null,
                                            marked: (mark?.textContent ?? '').trim(),
                                            scrollTop: Math.round(area?.scrollTop ?? 0),
                                            onScreen: a !== undefined && m !== undefined && m.top >= a.top && m.bottom <= a.bottom,
                                            contextOnScreen: a !== undefined && c !== undefined && c.top >= a.top - 1 && c.top < a.top + 40
                                        });
                                    })()`
                                )
                            )
                        );

                    // Code from the Read's row: at the line the Read started at (its offset).
                    await foldOpen();
                    await tapPart(rowFor('Read rotation.js', 'file'), "the code Read's row");
                    const readShown = await viewerOf('text', 'textarea');
                    await sleep(600);
                    const fromRead = await readLine();
                    recorder.check(
                        `code opened from a partial Read's row opens at the Read's first line (${String(CODE_READ_LINE)}) under three whole lines of context, on screen, its number marked`,
                        readShown && fromRead.open === String(CODE_READ_LINE) && fromRead.marked === String(CODE_READ_LINE) && fromRead.onScreen && fromRead.contextOnScreen && fromRead.scrollTop > 0,
                        JSON.stringify(fromRead)
                    );
                    await backToChat();

                    // Code from the Edit's diff header: at the change, from the hunk's line numbers.
                    await foldOpen();
                    await tapPart(rowFor('Edited rotation.js', 'diff'), "the Edit's row (its diff)");
                    await tapPart('[data-testid="phone-chat-list"] [data-chat-part="diff"] button[aria-label^="Open rotation.js"]', "the diff's header");
                    const editShown = await viewerOf('text', 'textarea');
                    await sleep(600);
                    const fromEdit = await readLine();
                    await recorder.shot(view, 'phone-chat-files-code-line');
                    recorder.check(
                        `code opened from an Edit's diff header opens at the change (line ${String(CODE_CHANGE_LINE)}) under three whole lines of context, on screen, its number marked`,
                        editShown && fromEdit.open === String(CODE_CHANGE_LINE) && fromEdit.marked === String(CODE_CHANGE_LINE) && fromEdit.onScreen && fromEdit.contextOnScreen && fromEdit.scrollTop > 0,
                        JSON.stringify(fromEdit)
                    );

                    // Find…, from ⋯: the field takes the caret, finds, steps, and Done closes it.
                    await view.tap('[data-testid="phone-file-viewer-menu"]');
                    await sleep(300);
                    await view.tap('[data-testid="phone-file-viewer-find"]');
                    const findOpened = JSON.parse(
                        String(
                            await view.eval(
                                `JSON.stringify({
                                    focused: document.activeElement?.getAttribute('data-testid') ?? '',
                                    size: getComputedStyle(document.querySelector('[data-testid="phone-file-viewer-find-field"]') ?? document.body).fontSize,
                                    menu: document.querySelector('[data-testid="phone-file-viewer-menu-sheet"]') !== null
                                })`
                            )
                        )
                    );
                    await view.insertText('graze');
                    await sleep(300);
                    const countOf = async () => String(await view.eval(`(document.querySelector('[data-testid="phone-file-viewer-find-count"]')?.textContent ?? '').trim()`));
                    const firstCount = await countOf();
                    await view.tap('[data-testid="phone-file-viewer-find-next"]');
                    await sleep(300);
                    const secondCount = await countOf();
                    const selected = String(await view.eval(`(() => { const t = document.querySelector('[data-testid="phone-file-viewer-text"] textarea'); return t === null ? '' : t.value.slice(t.selectionStart, t.selectionEnd); })()`));
                    await recorder.shot(view, 'phone-chat-files-find');
                    await view.tap('[data-testid="phone-file-viewer-find-done"]');
                    const findClosed = await view
                        .waitFor(`document.querySelector('[data-testid="phone-file-viewer-find-bar"]') === null`, { timeoutMs: 4000, label: 'Find closes' })
                        .then(() => true, () => false);
                    recorder.check(
                        "Find… opens a bar under the header whose 16 px field holds the caret, finds every match (\"1 of 9\"), steps to the next, and Done closes it",
                        findOpened.focused === 'phone-file-viewer-find-field' && findOpened.size === '16px' && !findOpened.menu && firstCount === '1 of 9' && secondCount === '2 of 9' && selected === 'graze' && findClosed,
                        JSON.stringify({ ...findOpened, firstCount, secondCount, selected, findClosed })
                    );
                    await backToChat();

                    // A picture opened by its path: rewritten in place, the viewer shows the new one.
                    await foldOpen();
                    await tapPart(rowFor('Read map.png', 'file'), "the picture's Read row");
                    const imageShown = await viewerOf('image', 'img[data-testid^="image-pane-img-"]');
                    await sleep(400);
                    const readImage = async () =>
                        JSON.parse(
                            String(
                                await view.eval(
                                    `(() => {
                                        const v = document.querySelector('[data-testid="phone-file-viewer"]');
                                        const img = v?.querySelector('img[data-testid^="image-pane-img-"]') ?? null;
                                        return JSON.stringify({
                                            pane: v?.getAttribute('data-viewer-pane') ?? '',
                                            src: img?.getAttribute('src') ?? '',
                                            width: img?.naturalWidth ?? 0,
                                            caption: (v?.querySelector('[data-testid^="image-pane-caption-"]')?.textContent ?? '').trim()
                                        });
                                    })()`
                                )
                            )
                        );
                    const imageBefore = await readImage();
                    await recorder.shot(view, 'phone-chat-files-image');
                    fs.writeFileSync(shot, solidPng(128, 80, [200, 150, 60]));
                    const refreshed = await view
                        .waitFor(`(() => { const img = document.querySelector('[data-testid="phone-file-viewer"] img[data-testid^="image-pane-img-"]'); return img !== null && img.naturalWidth === 128 && (img.getAttribute('src') ?? '').includes('?v='); })()`, {
                            timeoutMs: 10_000,
                            label: 'the picture reloads'
                        })
                        .then(() => true, () => false);
                    await sleep(300);
                    const imageAfter = await readImage();
                    await recorder.shot(view, 'phone-chat-files-image-refreshed');
                    const imageTold = received.filter((message) => message.type === 'image-changed' && message.paneID === imageBefore.pane);
                    recorder.check(
                        'a picture opened by its path follows the file: rewritten in place, the daemon tells this phone (image-changed for its viewer pane) and the image pane shows the new one',
                        imageShown && imageBefore.width === 64 && imageBefore.caption.startsWith('64 × 40') && refreshed && imageAfter.caption.startsWith('128 × 80') && imageTold.length >= 1,
                        JSON.stringify({ imageBefore, imageAfter, told: imageTold.length })
                    );
                    await backToChat();

                    // ── the Mac saw nothing ──────────────────────────────────────────────────
                    const viewerPanes = new Set(sent.filter((frame) => frame.command === 'viewer-close').map((frame) => frame.pane));
                    const openedAll = sent.filter((frame) => frame.command === 'transcript-file');
                    const told = mac.messages().slice(macMark);
                    const events = told.filter((message) => message.type === 'delta').flatMap((message) => message.events ?? []);
                    const named = told.filter((message) => [...viewerPanes].some((pane) => JSON.stringify(message).includes(pane)));
                    const moved = events.filter((event) => event.kind === 'layout-changed' || event.kind === 'focus-changed' || event.kind === 'pane-removed' || (event.kind === 'pane-upserted' && event.paneID !== paneID));
                    const rosterAfter = await roster();
                    recorder.note(`the Mac was told, since the phone opened Chat: ${String(told.length)} messages, ${String(events.length)} events (${[...new Set(events.map((event) => event.kind))].join(', ')})`);
                    recorder.check(
                        'the Mac is told nothing of the viewer panes (the picture\'s change included): no message names them, and no layout, focus or pane change arrives',
                        openedAll.length === 6 && viewerPanes.size === openedAll.length && named.length === 0 && moved.length === 0,
                        `opened=${String(openedAll.length)} viewers=${JSON.stringify([...viewerPanes])} named=${JSON.stringify(named).slice(0, 400)} moved=${JSON.stringify(moved).slice(0, 400)}`
                    );
                    recorder.check("the Mac's pane roster is exactly what it was (the CLI's pane list)", JSON.stringify(rosterAfter) === JSON.stringify(rosterBefore), `before=${JSON.stringify(rosterBefore)} after=${JSON.stringify(rosterAfter)}`);
                } finally {
                    offFrames?.();
                    offReceived?.();
                    await view.send('Network.disable').catch(() => {});
                    mac?.close();
                    await release(view, recorder, held);
                    fs.rmSync(work, { recursive: true, force: true });
                }
            }
        }
    ];
}
