'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  CircleDot,
  Eye,
  EyeOff,
  Hexagon,
  Layers,
  Loader2,
  Lock,
  LockOpen,
  Minus,
  Maximize,
  MousePointer2,
  PanelLeft,
  PanelRight,
  Pencil,
  Redo2,
  RotateCcw,
  ScanFace,
  SkipForward,
  SlidersHorizontal,
  Square,
  Trash2,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/status-badge';
import { WorkspaceTopBar } from '@/components/workspace-top-bar';
import { useAnnotationStore, type AnnotationDraft, type AutosaveStatus } from '@/stores/annotation';
import {
  colorsForView,
  defaultVisibility,
  isVisibilityAllowed,
  listClassKeys,
  listViewKeys,
  resolveComponents,
} from '@/core/annotation/engine';
import { validateAnnotation } from '@/core/annotation/validate';
import {
  fitInsideImage,
  insertGeometryPoint,
  isValidGeometry,
  nextZOrder,
  removeGeometryPoint,
  setGeometryPoint,
  validateObjects,
} from '@/core/annotation/objects';
import { defaultAttributeValues, type AttributeDef } from '@/schemas/attributes';
import { interpolateTrackObject } from '@/core/annotation/interpolation';
import { deleteBrowserDraft, draftDiffers, loadBrowserDraft } from '@/core/recovery/browser-drafts';
import {
  listRevisionsAction,
  restoreRevisionAction,
  type RevisionEntry,
} from '@/app/actions/recovery';
import {
  importCoco,
  importCvat,
  importNativeProject,
  importVoc,
  importYolo,
  resolveLabel,
  toAnnotationObject,
  typedAttributes,
} from '@/core/importer/import-annotations';
import type { AnnotationSchema } from '@/schemas/types';
import type {
  AnnotationObject as DomainAnnotationObject,
  AnnotationState,
  AttributeValue,
  ImageSize,
  ImageStatus,
  Visibility,
} from '@/types/domain';
import type { Geometry } from '@/core/geometry/types';
import { colorsForLabels } from '@/core/annotation/palette';
import { migrateFlatToRecursive } from '@/schemas/migrate';
import type { RecursiveSchema } from '@/schemas/nodes';
import { allLabels, isAnnotatable, nodePath } from '@/schemas/traverse';
import { exportableObjects, labelExportNames } from '@/core/exporter/object-formats';
import { skipImageAction, submitImageAction } from '@/app/actions/annotation';
import {
  describeActionError,
  newerStored,
  rememberStored,
  useDraftSaving,
} from './use-draft-saving';
import type { CanvasBox } from './annotation-canvas';
import type { CanvasObject, ObjectCanvasHandle, ObjectTool } from './object-canvas';

const ObjectCanvas = dynamic(() => import('./object-canvas').then((m) => m.ObjectCanvas), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center text-meta text-muted">
      Loading object canvas…
    </div>
  ),
});

const AnnotationCanvas = dynamic(
  () => import('./annotation-canvas').then((m) => m.AnnotationCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="grid h-full place-items-center text-meta text-muted">Loading canvas…</div>
    ),
  },
);

const RAIL_BUTTON =
  'rounded p-1.5 text-text-secondary transition-colors hover:bg-border/40 hover:text-text';

type Side = 'left' | 'right';
const PANELS_KEY = 'deshia-hidden-panels';

const VISIBILITIES: Visibility[] = ['VISIBLE', 'OCCLUDED', 'NOT_VISIBLE'];
const VIS_LABEL: Record<Visibility, string> = {
  VISIBLE: 'Visible',
  OCCLUDED: 'Occluded',
  NOT_VISIBLE: 'Not visible',
};

/** CVAT-style object tool rail. Index + 1 is the keyboard shortcut. */
const OBJECT_TOOLS: Array<{
  key: ObjectTool;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  short: string;
}> = [
  { key: 'select', icon: MousePointer2, label: 'Select', short: 'Select' },
  { key: 'box', icon: Square, label: 'Rectangle', short: 'Rect' },
  { key: 'rotated_box', icon: Box, label: 'Rotated box', short: 'Rot' },
  { key: 'ellipse', icon: Circle, label: 'Ellipse', short: 'Ellipse' },
  { key: 'polygon', icon: Hexagon, label: 'Polygon', short: 'Poly' },
  { key: 'polyline', icon: Minus, label: 'Polyline', short: 'Line' },
  { key: 'point', icon: CircleDot, label: 'Point', short: 'Point' },
  { key: 'points', icon: Layers, label: 'Points', short: 'Pts' },
  { key: 'cuboid', icon: Box, label: 'Cuboid', short: 'Cube' },
];

const GEOMETRY_SHORT: Record<string, string> = {
  box: 'rect',
  rotated_box: 'rot',
  polygon: 'poly',
  polyline: 'line',
  point: 'point',
  points: 'pts',
  ellipse: 'ellipse',
  cuboid: 'cube',
};

function shortGeometryTypes(kinds: readonly string[] | undefined): string {
  // Every shape allowed is the default; only a restriction is worth showing.
  if (!kinds || kinds.length === 0 || kinds.length === OBJECT_TOOLS.length - 1) return '';
  const shown = kinds.slice(0, 3).map((kind) => GEOMETRY_SHORT[kind] ?? kind);
  return kinds.length > 3 ? `${shown.join('/')}+${kinds.length - 3}` : shown.join('/');
}

function blankDraft(imageId: string, schema: AnnotationSchema): AnnotationDraft {
  return {
    imageId,
    schemaId: schema.id,
    schemaVersion: schema.version,
    classKey: null,
    viewKey: null,
    componentVisibility: {},
    boxes: [],
    objects: [],
    redactions: [],
  };
}

export interface WorkbenchImage {
  id: string;
  datasetIndex: number;
  filename: string;
  width: number;
  height: number;
  /** Size as displayed: `width`/`height` with the EXIF rotation applied. */
  displaySize: ImageSize;
  status: ImageStatus;
  extension: string;
  detectedFormat: string | null;
  mimeType: string | null;
  colorMode: string | null;
  metadataStatus: 'PENDING' | 'ANALYZED' | 'FAILED';
  metadataError: string | null;
  mediaKind: 'IMAGE' | 'VIDEO';
  frameCount: number | null;
  fps: number | null;
  durationMs: number | null;
  fileSize: number;
  checksum: string;
  importedAt: number;
}

