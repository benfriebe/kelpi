/**
 * CHAT-VIEW.md §2.5, row by row, for the items format (0.153 and later, C4), then the whole
 * `codexScenario()`. Then the older format (T8): every row again from files without items,
 * nothing shown twice, turns that group and end, an item-less subagent thread and the parent
 * row that links it, and a window and a follower that agree on the older scenarios.
 */

import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readTranscriptWindow, TranscriptTail, type WindowRead } from './file.js';
import {
    CodexRolloutBuilder,
    codexLegacyScenario,
    codexLegacySubagentScenario,
    codexOldestScenario,
    codexScenario,
    filler,
    GRAZING_APPLY_PATCH,
    GRAZING_PATCH_CHANGES,
    outputLines,
    paddockPng,
    writeTranscript
} from './fixtures.js';
import { locateImage, parseImageRef } from './images.js';
import { byKind, offsetsOf, PhoneList, reduce } from './test-helpers.js';
import type { ChatItem } from './types.js';

const ROOT = '/Users/drover/paddock-map';

function run(build: (x: CodexRolloutBuilder) => void): ChatItem[] {
    const x = new CodexRolloutBuilder();
    x.sessionMeta();
    build(x);
    return reduce('codex', x.lines).items();
}

function only<K extends ChatItem['kind']>(items: readonly ChatItem[], kind: K): Extract<ChatItem, { kind: K }> {
    const found = items.filter((item) => item.kind === kind);
    expect(found).toHaveLength(1);
    return found[0] as Extract<ChatItem, { kind: K }>;
}

