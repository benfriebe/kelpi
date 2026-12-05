import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const state = vi.hoisted(() => ({}));
vi.mock('./stack.mjs', () => ({
    buildAll: vi.fn(),
    clearBackgroundTaskPolicy: vi.fn(),
    makeCli: () => ({ run: vi.fn() }),
    makeSandbox: async () => state.sandbox,
    restartableDaemon: () => state.daemon,
    startShell: (_sandbox, options) => {
        expect(options.extraEnv.KELPI_HARNESS_DEFER_LOAD).toBe('1');
        return state.shell;
    }
}));
vi.mock('./cdp.mjs', () => ({
    MOD: {}, sleep: async () => {}, listTargets: vi.fn(),
    waitForPageTarget: async (_port, { match }) => {
        state.matchTarget = match;
        return { webSocketDebuggerUrl: 'ws://private-test' };
    },
    connect: async () => state.page
}));
vi.mock('node:net', () => ({ default: { createConnection: () => {
    const socket = new EventEmitter();
    socket.setEncoding = () => {};
    socket.destroy = vi.fn();
    socket.end = vi.fn();
    socket.write = (line) => {
        const { id, op } = JSON.parse(line);
        if (op === 'load-client') {
            state.order.push('load');
            state.onLoad?.();
        }
        queueMicrotask(() => socket.emit('data', JSON.stringify({ id, ok: true,
            result: op === 'load-client' ? { released: true } : { pid: 1 } }) + '\n'));
    };
    queueMicrotask(() => socket.emit('connect'));
    return socket;
} } }));

import { boot, bringWindowForward, hideApp, pressesInFront, showApp } from './driver.mjs';

beforeEach(() => {
    state.order = [];
    state.onLoad = undefined;
    state.sandbox = { root: '/tmp/driver-unit', debugPort: 12345, cleanup: vi.fn() };
    state.daemon = { start: vi.fn(), stop: vi.fn() };
    state.shell = { quit: vi.fn(), waitForLine: async () => 'harness-window: placement=hidden' };
    state.page = new EventEmitter();
    state.page.send = vi.fn(async (method) => {
        if (method === 'Runtime.enable') state.order.push('watch');
    });
    state.page.eval = vi.fn(async () => true);
    state.page.close = vi.fn();
});

describe('boot watches the first client navigation', () => {
    it('waits for a real blank document, ignoring the uninitialized Electron target', async () => {
        const instance = await boot({ repoRoot: '/repo', build: false });
        try {
            expect(state.matchTarget({ url: '' })).toBe(false);
            expect(state.matchTarget({ url: 'about:blank' })).toBe(true);
            expect(state.matchTarget({ url: 'http://already-loaded/?shellWindow=1' })).toBe(false);
        } finally {
            await instance.stop();
        }
    });

    it('does not set up or release the client before Runtime.enable acknowledges', async () => {
        let acknowledge;
        const enabling = new Promise((resolve) => { acknowledge = resolve; });
        let requested;
        const requestedEnable = new Promise((resolve) => { requested = resolve; });
        state.page.send = vi.fn((method) => {
            if (method !== 'Runtime.enable') return Promise.resolve();
            state.order.push('watch');
            requested();
            return enabling;
        });
        const pending = boot({ repoRoot: '/repo', build: false,
            beforeLoad: async () => state.order.push('setup') });
        await requestedEnable;
        expect(state.order).toEqual(['watch']);
        acknowledge();
        const instance = await pending;
        expect(state.order).toEqual(['watch', 'setup', 'load']);
        await instance.stop();
    });

    it('rejects and cleans a failed watcher without running setup or loading the client', async () => {
        state.page.send.mockRejectedValue(new Error('session unavailable'));
        const beforeLoad = vi.fn();
        await expect(boot({ repoRoot: '/repo', build: false, beforeLoad, timeoutMs: 1234 }))
            .rejects.toThrow('Runtime.enable: session unavailable');
        expect(state.page.send).toHaveBeenCalledWith('Runtime.enable', {}, 1234);
        expect(beforeLoad).not.toHaveBeenCalled();
        expect(state.order).not.toContain('load');
        expect(state.page.close).toHaveBeenCalledTimes(1);
        expect(state.shell.quit).toHaveBeenCalledTimes(1);
        expect(state.daemon.stop).toHaveBeenCalledTimes(1);
        expect(state.sandbox.cleanup).toHaveBeenCalledTimes(1);
    });

    it('arms before setup and load, returning startup errors even when the app root never mounts', async () => {
        state.page.eval.mockResolvedValue(false);
        state.onLoad = () => {
            state.page.emit('Runtime.exceptionThrown', { exceptionDetails: { text: 'root failed to mount' } });
            state.page.emit('Runtime.consoleAPICalled', { type: 'error', args: [{ value: 'startup error' }] });
        };
        const instance = await boot({ repoRoot: '/repo', build: false, window: 'hidden',
            beforeLoad: async () => state.order.push('setup') });
        expect(state.order).toEqual(['watch', 'setup', 'load']);
        const rec = { check: vi.fn() };
        instance.rendererErrors.finish(rec);
        expect(rec.check).toHaveBeenCalledWith('the renderer threw nothing and logged no error', false,
            'uncaught: root failed to mount | console.error: startup error');
        await instance.stop();
        await instance.stop();
        expect(state.shell.quit).toHaveBeenCalledTimes(1);
        expect(state.daemon.stop).toHaveBeenCalledTimes(1);
        expect(state.sandbox.cleanup).toHaveBeenCalledTimes(1);
    });

    it('waits through navigation context replacement before accepting a healthy root', async () => {
        state.page.eval.mockRejectedValueOnce(new Error('execution context destroyed')).mockResolvedValueOnce(false).mockResolvedValue(true);
        const instance = await boot({ repoRoot: '/repo', build: false });
        expect(state.page.eval).toHaveBeenCalledTimes(3);
        expect(instance.rendererErrors.hasErrors).toBe(false);
        await instance.stop();
    });

    it('cleans up a failed pre-load hook without releasing the app', async () => {
        await expect(boot({ repoRoot: '/repo', build: false, beforeLoad: () => {
            throw new Error('setup refused');
        } })).rejects.toThrow('setup refused');
        expect(state.order).toEqual(['watch']);
        expect(state.page.close).toHaveBeenCalledTimes(1);
        expect(state.shell.quit).toHaveBeenCalledTimes(1);
        expect(state.daemon.stop).toHaveBeenCalledTimes(1);
        expect(state.sandbox.cleanup).toHaveBeenCalledTimes(1);
    });

    it('cleans up and rejects a missing root without renderer errors', async () => {
        state.page.eval.mockResolvedValue(false);
        await expect(boot({ repoRoot: '/repo', build: false, timeoutMs: -1 })).rejects.toThrow('the client app root did not appear');
        expect(state.sandbox.cleanup).toHaveBeenCalledTimes(1);
    });
});

