/**
 * Entry for the chat lab (`./index.html`). DEV ONLY: nothing in the app imports this, and the
 * production build does not list the page, so it is served by `vite dev` and nowhere else.
 *
 * Unlike the session lab it connects to nothing: the chat's parts render invented items
 * (`../fixtures.ts`), so the page needs no token and never reaches a daemon. On a desktop window
 * it renders a note instead: the parts are phone-only (`chrome/form-factor.ts`), and
 * `?form=phone` is how a desktop browser asks to be treated as one.
 */

import { createRoot } from 'react-dom/client';

import { currentFormFactor } from '../../../chrome/form-factor';
import { loadTerminalFonts } from '../../../terminal';
import '../../../styles.css';
import { ChatLab, chatLabOptions } from './ChatLab';

const container = document.getElementById('root');

if (container !== null) {
    const root = createRoot(container);
    if (currentFormFactor() !== 'phone') {
        root.render(
            <p style={{ padding: 24, fontFamily: 'system-ui', color: '#9A9AA0' }}>
                The chat lab only renders at phone size. Open it on a phone, or add <code>&amp;form=phone</code> to the address.
            </p>
        );
    } else {
        void loadTerminalFonts();
        root.render(<ChatLab options={chatLabOptions(location.search)} />);
    }
}
