/**
 * The kit's status vocabulary: one KIND per thing a pane can be doing that the person cares about,
 * each with a glyph, a colour and a word (DESIGN.md §5, "Glyph, colour and word every time").
 *
 *   permission  an agent asks to do something (a numbered approval menu)       amber, shield
 *   question    a pane asks a question (a `[y/N]`, or a wait not yet read)      amber, ?
 *   error       something failed and wants a look                               red, triangle
 *   finished    an agent ended its turn: "your turn"                            blue, bubble
 *   working     an agent or a command is running                                green, pulse
 *   idle        nothing is happening                                            grey, hollow ring
 *
 * The first two are the phone's "needs you" (`phoneStyle.needsYou`), which is why they share a
 * colour and stop sharing the accent's blue. `error` is derived by the attention model, not here:
 * the daemon has no error state for a pane, so `attention.ts` reads it from the agent's last hook
 * event (`agent-signals.ts`, an agent error in the current turn), and the session header takes
 * the attention item's kind when there is one. `paneStatusKind` below, which sees only the pane
 * and its prompt, never answers `error`.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PaneModel } from '../../grid';
import { PhoneGlyph, type PhoneGlyphName } from '../glyphs';
import type { PhonePromptEntry } from '../prompt-capture';
import { phoneStyle } from '../style';

export type PhoneStatusKind = 'permission' | 'question' | 'error' | 'finished' | 'working' | 'idle';

export const PHONE_STATUS_KINDS: readonly PhoneStatusKind[] = ['permission', 'question', 'error', 'finished', 'working', 'idle'];

export interface PhoneStatusStyle {
    readonly glyph: PhoneGlyphName;
    /** The colour of the glyph, the dot and the word. */
    readonly color: string;
    /** The tile behind the glyph. */
    readonly fill: string;
    /** The word, lower case, as a status line says it ("needs permission · 4m"). */
    readonly word: string;
    /** The kind needs the person: it counts on the Inbox badge and Next. */
    readonly needsYou: boolean;
}

export const PHONE_STATUS: Readonly<Record<PhoneStatusKind, PhoneStatusStyle>> = {
    permission: { glyph: 'shield', color: phoneStyle.needsYou, fill: phoneStyle.needsYouFill, word: 'needs permission', needsYou: true },
    question: { glyph: 'question', color: phoneStyle.needsYou, fill: phoneStyle.needsYouFill, word: 'needs an answer', needsYou: true },
    error: { glyph: 'alert', color: phoneStyle.error, fill: phoneStyle.errorFill, word: 'error', needsYou: true },
    finished: { glyph: 'bubble', color: tokens.accent, fill: phoneStyle.finishedFill, word: 'finished', needsYou: false },
    working: { glyph: 'activity', color: tokens.statusRunning, fill: phoneStyle.workingFill, word: 'working', needsYou: false },
    idle: { glyph: 'ring', color: tokens.textTertiary, fill: phoneStyle.well, word: 'idle', needsYou: false }
};

/**
 * What a pane is doing, in the kit's kinds.
 *
 * The daemon says only `waitingForInput`, so WHICH wait it is comes from the screen
 * (`prompt-capture.ts`): a numbered menu is a permission, a `[y/N]` is a question, and an agent
 * whose screen asks nothing has simply finished its turn. A wait whose screen has not been read yet
 * is a question until it has. A muted workspace raises nothing (agent-lifecycle §7.6): its waiting
 * pane is drawn as finished, quietly, never as needing the person.
 */
export function paneStatusKind(
    pane: { readonly status: PaneModel['status']; readonly agentKind: string | null },
    prompt: PhonePromptEntry | undefined,
    muted = false
): PhoneStatusKind {
    if (pane.status === 'running') return 'working';
    if (pane.status !== 'waitingForInput') return 'idle';
    if (muted) return 'finished';
    const choices = prompt?.prompt?.choices ?? [];
    if (choices.length > 0) return choices.some((choice) => choice.submit) ? 'question' : 'permission';
    if (prompt === undefined || prompt.state === 'reading') return 'question';
    return pane.agentKind !== null ? 'finished' : 'question';
}

/**
 * The status in words: "needs permission · 4m", "working · 2m", "finished · your turn", "idle".
 * `age` is how long, already in words; a finished turn says whose turn it is instead.
 */
export function statusWords(kind: PhoneStatusKind, age: string | null): string {
    const word = PHONE_STATUS[kind].word;
    if (kind === 'finished') return `${word} · your turn`;
    if (kind === 'idle' || age === null || age.length === 0) return word;
    return `${word} · ${age}`;
}

export interface StatusGlyphProps {
    readonly kind: PhoneStatusKind;
    /** The tile's side: 36 on an Inbox card, 28 in the session header, 30 in a sheet's row. */
    readonly size?: number;
    /** Draw the kind's own glyph (default), or another one in the kind's colours (an agent's mark). */
    readonly glyph?: PhoneGlyphName;
    readonly testID?: string;
}

/** The kind's glyph on its tile, announced by its word. */
export function StatusGlyph(props: StatusGlyphProps): ReactElement {
    const style = PHONE_STATUS[props.kind];
    const size = props.size ?? 36;
    return (
        <span
            role="img"
            aria-label={style.word}
            data-testid={props.testID}
            data-status-kind={props.kind}
            className="flex shrink-0 items-center justify-center"
            style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), background: style.fill, color: style.color }}
        >
            <PhoneGlyph name={props.glyph ?? style.glyph} size={Math.round(size * 0.55)} weight={2} />
        </span>
    );
}

/**
 * The kind as a dot: filled in its colour, a ring for idle, and a halo for working (the "pulsing"
 * dot, still under reduced motion: the halo is drawn, not animated).
 */
export function StatusDot(props: { readonly kind: PhoneStatusKind; readonly size?: number; readonly testID?: string }): ReactElement {
    const size = props.size ?? 8;
    const style = PHONE_STATUS[props.kind];
    const idle = props.kind === 'idle';
    return (
        <span
            aria-hidden
            data-testid={props.testID}
            data-status-kind={props.kind}
            className="shrink-0 rounded-full"
            style={{
                width: size,
                height: size,
                background: idle ? 'transparent' : style.color,
                border: idle ? `1.5px solid ${style.color}` : 'none',
                boxShadow: props.kind === 'working' ? `0 0 0 ${String(Math.round(size / 2))}px ${phoneStyle.workingHalo}` : 'none',
                boxSizing: 'border-box'
            }}
        />
    );
}
