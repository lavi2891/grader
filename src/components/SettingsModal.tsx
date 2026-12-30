import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BackupImportMode } from '../shared/types';
import { downloadBackupJson } from '../storage/backup';
import { getGraderStore } from '../storage/db';

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onDataChanged: () => void;
}

interface StorageStats {
  rostersCount: number;
  sessionsCount: number;
  scansCount: number;
}

export function SettingsModal({ open, onClose, onDataChanged }: SettingsModalProps) {
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [importMode, setImportMode] = useState<BackupImportMode>('merge');
  const [isBusy, setIsBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function refreshStats() {
    try {
      const store = getGraderStore();
      const [rosters, sessions] = await Promise.all([store.listRosters(), store.listSessions()]);
      const scansCount = sessions.reduce((sum, s) => sum + s.scanCount, 0);
      setStats({
        rostersCount: rosters.length,
        sessionsCount: sessions.length,
        scansCount,
      });
    } catch {
      setStats(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    setStatusMessage(null);
    setErrorMessage(null);
    setConfirmClear(false);
    void refreshStats();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isBusy) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isBusy, onClose]);

  if (!open) return null;

  async function handleExportBackup() {
    setIsBusy(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      const backup = await getGraderStore().exportBackup();
      downloadBackupJson(backup);
      setStatusMessage(
        `קובץ הגיבוי הורד (${backup.rosters.length} כיתות, ${backup.sessions.length} מבחנים, ${backup.scans.length} סריקות).`
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בייצוא הגיבוי.');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleImportFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setIsBusy(true);
    setStatusMessage(null);
    setErrorMessage(null);
    setConfirmClear(false);

    try {
      const text = await file.text();
      const summary = await getGraderStore().importBackup(text, importMode);
      await refreshStats();
      onDataChanged();
      setStatusMessage(
        `הגיבוי יובא בהצלחה (${summary.rostersCount} כיתות, ${summary.sessionsCount} מבחנים, ${summary.scansCount} סריקות).`
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בייבוא קובץ הגיבוי.');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleClearAllData() {
    setIsBusy(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await getGraderStore().clearAllData();
      setConfirmClear(false);
      await refreshStats();
      onDataChanged();
      setStatusMessage('כל הנתונים המקומיים נמחקו ממכשיר זה.');
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה במחיקת הנתונים המקומיים.');
    } finally {
      setIsBusy(false);
    }
  }

  const hasAnyData =
    stats !== null && (stats.rostersCount > 0 || stats.sessionsCount > 0 || stats.scansCount > 0);

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="no-print fixed inset-0 z-50 flex w-full max-w-[100vw] items-center justify-center overflow-x-hidden bg-slate-950/45 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!isBusy) onClose();
      }}
    >
      <div
        className="w-[calc(100vw-2rem)] max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl sm:w-full sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
          <div className="min-w-0">
            <h2 id="settings-modal-title" className="text-base font-extrabold text-slate-900">
              הגדרות וגיבוי מקומי
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              כל הנתונים נשמרים בדפדפן במכשיר זה בלבד.
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="סגור הגדרות"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
          >
            ✕
          </button>
        </div>

        {/* Local Data Overview Strip */}
        {stats && (
          <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center">
            <div>
              <div className="text-lg font-black text-slate-900">{stats.rostersCount}</div>
              <div className="text-[11px] font-semibold text-slate-500">כיתות</div>
            </div>
            <div>
              <div className="text-lg font-black text-slate-900">{stats.sessionsCount}</div>
              <div className="text-[11px] font-semibold text-slate-500">מבחנים</div>
            </div>
            <div>
              <div className="text-lg font-black text-slate-900">{stats.scansCount}</div>
              <div className="text-[11px] font-semibold text-slate-500">סריקות</div>
            </div>
          </div>
        )}

        {statusMessage && (
          <div
            role="status"
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800"
          >
            ✓ {statusMessage}
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800"
          >
            {errorMessage}
          </div>
        )}

        {/* JSON Backup Export & Import */}
        <section className="space-y-3 rounded-xl border border-slate-200 p-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">גיבוי והעברה בין מכשירים</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              ייצא קובץ JSON הכולל את כל הכיתות, המבחנים והציונים — שימושי להעברה בין המחשב לטלפון.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleExportBackup()}
              className="min-w-[130px] flex-1 rounded-xl bg-blue-700 px-3.5 py-2.5 text-xs font-extrabold text-white shadow-2xs transition hover:bg-blue-800 disabled:bg-slate-300"
            >
              ייצוא גיבוי (JSON)
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => fileInputRef.current?.click()}
              className="min-w-[130px] flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-800 transition hover:bg-slate-50 disabled:opacity-50"
            >
              ייבוא מקובץ (JSON)
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />

          <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs text-slate-600">
            <span className="font-semibold text-slate-700">מצב ייבוא:</span>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name="backup-import-mode"
                checked={importMode === 'merge'}
                onChange={() => setImportMode('merge')}
                className="text-blue-700 focus:ring-blue-600"
              />
              <span>מיזוג עם קיים (מומלץ)</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name="backup-import-mode"
                checked={importMode === 'replace'}
                onChange={() => setImportMode('replace')}
                className="text-blue-700 focus:ring-blue-600"
              />
              <span>החלפת הכל</span>
            </label>
          </div>
        </section>

        {/* Clear Local Data (with confirmation) */}
        <section className="space-y-2.5 rounded-xl border border-red-200/80 bg-red-50/40 p-4">
          <div>
            <h3 className="text-sm font-bold text-red-900">ניקוי נתונים ממכשיר זה</h3>
            <p className="mt-0.5 text-xs text-red-800/80">
              שימושי בסיום עבודה במחשב משותף בבית הספר.
            </p>
          </div>

          {!confirmClear ? (
            <button
              type="button"
              disabled={isBusy || !hasAnyData}
              onClick={() => setConfirmClear(true)}
              className="rounded-xl border border-red-300 bg-white px-3.5 py-2 text-xs font-bold text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              מחק את כל הנתונים המקומיים
            </button>
          ) : (
            <div className="space-y-2 rounded-xl border border-red-300 bg-white p-3 text-xs">
              <p className="font-bold text-red-900">
                למחוק לצמיתות את כל הכיתות, המבחנים והציונים ממכשיר זה? לא ניתן לבטל פעולה זו.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleClearAllData()}
                  className="rounded-lg bg-red-600 px-3.5 py-1.5 font-extrabold text-white transition hover:bg-red-700 disabled:bg-red-300"
                >
                  אישור מחיקה מלאה
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmClear(false)}
                  className="rounded-lg px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
                >
                  ביטול
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
