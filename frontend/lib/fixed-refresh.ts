type Schedule = (run: () => void, delay: number) => ReturnType<typeof setTimeout>;
type Cancel = (timer: ReturnType<typeof setTimeout>) => void;

export interface FixedRefresh {
  request: () => void;
  cancel: () => void;
}

export function fixedRefresh(
  run: () => void | Promise<void>,
  delay: number,
  schedule: Schedule = setTimeout,
  cancel: Cancel = clearTimeout,
): FixedRefresh {
  let due: ReturnType<typeof setTimeout> | null = null;
  let active = false;
  let queued = false;
  let stopped = false;

  const arm = () => {
    if (stopped || due !== null) return;
    due = schedule(() => {
      due = null;
      if (active) {
        queued = true;
        return;
      }
      active = true;
      Promise.resolve()
        .then(run)
        .catch(() => undefined)
        .finally(() => {
          active = false;
          if (!queued || stopped) return;
          queued = false;
          arm();
        });
    }, delay);
  };

  return {
    request: () => {
      if (stopped) return;
      if (active) queued = true;
      else arm();
    },
    cancel: () => {
      stopped = true;
      queued = false;
      if (due !== null) cancel(due);
      due = null;
    },
  };
}