describe('Codex §2.5', () => {
    it('task_started starts a turn named by its turn_id', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        const turn = x.taskStarted();
        x.userMessage('Label the paddocks');
        const items = reduce('codex', x.lines).items();
        expect(items).toHaveLength(1);
        expect(items[0]?.turn).toBe(turn);
    });

    it('a UserMessage item is the prompt; the model\'s copy and injected context are not', () => {
        const png = paddockPng(64, 40);
        const items = run((x) => {
            x.taskStarted();
            x.userMessage('Label the paddocks', { images: [png], localImages: [`${ROOT}/photo.jpg`] });
        });
        const prompt = only(items, 'prompt');
        expect(prompt).toMatchObject({ text: 'Label the paddocks', origin: 'typed' });
        expect(prompt.images).toHaveLength(2);
        expect(prompt.images[0]).toMatchObject({ mediaType: 'image/png', width: 64, height: 40, source: 'Pasted' });
        expect(prompt.images[0]?.ref).toMatch(/^\d+\.u1$/);
        expect(prompt.images[1]).toMatchObject({ mediaType: 'image/jpeg', bytes: 0, width: null, source: 'Pasted' });
        expect(prompt.images[1]?.ref).toMatch(/^\d+\.u2$/);
    });

    it('an older event_msg user_message is the prompt in a file without items', () => {
        const png = paddockPng(16, 16);
        const items = run((x) => {
            x.taskStarted();
            x.legacyUserMessage('Label the paddocks', [png], [`${ROOT}/photo.png`]);
        });
        const prompt = only(items, 'prompt');
        expect(prompt.text).toBe('Label the paddocks');
        expect(prompt.images.map((i) => i.ref.split('.')[1])).toEqual(['m0', 'l0']);
    });

    describe('a photo pasted as a file (T7 §8, Codex 0.172)', () => {
        const PHOTO = `${ROOT}/.kelpi-clipboard-images/phone-0001.jpg`;
        const SECOND = `${ROOT}/.kelpi-clipboard-images/phone-0002.jpg`;

        /** What the image route would find at a ref, in these lines: its record and steps. */
        function located(lines: readonly string[], ref: string): ReturnType<typeof locateImage> {
            const parsed = parseImageRef(ref);
            if (parsed === null) return null;
            const at = offsetsOf(lines).indexOf(parsed.offset);
            return at === -1 ? null : locateImage('codex', JSON.parse(lines[at] as string), parsed.steps);
        }

        it("points the item's local_image at the model's copy, whose data URL the route serves", () => {
            const png = paddockPng(48, 30);
            const x = new CodexRolloutBuilder();
            x.sessionMeta();
            x.taskStarted();
            x.userMessage('Which paddock is this?', { pasted: [{ path: PHOTO, png }] });
            const prompt = only(reduce('codex', x.lines).items(), 'prompt');
            expect(prompt.images).toHaveLength(1);
            const image = prompt.images[0];
            expect(image).toMatchObject({ mediaType: 'image/png', bytes: png.length, width: 48, height: 30, source: 'Pasted' });
            // The copy is the line before the item: its content[1], not the item's u1.
            const copy = x.lines.findIndex((line) => line.includes('"input_image"'));
            expect(image?.ref).toBe(`${String(offsetsOf(x.lines)[copy])}.c1`);
            const found = located(x.lines, image?.ref ?? '');
            expect(found?.kind).toBe('inline');
            expect(found?.kind === 'inline' && Buffer.from(found.base64, 'base64').equals(Buffer.from(png))).toBe(true);
        });

        it('keeps each photo with its own picture, after a data-URL image in the same prompt', () => {
            const first = paddockPng(20, 10);
            const second = paddockPng(30, 15);
            const inline = paddockPng(64, 40);
            const items = run((x) => {
                x.taskStarted();
                x.userMessage('Compare them', {
                    images: [inline],
                    pasted: [
                        { path: PHOTO, png: first },
                        { path: SECOND, png: second }
                    ]
                });
            });
            const prompt = only(items, 'prompt');
            expect(prompt.images.map((image) => [image.ref.split('.')[1], image.width])).toEqual([
                ['u1', 64],
                ['c2', 20],
                ['c3', 30]
            ]);
        });

        it('leaves the path where the copy has a different number of pictures', () => {
            const items = run((x) => {
                x.taskStarted();
                x.userMessage('Two files, one picture', { localImages: [`${ROOT}/missing.jpg`], pasted: [{ path: PHOTO, png: paddockPng(8, 8) }] });
            });
            const prompt = only(items, 'prompt');
            expect(prompt.images.map((image) => image.ref.split('.')[1])).toEqual(['u1', 'u2']);
            expect(prompt.images.every((image) => image.bytes === 0)).toBe(true);
        });

        it("never gives a prompt an earlier prompt's pictures, in its turn or the next", () => {
            const x = new CodexRolloutBuilder();
            x.sessionMeta();
            x.taskStarted();
            // A copy with a picture and no item after it (a reader that stopped), then a typed prompt.
            x.raw({ timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${Buffer.from(paddockPng(8, 8)).toString('base64')}` }] } });
            x.userMessage('No picture here', { localImages: [PHOTO] });
            x.taskComplete();
            x.raw({ timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${Buffer.from(paddockPng(9, 9)).toString('base64')}` }] } });
            x.taskStarted();
            x.userMessage('Nor here', { localImages: [SECOND] });
            const prompts = byKind(reduce('codex', x.lines).items(), 'prompt');
            expect(prompts.map((prompt) => prompt.images.map((image) => image.ref.split('.')[1]))).toEqual([['u1'], ['u1']]);
        });

        it('keeps the pictures past injected context between the copy and the item', () => {
            const png = paddockPng(12, 12);
            const x = new CodexRolloutBuilder();
            x.sessionMeta();
            x.taskStarted();
            x.userMessage('Through the context', { pasted: [{ path: PHOTO, png }] });
            const item = x.lines.pop() as string;
            x.legacyInjected();
            x.rawLine(item);
            const prompt = only(reduce('codex', x.lines).items(), 'prompt');
            expect(prompt.images[0]).toMatchObject({ width: 12, height: 12 });
            expect(located(x.lines, prompt.images[0]?.ref ?? '')?.kind).toBe('inline');
        });

        it('does the same for an older user_message event, whose pictures are all files', () => {
            const png = paddockPng(16, 9);
            const x = new CodexRolloutBuilder({ ordinals: false });
            x.sessionMeta();
            x.taskStarted();
            x.legacyPrompt('Label this one', [{ path: PHOTO, png }]);
            const prompt = only(reduce('codex', x.lines).items(), 'prompt');
            expect(prompt.text).toBe('Label this one');
            expect(prompt.images.map((image) => [image.ref.split('.')[1], image.width])).toEqual([['c1', 16]]);
            expect(located(x.lines, prompt.images[0]?.ref ?? '')?.kind).toBe('inline');
        });

        it('a window and a follower name the same picture', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'kelpi-codex-photo-'));
            try {
                const x = new CodexRolloutBuilder();
                x.sessionMeta();
                x.taskStarted();
                x.userMessage('First', { pasted: [{ path: PHOTO, png: paddockPng(10, 20) }] });
                x.taskComplete();
                const head = x.lines.length;
                x.taskStarted();
                x.userMessage('Second', { pasted: [{ path: SECOND, png: paddockPng(30, 40) }] });
                x.taskComplete();
                const path = join(dir, 'rollout.jsonl');
                await writeFile(path, `${x.lines.slice(0, head).join('\n')}\n`);
                const read = (await readTranscriptWindow(path, 'codex')) as WindowRead;
                const tail = TranscriptTail.fromWindow(path, read);
                await appendFile(path, `${x.lines.slice(head).join('\n')}\n`);
                const followed = new PhoneList();
                followed.apply({ items: read.window.items, removed: [] });
                const appended = await tail.read();
                if (appended.kind !== 'appended') throw new Error('unexpected reset');
                followed.apply(appended.delta);
                const whole = (await readTranscriptWindow(path, 'codex', { turns: 10 })) as WindowRead;
                const refs = (items: readonly ChatItem[]): string[] => byKind(items, 'prompt').map((prompt) => prompt.images[0]?.ref ?? '');
                expect(refs(followed.items())).toEqual(refs(whole.window.items));
                expect(refs(whole.window.items).every((ref) => /\.c1$/.test(ref))).toBe(true);
            } finally {
                await rm(dir, { recursive: true, force: true });
            }
        });
    });

    it('an AgentMessage item and its response_item twin are one agent-text item', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        const id = x.agentMessage('I will search for the draw code.');
        const items = reduce('codex', x.lines).items();
        expect(only(items, 'agent-text')).toMatchObject({ id, markdown: 'I will search for the draw code.' });
    });

    it('an older response_item assistant message is agent text on its own', () => {
        const items = run((x) => {
            x.taskStarted();
            x.legacyAssistant('Done with the labels.');
        });
        expect(only(items, 'agent-text').markdown).toBe('Done with the labels.');
    });

    it('a Reasoning item is thinking with its duration, and its summary text when there is one', () => {
        const items = run((x) => {
            x.taskStarted();
            x.reasoning(['Find where paddocks are drawn.']);
            x.reasoning([]);
        });
        expect(byKind(items, 'thinking').map((t) => [t.durationMs, t.text])).toEqual([
            [2500, 'Find where paddocks are drawn.'],
            [2500, null]
        ]);
    });

    it('CommandExecution is a shell tool, or read or search from parsed_cmd', () => {
        const items = run((x) => {
            x.taskStarted();
            x.exec([
                { cmd: 'npm test', output: `${outputLines(20, 'test')}\nnot ok 21`, exitCode: 1, durationMs: 12_000 },
                { cmd: "sed -n '1,40p' src/grazing.js", output: 'x', parsed: [{ type: 'read', cmd: 'sed', name: 'grazing.js', path: 'src/grazing.js' }] },
                { cmd: 'rg -n feedOnOffer src', output: 'src/grazing.js:40', parsed: [{ type: 'search', cmd: 'rg', query: 'feedOnOffer', path: 'src' }] },
                { cmd: 'ls src', output: 'a', parsed: [{ type: 'list_files', cmd: 'ls', path: 'src' }] },
                { cmd: 'cat a.js b.js', output: 'x', parsed: [{ type: 'read', cmd: 'cat', name: 'a.js', path: 'a.js' }, { type: 'read', cmd: 'cat', name: 'b.js', path: 'b.js' }] }
            ]);
        });
        const tools = byKind(items, 'tool');
        expect(tools.map((t) => [t.tool, t.summary, t.status])).toEqual([
            ['shell', 'Ran npm test', 'error'],
            ['read', 'Read grazing.js', 'ok'],
            ['search', 'Searched for "feedOnOffer"', 'ok'],
            ['search', 'Listed src', 'ok'],
            ['read', 'Read a.js and 1 more', 'ok']
        ]);
        expect(tools[0]).toMatchObject({ name: 'exec', command: 'npm test', durationMs: 12_000, output: { exitCode: 1, lines: 21, more: true, tail: 'test line 18\ntest line 19\ntest line 20\nnot ok 21' } });
        expect(tools[1]?.file).toEqual({ path: `${ROOT}/src/grazing.js`, display: 'src/grazing.js', viewer: 'text' });
        expect(tools[1]?.output).toBeUndefined();
    });

    it('an older exec_command call and its exec_command_end are a shell tool', () => {
        const items = run((x) => {
            x.taskStarted();
            x.legacyShell('npm test', 'ok 1', 0);
        });
        expect(only(items, 'tool')).toMatchObject({ tool: 'shell', name: 'exec_command', summary: 'Ran npm test', status: 'ok', output: { head: 'ok 1', exitCode: 0 } });
    });

    it('FileChange is an edit or write tool per file, each with its diff', () => {
        const items = run((x) => {
            x.taskStarted();
            x.fileChange({
                [`${ROOT}/docs/rotation.md`]: { type: 'add', content: '# Rotation\nNorth.\n' },
                [`${ROOT}/src/grazing.js`]: { type: 'update', unified_diff: '--- a/src/grazing.js\n+++ b/src/grazing.js\n@@ -40,2 +40,3 @@\n function f() {\n-  return 1;\n+  const x = 1;\n+  return x;\n', move_path: null },
                [`${ROOT}/old.js`]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b\n', move_path: `${ROOT}/new.js` },
                [`${ROOT}/gone.js`]: { type: 'delete', content: 'x\ny\n' }
            });
            x.taskComplete();
        });
        const tools = byKind(items, 'tool');
        expect(tools.map((t) => [t.tool, t.summary, t.diff?.change, t.diff?.added, t.diff?.removed])).toEqual([
            ['write', 'Created rotation.md', 'create', 2, 0],
            ['edit', 'Edited grazing.js', 'edit', 2, 1],
            ['edit', 'Moved new.js', 'move', 1, 1],
            ['edit', 'Deleted gone.js', 'delete', 0, 2]
        ]);
        expect(tools[1]?.diff?.hunks).toEqual([{ oldStart: 40, newStart: 40, lines: [' function f() {', '-  return 1;', '+  const x = 1;', '+  return x;'] }]);
        expect(only(items, 'turn-end').filesChanged.map((f) => f.display)).toEqual(['docs/rotation.md', 'src/grazing.js', 'new.js', 'gone.js']);
    });

    it('a declined FileChange is denied and changes no files', () => {
        const items = run((x) => {
            x.taskStarted();
            x.fileChange({ [`${ROOT}/old-map.js`]: { type: 'delete', content: 'x\n' } }, 'declined');
            x.taskComplete();
        });
        expect(only(items, 'tool').status).toBe('denied');
        expect(only(items, 'turn-end').filesChanged).toEqual([]);
    });

    it('an older apply_patch call is an edit tool per file from the patch grammar', () => {
        const items = run((x) => {
            x.taskStarted();
            x.legacyApplyPatch('*** Begin Patch\n*** Update File: src/grazing.js\n@@\n-  return 1;\n+  return 2;\n*** Add File: docs/new.md\n+hello\n*** End Patch');
        });
        const tools = byKind(items, 'tool');
        expect(tools.map((t) => [t.tool, t.summary, t.status, t.diff?.added, t.diff?.removed, t.file?.display])).toEqual([
            ['edit', 'Edited grazing.js', 'ok', 1, 1, 'src/grazing.js'],
            ['write', 'Created new.md', 'ok', 1, 0, 'docs/new.md']
        ]);
    });

    it('an ImageView item with the input_image in the matching exec output is an image-view tool with its image', () => {
        const png = paddockPng(48, 30);
        const items = run((x) => {
            x.taskStarted();
            x.exec([], [
                { path: `${ROOT}/assets/map-labels.png`, png },
                { path: `${ROOT}/assets/fence.png`, png: paddockPng(20, 10) }
            ]);
        });
        const views = byKind(items, 'tool');
        expect(views.map((v) => [v.tool, v.summary, v.file?.viewer, v.images.length])).toEqual([
            ['image-view', 'Read map-labels.png', 'image', 1],
            ['image-view', 'Read fence.png', 'image', 1]
        ]);
        expect(views[0]?.images[0]).toMatchObject({ width: 48, height: 30, source: 'Read map-labels.png' });
        expect(views[0]?.images[0]?.ref).toMatch(/^\d+\.o1$/);
        expect(views[1]?.images[0]?.ref).toMatch(/^\d+\.o2$/);
    });

    it('a reader that starts inside an exec call still gives its ImageView the picture', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        x.exec([{ cmd: 'node shot.js', output: 'saved' }], [{ path: `${ROOT}/assets/map.png`, png: paddockPng(12, 8) }]);
        // Start after the `custom_tool_call`, as a window entered at a safe cut would.
        const callLine = x.lines.findIndex((line) => line.includes('"custom_tool_call"'));
        const items = reduce('codex', x.lines.slice(callLine + 1)).items();
        const view = byKind(items, 'tool').find((t) => t.tool === 'image-view');
        expect(view?.images).toHaveLength(1);
        expect(byKind(items, 'tool').filter((t) => t.tool === 'other')).toEqual([]);
    });

    it('an exec whose output has images no ImageView claimed is an other tool with the images', () => {
        const items = run((x) => {
            x.taskStarted();
            const r = x.exec([{ cmd: 'node shot.js', output: 'saved' }]);
            // Replace the output with one carrying a picture.
            x.lines.pop();
            x.raw({
                timestamp: new Date(x.now).toISOString(),
                type: 'response_item',
                payload: { type: 'custom_tool_call_output', call_id: r.callId, output: [{ type: 'input_image', image_url: `data:image/png;base64,${paddockPng(10, 10).toString('base64')}` }] }
            });
        });
        const tools = byKind(items, 'tool');
        expect(tools.map((t) => [t.tool, t.name, t.images.length])).toEqual([
            ['shell', 'exec', 0],
            ['other', 'exec', 1]
        ]);
    });

    it('SubAgentActivity and spawn_agent are one agent tool linking the child thread', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        const { callId, thread } = x.spawnAgent('gate checker', 'Check the north gate latch');
        x.waitAgent();
        const items = reduce('codex', x.lines).items();
        const [spawn, wait] = byKind(items, 'tool');
        expect(spawn).toMatchObject({ id: callId, tool: 'agent', name: 'spawn_agent', summary: 'Agent: gate checker', status: 'ok', subagent: { thread, type: 'gate-checker', steps: null } });
        expect(wait).toMatchObject({ tool: 'agent', name: 'wait_agent', summary: 'Waited for agents', status: 'ok' });
    });

    it('an Extension web search is a fetch tool', () => {
        const items = run((x) => {
            x.taskStarted();
            x.webSearch('electric fence tensioner', [{ title: 'Fencing guide', url: 'https://www.example.org/fencing' }]);
        });
        expect(only(items, 'tool')).toMatchObject({ tool: 'fetch', summary: 'Searched the web for "electric fence tensioner"', output: { head: 'Fencing guide https://www.example.org/fencing' } });
    });

    it('a sleep keeps the line its Extension wrote', () => {
        const items = run((x) => {
            x.taskStarted();
            x.sleep(3000);
        });
        expect(only(items, 'tool')).toMatchObject({ tool: 'other', summary: 'Waited 3s', status: 'ok' });
    });

    it('task_complete is the turn-end with its duration_ms', () => {
        const items = run((x) => {
            x.taskStarted();
            x.userMessage('Go');
            x.exec([{ cmd: 'npm test', output: 'ok' }]);
            x.tick(10_000);
            x.taskComplete();
        });
        const end = only(items, 'turn-end');
        expect(end).toMatchObject({ outcome: 'done', steps: 1 });
        expect(end.durationMs).toBeGreaterThan(10_000);
    });

    it('turn_aborted is a turn-end with outcome interrupted', () => {
        const items = run((x) => {
            x.taskStarted();
            x.userMessage('Go');
            x.turnAborted();
        });
        expect(only(items, 'turn-end').outcome).toBe('interrupted');
    });

    it('turn_aborted by you is also a "Stopped by you" notice, as Claude draws an interrupt', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        const turn = x.taskStarted();
        x.userMessage('Go');
        x.turnAborted();
        const items = reduce('codex', x.lines).items();
        expect(only(items, 'notice')).toMatchObject({ id: `${turn}:stopped`, turn, notice: 'interrupted', text: 'Stopped by you' });
        expect(items.map((item) => item.kind)).toEqual(['prompt', 'notice', 'turn-end']);
    });

    it('compacted, context_compacted and ContextCompaction are one compacted notice', () => {
        const items = run((x) => {
            x.taskStarted();
            x.userMessage('Go');
            x.compaction('Summary: labels are in.', 32 * 1024);
        });
        expect(only(items, 'notice')).toMatchObject({ notice: 'compacted', text: 'Context compacted', detail: 'Summary: labels are in.' });
    });

    it('two compactions apart are two notices', () => {
        const items = run((x) => {
            x.taskStarted();
            x.compaction();
            x.agentMessage('Between.');
            x.compaction();
        });
        expect(byKind(items, 'notice')).toHaveLength(2);
    });

    it('developer messages, environment_context, token_count, turn_context and world_state are nothing', () => {
        const items = run((x) => {
            x.taskStarted();
            x.noise();
            x.turnContext();
        });
        expect(items).toEqual([]);
    });

    it('an inter-agent message is a peer', () => {
        const items = run((x) => {
            x.taskStarted();
            x.peer('/root/gate-checker', 'The latch is loose.');
        });
        expect(only(items, 'peer')).toMatchObject({ from: 'gate-checker', text: 'The latch is loose.' });
    });

    it('a function call still running at the end of the file is pending', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        x.raw({ timestamp: new Date(x.now).toISOString(), type: 'response_item', payload: { type: 'function_call', name: 'request_user_input_async', arguments: JSON.stringify({ questions: [{ q: 1 }, { q: 2 }] }), call_id: 'call_q' } });
        const reducer = reduce('codex', x.lines);
        expect(only(reducer.items(), 'tool')).toMatchObject({ tool: 'question', status: 'running', summary: 'Asking you…' });
        expect(reducer.pending).toBe('call_q');
    });

    it('a huge compacted line is read from its first bytes only', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        x.compaction('Kept.', 9 * 1024 * 1024);
        const reducer = reduce('codex', x.lines);
        expect(only(reducer.items(), 'notice')).toMatchObject({ notice: 'compacted', detail: 'Kept.' });
    });

    it('unknown records and torn lines are skipped', () => {
        const items = run((x) => {
            x.raw({ timestamp: 't', type: 'brand_new', payload: {} });
            x.rawLine('{"timestamp":"2026-11-30T09:00:00Z","type":"event_msg","payload":{"type":"item_comp');
            x.taskStarted();
            x.userMessage('Fine');
        });
        expect(items.map((item) => item.kind)).toEqual(['prompt']);
        expect(filler(3)).toBe('pad');
    });
});

