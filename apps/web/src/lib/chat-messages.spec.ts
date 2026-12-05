import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeRoomMessages } from './chat-messages.ts';
import type { ChatMessage } from './types.ts';

function makeMsg(
  id: string,
  roomId: string,
  createdAt: string,
  body: string,
): ChatMessage {
  return {
    id,
    roomId,
    authorId: 'user_1',
    type: 'TEXT',
    body,
    createdAt,
    updatedAt: createdAt,
    author: {
      id: 'user_1',
      username: 'alice',
      displayName: 'Alice',
      avatarKey: null,
    },
  };
}

describe('mergeRoomMessages', () => {
  it('preserves a realtime message arriving before history resolves, deduplicates by ID, and sorts chronologically', () => {
    // 1. User switches to room_2: state cleared to []
    let state: ChatMessage[] = [];

    // 2. Realtime message arrives BEFORE history HTTP request resolves
    const realtimeMsg = makeMsg(
      'msg_3',
      'room_2',
      '2026-12-06T00:00:03.000Z',
      'Live message',
    );
    state = mergeRoomMessages(state, [realtimeMsg], 'room_2');
    assert.deepEqual(
      state.map((m) => m.id),
      ['msg_3'],
    );

    // 3. History resolves (newest-first, overlapping msg_3 + older msg_1, msg_2, plus stale msg from room_1)
    const historyItems = [
      makeMsg('msg_3', 'room_2', '2026-12-06T00:00:03.000Z', 'Live message'),
      makeMsg('msg_2', 'room_2', '2026-12-06T00:00:02.000Z', 'Second'),
      makeMsg('msg_1', 'room_2', '2026-12-06T00:00:01.000Z', 'First'),
      makeMsg('msg_other', 'room_1', '2026-12-06T00:00:00.000Z', 'Wrong room'),
    ];

    state = mergeRoomMessages(state, historyItems, 'room_2');

    assert.deepEqual(
      state.map((m) => m.id),
      ['msg_1', 'msg_2', 'msg_3'],
    );
  });
});
