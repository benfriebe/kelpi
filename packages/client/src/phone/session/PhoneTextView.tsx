/**
 * The session's Text view: the pane's screen and scrollback as selectable, wrapping text, with
 * Copy last output, Find, and a text size of its own (DESIGN.md 3.4 "Text" and 4.3, prototype
 * Reader.dc.html).
 *
 * Mounted as the session's Text view (`PhoneSessionAltView.tsx`), over the terminal, which stays
 * mounted under it; `lab/` also renders it at phone size against a real daemon.
 *
 * A TEMPORARY MODE (device round 3). The session no longer has a Terminal/Text toggle: the pane's
 * actions open this view for an errand (`opening`). Find… opens it with Find's field focused (the
 * keyboard is wanted), and Select text opens it to select with the system's handles. `onDone` is
 * the way back to the terminal, a Done pinned at the end of the tool strip. While the view was
 * opened FOR Find, Find's own Done is that way back too, because finding was the errand; a Find
 * opened from the strip closes back to the strip. The shell makes the view one history entry
 * (`nav.ts`), so Back returns to the terminal as well (`session-view.ts` has the whole rule).
 *
 * READING. The text is `pane-capture` with `scrollback`, which the daemon already returns as
 * logical lines (soft-wrapped rows joined, `text-view.ts` says exactly what it can and cannot
 * rejoin), so the view reflows it with `pre-wrap` and never needs Fit or a pan, except inside a
 * box-drawn frame: a run of frame lines is kept whole in a block that scrolls sideways on its own
 * (`textBlocks`), because folding each border onto lines of its own leaves a ladder of dashes
 * that reads worse than a frame you can pan. It is plain text:
 * native selection gives the handles, the loupe, Copy and Share for free, and nothing is coloured
 * in this first version.
 *
 * STAYING CURRENT. The client has no per-pane output signal it could watch without attaching the
 * pane's PTY stream (which is a renderer's job, replays the screen and makes a size claim), so while
 * the view and the page are both visible it asks once a second. The ask is cheap: a one-line
 * viewport capture whose only use is its screen `revision`, the daemon's per-pane counter that
 * moves with every byte of output. Only when the revision moved does it read the whole buffer
 * again, so an idle pane costs one small round trip a second and a pane printing a log costs one
 * full read a second at most.
 *
 * SCROLLING. The view follows new output while the reader is at the bottom, and otherwise leaves
 * the reading position alone.
 */

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';

import { tokens } from '../../chrome/tokens';
import { isOkReply, replyError, replyNumber, type CommandReply } from '../../connection';
import type { KelpiRuntime } from '../../state';
import { phoneStyle } from '../style';
import { copyNotice, pageCopy, type PaneCopyOutcome } from './copy-output';
import { SessionGlyph } from './glyphs';
import { mix, STOP_RED } from './palette';
import {
    clampTextSize,
    findMatches,
    isAtBottom,
    lastOutput,
    MAX_MATCHES,
    readTextSize,
    segmentBlocks,
    segmentText,
    stepMatch,
    stripAnsi,
    TEXT_SIZE_MAX,
    TEXT_SIZE_MIN,
    writeTextSize,
    type TextSegment,
    type TextSizeStorage
} from './text-view';

/** How often the view asks whether the pane has new output, while it and the page are visible. */
export const TEXT_VIEW_POLL_MS = 1000;
const NOTICE_MS = 3000;

