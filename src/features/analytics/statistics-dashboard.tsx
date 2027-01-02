'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Download, FileJson2, RefreshCw } from 'lucide-react';
import { WorkspaceTopBar } from '@/components/workspace-top-bar';
import { AppFooter } from '@/components/app-footer';
import { Button } from '@/components/ui/button';
import { Panel, PanelBody, PanelHeader, PanelTitle } from '@/components/ui/panel';
import { generateStatisticsSnapshot } from '@/app/actions/statistics';
import type { DatasetStatistics } from '@/core/analytics/statistics';
import type { FormatValidation } from '@/core/analytics/export-validation';
import {
  objectStatisticsMarkdown,
  type ObjectStatistics,
} from '@/core/analytics/object-statistics';
import {
  buildResearchSummary,
  generateStatisticsCsv,
  generateStatisticsJson,
  generateStatisticsMarkdown,
} from '@/core/analytics/reports';
import { ImageMetadataPanel } from './image-metadata-panel';
import type { ImageMetadataStatistics } from '@/core/scanner/statistics';

type Workspace = { id: string; name: string; outputDir: string; schemaVersion: number };
const number = (n: number) =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);

function saveFile(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
function processedCount(s: DatasetStatistics) {
  return s.images.annotated + s.images.skipped + s.images.error;
}

const TABS = ['Overview', 'Classes', 'Image files', 'Checks'] as const;

/** Every section stays mounted, so a running file analysis survives a tab change. */
function Section({
  index,
  active,
  children,
}: {
  index: number;
  active: number;
  children: React.ReactNode;
}) {
  return (
    <div
      id={`section-${index}`}
      role="tabpanel"
      aria-labelledby={`tab-${index}`}
      hidden={active !== index}
      className={active === index ? 'space-y-4' : undefined}
    >
      {children}
    </div>
  );
}

function Kpi({
  label,
  value,
  note,
  tone = 'text-text',
}: {
  label: string;
  value: string | number;
  note?: string;
  tone?: string;
}) {
  return (
    <div className="px-4">
      <dt className="text-meta-lg text-muted">{label}</dt>
      <dd className={`mt-1 font-mono text-title tabular-nums ${tone}`}>{value}</dd>
      {note && <dd className="mt-0.5 text-meta text-text-secondary">{note}</dd>}
    </div>
  );
}

function Bar({ label, value, max }: { label: string; value: number; max: number }) {
  return (
    <div className="grid grid-cols-[minmax(4rem,10rem)_1fr_3rem] items-center gap-3 text-meta">
      <span>{label}</span>
      <div className="h-2 rounded-sm bg-border">
        <div
          className="h-full rounded-sm bg-primary"
          style={{ width: `${max ? (value / max) * 100 : 0}%` }}
        />
      </div>
      <span className="text-right font-mono tabular-nums">{value}</span>
    </div>
  );
}

export function StatisticsDashboard({
  workspace,
  statistics: s,
  exportValidation,
  metadata,
  objectStats,
}: {
  workspace: Workspace;
  statistics: DatasetStatistics;
  exportValidation: FormatValidation[];
  metadata: Omit<ImageMetadataStatistics, 'images'>;
  objectStats?: ObjectStatistics;
}) {
  const router = useRouter();
  const [busy, start] = React.useTransition();
  const [message, setMessage] = React.useState('');
  const [tab, setTab] = React.useState(0);
  const problems =
    s.boxes.issues.filter((i) => i.severity === 'ERROR').length +
    exportValidation.filter((v) => v.status === 'ERROR').length +
    (s.classTotalsMatch ? 0 : 1);
  const toReview =
    s.boxes.issues.filter((i) => i.severity === 'WARNING').length +
    exportValidation.filter((v) => v.status === 'WARNING' || (v.expected > 0 && v.found === 0))
      .length;
  const mostInstances = Math.max(0, ...s.classes.map((c) => c.instances));
  const snapshot = () =>
    start(async () => {
      try {
        const result = await generateStatisticsSnapshot(workspace.id);
        setMessage(
          result.ok ? `Snapshot saved: ${result.path}` : `Snapshot failed: ${result.error}`,
        );
      } catch (err) {
        setMessage(`Snapshot failed: ${(err as Error).message}`);
      }
    });
  return (
    <div className="flex min-h-screen flex-col bg-bg">
      <WorkspaceTopBar workspaceId={workspace.id} name={workspace.name} active="analytics" />
      <main className="mx-auto w-full max-w-6xl flex-1 space-y-5 px-6 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-section-lg font-semibold">Statistics</h1>
            <p className="mt-1 text-meta-lg text-muted">
              From your current annotations · schema v{workspace.schemaVersion}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => router.refresh()}>
              <RefreshCw size={15} />
              Refresh
            </Button>
            <Button variant="secondary" onClick={snapshot} disabled={busy}>
              <FileJson2 size={15} />
              {busy ? 'Saving…' : 'Save snapshot'}
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                saveFile(
                  'deshia_statistics.json',
                  generateStatisticsJson(s, exportValidation),
                  'application/json',
                )
              }
            >
              <Download size={15} />
              Export JSON
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                saveFile(
                  'deshia_statistics.md',
                  generateStatisticsMarkdown(s, exportValidation, workspace.name),
                  'text/markdown',
                )
              }
            >
              Export Markdown
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                saveFile(
                  'deshia_statistics.csv',
                  generateStatisticsCsv(s, exportValidation),
                  'text/csv',
                )
              }
            >
              Export CSV
            </Button>
          </div>
        </div>
        {message && (
          <p className="break-all rounded border border-border bg-elevated px-3 py-2 text-meta-lg text-text-secondary">
            {message}
          </p>
        )}
        <dl className="grid grid-cols-2 gap-y-4 border-y border-border py-4 md:grid-cols-4 md:divide-x md:divide-border">
          <Kpi label="Images" value={number(s.images.total)} />
          <Kpi
            label="Annotated"
            value={number(s.images.annotated)}
            note={`${number(s.images.total ? (s.images.annotated / s.images.total) * 100 : 0)}% of all images`}
          />
          <Kpi
            label="Boxes"
            value={number(s.annotations)}
            note={`${number(s.images.mean)} per image`}
          />
          <Kpi
            label="Errors"
            value={number(problems)}
            tone={problems > 0 ? 'text-error' : 'text-muted'}
            note={
              toReview > 0
                ? `${toReview} warnings in Checks`
                : problems > 0
                  ? 'See Checks'
                  : 'No warnings either'
            }
          />
        </dl>

        <div role="tablist" aria-label="Statistics sections" className="flex gap-1">
          {TABS.map((t, i) => (
            <button
              key={t}
              id={`tab-${i}`}
              type="button"
              role="tab"
              aria-selected={tab === i}
              aria-controls={`section-${i}`}
              tabIndex={tab === i ? 0 : -1}
              onClick={() => setTab(i)}
              onKeyDown={(e) => {
                const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                if (!step) return;
                const to = (i + step + TABS.length) % TABS.length;
                setTab(to);
                document.getElementById(`tab-${to}`)?.focus();
              }}
              className={`rounded px-3 py-1.5 text-meta-lg font-medium transition-colors ${
                tab === i
                  ? 'bg-primary/10 text-primary'
                  : 'text-text-secondary hover:bg-border/40 hover:text-text'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <Section index={0} active={tab}>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel>
              <PanelHeader>
                <PanelTitle>Boxes per class</PanelTitle>
              </PanelHeader>
              <PanelBody className="space-y-2">
                {[...s.classes]
                  .sort((a, c) => c.instances - a.instances)
                  .map((c) => (
                    <Bar key={c.key} label={c.label} value={c.instances} max={mostInstances} />
                  ))}
              </PanelBody>
            </Panel>
            <Panel>
              <PanelHeader>
                <PanelTitle>Objects per image</PanelTitle>
              </PanelHeader>
              <PanelBody className="space-y-2">
                {s.images.distribution.map((row) => (
                  <Bar key={row.bucket} label={row.bucket} value={row.count} max={s.images.total} />
                ))}
              </PanelBody>
            </Panel>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel>
              <PanelHeader>
                <PanelTitle>Image & object summary</PanelTitle>
              </PanelHeader>
              <PanelBody className="grid grid-cols-2 gap-3 text-meta-lg">
                <span>Total discovered</span>
                <b>{s.images.total}</b>
                <span>Processed (annotated or skipped)</span>
                <b>{s.images.annotated + s.images.skipped}</b>
                <span>Skipped</span>
                <b>{s.images.skipped}</b>
                <span>Annotation coverage</span>
                <b>{number(s.images.coverage)}%</b>
                <span>Vehicle categories / annotation classes</span>
                <b>
                  {s.categories.length} / {s.annotationClassCount}
                </b>
                <span>Error / pending / in progress</span>
                <b>
                  {s.images.error} / {s.images.pending} / {s.images.inProgress}
                </b>
                <span>Objects per image · mean / median</span>
                <b>
                  {number(s.images.mean)} / {number(s.images.median)}
                </b>
                <span>Min / max / standard deviation</span>
                <b>
                  {s.images.min} / {s.images.max} / {number(s.images.standardDeviation)}
                </b>
                <span>Images with zero / one+ objects</span>
                <b>
                  {s.images.zeroObjects} / {s.images.withObjects}
                </b>
                <span>Annotation files</span>
                <b>Pascal VOC · {s.images.annotated} expected after export</b>
              </PanelBody>
            </Panel>
            <Panel>
              <PanelHeader>
                <PanelTitle>Summary text</PanelTitle>
              </PanelHeader>
              <PanelBody className="space-y-2 text-meta-lg">
                <p>{buildResearchSummary(s, workspace.name)}</p>
                <p className="text-text-secondary">
                  Workflow completion:{' '}
                  {number(s.images.total ? (processedCount(s) / s.images.total) * 100 : 0)}% ·
                  Annotation coverage: {number(s.images.coverage)}% · Mean objects/image:{' '}
                  {number(s.images.mean)} · Median: {number(s.images.median)}
                </p>
              </PanelBody>
            </Panel>
          </div>
          {objectStats && objectStats.total > 0 && (
            <section className="rounded-lg border border-border bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-meta font-medium uppercase tracking-wide text-muted">
                  Objects editor
                </h2>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    saveFile(
                      'deshia_objects.md',
                      objectStatisticsMarkdown(objectStats),
                      'text/markdown',
                    )
                  }
                >
                  <Download size={14} />
                  Export report
                </Button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-5">
                <Kpi label="Objects" value={objectStats.total} />
                <Kpi label="Geometry kinds" value={Object.keys(objectStats.byGeometry).length} />
                <Kpi label="Occluded" value={objectStats.occluded} />
                <Kpi label="Tracks" value={objectStats.trackCount} />
                <Kpi label="With attributes" value={objectStats.objectsWithAttributes} />
              </div>
            </section>
          )}
        </Section>

        <Section index={1} active={tab}>
          <Panel>
            <PanelHeader>
              <PanelTitle>Classes</PanelTitle>
              {!s.classTotalsMatch && (
                <span className="text-meta text-error">
                  Class counts add up to {s.classes.reduce((a, c) => a + c.instances, 0)}, but there
                  are {s.annotations} boxes
                </span>
              )}
            </PanelHeader>
            <PanelBody className="p-0">
              <div className="max-h-[480px] overflow-auto">
                <table className="w-full text-meta">
                  <thead className="sticky top-0 bg-surface text-left text-muted">
                    <tr>
                      {[
                        'Class',
                        'Instances',
                        'Images',
                        'Coverage',
                        '% objects',
                        'Mean / present image',
                        'Mean box area',
                      ].map((x) => (
                        <th key={x} className="px-3 py-2 font-medium">
                          {x}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {s.classes.map((c) => (
                      <tr key={c.key} className="border-t border-border">
                        <td className="px-3 py-2">
                          {c.label}
                          <span className="ml-2 font-mono text-muted">{c.key}</span>
                        </td>
                        <td className="px-3 py-2 font-mono">{c.instances}</td>
                        <td className="px-3 py-2 font-mono">{c.images}</td>
                        <td className="px-3 py-2 font-mono">{number(c.coverage)}%</td>
                        <td className="px-3 py-2 font-mono">{number(c.objectPercent)}%</td>
                        <td className="px-3 py-2 font-mono">{number(c.meanPerPresentImage)}</td>
                        <td className="px-3 py-2 font-mono">{number(c.meanArea)} px²</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader>
              <PanelTitle>Vehicle categories</PanelTitle>
            </PanelHeader>
            <PanelBody>
              {s.categories.length ? (
                <table className="w-full text-meta [&_td]:py-2 [&_th]:pb-2 [&_th]:font-medium">
                  <thead className="text-left text-muted">
                    <tr>
                      <th>Category</th>
                      <th>Body instances</th>
                      <th>Images containing category</th>
                      <th>Image coverage</th>
                      <th>Instances / category image</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.categories.map((c) => (
                      <tr key={c.key} className="border-t border-border">
                        <td>{c.label}</td>
                        <td className="font-mono">{c.vehicleBodyInstances}</td>
                        <td className="font-mono">{c.images}</td>
                        <td className="font-mono">{number(c.percent)}%</td>
                        <td className="font-mono">{number(c.averageVehiclesPerImage)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-meta text-muted">Not available for this dataset.</p>
              )}
            </PanelBody>
          </Panel>
          {s.vehicleEntityTypeAvailable && (
            <Panel>
              <PanelHeader>
                <PanelTitle>Vehicle-body instances</PanelTitle>
              </PanelHeader>
              <PanelBody className="grid grid-cols-2 gap-3 text-meta-lg">
                <span>Total vehicle-body instances</span>
                <b>{s.vehicleBodies.instances}</b>
                <span>Images containing vehicle bodies</span>
                <b>{s.vehicleBodies.images}</b>
                <span>Maximum bodies in one image</span>
                <b>{s.vehicleBodies.maxPerImage}</b>
                <span>Average bodies per dataset image</span>
                <b>{number(s.vehicleBodies.averagePerImage)}</b>
                <span>Unique physical vehicles</span>
                <b title="Cross-image vehicle identity was not recorded, so unique physical vehicle count cannot be determined reliably.">
                  {s.uniquePhysicalVehicleCount ?? 'Not recorded'}
                </b>
              </PanelBody>
            </Panel>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel>
              <PanelHeader>
                <PanelTitle>View distribution</PanelTitle>
              </PanelHeader>
              <PanelBody>
                {s.views.length ? (
                  <table className="w-full text-meta [&_td]:py-2 [&_th]:pb-2 [&_th]:font-medium">
                    <thead className="text-left text-muted">
                      <tr>
                        <th>View</th>
                        <th>Images</th>
                        <th>Percentage</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.views.map((v) => (
                        <tr key={v.key} className="border-t border-border">
                          <td>{v.label}</td>
                          <td className="font-mono">{v.images}</td>
                          <td className="font-mono">{number(v.percent)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="text-meta text-muted">Not available for this dataset.</p>
                )}
              </PanelBody>
            </Panel>
            <Panel>
              <PanelHeader>
                <PanelTitle>Bounding-box statistics</PanelTitle>
              </PanelHeader>
              <PanelBody className="grid grid-cols-2 gap-2 text-meta">
                <span>Area · mean / median</span>
                <b>
                  {number(s.boxes.meanArea)} / {number(s.boxes.medianArea)} px²
                </b>
                <span>Area · min / max</span>
                <b>
                  {number(s.boxes.minArea)} / {number(s.boxes.maxArea)} px²
                </b>
                <span>Mean width / height</span>
                <b>
                  {number(s.boxes.meanWidth)} / {number(s.boxes.meanHeight)} px
                </b>
                <span>Mean aspect ratio</span>
                <b>{number(s.boxes.meanAspectRatio)}</b>
              </PanelBody>
            </Panel>
          </div>
          {s.visibility.length > 0 && (
            <Panel>
              <PanelHeader>
                <PanelTitle>Visibility</PanelTitle>
              </PanelHeader>
              <PanelBody className="flex flex-wrap gap-6 text-meta">
                {s.visibility.map((v) => (
                  <span key={v.state}>
                    {v.state === 'VISIBLE'
                      ? 'Visible'
                      : v.state === 'NOT_VISIBLE'
                        ? 'Not visible'
                        : v.state === 'OCCLUDED'
                          ? 'Occluded'
                          : v.state}
                    : <b>{v.instances}</b> ({number(v.percent)}%)
                  </span>
                ))}
              </PanelBody>
            </Panel>
          )}
        </Section>

        <Section index={2} active={tab}>
          <ImageMetadataPanel workspaceId={workspace.id} metadata={metadata} />
        </Section>

        <Section index={3} active={tab}>
          <Panel>
            <PanelHeader>
              <PanelTitle>Box checks</PanelTitle>
            </PanelHeader>
            <PanelBody className="grid gap-4 md:grid-cols-3">
              {(['ERROR', 'WARNING', 'INFO'] as const).map((severity) => {
                const issues = s.boxes.issues.filter((issue) => issue.severity === severity);
                return (
                  <section key={severity}>
                    <h3
                      className={`mb-2 text-meta font-semibold ${issues.length === 0 ? 'text-muted' : severity === 'ERROR' ? 'text-error' : severity === 'WARNING' ? 'text-warning' : 'text-text-secondary'}`}
                    >
                      {severity} · {issues.length}
                    </h3>
                    {issues.length ? (
                      <ul className="max-h-52 list-inside list-disc space-y-1 overflow-auto text-meta">
                        {issues.map((issue, i) => (
                          <li key={`${i}-${issue.message}`}>{issue.message}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-meta text-muted">None detected.</p>
                    )}
                  </section>
                );
              })}
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader>
              <PanelTitle>Exported files</PanelTitle>
              <span className="text-meta text-muted">
                Compares Components exports with your output folder. Objects exports are not
                checked.
              </span>
            </PanelHeader>
            <PanelBody className="overflow-auto p-0">
              <table className="w-full text-meta">
                <thead className="text-left text-muted">
                  <tr>
                    {[
                      'Format',
                      'Status',
                      'Expected',
                      'Found',
                      'Valid',
                      'Invalid',
                      'Missing',
                      'Images',
                      'Objects',
                      'Missing objects',
                      'Extra objects',
                      'Exportable / total annotations',
                      'Excluded',
                      'Classes consistent',
                    ].map((x) => (
                      <th key={x} className="px-3 py-2">
                        {x}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {exportValidation.map((v) => (
                    <tr key={v.format} className="border-t border-border">
                      <td className="px-3 py-2">{v.format}</td>
                      <td
                        className={`px-3 py-2 font-semibold ${v.status === 'PASS' ? 'text-success' : v.status === 'ERROR' ? 'text-error' : v.status === 'WARNING' ? 'text-warning' : 'text-muted'}`}
                      >
                        {v.status}
                      </td>
                      <td className="px-3 py-2 font-mono">{v.expected}</td>
                      <td className="px-3 py-2 font-mono">{v.found}</td>
                      <td className="px-3 py-2 font-mono">{v.valid}</td>
                      <td className="px-3 py-2 font-mono">{v.invalid}</td>
                      <td className="px-3 py-2 font-mono">{v.missing}</td>
                      <td className="px-3 py-2 font-mono">{v.imagesRepresented}</td>
                      <td className="px-3 py-2 font-mono">{v.objectsParsed}</td>
                      <td className="px-3 py-2 font-mono">{v.objectsMissing}</td>
                      <td className="px-3 py-2 font-mono">{v.objectsExtra}</td>
                      <td className="px-3 py-2 font-mono">
                        {v.annotationsExportable}/{v.annotationsTotal}
                      </td>
                      <td className="px-3 py-2 font-mono">{v.annotationsExcluded}</td>
                      <td className="px-3 py-2">{v.classConsistent ? 'Yes' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {exportValidation.some((v) => v.details.length > 0) && (
                <div className="space-y-1 px-3 py-3 text-meta text-warning">
                  {exportValidation
                    .flatMap((v) => v.details.map((detail) => `${v.format}: ${detail}`))
                    .map((detail, i) => (
                      <p key={i}>{detail}</p>
                    ))}
                </div>
              )}
            </PanelBody>
          </Panel>
        </Section>
      </main>
      <AppFooter />
    </div>
  );
}
