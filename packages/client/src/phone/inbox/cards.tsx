/**
 * The Inbox's Needs you cards, one per kind of wait (DESIGN.md §3.2, prototype `Main`), each with
 * its own glyph:
 *
 *   permission  the workspace, what the agent wants to do ("Claude wants to run a command"), its
 *               reason, the command in mono, then "No, tell Claude…" and Yes, and a link to the
 *               answers a card never offers ("Always allow node --test…"), which opens the session
 *   question    a `[y/N]` is one compact row with No and Yes; any other question is the same row
 *               with Open
 *   error       the agent's error, with Open
 *
 * Every answer is the prompt's own hotkey through `prompt-capture.ts` `answerPrompt`: guarded by
 * the screen revision it was read at, refused if the screen moved, and never offered again after a
 * send that got no answer. After a tap the chosen answer says Sending, then Sent; the other dims;
 * and the card leaves when the pane stops waiting (the attention model drops it). A refusal puts
 * the buttons back over the prompt as read again, with the reason.
 */

import { useState, type ReactElement, type ReactNode } from 'react';

import { tokens } from '../../chrome/tokens';
import type { KelpiRuntime } from '../../state';
import type { PhoneAttentionItem } from '../attention';
import { PhoneGlyph } from '../glyphs';
import { Card, StatusGlyph } from '../kit';
import { agentName } from '../naming';
import { WaitedFor, useWaitingPrompt } from '../PhoneReplies';
import { answerPrompt, type PhonePromptEntry } from '../prompt-capture';
import { yesNoChoices, yesNoPrimary, type PhonePromptChoice } from '../prompts';
import { phoneStyle } from '../style';
import { permissionAsk, splitAsk } from './permission';

export interface PhoneOpenOptions {
    /** Open the session with its composer focused (the Finished card's reply, a "No, tell Claude…"). */
    readonly autoFocusComposer?: boolean;
}

export interface NeedsYouCardProps {
    readonly item: PhoneAttentionItem;
    /** How many hosts the phone shows: the host is named on a card only when there is more than one. */
    readonly hosts: number;
    readonly runtime: KelpiRuntime;
    readonly onOpen: (options?: PhoneOpenOptions) => void;
}

/** The host, first, when there is more than one: "Studio · …". */
export function withHost(item: PhoneAttentionItem, hosts: number, parts: readonly (string | null | undefined)[]): string {
    return [hosts > 1 ? item.hostName : null, ...parts].filter((part): part is string => part !== null && part !== undefined && part.length > 0).join(' · ');
}

/** One answer being sent from a card: which one, and its result. */
function useAnswer(item: PhoneAttentionItem, runtime: KelpiRuntime, entry: PhonePromptEntry | undefined): {
    readonly chosen: string | null;
    readonly busy: boolean;
    readonly answer: (choice: PhonePromptChoice, after?: () => void) => void;
    readonly stateOf: (choice: PhonePromptChoice) => 'idle' | 'sending' | 'sent' | 'dimmed';
} {
    const [chosen, setChosen] = useState<string | null>(null);
    // Down while an answer is on its way AND while the prompt is read again: a button over a prompt
    // that may have changed answers nothing.
    const busy = entry?.sending === true || entry?.state !== 'ready';
    const answering = entry?.sending === true ? chosen : null;
    return {
        chosen: answering,
        busy,
        answer: (choice, after) => {
            setChosen(choice.hint);
            void answerPrompt(item.key, runtime, item.paneID, choice).then((ok) => {
                if (ok) after?.();
            });
        },
        stateOf: (choice) => {
            if (answering === null) return 'idle';
            if (answering !== choice.hint) return 'dimmed';
            return entry?.notice?.startsWith('Sent') === true ? 'sent' : 'sending';
        }
    };
}

