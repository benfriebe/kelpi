/**
 * The Chat verbs' wire contract (CHAT-VIEW.md §3.2, §3.4): what the hub accepts, what it refuses
 * before anything reads a file, and the image route's URL both ways.
 */

import { describe, expect, it } from 'vitest';

import {
    TRANSCRIPT_COMMANDS,
    TRANSCRIPT_WIRE_LIMITS,
    decodeTranscriptFollowRequest,
    decodeTranscriptItemRequest,
    decodeTranscriptUnfollowRequest,
    decodeTranscriptWindowRequest,
    isTranscriptCommand,
    isTranscriptThread,
    isViewerCommand,
    decodeTranscriptFileRequest,
    decodeViewerRequest,
    VIEWER_COMMANDS,
    parseTranscriptAssetPath,
    transcriptAssetPath
} from './transcript.js';

const PANE = '11111111-2222-4333-8444-555555555555';
const CURSOR = '16777220:1234:1733400000000@4096';

describe('the verbs', () => {
    it('are five, all WS-only names the control socket never had', () => {
        expect(TRANSCRIPT_COMMANDS).toEqual(['transcript-window', 'transcript-follow', 'transcript-unfollow', 'transcript-item', 'transcript-file']);
        for (const command of TRANSCRIPT_COMMANDS) expect(isTranscriptCommand(command)).toBe(true);
        expect(isTranscriptCommand('content-subscribe')).toBe(false);
        expect(isTranscriptCommand('viewer-close')).toBe(false);
        expect(VIEWER_COMMANDS).toEqual(['viewer-seen', 'viewer-close']);
        for (const command of VIEWER_COMMANDS) expect(isViewerCommand(command)).toBe(true);
        expect(isViewerCommand('transcript-file')).toBe(false);
    });

    it('take a thread that is main or a subagent id, never a path', () => {
        for (const thread of ['main', 'a1b2c3d4e5f60718', '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', 'agent_2']) expect(isTranscriptThread(thread)).toBe(true);
        for (const thread of ['', '..', '../main', 'a/b', 'a.jsonl', 'x'.repeat(65), 'main\0', 'é']) expect(isTranscriptThread(thread)).toBe(false);
    });
});

describe('transcript-window', () => {
    it('defaults to the main thread, the newest two turns', () => {
        expect(decodeTranscriptWindowRequest({ pane_id: PANE })).toEqual({ ok: true, value: { paneID: PANE, thread: 'main', before: null, turns: 2 } });
    });

    it('pages back with a cursor and clamps a large limit rather than refusing it', () => {
        expect(decodeTranscriptWindowRequest({ pane_id: PANE, before: CURSOR, limit: 5, thread: 'abc' })).toEqual({
            ok: true,
            value: { paneID: PANE, thread: 'abc', before: CURSOR, turns: 5 }
        });
        const big = decodeTranscriptWindowRequest({ pane_id: PANE, limit: 10_000 });
        expect(big.ok && big.value.turns).toBe(TRANSCRIPT_WIRE_LIMITS.maxTurns);
    });

    it('refuses a missing pane, a path for a pane, a bad thread, a bad limit and an oversized cursor', () => {
        for (const payload of [
            {},
            { pane_id: '' },
            { pane_id: 42 },
            { pane_id: '/Users/me/.claude/projects/x.jsonl' },
            { pane_id: PANE, thread: '../../etc' },
            { pane_id: PANE, thread: 7 },
            { pane_id: PANE, limit: 0 },
            { pane_id: PANE, limit: 1.5 },
            { pane_id: PANE, limit: '2' },
            { pane_id: PANE, before: 12 },
            { pane_id: PANE, before: 'x'.repeat(TRANSCRIPT_WIRE_LIMITS.cursorLength + 1) }
        ]) {
            const decoded = decodeTranscriptWindowRequest(payload);
            expect(decoded.ok, JSON.stringify(payload)).toBe(false);
        }
        expect(decodeTranscriptWindowRequest(null).ok).toBe(false);
    });
});

describe('transcript-follow and transcript-unfollow', () => {
    it('follow needs the cursor it continues from', () => {
        expect(decodeTranscriptFollowRequest({ pane_id: PANE, after: CURSOR })).toEqual({ ok: true, value: { paneID: PANE, thread: 'main', after: CURSOR } });
        const missing = decodeTranscriptFollowRequest({ pane_id: PANE });
        expect(missing.ok).toBe(false);
        expect(!missing.ok && missing.error).toContain('after');
    });

    it('unfollow names the pane and thread only', () => {
        expect(decodeTranscriptUnfollowRequest({ pane_id: PANE, thread: 'a1' })).toEqual({ ok: true, value: { paneID: PANE, thread: 'a1' } });
        expect(decodeTranscriptUnfollowRequest({}).ok).toBe(false);
    });
});

