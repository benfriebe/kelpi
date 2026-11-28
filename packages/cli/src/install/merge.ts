/**
 * The hook-config deep merge — a line-by-line port of the Swift era's `scripts/merge_hooks.py`
 * (CLI-148, CLI-149).
 *
 * Claude Code's `settings.json` and Codex CLI's `hooks.json` share one three-level shape:
 *
 *     { "hooks": { "<Event>": [ { "matcher"?: string, "hooks": [ {type, command}, … ] }, … ] } }
 *
 * so one merge serves both files. Three behaviours are the whole contract, and each exists
 * because of a failure someone actually hit:
 *
 *  1. **Unrelated user hooks survive.** The installer is re-run as the repair path `kelpi doctor`
 *     suggests, so it must never be a config rewrite.
 *  2. **kelpi-managed commands are deduped by their flag-less base** — everything before the first
 *     ` --`. Any existing command *containing* that base is removed, which is what makes
 *     `/Applications/Nex.app/Contents/Helpers/nex event stop` (the old absolute-path install),
 *     a bare `kelpi event stop`, and `kelpi event stop --agent codex` all one identity instead of
 *     three hooks that double-fire on every turn.
 *  3. **Groups are matched by matcher.** An incoming matcher-less group joins an existing
 *     matcher-less group; a *stale* group (the pre-v0.19 `"matcher": "startup"` SessionStart)
 *     loses its kelpi command in step 2, empties, gets pruned, and the matcher-less replacement is
 *     appended — which is exactly how issue #181 heals on a re-run.
 *
 * The documented trade-off comes with it: a *composite* user command that embeds a kelpi base
 * (`notify.sh && kelpi event stop`) is swept from that event too. Keeping it would double-fire the
 * kelpi event, which is the worse failure mode. `merge_hooks.py` says so in its docstring and the
 * port keeps the behaviour rather than "improving" it into a wire difference.
 *
 * Port deviation (deliberate, and the reason `extraBases` exists): the Swift installer always
 * wrote a bare `kelpi`, so the incoming command's own base was a sufficient dedupe identity. This
 * CLI may write an ABSOLUTE path (a dev checkout, or an app bundle that is not on `PATH`), whose
 * base — `/Users/x/kelpi.js event stop` — is not a substring of the bare `kelpi event stop` an older
 * installer left behind. Passing the canonical bare bases as `extraBases` restores the sweep in
 * both directions. With a bare command prefix the two sets are identical and the behaviour is
 * byte-for-byte the Python's.
 *
 * Second port deviation (#472), opt-in through `MergeOptions.keepsUserMatcher`: the Python
 * dropped the group a kelpi command was swept from once it emptied, and appended a matcher-less
 * one, so a user's own matcher on kelpi's hook (the `Notification` matcher people add to filter
 * Claude's `idle_prompt`) vanished on every re-run. When the sweep empties exactly one group that
 * held only kelpi's hook and carried a matcher, the incoming hook now goes back into that group,
 * matcher and position kept. `SessionStart` is never offered this: its stale `"startup"` matcher
 * is the #181 bug the sweep exists to heal. A group that also holds the user's own hooks still
 * loses kelpi's (it moves to the matcher-less group), as before. Without the option the merge is
 * the Python's byte for byte, which is what the goldens check.
 *
 * Everything here is pure: JSON in, JSON out, no filesystem. `./hooks.ts` owns the IO.
 */

import type { JsonObject, JsonValue } from '../json.js';

/** `merge_hooks.py`'s `base_command`: the prefix before the first ` --`, trimmed. */
export function baseCommand(command: string): string {
    return (command.split(' --')[0] ?? '').trim();
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The second half of the dedupe identity, and the reason it exists.
 *
 * The Python's substring sweep worked because every path it had to recognise ended in `/kelpi`, so
 * the bare base `kelpi event stop` was literally inside `/Applications/Nex.app/Contents/Helpers/nex
 * event stop`. This CLI's bundle is `dist/kelpi.js`, and `kelpi.js event stop` does **not** contain
 * `kelpi event stop` — a substring-only sweep would leave the old hook in place beside the new one
 * and every agent turn would fire twice.
 *
 * So each incoming command also contributes a structural pattern derived from its own trailing
 * `event <verb>`: "a token whose basename is `kelpi` (optionally `.js`/`.mjs`/`.cjs`, optionally
 * quoted), followed by `event <that verb>` at the end of the base". It recognises a bare `kelpi`,
 * any absolute path, a `node …/kelpi.js` invocation and the `notify.sh && kelpi event stop` composite
 * alike — and it is used in UNION with the Python's substring test, never instead of it, so the
 * sweep is always a superset of what the shell installer did.
 */
export function kelpiInvocationPattern(base: string): RegExp | null {
    const match = /\bevent\s+([A-Za-z0-9._-]+)$/.exec(base);
    const verb = match?.[1];
    if (verb === undefined) return null;
    // `nex` stays in the alternation: every hook installed before the Kelpi rename runs a bare
    // `nex` (or a `/nex`-suffixed path), and the sweep replacing it with the `kelpi` form is
    // exactly how those installs migrate instead of firing twice.
    return new RegExp(`(^|[\\s/'"])(?:kelpi|nex)(\\.[cm]?js)?['"]?\\s+event\\s+${escapeRegExp(verb)}$`);
}

