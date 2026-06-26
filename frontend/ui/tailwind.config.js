/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Arcadis Orange Color Palette
        arcadis: {
          orange: '#E3610C',
          'orange-light': '#F0A050',
          'orange-dark': '#B84A08',
          'orange-faded': 'rgba(227, 97, 12, 0.7)',
          'orange-subtle': 'rgba(227, 97, 12, 0.15)',
        },
      },
      keyframes: {
        breathing: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.6' },
        },
      },
      animation: {
        breathing: 'breathing 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
    },
  },
  plugins: [],
}
