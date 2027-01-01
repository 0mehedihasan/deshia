/** Konva draws text on a canvas, so it needs the app font by its real family name. */
export const CANVAS_FONT =
  typeof document === 'undefined' ? 'sans-serif' : getComputedStyle(document.body).fontFamily;
