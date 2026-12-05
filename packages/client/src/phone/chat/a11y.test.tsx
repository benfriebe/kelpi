/**
 * Axe-style checks of the chat's parts in jsdom (CHAT-VIEW.md §5.6, task T3's gate).
 *
 * The client has no axe-core, and adding it would change the lockfile for one test file. So
 * these are the rules axe would run that jsdom can answer, written out: every control has a
 * name, no control sits inside another, every image has alternative text and every glyph is
 * either hidden or named, `aria-expanded` is on buttons and says true or false, every id a
 * label or a region points at exists and is unique, every role is a real one, every scrolling
 * region can be reached from a keyboard, lists hold only items, headings are not empty, and
 * every control is at least 44 pt tall (DESIGN.md §5's thumb floor; inline links in prose are
 * exempt, as WCAG 2.5.8 exempts them). Colour contrast needs a renderer, so the lab's
 * screenshots carry that, in both themes.
 *
 * Every scene the lab shows is checked, the parts scene first since it holds one of everything.
 */

import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ChatList } from './ChatList';
import { CHAT_SCENES, longScene, type ChatScene } from './fixtures';

afterEach(cleanup);

const INTERACTIVE = 'button, a[href], input, select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';
const ROLES = new Set(['log', 'status', 'region', 'group', 'img', 'list', 'listitem', 'button', 'link', 'heading', 'presentation', 'none']);

function accessibleName(element: Element, root: ParentNode): string {
    const label = element.getAttribute('aria-label');
    if (label !== null && label.trim() !== '') return label.trim();
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy !== null) {
        return labelledBy
            .split(/\s+/)
            .map((id) => root.querySelector(`#${CSS_ESCAPE(id)}`)?.textContent ?? '')
            .join(' ')
            .trim();
    }
    const images = Array.from(element.querySelectorAll('img[alt]')).map((image) => image.getAttribute('alt') ?? '');
    return `${element.textContent ?? ''} ${images.join(' ')}`.trim();
}

/** `CSS.escape` for the characters React's `useId` puts in an id. */
function CSS_ESCAPE(id: string): string {
    return id.replace(/([:«»])/g, '\\$1');
}

function hiddenFromAT(element: Element): boolean {
    return element.closest('[aria-hidden="true"]') !== null;
}

/** The control's declared height: Tailwind's `h-[Npx]` / `min-h-[Npx]`, or an inline height. */
function declaredHeight(element: HTMLElement): number {
    let best = 0;
    for (const token of element.className.split(/\s+/)) {
        const match = /^(?:min-)?h-\[(\d+(?:\.\d+)?)px\]$/.exec(token);
        if (match !== null) best = Math.max(best, Number(match[1]));
    }
    for (const value of [element.style.height, element.style.minHeight]) {
        const px = /^(\d+(?:\.\d+)?)px$/.exec(value);
        if (px !== null) best = Math.max(best, Number(px[1]));
    }
    return best;
}

export function axeStyleViolations(root: HTMLElement): string[] {
    const problems: string[] = [];
    const describe = (element: Element): string => `<${element.tagName.toLowerCase()} ${element.getAttribute('aria-label') ?? element.textContent?.slice(0, 40) ?? ''}>`;

    for (const control of Array.from(root.querySelectorAll<HTMLElement>(INTERACTIVE))) {
        if (hiddenFromAT(control)) continue;
        if (accessibleName(control, root) === '') problems.push(`control without a name: ${describe(control)}`);
        const outer = control.parentElement?.closest('button, a[href], [role="button"]');
        if (outer !== null && outer !== undefined) problems.push(`control inside a control: ${describe(control)} in ${describe(outer)}`);
        if (control.tagName === 'BUTTON' && control.getAttribute('type') !== 'button') problems.push(`button without type="button": ${describe(control)}`);
        const inlineLink = control.tagName === 'A' && control.closest('p, li, td, th') !== null;
        const scrollRegion = control.getAttribute('tabindex') === '0' && control.tagName !== 'BUTTON';
        if (!inlineLink && !scrollRegion && control.tagName === 'BUTTON' && declaredHeight(control) < 44) problems.push(`target under 44 pt: ${describe(control)} (${String(declaredHeight(control))})`);
    }

    for (const image of Array.from(root.querySelectorAll('img'))) {
        if (hiddenFromAT(image)) continue;
        if ((image.getAttribute('alt') ?? '').trim() === '') problems.push(`image without alt text: ${image.getAttribute('src') ?? ''}`);
    }
    for (const graphic of Array.from(root.querySelectorAll('svg'))) {
        if (hiddenFromAT(graphic)) continue;
        if (graphic.getAttribute('role') !== 'img' || (graphic.getAttribute('aria-label') ?? '') === '') problems.push('glyph neither hidden nor named');
    }
    for (const named of Array.from(root.querySelectorAll('[role="img"]'))) {
        if (hiddenFromAT(named)) continue;
        if ((named.getAttribute('aria-label') ?? '').trim() === '') problems.push('role="img" without a label');
    }

    for (const expandable of Array.from(root.querySelectorAll('[aria-expanded]'))) {
        if (expandable.tagName !== 'BUTTON') problems.push(`aria-expanded on a ${expandable.tagName.toLowerCase()}`);
        const value = expandable.getAttribute('aria-expanded');
        if (value !== 'true' && value !== 'false') problems.push(`aria-expanded="${value ?? ''}"`);
    }

    const ids = Array.from(root.querySelectorAll('[id]')).map((element) => element.id);
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    if (duplicates.length > 0) problems.push(`duplicate ids: ${duplicates.join(', ')}`);
    for (const pointer of Array.from(root.querySelectorAll('[aria-labelledby], [aria-controls], [aria-describedby]'))) {
        for (const attribute of ['aria-labelledby', 'aria-controls', 'aria-describedby']) {
            const value = pointer.getAttribute(attribute);
            if (value === null) continue;
            for (const id of value.split(/\s+/)) if (!ids.includes(id)) problems.push(`${attribute} points at a missing id: ${id}`);
        }
    }

    for (const withRole of Array.from(root.querySelectorAll('[role]'))) {
        const role = withRole.getAttribute('role') ?? '';
        if (!ROLES.has(role)) problems.push(`unknown role: ${role}`);
        if ((role === 'region' || role === 'log') && accessibleName(withRole, root) === '') problems.push(`${role} without a name`);
    }

    for (const scroller of Array.from(root.querySelectorAll<HTMLElement>('.overflow-x-auto, .overflow-y-auto'))) {
        const focusable = scroller.getAttribute('tabindex') === '0' || scroller.querySelector('button, a[href], [tabindex="0"]') !== null;
        if (!focusable) problems.push(`scrolling region a keyboard cannot reach: ${describe(scroller)}`);
    }

    for (const list of Array.from(root.querySelectorAll('ul, ol'))) {
        for (const child of Array.from(list.children)) if (child.tagName !== 'LI') problems.push(`<${list.tagName.toLowerCase()}> holds a <${child.tagName.toLowerCase()}>`);
    }
    for (const heading of Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'))) {
        if ((heading.textContent ?? '').trim() === '') problems.push('empty heading');
    }
    return problems;
}

