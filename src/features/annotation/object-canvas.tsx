'use client';

import * as React from 'react';
import {
  Circle,
  Ellipse,
  Group,
  Image as KonvaImage,
  Label,
  Layer,
  Line,
  Rect,
  Stage,
  Tag,
  Text,
  Transformer,
} from 'react-konva';
import Konva from 'konva';
import { clamp01, normalizedBoxFromCorners } from '@/core/annotation/bbox';
import type { AnnotationObject, RedactionCircle } from '@/types/domain';
import type { Geometry, GeometryKind, NormPoint } from '@/core/geometry/types';
import { geometryBounds } from '@/core/geometry/convert';
import { distanceToSegmentPx } from '@/core/geometry/distance';
import {
  fitView,
  imageNormToStage,
  stageToImageNorm,
  wheelZoomFactor,
  zoomViewAt,
  panView,
  type CanvasView,
} from '@/core/geometry/transform';
import { offsetGeometry } from '@/core/annotation/objects';
import { CUBOID_EDGES, cuboidFromBox } from '@/core/geometry/extended-shapes';
import { geometryVertices, simplifyFreehand } from '@/core/annotation/snapping';
import { CANVAS_FONT } from './canvas-font';

/**
 * CVAT-parity object canvas.
 *
 * Renders the source image (never modified) plus independent, schema-labelled
 * objects of every supported geometry. It owns only presentation and pointer
 * gestures: geometry stays normalized in the Zustand draft and is converted to
 * stage pixels here, exactly like the component-box canvas.
 */

export type ObjectTool = 'select' | GeometryKind;

export interface CanvasObject extends AnnotationObject {
  /** Semantic color for this label (border + label text). */
  color: string;
}

export interface ObjectCanvasProps {
  imageUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  objects: CanvasObject[];
  /** Face-mosaic circles, shown for reference; they are edited with the mosaic tool. */
  redactions: RedactionCircle[];
  /** Color of the label being drawn. */
  activeColor: string | null;
  selectedId: string | null;
  /** Multi-selection (Ctrl/Cmd+A, Shift-click) — all selected shapes get handles. */
  selectedIds: string[];
  tool: ObjectTool;
  /** Rectangle draw mode: drag two corners or click four corners. */
  rectangleMethod?: 'two-point' | 'four-point';
  /** Label to assign to newly drawn objects. */
  activeLabelId: string | null;
  /** Increment to finish an in-progress path (Enter / Finish button). */
  finishToken: number;
  onAddObject: (geometry: Geometry) => void;
  onUpdateGeometry: (id: string, geometry: Geometry) => void;
  onUpdateVertex: (id: string, index: number, point: NormPoint) => void;
  /** `additive` toggles the object in the current selection (Shift-click). */
  onSelect: (id: string | null, additive?: boolean) => void;
  /** Insert a vertex after the given segment index (double-click an edge). */
  onInsertVertex?: (id: string, index: number, point: NormPoint) => void;
  /** Remove a vertex (right-click a vertex handle). */
  onDeleteVertex?: (id: string, index: number) => void;
  /** Rubber-band selection of all objects intersecting the rectangle. */
  onSelectObjects?: (ids: string[]) => void;
  /** Display-only image adjustments; never touch source or exported bytes. */
  adjustments?: { brightness: number; contrast: number; gamma: number };
  /** Called when the source frame/image fails to load (e.g. ffmpeg missing). */
  onImageError?: (message: string) => void;
}

export interface ObjectCanvasHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
}

type PixelPoint = { x: number; y: number };

const HANDLE_FILL = '#F04438';
const HANDLE_RING = '#FFFFFF';

const TOOL_RAIL_WIDTH = 80;
const ZOOM_RAIL_WIDTH = 52;

