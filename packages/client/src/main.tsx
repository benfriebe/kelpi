/**
 * Browser entrypoint: resolve the daemon, build the runtime, mount the app.
 *
 * Deliberately thin — everything interesting is `App.tsx` (assembly) and `state/bridge.ts`
 * (the connection + command + PTY + store wiring). The three things that can only happen here:
 *
 *   1. **Target resolution.** Same-origin by default (the daemon serves this bundle);
 *      `?daemon=` / `?token=` override and are remembered, then stripped from the address bar
 *      so a token does not sit in the history or a screenshot (`app/config.ts`).
 *   2. **The xterm stylesheet.** The fallback engine (`VITE_TERMINAL_ENGINE=xterm`) needs its
 *      CSS loaded by the host page; ghostty-web needs none, so it is imported only when that
 *      engine is selected and never ships in the default bundle.
 *   3. **No `StrictMode`.** Its double-invoked effects would connect, dispose and re-connect the
 *      runtime on every mount — and `dispose()` is terminal for a `KelpiConnection` (it stops the
 *      reconnect loop by design). The app is mounted once, for the life of the page.
 */

import { createRoot } from 'react-dom/client';

import { App } from './App';
import { resolveDaemonTarget, sanitizedSearch, syncTokenHandoff, tokenHandoffContext } from './app/config';
import { bindFormFactorAttribute, bindKeyboardViewport } from './chrome';
import { createAttentionSignal } from './chrome/attention';
import { setAssetCredentialToken } from './content/asset-credential';
import { launchedStandalone } from './pwa/push';
import { registerServiceWorker } from './pwa/register';
import { createKelpiRuntime } from './state';
import { configuredTerminalEngine, loadTerminalFonts } from './terminal';
import { readShellWindowID } from './webpane/shell-window';
import './styles.css';

// Start the bundled terminal font before anything renders. `@font-face` is lazy, and a pane
// that measures its cell against the fallback face computes columns the engine cannot draw —
// so every pane awaits this same promise (`terminal/fonts.ts`). Kicking it off here means the
// first pane usually finds it already settled instead of waiting a frame for the fetch.
void loadTerminalFonts();

const target = resolveDaemonTarget();

const insideShell = readShellWindowID() !== null;

// #507: a Safari tab keeps the token in a cookie too, because that is the only thing iOS copies
// into a Home Screen app as it is added; the app, once it has adopted it, deletes it
// (`app/config.ts`). Before the address-bar strip below, so the first visit writes it.
syncTokenHandoff(
    target.token,
    tokenHandoffContext({
        shell: insideShell,
        standalone: launchedStandalone(),
        https: typeof location !== 'undefined' && location.protocol === 'https:'
    })
);

// Derive the pane-assets credential from the token BEFORE anything renders: content panes
// rewrite their `<base href>` through it (`content/asset-credential.ts`), and it must be in
// place by the time the first mirror arrives.
setAssetCredentialToken(target.token);

// The credentials are remembered; take them out of the visible URL.
if (target.fromQuery && typeof history !== 'undefined' && typeof location !== 'undefined') {
    const search = sanitizedSearch(location.search);
    history.replaceState(null, '', `${location.pathname}${search}${location.hash}`);
}

if (configuredTerminalEngine() === 'xterm') {
    await import('@xterm/xterm/css/xterm.css');
}

// agent-lifecycle.md §7.1 (issue #57 agl-m2): the daemon's `attention-request` is the dock
// bounce's trigger, and a plain browser tab has no dock. Its equivalent is a one-shot title
// flash while the tab is unfocused (`chrome/attention.ts`). Browser only: inside the Electron
// shell the same broadcast already bounces the dock (`shell/status.ts`), and that window's
// title is the shell's to manage.
const attention = insideShell ? null : createAttentionSignal();

const runtime = createKelpiRuntime({
    url: target.url,
    token: target.token,
    client: { kind: 'browser', name: 'kelpi-web' },
    ...(attention === null ? {} : { onAttention: () => attention.request() }),
    // agent-lifecycle.md §7.5 (#363): inside the Electron shell its main process posts every
    // desktop notification natively, from its own status connection (`shell/src/status.ts`),
    // so this page posts none. The shell grants the page the `notifications` permission, so the
    // renderer's manager used to post a Web Notification for the same broadcast, and macOS
    // showed two banners for every waiting, agent and OSC notification. A browser tab keeps its
    // manager: there it is the only presenter.
    ...(insideShell ? { notifications: null } : {})
});

// `data-form-factor` on `<html>`, before the first render and kept current for the life of the
// page: the phone program's one signal, published where CSS, the live audit and any non-React
// caller can read it (`chrome/form-factor.ts`). Desktop is unaffected - it writes `desktop`.
bindFormFactorAttribute();

// C7: `data-keyboard-viewport` beside it, and the rule that the app never scrolls for a software
// keyboard (`chrome/keyboard-viewport.ts`). Bound here rather than in a component because the
// browser can scroll the app before anything has rendered - the scroll is the browser revealing a
// focused field, and the field is the terminal engine's own textarea - and because there is
// exactly one app to keep at the top of the window however many panes are on screen. Desktop is
// unaffected: it writes no attribute and never reaches the guard.
bindKeyboardViewport();

/*
 * DEV ONLY: `?chat-lab=<scene>` shows the chat lab's invented transcripts behind every agent pane
 * of the real phone shell (`phone/chat/lab/shell-lab.ts`), for screenshots on a sandbox while the
 * daemon's transcript verbs are being built. Vite replaces `import.meta.env.DEV` with `false` in a
 * production build, which drops this branch, the lab and its fixtures from the bundle.
 */
const phoneChatLab =
    import.meta.env.DEV && new URLSearchParams(location.search).has('chat-lab') ? (await import('./phone/chat/lab/shell-lab')).chatLabForShell(location.search) : undefined;

const container = document.getElementById('root');
if (container !== null) {
    createRoot(container).render(<App runtime={runtime} target={target} phoneChatLab={phoneChatLab} />);
}

// After the render, and only in a browser that is not the Electron shell: `pwa/register.ts`
// owns every reason not to. An installed phone app whose Mac is asleep opens on Kelpi's own
// connection screen instead of Safari's error page; the desktop registers nothing.
registerServiceWorker();
