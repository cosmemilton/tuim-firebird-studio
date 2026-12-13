"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { CmTabs, CmTabsContent, CmTabsList, CmTabsTrigger } from "cosmemilton-ui/client";
import { Box } from "./primitives";
import "./folder-tabs.css";

type FolderTab = { value: string; label: string; icon?: ReactNode; content: ReactNode };
type Props = { label: string; items: FolderTab[]; value?: string; onValueChange?: (value: string) => void };

export function FolderTabs({ label, items, value, onValueChange }: Props) {
  const id = useId();
  const [localValue, setLocalValue] = useState(items[0]?.value);
  const requested = value ?? localValue;
  const active = items.find(item => item.value === requested)?.value ?? items[0]?.value;

  function select(next: string) {
    if (value === undefined) setLocalValue(next);
    onValueChange?.(next);
  }

  function navigate(event: KeyboardEvent<HTMLElement>) {
    const button = event.target;
    if (!(button instanceof HTMLButtonElement) || button.getAttribute("role") !== "tab" || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey) return;
    const list = button.closest('[role="tablist"]');
    if (list?.id !== id) return;
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const current = buttons.indexOf(button);
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = (current + 1) % buttons.length; break;
      case "ArrowLeft": next = (current + buttons.length - 1) % buttons.length; break;
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next].focus({ preventScroll: true });
    buttons[next].click();
  }

  // This CM version forwards refs but not native ARIA or keyboard props to the tab primitives.
  return <Box className="workspace-folder-tabs" onKeyDown={navigate}>
    <CmTabs variant="folder" value={active} onValueChange={select}>
      <CmTabsList ref={list => {
        if (list) { list.id = id; list.setAttribute("aria-label", label); }
      }}>
        {items.map(item => <CmTabsTrigger key={item.value} value={item.value} ref={button => {
          if (!button) return;
          button.id = id + "-tab-" + item.value;
          button.tabIndex = item.value === active ? 0 : -1;
          button.setAttribute("aria-controls", id + "-panel-" + item.value);
        }}>{item.icon}{item.label}</CmTabsTrigger>)}
      </CmTabsList>
      {items.map(item => <CmTabsContent key={item.value} value={item.value} ref={panel => {
        if (!panel) return;
        panel.id = id + "-panel-" + item.value;
        panel.inert = item.value !== active;
        panel.tabIndex = item.value === active ? 0 : -1;
        panel.setAttribute("aria-labelledby", id + "-tab-" + item.value);
      }}>{item.content}</CmTabsContent>)}
    </CmTabs>
  </Box>;
}
