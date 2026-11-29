/**
 * #483: the prompt identity across the two real code paths, over PermissionRequest / PostToolUse
 * pairs (`tests/fixtures/hook-payloads/prompt-pairs.json`, which says which payloads are captured
 * and which follow the hooks reference). The daemon's side is what `kelpi event permission-request`
 * sends, decoded the way the daemon decodes it and keyed as `handlers/app/permissions.ts` keys it;
 * the CLI's side is what `kelpi event resume` derives from the result's stdin. Neither side is
 * built from the other's object.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { answeredPrompt, type PendingPrompt } from '@kelpi/core/agent';
import { agentPromptKey, decodeWireObject } from '@kelpi/protocol';
import { describe, expect, it } from 'vitest';

import type { JsonObject } from '../json.js';
import { hookPromptKey, permissionRequestPayload } from './event.js';

interface Pair {
    readonly name: string;
    readonly source: string;
    readonly expect: 'exact' | 'fallback';
    readonly permissionRequest: JsonObject;
    readonly result: JsonObject;
}

const PANE = '1B4E4E5A-9F2B-4C58-8D1F-2A81D9A3E111';
const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures', 'hook-payloads', 'prompt-pairs.json');
const { pairs } = JSON.parse(fs.readFileSync(fixture, 'utf8')) as { pairs: Pair[] };

/** The daemon's open prompt for a PermissionRequest stdin, through the CLI's request and the wire decoder. */
function daemonPrompt(stdin: JsonObject): PendingPrompt {
    const line = permissionRequestPayload(PANE, stdin);
    if (line === null) throw new Error('the CLI sent no permission-request');
    const decoded = decodeWireObject(line);
    if (!decoded.ok || decoded.message.command !== 'permission-request') throw new Error('the daemon would drop the line');
    const message = decoded.message;
    return {
        key: agentPromptKey({ agentID: message.agent_id, toolName: message.tool_name, toolInput: message.tool_input }),
        agentID: message.agent_id ?? null,
        toolName: message.tool_name
    };
}

/** The resume the CLI sends for a result stdin, as the daemon decodes it. */
function resumeOf(stdin: JsonObject): { promptKey?: string; agentID?: string; toolName?: string } {
    const agentID = typeof stdin['agent_id'] === 'string' && stdin['agent_id'].length > 0 ? stdin['agent_id'] : undefined;
    const line = {
        command: 'resume',
        pane_id: PANE,
        prompt_key: hookPromptKey(stdin),
        tool_name: stdin['tool_name'],
        ...(agentID === undefined ? {} : { agent_id: agentID })
    };
    const decoded = decodeWireObject(line);
    if (!decoded.ok || decoded.message.command !== 'resume') throw new Error('the daemon would drop the resume');
    const message = decoded.message;
    return {
        ...(message.prompt_key !== undefined ? { promptKey: message.prompt_key } : {}),
        ...(message.agent_id !== undefined ? { agentID: message.agent_id } : {}),
        ...(message.tool_name !== undefined ? { toolName: message.tool_name } : {})
    };
}

describe('prompt identity over PermissionRequest / tool-result pairs (#483)', () => {
    it('has the pairs the review asked for', () => {
        expect(pairs.map((pair) => pair.name)).toEqual([
            'bash-spike',
            'write',
            'edit',
            'bash-failure',
            'subagent-bash',
            'ask-user-question',
            'exit-plan-mode',
            'captured-bash',
            'captured-write',
            'captured-edit',
            'captured-subagent-bash'
        ]);
    });

    it.each(pairs.map((pair) => [pair.name, pair] as const))('%s: the resume answers its prompt', (_name, pair) => {
        const prompt = daemonPrompt(pair.permissionRequest);
        const resume = resumeOf(pair.result);
        if (pair.expect === 'exact') expect(resume.promptKey).toBe(prompt.key);
        else expect(resume.promptKey).not.toBe(prompt.key);
        expect(answeredPrompt([prompt], resume)).toBe(0);
    });

    it.each(pairs.map((pair) => [pair.name, pair] as const))('%s: no other agent\'s result answers it', (_name, pair) => {
        const prompt = daemonPrompt(pair.permissionRequest);
        const sibling = resumeOf({ ...pair.result, agent_id: 'some-other-agent' });
        expect(answeredPrompt([prompt], sibling)).toBe(-1);
    });

    it('keeps the subagent apart from the main thread even for the same tool and input', () => {
        const subagent = pairs.find((pair) => pair.name === 'subagent-bash');
        if (subagent === undefined) throw new Error('missing pair');
        const { agent_id: _agent, agent_type: _type, ...mainThread } = subagent.result;
        expect(answeredPrompt([daemonPrompt(subagent.permissionRequest)], resumeOf(mainThread))).toBe(-1);
    });
});
