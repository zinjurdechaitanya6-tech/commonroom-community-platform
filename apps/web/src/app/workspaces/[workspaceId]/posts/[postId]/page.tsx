'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { MarkdownView } from '@/components/MarkdownView';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { CommentItem, PostItem, VoteDirection } from '@/lib/types';

interface CommentNode extends CommentItem {
  children: CommentNode[];
}

function buildCommentTree(items: CommentItem[]): CommentNode[] {
  const byId = new Map<string, CommentNode>();
  const roots: CommentNode[] = [];

  for (const item of items) {
    byId.set(item.id, { ...item, children: [] });
  }

  for (const node of byId.values()) {
    if (node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  return roots;
}

export default function PostDetailPage() {
  const params = useParams<{ workspaceId: string; postId: string }>();
  const { workspaceId, postId } = params;
  const { token, isLoading: authLoading } = useAuth();

  const [post, setPost] = useState<PostItem | null>(null);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [commentBody, setCommentBody] = useState('');
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const [postData, commentsData] = await Promise.all([
        api.getPost(token, postId),
        api.listComments(token, postId),
      ]);
      setPost(postData);
      setComments(commentsData.items);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Failed to load post');
    } finally {
      setLoading(false);
    }
  }, [token, postId]);

  useEffect(() => {
    if (!token) return;
    void loadData();
  }, [token, loadData]);

  const commentTree = useMemo(() => buildCommentTree(comments), [comments]);

  const handleVotePost = async (direction: VoteDirection) => {
    if (!token || !post) return;
    try {
      const res =
        post.viewerVote === direction
          ? await api.removePostVote(token, post.id)
          : await api.votePost(token, post.id, direction);
      setPost((prev) =>
        prev
          ? { ...prev, score: res.score, viewerVote: res.viewerVote }
          : prev,
      );
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Failed to vote');
    }
  };

  const handleVoteComment = async (
    comment: CommentItem,
    direction: VoteDirection,
  ) => {
    if (!token) return;
    try {
      const res =
        comment.viewerVote === direction
          ? await api.removeCommentVote(token, comment.id)
          : await api.voteComment(token, comment.id, direction);
      setComments((prev) =>
        prev.map((c) =>
          c.id === comment.id
            ? { ...c, score: res.score, viewerVote: res.viewerVote }
            : c,
        ),
      );
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Failed to vote');
    }
  };

  const handleCreateComment = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (!commentBody.trim()) {
      setCommentError('Comment text is required.');
      return;
    }

    setSubmitting(true);
    setCommentError(null);
    try {
      const created = await api.createComment(token, postId, {
        body: commentBody.trim(),
        ...(replyToId ? { parentId: replyToId } : {}),
      });
      setComments((prev) => [...prev, created]);
      setCommentBody('');
      setReplyToId(null);
    } catch (err: unknown) {
      setCommentError(
        err instanceof ApiError ? err.message : 'Failed to post comment',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const renderCommentNode = (node: CommentNode, depth = 0) => (
    <div
      key={node.id}
      className={`${depth > 0 ? 'ml-4 border-l-2 border-slate-200 pl-4 sm:ml-6' : ''} space-y-3`}
    >
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            {node.author ? `@${node.author.username}` : '[deleted]'} •{' '}
            <time dateTime={node.createdAt}>
              {new Date(node.createdAt).toLocaleString()}
            </time>
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label={`Upvote comment by ${node.author?.username ?? 'user'}`}
              aria-pressed={node.viewerVote === 'UP'}
              onClick={() => handleVoteComment(node, 'UP')}
              className={`rounded px-2 py-0.5 text-xs font-medium ${
                node.viewerVote === 'UP'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              ▲
            </button>
            <span className="min-w-6 text-center font-semibold text-slate-800">
              {node.score}
            </span>
            <button
              type="button"
              aria-label={`Downvote comment by ${node.author?.username ?? 'user'}`}
              aria-pressed={node.viewerVote === 'DOWN'}
              onClick={() => handleVoteComment(node, 'DOWN')}
              className={`rounded px-2 py-0.5 text-xs font-medium ${
                node.viewerVote === 'DOWN'
                  ? 'bg-rose-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              ▼
            </button>
            <button
              type="button"
              onClick={() => setReplyToId(node.id)}
              className="ml-2 text-xs font-medium text-indigo-600 hover:underline"
            >
              Reply
            </button>
          </div>
        </div>

        <div className="mt-2">
          <MarkdownView content={node.body} />
        </div>
      </div>

      {node.children.map((child) => renderCommentNode(child, depth + 1))}
    </div>
  );

  if (authLoading) {
    return (
      <AppShell workspaceId={workspaceId} activeTab="feed">
        <p className="text-sm text-slate-600" role="status">
          Loading session...
        </p>
      </AppShell>
    );
  }

  if (!token) {
    return (
      <AppShell workspaceId={workspaceId} activeTab="feed">
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm">
          Please{' '}
          <Link href="/login" className="text-indigo-600 underline">
            sign in
          </Link>{' '}
          to view this post.
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell workspaceId={workspaceId} activeTab="feed">
      <div className="space-y-6">
        <Link
          href={`/workspaces/${workspaceId}`}
          className="inline-block text-sm font-medium text-indigo-600 hover:underline"
        >
          ← Back to feed
        </Link>

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </div>
        ) : null}

        {loading || !post ? (
          <p className="text-sm text-slate-600" role="status">
            {loading ? 'Loading post...' : 'Post not found.'}
          </p>
        ) : (
          <>
            <article className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="rounded bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                  {post.category.name}
                </span>
                <span>
                  by {post.author ? `@${post.author.username}` : '[deleted]'}
                </span>
              </div>

              <h1 className="mt-2 text-2xl font-bold text-slate-950">
                {post.title}
              </h1>

              <div className="mt-4">
                <MarkdownView content={post.contentMd} />
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  aria-label="Upvote post"
                  aria-pressed={post.viewerVote === 'UP'}
                  onClick={() => handleVotePost('UP')}
                  className={`rounded-md px-3 py-1 text-xs font-medium ${
                    post.viewerVote === 'UP'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  ▲ Upvote
                </button>
                <span className="text-sm font-semibold text-slate-900">
                  Score: {post.score}
                </span>
                <button
                  type="button"
                  aria-label="Downvote post"
                  aria-pressed={post.viewerVote === 'DOWN'}
                  onClick={() => handleVotePost('DOWN')}
                  className={`rounded-md px-3 py-1 text-xs font-medium ${
                    post.viewerVote === 'DOWN'
                      ? 'bg-rose-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  ▼ Downvote
                </button>
              </div>
            </article>

            {/* Comment composer */}
            <form
              onSubmit={handleCreateComment}
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-5"
              noValidate
            >
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-slate-950">
                  {replyToId ? 'Reply to comment' : 'Add a comment'}
                </h2>
                {replyToId ? (
                  <button
                    type="button"
                    onClick={() => setReplyToId(null)}
                    className="text-xs text-slate-600 hover:underline"
                  >
                    Cancel reply
                  </button>
                ) : null}
              </div>

              {commentError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
                >
                  {commentError}
                </div>
              ) : null}

              <label htmlFor="comment-body" className="sr-only">
                Comment text
              </label>
              <textarea
                id="comment-body"
                rows={3}
                placeholder="Write a comment in Markdown..."
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />

              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {submitting ? 'Posting...' : 'Post Comment'}
              </button>
            </form>

            {/* Threaded comments */}
            <section aria-label="Comments" className="space-y-3">
              <h2 className="text-base font-semibold text-slate-950">
                Comments ({comments.length})
              </h2>
              {commentTree.length === 0 ? (
                <p className="text-sm text-slate-600">
                  No comments yet. Start the discussion!
                </p>
              ) : (
                <div className="space-y-3">
                  {commentTree.map((node) => renderCommentNode(node))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
