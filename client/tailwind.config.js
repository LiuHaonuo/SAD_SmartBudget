/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#EEF5FD',
          100: '#D9E8FA',
          200: '#B6D2F4',
          300: '#8BB8EC',
          400: '#6BA8E8',
          500: '#4A90E2',
          600: '#3A7BC8',
          700: '#2F65A6',
          800: '#274F82',
          900: '#1F3F68'
        }
      },
      boxShadow: {
        card: '0 1px 3px rgba(16, 24, 40, 0.06)',
        float: '0 8px 24px rgba(16, 24, 40, 0.12)'
      },
      borderRadius: {
        xl2: '1.25rem'
      },
      keyframes: {
        slideUp: {
          '0%': { opacity: '0', transform: 'translateY(12px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' }
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' }
        }
      },
      animation: {
        slideUp: 'slideUp 0.25s ease-out',
        fadeIn: 'fadeIn 0.2s ease-out'
      }
    }
  },
  plugins: []
};
