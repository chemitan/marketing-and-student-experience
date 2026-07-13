import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { useAuthStore } from '../store/authStore';

let socketInstance = null;

export function useSocket(handlers = {}) {
  const { user } = useAuthStore();
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!user) return;

    if (!socketInstance) {
      socketInstance = io(import.meta.env.VITE_WS_URL || 'http://localhost:5000', {
        transports: ['websocket'],
        reconnection: true,
        reconnectionDelay: 2000,
      });
    }

    const socket = socketInstance;

    socket.emit('join-user', user.id);
    if (user.campusId) socket.emit('join-campus', user.campusId);
    if (!user.campusId) socket.emit('join-global');

    // Register all handlers
    Object.entries(handlersRef.current).forEach(([event, fn]) => {
      socket.on(event, fn);
    });

    return () => {
      Object.keys(handlersRef.current).forEach(event => {
        socket.off(event);
      });
    };
  }, [user]);

  return socketInstance;
}
