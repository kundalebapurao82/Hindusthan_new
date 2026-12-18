import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen, Save, SaveAll } from 'lucide-react';
import {
  SaveCancelledError,
  chooseDefaultFolder,
  describeSave,
  getDefaultFolderName,
  isFolderSaveSupported,
  saveToDefaultFolder,
  saveWithPicker,
} from '../lib/billSaver';
import { fetchApiPdf } from '../lib/pdfDownload';

interface BillSaveControlsProps {
  /** API path of the PDF, e.g. /api/invoices/:id/pdf */
  pdfPath: string;
  fileName: string;
  /** When true, pressing Enter (outside text fields and buttons) saves to the default folder. */
  enterToSave?: boolean;
  onMessage?: (msg: { type: 'success' | 'error'; text: string }) => void;
  /**
   * Runs only after "Save as…" has written the file into a folder the user chose (never after a
   * plain download). Used to delete the bill from the database once its Excel copy is saved.
   * Runs without a confirmation pop-up; only failures are reported through onMessage.
   */
  afterSaveAs?: { run: () => Promise<unknown> };
  disabled?: boolean;
}

/**
 * Save buttons for a bill PDF: "Save" writes to the default bills folder (Enter key too),
 * "Save to…" opens the native save dialog. Used in invoice and credit note previews.
 */
export function BillSaveControls({ pdfPath, fileName, enterToSave = false, onMessage, afterSaveAs, disabled = false }: BillSaveControlsProps) {
  const [busy, setBusy] = useState(false);
  const [folderName, setFolderName] = useState<string | null>(null);
  const folderSupported = isFolderSaveSupported();
  const busyRef = useRef(false);

  useEffect(() => {
    void getDefaultFolderName().then(setFolderName);
  }, []);

  const run = useCallback(
    async (mode: 'default' | 'pick') => {
      if (busyRef.current || disabled) return;
      busyRef.current = true;
      setBusy(true);
      try {
        const source = () => fetchApiPdf(pdfPath);
        const result = mode === 'default' ? await saveToDefaultFolder(source, fileName) : await saveWithPicker(source, fileName);
        if (mode === 'default') setFolderName(await getDefaultFolderName());
        if (mode === 'pick' && afterSaveAs) {
          if (result.method !== 'picker') {
            onMessage?.({
              type: 'error',
              text: `${describeSave(result)} This browser cannot save into a chosen folder, so the bill was NOT deleted from the database. Use Chrome or Edge on a computer.`,
            });
            return;
          }
          try {
            await afterSaveAs.run();
          } catch (err) {
            onMessage?.({
              type: 'error',
              text: `${describeSave(result)} But deleting the bill from the database failed: ${err instanceof Error ? err.message : 'unknown error'}`,
            });
            return;
          }
          return;
        }
      } catch (err) {
        if (!(err instanceof SaveCancelledError)) {
          onMessage?.({ type: 'error', text: err instanceof Error ? err.message : 'Could not save the bill' });
        }
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [pdfPath, fileName, onMessage, afterSaveAs, disabled]
  );

  useEffect(() => {
    if (!enterToSave) return;
    // The button that opened the preview keeps focus behind the dialog; clear it so Enter saves
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.repeat || e.isComposing) return;
      const t = e.target as HTMLElement | null;
      if (t && t.closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
      e.preventDefault();
      void run('default');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enterToSave, run]);

  const changeFolder = async () => {
    try {
      setFolderName(await chooseDefaultFolder());
    } catch (err) {
      if (!(err instanceof SaveCancelledError)) {
        onMessage?.({ type: 'error', text: err instanceof Error ? err.message : 'Could not change the folder' });
      }
    }
  };

  return (
    <div className="flex items-center gap-1.5 sm:gap-2">
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() => void run('default')}
        title={
          folderSupported
            ? folderName
              ? `Save to “${folderName}” (Enter)`
              : 'Choose a default bills folder and save (Enter)'
            : 'Download to your Downloads folder (Enter)'
        }
        className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-lg bg-amberB2B hover:bg-amberB2B-dark disabled:opacity-60 text-white text-xs font-bold"
      >
        <Save className="w-3.5 h-3.5" />
        <span>{busy ? 'Saving…' : 'Save'}</span>
        {enterToSave && <kbd className="hidden sm:inline ml-1 px-1 rounded bg-white/20 text-[10px] font-semibold">Enter</kbd>}
      </button>
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() => void run('pick')}
        title={afterSaveAs ? 'Choose a folder, save the bill there, then delete it from the database' : 'Choose where to save this bill'}
        className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-lg bg-white/15 hover:bg-white/25 disabled:opacity-60 text-white text-xs font-semibold"
      >
        <SaveAll className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">Save as…</span>
      </button>
      {folderSupported && (
        <button
          type="button"
          onClick={() => void changeFolder()}
          title={folderName ? `Default bills folder: ${folderName}. Click to change.` : 'Set the default bills folder'}
          className="hidden md:inline-flex items-center gap-1 px-2 py-1.5 min-h-[36px] rounded-lg hover:bg-white/15 text-slate-200 text-[11px] font-medium max-w-[160px]"
        >
          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{folderName ?? 'Set folder'}</span>
        </button>
      )}
    </div>
  );
}
