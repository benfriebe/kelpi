import { describe, expect, it } from 'vitest';

import { agentPromptKey, canonicalJson } from './agent-prompt.js';

describe('canonicalJson', () => {
    it('sorts object keys at every depth and keeps array order', () => {
        expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
    });

    it('drops undefined members, as JSON does, and reads an undefined array slot as null', () => {
        expect(canonicalJson({ a: undefined, b: 'x' })).toBe('{"b":"x"}');
        expect(canonicalJson([undefined, 1])).toBe('[null,1]');
    });
});

describe('agentPromptKey (#483)', () => {
    const bash = { toolName: 'Bash', toolInput: { command: 'rm -rf build', description: 'Clean' } };

    it('is one key for one prompt whatever the key order of its input', () => {
        expect(agentPromptKey(bash)).toBe(agentPromptKey({ toolName: 'Bash', toolInput: { description: 'Clean', command: 'rm -rf build' } }));
        expect(agentPromptKey(bash)).toMatch(/^p1:[0-9a-f]{16}$/);
    });

    it('tells apart the agent, the tool and the input', () => {
        const keys = new Set([
            agentPromptKey(bash),
            agentPromptKey({ ...bash, agentID: 'agent-a' }),
            agentPromptKey({ ...bash, agentID: 'agent-b' }),
            agentPromptKey({ ...bash, toolName: 'Shell' }),
            agentPromptKey({ ...bash, toolInput: { command: 'rm -rf build/', description: 'Clean' } })
        ]);
        expect(keys.size).toBe(5);
    });

    it('reads an empty agent id as the main thread, and a missing input as null', () => {
        expect(agentPromptKey({ ...bash, agentID: '' })).toBe(agentPromptKey(bash));
        expect(agentPromptKey({ toolName: 'Bash', toolInput: undefined })).toBe(agentPromptKey({ toolName: 'Bash', toolInput: null }));
    });

    it('hashes the UTF-8 bytes, so non-ASCII input is stable', () => {
        expect(agentPromptKey({ toolName: 'Write', toolInput: { content: 'naïve ☃ 😀' } })).toBe(
            agentPromptKey({ toolName: 'Write', toolInput: { content: 'naïve ☃ 😀' } })
        );
        // A known value pins the algorithm, so the CLI and an older daemon cannot drift apart.
        expect(agentPromptKey({ toolName: 'Bash', toolInput: { command: 'ls' } })).toBe('p1:ade00754c572e6b3');
    });
});
