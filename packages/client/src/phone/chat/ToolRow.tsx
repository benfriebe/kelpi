/**
 * One tool call (§5.2 "Tool rows", C3): a 40 pt row with the kind's icon, the summary (§2.2), the
 * fact on the right and a chevron, inside a 44 pt target.
 *
 *   - running: a spinner in a green tile, and a live timer;
 *   - failed: the row in red with the first error line under it, without opening;
 *   - denied: "You said no"; interrupted: "Stopped";
 *   - opened: the command or input, then the output's first 12 and last 4 lines, then "Show all
 *     240 lines", which asks the daemon (`ChatActions.onShowAll`);
 *   - an Edit or Write opens to its diff, and the newest one of the newest turn starts open;
 *   - images the tool returned (a screenshot, an image it viewed) are thumbnails under the row,
 *     always, since a picture is the result;
 *   - an Agent row pushes the subagent's chat instead of opening (§5.2 "Subagents").
 *
 * Inside an opened Worked fold, a file the turn read, changed or created is a file card instead
 * (04-file-cards), and so is a file the turn created that is not the open diff (§5.2 "A Write that
 * created a file … are cards").
 */

import type { ToolItem } from '@kelpi/core/transcript';
import { memo, type CSSProperties, type ReactElement } from 'react';

import { useChatActions, useFullPart, type FullPart } from './actions';
import { LiveTime } from './clock';
import { DiffBlock } from './DiffBlock';
import { fileKind, plural } from './format';
import { ChatGlyph, ChatSpinner } from './glyphs';
import { Delta, FileCard, ImageTile } from './media';
import { CHAT_MONO_STYLE, chatFont, chatStyle } from './style';
import { firstErrorLine, outputView, subagentReport, summaryParts, toolFact, toolIcon, toolOpens, toolRowLabel, type ToolFact } from './tool-facts';

export interface ToolRowProps {
    readonly item: ToolItem;
    readonly style: 'row' | 'card';
    readonly open: boolean;
    /** C3: this row's open state before any tap (the newest diff). */
    readonly defaultOpen: boolean;
    readonly onToggle: (key: string, open: boolean) => void;
}

/** The indent of what hangs under a row: the tile's 24 pt and the 9 pt gap. */
const HANG = 33;

export const ToolRow = memo(function ToolRow(props: ToolRowProps): ReactElement {
    const { item } = props;
    const created = item.diff?.change === 'create';
    const settled = item.status === 'ok';
    const asCard = settled && (props.style === 'card' || (created && !props.defaultOpen)) && (item.file !== undefined || item.diff !== undefined);
    return (
        <div data-chat-part="tool" data-tool={item.tool} data-status={item.status} className="flex min-w-0 flex-col">
            {asCard ? <ToolCard {...props} /> : <ToolLine {...props} />}
            <ToolImages item={item} />
            {/* A new file's card opens the file, not its diff (the card is the summary of it). */}
            {props.open && item.diff !== undefined && !(asCard && created) ? (
                <div className={asCard ? 'mt-[6px]' : 'mt-[2px]'}>
                    <DiffBlock diff={item.diff} item={item} file={item.file} />
                </div>
            ) : null}
            {props.open && item.diff === undefined && !asCard ? <ToolOutput item={item} /> : null}
        </div>
    );
});