describe('Codex: what the pending card and the row meta need (beyond §2.1)', () => {
    it('request_user_input carries its questions and options', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        x.raw({
            timestamp: new Date(x.now).toISOString(),
            type: 'response_item',
            payload: { type: 'function_call', name: 'request_user_input', arguments: JSON.stringify({ questions: [{ title: 'Which paddock first?', options: ['North', 'South'] }] }), call_id: 'call_ask' }
        });
        const tool = only(reduce('codex', x.lines).items(), 'tool');
        expect(tool.questions).toEqual([
            {
                question: 'Which paddock first?',
                header: null,
                options: [
                    { label: 'North', description: null },
                    { label: 'South', description: null }
                ],
                multiSelect: false,
                answer: null
            }
        ]);
    });

    it('a test run carries its tally; a search and a listing their counts', () => {
        const items = run((x) => {
            x.taskStarted();
            x.exec([
                { cmd: 'npx vitest run', output: ' Test Files  2 passed (2)\n      Tests  1 failed | 11 passed | 2 skipped (14)\n', exitCode: 1 },
                { cmd: 'rg -n feedOnOffer', output: 'a.js:1:x\nb.js:9:y\n', parsed: [{ type: 'search', cmd: 'rg', query: 'feedOnOffer' }] },
                { cmd: 'rg -n nothing', output: '', exitCode: 1, parsed: [{ type: 'search', cmd: 'rg', query: 'nothing' }] },
                { cmd: 'ls src', output: 'a\nb\nc\n', parsed: [{ type: 'list_files', cmd: 'ls', path: 'src' }] }
            ]);
        });
        expect(byKind(items, 'tool').map((t) => t.facts)).toEqual([{ tests: { passed: 11, failed: 1, skipped: 2 } }, { matches: 2 }, { matches: 0 }, { files: 3 }]);
    });
});

