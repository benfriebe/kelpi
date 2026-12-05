import { describe, expect, it } from 'vitest';

import {
    DEFAULT_MARKDOWN_FONT_SIZE,
    FRONT_MATTER_BYTE_LIMIT,
    autolinkText,
    extractFrontMatter,
    fileLoadErrorMarkdown,
    markdownStylesheet,
    renderFrontMatter,
    renderMarkdownBody,
    renderChatMarkdown,
    renderMarkdownDocument,
    renderReleaseNotes
} from './markdown.js';

// ---------------------------------------------------------------------------
// Front matter (§3.5)
// ---------------------------------------------------------------------------

describe('extractFrontMatter', () => {
    it('splits a fenced block from the body', () => {
        const result = extractFrontMatter('---\ntitle: x\n---\n# Head\n');
        expect(result.yaml).toBe('title: x');
        expect(result.body).toBe('# Head\n');
    });

    it('accepts a `...` closing fence and trailing spaces on both fences', () => {
        const result = extractFrontMatter('---  \na: 1\n...\t\nbody\n');
        expect(result.yaml).toBe('a: 1');
        expect(result.body).toBe('body\n');
    });

    it('strips a leading BOM before checking the opening fence', () => {
        const result = extractFrontMatter('﻿---\na: 1\n---\nbody');
        expect(result.yaml).toBe('a: 1');
        expect(result.body).toBe('body');
    });

    it('keeps the ORIGINAL string (BOM included) as the body when there is no front matter', () => {
        const source = '﻿# Head';
        expect(extractFrontMatter(source)).toEqual({ yaml: null, body: source });
    });

    it('handles CRLF and CR line terminators', () => {
        expect(extractFrontMatter('---\r\na: 1\r\n---\r\nbody').yaml).toBe('a: 1');
        expect(extractFrontMatter('---\ra: 1\r---\rbody').yaml).toBe('a: 1');
        expect(extractFrontMatter('---\r\na: 1\r\n---\r\nbody').body).toBe('body');
    });

    it('never matches an indented fence', () => {
        const source = ' ---\na: 1\n---\nbody';
        expect(extractFrontMatter(source)).toEqual({ yaml: null, body: source });
    });

    it('requires `---` (not `...`) to OPEN', () => {
        const source = '...\na: 1\n---\nbody';
        expect(extractFrontMatter(source).yaml).toBeNull();
    });

    it('treats EOF without a closing fence as no front matter', () => {
        const source = '---\na: 1\n';
        expect(extractFrontMatter(source)).toEqual({ yaml: null, body: source });
    });

    it('yields an empty yaml string and a fence-free body for `---\\n---`', () => {
        const result = extractFrontMatter('---\n---\nbody');
        expect(result.yaml).toBe('');
        expect(result.body).toBe('body');
    });

    it('yields an empty body when the closing fence is the last line', () => {
        expect(extractFrontMatter('---\na: 1\n---\n').body).toBe('');
        expect(extractFrontMatter('---\na: 1\n---').body).toBe('');
    });

    it('bails past the 64 KiB scan guard and treats everything as markdown', () => {
        const filler = `${'x'.repeat(1023)}\n`.repeat(Math.ceil(FRONT_MATTER_BYTE_LIMIT / 1024) + 1);
        const source = `---\n${filler}---\nbody`;
        expect(extractFrontMatter(source)).toEqual({ yaml: null, body: source });
    });

    it('counts UTF-8 BYTES, not characters, toward the guard', () => {
        // Just under the limit in bytes → still extracted.
        const line = `${'é'.repeat(500)}\n`; // 1000 bytes + newline
        const filler = line.repeat(60); // ~60 KiB
        const result = extractFrontMatter(`---\n${filler}---\nbody`);
        expect(result.yaml).not.toBeNull();
        expect(result.body).toBe('body');
    });
});

// ---------------------------------------------------------------------------
// Front-matter rendering (§3.6)
// ---------------------------------------------------------------------------

