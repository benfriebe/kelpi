/**
 * CHAT-VIEW.md §2.5, row by row, for the items format (0.153 and later, C4), then the whole
 * `codexScenario()`. The older shapes the rows also name (`exec_command_end`, `apply_patch`,
 * `user_message`) have a first reading here and are T8's to finish.
 */

import { describe, expect, it } from 'vitest';

import { CodexRolloutBuilder, codexScenario, filler, outputLines, paddockPng } from './fixtures.js';
import { byKind, reduce } from './test-helpers.js';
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
