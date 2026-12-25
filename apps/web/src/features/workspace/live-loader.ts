/**
 * Loads a snapshot while live events keep arriving. Events wait until the load
 * ends and are then applied in order, so a slow answer cannot undo them.
 */
export function createLiveLoader<Event>(options: {
  load(signal: AbortSignal): Promise<void>;
  apply(event: Event): void;
  onError(error: unknown): void;
}) {
  let current: AbortController | null = null;
  let waiting: Event[] = [];

  return {
    load(): void {
      current?.abort();
      const controller = new AbortController();
      current = controller;
      void options
        .load(controller.signal)
        .catch((error: unknown) => {
          if (!controller.signal.aborted) options.onError(error);
        })
        .finally(() => {
          if (current !== controller) return;
          current = null;
          const events = waiting;
          waiting = [];
          events.forEach(options.apply);
        });
    },
    receive(event: Event): void {
      if (current) waiting.push(event);
      else options.apply(event);
    },
    stop(): void {
      current?.abort();
      current = null;
      waiting = [];
    },
  };
}
