/**
 * The agent's text: the daemon's HTML, rebuilt as React elements from an allowlist (§5.2, §4 rule
 * 7).
 *
 * The daemon renders an `agent-text` item's markdown with the preview's pipeline
 * (`daemon/src/content/markdown.ts`, the element contract of content-panes.md §3.3) but with raw
 * HTML escaped, and sends the HTML in the item. The chat is the app's own page, not a sandboxed
 * preview frame, so that HTML is NEVER inserted with `innerHTML`. It is parsed into an inert
 * document (`DOMParser` runs no script and loads nothing) and rebuilt element by element from the
 * contract's tags, with every attribute dropped except a link's href (re-checked), a list's start,
 * a code block's language and a task item's checked state. That is the update sheet's rule for
 * release notes (`chrome/release-notes.tsx`), applied to the chat's typography, so the daemon's
 * escaping and this rebuild are two independent defences.
 *
 * What the chat makes of each element (§5.2):
 *
 *   - headings, paragraphs, lists, task lists, block quotes, rules, emphasis, strike: themselves;
 *   - inline code: a chip in the terminal font;
 *   - a code block: the terminal font, its language and a Copy button in a header, scrolling
 *     sideways rather than wrapping (a focusable region, so a keyboard can scroll it too);
 *   - a table: scrolling sideways inside its own region, never widening the chat;
 *   - a link: opened outside the app, and only http(s) and mailto; any other keeps its words;
 *   - an image: never fetched. It becomes a link to its address (http(s) only) labelled with its
 *     alt text, or the alt text alone;
 *   - anything else: its children, and a script, style or frame: nothing at all.
 *
 * No syntax colouring in this cut, as in the preview.
 */

import { Fragment, createElement, memo, useMemo, type CSSProperties, type ReactElement, type ReactNode } from 'react';

import { useChatActions } from './actions';
import { ChatGlyph } from './glyphs';
import { CHAT_MONO_STYLE, chatFont, chatStyle } from './style';

/** Links the chat makes clickable; anything else keeps its text and loses its anchor. */
const LINK_SCHEME = /^(https?:\/\/|mailto:)/i;
/** Images become links only to the web: a `file:` or relative source names a path, not a page. */
const IMAGE_LINK_SCHEME = /^https?:\/\//i;

/** Elements whose content is dropped with them: nothing inside one is ever text to show. */
const DROPPED = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'svg', 'math', 'head', 'title', 'meta', 'link', 'button']);

const BLOCK: Readonly<Record<string, { readonly className: string; readonly style?: CSSProperties }>> = {
    h1: { className: 'mt-[14px] mb-[8px] font-bold leading-[1.3] first:mt-0', style: { fontSize: chatFont(18.5) } },
    h2: { className: 'mt-[14px] mb-[6px] font-semibold leading-[1.3] first:mt-0', style: { fontSize: chatFont(17) } },
    h3: { className: 'mt-[12px] mb-[6px] font-semibold leading-[1.35] first:mt-0', style: { fontSize: chatFont(15.5) } },
    h4: { className: 'mt-[10px] mb-[4px] font-semibold first:mt-0', style: { fontSize: chatFont(15) } },
    h5: { className: 'mt-[10px] mb-[4px] font-semibold first:mt-0', style: { fontSize: chatFont(15) } },
    h6: { className: 'mt-[10px] mb-[4px] font-semibold first:mt-0', style: { fontSize: chatFont(15), color: chatStyle.secondary } },
    p: { className: 'mt-0 mb-[8px] last:mb-0' },
    ul: { className: 'mt-[2px] mb-[8px] list-disc pl-[20px] last:mb-0' },
    ol: { className: 'mt-[2px] mb-[8px] list-decimal pl-[22px] last:mb-0' },
    li: { className: 'my-[2px] [&>p]:my-0' },
    blockquote: { className: 'my-[6px] border-l-2 pl-[10px]', style: { borderColor: chatStyle.blockBorder, color: chatStyle.secondary } },
    strong: { className: '', style: { fontWeight: 650 } },
    em: { className: 'italic' },
    del: { className: 'line-through' },
    thead: { className: '' },
    tbody: { className: '' },
    tr: { className: '' },
    th: { className: 'border px-[8px] py-[5px] text-left font-semibold whitespace-nowrap', style: { borderColor: chatStyle.blockBorder, background: chatStyle.codeChip } },
    td: { className: 'border px-[8px] py-[5px] align-top', style: { borderColor: chatStyle.blockBorder } }
};

