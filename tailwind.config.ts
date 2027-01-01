import type { Config } from 'tailwindcss';

/**
 * DeshiA design system.
 *
 * All colors are CSS variables (see src/app/globals.css) so the dark/light
 * themes stay in one place and no hex values are scattered across components.
 * The semantic annotation palette lives in src/core/annotation/palette.ts and
 * is intentionally NOT expressed here — annotation box colors are assigned
 * deterministically at runtime, not via utility classes.
 */
// Plain `var()` normally; mixed only for opacity modifiers such as `bg-error/10`,
// which Tailwind cannot apply to a hex-valued CSS variable by itself.
const token = (name: string) =>
  (({ opacityValue }: { opacityValue?: string }) =>
    opacityValue === undefined || opacityValue.startsWith('var(')
      ? `var(${name})`
      : `color-mix(in srgb, var(${name}) calc(${opacityValue} * 100%), transparent)`) as unknown as string;

const config: Config = {
  darkMode: ['class'],
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: token('--bg'),
        surface: token('--surface'),
        elevated: token('--elevated'),
        border: token('--border'),
        'border-strong': token('--border-strong'),
        text: token('--text'),
        'text-secondary': token('--text-secondary'),
        muted: token('--muted'),
        primary: {
          DEFAULT: token('--primary'),
          hover: token('--primary-hover'),
          fg: token('--primary-fg'),
        },
        success: token('--success'),
        warning: token('--warning'),
        error: token('--error'),
        ring: token('--ring'),
      },
      borderRadius: {
        sm: '6px',
        DEFAULT: '8px',
        md: '8px',
        lg: '10px',
        xl: '12px',
        '2xl': '16px',
      },
      fontFamily: {
        sans: ['var(--font-geist-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-geist-mono)', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        meta: ['12px', { lineHeight: '16px' }],
        'meta-lg': ['13px', { lineHeight: '18px' }],
        body: ['14px', { lineHeight: '20px' }],
        'body-lg': ['15px', { lineHeight: '22px' }],
        section: ['18px', { lineHeight: '24px' }],
        'section-lg': ['22px', { lineHeight: '28px' }],
        title: ['28px', { lineHeight: '34px', letterSpacing: '-0.02em' }],
        'title-lg': ['32px', { lineHeight: '38px', letterSpacing: '-0.02em' }],
      },
      spacing: {
        '4.5': '18px',
      },
      transitionDuration: {
        DEFAULT: '180ms',
      },
      keyframes: {
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'slide-up': {
          from: { opacity: '0', transform: 'translateY(6px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 200ms ease-out',
        'slide-up': 'slide-up 200ms ease-out',
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
};

export default config;
