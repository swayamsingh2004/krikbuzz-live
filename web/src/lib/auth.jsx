import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, tokenStore } from './api.js';

const AuthCtx = createContext(null);
const USER_KEY = 'krikbuzz.user';
const cachedUser = () => {
  try {
    return tokenStore.get() ? JSON.parse(localStorage.getItem(USER_KEY) || 'null') : null;
  } catch {
    return null;
  }
};

export function AuthProvider({ children }) {
  const [user, setUserState] = useState(cachedUser);
  const setUser = useCallback((u) => {
    setUserState(u);
    if (u) localStorage.setItem(USER_KEY, JSON.stringify(u));
    else localStorage.removeItem(USER_KEY);
  }, []);
  const [checking, setChecking] = useState(Boolean(tokenStore.get()) && !cachedUser());
  const [sheet, setSheet] = useState(null); // null | 'login' | 'signup'

  useEffect(() => {
    if (!tokenStore.get()) return;
    api('/api/auth/me')
      .then((r) => setUser(r.user))
      .catch((err) => {
        // Only a real 401 signs you out; being offline keeps the cached user.
        if (err.status === 401) {
          tokenStore.set(null);
          setUser(null);
        }
      })
      .finally(() => setChecking(false));
  }, [setUser]);

  const finish = useCallback(
    (r) => {
      tokenStore.set(r.token);
      setUser(r.user);
      setSheet(null);
      return r.user;
    },
    [setUser],
  );

  const value = useMemo(
    () => ({
      user,
      checking,
      sheet,
      openSheet: (mode = 'login') => setSheet(mode),
      closeSheet: () => setSheet(null),
      login: (email, password) => api('/api/auth/login', { method: 'POST', body: { email, password } }).then(finish),
      signup: (name, email, password) => api('/api/auth/signup', { method: 'POST', body: { name, email, password } }).then(finish),
      logout: () => {
        tokenStore.set(null);
        setUser(null);
      },
    }),
    [user, checking, sheet, finish, setUser],
  );
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);