describe('transcript-item', () => {
    it('names an item and one of four parts', () => {
        for (const part of ['output', 'diff', 'input', 'text'] as const) {
            expect(decodeTranscriptItemRequest({ pane_id: PANE, item_id: 'toolu_01', part })).toEqual({
                ok: true,
                value: { paneID: PANE, thread: 'main', itemID: 'toolu_01', part }
            });
        }
    });

    it('refuses an unknown part, a missing or oversized id', () => {
        expect(decodeTranscriptItemRequest({ pane_id: PANE, item_id: 'toolu_01', part: 'originalFile' }).ok).toBe(false);
        expect(decodeTranscriptItemRequest({ pane_id: PANE, part: 'output' }).ok).toBe(false);
        expect(decodeTranscriptItemRequest({ pane_id: PANE, item_id: 'x'.repeat(TRANSCRIPT_WIRE_LIMITS.itemIDLength + 1), part: 'output' }).ok).toBe(false);
    });
});

describe('the image route', () => {
    it('builds and parses /transcript-assets/c/<credential>/<pane>/<thread>/<ref>', () => {
        const path = transcriptAssetPath('Q2Vy-dA_', PANE, 'main', '18843201.c2.i0', 'thumb');
        expect(path).toBe(`/transcript-assets/c/Q2Vy-dA_/${PANE}/main/18843201.c2.i0?size=thumb`);
        expect(parseTranscriptAssetPath(path.split('?')[0] as string)).toEqual({ credential: 'Q2Vy-dA_', paneID: PANE, thread: 'main', ref: '18843201.c2.i0' });
    });

    it('refuses any other shape: missing or extra segments, encoded separators, a bad thread', () => {
        for (const pathname of [
            '/transcript-assets/c/cred/pane/main',
            '/transcript-assets/c/cred/pane/main/1.c0/extra',
            '/transcript-assets/cred/pane/main/1.c0',
            '/transcript-assets/c/cred/pane/main/..%2F..%2Fetc%2Fpasswd',
            '/transcript-assets/c/cred/pane%2Fother/main/1.c0',
            '/transcript-assets/c/cred/pane/..%2Fmain/1.c0',
            '/transcript-assets/c/cred/pane/main/%00',
            '/transcript-assets/c/cred/pane/main/%E0%A4%A',
            '/transcript-assets/c//pane/main/1.c0'
        ]) {
            expect(parseTranscriptAssetPath(pathname), pathname).toBeNull();
        }
    });
});

describe('transcript-file', () => {
    it('names a pane and a path the transcript holds, or a picture by its ref', () => {
        expect(decodeTranscriptFileRequest({ pane_id: PANE, path: '/Users/drover/paddock-map/docs/rotation.md' })).toEqual({
            ok: true,
            value: { paneID: PANE, thread: 'main', source: { kind: 'path', path: '/Users/drover/paddock-map/docs/rotation.md' } }
        });
        expect(decodeTranscriptFileRequest({ pane_id: PANE, thread: 'agent_2', image: '18843201.c2.i0' })).toEqual({
            ok: true,
            value: { paneID: PANE, thread: 'agent_2', source: { kind: 'image', ref: '18843201.c2.i0' } }
        });
    });

    it('refuses neither or both, a relative path, a NUL, an oversized path and a ref that is not one', () => {
        for (const payload of [
            { pane_id: PANE },
            { pane_id: PANE, path: '/a.md', image: '1.c0' },
            { pane_id: PANE, path: 'docs/rotation.md' },
            { pane_id: PANE, path: '' },
            { pane_id: PANE, path: 7 },
            { pane_id: PANE, path: '/a\0b' },
            { pane_id: PANE, path: `/${'a'.repeat(TRANSCRIPT_WIRE_LIMITS.filePathLength)}` },
            { pane_id: PANE, image: '../x' },
            { pane_id: PANE, image: '1' },
            { pane_id: PANE, image: '1.c0.c0.c0.c0.c0' },
            { pane_id: '/Users/me/notes.md', path: '/a.md' }
        ]) {
            expect(decodeTranscriptFileRequest(payload).ok, JSON.stringify(payload)).toBe(false);
        }
    });
});

describe('the viewer verbs', () => {
    it('name a pane id, never a path', () => {
        expect(decodeViewerRequest('viewer-close', { pane_id: PANE })).toEqual({ ok: true, value: { paneID: PANE } });
        for (const payload of [{}, { pane_id: '' }, { pane_id: '/tmp/x' }, { pane_id: 'a\\b' }, 'x']) {
            expect(decodeViewerRequest('viewer-seen', payload).ok, JSON.stringify(payload)).toBe(false);
        }
    });
});
