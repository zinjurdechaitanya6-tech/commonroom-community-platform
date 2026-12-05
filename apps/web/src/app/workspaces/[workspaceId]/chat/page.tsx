'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { io, type Socket } from 'socket.io-client';
import { AppShell } from '@/components/AppShell';
import { api, ApiError, WS_URL } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { mergeRoomMessages } from '@/lib/chat-messages';
import type { ChatMessage, RoomSummary } from '@/lib/types';

export default function WorkspaceChatPage() {
  const params = useParams<{ workspaceId: string }>();
  const workspaceId = params.workspaceId;
  const { token, user, isLoading: authLoading } = useAuth();

  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [typingUsers, setTypingUsers] = useState<string[]>([]);
  const [onlineUserIds, setOnlineUserIds] = useState<string[]>([]);
  const [mobileRoomsOpen, setMobileRoomsOpen] = useState(false);

  const chatSocketRef = useRef<Socket | null>(null);
  const typingSocketRef = useRef<Socket | null>(null);
  const presenceSocketRef = useRef<Socket | null>(null);
  const activeRoomRef = useRef<string | null>(null);

  // Load accessible rooms
  useEffect(() => {
    if (!token) return;
    let active = true;
    setLoadingRooms(true);
    setError(null);

    api
      .listRooms(token, workspaceId)
      .then((list) => {
        if (!active) return;
        setRooms(list);
        if (list.length > 0 && !selectedRoomId) {
          setSelectedRoomId(list[0].id);
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof ApiError ? err.message : 'Failed to load rooms');
      })
      .finally(() => {
        if (active) setLoadingRooms(false);
      });

    return () => {
      active = false;
    };
  }, [token, workspaceId, selectedRoomId]);

  // Persistent /chat, /typing, and /presence Socket.IO connections
  useEffect(() => {
    if (!token) return;

    const base = WS_URL.replace(/\/$/, '');
    const chatSocket = io(`${base}/chat`, { auth: { token } });
    const typingSocket = io(`${base}/typing`, { auth: { token } });
    const presenceSocket = io(`${base}/presence`, { auth: { token } });

    chatSocketRef.current = chatSocket;
    typingSocketRef.current = typingSocket;
    presenceSocketRef.current = presenceSocket;

    chatSocket.on('connect', () => {
      setIsConnected(true);
      const currentRoom = activeRoomRef.current;
      if (currentRoom) {
        chatSocket.emit('room:join', { roomId: currentRoom });
      }
    });
    chatSocket.on('disconnect', () => setIsConnected(false));
    chatSocket.on('connect_error', () => setIsConnected(false));

    chatSocket.on('message:created', (msg: ChatMessage) => {
      if (msg.roomId !== activeRoomRef.current) return;
      setMessages((prev) => mergeRoomMessages(prev, [msg], msg.roomId));
    });

    typingSocket.on('connect', () => {
      const currentRoom = activeRoomRef.current;
      if (currentRoom) {
        typingSocket.emit('room:join', { roomId: currentRoom });
      }
    });

    typingSocket.on(
      'typing:update',
      (payload: { roomId: string; userId: string; isTyping: boolean }) => {
        if (
          payload.roomId !== activeRoomRef.current ||
          payload.userId === user?.id
        ) {
          return;
        }
        setTypingUsers((prev) => {
          if (payload.isTyping) {
            return prev.includes(payload.userId)
              ? prev
              : [...prev, payload.userId];
          }
          return prev.filter((id) => id !== payload.userId);
        });
      },
    );

    presenceSocket.on('connect', () => {
      const currentRoom = activeRoomRef.current;
      if (currentRoom) {
        presenceSocket.emit('room:join', { roomId: currentRoom });
      }
    });

    presenceSocket.on(
      'presence:snapshot',
      (payload: { roomId: string; onlineUserIds: string[] }) => {
        if (payload.roomId === activeRoomRef.current) {
          setOnlineUserIds(payload.onlineUserIds);
        }
      },
    );

    presenceSocket.on(
      'presence:update',
      (payload: {
        roomId: string;
        userId: string;
        status: 'online' | 'offline';
      }) => {
        if (payload.roomId !== activeRoomRef.current) return;
        setOnlineUserIds((prev) => {
          if (payload.status === 'online') {
            return prev.includes(payload.userId)
              ? prev
              : [...prev, payload.userId];
          }
          return prev.filter((id) => id !== payload.userId);
        });
      },
    );

    const heartbeatTimer = window.setInterval(() => {
      if (presenceSocket.connected) {
        presenceSocket.emit('presence:heartbeat');
      }
    }, 25_000);

    return () => {
      window.clearInterval(heartbeatTimer);
      chatSocket.disconnect();
      typingSocket.disconnect();
      presenceSocket.disconnect();
      chatSocketRef.current = null;
      typingSocketRef.current = null;
      presenceSocketRef.current = null;
    };
  }, [token, user?.id]);

  // Switch room: load history + emit room:leave on previous, room:join on next
  useEffect(() => {
    if (!token || !selectedRoomId) return;

    const prevRoomId = activeRoomRef.current;
    if (prevRoomId && prevRoomId !== selectedRoomId) {
      chatSocketRef.current?.emit('room:leave', { roomId: prevRoomId });
      typingSocketRef.current?.emit('room:leave', { roomId: prevRoomId });
      presenceSocketRef.current?.emit('room:leave', { roomId: prevRoomId });
    }

    activeRoomRef.current = selectedRoomId;
    setMessages([]);
    setTypingUsers([]);
    setOnlineUserIds([]);

    chatSocketRef.current?.emit('room:join', { roomId: selectedRoomId });
    typingSocketRef.current?.emit('room:join', { roomId: selectedRoomId });
    presenceSocketRef.current?.emit('room:join', { roomId: selectedRoomId });

    let active = true;
    setLoadingMessages(true);
    setError(null);

    api
      .listRoomMessages(token, selectedRoomId, 1, 50)
      .then((res) => {
        if (!active) return;
        setMessages((prev) =>
          mergeRoomMessages(prev, res.items, selectedRoomId),
        );
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          err instanceof ApiError ? err.message : 'Failed to load messages',
        );
      })
      .finally(() => {
        if (active) setLoadingMessages(false);
      });

    return () => {
      active = false;
    };
  }, [token, selectedRoomId]);

  const handleDraftChange = useCallback(
    (value: string) => {
      setDraft(value);
      if (!selectedRoomId || !typingSocketRef.current?.connected) return;
      typingSocketRef.current.emit(
        value.trim().length > 0 ? 'typing:start' : 'typing:stop',
        { roomId: selectedRoomId },
      );
    },
    [selectedRoomId],
  );

  const handleSendAttachment = async (file: File | null) => {
    if (!token || !selectedRoomId || !file || !chatSocketRef.current) return;
    setUploadingFile(true);
    setError(null);
    try {
      const uploaded = await api.uploadFile(
        token,
        workspaceId,
        file,
        selectedRoomId,
      );
      const msgType = file.type.startsWith('image/') ? 'IMAGE' : 'FILE';
      chatSocketRef.current.emit(
        'message:send',
        {
          roomId: selectedRoomId,
          type: msgType,
          attachmentIds: [uploaded.id],
        },
        (ack: { ok: boolean; error?: string }) => {
          if (!ack?.ok) {
            setError(ack?.error ?? 'Failed to send attachment');
          }
        },
      );
    } catch (err: unknown) {
      setError(
        err instanceof ApiError ? err.message : 'Failed to upload attachment',
      );
    } finally {
      setUploadingFile(false);
    }
  };

  const handleSendMessage = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRoomId || !draft.trim() || !chatSocketRef.current) return;

    setSending(true);
    setError(null);
    const body = draft.trim();

    chatSocketRef.current.emit(
      'message:send',
      { roomId: selectedRoomId, type: 'TEXT', body },
      (ack: { ok: boolean; error?: string }) => {
        setSending(false);
        if (!ack?.ok) {
          setError(ack?.error ?? 'Failed to send message');
          return;
        }
        setDraft('');
        if (typingSocketRef.current?.connected) {
          typingSocketRef.current.emit('typing:stop', {
            roomId: selectedRoomId,
          });
        }
      },
    );
  };

  if (authLoading) {
    return (
      <AppShell workspaceId={workspaceId} activeTab="chat">
        <p className="text-sm text-slate-600" role="status">
          Loading session...
        </p>
      </AppShell>
    );
  }

  if (!token) {
    return (
      <AppShell workspaceId={workspaceId} activeTab="chat">
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm">
          Please{' '}
          <Link href="/login" className="text-indigo-600 underline">
            sign in
          </Link>{' '}
          to join workspace chat.
        </div>
      </AppShell>
    );
  }

  const selectedRoom = rooms.find((r) => r.id === selectedRoomId) ?? null;

  return (
    <AppShell workspaceId={workspaceId} activeTab="chat">
      <div className="space-y-4">
        {!isConnected ? (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-800"
          >
            Realtime connection is disconnected. Attempting to reconnect to{' '}
            {WS_URL}...
          </div>
        ) : null}

        <div className="flex items-center justify-between md:hidden">
          <button
            type="button"
            onClick={() => setMobileRoomsOpen((v) => !v)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700"
          >
            {mobileRoomsOpen ? 'Hide rooms' : 'Select room'}
          </button>
          <span className="text-xs text-slate-500">
            {onlineUserIds.length} online
          </span>
        </div>

        <div className="grid gap-4 md:grid-cols-[240px_1fr]">
          {/* Room Sidebar */}
          <aside
            aria-label="Rooms"
            className={`${
              mobileRoomsOpen ? 'block' : 'hidden'
            } rounded-xl border border-slate-200 bg-white p-3 md:block`}
          >
            <h2 className="px-2 text-xs font-semibold tracking-wider text-slate-500 uppercase">
              Rooms
            </h2>

            {loadingRooms ? (
              <p className="p-2 text-xs text-slate-500">Loading rooms...</p>
            ) : rooms.length === 0 ? (
              <p className="p-2 text-xs text-slate-500">
                No accessible rooms found.
              </p>
            ) : (
              <ul className="mt-2 space-y-1">
                {rooms.map((room) => {
                  const active = room.id === selectedRoomId;
                  const label =
                    room.type === 'DM'
                      ? 'Direct Message'
                      : `# ${room.name ?? room.slug ?? room.id}`;
                  return (
                    <li key={room.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedRoomId(room.id);
                          setMobileRoomsOpen(false);
                        }}
                        className={`w-full rounded-lg px-3 py-2 text-left text-sm font-medium ${
                          active
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          {/* Active Room Chat Panel */}
          <section className="flex min-h-[480px] flex-col rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h1 className="text-base font-semibold text-slate-950">
                  {selectedRoom
                    ? selectedRoom.type === 'DM'
                      ? 'Direct Message'
                      : `# ${selectedRoom.name ?? selectedRoom.id}`
                    : 'Select a room'}
                </h1>
                {selectedRoom?.description ? (
                  <p className="text-xs text-slate-500">
                    {selectedRoom.description}
                  </p>
                ) : null}
              </div>
              <span className="text-xs font-medium text-emerald-700">
                {onlineUserIds.length} online in room
              </span>
            </div>

            {error ? (
              <div
                role="alert"
                className="m-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
              >
                {error}
              </div>
            ) : null}

            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {!selectedRoomId ? (
                <p className="text-sm text-slate-500">
                  Choose a channel or DM to start chatting.
                </p>
              ) : loadingMessages ? (
                <p className="text-sm text-slate-500" role="status">
                  Loading messages...
                </p>
              ) : messages.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No messages yet in this room.
                </p>
              ) : (
                messages.map((msg) => (
                  <div key={msg.id} className="rounded-lg bg-slate-50 p-3">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-slate-800">
                        {msg.author ? `@${msg.author.username}` : '[deleted]'}
                      </span>
                      <time dateTime={msg.createdAt}>
                        {new Date(msg.createdAt).toLocaleTimeString()}
                      </time>
                    </div>
                    <p className="mt-1 text-sm text-slate-800">
                      {msg.body ?? `[${msg.type} attachment]`}
                    </p>
                  </div>
                ))
              )}
            </div>

            {typingUsers.length > 0 ? (
              <p
                aria-live="polite"
                className="px-4 pb-1 text-xs text-slate-500 italic"
              >
                {typingUsers.length === 1
                  ? 'Someone is typing...'
                  : `${typingUsers.length} people are typing...`}
              </p>
            ) : null}

            <form
              onSubmit={handleSendMessage}
              className="flex flex-wrap items-center gap-2 border-t border-slate-200 p-3"
            >
              <label
                htmlFor="chat-file"
                className="cursor-pointer rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                {uploadingFile ? 'Uploading...' : 'Attach'}
                <input
                  id="chat-file"
                  type="file"
                  disabled={!selectedRoomId || !isConnected || uploadingFile}
                  onChange={(e) =>
                    void handleSendAttachment(e.target.files?.[0] ?? null)
                  }
                  className="sr-only"
                />
              </label>
              <label htmlFor="chat-input" className="sr-only">
                Message
              </label>
              <input
                id="chat-input"
                type="text"
                disabled={!selectedRoomId || !isConnected || sending}
                placeholder={
                  isConnected
                    ? 'Write a message...'
                    : 'Waiting for connection...'
                }
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
              />
              <button
                type="submit"
                disabled={
                  !selectedRoomId || !isConnected || sending || !draft.trim()
                }
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Send
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
