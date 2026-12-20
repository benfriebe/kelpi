/**
 * Touch a Codex-style OSC 8 title under mouse reporting. The terminal records every
 * input byte. The harness intercepts the browser launch from the phone's Open link.
 */
import fs from 'node:fs';
import path from 'node:path';

export const windowPlacement = 'offscreen';
export const covers = [
    'packages/client/src/phone/PhoneShell.tsx',
    'packages/client/src/state/clipboard.ts',
    'packages/client/src/terminal/ClipboardPill.tsx',
    'packages/client/src/terminal/TerminalPane.tsx',
    'packages/client/src/terminal/link-hover.ts',
    'packages/client/src/terminal/touch-scroll.ts',
    'packages/client/src/terminal/mouse.ts',
    'packages/client/src/terminal/KeyBar.tsx'
];

const URL = 'https://example.com/project/pull/123?diff=split&view=all#review';
const PLACE = 'kelpi.phone.last-place';

export default async function ({ page, cli, sandbox, rec, d, harness }) {
    const saved = await page.eval(`localStorage.getItem('${PLACE}')`);
    const workspace = JSON.parse(await cli.ok(['workspace', 'create', '--focus', '--name', 'Phone links', '--path', sandbox.work, '--json']));
    const id = workspace.workspace_id;
    try {
        const pane = JSON.parse(await cli.ok(['pane', 'list', '--workspace', id, '--json']))[0].id;
        // CUP puts a title at row 4, columns 4–14. Save clicks as they arrive, without echo.
        const log = path.join(sandbox.work, 'phone-link-input');
        const script = path.join(sandbox.work, 'phone-link.sh');
        fs.writeFileSync(script, [
            'stty -echo -icanon min 1 time 0',
            `printf '\\033[?1049h\\033[?1000h\\033[?1006h\\033[2J\\033[4;4H\\033]8;;${URL}\\033\\\\View review\\033]8;;\\033\\\\'`,
            'dd of="$1" bs=1 count=512 2>/dev/null'
        ].join('\n'));
        await cli.ok(['pane', 'send', '--target', pane, `sh "${script}" "${log}"`]);
        // Attach the phone to existing output. A replay can preserve the title while
        // only the daemon still knows about the hyperlink.
        // dd opens the input log only after printf has written the title.
        const drawn = await d.settle(async () => fs.existsSync(log), { ceilingMs: 5_000 });
        rec.check('the Codex-style terminal is running before the phone attaches', drawn);
        if (!drawn) return;
        await page.eval(`localStorage.setItem('${PLACE}', JSON.stringify({ host: 'origin', workspaceID: '${id}' }))`);
        await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        const root = `[data-pane-id="${pane}"][data-terminal-status="live"]`;
        const compose = `document.querySelector('[data-phone-typing="compose"] ${root}') && !document.querySelector('[data-terminal-key-bar]')`;
        const ready = await d.settleDom(page, compose, { ceilingMs: 10_000 });
        rec.check('the phone is in compose mode with no key bar', ready, ready ? '' : await page.eval(`JSON.stringify({
            form: document.documentElement.dataset.formFactor, title: document.querySelector('[data-testid="phone-switcher-pill-title"]')?.textContent,
            typing: document.querySelector('[data-phone-typing]')?.dataset.phoneTyping,
            terminals: Array.from(document.querySelectorAll('[data-terminal-status]'), el => [el.dataset.paneId, el.dataset.terminalStatus]), expected: '${pane}'
        })`));
        if (!ready) return;

        const tracking = await d.settleDom(page, `document.querySelector('${root}[data-terminal-mouse="vt200"] canvas')`, { ceilingMs: 8_000 });
        rec.check('the terminal has drawn the TUI and enabled mouse reporting', tracking);
        if (!tracking) return;
        const grid = await page.eval(`(() => {
            const root = document.querySelector('${root}');
            const [w, h] = root.dataset.terminalCell.split('x').map(Number);
            const { left, top } = root.querySelector('canvas').getBoundingClientRect();
            return { left, top, w, h };
        })()`);
        const tapColumn = (col) => page.tap({ x: grid.left + (col - 0.5) * grid.w, y: grid.top + 3.5 * grid.h });
        const bytes = () => fs.readFileSync(log, 'utf8');
        const before = await harness.counters();
        await tapColumn(8);
        const open = '[data-terminal-copy-pill] a';
        const offered = await d.settleDom(page, `document.querySelector('${open}')?.href === ${JSON.stringify(URL)} && document.querySelector('[data-terminal-copy-pill] button')?.textContent === 'Copy link'`, { ceilingMs: 4_000 });
        rec.check('the title offers Open and Copy link with the full URL and keeps compose mode', offered && Boolean(await page.eval(compose)));
        rec.check('the tap sent no click to the terminal and launched no browser', bytes() === '' && (await harness.counters()).externalOpens === before.externalOpens, JSON.stringify(bytes()));
        if (!offered) return;
        await rec.shot(page, 'phone-terminal-link');
        rec.check('the gap between actions still hits the terminal', await page.eval(`(() => {
            const link = document.querySelector('${open}').getBoundingClientRect();
            const button = document.querySelector('[data-terminal-copy-pill] button').getBoundingClientRect();
            return Boolean(document.elementFromPoint((link.right + button.left) / 2, link.top + link.height / 2)?.closest('[data-terminal-host]'));
        })()`));
        await page.tap(open);
        const opened = await d.settle(async () => (await harness.counters()).externalOpens > before.externalOpens, { ceilingMs: 3_000 });
        const after = await harness.counters();
        rec.check('tapping Open hands the exact URL to the browser once', opened && after.externalOpens === before.externalOpens + 1 && after.lastExternalUrl === URL, after.lastExternalUrl);

        await tapColumn(22);
        const click = '\x1b[<0;22;4M\x1b[<0;22;4m';
        rec.check('only the tap beside the link reached the terminal', await d.settle(async () => bytes() === click, { ceilingMs: 3_000 }), JSON.stringify(bytes()));

        await page.tap('[data-testid="phone-composer-keys"]');
        const raw = await d.settleDom(page, `document.querySelector('[data-phone-typing="raw"] [data-terminal-key-bar]')`);
        rec.check('the key bar is visible in raw mode', raw);
        if (!raw) return;
        // Capture the text at the browser boundary without overwriting the user's clipboard.
        await page.eval(`window.__savedWriteText = navigator.clipboard.writeText;
            navigator.clipboard.writeText = async text => { window.__phoneLink = text; };`);
        try {
            await tapColumn(8);
            const copy = '[data-terminal-copy-pill] button';
            const available = await d.settleDom(page, `document.querySelector('${copy}')?.textContent === 'Copy link'`);
            rec.check('the same link offers Copy above the key bar', available);
            if (!available) return;
            await page.tap(copy);
            const copied = await d.settleDom(page, `window.__phoneLink === ${JSON.stringify(URL)} && !document.querySelector('${copy}')`);
            rec.check('Copy receives the full URL without a host click or browser launch', copied && bytes() === click && (await harness.counters()).externalOpens === after.externalOpens);
        } finally {
            await page.eval('navigator.clipboard.writeText = window.__savedWriteText; delete window.__savedWriteText; delete window.__phoneLink');
        }
    } finally {
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 });
        await page.send('Emulation.clearDeviceMetricsOverride');
        await page.eval(saved === null ? `localStorage.removeItem('${PLACE}')` : `localStorage.setItem('${PLACE}', ${JSON.stringify(saved)})`);
        await cli.run(['workspace', 'delete', id, '--force']);
    }
}
