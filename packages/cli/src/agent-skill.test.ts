/**
 * The bundled agent skill (`resources/skills/kelpi-agentic/SKILL.md`) is the manual an agent reads
 * before it drives Kelpi. Nothing else holds these two properties, so they are asserted here:
 *
 *   - **It stays small.** The whole document is loaded into the agent's context each time the
 *     skill triggers. Workflow and rules belong in it; flag reference belongs in `--help`, which
 *     the document points at. The caps are a budget, not a target.
 *   - **It names every command the help advertises**, and nothing the help does not. A command
 *     added to the CLI without a mention is one agents will not find; a command renamed or removed
 *     without an edit is one they will keep trying.
 *
 * Detail that only some tasks need lives in `topics/`, which `kelpi --skill <topic>` prints
 * (`./commands/skill.ts`). The document has to name each topic, since naming it is the only way an
 * agent learns it exists, and a topic has to fit the same budget.
 *
 * The command list is read from the usage blocks rather than from the handlers: the handlers
 * dispatch in four different shapes, and "what `--help` prints" is the thing the document defers to.
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { BUILTIN_CLI_VERBS } from '@kelpi/protocol';
import { describe, expect, it } from 'vitest';

import { documentUsage } from './commands/document.js';
import { skillTopics } from './commands/skill.js';
import { pluginUsage } from './commands/plugin.js';
import * as usage from './usage.js';

const MAX_LINES = 500;
const MAX_CHARACTERS = 30_000;
/** The agent-skill format's own limit on a description. */
const MAX_DESCRIPTION_CHARACTERS = 1024;

/**
 * Verbs whose subcommands are for people, not agents. The verb itself must still be named (the
 * document says to leave it alone); its subcommands need not be.
 */
const PEOPLE_ONLY: ReadonlySet<string> = new Set(['daemon']);

const SKILL_DIR = fileURLToPath(new URL('../resources/skills/kelpi-agentic', import.meta.url));
const skill = fs.readFileSync(`${SKILL_DIR}/SKILL.md`, 'utf8');
const topics = new Map(skillTopics(SKILL_DIR).map((name) => [name, fs.readFileSync(`${SKILL_DIR}/topics/${name}.md`, 'utf8')]));

const VERBS = BUILTIN_CLI_VERBS.filter((verb) => verb !== 'version' && verb !== 'help');
/** `split`, or an alternation such as `list|create|move`. */
const SUBCOMMANDS = /^[a-z][a-z-]*(?:\|[a-z][a-z-]*)*$/;

/** Every `verb` -> subcommands pair the CLI's usage text advertises. */
function advertisedCommands(): Map<string, Set<string>> {
    const commands = new Map<string, Set<string>>(VERBS.map((verb) => [verb, new Set<string>()]));
    const add = (verb: string, token: string): void => {
        const words = token.replace(/^\(/, '').replace(/\)$/, '');
        if (!SUBCOMMANDS.test(words)) return;
        for (const word of words.split('|')) commands.get(verb)?.add(word);
    };

    // `  kelpi pane split [...]`, `  kelpi tab close|close-others [...]`, `  kelpi open [--here] ...`.
    const blocks = Object.values(usage as Record<string, unknown>).filter((value): value is string => typeof value === 'string');
    for (const block of blocks) {
        for (const line of block.split('\n')) {
            const match = /^\s+kelpi ([a-z][a-z-]*)(?:\s+(\S+))?/.exec(line);
            if (match === null) continue;
            const [, verb, token] = match;
            if (verb !== undefined && token !== undefined && commands.has(verb)) add(verb, token);
        }
    }
    // `kelpi plugin` and `kelpi document` list their actions bare, one per indented line.
    for (const [verb, block] of [['plugin', pluginUsage], ['document', documentUsage]] as const) {
        for (const line of block.split('\n')) {
            const match = /^ {2}(\S+)/.exec(line);
            if (match?.[1] !== undefined) add(verb, match[1]);
        }
    }
    return commands;
}

/** `kelpi <verb>` appears as a whole word. */
function namesVerb(text: string, verb: string): boolean {
    return new RegExp(`(?<![\\w-])kelpi ${verb}(?![\\w-])`).test(text);
}

/** `<verb> <subcommand>` appears, directly or inside an alternation (`tab list|new|select`). */
function namesSubcommand(text: string, verb: string, subcommand: string): boolean {
    return new RegExp(`(?<![\\w-])${verb} (?:[a-z-]+\\|)*${subcommand}(?![\\w-])`).test(text);
}

