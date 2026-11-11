import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";

type Theme = "light" | "dark";
type ThemePreference = Theme | "system";
export interface ThemeControls {
  preference: ThemePreference;
  resolved: Theme;
  setPreference: (preference: ThemePreference) => void;
}

const options = [
  { value: "light", label: "Light", description: "White surfaces and soft contrast", icon: Sun },
  { value: "dark", label: "Dark", description: "Charcoal surfaces and muted accents", icon: Moon },
  { value: "system", label: "System", description: "Follow your device’s appearance", icon: Monitor },
] as const;

function asPreference(value: string | null | undefined): ThemePreference {
  return value === "dark" || value === "system" ? value : "light";
}

export function useTheme(): ThemeControls {
  const [preference, updatePreference] = useState<ThemePreference>(() => asPreference(document.documentElement.dataset.themePreference));
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const resolved = preference === "system" ? (systemDark ? "dark" : "light") : preference;

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePreference = preference;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolved === "light" ? "#f8f9fc" : "#09090f");
  }, [preference, resolved]);

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemDark(media.matches);
    media.addEventListener("change", onChange);
    onChange();
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "relay-theme" && event.key !== null) return;
      try { if (event.storageArea !== localStorage) return; } catch { return; }
      updatePreference(asPreference(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => {
      media.removeEventListener("change", onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setPreference = (next: ThemePreference) => {
    updatePreference(next);
    try { localStorage.setItem("relay-theme", next); } catch { /* Keep the in-memory preference. */ }
  };
  return { preference, resolved, setPreference };
}

export function ThemeSwitcher({ theme }: { theme: ThemeControls }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const Icon = theme.resolved === "light" ? Sun : Moon;

  const focusOption = (index: number) => requestAnimationFrame(() => {
    root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[index]?.focus();
  });
  const showMenu = () => {
    setOpen(true);
    focusOption(options.findIndex((option) => option.value === theme.preference));
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return <div className="theme-switcher" ref={root} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }} onKeyDown={(event) => {
    if (event.key === "Escape" && open) {
      event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : current < 0 ? (event.key === "ArrowDown" ? 0 : options.length - 1) : (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    setOpen(true); focusOption(next);
  }}>
    <button ref={trigger} className="icon-button theme-trigger" aria-label="Change theme" title={`Theme: ${options.find((option) => option.value === theme.preference)?.label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => open ? setOpen(false) : showMenu()}><Icon size={17} /></button>
    {open && <div className="theme-menu" role="menu" aria-label="Appearance"><span className="theme-menu-label">Appearance</span>{options.map(({ value, label, icon: OptionIcon }) => <button key={value} role="menuitemradio" aria-checked={theme.preference === value} tabIndex={-1} onClick={() => { theme.setPreference(value); setOpen(false); trigger.current?.focus(); }}><OptionIcon size={15} /><span>{label}</span>{theme.preference === value && <Check size={14} />}</button>)}</div>}
  </div>;
}

export function AppearanceSettings({ theme }: { theme: ThemeControls }) {
  return <section className="panel settings-card appearance-card">
    <div className="eyebrow">PERSONAL PREFERENCES</div><h3>Appearance</h3><p className="settings-description">Choose a theme for this device. Your preference applies across the workspace.</p>
    <fieldset className="theme-choices"><legend className="sr-only">Color theme</legend>{options.map(({ value, label, description, icon: Icon }) => <label className="theme-choice" key={value}><input type="radio" name="relay-theme" value={value} checked={theme.preference === value} onChange={() => theme.setPreference(value)} aria-label={label} /><span className={`theme-choice-preview preview-${value}`} aria-hidden="true"><span /><span><i /><i /><i /></span></span><span className="theme-choice-title"><Icon size={15} /><strong>{label}</strong>{theme.preference === value && <Check size={14} />}</span><small>{description}</small></label>)}</fieldset>
  </section>;
}