describe('renderFrontMatter', () => {
    it('renders nothing for blank yaml or an empty mapping', () => {
        expect(renderFrontMatter('')).toBe('');
        expect(renderFrontMatter('   \n')).toBe('');
        expect(renderFrontMatter('{}')).toBe('');
    });

    it('emits the documented two-column table in document order', () => {
        expect(renderFrontMatter('title: Hello\nauthor: Ben')).toBe(
            '<table class="frontmatter">\n' +
                '<tbody>\n' +
                '<tr><th scope="row">title</th><td>Hello</td></tr>\n' +
                '<tr><th scope="row">author</th><td>Ben</td></tr>\n' +
                '</tbody>\n' +
                '</table>\n'
        );
    });

    it('joins an all-single-line-scalar sequence with ", "', () => {
        expect(renderFrontMatter('tags:\n  - a\n  - b')).toContain('<td>a, b</td>');
    });

    // §L41: `MarkdownFrontMatter.swift:123-133` runs `allSatisfy`, which is vacuously true for an
    // empty sequence, so the Swift comma-joins nothing and leaves the cell blank. `tags: []` must
    // NOT fall through to the nested-pre branch and draw a `[]` block the shipped app never shows.
    it('leaves an EMPTY sequence as a blank cell, not a nested pre (§L41)', () => {
        const inline = renderFrontMatter('tags: []');
        expect(inline).toContain('<tr><th scope="row">tags</th><td></td></tr>');
        expect(inline).not.toContain('frontmatter-nested');

        const alongside = renderFrontMatter('tags: []\ntitle: Hello');
        expect(alongside).toContain('<tr><th scope="row">tags</th><td></td></tr>');
        expect(alongside).toContain('<tr><th scope="row">title</th><td>Hello</td></tr>');
        // A non-empty list is untouched by the same branch.
        expect(renderFrontMatter('tags:\n  - a')).toContain('<td>a</td>');
    });

    it('nests a mapping value in a frontmatter-nested pre', () => {
        const html = renderFrontMatter('nested:\n  x: 1\n  y: 2');
        expect(html).toContain('<td><pre class="frontmatter-nested">x: 1\ny: 2</pre></td>');
    });

    it('nests a multi-line scalar', () => {
        expect(renderFrontMatter('block: |\n  one\n  two')).toContain(
            '<pre class="frontmatter-nested">'
        );
    });

    it('renders an alias as its YAML source form', () => {
        expect(renderFrontMatter('a: &x 1\nb: *x')).toContain('<td>*x</td>');
    });

    it('escapes keys and values', () => {
        expect(renderFrontMatter('"a<b>": "x & \\"y\\""')).toContain(
            '<tr><th scope="row">a&lt;b&gt;</th><td>x &amp; &quot;y&quot;</td></tr>'
        );
    });

    it('falls back to an escaped raw block on malformed YAML', () => {
        const html = renderFrontMatter('a: [1, 2\nb: :');
        expect(html).toBe('<pre class="frontmatter-raw">a: [1, 2\nb: :</pre>\n');
    });

    it('falls back to a raw block when the root is not a mapping', () => {
        expect(renderFrontMatter('- a\n- b')).toBe(
            '<pre class="frontmatter-raw">- a\n- b</pre>\n'
        );
        expect(renderFrontMatter('just a string')).toBe(
            '<pre class="frontmatter-raw">just a string</pre>\n'
        );
    });
});

// ---------------------------------------------------------------------------
// Autolinking (§3.4)
// ---------------------------------------------------------------------------

