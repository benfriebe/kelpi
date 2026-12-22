/**
 * "add standard right click features to the web panes": a right-click on a web pane's page did
 * nothing at all, because Electron gives a page no menu and the shell never listened for one.
 *
 * Every press here is a real right-click dispatched over CDP into the page's own target, so
 * Chromium decides what was under it. The menu is native, so it is read and clicked through the
 * harness channel, which holds it instead of opening it at the machine's own pointer.
 *
 * Not driven: Save Image As… (its row only; choosing it opens the system's Save dialog) and
 * Speech / Services (`role` rows, which run inside AppKit).
 */

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { connect, listTargets } from '../ui-audit/lib/cdp.mjs';

export const covers = [
    'packages/shell/src/webhost/page-menu.ts',
    'packages/shell/src/webhost/tab.ts',
    'packages/shell/src/webhost/index.ts',
    'packages/shell/src/menu-present.ts',
    'packages/shell/src/harness.ts',
    'packages/shell/src/main.ts'
];

/** CDP has to deliver a press into the native view, which an occluded window drops (#206). */
export const windowPlacement = 'offscreen';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
);

/** Two seconds of silence, 8-bit mono at 8 kHz. */
function silence() {
    const samples = 16_000;
    const wav = Buffer.alloc(44 + samples, 128);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + samples, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32);
    wav.writeUInt16LE(8, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(samples, 40);
    return wav;
}