describe('bringWindowForward puts the shipped window in front before a host-page press (#339)', () => {
    /** A page that hears what a CDP session hears: frame events, sends and evaluations. */
    const fakePage = () => {
        const listeners = new Map();
        const page = {
            sent: [],
            listening: () => (listeners.get('Network.webSocketFrameReceived') ?? []).length,
            on: (method, listener) => {
                listeners.set(method, [...(listeners.get(method) ?? []), listener]);
                return () => listeners.set(method, (listeners.get(method) ?? []).filter((item) => item !== listener));
            },
            frame: (payloadData, opcode = 1) => {
                for (const listener of listeners.get('Network.webSocketFrameReceived') ?? []) listener({ response: { opcode, payloadData } });
            },
            send: vi.fn(async (method) => { page.sent.push(method); }),
            eval: vi.fn(async () => true)
        };
        return page;
    };
    const shipped = { lines: ['harness-window: placement=default'] };

    it('does nothing without a harness, in a lane, or with the window already focused', async () => {
        const page = fakePage();
        expect(await bringWindowForward(page, null, shipped)).toBe('no-harness');
        const harness = { window: vi.fn(async () => ({ focused: false })), focus: vi.fn() };
        const lane = { lines: ['harness-window: placement=hidden backgroundThrottling=false opacity=0 clickThrough=true focusable=false'] };
        expect(await bringWindowForward(page, harness, lane)).toBe('lane');
        expect(harness.window).not.toHaveBeenCalled();
        harness.window.mockResolvedValue({ focused: true });
        expect(await bringWindowForward(page, harness, shipped)).toBe('active');
        expect(harness.focus).not.toHaveBeenCalled();
        expect(page.sent).toEqual([]);
    });

    it('brings a background window forward and waits for the page to hear "active"', async () => {
        const page = fakePage();
        const notes = [];
        const harness = {
            window: vi.fn(async () => ({ focused: false })),
            focus: vi.fn(async () => {
                // What the shell relays when its window takes the key again, after noise the page also gets.
                page.frame('not json');
                page.frame(JSON.stringify({ type: 'shell-activation', active: false }));
                page.frame(JSON.stringify({ type: 'shell-activation', active: true, windowID: 'w' }));
                return { focused: true };
            })
        };
        expect(await bringWindowForward(page, harness, shipped, { what: 'the chip', note: (message) => notes.push(message) })).toBe('brought-forward');
        expect(harness.focus).toHaveBeenCalledTimes(1);
        expect(page.sent).toContain('Network.enable');
        expect(page.eval).toHaveBeenCalled();
        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatch(/^the chip: the window was in the background/);
        expect(page.listening()).toBe(0);
    });

    it('says so, and still lets the press go, when the page never hears "active"', async () => {
        const page = fakePage();
        const notes = [];
        const harness = {
            window: vi.fn(async () => ({ focused: false })),
            focus: vi.fn(async () => {
                page.frame(JSON.stringify({ type: 'shell-activation', active: false }));
                page.frame('AAAA', 2);
                return { focused: false };
            })
        };
        expect(await bringWindowForward(page, harness, null, { note: (message) => notes.push(message), ceilingMs: 20 })).toBe('unconfirmed');
        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatch(/never heard "active"/);
        expect(page.listening()).toBe(0);
    });
});

