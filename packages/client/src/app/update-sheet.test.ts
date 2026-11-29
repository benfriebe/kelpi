import { describe, expect, it, vi } from 'vitest';

import type { UpdateView } from '@kelpi/protocol';

import { closesSheet, createUpdateSheetController, parseUpdateState, updateBadge, type UpdateSheetState } from './update-sheet';

const VIEW = { phase: 'available', currentVersion: '0.2.2', version: '0.2.3', notes: '## Fixes' };

function frame(fields: Record<string, unknown> = {}): Record<string, unknown> {
    return { type: 'update-state', windowID: 'WIN-1', seq: 1, reveal: true, view: VIEW, notesHTML: '<h2>Fixes</h2>', ...fields };
}

describe('reading update-state (#286)', () => {
    it('reads a frame for this window, view validated', () => {
        expect(parseUpdateState(frame(), 'WIN-1')).toEqual({ view: VIEW, seq: 1, reveal: true, hide: false, notesHTML: '<h2>Fixes</h2>' });
    });

    it('ignores another window\'s frame, other message types and malformed frames', () => {
        expect(parseUpdateState(frame({ windowID: 'WIN-2' }), 'WIN-1')).toBeNull();
        expect(parseUpdateState(frame({ windowID: undefined }), 'WIN-1')).toBeNull();
        expect(parseUpdateState(frame({ type: 'menu-command' }), 'WIN-1')).toBeNull();
        expect(parseUpdateState(frame({ seq: 'x' }), 'WIN-1')).toBeNull();
        expect(parseUpdateState(frame({ reveal: 1 }), 'WIN-1')).toBeNull();
        expect(parseUpdateState(frame({ view: { phase: 'ready', currentVersion: '0.2.2' } }), 'WIN-1')).toBeNull();
        expect(parseUpdateState(null, 'WIN-1')).toBeNull();
    });

    it('keeps notes HTML only beside notes', () => {
        expect(parseUpdateState(frame({ view: { phase: 'ready', currentVersion: '0.2.2', version: '0.2.3' } }), 'WIN-1')?.notesHTML).toBeUndefined();
    });
});

describe('the update sheet controller (#286)', () => {
    function controller() {
        const sent: [string, number | undefined][] = [];
        const states: (UpdateSheetState | null)[] = [];
        const c = createUpdateSheetController({
            windowID: 'WIN-1',
            send: (action, seq) => sent.push([action, seq]),
            onChange: (state) => states.push(state)
        });
        return { c, sent, states };
    }

    it('opens on a revealed view, and acknowledges it with its seq only once it has painted', () => {
        const { c, sent } = controller();
        c.handleMessage(frame({ seq: 7 }));
        expect(c.current?.view.phase).toBe('available');
        expect(sent).toEqual([]);
        c.rendered(7);
        c.rendered(7);
        expect(sent).toEqual([['shown', 7]]);
    });

    it('closes on a hide frame (the shell moved the state to a native dialog), and never acknowledges it', () => {
        const { c, sent } = controller();
        c.handleMessage(frame({ seq: 1 }));
        c.handleMessage(frame({ seq: 2, reveal: false, hide: true }));
        expect(c.current).toBeNull();
        c.rendered(1);
        expect(sent).toEqual([]);
    });

    it('follows an open sheet on a view that is not revealed, and stays closed on one while closed', () => {
        const { c, sent } = controller();
        c.handleMessage(frame({ reveal: false }));
        expect(c.current).toBeNull();
        c.handleMessage(frame({ seq: 2 }));
        c.handleMessage(frame({ seq: 3, reveal: false, view: { phase: 'restarting', currentVersion: '0.2.2', version: '0.2.3' } }));
        expect(c.current?.view.phase).toBe('restarting');
        c.rendered(3);
        expect(sent).toEqual([['shown', 2]]);
    });

    it('sends each button with the seq of the view it was pressed on, closing the sheet for Later and dismiss only', () => {
        const { c, sent } = controller();
        c.handleMessage(frame({ seq: 5 }));
        c.act('update-now');
        expect(c.current).not.toBeNull();
        c.act('later');
        expect(c.current).toBeNull();
        expect(sent).toEqual([
            ['update-now', 5],
            ['later', 5]
        ]);
        expect(closesSheet('dismiss')).toBe(true);
        expect(closesSheet('restart')).toBe(false);
    });

    it('closes when the flow goes idle', () => {
        const onChange = vi.fn();
        const c = createUpdateSheetController({ windowID: 'WIN-1', send: () => undefined, onChange });
        c.handleMessage(frame());
        c.handleMessage(frame({ seq: 2, reveal: false, view: { phase: 'idle', currentVersion: '0.2.2' } }));
        expect(c.current).toBeNull();
        expect(onChange).toHaveBeenLastCalledWith(null);
    });
});

