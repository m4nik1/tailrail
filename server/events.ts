import { latestRealtimeEventId, readRealtimeEvents, writeRealtimeEvent } from './db.js';

export interface RealtimeEvent {
  type:
    | 'project.updated'
    | 'project.deleted'
    | 'service.created'
    | 'service.updated'
    | 'service.deleted'
    | 'deployment.updated'
    | 'gateway.switched'
    | 'mcp.call';
  projectId?: string;
  payload: unknown;
  timestamp: string;
}

const listeners = new Set<(event: RealtimeEvent) => void>();
let cursor = 0;
let timer: NodeJS.Timeout | undefined;

function deliverEvents() {
  for (const row of readRealtimeEvents(cursor)) {
    cursor = Number(row.id);
    const event = JSON.parse(String(row.event_json)) as RealtimeEvent;
    for (const listener of listeners) listener(event);
  }
}

export const eventBus = {
  publish(type: RealtimeEvent['type'], payload: unknown, projectId?: string) {
    if (payload && typeof payload === 'object') {
      const { env, inlineFiles, sourceRef, logs, bundle, ...metadata } = payload as Record<string, unknown>;
      payload = metadata;
    }
    const event: RealtimeEvent = { type, projectId, payload, timestamp: new Date().toISOString() };
    writeRealtimeEvent(JSON.stringify(event));
    if (timer) deliverEvents();
  },

  subscribe(listener: (event: RealtimeEvent) => void) {
    if (!timer) {
      cursor = latestRealtimeEventId();
      timer = setInterval(deliverEvents, 500);
      timer.unref();
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        clearInterval(timer);
        timer = undefined;
      }
    };
  },
};