export function AnnotationWorkbench({
  workspaceId,
  workspaceName,
  schema,
  counts,
  image,
  initialState,
  recursiveSchema = null,
  prevImageId = null,
  nextImageId = null,
  position,
  total,
}: {
  workspaceId: string;
  workspaceName: string;
  schema: AnnotationSchema;
  counts: { total: number; annotated: number; skipped: number };
  image: WorkbenchImage | null;
  initialState: AnnotationState | null;
  /** Persisted user-authored schema; when absent the built-in one is migrated. */
  recursiveSchema?: RecursiveSchema | null;
  /** Dataset-order neighbor ids for Previous/Next paging (null at the ends). */
  prevImageId?: string | null;
  nextImageId?: string | null;
  /** 1-based position of the current image and the workspace image total. */
  position?: number;
  total?: number;
}) {
  const router = useRouter();
  const isVideo = image?.mediaKind === 'VIDEO';
  const store = useAnnotationStore();
  const { draft } = store;

  const [activeComponentKey, setActiveComponentKey] = React.useState<string | null>(null);
  // Face-blur tool arm state. Mutually exclusive with box drawing (arming one
  // disarms the other) so a press has exactly one meaning. It is a sticky mode:
  // it stays on so several faces can be blurred in a row until Esc / toggle off.
  const [blurArmed, setBlurArmed] = React.useState(false);
  /** Component-box mode preserves the Rickshaw workflow; Objects mode is the
   *  generalized, many-objects-per-image CVAT-style editor. */
  const [hiddenLabels, setHiddenLabels] = React.useState<Set<string>>(new Set());
  const [lockedLabels, setLockedLabels] = React.useState<Set<string>>(new Set());
  const [mode, setMode] = React.useState<'components' | 'objects'>('components');
  const [objectTool, setObjectTool] = React.useState<ObjectTool>('select');
  const [rectangleMethod, setRectangleMethod] = React.useState<'two-point' | 'four-point'>(
    'two-point',
  );
  const [activeLabelId, setActiveLabelId] = React.useState<string | null>(null);
  const [finishToken, setFinishToken] = React.useState(0);
  const [frameNumber, setFrameNumber] = React.useState(0);
  const [frameError, setFrameError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<null | 'submit' | 'skip'>(null);
  const [submitErrors, setSubmitErrors] = React.useState<string[]>([]);

  const [hiddenPanels, setHiddenPanels] = React.useState<readonly Side[]>([]);
  React.useEffect(() => {
    const stored = localStorage.getItem(PANELS_KEY) ?? '';
    setHiddenPanels((['left', 'right'] as const).filter((side) => stored.includes(side)));
  }, []);
  const togglePanel = (side: Side) => {
    const next = hiddenPanels.includes(side)
      ? hiddenPanels.filter((s) => s !== side)
      : [...hiddenPanels, side];
    setHiddenPanels(next);
    localStorage.setItem(PANELS_KEY, next.join(' '));
  };
  // A failed submit is explained in the right panel, so it cannot stay hidden.
  const showRight = !hiddenPanels.includes('right') || submitErrors.length > 0;
  const showLeft = !hiddenPanels.includes('left');

  const [conflictState, setConflictState] = React.useState<AnnotationState | null>(null);
  const { save, enqueue, payloadFor, markStored } = useDraftSaving(workspaceId, setConflictState);
  /** The draft as it was when this image was opened (target of Reset). */
  const openedDraft = React.useRef<AnnotationDraft | null>(null);

  // Initialize the working draft for the presented image (resume or fresh).
  React.useEffect(() => {
    if (!image) {
      store.reset();
      return;
    }
    const revision = initialState?.saveRevision ?? 0;
    const stored = newerStored(image.id, revision);
    if (stored) store.loadDraft(stored);
    else if (initialState) store.loadFromState(initialState);
    else store.loadDraft(blankDraft(image.id, schema));
    const opened = useAnnotationStore.getState().draft!;
    openedDraft.current = opened;
    if (!stored) rememberStored(opened, revision);
    if (isVideo || (recursiveSchema && opened.boxes.length === 0)) setMode('objects');
    else if (opened.boxes.length > 0) setMode('components');
    else if (opened.objects.length > 0) setMode('objects');
    setActiveComponentKey(null);
    setBlurArmed(false);
    setFrameNumber(0);
    setFrameError(null);
    setConflictState(null);
    setSubmitErrors([]);
    // Leaving this image, by any route: hand pending edits to the server first.
    return () => {
      const edited = useAnnotationStore.getState().autosave !== 'idle';
      // The next screen may have been rendered before the last save, even one
      // that has finished by now; let it show the result.
      void save().then((ok) => {
        if (ok && edited) router.refresh();
      });
    };
    // Only re-init when the target image changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image?.id]);

  // Crash recovery: a browser-local draft that differs from the persisted
  // state is offered explicitly — never applied silently.
  React.useEffect(() => {
    if (!image) return;
    let cancelled = false;
    void (async () => {
      try {
        const found = await loadBrowserDraft(image.id);
        const opened = openedDraft.current;
        if (!found || cancelled || opened?.imageId !== image.id) return;
        // Drafts written by older builds may lack newer fields.
        const draft = { ...blankDraft(image.id, schema), ...found.draft };
        if (draftDiffers(draft, opened)) setRecovery({ ...found, draft });
        else void deleteBrowserDraft(image.id).catch(() => undefined);
      } catch {
        // IndexedDB is optional; absence never blocks annotation.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image?.id]);

  React.useEffect(() => {
    if (!image || mode !== 'objects') return;
    void listRevisionsAction(image.id).then((res) => {
      if (res.ok) setRevisions(res.entries);
    });
  }, [image, mode, store.lastSavedAt]);

  const classKeys = listClassKeys(schema);
  const classKey = draft?.classKey ?? null;
  const viewKey = draft?.viewKey ?? null;
  const viewKeys = classKey ? listViewKeys(schema, classKey) : [];
  const components = classKey && viewKey ? resolveComponents(schema, classKey, viewKey) : [];
  const colors = React.useMemo(
    () => (classKey && viewKey ? colorsForView(schema, classKey, viewKey) : new Map()),
    [schema, classKey, viewKey],
  );

  const canvasBoxes: CanvasBox[] = (draft?.boxes ?? []).map((b) => {
    const color = colors.get(b.componentKey);
    const comp = components.find((c) => c.key === b.componentKey);
    return {
      id: b.id,
      componentKey: b.componentKey,
      label: comp?.label ?? b.componentKey,
      box: b.box,
      border: color?.border ?? '#4DA3FF',
      fill: color?.fill ?? 'rgba(77,163,255,0.1)',
      labelBg: color?.labelBg ?? 'rgba(5,8,12,0.9)',
      labelText: color?.labelText ?? '#4DA3FF',
    };
  });

  // Generalized object layer: the flat built-in schema is migrated into the
  // recursive schema model, which is the canonical label source for objects.
  const activeRecursiveSchema = React.useMemo(
    () => recursiveSchema ?? migrateFlatToRecursive(schema),
    [recursiveSchema, schema],
  );
  // Archived and disabled labels still name and colour the objects that use them;
  // only the active ones can be drawn with.
  const knownLabels = React.useMemo(
    () => allLabels(activeRecursiveSchema),
    [activeRecursiveSchema],
  );
  const labels = React.useMemo(() => knownLabels.filter(isAnnotatable), [knownLabels]);
  const labelColors = React.useMemo(() => colorsForLabels(knownLabels), [knownLabels]);
  const labelGroups = React.useMemo(
    () =>
      new Map(
        labels.map((l) => [
          l.id,
          nodePath(activeRecursiveSchema.roots, l.id)
            .slice(0, -1)
            .map((n) => n.name),
        ]),
      ),
    [labels, activeRecursiveSchema],
  );
  const activeLabel = labels.find((l) => l.id === activeLabelId);
  const toolAllowed = (tool: ObjectTool, label = activeLabel) =>
    tool === 'select' || !label?.geometryTypes?.length || label.geometryTypes.includes(tool);
  // Video frames: the persisted objects at the current frame are keyframes.
  // Objects belonging to a track are interpolated on read for frames without a
  // keyframe; a real keyframe always wins over an interpolated one.
  const handleFrameError = React.useCallback(
    () =>
      setFrameError(
        isVideo
          ? 'Video frame unavailable. Install ffmpeg on this device to annotate frames.'
          : 'Source image could not be loaded.',
      ),
    [isVideo],
  );
  const frameObjects = (draft?.objects ?? []).filter(
    (o) => !isVideo || o.frameNumber === frameNumber,
  );
  const interpolatedObjects = React.useMemo(() => {
    if (!isVideo || !image) return [];
    const all = draft?.objects ?? [];
    const trackIds = [...new Set(all.map((o) => o.trackId).filter((t): t is string => !!t))];
    const size = image.displaySize;
    const out: DomainAnnotationObject[] = [];
    for (const trackId of trackIds) {
      if (all.some((o) => o.trackId === trackId && o.frameNumber === frameNumber)) continue;
      const obj = interpolateTrackObject(
        all.filter((o) => o.trackId === trackId),
        frameNumber,
        size,
      );
      if (obj) out.push(obj);
    }
    return out;
  }, [draft?.objects, frameNumber, image, isVideo]);
  const tracks = React.useMemo(() => {
    const map = new Map<string, { id: string; objectIds: string[]; labelName: string }>();
    for (const o of draft?.objects ?? []) {
      if (!o.trackId) continue;
      const existing = map.get(o.trackId);
      if (existing) existing.objectIds.push(o.id);
      else map.set(o.trackId, { id: o.trackId, objectIds: [o.id], labelName: o.labelName });
    }
    return [...map.values()];
  }, [draft?.objects]);

  const keyframeFrames = React.useMemo(
    () => [...new Set((draft?.objects ?? []).map((o) => o.frameNumber))].sort((a, b) => a - b),
    [draft?.objects],
  );
  const displayObjects = [...frameObjects, ...interpolatedObjects];
  const canvasObjects: CanvasObject[] = displayObjects
    .filter((o) => !hiddenLabels.has(o.labelId))
    .map((o) => {
      const c = labelColors.get(o.labelId);
      return {
        ...o,
        locked: o.locked || lockedLabels.has(o.labelId),
        color: c?.border ?? '#4DA3FF',
      };
    });

  const objectValidation = React.useMemo(
    () => validateObjects(draft?.objects ?? [], new Map(knownLabels.map((l) => [l.id, l]))),
    [draft?.objects, knownLabels],
  );

  // Live validation against the schema (drives Submit enablement).
  const validation = React.useMemo(() => {
    if (!draft || !image) return null;
    const state: AnnotationState = {
      imageId: draft.imageId,
      schemaId: draft.schemaId,
      schemaVersion: draft.schemaVersion,
      classKey: draft.classKey,
      viewKey: draft.viewKey,
      componentVisibility: draft.componentVisibility,
      boxes: draft.boxes,
      objects: draft.objects,
      redactions: draft.redactions,
      status: 'DRAFT',
      annotationVersion: 1,
      saveRevision: 0,
      createdAt: 0,
      updatedAt: 0,
    };
    return validateAnnotation(schema, state);
  }, [draft, image, schema]);

  // ---- handlers ----
  const selectClass = (key: string) => {
    store.setClass(key);
    setActiveComponentKey(null);
    setBlurArmed(false);
  };

  const selectView = (key: string) => {
    const visibility = resolveComponents(schema, classKey!, key).map(
      (c) => [c.key, defaultVisibility(c)] as const,
    );
    store.setView(key, Object.fromEntries(visibility));
    setActiveComponentKey(null);
    setBlurArmed(false);
  };

  const goToNext = (nextImageId: string | null) => {
    if (nextImageId) router.push(`/workspace/${workspaceId}/annotate?image=${nextImageId}`);
    else router.push(`/workspace/${workspaceId}`);
  };

  // Free dataset-order paging (does not submit/skip). Stays put when the draft
  // cannot be stored, so the reason is visible instead of the work vanishing.
  const goToImage = async (id: string) => {
    if (await save()) router.push(`/workspace/${workspaceId}/annotate?image=${id}`);
  };

  const submit = async () => {
    setBusy('submit');
    setSubmitErrors([]);
    try {
      const res = await enqueue(async () => {
        const current = useAnnotationStore.getState().draft!;
        const result = await submitImageAction(payloadFor(current), mode);
        // A failed export still stored the draft, so its revision moved on too.
        if (result.revision !== undefined) markStored(current, result.revision);
        return result;
      });
      if (res.ok) goToNext(res.nextImageId);
      else {
        if (res.conflict && res.state) setConflictState(res.state);
        setSubmitErrors(res.errors);
      }
    } catch (err) {
      setSubmitErrors([describeActionError(err, 'Submit failed unexpectedly.')]);
    } finally {
      setBusy(null);
    }
  };

  const skip = async () => {
    if (!image) return;
    setBusy('skip');
    try {
      // Saving marks an image in progress, so it has to happen before the skip.
      if (!(await save())) return;
      const res = await skipImageAction(workspaceId, image.id);
      if (res.ok) goToNext(res.nextImageId);
      else setSubmitErrors([res.error ?? 'Could not skip image.']);
    } catch (err) {
      setSubmitErrors([describeActionError(err, 'Skip failed unexpectedly.')]);
    } finally {
      setBusy(null);
    }
  };

  // ---- generalized object handlers ----
  const importInputRef = React.useRef<HTMLInputElement>(null);
  const [importError, setImportError] = React.useState<string | null>(null);
  const [clipboardReady, setClipboardReady] = React.useState(false);
  const [revisions, setRevisions] = React.useState<RevisionEntry[]>([]);
  const [showHistory, setShowHistory] = React.useState(false);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [objectFilter, setObjectFilter] = React.useState('');
  const canvasRef = React.useRef<ObjectCanvasHandle>(null);
  const [adjustments, setAdjustments] = React.useState({ brightness: 0, contrast: 0, gamma: 0 });
  const [adjustOpen, setAdjustOpen] = React.useState(false);
  const [recovery, setRecovery] = React.useState<{
    draft: AnnotationDraft;
    savedAt: number;
  } | null>(null);

  const restoreRecovery = () => {
    if (recovery) store.replaceDraft(recovery.draft);
    setRecovery(null);
  };

  const importFile = async (file: File) => {
    setImportError(null);
    try {
      const text = await file.text();
      const size = image!.displaySize;
      const name = file.name.toLowerCase();
      const names = labelExportNames(activeRecursiveSchema);
      const refs = knownLabels.map((l) => ({ ...l, name: names.get(l.id) ?? l.name }));
      const labelFor = (ref: string) => {
        const id = resolveLabel(ref, refs) ?? resolveLabel(ref, knownLabels);
        return knownLabels.find((l) => l.id === id);
      };
      let found: DomainAnnotationObject[] = name.endsWith('.json') ? importNativeProject(text) : [];
      let total = found.length;
      if (total > 0) {
        found = found.filter((o) => labelFor(o.labelId));
      } else {
        const entries = name.endsWith('.txt')
          ? // YOLO class ids follow classes.txt, which lists archived labels as well.
            importYolo(
              text,
              knownLabels.map((l) => l.id),
            )
          : name.endsWith('.xml')
            ? // CVAT wraps everything in <annotations>, Pascal VOC in <annotation>.
              /<annotations\b/i.test(text)
              ? importCvat(text, size)
              : importVoc(text, size)
            : importCoco(text, size);
        total = entries.length;
        found = entries.flatMap((entry) => {
          const label = labelFor(entry.labelRef);
          if (!label) return [];
          const attributes = typedAttributes(label.attributes ?? [], entry.attributes);
          return [toAnnotationObject({ ...entry, attributes }, label.id, label.name, '', 0)];
        });
      }
      const usable = found
        .map((o) => ({
          ...o,
          geometry: fitInsideImage(o.geometry, size),
          frameNumber: isVideo ? o.frameNumber || frameNumber : 0,
        }))
        .filter((o) => isValidGeometry(o.geometry));
      store.addObjects(usable);
      if (usable.length === 0) {
        setImportError('No objects found, or no label names matched this schema.');
      } else if (usable.length < total) {
        setImportError(
          `${total - usable.length} of ${total} objects skipped: unknown label or invalid shape.`,
        );
      }
    } catch (err) {
      setImportError(describeActionError(err, 'Could not import annotations.'));
    }
  };

  const addObject = (geometry: Geometry) => {
    if (!activeLabel) return;
    const fitted = fitInsideImage(geometry, image!.displaySize);
    if (!isValidGeometry(fitted)) return;
    store.addObject(
      activeLabel.id,
      activeLabel.name,
      fitted,
      nextZOrder(draft?.objects ?? []),
      isVideo ? frameNumber : 0,
      defaultAttributeValues(activeLabel.attributes ?? []),
    );
  };

  /** Editing an interpolated object makes it a real keyframe at this frame. */
  const editGeometry = (id: string, edit: (geometry: Geometry) => Geometry) => {
    const target = displayObjects.find((o) => o.id === id);
    if (!target) return;
    const geometry = fitInsideImage(edit(target.geometry), image!.displaySize);
    if (!isValidGeometry(geometry)) return;
    if (interpolatedObjects.includes(target)) {
      store.addKeyframe({ ...target, geometry }, frameNumber);
    } else store.updateObjectGeometry(id, geometry);
  };

  /** Make a label active and arm a tool it can be drawn with, so the next drag draws. */
  const pickLabel = (id: string) => {
    setActiveLabelId(id);
    const label = labels.find((l) => l.id === id);
    if (objectTool === 'select' || !toolAllowed(objectTool, label)) {
      setObjectTool(OBJECT_TOOLS.find((t) => t.key !== 'select' && toolAllowed(t.key, label))!.key);
    }
  };

  const chooseLabel = (id: string) => {
    if (activeLabelId === id) setActiveLabelId(null);
    else pickLabel(id);
    store.selectBox(null);
  };

  const chooseTool = (next: ObjectTool) => {
    if (!toolAllowed(next)) return;
    setObjectTool(next);
    setFinishToken(0);
    store.selectObject(null);
  };

  const isLocked = (o: DomainAnnotationObject) => o.locked || lockedLabels.has(o.labelId);

  const deleteSelectedObjects = () => {
    const s = useAnnotationStore.getState();
    s.removeObjects(
      (s.draft?.objects ?? [])
        .filter((o) => s.selectedObjectIds.includes(o.id) && !isLocked(o))
        .map((o) => o.id),
    );
  };

  /** An immutable attribute locks once it has been saved with a value. */
  const attributeLocked = (objectId: string, def: AttributeDef) => {
    if (def.mutable !== false) return false;
    const saved = openedDraft.current?.objects.find((o) => o.id === objectId)?.attributes[def.key];
    return saved !== undefined && saved !== null && saved !== '' && String(saved) !== '';
  };

  const armDraw = (componentKey: string) => {
    setActiveComponentKey((k) => (k === componentKey ? null : componentKey));
    setBlurArmed(false);
    store.selectBox(null);
  };

  // Toggle the face-blur tool. Arming it disarms box drawing and drops the box
  // selection so the next press means "start a blur circle" unambiguously.
  const armBlur = () => {
    setBlurArmed((on) => {
      const next = !on;
      if (next) {
        setActiveComponentKey(null);
        store.selectBox(null);
      }
      return next;
    });
  };

  const boxCountFor = (key: string) =>
    (draft?.boxes ?? []).filter((b) => b.componentKey === key).length;

  const resetDraft = () => {
    if (!openedDraft.current) return;
    store.replaceDraft(openedDraft.current);
    setActiveComponentKey(null);
    setBlurArmed(false);
    setSubmitErrors([]);
  };

  const activeColor = activeComponentKey ? (colors.get(activeComponentKey)?.border ?? null) : null;
  const exportable = exportableObjects(draft?.objects ?? []).length;
  const submitBlocker =
    mode === 'components'
      ? validation?.ok
        ? null
        : 'Resolve validation errors first'
      : objectValidation.length > 0
        ? 'Resolve validation errors first'
        : exportable === 0
          ? 'Draw at least one visible object first'
          : null;
  // Submit exports one layer; say what stays behind instead of dropping it quietly.
  const leftOut = [
    isVideo
      ? 'Submit writes CVAT video XML and a project file. The video itself is not copied.'
      : null,
    mode === 'objects' && !isVideo && (draft?.objects.length ?? 0) > exportable
      ? `${(draft?.objects.length ?? 0) - exportable} hidden or out-of-scene object(s) will not be exported.`
      : null,
    mode === 'objects' && (draft?.boxes.length ?? 0) > 0
      ? `${draft?.boxes.length} component box(es) are not part of an Objects submit.`
      : null,
    mode === 'components' && (draft?.objects.length ?? 0) > 0
      ? `${draft?.objects.length} object(s) are not part of a Components submit.`
      : null,
  ].filter((m): m is string => m !== null);
  // Custom schemas and video have no component workflow, but boxes saved earlier stay reachable.
  const showComponentsMode = !isVideo && (!recursiveSchema || (draft?.boxes.length ?? 0) > 0);
  const selectedBox = draft?.boxes.find((b) => b.id === store.selectedBoxId) ?? null;
  const selectedRedaction =
    draft?.redactions.find((c) => c.id === store.selectedRedactionId) ?? null;

  // Canvas keyboard shortcuts. Re-subscribed on every render so the handler always
  // sees current state; ignored while typing or while a dialog is open.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      const typing =
        el instanceof HTMLElement &&
        (el.matches('textarea, input:not([type=range], [type=checkbox], [type=color])') ||
          el.isContentEditable);
      const s = useAnnotationStore.getState();
      const command = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const blocked = busy || !!document.querySelector('[role="dialog"]');
      if (command && key === 's') {
        e.preventDefault(); // Never the browser's own "save page".
        if (typing) el.blur(); // Applies what was typed.
        if (!blocked && !e.repeat) void save();
        return;
      }
      if (typing || blocked) return;
      if (command && e.key === 'Enter') {
        e.preventDefault();
        if (!submitBlocker && !e.repeat) void submit();
        return;
      }
      if (command && (key === 'z' || key === 'y')) {
        e.preventDefault();
        if (key === 'y' || e.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (command) {
        if (mode !== 'objects') return;
        if (key === 'a') {
          e.preventDefault();
          s.selectObjects(canvasObjects.filter((o) => o.visible && !o.locked).map((o) => o.id));
        } else if (key === 'c') {
          setClipboardReady(s.selectedObjectIds.length > 0);
        } else if (key === 'v' && clipboardReady) {
          e.preventDefault();
          s.duplicateSelected();
        }
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        router.push('/manual');
        return;
      }
      // `code`, because Alt+digit types a symbol on macOS.
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1];
      if (mode === 'components' && digit && !e.shiftKey && !e.altKey) {
        const component = components[Number(digit) - 1];
        if (component && component.box !== 'none') armDraw(component.key);
        return;
      }
      if (mode === 'objects' && digit && !e.shiftKey) {
        const index = Number(digit) - 1;
        if (e.altKey) {
          e.preventDefault();
          const label = labels[index];
          if (!label) return;
          pickLabel(label.id);
        } else {
          const tool = OBJECT_TOOLS[index]?.key;
          if (tool) chooseTool(tool);
        }
        return;
      }
      // A focused dropdown uses letters to jump to an option.
      if (!e.altKey && !(el instanceof HTMLSelectElement)) {
        const target = key === 'a' ? prevImageId : key === 'd' ? nextImageId : null;
        if (target && !e.repeat) void goToImage(target);
        else if (key === 'f') canvasRef.current?.fit();
        else if (key === '+' || key === '=') canvasRef.current?.zoomIn();
        else if (key === '-') canvasRef.current?.zoomOut();
        else if (key === '[') togglePanel('left');
        else if (key === ']') togglePanel('right');
      }
      if (e.key === 'Escape') {
        // Peel state back one layer at a time: disarm the active tool first,
        // then clear whichever object is selected (box takes priority).
        if (blurArmed) setBlurArmed(false);
        else if (mode === 'objects') {
          s.selectObject(null);
          setObjectTool('select');
        } else if (activeComponentKey) setActiveComponentKey(null);
        else if (s.selectedBoxId) s.selectBox(null);
        else if (s.selectedRedactionId) s.selectRedaction(null);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        // A bare Backspace navigates back in some webviews; never let it.
        e.preventDefault();
        if (mode === 'objects' && s.selectedObjectIds.length > 0) deleteSelectedObjects();
        else if (s.selectedBoxId) s.removeBox(s.selectedBoxId);
        else if (s.selectedRedactionId) s.removeRedaction(s.selectedRedactionId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---- empty state ----
  if (!image) {
    return (
      <div className="flex h-screen flex-col overflow-hidden bg-bg">
        <WorkspaceTopBar workspaceId={workspaceId} name={workspaceName} active="annotate" />
        <div className="grid flex-1 place-items-center px-6">
          <div className="max-w-md text-center">
            <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-success" />
            <h2 className="text-section font-semibold text-text">Nothing left to annotate</h2>
            <p className="mt-2 text-body text-text-secondary">
              Every image in this workspace has been annotated or skipped. Import more images or
              review the dashboard.
            </p>
            <Button
              className="mt-4"
              variant="secondary"
              onClick={() => router.push(`/workspace/${workspaceId}`)}
            >
              Back to dashboard
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bg">
      {/* Closing without a choice restores: the next edit would replace the local copy. */}
      <Dialog open={!!recovery} onOpenChange={(open) => !open && restoreRecovery()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Recover unsaved work?</DialogTitle>
            <DialogDescription>
              A local draft from {recovery ? new Date(recovery.savedAt).toLocaleString() : ''}{' '}
              differs from the saved annotation. Restoring replaces the current working copy;
              discarding deletes the local copy. Closing this window also restores. You can undo a
              restore.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                void deleteBrowserDraft(image.id).catch(() => undefined);
                setRecovery(null);
              }}
            >
              Discard local copy
            </Button>
            <Button variant="primary" onClick={restoreRecovery}>
              Restore draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!conflictState} onOpenChange={(open) => !open && setConflictState(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save conflict</DialogTitle>
            <DialogDescription>
              Another writer saved this annotation after your last save. Use the server version, or
              overwrite it with the version currently in this window.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                if (conflictState) {
                  store.loadFromState(conflictState);
                  const loaded = useAnnotationStore.getState().draft!;
                  openedDraft.current = loaded;
                  markStored(loaded, conflictState.saveRevision);
                }
                setConflictState(null);
              }}
            >
              Use saved version
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (conflictState && draft) rememberStored(draft, conflictState.saveRevision);
                setConflictState(null);
                store.markDraftDirty();
              }}
            >
              Keep my version
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clear every object?</DialogTitle>
            <DialogDescription>
              All {frameObjects.length} objects{' '}
              {isVideo ? `on frame ${frameNumber}` : 'on this image'} will be removed. This is a
              single undoable step; press Ctrl/Cmd+Z to bring them back.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmClear(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                store.removeObjects(frameObjects.map((o) => o.id));
                setConfirmClear(false);
              }}
            >
              Clear objects
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <WorkspaceTopBar workspaceId={workspaceId} name={workspaceName} active="annotate" />
      {/* Image identity strip */}
      <div className="flex items-center justify-between gap-3 border-b border-border bg-surface px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-3 text-meta-lg">
          <PanelToggle side="left" open={showLeft} onToggle={() => togglePanel('left')} />
          <span className="truncate font-mono text-text">{image.filename}</span>
          <span className="font-mono text-muted">
            {image.displaySize.width}×{image.displaySize.height}
          </span>
          <StatusBadge
            status={
              store.lastSavedAt &&
              (image.status === 'PENDING' ||
                (draft && openedDraft.current && draftDiffers(draft, openedDraft.current)))
                ? 'IN_PROGRESS'
                : image.status
            }
          />
          <span className="whitespace-nowrap text-meta text-muted">
            {counts.annotated + counts.skipped}/{counts.total} done
          </span>
        </div>
        <div className="flex flex-none items-center gap-3">
          <AutosaveIndicator
            status={store.autosave}
            lastSavedAt={store.lastSavedAt}
            error={store.lastError}
          />
          <PanelToggle side="right" open={showRight} onToggle={() => togglePanel('right')} />
        </div>
      </div>

      <div
        className="grid min-h-0 flex-1 overflow-hidden"
        style={{
          gridTemplateColumns: `${showLeft ? 'minmax(220px, 18%) ' : ''}minmax(0, 1fr)${showRight ? ' minmax(220px, 17%)' : ''}`,
        }}
      >
        {/* LEFT — class/view + components */}
        <aside
          className={`${showLeft ? 'flex' : 'hidden'} flex-col gap-4 overflow-y-auto border-r border-border bg-surface p-3`}
        >
          {/* Editor mode: the built-in component workflow and the generalized
              object workflow share the same image and persistence layer. */}
          <div
            className={`grid-cols-2 gap-1 rounded-md border border-border bg-elevated p-1 ${showComponentsMode ? 'grid' : 'hidden'}`}
          >
            <button
              type="button"
              aria-pressed={mode === 'components'}
              onClick={() => {
                setMode('components');
                setBlurArmed(false);
                store.selectObject(null);
              }}
              className={`rounded px-2 py-1 text-meta font-medium transition-colors ${
                mode === 'components' ? 'bg-primary/10 text-primary' : 'text-muted hover:text-text'
              }`}
            >
              Components
            </button>
            <button
              type="button"
              aria-pressed={mode === 'objects'}
              onClick={() => {
                setMode('objects');
                setActiveComponentKey(null);
                setBlurArmed(false);
                store.selectBox(null);
              }}
              className={`rounded px-2 py-1 text-meta font-medium transition-colors ${
                mode === 'objects' ? 'bg-primary/10 text-primary' : 'text-muted hover:text-text'
              }`}
            >
              Objects
            </button>
          </div>

          <div className={mode === 'objects' ? 'space-y-3' : 'hidden'}>
            <div className="space-y-3">
              <div>
                <h3 className="mb-2 text-meta font-medium uppercase tracking-wide text-muted">
                  Labels
                </h3>
                {labels.length === 0 && (
                  <p className="mb-2 text-meta text-warning">
                    This schema has no labels yet. Add some on the Schemas page.
                  </p>
                )}
                {labels.length > 0 && !activeLabel && (
                  <p className="mb-2 text-meta text-warning">Choose a label before drawing.</p>
                )}
                <ul className="space-y-1.5">
                  {labels.map((label, labelIndex) => {
                    const color = labelColors.get(label.id)?.border ?? '#4DA3FF';
                    const active = activeLabelId === label.id;
                    const count = (draft?.objects ?? []).filter(
                      (o) => o.labelId === label.id,
                    ).length;
                    return (
                      <li key={label.id} className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => chooseLabel(label.id)}
                          aria-pressed={active}
                          title={[...(labelGroups.get(label.id) ?? []), label.name].join(' / ')}
                          className={`min-w-0 flex-1 rounded-md border px-2 py-1.5 text-left transition-colors ${
                            active
                              ? 'border-primary bg-primary/5'
                              : 'border-border bg-elevated hover:border-border-strong'
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            <span
                              className="h-3 w-3 flex-none rounded-sm"
                              style={{ backgroundColor: color }}
                            />
                            <span className="min-w-0 flex-1 truncate text-meta-lg text-text">
                              {label.name}
                            </span>
                            {count > 0 && (
                              <Badge tone="neutral" mono>
                                {count}
                              </Badge>
                            )}
                            {labelIndex < 9 && (
                              <span className="flex-none font-mono text-meta text-primary">
                                Alt{labelIndex + 1}
                              </span>
                            )}
                          </span>
                          <span className="mt-0.5 flex items-center justify-between gap-2 pl-5 text-meta text-muted">
                            {/* The same name can exist in several groups; say which one this is. */}
                            <span className="truncate">
                              {labelGroups.get(label.id)?.join(' / ')}
                            </span>
                            <span className="flex-none font-mono">
                              {shortGeometryTypes(label.geometryTypes)}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`${hiddenLabels.has(label.id) ? 'Show' : 'Hide'} all ${label.name}`}
                          title={hiddenLabels.has(label.id) ? 'Show label' : 'Hide label'}
                          onClick={() =>
                            setHiddenLabels((current) => {
                              const next = new Set(current);
                              if (next.has(label.id)) next.delete(label.id);
                              else next.add(label.id);
                              return next;
                            })
                          }
                          className="rounded p-1 text-muted hover:text-text"
                        >
                          {hiddenLabels.has(label.id) ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label={`${lockedLabels.has(label.id) ? 'Unlock' : 'Lock'} all ${label.name}`}
                          title={lockedLabels.has(label.id) ? 'Unlock label' : 'Lock label'}
                          onClick={() =>
                            setLockedLabels((current) => {
                              const next = new Set(current);
                              if (next.has(label.id)) next.delete(label.id);
                              else next.add(label.id);
                              return next;
                            })
                          }
                          className="rounded p-1 text-muted hover:text-text"
                        >
                          {lockedLabels.has(label.id) ? (
                            <Lock className="h-3.5 w-3.5" />
                          ) : (
                            <LockOpen className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
              <p className="text-meta text-muted">
                Pick a tool on the canvas, or press 1–9. Drag to draw an area; click to place points
                and double-click to finish.
              </p>
            </div>
          </div>
          <div className={mode === 'objects' ? 'hidden' : 'grid grid-cols-[3fr_2fr] gap-2'}>
            <div className="min-w-0">
              <label
                htmlFor="annotation-class"
                className="mb-1 block text-meta font-medium uppercase tracking-wide text-muted"
              >
                Class
              </label>
              <select
                id="annotation-class"
                className="w-full rounded-md border border-border-strong bg-elevated px-2 py-1.5 text-meta-lg text-text focus:border-primary"
                value={classKey ?? ''}
                onChange={(e) => selectClass(e.target.value)}
              >
                <option value="" disabled>
                  Choose…
                </option>
                {classKeys.map((k) => (
                  <option key={k} value={k}>
                    {schema.classes.find((c) => c.key === k)?.label ?? k}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="annotation-view"
                className="mb-1 block text-meta font-medium uppercase tracking-wide text-muted"
              >
                View
              </label>
              <select
                id="annotation-view"
                className="w-full rounded-md border border-border-strong bg-elevated px-2 py-1.5 text-meta-lg text-text focus:border-primary disabled:opacity-50"
                value={viewKey ?? ''}
                disabled={!classKey}
                onChange={(e) => selectView(e.target.value)}
              >
                <option value="" disabled>
                  {classKey ? 'Choose…' : 'Class first'}
                </option>
                {viewKeys.map((k) => (
                  <option key={k} value={k}>
                    {(classKey &&
                      schema.classes.find((c) => c.key === classKey)?.views.find((v) => v.key === k)
                        ?.label) ??
                      k}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className={mode === 'objects' ? 'hidden' : undefined}>
            <h3 className="mb-2 text-meta font-medium uppercase tracking-wide text-muted">
              Components
            </h3>
            {components.length === 0 ? (
              <p className="text-meta-lg text-muted">Select a class and view to list components.</p>
            ) : (
              <ul className="space-y-2">
                {components.map((c, index) => {
                  const color = colors.get(c.key);
                  const visibility = draft?.componentVisibility[c.key] ?? defaultVisibility(c);
                  const armed = activeComponentKey === c.key;
                  const count = boxCountFor(c.key);
                  return (
                    <li
                      key={c.key}
                      className="rounded-lg border border-border bg-elevated p-2.5"
                      style={armed ? { borderColor: color?.border } : undefined}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2">
                          <span
                            className="mt-[3px] h-3 w-3 flex-none rounded-sm"
                            style={{ backgroundColor: color?.border ?? '#4DA3FF' }}
                          />
                          <span className="text-meta-lg font-medium text-text">
                            {c.label}
                            <span className="ml-1.5 whitespace-nowrap text-meta font-normal text-muted">
                              {c.box === 'none' ? 'no box' : c.box}
                            </span>
                          </span>
                        </div>
                        <div className="flex flex-none items-center gap-1.5">
                          {count > 0 && (
                            <Badge tone="neutral" mono>
                              {count}
                            </Badge>
                          )}
                        </div>
                      </div>
                      {c.hint && <p className="mt-1 text-meta text-muted">{c.hint}</p>}
                      <div className="mt-2 flex flex-wrap gap-1">
                        {VISIBILITIES.filter((v) => isVisibilityAllowed(c, v)).map((v) => (
                          <button
                            key={v}
                            type="button"
                            aria-pressed={visibility === v}
                            onClick={() => store.setVisibility(c.key, v)}
                            className={
                              'rounded border px-2 py-0.5 text-meta transition-colors ' +
                              (visibility === v
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-border text-text-secondary hover:border-border-strong')
                            }
                          >
                            {VIS_LABEL[v]}
                          </button>
                        ))}
                      </div>
                      {c.box !== 'none' && (
                        <Button
                          size="sm"
                          variant={armed ? 'primary' : 'secondary'}
                          className="mt-2 w-full"
                          onClick={() => armDraw(c.key)}
                          title={index < 9 ? `Press ${index + 1}` : undefined}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          {armed ? 'Cancel drawing' : 'Draw box'}
                          {index < 9 && (
                            <kbd aria-hidden className="ml-auto font-mono text-meta opacity-70">
                              {index + 1}
                            </kbd>
                          )}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Face mosaic (privacy) — independent of the class/view ontology, so it
              lives in its own card and its circles survive class/view changes. */}
          <div
            className={`rounded-lg border border-border bg-elevated p-2.5 ${isVideo ? 'hidden' : ''}`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="h-3 w-3 flex-none rounded-full bg-warning" />
                <span className="truncate text-meta-lg font-medium text-text">Face mosaic</span>
              </div>
              {(draft?.redactions.length ?? 0) > 0 && (
                <Badge tone="neutral" mono>
                  {draft?.redactions.length}
                </Badge>
              )}
            </div>
            <p className="mt-1 text-meta text-muted">
              Hides faces in every exported copy. Your source photos never change.
            </p>
            <Button
              size="sm"
              variant={blurArmed ? 'primary' : 'secondary'}
              className="mt-2 w-full"
              onClick={armBlur}
            >
              <ScanFace className="h-3.5 w-3.5" />
              {blurArmed ? 'Stop placing' : 'Mosaic a face'}
            </Button>
          </div>

          <details className="rounded-lg border border-border bg-elevated p-2.5">
            <summary className="cursor-pointer text-meta-lg font-medium text-text">
              Photo details
            </summary>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-meta">
              <dt className="text-muted">Export no.</dt>
              <dd className="font-mono text-text-secondary">
                {String(image.datasetIndex).padStart(3, '0')}
              </dd>
              <dt className="text-muted">Filename</dt>
              <dd className="break-all font-mono text-text-secondary">{image.filename}</dd>
              <dt className="text-muted">Format</dt>
              <dd className="font-mono text-text-secondary">
                {image.detectedFormat?.toUpperCase() ?? image.extension.toUpperCase()} ·{' '}
                {image.mimeType ?? 'MIME unavailable'}
              </dd>
              <dt className="text-muted">Resolution</dt>
              <dd className="font-mono text-text-secondary">
                {image.width} × {image.height} px
              </dd>
              <dt className="text-muted">Aspect ratio</dt>
              <dd className="font-mono text-text-secondary">
                {(() => {
                  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
                  const divisor = gcd(image.width, image.height);
                  return image.width > 0 && image.height > 0
                    ? `${image.width / divisor}:${image.height / divisor}`
                    : 'Unavailable';
                })()}
              </dd>
              <dt className="text-muted">Pixel count</dt>
              <dd className="font-mono text-text-secondary">
                {(image.width * image.height).toLocaleString()}
              </dd>
              <dt className="text-muted">File size</dt>
              <dd className="font-mono text-text-secondary">
                {new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
                  image.fileSize / (1024 * 1024),
                )}{' '}
                MB
              </dd>
              <dt className="text-muted">Imported</dt>
              <dd className="font-mono text-text-secondary">
                {new Date(image.importedAt).toLocaleString()}
              </dd>
              <dt className="text-muted">Color / channels</dt>
              <dd className="font-mono text-text-secondary">{image.colorMode ?? 'Unavailable'}</dd>
              <dt className="text-muted">SHA-256</dt>
              <dd className="break-all font-mono text-text-secondary">
                {/^[a-f0-9]{64}$/i.test(image.checksum) ? image.checksum : 'Unavailable'}
              </dd>
              <dt className="text-muted">Analysis</dt>
              <dd
                className={
                  image.metadataStatus === 'ANALYZED'
                    ? 'text-success'
                    : image.metadataStatus === 'FAILED'
                      ? 'text-error'
                      : 'text-warning'
                }
              >
                {image.metadataStatus}
                {image.metadataError ? ` · ${image.metadataError}` : ''}
              </dd>
            </dl>
          </details>
        </aside>

        {/* CENTER — canvas */}
        <section className="relative min-h-0 bg-bg">
          {mode === 'objects' && !blurArmed ? (
            <>
              <ObjectCanvas
                key={image.id}
                ref={canvasRef}
                adjustments={adjustments}
                imageUrl={
                  isVideo
                    ? `/api/media/${image.id}/frame?n=${frameNumber}`
                    : `/api/image/${image.id}`
                }
                naturalWidth={image.displaySize.width}
                naturalHeight={image.displaySize.height}
                objects={canvasObjects}
                redactions={draft?.redactions ?? []}
                activeColor={(activeLabelId && labelColors.get(activeLabelId)?.border) || null}
                selectedId={store.selectedObjectId}
                selectedIds={store.selectedObjectIds}
                tool={objectTool}
                rectangleMethod={rectangleMethod}
                activeLabelId={activeLabelId}
                finishToken={finishToken}
                onAddObject={addObject}
                onUpdateGeometry={(id, geometry) => editGeometry(id, () => geometry)}
                onUpdateVertex={(id, index, point) =>
                  editGeometry(id, (g) => setGeometryPoint(g, index, point))
                }
                onSelect={(id, additive) =>
                  id && additive ? store.toggleObjectSelection(id) : store.selectObject(id)
                }
                onSelectObjects={(ids) => store.selectObjects(ids)}
                onInsertVertex={(id, index, point) =>
                  editGeometry(id, (g) => insertGeometryPoint(g, index, point))
                }
                onDeleteVertex={(id, index) =>
                  editGeometry(id, (g) => removeGeometryPoint(g, index))
                }
                onImageError={handleFrameError}
              />
              <div className="absolute left-2 top-2 flex flex-col gap-1 rounded-md border border-border-strong bg-elevated/95 p-1 shadow">
                {OBJECT_TOOLS.map(({ key, icon: Icon, label, short }, i) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => chooseTool(key)}
                    disabled={!toolAllowed(key)}
                    aria-pressed={objectTool === key}
                    title={
                      toolAllowed(key)
                        ? `${label} — press ${i + 1}`
                        : `${activeLabel?.name} cannot be drawn as a ${label.toLowerCase()}`
                    }
                    aria-label={label}
                    className={`flex w-14 flex-col items-center gap-0.5 rounded px-1 py-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      objectTool === key
                        ? 'bg-primary/20 text-primary'
                        : 'text-muted hover:bg-elevated hover:text-text'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span className="font-mono text-[9px] leading-none">{short}</span>
                  </button>
                ))}
              </div>
              {objectTool === 'box' && (
                <button
                  type="button"
                  onClick={() =>
                    setRectangleMethod((m) => (m === 'two-point' ? 'four-point' : 'two-point'))
                  }
                  title="Toggle 2-point drag / 4-point rectangle"
                  className={`absolute left-20 top-2 rounded-md border bg-elevated/95 px-2 py-1 text-meta shadow ${
                    rectangleMethod === 'four-point'
                      ? 'border-primary text-primary'
                      : 'border-border-strong text-text-secondary'
                  }`}
                >
                  {rectangleMethod === 'four-point' ? '4 pt' : '2 pt'}
                </button>
              )}
              {adjustOpen && (
                <div className="absolute right-14 top-12 z-10 w-48 space-y-2 rounded-md border border-border-strong bg-elevated/95 p-2 text-meta shadow">
                  {(
                    [
                      ['brightness', 'Brightness', -0.5, 0.5],
                      ['contrast', 'Contrast', -0.5, 0.5],
                      ['gamma', 'Gamma', -0.5, 0.5],
                    ] as const
                  ).map(([key, label, min, max]) => (
                    <label key={key} className="block text-text-secondary">
                      {label}
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={0.01}
                        value={adjustments[key]}
                        onChange={(e) =>
                          setAdjustments((a) => ({ ...a, [key]: Number(e.target.value) }))
                        }
                        className="mt-1 w-full accent-primary"
                      />
                    </label>
                  ))}
                  <button
                    type="button"
                    onClick={() => setAdjustments({ brightness: 0, contrast: 0, gamma: 0 })}
                    className="text-meta text-primary"
                  >
                    Reset
                  </button>
                  <p className="text-meta text-muted">Display only — exports are untouched.</p>
                </div>
              )}
              {(objectTool === 'polygon' ||
                objectTool === 'polyline' ||
                objectTool === 'points') && (
                <button
                  type="button"
                  onClick={() => setFinishToken((t) => t + 1)}
                  className="absolute right-14 top-3 rounded-md border border-primary bg-elevated/95 px-3 py-1 text-meta font-medium text-primary shadow"
                >
                  Finish shape
                </button>
              )}
              {isVideo && (
                <div className="absolute bottom-10 left-1/2 w-[min(90%,640px)] -translate-x-1/2 rounded-md border border-border-strong bg-elevated/95 px-3 py-2 shadow">
                  <div className="relative mb-1 h-3">
                    {keyframeFrames.map((frame) => {
                      const max = Math.max(1, (image.frameCount ?? 1) - 1);
                      return (
                        <button
                          key={frame}
                          type="button"
                          onClick={() => setFrameNumber(frame)}
                          title={`Keyframe ${frame}`}
                          className={`absolute top-0 h-2 w-2 -translate-x-1/2 rounded-full ${
                            frame === frameNumber ? 'bg-primary' : 'bg-warning'
                          }`}
                          style={{ left: `${(frame / max) * 100}%` }}
                        />
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setFrameNumber((f) => Math.max(0, f - 1));
                        setFrameError(null);
                      }}
                      aria-label="Previous frame"
                      className="rounded p-1 text-muted hover:text-text"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, (image.frameCount ?? 1) - 1)}
                      value={frameNumber}
                      onChange={(e) => {
                        setFrameNumber(Number(e.target.value));
                        setFrameError(null);
                      }}
                      className="min-w-0 flex-1 accent-primary"
                      aria-label="Video frame"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setFrameNumber((f) => Math.min((image.frameCount ?? 1) - 1, f + 1));
                        setFrameError(null);
                      }}
                      aria-label="Next frame"
                      className="rounded p-1 text-muted hover:text-text"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                    <span className="min-w-[5rem] text-center font-mono text-meta tabular-nums text-text-secondary">
                      {frameNumber}/{Math.max(0, (image.frameCount ?? 1) - 1)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const base = [...(draft?.objects ?? []), ...interpolatedObjects].find(
                          (o) => o.id === store.selectedObjectId,
                        );
                        if (base) store.addKeyframe(base, frameNumber);
                      }}
                      disabled={!store.selectedObjectId}
                      title="Add a keyframe for the selected object at this frame"
                      className="rounded border border-primary px-2 py-1 text-meta text-primary hover:bg-primary/10"
                    >
                      Keyframe
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const trackId = `track_${Date.now().toString(36)}`;
                        const selected = (draft?.objects ?? []).find(
                          (o) => o.id === store.selectedObjectId,
                        );
                        if (selected) store.updateObject(selected.id, { trackId });
                      }}
                      disabled={!store.selectedObjectId}
                      title="Start a track from the selected object"
                      className="rounded border border-border px-2 py-1 text-meta text-text-secondary hover:border-primary"
                    >
                      New track
                    </button>
                  </div>
                </div>
              )}
              <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-md border border-border bg-elevated/95 px-3 py-1 text-meta text-muted">
                {objectTool === 'select'
                  ? 'Select · drag to move · handles to resize · vertices to refine'
                  : `${OBJECT_TOOLS.find((t) => t.key === objectTool)?.label ?? objectTool} · ${
                      activeLabelId ? 'label ready' : 'choose a label on the left'
                    }`}
              </div>
            </>
          ) : (
            <AnnotationCanvas
              key={image.id}
              ref={canvasRef}
              onImageError={handleFrameError}
              imageUrl={`/api/image/${image.id}`}
              naturalWidth={image.displaySize.width}
              naturalHeight={image.displaySize.height}
              boxes={mode === 'components' ? canvasBoxes : []}
              selectedBoxId={store.selectedBoxId}
              activeComponentKey={activeComponentKey}
              activeColor={activeColor}
              onDrawBox={(componentKey, box) => {
                store.addBox(
                  componentKey,
                  box,
                  draft?.componentVisibility[componentKey] ?? 'VISIBLE',
                );
                setActiveComponentKey(null);
              }}
              onUpdateBox={(id, box) => store.updateBox(id, box)}
              onSelectBox={(id) => store.selectBox(id)}
              redactions={draft?.redactions ?? []}
              selectedRedactionId={store.selectedRedactionId}
              blurArmed={blurArmed}
              onDrawRedaction={(cx, cy, r) => {
                // Sticky mode: keep the tool armed so the annotator can blur
                // several faces in a row. A sub-threshold flick returns null and
                // is silently ignored by the store.
                store.addRedaction(cx, cy, r);
              }}
              onUpdateRedaction={(id, patch) => store.updateRedaction(id, patch)}
              onSelectRedaction={(id) => store.selectRedaction(id)}
            />
          )}
          <div className="absolute right-2 top-3 flex flex-col gap-1 rounded-md border border-border-strong bg-elevated/95 p-1 shadow">
            {(
              [
                ['Zoom in', '+', ZoomIn, 'zoomIn'],
                ['Zoom out', '−', ZoomOut, 'zoomOut'],
                ['Fit to screen', 'F', Maximize, 'fit'],
              ] as const
            ).map(([label, shortcut, Icon, action]) => (
              <button
                key={action}
                type="button"
                title={`${label} (${shortcut})`}
                aria-label={label}
                onClick={() => canvasRef.current?.[action]()}
                className={RAIL_BUTTON}
              >
                <Icon className="h-4 w-4" />
              </button>
            ))}
            {mode === 'objects' && !blurArmed && (
              <button
                type="button"
                title="Display adjustments"
                aria-label="Display adjustments"
                aria-expanded={adjustOpen}
                onClick={() => setAdjustOpen((v) => !v)}
                className={RAIL_BUTTON}
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>
            )}
          </div>
          {frameError && (
            <div
              role="alert"
              className="absolute bottom-32 left-1/2 -translate-x-1/2 rounded-md border border-error/40 bg-error/10 px-3 py-1 text-meta text-error"
            >
              {frameError}
            </div>
          )}
          {mode === 'components' && activeComponentKey && (
            <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-md border border-border-strong bg-elevated/95 px-3 py-1 text-meta-lg text-text-secondary shadow">
              Drawing:{' '}
              <span className="font-medium text-text">
                {components.find((c) => c.key === activeComponentKey)?.label ?? activeComponentKey}
              </span>{' '}
              — drag on the image · Esc to cancel
            </div>
          )}
          {blurArmed && (
            <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-md border border-warning/60 bg-elevated/95 px-3 py-1 text-meta-lg text-text-secondary shadow">
              Face mosaic — click a face and drag outward to size the circle · Esc when done
            </div>
          )}
        </section>

        {/* RIGHT — boxes + validation */}
        <aside
          className={`${showRight ? 'flex' : 'hidden'} flex-col gap-4 overflow-y-auto border-l border-border bg-surface p-3`}
        >
          {mode === 'objects' && (
            <>
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between">
                  <h3 className="whitespace-nowrap text-meta font-medium uppercase tracking-wide text-muted">
                    Objects ({draft?.objects.length ?? 0})
                  </h3>
                  <div className="flex items-center gap-1">
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".txt,.json,.xml"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void importFile(file);
                        e.target.value = '';
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => importInputRef.current?.click()}
                      title="Import YOLO / COCO / VOC / CVAT / native project objects"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Import
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmClear(true)}
                      disabled={frameObjects.length === 0}
                      title="Remove every object in this frame (one undo step)"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Clear
                    </Button>
                  </div>
                </div>
                {importError && <p className="mb-2 text-meta text-error">{importError}</p>}
                {(draft?.objects.length ?? 0) > 0 && (
                  <input
                    className="mb-2 w-full rounded-md border border-border-strong bg-elevated px-2 py-1 text-meta text-text"
                    aria-label="Filter objects"
                    placeholder="Filter by label, geometry or track…"
                    value={objectFilter}
                    onChange={(e) => setObjectFilter(e.target.value)}
                  />
                )}
                {(draft?.objects.length ?? 0) === 0 ? (
                  <p className="text-meta-lg text-muted">
                    No objects yet. Choose a label, pick a tool, then draw on the image.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {[...(draft?.objects ?? [])]
                      .filter((o) => {
                        const q = objectFilter.trim().toLowerCase();
                        return (
                          !q ||
                          o.labelName.toLowerCase().includes(q) ||
                          o.geometry.kind.includes(q) ||
                          (o.trackId ?? '').toLowerCase().includes(q)
                        );
                      })
                      .sort((a, b) => a.zOrder - b.zOrder)
                      .map((obj, i) => {
                        const color = labelColors.get(obj.labelId)?.border ?? '#4DA3FF';
                        const selected = store.selectedObjectId === obj.id;
                        const highlighted = store.selectedObjectIds.includes(obj.id);
                        return (
                          <li
                            key={obj.id}
                            className={`rounded-md border px-2 py-1.5 ${
                              highlighted
                                ? 'border-primary bg-primary/5'
                                : 'border-border bg-elevated'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  if (isVideo) setFrameNumber(obj.frameNumber);
                                  store.selectObject(selected ? null : obj.id);
                                }}
                                className="flex min-w-0 items-center gap-2 text-left"
                              >
                                <span
                                  className="h-3 w-3 flex-none rounded-sm"
                                  style={{ backgroundColor: color }}
                                />
                                <span className="min-w-0">
                                  <span className="block truncate text-meta-lg text-text">
                                    #{i + 1} {obj.labelName}
                                  </span>
                                  <span className="block truncate font-mono text-meta text-muted">
                                    {obj.geometry.kind.replace('_', ' ')}
                                    {isVideo ? ` · f${obj.frameNumber}` : ''}
                                  </span>
                                </span>
                              </button>
                              <div className="flex flex-none items-center gap-0.5">
                                <button
                                  type="button"
                                  aria-label={obj.visible ? 'Hide object' : 'Show object'}
                                  onClick={() => store.setObjectVisibility(obj.id, !obj.visible)}
                                  className={`rounded p-1 ${obj.visible ? 'text-muted' : 'text-warning'}`}
                                >
                                  {obj.visible ? (
                                    <Eye className="h-3.5 w-3.5" />
                                  ) : (
                                    <EyeOff className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  aria-label={obj.locked ? 'Unlock object' : 'Lock object'}
                                  onClick={() => store.setObjectLock(obj.id, !obj.locked)}
                                  className={`rounded p-1 ${obj.locked ? 'text-warning' : 'text-muted'}`}
                                >
                                  {obj.locked ? (
                                    <Lock className="h-3.5 w-3.5" />
                                  ) : (
                                    <LockOpen className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  aria-label="Delete object"
                                  disabled={isLocked(obj)}
                                  onClick={() => store.removeObjects([obj.id])}
                                  className="rounded p-1 text-muted hover:text-error disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                            {selected && (
                              <div className="mt-2 space-y-2 border-t border-border pt-2">
                                <div className="flex items-center gap-0.5 text-meta text-muted">
                                  <span className="mr-auto">Stacking order</span>
                                  <button
                                    type="button"
                                    aria-label="Bring to front"
                                    onClick={() => store.moveObjectZOrder(obj.id, 'front')}
                                    className="rounded p-1 text-muted hover:text-text"
                                  >
                                    <ChevronLast className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Bring forward"
                                    onClick={() => store.moveObjectZOrder(obj.id, 'forward')}
                                    className="rounded p-1 text-muted hover:text-text"
                                  >
                                    <ChevronUp className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Send backward"
                                    onClick={() => store.moveObjectZOrder(obj.id, 'backward')}
                                    className="rounded p-1 text-muted hover:text-text"
                                  >
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Send to back"
                                    onClick={() => store.moveObjectZOrder(obj.id, 'back')}
                                    className="rounded p-1 text-muted hover:text-text"
                                  >
                                    <ChevronFirst className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                                <label className="flex items-center gap-2 text-meta text-text-secondary">
                                  <span className="w-16 flex-none text-muted">Name</span>
                                  <CommitInput
                                    value={obj.labelName}
                                    onCommit={(name) => {
                                      if (name) store.updateObject(obj.id, { labelName: name });
                                    }}
                                  />
                                </label>
                                <label className="flex items-center gap-2 text-meta text-text-secondary">
                                  <input
                                    type="checkbox"
                                    checked={obj.occluded}
                                    onChange={() => store.toggleOccluded(obj.id)}
                                  />
                                  Occluded in scene
                                </label>
                                <label className="flex items-center gap-2 text-meta text-text-secondary">
                                  <input
                                    type="checkbox"
                                    checked={obj.outside}
                                    onChange={(e) =>
                                      store.updateObject(obj.id, { outside: e.target.checked })
                                    }
                                  />
                                  Outside scene (closes track)
                                </label>
                                <label className="flex items-center gap-2 text-meta text-text-secondary">
                                  <span className="w-16 flex-none text-muted">Track ID</span>
                                  <CommitInput
                                    value={obj.trackId ?? ''}
                                    placeholder="none"
                                    onCommit={(id) =>
                                      store.updateObject(obj.id, { trackId: id || null })
                                    }
                                  />
                                </label>
                                {(
                                  knownLabels.find((l) => l.id === obj.labelId)?.attributes ?? []
                                ).map((def) => (
                                  <AttributeField
                                    key={def.id}
                                    def={def}
                                    value={obj.attributes[def.key] ?? null}
                                    disabled={attributeLocked(obj.id, def)}
                                    onChange={(value) =>
                                      store.setObjectAttribute(obj.id, def.key, value)
                                    }
                                  />
                                ))}
                              </div>
                            )}
                          </li>
                        );
                      })}
                  </ul>
                )}
              </div>
              {tracks.length > 0 && (
                <div>
                  <h3 className="mb-2 text-meta font-medium uppercase tracking-wide text-muted">
                    Tracks ({tracks.length})
                  </h3>
                  <ul className="space-y-1.5">
                    {tracks.map((track) => (
                      <li
                        key={track.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-border bg-elevated px-2 py-1.5"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <CommitInput
                            aria-label="Track ID"
                            value={track.id}
                            onCommit={(id) => {
                              if (id) store.updateObjects(track.objectIds, { trackId: id });
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => store.selectObjects(track.objectIds)}
                            className="block w-full truncate text-left text-meta text-text-secondary hover:text-text"
                          >
                            {track.objectIds.length} keyframes · {track.labelName}
                          </button>
                        </div>
                        <div className="flex flex-none gap-1">
                          <button
                            type="button"
                            title="Remove track from all objects"
                            aria-label={`Unlink track ${track.id}`}
                            onClick={() => store.updateObjects(track.objectIds, { trackId: null })}
                            className="rounded p-1 text-muted hover:text-error"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div>
                <button
                  type="button"
                  aria-expanded={showHistory}
                  onClick={() => setShowHistory((v) => !v)}
                  className="mb-2 flex w-full items-center justify-between text-meta font-medium uppercase tracking-wide text-muted"
                >
                  Revision history ({revisions.length})
                  <span className="font-mono">{showHistory ? '−' : '+'}</span>
                </button>
                {showHistory && (
                  <ul className="space-y-1.5">
                    {revisions.length === 0 && (
                      <li className="text-meta-lg text-muted">No saved object revisions yet.</li>
                    )}
                    {revisions.map((r) => (
                      <li
                        key={r.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-border bg-elevated px-2 py-1.5"
                      >
                        <span className="text-meta text-text-secondary">
                          {new Date(r.createdAt).toLocaleString()} · {r.objectCount} objects
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            if (!image) return;
                            void restoreRevisionAction(image.id, r.id).then((res) => {
                              if (res.ok) store.replaceObjects(res.objects);
                              else setImportError(res.error);
                            });
                          }}
                        >
                          Restore
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="text-meta text-muted">
                Submit writes VOC, COCO, YOLO and CVAT files, plus a project file that keeps every
                shape exactly. A format that cannot hold a shape gets its box instead.
              </div>
            </>
          )}
          <div className={mode === 'objects' ? 'hidden' : undefined}>
            <h3 className="mb-2 text-meta font-medium uppercase tracking-wide text-muted">
              Boxes ({draft?.boxes.length ?? 0})
            </h3>
            {(draft?.boxes.length ?? 0) === 0 ? (
              <p className="text-meta-lg text-muted">
                No boxes yet. Arm a component on the left and drag on the image.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {(draft?.boxes ?? []).map((b) => {
                  const color = colors.get(b.componentKey);
                  const comp = components.find((c) => c.key === b.componentKey);
                  const selected = store.selectedBoxId === b.id;
                  return (
                    <li
                      key={b.id}
                      className={
                        'flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 ' +
                        (selected ? 'border-primary bg-primary/5' : 'border-border bg-elevated')
                      }
                    >
                      <button
                        type="button"
                        onClick={() => store.selectBox(selected ? null : b.id)}
                        className="flex min-w-0 items-center gap-2 text-left"
                      >
                        <span
                          className="h-3 w-3 flex-none rounded-sm"
                          style={{ backgroundColor: color?.border ?? '#4DA3FF' }}
                        />
                        <span className="truncate text-meta-lg text-text">
                          {comp?.label ?? b.componentKey}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label="Delete box"
                        onClick={() => store.removeBox(b.id)}
                        className="flex-none rounded p-1 text-muted transition-colors hover:bg-error/10 hover:text-error"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Face-mosaic circles: privacy regions, not ontology objects. Each row
              selects its circle, resizes it (slider), or removes it. */}
          <div className={draft?.redactions.length ? undefined : 'hidden'}>
            <h3 className="mb-2 text-meta font-medium uppercase tracking-wide text-muted">
              Face mosaic ({draft?.redactions.length ?? 0})
            </h3>
            <ul className="space-y-1.5">
              {(draft?.redactions ?? []).map((c, i) => {
                const selected = store.selectedRedactionId === c.id;
                return (
                  <li
                    key={c.id}
                    className={
                      'rounded-md border px-2 py-1.5 ' +
                      (selected ? 'border-warning bg-warning/5' : 'border-border bg-elevated')
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => store.selectRedaction(selected ? null : c.id)}
                        className="flex min-w-0 items-center gap-2 text-left"
                      >
                        <span className="h-3 w-3 flex-none rounded-full bg-warning" />
                        <span className="truncate text-meta-lg text-text">Face {i + 1}</span>
                      </button>
                      <div className="flex flex-none items-center gap-1.5">
                        <span className="font-mono text-meta tabular-nums text-muted">
                          ⌀{Math.round(c.r * 200)}%
                        </span>
                        <button
                          type="button"
                          aria-label="Remove face mosaic"
                          onClick={() => store.removeRedaction(c.id)}
                          className="rounded p-1 text-muted transition-colors hover:bg-error/10 hover:text-error"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0.01}
                      max={1}
                      step={0.005}
                      value={c.r}
                      onMouseDown={() => store.selectRedaction(c.id)}
                      onChange={(e) => store.updateRedaction(c.id, { r: Number(e.target.value) })}
                      className="mt-1.5 w-full accent-warning"
                      aria-label="Mosaic circle size"
                    />
                  </li>
                );
              })}
            </ul>
          </div>

          <div>
            <h3 className="mb-2 text-meta font-medium uppercase tracking-wide text-muted">
              Validation
            </h3>
            {mode === 'objects' ? (
              !draft?.objects.length ? (
                <p className="text-meta-lg text-muted">No objects placed yet.</p>
              ) : objectValidation.length === 0 ? (
                <div className="flex items-center gap-2 rounded-md border border-success/30 bg-success/10 px-2.5 py-2 text-meta-lg text-success">
                  <Check className="h-4 w-4 flex-none" />
                  {draft.objects.length} object(s) valid.
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {objectValidation.map((issue, i) => (
                    <li
                      key={`o-${i}`}
                      className="flex items-start gap-2 rounded-md border border-error/30 bg-error/10 px-2.5 py-1.5 text-meta-lg text-error"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
                      <span>{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )
            ) : validation?.ok ? (
              <div className="flex items-center gap-2 rounded-md border border-success/30 bg-success/10 px-2.5 py-2 text-meta-lg text-success">
                <Check className="h-4 w-4 flex-none" />
                Ready to submit.
              </div>
            ) : (
              <ul className="space-y-1.5">
                {(validation?.errors ?? []).map((e, i) => (
                  <li
                    key={`e-${i}`}
                    className="flex items-start gap-2 rounded-md border border-error/30 bg-error/10 px-2.5 py-1.5 text-meta-lg text-error"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
                    <span>{e.message}</span>
                  </li>
                ))}
              </ul>
            )}
            {mode === 'components' && (validation?.warnings.length ?? 0) > 0 && (
              <ul className="mt-1.5 space-y-1.5">
                {(validation?.warnings ?? []).map((w, i) => (
                  <li
                    key={`w-${i}`}
                    className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-meta-lg text-warning"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
                    <span>{w.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {leftOut.map((message) => (
            <p
              key={message}
              className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-meta-lg text-warning"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
              {message}
            </p>
          ))}

          {submitErrors.length > 0 && (
            <div role="alert" className="rounded-md border border-error/40 bg-error/10 p-2.5">
              <p className="mb-1 text-meta font-medium uppercase tracking-wide text-error">
                Submit failed
              </p>
              <ul className="space-y-1 text-meta-lg text-error">
                {submitErrors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}

          {selectedBox && (
            <p className="text-meta text-muted">
              Selected box: drag to move, resize with the handles, or press Delete to remove. Esc
              clears the selection.
            </p>
          )}

          {selectedRedaction && !selectedBox && (
            <p className="text-meta text-muted">
              Selected face mosaic: drag to move, resize with the handles or the slider above, or
              press Delete to remove. Esc clears the selection.
            </p>
          )}
        </aside>
      </div>

      {/* Bottom action bar */}
      <div className="flex items-center justify-between gap-3 border-t border-border bg-surface px-3 py-2">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            onClick={() => prevImageId && void goToImage(prevImageId)}
            disabled={!prevImageId || !!busy}
            title={prevImageId ? 'Previous image (A)' : 'This is the first image'}
          >
            <ChevronLeft className="h-4 w-4" />
            Previous
          </Button>
          {typeof position === 'number' && typeof total === 'number' && total > 0 && (
            <span className="min-w-[3.5rem] text-center font-mono text-meta tabular-nums text-muted">
              {position} of {total}
            </span>
          )}
          <Button
            variant="ghost"
            onClick={() => nextImageId && void goToImage(nextImageId)}
            disabled={!nextImageId || !!busy}
            title={nextImageId ? 'Next image (D)' : 'This is the last image'}
          >
            Next
            <ChevronRight className="h-4 w-4" />
          </Button>
          <div className="mx-1 h-5 w-px bg-border" aria-hidden />
          <Button
            variant="ghost"
            onClick={skip}
            disabled={!!busy || image.status === 'ANNOTATED'}
            title={image.status === 'ANNOTATED' ? 'Already annotated' : undefined}
          >
            {busy === 'skip' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <SkipForward className="h-4 w-4" />
            )}
            Skip
          </Button>
          <Button
            variant="ghost"
            onClick={resetDraft}
            disabled={!!busy || store.past.length === 0}
            title="Go back to how this image was when you opened it (you can undo this)"
          >
            <RotateCcw className="h-4 w-4" />
            Reset
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            onClick={() => store.undo()}
            disabled={store.past.length === 0 || !!busy}
            title="Undo (Ctrl/Cmd+Z)"
          >
            <Undo2 className="h-4 w-4" />
            Undo
          </Button>
          <Button
            variant="ghost"
            onClick={() => store.redo()}
            disabled={store.future.length === 0 || !!busy}
            title="Redo (Ctrl/Cmd+Shift+Z)"
          >
            <Redo2 className="h-4 w-4" />
            Redo
          </Button>
          <Button
            variant="secondary"
            onClick={() => void save()}
            title="Save now (Ctrl/Cmd+S)"
            disabled={!!busy || store.autosave === 'saving'}
          >
            Save draft
          </Button>
          <Button
            variant="success"
            onClick={submit}
            disabled={!!busy || !!submitBlocker}
            title={submitBlocker ?? 'Submit and open the next image (Ctrl/Cmd+Enter)'}
          >
            {busy === 'submit' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Check className="h-4 w-4" />
            )}
            Submit
          </Button>
        </div>
      </div>
    </div>
  );
}

function PanelToggle({
  side,
  open,
  onToggle,
}: {
  side: Side;
  open: boolean;
  onToggle: () => void;
}) {
  const Icon = side === 'left' ? PanelLeft : PanelRight;
  const label = `${open ? 'Hide' : 'Show'} ${side} panel`;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={open}
      aria-label={label}
      title={`${label} (${side === 'left' ? '[' : ']'})`}
      className={RAIL_BUTTON}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

function AutosaveIndicator({
  status,
  lastSavedAt,
  error,
}: {
  status: AutosaveStatus;
  lastSavedAt: number | null;
  error: string | null;
}) {
  if (status === 'saving') {
    return (
      <span className="inline-flex items-center gap-1.5 text-meta-lg text-muted">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Saving…
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span role="alert" className="inline-flex items-center gap-1.5 text-meta-lg text-error">
        <AlertTriangle className="h-3.5 w-3.5 flex-none" />
        Save failed{error ? ` — ${error}` : ''}
      </span>
    );
  }
  if (status === 'dirty') {
    return <span className="text-meta-lg text-warning">Unsaved changes</span>;
  }
  if (status === 'saved' || lastSavedAt) {
    return (
      <span className="inline-flex items-center gap-1.5 text-meta-lg text-success">
        <CheckCircle2 className="h-3.5 w-3.5" />
        Saved
      </span>
    );
  }
  return <span className="text-meta-lg text-muted">No changes</span>;
}

/** Text input that applies its value on Enter or when it loses focus. */
function CommitInput({
  value,
  onCommit,
  ...props
}: {
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  'aria-label'?: string;
}) {
  const [text, setText] = React.useState(value);
  React.useEffect(() => setText(value), [value]);
  return (
    <input
      {...props}
      className="w-full min-w-0 flex-1 rounded border border-border-strong bg-bg px-2 py-1 font-mono text-meta text-text"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      onBlur={() => {
        if (text.trim() !== value) onCommit(text.trim());
        // A rejected value (e.g. an empty name) falls back to the stored one.
        setText(text.trim() || value);
      }}
    />
  );
}

/** One schema-defined attribute of the selected object. */
function AttributeField({
  def,
  value,
  disabled,
  onChange,
}: {
  def: AttributeDef;
  value: AttributeValue;
  disabled: boolean;
  onChange: (value: AttributeValue) => void;
}) {
  const field =
    'min-w-0 flex-1 rounded border border-border-strong bg-bg px-2 py-1 text-meta text-text';
  const numeric = def.type === 'integer' || def.type === 'decimal';
  if (def.type === 'multi_choice') {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset disabled={disabled} className="text-meta text-text-secondary">
        <legend className="mb-1 text-muted">{def.label}</legend>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {(def.options ?? []).map((o) => (
            <label key={o.value} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={chosen.includes(o.value)}
                onChange={(e) =>
                  onChange(
                    e.target.checked ? [...chosen, o.value] : chosen.filter((v) => v !== o.value),
                  )
                }
              />
              {o.label ?? o.value}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  return (
    <label className="flex items-center gap-2 text-meta text-text-secondary">
      <span className="w-16 flex-none truncate text-muted" title={def.label}>
        {def.label}
      </span>
      {def.type === 'boolean' ? (
        <input
          type="checkbox"
          checked={value === true}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
      ) : def.type === 'enum' || def.type === 'single_choice' ? (
        <select
          className={field}
          disabled={disabled}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">—</option>
          {(def.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label ?? o.value}
            </option>
          ))}
        </select>
      ) : (
        <input
          className={field}
          disabled={disabled}
          type={numeric ? 'number' : 'text'}
          step={def.type === 'decimal' ? 'any' : undefined}
          min={def.min}
          max={def.max}
          value={String(value ?? '')}
          onChange={(e) =>
            onChange(
              numeric ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value,
            )
          }
        />
      )}
    </label>
  );
}