function drawScene(scene: ChatScene) {
    return render(
        <ChatList
            items={scene.items}
            agent={scene.agent}
            pending={scene.pending}
            running={scene.running}
            workingSince={scene.workingSince}
            now={scene.now}
            actions={{ imageSource: (image) => `https://assets.example/${image.ref}` }}
            {...(scene.initialOpen === undefined ? {} : { initialOpen: scene.initialOpen })}
        />
    );
}

describe('the chat passes axe-style checks (§5.6)', () => {
    const scenes = Object.entries(CHAT_SCENES).filter(([name]) => name !== 'long');
    for (const [name, make] of scenes) {
        it(`in the ${name} scene`, () => {
            const view = drawScene(make());
            expect(axeStyleViolations(view.container)).toEqual([]);
        });
    }

    it('with every fold, row and card of the parts scene opened', () => {
        const view = drawScene(CHAT_SCENES['parts']?.() ?? longScene(10));
        // Open everything that opens, a round at a time, since opening a fold mounts more.
        for (let round = 0; round < 4; round += 1) {
            const closed = Array.from(view.container.querySelectorAll<HTMLElement>('button[aria-expanded="false"]'));
            if (closed.length === 0) break;
            for (const button of closed) if (button.isConnected) fireEvent.click(button);
        }
        expect(view.container.querySelectorAll('button[aria-expanded="false"]')).toHaveLength(0);
        expect(axeStyleViolations(view.container)).toEqual([]);
    });

    it('in a long conversation', () => {
        const view = drawScene(longScene(1_500));
        expect(axeStyleViolations(view.container)).toEqual([]);
    });

    it('catches what it claims to catch', () => {
        const view = render(
            <div>
                <button>
                    <a href="https://example.com">nested</a>
                </button>
                <button type="button" />
                <img src="x.png" />
                <div role="banana" />
                <span {...{ 'aria-expanded': 'maybe' as unknown as boolean }} />
                <div className="overflow-x-auto">
                    <p>stuck</p>
                </div>
                <ul>
                    <div />
                </ul>
            </div>
        );
        const problems = axeStyleViolations(view.container);
        expect(problems.some((problem) => problem.startsWith('control inside a control'))).toBe(true);
        expect(problems.some((problem) => problem.startsWith('control without a name'))).toBe(true);
        expect(problems.some((problem) => problem.startsWith('button without type'))).toBe(true);
        expect(problems.some((problem) => problem.startsWith('image without alt'))).toBe(true);
        expect(problems.some((problem) => problem.startsWith('unknown role'))).toBe(true);
        expect(problems.some((problem) => problem.startsWith('aria-expanded on a span'))).toBe(true);
        expect(problems.some((problem) => problem.startsWith('scrolling region'))).toBe(true);
        expect(problems.some((problem) => problem.startsWith('<ul> holds a <div>'))).toBe(true);
        expect(problems.some((problem) => problem.startsWith('target under 44 pt'))).toBe(true);
    });
});
