export const APPEARANCE_STORAGE_KEY = 'madkrapow:appearance'
export const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)'

export type AppearancePreference = 'light' | 'dark' | 'system'
export type AppearanceTheme = 'light' | 'dark'

export function normalizeAppearance(value: unknown): AppearancePreference {
  return value === 'dark' || value === 'system' ? value : 'light'
}

export function resolveAppearanceTheme(
  preference: AppearancePreference,
  systemDark = false,
): AppearanceTheme {
  return preference === 'dark' || (preference === 'system' && systemDark) ? 'dark' : 'light'
}

// A fixed parser-time script (no user input or bundle dependency). Keeping it
// in the HTML also makes it available in the cached offline POS shell.
export const APPEARANCE_BOOTSTRAP_SCRIPT = [
  '(function(){',
  'var preference="light",systemDark=false;',
  'try{var stored=window.localStorage.getItem(' + JSON.stringify(APPEARANCE_STORAGE_KEY) + ');',
  'if(stored==="dark"||stored==="system")preference=stored;}catch{}',
  'if(preference==="system")try{systemDark=window.matchMedia(' + JSON.stringify(SYSTEM_DARK_QUERY) + ').matches;}catch{}',
  'var theme=preference==="dark"||(preference==="system"&&systemDark)?"dark":"light";',
  'var root=document.documentElement;',
  'root.dataset.appearance=preference;root.dataset.theme=theme;',
  'root.classList.toggle("dark",theme==="dark");',
  '})();',
].join('')