describe('pressesInFront routes every primary press of a scenario through bringWindowForward (#339)', () => {
    /** A CDP page whose input methods record what reached them, after what the harness was asked. */
    const recordingPage = (log) => {
        const input = (name) => vi.fn(async (...args) => {
            log.push(`${name}${typeof args[0] === 'string' ? ` ${args[0]}` : ''}`);
        });
        return {
            click: input('click'), clickAt: input('clickAt'), mouse: input('mouse'), drag: input('drag'),
            tap: input('tap'), longPress: input('longPress'), swipe: input('swipe'), touch: input('touch'),
            rightClick: input('rightClick'), key: input('key'),
            eval: vi.fn(async () => true), send: vi.fn(async () => {}), on: () => () => {}
        };
    };
    const shipped = { lines: ['harness-window: placement=default'] };
    const lane = { lines: ['harness-window: placement=hidden backgroundThrottling=false opacity=0 clickThrough=true focusable=false'] };

    it('hands a lane, or a run with no harness, the page as it is', () => {
        const page = recordingPage([]);
        const harness = { window: vi.fn(), focus: vi.fn() };
        expect(pressesInFront(page, harness, lane)).toBe(page);
        expect(pressesInFront(page, null, shipped)).toBe(page);
        expect(harness.window).not.toHaveBeenCalled();
    });

    it('asks about the window before each primary press, and before nothing else', async () => {
        const log = [];
        const page = recordingPage(log);
        const harness = { window: vi.fn(async () => { log.push('window?'); return { focused: true }; }), focus: vi.fn() };
        const routed = pressesInFront(page, harness, shipped);

        await routed.click('#chip');
        await routed.clickAt(1, 2);
        await routed.mouse('mousePressed', 1, 2, { button: 'left' });
        await routed.drag(1, 2, 3, 4);
        await routed.tap('#row');
        await routed.longPress({ x: 1, y: 2 });
        await routed.swipe('#row', { x: 9, y: 9 });
        await routed.touch('touchStart', [{ x: 1, y: 2 }]);
        expect(log).toEqual([
            'window?', 'click #chip', 'window?', 'clickAt', 'window?', 'mouse mousePressed', 'window?', 'drag',
            'window?', 'tap #row', 'window?', 'longPress', 'window?', 'swipe #row', 'window?', 'touch touchStart'
        ]);

        // A right click, a move, a release, a lifted finger and a key are never the activation click.
        log.length = 0;
        await routed.click('#menu', { button: 'right' });
        await routed.clickAt(1, 2, { button: 'right' });
        await routed.mouse('mouseMoved', 1, 2, { button: 'none', buttons: 0 });
        await routed.mouse('mouseReleased', 1, 2);
        await routed.touch('touchEnd', []);
        await routed.rightClick('#menu');
        await routed.key('KeyF');
        expect(log).toEqual(['click #menu', 'clickAt', 'mouse mouseMoved', 'mouse mouseReleased', 'touch touchEnd', 'rightClick #menu', 'key KeyF']);
        expect(harness.focus).not.toHaveBeenCalled();
        // Everything else is the page's own.
        expect(await routed.eval('1')).toBe(true);
    });

    it('brings a background window forward before the press, and names the control in the note', async () => {
        const log = [];
        const notes = [];
        const page = recordingPage(log);
        const listeners = [];
        page.on = (method, listener) => {
            listeners.push(listener);
            return () => listeners.splice(listeners.indexOf(listener), 1);
        };
        const harness = {
            window: vi.fn(async () => ({ focused: false })),
            focus: vi.fn(async () => {
                log.push('focus');
                for (const listener of [...listeners]) listener({ response: { opcode: 1, payloadData: JSON.stringify({ type: 'shell-activation', active: true }) } });
                return { focused: true };
            })
        };
        const routed = pressesInFront(page, harness, shipped, { note: (message) => notes.push(message) });
        await routed.click('[data-testid="take-size-control"]', { what: 'the take-size-control chip' });
        expect(log).toEqual(['focus', 'click [data-testid="take-size-control"]']);
        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatch(/^the take-size-control chip: the window was in the background/);
        await routed.clickAt(10.4, 20.6);
        expect(notes[1]).toMatch(/^the press at \(10, 21\): /);
    });
});