function AnswerButton(props: {
    readonly testID: string;
    readonly primary: boolean;
    readonly compact?: boolean;
    readonly state: 'idle' | 'sending' | 'sent' | 'dimmed';
    readonly disabled: boolean;
    readonly onClick: () => void;
    readonly children: ReactNode;
}): ReactElement {
    const compact = props.compact === true;
    return (
        <button
            type="button"
            data-testid={props.testID}
            data-answer-state={props.state}
            data-primary={props.primary ? 'true' : undefined}
            disabled={props.disabled}
            className={`flex min-w-0 items-center justify-center gap-2 border font-semibold ${compact ? 'h-[40px] min-w-[52px] rounded-[11px] px-[14px] text-[14px]' : 'h-[46px] rounded-[13px] px-3 text-[15px]'}`}
            style={{
                background: props.primary ? phoneStyle.accentFill : phoneStyle.raised,
                borderColor: props.primary ? phoneStyle.accentFill : phoneStyle.raisedBorder,
                color: props.primary ? phoneStyle.onAccent : tokens.textPrimary,
                opacity: props.state === 'dimmed' ? 0.4 : props.disabled && props.state === 'idle' ? 0.55 : 1,
                transition: 'opacity 160ms ease'
            }}
            onClick={props.onClick}
        >
            {props.state === 'sent' ? <PhoneGlyph name="check" size={16} weight={2.4} /> : null}
            <span className="truncate">{props.state === 'sent' ? 'Sent' : props.state === 'sending' ? 'Sending…' : props.children}</span>
        </button>
    );
}

/** What went wrong with the last answer, or that the screen moved under it. */
function Notice(props: { readonly entry: PhonePromptEntry | undefined }): ReactElement | null {
    const text = props.entry?.notice ?? null;
    if (text === null || text.startsWith('Sent')) return null;
    return (
        <span role="status" data-testid="phone-reply-notice" className="text-[12.5px]" style={{ color: phoneStyle.needsYou }}>
            {text}
        </span>
    );
}

/**
 * The top of every card: the kind's glyph, the workspace, a line under it, and how long it has
 * waited, on the right (`age: 'right'`) or, on a compact row whose right side holds its answers, at
 * the end of the line under the name, where truncating the question cannot cut it off.
 */
function Who(props: { readonly item: PhoneAttentionItem; readonly glyph: ReactNode; readonly sub: string; readonly onOpen: () => void; readonly age?: 'right' | 'inline' }): ReactElement {
    const inline = props.age === 'inline';
    return (
        <button type="button" data-testid={`phone-needs-open-${props.item.paneID}`} className="flex min-w-0 flex-1 items-center gap-[11px] text-left" onClick={props.onOpen}>
            {props.glyph}
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[16px] leading-tight font-semibold">{props.item.workspaceName}</span>
                <span className="mt-[2px] flex min-w-0 text-[13px] leading-[1.3]" style={{ color: tokens.textSecondary }} data-testid={`phone-needs-sub-${props.item.paneID}`}>
                    <span className="min-w-0 truncate">{props.sub}</span>
                    {inline ? (
                        <span className="shrink-0 whitespace-pre">
                            {' · '}
                            <WaitedFor itemKey={props.item.key} />
                        </span>
                    ) : null}
                </span>
            </span>
            {inline ? null : (
                <span className="shrink-0 self-start pt-[2px] text-[13px] font-semibold" style={{ color: phoneStyle.needsYou }}>
                    <WaitedFor itemKey={props.item.key} />
                </span>
            )}
        </button>
    );
}

/** An Open that fills the card's foot: for a wait the card cannot answer. */
function OpenButton(props: { readonly item: PhoneAttentionItem; readonly label?: string; readonly onOpen: () => void }): ReactElement {
    return (
        <button
            type="button"
            data-testid={`phone-reply-open-${props.item.paneID}`}
            className="flex h-[46px] items-center justify-center gap-1 rounded-[13px] text-[15px] font-semibold"
            style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent }}
            onClick={props.onOpen}
        >
            {props.label ?? 'Open'}
            <PhoneGlyph name="chevron-right" size={16} weight={2.2} />
        </button>
    );
}

// ── permission ──────────────────────────────────────────────────────────────────────

