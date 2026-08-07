'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/authStore';

const MKT = ['global_marketing_head', 'campus_marketing_head'];

export default function AuthGuard({ roles = MKT, children }) {
  const router = useRouter();
  const { user, mustChangePassword, hasAnyRole } = useAuthStore();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Wait for zustand persist rehydration
    const unsub = useAuthStore.persist.onFinishHydration(() => setReady(true));
    if (useAuthStore.persist.hasHydrated()) setReady(true);
    return unsub;
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (!user) {
      router.replace('/login');
      return;
    }
    if (mustChangePassword || user.mustChangePassword) {
      router.replace('/change-password');
      return;
    }
    if (roles && !hasAnyRole(...roles)) {
      router.replace('/login');
    }
  }, [ready, user, mustChangePassword, hasAnyRole, roles, router]);

  if (!ready || !user) return null;
  if (mustChangePassword || user.mustChangePassword) return null;
  if (roles && !hasAnyRole(...roles)) return null;
  return children;
}
