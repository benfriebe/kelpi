/**
 * The Settings catalog as DATA: every section, and every field of the two sections that are a
 * list of fields.
 *
 * Two things live here and nowhere else:
 *
 *   1. **The field table.** One entry per control, carrying its label, its caption, its
 *      constraints, its existing `data-testid` and how to READ its value out of the daemon's
 *      snapshot. Phase 1 covers General and Workspaces, which are the two value-and-verb tabs
 *      (`WorkspacesTab.tsx` has no local state at all, and `GeneralTab.tsx` has one coercion).
 *      Appearance and the six hand-built tabs are `kind: 'native'`: described, so the rail and the
 *      routing are complete, never projected.
 *   2. **The write target, privately.** `target` names the config file and the key, and it is the
 *      one field `settingsFieldDescriptor` does not copy. A presenter sends a field id; the surface
 *      does the mapping. A leaked key would be a bypass of `WS_WRITABLE_GENERAL_KEYS`, so the
 *      targets are typed against that allowlist and `sections.test.ts` asserts every one of them is
 *      in it - the sibling of `catalog.test.ts` asserting the action table covers `KELPI_ACTIONS`
 *      exactly once.
 *
 * The copy is the tabs' copy, verbatim: same labels, same captions, same order, same test ids. A
 * descriptor that reworded a row would be a fidelity regression wearing a refactor's clothes.
 */

import {
    DEFAULT_WS_CHROME_SETTINGS,
    type WsSettingsSnapshot,
    type WsWritableGeneralKey,
    type WsWritableGhosttyKey
} from '@kelpi/protocol';

import { WEB_TAB_DISCARD_MINUTES_MAX } from '@kelpi/core/config';

import { AGENT_DISPLAY_NAMES } from '../chrome/types';
import { ACTION_CATALOG, SETTINGS_TABS, VISIBLE_CATEGORIES } from './catalog';
import {
    settingsGroupDescriptor,
    settingsSectionDescriptor,
    type SettingsChoice,
    type SettingsFieldDescriptor,
    type SettingsFieldValue,
    type SettingsGroupDescriptor,
    type SettingsSectionDescriptor,
    type SettingsSectionID,
    type SettingsTransportStatus
} from './contract';

// ── the two sections that are a list of fields ──────────────────────────────────────

const FIELD_SECTIONS: readonly SettingsSectionID[] = ['general', 'workspaces', 'appearance'];

/**
 * Sections that project SOME of their rows and keep the rest hand-built.
 *
 * Every projected section has a remainder, which is worth saying out loud because it was nearly
 * missed for two of them:
 *
 *   - **Appearance**: the theme preset gallery, the export/import/share codes, the chrome colour map
 *     (one JSON blob per bucket, not a value), the terminal theme picker (one gesture, two ghostty
 *     keys), the group-band fill (whose displayed value is the appearance PRESET's when the stored
 *     one is the -1 sentinel), the adaptive sparkline colour, the per-metric stat set (a sorted CSV)
 *     and every Reset button.
 *   - **General**: the failed-bind line and the CLI-compat note - two rows that report an OUTCOME
 *     the daemon sent rather than a value anything can write - plus the config-file footer and the
 *     pointer at the Workspaces tab.
 *   - **Workspaces**: the same footer, and its own pointer back at General.
 *
 * A row that is not a value has no descriptor to be projected as, so a presenter drawing these
 * sections would have made the failed-bind line disappear at exactly the moment a user went looking
 * for it. A frame routed to any of them reports `native: true` WITH its projected fields, and the
 * host draws the remainder below the frame.
 */
const REMAINDER_SECTIONS: readonly SettingsSectionID[] = ['general', 'workspaces', 'appearance'];

export const SETTINGS_SECTIONS: readonly SettingsSectionDescriptor[] = Object.freeze(
    SETTINGS_TABS.map((tab, order) =>
        settingsSectionDescriptor({
            id: tab.id,
            title: tab.label,
            icon: tab.icon,
            order,
            kind: FIELD_SECTIONS.includes(tab.id) ? 'fields' : 'native',
            ...(REMAINDER_SECTIONS.includes(tab.id) ? { remainder: true } : {})
        })
    )
);

export function settingsSection(id: SettingsSectionID): SettingsSectionDescriptor | undefined {
    return SETTINGS_SECTIONS.find((section) => section.id === id);
}

/**
 * Nothing in this section may be committed through the surface: it has no descriptors at all.
 *
 * The write-side question. `settingsSectionHasNative` is the paint-side one, and Appearance is the
 * section where the two answers differ.
 */
export function isNativeSettingsSection(id: SettingsSectionID): boolean {
    return settingsSection(id)?.kind !== 'fields';
}

/** The bundled panel draws this section, or the remainder of it, whatever is selected. */
export function settingsSectionHasNative(id: SettingsSectionID): boolean {
    const section = settingsSection(id);
    return section?.kind !== 'fields' || section.remainder === true;
}

// ── the cards ───────────────────────────────────────────────────────────────────────

export const SETTINGS_GROUPS: readonly SettingsGroupDescriptor[] = Object.freeze(
    (
        [
            {
                id: 'general-worktrees',
                sectionID: 'general',
                title: 'Worktrees',
                hint: "Worktrees are created at <base path>/<name>. Use <repo> in the base path to substitute the repository: at the start it resolves to the full repo path (e.g. <repo>/.claude/worktrees), elsewhere it resolves to the repository's directory name (e.g. ~/kelpi/worktrees/<repo>).",
                testID: 'general-worktrees'
            },
            {
                id: 'general-repositories',
                sectionID: 'general',
                title: 'Repositories',
                hint: null,
                testID: 'general-repositories'
            },
            {
                id: 'general-workspaces',
                sectionID: 'general',
                title: 'Workspaces',
                hint: null,
                testID: 'general-workspaces'
            },
            {
                /*
                 * shell-ui.md §10.1's Agent row, and what the daemon types for it (wire-protocol.md
                 * §6.3 `start_agent`; config-keybindings.md §1.2's four agent keys).
                 */
                id: 'general-agents',
                sectionID: 'general',
                title: 'Agents',
                hint: "New Workspace can start Claude Code or Codex in the new workspace's first pane: once its shell is ready, Kelpi types the agent's command, then hands the agent your prompt. Resuming or restarting an agent does not use these commands yet.",
                // Phrase aliases preserve the projection rule: no bare writable config key.
                keywords: ['claude', 'codex', 'prompt', 'start agent'],
                testID: 'general-agents'
            },
            {
                id: 'general-network',
                sectionID: 'general',
                title: 'Network',
                hint: "The control socket's optional TCP listener on 127.0.0.1, for dev containers and SSH tunnels. A change here re-binds the listener straight away; the Unix socket and its clients are unaffected.",
                testID: 'general-network'
            },
            {
                id: 'general-links',
                sectionID: 'general',
                title: 'Links',
                hint: null,
                testID: 'general-links'
            },
            {
                id: 'general-web-panes',
                sectionID: 'general',
                title: 'Web panes',
                hint: null,
                testID: 'general-web-panes'
            },
            {
                id: 'general-updates',
                sectionID: 'general',
                title: 'Updates',
                hint: null,
                testID: 'general-updates'
            },
            {
                id: 'workspaces-section',
                sectionID: 'workspaces',
                title: 'Workspaces',
                hint: null,
                testID: 'workspaces-section'
            },
            {
                // workspace-feature.md §12: every workspace has tabs, in the title bar.
                id: 'tabs-section',
                sectionID: 'workspaces',
                title: 'Tabs',
                hint: 'Every workspace has tabs in the title bar, and you can split inside any of them.',
                testID: 'tabs-section'
            },
            {
                id: 'panes-section',
                sectionID: 'workspaces',
                title: 'Panes',
                hint: null,
                testID: 'panes-section'
            },

            /*
             * Appearance's six projected cards, in the order the tab draws them.
             *
             * The four cards that hold NOTHING but hand-built parts - the preset gallery, Save &
             * share, Chrome colours and Agent status - are absent on purpose: a card with no
             * descriptor in it has nothing to project, and listing it would promise a presenter a
             * section it cannot draw. The tab keeps drawing all four itself.
             *
             * `AppearanceTab` reads its titles and hints from HERE for these six, so the words a
             * presenter is given and the words the bundled panel prints cannot drift apart.
             */
            {
                id: 'appearance-chrome',
                sectionID: 'appearance',
                title: 'Chrome',
                hint: 'Themes the Kelpi window chrome (sidebar, title bar, status bar). Independent of the terminal theme below.',
                testID: 'appearance-chrome'
            },
            {
                id: 'appearance-sidebar',
                sectionID: 'appearance',
                title: 'Sidebar',
                hint: 'Scales how vivid the group bands and workspace avatars are.',
                testID: 'appearance-sidebar'
            },
            {
                id: 'appearance-sidebar-style',
                sectionID: 'appearance',
                title: 'Sidebar fill & stroke',
                hint: 'Fill = colour wash, border = outline. The intensity above multiplies these.',
                // Phrase aliases preserve the projection rule: no bare writable config key.
                keywords: ['workspace group', 'header background'],
                testID: 'appearance-sidebar-style'
            },
            {
                id: 'appearance-terminal',
                sectionID: 'appearance',
                title: 'Terminal',
                hint: 'Every row but ⌘+ and ⌘- resize belongs to ghostty and is written to its config file; every other line in it is preserved exactly.',
                testID: 'appearance-terminal'
            },
            {
                id: 'appearance-search',
                sectionID: 'appearance',
                title: 'Search highlight',
                hint: "What a search match is painted with - the markdown/diff find bar, a web pane's find bar, and the terminal's search selection. Kelpi ships the Swift app's colours; these override them.",
                testID: 'appearance-search'
            },
            {
                id: 'appearance-status-bar',
                sectionID: 'appearance',
                title: 'Status bar',
                hint: 'Live system metrics on the right of the bottom status bar. Hover any metric for a detail graph over time.',
                testID: 'appearance-status-bar'
            }
        ] satisfies readonly SettingsGroupDescriptor[]
    ).map(settingsGroupDescriptor)
);

export function settingsGroupsInSection(sectionID: SettingsSectionID): readonly SettingsGroupDescriptor[] {
    return SETTINGS_GROUPS.filter((group) => group.sectionID === sectionID);
}

// ── the write targets (private: never copied into a descriptor) ─────────────────────

/**
 * Where a field's value is written.
 *
 * Typed against the protocol's two allowlists rather than as a bare string, so a field pointed at
 * a key the daemon refuses does not compile - and `sections.test.ts` asserts the same thing at
 * runtime, because a cast would otherwise be enough to get past the type.
 */
