'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Download,
  FolderPlus,
  Loader2,
  Plus,
  Save,
  Send,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { WorkspaceTopBar } from '@/components/workspace-top-bar';
import { AppFooter } from '@/components/app-footer';
import { GEOMETRY_KINDS, type GeometryKind } from '@/core/geometry/types';
import {
  createGroup,
  createLabel,
  createEmptyRecursiveSchema,
  newNodeId,
  type RecursiveSchema,
  type SchemaNode,
} from '@/schemas/nodes';
import {
  ATTRIBUTE_TYPES,
  type AttributeDef,
  type AttributeOption,
  type AttributeType,
} from '@/schemas/attributes';
import {
  insertNode,
  moveNode,
  removeAttribute,
  removeNode,
  toggleGeometryType,
  upsertAttribute,
  updateNode,
} from '@/schemas/nodes-edit';
import {
  baseColorForIndex,
  colorsForLabels,
  type AnnotationColor,
} from '@/core/annotation/palette';
import { allLabels } from '@/schemas/traverse';
import { serializeRecursiveSchema } from '@/schemas/nodes-validate';
import type { SchemaSummary } from '@/db/repositories/schemas';
import {
  activateSchemaAction,
  createSchemaAction,
  createSchemaDraftAction,
  deleteSchemaAction,
  importSchemaAction,
  renameSchemaAction,
  loadSchemaAction,
  publishSchemaAction,
  updateSchemaDraftAction,
} from '@/app/actions/schemas';

/**
 * Local schema editor. A single user authors an ontology for their workspace:
 * groups and labels, geometry types, colors and attributes. Published versions
 * are immutable; a new draft is required for further edits, so annotations keep
 * resolving against the exact version they were stamped with.
 */

type Status = 'DRAFT' | 'PUBLISHED' | null;

function describeError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/load failed|failed to fetch|networkerror|network error/i.test(msg)) {
    return 'Lost connection to the local DeshiA server. Your local edits are still here — retry.';
  }
  return msg || fallback;
}

