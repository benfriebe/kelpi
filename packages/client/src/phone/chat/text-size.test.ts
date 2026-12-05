/**
 * Chat's text size (T8, §5.6): the steps, the clamp, the store under `kelpi.phone.chat-size`, and
 * every chat following a change at once.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { CHAT_TEXT_PX } from './style';
import { CHAT_TEXT_MAX, CHAT_TEXT_MIN, PHONE_CHAT_SIZE_KEY, clampChatTextSize, readChatTextSize, resetChatTextSizeForTests, stepChatTextSize, useChatTextSize, writeChatTextSize } from './text-size';

afterEach(() => {
    localStorage.removeItem(PHONE_CHAT_SIZE_KEY);
    resetChatTextSizeForTests();
});

describe('Chat text size', () => {
    it('steps from 12 px to 30 px, 200% of the default 15', () => {
        expect(CHAT_TEXT_MIN).toBe(12);
        expect(CHAT_TEXT_MAX).toBe(CHAT_TEXT_PX * 2);
        expect(stepChatTextSize(15, 1)).toBe(16);
        expect(stepChatTextSize(15, -1)).toBe(14);
        expect(stepChatTextSize(18, 1)).toBe(20);
        // A pinch leaves it between steps; A+ and A− go to the next one each way.
        expect(stepChatTextSize(19, 1)).toBe(20);
        expect(stepChatTextSize(19, -1)).toBe(18);
        expect(stepChatTextSize(30, 1)).toBe(30);
        expect(stepChatTextSize(12, -1)).toBe(12);
        expect(clampChatTextSize(40)).toBe(30);
        expect(clampChatTextSize(15.6)).toBe(16);
        expect(clampChatTextSize(Number.NaN)).toBe(15);
    });

    it('is kept on the phone, and the default is no entry at all', () => {
        expect(readChatTextSize()).toBeNull();
        writeChatTextSize(18);
        expect(localStorage.getItem(PHONE_CHAT_SIZE_KEY)).toBe('18');
        expect(readChatTextSize()).toBe(18);
        writeChatTextSize(15);
        expect(localStorage.getItem(PHONE_CHAT_SIZE_KEY)).toBeNull();
        localStorage.setItem(PHONE_CHAT_SIZE_KEY, 'large');
        expect(readChatTextSize()).toBeNull();
    });

    it('every chat follows a change at once', () => {
        const one = renderHook(() => useChatTextSize());
        const two = renderHook(() => useChatTextSize());
        expect(one.result.current).toBe(15);
        act(() => writeChatTextSize(22));
        expect(one.result.current).toBe(22);
        expect(two.result.current).toBe(22);
    });
});
