'use client';

import * as React from 'react';
import { saveDraftAction, type DraftPayload } from '@/app/actions/annotation';
import { deleteBrowserDraft, saveBrowserDraft } from '@/core/recovery/browser-drafts';
import { useAnnotationStore, type AnnotationDraft } from '@/stores/annotation';
import type { AnnotationState } from '@/types/domain';

/**
 * The last version of each image this window stored, with its server revision.
 * Back/forward navigation can present an older server snapshot from the router
 * cache; opening that one would look like lost work and then cause a conflict.
 */
const lastStored = new Map<string, { draft: AnnotationDraft; revision: number }>();

export function rememberStored(draft: AnnotationDraft, revision: number): void {
  lastStored.set(draft.imageId, { draft, revision });
}

/** What this window stored for an image, if newer than the given server revision. */
export function newerStored(imageId: string, serverRevision: number): AnnotationDraft | null {
  const stored = lastStored.get(imageId);
  return stored && stored.revision > serverRevision ? stored.draft : null;
}

/**
 * Turn a thrown action error into an annotator-facing message. A dead local
 * backend makes a server action's POST reject with a WebKit/Chromium network
 * error ("Load failed" / "Failed to fetch" / "NetworkError").
 */
export function describeActionError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/load failed|failed to fetch|networkerror|network error/i.test(msg)) {
    return 'Lost connection to the local DeshiA server — your draft is kept here. Please retry; if it persists, restart the app.';
  }
  return msg || fallback;
}

/**
 * Autosave for the working draft. Saves run strictly one after another so each
 * carries the revision returned by the one before it, and every edit is also
 * kept in the browser until the server has it.
 */
export function useDraftSaving(workspaceId: string, onConflict: (state: AnnotationState) => void) {
  const queue = React.useRef<Promise<unknown>>(Promise.resolve());
  const conflictRef = React.useRef(onConflict);
  React.useEffect(() => {
    conflictRef.current = onConflict;
  });

  const payloadFor = React.useCallback(
    (draft: AnnotationDraft): DraftPayload => ({
      imageId: draft.imageId,
      workspaceId,
      classKey: draft.classKey,
      viewKey: draft.viewKey,
      componentVisibility: draft.componentVisibility,
      boxes: draft.boxes.map((b) => ({
        componentKey: b.componentKey,
        box: b.box,
        visibility: b.visibility,
        vehicleInstanceId: b.vehicleInstanceId ?? null,
      })),
      objects: draft.objects,
      redactions: draft.redactions,
      expectedRevision: lastStored.get(draft.imageId)?.revision ?? 0,
    }),
    [workspaceId],
  );

  /** Record that the server holds `draft`, unless it has been edited since. */
  const markStored = React.useCallback((draft: AnnotationDraft, revision: number) => {
    rememberStored(draft, revision);
    const store = useAnnotationStore.getState();
    const editedSince = store.draft?.imageId === draft.imageId && store.draft !== draft;
    if (editedSince) return;
    if (store.draft === draft) store.markSaved();
    void deleteBrowserDraft(draft.imageId).catch(() => undefined);
  }, []);

  /** Run work that writes the annotation after every save already under way. */
  const enqueue = React.useCallback(<T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.current.then(work);
    queue.current = result.catch(() => undefined);
    return result;
  }, []);

  /** Store pending edits now. Resolves to false when the server does not have them. */
  const save = React.useCallback((): Promise<boolean> => {
    const { draft, autosave, markSaving } = useAnnotationStore.getState();
    if (!draft || (autosave !== 'dirty' && autosave !== 'error')) {
      return enqueue(async () => useAnnotationStore.getState().autosave !== 'error');
    }
    markSaving();
    return enqueue(async () => {
      const fail = (message: string) => {
        const store = useAnnotationStore.getState();
        if (store.draft?.imageId === draft.imageId) store.markError(message);
        return false;
      };
      try {
        const res = await saveDraftAction(payloadFor(draft));
        if (res.ok) {
          markStored(draft, res.revision);
          return true;
        }
        const onScreen = useAnnotationStore.getState().draft?.imageId === draft.imageId;
        if (res.conflict && res.state && onScreen) conflictRef.current(res.state);
        return fail(res.error);
      } catch (err) {
        return fail(describeActionError(err, 'Save failed unexpectedly.'));
      }
    });
  }, [enqueue, markStored, payloadFor]);

  const draft = useAnnotationStore((s) => s.draft);
  const autosave = useAnnotationStore((s) => s.autosave);
  React.useEffect(() => {
    if (!draft || autosave !== 'dirty') return;
    void saveBrowserDraft(draft).catch(() => undefined);
    const handle = setTimeout(() => void save(), 800);
    return () => clearTimeout(handle);
  }, [draft, autosave, save]);

  return { save, enqueue, payloadFor, markStored };
}
