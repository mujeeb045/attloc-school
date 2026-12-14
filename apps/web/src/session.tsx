import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, chooseSchool, currentSchool, type Me } from './api';

interface SessionState {
  me: Me | null;
  loading: boolean;
  /** The school being worked in, once one is chosen. */
  schoolId: string | null;
  roles: string[];
  refresh(): Promise<void>;
  pickSchool(id: string): void;
  signOut(): Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [schoolId, setSchoolId] = useState<string | null>(currentSchool());

  const refresh = useCallback(async () => {
    try {
      const data = await api<Me>('GET', '/v1/me');
      // Keep the saved school only if this person still belongs to it.
      const saved = currentSchool();
      const valid = data.memberships.find((m) => m.schoolId === saved);
      const only = data.memberships.length === 1 ? data.memberships[0] : undefined;
      const next = valid?.schoolId ?? only?.schoolId ?? null;
      chooseSchool(next);
      setSchoolId(next);
      setMe(data);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) throw err;
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const pickSchool = (id: string) => {
    chooseSchool(id);
    setSchoolId(id);
  };

  const signOut = async () => {
    await api('POST', '/v1/auth/sign-out').catch(() => undefined);
    chooseSchool(null);
    setSchoolId(null);
    setMe(null);
  };

  const roles = me?.memberships.find((m) => m.schoolId === schoolId)?.roles ?? [];

  return (
    <SessionContext.Provider value={{ me, loading, schoolId, roles, refresh, pickSchool, signOut }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionState {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