export interface PhoneTextViewProps {
    /** The runtime of the host the pane lives on: the origin's, or a paired host's. */
    readonly runtime: KelpiRuntime;
    readonly paneID: string;
    /**
     * Whether the view is on screen. While false it asks the host nothing and keeps the text it
     * has, so switching back shows the last reading at once and then catches up.
     */
    readonly visible: boolean;
    /** Seam: the poll interval. */
    readonly pollMs?: number | undefined;
    /** Seam: where the text size is kept (defaults to `localStorage`). */
    readonly storage?: TextSizeStorage | null | undefined;
    /** Seam: the clipboard (defaults to the page's). */
    readonly copyText?: ((text: string) => Promise<void>) | undefined;
    /**
     * Told when Find's field gains or loses focus, so the shell can let the software keyboard
     * take the bottom chrome's place (the composer's rule, `PhoneShell.tsx`).
     */
    readonly onInputFocusChange?: ((focused: boolean) => void) | undefined;
    /**
     * The errand the view was opened for, read once as it mounts (the shell mounts a fresh view for
     * each): `find` opens Find with its field focused, inside the tap that asked, so iOS raises the
     * keyboard; `select` says how to select. Left out (the lab), the view simply opens.
     */
    readonly opening?: PhoneTextViewOpening | undefined;
    /** Back to the terminal: the strip's Done (and Find's, when Find was the errand). No Done without it. */
    readonly onDone?: (() => void) | undefined;
}

export type PhoneTextViewOpening = 'find' | 'select';

/** What Select text says as the view opens: the view looks like the terminal, so say what it is for. */
export const SELECT_HINT = 'Touch and hold the text to select it.';

interface Reading {
    readonly text: string;
    /** The viewport alone, for Copy last output's fallback. */
    readonly screen: string | null;
    readonly revision: number | null;
    readonly altScreen: boolean;
    readonly at: number;
}

type Problem = { readonly kind: 'refused'; readonly message: string } | { readonly kind: 'unreachable' };

function defaultStorage(): TextSizeStorage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

function textOf(reply: CommandReply): string {
    const text = reply['text'];
    return typeof text === 'string' ? stripAnsi(text) : '';
}

