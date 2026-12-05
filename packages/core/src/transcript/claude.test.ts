/**
 * CHAT-VIEW.md §2.4, row by row: every Claude Code record kind Chat maps, each in a small
 * synthetic transcript built for the row, then the whole `claudeScenario()` for the rules that
 * only show up together (merging, branching, turns).
 */

import { describe, expect, it } from 'vitest';

import { ClaudeTranscriptBuilder, FENCE_QUESTIONS, GRAZING_PATCH, ORIGINAL_FILE_MARKER, claudeResults, claudeScenario, paddockPng } from './fixtures.js';
import { byKind, reduce } from './test-helpers.js';
import type { ChatItem, PromptItem, ToolItem } from './types.js';

const ROOT = '/Users/drover/paddock-map';

function run(build: (c: ClaudeTranscriptBuilder) => void): ChatItem[] {
    const c = new ClaudeTranscriptBuilder();
    build(c);
    return reduce('claude', c.lines).items();
}

function only<K extends ChatItem['kind']>(items: readonly ChatItem[], kind: K): Extract<ChatItem, { kind: K }> {
    const found = items.filter((item) => item.kind === kind);
    expect(found).toHaveLength(1);
    return found[0] as Extract<ChatItem, { kind: K }>;
}

describe('Claude Code §2.4', () => {
    it('a user string that is not meta and not tag-wrapped is a typed prompt and starts a turn', () => {
        const items = run((c) => {
            c.prompt('Add a label to each paddock');
        });
        const prompt = only(items, 'prompt');
        expect(prompt).toMatchObject({ text: 'Add a label to each paddock', origin: 'typed', images: [] });
        expect(prompt.turn).toBe(prompt.id);
        expect(prompt.queued).toBeUndefined();
    });

    it('a text and image list is a prompt whose images are refs, never base64', () => {
        const png = paddockPng(64, 40);
        const items = run((c) => {
            c.prompt('This paddock', { images: [png] });
        });
        const prompt = only(items, 'prompt');
        expect(prompt.text).toBe('This paddock');
        expect(prompt.images).toEqual([{ ref: '0.c0', mediaType: 'image/png', bytes: png.length, width: 64, height: 40, source: 'Pasted' }]);
        expect(JSON.stringify(items)).not.toContain(png.toString('base64').slice(0, 40));
    });

    it('a prompt made from the queue says so', () => {
        const items = run((c) => {
            c.prompt('Also the fence', { promptSource: 'queued' });
        });
        expect(only(items, 'prompt').origin).toBe('queued');
    });

    it('<command-name> is a slash-command notice, with its output folded in', () => {
        const items = run((c) => {
            c.slash('/model', 'fast', 'Set the model to fast.');
        });
        const notice = only(items, 'notice');
        expect(notice).toMatchObject({ notice: 'slash-command', text: '/model fast', detail: 'Set the model to fast.' });
    });

    it('/clear is a new-session notice', () => {
        const items = run((c) => {
            c.slash('/clear');
        });
        expect(only(items, 'notice')).toMatchObject({ notice: 'new-session', text: 'New conversation' });
    });

    it('<bash-input> and the next <bash-stdout> are a shell tool from you', () => {
        const items = run((c) => {
            c.bang('ls data', 'paddocks.csv\nrotation.csv');
        });
        const prompt = only(items, 'prompt');
        expect(prompt).toMatchObject({ origin: 'shell', text: 'ls data' });
        const tool = only(items, 'tool');
        expect(tool).toMatchObject({ tool: 'shell', name: '!', status: 'ok', summary: 'Ran ls data', command: 'ls data' });
        expect(tool.output).toMatchObject({ head: 'paddocks.csv\nrotation.csv', lines: 2 });
        expect(tool.turn).toBe(prompt.turn);
    });

    it('<task-notification> is a background-task notice that starts a turn', () => {
        const items = run((c) => {
            c.prompt('Build it in the background');
            c.turnDuration(1000);
            c.taskNotification('Background command "npm run build" completed (exit code 0)');
        });
        const notice = only(items, 'notice');
        expect(notice).toMatchObject({ notice: 'background-task', text: 'Background command "npm run build" completed (exit code 0)' });
        expect(notice.turn).toBe(notice.id);
    });

    it('isMeta, <system-reminder> and <local-command-caveat> are nothing', () => {
        const items = run((c) => {
            c.meta('Injected context.');
            c.tagged('system-reminder', 'Remember the paddock rules.');
            c.tagged('local-command-caveat', 'Caveat.', true);
        });
        expect(items).toEqual([]);
    });

    it('isCompactSummary is the detail of the compacted notice before it', () => {
        const items = run((c) => {
            c.compaction('Summary: the labels are in.', 182_000, 31_000);
        });
        const notice = only(items, 'notice');
        expect(notice).toMatchObject({ notice: 'compacted', text: 'Context compacted · 182k to 31k tokens', detail: 'Summary: the labels are in.' });
        expect(byKind(items, 'prompt')).toEqual([]);
    });

    it('tool_result blocks update the matching tool item in place, keeping its id', () => {
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Run the tests');
        const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run the grazing tests' } }]);
        const reducer = reduce('claude', c.lines);
        const running = byKind(reducer.items(), 'tool')[0] as ToolItem;
        expect(running).toMatchObject({ status: 'running', summary: 'Run the grazing tests', durationMs: null, command: 'npm test' });
        reducer.take();

        c.results([{ toolId: r.toolIds[0] as string, content: 'ok 1 - grazing', toolUseResult: claudeResults.bash('ok 1 - grazing\n') }]);
        const line = c.lines[c.lines.length - 1] as string;
        reducer.feedLine(line, 999_999);
        const delta = reducer.take();
        expect(delta.items).toHaveLength(1);
        expect(delta.items[0]).toMatchObject({ id: running.id, status: 'ok', output: { head: 'ok 1 - grazing', exitCode: 0 } });
        expect(reducer.items()).toHaveLength(2);
    });

    it('a failed Bash result keeps its line, with the error first and the exit code', () => {
        const items = run((c) => {
            c.prompt('Run the tests');
            const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }]);
            c.results([{ toolId: r.toolIds[0] as string, content: 'Exit code 2\nnot ok 1 - south paddock', isError: true }]);
        });
        const tool = only(items, 'tool');
        expect(tool).toMatchObject({ status: 'error', summary: 'Ran npm test', output: { head: 'Exit code 2\nnot ok 1 - south paddock', exitCode: 2 } });
    });

    it('a refused call is denied, an interrupted one interrupted', () => {
        const items = run((c) => {
            c.prompt('Clean up');
            const r = c.reply([
                { type: 'tool_use', name: 'Bash', input: { command: 'rm -rf build' } },
                { type: 'tool_use', name: 'Bash', input: { command: 'sleep 100' } }
            ]);
            c.results([
                { toolId: r.toolIds[0] as string, isError: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected." },
                { toolId: r.toolIds[1] as string, isError: true, content: '[Request interrupted by user for tool use]', toolUseResult: claudeResults.bash('', '', { interrupted: true }) }
            ]);
        });
        const [denied, interrupted] = byKind(items, 'tool');
        expect(denied).toMatchObject({ status: 'denied', output: { exitCode: null } });
        expect(interrupted).toMatchObject({ status: 'interrupted', output: { exitCode: null } });
    });

    it('a Read result sets the lines read; an image Read carries the picture as a ref', () => {
        const png = paddockPng(32, 20);
        const items = run((c) => {
            c.prompt('Look');
            const r = c.reply([
                { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/src/grazing.js`, offset: 40, limit: 43 } },
                { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/README.md` } },
                { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/assets/map-labels.png` } }
            ]);
            c.results([
                { toolId: r.toolIds[0] as string, content: 'x', toolUseResult: claudeResults.readText(`${ROOT}/src/grazing.js`, 40, 43, 210) },
                { toolId: r.toolIds[1] as string, content: 'x', toolUseResult: claudeResults.readText(`${ROOT}/README.md`, 1, 12, 12) },
                { toolId: r.toolIds[2] as string, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }], toolUseResult: claudeResults.readImage(png) }
            ]);
        });
        const [partial, whole, image] = byKind(items, 'tool');
        expect(partial).toMatchObject({ summary: 'Read grazing.js', file: { display: 'src/grazing.js', viewer: 'text', lines: { from: 40, to: 82 } } });
        expect(partial?.output).toBeUndefined();
        expect(whole?.file).toEqual({ path: `${ROOT}/README.md`, display: 'README.md', viewer: 'markdown' });
        expect(image?.file?.viewer).toBe('image');
        expect(image?.images).toHaveLength(1);
        expect(image?.images[0]).toMatchObject({ mediaType: 'image/png', width: 32, height: 20, source: 'Read map-labels.png' });
        expect(image?.images[0]?.ref).toMatch(/^\d+\.c0\.i0$/);
    });

    it('an Edit result carries its diff from structuredPatch and never originalFile', () => {
        const items = run((c) => {
            c.prompt('Edit');
            const r = c.reply([{ type: 'tool_use', name: 'Edit', input: { file_path: `${ROOT}/src/grazing.js`, old_string: 'a', new_string: 'b' } }]);
            c.results([{ toolId: r.toolIds[0] as string, content: 'Updated.', toolUseResult: claudeResults.edit(`${ROOT}/src/grazing.js`, 'a', 'b', GRAZING_PATCH) }]);
            c.turnDuration();
        });
        const tool = only(items, 'tool');
        expect(tool).toMatchObject({ tool: 'edit', summary: 'Edited grazing.js', status: 'ok' });
        expect(tool.diff).toEqual({
            path: `${ROOT}/src/grazing.js`,
            change: 'edit',
            added: 2,
            removed: 1,
            hunks: [{ oldStart: 40, newStart: 40, lines: GRAZING_PATCH[0]?.lines }],
            more: false
        });
        expect(JSON.stringify(items)).not.toContain(ORIGINAL_FILE_MARKER);
        expect(only(items, 'turn-end')).toMatchObject({ filesChanged: [{ path: `${ROOT}/src/grazing.js`, display: 'src/grazing.js' }] });
    });

    it('a pending Edit or Write shows the change from its input before any result (§5.4)', () => {
        const items = run((c) => {
            c.prompt('Edit');
            c.reply([
                { type: 'tool_use', name: 'Edit', input: { file_path: `${ROOT}/src/grazing.js`, old_string: 'return feed;', new_string: 'return { feed, label };' } },
                { type: 'tool_use', name: 'Write', input: { file_path: `${ROOT}/docs/rotation.md`, content: '# Rotation\nNorth first.\n' } }
            ]);
        });
        const [edit, write] = byKind(items, 'tool');
        expect(edit).toMatchObject({ status: 'running', summary: 'Editing grazing.js', diff: { added: 1, removed: 1, hunks: [{ lines: ['-return feed;', '+return { feed, label };'] }] } });
        expect(write).toMatchObject({ status: 'running', summary: 'Writing rotation.md', diff: { change: 'create', added: 2 } });
    });

    it('a Write that created a file reads "Created", one that replaced it "Wrote"', () => {
        const items = run((c) => {
            c.prompt('Write');
            const r = c.reply([
                { type: 'tool_use', name: 'Write', input: { file_path: `${ROOT}/docs/new.md`, content: 'one\ntwo\n' } },
                { type: 'tool_use', name: 'Write', input: { file_path: `${ROOT}/docs/old.md`, content: 'three\n' } }
            ]);
            c.results([
                { toolId: r.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.writeCreate(`${ROOT}/docs/new.md`, 'one\ntwo\n') },
                { toolId: r.toolIds[1] as string, content: 'ok', toolUseResult: claudeResults.writeUpdate(`${ROOT}/docs/old.md`, 'three\n', [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-two', '+three'] }]) }
            ]);
        });
        const [created, replaced] = byKind(items, 'tool');
        expect(created).toMatchObject({ summary: 'Created new.md', diff: { change: 'create', added: 2, removed: 0 } });
        expect(replaced).toMatchObject({ summary: 'Wrote old.md', diff: { change: 'edit', added: 1, removed: 1 } });
        expect(JSON.stringify(items)).not.toContain(ORIGINAL_FILE_MARKER);
    });

    it('assistant text blocks of one message merge into one agent-text item', () => {
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Explain');
        const r = c.reply([
            { type: 'text', text: 'First paragraph.' },
            { type: 'text', text: 'Second paragraph.' },
            { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/a.md` } },
            { type: 'text', text: 'After the call.' }
        ]);
        const items = reduce('claude', c.lines).items();
        const texts = byKind(items, 'agent-text');
        expect(texts.map((t) => t.markdown)).toEqual(['First paragraph.\n\nSecond paragraph.', 'After the call.']);
        expect(texts.map((t) => t.id)).toEqual([`${r.messageId}:0`, `${r.messageId}:3`]);
        expect(texts[0]?.html).toBe('<p>First paragraph.</p><p>Second paragraph.</p>');
    });

    it('agent text is rendered by the supplied renderer, and cut at 64 KB with more', () => {
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Write a lot');
        c.reply([{ type: 'text', text: 'x'.repeat(70 * 1024) }]);
        c.reply([{ type: 'text', text: '<b>bold</b>' }]);
        const items = reduce('claude', c.lines, { renderMarkdown: (md) => `[${md.length}]` }).items();
        const [long, short] = byKind(items, 'agent-text');
        expect(long?.markdown).toHaveLength(64 * 1024);
        expect(long?.more).toBe(true);
        expect(long?.html).toBe(`[${64 * 1024}]`);
        expect(short?.more).toBeUndefined();
        const escaped = reduce('claude', c.lines).items();
        expect(byKind(escaped, 'agent-text')[1]?.html).toBe('<p>&lt;b&gt;bold&lt;/b&gt;</p>');
    });

    it('assistant thinking is a thinking item with its duration, and null text when empty', () => {
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Think');
        c.reply([
            { type: 'thinking', text: 'Paddocks first.', durationMs: 12_000 },
            { type: 'thinking', text: '', durationMs: 3000 }
        ]);
        const thinking = byKind(reduce('claude', c.lines).items(), 'thinking');
        expect(thinking.map((t) => [t.durationMs, t.text])).toEqual([
            [12_000, 'Paddocks first.'],
            [3000, null]
        ]);
    });

    it('assistant tool_use is a running tool item named by its kind', () => {
        const items = run((c) => {
            c.prompt('Go');
            c.reply([
                { type: 'tool_use', name: 'Glob', input: { pattern: '**/*.csv' } },
                { type: 'tool_use', name: 'WebFetch', input: { url: 'https://www.example.org/fencing', prompt: 'x' } },
                { type: 'tool_use', name: 'WebSearch', input: { query: 'fence tensioner' } },
                { type: 'tool_use', name: 'Agent', input: { description: 'Explore the rotation code', prompt: 'p', subagent_type: 'Explore' } },
                { type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: 'a' }] } },
                { type: 'tool_use', name: 'mcp__github__create_issue', input: {} },
                { type: 'tool_use', name: 'TaskStop', input: {} }
            ]);
        });
        expect(byKind(items, 'tool').map((t) => [t.tool, t.status, t.summary])).toEqual([
            ['search', 'running', 'Searching for "**/*.csv"'],
            ['fetch', 'running', 'Fetching example.org'],
            ['fetch', 'running', 'Searching the web for "fence tensioner"'],
            ['agent', 'running', 'Agent working: Explore the rotation code'],
            ['question', 'running', 'Asking you…'],
            ['mcp', 'running', 'Using github: create issue'],
            ['other', 'running', 'Using TaskStop']
        ]);
    });

    it('an Agent result links its subagent thread with its steps', () => {
        const items = run((c) => {
            c.prompt('Explore');
            const r = c.reply([{ type: 'tool_use', name: 'Agent', input: { description: 'Explore the rotation code', prompt: 'p', subagent_type: 'Explore' } }]);
            c.results([{ toolId: r.toolIds[0] as string, content: [{ type: 'text', text: 'Done.' }], toolUseResult: claudeResults.agent('a1b2c3', 41, 120_000) }]);
        });
        expect(only(items, 'tool')).toMatchObject({
            summary: 'Agent: Explore the rotation code',
            durationMs: 120_000,
            subagent: { thread: 'a1b2c3', type: 'Explore', steps: 41 }
        });
    });

    it('an API error is an api-error notice and the turn ends in error', () => {
        const items = run((c) => {
            c.prompt('Go');
            c.apiError('API Error: 529 Overloaded.');
            c.turnDuration(2000);
        });
        expect(only(items, 'notice')).toMatchObject({ notice: 'api-error', text: 'API Error: 529 Overloaded.' });
        expect(only(items, 'turn-end')).toMatchObject({ outcome: 'error', durationMs: 2000 });
    });

    it('system turn_duration is a turn-end with the turn\'s steps and files', () => {
        const items = run((c) => {
            c.prompt('Go');
            const r = c.reply([
                { type: 'tool_use', name: 'Read', input: { file_path: `${ROOT}/a.js` } },
                { type: 'tool_use', name: 'Write', input: { file_path: `${ROOT}/b.md`, content: 'b' } }
            ]);
            c.results([
                { toolId: r.toolIds[0] as string, content: 'a', toolUseResult: claudeResults.readText(`${ROOT}/a.js`, 1, 1, 1) },
                { toolId: r.toolIds[1] as string, content: 'ok', toolUseResult: claudeResults.writeCreate(`${ROOT}/b.md`, 'b') }
            ]);
            c.turnDuration(540_000, 14);
        });
        const end = only(items, 'turn-end');
        expect(end).toMatchObject({ durationMs: 540_000, steps: 2, outcome: 'done', filesChanged: [{ path: `${ROOT}/b.md`, display: 'b.md', viewer: 'markdown' }] });
        expect(end.id).toBe(`${end.turn}:end`);
        // No command changed a file: the optional fields are off, the JSON an older daemon sent.
        expect('commandFiles' in end).toBe(false);
        expect('commandFilesMore' in end).toBe(false);
    });

    describe('files a command changed (bashEditDiff) stay apart from edited ones', () => {
        /** 60 synthetic paths a `git merge` changed, two of which the turn also edits. */
        const merged = Array.from({ length: 60 }, (_, index) => `${ROOT}/${['src/paddocks', 'src/mobs', 'docs/plans', 'test/grazing'][index % 4]}/p${String(index)}.js`);
        const grazing = `${ROOT}/src/grazing.js`;
        const rotation = `${ROOT}/docs/rotation.md`;
        const plan = `${ROOT}/PLAN.md`;

        function mergeTurn(): ChatItem[] {
            return run((c) => {
                c.prompt('Merge the rotation branch and fix the plan');
                // An edit before the merge: rotation.md, which the merge then changes too.
                const before = c.reply([{ type: 'tool_use', name: 'Edit', input: { file_path: rotation, old_string: 'a', new_string: 'b' } }]);
                c.results([{ toolId: before.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.edit(rotation, 'a', 'b', GRAZING_PATCH) }]);
                // The merge: 60 files, grazing.js and rotation.md among them; one created, one deleted.
                const changed = [merged[0] as string, grazing, rotation, merged[1] as string, merged[2] as string, ...merged.slice(3, 58)];
                const merge = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'git merge rotation-2', description: 'Merge the rotation branch' } }]);
                c.results([
                    {
                        toolId: merge.toolIds[0] as string,
                        content: 'Merge made by the ort strategy.',
                        toolUseResult: claudeResults.bashChanged('Merge made by the ort strategy.\n', changed, { created: [merged[1] as string, merged[40] as string], deleted: [merged[2] as string] })
                    }
                ]);
                // Edits after it: grazing.js (which the merge changed) and a new PLAN.md.
                const after = c.reply([
                    { type: 'tool_use', name: 'Edit', input: { file_path: grazing, old_string: 'a', new_string: 'b' } },
                    { type: 'tool_use', name: 'Write', input: { file_path: plan, content: '# Plan\n' } }
                ]);
                c.results([
                    { toolId: after.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.edit(grazing, 'a', 'b', GRAZING_PATCH) },
                    { toolId: after.toolIds[1] as string, content: 'ok', toolUseResult: claudeResults.writeCreate(plan, '# Plan\n') }
                ]);
                c.turnDuration(3_120_000, 13);
            });
        }

        it('keeps the edits in filesChanged and the merge\'s other 58 files in commandFiles, a file in both counting as edited', () => {
            const end = only(mergeTurn(), 'turn-end');
            expect(end.filesChanged.map((file) => file.display)).toEqual(['docs/rotation.md', 'src/grazing.js', 'PLAN.md']);
            const commands = end.commandFiles ?? [];
            expect(commands).toHaveLength(58);
            const edited = new Set(end.filesChanged.map((file) => file.path));
            expect(commands.filter((file) => edited.has(file.path))).toEqual([]);
            expect(new Set(commands.map((file) => file.path)).size).toBe(58);
            // Every path absolute, shown relative to the workspace, as any FileRef.
            expect(commands[0]).toMatchObject({ path: merged[0], display: 'src/paddocks/p0.js', viewer: 'text' });
            expect(end.commandFilesMore).toBeUndefined();
        });

        it('carries a command file\'s counts only when its hunks came, and never a +0 for one that did not', () => {
            const commands = only(mergeTurn(), 'turn-end').commandFiles ?? [];
            const byPath = new Map(commands.map((file) => [file.path, file]));
            // The first five of the merge had hunks; two of those are now edited files.
            expect(byPath.get(merged[0] as string)).toMatchObject({ added: 2, removed: 1 });
            expect(byPath.get(merged[0] as string)?.change).toBeUndefined();
            expect(byPath.get(merged[1] as string)).toMatchObject({ change: 'create', added: 2, removed: 0 });
            expect(byPath.get(merged[2] as string)).toMatchObject({ change: 'delete', added: 0, removed: 1 });
            // Past the first five: no hunks, so no counts at all, but what createdFiles said still holds.
            const unknown = byPath.get(merged[10] as string);
            expect(unknown).toBeDefined();
            expect('added' in (unknown ?? {})).toBe(false);
            expect('removed' in (unknown ?? {})).toBe(false);
            expect(byPath.get(merged[40] as string)).toMatchObject({ change: 'create' });
            expect('added' in (byPath.get(merged[40] as string) ?? {})).toBe(false);
            expect(commands.filter((file) => file.added !== undefined)).toHaveLength(3);
        });

        it('adds counts across commands only while each carried the file\'s hunks, and an edit later takes a file over', () => {
            const a = merged[0] as string;
            const b = merged[1] as string;
            const items = run((c) => {
                c.prompt('Pull twice');
                const first = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'git pull' } }]);
                c.results([{ toolId: first.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.bashChanged('ok\n', [a, b]) }]);
                // The second command changes `a` again past its first five, so without hunks.
                const second = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'git pull' } }]);
                c.results([{ toolId: second.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.bashChanged('ok\n', [...merged.slice(10, 15), a, b]) }]);
                const edit = c.reply([{ type: 'tool_use', name: 'Edit', input: { file_path: b, old_string: 'a', new_string: 'b' } }]);
                c.results([{ toolId: edit.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.edit(b, 'a', 'b', GRAZING_PATCH) }]);
                c.turnDuration();
            });
            const end = only(items, 'turn-end');
            expect(end.filesChanged.map((file) => file.path)).toEqual([b]);
            const held = (end.commandFiles ?? []).find((file) => file.path === a);
            expect(held).toBeDefined();
            expect('added' in (held ?? {})).toBe(false);
            expect((end.commandFiles ?? []).map((file) => file.path)).toEqual([a, ...merged.slice(10, 15)]);
        });

        it('counts the files a command did not name, past Claude\'s 200, and caps the names a turn-end carries', () => {
            const many = Array.from({ length: 400 }, (_, index) => `${ROOT}/web/tiles/t${String(index)}.png`);
            const items = run((c) => {
                c.prompt('Check out the map branch');
                const first = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'git checkout map' } }]);
                // 600 changed: Claude names 200 of them.
                c.results([{ toolId: first.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.bashChanged('ok\n', many.slice(0, 200), { total: 600 }) }]);
                const second = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'git checkout main' } }]);
                c.results([{ toolId: second.toolIds[0] as string, content: 'ok', toolUseResult: claudeResults.bashChanged('ok\n', many.slice(200, 400)) }]);
                c.turnDuration();
            });
            const end = only(items, 'turn-end');
            expect(end.filesChanged).toEqual([]);
            expect(end.commandFiles).toHaveLength(200);
            // 400 unnamed by the first command, and the second's 200 past the turn-end's cap.
            expect(end.commandFilesMore).toBe(600);
        });

        it('adds nothing for a bashEditDiff that changed nothing, or a failed command', () => {
            const items = run((c) => {
                c.prompt('Look');
                const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }]);
                c.results([{ toolId: r.toolIds[0] as string, content: 'a', toolUseResult: claudeResults.bash('a\n', '', { bashEditDiff: { files: [], moreFiles: 0, shared: true } }) }]);
                const failed = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'git merge broken' } }]);
                c.results([{ toolId: failed.toolIds[0] as string, content: 'Exit code 1\nconflict', isError: true, toolUseResult: claudeResults.bashChanged('', [merged[0] as string]) }]);
                c.turnDuration();
            });
            const end = only(items, 'turn-end');
            expect(end.filesChanged).toEqual([]);
            expect('commandFiles' in end).toBe(false);
        });
    });

    it('system compact_boundary is a compacted notice with its token counts', () => {
        const items = run((c) => {
            c.compaction('s', 182_400, 31_200);
        });
        expect(only(items, 'notice').text).toBe('Context compacted · 182k to 31k tokens');
    });

    it('system away_summary is an away-summary notice', () => {
        const items = run((c) => {
            c.awaySummary('The labels went in.');
        });
        expect(only(items, 'notice')).toMatchObject({ notice: 'away-summary', text: 'While you were away', detail: 'The labels went in.' });
    });

    it('system informational and local_command are info notices', () => {
        const items = run((c) => {
            c.informational('Model switched.');
            c.localCommand('Set the model to fast.');
        });
        expect(byKind(items, 'notice').map((n) => [n.notice, n.text])).toEqual([
            ['info', 'Model switched.'],
            ['info', 'Set the model to fast.']
        ]);
    });

    it('queue-operation enqueue is a waiting prompt; remove and dequeue take it away', () => {
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Work');
        c.enqueue('First extra');
        c.enqueue('Second extra');
        const reducer = reduce('claude', c.lines);
        const waiting = byKind(reducer.items(), 'prompt').filter((p) => p.queued === 'waiting');
        expect(waiting.map((p) => [p.text, p.origin])).toEqual([
            ['First extra', 'queued'],
            ['Second extra', 'queued']
        ]);
        reducer.take();

        const tail = new ClaudeTranscriptBuilder();
        tail.removeQueued('Second extra', 'delivered_to_agent');
        tail.dequeue();
        reducer.feedLine(tail.lines[0] as string, 50_000);
        reducer.feedLine(tail.lines[1] as string, 50_100);
        const delta = reducer.take();
        expect([...delta.removed].sort()).toEqual(waiting.map((p) => p.id).sort());
        expect(byKind(reducer.items(), 'prompt').filter((p) => p.queued !== undefined)).toEqual([]);
    });

    it('popAll takes every waiting prompt away', () => {
        const items = run((c) => {
            c.prompt('Work');
            c.enqueue('a');
            c.enqueue('b');
            c.popAll();
        });
        expect(byKind(items, 'prompt')).toHaveLength(1);
    });

    it('attachment queued_command is the queued prompt, delivered, where it was absorbed', () => {
        const items = run((c) => {
            c.prompt('Work');
            const r = c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }]);
            c.enqueue('Also the fence');
            c.results([{ toolId: r.toolIds[0] as string, content: 'ok' }]);
            c.removeQueued('Also the fence', 'absorbed_mid_turn');
            c.queuedCommand('Also the fence');
            c.reply([{ type: 'text', text: 'Checking the fence too.' }]);
        });
        expect(items.map((item) => item.kind)).toEqual(['prompt', 'tool', 'prompt', 'agent-text']);
        const delivered = items[2] as PromptItem;
        expect(delivered).toMatchObject({ text: 'Also the fence', origin: 'queued', queued: 'delivered', turn: items[0]?.turn });
    });

    it('attachment queued_command from a peer or a task notification is a peer or a notice', () => {
        const items = run((c) => {
            c.prompt('Work');
            c.queuedCommand('From a peer', { kind: 'peer', name: 'gate-checker', body: 'Latch is loose.' });
            c.queuedCommand('<task-notification><summary>Build done</summary></task-notification>', { kind: 'task-notification' }, 'task-notification');
        });
        expect(items.map((item) => item.kind)).toEqual(['prompt', 'peer', 'notice']);
        expect(items[1]).toMatchObject({ from: 'gate-checker', text: 'Latch is loose.' });
        expect(items[2]).toMatchObject({ notice: 'background-task', text: 'Build done' });
    });

    it('attachment edited_text_file is an edited-by-you notice', () => {
        const items = run((c) => {
            c.editedFile(`${ROOT}/data/paddocks.csv`);
        });
        expect(only(items, 'notice')).toMatchObject({ notice: 'edited-by-you', text: 'You edited paddocks.csv' });
    });

    it('ai-title is the window title, the newest one winning', () => {
        const c = new ClaudeTranscriptBuilder();
        c.title('Label the paddocks');
        c.prompt('x');
        c.title('Label the paddocks and fix the fence');
        expect(reduce('claude', c.lines).title).toBe('Label the paddocks and fix the fence');
    });

    it('a user record with turnOrigin peer is a peer, although it is meta', () => {
        const items = run((c) => {
            c.peer('fence-checker', 'The north fence has a gap at post 14.');
        });
        const peer = only(items, 'peer');
        expect(peer).toMatchObject({ from: 'fence-checker', text: 'The north fence has a gap at post 14.' });
        expect(peer.turn).toBe(peer.id);
    });

    it('[Request interrupted by user] stops the running calls and ends the turn', () => {
        const items = run((c) => {
            c.prompt('Long job');
            c.reply([{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 600' } }]);
            c.interrupt();
        });
        expect(items.map((item) => item.kind)).toEqual(['prompt', 'tool', 'notice', 'turn-end']);
        expect(items[1]).toMatchObject({ status: 'interrupted' });
        expect(items[2]).toMatchObject({ notice: 'interrupted', text: 'Stopped by you' });
        expect(items[3]).toMatchObject({ outcome: 'interrupted' });
    });

    it('a turn with no turn_duration is closed when the next one starts', () => {
        const items = run((c) => {
            c.prompt('One');
            c.reply([{ type: 'text', text: 'Done one.' }]);
            c.tick(60_000);
            c.prompt('Two');
        });
        expect(items.map((item) => item.kind)).toEqual(['prompt', 'agent-text', 'turn-end', 'prompt']);
        expect(items[2]).toMatchObject({ turn: items[0]?.id, outcome: 'done', steps: 0 });
    });

    it('unknown records and torn lines are skipped, never an error', () => {
        const c = new ClaudeTranscriptBuilder();
        c.raw({ type: 'brand-new-record', payload: 1 });
        c.rawLine('{"parentUuid":null,"isSidechain":false,"type":"user","message":{"role":"us');
        c.raw({ parentUuid: null, isSidechain: false, type: 'assistant', message: { content: [{ type: 'mystery' }] } });
        c.prompt('Still fine');
        expect(reduce('claude', c.lines).items().map((item) => item.kind)).toEqual(['prompt']);
    });
});

describe('Claude Code: what the pending card and the row meta need (beyond §2.1)', () => {
    it('a WebFetch carries its URL', () => {
        const items = run((c) => {
            c.prompt('Read the guide');
            c.reply([{ type: 'tool_use', name: 'WebFetch', input: { url: 'https://www.example.org/fencing-guide', prompt: 'How?' } }]);
        });
        expect(only(items, 'tool')).toMatchObject({ tool: 'fetch', url: 'https://www.example.org/fencing-guide', summary: 'Fetching example.org' });
    });

    it('an AskUserQuestion carries its questions and options, then your answers', () => {
        const c = new ClaudeTranscriptBuilder();
        c.prompt('Fence?');
        const r = c.reply([{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: FENCE_QUESTIONS } }]);
        const reducer = reduce('claude', c.lines);
        const asking = only(reducer.items(), 'tool');
        expect(asking.questions).toEqual([
            {
                question: 'Fix post 14 now?',
                header: 'Fence',
                options: [
                    { label: 'Yes', description: 'Tighten the wire at post 14 today' },
                    { label: 'Later', description: 'Leave it for the weekly round' }
                ],
                multiSelect: false,
                answer: null
            },
            { question: 'Notify the drover?', header: 'Drover', options: [{ label: 'Yes', description: 'Send a message' }, { label: 'No', description: 'Say nothing' }], multiSelect: false, answer: null }
        ]);
        c.results([{ toolId: r.toolIds[0] as string, content: 'answered', toolUseResult: claudeResults.question({ 'Fix post 14 now?': 'Yes', 'Notify the drover?': 'No' }) }]);
        reducer.feedLine(c.lines[c.lines.length - 1] as string, 900_000);
        expect(only(reducer.items(), 'tool').questions?.map((q) => q.answer)).toEqual(['Yes', 'No']);
    });

    it('a test run carries its tally; a Grep its counts', () => {
        const items = run((c) => {
            c.prompt('Test');
            const r = c.reply([
                { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } },
                { type: 'tool_use', name: 'Grep', input: { pattern: 'feedOnOffer', output_mode: 'content' } },
                { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }
            ]);
            c.results([
                { toolId: r.toolIds[0] as string, content: 'x', toolUseResult: claudeResults.bash('ok 1\n# tests 5\n# pass 4\n# fail 1\n# skipped 0\n') },
                { toolId: r.toolIds[1] as string, content: 'x', toolUseResult: { mode: 'content', numFiles: 3, numLines: 7, filenames: [], content: 'x' } },
                { toolId: r.toolIds[2] as string, content: 'x', toolUseResult: claudeResults.bash('a.js\nb.js\n') }
            ]);
        });
        const [test, grep, ls] = byKind(items, 'tool');
        expect(test?.facts).toEqual({ tests: { passed: 4, failed: 1, skipped: 0 } });
        expect(grep?.facts).toEqual({ matches: 7, files: 3 });
        expect(ls?.facts).toBeUndefined();
    });
});

