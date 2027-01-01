import type { Theme } from '@/types/domain';

export const THEMES: Theme[] = ['dark', 'light', 'system'];
export const THEME_KEY = 'deshia-theme';

/** Runs before first paint, so a saved light theme never flashes dark. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('${THEME_KEY}');if(t==='light'||(t==='system'&&matchMedia('(prefers-color-scheme: light)').matches))document.documentElement.classList.add('light')}catch(e){}`;