function clock(at: number): string {
    const date = new Date(at);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Keyed by pane, so a new pane starts from nothing rather than from the last one's text. */
export function PhoneTextView(props: PhoneTextViewProps): ReactElement {
    return <TextViewBody key={props.paneID} {...props} />;
}

function TextViewBody(props: PhoneTextViewProps): ReactElement {
    const { runtime, paneID, visible } = props;
    const pollMs = props.pollMs ?? TEXT_VIEW_POLL_MS;
    const storage = props.storage === undefined ? defaultStorage() : props.storage;

    const [reading, setReading] = useState<Reading | null>(null);
    const [problem, setProblem] = useState<Problem | null>(null);
    const [size, setSize] = useState(() => readTextSize(storage));
    // Read once: the shell mounts a fresh view for each errand.
    const [opening] = useState(props.opening);
    const [findOpen, setFindOpen] = useState(opening === 'find');
    const [query, setQuery] = useState('');
    const [current, setCurrent] = useState(0);
    const [notice, setNotice] = useState<{ readonly text: string; readonly error: boolean } | null>(opening === 'select' ? { text: SELECT_HINT, error: false } : null);
    const scroller = useRef<HTMLDivElement | null>(null);
    const stick = useRef(true);
    const findField = useRef<HTMLInputElement | null>(null);
    const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    // A field that goes away with focus in it fires no blur, so its going is said here too.
    const inputFocus = useRef(props.onInputFocusChange);
    inputFocus.current = props.onInputFocusChange;
    useEffect(() => () => inputFocus.current?.(false), []);

    // ── holding output while the reader selects ───────────────────────────────────────────────
    // A new reading replaces the text node, which collapses any selection in it; an agent that
    // is working changes its screen every second (its timer), so selecting would be impossible
    // exactly when it matters. While a selection is open inside the view, readings are held and
    // the newest is shown the moment the selection closes.
    const held = useRef<Reading | null>(null);
    const [holding, setHolding] = useState(false);
    const selecting = useCallback((): boolean => {
        const selection = typeof document === 'undefined' ? null : document.getSelection();
        if (selection === null || selection.isCollapsed || selection.anchorNode === null) return false;
        return scroller.current?.contains(selection.anchorNode) === true;
    }, []);
    const offer = useCallback(
        (next: Reading) => {
            if (selecting()) {
                held.current = next;
                setHolding(true);
                return;
            }
            held.current = null;
            setHolding(false);
            setReading(next);
        },
        [selecting]
    );
    useEffect(() => {
        const onSelection = (): void => {
            if (held.current === null || selecting()) return;
            const next = held.current;
            held.current = null;
            setHolding(false);
            setReading(next);
        };
        document.addEventListener('selectionchange', onSelection);
        return () => document.removeEventListener('selectionchange', onSelection);
    }, [selecting]);

    // ── reading ───────────────────────────────────────────────────────────────────────────────
    useEffect(() => {
        if (!visible) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let inFlight = false;
        let revision: number | null = null;

        const pageVisible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';

        const readAll = async (): Promise<void> => {
            const [full, screen] = await Promise.all([
                runtime.commands.capturePane({ target: paneID, scrollback: true }),
                runtime.commands.capturePane({ target: paneID })
            ]);
            if (stopped) return;
            if (!isOkReply(full)) {
                setProblem({ kind: 'refused', message: replyError(full) });
                return;
            }
            revision = replyNumber(full, 'revision') ?? null;
            offer({
                text: textOf(full),
                screen: isOkReply(screen) ? textOf(screen) : null,
                revision,
                altScreen: full['alt_screen'] === true,
                at: Date.now()
            });
            setProblem(null);
        };

        const tick = async (): Promise<void> => {
            // Not while the link is down: the connection queues a command sent now and flushes
            // it on reconnect, so a second of polling would pile up a backlog of stale reads.
            if (!runtime.connection.isConnected) {
                setProblem({ kind: 'unreachable' });
                return;
            }
            try {
                if (revision !== null) {
                    // The cheap ask: one line of the viewport, for its revision alone.
                    const probe = await runtime.commands.capturePane({ target: paneID, lines: 1 });
                    if (stopped) return;
                    if (!isOkReply(probe)) {
                        setProblem({ kind: 'refused', message: replyError(probe) });
                        return;
                    }
                    if (replyNumber(probe, 'revision') === revision) {
                        setProblem(null);
                        return;
                    }
                }
                await readAll();
            } catch {
                if (!stopped) setProblem({ kind: 'unreachable' });
            }
        };

        const run = async (): Promise<void> => {
            timer = null;
            if (stopped || inFlight || !pageVisible()) return;
            inFlight = true;
            try {
                await tick();
            } finally {
                inFlight = false;
            }
            if (!stopped && timer === null) timer = setTimeout(() => void run(), pollMs);
        };
        // A page put away stops asking; it asks again the moment it is back on screen.
        const onVisibility = (): void => {
            if (pageVisible() && timer === null && !inFlight) void run();
        };

        void run();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            stopped = true;
            if (timer !== null) clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [offer, paneID, pollMs, runtime, visible]);

    // ── scrolling ─────────────────────────────────────────────────────────────────────────────
    const text = reading?.text ?? '';
    // Not while Find holds a query: it has put the reading position on a match. An empty field
    // (Find just opened from the pane's actions) still follows, so the newest output is in view.
    const searching = findOpen && query !== '';
    useLayoutEffect(() => {
        const box = scroller.current;
        if (box !== null && stick.current && !searching) box.scrollTop = box.scrollHeight;
    }, [text, size, searching]);

    // ── find ──────────────────────────────────────────────────────────────────────────────────
    const matches = useMemo(() => (findOpen ? findMatches(text, query) : []), [findOpen, query, text]);
    const blocks = useMemo(() => segmentBlocks(text, segmentText(text, matches)), [matches, text]);
    const shown = matches.length === 0 ? 0 : Math.min(current, matches.length - 1);
    useLayoutEffect(() => {
        if (matches.length === 0) return;
        const mark = scroller.current?.querySelector(`[data-match="${String(shown)}"]`);
        if (mark instanceof HTMLElement && typeof mark.scrollIntoView === 'function') mark.scrollIntoView({ block: 'center' });
        // The query or the step moved the reading position on purpose; don't follow output now.
        stick.current = false;
    }, [query, shown, matches.length]);

    const openFind = (): void => {
        setFindOpen(true);
        // After the bar renders: focusing inside the tap is what lets iOS raise the keyboard.
        requestAnimationFrame(() => findField.current?.focus());
    };
    // Opened FOR Find (the pane's Find…): the field takes the caret as the view mounts, which the
    // shell does inside the tap (`flushSync`), so the keyboard comes up with it.
    useLayoutEffect(() => {
        if (opening === 'find') findField.current?.focus();
    }, [opening]);
    /** Find was the errand: done with it is done with the view. */
    const findLeaves = opening === 'find' && props.onDone !== undefined;
    const closeFind = (): void => {
        if (findLeaves) {
            props.onDone?.();
            return;
        }
        inputFocus.current?.(false);
        setFindOpen(false);
        setQuery('');
        setCurrent(0);
        if (scroller.current !== null) stick.current = isAtBottom(scroller.current);
    };
    const changeQuery = (next: string): void => {
        setQuery(next);
        // Start at the newest occurrence: in a terminal the latest output is what is being read.
        setCurrent(Math.max(0, findMatches(text, next).length - 1));
    };
    const step = (direction: 1 | -1): void => setCurrent(stepMatch(shown, matches.length, direction));

    // ── tools ─────────────────────────────────────────────────────────────────────────────────
    const say = useCallback((outcome: PaneCopyOutcome) => {
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
        // The same words the pane's actions put in their toast (`copy-output.ts`).
        setNotice(copyNotice(outcome));
        noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
    }, []);
    // Select text's hint goes the way any notice does.
    useEffect(() => {
        if (opening === 'select') noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
    }, [opening]);
    useEffect(() => () => {
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    }, []);

    const copyLast = (): void => {
        if (reading === null) return;
        const output = lastOutput(reading.text, reading.screen);
        if (output.text === '') {
            say({ kind: 'empty' });
            return;
        }
        // Called inside the tap, with nothing awaited first: Safari only lets a page write the
        // clipboard from within the gesture.
        (props.copyText ?? pageCopy)(output.text).then(
            () => say({ kind: 'copied', output }),
            () => say({ kind: 'refused' })
        );
    };

    const resize = (delta: number): void => {
        const next = clampTextSize(size + delta);
        setSize(next);
        writeTextSize(storage, next);
    };

    // ── render ────────────────────────────────────────────────────────────────────────────────
    const banner =
        problem?.kind === 'refused'
            ? `Can't read this pane: ${problem.message}.`
            : problem?.kind === 'unreachable'
              ? reading === null
                  ? "Can't reach the host."
                  : `Can't reach the host. Showing what was read at ${clock(reading.at)}.`
              : reading?.altScreen === true
                ? 'This program draws its own screen, so there is no scrollback to show.'
                : null;
    const count = query === '' ? '' : matches.length === 0 ? 'No matches' : `${String(shown + 1)} of ${matches.length >= MAX_MATCHES ? `${String(MAX_MATCHES)}+` : String(matches.length)}`;

    return (
        <div data-testid="phone-text-view" className="flex h-full min-h-0 flex-col" style={{ background: tokens.windowBackground }}>
            {banner !== null ? (
                <div
                    role="status"
                    data-testid="phone-text-view-banner"
                    className="shrink-0 px-[14px] py-2 text-[13px] leading-[17px]"
                    style={{
                        color: problem !== null ? mix(STOP_RED, 72, tokens.textPrimary) : tokens.textSecondary,
                        background: phoneStyle.sunken,
                        borderBottom: `1px solid ${tokens.divider}`
                    }}
                >
                    {banner}
                </div>
            ) : null}
            <div
                ref={scroller}
                data-testid="phone-text-view-scroller"
                className="min-h-0 flex-1 overflow-y-auto"
                style={{ overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch' }}
                onScroll={(event) => {
                    stick.current = isAtBottom(event.currentTarget);
                }}
            >
                {reading === null ? (
                    <div className="px-[14px] py-3 text-[14px]" style={{ color: tokens.textSecondary }}>
                        {problem === null ? 'Reading the pane…' : null}
                    </div>
                ) : (
                    <div
                        data-testid="phone-text-view-text"
                        className="px-[14px] pt-[10px] pb-4"
                        style={{
                            fontFamily: 'var(--kelpi-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
                            fontSize: size,
                            lineHeight: 1.6,
                            // The terminal font draws `<=` as `≤` and `!==` as one glyph; in text
                            // read as code that is a different program, so ligatures are off.
                            fontVariantLigatures: 'none',
                            fontFeatureSettings: '"liga" 0, "calt" 0',
                            color: mix(tokens.textPrimary, 92, tokens.windowBackground),
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            userSelect: 'text',
                            WebkitUserSelect: 'text',
                            WebkitTouchCallout: 'default'
                        }}
                    >
                        {text === ''
                            ? null
                            : blocks.map((block, index) =>
                                  block.frame ? (
                                      // A frame, whole: no wrapping, its own sideways scroll. Inline
                                      // so the newlines either side (kept in the text around it) put
                                      // it on lines of its own and a copied selection is exactly
                                      // the captured text.
                                      <span
                                          key={index}
                                          data-testid="phone-text-view-frame"
                                          className="inline-block max-w-full overflow-x-auto overflow-y-hidden align-top"
                                          style={{ whiteSpace: 'pre', overflowWrap: 'normal', overscrollBehaviorX: 'contain', scrollbarWidth: 'thin' }}
                                      >
                                          {renderSegments(block.segments, shown)}
                                      </span>
                                  ) : (
                                      <Fragment key={index}>{renderSegments(block.segments, shown)}</Fragment>
                                  )
                              )}
                        {text === '' ? <span style={{ color: tokens.textSecondary }}>Nothing on this pane yet.</span> : null}
                    </div>
                )}
            </div>
            {notice !== null || holding ? (
                // Below the text, never above it: a line appearing above would shift the text,
                // and the selection's handles with it, under the reader's finger.
                <div
                    role="status"
                    aria-live="polite"
                    data-testid="phone-text-view-notice"
                    className="shrink-0 px-[14px] py-[6px] text-[13px]"
                    style={{ color: notice?.error === true ? mix(STOP_RED, 72, tokens.textPrimary) : tokens.textSecondary, background: phoneStyle.sunken }}
                >
                    {notice?.text ?? 'New output is held while you select.'}
                </div>
            ) : null}
            {findOpen ? (
                <div
                    role="search"
                    data-testid="phone-text-view-find"
                    className="flex shrink-0 items-center gap-[6px] px-[10px] py-2"
                    style={{ background: phoneStyle.sunken, borderTop: `1px solid ${tokens.divider}` }}
                >
                    <input
                        ref={findField}
                        type="search"
                        data-testid="phone-text-view-find-field"
                        aria-label="Find in the pane"
                        placeholder="Find"
                        value={query}
                        enterKeyHint="search"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        className="h-[38px] min-w-0 flex-1 rounded-[19px] px-[14px]"
                        // 16 px, or iOS zooms the page in when the field takes focus.
                        style={{ fontSize: 16, background: phoneStyle.card, color: tokens.textPrimary, border: `1px solid ${mix(tokens.textPrimary, 19, tokens.windowBackground)}`, outline: 'none' }}
                        onChange={(event) => changeQuery(event.target.value)}
                        onFocus={() => inputFocus.current?.(true)}
                        // The WINDOW losing focus (a system shade, an emulated resize) blurs the
                        // field and leaves it the active element: that is not the person leaving it.
                        onBlur={(event) => {
                            if (event.currentTarget.ownerDocument.activeElement === event.currentTarget) return;
                            inputFocus.current?.(false);
                        }}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                step(event.shiftKey ? 1 : -1);
                            } else if (event.key === 'Escape') {
                                closeFind();
                            }
                        }}
                    />
                    <span data-testid="phone-text-view-find-count" className="shrink-0 text-[12.5px] tabular-nums" style={{ color: tokens.textSecondary }}>
                        {count}
                    </span>
                    <StripButton testID="phone-text-view-find-previous" label="Previous match" disabled={matches.length === 0} onPress={() => step(-1)} round>
                        <SessionGlyph name="chevron-up" size={18} weight={2.2} />
                    </StripButton>
                    <StripButton testID="phone-text-view-find-next" label="Next match" disabled={matches.length === 0} onPress={() => step(1)} round>
                        <SessionGlyph name="chevron-down" size={18} weight={2.2} />
                    </StripButton>
                    <StripButton
                        testID="phone-text-view-find-done"
                        label={findLeaves ? 'Done, back to the terminal' : 'Close Find'}
                        accent={findLeaves}
                        onPress={closeFind}
                    >
                        Done
                    </StripButton>
                </div>
            ) : (
                <div
                    role="toolbar"
                    aria-label="Text view tools"
                    data-testid="phone-text-view-tools"
                    className="flex shrink-0 items-center gap-2 px-[10px] py-2"
                    style={{ background: phoneStyle.sunken, borderTop: `1px solid ${tokens.divider}` }}
                >
                    {/* The tools scroll; Done stays pinned at the end, so the way back is never
                        scrolled off a narrow phone. */}
                    <div className="flex min-w-0 flex-1 items-center gap-[6px] overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
                        <StripButton testID="phone-text-view-copy" disabled={reading === null || reading.text === ''} onPress={copyLast}>
                            Copy last output
                        </StripButton>
                        <StripButton testID="phone-text-view-find-open" onPress={openFind}>
                            Find
                        </StripButton>
                        <StripButton testID="phone-text-view-smaller" label="Smaller text" disabled={size <= TEXT_SIZE_MIN} round onPress={() => resize(-1)}>
                            A−
                        </StripButton>
                        <StripButton testID="phone-text-view-larger" label="Larger text" disabled={size >= TEXT_SIZE_MAX} round onPress={() => resize(1)}>
                            A+
                        </StripButton>
                    </div>
                    {props.onDone === undefined ? null : (
                        <StripButton testID="phone-text-view-done" label="Done, back to the terminal" accent onPress={props.onDone}>
                            Done
                        </StripButton>
                    )}
                </div>
            )}
        </div>
    );
}

/** A run of segments: plain text, and Find's matches marked (the current one filled). */
function renderSegments(segments: readonly TextSegment[], shown: number): ReactNode {
    return segments.map((segment, index) =>
        segment.match === null ? (
            <span key={index}>{segment.text}</span>
        ) : (
            <mark
                key={index}
                data-match={segment.match}
                data-current={segment.match === shown ? 'true' : undefined}
                style={{
                    background: segment.match === shown ? phoneStyle.accentFill : mix(tokens.accent, 30, 'transparent'),
                    color: segment.match === shown ? phoneStyle.onAccent : 'inherit',
                    borderRadius: 2
                }}
            >
                {segment.text}
            </mark>
        )
    );
}

function StripButton(props: {
    readonly testID: string;
    readonly label?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly round?: boolean | undefined;
    /** The way back to the terminal: filled with the accent, so it reads as the strip's one exit. */
    readonly accent?: boolean | undefined;
    readonly onPress: () => void;
    readonly children: ReactNode;
}): ReactElement {
    const accent = props.accent === true;
    return (
        <button
            type="button"
            data-testid={props.testID}
            aria-label={props.label}
            disabled={props.disabled === true}
            className={`flex h-[38px] shrink-0 items-center justify-center gap-[6px] rounded-full text-[13.5px] font-semibold ${props.round === true ? 'w-[38px]' : 'px-[14px]'}`}
            style={{
                background: accent ? phoneStyle.accentFill : phoneStyle.well,
                border: `1px solid ${accent ? 'transparent' : mix(tokens.textPrimary, 16, tokens.windowBackground)}`,
                color: accent ? phoneStyle.onAccent : tokens.textPrimary,
                opacity: props.disabled === true ? 0.4 : 1
            }}
            onClick={props.onPress}
        >
            {props.children}
        </button>
    );
}
