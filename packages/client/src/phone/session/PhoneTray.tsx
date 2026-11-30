/**
 * The prompt tray: what a waiting agent asks, and every answer it offers, in the session's dock
 * (DESIGN.md 3.4 "Tray" and principle 8, prototype Approve.dc.html).
 *
 *   Run this command?                                   waiting 4m
 *   [ node --test test/grazing.test.js                            ]
 *   [1  Yes                                                       ]   the first answer, filled
 *   [2  Yes, and don't ask again for node --test commands         ]   a persistent grant, dashed:
 *   [   Allows every node --test command in api. Tap, then confirm]   it says what it allows
 *   [3  No, and tell Claude what to do differently                ]
 *
 * Every answer is the screen's own words, in its order and with its number, at least 48 pt tall
 * (`prompt-tray.ts`: a `[y/N]` is offered No, then Yes). An answer is a keypress guarded by the screen
 * revision the prompt was read at (`prompt-capture.ts` `answerPrompt`), so it lands on the screen
 * the person saw or not at all.
 *
 *   - A persistent grant needs a second tap: the first turns it into "Tap again to allow always",
 *     which goes back after four seconds.
 *   - After a tap the chosen answer is marked and the rest dim; "Sending…", then "Sent", and the
 *     tray goes when the screen moves on (the pane stops waiting, or the prompt read again is
 *     another one).
 *   - A refusal because the screen moved says "The prompt changed" and reads it again
 *     (`prompt-capture.ts`); the buttons stand down until it has.
 *   - An answer that got no answer at all is never offered again for this wait (the key may have
 *     been typed): the tray says to check the terminal, and offers no buttons.
 *   - "No, and tell Claude what to do" sends its key and hands the turn to the composer at once,
 *     inside the tap (so iOS raises the keyboard); the dock holds the composer's Send until the
 *     agent has left its menu.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import { useWaitClock, waitedFor } from '../attention';
import { answerPrompt, refreshPrompt, type PhonePromptEntry } from '../prompt-capture';
import type { PhoneReplyTarget } from '../PhoneReplies';
import { phoneStyle } from '../style';
import { SessionGlyph } from './glyphs';
import { mix } from './palette';
import { GRANT_CONFIRM_MS, trayModel, trayNotice, type TrayAnswer } from './prompt-tray';

export interface PhoneTrayProps {
    /** The waiting pane: its attention key, its host's runtime and its id. */
    readonly target: PhoneReplyTarget;
    /** The prompt as `prompt-capture.ts` read it for this wait. */
    readonly entry: PhonePromptEntry;
    /** Who is asking, in words: "Claude", "Codex", or "The shell". */
    readonly asker: string;
    /** Where a persistent grant applies: the pane's repository, or its workspace. */
    readonly place: string | null;
    /** An answer that hands the turn back ("No, and tell Claude what to do") was tapped. */
    readonly onTell: () => void;
    /**
     * Device round 1: the tray's foot offers **Keys**, raw typing (the composer and its ⌨ are
     * under the tray). The tray itself stays until the prompt is answered.
     */
    readonly onKeys?: (() => void) | undefined;
    /** Seam: how long a grant stays armed. */
    readonly confirmMs?: number | undefined;
    /** Seam: when the prompt is read again once the tray is on screen. */
    readonly refreshAfterMs?: number | undefined;
}

/** Long enough for the attach's resize to have landed; see the refresh below. */
export const TRAY_REFRESH_MS = 900;
/** The second look, as a multiple of the first. */
const TRAY_REFRESH_AGAIN = 3;

interface Chosen {
    readonly hint: string;
    /** The revision the answer was sent against; a new reading is a new prompt. */
    readonly revision: number | null;
    readonly sent: boolean;
}

