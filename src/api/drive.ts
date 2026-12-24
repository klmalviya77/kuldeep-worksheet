import { CONFIG, isDriveConfigured } from '../config';
import type { AssetProvider, UploadProgressFn } from '../types';
import { getAccessToken } from './supabase';

const MAX_PDF_BYTES = 10 * 1024 * 1024;

interface AppsScriptResponse {
  ok: boolean;
  id?: string;
  url?: string;
  name?: string;
  error?: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      if (commaIdx < 0) {
        reject(new Error('File read error: Base64 conversion failed.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('Could not read PDF file from device.'));
    reader.readAsDataURL(blob);
  });
}

function parseAppsScriptResponse(rawText: string, status: number): AppsScriptResponse {
  if (rawText.trim().startsWith('<')) {
    throw new Error(
      `Apps Script ne JSON ke badle HTML page bheja (HTTP ${status}). Manage deployments mein "Who has access: Anyone" check karein.`
    );
  }

  let data: AppsScriptResponse;
  try {
    data = JSON.parse(rawText) as AppsScriptResponse;
  } catch {
    throw new Error(`Invalid JSON from Apps Script (HTTP ${status}): ${rawText.slice(0, 180)}`);
  }

  if (status < 200 || status >= 300 || !data.ok) {
    throw new Error(data.error || `Drive API failed (HTTP ${status})`);
  }

  return data;
}

async function callAppsScript(payload: Record<string, unknown>): Promise<AppsScriptResponse> {
  const url = CONFIG.APPS_SCRIPT_URL;

  if (!isDriveConfigured()) {
    throw new Error(
      `VITE_APPS_SCRIPT_URL galat ya missing hai (current: "${url || 'empty'}"). .env update karke "npm run dev" restart karein.`
    );
  }

  if (url.endsWith('/dev')) {
    throw new Error('Aap /dev URL use kar rahe hain. Deployed "/exec" URL hi .env mein lagayein.');
  }

  const token = await getAccessToken();

  // fetch + redirect:'follow' works cleanly with Google Apps Script 302 redirects
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...payload, token })
  });

  const rawText = await response.text();
  return parseAppsScriptResponse(rawText, response.status);
}

export function createDriveAssetProvider(): AssetProvider | null {
  if (!isDriveConfigured()) return null;

  return {
    async upload(blob: Blob, filename: string, site: string, onProgress?: UploadProgressFn) {
      if (!blob || blob.size === 0) {
        throw new Error('Selected PDF file empty (0 bytes) hai.');
      }

      if (blob.size > MAX_PDF_BYTES) {
        const mb = (blob.size / (1024 * 1024)).toFixed(1);
        throw new Error(`PDF size ${mb} MB hai. Apps Script upload ke liye limit 10 MB hai.`);
      }

      onProgress?.(5, 'Preparing PDF…');
      const base64 = await blobToBase64(blob);

      // Smooth live progress while fetch() uploads to Google Drive
      let pct = 15;
      onProgress?.(pct, 'Uploading to Google Drive…');
      const timer = window.setInterval(() => {
        if (pct < 88) {
          pct = Math.min(88, pct + Math.max(2, Math.round((90 - pct) * 0.18)));
          const stage = pct < 60 ? 'Uploading to Google Drive…' : 'Saving PDF in Drive folder…';
          onProgress?.(pct, stage);
        }
      }, 450);

      try {
        const data = await callAppsScript({
          action: 'upload',
          site: site.trim() || 'No site',
          filename: filename.trim() || 'document.pdf',
          base64
        });

        window.clearInterval(timer);

        if (!data.id || !data.url) {
          throw new Error(`Apps Script response incomplete: ${JSON.stringify(data)}`);
        }

        onProgress?.(92, 'Uploaded to Drive!');
        return {
          id: data.id,
          url: data.url,
          name: data.name || filename
        };
      } catch (err) {
        window.clearInterval(timer);
        throw err;
      }
    },

    async remove(fileId: string) {
      await callAppsScript({
        action: 'delete',
        fileId
      });
    }
  };
}