describe('autolinkText', () => {
    it('links only scheme-prefixed runs', () => {
        expect(autolinkText('see https://example.com/a?b=1 now')).toBe(
            'see <a href="https://example.com/a?b=1">https://example.com/a?b=1</a> now'
        );
        expect(autolinkText('http://x.y and ftp://f.z and file:///tmp/a')).toBe(
            '<a href="http://x.y">http://x.y</a> and ' +
                '<a href="ftp://f.z">ftp://f.z</a> and ' +
                '<a href="file:///tmp/a">file:///tmp/a</a>'
        );
        expect(autolinkText('mail mailto:a@b.c')).toBe(
            'mail <a href="mailto:a@b.c">mailto:a@b.c</a>'
        );
    });

    it('leaves bare domains and bare emails alone (NOT GFM autolink semantics)', () => {
        expect(autolinkText('example.com and foo@example.com')).toBe(
            'example.com and foo@example.com'
        );
        expect(autolinkText('www.example.com')).toBe('www.example.com');
    });

    it('is case-insensitive on the scheme', () => {
        expect(autolinkText('HTTPS://EXAMPLE.COM')).toBe(
            '<a href="HTTPS://EXAMPLE.COM">HTTPS://EXAMPLE.COM</a>'
        );
    });

    it('escapes surrounding text and the URL itself', () => {
        expect(autolinkText('a & b https://x/?q=1&r=2')).toBe(
            'a &amp; b <a href="https://x/?q=1&amp;r=2">https://x/?q=1&amp;r=2</a>'
        );
    });

    it('drops trailing sentence punctuation and unbalanced brackets', () => {
        expect(autolinkText('see https://example.com.')).toBe(
            'see <a href="https://example.com">https://example.com</a>.'
        );
        expect(autolinkText('(https://example.com)')).toBe(
            '(<a href="https://example.com">https://example.com</a>)'
        );
        expect(autolinkText('https://en.wikipedia.org/wiki/A_(b)')).toBe(
            '<a href="https://en.wikipedia.org/wiki/A_(b)">https://en.wikipedia.org/wiki/A_(b)</a>'
        );
    });

    it('ends a link where the terminal does (url-end.ts)', () => {
        // The first unmatched closer ends it, so the next link is found on its own.
        expect(autolinkText('(https://a.com/x)(https://b.com/y)')).toBe(
            '(<a href="https://a.com/x">https://a.com/x</a>)(<a href="https://b.com/y">https://b.com/y</a>)'
        );
        // A `!` and a `?` in a query are the link's; a `?` that would open an empty query is not.
        expect(autolinkText('https://en.wikipedia.org/wiki/Yahoo!')).toBe(
            '<a href="https://en.wikipedia.org/wiki/Yahoo!">https://en.wikipedia.org/wiki/Yahoo!</a>'
        );
        expect(autolinkText('https://x.com/s?q=why?')).toBe('<a href="https://x.com/s?q=why?">https://x.com/s?q=why?</a>');
        expect(autolinkText('seen https://x.com/a?')).toBe('seen <a href="https://x.com/a">https://x.com/a</a>?');
        // Curly quotes, an em dash and full-width brackets are prose.
        expect(autolinkText('“https://x.com/a”')).toBe('“<a href="https://x.com/a">https://x.com/a</a>”');
        expect(autolinkText('https://x.com/a—see')).toBe('<a href="https://x.com/a">https://x.com/a</a>—see');
        expect(autolinkText('（https://x.com/a）')).toBe('（<a href="https://x.com/a">https://x.com/a</a>）');
    });
});

// ---------------------------------------------------------------------------
// Body emission (§3.3)
// ---------------------------------------------------------------------------

