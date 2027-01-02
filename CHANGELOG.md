# Changelog

All notable changes to DeshiA are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Zoom and pan in Components mode**, with the same buttons and wheel as Objects.
- **Keyboard shortcuts**: A/D previous/next, Ctrl/Cmd+S save, Ctrl/Cmd+Enter submit,
  1–9 draw a component, +/−/F zoom, [ and ] hide a side panel. See the manual.
- The dashboard list shows photo previews, and a click anywhere on a row opens it.
- Redesigned screens: more room for the photo, Statistics split into four tabs with
  the key numbers first, a compact schema outline, and readable light-mode colors.
- **Folders** can be changed in Settings after they move. Photos are matched by
  content, a wrong folder is refused, and the dashboard says when one is missing.
- **Restore a backup** on the start screen checks a snapshot, keeps a copy of the
  current data, then replaces it.
- **Export all again** on the dashboard rewrites the files of every annotated
  image, with progress and a stop button.
- **Video export**: Submit writes CVAT for video 1.1 XML and a native project.
- The dashboard's image list can be searched and filtered by status.

### Fixed

- An image saved in a second window while it is being exported is no longer marked
  finished with out-of-date files.
- Closing the "Recover unsaved work?" window restores the work instead of letting
  the next edit replace it.
- Statistics no longer reports errors for correct exports of rotated photos, or
  missing files for images submitted in Objects mode.
- Importing Pascal VOC no longer moves the left and top edges by one pixel.
- Objects: choosing a label and then its tool no longer switches the tool off.
- Changing a component's visibility also applies to the boxes already drawn for
  it, so parts marked not visible stay out of the export.
- Objects drawn at the same moment in two windows no longer share an id, which
  made the second save fail; the dashboard always shows the last save.
- HEIC photos that cannot be decoded are reported on scan instead of failing at
  submit.
- Submitting an image twice within one second no longer confuses which export is
  the latest.
- Node.js 22 or newer is required, as the SQLite package already did.
- A missing output folder is reported instead of being created again silently.
- Videos imported without ffmpeg get their size on the next rescan after it is
  installed.
- **Database upgrades**: a failed upgrade is reported instead of ignored, and
  databases that already had the duplicate-photo table upgrade normally.
- **Datasets**: editing an exported image reopens it until it is submitted again;
  photos changed after import are not exported; moved photos are found on rescan;
  an output folder in use cannot be given to a second workspace; switching export
  mode keeps the shared `classes.txt`.
- **Backups** are complete copies even while saving, with safe restore steps.
- **Security**: the server listens on this computer only. In multi-user mode every
  workspace page needs a session and only admins delete workspaces. Next.js 15,
  React 19, Sharp, Drizzle, Zod and Playwright updated for security fixes.
- **Desktop**: a rebuilt app with the same version runs its new server, and the
  Windows build finds its bundled Node.
- **Video**: late frames of fixed-rate MP4/MOV files open without decoding the
  whole video first.
- **Saving**: drafts save strictly one after another, edits are flushed when you
  leave an image by any route, and a failed save shows its reason and keeps you
  on the image. Crash recovery compares content, so it is offered only when work
  would otherwise be lost; Restore and Reset can be undone.
- **Video**: videos are imported again (they were scanned, then silently
  dropped), and frames decode with current ffmpeg releases.
- **Exports**: photos with an EXIF rotation export upright with matching
  coordinates; the CVAT archive contains the redacted image, never the original;
  Objects exports have their own YOLO `classes.txt`; Submit exports the layer
  you are working in and says what is left out.
- **Imports**: CVAT 1.1 files, archived labels and typed attributes import
  correctly, and skipped objects are counted.
- **Canvas**: dragging, resizing and rotating keep a shape's true position, also
  at the image edge; the image is fitted beside the tool rail; Delete removes the
  whole unlocked selection in one undo step.
- **Schema editor**: edits are stored before every action, duplicate attribute
  keys are rejected, and built-in schemas can be selected.
- **Appearance**: tinted backgrounds and button text colors render again, the
  chosen theme is remembered, label and object names are readable, and light mode
  no longer hides progress bars and the active tab.
- Initialized per-label visibility/lock state before the canvas derives its
  objects, removing a runtime error when switching to the Objects editor.
- Path drawing no longer loses vertices when successive clicks trigger the
  browser's dblclick event; double-click-to-finish now requires the same spot.
- Migrated built-in labels allow every geometry kind in the Objects editor, and
  the tool rail shows readable shape names instead of icon-only buttons.

### Added — full CVAT-style toolset (single-user, DeshiA branding)

- **Objects editor** alongside the original component workflow: many independent
  schema-labelled objects per frame with eight geometry kinds (rectangle,
  rotated box, ellipse, polygon, polyline, point, points, 8-corner cuboid),
  attributes, occlusion, z-order, visibility/lock, tracks and per-frame video.
- **Recursive schema system persisted in SQLite** with draft/published versions,
  SQLite triggers enforcing immutability, a local schema editor, JSON import/export
  and a migration from the legacy flat schema.
