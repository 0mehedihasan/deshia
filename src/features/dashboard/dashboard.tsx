'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Film,
  FolderCheck,
  FolderOutput,
  FolderSearch,
  Image as ImageIcon,
  Loader2,
  PlayCircle,
  RotateCcw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Panel, PanelBody, PanelHeader, PanelTitle } from '@/components/ui/panel';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/status-badge';
import { WorkspaceTopBar } from '@/components/workspace-top-bar';
import { AppFooter } from '@/components/app-footer';
import { formatBytes, formatPercent, withVersion } from '@/lib/utils';
import { reexportImageAction } from '@/app/actions/annotation';
import {
  scanAndImportAction,
  scanOutputAction,
  type OutputScanSummary,
  type ScanImportSummary,
} from '@/app/actions/scan';
import { OutputSummary } from './output-summary';
import type { ImageStatus } from '@/types/domain';
import type { StatusCounts } from '@/db/repositories/images';

export interface DashboardImage {
  id: string;
  datasetIndex: number;
  filename: string;
  status: ImageStatus;
  width: number;
  height: number;
  fileSize: number;
  isVideo: boolean;
}

interface WorkspaceInfo {
  id: string;
  name: string;
  sourceDir: string;
  outputDir: string;
  schemaId: string;
  schemaName: string;
  schemaVersion: number;
}

/** Small preview of a photo; an icon stands in when there is none to show. */
function Thumbnail({ image, available }: { image: DashboardImage; available: boolean }) {
  const [failed, setFailed] = React.useState(false);
  const Icon = image.isVideo ? Film : ImageIcon;
  return (
    <span className="grid h-10 w-10 place-items-center overflow-hidden rounded-sm bg-elevated text-muted">
      {available && !image.isVideo && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- served by our own byte route
        <img
          src={`/api/image/${image.id}?thumb`}
          alt=""
          width={40}
          height={40}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <Icon size={16} aria-hidden />
      )}
    </span>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="px-4 py-3">
      <dt className="metric-label">{label}</dt>
      {/* Colour means "there are some"; a zero has nothing to report. */}
      <dd
        className={`mt-1 font-mono text-section-lg tabular-nums ${value === 0 ? 'text-muted' : (tone ?? 'text-text')}`}
      >
        {value}
      </dd>
    </div>
  );
}

