import { API_BASE } from './api';

function isMobileBrowser(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const uaMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent
  );
  const coarseSmall =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    window.innerWidth < 1024;
  return uaMobile || coarseSmall;
}

function isSameOriginUrl(url: string): boolean {
  if (typeof window === 'undefined') return true;
  if (!url.startsWith('http://') && !url.startsWith('https://')) return true;
  try {
    return new URL(url).origin === window.location.origin;
  } catch {
    return false;
  }
}

export async function downloadInvoicePdf(
  invoiceId: string,
  invoiceNo: string
): Promise<void> {
  // Bills are delivered as Excel workbooks (.xlsx)
  const safeName = `Invoice-${invoiceNo.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`;
  const directUrl = `${API_BASE}/api/invoices/${invoiceId}/xlsx`;

  // On mobile browsers, trigger a synchronous native anchor download inside the user
  // tap gesture so mobile OS download managers start immediately without losing gesture trust
  // or failing on post-await blob: URLs. Desktop behavior remains unchanged below.
  if (isMobileBrowser() && isSameOriginUrl(directUrl)) {
    const link = document.createElement('a');
    link.href = directUrl;
    link.download = safeName;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    window.setTimeout(() => link.remove(), 3000);
    return;
  }

  const blob = await fetchApiPdf(`/api/invoices/${invoiceId}/xlsx`);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function fetchAuthorizedDownload(
  endpointPath: string,
  fallbackFilename: string
): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(`${API_BASE}${endpointPath}`, {
    credentials: 'include',
  });
  if (!response.ok) {
    throw new Error(`Export failed (${response.status})`);
  }
  const cd = response.headers.get('content-disposition') ?? '';
  const match = cd.match(/filename="([^"]+)"/i);
  const filename = match?.[1] || fallbackFilename;
  const blob = await response.blob();
  return { blob, filename };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Fetches any PDF served by the API (invoice, credit note, report) as a Blob. */
export async function fetchApiPdf(path: string): Promise<Blob> {
  const response = await fetch(`${API_BASE}${path}`, { credentials: 'include' });
  if (!response.ok) {
    let message = `Unable to fetch PDF (${response.status})`;
    try {
      const data = await response.json();
      if (data?.error) message = data.error;
    } catch {
      // not JSON
    }
    throw new Error(message);
  }
  return response.blob();
}
