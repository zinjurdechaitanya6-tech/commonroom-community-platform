import type { ChatMessage } from './types';

/**
 * Merges incoming messages (history or realtime) into existing room state,
 * filtering to the target room, deduplicating by ID, and sorting chronologically.
 */
export function mergeRoomMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
  roomId: string,
): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();

  for (const msg of existing) {
    if (msg.roomId === roomId) {
      byId.set(msg.id, msg);
    }
  }

  for (const msg of incoming) {
    if (msg.roomId === roomId) {
      byId.set(msg.id, msg);
    }
  }

  return [...byId.values()].sort((a, b) => {
    const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return a.id.localeCompare(b.id);
  });
}