describe('renderMarkdownBody', () => {
    it('emits headings and paragraphs', () => {
        expect(renderMarkdownBody('# One\n\ntext\n')).toBe('<h1>One</h1>\n<p>text</p>\n');
        expect(renderMarkdownBody('### Three\n')).toBe('<h3>Three</h3>\n');
    });

    it('wraps code blocks with the copy button contract', () => {
        expect(renderMarkdownBody('```js\nconst x = 1;\n```\n')).toBe(
            '<div class="code-block"><pre><code class="language-js">const x = 1;\n</code></pre>' +
                '<button class="code-copy-btn" type="button" aria-label="Copy code"></button></div>\n'
        );
    });

    it('omits the language class when the fence has no info string', () => {
        expect(renderMarkdownBody('```\nplain\n```\n')).toContain('<pre><code>plain\n</code></pre>');
    });

    it('escapes code contents and the language', () => {
        const html = renderMarkdownBody('```a<b>\n<script>&\n```\n');
        expect(html).toContain('class="language-a&lt;b&gt;"');
        expect(html).toContain('&lt;script&gt;&amp;');
    });

    it('renders task-list items with a disabled checkbox', () => {
        expect(renderMarkdownBody('- [ ] todo\n- [x] done\n')).toBe(
            '<ul>\n' +
                '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> <p>todo</p>\n</li>\n' +
                '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked disabled> <p>done</p>\n</li>\n' +
                '</ul>\n'
        );
    });

    it('leaves a non-task list item plain', () => {
        expect(renderMarkdownBody('- plain\n')).toBe('<ul>\n<li><p>plain</p>\n</li>\n</ul>\n');
    });

    it('emits an ordered list start only when it is not 1', () => {
        expect(renderMarkdownBody('1. a\n')).toContain('<ol>\n');
        expect(renderMarkdownBody('3. a\n')).toContain('<ol start="3">\n');
    });

    it('emits GFM tables with th/td and no alignment attributes', () => {
        expect(renderMarkdownBody('| a | b |\n|:--|--:|\n| 1 | 2 |\n')).toBe(
            '<table>\n<thead>\n<tr><th>a</th><th>b</th></tr>\n</thead>\n' +
                '<tbody>\n<tr><td>1</td><td>2</td></tr>\n</tbody>\n</table>\n'
        );
    });

    it('renders strikethrough as <del> and inline code escaped', () => {
        expect(renderMarkdownBody('~~gone~~ and `a<b>`\n')).toBe(
            '<p><del>gone</del> and <code>a&lt;b&gt;</code></p>\n'
        );
    });

    it('passes raw HTML through unescaped', () => {
        expect(renderMarkdownBody('<div class="x">raw & wild</div>\n')).toBe(
            '<div class="x">raw & wild</div>\n'
        );
        expect(renderMarkdownBody('text <b>bold</b>\n')).toBe('<p>text <b>bold</b></p>\n');
    });

    it('suppresses autolinking inside links and image alt text', () => {
        expect(renderMarkdownBody('[https://example.com](https://other.example)\n')).toBe(
            '<p><a href="https://other.example">https://example.com</a></p>\n'
        );
        expect(renderMarkdownBody('![https://example.com](a.png)\n')).toBe(
            '<p><img src="a.png" alt="https://example.com"></p>\n'
        );
    });

    it('autolinks plain text nodes', () => {
        expect(renderMarkdownBody('go to https://example.com now\n')).toBe(
            '<p>go to <a href="https://example.com">https://example.com</a> now</p>\n'
        );
    });

    it('renders images with an optional title and a missing link destination as href=""', () => {
        expect(renderMarkdownBody('![a](b.png "t")\n')).toBe(
            '<p><img src="b.png" alt="a" title="t"></p>\n'
        );
        expect(renderMarkdownBody('[text]()\n')).toBe('<p><a href="">text</a></p>\n');
    });

    it('renders blockquotes, rules and breaks', () => {
        expect(renderMarkdownBody('> quoted\n')).toBe(
            '<blockquote>\n<p>quoted</p>\n</blockquote>\n'
        );
        expect(renderMarkdownBody('---\n')).toBe('<hr>\n');
        expect(renderMarkdownBody('a\nb\n')).toBe('<p>a\nb</p>\n');
        expect(renderMarkdownBody('a  \nb\n')).toBe('<p>a<br>\nb</p>\n');
    });

    it('escapes text nodes', () => {
        expect(renderMarkdownBody('a < b & "c"\n')).toBe('<p>a &lt; b &amp; &quot;c&quot;</p>\n');
    });
});

