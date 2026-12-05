"use client";

import { ChevronDown, Monitor, Moon, Sun } from "lucide-react";
import { useId, useLayoutEffect, useSyncExternalStore } from "react";
import { isThemePreference, resolveTheme, THEME_STORAGE_KEY, type ThemePreference } from "@/lib/theme-policy";

const listeners = new Set<() => void>();
let preference: ThemePreference | undefined;

function storedPreference(): ThemePreference | undefined {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(saved) ? saved : "system";
  } catch { return undefined; }
}

function snapshot(): ThemePreference {
  if (!preference) {
    const initial = document.documentElement.dataset.themePreference;
    preference = isThemePreference(initial) ? initial : storedPreference() ?? "system";
  }
  return preference;
}

function apply(value: ThemePreference) {
  preference = value;
  const root = document.documentElement;
  root.dataset.themePreference = value;
  root.dataset.theme = resolveTheme(value, matchMedia("(prefers-color-scheme: dark)").matches);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const serverSnapshot = (): ThemePreference => "system";
const hydratedSnapshot = () => true;
const serverHydratedSnapshot = () => false;

export function ThemeSync() {
  useLayoutEffect(() => {
    // Strict Mode can remove attributes applied by the head bootstrap.
    apply(snapshot());
    const media = matchMedia("(prefers-color-scheme: dark)");
    const systemChanged = () => { if (snapshot() === "system") apply("system"); };
    const storageChanged = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY || event.key === null) apply(storedPreference() ?? snapshot());
    };
    const restored = () => apply(storedPreference() ?? snapshot());
    media.addEventListener("change", systemChanged);
    window.addEventListener("storage", storageChanged);
    window.addEventListener("pageshow", restored);
    return () => {
      media.removeEventListener("change", systemChanged);
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener("pageshow", restored);
    };
  }, []);
  return null;
}

export function ThemeControl() {
  const id = useId();
  const value = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const hydrated = useSyncExternalStore(subscribe, hydratedSnapshot, serverHydratedSnapshot);
  const ModeIcon = { system: Monitor, light: Sun, dark: Moon }[value];
  return <div className="theme-control">
    <label htmlFor={id}>Theme</label>
    <ModeIcon className="theme-mode-icon" size={15} aria-hidden="true"/>
    <ChevronDown className="theme-chevron" size={13} aria-hidden="true"/>
    <select id={id} value={value} disabled={!hydrated} onChange={event => {
      const next = event.target.value;
      if (!isThemePreference(next)) return;
      try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* In-memory selection remains usable. */ }
      apply(next);
    }}>
      <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
    </select>
  </div>;
}