export function PermissionCard(props: NeedsYouCardProps): ReactElement {
    const { item } = props;
    const entry = useWaitingPrompt({ key: item.key, runtime: props.runtime, paneID: item.paneID });
    // Only a screen read as a live menu says what is asked: the last lines of any other screen (a
    // menu already answered, typing over it) are not a command or a reason. A host too old to
    // report a revision has its menu's answers withheld, but its question still stands.
    const menu = (entry?.prompt?.choices.length ?? 0) > 0 || (entry?.revision === null && /\?\s*$/.test(entry.prompt?.question ?? ''));
    const live = menu ? (entry?.prompt ?? null) : null;
    const ask = permissionAsk(item.agentKind, item.signal, live);
    const answers = useAnswer(item, props.runtime, entry);
    const answerable = (ask.yes !== null || ask.no !== null) && entry?.revision !== null && entry?.revision !== undefined;
    const reading = entry === undefined || (entry.state === 'reading' && entry.prompt === null);
    const open = (): void => props.onOpen();
    return (
        <Card tone="needsYou" testID={`phone-needs-card-${item.paneID}`} dataAttributes={{ 'data-host': item.hostKey, 'data-status-kind': 'permission' }} className="mx-3 mb-[10px]">
            <Who item={item} glyph={<StatusGlyph kind="permission" size={36} />} sub={withHost(item, props.hosts, [ask.wants, item.branch])} onOpen={open} />
            {ask.reason === null && ask.detail === null ? null : (
                <div className="flex flex-col gap-[6px]">
                    {ask.reason === null ? null : (
                        <div data-testid={`phone-permission-reason-${item.paneID}`} className="text-[14px] leading-[1.35]" style={{ color: tokens.textPrimary, opacity: 0.86 }}>
                            {ask.reason}
                        </div>
                    )}
                    {ask.detail === null ? null : (
                        <div
                            data-testid={`phone-permission-detail-${item.paneID}`}
                            className="rounded-[10px] border px-[10px] py-2 font-mono text-[12.5px] leading-[1.5] break-words whitespace-pre-wrap"
                            style={{ background: phoneStyle.sunken, borderColor: phoneStyle.cardBorder, color: tokens.textPrimary, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 4, overflow: 'hidden' }}
                        >
                            {ask.detail}
                        </div>
                    )}
                </div>
            )}
            <Notice entry={entry} />
            {reading ? (
                <span className="text-[13px]" style={{ color: tokens.textSecondary }}>
                    Reading the prompt…
                </span>
            ) : answerable ? (
                <div className="grid grid-cols-2 gap-2">
                    {ask.no === null ? (
                        <span />
                    ) : (
                        <AnswerButton
                            testID={`phone-reply-${item.paneID}-${ask.no.hint}`}
                            primary={false}
                            state={answers.stateOf(ask.no)}
                            disabled={answers.busy}
                            onClick={() => {
                                if (ask.no === null) return;
                                // "No, and tell Claude what to do differently" hands the turn back for
                                // instructions: once it lands, the session opens with the composer up.
                                answers.answer(ask.no, ask.noTellsAgent ? () => props.onOpen({ autoFocusComposer: true }) : undefined);
                            }}
                        >
                            {ask.noLabel}
                        </AnswerButton>
                    )}
                    {ask.yes === null ? (
                        <OpenButton item={item} label="Answer" onOpen={open} />
                    ) : (
                        <AnswerButton
                            testID={`phone-reply-${item.paneID}-${ask.yes.hint}`}
                            primary
                            state={answers.stateOf(ask.yes)}
                            disabled={answers.busy}
                            onClick={() => {
                                if (ask.yes !== null) answers.answer(ask.yes);
                            }}
                        >
                            {ask.yes.label}
                        </AnswerButton>
                    )}
                </div>
            ) : (
                <OpenButton item={item} label="Open to answer" onOpen={open} />
            )}
            {ask.more === null || !answerable ? null : (
                <button
                    type="button"
                    data-testid={`phone-permission-more-${item.paneID}`}
                    className="-my-[6px] flex h-[40px] items-center justify-center gap-[6px] text-[13px]"
                    style={{ color: tokens.textSecondary }}
                    onClick={open}
                >
                    <span className="truncate">{ask.more}</span>
                    <PhoneGlyph name="chevron-right" size={14} weight={2.4} />
                </button>
            )}
        </Card>
    );
}

// ── question ────────────────────────────────────────────────────────────────────────

/** The line that asks ("Do you want to perform these actions?"), else the screen's last line. */
function askingLine(entry: PhonePromptEntry | undefined, fallback: string): string {
    const { ask, rest } = splitAsk(entry?.prompt?.question ?? '');
    return ask ?? rest[rest.length - 1] ?? fallback;
}