export function Dashboard({
  workspace,
  missingFolders,
  counts,
  images,
  next,
}: {
  workspace: WorkspaceInfo;
  /** Which of the two folders is not on disk: 'source', 'output' or both. */
  missingFolders: string[];
  counts: StatusCounts;
  images: DashboardImage[];
  next: { imageId: string; resuming: boolean } | null;
}) {
  const router = useRouter();
  const [scanning, startScan] = React.useTransition();
  const [summary, setSummary] = React.useState<ScanImportSummary | null>(null);
  const [scanningOutput, startOutputScan] = React.useTransition();
  const [outputSummary, setOutputSummary] = React.useState<OutputScanSummary | null>(null);

  // A lost server rejects the action itself instead of returning a result.
  const [scanError, setScanError] = React.useState<string | null>(null);

  const runScan = () => {
    setSummary(null);
    setScanError(null);
    startScan(async () => {
      try {
        setSummary(await scanAndImportAction(workspace.id));
        router.refresh();
      } catch (err) {
        setScanError(`Scan failed: ${(err as Error).message}`);
      }
    });
  };

  // Read-only inventory of the DeshiA_Output tree — the output-side counterpart
  // to "Scan source". Does not mutate the DB, so no router.refresh() is needed.
  const runOutputScan = () => {
    setOutputSummary(null);
    setScanError(null);
    startOutputScan(async () => {
      try {
        setOutputSummary(await scanOutputAction(workspace.id));
      } catch (err) {
        setScanError(`Output scan failed: ${(err as Error).message}`);
      }
    });
  };

  // One request per image: progress is real, and it can be stopped at any time.
  const [exporting, setExporting] = React.useState<{ done: number; total: number } | null>(null);
  const [exportReport, setExportReport] = React.useState<{
    text: string;
    failures: string[];
  } | null>(null);
  const stopExport = React.useRef(false);
  React.useEffect(
    () => () => {
      stopExport.current = true;
    },
    [],
  );

  const exportAllAgain = async () => {
    const finished = images.filter((i) => i.status === 'ANNOTATED');
    const failures: string[] = [];
    let written = 0;
    stopExport.current = false;
    setExportReport(null);
    for (const [index, img] of finished.entries()) {
      if (stopExport.current) break;
      setExporting({ done: index, total: finished.length });
      try {
        const result = await reexportImageAction(workspace.id, img.id);
        if (result.ok) written += 1;
        else failures.push(`${img.filename}: ${result.errors.join(' ')}`);
      } catch (err) {
        // The server is gone, so the remaining images would all fail too.
        failures.push(`Stopped at ${img.filename}: ${(err as Error).message}`);
        break;
      }
    }
    setExporting(null);
    setExportReport({
      text: `Exported ${written} of ${finished.length} annotated images.`,
      failures,
    });
    router.refresh();
  };

  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<ImageStatus | 'ALL'>('ALL');
  const shown = images.filter(
    (i) =>
      (statusFilter === 'ALL' || i.status === statusFilter) &&
      `${String(i.datasetIndex).padStart(3, '0')} ${i.filename}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );

  const annotateUrl = (imageId: string) => `/workspace/${workspace.id}/annotate?image=${imageId}`;

  const done = counts.annotated + counts.skipped;
  const progress = counts.total > 0 ? done / counts.total : 0;

  return (
    <div className="flex min-h-screen flex-col bg-bg">
      <WorkspaceTopBar workspaceId={workspace.id} name={workspace.name} active="dashboard" />

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-6 py-6">
        {/* Workspace facts + primary actions */}
        <Panel>
          <PanelBody className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center gap-2">
                <h1 className="text-section-lg font-semibold text-text">{workspace.name}</h1>
                <Badge tone="primary" mono>
                  {withVersion(workspace.schemaName, workspace.schemaVersion)}
                </Badge>
              </div>
              <dl className="grid gap-x-6 gap-y-1 text-meta-lg sm:grid-cols-[auto_minmax(0,1fr)]">
                <dt className="text-muted">Source</dt>
                <dd className="truncate font-mono text-text-secondary">{workspace.sourceDir}</dd>
                <dt className="text-muted">Output</dt>
                <dd className="truncate font-mono text-text-secondary">{workspace.outputDir}</dd>
              </dl>
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={runScan} disabled={scanning}>
                {scanning ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <FolderSearch size={16} />
                )}
                {counts.total > 0 ? 'Rescan source' : 'Scan source'}
              </Button>
              <Button variant="secondary" onClick={runOutputScan} disabled={scanningOutput}>
                {scanningOutput ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <FolderCheck size={16} />
                )}
                Scan output
              </Button>
              {counts.annotated > 0 && (
                <Button
                  variant="secondary"
                  title="Write the files of every annotated image again"
                  onClick={() => {
                    if (exporting) stopExport.current = true;
                    else void exportAllAgain();
                  }}
                >
                  {exporting ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <FolderOutput size={16} />
                  )}
                  {exporting ? `Stop (${exporting.done}/${exporting.total})` : 'Export all again'}
                </Button>
              )}
              {next && (
                <Button variant="primary" onClick={() => router.push(annotateUrl(next.imageId))}>
                  {next.resuming ? <RotateCcw size={16} /> : <PlayCircle size={16} />}
                  {next.resuming ? 'Resume annotating' : 'Start annotating'}
                </Button>
              )}
            </div>
          </PanelBody>
        </Panel>

        {missingFolders.length > 0 && (
          <p
            role="alert"
            className="rounded border border-warning/30 bg-warning/10 px-3 py-2 text-meta-lg text-warning"
          >
            The {missingFolders.join(' and ')} folder{missingFolders.length > 1 ? 's are' : ' is'}{' '}
            missing. Your annotations are safe in the database. If you moved anything, choose the
            new place in{' '}
            <Link href={`/workspace/${workspace.id}/settings`} className="font-medium underline">
              Settings
            </Link>
            .
          </p>
        )}

        {exportReport && (
          <div
            role="status"
            className={`rounded border px-3 py-2 text-meta-lg ${
              exportReport.failures.length > 0
                ? 'border-error/30 bg-error/10 text-error'
                : 'border-success/30 bg-success/10 text-success'
            }`}
          >
            {exportReport.text}
            {exportReport.failures.length > 0 && (
              <ul className="mt-1 max-h-40 list-disc overflow-auto pl-5">
                {exportReport.failures.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {scanError && (
          <p
            role="alert"
            className="rounded border border-error/30 bg-error/10 px-3 py-2 text-meta-lg text-error"
          >
            {scanError}
          </p>
        )}

        {summary && (
          <p
            className={`rounded border px-3 py-2 text-meta-lg ${
              summary.ok
                ? 'border-success/30 bg-success/10 text-success'
                : 'border-error/30 bg-error/10 text-error'
            }`}
          >
            {summary.ok
              ? `Scan complete — ${summary.imported} imported, ${summary.skippedExisting} already present, ${summary.duplicates} content duplicates skipped, ${summary.unsupported} unsupported, ${summary.errors} errors.`
              : `Scan failed: ${summary.error}`}
          </p>
        )}

        {outputSummary &&
          (!outputSummary.ok ? (
            <p className="rounded border border-error/30 bg-error/10 px-3 py-2 text-meta-lg text-error">
              Output scan failed: {outputSummary.error}
            </p>
          ) : !outputSummary.exists ? (
            <p className="rounded border border-border bg-elevated px-3 py-2 text-meta-lg text-text-secondary">
              No <span className="font-mono">DeshiA_Output</span> found yet under{' '}
              <span className="font-mono">{outputSummary.outputRoot}</span>. It is created with the
              workspace and filled as you submit images.
            </p>
          ) : (
            <OutputSummary summary={outputSummary} />
          ))}

        {/* Progress + status counts */}
        <Panel>
          <div className="flex items-center gap-4 px-4 pb-3 pt-4">
            <h2 className="text-body font-medium text-text">Progress</h2>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
            <span className="font-mono text-meta-lg tabular-nums text-text-secondary">
              {done} of {counts.total} done · {formatPercent(progress)}
            </span>
          </div>
          <dl className="grid grid-cols-3 border-t border-border sm:grid-cols-6 sm:divide-x sm:divide-border">
            <Stat label="Total" value={counts.total} />
            <Stat label="Pending" value={counts.pending} />
            <Stat label="In progress" value={counts.inProgress} tone="text-primary" />
            <Stat label="Annotated" value={counts.annotated} tone="text-success" />
            <Stat label="Skipped" value={counts.skipped} tone="text-warning" />
            <Stat label="Errors" value={counts.error} tone="text-error" />
          </dl>
        </Panel>

        {/* Image inventory */}
        <Panel>
          <PanelHeader>
            <PanelTitle>Images</PanelTitle>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name or number"
                aria-label="Search images"
                className="w-52 rounded-md border border-border-strong bg-elevated px-2.5 py-1 text-meta text-text"
              />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as ImageStatus | 'ALL')}
                aria-label="Filter by status"
                className="rounded-md border border-border-strong bg-elevated px-2 py-1 text-meta text-text"
              >
                <option value="ALL">All statuses</option>
                <option value="PENDING">Pending</option>
                <option value="IN_PROGRESS">In progress</option>
                <option value="ANNOTATED">Annotated</option>
                <option value="SKIPPED">Skipped</option>
                <option value="ERROR">Error</option>
              </select>
              <span className="text-meta text-muted">
                {shown.length} of {images.length}
              </span>
            </div>
          </PanelHeader>
          <PanelBody className="p-0">
            {images.length === 0 ? (
              <p className="px-4 py-10 text-center text-body text-muted">
                No images imported yet. Scan the source folder to begin.
              </p>
            ) : (
              <div className="max-h-[max(420px,70vh)] overflow-auto">
                <table className="w-full border-collapse text-meta-lg">
                  <thead className="sticky top-0 z-10 bg-surface">
                    <tr className="border-b border-border text-left text-muted">
                      <th className="w-14 py-2 pl-4">
                        <span className="sr-only">Preview</span>
                      </th>
                      <th className="px-4 py-2 font-medium">Filename</th>
                      <th
                        className="px-4 py-2 font-medium"
                        title="The number used in exported file names"
                      >
                        Export no.
                      </th>
                      <th className="px-4 py-2 font-medium">Dimensions</th>
                      <th className="px-4 py-2 font-medium">Size</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((img) => (
                      <tr
                        key={img.id}
                        onClick={() => router.push(annotateUrl(img.id))}
                        className="cursor-pointer border-b border-border/60 transition-colors hover:bg-elevated"
                      >
                        <td className="py-1.5 pl-4">
                          <Thumbnail image={img} available={!missingFolders.includes('source')} />
                        </td>
                        <td className="max-w-[280px] truncate px-4 py-2 font-mono">
                          <Link
                            href={annotateUrl(img.id)}
                            prefetch={false}
                            onClick={(e) => e.stopPropagation()}
                            className="text-text hover:text-primary"
                          >
                            {img.filename}
                          </Link>
                        </td>
                        <td className="px-4 py-2 font-mono tabular-nums text-muted">
                          {String(img.datasetIndex).padStart(3, '0')}
                        </td>
                        <td className="px-4 py-2 font-mono tabular-nums text-muted">
                          {img.width}×{img.height}
                        </td>
                        <td className="px-4 py-2 font-mono tabular-nums text-muted">
                          {formatBytes(img.fileSize)}
                        </td>
                        <td className="px-4 py-2">
                          <StatusBadge status={img.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {shown.length === 0 && (
                  <p className="px-4 py-10 text-center text-body text-muted">
                    No images match this search.
                  </p>
                )}
              </div>
            )}
          </PanelBody>
        </Panel>
      </main>

      <AppFooter />
    </div>
  );
}
