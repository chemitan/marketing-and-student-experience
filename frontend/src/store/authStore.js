import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import api from '../utils/api';

export const useAuthStore = create(
  persist(
    (set, get) => ({
      user:  null,
      token: null,
      mustChangePassword: false,

      login: async (email, password) => {
        const { data } = await api.post('/auth/login', { email, password });
        api.defaults.headers.common['Authorization'] = `Bearer ${data.token}`;
        set({ user: data.user, token: data.token, mustChangePassword: data.mustChangePassword });
        return data;
      },

      logout: () => {
        delete api.defaults.headers.common['Authorization'];
        set({ user: null, token: null, mustChangePassword: false });
      },

      setToken: (token) => {
        api.defaults.headers.common['Authorization'] = `Bearer ${token}`;
        set({ token });
      },

      isMarketing: () => {
        const { user } = get();
        return user && ['global_marketing_head', 'campus_marketing_head'].includes(user.role);
      },

      isSE: () => {
        const { user } = get();
        return user && ['global_student_exp_head', 'campus_student_exp_head'].includes(user.role);
      },

      isNurse: () => {
        const { user } = get();
        return user && user.role === 'nurse';
      },

      isGlobalHead: () => {
        const { user } = get();
        return user && ['global_marketing_head', 'global_student_exp_head'].includes(user.role);
      },
    }),
    {
      name: 'silverleaf-auth',
      partialize: (state) => ({ user: state.user, token: state.token }),
      onRehydrateStorage: () => (state) => {
        if (state?.token) {
          api.defaults.headers.common['Authorization'] = `Bearer ${state.token}`;
        }
      },
    }
  )
);