/** The HTML as React nodes, or null where it cannot be parsed (no `DOMParser`). */
export function rebuildAgentHtml(html: string): ReactNode[] | null {
    const Parser = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;
    if (Parser === undefined) return null;
    let body: HTMLElement | null;
    try {
        body = new Parser().parseFromString(html, 'text/html').body;
    } catch {
        return null;
    }
    if (body === null) return null;
    return children(body);
}

function children(parent: Node): ReactNode[] {
    const out: ReactNode[] = [];
    parent.childNodes.forEach((child, index) => {
        const node = convert(child, index);
        if (node !== null) out.push(node);
    });
    return out;
}

function convert(node: Node, key: number): ReactNode {
    // Text is the only node kept as it is; comments and the rest vanish.
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1) return null;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (DROPPED.has(tag)) return null;

    if (tag === 'pre') return <CodeBlock key={key} code={element.textContent} language={codeLanguage(element)} />;
    if (tag === 'div' && element.classList.contains('code-block')) {
        const pre = element.querySelector('pre');
        if (pre !== null) return <CodeBlock key={key} code={pre.textContent} language={codeLanguage(pre)} />;
    }
    if (tag === 'code') {
        return (
            <code
                key={key}
                className="rounded-[5px] border px-[4px] break-words"
                style={{ ...CHAT_MONO_STYLE, fontSize: chatFont(13), background: chatStyle.codeChip, borderColor: chatStyle.codeChipBorder }}
            >
                {children(element)}
            </code>
        );
    }
    if (tag === 'a') {
        const href = element.getAttribute('href') ?? '';
        const inner = children(element);
        if (!LINK_SCHEME.test(href)) return <Fragment key={key}>{inner}</Fragment>;
        return (
            <ChatLink key={key} href={href}>
                {inner}
            </ChatLink>
        );
    }
    if (tag === 'img') {
        const src = element.getAttribute('src') ?? '';
        const alt = (element.getAttribute('alt') ?? '').trim();
        const words = `Image: ${alt === '' ? 'no description' : alt}`;
        if (!IMAGE_LINK_SCHEME.test(src)) return <Fragment key={key}>{words}</Fragment>;
        return (
            <ChatLink key={key} href={src}>
                {words}
            </ChatLink>
        );
    }
    if (tag === 'table') {
        return (
            <div
                key={key}
                role="region"
                aria-label="Table"
                tabIndex={0}
                className="my-[6px] max-w-full overflow-x-auto last:mb-0"
                style={{ WebkitOverflowScrolling: 'touch' } as CSSProperties}
            >
                <table className="border-collapse" style={{ fontSize: chatFont(13.5), overflowWrap: 'normal' }}>
                    {children(element)}
                </table>
            </div>
        );
    }
    if (tag === 'input') {
        // A task item's checkbox: a mark with its state in words, never a control.
        const done = element.hasAttribute('checked');
        return (
            <span key={key} className="mr-[4px]">
                <span aria-hidden>{done ? '☑' : '☐'}</span>
                <span className="sr-only">{done ? 'Done:' : 'To do:'}</span>
            </span>
        );
    }
    if (tag === 'br') return <br key={key} />;
    if (tag === 'hr') return <hr key={key} className="my-[10px] border-0 border-t" style={{ borderColor: chatStyle.blockBorder }} />;
    if (tag === 'li' && element.classList.contains('task-list-item')) {
        return (
            <li key={key} className="my-[2px] list-none [&>p]:my-0" style={{ marginLeft: -18 }}>
                {children(element)}
            </li>
        );
    }
    if (tag === 'ol') {
        const start = Number.parseInt(element.getAttribute('start') ?? '', 10);
        const block = BLOCK.ol;
        return (
            <ol key={key} className={block?.className} {...(Number.isFinite(start) ? { start } : {})}>
                {children(element)}
            </ol>
        );
    }
    const block = BLOCK[tag];
    if (block === undefined) return <Fragment key={key}>{children(element)}</Fragment>;
    // `tag` is one of `BLOCK`'s keys, so only an allowlisted element is ever created.
    return createElement(tag, { key, className: block.className === '' ? undefined : block.className, style: block.style }, ...children(element));
}