// ---------------------------------------------------------------------------
// Document wrapper (§3.7, §3.9)
// ---------------------------------------------------------------------------

describe('renderMarkdownDocument', () => {
    it('picks the dark class from the background luminance', () => {
        expect(renderMarkdownDocument('x', { backgroundColor: '#000000' })).toContain(
            '<html class="dark">'
        );
        expect(renderMarkdownDocument('x', { backgroundColor: '#FFFFFF' })).toContain(
            '<html class="light">'
        );
        // 0.299r + 0.587g + 0.114b: pure blue is dark, pure green is light.
        expect(renderMarkdownDocument('x', { backgroundColor: '#0000FF' })).toContain(
            '<html class="dark">'
        );
        expect(renderMarkdownDocument('x', { backgroundColor: '#00FF00' })).toContain(
            '<html class="light">'
        );
    });

    it('defaults to the daemon background (dark) when none is configured', () => {
        expect(renderMarkdownDocument('x')).toContain('<html class="dark">');
    });

    it('wraps front matter + body in #content', () => {
        const html = renderMarkdownDocument('---\na: 1\n---\n# H\n');
        expect(html).toContain('<div id="content">\n<table class="frontmatter">');
        expect(html).toContain('<h1>H</h1>\n</div>\n');
        expect(html.startsWith('<!DOCTYPE html>\n')).toBe(true);
        expect(html).toContain('<meta charset="utf-8">');
        expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    });

    it('emits a base href for relative assets when asked', () => {
        expect(renderMarkdownDocument('x', { baseHref: '/pane-assets/ID/' })).toContain(
            '<base href="/pane-assets/ID/">'
        );
        expect(renderMarkdownDocument('x')).not.toContain('<base');
    });

    it('substitutes the base font size and the code size (BASE - 1, floor 6)', () => {
        expect(markdownStylesheet(DEFAULT_MARKDOWN_FONT_SIZE)).toContain('font-size: 14px;');
        expect(markdownStylesheet(14)).toContain('font-size: 13px;');
        expect(markdownStylesheet(6)).toContain('font-size: 6px;');
        expect(renderMarkdownDocument('x', { baseFontSize: 20 })).toContain('font-size: 20px;');
    });

    it('carries the class names the client JS and CSS depend on', () => {
        const style = markdownStylesheet(14);
        for (const selector of [
            '.code-block',
            '.code-copy-btn',
            '.code-copy-btn.copied',
            'li.task-list-item',
            'input.task-list-item-checkbox',
            'table.frontmatter',
            'pre.frontmatter-raw',
            'pre.frontmatter-nested',
            'background-color: transparent;'
        ]) {
            expect(style).toContain(selector);
        }
    });
});

/**
 * SPACING-REVIEW S42 — **owner-directed divergence**, and the only one in this stylesheet.
 *
 * `MarkdownHTMLRenderer.swift:300` is a flat `padding: 20px 28px` and the port transcribed it
 * byte for byte, so the row is parity rather than drift. It is also the wrong metric for a
 * multiplexer: measured live, a 130.75 px pane gives the document a 123 px client width, so
 * 28 + 28 leaves a **67 px** text column — four or five characters a line, 35 inside a fenced
 * block, where a 529 px pane gets a comfortable 465. The clamp is identical to the Swift above
 * ~470 px of pane (28 is its ceiling, and 6% has reached it by then) and gives the column back
 * in a narrow split; the 20 px vertical is untouched.
 *
 * This test exists so that a later parity sweep re-reporting `20px 28px` fails here first.
 */
describe('markdownStylesheet — the document inset (S42, owner-directed)', () => {
    it('clamps the SIDE padding between 12 px and the Swift’s 28', () => {
        expect(markdownStylesheet(14)).toContain('padding: 20px clamp(12px, 6%, 28px);');
        expect(markdownStylesheet(14)).not.toContain('padding: 20px 28px;');
    });

    it('leaves the rest of the body rule exactly where §3.9 put it', () => {
        const sheet = markdownStylesheet(16);
        expect(sheet).toContain('font-size: 16px;');
        expect(sheet).toContain('line-height: 1.6;');
        expect(sheet).toContain('margin: 0;');
        expect(sheet).toContain('background-color: transparent;');
    });
});

