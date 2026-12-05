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
 * source, which reads as text and keeps code blocks fenced.
 */

import type { ChatItem } from '@kelpi/core/transcript';

import { agentWord, type ChatAgent } from './format';
import { shownPromptText } from './sends';

export function chatPlainText(items: readonly ChatItem[], agent: ChatAgent): string {
    const blocks: string[] = [];
    let steps: string[] = [];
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
            case 'thinking':
            case 'turn-end':
                break;
        }
    }
    flush();
    return blocks.join('\n\n');
}
