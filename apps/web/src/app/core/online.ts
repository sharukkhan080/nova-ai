import { DestroyRef, inject, signal, type Signal } from '@angular/core';

/** Browser connectivity as a signal (call in an injection context). */
export function injectOnlineStatus(): Signal<boolean> {
  const online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
  const update = () => online.set(navigator.onLine);
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  inject(DestroyRef).onDestroy(() => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  });
  return online.asReadonly();
}
