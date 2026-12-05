/**
 * The chat lab: the chat's parts rendering invented conversations at phone size, in a frame shaped
 * like the session screen Chat will be mounted in (CHAT-VIEW.md §5.1), so the owner and task T5
 * can see every part before it is wired to a daemon. DEV ONLY (`./index.html` says why it never
 * ships). It talks to no daemon at all: the items are `../fixtures.ts`'s.
 *
 * The address chooses what to show:
 *
 *   ?form=phone&chat-lab=01-claude-chat   a scene: 01-claude-chat, 02-image-inline,
 *                                         04-file-cards, 06-permission-tray, 08-codex-chat (the
 *                                         mockups'), parts (one of every part), long (5,000 items),
 *                                         read-turn (a turn that only read: its steps must look
 *                                         the same with its fold open or closed; it ends in its
 *                                         summary, which is no fold), read-turn-then (the same
 *                                         turn once a short one follows: its Worked toggle under
 *                                         its prompt)
 *   &theme=light | &theme=dark            the chrome preset (dark by default, as the mockups)
 *   &size=18                              the Chat text size in px (§5.6; 15 by default)
 *   &count=20000                          the long scene's length
 *
 * The header is the shell's own (`PhoneSessionHeader`) without the Chat and Terminal toggle T5
 * adds. Where the dock and the toolbar will be, the lab has its controls: the scene, the theme and
 * the text size. A tap that would leave the chat (a file, an image, "Show all") is logged to the
 * strip at the bottom rather than going anywhere.
 */

import { useMemo, useState, type ReactElement } from 'react';

import { ThemeProvider } from '../../../chrome/ThemeProvider';
import { tokens } from '../../../chrome/tokens';
import { PhoneSessionHeader } from '../../session/PhoneSessionHeader';
import { phoneStyle, phoneThemeVars } from '../../style';
import type { ChatActions } from '../actions';
import { ChatList } from '../ChatList';
import { CHAT_SCENES, longScene, type ChatScene } from '../fixtures';
import { labImageSource } from './images';

export interface ChatLabOptions {
    readonly scene: string;
    readonly theme: 'light' | 'dark';
    readonly size: number;
    readonly count: number;
}

export function chatLabOptions(search: string): ChatLabOptions {
    const params = new URLSearchParams(search);
    const scene = params.get('chat-lab') ?? '01-claude-chat';
    const size = Number(params.get('size') ?? '15');
    const count = Number(params.get('count') ?? '5000');
    return {
        scene: Object.hasOwn(CHAT_SCENES, scene) ? scene : '01-claude-chat',
        theme: params.get('theme') === 'light' ? 'light' : 'dark',
        size: Number.isFinite(size) && size >= 10 && size <= 30 ? size : 15,
        count: Number.isFinite(count) && count > 0 ? Math.min(50_000, Math.floor(count)) : 5000
    };
}

const SCENE_NAMES = Object.keys(CHAT_SCENES);

function sceneFor(options: ChatLabOptions): ChatScene {
    if (options.scene === 'long') return longScene(options.count);
    const make = CHAT_SCENES[options.scene] ?? CHAT_SCENES['01-claude-chat'];
    return (make as () => ChatScene)();
}

function navigate(patch: Partial<Record<'chat-lab' | 'theme' | 'size', string>>): void {
    const params = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(patch)) params.set(key, value);
    location.search = params.toString();
}

