import type {
  AuditEntry,
  PeekedMessage,
  QuarantineItem,
  Queue,
  QueuePolicy,
  QueueWithDepth,
  RedriveJob,
  RuntimeStatus,
} from '@dlq/shared';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
    cache: 'no-store',
  });
  if (!res.ok) {
    const envelope = (await res.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new Error(envelope?.error?.message ?? `${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  queues: () => request<QueueWithDepth[]>('/queues'),
  queue: (id: string) => request<QueueWithDepth>(`/queues/${id}`),
  peek: (id: string, limit = 20) => request<PeekedMessage[]>(`/queues/${id}/messages?limit=${limit}`),
  patchPolicy: (id: string, patch: Partial<QueuePolicy>) =>
    request<Queue>(`/queues/${id}/policy`, { method: 'PATCH', body: JSON.stringify(patch) }),
  startRedrive: (id: string, ratePerSec?: number) =>
    request<RedriveJob>(`/queues/${id}/redrive`, {
      method: 'POST',
      body: JSON.stringify(ratePerSec ? { ratePerSec } : {}),
    }),
  jobs: (queueId?: string) =>
    request<RedriveJob[]>(`/jobs?limit=25${queueId ? `&queueId=${queueId}` : ''}`),
  killJob: (id: string) => request<RedriveJob>(`/jobs/${id}/kill`, { method: 'POST' }),
  quarantine: (status?: string) =>
    request<QuarantineItem[]>(`/quarantine${status ? `?status=${status}` : ''}`),
  discard: (id: string) => request<QuarantineItem>(`/quarantine/${id}/discard`, { method: 'POST' }),
  redriveOnce: (id: string) =>
    request<QuarantineItem>(`/quarantine/${id}/redrive-once`, { method: 'POST' }),
  audit: (limit = 50) => request<AuditEntry[]>(`/audit?limit=${limit}`),
  status: () => request<RuntimeStatus[]>('/status'),
};