export type SettingsWriteTarget =
    | { readonly file: 'kelpi'; readonly key: WsWritableGeneralKey }
    | { readonly file: 'ghostty'; readonly key: WsWritableGhosttyKey };

// ── the field table ─────────────────────────────────────────────────────────────────

interface DefinitionBase {
    readonly id: string;
    readonly sectionID: SettingsSectionID;
    readonly groupID: string;
    readonly label: string;
    readonly keywords?: readonly string[] | undefined;
    readonly detail: string;
    readonly testID: string;
    readonly rowTestID?: string | undefined;
    /** PRIVATE. The surface reads it; `settingsFieldDescriptor` does not copy it. */
    readonly target: SettingsWriteTarget;
    /**
     * Whether the row is on screen at all under the given settings (the port field appears only
     * while the listener is on, the focus delay only while focus-follows-mouse is on).
     *
     * A hidden field is not projected and cannot be committed: `commitField` re-reads this against
     * a FRESH snapshot, so a row that vanished while a presenter held its id refuses the write
     * rather than writing to a control the user can no longer see.
     */
    readonly visible?: ((settings: WsSettingsSnapshot) => boolean) | undefined;
    /**
     * This row writes even when the value has not changed.
     *
     * The default is SET-099's rule - committing the value the file already holds is not a write -
     * but the TCP port row has always written unconditionally, and two `GeneralTab` tests encode
     * that: junk input falls back to the default port, and when the live port already IS that
     * default the write still has to go out. A control whose Apply visibly does nothing is worse
     * than one redundant line rewritten in the config file.
     */
    readonly commitsUnchanged?: boolean | undefined;
    /**
     * A draft that will not parse commits the field's shipped DEFAULT rather than being kept.
     *
     * SET-020, the same row: `Number.parseInt('seventy', 10)` is NaN and the shipped tab wrote
     * `DEFAULT_TCP_PORT` rather than a value the config parser would silently ignore. Every other
     * field keeps the draft and reports the reason instead.
     */
    readonly fallbackToDefault?: boolean | undefined;
    /**
     * The caption is composed by the surface from host status rather than read from `detail`.
     *
     * `transport` is the only source: what the daemon's listener actually did. The raw bind error
     * cannot travel with it, because `SettingsTransportStatus` has nowhere to put one.
     */
    readonly captionFrom?: 'transport' | undefined;
    /**
     * A caption the SETTINGS decide, shown in place of `detail` when it returns one.
     *
     * For a row whose control cannot show what the file holds: Row height is a percentage slider,
     * and a hand-written ghostty config may give the value in pixels. The slider has no position
     * for that, so the caption says what is in effect rather than leaving a readout that is wrong.
     * Unlike `captionFrom` this needs nothing from the host, so `describeSettingsField` applies it
     * itself and the search index keeps the static `detail`.
     */
    readonly caption?: ((settings: WsSettingsSnapshot) => string | undefined) | undefined;
}

type ToggleDefinition = DefinitionBase & {
    readonly kind: 'toggle';
    readonly default: boolean;
    read(settings: WsSettingsSnapshot): boolean;
    encode(value: boolean): string | null;
};

type TextDefinition = DefinitionBase & {
    readonly kind: 'text';
    readonly default: string;
    readonly placeholder?: string | undefined;
    readonly maxLength: number;
    read(settings: WsSettingsSnapshot): string;
    encode(value: string): string | null;
};

type NumberDefinition = DefinitionBase & {
    readonly kind: 'number';
    readonly default: number;
    readonly min: number;
    readonly max: number;
    readonly step?: number | undefined;
    read(settings: WsSettingsSnapshot): number;
    encode(value: number): string | null;
};

type ChoiceDefinition = DefinitionBase & {
    readonly kind: 'select' | 'segmented';
    readonly default: string;
    readonly choices: readonly SettingsChoice[];
    read(settings: WsSettingsSnapshot): string;
    encode(value: string): string | null;
};

type SliderDefinition = DefinitionBase & {
    readonly kind: 'slider';
    readonly default: number;
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly format: (value: number) => string;
    read(settings: WsSettingsSnapshot): number;
    encode(value: number): string | null;
};

type ColorDefinition = DefinitionBase & {
    readonly kind: 'color';
    readonly default: string;
    read(settings: WsSettingsSnapshot): string;
    encode(value: string): string | null;
};

export type SettingsFieldDefinition =
    | ToggleDefinition
    | TextDefinition
    | NumberDefinition
    | ChoiceDefinition
    | SliderDefinition
    | ColorDefinition;

const BOOLEAN = (value: boolean): string => (value ? 'true' : 'false');

/**
 * The port the Network toggle seeds when it is switched on (SET-019).
 *
 * The same number `GeneralTab.tsx` exports as `DEFAULT_TCP_PORT`, restated here so this module
 * stays free of React; `sections.test.ts` asserts the two cannot drift.
 */
export const SETTINGS_DEFAULT_TCP_PORT = 19400;

/** §10's slider range, the same numbers `WorkspacesTab.tsx` exports. Asserted in the tests. */
export const SETTINGS_FOCUS_DELAY_STEP = 25;
export const SETTINGS_FOCUS_DELAY_MAX = 500;

/**
 * The four slider readouts, declared ONCE.
 *
 * A descriptor cannot carry a closure, so a slider's `valueLabel` is formatted here and the
 * bundled `SliderField` - which has to re-format as the user drags, before anything is committed -
 * is handed the same function by id. Two spellings of "a percentage" is how the readout beside a
 * control comes to disagree with the readout in a frame.
 */
export const settingsPercentLabel = (value: number): string => `${String(Math.round(value * 100))}%`;
export const settingsPixelLabel = (value: number): string => `${String(Math.round(value))}px`;
export const settingsWholeLabel = (value: number): string => String(Math.round(value));
/** A change relative to nothing: `+20%`, `0%`, `-10%`. The value is already a percentage. */
export const settingsSignedPercentLabel = (value: number): string => {
    const whole = Math.round(value);
    return `${whole > 0 ? '+' : ''}${String(whole)}%`;
};

/**
 * Row height's slider range, in percent of the font's own row height (ghostty's
 * `adjust-cell-height`).
 *
 * The bottom is -20 rather than something rounder because a row can lose two pixels at most
 * (`MAX_CELL_HEIGHT_SHRINK_PX` in `terminal/fonts.ts`), and -20% is that much or more at every
 * font size the Font size row offers, so the last stop is always "as tight as it goes". The top
 * is a row twice the font's height; the daemon reads up to 200% from a hand-written file.
 */
export const SETTINGS_ROW_HEIGHT_MIN = -20;
export const SETTINGS_ROW_HEIGHT_MAX = 100;
export const SETTINGS_ROW_HEIGHT_STEP = 5;

/**
 * The pane's shipped edge padding, which is what an unset ghostty `window-padding-x` / `-y` means.
 *
 * `TERMINAL_EDGE_PADDING` / `TERMINAL_EDGE_PADDING_TOP` in `terminal/TerminalPane.tsx` are the same
 * number; restated here so this module stays free of React, exactly as `SETTINGS_DEFAULT_TCP_PORT`
 * restates `GeneralTab`'s.
 */
export const SETTINGS_TERMINAL_PADDING_DEFAULT = 4;

/**
 * The terminal font size a ghostty config that says nothing falls back to (`AppearanceTab`'s 13).
 *
 * `DEFAULT_FONT_SIZE` in `terminal/renderer.ts` is the same number, and it has to be: this is
 * what the row shows and what ⌘0 writes (#175), that is what the ENGINE renders when the value
 * arrives null, and a person who pressed ⌘0 must not be looking at a different size from the one
 * the slider claims. Restated rather than imported for the reason `SETTINGS_TERMINAL_PADDING_DEFAULT`
 * below is - this module is free of React and of the terminal layer, and is imported by daemon-side
 * tests - and pinned against drift by `text-size.test.ts`, the way `SETTINGS_DEFAULT_TCP_PORT` is
 * pinned in `sections.test.ts`.
 */
export const SETTINGS_TERMINAL_FONT_SIZE_DEFAULT = 13;

/**
 * The id of the Appearance row ⌘= / ⌘- / ⌘0 move (#175), so the key actions name a FIELD and
 * never the ghostty key behind it.
 *
 * That is the whole point of the id/target split this module's header states: a caller holding
 * `font-size` would be holding a write target, and the surface would have nothing left to check
 * it against. The three actions hold this string, the surface maps it, and the daemon's
 * `WS_WRITABLE_GHOSTTY_KEYS` allowlist is still the outer layer neither can talk past.
 */
export const SETTINGS_TERMINAL_FONT_SIZE_FIELD_ID = 'appearance.fontSize';

const CHROME_APPEARANCE_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'system', label: 'System' }),
    Object.freeze({ value: 'light', label: 'Light' }),
    Object.freeze({ value: 'dark', label: 'Dark' })
]);

const SPARKLINE_STYLE_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'line', label: 'Line' }),
    Object.freeze({ value: 'dots', label: 'Stacked dots' })
]);

const PLACEMENT_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'near-selection', label: 'Next to selection' }),
    Object.freeze({ value: 'end-of-list', label: 'End of list' })
]);

/** workspace-feature.md §12's three tab rules, named as Settings ▸ Workspaces ▸ Tabs names them. */
const NEW_TAB_OPENS_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'terminal', label: 'A terminal in the workspace folder' }),
    Object.freeze({ value: 'same', label: 'The same kind as the focused pane' }),
    Object.freeze({ value: 'agent', label: 'An agent' })
]);

const NEW_TAB_POSITION_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'after-current', label: 'Next to the current tab' }),
    Object.freeze({ value: 'end', label: 'At the end' })
]);

const AGENT_PANE_PLACEMENT_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'own-tab', label: 'Into the agent’s own tab' }),
    Object.freeze({ value: 'new-tab', label: 'Into a new tab each' })
]);

const OPEN_LINKS_IN_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'browser', label: 'Default browser' }),
    Object.freeze({ value: 'kelpi', label: 'Kelpi web pane' })
]);

const FONT_SIZE_SCOPE_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'pane', label: 'Focused pane' }),
    Object.freeze({ value: 'all', label: 'All panes' })
]);

