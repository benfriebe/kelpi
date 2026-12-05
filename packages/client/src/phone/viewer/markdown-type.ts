/**
 * The markdown preview's type in the phone's file viewer (mockup `05-file-viewer`, its `.viewer`
 * rules in `phase2/prototype/chat.css`), laid over the daemon's stylesheet.
 *
 * The daemon renders one document for every client, at the desktop preview's sizes: 14 px body
 * text, a 28 px h1 with a rule under it, 20 px by up to 28 px of padding. On a phone that reads a
 * size too large, and the mockup set it in the phone kit's own scale instead: the chat's 15 px
 * text (`chat/style.ts`, `CHAT_TEXT_PX`), a 22 px title with no rule, 17 px section heads with
 * one, 13.5 px tables, 13 px code, 16 px by 18 px of padding.
 *
 * This is client CSS for the preview's sandboxed frame (`MarkdownPane`'s `documentStyle`, placed
 * after the daemon's sheet by `prepareContentDocument`), so the desktop's preview, which passes
 * none, is untouched, and so is the daemon's HTML. Only type and spacing change here: the colours
 * stay the daemon's, which follow the document's light or dark verdict (the frame is a separate
 * origin, so the chrome's variables cannot reach into it). The selectors are the daemon's own
 * (`daemon/src/content/markdown.ts`, `markdownStylesheet`), one for one, plus `li > p`: the daemon
 * wraps even a tight list item's words in a `<p>`, whose margin would open the list up.
 */

/** The body text size: the chat's agent text (15 px). */
export const PHONE_MARKDOWN_TEXT_PX = 15;

export const PHONE_MARKDOWN_STYLE = `
body { font-size: ${String(PHONE_MARKDOWN_TEXT_PX)}px; line-height: 1.55; padding: 16px 18px 28px; -webkit-text-size-adjust: 100%; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; }
h1 { font-size: 22px; font-weight: 700; margin: 22px 0 10px; padding-bottom: 0; border-bottom: none; }
h2 { font-size: 17px; font-weight: 650; margin: 18px 0 8px; padding-bottom: 5px; }
h3 { font-size: 15.5px; font-weight: 650; margin: 16px 0 6px; }
h4, h5, h6 { font-size: 15px; margin: 14px 0 6px; }
#content > :first-child { margin-top: 2px; }
p { margin: 0 0 10px; }
ul, ol { padding-left: 20px; margin: 0 0 10px; }
li { margin: 2px 0; }
li > p { margin: 0 0 6px; }
li > p:last-child { margin-bottom: 0; }
li > ul, li > ol { margin: 2px 0 0; }
table { font-size: 13.5px; margin: 6px 0 12px; }
th, td { padding: 6px 8px; }
code { font-size: 13px; }
:not(pre) > code { padding: 0 4px; border-radius: 5px; }
pre { font-size: 12.5px; line-height: 1.55; padding: 10px 12px; border-radius: 10px; }
pre code { font-size: inherit; }
.code-block { margin: 10px 0; }
blockquote { padding: 0 12px; margin: 0 0 10px; }
hr { margin: 18px 0; }
table.frontmatter { font-size: 13px; margin: 0 0 14px; }
`;
