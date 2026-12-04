import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatActionsProvider } from './actions';
import { MARKDOWN_EDGES_HTML, MARKDOWN_EDGES_MD } from './fixtures';
import { AgentText } from './markdown';

afterEach(cleanup);

function draw(html: string, markdown = '', actions: Parameters<typeof ChatActionsProvider>[0]['actions'] = undefined) {
    return render(
        <ChatActionsProvider actions={actions}>
            <AgentText markdown={markdown} html={html} />
        </ChatActionsProvider>
    );
}

describe('the agent\'s text (§5.2, §4 rule 7)', () => {
    it('draws the contract\'s elements as themselves', () => {
        const view = draw(MARKDOWN_EDGES_HTML, MARKDOWN_EDGES_MD);
        const root = view.container;
        expect(root.querySelector('h2')?.textContent).toBe('What changed');
        expect(root.querySelectorAll('ol > li')).toHaveLength(2);
        expect(root.querySelector('del')?.textContent).toBe('old constant');
        expect(root.querySelector('strong')?.textContent).toBe('area');
        expect(root.querySelector('blockquote')?.textContent).toContain('source of truth');
        expect(root.querySelectorAll('table th')).toHaveLength(4);
        expect(root.querySelectorAll('table td')).toHaveLength(8);
    });

    it('never lets a tag, an attribute or a handler through that the contract does not have', () => {
        const hostile = [
            '<p onclick="alert(1)" style="color:red" class="x" id="y">hello</p>',
            '<script>alert(2)</script>',
            '<style>body{display:none}</style>',
            '<iframe src="https://example.com"></iframe>',
            '<img src="x" onerror="alert(3)">',
            '<a href="javascript:alert(4)">click</a>',
            '<a href="file:///etc/passwd">file</a>',
            '<div><span data-x="1">inner</span></div>',
            '<svg><script>alert(5)</script></svg>',
            '<form action="https://example.com"><input name="q"></form>'
        ].join('\n');
        const view = draw(hostile);
        const root = view.container;
        expect(root.querySelector('script, style, iframe, svg, form, span[data-x], [onclick], [onerror], #y')).toBeNull();
        expect(root.innerHTML).not.toContain('alert(');
        expect(root.innerHTML).not.toContain('javascript:');
        expect(root.querySelector('p')?.getAttribute('style')).toBeNull();
        expect(root.querySelector('p')?.textContent).toBe('hello');
        // Links that are not http(s) or mailto keep their words and lose their anchor.
        expect(root.querySelector('a')).toBeNull();
        expect(root.textContent).toContain('click');
        expect(root.textContent).toContain('inner');
    });

    it('shows escaped raw HTML as the text it is', () => {
        const view = draw('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
        expect(view.container.querySelector('script')).toBeNull();
        expect(view.container.textContent).toBe('<script>alert(1)</script>');
    });

    it('opens a link outside the app, and never navigates the page', () => {
        const openLink = vi.fn();
        const view = draw('<p><a href="https://example.com/guide">the guide</a></p>', '', { openLink });
        const link = view.getByRole('link', { name: 'the guide' });
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
        const event = new MouseEvent('click', { bubbles: true, cancelable: true });
        link.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(openLink).toHaveBeenCalledWith('https://example.com/guide');
    });

    it('never fetches an image: it becomes a link to it, or its words', () => {
        const view = draw('<p><img src="https://example.com/gate.png" alt="the gate"> and <img src="./local.png" alt="a sketch"> and <img src="https://example.com/x.png" alt=""></p>');
        expect(view.container.querySelector('img')).toBeNull();
        expect(view.getByRole('link', { name: 'Image: the gate' }).getAttribute('href')).toBe('https://example.com/gate.png');
        expect(view.container.textContent).toContain('Image: a sketch');
        expect(view.queryByRole('link', { name: 'Image: a sketch' })).toBeNull();
        expect(view.getByRole('link', { name: 'Image: no description' })).toBeTruthy();
    });

    it('draws a code block in the terminal font with its language and a Copy, scrolling sideways', () => {
        const copyText = vi.fn();
        const view = draw(MARKDOWN_EDGES_HTML, '', { copyText });
        const block = view.container.querySelector('[data-chat-part="code-block"]');
        expect(block?.textContent).toContain('js');
        const pre = block?.querySelector('pre');
        expect(pre?.className).toContain('overflow-x-auto');
        expect(pre?.className).toContain('whitespace-pre');
        expect(pre?.getAttribute('tabindex')).toBe('0');
        // The renderer's own copy button is dropped for the chat's.
        expect(view.container.querySelector('.code-copy-btn')).toBeNull();
        fireEvent.click(view.getByRole('button', { name: 'Copy js code' }));
        expect(copyText).toHaveBeenCalledWith('export const RESIDUAL_KG_DM_PER_HA = 1500; // a long line that scrolls sideways rather than wrapping the code');
    });

    it('draws a code block with no language, and a bare pre', () => {
        const view = draw('<pre><code>plain\n</code></pre>');
        expect(view.getByRole('button', { name: 'Copy code' })).toBeTruthy();
        expect(view.container.querySelector('pre')?.textContent).toBe('plain');
    });

    it('puts a table in its own sideways-scrolling region', () => {
        const view = draw(MARKDOWN_EDGES_HTML);
        const region = view.getByRole('region', { name: 'Table' });
        expect(region.className).toContain('overflow-x-auto');
        expect(region.querySelector('table')).toBeTruthy();
    });

    it('draws a task list as marks with words, never as controls', () => {
        const view = draw(MARKDOWN_EDGES_HTML);
        expect(view.container.querySelector('input')).toBeNull();
        expect(view.container.textContent).toContain('Done:');
        expect(view.container.textContent).toContain('To do:');
    });

    it('keeps an ordered list\'s start and drops every other attribute', () => {
        const view = draw('<ol start="3" class="x"><li>three</li></ol>');
        const list = view.container.querySelector('ol');
        expect(list?.getAttribute('start')).toBe('3');
        expect(list?.className).not.toContain('x ');
    });

    it('shows the markdown source when there is no HTML', () => {
        const view = draw('', '**raw** text');
        expect(view.container.textContent).toBe('**raw** text');
    });

    it('draws an empty reply as nothing, without failing', () => {
        const view = draw('<p></p>');
        expect(view.container.textContent).toBe('');
    });
});