export function QuestionCard(props: NeedsYouCardProps): ReactElement {
    const { item } = props;
    const entry = useWaitingPrompt({ key: item.key, runtime: props.runtime, paneID: item.paneID });
    const answers = useAnswer(item, props.runtime, entry);
    const choices = entry?.prompt?.choices ?? [];
    // Only a line prompt's Yes and No are answered from the row; a menu of options is the session's.
    const pair = entry?.revision !== null && entry?.revision !== undefined ? yesNoChoices(choices) : null;
    const yes = pair?.yes;
    const no = pair?.no;
    // The prompt's default (its capital letter) is the filled one; with none marked, neither is.
    const primary = pair === null ? null : yesNoPrimary(pair);
    const fallback = item.signal?.body ?? (item.agentKind === null ? 'Waiting for you' : `${agentName(item.agentKind)} has a question`);
    const sub = withHost(item, props.hosts, [askingLine(entry, fallback)]);
    return (
        <Card tone="needsYou" testID={`phone-needs-card-${item.paneID}`} dataAttributes={{ 'data-host': item.hostKey, 'data-status-kind': 'question' }} className="mx-3 mb-[10px]" style={{ padding: '12px 14px' }}>
            <div className="flex min-w-0 items-center gap-[11px]">
                <Who item={item} glyph={<StatusGlyph kind="question" size={36} />} sub={sub} onOpen={() => props.onOpen()} age="inline" />
                {yes !== undefined && no !== undefined ? (
                    <>
                        <AnswerButton testID={`phone-reply-${item.paneID}-${no.hint}`} primary={primary === no} compact state={answers.stateOf(no)} disabled={answers.busy} onClick={() => answers.answer(no)}>
                            {no.label}
                        </AnswerButton>
                        <AnswerButton testID={`phone-reply-${item.paneID}-${yes.hint}`} primary={primary === yes} compact state={answers.stateOf(yes)} disabled={answers.busy} onClick={() => answers.answer(yes)}>
                            {yes.label}
                        </AnswerButton>
                    </>
                ) : (
                    <button
                        type="button"
                        data-testid={`phone-reply-open-${item.paneID}`}
                        className="flex h-[40px] min-w-[52px] shrink-0 items-center justify-center rounded-[11px] px-[14px] text-[14px] font-semibold"
                        style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent }}
                        onClick={() => props.onOpen()}
                    >
                        Open
                    </button>
                )}
            </div>
            <Notice entry={entry} />
        </Card>
    );
}

// ── error ───────────────────────────────────────────────────────────────────────────

export function ErrorCard(props: NeedsYouCardProps): ReactElement {
    const { item } = props;
    const agent = item.agentKind === null ? 'The pane' : agentName(item.agentKind);
    const message = item.signal?.message ?? item.signal?.body ?? null;
    return (
        <Card tone="needsYou" testID={`phone-needs-card-${item.paneID}`} dataAttributes={{ 'data-host': item.hostKey, 'data-status-kind': 'error' }} className="mx-3 mb-[10px]">
            <Who item={item} glyph={<StatusGlyph kind="error" size={36} />} sub={withHost(item, props.hosts, [`${agent} hit an error`, item.branch])} onOpen={() => props.onOpen()} />
            {message === null ? null : (
                <div
                    data-testid={`phone-error-message-${item.paneID}`}
                    className="rounded-[10px] border px-[10px] py-2 font-mono text-[12.5px] leading-[1.5] break-words whitespace-pre-wrap"
                    style={{ background: phoneStyle.sunken, borderColor: phoneStyle.cardBorder, color: tokens.textPrimary, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden' }}
                >
                    {message}
                </div>
            )}
            <OpenButton item={item} onOpen={() => props.onOpen()} />
        </Card>
    );
}

/** The card for a Needs you item, by its kind. */
export function NeedsYouCard(props: NeedsYouCardProps): ReactElement {
    if (props.item.kind === 'permission') return <PermissionCard {...props} />;
    if (props.item.kind === 'error') return <ErrorCard {...props} />;
    return <QuestionCard {...props} />;
}
