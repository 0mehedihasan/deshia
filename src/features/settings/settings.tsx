'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Archive, FolderOpen } from 'lucide-react';
import { Panel, PanelBody, PanelHeader, PanelTitle } from '@/components/ui/panel';
import { withVersion } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { WorkspaceTopBar } from '@/components/workspace-top-bar';
import { AppFooter } from '@/components/app-footer';
import { selectDirectory } from '@/lib/native-dialog';
import { backupWorkspaceAction } from '@/app/actions/backup';
import { changeWorkspaceFoldersAction } from '@/app/actions/workspace';

interface ComponentSummary {
  key: string;
  label: string;
  required: boolean;
  box: 'required' | 'optional' | 'none';
}
interface ViewSummary {
  key: string;
  label: string;
  components: ComponentSummary[];
}
interface ClassSummary {
  key: string;
  label: string;
  views: ViewSummary[];
}
interface SchemaSummary {
  name: string;
  description: string;
  classes: ClassSummary[];
}

interface WorkspaceInfo {
  id: string;
  name: string;
  sourceDir: string;
  outputDir: string;
  schemaName: string;
  schemaVersion: number;
}

const EXPORT_FORMATS = [
  'Pascal VOC XML',
  'COCO JSON',
  'YOLO TXT',
  'CVAT 1.1 XML (objects)',
  'CVAT video XML (video)',
  'Native project JSON (objects)',
];

function boxTone(box: ComponentSummary['box']) {
  return box === 'required' ? 'primary' : box === 'optional' ? 'muted' : 'neutral';
}