/** `new-workspace-agent`'s three values, named as the New Workspace sheet's Agent picker names them. */
const NEW_WORKSPACE_AGENT_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'none', label: 'None' }),
    Object.freeze({ value: 'claude', label: AGENT_DISPLAY_NAMES.claude }),
    Object.freeze({ value: 'codex', label: AGENT_DISPLAY_NAMES.codex })
]);

const DELETE_WORKTREE_CHOICES: readonly SettingsChoice[] = Object.freeze([
    Object.freeze({ value: 'ask', label: 'Ask' }),
    Object.freeze({ value: 'remove', label: 'Remove clean Kelpi worktrees' }),
    Object.freeze({ value: 'keep', label: 'Keep them' })
]);

/**
 * Every field, in the order its tab renders it.
 *
 * Ids are window-local and deliberately NOT the config keys beside them: the key is the thing a
 * presenter must never learn, and an id that WAS the key would hand it over by spelling.
 */
export const SETTINGS_FIELD_DEFINITIONS: readonly SettingsFieldDefinition[] = Object.freeze([
    // ── General ─────────────────────────────────────────────────────────────────────
    {
        id: 'general.worktreeBasePath',
        sectionID: 'general',
        groupID: 'general-worktrees',
        kind: 'text',
        label: 'Base path',
        detail: '',
        testID: 'worktree-base-path',
        target: { file: 'kelpi', key: 'worktree-base-path' },
        default: '~/kelpi/worktrees/<repo>',
        placeholder: '~/kelpi/worktrees/<repo>',
        maxLength: 1024,
        read: (settings) => settings.general.worktreeBasePath,
        // A blank field means "the default"; the parser treats an empty value that way too, so
        // the two ends agree without a special case here (`GeneralTab.tsx`'s comment, verbatim).
        encode: (value) => value.trim()
    },
    {
        id: 'general.autoDetectRepos',
        sectionID: 'general',
        groupID: 'general-repositories',
        kind: 'toggle',
        label: 'Auto-detect from pane directories',
        detail: "When a pane's working directory is inside a Git repository, associate that repo (or worktree) with the workspace. Removed a few seconds after no pane remains in it; manually added repos are never auto-removed.",
        testID: 'auto-detect-repos-toggle',
        rowTestID: 'auto-detect-repos-row',
        target: { file: 'kelpi', key: 'auto-detect-repos' },
        default: true,
        read: (settings) => settings.general.autoDetectRepos,
        encode: BOOLEAN
    },
    {
        id: 'general.workspacePrStatus',
        sectionID: 'general',
        groupID: 'general-repositories',
        kind: 'toggle',
        label: 'Show pull request status',
        detail: "Look up the GitHub pull requests for each workspace's branches with the gh CLI, and show their state on the workspace row and in the inspector. Needs gh installed and logged in.",
        testID: 'workspace-pr-status-toggle',
        rowTestID: 'workspace-pr-status-row',
        target: { file: 'kelpi', key: 'workspace-pr-status' },
        default: true,
        read: (settings) => settings.general.workspacePrStatus,
        encode: BOOLEAN
    },
    {
        id: 'general.inheritGroupOnNewWorkspace',
        sectionID: 'general',
        groupID: 'general-workspaces',
        kind: 'toggle',
        label: 'Inherit group when creating a new workspace',
        detail: 'When the active workspace belongs to a group, new workspaces are created inside that same group. Disable to always create at the top level.',
        testID: 'inherit-group-toggle',
        rowTestID: 'inherit-group-row',
        target: { file: 'kelpi', key: 'inherit-group-on-new-workspace' },
        default: true,
        read: (settings) => settings.general.inheritGroupOnNewWorkspace,
        encode: BOOLEAN
    },
    {
        id: 'general.newWorkspacePlacement',
        sectionID: 'general',
        groupID: 'general-workspaces',
        kind: 'select',
        label: 'New workspace placement',
        detail: "Where a newly created workspace is inserted. “Next to selection” places it immediately after the active workspace's slot; “End of list” always appends.",
        testID: 'new-workspace-placement',
        target: { file: 'kelpi', key: 'new-workspace-placement' },
        default: 'end-of-list',
        choices: PLACEMENT_CHOICES,
        read: (settings) => settings.general.newWorkspacePlacement,
        encode: (value) => value
    },
    {
        id: 'general.newGroupPlacement',
        sectionID: 'general',
        groupID: 'general-workspaces',
        kind: 'select',
        label: 'New group placement',
        detail: 'The same choice for a newly created group.',
        testID: 'new-group-placement',
        target: { file: 'kelpi', key: 'new-group-placement' },
        default: 'end-of-list',
        choices: PLACEMENT_CHOICES,
        read: (settings) => settings.general.newGroupPlacement,
        encode: (value) => value
    },
    /*
     * Agents (shell-ui.md §10.1). The two sheet defaults first, then the two commands: the
     * defaults are what most people change, the commands are for a wrapper or a flag. The
     * commands are the daemon's to type; a client only ever names the kind (wire-protocol.md
     * §6.3), so these rows are the one place a command line is written from the UI.
     */
    {
        id: 'general.newWorkspaceAgent',
        sectionID: 'general',
        groupID: 'general-agents',
        kind: 'select',
        label: 'Agent for new workspaces',
        detail: "Preselected in the New Workspace sheet's Agent picker; you can still choose another, or None, each time. The CLI and the phone start an agent only when asked.",
        testID: 'new-workspace-agent-default',
        target: { file: 'kelpi', key: 'new-workspace-agent' },
        default: 'none',
        choices: NEW_WORKSPACE_AGENT_CHOICES,
        read: (settings) => settings.general.newWorkspaceAgent,
        encode: (value) => value
    },
    {
        id: 'general.newWorkspaceSendPrompt',
        sectionID: 'general',
        groupID: 'general-agents',
        kind: 'toggle',
        label: 'Send the prompt immediately',
        detail: "Whether the sheet's Send immediately starts ticked. On, the agent runs your prompt as it starts. Off, the prompt is pasted into the agent's input for you to edit and send.",
        testID: 'new-workspace-send-prompt-toggle',
        rowTestID: 'new-workspace-send-prompt-row',
        target: { file: 'kelpi', key: 'new-workspace-send-prompt' },
        default: false,
        read: (settings) => settings.general.newWorkspaceSendPrompt,
        encode: BOOLEAN
    },
    {
        id: 'general.agentClaudeCommand',
        sectionID: 'general',
        groupID: 'general-agents',
        kind: 'text',
        label: 'Claude Code command',
        detail: 'Typed into the pane to start Claude Code: an alias, a wrapper script or extra flags all work (claude --model opus). Blank means claude.',
        testID: 'agent-claude-command',
        target: { file: 'kelpi', key: 'agent-claude-command' },
        default: 'claude',
        placeholder: 'claude',
        maxLength: 1024,
        read: (settings) => settings.general.agentClaudeCommand,
        // Blank is the default on both ends (the daemon's parse treats an empty value that way),
        // as `worktree-base-path` above. One line only: the daemon refuses a line break.
        encode: (value) => value.trim()
    },
    {
        id: 'general.agentCodexCommand',
        sectionID: 'general',
        groupID: 'general-agents',
        kind: 'text',
        label: 'Codex command',
        detail: 'Typed into the pane to start Codex, the same way. Blank means codex.',
        testID: 'agent-codex-command',
        target: { file: 'kelpi', key: 'agent-codex-command' },
        default: 'codex',
        placeholder: 'codex',
        maxLength: 1024,
        read: (settings) => settings.general.agentCodexCommand,
        encode: (value) => value.trim()
    },
    {
        /*
         * The one derived row in the table: the switch reports whether a port is configured and
         * writes the same key the port field writes, seeding SET-019's default when it goes on
         * and 0 when it goes off. Its caption is the only one the snapshot cannot supply on its
         * own (`welcome.transport` says what the listener actually DID), which is what the
         * surface's `detail` indirection is for.
         */
        id: 'general.tcpListener',
        sectionID: 'general',
        groupID: 'general-network',
        kind: 'toggle',
        label: 'TCP listener',
        detail: 'Disabled - the Unix control socket is the only transport.',
        testID: 'tcp-listener-toggle',
        rowTestID: 'tcp-listener-row',
        target: { file: 'kelpi', key: 'tcp-port' },
        captionFrom: 'transport',
        default: false,
        read: (settings) => settings.general.tcpPort > 0,
        encode: (value) => (value ? String(SETTINGS_DEFAULT_TCP_PORT) : '0')
    },
    {
        id: 'general.tcpPort',
        sectionID: 'general',
        groupID: 'general-network',
        kind: 'number',
        label: 'Port',
        detail: '',
        testID: 'tcp-port',
        target: { file: 'kelpi', key: 'tcp-port' },
        default: SETTINGS_DEFAULT_TCP_PORT,
        min: 1,
        max: 65535,
        step: 1,
        // SET-020's two rules, as data rather than as a coercion inside a control: junk commits
        // the default port, and the write goes out even when the value has not moved.
        commitsUnchanged: true,
        fallbackToDefault: true,
        visible: (settings) => settings.general.tcpPort > 0,
        read: (settings) => settings.general.tcpPort,
        encode: (value) => String(Math.trunc(value))
    },

    // ── Workspaces ──────────────────────────────────────────────────────────────────
    {
        id: 'workspaces.confirmWorkspaceDelete',
        sectionID: 'workspaces',
        groupID: 'workspaces-section',
        kind: 'toggle',
        label: 'Confirm before deleting a workspace or closing a tab with active agents',
        detail: 'Applies to this window and every other client. kelpi workspace delete --force bypasses it regardless.',
        testID: 'confirm-delete-toggle',
        rowTestID: 'confirm-delete-row',
        target: { file: 'kelpi', key: 'confirm-workspace-delete' },
        default: true,
        read: (settings) => settings.general.confirmWorkspaceDeleteWhenActive,
        encode: BOOLEAN
    },
    {
        id: 'workspaces.deleteWorktrees',
        sectionID: 'workspaces',
        groupID: 'workspaces-section',
        kind: 'select',
        label: 'Worktrees when deleting a workspace',
        detail: "Ask lists the workspace's linked git worktrees in the delete dialog. Remove takes the clean ones Kelpi created without asking. A worktree with uncommitted changes, or one another workspace uses, is always kept.",
        testID: 'delete-worktrees',
        target: { file: 'kelpi', key: 'workspace-delete-worktrees' },
        default: 'ask',
        choices: DELETE_WORKTREE_CHOICES,
        read: (settings) => settings.general.workspaceDeleteWorktrees,
        encode: (value) => value
    },
    {
        id: 'workspaces.deleteBranches',
        sectionID: 'workspaces',
        groupID: 'workspaces-section',
        kind: 'toggle',
        label: "Also delete a removed worktree's branch",
        detail: 'Only when every commit on it is also on another branch or a remote, so nothing is lost.',
        testID: 'delete-branches-toggle',
        rowTestID: 'delete-branches-row',
        target: { file: 'kelpi', key: 'workspace-delete-branches' },
        default: true,
        visible: (settings) => settings.general.workspaceDeleteWorktrees !== 'keep',
        read: (settings) => settings.general.workspaceDeleteBranches,
        encode: BOOLEAN
    },
    {
        id: 'workspaces.expandGroupOnDrop',
        sectionID: 'workspaces',
        groupID: 'workspaces-section',
        kind: 'toggle',
        label: 'Expand group when a workspace is dropped into it',
        detail: 'Dropping a workspace onto a collapsed group opens the group so you can see where the row landed. Off leaves it collapsed.',
        testID: 'expand-group-on-drop-toggle',
        rowTestID: 'expand-group-on-drop-row',
        target: { file: 'kelpi', key: 'expand-group-on-workspace-drop' },
        default: true,
        read: (settings) => settings.general.expandGroupOnWorkspaceDrop,
        encode: BOOLEAN
    },
    {
        id: 'general.openLinksIn',
        sectionID: 'general',
        groupID: 'general-links',
        kind: 'select',
        label: '⌘-click on a link opens it in',
        detail: 'Where a ⌘-click on a link in a terminal pane goes. A plain click asks which, whatever this is set to.',
        testID: 'open-links-in',
        target: { file: 'kelpi', key: 'open-links-in' },
        default: 'browser',
        choices: OPEN_LINKS_IN_CHOICES,
        read: (settings) => settings.general.openLinksIn,
        encode: (value) => value
    },
    {
        id: 'general.linksReuseWebPane',
        sectionID: 'general',
        groupID: 'general-links',
        kind: 'toggle',
        label: 'Open links as a tab in the existing web pane',
        detail: 'A link opened in Kelpi becomes a new tab of the web pane the workspace already has, and that pane is shown. Off, every link opens a web pane of its own beside the terminal.',
        testID: 'links-reuse-web-pane-toggle',
        rowTestID: 'links-reuse-web-pane-row',
        target: { file: 'kelpi', key: 'links-reuse-web-pane' },
        default: true,
        read: (settings) => settings.general.linksReuseWebPane,
        encode: BOOLEAN
    },
    {
        id: 'general.webTabDiscardMinutes',
        sectionID: 'general',
        groupID: 'general-web-panes',
        // #467. A number rather than a menu of durations: the config file takes any whole number
        // of minutes, and a value typed there has to read back here as itself.
        kind: 'number',
        label: 'Unload tabs unused for (minutes)',
        detail: 'A web tab that has not been on screen or driven by an agent for this long gives its memory back. It stays in its pane, and loads again where you left it when you switch to it or an agent uses it. Tabs playing audio, with dev tools open, or with unsaved changes stay loaded. 0 keeps every tab loaded.',
        testID: 'web-tab-discard-minutes',
        target: { file: 'kelpi', key: 'web-tab-discard-minutes' },
        default: 60,
        min: 0,
        max: WEB_TAB_DISCARD_MINUTES_MAX,
        step: 1,
        read: (settings) => settings.general.webTabDiscardMinutes,
        encode: (value) => String(Math.trunc(value))
    },
    {
        id: 'general.autoUpdate',
        sectionID: 'general',
        groupID: 'general-updates',
        kind: 'toggle',
        label: 'Check for updates automatically',
        detail: 'Desktop app only: at launch and every 6 hours while Kelpi is open, Kelpi checks for a new release and shows it in the title bar; it asks before installing (Update Now or Later). Off, it makes no update request at all; Kelpi ▸ Check for Updates… still works any time.',
        testID: 'auto-update-toggle',
        rowTestID: 'auto-update-row',
        target: { file: 'kelpi', key: 'auto-update' },
        default: false,
        read: (settings) => settings.general.autoUpdate,
        encode: BOOLEAN
    },
    {
        id: 'workspaces.confirmQuit',
        sectionID: 'workspaces',
        groupID: 'workspaces-section',
        kind: 'toggle',
        label: 'Confirm before quitting with active agents',
        detail: "Desktop app only: ⌘Q asks first while agents are running. The dialog's “Don't ask again” checkbox writes this same setting.",
        testID: 'confirm-quit-toggle',
        rowTestID: 'confirm-quit-row',
        target: { file: 'kelpi', key: 'confirm-quit-when-active' },
        default: true,
        read: (settings) => settings.general.confirmQuitWhenActive,
        encode: BOOLEAN
    },
    {
        id: 'workspaces.newTabOpens',
        sectionID: 'workspaces',
        groupID: 'tabs-section',
        kind: 'select',
        label: 'A new tab opens',
        detail: 'For ⌥⌘T and the + button. The menu beside + offers the other kinds. An agent tab starts the agent chosen for new workspaces, or Claude.',
        testID: 'new-tab-opens',
        target: { file: 'kelpi', key: 'new-tab-opens' },
        default: 'terminal',
        choices: NEW_TAB_OPENS_CHOICES,
        read: (settings) => settings.general.newTabOpens,
        encode: (value) => value
    },
    {
        id: 'workspaces.newTabPosition',
        sectionID: 'workspaces',
        groupID: 'tabs-section',
        kind: 'select',
        label: 'New tabs go',
        detail: 'Where a new tab appears in the title bar.',
        testID: 'new-tab-position',
        target: { file: 'kelpi', key: 'new-tab-position' },
        default: 'after-current',
        choices: NEW_TAB_POSITION_CHOICES,
        read: (settings) => settings.general.newTabPosition,
        encode: (value) => value
    },
    {
        id: 'workspaces.agentPanePlacement',
        sectionID: 'workspaces',
        groupID: 'tabs-section',
        kind: 'select',
        label: 'Panes an agent creates go',
        detail: 'A pane an agent opens with kelpi pane split or kelpi pane create, without --focus. Either way it opens in the background.',
        testID: 'agent-pane-placement',
        target: { file: 'kelpi', key: 'agent-pane-placement' },
        default: 'own-tab',
        choices: AGENT_PANE_PLACEMENT_CHOICES,
        read: (settings) => settings.general.agentPanePlacement,
        encode: (value) => value
    },
    {
        id: 'workspaces.focusFollowsMouse',
        sectionID: 'workspaces',
        groupID: 'panes-section',
        kind: 'toggle',
        label: 'Focus follows mouse',
        detail: 'Hovering a pane focuses it after the delay below.',
        testID: 'focus-follows-mouse-toggle',
        rowTestID: 'focus-follows-mouse-row',
        target: { file: 'kelpi', key: 'focus-follows-mouse' },
        default: false,
        read: (settings) => settings.general.focusFollowsMouse,
        encode: BOOLEAN
    },
    {
        id: 'workspaces.focusDelay',
        sectionID: 'workspaces',
        groupID: 'panes-section',
        kind: 'slider',
        label: 'Focus delay',
        detail: 'Moving across several panes within the delay focuses only the last one.',
        testID: 'focus-delay-slider',
        rowTestID: 'focus-delay-row',
        target: { file: 'kelpi', key: 'focus-follows-mouse-delay' },
        default: 100,
        min: 0,
        max: SETTINGS_FOCUS_DELAY_MAX,
        step: SETTINGS_FOCUS_DELAY_STEP,
        format: (value) => `${String(value)} ms`,
        visible: (settings) => settings.general.focusFollowsMouse,
        // The track is clamped the way the tab clamps it; the READOUT is the raw value, which is
        // what `focus-delay-value` has always shown (a hand-edited 900 ms reads as 900 ms).
        read: (settings) => settings.general.focusFollowsMouseDelay,
        encode: (value) => String(Math.trunc(value))
    },
    {
        id: 'workspaces.copyOnSelect',
        sectionID: 'workspaces',
        groupID: 'panes-section',
        kind: 'toggle',
        label: 'Copy on select',
        detail: 'Selecting text in a terminal pane copies it as soon as you let go, a double-click\'s word and a triple-click\'s line included. Off, the selection is only highlighted until you copy it with ⌘C.',
        testID: 'copy-on-select-toggle',
        rowTestID: 'copy-on-select-row',
        target: { file: 'kelpi', key: 'copy-on-select' },
        default: true,
        read: (settings) => settings.general.copyOnSelect,
        encode: BOOLEAN
    },
    {
        id: 'workspaces.middleClickPaste',
        sectionID: 'workspaces',
        groupID: 'panes-section',
        kind: 'toggle',
        label: 'Middle-click paste',
        detail: 'A middle-click in a terminal pane pastes the text you last selected in any Kelpi terminal, whether or not it was copied, or the clipboard if you have not selected anything yet. An app using the mouse (vim, tmux) gets the click instead; Shift+middle-click pastes there.',
        testID: 'middle-click-paste-toggle',
        rowTestID: 'middle-click-paste-row',
        target: { file: 'kelpi', key: 'middle-click-paste' },
        default: true,
        read: (settings) => settings.general.middleClickPaste,
        encode: BOOLEAN
    },
    {
        id: 'workspaces.clipboardWrite',
        sectionID: 'workspaces',
        groupID: 'panes-section',
        kind: 'toggle',
        label: 'Let programs write the clipboard',
        detail: 'A program in a terminal pane can put text on your clipboard with OSC 52 - how tmux, vim and remote shells copy. Off by default. Programs can never READ your clipboard: Kelpi refuses those requests whatever this is set to.',
        testID: 'clipboard-write-toggle',
        rowTestID: 'clipboard-write-row',
        target: { file: 'kelpi', key: 'clipboard-write' },
        default: false,
        read: (settings) => settings.general.clipboardWrite,
        encode: BOOLEAN
    },
    {
        id: 'workspaces.macosOptionAsAlt',
        sectionID: 'workspaces',
        groupID: 'panes-section',
        kind: 'toggle',
        label: 'Option as Alt',
        detail: "macOS only, and it governs panes where an application has negotiated the kitty keyboard protocol, which is where the character was being lost. Off (the default, and ghostty's): ⌥ belongs to the keyboard layout, so ⌥⇧- types an em dash and every other ⌥ combination types its character. On: the pane reports ⌥ as a held modifier beside that character instead and types nothing, which is what it did before this setting existed. ⌥ plus an arrow, Enter or Backspace is unaffected either way, and so is the key bar's ⌥ latch.",
        testID: 'macos-option-as-alt-toggle',
        rowTestID: 'macos-option-as-alt-row',
        target: { file: 'kelpi', key: 'macos-option-as-alt' },
        default: false,
        read: (settings) => settings.general.macosOptionAsAlt,
        encode: BOOLEAN
    },

    // ── Appearance (the plain value-and-verb rows only) ─────────────────────────────
    //
    // Each one is a single key with a single write and a value the snapshot already carries. What
    // is NOT here is what is not that: the preset gallery and the share codes (a gesture that
    // rewrites nine keys at once), the chrome colour map and the stat set (one composite value per
    // key, not a row), the terminal theme (one gesture, two ghostty keys), the group-band fill and
    // the sparkline colour (whose DISPLAYED value is the appearance preset's when the stored one is
    // a sentinel), and every Reset. `AppearanceTab` keeps drawing all of those itself.
    {
        id: 'appearance.chromeAppearance',
        sectionID: 'appearance',
        groupID: 'appearance-chrome',
        kind: 'segmented',
        label: 'Appearance',
        detail: '',
        testID: 'chrome-appearance',
        target: { file: 'kelpi', key: 'chrome-appearance' },
        default: 'system',
        choices: CHROME_APPEARANCE_CHOICES,
        read: (settings) => settings.chrome.appearance,
        encode: (value) => value
    },
    {
        id: 'appearance.sidebarColorIntensity',
        sectionID: 'appearance',
        groupID: 'appearance-sidebar',
        kind: 'slider',
        label: 'Colour intensity',
        detail: '',
        testID: 'sidebar-intensity',
        target: { file: 'kelpi', key: 'sidebar-color-intensity' },
        default: 1,
        min: 0,
        max: 2,
        step: 0.05,
        format: settingsPercentLabel,
        read: (settings) => settings.chrome.sidebarColorIntensity,
        // Two decimals, as the tab has always written them: a config file full of
        // 0.7500000000000001 is what a raw float round-trip looks like.
        encode: (value) => value.toFixed(2)
    },
    {
        id: 'appearance.sidebarAvatarFill',
        sectionID: 'appearance',
        groupID: 'appearance-sidebar-style',
        kind: 'slider',
        label: 'Avatar fill',
        detail: '',
        testID: 'sidebar-avatar-fill',
        target: { file: 'kelpi', key: 'sidebar-avatar-fill' },
        default: 0.2,
        min: 0,
        max: 1,
        step: 0.05,
        format: settingsPercentLabel,
        read: (settings) => settings.chrome.sidebarAvatarFill,
        encode: (value) => value.toFixed(2)
    },
    {
        id: 'appearance.sidebarAvatarStroke',
        sectionID: 'appearance',
        groupID: 'appearance-sidebar-style',
        kind: 'slider',
        label: 'Avatar border',
        detail: '',
        testID: 'sidebar-avatar-stroke',
        target: { file: 'kelpi', key: 'sidebar-avatar-stroke' },
        default: 0.45,
        min: 0,
        max: 1,
        step: 0.05,
        format: settingsPercentLabel,
        read: (settings) => settings.chrome.sidebarAvatarStroke,
        encode: (value) => value.toFixed(2)
    },
    {
        id: 'appearance.sidebarGroupStroke',
        sectionID: 'appearance',
        groupID: 'appearance-sidebar-style',
        kind: 'slider',
        label: 'Group band border',
        detail: '',
        testID: 'sidebar-group-stroke',
        target: { file: 'kelpi', key: 'sidebar-group-stroke' },
        default: 0,
        min: 0,
        max: 1,
        step: 0.05,
        format: settingsPercentLabel,
        read: (settings) => settings.chrome.sidebarGroupStroke,
        encode: (value) => value.toFixed(2)
    },
    {
        id: 'appearance.backgroundOpacity',
        sectionID: 'appearance',
        groupID: 'appearance-terminal',
        kind: 'slider',
        label: 'Background opacity',
        // APP-012 / SET-049: panes follow the value immediately; the WINDOW's own transparency is
        // fixed when Electron creates it, so crossing 1.0 takes a relaunch. Said here rather than
        // discovered.
        detail: 'Blended into every pane fill as rgba(background, opacity). Below 1 the window itself becomes transparent on the next launch.',
        testID: 'terminal-opacity',
        target: { file: 'ghostty', key: 'background-opacity' },
        default: 1,
        min: 0.1,
        max: 1,
        step: 0.05,
        format: settingsPercentLabel,
        read: (settings) => settings.appearance.backgroundOpacity,
        encode: (value) => value.toFixed(2)
    },
    {
        id: 'appearance.fontFamily',
        sectionID: 'appearance',
        groupID: 'appearance-terminal',
        kind: 'text',
        label: 'Font family',
        detail: "Blank means the renderer's own default.",
        testID: 'terminal-font-family',
        target: { file: 'ghostty', key: 'font-family' },
        default: '',
        placeholder: 'default',
        maxLength: 1024,
        read: (settings) => settings.appearance.fontFamily ?? '',
        // A blank field REMOVES the key rather than writing an empty one: `null` is how
        // `set-ghostty-setting` says "drop every line for this key", which is what returns the
        // pane to the renderer's own default.
        encode: (value) => (value.trim() === '' ? null : value.trim())
    },
    {
        id: 'appearance.fontSize',
        sectionID: 'appearance',
        groupID: 'appearance-terminal',
        kind: 'slider',
        label: 'Font size',
        detail: 'Every terminal pane without a size of its own. ⌘0 puts a resized pane back on this.',
        testID: 'terminal-font-size',
        target: { file: 'ghostty', key: 'font-size' },
        default: SETTINGS_TERMINAL_FONT_SIZE_DEFAULT,
        min: 8,
        max: 32,
        step: 1,
        format: settingsPixelLabel,
        read: (settings) => settings.appearance.fontSize ?? SETTINGS_TERMINAL_FONT_SIZE_DEFAULT,
        encode: (value) => String(Math.round(value))
    },
    {
        id: 'appearance.fontSizeScope',
        sectionID: 'appearance',
        groupID: 'appearance-terminal',
        kind: 'segmented',
        label: '⌘+ and ⌘- resize',
        detail: 'Focused pane gives that pane a size of its own and leaves the rest alone. All panes changes the Font size above, so every terminal follows.',
        testID: 'terminal-font-size-scope',
        target: { file: 'kelpi', key: 'font-size-scope' },
        default: 'pane',
        choices: FONT_SIZE_SCOPE_CHOICES,
        read: (settings) => settings.general.fontSizeScope,
        encode: (value) => value
    },
    {
        id: 'appearance.rowHeight',
        sectionID: 'appearance',
        groupID: 'appearance-terminal',
        kind: 'slider',
        label: 'Row height',
        keywords: ['line height', 'line spacing', 'row spacing', 'cell height'],
        detail: "Height added to every terminal row, as a percentage of the font's own row height - ghostty's adjust-cell-height. A negative value tightens rows by up to 2 pixels.",
        testID: 'terminal-row-height',
        target: { file: 'ghostty', key: 'adjust-cell-height' },
        default: 0,
        min: SETTINGS_ROW_HEIGHT_MIN,
        max: SETTINGS_ROW_HEIGHT_MAX,
        step: SETTINGS_ROW_HEIGHT_STEP,
        format: settingsSignedPercentLabel,
        // A pixel value has no position on a percentage slider, so the row reads 0 and `caption`
        // below says what is in effect. Turning pixels into a percentage here would need the
        // font's measured row height and the display's scale, neither of which this module has.
        read: (settings) => {
            const adjust = settings.appearance.cellHeightAdjust;
            return adjust !== null && adjust.unit === 'percent' ? adjust.value : 0;
        },
        caption: (settings) => {
            const adjust = settings.appearance.cellHeightAdjust;
            if (adjust === null || adjust.unit !== 'px') return undefined;
            const pixels = `${adjust.value > 0 ? '+' : ''}${String(adjust.value)}`;
            return `The ghostty config sets ${pixels} pixels (adjust-cell-height = ${String(adjust.value)}), which this slider cannot show. Moving it replaces that with a percentage.`;
        },
        // 0 REMOVES the key rather than writing `0%`: no adjustment is what an unset key means,
        // and a file that never asked for one should not grow a line because a slider passed 0.
        encode: (value) => (Math.round(value) === 0 ? null : `${String(Math.round(value))}%`)
    },
    {
        id: 'appearance.windowPaddingX',
        sectionID: 'appearance',
        groupID: 'appearance-terminal',
        kind: 'slider',
        label: 'Padding (horizontal)',
        detail: "Pixels kept clear at the pane's left and right edges - ghostty's window-padding-x.",
        testID: 'terminal-padding-x',
        target: { file: 'ghostty', key: 'window-padding-x' },
        default: SETTINGS_TERMINAL_PADDING_DEFAULT,
        min: 0,
        max: 32,
        step: 1,
        format: settingsPixelLabel,
        read: (settings) => settings.appearance.windowPaddingX ?? SETTINGS_TERMINAL_PADDING_DEFAULT,
        encode: (value) => String(Math.round(value))
    },
    {
        id: 'appearance.windowPaddingY',
        sectionID: 'appearance',
        groupID: 'appearance-terminal',
        kind: 'slider',
        label: 'Padding (vertical)',
        detail: "Pixels between the pane's top edge and row 1 - ghostty's window-padding-y. The bottom edge keeps the sub-cell remainder.",
        testID: 'terminal-padding-y',
        target: { file: 'ghostty', key: 'window-padding-y' },
        default: SETTINGS_TERMINAL_PADDING_DEFAULT,
        min: 0,
        max: 32,
        step: 1,
        format: settingsPixelLabel,
        read: (settings) => settings.appearance.windowPaddingY ?? SETTINGS_TERMINAL_PADDING_DEFAULT,
        encode: (value) => String(Math.round(value))
    },
    {
        id: 'appearance.searchMatchColor',
        sectionID: 'appearance',
        groupID: 'appearance-search',
        kind: 'color',
        label: 'Match',
        detail: 'Every match that is not the current one.',
        testID: 'search-match-color',
        target: { file: 'kelpi', key: 'search-match-color' },
        default: DEFAULT_WS_CHROME_SETTINGS.searchMatchColor,
        read: (settings) => settings.chrome.searchMatchColor,
        encode: (value) => value.toLowerCase()
    },
    {
        id: 'appearance.searchMatchTextColor',
        sectionID: 'appearance',
        groupID: 'appearance-search',
        kind: 'color',
        label: 'Match text',
        detail: '',
        testID: 'search-match-text-color',
        target: { file: 'kelpi', key: 'search-match-text-color' },
        default: DEFAULT_WS_CHROME_SETTINGS.searchMatchTextColor,
        read: (settings) => settings.chrome.searchMatchTextColor,
        encode: (value) => value.toLowerCase()
    },
    {
        id: 'appearance.searchMatchCurrentColor',
        sectionID: 'appearance',
        groupID: 'appearance-search',
        kind: 'color',
        label: 'Current match',
        detail: 'The one Return jumps to.',
        testID: 'search-match-current-color',
        target: { file: 'kelpi', key: 'search-match-current-color' },
        default: DEFAULT_WS_CHROME_SETTINGS.searchMatchCurrentColor,
        read: (settings) => settings.chrome.searchMatchCurrentColor,
        encode: (value) => value.toLowerCase()
    },
    {
        id: 'appearance.searchMatchCurrentTextColor',
        sectionID: 'appearance',
        groupID: 'appearance-search',
        kind: 'color',
        label: 'Current match text',
        detail: '',
        testID: 'search-match-current-text-color',
        target: { file: 'kelpi', key: 'search-match-current-text-color' },
        default: DEFAULT_WS_CHROME_SETTINGS.searchMatchCurrentTextColor,
        read: (settings) => settings.chrome.searchMatchCurrentTextColor,
        encode: (value) => value.toLowerCase()
    },
    {
        id: 'appearance.showSystemStats',
        sectionID: 'appearance',
        groupID: 'appearance-status-bar',
        kind: 'toggle',
        label: 'Show system stats',
        detail: '',
        testID: 'stats-master-toggle',
        rowTestID: 'stats-master-row',
        target: { file: 'kelpi', key: 'show-system-stats' },
        default: true,
        read: (settings) => settings.chrome.showSystemStats,
        encode: BOOLEAN
    },
    {
        id: 'appearance.showSystemStatGraphs',
        sectionID: 'appearance',
        groupID: 'appearance-status-bar',
        kind: 'toggle',
        label: 'Show mini graphs',
        detail: '',
        testID: 'stats-graphs-toggle',
        rowTestID: 'stats-graphs-row',
        target: { file: 'kelpi', key: 'show-system-stat-graphs' },
        default: false,
        // The whole graph block is behind the master toggle (SET-042/043), so these three rows are
        // absent while it is off rather than disabled: a row that is not on screen cannot be
        // committed, which `commitField` re-checks against a fresh snapshot.
        visible: (settings) => settings.chrome.showSystemStats,
        read: (settings) => settings.chrome.showSystemStatGraphs,
        encode: BOOLEAN
    },
    {
        id: 'appearance.sparklineStyle',
        sectionID: 'appearance',
        groupID: 'appearance-status-bar',
        kind: 'segmented',
        label: 'Graph style',
        detail: '',
        testID: 'sparkline-style',
        target: { file: 'kelpi', key: 'sparkline-style' },
        default: 'line',
        choices: SPARKLINE_STYLE_CHOICES,
        visible: (settings) => settings.chrome.showSystemStats,
        read: (settings) => settings.chrome.sparklineStyle,
        encode: (value) => value
    },
    {
        id: 'appearance.sparklineWidth',
        sectionID: 'appearance',
        groupID: 'appearance-status-bar',
        kind: 'slider',
        label: 'Graph width',
        detail: '',
        testID: 'sparkline-width',
        target: { file: 'kelpi', key: 'sparkline-width' },
        default: 28,
        min: 16,
        max: 80,
        step: 2,
        // L82: a bare 16…80 does not need a percentage's column, and the readout is narrowed to 32
        // in `FieldRenderer`'s presentation table for the same reason.
        format: settingsWholeLabel,
        visible: (settings) => settings.chrome.showSystemStats,
        read: (settings) => settings.chrome.sparklineWidth,
        encode: (value) => String(Math.round(value))
    }
] satisfies readonly SettingsFieldDefinition[]);