export function ChatLab(props: { readonly options: ChatLabOptions }): ReactElement {
    const { options } = props;
    const scene = useMemo(() => sceneFor(options), [options]);
    const [log, setLog] = useState('Taps that leave the chat are noted here.');
    const actions = useMemo<Partial<ChatActions>>(
        () => ({
            imageSource: (image) => labImageSource(image),
            onOpenImage: (image) => setLog(`Open the image viewer: ${image.source}`),
            onOpenFile: (file) => setLog(`Open the viewer for ${file.display}`),
            onShowAll: (item, part) => setLog(`transcript-item ${item.id} part ${part}`),
            onOpenSubagent: (item) => setLog(`Push the subagent's chat: ${item.subagent?.type ?? item.summary}`),
            onWatchTerminal: () => setLog('Switch to Terminal'),
            openLink: (href) => setLog(`Open outside the app: ${href}`)
        }),
        []
    );
    const index = SCENE_NAMES.indexOf(options.scene);
    const status = scene.status === 'needs' ? 'permission' : scene.status === 'working' ? 'working' : 'finished';
    return (
        <ThemeProvider appearance={options.theme} applyToDocument className="contents">
            <div
                data-testid="phone-chat-lab"
                data-scene={scene.name}
                className="fixed inset-0 flex flex-col"
                style={{ ...phoneThemeVars(options.theme), background: tokens.windowBackground, color: tokens.textPrimary, fontFamily: 'var(--kelpi-font-ui, system-ui)' }}
            >
                <PhoneSessionHeader
                    glyph="agent"
                    title={scene.title}
                    status={status}
                    waitingKey={null}
                    // The header reads the real clock; the scene's times are its own.
                    startedAt={scene.workingSince === null ? null : Date.now() - (scene.now - scene.workingSince)}
                    menuOpen={false}
                    onMenu={() => undefined}
                />
                <div className="min-h-0 flex-1">
                    <ChatList
                        key={`${scene.name}:${String(options.size)}`}
                        items={scene.items}
                        agent={scene.agent}
                        pending={scene.pending}
                        running={scene.running}
                        workingSince={scene.workingSince}
                        now={scene.now}
                        textSize={options.size}
                        actions={actions}
                        {...(scene.initialOpen === undefined ? {} : { initialOpen: scene.initialOpen })}
                        {...(scene.name === 'long' ? {} : { start: 'start' as const })}
                    />
                </div>
                <div className="flex shrink-0 flex-col gap-[8px] border-t px-[12px] pt-[10px] pb-[14px]" style={{ borderColor: tokens.divider, background: phoneStyle.sunken }}>
                    <div className="flex items-center gap-[8px]">
                        <LabButton label="Previous scene" onClick={() => navigate({ 'chat-lab': SCENE_NAMES[(index - 1 + SCENE_NAMES.length) % SCENE_NAMES.length] ?? '' })}>
                            ‹
                        </LabButton>
                        <span className="min-w-0 flex-1 truncate text-center text-[13px] font-semibold" data-testid="phone-chat-lab-scene">
                            Lab · {scene.name}
                        </span>
                        <LabButton label="Next scene" onClick={() => navigate({ 'chat-lab': SCENE_NAMES[(index + 1) % SCENE_NAMES.length] ?? '' })}>
                            ›
                        </LabButton>
                    </div>
                    <div className="flex items-center gap-[8px]">
                        <LabButton label="Switch theme" onClick={() => navigate({ theme: options.theme === 'dark' ? 'light' : 'dark' })}>
                            {options.theme === 'dark' ? 'Light' : 'Dark'}
                        </LabButton>
                        <LabButton label="Smaller text" onClick={() => navigate({ size: String(Math.max(11, options.size - 2)) })}>
                            A−
                        </LabButton>
                        <LabButton label="Larger text" onClick={() => navigate({ size: String(Math.min(30, options.size + 2)) })}>
                            A+
                        </LabButton>
                        <span className="min-w-0 flex-1 truncate text-[11.5px]" style={{ color: tokens.textTertiary }} data-testid="phone-chat-lab-log">
                            {log}
                        </span>
                    </div>
                </div>
            </div>
        </ThemeProvider>
    );
}

function LabButton(props: { readonly label: string; readonly onClick: () => void; readonly children: string }): ReactElement {
    return (
        <button
            type="button"
            aria-label={props.label}
            className="flex h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-[12px] border px-[12px] text-[14px] font-semibold"
            style={{ borderColor: phoneStyle.barBorder, background: phoneStyle.bar, color: tokens.textPrimary }}
            onClick={props.onClick}
        >
            {props.children}
        </button>
    );
}