export function PhoneTray(props: PhoneTrayProps): ReactElement {
    const { entry, target } = props;
    const confirmMs = props.confirmMs ?? GRANT_CONFIRM_MS;
    const [armed, setArmed] = useState<string | null>(null);
    const [chosen, setChosen] = useState<Chosen | null>(null);
    const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            if (armTimer.current !== null) clearTimeout(armTimer.current);
        };
    }, []);

    /*
     * Once the pane is on screen, read the prompt again, quietly: a reading taken before the
     * phone attached the pane predates the attach's resize, which moves the screen's revision,
     * and the first tap would be refused (`prompt-capture.ts` `refreshPrompt`). It changes
     * nothing unless the screen moved, and never while an answer is on its way.
     */
    const refreshAfterMs = props.refreshAfterMs ?? TRAY_REFRESH_MS;
    useEffect(() => {
        // Twice: the attach's resize can land late (a slow paired host, an engine still loading),
        // and the first look can find the entry still being read. Each is one capture, and a
        // no-op unless the screen moved.
        const timers = [1, TRAY_REFRESH_AGAIN].map((factor) =>
            setTimeout(() => void refreshPrompt(target.key, target.runtime, target.paneID), refreshAfterMs * factor)
        );
        return () => timers.forEach(clearTimeout);
    }, [target.key, target.runtime, target.paneID, refreshAfterMs]);

    const disarm = useCallback((): void => {
        if (armTimer.current !== null) clearTimeout(armTimer.current);
        armTimer.current = null;
        setArmed(null);
    }, []);
    // A new reading (a refresh, a re-read) is a prompt the first tap was not about: an armed grant
    // stands down rather than letting one tap answer what replaced it.
    useEffect(() => disarm(), [entry.revision, entry.prompt, disarm]);

    const prompt = entry.prompt;
    const model = prompt === null ? null : trayModel(prompt, props.place);
    // The chosen answer is shown only while ITS send is the one in flight for the prompt read at
    // the revision it was sent against. A new reading (another prompt, or the same one read again)
    // drops it.
    const answering = chosen !== null && entry.sending && chosen.revision === entry.revision ? chosen : null;
    const down = entry.state !== 'ready' || entry.sending || entry.revision === null;
    const notice = trayNotice(entry.notice);

    const choose = (answer: TrayAnswer): void => {
        if (down) return;
        const { choice } = answer;
        // A persistent grant is armed by the first tap and sent by the second.
        if (answer.grant !== null && armed !== choice.hint) {
            if (armTimer.current !== null) clearTimeout(armTimer.current);
            setArmed(choice.hint);
            armTimer.current = setTimeout(() => {
                armTimer.current = null;
                setArmed(null);
            }, confirmMs);
            return;
        }
        disarm();
        setChosen({ hint: choice.hint, revision: entry.revision, sent: false });
        // Inside the tap, before anything is awaited: the composer takes focus now, which is the
        // only moment iOS will raise the keyboard for it.
        if (answer.tell) props.onTell();
        void answerPrompt(target.key, target.runtime, target.paneID, choice).then((ok) => {
            if (!mounted.current) return;
            setChosen((current) => (current?.hint !== choice.hint ? current : ok ? { ...current, sent: true } : null));
        });
    };

    // What happened to the last answer comes first, then why the buttons are down.
    const status = answering !== null ? (answering.sent ? 'Sent' : 'Sending…') : notice === null && entry.state === 'reading' && prompt !== null ? 'Reading the prompt again…' : null;

    return (
        <div
            role="region"
            aria-label={`${props.asker} is asking`}
            data-testid="phone-tray"
            data-tray-state={answering !== null ? (answering.sent ? 'sent' : 'sending') : armed !== null ? 'confirm' : model === null ? 'notice' : down ? 'reading' : 'ready'}
            className="flex max-h-[70dvh] flex-col overflow-y-auto px-3 pt-[14px] pb-3"
            style={{
                background: phoneStyle.card,
                borderTop: `1px solid ${phoneStyle.needsYouBorder}`,
                borderRadius: '22px 22px 0 0',
                boxShadow: '0 -10px 30px rgba(0, 0, 0, 0.5)',
                overscrollBehavior: 'contain'
            }}
        >
            <div className="flex items-start gap-2 px-[2px]">
                <span data-testid="phone-tray-title" className="min-w-0 flex-1 text-[15px] leading-[20px] font-semibold" style={{ color: tokens.textPrimary }}>
                    {model?.title ?? `${props.asker} is waiting`}
                </span>
                <WaitTime itemKey={target.key} />
            </div>
            {model?.command !== null && model?.command !== undefined ? (
                <div
                    data-testid="phone-tray-command"
                    className="mt-[10px] max-h-[88px] overflow-y-auto rounded-[10px] px-[10px] py-2 text-[12.5px] leading-[18px]"
                    style={{
                        fontFamily: 'var(--kelpi-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
                        fontVariantLigatures: 'none',
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                        color: mix(tokens.textPrimary, 88, tokens.windowBackground),
                        background: mix(tokens.textPrimary, 1, tokens.windowBackground),
                        border: `1px solid ${phoneStyle.cardBorder}`,
                        userSelect: 'text',
                        WebkitUserSelect: 'text'
                    }}
                >
                    {model.command}
                </div>
            ) : null}
            {model !== null && model.answers.length > 0 ? (
                <div className="mt-[10px] flex flex-col gap-2" role="group" aria-label="Answers">
                    {model.answers.map((answer) => (
                        <AnswerButton
                            key={answer.choice.hint}
                            answer={answer}
                            primary={answer.primary}
                            armed={armed === answer.choice.hint}
                            chosen={answering?.hint === answer.choice.hint ? (answering.sent ? 'sent' : 'sending') : null}
                            dimmed={answering !== null && answering.hint !== answer.choice.hint}
                            disabled={down}
                            onPress={() => choose(answer)}
                        />
                    ))}
                </div>
            ) : null}
            {status !== null || notice !== null ? (
                <div
                    role="status"
                    aria-live="polite"
                    data-testid="phone-tray-status"
                    className="mt-[10px] px-[2px] text-[13px] leading-[17px]"
                    style={{ color: notice !== null && status === null ? phoneStyle.needsYou : tokens.textSecondary }}
                >
                    {status ?? notice}
                </div>
            ) : null}
            {props.onKeys === undefined ? null : (
                <div className="mt-[6px] flex justify-end">
                    <button
                        type="button"
                        data-testid="phone-tray-keys"
                        aria-label="Answer with keys: type into the terminal"
                        className="flex h-[44px] items-center gap-[6px] rounded-[10px] px-[10px] text-[13px] font-semibold"
                        style={{ color: tokens.textSecondary }}
                        // Never takes the focus: the shell hands the caret to the engine in this tap.
                        onPointerDown={(event) => event.preventDefault()}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={props.onKeys}
                    >
                        <SessionGlyph name="keyboard" size={18} />
                        Keys
                    </button>
                </div>
            )}
        </div>
    );
}

