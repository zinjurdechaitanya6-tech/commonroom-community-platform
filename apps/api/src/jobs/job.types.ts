export const SEARCH_INDEX_QUEUE = 'search-index';
export const NOTIFICATIONS_QUEUE = 'notifications';
export const DIGEST_QUEUE = 'digest';
export const DIGEST_SCHEDULER_ID = 'daily-digest';
export const WEBHOOK_DELIVERY_QUEUE = 'webhook-delivery';

export interface SearchIndexJobData {
  kind: 'POST' | 'COMMENT';
  entityId: string;
}

export type NotificationJobData =
  | {
      kind: 'POST_CREATED';
      postId: string;
      workspaceId: string;
      actorId: string;
    }
  | {
      kind: 'COMMENT_CREATED';
      commentId: string;
      postId: string;
      workspaceId: string;
      actorId: string;
    }
  | {
      kind: 'MESSAGE_CREATED';
      messageId: string;
      roomId: string;
      workspaceId: string;
      actorId: string;
    };

export interface DigestJobData {
  referenceDateIso?: string;
}

export interface WebhookDeliveryJobData {
  workspaceId: string;
  eventType: 'POST_CREATED' | 'MESSAGE_CREATED';
  eventId: string;
  payload: Record<string, unknown>;
}