describe('hideApp: ⌘H, and the page hearing it whatever the screen is doing (#500)', () => {
    /**
     * A page whose `document.visibilityState` is whatever the test says the browser reports, plus
     * what `hideApp` tells it. It runs no script: it recognises the three expressions by shape.
     */
    const visibilityPage = ({ osHides }) => {
        const page = { os: 'visible', told: false, scripts: [] };
        page.eval = vi.fn(async (source) => {
            if (source.includes("document.visibilityState === 'hidden'")) return (page.told ? 'hidden' : page.os) === 'hidden';
            if (source.includes("document.visibilityState === 'visible'")) return (page.told ? 'hidden' : page.os) === 'visible';
            if (source.includes('Object.defineProperty(document')) { page.scripts.push('tell'); page.told = true; return 'told'; }
            if (source.includes('delete document.visibilityState')) { page.scripts.push('undo'); page.told = false; return 'undone'; }
            throw new Error(`unexpected expression: ${source}`);
        });
        page.osHides = osHides;
        return page;
    };
    /** A shell whose `hide` takes the window out of AppKit's visible set, or (`takes: false`) does not. */
    const shell = (page, { takes = true } = {}) => {
        const log = [];
        let visible = true;
        return {
            log,
            window: vi.fn(async () => ({ focused: false, visible, minimized: false })),
            hide: vi.fn(async () => {
                log.push('hide');
                if (takes) visible = false;
                if (takes && page.osHides) page.os = 'hidden';
                return { visible: true, minimized: false };
            }),
            restore: vi.fn(async () => {
                log.push('restore');
                visible = true;
                page.os = 'visible';
                return { visible: true, minimized: false };
            }),
            focus: vi.fn(async () => {
                log.push('focus');
                return false;
            })
        };
    };
    const quick = { osReportMs: 20, readScreenLocked: () => null };

    it('credits the OS when the page hears the hide on its own, and tells the page nothing', async () => {
        const page = visibilityPage({ osHides: true });
        const harness = shell(page);
        const notes = [];
        const result = await hideApp(page, harness, { ...quick, note: (message) => notes.push(message) });
        expect(result).toMatchObject({ hidden: true, via: 'os', before: { visible: true }, after: { visible: false } });
        expect(page.scripts).toEqual([]);
        expect(notes).toEqual([]);
    });

    it('tells the page what AppKit says when macOS sends no occlusion change, and says so', async () => {
        // The locked-screen case: the window left AppKit's visible set, the page never heard.
        const page = visibilityPage({ osHides: false });
        const harness = shell(page);
        const notes = [];
        const result = await hideApp(page, harness, { osReportMs: 20, readScreenLocked: () => true, note: (message) => notes.push(message) });
        expect(result).toMatchObject({ hidden: true, via: 'page-told', screenLocked: true, after: { visible: false } });
        expect(page.scripts).toEqual(['tell']);
        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatch(/AppKit isVisible true -> false.*screen locked: true/);
    });

    it('tells the page nothing when the hide did not take, so the caller\'s check still fails', async () => {
        const page = visibilityPage({ osHides: false });
        const harness = shell(page, { takes: false });
        const notes = [];
        const result = await hideApp(page, harness, { ...quick, note: (message) => notes.push(message) });
        expect(result).toMatchObject({ hidden: false, via: null, before: { visible: true }, after: { visible: true } });
        expect(page.scripts).toEqual([]);
        expect(notes[0]).toMatch(/did not leave AppKit's visible set/);
    });

    it('showApp restores before it focuses, gives the page its own visibility back, and waits for visible', async () => {
        const page = visibilityPage({ osHides: false });
        const harness = shell(page);
        await hideApp(page, harness, quick);
        expect(await showApp(page, harness, { ceilingMs: 20 })).toBe(true);
        expect(harness.log).toEqual(['hide', 'restore', 'focus']);
        expect(page.scripts).toEqual(['tell', 'undo']);
    });

    it('showApp is safe when hideApp never told the page anything', async () => {
        const page = visibilityPage({ osHides: true });
        const harness = shell(page);
        expect(await showApp(page, harness, { ceilingMs: 20 })).toBe(true);
        expect(page.scripts).toEqual(['undo']);
        expect(page.told).toBe(false);
    });
});