function codeLanguage(pre: Element): string | null {
    const code = pre.querySelector('code') ?? pre;
    for (const name of Array.from(code.classList)) {
        if (name.startsWith('language-')) {
            const language = name.slice('language-'.length).trim();
            return language === '' ? null : language;
        }
    }
    return null;
}

function ChatLink(props: { readonly href: string; readonly children: ReactNode }): ReactElement {
    const actions = useChatActions();
    return (
        <a
            href={props.href}
            target="_blank"
            rel="noopener noreferrer"
            className="break-words underline decoration-1 underline-offset-2"
            style={{ color: chatStyle.accent }}
            onClick={(event) => {
                // The page never navigates: the link opens outside the app (§4 rule 7).
                event.preventDefault();
                actions.openLink(props.href);
            }}
        >
            {props.children}
        </a>
    );
}

/** A fenced or indented block: its language and Copy in a header, the code scrolling sideways. */
export function CodeBlock(props: { readonly code: string; readonly language: string | null }): ReactElement {
    const actions = useChatActions();
    // The renderer ends every block with a newline; it is not a line of code.
    const code = props.code.endsWith('\n') ? props.code.slice(0, -1) : props.code;
    return (
        <div className="my-[6px] overflow-hidden rounded-[10px] border last:mb-0" style={{ borderColor: chatStyle.blockBorder, background: chatStyle.blockFill }} data-chat-part="code-block">
            <div className="flex h-[30px] items-center justify-between border-b pr-[2px] pl-[11px]" style={{ borderColor: chatStyle.blockRule, color: chatStyle.dim, fontSize: chatFont(11.5) }}>
                <span className="truncate font-semibold" style={{ color: chatStyle.secondary }}>
                    {props.language ?? 'Code'}
                </span>
                <button
                    type="button"
                    className="-my-[7px] flex h-[44px] min-w-[44px] items-center justify-center gap-[4px] rounded-[6px] px-[8px]"
                    style={{ color: chatStyle.secondary, fontSize: chatFont(11.5) }}
                    aria-label={props.language === null ? 'Copy code' : `Copy ${props.language} code`}
                    onClick={() => actions.copyText(code)}
                >
                    <ChatGlyph name="copy" size={13} />
                    Copy
                </button>
            </div>
            <pre
                tabIndex={0}
                aria-label={props.language === null ? 'Code' : `${props.language} code`}
                className="m-0 overflow-x-auto px-[11px] py-[8px] whitespace-pre"
                style={{ ...CHAT_MONO_STYLE, fontSize: chatFont(12), lineHeight: 1.55, color: chatStyle.blockText, WebkitOverflowScrolling: 'touch' } as CSSProperties}
            >
                <code>{code}</code>
            </pre>
        </div>
    );
}

/**
 * The agent's prose (§5.2): full width, no bubble, 15/1.5. The HTML is parsed once per item; with
 * no `DOMParser` (never on a phone) the markdown source is shown as it was written, which is
 * always safe.
 */
export const AgentText = memo(function AgentText(props: { readonly markdown: string; readonly html: string }): ReactElement {
    const rebuilt = useMemo(() => (props.html === '' ? null : rebuildAgentHtml(props.html)), [props.html]);
    return (
        <div data-chat-part="agent-text" className="min-w-0 break-words" style={{ fontSize: chatFont(15), lineHeight: 1.5, color: chatStyle.text, overflowWrap: 'anywhere' }}>
            {rebuilt ?? <p className="m-0 whitespace-pre-wrap">{props.markdown}</p>}
        </div>
    );
});
