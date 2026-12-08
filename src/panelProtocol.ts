export type PanelRequest =
  | { type: 'navigate'; commentId: string }
  | { type: 'reply'; commentId: string; text: string }
  | { type: 'resolve'; commentId: string; resolved: boolean }
  | { type: 'delete-thread'; commentId: string }
  | { type: 'delete-reply'; commentId: string; replyId: string }
  | { type: 'merge-tracked-changes'; commentId: string }
  | { type: 'apply-suggestion'; commentId: string }
  | { type: 'show-resolved'; visible: boolean }
  | { type: 'reveal-line'; line: number; row: number };

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function parsePanelRequest(data: unknown): PanelRequest | undefined {
  if (typeof data !== 'object' || data === null) {
    return undefined;
  }
  const request = data as Record<string, unknown>;
  const commentId = typeof request.commentId === 'string' && request.commentId
    ? request.commentId
    : undefined;
  switch (request.type) {
    case 'navigate':
      return commentId ? { type: 'navigate', commentId } : undefined;
    case 'reply':
      return commentId && typeof request.text === 'string' && request.text.trim()
        ? { type: 'reply', commentId, text: request.text.trim() }
        : undefined;
    case 'resolve':
      return commentId && typeof request.resolved === 'boolean'
        ? { type: 'resolve', commentId, resolved: request.resolved }
        : undefined;
    case 'delete-thread':
      return commentId ? { type: 'delete-thread', commentId } : undefined;
    case 'delete-reply':
      return commentId && typeof request.replyId === 'string' && request.replyId
        ? { type: 'delete-reply', commentId, replyId: request.replyId }
        : undefined;
    case 'merge-tracked-changes':
      return commentId ? { type: 'merge-tracked-changes', commentId } : undefined;
    case 'apply-suggestion':
      return commentId ? { type: 'apply-suggestion', commentId } : undefined;
    case 'show-resolved':
      return typeof request.visible === 'boolean'
        ? { type: 'show-resolved', visible: request.visible }
        : undefined;
    case 'reveal-line': {
      const row = request.row ?? 0;
      return isCount(request.line) && isCount(row)
        ? { type: 'reveal-line', line: request.line, row }
        : undefined;
    }
    default:
      return undefined;
  }
}
