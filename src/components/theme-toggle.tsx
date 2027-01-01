'use client';

import * as React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import type { Theme } from '@/types/domain';
import { THEME_KEY, THEMES } from '@/lib/theme';
import { cn } from '@/lib/utils';

/**
 * Theme control. Dark is the default; the `.light` class on <html> flips the
 * token set (see globals.css). "System" follows the OS preference. The choice is
 * remembered per device and applied before first paint by the layout's script.
 */

const ICON: Record<Theme, React.ReactNode> = {
  dark: <Moon size={15} />,
  light: <Sun size={15} />,
  system: <Monitor size={15} />,
};

export function ThemeToggle() {
  // Null until the saved choice is read: the server cannot know it.
  const [theme, setTheme] = React.useState<Theme | null>(null);

  React.useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(THEME_KEY);
    } catch {
      // Storage can be blocked; the default theme still works.
    }
    setTheme(THEMES.find((t) => t === saved) ?? 'dark');
  }, []);

  React.useEffect(() => {
    if (!theme) return;
    const prefersLight = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () =>
      document.documentElement.classList.toggle(
        'light',
        theme === 'light' || (theme === 'system' && prefersLight.matches),
      );
    apply();
    prefersLight.addEventListener('change', apply);
    return () => prefersLight.removeEventListener('change', apply);
  }, [theme]);

  const shown = theme ?? 'dark';
  const cycle = () => {
    const next = THEMES[(THEMES.indexOf(shown) + 1) % THEMES.length]!;
    setTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // See above: the choice then lasts until the window closes.
    }
  };

  return (
    <button
      type="button"
      onClick={cycle}
      title={`Theme: ${shown} (click to change)`}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded border border-border-strong bg-elevated px-2.5',
        'text-meta-lg capitalize text-text-secondary transition-colors hover:border-primary hover:text-text',
      )}
    >
      {ICON[shown]}
      <span className="font-medium">{shown}</span>
    </button>
  );
}
