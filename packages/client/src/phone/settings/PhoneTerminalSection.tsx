/**
 * ── RESERVED FOR TASK B3 ────────────────────────────────────────────────────────────
 *
 * "Terminal on this phone" (DESIGN.md §3.8, prototype `Settings.dc.html`): the phone's own
 * terminal text size ("Pinch a terminal to change it", stored on the phone, never in daemon state)
 * and the key bar, Auto, Always or Never.
 *
 * Both settings belong to B3 (the key bar and the phone-local text size, on `main`), so this
 * section is mounted in its place in Settings (between Notifications and More) and draws nothing
 * until B3's work lands here. Fill this component in; `PhoneSettings.tsx` needs no change beyond
 * the props it hands down.
 */

import type { ReactElement } from 'react';

export function PhoneTerminalSection(): ReactElement | null {
    return null;
}
