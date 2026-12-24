import { CONFIG, isWorkerConfigured } from '../config';
import type { AssetProvider } from '../types';
import { getAccessToken } from './supabase';

const MAX_PDF_BYTES = 20 * 1024 * 1024; // 20 MB

async function workerFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!isWorkerConfigured()) {
    throw new Error('Worker URL (VITE_WORKER_URL) is not configured.');
  }
  const token = await getAccessToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(`${CONFIG.WORKER_URL}${path}`, {
    ...init,
    headers
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(text || `Worker API failed (${response.status})`);
  }

  return response;
}

export function createWorkerAssetProvider(): AssetProvider | null {
  if (!isWorkerConfigured()) return null;

  return {
    async upload(blob: Blob, filename = 'document.pdf') {
      if (blob.size > MAX_PDF_BYTES) {
        throw new Error('PDF must be under 20 MB');
      }
      const res = await workerFetch('/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/pdf',
          'X-File-Name': encodeURIComponent(filename)
        },
        body: blob
      });
      const key = (await res.text()).trim();
      return { id: key, url: '' };
    },

    async download(key: string) {
      const res = await workerFetch(`/file?key=${encodeURIComponent(key)}`);
      return res.blob();
    },

    async remove(key: string) {
      await workerFetch(`/file?key=${encodeURIComponent(key)}`, {
        method: 'DELETE'
      });
    }
  };
}
