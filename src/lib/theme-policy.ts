export const THEME_STORAGE_KEY = "unlink-theme-v1";
export type ThemePreference = "system" | "light" | "dark";

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

export function resolveTheme(preference: ThemePreference, darkSystem: boolean) {
  return preference === "system" ? (darkSystem ? "dark" : "light") : preference;
}

// Constant, input-free head script: runs during parsing, before React or body paint.
export const THEME_BOOTSTRAP = `(function(){var p="system";try{var s=localStorage.getItem("${THEME_STORAGE_KEY}");if(s==="light"||s==="dark"||s==="system")p=s}catch(e){}var r=document.documentElement;r.dataset.themePreference=p;r.dataset.theme=p==="system"?(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):p})()`;
