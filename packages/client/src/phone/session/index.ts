/**
 * The session screen's dock and reader: the composer and the Text view (DESIGN.md 3.4).
 *
 * Built as self-contained components and not yet mounted; task B2 mounts them in the shell's
 * session dock and view slots. docs/phone-ui.md ("The composer", "The Text view") has the rules.
 */

export { PhoneComposer, SHIFT_TAB_BYTES, type PhoneComposerProps, type PhoneComposerSent } from './PhoneComposer';
export { PhoneTextView, TEXT_VIEW_POLL_MS, type PhoneTextViewProps } from './PhoneTextView';
export { composerKey, createComposerMemory, sharedComposerMemory, type ComposerMemory } from './composer-memory';
export { composerAgent, placeholderFor, type ComposerAgent, type ComposerPaneStatus, type SendMode } from './composer-send';
