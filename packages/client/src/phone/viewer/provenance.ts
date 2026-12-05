/**
 * Where a file in the chat came from, for the file viewer's header ("docs · written by Claude",
 * mockup `05-file-viewer`): what the agent last did to it in the conversation the phone holds.
 */

import type { ChatItem } from '@kelpi/core/transcript';

import { agentWord, type ChatAgent } from '../chat/format';

/** "written by Claude", "edited by Codex", "read by Claude"; null when no item names the file. */
export function fileProvenance(items: readonly ChatItem[], path: string, agent: ChatAgent): string | null {
    const who = agentWord(agent);
    for (let at = items.length - 1; at >= 0; at -= 1) {
        const item = items[at];
        if (item === undefined || item.kind !== 'tool') continue;
        if (item.diff?.path !== path && item.file?.path !== path) continue;
        if (item.diff?.change === 'create' || item.tool === 'write') return `written by ${who}`;
        if (item.diff !== undefined || item.tool === 'edit') return `edited by ${who}`;
        if (item.tool === 'read' || item.tool === 'image-view') return `read by ${who}`;
        return `named by ${who}`;
    }
    return null;
}
