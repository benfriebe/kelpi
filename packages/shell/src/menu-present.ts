/**
 * The one place the shell pops up a context menu.
 *
 * It exists for the reason `./notify-present.ts` does: a driver has to be able to see the menu,
 * and must not have it shown. A popup is modal on the machine's real pointer, so a scenario that
 * right-clicked a page would open a menu under the hand of whoever is using the computer. The
 * harness channel swaps the presenter for one that keeps the menu and shows nothing, and then
 * reads and clicks its rows (`./harness.ts`). A user's shell only ever has the real one.
 */

import type { Menu, PopupOptions } from 'electron';

export type MenuPresenter = (menu: Menu, options: PopupOptions) => void;

const electronPresenter: MenuPresenter = (menu, options) => {
    menu.popup(options);
};

let presenter: MenuPresenter = electronPresenter;

/** Show `menu` at the pointer. */
export function presentContextMenu(menu: Menu, options: PopupOptions): void {
    presenter(menu, options);
}

/** Swap the presenter and hand back the one that was there, so the caller can put it back. */
export function setMenuPresenter(next: MenuPresenter): MenuPresenter {
    const previous = presenter;
    presenter = next;
    return previous;
}