/** The `kelpi <verb> [a|b|c]` entries of the document's "Command index" block. */
function indexedCommands(): { verb: string; subcommands: string[] }[] {
    const block = /## Command index\n\n```text\n([\s\S]*?)\n```/.exec(skill)?.[1] ?? '';
    return block
        .split(/\n| {2,}/)
        .map((entry) => /^kelpi ([a-z][a-z-]*)(?: (\S+))?/.exec(entry.trim()))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => ({
            verb: match[1] ?? '',
            subcommands: match[2] !== undefined && SUBCOMMANDS.test(match[2]) ? match[2].split('|') : []
        }));
}

describe('the bundled kelpi-agentic skill', () => {
    it('should carry valid skill front matter', () => {
        const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? '';
        expect(frontMatter).toMatch(/^name: kelpi-agentic$/m);
        const description = (/^description: >?\n?([\s\S]*)$/m.exec(frontMatter)?.[1] ?? '')
            .split('\n')
            .map((line) => line.trim())
            .join(' ')
            .trim();
        expect(description.length).toBeGreaterThan(0);
        expect(description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARACTERS);
    });

    it('should stay small enough to read whole', () => {
        expect(skill.split('\n').length).toBeLessThanOrEqual(MAX_LINES);
        expect(skill.length).toBeLessThanOrEqual(MAX_CHARACTERS);
    });

    it('should point at the help for flags', () => {
        expect(skill).toContain('kelpi --help');
        expect(skill).toContain('kelpi <command> <subcommand> --help');
    });

    it('should read a usable command list out of the usage blocks', () => {
        // Guards the two tests below: a change to how usage is written must not empty the list
        // and leave them passing on nothing.
        const advertised = advertisedCommands();
        expect([...advertised.keys()].sort()).toEqual([...VERBS].sort());
        expect([...(advertised.get('pane') ?? [])]).toEqual(expect.arrayContaining(['split', 'send-key', 'move-to-new-tab']));
        expect([...(advertised.get('web') ?? [])]).toEqual(expect.arrayContaining(['click', 'tab-new', 'inspect-result']));
        expect([...(advertised.get('plugin') ?? [])]).toEqual(expect.arrayContaining(['init', 'rollback', 'service-call']));
        expect([...(advertised.get('document') ?? [])]).toEqual(expect.arrayContaining(['get', 'csv-edit', 'header-row']));
        expect([...advertised.values()].reduce((total, subcommands) => total + subcommands.size, 0)).toBeGreaterThan(100);
    });

    it('should name every command the help advertises', () => {
        const missing: string[] = [];
        for (const [verb, subcommands] of advertisedCommands()) {
            if (!namesVerb(skill, verb)) missing.push(`kelpi ${verb}`);
            if (PEOPLE_ONLY.has(verb)) continue;
            for (const subcommand of subcommands) {
                if (!namesSubcommand(skill, verb, subcommand)) missing.push(`kelpi ${verb} ${subcommand}`);
            }
        }
        // A command listed here is in `--help` but not in SKILL.md. Name it there (the "Command
        // index" block is enough), or add its verb to PEOPLE_ONLY if agents should not run it.
        expect(missing).toEqual([]);
    });

    it('should keep each topic small enough to read whole, and free of front matter', () => {
        expect(topics.size).toBeGreaterThan(0);
        for (const [name, text] of topics) {
            expect(text.split('\n').length, name).toBeLessThanOrEqual(MAX_LINES);
            expect(text.length, name).toBeLessThanOrEqual(MAX_CHARACTERS);
            // A topic is printed as it is, so it starts with its own title.
            expect(text.startsWith('# '), name).toBe(true);
        }
    });

    it('should name every topic, and point at none that does not exist', () => {
        const mentioned = (text: string): string[] => [...text.matchAll(/kelpi --skill ([a-z][a-z0-9-]*)/g)].map((match) => match[1] ?? '');
        // A topic missing here ships beside the CLI but no agent is ever told to read it.
        expect([...new Set(mentioned(skill))].sort()).toEqual([...topics.keys()].sort());
        for (const [name, text] of topics) {
            expect(mentioned(text).filter((topic) => !topics.has(topic)), name).toEqual([]);
        }
    });

    it('should index no command the help does not advertise', () => {
        const advertised = advertisedCommands();
        const indexed = indexedCommands();
        expect(indexed.length).toBeGreaterThan(10);
        const unknown: string[] = [];
        for (const { verb, subcommands } of indexed) {
            const known = advertised.get(verb);
            if (known === undefined) unknown.push(`kelpi ${verb}`);
            else unknown.push(...subcommands.filter((name) => !known.has(name)).map((name) => `kelpi ${verb} ${name}`));
        }
        // A command listed here is in SKILL.md's index but not in `--help`: renamed or removed.
        expect(unknown).toEqual([]);
    });
});