describe('the whole Codex scenario', () => {
    const reducer = reduce('codex', codexScenario().lines);
    const items = reducer.items();

    // T8 added the "Stopped by you" notice before turn 2's interrupted turn-end.
    it('reads every shape into the expected sequence of kinds', () => {
        expect(items.map((item) => (item.kind === 'tool' ? `tool:${item.tool}` : item.kind))).toEqual([
            'prompt',
            'thinking',
            'agent-text',
            'tool:search',
            'tool:read',
            'tool:search',
            'thinking',
            'tool:write',
            'tool:edit',
            'tool:shell',
            'tool:image-view',
            'agent-text',
            'turn-end',
            'prompt',
            'tool:fetch',
            'tool:agent',
            'tool:agent',
            'tool:other',
            'peer',
            'notice',
            'tool:shell',
            'notice',
            'turn-end',
            'prompt',
            'tool:edit'
        ]);
    });

    it('ids are unique and nothing carries base64', () => {
        const ids = items.map((item) => item.id);
        expect(new Set(ids).size).toBe(ids.length);
        const json = JSON.stringify(items);
        expect(json).not.toMatch(/iVBORw0KGgo/);
        expect(json).not.toContain('data:image');
    });

    it('collects the paths the session named', () => {
        expect([...reducer.paths].sort()).toEqual([
            `${ROOT}/assets/map-labels.png`,
            `${ROOT}/docs/rotation.md`,
            `${ROOT}/old-map.js`,
            `${ROOT}/src/grazing.js`
        ]);
    });
});

// ── the older format (T8) ───────────────────────────────────────────────────────────

