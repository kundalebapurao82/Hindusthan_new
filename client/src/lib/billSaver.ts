/**
 * Saving bills (invoice / credit note PDFs) to a folder on this computer.
 *
 * - "Save" (or the Enter key) writes into the default bills folder chosen once by the user.
 * - "Save to…" opens the native save dialog; the browser reopens it in the last folder used.
 * - Files are never overwritten: "Invoice-401_26-27.pdf" becomes "Invoice-401_26-27 (1).pdf".
 *
 * Folder access uses the File System Access API (Chrome / Edge on desktop). Other browsers
 * (Safari, Firefox, phones) cannot write to a chosen folder, so the PDF is downloaded to the
 * browser's Downloads folder instead and the message says so.
 */

interface FsWritable {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
}
interface FsFileHandle {
  kind: 'file';
  name: string;
  createWritable(): Promise<FsWritable>;
}
interface FsDirHandle {
  kind: 'directory';
  name: string;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsFileHandle>;
  queryPermission?(opts: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(opts: { mode: 'readwrite' }): Promise<PermissionState>;
}
type PickerWindow = Window & {
  showDirectoryPicker?: (opts?: { id?: string; mode?: 'readwrite'; startIn?: string | FsDirHandle }) => Promise<FsDirHandle>;
  showSaveFilePicker?: (opts?: {
    id?: string;
    suggestedName?: string;
    startIn?: string | FsDirHandle;
    types?: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<FsFileHandle>;
};

const DB_NAME = 'hb-bill-storage';
const STORE = 'handles';
const DEFAULT_KEY = 'default-folder';

export interface SaveResult {
  fileName: string;
  /** Human readable place, e.g. "Bills folder “GST Bills”" or "Downloads". */
  location: string;
  method: 'folder' | 'picker' | 'download';
}

function pickerWindow(): PickerWindow | null {
  return typeof window === 'undefined' ? null : (window as PickerWindow);
}

export function isFolderSaveSupported(): boolean {
  const w = pickerWindow();
  return Boolean(w && typeof w.showDirectoryPicker === 'function' && typeof indexedDB !== 'undefined');
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export class SaveCancelledError extends Error {
  constructor() {
    super('Save cancelled');
  }
}

export function safePdfName(prefix: string, number: string): string {
  return `${prefix}-${number.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
}

export function safeXlsxName(prefix: string, number: string): string {
  return `${prefix}-${number.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`;
}

function fileTypesFor(fileName: string) {
  return /\.xlsx$/i.test(fileName)
    ? [
        {
          description: 'Excel workbook',
          accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] },
        },
      ]
    : [{ description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } }];
}

/** "Invoice.pdf" -> "Invoice (1).pdf" */
export function numberedName(fileName: string, n: number): string {
  if (n <= 0) return fileName;
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? `${fileName.slice(0, dot)} (${n})${fileName.slice(dot)}` : `${fileName} (${n})`;
}

export async function getDefaultFolderName(): Promise<string | null> {
  if (!isFolderSaveSupported()) return null;
  try {
    const handle = await idbGet<FsDirHandle>(DEFAULT_KEY);
    return handle?.name ?? null;
  } catch {
    return null;
  }
}

/** Asks the user to pick the default bills folder and remembers it on this device. */
export async function chooseDefaultFolder(): Promise<string> {
  const w = pickerWindow();
  if (!w?.showDirectoryPicker) {
    throw new Error('This browser cannot save to a chosen folder. Bills will go to your Downloads folder.');
  }
  try {
    const handle = await w.showDirectoryPicker({ id: 'hb-bills', mode: 'readwrite', startIn: 'documents' });
    await idbSet(DEFAULT_KEY, handle);
    return handle.name;
  } catch (err) {
    if (isAbort(err)) throw new SaveCancelledError();
    throw err;
  }
}

async function ensurePermission(handle: FsDirHandle): Promise<boolean> {
  if (!handle.queryPermission || !handle.requestPermission) return true;
  if ((await handle.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
  return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
}

async function fileExists(dir: FsDirHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'NotFoundError' || err.name === 'TypeMismatchError')) {
      return err.name === 'TypeMismatchError';
    }
    throw err;
  }
}

async function writeFile(handle: FsFileHandle, blob: Blob) {
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export type BlobSource = Blob | (() => Promise<Blob>);

async function resolveBlob(src: BlobSource): Promise<Blob> {
  return typeof src === 'function' ? src() : src;
}

/**
 * Saves into the default bills folder (asks for it the first time). Falls back to a download.
 * The folder prompt / permission request happens before the PDF is fetched, while the
 * click or Enter key still counts as a user action for the browser.
 */
export async function saveToDefaultFolder(source: BlobSource, fileName: string): Promise<SaveResult> {
  if (!isFolderSaveSupported()) {
    downloadBlob(await resolveBlob(source), fileName);
    return { fileName, location: 'your Downloads folder', method: 'download' };
  }

  let dir = await idbGet<FsDirHandle>(DEFAULT_KEY).catch(() => undefined);
  if (!dir) {
    await chooseDefaultFolder();
    dir = await idbGet<FsDirHandle>(DEFAULT_KEY);
    if (!dir) throw new Error('Could not remember the chosen folder');
  }

  if (!(await ensurePermission(dir))) {
    throw new Error(`Permission to save into “${dir.name}” was not given. Click Save again and allow access, or use Save to…`);
  }

  let finalName = fileName;
  for (let n = 0; n < 1000; n += 1) {
    finalName = numberedName(fileName, n);
    if (!(await fileExists(dir, finalName))) break;
  }

  const blob = await resolveBlob(source);
  const fileHandle = await dir.getFileHandle(finalName, { create: true });
  await writeFile(fileHandle, blob);
  return { fileName: finalName, location: `folder “${dir.name}”`, method: 'folder' };
}

/** Opens the native "Save as" dialog (starts in the last folder used). Falls back to a download. */
export async function saveWithPicker(source: BlobSource, fileName: string): Promise<SaveResult> {
  const w = pickerWindow();
  if (!w?.showSaveFilePicker) {
    downloadBlob(await resolveBlob(source), fileName);
    return { fileName, location: 'your Downloads folder', method: 'download' };
  }
  try {
    const defaultDir = await idbGet<FsDirHandle>(DEFAULT_KEY).catch(() => undefined);
    const handle = await w.showSaveFilePicker({
      id: 'hb-bill-save',
      suggestedName: fileName,
      ...(defaultDir ? { startIn: defaultDir } : { startIn: 'documents' }),
      types: fileTypesFor(fileName),
    });
    await writeFile(handle, await resolveBlob(source));
    return { fileName: handle.name, location: 'the folder you chose', method: 'picker' };
  } catch (err) {
    if (isAbort(err)) throw new SaveCancelledError();
    throw err;
  }
}

export function describeSave(result: SaveResult): string {
  return `Saved ${result.fileName} to ${result.location}.`;
}
