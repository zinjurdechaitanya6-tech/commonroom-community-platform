'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { api, setAuthCallbacks } from './api';
import type { SafeUser } from './types';

interface AuthContextValue {
  token: string | null;
  user: SafeUser | null;
  isLoading: boolean;
  setSession: (token: string, user: SafeUser) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<SafeUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    setAuthCallbacks({
      onRefresh: (bundle) => {
        setToken(bundle.accessToken);
        setUser(bundle.user);
      },
      onClear: () => {
        setToken(null);
        setUser(null);
      },
    });
    return () => {
      setAuthCallbacks({});
    };
  }, []);

  useEffect(() => {
    let active = true;

    api
      .refresh()
      .then((res) => {
        if (!active) return;
        setToken(res.accessToken);
        setUser(res.user);
      })
      .catch(() => {
        if (!active) return;
        setToken(null);
        setUser(null);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const setSession = useCallback((nextToken: string, nextUser: SafeUser) => {
    setToken(nextToken);
    setUser(nextUser);
  }, []);

  const logout = useCallback(() => {
    void api.logout();
    setToken(null);
    setUser(null);

    if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: 'CLEAR_USER_CACHES',
      });
    }
    if (typeof window !== 'undefined' && 'caches' in window) {
      window.caches
        .keys()
        .then((names) =>
          Promise.all(
            names
              .filter((n) => n.startsWith('commonroom-feed-v1:'))
              .map((n) => window.caches.delete(n)),
          ),
        )
        .catch(() => {});
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{ token, user, isLoading, setSession, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
