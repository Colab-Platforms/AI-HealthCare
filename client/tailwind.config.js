/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        "landing-primary": "#014343",
        "landing-primary-hover": "#2f6464",
        "landing-accent-bg": "#D5E6DF",
        "landing-light-bg": "#FAF9F8",
        "landing-text": "#2C2A28",
        // Take Health admin theme. Values come from CSS variables (see index.css, .tk-admin)
        // so one theme drives every admin screen. Channel format keeps opacity modifiers working.
        tk: {
          blue: "rgb(var(--tk-blue) / <alpha-value>)",
          action: "rgb(var(--tk-action) / <alpha-value>)",
          teal: "rgb(var(--tk-teal) / <alpha-value>)",
          "teal-soft": "rgb(var(--tk-teal-soft) / <alpha-value>)",
          mint: "rgb(var(--tk-mint) / <alpha-value>)",
          warn: "rgb(var(--tk-warn) / <alpha-value>)",
          error: "rgb(var(--tk-error) / <alpha-value>)",
          info: "rgb(var(--tk-info) / <alpha-value>)",
          bg: "rgb(var(--tk-bg) / <alpha-value>)",
          ink: "rgb(var(--tk-ink) / <alpha-value>)",
          muted: "rgb(var(--tk-muted) / <alpha-value>)",
          // translucent surfaces (plain colors; no opacity modifier)
          line: "var(--tk-line)",
          card: "var(--tk-card)",
          soft: "var(--tk-soft)",
          inset: "var(--tk-inset)",
          body: "var(--tk-body)",
          panel: "var(--tk-panel)",
        },
        primary: {
          50: "#ecfdf5",
          100: "#d1fae5",
          200: "#a7f3d0",
          300: "#6ee7b7",
          400: "#34d399",
          500: "#10b981",
          600: "#059669",
          700: "#047857",
          800: "#065f46",
          900: "#064e3b",
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        accent: {
          50: "#f0fdfa",
          100: "#ccfbf1",
          200: "#99f6e4",
          300: "#5eead4",
          400: "#2dd4bf",
          500: "#14b8a6",
          600: "#0d9488",
          700: "#0f766e",
          800: "#115e59",
          900: "#134e4a",
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        chart: {
          1: "hsl(var(--chart-1))",
          2: "hsl(var(--chart-2))",
          3: "hsl(var(--chart-3))",
          4: "hsl(var(--chart-4))",
          5: "hsl(var(--chart-5))",
        },
      },
      fontFamily: {
        "brand-logo": ['"Vipnagorgialla"', '"ABC Diatype Expanded Unlicensed Trial"', '"Space Grotesk"', "sans-serif"],
        "landing-title": ['"ABC Diatype Expanded Unlicensed Trial"', '"Syne"', '"Space Grotesk"', "sans-serif"],
        "diatype-expanded": ['"ABC Diatype Expanded Unlicensed Trial"', '"Syne"', '"Space Grotesk"', "sans-serif"],
        "landing-body": ['"Founders Grotesk"', '"Founders-Grotesk"', '"Space Grotesk"', "sans-serif"],
        "landing-accent": ["DM Sans", "sans-serif"],
        "landing-accent-2": ["Montserrat", "sans-serif"],
        "Founders-Grotesk": ['"Founders Grotesk"', '"Founders-Grotesk"', '"Space Grotesk"', "sans-serif"],
        sans: ["Montserrat", "sans-serif"],
      },
      boxShadow: {
        glow: "0 0 40px rgba(16, 185, 129, 0.15)",
        "glow-lg": "0 0 60px rgba(16, 185, 129, 0.2)",
      },
      animation: {
        "fade-in": "fadeIn 0.5s ease-out",
        "slide-up": "slideUp 0.5s ease-out",
        "slide-down": "slideDown 0.3s ease-out",
      },
      keyframes: {
        tkshimmer: { "100%": { transform: "translateX(100%)" } },
        fadeIn: {
          "0%": {
            opacity: "0",
          },
          "100%": {
            opacity: "1",
          },
        },
        slideUp: {
          "0%": {
            opacity: "0",
            transform: "translateY(20px)",
          },
          "100%": {
            opacity: "1",
            transform: "translateY(0)",
          },
        },
        slideDown: {
          "0%": {
            opacity: "0",
            transform: "translateY(-10px)",
          },
          "100%": {
            opacity: "1",
            transform: "translateY(0)",
          },
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};
