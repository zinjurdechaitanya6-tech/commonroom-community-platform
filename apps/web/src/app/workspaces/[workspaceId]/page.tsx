'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type {
  Category,
  FileAttachment,
  PaginatedResponse,
  PostItem,
  Tag,
} from '@/lib/types';

async function saveFeedSnapshot(
  userId: string,
  workspaceId: string,
  payload: PaginatedResponse<PostItem>,
): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
    navigator.serviceWorker.controller.postMessage({
      type: 'CACHE_FEED_SNAPSHOT',
      userId,
      workspaceId,
      payload,
    });
    return;
  }
  if (typeof window !== 'undefined' && 'caches' in window) {
    const cacheName = `commonroom-feed-v1:${userId}:${workspaceId}`;
    const cache = await window.caches.open(cacheName);
    const existing = await cache.keys();
    await Promise.all(existing.map((req) => cache.delete(req)));
    await cache.put(
      new Request(`/_offline_snapshot/${encodeURIComponent(workspaceId)}`),
      new Response(JSON.stringify(payload), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  }
}

async function readFeedSnapshot(
  userId: string,
  workspaceId: string,
): Promise<PaginatedResponse<PostItem> | null> {
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  const cacheName = `commonroom-feed-v1:${userId}:${workspaceId}`;
  const cache = await window.caches.open(cacheName);
  const match = await cache.match(
    `/_offline_snapshot/${encodeURIComponent(workspaceId)}`,
  );
  if (!match) return null;
  return (await match.json()) as PaginatedResponse<PostItem>;
}

export default function WorkspaceFeedPage() {
  const params = useParams<{ workspaceId: string }>();
  const workspaceId = params.workspaceId;
  const { token, user, isLoading: authLoading } = useAuth();

  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [posts, setPosts] = useState<PostItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [total, setTotal] = useState(0);
  const [categoryId, setCategoryId] = useState('');
  const [tagId, setTagId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offlineSnapshot, setOfflineSnapshot] = useState(false);

  // New post form
  const [showForm, setShowForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCategoryId, setNewCategoryId] = useState('');
  const [newTagIds, setNewTagIds] = useState<string[]>([]);
  const [newContentMd, setNewContentMd] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<
    FileAttachment[]
  >([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadTaxonomy = useCallback(async () => {
    if (!token) return;
    const [cats, tagList] = await Promise.all([
      api.listCategories(token, workspaceId),
      api.listTags(token, workspaceId),
    ]);
    setCategories(cats);
    setTags(tagList);
    if (cats.length > 0 && !newCategoryId) {
      setNewCategoryId(cats[0].id);
    }
  }, [token, workspaceId, newCategoryId]);

  const loadPosts = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.listPosts(token, workspaceId, {
        page,
        limit: 10,
        categoryId: categoryId || undefined,
        tagId: tagId || undefined,
      });
      setPosts(res.items);
      setTotal(res.meta.total);
      setTotalPages(res.meta.totalPages);
      setOfflineSnapshot(false);

      if (user && page === 1 && !categoryId && !tagId) {
        void saveFeedSnapshot(user.id, workspaceId, res).catch(() => {});
      }
    } catch (err: unknown) {
      const isNetworkFailure =
        (typeof navigator !== 'undefined' && !navigator.onLine) ||
        !(err instanceof ApiError);
      if (user && isNetworkFailure) {
        try {
          const snapshot = await readFeedSnapshot(user.id, workspaceId);
          if (snapshot) {
            setPosts(snapshot.items);
            setTotal(snapshot.meta.total);
            setTotalPages(snapshot.meta.totalPages);
            setOfflineSnapshot(true);
            setError(null);
            return;
          }
        } catch {
          // Fall through to error display
        }
      }
      setOfflineSnapshot(false);
      setError(err instanceof ApiError ? err.message : 'Failed to load posts');
    } finally {
      setLoading(false);
    }
  }, [token, user, workspaceId, page, categoryId, tagId]);

  useEffect(() => {
    if (!token) return;
    loadTaxonomy().catch((err: unknown) => {
      setError(
        err instanceof ApiError ? err.message : 'Failed to load categories',
      );
    });
  }, [token, loadTaxonomy]);

  useEffect(() => {
    if (!token) return;
    void loadPosts();
  }, [token, loadPosts]);

  const handleToggleNewTag = (id: string) => {
    setNewTagIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleUploadAttachment = async (file: File | null) => {
    if (!token || !file) return;
    setUploadingFile(true);
    setFormError(null);
    try {
      const uploaded = await api.uploadFile(token, workspaceId, file);
      setPendingAttachments((prev) => [...prev, uploaded]);
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiError ? err.message : 'Failed to upload file',
      );
    } finally {
      setUploadingFile(false);
    }
  };

  const handleCreatePost = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (!newTitle.trim() || !newContentMd.trim() || !newCategoryId) {
      setFormError('Title, category, and Markdown content are required.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      await api.createPost(token, workspaceId, {
        title: newTitle.trim(),
        contentMd: newContentMd.trim(),
        categoryId: newCategoryId,
        tagIds: newTagIds,
        attachmentIds: pendingAttachments.map((a) => a.id),
      });
      setNewTitle('');
      setNewContentMd('');
      setNewTagIds([]);
      setPendingAttachments([]);
      setShowForm(false);
      setPage(1);
      await loadPosts();
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiError ? err.message : 'Failed to create post',
      );
    } finally {
      setSubmitting(false);
    }
  };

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
          to view this workspace feed.
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell workspaceId={workspaceId} activeTab="feed">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-950">Workspace Feed</h1>
            <p className="text-xs text-slate-500">{total} total posts</p>
          </div>

          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-600"
          >
            {showForm ? 'Close form' : 'New Post'}
          </button>
        </div>

        {showForm ? (
          <form
            onSubmit={handleCreatePost}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
            noValidate
          >
            <h2 className="text-base font-semibold text-slate-950">
              Create a new post
            </h2>

            {formError ? (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
              >
                {formError}
              </div>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="post-title"
                  className="block text-sm font-medium text-slate-700"
                >
                  Title
                </label>
                <input
                  id="post-title"
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="post-category"
                  className="block text-sm font-medium text-slate-700"
                >
                  Category
                </label>
                <select
                  id="post-category"
                  value={newCategoryId}
                  onChange={(e) => setNewCategoryId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {tags.length > 0 ? (
              <fieldset>
                <legend className="text-sm font-medium text-slate-700">
                  Tags
                </legend>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {tags.map((tag) => {
                    const checked = newTagIds.includes(tag.id);
                    return (
                      <label
                        key={tag.id}
                        className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-medium ${
                          checked
                            ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                            : 'border-slate-300 bg-white text-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleNewTag(tag.id)}
                          className="sr-only"
                        />
                        #{tag.name}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ) : null}

            <div>
              <label
                htmlFor="post-content"
                className="block text-sm font-medium text-slate-700"
              >
                Content (Markdown)
              </label>
              <textarea
                id="post-content"
                rows={5}
                value={newContentMd}
                onChange={(e) => setNewContentMd(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="post-attachment"
                className="block text-sm font-medium text-slate-700"
              >
                Attachment (PNG, JPEG, WebP, GIF, PDF, TXT — max 10 MB)
              </label>
              <input
                id="post-attachment"
                type="file"
                disabled={uploadingFile}
                onChange={(e) =>
                  void handleUploadAttachment(e.target.files?.[0] ?? null)
                }
                className="mt-1 block w-full text-xs text-slate-600"
              />
              {uploadingFile ? (
                <p className="mt-1 text-xs text-slate-500">Uploading...</p>
              ) : null}
              {pendingAttachments.length > 0 ? (
                <ul className="mt-2 flex flex-wrap gap-2">
                  {pendingAttachments.map((att) => (
                    <li
                      key={att.id}
                      className="rounded bg-slate-100 px-2 py-1 text-xs text-slate-700"
                    >
                      {att.filename} ({att.status})
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {submitting ? 'Publishing...' : 'Publish Post'}
            </button>
          </form>
        ) : null}

        {/* Filters */}
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
          <div>
            <label
              htmlFor="filter-category"
              className="block text-xs font-medium text-slate-600"
            >
              Category
            </label>
            <select
              id="filter-category"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setPage(1);
              }}
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
            >
              <option value="">All categories</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-tag"
              className="block text-xs font-medium text-slate-600"
            >
              Tag
            </label>
            <select
              id="filter-tag"
              value={tagId}
              onChange={(e) => {
                setTagId(e.target.value);
                setPage(1);
              }}
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
            >
              <option value="">All tags</option>
              {tags.map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {offlineSnapshot ? (
          <div
            role="status"
            className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800"
          >
            Offline mode: showing your last cached feed snapshot.
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </div>
        ) : null}

        {loading ? (
          <p className="text-sm text-slate-600" role="status">
            Loading posts...
          </p>
        ) : posts.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
            No posts match the current filters.
          </div>
        ) : (
          <div className="space-y-3">
            {posts.map((post) => (
              <article
                key={post.id}
                className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="rounded bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                    {post.category.name}
                  </span>
                  {post.isPinned ? (
                    <span className="rounded bg-amber-50 px-2 py-0.5 font-medium text-amber-700">
                      Pinned
                    </span>
                  ) : null}
                  <span>
                    by {post.author ? `@${post.author.username}` : '[deleted]'}
                  </span>
                  <span>•</span>
                  <time dateTime={post.createdAt}>
                    {new Date(post.createdAt).toLocaleDateString()}
                  </time>
                </div>

                <h2 className="mt-2 text-lg font-semibold text-slate-950">
                  <Link
                    href={`/workspaces/${workspaceId}/posts/${post.id}`}
                    className="hover:text-indigo-700 hover:underline"
                  >
                    {post.title}
                  </Link>
                </h2>

                {post.tags.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {post.tags.map((t) => (
                      <span
                        key={t.id}
                        className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-700"
                      >
                        #{t.name}
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className="mt-3 flex items-center gap-4 text-xs font-medium text-slate-600">
                  <span>Score: {post.score}</span>
                  <span>{post.counts.comments} comments</span>
                </div>
              </article>
            ))}
          </div>
        )}

        {/* Pagination */}
        {totalPages > 1 ? (
          <nav
            aria-label="Feed pagination"
            className="flex items-center justify-between border-t border-slate-200 pt-4"
          >
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 disabled:opacity-40"
            >
              Previous
            </button>
            <span className="text-sm text-slate-600">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 disabled:opacity-40"
            >
              Next
            </button>
          </nav>
        ) : null}
      </div>
    </AppShell>
  );
}
