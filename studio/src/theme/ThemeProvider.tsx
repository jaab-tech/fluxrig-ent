import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

// The operator picks a theme, or leaves it to the system. The choice is a
// convenience of this browser, so it lives in localStorage and the page works
// without it.
export type ThemeChoice = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

const KEY = 'fluxrig-studio-theme';

function stored(): ThemeChoice {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function systemTheme(): Theme {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

type ThemeApi = { choice: ThemeChoice; theme: Theme; setChoice: (c: ThemeChoice) => void };

const ThemeContext = createContext<ThemeApi | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoiceState] = useState<ThemeChoice>(stored);
  const [system, setSystem] = useState<Theme>(systemTheme);

  // The system theme can change while Studio is open.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystem(query.matches ? 'dark' : 'light');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const theme: Theme = choice === 'system' ? system : choice;

  // daisyUI reads data-theme. "system" names the theme found, so the colours of
  // the page and of the diagram cannot disagree.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Paper is white: a page prints in the light theme, whatever the screen
  // shows, and goes back to it after.
  useEffect(() => {
    const before = () => document.documentElement.setAttribute('data-theme', 'light');
    const after = () => document.documentElement.setAttribute('data-theme', theme);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, [theme]);

  const setChoice = useCallback((c: ThemeChoice) => {
    setChoiceState(c);
    try {
      if (c === 'system') window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, c);
    } catch {
      // The choice then lasts for this visit only.
    }
  }, []);

  const value = useMemo(() => ({ choice, theme, setChoice }), [choice, theme, setChoice]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeApi {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme needs a ThemeProvider above it');
  return ctx;
}