function WaitTime(props: { readonly itemKey: string }): ReactElement {
    const now = useWaitClock();
    const age = waitedFor(props.itemKey, now);
    return (
        <span data-testid="phone-tray-wait" className="shrink-0 pt-[1px] text-[13px] font-semibold" style={{ color: phoneStyle.needsYou }}>
            {age === 'now' ? 'waiting now' : `waiting ${age}`}
        </span>
    );
}

function AnswerButton(props: {
    readonly answer: TrayAnswer;
    readonly primary: boolean;
    readonly armed: boolean;
    readonly chosen: 'sending' | 'sent' | null;
    readonly dimmed: boolean;
    readonly disabled: boolean;
    readonly onPress: () => void;
}): ReactElement {
    const { answer } = props;
    const filled = props.primary || props.armed;
    // An armed grant is the needs-you amber, never the primary's blue: two filled buttons in the
    // same colour would make "Yes" and "allow always" look like the same answer.
    const fill = props.armed ? phoneStyle.needsYou : phoneStyle.accentFill;
    const state = props.chosen ?? (props.armed ? 'armed' : props.dimmed ? 'dimmed' : 'idle');
    return (
        <button
            type="button"
            data-testid={`phone-tray-answer-${answer.choice.hint}`}
            data-state={state}
            data-grant={answer.grant !== null ? 'true' : undefined}
            data-primary={props.primary ? 'true' : undefined}
            aria-pressed={props.chosen !== null ? true : undefined}
            // A grant's second tap is the one that answers; the first only arms it.
            aria-label={props.armed ? `Tap again to allow always: ${answer.choice.label}` : undefined}
            disabled={props.disabled}
            className="flex min-h-[48px] w-full items-center gap-3 rounded-[13px] px-[14px] py-2 text-left text-[15px]"
            style={{
                background: filled ? fill : mix(tokens.textPrimary, 7, tokens.windowBackground),
                color: filled ? phoneStyle.onAccent : tokens.textPrimary,
                fontWeight: filled ? 600 : 500,
                border: filled ? `1px solid ${fill}` : `1px ${answer.grant !== null ? 'dashed' : 'solid'} ${answer.grant !== null ? mix(tokens.textPrimary, 32, tokens.windowBackground) : mix(tokens.textPrimary, 17, tokens.windowBackground)}`,
                outline: props.chosen !== null ? `2px solid ${phoneStyle.accentFill}` : undefined,
                outlineOffset: 2,
                opacity: props.dimmed ? 0.4 : props.disabled && props.chosen === null ? 0.6 : 1
            }}
            onClick={props.onPress}
        >
            <b
                aria-hidden
                className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[7px] text-[13px]"
                style={{ background: filled ? 'rgba(10, 10, 12, 0.18)' : mix(tokens.textPrimary, 14, tokens.windowBackground), color: filled ? phoneStyle.onAccent : tokens.textSecondary }}
            >
                {props.chosen === 'sent' ? '✓' : answer.choice.hint}
            </b>
            <span className="min-w-0 flex-1">
                <span className="block">{props.armed ? 'Tap again to allow always' : answer.choice.label}</span>
                {answer.grant !== null ? (
                    <small data-testid="phone-tray-grant-allows" className="mt-[2px] block text-[12.5px] leading-[16px] font-normal" style={{ color: filled ? phoneStyle.onAccent : tokens.textSecondary, opacity: filled ? 0.8 : 1 }}>
                        {props.armed ? answer.grant.allows : `${answer.grant.allows} Tap, then confirm.`}
                    </small>
                ) : null}
            </span>
        </button>
    );
}
