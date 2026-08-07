'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/authStore';

export default function HomePage() {
  const router = useRouter();
  const { user, mustChangePassword, hasAnyRole } = useAuthStore();

  useEffect(() => {
    const go = () => {
      if (!user) {
        router.replace('/login');
        return;
      }
      if (mustChangePassword || user.mustChangePassword) {
        router.replace('/change-password');
        return;
      }
      if (hasAnyRole('global_marketing_head', 'campus_marketing_head')) {
        router.replace('/marketing');
        return;
      }
      router.replace('/login');
    };

    if (useAuthStore.persist.hasHydrated()) go();
    return useAuthStore.persist.onFinishHydration(go);
  }, [user, mustChangePassword, hasAnyRole, router]);

  return null;
}
