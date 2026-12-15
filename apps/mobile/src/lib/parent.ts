import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { api, errorText } from './api';
import { useSession } from './session';

export interface Child {
  id: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  className: string | null;
  sectionName: string | null;
  attendance: {
    month: string;
    percent: number | null;
    present: number;
    workingDays: number;
    absentToday: boolean;
  };
  outstandingPaise: number;
  overduePaise: number;
  nextDue: { label: string; dueOn: string; outstandingPaise: number } | null;
}

export const fullName = (c: Pick<Child, 'firstName' | 'lastName'>) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ');

/** Load once, with a reload for pull-to-refresh and after changes. */
export function useLoad<T>(path: string | null) {
  const { loading, schoolId } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    // Wait until the stored sign-in and school are loaded.
    if (!path || loading || !schoolId) return;
    setError('');
    try {
      setData(await api<T>('GET', path));
    } catch (err) {
      setError(errorText(err));
    }
  }, [path, loading, schoolId]);
  // Load again whenever the screen comes back into view (e.g. after marking).
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );
  return { data, error, reload };
}

export const CATEGORY: Record<string, string> = {
  academics: 'Studies',
  behaviour: 'Behaviour',
  bullying: 'Bullying',
  health: 'Health',
  transport: 'Transport',
  fees: 'Fees',
  facilities: 'Facilities',
  other: 'Other',
};
export const STATUS: Record<string, string> = {
  open: 'Open',
  in_progress: 'Being looked at',
  resolved: 'Resolved',
  closed: 'Closed',
};