- **CVAT-style canvas tools**: 2-point and 4-point rectangles, vertex
  insert/delete, snapping, freehand, crosshair, live dimensions, marquee and
  keyboard multi-select, clipboard, wheel zoom, pan, fit, four z-order moves and
  bounded undo/redo.
- **Video & tracks**: source scanning for MP4/MOV/AVI/MKV/WEBM, optional ffprobe
  metadata, ffmpeg frame decoding with a bounded cache, timeline with keyframe
  markers, read-time interpolation, keyframe promotion and track management.
- **Exporters/importers**: CVAT 1.1 XML + stored ZIP, dataset-level aggregate
  COCO, native lossless project, explicit loss reports, YOLO/COCO/VOC/CVAT/native
  importers and label-driven export redaction.
- **Reliability**: revision history with audited restore, IndexedDB crash drafts
  with explicit Restore/Discard, optimistic-concurrency conflict resolution,
  focus-trapped dialogs and an in-app manual.
- **Local analytics** for generalized objects with Markdown report, and a
  workspace snapshot backup with SHA-256 manifest.
- **Optional multi-user layer** behind `DESHIA_MULTIUSER=1`: sign-in, roles and
  an admin user screen; off by default so the normal path stays single-user.
- **Open-source project files**: full build guide, reusable agent skill, issue
  and PR templates, dependabot, code of conduct and repository metadata.

### Added

- **Schema-driven annotation engine** (`src/core/annotation`) — resolves any
  `AnnotationSchema` (Dataset → Class → View → Component → Visibility → Box
  rule) with zero hardcoded ontology.
- **Built-in Rickshaw / E-Rickshaw schema** (`src/schemas/rickshaw.ts`) as the
  first dataset, including domain rules (Chain is a separate box; the rear
  round part is _Rear Drive Assembly_, not a motor; E-Rickshaw pedal optional).
- **Deterministic bounding-box color palette** (`src/core/annotation/palette.ts`)
  — perceptually separated, color-blind-aware, assigned by component key so
  distinct components in one image never share a color and colors stay stable.
- **SQLite persistence via Drizzle** (`src/db`) — Workspace, Image, Annotation,
  BoundingBox, append-only `annotation_events`, and ExportJob, all behind
  repositories.
- **Recursive source scanner** (`src/core/scanner`) — checksum-based duplicate
  detection, Sharp metadata, supported/unsupported classification.
- **Crash recovery** (`src/core/recovery`) — detect and resume the next image
  from persisted drafts + the append-only event trail.
- **Multi-format exporter + strict submission transaction**
  (`src/core/exporter`) — every submission writes **Pascal VOC XML, COCO JSON,
  and YOLO TXT** side by side plus a dataset-level `classes.txt`, copies the
  clean RAW and ANNOTATED images, and renders a box-annotated `VISUALIZATIONS`
  preview: persist → generate labels → copy RAW → copy clean ANNOTATED + write
  labels → verify files on disk → only then mark `ANNOTATED`.
- **Face-privacy mosaic redaction** (`src/core/annotation/redaction.ts`,
  `src/core/exporter/redaction-render.ts`) — a resizable circular tool that
  pixelates human faces with a hard, irreversible mosaic baked into every
  exported copy (RAW, ANNOTATED, visualizations); source images are never
  modified and redactions survive class/view changes.
- **Dataset navigation** — dataset-order Previous / Next paging plus one-click
  resume of the next pending image.
- **Workspace management** — rename and delete workspaces from the welcome
  screen; delete is DB-only, leaving source images and existing output on disk.
- **Output inventory** — a read-only scan of what exists on disk, broken down by
  class and view, surfaced on the dashboard.
- **Application services** (`src/app/actions`, `src/app/api`) — server actions
  for create-workspace, scan-and-import, save-draft, submit, and skip; a scoped
  byte-serving image route.
- **UI** (`src/features`, `src/components`) — welcome/workspace creation,
  dashboard with progress + image inventory, three-zone annotation workbench
  (Konva canvas, class/view selectors, per-component visibility + draw-arm, live
  validation, autosave), and a read-only settings/schema view. Dark-first,
  CV-workstation design system driven entirely by CSS variables.
- **Docs & contributor context** — `.claude/CLAUDE.md`, subsystem skills,
  `AGENTS.md`, `CONTRIBUTING.md`, and `docs/`.

### Changed

- Face redaction now applies a hard, irreversible **mosaic** instead of a
  Gaussian blur — a blur could leave faces recognizable, whereas averaging each
  region down to a few blocks destroys the detail for good.
- Canvas selection resize handles are now high-contrast red with a light ring so
  they stay visible over bright image regions (an annotator-only affordance,
  never exported); box borders keep their semantic component color.

### Tests

- Vitest unit suites for scanner, checksum, schema/annotation validation, bbox
  math, palette assignment, filename generation, VOC / COCO / YOLO + label-map
  output, visualization layout, and redaction geometry + mosaic pixelation.
- Playwright end-to-end spec for the full loop (create → scan → annotate with
  distinct colors → save/resume → submit → verify output on disk).

[Unreleased]: https://github.com/0mehedihasan/deshia/commits/main