function ToolLine(props: ToolRowProps): ReactElement {
    const actions = useChatActions();
    const { item, open } = props;
    const opens = toolOpens(item);
    const failed = item.status === 'error';
    const error = firstErrorLine(item);
    const report = error === null ? subagentReport(item) : null;
    const fact = toolFact(item, item.at);
    const tile = tileColours(item);
    const content = (
        <>
            <span aria-hidden className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[7px]" style={{ background: tile.fill, color: tile.glyph }}>
                {item.status === 'running' ? <ChatSpinner size={13} /> : <ChatGlyph name={item.status === 'pending-permission' ? 'shield' : toolIcon(item)} size={13} weight={2.2} />}
            </span>
            <span className="min-w-0 flex-1 truncate" style={{ color: failed ? chatStyle.errorText : chatStyle.rowText }}>
                {summaryParts(item.summary).map((part, index) =>
                    part.strong ? (
                        <span key={index} style={{ color: failed ? chatStyle.errorText : chatStyle.rowStrong, fontWeight: 550 }}>
                            {part.text}
                        </span>
                    ) : (
                        <span key={index}>{part.text}</span>
                    )
                )}
            </span>
            {item.status === 'running' ? (
                <span className="shrink-0" style={{ fontSize: chatFont(12), color: chatStyle.dim, fontVariantNumeric: 'tabular-nums' }}>
                    <LiveTime since={item.at} />
                </span>
            ) : (
                <Fact fact={fact} />
            )}
            {opens === null || (opens === 'diff' && open) ? null : (
                <span aria-hidden className="shrink-0" style={{ color: chatStyle.chevron }}>
                    <ChatGlyph name={opens !== 'subagent' && open ? 'chevron-down' : 'chevron-right'} size={13} weight={2.2} />
                </span>
            )}
        </>
    );
    const className = 'flex min-h-[44px] w-full min-w-0 items-center gap-[9px] text-left';
    const style: CSSProperties = { fontSize: chatFont(13.5), marginBlock: -4 };
    return (
        <>
            {opens === null ? (
                <div className={className} style={style} aria-label={toolRowLabel(item, false)} role="group">
                    {content}
                </div>
            ) : (
                <button
                    type="button"
                    className={className}
                    style={style}
                    aria-label={toolRowLabel(item, open)}
                    aria-expanded={opens === 'subagent' ? undefined : open}
                    onClick={() => {
                        if (opens === 'subagent') actions.onOpenSubagent(item);
                        else props.onToggle(item.id, !open);
                    }}
                >
                    {content}
                </button>
            )}
            {error === null ? null : (
                <span aria-hidden className="mb-[2px] truncate" style={{ marginLeft: HANG, ...CHAT_MONO_STYLE, fontSize: chatFont(11.5), color: chatStyle.errorLine }}>
                    {error}
                </span>
            )}
            {report === null ? null : (
                // T8: what the subagent reported, under its row, so a finished one says how it went
                // without opening its chat.
                <span data-chat-part="subagent-report" className="mb-[2px] truncate" style={{ marginLeft: HANG, fontSize: chatFont(12.5), color: chatStyle.secondary }}>
                    {report}
                </span>
            )}
        </>
    );
}

function tileColours(item: ToolItem): { readonly fill: string; readonly glyph: string } {
    switch (item.status) {
        case 'running':
            return { fill: chatStyle.runningFill, glyph: chatStyle.running };
        case 'pending-permission':
            return { fill: chatStyle.needsYouFill, glyph: chatStyle.needsYou };
        case 'error':
            return { fill: chatStyle.errorFill, glyph: chatStyle.error };
        default:
            return { fill: chatStyle.tile, glyph: chatStyle.tileGlyph };
    }
}

function Fact(props: { readonly fact: ToolFact | null }): ReactElement | null {
    const { fact } = props;
    if (fact === null) return null;
    return (
        <span className="shrink-0 whitespace-nowrap" style={{ fontSize: chatFont(12), color: fact.kind === 'text' && fact.tone === 'error' ? chatStyle.errorLine : chatStyle.dim, fontVariantNumeric: 'tabular-nums' }}>
            {fact.kind === 'delta' ? <Delta added={fact.added} removed={fact.removed} /> : fact.text}
        </span>
    );
}

/** A file the turn read, changed or created, as a card (04-file-cards). */
function ToolCard(props: ToolRowProps): ReactElement {
    const { item, open } = props;
    const file = item.file ?? (item.diff === undefined ? null : { path: item.diff.path, display: item.diff.path, viewer: 'text' as const });
    if (file === null) return <ToolLine {...props} />;
    if (item.diff !== undefined && item.diff.change === 'create') {
        return <FileCard file={file} action="new" facts={plural(item.diff.added, 'line')} factsLabel={plural(item.diff.added, 'line')} />;
    }
    if (item.diff !== undefined) {
        const { added, removed } = item.diff;
        return (
            <FileCard
                file={file}
                action="edit"
                facts={<Delta added={added} removed={removed} />}
                factsLabel={`${plural(added, 'line')} added, ${String(removed)} removed`}
                expanded={open}
                onActivate={() => props.onToggle(item.id, !open)}
            />
        );
    }
    // A change whose diff never came: it was a change, and its lines are not known, so none shown.
    if (item.tool === 'edit' || item.tool === 'write') return <FileCard file={file} action="edit" facts="" factsLabel="" />;
    const facts = readFacts(item);
    return <FileCard file={file} action="read" facts={facts} factsLabel={facts} />;
}

/** "lines 40 to 82" for a partial read, "24 rows" for a table, "180 lines" for the rest. */
function readFacts(item: ToolItem): string {
    if (item.file?.lines !== undefined) return `lines ${String(item.file.lines.from)} to ${String(item.file.lines.to)}`;
    if (item.output === undefined) return '';
    if (item.file !== undefined && fileKind(item.file) === 'table') return plural(Math.max(0, item.output.lines - 1), 'row');
    return plural(item.output.lines, 'line');
}

