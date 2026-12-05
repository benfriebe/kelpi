/**
 * A diff under its file's row (§5.2 "Diffs", C3): a header (the file's name, its folder, +a −r)
 * that opens the file, then the hunks in the terminal font at 12 px with a line number in the
 * gutter and green and red washes, each hunk scrolling sideways on its own so a long line never
 * wraps the code out of shape. Over 40 lines it shows its first 40 and "Show all 212 lines".
 *
 * "Show all" expands in place when the window holds every line (a window carries up to 400 per
 * file, §3.6) and asks the daemon for the rest otherwise (`ChatActions.onShowAll`, part `diff`).
 * A screen reader hears each line's sign as a word ("added", "removed"), which the washes and the
 * signs only show.
 */

import type { Diff, FileRef, ToolItem } from '@kelpi/core/transcript';
import { useState, type CSSProperties, type ReactElement } from 'react';

import { useChatActions, useFullPart } from './actions';
import { DIFF_OPEN_LINES, diffOpenLine, diffView, showAllDiffLabel, type DiffRow } from './diff';
import { baseName, folderOf } from './format';
import { ChatGlyph } from './glyphs';
import { Delta } from './media';
import { CHAT_MONO_STYLE, chatFont, chatStyle } from './style';

export interface DiffBlockProps {
    readonly diff: Diff;
    /** The tool the diff belongs to, for "Show all" past the window. */
    readonly item: ToolItem;
    /** The file the header opens; the diff's own path when the item has no file. */
    readonly file?: FileRef | undefined;
}

export function DiffBlock(props: DiffBlockProps): ReactElement {
    const actions = useChatActions();
    const full = useFullPart(props.item.id, 'diff');
    // The whole diff once "Show all" has fetched it past the window's 400 lines (§3.6).
    const diff = full?.state === 'diff' ? full.diff : props.diff;
    const [all, setAll] = useState(false);
    const view = diffView(diff, all || full?.state === 'diff' ? null : DIFF_OPEN_LINES);
    const display = props.file?.display ?? diff.path;
    const name = baseName(display);
    const folder = folderOf(display);
    const file: FileRef = props.file ?? { path: diff.path, display, viewer: 'text' };
    const hunks = splitHunks(view.rows);
    return (
        <div data-chat-part="diff" className="overflow-hidden rounded-[12px] border" style={{ borderColor: chatStyle.blockBorder, background: chatStyle.blockFill }}>
            <button
                type="button"
                className="flex h-[44px] w-full min-w-0 items-center gap-[8px] border-b px-[10px] text-left"
                style={{ borderColor: chatStyle.blockRule, fontSize: chatFont(13), color: chatStyle.rowStrong }}
                aria-label={`Open ${name}${folder === '' ? '' : ` in ${folder}`}: ${String(diff.added)} lines added, ${String(diff.removed)} removed`}
                // At the change: its first changed line, from the hunk's line numbers.
                onClick={() => actions.onOpenFile(file, diffOpenLine(diff))}
            >
                <span aria-hidden style={{ color: chatStyle.secondary }}>
                    <ChatGlyph name="code" size={13} />
                </span>
                <span className="shrink-0 font-semibold">{name}</span>
                <span className="min-w-0 flex-1 truncate" style={{ color: chatStyle.dim }}>
                    {folder}
                    {diff.change === 'create' ? `${folder === '' ? '' : ' · '}new file` : diff.change === 'delete' ? `${folder === '' ? '' : ' · '}deleted` : ''}
                </span>
                <Delta added={diff.added} removed={diff.change === 'create' ? null : diff.removed} />
            </button>
            {hunks.map((hunk) => (
                <div
                    key={hunk.key}
                    role="region"
                    aria-label={hunk.label}
                    tabIndex={0}
                    className="overflow-x-auto"
                    style={{ ...CHAT_MONO_STYLE, fontSize: chatFont(11.5), lineHeight: 1.6, WebkitOverflowScrolling: 'touch' } as CSSProperties}
                >
                    <div className="min-w-full" style={{ width: 'max-content' }}>
                        {hunk.rows.map((row) => (row.kind === 'hunk' ? <HunkHeader key={row.key} text={row.text} /> : <DiffLine key={row.key} row={row} />))}
                    </div>
                </div>
            ))}
            {view.truncated ? (
                <button
                    type="button"
                    className="flex h-[44px] w-full items-center justify-center border-t font-medium"
                    style={{ borderColor: chatStyle.blockRule, color: chatStyle.accent, fontSize: chatFont(12.5) }}
                    disabled={full?.state === 'loading'}
                    onClick={() => {
                        if (!diff.more) setAll(true);
                        else actions.onShowAll(props.item, 'diff');
                    }}
                >
                    {full?.state === 'loading' ? 'Loading…' : full?.state === 'error' ? `Couldn't load the rest. Try again` : showAllDiffLabel(diff)}
                </button>
            ) : null}
        </div>
    );
}

interface HunkGroup {
    readonly key: string;
    readonly label: string;
    readonly rows: readonly DiffRow[];
}

/** The rows in one scroll region per hunk; a new file (no headers) is one region. */
function splitHunks(rows: readonly DiffRow[]): HunkGroup[] {
    const groups: { key: string; rows: DiffRow[] }[] = [];
    for (const row of rows) {
        if (row.kind === 'hunk' || groups.length === 0) groups.push({ key: row.key, rows: [] });
        (groups.at(-1) as { rows: DiffRow[] }).rows.push(row);
    }
    return groups.map((group) => {
        const lines = group.rows.filter((row): row is Extract<DiffRow, { kind: 'line' }> => row.kind === 'line');
        const first = lines[0]?.number;
        const last = lines.at(-1)?.number;
        const label = first === undefined || last === undefined ? 'Changes' : first === last ? `Changes at line ${String(first)}` : `Changes at lines ${String(first)} to ${String(last)}`;
        return { key: group.key, label, rows: group.rows };
    });
}

function HunkHeader(props: { readonly text: string }): ReactElement {
    return (
        <div className="px-[10px] py-[2px] whitespace-pre" style={{ color: chatStyle.hunkText, background: chatStyle.hunkFill, fontSize: chatFont(11) }}>
            {props.text}
        </div>
    );
}

function DiffLine(props: { readonly row: Extract<DiffRow, { kind: 'line' }> }): ReactElement {
    const { row } = props;
    const added = row.sign === '+';
    const removed = row.sign === '-';
    return (
        <div
            data-sign={added ? 'add' : removed ? 'remove' : 'context'}
            className="flex whitespace-pre"
            style={{ background: added ? chatStyle.addWash : removed ? chatStyle.removeWash : undefined }}
        >
            <span aria-hidden className="w-[30px] shrink-0 pr-[6px] text-right" style={{ color: added ? chatStyle.addGutter : removed ? chatStyle.removeGutter : chatStyle.gutter }}>
                {String(row.number)}
            </span>
            <span aria-hidden className="w-[14px] shrink-0 text-center" style={{ color: added ? chatStyle.added : removed ? chatStyle.removed : chatStyle.gutter }}>
                {added ? '+' : removed ? '−' : ' '}
            </span>
            <span className="pr-[10px]" style={{ color: added ? chatStyle.addText : removed ? chatStyle.removeText : chatStyle.contextText }}>
                {added || removed ? <span className="sr-only">{added ? 'added: ' : 'removed: '}</span> : null}
                {row.text === '' ? ' ' : row.text}
            </span>
        </div>
    );
}
