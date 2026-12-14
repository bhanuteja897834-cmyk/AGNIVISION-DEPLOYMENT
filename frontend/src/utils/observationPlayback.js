const stepMs = 1200;

export function createObservationPlayback(count, datedCount, clock = {
  schedule: (callback, delay) => globalThis.setTimeout(callback, delay),
  cancel: (handle) => globalThis.clearTimeout(handle),
}) {
  let state = { index: 0, playing: false };
  let pending = null;
  const listeners = new Set();

  const canPlay = (index) => index > 0 && index < datedCount;

  function publish(index, playing) {
    if (index === state.index && playing === state.playing) return;
    state = { index, playing };
    for (const listener of listeners) listener();
  }

  function cancelTick() {
    if (pending === null) return;
    clock.cancel(pending.handle);
    pending = null;
  }

  function scheduleTick() {
    if (!state.playing || pending !== null) return;
    const tick = {};
    tick.handle = clock.schedule(() => {
      if (pending !== tick) return;
      pending = null;
      const index = state.index - 1;
      publish(index, canPlay(index));
      scheduleTick();
    }, stepMs);
    pending = tick;
  }

  function select(index) {
    if (!Number.isInteger(index) || index < 0 || index >= count) return;
    cancelTick();
    publish(index, false);
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    canPlay,
    select,
    next: () => select(state.index - 1),
    previous: () => select(state.index + 1),
    play() {
      if (state.playing || !canPlay(state.index)) return;
      publish(state.index, true);
      scheduleTick();
    },
    pause() {
      cancelTick();
      publish(state.index, false);
    },
  };
}
