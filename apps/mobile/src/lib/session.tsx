import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, loadStored, saveSchool, saveToken, type Me } from './api';
import { registerPush } from './push';

interface Session {
  loading: boolean;
  me: Me | null;
  schoolId: string | null;
  roles: string[];
  refresh: () => Promise<void>;
  signedIn: (token: string) => Promise<void>;
  pickSchool: (id: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<Me | null>(null);
  const [schoolId, setSchoolId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const stored = await loadStored();
    if (!stored.token) {
      setMe(null);
      return;
    }
    try {
      const m = await api<Me>('GET', '/v1/me');
      setMe(m);
      const valid = m.memberships.find((x) => x.schoolId === stored.schoolId);
      const only = m.memberships.length === 1 ? m.memberships[0] : undefined;
      const next = valid?.schoolId ?? only?.schoolId ?? null;
      await saveSchool(next);
      setSchoolId(next);
    } catch {
      await saveToken(null);
      setMe(null);
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  // Once signed in, save this phone's push token (and follow token changes).
  const userId = me?.user.id;
  useEffect(() => {
    if (!userId) return;
    let stop = () => undefined as void;
    void registerPush().then((s) => (stop = s));
    return () => stop();
  }, [userId]);

  const value: Session = {
    loading,
    me,
    schoolId,
    roles: me?.memberships.find((m) => m.schoolId === schoolId)?.roles ?? [],
    refresh,
    async signedIn(token) {
      await saveToken(token);
      await refresh();
    },
    async pickSchool(id) {
      await saveSchool(id);
      setSchoolId(id);
    },
    async signOut() {
      try {
        await api('POST', '/v1/auth/sign-out');
      } catch {
        // Signed out on this phone either way.
      }
      await saveToken(null);
      await saveSchool(null);
      setMe(null);
      setSchoolId(null);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