/** A file without items as 0.110 to 0.147 write them: no ordinals, turns from `task_started`. */
function older(build: (x: CodexRolloutBuilder) => void, version = '0.122.0'): ChatItem[] {
    const x = new CodexRolloutBuilder({ version, ordinals: false });
    x.sessionMeta();
    x.taskStarted();
    build(x);
    return reduce('codex', x.lines).items();
}

const kinds = (items: readonly ChatItem[]): string[] => items.map((item) => (item.kind === 'tool' ? `tool:${item.tool}` : item.kind));

describe('Codex §2.5 from files without items (T8)', () => {
    it('a user_message event is the prompt; its response_item copy and injected context are not', () => {
        const items = older((x) => {
            x.legacyInjected();
            x.legacyPrompt('Label each paddock on the grazing map');
        });
        expect(kinds(items)).toEqual(['prompt']);
        expect(only(items, 'prompt')).toMatchObject({ text: 'Label each paddock on the grazing map', origin: 'typed' });
    });

    it('a user_message that only carries injected context is not a prompt', () => {
        const items = older((x) => {
            x.legacyUserMessage('<environment_context>\n  <cwd>/Users/drover/paddock-map</cwd>\n</environment_context>');
            x.legacyUserMessage('# AGENTS.md instructions for /Users/drover/paddock-map\n\nKeep the gates shut.');
            x.legacyUserMessage('<turn_aborted>The drover stopped the turn.</turn_aborted>');
        });
        expect(items).toEqual([]);
    });

    it('agent_message and its response_item twin are one agent-text in either order, and an event with no twin still shows', () => {
        const items = older((x) => {
            x.legacyAgentMessage('Reading the grazing code.');
            x.legacyAgentMessage('Reading the fence code.', { twin: 'before' });
            x.legacyAgentMessage('The latch spring is worn.', { twin: 'none' });
            x.legacyAgentMessage('Done.', { phase: 'final_answer' });
        });
        expect(kinds(items)).toEqual(['agent-text', 'agent-text', 'agent-text', 'agent-text']);
        expect(byKind(items, 'agent-text').map((t) => t.markdown)).toEqual(['Reading the grazing code.', 'Reading the fence code.', 'The latch spring is worn.', 'Done.']);
    });

    it('both copies of a reply are sources of its one item', () => {
        const x = new CodexRolloutBuilder({ ordinals: false });
        x.sessionMeta();
        x.taskStarted();
        x.legacyAgentMessage('Reading the grazing code.');
        const reducer = reduce('codex', x.lines);
        const text = only(reducer.items(), 'agent-text');
        expect(reducer.sourcesOf(text.id)).toEqual(offsetsOf(x.lines).slice(-2));
    });

    it('a reasoning record with no summary is nothing; one with a summary is thinking', () => {
        const items = older((x) => {
            x.legacyReasoning();
            x.legacyReasoning(['Find where the paddocks are drawn.']);
        });
        expect(byKind(items, 'thinking').map((t) => [t.text, t.durationMs])).toEqual([['Find where the paddocks are drawn.', null]]);
    });

    it('exec_command with its exec_command_end is a read, a search or a listing from parsed_cmd, the end before or after the output', () => {
        const items = older((x) => {
            x.legacyExecCommand("sed -n '40,82p' src/grazing.js", outputLines(43, 'grazing'), { parsed: [{ type: 'read', cmd: 'sed', name: 'grazing.js', path: 'src/grazing.js' }] });
            x.legacyExecCommand('rg -n feedOnOffer src', 'src/grazing.js:40:function feedOnOffer', { parsed: [{ type: 'search', cmd: 'rg', query: 'feedOnOffer', path: 'src' }], end: 'after' });
            x.legacyExecCommand('ls src', 'grazing.js\nmap.js', { parsed: [{ type: 'list_files', cmd: 'ls', path: 'src' }] });
            x.legacyExecCommand('npm test', 'not ok 1', { exitCode: 1 });
        });
        const tools = byKind(items, 'tool');
        expect(tools.map((t) => [t.tool, t.name, t.summary, t.status, t.durationMs])).toEqual([
            ['read', 'exec_command', 'Read grazing.js', 'ok', 900],
            ['search', 'exec_command', 'Searched for "feedOnOffer"', 'ok', 900],
            ['search', 'exec_command', 'Listed src', 'ok', 900],
            ['shell', 'exec_command', 'Ran npm test', 'error', 900]
        ]);
        expect(tools[0]?.file).toEqual({ path: `${ROOT}/src/grazing.js`, display: 'src/grazing.js', viewer: 'text' });
        expect(tools[0]?.output).toBeUndefined();
        expect(tools.map((t) => t.facts ?? null)).toEqual([null, { matches: 1 }, { files: 2 }, null]);
        expect(tools[3]?.output).toMatchObject({ head: 'not ok 1', exitCode: 1 });
    });

    it('exec_command with no end event takes its exit code, duration and output from the header', () => {
        const items = older((x) => {
            x.legacyExecCommand('npm test', `${outputLines(20, 'test')}\nnot ok 21 - south paddock`, { exitCode: 1, end: 'none', durationMs: 12_000 });
            x.legacyExecCommand('ls', 'grazing.js', { end: 'none', commandHeader: true });
            x.legacyExecCommand('true', '', { end: 'none' });
        });
        const [test, ls, quiet] = byKind(items, 'tool');
        expect(test).toMatchObject({ tool: 'shell', name: 'exec_command', summary: 'Ran npm test', status: 'error', durationMs: 12_000, command: 'npm test', output: { exitCode: 1, lines: 21, more: true } });
        expect(test?.output?.head.startsWith('test line 1\ntest line 2\n')).toBe(true);
        expect(ls).toMatchObject({ status: 'ok', output: { head: 'grazing.js', exitCode: 0, lines: 1 } });
        expect(quiet).toMatchObject({ summary: 'Ran true', status: 'ok' });
        expect(quiet?.output).toBeUndefined();
    });

    it('the oldest shell, local_shell_call and shell-run apply_patch answer in JSON with an exit code and a duration', () => {
        const items = older((x) => {
            x.legacyShellCall(['bash', '-lc', 'npm test'], 'not ok 1 - south paddock', 1, 2.5);
            x.legacyLocalShellCall(['bash', '-lc', 'ls src'], 'grazing.js', 0, 0.6);
            x.legacyShellApplyPatch(GRAZING_APPLY_PATCH, 1);
        }, '0.20.0');
        expect(byKind(items, 'tool').map((t) => [t.tool, t.name, t.summary, t.status, t.durationMs, t.output?.head ?? null, t.output?.exitCode ?? null])).toEqual([
            ['shell', 'shell', 'Ran npm test', 'error', 2500, 'not ok 1 - south paddock', 1],
            ['shell', 'local_shell', 'Ran ls src', 'ok', 600, 'grazing.js', 0],
            ['edit', 'apply_patch', 'Edited grazing.js', 'error', 200, null, null],
            ['write', 'apply_patch', 'Created rotation.md', 'error', 200, null, null]
        ]);
    });

    it('a command still running is finished by its write_stdin polls, which are never rows of their own', () => {
        const x = new CodexRolloutBuilder({ ordinals: false });
        x.sessionMeta();
        x.taskStarted();
        const run = x.legacyRunningExec('npm run build', 'building north paddock\n');
        const running = reduce('codex', x.lines);
        expect(only(running.items(), 'tool')).toMatchObject({ id: run.callId, status: 'running', summary: 'Running npm run build', output: { head: 'building north paddock' } });
        expect(running.pending).toBe(run.callId);
        x.legacyWriteStdin(run.session, 'building south paddock\n');
        x.legacyWriteStdin(run.session, 'built 2 paddocks\n', 0);
        const tool = only(reduce('codex', x.lines).items(), 'tool');
        expect(tool).toMatchObject({ id: run.callId, status: 'ok', summary: 'Ran npm run build', output: { head: 'building north paddock\nbuilding south paddock\nbuilt 2 paddocks', exitCode: 0, lines: 3 } });
        expect(tool.durationMs).toBeGreaterThan(10_000);
    });

    it('a poll in a later turn leaves the earlier turn as its own page shows it', () => {
        const items = older((x) => {
            const run = x.legacyRunningExec('npm run watch', 'watching\n');
            x.taskComplete();
            x.taskStarted();
            x.legacyPrompt('Stop watching');
            x.legacyWriteStdin(run.session, 'stopped\n', 0);
        });
        expect(byKind(items, 'tool').map((t) => [t.status, t.output?.head])).toEqual([['running', 'watching']]);
    });

    it('apply_patch and its patch_apply_end are one row per file, matched by path whatever the order, with the real diff', () => {
        let callId = '';
        const items = older((x) => {
            callId = x.legacyApplyPatchEnd(GRAZING_APPLY_PATCH, GRAZING_PATCH_CHANGES);
            x.taskComplete();
        });
        const tools = byKind(items, 'tool');
        expect(tools.map((t) => [t.id, t.tool, t.summary, t.status, t.durationMs, t.file?.display, t.diff?.change, t.diff?.added, t.diff?.removed])).toEqual([
            [callId, 'edit', 'Edited grazing.js', 'ok', 100, 'src/grazing.js', 'edit', 2, 1],
            [`${callId}:1`, 'write', 'Created rotation.md', 'ok', 100, 'docs/rotation.md', 'create', 3, 0]
        ]);
        // The end's unified diff has the line numbers the patch grammar lacks.
        expect(tools[0]?.diff?.hunks[0]).toMatchObject({ oldStart: 40, newStart: 40 });
        expect(only(items, 'turn-end').filesChanged.map((f) => f.display).sort()).toEqual(['docs/rotation.md', 'src/grazing.js']);
    });

    it('a patch that did not apply is an error and changes no files, from its end event or from its output alone', () => {
        const items = older((x) => {
            x.legacyApplyPatchEnd(GRAZING_APPLY_PATCH, GRAZING_PATCH_CHANGES, { success: false });
            x.legacyApplyPatchEnd(GRAZING_APPLY_PATCH, {}, { success: false, end: false, output: 'text' });
            x.taskComplete();
        });
        expect(byKind(items, 'tool').map((t) => t.status)).toEqual(['error', 'error', 'error', 'error']);
        expect(only(items, 'turn-end').filesChanged).toEqual([]);
    });

    it('an MCP call named by its namespace and its mcp_tool_call_end are one mcp row', () => {
        const items = older((x) => {
            x.legacyMcpCall('paddock_maps', 'get_layer', { layer: 'fences' }, 'Fence layer: 14 posts');
            x.legacyMcpCall('paddock_maps', 'set_layer', { layer: 'gates' }, 'No such layer', true);
        });
        expect(byKind(items, 'tool').map((t) => [t.tool, t.name, t.summary, t.status, t.durationMs, t.output?.head])).toEqual([
            ['mcp', 'mcp__paddock_maps__get_layer', 'Used paddock_maps: get layer', 'ok', 700, 'Fence layer: 14 posts'],
            ['mcp', 'mcp__paddock_maps__set_layer', 'Used paddock_maps: set layer', 'error', 700, 'No such layer']
        ]);
    });

    it('web_search_end and web_search_call are one fetch row; a page it opened names its site', () => {
        const items = older((x) => {
            x.legacyWebSearch({ type: 'search', query: 'electric fence tensioner' });
            x.legacyWebSearch({ type: 'open_page', url: 'https://www.example.org/fencing' });
        });
        expect(byKind(items, 'tool').map((t) => [t.tool, t.summary, t.url ?? null])).toEqual([
            ['fetch', 'Searched the web for "electric fence tensioner"', null],
            ['fetch', 'Fetched example.org', 'https://www.example.org/fencing']
        ]);
    });

    it('view_image and view_image_tool_call are one image-view row with its picture', () => {
        const items = older((x) => {
            x.legacyViewImage(`${ROOT}/assets/map-labels.png`, paddockPng(48, 30));
        });
        const view = only(items, 'tool');
        expect(view).toMatchObject({ tool: 'image-view', summary: 'Read map-labels.png', status: 'ok', file: { display: 'assets/map-labels.png', viewer: 'image' } });
        expect(view.images[0]).toMatchObject({ width: 48, height: 30, mediaType: 'image/png' });
    });

    it('a view_image_tool_call with no call beside it is an image-view row of its own', () => {
        const items = older((x) => {
            x.raw({ timestamp: new Date(x.now).toISOString(), type: 'event_msg', payload: { type: 'view_image_tool_call', call_id: 'call_view', path: `${ROOT}/assets/fence.png` } });
        });
        expect(only(items, 'tool')).toMatchObject({ id: 'call_view', tool: 'image-view', summary: 'Read fence.png', status: 'ok' });
    });

    it('spawn_agent links the child thread from collab_agent_spawn_end, or from its output alone; a refused spawn is an error', () => {
        let linked = { callId: '', thread: '' };
        let bare = { callId: '', thread: '' };
        const items = older((x) => {
            linked = x.legacySpawnAgent('Check the north gate latch');
            bare = x.legacySpawnAgent('Check the south gate latch', null, 'Collie', { end: false });
            x.legacySpawnRefused('Check the east gate latch');
            x.legacyWaitAgent([linked.thread]);
            x.legacyCloseAgent(linked.thread);
        });
        const tools = byKind(items, 'tool');
        expect(tools.map((t) => [t.tool, t.name, t.summary, t.status, t.subagent ?? null])).toEqual([
            ['agent', 'spawn_agent', 'Agent: Check the north gate latch', 'ok', { thread: linked.thread, type: 'explorer', steps: null }],
            ['agent', 'spawn_agent', 'Agent: Check the south gate latch', 'ok', { thread: bare.thread, type: 'Collie', steps: null }],
            ['agent', 'spawn_agent', 'Agent: Check the east gate latch', 'error', null],
            ['agent', 'wait_agent', 'Waited for agents', 'ok', null],
            ['agent', 'close_agent', 'Closed an agent', 'ok', null]
        ]);
        expect(tools[0]?.id).toBe(linked.callId);
        expect(tools[2]?.output?.head).toBe('Spawn refused: the paddock already has its helpers.\nTry again later.');
    });

    it('turn_aborted stops the running command, says "Stopped by you" and ends the turn interrupted', () => {
        const x = new CodexRolloutBuilder({ ordinals: false });
        x.sessionMeta();
        const turn = x.taskStarted();
        x.legacyPrompt('Watch the paddocks');
        x.legacyRunningExec('npm run watch', 'watching\n');
        x.tick(5000);
        x.legacyTurnAborted();
        const items = reduce('codex', x.lines).items();
        expect(kinds(items)).toEqual(['prompt', 'tool:shell', 'notice', 'turn-end']);
        expect(only(items, 'tool').status).toBe('interrupted');
        expect(only(items, 'notice')).toMatchObject({ id: `${turn}:stopped`, notice: 'interrupted', text: 'Stopped by you' });
        // The older event's own duration_ms.
        expect(only(items, 'turn-end')).toMatchObject({ outcome: 'interrupted', steps: 1, durationMs: 16_200 });
    });

    it('a turn aborted for another reason ends interrupted without saying who stopped it', () => {
        const items = older((x) => {
            x.legacyPrompt('Watch the paddocks');
            x.legacyTurnAborted('replaced');
        });
        expect(kinds(items)).toEqual(['prompt', 'turn-end']);
        expect(only(items, 'turn-end').outcome).toBe('interrupted');
    });

    it('an error event is an api-error notice and the turn ends in error, unless a reply follows it', () => {
        const failed = older((x) => {
            x.legacyPrompt('Publish the map');
            x.legacyError('unexpected status 500: the paddock server is down\nretry later');
            x.taskComplete('');
        });
        expect(only(failed, 'notice')).toMatchObject({ notice: 'api-error', text: 'unexpected status 500: the paddock server is down' });
        expect(only(failed, 'turn-end').outcome).toBe('error');
        const recovered = older((x) => {
            x.legacyPrompt('Publish the map');
            x.legacyError('unexpected status 500: the paddock server is down');
            x.legacyAgentMessage('Published on the second try.');
            x.taskComplete();
        });
        expect(only(recovered, 'turn-end').outcome).toBe('done');
    });

    it('stream errors in a row are one quiet notice holding the latest retry', () => {
        const items = older((x) => {
            x.legacyStreamError('Reconnecting... 1/5');
            x.legacyStreamError('Reconnecting... 2/5');
            x.legacyAgentMessage('Back.');
            x.legacyStreamError('Reconnecting... 1/5');
        });
        expect(byKind(items, 'notice').map((n) => [n.notice, n.text])).toEqual([
            ['info', 'Reconnecting... 2/5'],
            ['info', 'Reconnecting... 1/5']
        ]);
    });

    it('review mode is two notices', () => {
        const items = older((x) => {
            x.legacyEnteredReview();
            x.legacyExitedReview();
        });
        expect(byKind(items, 'notice').map((n) => n.text)).toEqual(['Review started', 'Review finished']);
    });

    it('an exec script in a file without items is its own row; a writer with items gets none before its items', () => {
        const items = older((x) => {
            x.legacyExecScript('diff --git a/src/grazing.js b/src/grazing.js');
        }, '0.130.0');
        expect(only(items, 'tool')).toMatchObject({ tool: 'other', name: 'exec', summary: 'Used exec', status: 'ok', durationMs: 1200, output: { head: 'diff --git a/src/grazing.js b/src/grazing.js' } });
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        x.legacyExecScript('nothing ran');
        expect(reduce('codex', x.lines).items()).toEqual([]);
    });

    it('a file with items ignores the older event kinds once an item is read', () => {
        const x = new CodexRolloutBuilder();
        x.sessionMeta();
        x.taskStarted();
        x.userMessage('Label the paddocks');
        x.legacyUserMessage('Label the paddocks');
        x.agentMessage('Done.');
        x.legacyAgentMessage('Done.', { twin: 'none' });
        x.legacyStreamError('Reconnecting... 1/5');
        expect(kinds(reduce('codex', x.lines).items())).toEqual(['prompt', 'agent-text', 'notice']);
    });

    it('a Plan item alone (one transitional 0.130 file) does not make a file one with items', () => {
        const items = older((x) => {
            x.raw({ timestamp: new Date(x.now).toISOString(), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', id: 'plan_1', text: '1. Read\n2. Edit' } } });
            x.legacyPrompt('Label the paddocks');
            x.legacyAgentMessage('Done.');
        }, '0.130.0');
        expect(kinds(items)).toEqual(['prompt', 'agent-text']);
    });
});

describe('the whole older Codex scenario', () => {
    const reducer = reduce('codex', codexLegacyScenario().lines);
    const items = reducer.items();

    it('reads every older shape into the expected sequence of kinds', () => {
        expect(kinds(items)).toEqual([
            'prompt',
            'agent-text',
            'tool:read',
            'tool:search',
            'tool:shell',
            'tool:shell',
            'tool:edit',
            'tool:write',
            'tool:mcp',
            'tool:fetch',
            'tool:fetch',
            'tool:image-view',
            'agent-text',
            'turn-end',
            'prompt',
            'tool:agent',
            'tool:agent',
            'tool:agent',
            'tool:agent',
            'notice',
            'notice',
            'notice',
            'agent-text',
            'tool:shell',
            'notice',
            'turn-end',
            'prompt',
            'notice',
            'turn-end'
        ]);
    });

    it('turns group and end: three turns, each opened by its prompt and closed by one turn-end', () => {
        const turns = [...new Set(items.map((item) => item.turn))];
        expect(turns).toHaveLength(3);
        expect(turns).not.toContain('');
        for (const turn of turns) {
            const own = items.filter((item) => item.turn === turn);
            expect(own[0]?.kind).toBe('prompt');
            expect(own[own.length - 1]?.kind).toBe('turn-end');
            expect(byKind(own, 'turn-end')).toHaveLength(1);
        }
        expect(byKind(items, 'turn-end').map((end) => [end.outcome, end.steps])).toEqual([
            ['done', 10],
            ['interrupted', 5],
            ['error', 0]
        ]);
    });

    it('shows nothing twice: ids are unique, one prompt per turn, one agent-text per reply, no base64', () => {
        const ids = items.map((item) => item.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(byKind(items, 'prompt').map((p) => p.text)).toEqual(['Label each paddock on the grazing map', 'Ask a helper to check the gates, then review', 'Publish the map']);
        expect(byKind(items, 'agent-text').map((t) => t.markdown)).toEqual([
            'I will read the grazing code first.',
            'Added the labels. One test fails on the south paddock.',
            'The north gate latch is loose.'
        ]);
        const json = JSON.stringify(items);
        expect(json).not.toMatch(/iVBORw0KGgo/);
        expect(json).not.toContain('data:image');
        expect(json).not.toContain('Chunk ID');
    });

    it('collects the paths the session named', () => {
        expect([...reducer.paths].sort()).toEqual([`${ROOT}/assets/map-labels.png`, `${ROOT}/docs/rotation.md`, `${ROOT}/src/grazing.js`]);
    });
});

describe('an item-less subagent thread and the parent row that opens it', () => {
    it('the spawn row names the child thread, and the child reads as a chat of its own', () => {
        const parent = codexLegacyScenario();
        const spawn = byKind(reduce('codex', parent.lines).items(), 'tool').find((t) => t.subagent !== undefined);
        expect(spawn?.subagent).toMatchObject({ type: 'explorer', steps: null });
        const child = codexLegacySubagentScenario(parent.threadId, spawn?.subagent?.thread);
        expect(child.threadId).toBe(spawn?.subagent?.thread);

        const items = reduce('codex', child.lines).items();
        expect(kinds(items)).toEqual(['prompt', 'agent-text', 'tool:shell', 'tool:shell', 'agent-text', 'agent-text', 'turn-end']);
        expect(only(items, 'prompt')).toMatchObject({ text: 'Check the north gate latch', origin: 'typed' });
        expect(byKind(items, 'tool').map((t) => [t.name, t.summary, t.status, t.output?.exitCode])).toEqual([
            ['exec_command', 'Ran rg -n latch src', 'ok', 0],
            ['exec_command', "Ran sed -n '1,40p' src/gates.js", 'ok', 0]
        ]);
        expect(byKind(items, 'agent-text').map((t) => t.markdown)).toEqual(['Reading the gate code.', 'The latch spring is worn.', 'The north gate latch is loose.']);
        expect(only(items, 'turn-end')).toMatchObject({ outcome: 'done', steps: 2 });
    });
});

describe('the oldest files: no task_started, no events', () => {
    const lines = codexOldestScenario().lines;
    const items = reduce('codex', lines).items();

    it('a prompt starts each turn, which the next prompt ends; injected context is nothing', () => {
        expect(kinds(items)).toEqual(['prompt', 'thinking', 'tool:shell', 'tool:shell', 'tool:edit', 'tool:write', 'agent-text', 'turn-end', 'prompt', 'tool:shell', 'agent-text']);
        const prompts = byKind(items, 'prompt');
        expect(prompts.map((p) => p.text)).toEqual(['Label each paddock on the grazing map', 'Now list the fences']);
        for (const prompt of prompts) expect(prompt.turn).toBe(prompt.id);
        expect(new Set(items.map((item) => item.turn)).size).toBe(2);
        expect(only(items, 'turn-end')).toMatchObject({ turn: prompts[0]?.id, outcome: 'done', steps: 4 });
        expect(only(items, 'turn-end').filesChanged.map((f) => f.display)).toEqual(['src/grazing.js', 'docs/rotation.md']);
    });

    it('a pasted image in the prompt is found by its content index', () => {
        const prompt = byKind(items, 'prompt')[0];
        expect(prompt?.images).toHaveLength(1);
        expect(prompt?.images[0]).toMatchObject({ width: 32, height: 20, source: 'Pasted' });
        expect(prompt?.images[0]?.ref).toMatch(/^\d+\.c1$/);
    });

    it('reasoning with a summary is thinking', () => {
        expect(only(items, 'thinking')).toMatchObject({ text: 'Find where paddocks are drawn.', durationMs: null });
    });
});

// ── windows and following, on the older shapes ──────────────────────────────────────

let dir = '';
let fileCount = 0;
const freshPath = (): string => join(dir, `older${++fileCount}.jsonl`);

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kelpi-codex-older-'));
});

afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

async function windowOf(path: string, options: Parameters<typeof readTranscriptWindow>[2] = {}): Promise<WindowRead> {
    const read = await readTranscriptWindow(path, 'codex', options);
    if (!read.ok) throw new Error(`window refused: ${read.reason}`);
    return read;
}

describe.each([
    ['older interactive', () => codexLegacyScenario().lines],
    ['item-less subagent thread', () => codexLegacySubagentScenario('019a0000-0000-7000-8000-00000000paddock').lines],
    ['oldest', () => codexOldestScenario().lines]
] as const)('%s rollout: a window and a follower agree', (_name, lines) => {
    it('a window over the whole file equals reading it through', async () => {
        const path = freshPath();
        await writeTranscript(path, lines());
        const read = await windowOf(path, { turns: 10_000, windowItems: 10_000 });
        expect(read.window.items).toEqual(reduce('codex', lines()).items());
        expect(read.window.older).toBeNull();
    });

    it('paging back one turn at a time adds up to the whole conversation', async () => {
        const path = freshPath();
        await writeTranscript(path, lines());
        const pages: ChatItem[][] = [];
        let before: string | null = null;
        for (let guard = 0; guard < 100; guard += 1) {
            const read = await windowOf(path, { turns: 1, before });
            pages.unshift([...read.window.items]);
            if (read.window.older === null) break;
            before = read.window.older;
        }
        expect(pages.flat()).toEqual(reduce('codex', lines()).items());
    });

    it('a follower fed the bytes in pieces of any size ends with the window, and the default window is its last two turns', async () => {
        const source = Buffer.from(`${lines().join('\n')}\n`);
        for (const seed of [1, 2, 3]) {
            const path = freshPath();
            await writeFile(path, '');
            const tail = await TranscriptTail.open(path, 'codex');
            const phone = new PhoneList();
            let random = seed * 7919;
            let at = 0;
            while (at < source.length) {
                random = (random * 48271) % 2147483647;
                const size = 1 + (random % 3000);
                await appendFile(path, source.subarray(at, at + size));
                at += size;
                const read = await tail.read();
                if (read.kind !== 'appended') throw new Error('unexpected reset');
                phone.apply(read.delta);
            }
            const whole = await windowOf(path, { turns: 10_000, windowItems: 10_000 });
            expect(phone.items()).toEqual(whole.window.items);
            const last = await windowOf(path);
            const turns = new Set(last.window.items.map((item) => item.turn));
            expect(last.window.items).toEqual(phone.items().filter((item) => turns.has(item.turn)));
        }
    });
});
