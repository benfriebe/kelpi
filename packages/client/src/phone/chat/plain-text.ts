/**
 * The loaded chat as plain text (Select text's Copy all over Chat, T8): what a person reading it
 * would want in a note or a message, in the order it was said.
 *
 *   You: Label the paddocks
 *
 *   Claude: Added the label to each paddock.
 *
 *   · Read grazing.js
 *   · Ran npm test (exit 0)
 *
 * Prompts and replies whole; each tool its folded line (with the exit code when a command failed);
 * notices as they read; thinking left out, as Chat folds it away. The agent's text is its markdown
 * source, which reads as text and keeps code blocks fenced. A finished turn that changed files
 * ends in the line its "Files changed" strip says, by the strip's rules: every edited file with
 * what is known of it, and the files only commands changed as their count.
 *
 *   Files changed: grazing.js (+3 −1), rotation.md (new), PLAN.md, and 58 files changed by commands
 */

import type { ChatItem, TurnEndItem } from '@kelpi/core/transcript';

import { agentWord, baseName, changeText, commandFilesLabel, type ChatAgent } from './format';
import { commandFileCount, editedFile } from './layout';
import { shownPromptText } from './sends';

/**
 * A finished turn's "Files changed" as a line, or null when it changed nothing. `turn` is the
 * turn's items, whose diffs say each edited file's lines.
 */
export function filesChangedLine(end: TurnEndItem, turn: readonly ChatItem[]): string | null {
    const edited = end.filesChanged.map((file) => {
        const text = changeText(editedFile(file, turn));
        return text === '' ? baseName(file.display) : `${baseName(file.display)} (${text})`;
    });
    const commands = commandFileCount(end);
    if (edited.length === 0 && commands === 0) return null;
    if (commands === 0) return `Files changed: ${edited.join(', ')}`;
    if (edited.length === 0) return `Files changed: ${commandFilesLabel(commands)}`;
    return `Files changed: ${edited.join(', ')}, and ${commandFilesLabel(commands)}`;
}

export function chatPlainText(items: readonly ChatItem[], agent: ChatAgent): string {
    const blocks: string[] = [];
    let steps: string[] = [];
    // Each turn's items, for its files' lines.
    const turns = new Map<string, ChatItem[]>();
    for (const item of items) {
        const held = turns.get(item.turn);
        if (held === undefined) turns.set(item.turn, [item]);
        else held.push(item);
    }
    const flush = (): void => {
        if (steps.length > 0) blocks.push(steps.join('\n'));
        steps = [];
    };
    for (const item of items) {
        switch (item.kind) {
            case 'prompt':
                flush();
                blocks.push(`You: ${shownPromptText(item)}`);
                break;
            case 'agent-text':
                flush();
                blocks.push(`${agentWord(agent)}: ${item.markdown.trim()}`);
                break;
            case 'peer':
                flush();
                blocks.push(`${item.from}: ${item.text}`);
                break;
            case 'notice':
                flush();
                blocks.push(`(${item.text})`);
                break;
            case 'tool': {
                const exit = item.output?.exitCode ?? null;
                steps.push(`· ${item.summary}${exit !== null && exit !== 0 ? ` (exit ${String(exit)})` : ''}`);
                break;
            }
            case 'turn-end': {
                const line = filesChangedLine(item, turns.get(item.turn) ?? []);
                if (line !== null) {
                    flush();
                    blocks.push(line);
                }
                break;
            }
            case 'thinking':
                break;
        }
    }
    flush();
    return blocks.join('\n\n');
}
