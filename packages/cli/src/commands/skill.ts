/**
 * `kelpi --skill [<topic>]`: the agent manual, printed by the CLI that ships it.
 *
 * The manual is the bundled `kelpi-agentic` skill (`resources/skills/kelpi-agentic/`), found the
 * way `kelpi install-hooks` finds it (`../install/skill.ts`): beside the running bundle in the
 * packaged app, or under `resources/` in a checkout. Printing it from the CLI gives an agent the
 * manual of the build it is about to drive, whatever agent it is and whether or not a copy was
 * ever installed into `~/.claude/skills`.
 *
 *   - `kelpi --skill` prints `SKILL.md` without its front matter (that block is for the skill
 *     loader, not for a reader).
 *   - `kelpi --skill <topic>` prints `topics/<topic>.md`. `SKILL.md` is loaded whole each time the
 *     skill triggers, so the detail only some tasks need (driving a web pane, authoring a plugin)
 *     lives in a topic an agent asks for.
 *
 * Everything goes to stdout, exit 0. An unknown topic, a second argument or a build that carries
 * no manual is a line on stderr, exit 1.
 */

import fs from 'node:fs';
import path from 'node:path';

import { isHelpToken } from '../args.js';
import { nodeInstallFs } from '../install/fs.js';
import { resolveSelfExecutable } from '../install/self.js';
import { SKILL_FILE, skillSourceCandidates } from '../install/skill.js';
import { errLine, exit, writeOut } from '../io.js';

export const SKILL_TOPICS_DIR = 'topics';

/** A topic is one lowercase word, which also keeps `--skill ../x` from naming a file. */
const TOPIC_NAME = /^[a-z][a-z0-9-]*$/;

/** The read-only filesystem the manual is read through (tests bind a fixture). */
export interface SkillManualFs {
    /** File contents, or null when the file is absent or unreadable. */
    readFile(file: string): string | null;
    /** The names in a directory, or an empty list when it is absent. */
    listDir(dir: string): string[];
}

export const nodeSkillManualFs: SkillManualFs = {
    readFile(file) {
        try {
            return fs.readFileSync(file, 'utf8');
        } catch {
            return null;
        }
    },
    listDir(dir) {
        try {
            return fs.readdirSync(dir);
        } catch {
            return [];
        }
    }
};

export type SkillManualResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly message: string };

/** `SKILL.md` without the `--- ... ---` block the skill loader reads. */
export function stripFrontMatter(document: string): string {
    return document.replace(/^---\n[\s\S]*?\n---\n+/, '');
}

/** The topics a bundled skill directory carries, sorted. */
export function skillTopics(dir: string, fsys: SkillManualFs = nodeSkillManualFs): string[] {
    return fsys
        .listDir(path.join(dir, SKILL_TOPICS_DIR))
        .filter((name) => name.endsWith('.md'))
        .map((name) => name.slice(0, -'.md'.length))
        .filter((name) => TOPIC_NAME.test(name))
        .sort();
}

function usage(topics: readonly string[]): string {
    const list = topics.length === 0 ? '' : `\nTopics: ${topics.join(', ')}\n`;
    return `Usage:\n  kelpi --skill [<topic>]\n\nPrints the agent manual, or one of its topics.\n${list}`;
}

/**
 * What `kelpi --skill <args>` prints. `dirs` are the candidate skill directories, in order; the
 * first one that holds a `SKILL.md` is the manual.
 */
export function skillManual(
    args: readonly string[],
    dirs: readonly string[],
    fsys: SkillManualFs = nodeSkillManualFs
): SkillManualResult {
    let found: { dir: string; contents: string } | null = null;
    for (const dir of dirs) {
        const contents = fsys.readFile(path.join(dir, SKILL_FILE));
        if (contents !== null) {
            found = { dir, contents };
            break;
        }
    }
    if (found === null) return { ok: false, message: 'this build carries no bundled manual' };

    const topics = skillTopics(found.dir, fsys);
    const [topic, ...rest] = args;
    if (topic === undefined) return { ok: true, text: stripFrontMatter(found.contents) };
    if (isHelpToken(topic)) return { ok: true, text: usage(topics) };
    if (rest.length > 0) return { ok: false, message: `takes one topic, got: ${args.join(' ')}` };

    const text = TOPIC_NAME.test(topic)
        ? fsys.readFile(path.join(found.dir, SKILL_TOPICS_DIR, `${topic}.md`))
        : null;
    if (text === null) {
        const known = topics.length === 0 ? 'this build has no topics' : `topics: ${topics.join(', ')}`;
        return { ok: false, message: `unknown topic "${topic}" (${known})` };
    }
    return { ok: true, text };
}

export function handleSkill(args: string[]): void {
    const executable = resolveSelfExecutable(process.argv, nodeInstallFs);
    const result = skillManual(args, skillSourceCandidates({ executable }));
    if (!result.ok) {
        errLine(`kelpi --skill: ${result.message}`);
        exit(1);
    }
    writeOut(result.text.endsWith('\n') ? result.text : `${result.text}\n`);
}