/**
 * SPACING-REVIEW S51 — **owner-directed divergence**, the second (and last) in this stylesheet.
 *
 * `MarkdownHTMLRenderer.swift:444-452` pads BOTH front-matter blocks `8px 10px` and the port
 * transcribed it byte for byte, so the row is parity rather than drift. Inside a cell that
 * already pads `6px 12px` (`:421-423`, transcribed above and untouched) that second box gave the
 * value column two left edges: measured live on three scalars and one single-key nested map, the
 * scalar rows were **33.16 px** tall with their values at **x 107.25** (cell 95.25 + 12) while
 * the nested row was **42.74 px — 9.58 px taller** with its text a further 10 px in at 117.25.
 *
 * With `padding: 0` the nested value sits in the cell's own box: one left edge at 107.25, and the
 * row height falls to 32.16 — a scalar row's own height less the 1 px `border-bottom` that
 * `tr:last-child` drops — because the `<th>`'s line box sets it, as it does on every other row.
 * A control run with the same nested map moved OFF the last row measured it at **33.16 px, a
 * scalar row exactly**, which is what settles the `tr:last-child` reading.
 *
 * The RAW block keeps the Swift's `8px 10px`: it is the malformed-YAML fallback, it stands
 * outside any cell, and the padding is what makes it read as a styled block.
 *
 * This test exists so that a later parity sweep restoring `8px 10px` on the nested block fails
 * here first.
 */
describe('markdownStylesheet — the front-matter nested block (S51, owner-directed)', () => {
    it('gives the nested block no padding of its own, so the cell’s 6/12 is the only box', () => {
        const sheet = markdownStylesheet(14);
        expect(sheet).toContain('pre.frontmatter-nested { padding: 0; }');
        // The shared rule must not hand it a padding again by the back door.
        expect(sheet).not.toContain('pre.frontmatter-raw, pre.frontmatter-nested {\n    margin: 0;\n    padding: 8px 10px;');
    });

    it('leaves the malformed-YAML raw block on the Swift’s 8/10 styled treatment', () => {
        const sheet = markdownStylesheet(14);
        expect(sheet).toContain(
            'pre.frontmatter-raw { padding: 8px 10px; border-left: 3px solid #d1d9e0; padding-left: 10px; margin: 0 0 1.5em; }'
        );
        expect(sheet).toContain('.dark pre.frontmatter-raw { border-left-color: #3d444d; }');
    });

    it('keeps the cell padding the Swift’s — S51 moves the block, not the table', () => {
        const sheet = markdownStylesheet(14);
        expect(sheet).toContain('padding: 6px 12px;');
    });

    it('still shares everything the two blocks are meant to share', () => {
        const sheet = markdownStylesheet(14);
        expect(sheet).toContain(
            'pre.frontmatter-raw, pre.frontmatter-nested {\n    margin: 0;\n    background: transparent;\n    border: none;\n    font-size: 0.85em;\n    white-space: pre-wrap;\n}'
        );
    });
});

describe('fileLoadErrorMarkdown', () => {
    it('renders a read failure as a markdown blockquote (§3.11)', () => {
        const html = renderMarkdownBody(fileLoadErrorMarkdown('/tmp/x.md', 'ENOENT'));
        expect(html).toContain('<blockquote>');
        expect(html).toContain('Failed to load file: /tmp/x.md');
        expect(html).toContain('ENOENT');
    });
});