function isObject(value: JsonValue | undefined): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Structural clone, so a merged result never aliases the caller's incoming template. */
function clone<T extends JsonValue>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/** Python's `g.get("matcher") == new_matcher`, with absent and `null` reading the same. */
function sameMatcher(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** The command strings a group would run — non-command entries read as absent. */
function commandOf(hook: JsonValue): string | null {
    if (!isObject(hook)) return null;
    if (hook['type'] !== 'command') return null;
    const command = hook['command'];
    return typeof command === 'string' ? command : null;
}

/** A hook that reports to the legacy Nex app: a bare `nex`, or a path ending in `/nex`, then `event <verb>`. */
const NEX_EVENT_BASE = /(^|[\s/'"])nex(\.[cm]?js)?['"]?\s+event\s+[A-Za-z0-9._-]+$/;

/**
 * The hook commands in a Claude or Codex hook file that report to the legacy Nex app (#360).
 * `mergeHooks` sweeps them in favour of the `kelpi` form, and from then on Nex records no new
 * session ids, which `installHooks` says in a note.
 */
export function nexEventCommands(settings: JsonObject): string[] {
    const found: string[] = [];
    const hooks = settings['hooks'];
    if (!isObject(hooks)) return found;
    for (const groups of Object.values(hooks)) {
        if (!Array.isArray(groups)) continue;
        for (const group of groups) {
            if (!isObject(group) || !Array.isArray(group['hooks'])) continue;
            for (const hook of group['hooks']) {
                const command = commandOf(hook);
                if (command !== null && NEX_EVENT_BASE.test(baseCommand(command))) found.push(command);
            }
        }
    }
    return found;
}

export interface MergeOptions {
    /**
     * The events whose matcher on kelpi's own hook belongs to the user (#472, the header's second
     * deviation). Absent = none, the Python's behaviour.
     */
    readonly keepsUserMatcher?: ((event: string) => boolean) | undefined;
}

/**
 * Merge `newHooks` (an event → groups map) into `settings`, in place, and return `settings`.
 *
 * `settings` is mutated exactly like the Python's dict is, including `setdefault` semantics:
 * a missing `hooks` key is created, and a missing event key is appended to the END of the map,
 * so key order in the written file matches what the shell installer produced.
 */
export function mergeHooks(
    settings: JsonObject,
    newHooks: JsonObject,
    extraBases: readonly string[] = [],
    options: MergeOptions = {}
): JsonObject {
    const existingHooks = settings['hooks'];
    const hooks: JsonObject = isObject(existingHooks) ? existingHooks : {};
    settings['hooks'] = hooks;

    for (const [event, incoming] of Object.entries(newHooks)) {
        if (!Array.isArray(incoming)) continue;
        const current = hooks[event];
        const groups: JsonValue[] = Array.isArray(current) ? current : [];
        hooks[event] = groups;

        for (const rawGroup of incoming) {
            if (!isObject(rawGroup)) continue;
            const newMatcher = rawGroup['matcher'];
            const newInner = Array.isArray(rawGroup['hooks']) ? rawGroup['hooks'] : [];

            const bases = new Set<string>(extraBases.filter((base) => base.length > 0));
            const patterns: RegExp[] = [];
            for (const hook of newInner) {
                const command = commandOf(hook);
                if (command === null || command.length === 0) continue;
                const base = baseCommand(command);
                bases.add(base);
                const pattern = kelpiInvocationPattern(base);
                if (pattern !== null) patterns.push(pattern);
            }
            const isKelpiManaged = (command: string | null): boolean => {
                if (command === null) return false;
                if ([...bases].some((base) => command.includes(base))) return true;
                const base = baseCommand(command);
                return patterns.some((pattern) => pattern.test(base));
            };

            // Sweep every group of this event, then drop the ones that emptied. A group entry
            // that is not an object is left untouched: the Python would have raised on it, so
            // there is no behaviour to match, and preserving unknown data beats deleting it.
            const sweptFrom: JsonObject[] = [];
            for (const group of groups) {
                if (!isObject(group)) continue;
                const inner = Array.isArray(group['hooks']) ? group['hooks'] : [];
                const left = inner.filter((hook) => !isKelpiManaged(commandOf(hook)));
                if (left.length < inner.length) sweptFrom.push(group);
                group['hooks'] = left;
            }
            // The header's second deviation: the one group kelpi's hook came out of, emptied by
            // it and carrying a matcher the incoming group does not, is the user's to keep.
            const only = sweptFrom.length === 1 ? sweptFrom[0] : undefined;
            const home =
                only !== undefined &&
                options.keepsUserMatcher?.(event) === true &&
                (only['hooks'] as JsonValue[]).length === 0 &&
                !sameMatcher(only['matcher'], newMatcher)
                    ? only
                    : undefined;
            const kept = groups.filter((group) => {
                if (!isObject(group) || group === home) return true;
                const inner = group['hooks'];
                return Array.isArray(inner) && inner.length > 0;
            });
            groups.splice(0, groups.length, ...kept);

            const target =
                home ?? groups.find((group) => isObject(group) && sameMatcher(group['matcher'], newMatcher));
            if (target !== undefined && isObject(target) && Array.isArray(target['hooks'])) {
                (target['hooks'] as JsonValue[]).push(...clone(newInner));
            } else {
                groups.push(clone(rawGroup));
            }
        }
    }

    return settings;
}

/** `json.dump(data, f, indent=2)` + a trailing newline — byte-identical to the Python's write. */
export function renderHookFile(settings: JsonObject): string {
    return `${JSON.stringify(settings, null, 2)}\n`;
}