describe('the whole Claude scenario', () => {
    const reducer = reduce('claude', claudeScenario().lines);
    const items = reducer.items();

    it('reads every shape into the expected sequence of kinds', () => {
        expect(items.map((item) => item.kind)).toMatchInlineSnapshot(`
          [
            "prompt",
            "thinking",
            "agent-text",
            "tool",
            "tool",
            "tool",
            "agent-text",
            "tool",
            "tool",
            "tool",
            "tool",
            "agent-text",
            "turn-end",
            "prompt",
            "tool",
            "prompt",
            "tool",
            "notice",
            "turn-end",
            "notice",
            "notice",
            "notice",
            "turn-end",
            "prompt",
            "tool",
            "turn-end",
            "notice",
            "notice",
            "notice",
            "agent-text",
            "turn-end",
            "peer",
            "tool",
            "tool",
            "tool",
            "tool",
            "notice",
            "turn-end",
            "prompt",
            "tool",
            "prompt",
          ]
        `);
    });

    it('parallel calls that branch the parentUuid chain are all paired with their results', () => {
        const firstTurn = items.filter((item) => item.turn === items[0]?.turn && item.kind === 'tool') as ToolItem[];
        expect(firstTurn.map((t) => t.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'error', 'ok']);
    });

    it('ids are unique and every item belongs to a turn that started in the file', () => {
        const ids = items.map((item) => item.id);
        expect(new Set(ids).size).toBe(ids.length);
        const turns = new Set(items.filter((item) => item.id === item.turn).map((item) => item.id));
        for (const item of items) expect(turns.has(item.turn)).toBe(true);
    });

    it('names the newest unanswered call as pending, past the waiting queued prompt', () => {
        const last = items[items.length - 2] as ToolItem;
        expect(last).toMatchObject({ kind: 'tool', status: 'running' });
        expect(reducer.pending).toBe(last.id);
    });

    it('collects the paths the session named', () => {
        expect([...reducer.paths].sort()).toEqual([
            `${ROOT}/assets/map-labels.png`,
            `${ROOT}/data/paddocks.csv`,
            `${ROOT}/docs/rotation.md`,
            `${ROOT}/src/grazing.js`
        ]);
    });

    it('carries no base64 and no originalFile', () => {
        const json = JSON.stringify(items);
        expect(json).not.toContain(ORIGINAL_FILE_MARKER);
        expect(json).not.toMatch(/iVBORw0KGgo/); // the start of any base64 PNG
        expect(json).not.toContain('data:image');
    });
});
