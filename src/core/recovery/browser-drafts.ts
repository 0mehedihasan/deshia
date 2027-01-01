import type { AnnotationDraft } from '@/stores/annotation';

/**
 * Browser-local crash drafts. Edits are written to IndexedDB before they reach
 * the server and removed once a save lands, so a leftover draft means work was
 * lost; the workbench then offers an explicit Restore/Discard choice. This is a
 * browser-only convenience layer — the authoritative copy remains the
 * append-only SQLite audit trail.
 */

const DB_NAME = 'deshia-annotation-drafts';
const STORE = 'drafts';
const VERSION = 1;

interface StoredDraft {
  key: string;
  savedAt: number;
  draft: AnnotationDraft;
}

/** One draft per image or video; the suffix keeps drafts from older builds readable. */
function keyFor(imageId: string): string {
  return `${imageId}:0`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open draft store.'));
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Draft store request failed.'));
  });
}

export async function saveBrowserDraft(draft: AnnotationDraft): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const record: StoredDraft = {
      key: keyFor(draft.imageId),
      savedAt: Date.now(),
      draft: JSON.parse(JSON.stringify(draft)) as AnnotationDraft,
    };
    await requestToPromise(tx.objectStore(STORE).put(record));
  } finally {
    db.close();
  }
}

export async function loadBrowserDraft(
  imageId: string,
): Promise<{ draft: AnnotationDraft; savedAt: number } | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readonly');
    const record = await requestToPromise(
      tx.objectStore(STORE).get(keyFor(imageId)) as IDBRequest<StoredDraft | undefined>,
    );
    return record ? { draft: record.draft, savedAt: record.savedAt } : null;
  } finally {
    db.close();
  }
}

export async function deleteBrowserDraft(imageId: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readwrite');
    await requestToPromise(tx.objectStore(STORE).delete(keyFor(imageId)));
  } finally {
    db.close();
  }
}

/** The annotated content only: the server reissues box ids, timestamps and order. */
function content(draft: AnnotationDraft): string {
  return JSON.stringify([
    draft.classKey,
    draft.viewKey,
    Object.entries(draft.componentVisibility).sort(([a], [b]) => a.localeCompare(b)),
    draft.boxes
      .map((b) =>
        JSON.stringify([b.componentKey, b.visibility, b.vehicleInstanceId ?? null, b.box]),
      )
      .sort(),
    draft.objects
      .map(({ createdAt: _created, updatedAt: _updated, ...o }) =>
        JSON.stringify(o, (_key, value: unknown) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
            : value,
        ),
      )
      .sort(),
    draft.redactions,
  ]);
}

/** True when a stored draft holds different work than the server state. */
export function draftDiffers(stored: AnnotationDraft, persisted: AnnotationDraft): boolean {
  return content(stored) !== content(persisted);
}