describe('the title bar pill\'s half of the controller', () => {
    function controller() {
        const sent: [string, number | undefined][] = [];
        const views: UpdateView[] = [];
        const c = createUpdateSheetController({
            windowID: 'WIN-1',
            send: (action, seq) => sent.push([action, seq]),
            onChange: () => undefined,
            onView: (view) => views.push(view)
        });
        return { c, sent, views };
    }

    it('keeps the latest view whether or not the sheet is open', () => {
        const { c, views } = controller();
        expect(c.view).toBeNull();
        c.handleMessage(frame({ seq: 1, reveal: false }));
        expect(c.current).toBeNull();
        expect(c.view?.phase).toBe('available');
        expect(views.map((view) => view.phase)).toEqual(['available']);
        c.handleMessage(frame({ seq: 2, reveal: true }));
        c.act('later');
        expect(c.current).toBeNull();
        // Later closes the sheet; the pill still has the offer.
        expect(c.view?.phase).toBe('available');
    });

    it('a frame for another window is not the pill\'s either', () => {
        const { c, views } = controller();
        c.handleMessage(frame({ windowID: 'WIN-2' }));
        expect(c.view).toBeNull();
        expect(views).toEqual([]);
    });

    it('show sends the latest view\'s seq; sync sends none', () => {
        const { c, sent } = controller();
        c.sync();
        c.handleMessage(frame({ seq: 9, reveal: false }));
        c.show();
        expect(sent).toEqual([
            ['sync', undefined],
            ['show', 9]
        ]);
    });
});

describe('what the pill says (updateBadge)', () => {
    const base = { currentVersion: '0.3.0', version: '0.3.1' } as const;

    it('names an offer, a download, a ready update and a restart', () => {
        expect(updateBadge({ ...base, phase: 'available' })).toMatchObject({ label: 'Update to 0.3.1', tone: 'offer', icon: 'arrow-up' });
        expect(updateBadge({ ...base, phase: 'downloading' })).toMatchObject({ label: 'Downloading 0.3.1…', tone: 'offer', icon: 'progress' });
        expect(updateBadge({ ...base, phase: 'ready' })).toMatchObject({ label: 'Restart to update', tone: 'ready', icon: 'restart' });
        expect(updateBadge({ ...base, phase: 'restarting' })).toMatchObject({ label: 'Restarting…', tone: 'ready' });
    });

    it('says an offer that cannot be installed here is only available', () => {
        const badge = updateBadge({ ...base, phase: 'available', location: { blocked: true, message: 'Move Kelpi to Applications.' } });
        expect(badge).toMatchObject({ label: 'Kelpi 0.3.1 available', tone: 'offer' });
        expect(badge?.title).toContain('cannot be installed');
    });

    it('warns about a download or install that did not finish, but not a failed check', () => {
        expect(updateBadge({ ...base, phase: 'failed', retry: 'download' })).toMatchObject({ label: 'Update did not finish', tone: 'warning' });
        expect(updateBadge({ ...base, phase: 'failed', retry: 'install' })).toMatchObject({ tone: 'warning' });
        expect(updateBadge({ currentVersion: '0.3.0', phase: 'failed', retry: 'check' })).toBeNull();
    });

    it('says nothing when there is no update to get', () => {
        expect(updateBadge(null)).toBeNull();
        for (const phase of ['idle', 'checking', 'up-to-date', 'unsupported'] as const) {
            expect(updateBadge({ currentVersion: '0.3.0', phase })).toBeNull();
        }
    });

    it('every tooltip says what a click does or what is happening', () => {
        expect(updateBadge({ ...base, phase: 'available' })?.title).toBe('Kelpi 0.3.1 is available. Click to see what is new and update.');
        expect(updateBadge({ ...base, phase: 'ready' })?.title).toContain('Click to restart');
    });
});
