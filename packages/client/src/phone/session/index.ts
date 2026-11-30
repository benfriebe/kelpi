/**
 * The session screen's own parts (DESIGN.md 3.4): the dock (the composer and the prompt tray), the
 * Text view, the wide-pane banner and their rules. The shell mounts them (`PhoneShell.tsx`'s
 * session); docs/phone-ui.md ("The dock", "The composer", "The Text view", "Wide panes") has the
 * rules.
 */

export { PhoneComposer, SHIFT_TAB_BYTES, queueHelp, type PhoneComposerProps, type PhoneComposerSent } from './PhoneComposer';
export { PhoneTextView, TEXT_VIEW_POLL_MS, type PhoneTextViewProps } from './PhoneTextView';
export { PhoneTray, type PhoneTrayProps } from './PhoneTray';
export { PhoneMirrorScroll, PhoneSizeBanner, usePaneMirror, type PaneMirror } from './PhoneSizeBanner';
export { composerKey, createComposerMemory, sharedComposerMemory, type ComposerMemory } from './composer-memory';
export { composerAgent, placeholderFor, type ComposerAgent, type ComposerPaneStatus, type SendMode } from './composer-send';
export { GRANT_CONFIRM_MS, grantAllows, isPersistentGrant, isTellChoice, trayModel, type TrayAnswer, type TrayModel } from './prompt-tray';
export { resetSizeBannerDismissals, sizeBannerShows, sizeBannerWords } from './size-banner';