export function Settings({
  workspace,
  schema,
}: {
  workspace: WorkspaceInfo;
  schema: SchemaSummary | null;
}) {
  const [backupDir, setBackupDir] = React.useState('');
  const [backupStatus, setBackupStatus] = React.useState<string | null>(null);
  const [backupBusy, setBackupBusy] = React.useState(false);

  const router = useRouter();
  const [sourceDir, setSourceDir] = React.useState(workspace.sourceDir);
  const [outputDir, setOutputDir] = React.useState(workspace.outputDir);
  const [folderStatus, setFolderStatus] = React.useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [foldersBusy, setFoldersBusy] = React.useState(false);
  const foldersChanged =
    sourceDir.trim() !== workspace.sourceDir || outputDir.trim() !== workspace.outputDir;

  const saveFolders = async () => {
    setFoldersBusy(true);
    setFolderStatus(null);
    try {
      const res = await changeWorkspaceFoldersAction({ id: workspace.id, sourceDir, outputDir });
      setFolderStatus({ ok: res.ok, text: res.ok ? res.message : res.error });
      if (res.ok) router.refresh();
    } catch (err) {
      setFolderStatus({ ok: false, text: (err as Error).message });
    } finally {
      setFoldersBusy(false);
    }
  };

  const runBackup = async () => {
    setBackupBusy(true);
    setBackupStatus(null);
    try {
      const res = await backupWorkspaceAction(workspace.id, backupDir);
      setBackupStatus(res.ok ? `Snapshot written to ${res.path}` : `Backup failed: ${res.error}`);
    } catch (err) {
      setBackupStatus(`Backup failed: ${(err as Error).message}`);
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-bg">
      <WorkspaceTopBar workspaceId={workspace.id} name={workspace.name} active="settings" />

      <main className="mx-auto w-full max-w-5xl flex-1 space-y-6 px-6 py-6">
        <Panel>
          <PanelHeader>
            <PanelTitle>Workspace</PanelTitle>
          </PanelHeader>
          <PanelBody>
            <dl className="grid gap-x-6 gap-y-2 text-meta-lg sm:grid-cols-[160px_minmax(0,1fr)]">
              <dt className="text-muted">Name</dt>
              <dd className="text-text">{workspace.name}</dd>
              <dt className="text-muted">Schema</dt>
              <dd className="font-mono text-text-secondary">
                {withVersion(workspace.schemaName, workspace.schemaVersion)}
              </dd>
            </dl>
            <p className="mt-3 text-meta text-muted">Change the labels on the Schemas page.</p>
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader>
            <PanelTitle>Folders</PanelTitle>
          </PanelHeader>
          <PanelBody className="space-y-3">
            <p className="text-meta text-muted">
              Moved your folders? Choose where they are now. Photos are matched by content, so
              annotations stay on the right photo. No files are moved or changed.
            </p>
            {(
              [
                ['Source folder', sourceDir, setSourceDir],
                ['Output folder', outputDir, setOutputDir],
              ] as const
            ).map(([label, value, setValue]) => (
              <div key={label} className="flex flex-wrap items-center gap-2">
                <span className="w-28 text-meta-lg text-muted">{label}</span>
                <input
                  className="min-w-[18rem] flex-1 rounded-md border border-border-strong bg-elevated px-2.5 py-1.5 font-mono text-meta text-text"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  aria-label={label}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    try {
                      const picked = await selectDirectory(`Choose the ${label.toLowerCase()}`);
                      if (picked) setValue(picked);
                    } catch (err) {
                      setFolderStatus({ ok: false, text: (err as Error).message });
                    }
                  }}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Browse
                </Button>
              </div>
            ))}
            <Button
              size="sm"
              variant="primary"
              onClick={() => void saveFolders()}
              disabled={foldersBusy || !foldersChanged}
            >
              {foldersBusy ? 'Checking photos…' : 'Save folders'}
            </Button>
            {folderStatus && (
              <p
                role={folderStatus.ok ? 'status' : 'alert'}
                className={`whitespace-pre-line break-words text-meta ${folderStatus.ok ? 'text-success' : 'text-error'}`}
              >
                {folderStatus.text}
              </p>
            )}
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader>
            <PanelTitle>Local snapshot</PanelTitle>
          </PanelHeader>
          <PanelBody className="space-y-3">
            <p className="text-meta text-muted">
              Copy the checkpointed database and this workspace&apos;s output tree into a portable
              folder with a checksum manifest. To use it, choose “Restore a backup” on the start
              screen.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="min-w-[18rem] flex-1 rounded-md border border-border-strong bg-elevated px-2.5 py-1.5 font-mono text-meta text-text"
                value={backupDir}
                onChange={(e) => setBackupDir(e.target.value)}
                placeholder="Absolute folder for the snapshot"
                aria-label="Snapshot folder"
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  try {
                    const picked = await selectDirectory('Choose a backup folder');
                    if (picked) setBackupDir(picked);
                  } catch (err) {
                    setBackupStatus(`Could not open the folder picker: ${(err as Error).message}`);
                  }
                }}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Browse
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void runBackup()}
                disabled={backupBusy || !backupDir.trim()}
              >
                <Archive className="h-3.5 w-3.5" />
                {backupBusy ? 'Writing…' : 'Create snapshot'}
              </Button>
            </div>
            {backupStatus && (
              <p className="break-all text-meta text-text-secondary">{backupStatus}</p>
            )}
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader>
            <PanelTitle>Export formats</PanelTitle>
          </PanelHeader>
          <PanelBody className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {EXPORT_FORMATS.map((name) => (
                <Badge key={name} tone="success">
                  {name}
                </Badge>
              ))}
            </div>
            <p className="text-meta text-muted">
              A Components submit writes VOC <span className="font-mono">.xml</span>, COCO{' '}
              <span className="font-mono">.json</span> and YOLO{' '}
              <span className="font-mono">.txt</span> to{' '}
              <span className="font-mono">ANNOTATED/&lt;class&gt;/&lt;view&gt;/annotations/</span>,
              with YOLO class ids in <span className="font-mono">ANNOTATED/classes.txt</span>. An
              Objects submit writes every format above to{' '}
              <span className="font-mono">ANNOTATED/objects/all/annotations/</span>, with its own{' '}
              <span className="font-mono">ANNOTATED/objects/classes.txt</span>.
            </p>
          </PanelBody>
        </Panel>

        {schema && (
          <Panel>
            <PanelHeader>
              <PanelTitle>Schema — {schema.name}</PanelTitle>
              <span className="text-meta text-muted">{schema.classes.length} classes</span>
            </PanelHeader>
            <PanelBody className="space-y-5">
              {schema.description && (
                <p className="text-body text-text-secondary">{schema.description}</p>
              )}
              {schema.classes.map((c) => (
                <div key={c.key} className="space-y-3">
                  <h3 className="text-body-lg font-semibold text-text">
                    {c.label} <span className="font-mono text-meta text-muted">/{c.key}</span>
                  </h3>
                  <div className="grid gap-3 md:grid-cols-3">
                    {c.views.map((v) => (
                      <div key={v.key} className="rounded-lg border border-border bg-elevated p-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-meta-lg font-medium text-text">{v.label}</span>
                          <span className="font-mono text-meta text-muted">{v.key}</span>
                        </div>
                        <ul className="space-y-1.5">
                          {v.components.map((cp) => (
                            <li key={cp.key} className="flex items-center justify-between gap-2">
                              <span className="truncate text-meta-lg text-text-secondary">
                                {cp.label}
                              </span>
                              <Badge tone={boxTone(cp.box)} mono>
                                {cp.box}
                              </Badge>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </PanelBody>
          </Panel>
        )}
      </main>

      <AppFooter />
    </div>
  );
}
