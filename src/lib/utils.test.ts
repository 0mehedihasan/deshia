import { describe, expect, it } from 'vitest';
import { cn } from './utils';

describe('cn', () => {
  it('keeps a text color next to a custom text size', () => {
    expect(cn('text-primary-fg', 'text-body')).toBe('text-primary-fg text-body');
    expect(cn('text-meta', 'text-body')).toBe('text-body');
  });
});
