import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: {
          DEFAULT: '#1B2A4A',
          light: '#2A3F6E',
          dark: '#111C33',
        },
        amberB2B: {
          DEFAULT: '#B45309',
          light: '#D97706',
          dark: '#92400E',
        },
      },
    },
  },
  plugins: [],
};

export default config;