const BY_ID: ReadonlyMap<string, SettingsFieldDefinition> = new Map(
    SETTINGS_FIELD_DEFINITIONS.map((definition) => [definition.id, definition])
);

/** The definition for a field id, or undefined. Host-only: it carries the write target. */
export function settingsFieldDefinition(id: string): SettingsFieldDefinition | undefined {
    return BY_ID.get(id);
}

/** The fields of one section that are on screen under these settings, in table order. */
export function settingsFieldsInSection(
    sectionID: SettingsSectionID,
    settings: WsSettingsSnapshot
): readonly SettingsFieldDefinition[] {
    return SETTINGS_FIELD_DEFINITIONS.filter(
        (definition) => definition.sectionID === sectionID && isVisible(definition, settings)
    );
}

/**
 * A non-writeable search hit. It deliberately has no field id, read function or write target:
 * search navigates to a control the bundled panel already owns, it does not become another edit
 * path into settings.
 */
export interface SettingsIndexEntry {
    readonly sectionID: SettingsSectionID;
    readonly groupID: string;
    readonly label: string;
    readonly detail: string;
    readonly testID: string;
    readonly keywords?: readonly string[] | undefined;
}

/**
 * Hand-built rows which are not in `SETTINGS_FIELD_DEFINITIONS`.
 *
 * Keep this explicit. A field descriptor is intentionally one write target; these rows either
 * write several values, are derived, or are verbs and must never be smuggled into that table.
 */