function ToolImages(props: { readonly item: ToolItem }): ReactElement | null {
    if (props.item.images.length === 0) return null;
    return (
        <div className="mt-[4px] mb-[4px] flex flex-wrap gap-[8px]" style={{ marginLeft: HANG }}>
            {props.item.images.map((image) => (
                <ImageTile key={image.ref} image={image} />
            ))}
        </div>
    );
}

/** The opened row: the input, the C3 head and tail of the output, and "Show all". */
function ToolOutput(props: { readonly item: ToolItem }): ReactElement | null {
    const actions = useChatActions();
    const { item } = props;
    const full = useFullPart(item.id, 'output');
    const view = item.output === undefined ? null : outputView(item.output);
    const command = item.command ?? null;
    if (view === null && command === null) return null;
    const mono: CSSProperties = { ...CHAT_MONO_STYLE, fontSize: chatFont(11.5), lineHeight: 1.55, WebkitOverflowScrolling: 'touch' } as CSSProperties;
    return (
        <div data-chat-part="output" className="mt-[2px] mb-[4px] overflow-hidden rounded-[10px] border" style={{ marginLeft: HANG, borderColor: chatStyle.blockBorder, background: chatStyle.blockFill }}>
            {command === null ? null : (
                <pre
                    tabIndex={0}
                    aria-label="Command"
                    className="m-0 overflow-x-auto border-b px-[10px] py-[7px] whitespace-pre"
                    style={{ ...mono, borderColor: chatStyle.blockRule, color: chatStyle.rowStrong }}
                >
                    <span aria-hidden style={{ color: chatStyle.dim }}>
                        ${' '}
                    </span>
                    {command}
                </pre>
            )}
            {view !== null && full?.state === 'text' ? (
                <FullOutput full={full} />
            ) : view === null ? null : (
                <>
                    <pre tabIndex={0} aria-label="Output, first lines" className="m-0 overflow-x-auto px-[10px] py-[7px] whitespace-pre" style={{ ...mono, color: chatStyle.blockText }}>
                        {view.head.length === 0 ? <span style={{ color: chatStyle.dim }}>No output</span> : view.head.join('\n')}
                    </pre>
                    {view.hidden > 0 ? (
                        <div className="border-y px-[10px] py-[3px] text-center" style={{ borderColor: chatStyle.blockRule, color: chatStyle.dim, fontSize: chatFont(11.5) }}>
                            {plural(view.hidden, 'more line')}
                        </div>
                    ) : null}
                    {view.tail.length === 0 ? null : (
                        <pre tabIndex={0} aria-label="Output, last lines" className="m-0 overflow-x-auto px-[10px] py-[7px] whitespace-pre" style={{ ...mono, color: chatStyle.blockText }}>
                            {view.tail.join('\n')}
                        </pre>
                    )}
                    {view.showAll ? (
                        <button
                            type="button"
                            className="flex h-[44px] w-full items-center justify-center border-t font-medium"
                            style={{ borderColor: chatStyle.blockRule, color: full?.state === 'error' ? chatStyle.errorLine : chatStyle.accent, fontSize: chatFont(12.5) }}
                            disabled={full?.state === 'loading'}
                            onClick={() => actions.onShowAll(item, 'output')}
                        >
                            {showAllWords(full, view.lines)}
                        </button>
                    ) : null}
                </>
            )}
        </div>
    );
}

/** The Show all button's words: what it fetches, that it is fetching, or that it failed. */
export function showAllWords(full: FullPart | undefined, lines: number): string {
    if (full?.state === 'loading') return 'Loading…';
    if (full?.state === 'error') return `Couldn't load the rest. Try again`;
    return `Show all ${String(lines)} lines`;
}

/**
 * The whole output once "Show all" has fetched it (up to 256 KB, §3.6), in a box of its own that
 * scrolls, so a long log is one row's worth of the list and never pushes the conversation away.
 */
function FullOutput(props: { readonly full: Extract<FullPart, { state: 'text' }> }): ReactElement {
    return (
        <>
            <pre
                tabIndex={0}
                aria-label="Output, all of it"
                data-chat-part="output-all"
                className="m-0 max-h-[60vh] overflow-auto px-[10px] py-[7px] whitespace-pre"
                style={{ ...CHAT_MONO_STYLE, fontSize: chatFont(11.5), lineHeight: 1.55, color: chatStyle.blockText, overscrollBehavior: 'contain' }}
            >
                {props.full.text}
            </pre>
            {props.full.truncated ? (
                <div className="border-t px-[10px] py-[5px] text-center" style={{ borderColor: chatStyle.blockRule, color: chatStyle.dim, fontSize: chatFont(11.5) }}>
                    Cut at 256 KB. The rest is in the terminal.
                </div>
            ) : null}
        </>
    );
}
