import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Without this, our custom sizes look like colors to tailwind-merge, so a class
// list with `text-primary-fg text-body` silently loses its text color.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'meta',
            'meta-lg',
            'body',
            'body-lg',
            'section',
            'section-lg',
            'title',
            'title-lg',
          ],
        },
      ],
    },
  },
});

/** Merge conditional class names and de-duplicate Tailwind utilities. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Format a byte count as a human-readable string (e.g. "4.8 MB"). */
export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

/** Format a percentage from a ratio (0..1) with one decimal, e.g. "43.4%". */
export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) return '0%';
  return `${(ratio * 100).toFixed(1)}%`;
}

/** Clamp a number into an inclusive range. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** "Name v2", without repeating a version the name already ends with. */
export function withVersion(name: string, version: number): string {
  return name.endsWith(` v${version}`) ? name : `${name} v${version}`;
}
