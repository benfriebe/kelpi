/**
 * The lab's pictures: invented paddock maps and a plan page, drawn as SVG and handed to the chat
 * as data URLs through `ChatActions.imageSource`, the way the daemon's image route will hand it
 * thumbnails (§3.4). Drawn after the mockups' own (`phase2/prototype/build.py`); nothing here is
 * a real screenshot.
 */

import type { ImageRef } from '@kelpi/core/transcript';

import { IMAGE_REFS } from '../fixtures';

const FONT = 'font-family="-apple-system,system-ui,sans-serif"';

function label(x: number, y: number, text: string, colour: string): string {
    const width = 12 + text.length * 6.2;
    return `<g><rect x="${String(x)}" y="${String(y)}" rx="4" width="${String(width)}" height="17" fill="#fffdf4" stroke="${colour}" stroke-width="1"/><text x="${String(x + 6)}" y="${String(y + 12.5)}" font-size="10.5" ${FONT} font-weight="600" fill="${colour}">${text}</text></g>`;
}

function paddockMap(labels: readonly [number, number, string, string][], id: string): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">
<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b9cf8f"/><stop offset="1" stop-color="#8fae6a"/></linearGradient></defs>
<rect width="320" height="240" fill="url(#${id})"/>
<rect width="320" height="26" fill="#f4f4f0"/><circle cx="12" cy="13" r="3.5" fill="#d0d0cc"/><circle cx="23" cy="13" r="3.5" fill="#d0d0cc"/>
<text x="40" y="17" font-size="10.5" ${FONT} font-weight="700" fill="#2c3a2c">Paddock map</text>
<text x="250" y="17" font-size="9.5" ${FONT} fill="#6b746b">localhost:5180</text>
<path d="M20 40 L150 34 L160 120 L30 130 Z" fill="#a7c47c" stroke="#5f7a43" stroke-width="1.5"/>
<path d="M160 40 L300 46 L292 140 L168 128 Z" fill="#9cbb72" stroke="#5f7a43" stroke-width="1.5"/>
<path d="M30 138 L160 128 L170 226 L24 230 Z" fill="#c9c58b" stroke="#7d7445" stroke-width="1.5"/>
<path d="M170 136 L292 148 L300 228 L176 226 Z" fill="#d8cf98" stroke="#7d7445" stroke-width="1.5"/>
<path d="M150 34 C170 90 140 160 176 226" fill="none" stroke="#6fa3c7" stroke-width="4" opacity=".8"/>
${labels.map(([x, y, text, colour]) => label(x, y, text, colour)).join('')}
</svg>`;
}

function planPage(): string {
    const rows = [
        ['North', 'Mob A', '12 d'],
        ['Creek', 'Mob B', '8 d'],
        ['Hill', 'Mob A', '3 d'],
        ['Gate', 'Mob C', '0 d'],
        ['River', 'Mob B', '9 d']
    ];
    const body = rows
        .map(
            ([paddock, mob, days], index) =>
                `<rect x="16" y="${String(70 + index * 26)}" width="288" height="20" rx="3" fill="${index % 2 === 0 ? '#ffffff' : '#f0f2ee'}"/>` +
                `<text x="24" y="${String(84 + index * 26)}" font-size="10" ${FONT} fill="#334">${paddock ?? ''}</text>` +
                `<text x="150" y="${String(84 + index * 26)}" font-size="10" ${FONT} fill="#556">${mob ?? ''}</text>` +
                `<text x="250" y="${String(84 + index * 26)}" font-size="10" ${FONT} fill="#556">${days ?? ''}</text>`
        )
        .join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220" viewBox="0 0 320 220">
<rect width="320" height="220" fill="#fafaf7"/>
<rect width="320" height="26" fill="#eceee8"/><text x="14" y="17" font-size="10.5" ${FONT} font-weight="700" fill="#2c3a2c">Rotation plan</text>
<rect x="226" y="36" width="78" height="24" rx="6" fill="#2f6b45"/><text x="238" y="52" font-size="10.5" ${FONT} font-weight="700" fill="#fff">Export CSV</text>
<text x="16" y="53" font-size="13" ${FONT} font-weight="700" fill="#222">Week of 15 Dec</text>
${body}
</svg>`;
}

function gateSketch(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320" viewBox="0 0 240 320">
<rect width="240" height="320" fill="#f6f3ea"/>
<path d="M30 60 L210 50 L220 270 L24 280 Z" fill="#e4dcb8" stroke="#7d7445" stroke-width="2"/>
<path d="M110 280 L130 280" stroke="#6b4f2a" stroke-width="6"/>
<text x="70" y="170" font-size="18" ${FONT} font-weight="700" fill="#5a4a2a">Gate · resting</text>
</svg>`;
}

function riverPhoto(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bcd6ea"/><stop offset="1" stop-color="#e8f0e4"/></linearGradient></defs>
<rect width="320" height="180" fill="url(#sky)"/>
<path d="M0 110 C80 90 160 120 320 100 L320 180 L0 180 Z" fill="#8fae6a"/>
<path d="M40 180 C90 140 150 130 210 120 C250 114 290 112 320 112 L320 128 C280 130 240 136 210 144 C160 156 110 170 90 180 Z" fill="#6fa3c7"/>
</svg>`;
}

function gatePhoto(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300">
<rect width="300" height="300" fill="#d9d2b6"/>
<path d="M30 200 H270 M30 170 H270 M30 140 H270" stroke="#6b4f2a" stroke-width="8"/>
<path d="M40 120 V230 M260 120 V230" stroke="#4a3a22" stroke-width="10"/>
</svg>`;
}

function dataURL(svg: string): string {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const SOURCES: Readonly<Record<string, string>> = {
    [IMAGE_REFS.overlap]: dataURL(
        paddockMap(
            [
                [70, 92, 'North · 12 d', '#1d3b2a'],
                [96, 100, 'Creek · 8 d', '#1d3b2a'],
                [120, 108, 'Hill · 3 d', '#7a2f2a'],
                [205, 150, 'Gate · 0 d', '#7a2f2a']
            ],
            'ga'
        )
    ),
    [IMAGE_REFS.fixed]: dataURL(
        paddockMap(
            [
                [48, 78, 'North · 12 d', '#1d3b2a'],
                [176, 104, 'Creek · 8 d', '#1d3b2a'],
                [70, 168, 'Hill · 3 d', '#7a2f2a'],
                [196, 182, 'Gate · 0 d', '#7a2f2a']
            ],
            'gb'
        )
    ),
    [IMAGE_REFS.planPage]: dataURL(planPage()),
    [IMAGE_REFS.gateSketch]: dataURL(gateSketch()),
    [IMAGE_REFS.riverPhoto]: dataURL(riverPhoto()),
    [IMAGE_REFS.unknownSize]: dataURL(gatePhoto())
};

/** The lab's `ChatActions.imageSource`. */
export function labImageSource(image: ImageRef): string | null {
    return SOURCES[image.ref] ?? null;
}
