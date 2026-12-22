const isDocumentVisible = () => document.visibilityState === 'visible';

export function startPolling(callback: () => Promise<unknown> | unknown, intervalMs: number) {
  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const poll = async () => {
    if (stopped || inFlight || !isDocumentVisible()) {
      return;
    }

    inFlight = true;
    try {
      await callback();
    } catch (error) {
      console.error('Polling request failed:', error);
    } finally {
      inFlight = false;
      if (!stopped && isDocumentVisible()) {
        timer = setTimeout(poll, intervalMs);
      }
    }
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      if (timer) clearTimeout(timer);
      timer = undefined;
    } else {
      void poll();
    }
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  void poll();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  };
}
