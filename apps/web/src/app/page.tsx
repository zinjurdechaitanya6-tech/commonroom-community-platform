'use client';

import Link from 'next/link';
import { type FormEvent, useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { WorkspaceSummary } from '@/lib/types';

export default function HomePage() {
  const { token, user, isLoading: authLoading } = useAuth();
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [wsName, setWsName] = useState('');
  const [wsSlug, setWsSlug] = useState('');
  const [wsDescription, setWsDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    setLoading(true);
    setError(null);

    api
      .listWorkspaces(token)
      .then((list) => {
        if (active) setWorkspaces(list);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          err instanceof ApiError ? err.message : 'Failed to load workspaces',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const handleCreateWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (wsName.trim().length < 2) {
      setCreateError('Workspace name must be at least 2 characters.');
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const created = await api.createWorkspace(token, {
        name: wsName.trim(),
        ...(wsSlug.trim() ? { slug: wsSlug.trim().toLowerCase() } : {}),
        ...(wsDescription.trim() ? { description: wsDescription.trim() } : {}),
      });
      setWorkspaces((prev) => [...prev, created]);
      setWsName('');
      setWsSlug('');
      setWsDescription('');
      setShowCreateForm(false);
    } catch (err: unknown) {
      setCreateError(
        err instanceof ApiError ? err.message : 'Failed to create workspace',
      );
    } finally {
      setCreating(false);
    }
  };

  return () => {
      active = false;
    };
  }, [token]);

  const handleCreateWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (wsName.trim().length < 2) {
      setCreateError('Workspace name must be at least 2 characters.');
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const created = await api.createWorkspace(token, {
        name: wsName.trim(),
        ...(wsSlug.trim() ? { slug: wsSlug.trim().toLowerCase() } : {}),
        ...(wsDescription.trim() ? { description: wsDescription.trim() } : {}),
      });
      setWorkspaces((prev) => [...prev, created]);
      setWsName('');
      setWsSlug('');
      setWsDescription('');
      setShowCreateForm(false);
    } catch (err: unknown) {
      setCreateError(
        err instanceof ApiError ? err.message : 'Failed to create workspace',
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <AppShell>
      {authLoading ? (
        <p className="text-sm text-slate-600" role="status">
          Checking session...
        </p>
      ) : !user || !token ? (
        <section className="mx-auto max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <h1 className="text-2xl font-bold text-slate-950">
            Welcome to Commonroom
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Sign in or create an account to browse workspace feeds, threaded
            discussions, and real-time channels.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/login"
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
            >
              Sign in
            </Link>
            <Link
              href="/register"
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              Create account
            </Link>
          </div>
        </section>
      ) : (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-xl font-bold text-slate-950">Your Workspaces</h1>
            {workspaces.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowCreateForm((v) => !v)}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"
              >
                {showCreateForm ? 'Close form' : 'Create workspace'}
              </button>
            ) : null}
          </div>

          {loading ? (
            <p className="text-sm text-slate-600" role="status">
              Loading workspaces...
            </p>
          ) : error ? (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
            >
              {error}
            </div>
          ) : (
            <>
              {workspaces.length === 0 || showCreateForm ? (
                <form
                  onSubmit={handleCreateWorkspace}
                  className="max-w-lg space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
                  noValidate
                >
                  <div>
                    <h2 className="text-base font-semibold text-slate-950">
                      Create workspace
                    </h2>
                    {workspaces.length === 0 ? (
                      <p className="mt-1 text-sm text-slate-600">
                        You are not a member of any workspaces yet. Create your
                        first workspace to get started.
                      </p>
                    ) : null}
                  </div>

                  {createError ? (
                    <div
                      role="alert"
                      className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
                    >
                      {createError}
                    </div>
                  ) : null}

                  <div>
                    <label
                      htmlFor="workspace-name"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Workspace name
                    </label>
                    <input
                      id="workspace-name"
                      type="text"
                      required
                      value={wsName}
                      onChange={(e) => setWsName(e.target.value)}
                      placeholder="e.g. Acme Engineering"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="workspace-slug"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Slug (optional)
                    </label>
                    <input
                      id="workspace-slug"
                      type="text"
                      value={wsSlug}
                      onChange={(e) => setWsSlug(e.target.value)}
                      placeholder="e.g. acme-engineering"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="workspace-description"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Description (optional)
                    </label>
                    <textarea
                      id="workspace-description"
                      rows={2}
                      value={wsDescription}
                      onChange={(e) => setWsDescription(e.target.value)}
                      placeholder="What is this workspace for?"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={creating}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {creating ? 'Creating...' : 'Create workspace'}
                  </button>
                </form>
              ) : null}

              {workspaces.length > 0 ? (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {workspaces.map((ws) => (
                    <div
                      key={ws.id}
                      className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="font-semibold text-slate-950">
                            {ws.name}
                          </h2>
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                            {ws.role}
                          </span>
                        </div>
                        {ws.description ? (
                          <p className="mt-2 text-sm text-slate-600">
                            {ws.description}
                          </p>
                        ) : null}
                      </div>
                      <div className="mt-4 flex gap-2">
                        <Link
                          href={`/workspaces/${ws.id}`}
                          className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
                        >
                          Open Feed
                        </Link>
                        <Link
                          href={`/workspaces/${ws.id}/chat`}
                          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          Open Chat
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </section>
      )}
    </AppShell>
  );
}
