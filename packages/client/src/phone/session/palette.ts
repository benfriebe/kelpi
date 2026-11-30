/**
 * Colours the session components need beyond `phoneStyle`: a mix helper and the stop red.
 *
 * Every colour is still a mix of the chrome tokens (`chrome/tokens.ts`), so the light and dark
 * presets carry through, except the red, which no token provides. It is the same red the phone's
 * danger rows already use (`phone/ui.tsx`), mixed down for a fill and a border.
 */

export const STOP_RED = '#E5484D';

export function mix(color: string, percent: number, base: string): string {
    return `color-mix(in srgb, ${color} ${String(percent)}%, ${base})`;
}