export const ObjectCanvas = React.forwardRef<ObjectCanvasHandle, ObjectCanvasProps>(
  function ObjectCanvas(props, ref) {
    const {
      naturalWidth,
      naturalHeight,
      objects,
      selectedId,
      selectedIds,
      tool,
      rectangleMethod = 'two-point',
      activeLabelId,
      onImageError,
    } = props;
    const containerRef = React.useRef<HTMLDivElement>(null);
    const [size, setSize] = React.useState({ width: 0, height: 0 });
    const [img, setImg] = React.useState<HTMLImageElement | null>(null);
    const imageRef = React.useRef<Konva.Image>(null);
    const adjustments = props.adjustments ?? { brightness: 0, contrast: 0, gamma: 0 };

    React.useEffect(() => {
      const image = new window.Image();
      image.crossOrigin = 'anonymous';
      image.src = props.imageUrl;
      image.onload = () => setImg(image);
      image.onerror = () => {
        // Never keep showing the previous frame under this frame's objects.
        setImg(null);
        onImageError?.('Frame could not be loaded.');
      };
      return () => {
        image.onload = null;
        image.onerror = null;
      };
    }, [props.imageUrl, onImageError]);

    React.useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const ro = new ResizeObserver((entries) => {
        const r = entries[0]?.contentRect;
        if (r) setSize({ width: Math.floor(r.width), height: Math.floor(r.height) });
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    const imageSize = { width: naturalWidth, height: naturalHeight };
    // Fit between the tool rail and the zoom buttons that float over the canvas.
    const fitted = fitView(
      Math.max(1, size.width - TOOL_RAIL_WIDTH - ZOOM_RAIL_WIDTH),
      size.height,
      imageSize,
    );
    const baseView = { ...fitted, offsetX: fitted.offsetX + TOOL_RAIL_WIDTH };
    const [viewOverride, setViewOverride] = React.useState<CanvasView | null>(null);
    const view = viewOverride ?? baseView;
    const pxW = naturalWidth * view.scale;
    const pxH = naturalHeight * view.scale;

    // Display-only Konva filters on a cached image node. Source and exported
    // bytes are untouched.
    React.useEffect(() => {
      const node = imageRef.current;
      if (!node || !img) return;
      if (!adjustments.brightness && !adjustments.contrast && !adjustments.gamma) {
        // The cache is a screen-resolution copy; without filters draw the sharp original.
        node.clearCache();
        node.filters([]);
        return;
      }
      node.cache();
      const filters: Array<(imageData: ImageData) => void> = [];
      if (adjustments.brightness !== 0) filters.push(Konva.Filters.Brighten);
      if (adjustments.contrast !== 0) filters.push(Konva.Filters.Contrast);
      if (adjustments.gamma !== 0) {
        const exponent = 1 / (1 + adjustments.gamma);
        filters.push((imageData: ImageData) => {
          const data = imageData.data;
          for (let i = 0; i < data.length; i += 4) {
            data[i] = 255 * Math.pow(data[i]! / 255, exponent);
            data[i + 1] = 255 * Math.pow(data[i + 1]! / 255, exponent);
            data[i + 2] = 255 * Math.pow(data[i + 2]! / 255, exponent);
          }
        });
      }
      node.filters(filters);
      node.brightness(adjustments.brightness);
      // Konva's contrast runs -100..100, its brightness -1..1.
      node.contrast(adjustments.contrast * 100);
      node.getLayer()?.batchDraw();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [img, adjustments.brightness, adjustments.contrast, adjustments.gamma, pxW, pxH]);

    const toStage = React.useCallback(
      (p: NormPoint): PixelPoint => imageNormToStage(p, view, imageSize),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [view.scale, view.offsetX, view.offsetY, naturalWidth, naturalHeight],
    );

    const toNorm = React.useCallback(
      (p: PixelPoint): NormPoint => stageToImageNorm(p, view, imageSize),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [view.scale, view.offsetX, view.offsetY, naturalWidth, naturalHeight],
    );

    const zoomAt = React.useCallback(
      (factor: number, point: PixelPoint) =>
        setViewOverride((current) => zoomViewAt(current ?? baseView, factor, point)),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [baseView.scale, baseView.offsetX, baseView.offsetY],
    );

    React.useImperativeHandle(
      ref,
      () => ({
        zoomIn: () => zoomAt(1.25, { x: size.width / 2, y: size.height / 2 }),
        zoomOut: () => zoomAt(0.8, { x: size.width / 2, y: size.height / 2 }),
        fit: () => setViewOverride(null),
      }),
      [zoomAt, size.width, size.height],
    );

    const localPoint = React.useCallback((clientX: number, clientY: number): PixelPoint => {
      const r = containerRef.current?.getBoundingClientRect();
      return { x: clientX - (r?.left ?? 0), y: clientY - (r?.top ?? 0) };
    }, []);

    // ---- drag-to-draw (rectangle / rotated box / ellipse / cuboid) -----------
    const [rectDraft, setRectDraft] = React.useState<{ a: PixelPoint; b: PixelPoint } | null>(null);
    const [fourPoints, setFourPoints] = React.useState<NormPoint[]>([]);
    const dragTool =
      tool === 'box' || tool === 'rotated_box' || tool === 'ellipse' || tool === 'cuboid';

    const latestDrag = React.useRef({
      rectDraft,
      tool,
      activeLabelId,
      toNorm,
      onAddObject: props.onAddObject,
    });
    React.useEffect(() => {
      latestDrag.current = {
        rectDraft,
        tool,
        activeLabelId,
        toNorm,
        onAddObject: props.onAddObject,
      };
    });

    const isDragging = rectDraft !== null;
    React.useEffect(() => {
      if (!isDragging) return;
      const onMove = (ev: MouseEvent) => {
        const p = localPoint(ev.clientX, ev.clientY);
        setRectDraft((d) => (d ? { ...d, b: p } : d));
      };
      const onUp = (ev: MouseEvent) => {
        const {
          rectDraft: d,
          tool: activeTool,
          activeLabelId: labelId,
          toNorm: tn,
          onAddObject: add,
        } = latestDrag.current;
        setRectDraft(null);
        if (!d || !labelId) return;
        const a = tn(d.a);
        const b = tn(localPoint(ev.clientX, ev.clientY));
        const box = normalizedBoxFromCorners(a.x, a.y, b.x, b.y);
        if (!box) return;
        let geometry: Geometry;
        if (activeTool === 'rotated_box') {
          geometry = {
            kind: 'rotated_box',
            cx: (box.xMin + box.xMax) / 2,
            cy: (box.yMin + box.yMax) / 2,
            w: box.xMax - box.xMin,
            h: box.yMax - box.yMin,
            angle: 0,
          };
        } else if (activeTool === 'ellipse') {
          geometry = {
            kind: 'ellipse',
            cx: (box.xMin + box.xMax) / 2,
            cy: (box.yMin + box.yMax) / 2,
            rx: (box.xMax - box.xMin) / 2,
            ry: (box.yMax - box.yMin) / 2,
            angle: 0,
          };
        } else if (activeTool === 'cuboid') {
          geometry = cuboidFromBox(box.xMin, box.yMin, box.xMax, box.yMax);
        } else {
          geometry = { kind: 'box', box };
        }
        add(geometry);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
    }, [isDragging, localPoint]);

    // ---- click-to-add paths (polygon / polyline / points) --------------------
    const [path, setPath] = React.useState<NormPoint[]>([]);
    const lastPathClick = React.useRef<{ x: number; y: number; at: number } | null>(null);
    const pathTool = tool === 'polygon' || tool === 'polyline' || tool === 'points';

    const finishPath = React.useCallback(() => {
      const points = path;
      setPath([]);
      if (!activeLabelId || points.length === 0) return;
      if (tool === 'points') {
        props.onAddObject({ kind: 'points', points });
      } else if (tool === 'polygon' && points.length >= 3) {
        props.onAddObject({ kind: 'polygon', points });
      } else if (tool === 'polyline' && points.length >= 2) {
        props.onAddObject({ kind: 'polyline', points });
      }
    }, [path, activeLabelId, tool, props]);

    const latestPath = React.useRef({ path, finishPath });
    React.useEffect(() => {
      latestPath.current = { path, finishPath };
    });

    React.useEffect(() => {
      if (props.finishToken > 0) latestPath.current.finishPath();
    }, [props.finishToken]);

    React.useEffect(() => {
      if (!pathTool) setPath([]);
    }, [pathTool]);

    const [cursor, setCursor] = React.useState<PixelPoint | null>(null);
    const [panStart, setPanStart] = React.useState<{
      pointer: PixelPoint;
      view: CanvasView;
    } | null>(null);
    const [selectDraft, setSelectDraft] = React.useState<{ a: PixelPoint; b: PixelPoint } | null>(
      null,
    );
    const [freehand, setFreehand] = React.useState<NormPoint[] | null>(null);

    // Shift-drag freehand: sample the pointer and simplify to a path on release.
    const latestFreehand = React.useRef({
      freehand,
      toNorm,
      localPoint,
      activeLabelId,
      tool,
      onAddObject: props.onAddObject,
    });
    React.useEffect(() => {
      latestFreehand.current = {
        freehand,
        toNorm,
        localPoint,
        activeLabelId,
        tool,
        onAddObject: props.onAddObject,
      };
    });
    const isPanning = panStart !== null;
    React.useEffect(() => {
      if (!isPanning) return;
      const onMove = (ev: MouseEvent) => {
        const p = localPoint(ev.clientX, ev.clientY);
        setViewOverride(
          panView(panStart!.view, p.x - panStart!.pointer.x, p.y - panStart!.pointer.y),
        );
      };
      const onUp = () => setPanStart(null);
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
    }, [isPanning, panStart, localPoint]);

    React.useEffect(() => {
      if (!selectDraft) return;
      const onMove = (ev: MouseEvent) => {
        const p = localPoint(ev.clientX, ev.clientY);
        setSelectDraft((d) => (d ? { ...d, b: p } : d));
      };
      const onUp = (ev: MouseEvent) => {
        const p = localPoint(ev.clientX, ev.clientY);
        const d = selectDraft;
        setSelectDraft(null);
        if (Math.abs(p.x - d.a.x) < 4 && Math.abs(p.y - d.a.y) < 4) return;
        const xMin = Math.min(d.a.x, p.x);
        const xMax = Math.max(d.a.x, p.x);
        const yMin = Math.min(d.a.y, p.y);
        const yMax = Math.max(d.a.y, p.y);
        const ids = objects
          .filter((o) => {
            const b = geometryBounds(o.geometry, imageSize);
            const tl = imageNormToStage({ x: b.xMin, y: b.yMin }, view, imageSize);
            const br = imageNormToStage({ x: b.xMax, y: b.yMax }, view, imageSize);
            return tl.x <= xMax && br.x >= xMin && tl.y <= yMax && br.y >= yMin;
          })
          .map((o) => o.id);
        props.onSelectObjects?.(ids);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectDraft, localPoint]);

    const isFreehand = freehand !== null;
    React.useEffect(() => {
      if (!isFreehand) return;
      const onMove = (ev: MouseEvent) => {
        const p = latestFreehand.current.localPoint(ev.clientX, ev.clientY);
        const norm = latestFreehand.current.toNorm(p);
        setFreehand((points) => (points ? [...points, norm] : points));
      };
      const onUp = () => {
        const latest = latestFreehand.current;
        const points = simplifyFreehand(latest.freehand ?? [], {
          width: naturalWidth,
          height: naturalHeight,
        });
        setFreehand(null);
        if (!latest.activeLabelId || points.length < (latest.tool === 'polygon' ? 3 : 2)) return;
        latest.onAddObject(
          latest.tool === 'polygon' ? { kind: 'polygon', points } : { kind: 'polyline', points },
        );
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
    }, [isFreehand, localPoint, toNorm, naturalWidth, naturalHeight]);

    const snapCandidates = React.useMemo(
      () => objects.flatMap((o) => geometryVertices(o.geometry)),
      [objects],
    );

    const onStageDown = (e: Konva.KonvaEventObject<MouseEvent>) => {
      const stage = e.target.getStage();
      if (!stage) return;
      if (e.evt.button === 1) {
        e.evt.preventDefault();
        const pos = stage.getPointerPosition();
        if (pos) setPanStart({ pointer: pos, view });
        return;
      }
      const shift = e.evt.shiftKey;
      if (shift && (tool === 'polygon' || tool === 'polyline')) {
        const pos = stage.getPointerPosition();
        if (!pos || !activeLabelId) return;
        setFreehand([toNorm(pos)]);
        return;
      }
      if (tool === 'box' && rectangleMethod === 'four-point') {
        if (!activeLabelId) return;
        const pos = stage.getPointerPosition();
        if (!pos) return;
        const next = [...fourPoints, toNorm(pos)];
        if (next.length < 4) {
          setFourPoints(next);
          return;
        }
        const xs = next.map((p) => p.x);
        const ys = next.map((p) => p.y);
        const box = {
          xMin: Math.min(...xs),
          yMin: Math.min(...ys),
          xMax: Math.max(...xs),
          yMax: Math.max(...ys),
        };
        setFourPoints([]);
        if (normalizedBoxFromCorners(box.xMin, box.yMin, box.xMax, box.yMax)) {
          props.onAddObject({ kind: 'box', box });
        }
        return;
      }
      if (dragTool || tool === 'point') {
        if (!activeLabelId) return;
        const pos = stage.getPointerPosition();
        if (!pos) return;
        if (tool === 'point') {
          props.onAddObject({ kind: 'point', point: toNorm(pos) });
          return;
        }
        setRectDraft({ a: pos, b: pos });
        return;
      }
      if (pathTool) {
        if (!activeLabelId) return;
        const pos = stage.getPointerPosition();
        if (!pos) return;
        // Double-click on the SAME spot finishes a path. Plain successive
        // clicks elsewhere add vertices (a browser dblclick fires even when the
        // pointer moved, so relying on the Stage dblclick event loses the path).
        const now = Date.now();
        const previous = lastPathClick.current;
        if (
          previous &&
          now - previous.at < 400 &&
          Math.hypot(pos.x - previous.x, pos.y - previous.y) < 8 &&
          path.length >= (tool === 'polygon' ? 3 : 2)
        ) {
          lastPathClick.current = null;
          finishPath();
          return;
        }
        lastPathClick.current = { x: pos.x, y: pos.y, at: now };
        const candidateStagePoints = snapCandidates.map(toStage);
        let p = toNorm(pos);
        const nearest = candidateStagePoints.reduce<{ index: number; dist: number }>(
          (best, candidate, index) => {
            const dist = Math.hypot(candidate.x - pos.x, candidate.y - pos.y);
            return dist < best.dist ? { index, dist } : best;
          },
          { index: -1, dist: Infinity },
        );
        if (nearest.index >= 0 && nearest.dist <= 10 && !e.evt.ctrlKey && !e.evt.metaKey) {
          p = { ...snapCandidates[nearest.index]! };
        }
        // Clicking the first vertex closes a polygon.
        if (tool === 'polygon' && path.length >= 3) {
          const first = path[0]!;
          if (Math.hypot((p.x - first.x) * pxW, (p.y - first.y) * pxH) < 10) {
            finishPath();
            return;
          }
        }
        setPath((current) => [...current, p]);
        return;
      }
      // select: deselect only on the bare stage/image.
      if (e.target === stage || e.target.name() === 'bg') {
        const pos = stage.getPointerPosition();
        if (pos && props.onSelectObjects) setSelectDraft({ a: pos, b: pos });
        props.onSelect(null);
      }
    };

    // Esc cancels an in-progress path or rubber-band.
    React.useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setPath([]);
          setRectDraft(null);
          setFourPoints([]);
        } else if (
          e.key === 'Enter' &&
          latestPath.current.path.length > 0 &&
          !(e.target instanceof HTMLInputElement)
        ) {
          // Otherwise Enter would also press whichever tool button has focus.
          e.preventDefault();
          latestPath.current.finishPath();
        }
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }, []);

    const ordered = React.useMemo(
      () => [...objects].sort((a, b) => a.zOrder - b.zOrder),
      [objects],
    );

    const draftRect = rectDraft
      ? {
          x: Math.min(rectDraft.a.x, rectDraft.b.x),
          y: Math.min(rectDraft.a.y, rectDraft.b.y),
          width: Math.abs(rectDraft.b.x - rectDraft.a.x),
          height: Math.abs(rectDraft.b.y - rectDraft.a.y),
        }
      : null;

    const pathPixels = path.map(toStage);

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full"
        style={{ cursor: tool === 'select' ? 'default' : 'crosshair' }}
      >
        {size.width > 0 && size.height > 0 && (
          <Stage
            width={size.width}
            height={size.height}
            onMouseDown={onStageDown}
            onMouseMove={(e) => setCursor(e.target.getStage()?.getPointerPosition() ?? null)}
            onMouseLeave={() => setCursor(null)}
            onWheel={(e) => {
              e.evt.preventDefault();
              const pos = e.target.getStage()?.getPointerPosition();
              if (pos) zoomAt(wheelZoomFactor(e.evt), pos);
            }}
          >
            <Layer>
              {img && (
                <KonvaImage
                  ref={imageRef}
                  image={img}
                  name="bg"
                  x={view.offsetX}
                  y={view.offsetY}
                  width={pxW}
                  height={pxH}
                />
              )}
            </Layer>
            <Layer>
              {ordered
                .filter((o) => o.visible && !o.outside)
                .map((obj) => (
                  <ObjectShape
                    key={obj.id}
                    object={obj}
                    size={{ width: naturalWidth, height: naturalHeight }}
                    stageSize={{ width: pxW, height: pxH }}
                    toStage={toStage}
                    toNorm={toNorm}
                    selected={obj.id === selectedId || selectedIds.includes(obj.id)}
                    editable={tool === 'select' && !obj.locked}
                    onSelect={(additive) => props.onSelect(obj.id, additive)}
                    onGeometry={(g) => props.onUpdateGeometry(obj.id, g)}
                    onVertex={(index, p) => props.onUpdateVertex(obj.id, index, p)}
                    onInsertVertex={(index, p) => props.onInsertVertex?.(obj.id, index, p)}
                    onDeleteVertex={(index) => props.onDeleteVertex?.(obj.id, index)}
                  />
                ))}
              {props.redactions.map((c) => {
                const center = toStage({ x: c.cx, y: c.cy });
                return (
                  <Circle
                    key={c.id}
                    x={center.x}
                    y={center.y}
                    radius={c.r * pxW}
                    stroke="#F5B942"
                    strokeWidth={1.5}
                    fill="rgba(17,21,26,0.45)"
                    listening={false}
                  />
                );
              })}
              {draftRect && (
                <Rect
                  {...draftRect}
                  stroke={props.activeColor ?? '#4DA3FF'}
                  strokeWidth={1.5}
                  dash={[6, 4]}
                  fill="rgba(77,163,255,0.12)"
                  listening={false}
                />
              )}
              {pathPixels.length > 0 && (
                <>
                  {pathPixels.map((p, i) => (
                    <Circle
                      key={`p${i}`}
                      x={p.x}
                      y={p.y}
                      radius={4}
                      fill="#F5F7FA"
                      stroke="#0B0D10"
                      strokeWidth={1}
                      listening={false}
                    />
                  ))}
                  {pathPixels.length > 1 && (
                    <Line
                      points={pathPixels.flatMap((p) => [p.x, p.y])}
                      stroke="#4DA3FF"
                      strokeWidth={1.5}
                      dash={[6, 4]}
                      closed={tool === 'polygon'}
                      listening={false}
                    />
                  )}
                </>
              )}
              {fourPoints.length > 0 && (
                <>
                  {fourPoints.map((p, i) => {
                    const sp = toStage(p);
                    return (
                      <Circle
                        key={`fp${i}`}
                        x={sp.x}
                        y={sp.y}
                        radius={4}
                        fill="#F5B942"
                        stroke="#0B0D10"
                        strokeWidth={1}
                        listening={false}
                      />
                    );
                  })}
                  <Text
                    x={8}
                    y={8}
                    text={`4-point rectangle: ${fourPoints.length}/4 corners`}
                    fontFamily={CANVAS_FONT}
                    fontSize={12}
                    fill="#F5B942"
                    listening={false}
                  />
                </>
              )}
              {selectDraft && (
                <Rect
                  x={Math.min(selectDraft.a.x, selectDraft.b.x)}
                  y={Math.min(selectDraft.a.y, selectDraft.b.y)}
                  width={Math.abs(selectDraft.b.x - selectDraft.a.x)}
                  height={Math.abs(selectDraft.b.y - selectDraft.a.y)}
                  stroke="#4DA3FF"
                  strokeWidth={1}
                  dash={[4, 3]}
                  fill="rgba(77,163,255,0.08)"
                  listening={false}
                />
              )}
              {freehand && freehand.length > 1 && (
                <Line
                  points={freehand.map(toStage).flatMap((p) => [p.x, p.y])}
                  stroke="#4DA3FF"
                  strokeWidth={1.5}
                  dash={[6, 4]}
                  closed={tool === 'polygon'}
                  listening={false}
                />
              )}
              {cursor && tool !== 'select' && (
                <>
                  <Line
                    points={[cursor.x, 0, cursor.x, size.height]}
                    stroke="#F04438"
                    strokeWidth={1}
                    opacity={0.5}
                    listening={false}
                  />
                  <Line
                    points={[0, cursor.y, size.width, cursor.y]}
                    stroke="#F04438"
                    strokeWidth={1}
                    opacity={0.5}
                    listening={false}
                  />
                </>
              )}
              {draftRect && (
                <Text
                  x={draftRect.x}
                  y={Math.max(0, draftRect.y - 20)}
                  text={`${Math.round(draftRect.width / view.scale)} × ${Math.round(draftRect.height / view.scale)} px`}
                  fontSize={11}
                  fontFamily="monospace"
                  fill="#F5F7FA"
                  listening={false}
                />
              )}
            </Layer>
          </Stage>
        )}
      </div>
    );
  },
);

interface ShapeProps {
  object: CanvasObject;
  size: { width: number; height: number };
  /** Rendered image size in stage pixels (normalized × stageSize). */
  stageSize: { width: number; height: number };
  toStage: (p: NormPoint) => PixelPoint;
  toNorm: (p: PixelPoint) => NormPoint;
  selected: boolean;
  editable: boolean;
  onSelect: (additive: boolean) => void;
  onGeometry: (g: Geometry) => void;
  onVertex: (index: number, p: NormPoint) => void;
  onInsertVertex?: (index: number, p: NormPoint) => void;
  onDeleteVertex?: (index: number) => void;
}

/** Render one object and its edit handles. */
function ObjectShape(props: ShapeProps) {
  const {
    object,
    size,
    stageSize,
    toStage,
    toNorm,
    selected,
    editable,
    onSelect,
    onGeometry,
    onVertex,
    onInsertVertex,
    onDeleteVertex,
  } = props;
  const shapeRef = React.useRef<Konva.Shape>(null);
  const trRef = React.useRef<Konva.Transformer>(null);
  const color = object.color;
  const strokeWidth = selected ? 2.5 : 1.5;
  const dash = object.occluded ? [6, 4] : undefined;
  const fill = `${color}1A`;
  const common = {
    name: 'object',
    stroke: color,
    strokeWidth,
    dash,
    fill,
    draggable: editable,
    onClick: (e: Konva.KonvaEventObject<MouseEvent>) => onSelect(e.evt.shiftKey),
    onTap: () => onSelect(false),
    listening: editable,
    hitStrokeWidth: 12,
  };

  React.useEffect(() => {
    if (
      selected &&
      editable &&
      trRef.current &&
      shapeRef.current &&
      supportsTransformer(object.geometry)
    ) {
      trRef.current.nodes([shapeRef.current]);
      trRef.current.getLayer()?.batchDraw();
    }
  }, [selected, editable, object.geometry]);

  const g = object.geometry;
  const bounds = geometryBounds(g, size);
  const origin = toStage({ x: bounds.xMin, y: bounds.yMin });
  const labelText = `${object.labelName}${object.occluded ? ' (occluded)' : ''}`;

  /**
   * Hand the moved/transformed node back to React: read what the gesture did,
   * then restore the node's own position, scale and rotation. Without the reset
   * a result React sees as unchanged (e.g. clamped at the edge) would leave the
   * shape drawn somewhere other than where it is stored.
   */
  const settle = (node: Konva.Node, at: PixelPoint, angle = 0) => {
    const result = {
      dx: node.x() - at.x,
      dy: node.y() - at.y,
      scaleX: Math.abs(node.scaleX()),
      scaleY: Math.abs(node.scaleY()),
      angle: ((node.rotation() % 360) + 360) % 360,
      point: node.getTransform().copy(),
    };
    node.position(at);
    node.scale({ x: 1, y: 1 });
    node.rotation(angle);
    return result;
  };
  const handleDragEnd = (e: Konva.KonvaEventObject<DragEvent>, at: PixelPoint, angle = 0) => {
    const { dx, dy } = settle(e.target, at, angle);
    onGeometry(offsetGeometry(g, dx / stageSize.width, dy / stageSize.height));
  };

  let shape: React.ReactNode = null;
  if (g.kind === 'box') {
    shape = (
      <Rect
        {...common}
        ref={shapeRef as React.Ref<Konva.Rect>}
        x={origin.x}
        y={origin.y}
        width={(g.box.xMax - g.box.xMin) * stageSize.width}
        height={(g.box.yMax - g.box.yMin) * stageSize.height}
        cornerRadius={2}
        onDragEnd={(e) => handleDragEnd(e, origin)}
        onTransformEnd={(e) => {
          const t = settle(e.target, origin);
          const xMin = g.box.xMin + t.dx / stageSize.width;
          const yMin = g.box.yMin + t.dy / stageSize.height;
          onGeometry({
            kind: 'box',
            box: {
              xMin: clamp01(xMin),
              yMin: clamp01(yMin),
              xMax: clamp01(xMin + (g.box.xMax - g.box.xMin) * t.scaleX),
              yMax: clamp01(yMin + (g.box.yMax - g.box.yMin) * t.scaleY),
            },
          });
        }}
      />
    );
  } else if (g.kind === 'rotated_box') {
    const cx = toStage({ x: g.cx, y: g.cy });
    shape = (
      <Rect
        {...common}
        ref={shapeRef as React.Ref<Konva.Rect>}
        x={cx.x}
        y={cx.y}
        offsetX={(g.w * stageSize.width) / 2}
        offsetY={(g.h * stageSize.height) / 2}
        width={g.w * stageSize.width}
        height={g.h * stageSize.height}
        rotation={g.angle}
        onDragEnd={(e) => handleDragEnd(e, cx, g.angle)}
        onTransformEnd={(e) => {
          const t = settle(e.target, cx, g.angle);
          onGeometry({
            ...g,
            cx: g.cx + t.dx / stageSize.width,
            cy: g.cy + t.dy / stageSize.height,
            w: Math.max(0.002, g.w * t.scaleX),
            h: Math.max(0.002, g.h * t.scaleY),
            angle: t.angle,
          });
        }}
      />
    );
  } else if (g.kind === 'ellipse') {
    const c = toStage({ x: g.cx, y: g.cy });
    shape = (
      <Ellipse
        {...common}
        ref={shapeRef as React.Ref<Konva.Ellipse>}
        x={c.x}
        y={c.y}
        radiusX={g.rx * stageSize.width}
        radiusY={g.ry * stageSize.height}
        rotation={g.angle}
        onDragEnd={(e) => handleDragEnd(e, c, g.angle)}
        onTransformEnd={(e) => {
          const t = settle(e.target, c, g.angle);
          onGeometry({
            ...g,
            cx: g.cx + t.dx / stageSize.width,
            cy: g.cy + t.dy / stageSize.height,
            rx: Math.max(0.002, g.rx * t.scaleX),
            ry: Math.max(0.002, g.ry * t.scaleY),
            angle: t.angle,
          });
        }}
      />
    );
  } else if (g.kind === 'polygon' || g.kind === 'polyline') {
    const pts = g.points.map(toStage);
    shape = (
      <Line
        {...common}
        ref={shapeRef as React.Ref<Konva.Line>}
        points={pts.flatMap((p) => [p.x, p.y])}
        closed={g.kind === 'polygon'}
        fill={g.kind === 'polygon' ? fill : undefined}
        onDblClick={(e) => {
          e.cancelBubble = true;
          const pos = e.target.getStage()?.getPointerPosition();
          if (!pos || !onInsertVertex) return;
          const p = toNorm(pos);
          let bestIndex = 0;
          let bestDistance = Infinity;
          const count = g.kind === 'polygon' ? g.points.length : g.points.length - 1;
          for (let i = 0; i < count; i += 1) {
            const d = distanceToSegmentPx(
              p,
              g.points[i]!,
              g.points[(i + 1) % g.points.length]!,
              size,
            );
            if (d < bestDistance) {
              bestDistance = d;
              bestIndex = i;
            }
          }
          onInsertVertex(bestIndex + 1, p);
        }}
        onDragEnd={(e) => handleDragEnd(e, { x: 0, y: 0 })}
        onTransformEnd={(e) => {
          const { point } = settle(e.target, { x: 0, y: 0 });
          onGeometry({ ...g, points: pts.map((p) => toNorm(point.point(p))) });
        }}
      />
    );
  } else if (g.kind === 'point' || g.kind === 'points') {
    const pts = g.kind === 'point' ? [g.point] : g.points;
    shape = (
      <>
        {pts.map((p, i) => {
          const sp = toStage(p);
          return (
            <Circle
              key={i}
              {...common}
              ref={i === 0 ? (shapeRef as React.Ref<Konva.Circle>) : undefined}
              x={sp.x}
              y={sp.y}
              radius={selected ? 7 : 5}
              onDragEnd={(e) => {
                const { dx, dy } = settle(e.target, sp);
                const moved = toNorm({ x: sp.x + dx, y: sp.y + dy });
                if (g.kind === 'point') onGeometry({ kind: 'point', point: moved });
                else onVertex(i, moved);
              }}
            />
          );
        })}
      </>
    );
  } else if (g.kind === 'cuboid') {
    shape = (
      <Group
        draggable={editable}
        listening={editable}
        onDragEnd={(e) => handleDragEnd(e, { x: 0, y: 0 })}
      >
        {/* Invisible faces, so the cuboid can be picked up anywhere inside it. */}
        {[g.points.slice(0, 4), g.points.slice(4, 8)].map((face, i) => (
          <Line
            key={`face-${i}`}
            points={face.flatMap((p) => [toStage(p).x, toStage(p).y])}
            closed
            fill="transparent"
            listening={editable}
            onClick={common.onClick}
            onTap={common.onTap}
          />
        ))}
        {CUBOID_EDGES.map(([a, b], i) => {
          const pa = toStage(g.points[a]!);
          const pb = toStage(g.points[b]!);
          return (
            <Line
              key={i}
              points={[pa.x, pa.y, pb.x, pb.y]}
              stroke={color}
              strokeWidth={strokeWidth}
              dash={dash}
              listening={editable}
              onClick={common.onClick}
              onTap={common.onTap}
              hitStrokeWidth={12}
            />
          );
        })}
      </Group>
    );
  }

  const vertexKinds =
    g.kind === 'polygon' || g.kind === 'polyline' || g.kind === 'points' || g.kind === 'cuboid';
  const vertices = vertexKinds ? g.points : null;

  return (
    <>
      {shape}
      <Label x={origin.x} y={Math.max(0, origin.y - 18)} listening={false}>
        <Tag fill="rgba(5,8,12,0.88)" cornerRadius={2} />
        <Text
          text={labelText}
          fontFamily={CANVAS_FONT}
          fontSize={11}
          fontStyle="600"
          fill={color}
          padding={3}
        />
      </Label>
      {selected && editable && supportsTransformer(g) && (
        <Transformer
          ref={trRef}
          rotateEnabled={g.kind === 'rotated_box' || g.kind === 'ellipse'}
          keepRatio={false}
          flipEnabled={false}
          borderStroke={color}
          anchorStroke={HANDLE_RING}
          anchorFill={HANDLE_FILL}
          anchorSize={8}
          anchorCornerRadius={2}
          boundBoxFunc={(oldBox, newBox) =>
            newBox.width < 6 || newBox.height < 6 ? oldBox : newBox
          }
        />
      )}
      {selected && editable && vertices && (
        <>
          {vertices.map((p, i) => {
            const sp = toStage(p);
            return (
              <Circle
                key={`v${i}`}
                x={sp.x}
                y={sp.y}
                radius={5}
                fill="#F5F7FA"
                stroke="#0B0D10"
                strokeWidth={1}
                draggable
                onDragEnd={(e) => {
                  const { dx, dy } = settle(e.target, sp);
                  onVertex(i, toNorm({ x: sp.x + dx, y: sp.y + dy }));
                }}
                onContextMenu={(e) => {
                  e.evt.preventDefault();
                  e.cancelBubble = true;
                  onDeleteVertex?.(i);
                }}
              />
            );
          })}
        </>
      )}
      {selected && editable && g.kind === 'rotated_box' && (
        <Text
          x={origin.x}
          y={Math.max(0, origin.y - 34)}
          text={`${Math.round(g.angle)}°`}
          fontSize={11}
          fill={color}
          listening={false}
        />
      )}
    </>
  );
}

function supportsTransformer(g: Geometry): boolean {
  return (
    g.kind === 'box' ||
    g.kind === 'rotated_box' ||
    g.kind === 'ellipse' ||
    g.kind === 'polygon' ||
    g.kind === 'polyline'
  );
}
