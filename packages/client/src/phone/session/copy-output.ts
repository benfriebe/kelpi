/**
 * Copy last output, from the pane's actions (device round 3): the text after the last shell prompt
 * (`text-view.ts` `lastOutput` has the rule), copied WITHOUT opening the Text view. The Text view's
 * own Copy last output copies what it has already read; this reads the pane first, with the same
 * two captures the view makes (`pane-capture` with scrollback, and the viewport for the fallback),
 * so the menu and the view copy the same text and say the same words.
 *
 * THE CLIPBOARD AND THE TAP. A page may write the clipboard only from inside a person's gesture on
 * Safari, and here the text is not known until a round trip later. `copyWhenRead` therefore starts
 * the write INSIDE the tap with the text still a promise: `navigator.clipboard.write` with a
 * `ClipboardItem` whose data is that promise, which Safari (13.1+) and Chrome accept and resolve
 * when the text arrives. A browser that refuses that form gets `writeText` once the text is read,
 * which Chrome on Android (the owner's phone) allows without a gesture while the page is focused,
 * and a page with no async clipboard at all (plain HTTP to a tailnet address is not a secure
 * context) gets the old `execCommand('copy')`.
 *
 * Nothing to copy is said as such: a pane that has printed nothing (a fresh shell, its prompt
 * alone) never puts an empty string on the clipboard over what was there.
 */

import { isOkReply, replyError, type CommandReply } from '../../connection';
import type { KelpiRuntime } from '../../state';
import { lastOutput, stripAnsi, type LastOutput } from './text-view';

/** What a copy came to, for the words a toast or the Text view's notice says. */
export type PaneCopyOutcome =
    | { readonly kind: 'copied'; readonly output: LastOutput }
    /** The pane has no output to copy: nothing was written. */
    | { readonly kind: 'empty' }
    /** The host would not read the pane (`pane-capture` refused, with its reason). */
    | { readonly kind: 'unreadable'; readonly message: string }
    /** The host did not answer. */
    | { readonly kind: 'unreachable' }
    /** The browser refused the clipboard. */
    | { readonly kind: 'refused' };

/** Writes a text that arrives later; called inside the tap, before anything is awaited. */
export type CopyWhenRead = (text: Promise<string>) => Promise<void>;

/**
 * The page's clipboard, for a text already in hand (the Text view's copy): the async clipboard
 * where there is one, else the old `execCommand` path for a page that is not a secure context.
 */
export async function pageCopy(text: string): Promise<void> {
    const clipboard = (globalThis.navigator as Navigator | undefined)?.clipboard;
    if (clipboard?.writeText !== undefined) {
        await clipboard.writeText(text);
        return;
    }
    execCopy(text);
}

function execCopy(text: string): void {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
    area.remove();
    if (!copied) throw new Error('the browser refused');
}

/** The default `CopyWhenRead`: see the file's header for why the write starts before the text is read. */
export async function copyWhenRead(text: Promise<string>): Promise<void> {
    const clipboard = (globalThis.navigator as Navigator | undefined)?.clipboard;
    const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
    if (clipboard?.write !== undefined && Item !== undefined) {
        try {
            const blob = text.then((value) => new Blob([value], { type: 'text/plain' }));
            await clipboard.write([new Item({ 'text/plain': blob })]);
            return;
        } catch {
            // A text that never came is the caller's to say; anything else falls through to the
            // forms below, which need no promise support.
            await text;
        }
    }
    const value = await text;
    if (clipboard?.writeText !== undefined) {
        await clipboard.writeText(value);
        return;
    }
    execCopy(value);
}

type PaneReading = { readonly kind: 'read'; readonly output: LastOutput } | { readonly kind: 'unreadable'; readonly message: string } | { readonly kind: 'unreachable' };

function textOf(reply: CommandReply): string {
    const text = reply['text'];
    return typeof text === 'string' ? stripAnsi(text) : '';
}

/** The pane's last output, read as the Text view reads it: the scrollback, and the viewport for the fallback. */
export async function readLastOutput(runtime: KelpiRuntime, paneID: string): Promise<PaneReading> {
    if (!runtime.connection.isConnected) return { kind: 'unreachable' };
    try {
        const [full, screen] = await Promise.all([runtime.commands.capturePane({ target: paneID, scrollback: true }), runtime.commands.capturePane({ target: paneID })]);
        if (!isOkReply(full)) return { kind: 'unreadable', message: replyError(full) };
        return { kind: 'read', output: lastOutput(textOf(full), isOkReply(screen) ? textOf(screen) : null) };
    } catch {
        return { kind: 'unreachable' };
    }
}

/** Raised into the copy when there is nothing to put on the clipboard; never reaches the caller. */
const NOTHING = new Error('nothing to copy');

/**
 * Copy the pane's last output. Call it INSIDE the tap: the clipboard write starts before the first
 * await (see the file's header). `copy` is a test seam.
 */
export async function copyPaneOutput(runtime: KelpiRuntime, paneID: string, copy: CopyWhenRead = copyWhenRead): Promise<PaneCopyOutcome> {
    const reading = readLastOutput(runtime, paneID);
    const text = reading.then((read) => (read.kind === 'read' && read.output.text !== '' ? read.output.text : Promise.reject(NOTHING)));
    // A copy that gives up before it reads the text must not leave the rejection unheard.
    text.catch(() => undefined);
    let wrote = true;
    try {
        await copy(text);
    } catch {
        wrote = false;
    }
    const read = await reading;
    if (read.kind !== 'read') return read;
    if (read.output.text === '') return { kind: 'empty' };
    return wrote ? { kind: 'copied', output: read.output } : { kind: 'refused' };
}

function linesWord(count: number): string {
    return `${String(count)} ${count === 1 ? 'line' : 'lines'}`;
}

/** The outcome as one line: the Text view's notice under its text. */
export function copyNotice(outcome: PaneCopyOutcome): { readonly text: string; readonly error: boolean } {
    switch (outcome.kind) {
        case 'copied':
            return {
                text: outcome.output.from === 'prompt' ? `Copied the last output (${linesWord(outcome.output.lines)})` : `No prompt found, so copied the screen (${linesWord(outcome.output.lines)})`,
                error: false
            };
        case 'empty':
            return { text: 'Nothing to copy: this pane has no output yet.', error: false };
        case 'unreadable':
            return { text: `Couldn't copy: can't read this pane (${outcome.message}).`, error: true };
        case 'unreachable':
            return { text: "Couldn't copy: can't reach the host.", error: true };
        case 'refused':
            return { text: "Couldn't copy: the browser refused.", error: true };
    }
}

/** The outcome as a toast's title and body: the pane's actions say it there, with no view open. */
export function copyToast(outcome: PaneCopyOutcome): { readonly title: string; readonly body: string } {
    switch (outcome.kind) {
        case 'copied':
            return outcome.output.from === 'prompt'
                ? { title: 'Copied the last output', body: linesWord(outcome.output.lines) }
                : { title: 'Copied the screen', body: `No prompt found, so this is the last screenful: ${linesWord(outcome.output.lines)}.` };
        case 'empty':
            return { title: 'Nothing to copy', body: 'This pane has no output yet. The clipboard is unchanged.' };
        case 'unreadable':
            return { title: "Couldn't copy", body: `Can't read this pane: ${outcome.message}.` };
        case 'unreachable':
            return { title: "Couldn't copy", body: "Can't reach the host." };
        case 'refused':
            return { title: "Couldn't copy", body: 'The browser refused the clipboard.' };
    }
}