export const SETTINGS_INDEX_EXTRAS: readonly SettingsIndexEntry[] = Object.freeze(([
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Window gaps', detail: 'Change the window gaps colour in the current appearance palette.', testID: 'chrome-color-windowBackground', keywords: ['color', 'colour', 'background'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Sidebar', detail: 'Change the sidebar colour in the current appearance palette.', testID: 'chrome-color-sidebarBackground', keywords: ['color', 'colour', 'background'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Status bar / footer', detail: 'Change the status bar / footer colour in the current appearance palette.', testID: 'chrome-color-footerBackground', keywords: ['color', 'colour', 'background'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Pane header / title bar', detail: 'Change the pane header / title bar colour in the current appearance palette.', testID: 'chrome-color-headerBackground', keywords: ['color', 'colour', 'background'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Surface (Settings, sheets, palette)', detail: 'Change the surface (settings, sheets, palette) colour in the current appearance palette.', testID: 'chrome-color-surfaceBackground', keywords: ['color', 'colour', 'background'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Sidebar highlight', detail: 'Change the sidebar highlight colour in the current appearance palette.', testID: 'chrome-color-accent', keywords: ['color', 'colour', 'background'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Pane focus', detail: 'Change the pane focus colour in the current appearance palette.', testID: 'chrome-color-paneFocus', keywords: ['color', 'colour', 'background'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Dividers / borders', detail: 'Change the dividers / borders colour in the current appearance palette.', testID: 'chrome-color-divider', keywords: ['color', 'colour', 'background'] },
    { sectionID: 'appearance', groupID: 'appearance-agent-colors', label: 'Running', detail: 'Change the running colour in the current appearance palette.', testID: 'chrome-color-statusRunning', keywords: ['color', 'colour', 'agent'] },
    { sectionID: 'appearance', groupID: 'appearance-agent-colors', label: 'Awaiting input', detail: 'Change the awaiting input colour in the current appearance palette.', testID: 'chrome-color-statusWaiting', keywords: ['color', 'colour', 'agent'] },
    { sectionID: 'appearance', groupID: 'appearance-agent-colors', label: 'Inactive', detail: 'Change the inactive colour in the current appearance palette.', testID: 'chrome-color-statusInactive', keywords: ['color', 'colour', 'agent'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'CPU', detail: 'Show this system metric in the status bar.', testID: 'stats-kind-cpu', keywords: ['metric', 'system stats'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'Memory', detail: 'Show this system metric in the status bar.', testID: 'stats-kind-memory', keywords: ['metric', 'system stats'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'Load average', detail: 'Show this system metric in the status bar.', testID: 'stats-kind-load', keywords: ['metric', 'system stats'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'Network', detail: 'Show this system metric in the status bar.', testID: 'stats-kind-network', keywords: ['metric', 'system stats'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'Disk I/O', detail: 'Show this system metric in the status bar.', testID: 'stats-kind-diskIO', keywords: ['metric', 'system stats'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'Disk space', detail: 'Show this system metric in the status bar.', testID: 'stats-kind-diskSpace', keywords: ['metric', 'system stats'] },
    { sectionID: 'keybindings', groupID: 'global-hotkey-section', label: 'Global hotkey', detail: 'Record a system-wide shortcut to show Kelpi.', testID: 'global-hotkey-row', keywords: ['shortcut', 'keyboard', 'hotkey'] },
    { sectionID: 'keybindings', groupID: 'global-hotkey-section', label: 'Press again to hide', detail: 'Press the global shortcut again to hide Kelpi.', testID: 'global-hotkey-repress-row', keywords: ['shortcut', 'keyboard', 'hotkey'] },
    { sectionID: 'keybindings', groupID: 'global-hotkey-section', label: 'Clear the global hotkey', detail: 'Remove the current system-wide shortcut.', testID: 'global-hotkey-clear', keywords: ['shortcut', 'keyboard', 'hotkey'] },
    { sectionID: 'keybindings', groupID: 'global-hotkey-section', label: 'Record global hotkey', detail: 'Choose a system-wide keyboard shortcut.', testID: 'global-hotkey-record', keywords: ['shortcut', 'keyboard', 'hotkey'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Profile name', detail: 'Rename the selected terminal profile.', testID: 'profile-name', keywords: ['environment', 'env'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Remove profile', detail: 'Select a non-default profile to remove it; the default profile cannot be removed.', testID: 'profiles-list', keywords: ['environment', 'env'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Marker variable key', detail: 'The automatic profile marker variable name.', testID: 'profile-marker-key', keywords: ['environment', 'env'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Marker variable value', detail: 'The automatic marker always follows the profile name.', testID: 'profile-marker-value', keywords: ['environment', 'env'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Add variable', detail: 'Add an environment variable to the selected profile.', testID: 'profile-var-add', keywords: ['environment', 'env'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Remove variable', detail: 'Select a profile, then remove an environment variable from its list.', testID: 'profile-detail', keywords: ['environment', 'env'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Variable key', detail: 'Select a profile to edit its environment variable keys.', testID: 'profile-detail', keywords: ['environment', 'env'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Variable value', detail: 'Select a profile to edit its environment variable values.', testID: 'profile-detail', keywords: ['environment', 'env'] },
    { sectionID: 'labels', groupID: 'label-presets', label: 'Rename label', detail: 'Choose a label name to edit it.', testID: 'label-presets', keywords: ['tag', 'reorder'] },
    { sectionID: 'labels', groupID: 'label-presets', label: 'Move label up', detail: 'Choose a label and move it earlier in the list.', testID: 'label-presets', keywords: ['tag', 'reorder'] },
    { sectionID: 'labels', groupID: 'label-presets', label: 'Move label down', detail: 'Choose a label and move it later in the list.', testID: 'label-presets', keywords: ['tag', 'reorder'] },
    { sectionID: 'web', groupID: 'settings-favourites', label: 'Move favourite up', detail: 'Choose a saved web address and change its position.', testID: 'settings-favourites', keywords: ['bookmark', 'reorder'] },
    { sectionID: 'web', groupID: 'settings-favourites', label: 'Move favourite down', detail: 'Choose a saved web address and change its position.', testID: 'settings-favourites', keywords: ['bookmark', 'reorder'] },
    { sectionID: 'remote', groupID: 'remote-daemons-registry', label: 'Trust plugins with navigation', detail: 'Allow a saved host’s plugins to read hosts and workspaces and switch this window’s workspace selection.', testID: 'remote-daemon-navigation-trust', keywords: ['remote', 'trust', 'permission', 'plugins', 'navigation'] },
    { sectionID: 'remote', groupID: 'remote-daemons-registry', label: 'Remove daemon', detail: 'Choose a saved remote daemon connection to remove.', testID: 'remote-daemons-registry', keywords: ['remote', 'server'] },
    { sectionID: 'remote', groupID: 'remote-daemons-registry', label: 'Daemon name', detail: 'Name a new remote daemon connection.', testID: 'remote-daemon-add-name', keywords: ['remote', 'server'] },
    { sectionID: 'remote', groupID: 'remote-daemons-registry', label: 'Daemon URL', detail: 'Enter the remote daemon pairing URL.', testID: 'remote-daemon-add-url', keywords: ['remote', 'server'] },
    { sectionID: 'remote', groupID: 'remote-pair', label: 'Copy pairing link', detail: 'Pair a device first, then copy its connection link.', testID: 'remote-pair-copy', keywords: ['remote', 'device'] },
    { sectionID: 'remote', groupID: 'remote-pair', label: 'Pairing QR code', detail: 'Pair a device first, then scan its connection code.', testID: 'remote-pair-qr', keywords: ['remote', 'device'] },
    { sectionID: 'remote', groupID: 'remote-devices', label: 'Delete revoked device', detail: 'Choose a revoked device to remove its record.', testID: 'remote-devices', keywords: ['remote', 'server'] },
    { sectionID: 'general', groupID: 'general-network', label: 'TCP listener failed to bind', detail: 'Shows any reported TCP bind failure; Unix-socket clients are unaffected.', testID: 'tcp-bind-error', keywords: ['network', 'port', 'address in use'] },
    { sectionID: 'appearance', groupID: 'appearance-presets', label: 'Preset themes', detail: 'Apply a complete chrome palette.', testID: 'appearance-presets', keywords: ['theme', 'colour', 'color'] },
    { sectionID: 'appearance', groupID: 'appearance-share', label: 'Save & share', detail: 'Export, import, copy or paste a chrome theme.', testID: 'appearance-share', keywords: ['theme', 'export', 'import', 'code'] },
    { sectionID: 'appearance', groupID: 'appearance-share', label: 'Export theme', detail: 'Save the current chrome theme as a file.', testID: 'theme-export', keywords: ['save'] },
    { sectionID: 'appearance', groupID: 'appearance-share', label: 'Import theme', detail: 'Load a saved chrome theme file.', testID: 'theme-import', keywords: ['open'] },
    { sectionID: 'appearance', groupID: 'appearance-share', label: 'Copy theme code', detail: 'Copy a shareable chrome-theme code.', testID: 'theme-copy-code', keywords: ['share'] },
    { sectionID: 'appearance', groupID: 'appearance-share', label: 'Paste theme code', detail: 'Apply a shareable chrome-theme code from the clipboard.', testID: 'theme-paste-code', keywords: ['share'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Chrome colours', detail: 'Edit the window chrome colour map.', testID: 'appearance-colors', keywords: ['colors', 'palette', 'sidebar', 'title bar'] },
    { sectionID: 'appearance', groupID: 'appearance-colors', label: 'Reset chrome colours', detail: 'Restore the chrome colour map.', testID: 'chrome-colors-reset', keywords: ['reset', 'colors'] },
    { sectionID: 'appearance', groupID: 'appearance-agent-colors', label: 'Agent status colours', detail: 'Set each agent-state colour.', testID: 'appearance-agent-colors', keywords: ['colors', 'badge', 'dot'] },
    { sectionID: 'appearance', groupID: 'appearance-sidebar-style', label: 'Group band fill', detail: 'Controls the workspace group header background fill; it can follow the appearance preset.', testID: 'sidebar-group-fill', keywords: ['group', 'workspace group', 'header', 'background', 'opacity'] },
    { sectionID: 'appearance', groupID: 'appearance-terminal', label: 'Theme', detail: 'Choose the terminal theme and let it own the terminal background.', testID: 'terminal-theme', keywords: ['terminal'] },
    { sectionID: 'appearance', groupID: 'appearance-terminal', label: 'Background colour', detail: 'Set the terminal background when no terminal theme is selected.', testID: 'terminal-background', keywords: ['color', 'terminal'] },
    { sectionID: 'appearance', groupID: 'appearance-terminal', label: 'Resolved appearance', detail: 'Shows whether the daemon resolved panes as light or dark.', testID: 'appearance-bucket', keywords: ['light', 'dark'] },
    { sectionID: 'appearance', groupID: 'appearance-search', label: 'Preview', detail: 'Preview ordinary and current search-match colours.', testID: 'search-preview-row', keywords: ['find', 'highlight', 'search'] },
    { sectionID: 'appearance', groupID: 'appearance-search', label: 'Reset search colours', detail: 'Restore the search highlight colours.', testID: 'search-colors-reset', keywords: ['find', 'highlight', 'reset'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'System stats shown', detail: 'Choose the individual status-bar metrics to show.', testID: 'stats-kinds', keywords: ['cpu', 'memory', 'network', 'metric'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'Mini graphs', detail: 'Configure status-bar graph colours and style.', testID: 'stats-graphs', keywords: ['sparkline'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'Graph colour', detail: 'Set the status-bar sparkline colour.', testID: 'sparkline-color', keywords: ['sparkline', 'color'] },
    { sectionID: 'appearance', groupID: 'appearance-status-bar', label: 'Reset graph colour', detail: 'Return the sparkline colour to its adaptive default.', testID: 'sparkline-color-reset', keywords: ['sparkline', 'reset'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Repository registry', detail: 'Filter, browse, scan and add repositories.', testID: 'registry-section', keywords: ['repo', 'git'] },
    { sectionID: 'repositories', groupID: 'auto-detect-section', label: 'Auto-detect from pane directories', detail: 'Register repositories found in terminal pane directories.', testID: 'auto-detect-row', keywords: ['repo', 'git'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Repository name', detail: 'Choose a repository and use Rename to edit its name.', testID: 'repo-list', keywords: ['repo', 'rename'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Filter repos', detail: 'Find a repository in the registry.', testID: 'repo-filter', keywords: ['search', 'repo'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Show auto-detected', detail: 'Include repositories detected from pane directories.', testID: 'repo-show-auto', keywords: ['repository', 'repo'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Repository path', detail: 'A directory to scan or add as a repository.', testID: 'repo-path', keywords: ['folder', 'directory'] },
    // #283: there is no separate chooser button. Add Repo (and Scan Directory) pressed with the path empty IS the chooser in the desktop app.
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Browse for folder', detail: 'Press Add Repo or Scan Directory with the path empty to choose a folder.', testID: 'repo-add', keywords: ['directory', 'choose', 'folder'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Scan directory', detail: 'Find repositories below a directory.', testID: 'repo-scan', keywords: ['folder', 'discover'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Add repository', detail: 'Register one repository directly.', testID: 'repo-add', keywords: ['repo', 'git'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Rename repository', detail: 'Choose a repository in the list to rename it.', testID: 'repo-list', keywords: ['repo'] },
    { sectionID: 'repositories', groupID: 'registry-section', label: 'Remove repository', detail: 'Choose a repository in the list to remove it.', testID: 'repo-list', keywords: ['repo', 'delete'] },
    { sectionID: 'labels', groupID: 'label-presets', label: 'Labels', detail: 'Define reusable workspace labels and their colours.', testID: 'label-presets', keywords: ['tag', 'color'] },
    { sectionID: 'labels', groupID: 'label-presets', label: 'New label', detail: 'Create a reusable workspace label.', testID: 'label-add', keywords: ['tag', 'add'] },
    { sectionID: 'labels', groupID: 'label-orphans', label: 'Labels not defined here', detail: 'Adopt labels already applied to workspaces.', testID: 'label-orphans', keywords: ['tag', 'workspace'] },
    { sectionID: 'labels', groupID: 'label-presets', label: 'Edit label colours', detail: 'Choose a label to edit its foreground and background colours.', testID: 'label-presets', keywords: ['tag', 'color'] },
    { sectionID: 'labels', groupID: 'label-presets', label: 'Remove label', detail: 'Choose a label to remove it from the list.', testID: 'label-presets', keywords: ['tag', 'delete'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Profiles', detail: 'Create and edit terminal profiles and environment variables.', testID: 'profiles-list-section', keywords: ['environment', 'variables'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Add profile', detail: 'Create a terminal profile.', testID: 'profile-add', keywords: ['new'] },
    { sectionID: 'profiles', groupID: 'profiles-list-section', label: 'Profile environment variables', detail: 'Add, edit and remove variables for a terminal profile.', testID: 'profile-detail', keywords: ['environment', 'env'] },
    { sectionID: 'web', groupID: 'settings-favourites', label: 'Favourites', detail: 'Rename, reorder and remove saved web addresses.', testID: 'settings-favourites', keywords: ['bookmark', 'url'] },
    { sectionID: 'web', groupID: 'settings-favourites', label: 'Rename favourite', detail: 'Change a saved web address title.', testID: 'settings-favourites', keywords: ['bookmark', 'url'] },
    { sectionID: 'web', groupID: 'settings-favourites', label: 'Remove favourite', detail: 'Delete a saved web address.', testID: 'settings-favourites', keywords: ['bookmark', 'url', 'delete'] },
    { sectionID: 'remote', groupID: 'remote-tailnet', label: 'Tailnet status', detail: 'Check Tailnet reachability for remote access.', testID: 'remote-tailnet', keywords: ['network', 'vpn'] },
    { sectionID: 'remote', groupID: 'remote-tailnet', label: 'Status', detail: 'Check Tailnet reachability for remote access.', testID: 'remote-tailnet-status', keywords: ['network', 'vpn'] },
    { sectionID: 'remote', groupID: 'remote-pair', label: 'Pair a device', detail: 'Pair another device to this Kelpi daemon.', testID: 'remote-pair', keywords: ['remote', 'device'] },
    { sectionID: 'remote', groupID: 'remote-pair', label: 'Device name', detail: 'Name the device being paired.', testID: 'remote-pair-name', keywords: ['remote'] },
    { sectionID: 'remote', groupID: 'remote-pair', label: 'Over the tailnet', detail: 'Prefer a Tailnet route when pairing a device.', testID: 'remote-pair-tailnet', keywords: ['network', 'vpn'] },
    { sectionID: 'remote', groupID: 'remote-devices', label: 'Paired devices', detail: 'Review and revoke paired devices.', testID: 'remote-devices', keywords: ['remote'] },
    { sectionID: 'remote', groupID: 'remote-devices', label: 'Revoke paired device', detail: 'Choose a paired device to revoke its remote-access permission.', testID: 'remote-devices', keywords: ['remote', 'delete'] },
    { sectionID: 'remote', groupID: 'remote-daemons-registry', label: 'Daemons', detail: 'Manage saved remote daemon connections.', testID: 'remote-daemons-registry', keywords: ['remote', 'server'] },
    { sectionID: 'remote', groupID: 'remote-daemons-registry', label: 'Add a daemon', detail: 'Save a remote daemon connection.', testID: 'remote-daemon-add', keywords: ['remote', 'server'] },
    { sectionID: 'plugins', groupID: 'settings-tab-plugins', label: 'Plugin management', detail: 'Manage installed Settings presenters and plugins.', testID: 'settings-tab-plugins', keywords: ['extension'] },
    { sectionID: 'keybindings', groupID: 'keybindings-footer', label: 'Reset all keybindings', detail: 'Restore every keyboard shortcut to its default.', testID: 'reset-all-keybindings', keywords: ['shortcut', 'keyboard', 'reset'] }
] satisfies SettingsIndexEntry[]).map((entry) => Object.freeze({
    ...entry,
    ...(entry.keywords === undefined ? {} : { keywords: Object.freeze(entry.keywords) })
})));

const KEYBINDING_INDEX_ENTRIES: readonly SettingsIndexEntry[] = ACTION_CATALOG
    .filter((entry) => VISIBLE_CATEGORIES.includes(entry.category))
    .flatMap((entry) => [
        Object.freeze({
            sectionID: 'keybindings' as const,
            groupID: entry.category,
            label: entry.label,
            detail: `${entry.category} keyboard shortcut.`,
            testID: `keybinding-row-${entry.action}`,
            keywords: Object.freeze(['shortcut', 'keyboard', 'hotkey'])
        }),
        Object.freeze({
            sectionID: 'keybindings' as const,
            groupID: entry.category,
            label: `Reset shortcut: ${entry.label}`,
            detail: 'Restore this keyboard shortcut to its default.',
            testID: `keybinding-reset-${entry.action}`,
            keywords: Object.freeze(['shortcut', 'keyboard', 'hotkey', 'reset'])
        })
    ]);

/** Every searchable Settings control; the host groups matches in section order. */
export const SETTINGS_INDEX: readonly SettingsIndexEntry[] = Object.freeze([
    ...SETTINGS_FIELD_DEFINITIONS.map((field) =>
        Object.freeze({
            sectionID: field.sectionID,
            groupID: field.groupID,
            label: field.label,
            detail: field.captionFrom === 'transport' ? 'Enable or inspect the TCP control listener.' : field.detail,
            testID: field.rowTestID ?? field.testID,
            ...(field.keywords === undefined ? {} : { keywords: field.keywords })
        })
    ),
    ...SETTINGS_INDEX_EXTRAS,
    ...KEYBINDING_INDEX_ENTRIES
]);

/** Pure, token-based search used by the desktop and phone settings hosts. */
export function searchSettingsIndex(query: string): readonly SettingsIndexEntry[] {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];
    return SETTINGS_INDEX.filter((entry) => {
        const section = settingsSection(entry.sectionID)?.title ?? '';
        const group = SETTINGS_GROUPS.find((candidate) => candidate.id === entry.groupID);
        const haystack = [entry.label, entry.detail, section, group?.title ?? '', group?.hint ?? '', ...(group?.keywords ?? []), ...(entry.keywords ?? [])]
            .join(' ')
            .toLocaleLowerCase();
        return terms.every((term) => haystack.includes(term));
    });
}

export function isVisible(definition: SettingsFieldDefinition, settings: WsSettingsSnapshot): boolean {
    return definition.visible === undefined || definition.visible(settings);
}

/** The value a field currently holds, read out of the daemon's snapshot. */
export function settingsFieldValue(
    definition: SettingsFieldDefinition,
    settings: WsSettingsSnapshot
): SettingsFieldValue {
    return definition.read(settings);
}

/** The config-file text a value becomes. `null` REMOVES the key (ghostty's `set-ghostty-setting`). */
export function encodeSettingsFieldValue(
    definition: SettingsFieldDefinition,
    value: SettingsFieldValue
): string | null {
    switch (definition.kind) {
        case 'toggle':
            if (typeof value !== 'boolean') throw new Error(`${definition.label} is a switch.`);
            return definition.encode(value);
        case 'number':
        case 'slider':
            if (typeof value !== 'number') throw new Error(`${definition.label} takes a number.`);
            return definition.encode(value);
        default:
            if (typeof value !== 'string') throw new Error(`${definition.label} takes text.`);
            return definition.encode(value);
    }
}

/**
 * The TCP listener row's caption: what the config file ASKED for, against what the daemon DID.
 *
 * `GeneralTab.tsx`'s `tcpListenerDetail` in every branch but one, and the exception is the point of
 * moving it here: the failed-bind sentence drops the OS text. The shipped row read `Port 19400
 * unavailable: listen EADDRINUSE: address already in use 127.0.0.1:19400. Unix-socket clients are
 * unaffected.`, and that error belongs to the host's own `tcp-bind-error` row, which still prints
 * it in full under the section. A caption is projected; that row is not.
 */
export function settingsTransportCaption(
    settings: WsSettingsSnapshot,
    status: SettingsTransportStatus | null
): string {
    const configured = settings.general.tcpPort;
    if (status !== null && status.state === 'listening')
        // What the listener DID outranks what the file asks for: a daemon started with an explicit
        // port is genuinely listening even when this config file says nothing, and the row says so.
        return configured > 0
            ? `Listening on ${status.host}:${String(status.port)}.`
            : `Listening on ${status.host}:${String(status.port)} - this daemon was started with an explicit port, not from this config file.`;
    if (status !== null && status.state === 'failed')
        return `Port ${String(status.port)} is unavailable. Unix-socket clients are unaffected.`;
    if (configured <= 0) return 'Disabled - the Unix control socket is the only transport.';
    if (status === null) return `Listening on 127.0.0.1:${String(configured)} (as of daemon start).`;
    // The daemon spoke and has no TCP listener at all: the config changed after it started.
    return `Port ${String(configured)} takes effect on the next daemon start - this daemon started with no TCP listener.`;
}

/** A field's caption under these settings: its own `caption` when that has something to say, else `detail`. */
export function settingsFieldCaption(definition: SettingsFieldDefinition, settings: WsSettingsSnapshot): string {
    return definition.caption?.(settings) ?? definition.detail;
}

/** What the surface overlays onto the catalog data: the live edit state for one field. */
export interface SettingsFieldState {
    readonly detail?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly busy?: boolean | undefined;
    readonly error?: string | undefined;
    readonly draft?: string | undefined;
}

/**
 * Definition plus snapshot plus edit state, as the descriptor a renderer sees.
 *
 * The write target is not among the fields copied, here or in `settingsFieldDescriptor`: this
 * builder is where the two halves meet, and it is deliberately the narrow place to audit.
 */
export function describeSettingsField(
    definition: SettingsFieldDefinition,
    settings: WsSettingsSnapshot,
    state: SettingsFieldState = {}
): SettingsFieldDescriptor {
    const base = {
        id: definition.id,
        sectionID: definition.sectionID,
        groupID: definition.groupID,
        label: definition.label,
        ...(definition.keywords === undefined ? {} : { keywords: definition.keywords }),
        detail: state.detail ?? settingsFieldCaption(definition, settings),
        testID: definition.testID,
        ...(definition.rowTestID === undefined ? {} : { rowTestID: definition.rowTestID }),
        ...(state.disabled === undefined ? {} : { disabled: state.disabled }),
        ...(state.busy === undefined ? {} : { busy: state.busy }),
        ...(state.error === undefined ? {} : { error: state.error }),
        ...(state.draft === undefined ? {} : { draft: state.draft })
    };
    switch (definition.kind) {
        case 'toggle':
            return Object.freeze({
                ...base,
                kind: 'toggle' as const,
                value: definition.read(settings),
                default: definition.default
            });
        case 'text':
            return Object.freeze({
                ...base,
                kind: 'text' as const,
                value: definition.read(settings),
                default: definition.default,
                maxLength: definition.maxLength,
                ...(definition.placeholder === undefined ? {} : { placeholder: definition.placeholder })
            });
        case 'number':
            return Object.freeze({
                ...base,
                kind: 'number' as const,
                value: definition.read(settings),
                default: definition.default,
                min: definition.min,
                max: definition.max,
                ...(definition.step === undefined ? {} : { step: definition.step })
            });
        case 'select':
        case 'segmented':
            return Object.freeze({
                ...base,
                kind: definition.kind,
                value: definition.read(settings),
                default: definition.default,
                choices: definition.choices
            });
        case 'slider': {
            const value = definition.read(settings);
            return Object.freeze({
                ...base,
                kind: 'slider' as const,
                value,
                default: definition.default,
                min: definition.min,
                max: definition.max,
                step: definition.step,
                valueLabel: definition.format(value)
            });
        }
        default:
            return Object.freeze({
                ...base,
                kind: 'color' as const,
                value: definition.read(settings),
                default: definition.default
            });
    }
}
