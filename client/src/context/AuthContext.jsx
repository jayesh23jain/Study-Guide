import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import {
  clearStoredToken,
  getStoredToken,
  registerSessionExpiredHandler,
  setStoredToken,
} from '../utils/authFetch.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sessionMessage, setSessionMessage] = useState('');

  useEffect(() => {
    registerSessionExpiredHandler((message) => {
      setUser(null);
      setSessionExpired(true);
      setSessionMessage(
        message || 'Your login session has expired. Please log in again.'
      );
    });
  }, []);

  // Validate stored JWT on initial page load
  useEffect(() => {
    let cancelled = false;

    async function restoreSession() {
      const token = getStoredToken();
      if (!token) {
        setLoading(false);
        return;
      }

      try {
        const res = await fetch('/api/auth/me', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          clearStoredToken();
          if (!cancelled) {
            setUser(null);
          }
        } else {
          const data = await res.json();
          if (!cancelled) {
            setUser(data.user || null);
          }
        }
      } catch {
        // Keep existing state if server is temporarily offline
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async ({ email, password }) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Login failed (HTTP ${res.status})`);
    }
    setStoredToken(data.token);
    setUser(data.user);
    setSessionExpired(false);
    setSessionMessage('');
    return data;
  }, []);

  const signup = useCallback(async ({ name, email, password }) => {
    const res = await fetch('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Sign up failed (HTTP ${res.status})`);
    }
    setStoredToken(data.token);
    setUser(data.user);
    setSessionExpired(false);
    setSessionMessage('');
    return data;
  }, []);

  const logout = useCallback(() => {
    clearStoredToken();
    setUser(null);
    setSessionExpired(false);
    setSessionMessage('');
  }, []);

  const dismissSessionExpired = useCallback(() => {
    setSessionExpired(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        sessionExpired,
        sessionMessage,
        dismissSessionExpired,
        login,
        signup,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return ctx;
}
