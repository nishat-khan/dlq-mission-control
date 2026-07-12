'use client';

import type { SseEvent } from '@dlq/shared';
import { useEffect, useRef } from 'react';
import { API_URL } from './api';

/** Subscribe to the control plane's SSE stream for the lifetime of a page. */
export function useLive(onEvent: (event: SseEvent) => void): void {
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    const source = new EventSource(`${API_URL}/api/v1/events`);
    source.onmessage = (msg) => {
      try {
        handler.current(JSON.parse(msg.data) as SseEvent);
      } catch {
        // ignore malformed frames
      }
    };
    return () => source.close();
  }, []);
}
