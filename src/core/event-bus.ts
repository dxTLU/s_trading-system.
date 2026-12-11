/** Minimal typed publish/subscribe bus used to decouple engines, data and UI. */
export class EventBus<Events extends Record<string, unknown>> {
  private handlers = new Map<keyof Events, Set<(payload: never) => void>>();

  on<K extends keyof Events>(event: K, handler: (payload: Events[K]) => void): () => void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    (this.handlers.get(event) as Set<(p: Events[K]) => void>).add(handler);
    return () => this.off(event, handler);
  }

  off<K extends keyof Events>(event: K, handler: (payload: Events[K]) => void): void {
    (this.handlers.get(event) as Set<(p: Events[K]) => void> | undefined)?.delete(handler);
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const hs = this.handlers.get(event) as Set<(p: Events[K]) => void> | undefined;
    if (!hs) return;
    for (const h of [...hs]) {
      try {
        h(payload);
      } catch (e) {
        console.error(`[event-bus] handler for "${String(event)}" failed`, e);
      }
    }
  }
}