const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><title>Right Click Fixture</title>
<style>body{margin:0;font:16px/1.5 system-ui}body>*{position:absolute;left:20px;margin:0}</style></head><body>
<a id="link" href="/second" style="top:20px">second page</a>
<a href="/second" style="top:60px"><img id="image" src="/pixel.png" width="60" height="40"></a>
<input id="field" value="hello field" style="top:120px;width:160px">
<p id="words" style="top:160px">selectable</p>
<audio id="audio" controls src="/silence.wav" style="top:200px;width:260px;height:54px"></audio>
<div id="own" style="top:270px;width:200px;height:40px;background:#ddd">own menu</div>
<div id="empty" style="top:330px;width:200px;height:60px"></div>
<script>document.getElementById('own').addEventListener('contextmenu', (event) => event.preventDefault());</script>
</body></html>`;
/** Where a page goes while its menu is still open: a field with the caret already in it. */
const NEXT = `<!doctype html><html><head><meta charset="utf-8"><title>Next Page</title></head><body>
<input id="next" value="untouched"><script>const next = document.getElementById('next'); next.focus(); next.setSelectionRange(0, 0);</script>
</body></html>`;
const SECOND = '<!doctype html><html><head><meta charset="utf-8"><title>Second Page</title></head><body>second</body></html>';

export default async function ({ cli, harness, shell, rec, d, sleep, sandbox }) {
    if (shell === null || sandbox === undefined) {
        rec.check('this scenario needs the sandbox this runner boots', false, 'run it without --attach');
        return;
    }

    const server = http.createServer((request, response) => {
        const [type, body] =
            request.url === '/pixel.png'
                ? ['image/png', PNG]
                : request.url === '/silence.wav'
                  ? ['audio/wav', silence()]
                  : [
                        'text/html; charset=utf-8',
                        request.url === '/second' ? SECOND : request.url === '/next' ? NEXT : FIXTURE
                    ];
        response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
        response.end(body);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${String(server.address().port)}`;
    const fixtureURL = `${base}/`;
    const secondURL = `${base}/second`;

    const clipboardBefore = (await harness.clipboardRead()).text;
    let paneID = null;
    let native = null;
    try {
        const opened = await cli.ok(['web', 'open', fixtureURL]);
        paneID = (/open ok:\s*([0-9a-f-]{36})/i.exec(opened) ?? [])[1] ?? null;
        rec.check('a web pane opened on the fixture', paneID !== null, opened.trim());
        if (paneID === null) return;
        const placed = await d.settle(
            () => shell.lines.some((line) => line.includes(`web pane ${paneID} view owner=main`)),
            { ceilingMs: 20_000, intervalMs: 50 }
        );
        rec.check('its view is in the shell window', placed);
        if (!placed) return;

        let found = null;
        await d.settle(
            async () => {
                found = (await listTargets(sandbox.debugPort)).find((target) => target.type === 'page' && target.url === fixtureURL) ?? null;
                return found !== null;
            },
            { ceilingMs: 10_000 }
        );
        rec.check('the page has its own CDP target', found !== null);
        if (found === null) return;
        native = await connect(found.webSocketDebuggerUrl, { repoRoot });
        await d.settle(async () => (await native.eval(`document.readyState`)) === 'complete', { ceilingMs: 10_000 });

        const menusShown = () => shell.lines.filter((line) => line.includes(`web pane ${paneID}: right-click menu for`)).length;
        /** Right-click the middle of `selector`; the menu's labels, or null when none came up. */
        const rightClick = async (selector, ceilingMs = 5_000) => {
            const before = menusShown();
            const at = JSON.parse(
                String(
                    await native.eval(`(() => {
                        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
                        return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
                    })()`)
                )
            );
            await native.clickAt(at.x, at.y, { button: 'right' });
            if (!(await d.settle(() => menusShown() > before, { ceilingMs, intervalMs: 25 }))) return null;
            const { items } = await harness.contextMenu();
            return (items ?? []).filter((item) => item.type !== 'separator');
        };
        const choose = (label) => harness.contextMenuClick({ path: [label] });
        const labels = (items) => (items ?? []).map((item) => item.label);
        const has = (items, ...wanted) => wanted.every((label) => labels(items).includes(label));
        const clipboardIs = (text) =>
            d.settle(async () => (await harness.clipboardRead()).text === text, { ceilingMs: 3_000, intervalMs: 50 });
        const tabs = async () => JSON.parse((await cli.run(['web', 'tabs', '--target', paneID, '--json'])).stdout);

        // ── a link ────────────────────────────────────────────────────────────────────────
        let menu = await rightClick('#link');
        rec.check(
            'a right-click on a link opens a menu with the link rows',
            has(menu, 'Open Link in New Tab', 'Open Link in Browser', 'Copy Link', 'Inspect Element'),
            JSON.stringify(labels(menu))
        );
        if (menu === null) return;
        await choose('Copy Link');
        rec.check('Copy Link puts its address on the clipboard', await clipboardIs(secondURL), (await harness.clipboardRead()).text);

        const opens = (await harness.counters()).externalOpens;
        await rightClick('#link');
        await choose('Open Link in Browser');
        const after = await harness.counters();
        rec.check(
            'Open Link in Browser hands it to the default browser',
            after.externalOpens === opens + 1 && after.lastExternalUrl === secondURL,
            JSON.stringify({ externalOpens: after.externalOpens, lastExternalUrl: after.lastExternalUrl })
        );

        await rightClick('#link');
        await choose('Open Link in New Tab');
        let open = [];
        const added = await d.settle(
            async () => {
                open = await tabs();
                return open.length === 2;
            },
            { ceilingMs: 8_000, intervalMs: 100 }
        );
        rec.check(
            'Open Link in New Tab adds a background tab in the same pane',
            added && open.some((tab) => tab.url === secondURL && tab.active !== true) && open.find((tab) => tab.active === true)?.url === fixtureURL,
            JSON.stringify(open)
        );

        // ── a linked image ────────────────────────────────────────────────────────────────
        menu = await rightClick('#image');
        rec.check(
            'a linked image gets the link rows and the image rows',
            has(menu, 'Copy Link', 'Open Image in New Tab', 'Save Image As…', 'Copy Image', 'Copy Image Address'),
            JSON.stringify(labels(menu))
        );
        await choose('Copy Image Address');
        rec.check('Copy Image Address copies it', await clipboardIs(`${base}/pixel.png`), (await harness.clipboardRead()).text);
        await rightClick('#image');
        await choose('Copy Image');
        rec.check('Copy Image replaces that text with the picture', await clipboardIs(''), (await harness.clipboardRead()).text);

        // ── a text field ──────────────────────────────────────────────────────────────────
        const field = () => native.eval(`document.getElementById('field').value`);
        const fieldIs = (value) => d.settle(async () => (await field()) === value, { ceilingMs: 3_000, intervalMs: 50 });
        menu = await rightClick('#field');
        rec.check(
            'a text field gets the editing rows',
            has(menu, 'Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Paste and Match Style', 'Select All'),
            JSON.stringify(labels(menu))
        );
        rec.check('Undo is greyed while there is nothing to undo', menu?.find((item) => item.label === 'Undo')?.enabled === false);
        await choose('Select All');
        await sleep(100);
        await rightClick('#field');
        await choose('Cut');
        rec.check('Select All then Cut empties the field', await fieldIs(''), JSON.stringify(await field()));
        rec.check('and the text is on the clipboard', await clipboardIs('hello field'), (await harness.clipboardRead()).text);
        await harness.clipboardWrite('pasted text');
        await rightClick('#field');
        await choose('Paste');
        rec.check('Paste types the clipboard into the field', await fieldIs('pasted text'), JSON.stringify(await field()));
        await rightClick('#field');
        await choose('Undo');
        rec.check('Undo takes the paste back', await fieldIs(''), JSON.stringify(await field()));

        // ── words ─────────────────────────────────────────────────────────────────────────
        await native.eval(`getSelection().selectAllChildren(document.getElementById('words'))`);
        menu = await rightClick('#words');
        rec.check('selected text can be copied', has(menu, 'Copy') && !has(menu, 'Cut') && !has(menu, 'Reload'), JSON.stringify(labels(menu)));
        await choose('Copy');
        rec.check('Copy copies the selection', await clipboardIs('selectable'), (await harness.clipboardRead()).text);
        await native.eval(`getSelection().removeAllRanges()`);

        // ── a player ──────────────────────────────────────────────────────────────────────
        const player = async () =>
            JSON.parse(String(await native.eval(`(() => { const a = document.getElementById('audio'); return JSON.stringify({ paused: a.paused, muted: a.muted, loop: a.loop }); })()`)));
        await rightClick('#audio');
        await choose('Loop');
        await rightClick('#audio');
        await choose('Mute');
        menu = await rightClick('#audio');
        rec.check(
            'a player gets the playback rows, showing the state they changed',
            has(menu, 'Play', 'Unmute', 'Loop', 'Show Controls', 'Copy Audio Address') &&
                menu?.find((item) => item.label === 'Loop')?.checked === true,
            JSON.stringify(menu?.map((item) => [item.label, item.checked]))
        );
        await choose('Play');
        const playing = await d.settle(async () => (await player()).paused === false, { ceilingMs: 3_000, intervalMs: 50 });
        rec.check('Play plays it', playing, JSON.stringify(await player()));
        await native.eval(`document.getElementById('audio').pause()`);

        // ── a page with its own menu ──────────────────────────────────────────────────────
        menu = await rightClick('#own', 1_000);
        rec.check(
            'a page that handles the right-click itself gets no Kelpi menu',
            menu === null && (await harness.contextMenu()).items === null,
            JSON.stringify(labels(menu))
        );

        // ── the page itself ───────────────────────────────────────────────────────────────
        menu = await rightClick('#empty');
        rec.check(
            'an empty part of the page gets the page rows',
            has(menu, 'Back', 'Forward', 'Reload', 'Copy Page URL', 'Open Page in Browser', 'Select All'),
            JSON.stringify(labels(menu))
        );
        await choose('Copy Page URL');
        rec.check('Copy Page URL copies the address', await clipboardIs(fixtureURL), (await harness.clipboardRead()).text);
        await native.eval(`document.title = 'Changed'; window.beforeReload = true`);
        await rightClick('#empty');
        await choose('Reload');
        const reloaded = await d.settle(
            async () => (await native.eval(`document.readyState === 'complete' && window.beforeReload === undefined`)) === true,
            { ceilingMs: 8_000, intervalMs: 100 }
        );
        rec.check('Reload reloads the page', reloaded);

        // ── the page moves on while its menu is open ──────────────────────────────────────
        const goNext = async () => {
            await cli.ok(['web', 'navigate', `${base}/next`, '--target', paneID]);
            return await d.settle(async () => (await native.eval(`document.getElementById('next')?.value`)) === 'untouched', {
                ceilingMs: 8_000,
                intervalMs: 50
            });
        };
        await harness.clipboardWrite('meant for the first page');
        await rightClick('#field');
        rec.check('the page navigated with its menu open', await goNext());
        await choose('Paste');
        await sleep(400);
        const next = await native.eval(`document.getElementById('next').value`);
        rec.check('Paste from the old menu does not reach the new page', next === 'untouched', JSON.stringify(next));
        await cli.ok(['web', 'navigate', fixtureURL, '--target', paneID]);
        await d.settle(async () => (await native.eval(`document.getElementById('link') !== null && document.readyState === 'complete'`)) === true, {
            ceilingMs: 8_000,
            intervalMs: 50
        });
        await rightClick('#link');
        await goNext();
        await choose('Copy Link');
        rec.check('Copy Link still copies the link that was clicked', await clipboardIs(secondURL), (await harness.clipboardRead()).text);

        // Last: dev tools take a slice of the pane.
        await rightClick('#next');
        await choose('Inspect Element');
        const inspecting = await d.settle(
            async () => (await listTargets(sandbox.debugPort)).some((target) => target.url.startsWith('devtools://')),
            { ceilingMs: 8_000, intervalMs: 100 }
        );
        rec.check('Inspect Element opens the dev tools', inspecting);
        for (const line of shell.lines.filter((line) => /page-menu/.test(line))) rec.note(line.trim());
        rec.check('no menu action failed in the shell', !shell.lines.some((line) => /page-menu/.test(line)));
    } finally {
        native?.close();
        if (paneID !== null) await cli.run(['pane', 'close', '--target', paneID]);
        await harness.clipboardWrite(clipboardBefore);
        server.close();
    }
}