describe('renderReleaseNotes (#286: release notes drawn in the app page)', () => {
    it('renders headings, lists, emphasis, code and http links like a markdown pane', () => {
        const html = renderReleaseNotes(
            '## What changed\n\n- **Faster** restarts\n- `kelpi update`\n\n```sh\nkelpi --version\n```\n\nSee [the release](https://github.com/o/r/releases/tag/v0.2.3) or https://kelpi.dev.'
        );
        expect(html).toContain('<h2>What changed</h2>');
        expect(html).toContain('<strong>Faster</strong>');
        expect(html).toContain('<code>kelpi update</code>');
        expect(html).toContain('<pre><code class="language-sh">kelpi --version\n</code></pre>');
        expect(html).toContain('<a href="https://github.com/o/r/releases/tag/v0.2.3">the release</a>');
        expect(html).toContain('<a href="https://kelpi.dev">https://kelpi.dev</a>');
        // The preview's copy button needs the preview's script, which the app page does not have.
        expect(html).not.toContain('code-copy-btn');
    });

    it('escapes raw HTML, block and inline, instead of passing it through', () => {
        const html = renderReleaseNotes('<div onclick="x()">block</div>\n\nInline <b>bold</b> and <script>alert(1)</script>.');
        expect(html).not.toMatch(/<(div|b|script)[\s>]/);
        expect(html).toContain('&lt;div onclick=&quot;x()&quot;&gt;block&lt;/div&gt;');
        expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;');
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    it('turns images into their alt text, so a note loads nothing', () => {
        const html = renderReleaseNotes('![the new sheet](https://example.com/sheet.png)');
        expect(html).not.toContain('<img');
        expect(html).not.toContain('example.com');
        expect(html).toContain('the new sheet');
    });

    it('keeps only http(s) links; any other scheme, mailto included, keeps its text and loses the anchor', () => {
        const html = renderReleaseNotes('[chat](slack://open) [mail](mailto:team@kelpi.dev) [js](javascript:alert(1)) ftp://files.example/x mailto:a@b.c');
        expect(html).toContain('chat');
        expect(html).not.toContain('slack:');
        expect(html).toContain('mail');
        expect(html).not.toContain('href="mailto:');
        expect(html).not.toContain('href="javascript:');
        expect(html).not.toContain('href="ftp:');
    });

    it('leaves the markdown panes\' own rendering alone', () => {
        expect(renderMarkdownBody('Inline <b>bold</b>')).toContain('<b>bold</b>');
        expect(renderMarkdownBody('```\nx\n```')).toContain('code-copy-btn');
    });
});

describe('renderChatMarkdown (phone Chat: an agent reply in the app page, CHAT-VIEW.md §5.2)', () => {
    it("is the release notes' rendering: raw HTML escaped, http(s) links only, no copy button", () => {
        const html = renderChatMarkdown('## Done\n\n<img src=x onerror=alert(1)> and <script>x()</script>\n\n```ts\nconst a = 1;\n```\n\n[js](javascript:alert(1)) [site](https://example.org)');
        expect(html).toContain('<h2>Done</h2>');
        expect(html).not.toMatch(/<(img|script)[\s>]/);
        expect(html).toContain('&lt;script&gt;');
        expect(html).not.toContain('href="javascript:');
        expect(html).toContain('<a href="https://example.org">site</a>');
        expect(html).toContain('<pre><code class="language-ts">');
        expect(html).not.toContain('code-copy-btn');
    });

    it('turns a markdown image into a link to it, never an <img>, and never inside another link', () => {
        expect(renderChatMarkdown('![the map](https://example.org/map.png)')).toContain('<a href="https://example.org/map.png">the map</a>');
        expect(renderChatMarkdown('![](https://example.org/map.png)')).toContain('<a href="https://example.org/map.png">https://example.org/map.png</a>');
        const local = renderChatMarkdown('![secret](file:///etc/passwd) ![rel](docs/a.png)');
        expect(local).not.toContain('<a');
        expect(local).toContain('secret');
        const nested = renderChatMarkdown('[![badge](https://example.org/b.png)](https://example.org)');
        expect(nested.match(/<a /g)).toHaveLength(1);
        for (const html of [local, nested]) expect(html).not.toContain('<img');
    });
});
