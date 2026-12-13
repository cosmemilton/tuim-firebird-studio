"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useState, type ComponentProps } from "react";
import { CmButton, CmInput, CmSelect, CmSwitch, CmTextarea, CmToastProvider, useCmToast } from "cosmemilton-ui/client";
import { CmThemeProvider, useCmTheme } from "cosmemilton-ui/theme";
import { Eye, EyeOff, LayoutGrid, Menu, Moon, Plus, Sun } from "lucide-react";
import { Box } from "./primitives";
import { layoutNames, selectLayout, type Layout } from "./appearance";
import "./appearance.css";

export const Button = CmButton;
export const Input = CmInput;
export function Textarea(props: ComponentProps<typeof CmTextarea>) {
  return <CmTextarea aria-label={typeof props.label === "string" ? props.label : undefined} {...props} />;
}
export const Select = CmSelect;
export const Switch = CmSwitch;
export const ToastProvider = CmToastProvider;
export const ThemeProvider = CmThemeProvider;

type IconActionProps = ComponentProps<typeof CmButton> & { label: string; hint?: string; open?: boolean };

export function DialogIconButton({ label, hint = label, open, disabled, onClick, ...props }: IconActionProps) {
  const id = useId();
  const [dismissed, setDismissed] = useState(false);
  const showHint = !dismissed && !open && !disabled;
  return <Box as="span" className="add-dialog-action" onPointerEnter={() => setDismissed(false)}
    onFocus={() => setDismissed(false)} onKeyDown={event => { if (event.key === "Escape") setDismissed(true); }}>
    <Button type="button" size="sm" shape="square" iconOnly {...props} aria-label={label} aria-haspopup="dialog"
      aria-describedby={showHint && hint !== label ? id : undefined} disabled={disabled}
      onClick={event => {
        if (!props["aria-disabled"]) setDismissed(true);
        onClick?.(event);
      }} />
    {showHint && <Box as="span" id={id} role="tooltip" className="add-dialog-hint">{hint}</Box>}
  </Box>;
}

export function AddDialogButton({ onOpen, ...props }: {
  label: string; open: boolean; onOpen: () => void; className?: string; disabled?: boolean;
}) {
  return <DialogIconButton {...props} tone="primary" icon={<Plus size={18} aria-hidden="true" />} onClick={onOpen} />;
}

/** An imperative sign-in action is available once its form or click handler is attached. */
export function ActionButton(props: ComponentProps<typeof CmButton>) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return <CmButton {...props} disabled={!ready || props.disabled} />;
}

export function TotpInput({ autoFocus = false }: { autoFocus?: boolean }) {
  return <CmInput autoFocus={autoFocus} name="code" label="Código do autenticador" type="text" inputMode="numeric" autoComplete="one-time-code"
    spellCheck={false} pattern="[0-9]{6}" minLength={6} maxLength={6} required />;
}

export function useNotice() {
  const { toast } = useCmToast();
  return useMemo(() => ({
    success: (message: string) => toast(message, { tone: "success" }),
    warning: (message: string) => toast(message, { tone: "warning", duration: 8500 }),
    error: (message: string) => toast(message, { tone: "danger", duration: 6500 }),
  }), [toast]);
}

export function PasswordInput(props: ComponentProps<typeof CmInput>) {
  const [visible, setVisible] = useState(false);
  const label = visible ? "Ocultar senha" : "Mostrar senha";
  return (
    <CmInput {...props} type={visible ? "text" : "password"}
      endButton={<CmButton type="button" variant="ghost" iconOnly disabled={props.disabled}
        aria-label={label} title={label} aria-pressed={visible}
        icon={visible ? <EyeOff size={17} /> : <Eye size={17} />}
        onClick={() => setVisible(!visible)} />}
    />
  );
}

function LayoutButton({ compact }: { compact: boolean }) {
  const [layout, setLayout] = useState<Layout>("a");
  useLayoutEffect(() => {
    setLayout(document.documentElement.dataset.layout === "b" ? "b" : "a");
  }, []);
  const next = layout === "a" ? "b" : "a";
  const label = "Alternar para tema " + layoutNames[next];
  const Icon = layout === "a" ? LayoutGrid : Menu;
  return <CmButton type="button" variant="ghost" shape="square" className="icon-button"
    iconOnly={compact} icon={<Icon size={19} aria-hidden="true" />}
    title={label} aria-label={label} onClick={() => {
      selectLayout(next);
      setLayout(next);
    }}>{compact ? undefined : layoutNames[layout]}</CmButton>;
}

export function ThemeButton({ compact = true }: { compact?: boolean } = {}) {
  const { theme, setThemeByName } = useCmTheme();
  const dark = theme.colorScheme === "dark";
  const label = dark ? "Usar tema claro" : "Usar tema escuro";
  return <Box className={compact ? "appearance-controls" : "appearance-controls appearance-controls-expanded"} role="group" aria-label="Aparência">
    <LayoutButton compact={compact} />
    <CmButton type="button" variant="ghost" shape="square" className="icon-button"
      iconOnly={compact} icon={dark ? <Sun size={19} /> : <Moon size={19} />}
      title={label} aria-label={label} onClick={() => setThemeByName(dark ? "cm-green" : "cm-dark")}>{compact ? undefined : dark ? "Escuro" : "Claro"}</CmButton>
  </Box>;
}

