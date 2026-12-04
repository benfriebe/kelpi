/** The reducer for an agent's transcript. Browser-safe, unlike `file.ts` which re-exports it. */

import { ClaudeNormaliser } from './claude.js';
import { CodexNormaliser } from './codex.js';
import type { NormaliserOptions, TranscriptNormaliser } from './normaliser.js';
import type { TranscriptAgent } from './types.js';

export function createNormaliser(agent: TranscriptAgent, options: NormaliserOptions = {}): TranscriptNormaliser {
    return agent === 'claude' ? new ClaudeNormaliser(options) : new CodexNormaliser(options);
}
