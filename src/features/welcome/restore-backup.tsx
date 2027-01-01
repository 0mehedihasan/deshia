'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, RotateCcw } from 'lucide-react';
import { restoreBackupAction, type RestoreResult } from '@/app/actions/backup';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { selectDirectory } from '@/lib/native-dialog';
import { PathField } from './path-field';

/** Two steps: check the folder and show what is in it, then replace the data. */
export function RestoreBackup({ nativeBrowse }: { nativeBrowse: boolean }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [dir, setDir] = React.useState('');
  const [result, setResult] = React.useState<RestoreResult | null>(null);
  const [busy, setBusy] = React.useState(false);

  const change = (value: string) => {
    setDir(value);
    setResult(null);
  };
  const run = async (confirm: boolean) => {
    setBusy(true);
    try {
      const next = await restoreBackupAction(dir, confirm);
      setResult(next);
      if (next.ok && confirm) router.refresh();
    } catch (err) {
      setResult({ ok: false, error: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const done = result?.ok && result.previousDatabase;

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          change('');
          setOpen(true);
        }}
      >
        <RotateCcw size={14} />
        Restore a backup
      </Button>
      {open && (
        <Dialog open onOpenChange={() => !busy && setOpen(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Restore a backup</DialogTitle>
              <DialogDescription>
                Choose a folder made with “Create snapshot” in Settings.
              </DialogDescription>
            </DialogHeader>
            <div className="mt-4 space-y-4">
              {!done && (
                <PathField
                  label="Backup folder"
                  value={dir}
                  placeholder="/path/to/deshia-backup-…"
                  nativeBrowse={nativeBrowse}
                  onChange={change}
                  onBrowse={() =>
                    void selectDirectory('Choose a backup folder')
                      .then((picked) => picked && change(picked))
                      .catch((err: Error) => setResult({ ok: false, error: err.message }))
                  }
                />
              )}
              {result && !result.ok && (
                <p
                  role="alert"
                  className="rounded border border-error/30 bg-error/10 px-3 py-2 text-meta-lg text-error"
                >
                  {result.error}
                </p>
              )}
              {result?.ok && !done && (
                <div className="space-y-2 rounded border border-warning/30 bg-warning/10 px-3 py-2 text-meta-lg text-warning">
                  <p>
                    Backup of “{result.backup.workspace}” from{' '}
                    {new Date(result.backup.createdAt).toLocaleString()}: {result.backup.annotated}{' '}
                    of {result.backup.images} images annotated.
                  </p>
                  <p>
                    This replaces the annotations of <strong>all workspaces</strong> with the
                    backup. A copy of the current data is kept first. Your photos and exported files
                    are not changed.
                  </p>
                </div>
              )}
              {done && (
                <div
                  role="status"
                  className="rounded border border-success/30 bg-success/10 px-3 py-2 text-meta-lg text-success"
                >
                  <p>Backup restored. The data from before is kept here:</p>
                  <p className="mt-1 break-all font-mono text-meta">{done}</p>
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
                  {done ? 'Close' : 'Cancel'}
                </Button>
                {!done && (
                  <Button
                    variant={result?.ok ? 'danger' : 'primary'}
                    onClick={() => void run(result?.ok === true)}
                    disabled={busy || !dir.trim()}
                  >
                    {busy && <Loader2 size={16} className="animate-spin" />}
                    {result?.ok ? 'Replace current data' : 'Check backup'}
                  </Button>
                )}
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