export function SchemaManager({
  workspaceId,
  workspaceName,
  schemas,
  builtIns,
  workspaceSchemaId,
  initialDefinition,
  initialVersionId,
  initialStatus,
}: {
  workspaceId: string;
  workspaceName: string;
  schemas: SchemaSummary[];
  /** Bundled schemas: always available, never editable. */
  builtIns: Array<{ id: string; name: string }>;
  /** The schema this workspace annotates with. */
  workspaceSchemaId: string;
  initialDefinition: RecursiveSchema | null;
  initialVersionId: string | null;
  initialStatus: Status;
}) {
  const router = useRouter();
  const [selectedId, setSelectedId] = React.useState<string>(workspaceSchemaId);
  const [definition, setDefinition] = React.useState<RecursiveSchema | null>(initialDefinition);
  const [versionId, setVersionId] = React.useState(initialVersionId);
  const [status, setStatus] = React.useState<Status>(initialStatus);
  const [dirty, setDirty] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [newName, setNewName] = React.useState('');
  const [renameValue, setRenameValue] = React.useState('');
  const [importOpen, setImportOpen] = React.useState(false);
  const [importText, setImportText] = React.useState('');
  const [confirmDelete, setConfirmDelete] = React.useState(false);

  const editable = status === 'DRAFT';
  const activeSchema = schemas.find((s) => s.id === selectedId);
  const colors = React.useMemo(
    () => colorsForLabels(definition ? allLabels(definition) : []),
    [definition],
  );
  const inUse = selectedId === workspaceSchemaId;

  React.useEffect(() => setRenameValue(activeSchema?.name ?? ''), [selectedId, activeSchema?.name]);

  /** Store pending draft edits; throws so the calling operation stops if it cannot. */
  const persistEdits = async () => {
    if (!dirty || !definition || !versionId || !editable) return;
    const res = await updateSchemaDraftAction({ workspaceId, versionId, definition });
    if (!res.ok) throw new Error(`Your edits could not be saved: ${res.error}`);
    setDirty(false);
  };

  // Leaving through the top bar unmounts the page without another chance to save.
  const persistRef = React.useRef(persistEdits);
  React.useEffect(() => {
    persistRef.current = persistEdits;
  });
  React.useEffect(() => () => void persistRef.current().catch(() => undefined), []);
  React.useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const changeDefinition = (update: (current: RecursiveSchema) => RecursiveSchema) => {
    setDefinition((current) => (current ? update(current) : current));
    setDirty(true);
    setNotice(null);
  };

  const loadSchema = async (id: string) => {
    const res = await loadSchemaAction(id);
    if (!res.ok) throw new Error(res.error);
    setSelectedId(id);
    setDefinition(res.definition);
    setVersionId(res.versionId);
    setStatus(res.status);
    setDirty(false);
  };

  const run = async (
    action: () => Promise<{ ok: boolean; error?: string; id?: string }>,
    message: string,
    after?: (res: { ok: boolean; id?: string }) => void | Promise<void>,
    keepEdits = true,
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (keepEdits) await persistEdits();
      const res = await action();
      if (!res.ok) setError(res.error ?? 'Operation failed.');
      else {
        await after?.(res);
        setNotice(message);
        router.refresh();
      }
    } catch (err) {
      setError(describeError(err, 'Operation failed.'));
    } finally {
      setBusy(false);
    }
  };

  const switchSchema = (id: string) =>
    run(
      async () => ({ ok: true }),
      '',
      () => loadSchema(id),
    );

  const create = () =>
    run(
      async () => {
        const template = createEmptyRecursiveSchema(newName.trim() || 'New schema');
        return createSchemaAction({ workspaceId, name: template.name, definition: template });
      },
      'Schema created. Add labels, then publish it to use it for annotation.',
      async (res) => {
        setNewName('');
        if (res.id) await loadSchema(res.id);
      },
    );

  const save = () => {
    if (!definition) return;
    if (!versionId || !editable) {
      setError('Publishing is irreversible. Create a new draft to edit this schema.');
      return;
    }
    // `run` stores pending edits before any action, so there is nothing left to do.
    void run(async () => ({ ok: true }), 'Draft saved.');
  };

  const publish = () => {
    if (!versionId) return;
    void run(
      () => publishSchemaAction({ workspaceId, versionId }),
      'Schema published. Annotations now reference this immutable version.',
      () => setStatus('PUBLISHED'),
    );
  };

  const newDraft = () => {
    void run(
      () => createSchemaDraftAction({ workspaceId, schemaId: selectedId }),
      'New draft created.',
      () => loadSchema(selectedId),
    );
  };

  const rename = () => {
    if (!renameValue.trim()) return;
    void run(
      () => renameSchemaAction({ workspaceId, schemaId: selectedId, name: renameValue }),
      'Schema renamed.',
    );
  };

  const remove = () => {
    setConfirmDelete(false);
    void run(
      () => deleteSchemaAction({ workspaceId, schemaId: selectedId }),
      'Schema deleted.',
      () => loadSchema(inUse ? builtIns[0]!.id : workspaceSchemaId),
      false,
    );
  };

  const activate = () => {
    void run(
      () => activateSchemaAction({ workspaceId, schemaId: selectedId }),
      'Workspace now uses this schema.',
    );
  };

  const download = () => {
    if (!definition) return;
    const blob = new Blob([serializeRecursiveSchema(definition)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${definition.id || 'schema'}-v${definition.version}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const doImport = () => {
    void run(
      () => importSchemaAction({ workspaceId, json: importText }),
      'Schema imported and activated for this workspace.',
      async (res) => {
        setImportOpen(false);
        setImportText('');
        if (res.id) await loadSchema(res.id);
      },
    );
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bg">
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete “{activeSchema?.name}”?</DialogTitle>
            <DialogDescription>
              Its labels are removed for good.
              {inUse ? ` This workspace goes back to ${builtIns[0]?.name}.` : ''} Annotations
              already saved are kept, but their labels will no longer match a schema.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={remove}>
              Delete schema
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <WorkspaceTopBar workspaceId={workspaceId} name={workspaceName} active="schema" />
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-6 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="text-section font-semibold text-text">Label schemas</h1>
          {activeSchema && (
            <Badge tone={activeSchema.activeStatus === 'PUBLISHED' ? 'success' : 'warning'} mono>
              {activeSchema.activeStatus ?? 'NO VERSION'} · v{activeSchema.currentVersion}
            </Badge>
          )}
          {inUse && <Badge tone="primary">In use</Badge>}
          {dirty && <Badge tone="warning">Unsaved edits</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="rounded-md border border-border-strong bg-elevated px-2.5 py-1.5 text-body text-text"
            aria-label="Schema"
            value={selectedId}
            disabled={busy}
            onChange={(e) => void switchSchema(e.target.value)}
          >
            {builtIns.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} (built-in)
              </option>
            ))}
            {schemas.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.labelCount} labels)
              </option>
            ))}
          </select>
          {activeSchema && (
            <>
              <input
                className="w-40 rounded-md border border-border-strong bg-elevated px-2.5 py-1.5 text-body text-text"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                placeholder="Rename selected"
                aria-label="Schema name"
              />
              <Button size="sm" variant="ghost" onClick={rename} disabled={busy}>
                Rename
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => setConfirmDelete(true)}
                disabled={busy}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </Button>
            </>
          )}
          {!inUse && (
            <Button size="sm" variant="secondary" onClick={activate} disabled={busy}>
              <Check className="h-3.5 w-3.5" />
              Use in workspace
            </Button>
          )}
          <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          <input
            className="w-40 rounded-md border border-border-strong bg-elevated px-2.5 py-1.5 text-body text-text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New schema name"
            aria-label="New schema name"
          />
          <Button size="sm" variant="secondary" onClick={create} disabled={busy}>
            <Plus className="h-3.5 w-3.5" />
            Create
          </Button>
          <Button size="sm" variant="ghost" onClick={download} disabled={!definition}>
            <Download className="h-3.5 w-3.5" />
            Export
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setImportOpen((v) => !v)}>
            <Upload className="h-3.5 w-3.5" />
            Import
          </Button>
        </div>
      </div>

      {error && (
        <div className="mx-6 mt-3 flex items-start gap-2 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-meta-lg text-error">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-none" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="mx-6 mt-3 rounded-md border border-success/40 bg-success/10 px-3 py-2 text-meta-lg text-success">
          {notice}
        </div>
      )}

      {importOpen && (
        <div className="mx-6 mt-3 rounded-lg border border-border bg-surface p-3">
          <label
            htmlFor="schema-import"
            className="mb-1 block text-meta font-medium uppercase tracking-wide text-muted"
          >
            Paste a DeshiA recursive schema JSON
          </label>
          <textarea
            id="schema-import"
            className="h-28 w-full rounded-md border border-border-strong bg-bg p-2 font-mono text-meta text-text"
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder='{ "formatVersion": 1, … }'
          />
          <Button
            size="sm"
            variant="secondary"
            className="mt-2"
            onClick={doImport}
            disabled={busy || !importText.trim()}
          >
            Import schema
          </Button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-4">
        {!definition ? (
          <div className="grid flex-1 place-items-center text-center">
            <div className="max-w-md">
              <Tag className="mx-auto mb-3 h-10 w-10 text-muted" />
              <h2 className="text-section font-semibold text-text">No schema selected</h2>
              <p className="mt-2 text-body text-text-secondary">
                Create a schema above, or import one. Labels you define here become the objects you
                can annotate in the Objects editor.
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="mb-4 flex min-h-8 flex-wrap items-center gap-2">
              <span className="font-mono text-meta text-muted">{definition.id}</span>
              <span className="text-meta text-text-secondary">v{definition.version}</span>
              <span className="text-meta text-muted">·</span>
              <span className="text-meta text-muted">
                {!activeSchema
                  ? 'Built-in, read-only. Create a schema to make your own labels.'
                  : status === 'PUBLISHED'
                    ? 'Published, read-only. Start a new draft to change it.'
                    : 'Draft, editable'}
              </span>
              <div className={activeSchema ? 'ml-auto flex gap-2' : 'hidden'}>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={save}
                  disabled={busy || !editable || !dirty}
                >
                  {busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Save draft
                </Button>
                <Button size="sm" variant="success" onClick={publish} disabled={busy || !editable}>
                  <Send className="h-3.5 w-3.5" />
                  Publish
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={newDraft}
                  disabled={busy || editable || !activeSchema}
                >
                  New draft
                </Button>
              </div>
            </div>

            <div className={editable ? 'mb-3 flex gap-2' : 'hidden'}>
              <Button
                size="sm"
                variant="secondary"
                disabled={!editable}
                onClick={() =>
                  changeDefinition((d) => ({
                    ...d,
                    roots: insertNode(d.roots, null, createGroup('New group')),
                  }))
                }
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Add group
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={!editable}
                onClick={() =>
                  changeDefinition((d) => ({
                    ...d,
                    roots: insertNode(d.roots, null, createLabel('New label')),
                  }))
                }
              >
                <Tag className="h-3.5 w-3.5" />
                Add label
              </Button>
            </div>

            <div>
              {definition.roots.map((node, index) => (
                <NodeEditor
                  key={node.id}
                  node={node}
                  index={index}
                  count={definition.roots.length}
                  editable={editable}
                  colors={colors}
                  onPatch={(patch) =>
                    changeDefinition((d) => ({ ...d, roots: updateNode(d.roots, node.id, patch) }))
                  }
                  onMove={(direction) =>
                    changeDefinition((d) => ({
                      ...d,
                      roots: moveNode(d.roots, node.id, direction),
                    }))
                  }
                  onDelete={() =>
                    changeDefinition((d) => ({ ...d, roots: removeNode(d.roots, node.id) }))
                  }
                  onInsert={(child) =>
                    changeDefinition((d) => ({
                      ...d,
                      roots: insertNode(d.roots, node.id, child),
                    }))
                  }
                  onChangeNode={(childId, patch) =>
                    changeDefinition((d) => ({ ...d, roots: updateNode(d.roots, childId, patch) }))
                  }
                  onMoveChild={(childId, direction) =>
                    changeDefinition((d) => ({
                      ...d,
                      roots: moveNode(d.roots, childId, direction),
                    }))
                  }
                  onDeleteChild={(childId) =>
                    changeDefinition((d) => ({ ...d, roots: removeNode(d.roots, childId) }))
                  }
                  onUpsertAttribute={(nodeId, attr) =>
                    changeDefinition((d) => ({
                      ...d,
                      roots: upsertAttribute(d.roots, nodeId, attr),
                    }))
                  }
                  onRemoveAttribute={(nodeId, attrId) =>
                    changeDefinition((d) => ({
                      ...d,
                      roots: removeAttribute(d.roots, nodeId, attrId),
                    }))
                  }
                  onToggleGeometry={(nodeId, kind) =>
                    changeDefinition((d) => ({
                      ...d,
                      roots: toggleGeometryType(d.roots, nodeId, kind),
                    }))
                  }
                />
              ))}
            </div>
          </>
        )}
      </div>
      <AppFooter compact />
    </div>
  );
}

interface NodeEditorProps {
  node: SchemaNode;
  index: number;
  count: number;
  editable: boolean;
  /** The colors the annotation canvas assigns when a label has none of its own. */
  colors: ReadonlyMap<string, AnnotationColor>;
  onPatch: (patch: Partial<SchemaNode>) => void;
  onMove: (direction: 'up' | 'down') => void;
  onDelete: () => void;
  onInsert: (node: SchemaNode) => void;
  onChangeNode: (id: string, patch: Partial<SchemaNode>) => void;
  onMoveChild: (id: string, direction: 'up' | 'down') => void;
  onDeleteChild: (id: string) => void;
  onUpsertAttribute: (id: string, attr: AttributeDef) => void;
  onRemoveAttribute: (id: string, attrId: string) => void;
  onToggleGeometry: (id: string, kind: GeometryKind) => void;
}

function NodeEditor(props: NodeEditorProps) {
  const { node, index, count, editable } = props;
  // Labels start closed, so a schema reads as an outline of its names.
  const [open, setOpen] = React.useState(node.kind === 'group');
  const shapes = node.geometryTypes?.length ?? 0;
  const attributes = node.attributes?.length ?? 0;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-1 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="rounded p-1 text-muted transition-colors hover:text-text"
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${node.name}`}
        >
          <ChevronRight
            className={`h-4 w-4 transition-transform ${open ? 'rotate-90' : ''}`}
            aria-hidden
          />
        </button>
        <input
          className="w-48 rounded border border-border-strong bg-elevated px-2 py-1 text-meta-lg text-text disabled:opacity-60"
          aria-label={`${node.kind === 'group' ? 'Group' : 'Label'} name`}
          value={node.name}
          disabled={!editable}
          onChange={(e) => props.onPatch({ name: e.target.value })}
        />
        <input
          type="color"
          className="h-6 w-6 rounded-sm border-0 bg-transparent p-0"
          value={node.color ?? props.colors.get(node.id)?.base ?? baseColorForIndex(0)}
          disabled={!editable}
          onChange={(e) => props.onPatch({ color: e.target.value })}
          aria-label="Label color"
        />
        {node.kind === 'label' && (
          <span className="text-meta text-muted" title={node.id}>
            {shapes === 0 || shapes === GEOMETRY_KINDS.length
              ? 'all shapes'
              : `${shapes} shape${shapes === 1 ? '' : 's'}`}
            {attributes > 0 && ` · ${attributes} attribute${attributes === 1 ? '' : 's'}`}
          </span>
        )}
        {/* Read-only: only what differs from the normal state is worth a word. */}
        {!editable && (
          <span className="text-meta text-muted">
            {[!node.enabled && 'disabled', node.archived && 'archived', !node.visible && 'hidden']
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
        {editable && (
          <>
            <Toggle
              label="Enabled"
              checked={node.enabled}
              disabled={!editable}
              onChange={(v) => props.onPatch({ enabled: v })}
            />
            <Toggle
              label="Archived"
              checked={node.archived}
              disabled={!editable}
              onChange={(v) => props.onPatch({ archived: v })}
            />
            <Toggle
              label="Visible"
              checked={node.visible}
              disabled={!editable}
              onChange={(v) => props.onPatch({ visible: v })}
            />
          </>
        )}
        <div className={editable ? 'ml-auto flex items-center gap-1' : 'hidden'}>
          <Button
            size="sm"
            variant="ghost"
            disabled={!editable || index === 0}
            onClick={() => props.onMove('up')}
            aria-label="Move up"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!editable || index === count - 1}
            onClick={() => props.onMove('down')}
            aria-label="Move down"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!editable}
            onClick={props.onDelete}
            aria-label="Delete node"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {open && (
        <div className={node.kind === 'group' ? '' : 'space-y-3 py-3 pl-8'}>
          {node.kind === 'label' && (
            <p className="break-all font-mono text-meta text-muted">{node.id}</p>
          )}
          {node.kind === 'label' && (
            <>
              <div className="flex items-center gap-4">
                <Toggle
                  label="Redact on export"
                  checked={node.redactOnExport === true}
                  disabled={!editable}
                  onChange={(v) => props.onPatch({ redactOnExport: v })}
                />
                <span className="text-meta text-muted">
                  Blurs this object&apos;s region in exported image copies only.
                </span>
              </div>
              <div>
                <p className="mb-1 text-meta font-medium uppercase tracking-wide text-muted">
                  Geometry types
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {GEOMETRY_KINDS.map((kind) => {
                    const on = (node.geometryTypes ?? []).includes(kind);
                    return (
                      <button
                        key={kind}
                        type="button"
                        disabled={!editable}
                        onClick={() => props.onToggleGeometry(node.id, kind)}
                        className={`rounded border px-2 py-0.5 font-mono text-meta transition-colors ${
                          on
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border text-muted'
                        }`}
                      >
                        {kind}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="mb-1 text-meta font-medium uppercase tracking-wide text-muted">
                  Attributes
                </p>
                <div className="space-y-1.5">
                  {(node.attributes ?? []).map((attr) => (
                    <div
                      key={attr.id}
                      className="flex flex-wrap items-center gap-2 rounded border border-border bg-elevated p-2"
                    >
                      <input
                        className="w-28 rounded border border-border-strong bg-bg px-2 py-1 font-mono text-meta text-text"
                        aria-label="Attribute key"
                        value={attr.key}
                        disabled={!editable}
                        onChange={(e) =>
                          props.onUpsertAttribute(node.id, { ...attr, key: e.target.value })
                        }
                      />
                      <input
                        className="w-32 rounded border border-border-strong bg-bg px-2 py-1 text-meta text-text"
                        aria-label="Attribute label"
                        value={attr.label}
                        disabled={!editable}
                        onChange={(e) =>
                          props.onUpsertAttribute(node.id, { ...attr, label: e.target.value })
                        }
                      />
                      <select
                        className="rounded border border-border-strong bg-bg px-2 py-1 text-meta text-text"
                        aria-label="Attribute type"
                        value={attr.type}
                        disabled={!editable}
                        onChange={(e) =>
                          props.onUpsertAttribute(node.id, {
                            ...attr,
                            type: e.target.value as AttributeType,
                          })
                        }
                      >
                        {ATTRIBUTE_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {type}
                          </option>
                        ))}
                      </select>
                      {['single_choice', 'multi_choice', 'enum'].includes(attr.type) && (
                        <OptionsInput
                          options={attr.options ?? []}
                          disabled={!editable}
                          onChange={(options) =>
                            props.onUpsertAttribute(node.id, { ...attr, options })
                          }
                        />
                      )}
                      <Toggle
                        label="Required"
                        checked={attr.required === true}
                        disabled={!editable}
                        onChange={(v) => props.onUpsertAttribute(node.id, { ...attr, required: v })}
                      />
                      <Toggle
                        label="Mutable"
                        checked={attr.mutable !== false}
                        disabled={!editable}
                        onChange={(v) => props.onUpsertAttribute(node.id, { ...attr, mutable: v })}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!editable}
                        onClick={() => props.onRemoveAttribute(node.id, attr.id)}
                        aria-label="Remove attribute"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                  {!editable && attributes === 0 && <p className="text-meta text-muted">None</p>}
                  <Button
                    size="sm"
                    variant="ghost"
                    className={editable ? undefined : 'hidden'}
                    disabled={!editable}
                    onClick={() => {
                      const keys = (node.attributes ?? []).map((a) => a.key);
                      let n = keys.length + 1;
                      while (keys.includes(`attribute_${n}`)) n += 1;
                      props.onUpsertAttribute(node.id, {
                        id: newNodeId('attr'),
                        key: `attribute_${n}`,
                        label: `Attribute ${n}`,
                        type: 'text',
                      });
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add attribute
                  </Button>
                </div>
              </div>
            </>
          )}
          {node.kind === 'group' && (
            <div className={editable ? 'flex flex-wrap gap-2 py-1 pl-6' : 'hidden'}>
              <Button
                size="sm"
                variant="ghost"
                disabled={!editable}
                onClick={() => props.onInsert(createGroup('New group'))}
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Child group
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!editable}
                onClick={() => props.onInsert(createLabel('New label'))}
              >
                <Tag className="h-3.5 w-3.5" />
                Child label
              </Button>
            </div>
          )}
          {node.children.length > 0 && (
            <div className="ml-4 border-l border-border pl-3">
              {node.children.map((child, i) => (
                <NodeEditor
                  key={child.id}
                  node={child}
                  index={i}
                  count={node.children.length}
                  editable={editable}
                  colors={props.colors}
                  onPatch={(patch) => props.onChangeNode(child.id, patch)}
                  onMove={(direction) => props.onMoveChild(child.id, direction)}
                  onDelete={() => props.onDeleteChild(child.id)}
                  onInsert={(grandchild) =>
                    props.onChangeNode(child.id, {
                      children: [...child.children, grandchild],
                    })
                  }
                  onChangeNode={(id, patch) => props.onChangeNode(id, patch)}
                  onMoveChild={(id, direction) => props.onMoveChild(id, direction)}
                  onDeleteChild={(id) => props.onDeleteChild(id)}
                  onUpsertAttribute={props.onUpsertAttribute}
                  onRemoveAttribute={props.onRemoveAttribute}
                  onToggleGeometry={props.onToggleGeometry}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Comma-separated choices, committed on blur so typing a comma is not swallowed. */
function OptionsInput({
  options,
  disabled,
  onChange,
}: {
  options: AttributeOption[];
  disabled: boolean;
  onChange: (options: AttributeOption[]) => void;
}) {
  const saved = options.map((o) => o.value).join(', ');
  const [text, setText] = React.useState(saved);
  React.useEffect(() => setText(saved), [saved]);
  return (
    <input
      className="w-56 rounded border border-border-strong bg-bg px-2 py-1 text-meta text-text"
      aria-label="Attribute options, separated by commas"
      placeholder="Options: red, green, blue"
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text === saved) return;
        const values = [
          ...new Set(
            text
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean),
          ),
        ];
        onChange(values.map((value) => options.find((o) => o.value === value) ?? { value }));
      }}
    />
  );
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-1 text-meta text-text-secondary">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}
