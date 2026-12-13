"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Button } from "@/components/ui/controls";
import { Popover } from "@/components/ui/explorer-controls";
import { Box } from "@/components/ui/primitives";

export function ConnectionDetailValue({ value, activeId, setActiveId }: {
  value: string; activeId: string | null; setActiveId: Dispatch<SetStateAction<string | null>>;
}) {
  const id = useId();
  const hintId = id + "-hint";
  const [truncated, setTruncated] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const open = truncated && activeId === id;

  function close() {
    setActiveId(current => current === id ? null : current);
  }

  useLayoutEffect(() => {
    const field = document.getElementById(id);
    if (!field) return;
    const measure = () => {
      const clipped = field.scrollWidth > field.clientWidth;
      setTruncated(clipped);
      if (!clipped) {
        setActiveId(current => current === id ? null : current);
        if (document.activeElement === field) field.closest<HTMLElement>("dl, section")?.focus({preventScroll: true});
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(field);
    document.fonts.addEventListener("loadingdone", measure);
    return () => { observer.disconnect(); document.fonts.removeEventListener("loadingdone", measure); };
  }, [id, value, truncated, setActiveId]);

  useEffect(() => {
    if (!open) return;
    const field = document.getElementById(id);
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) setActiveId(current => current === id ? null : current);
    });
    if (field) observer.observe(field);
    // Escape also dismisses a pointer-triggered hint without moving keyboard focus.
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") setActiveId(current => current === id ? null : current);
    }
    document.addEventListener("keydown", dismiss);
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", dismiss);
      clearTimeout(timer.current);
    };
  }, [id, open, setActiveId]);

  function leave() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!document.getElementById(id)?.matches(":hover, :focus") &&
          !document.getElementById(hintId)?.matches(":hover")) close();
    }, 250);
  }

  if (!truncated) return <Box as="span" className="explorer-detail-value" id={id}>{value}</Box>;
  return <Popover open={open} align="start" maxWidth="min(32rem, calc(100vw - 24px))"
    className="explorer-detail-popup" onOpenChange={next => { if (next) setActiveId(id); else close(); }}
    trigger={({ ref }) => <Button type="button" unstyled ref={ref} id={id} className="explorer-detail-value"
      aria-describedby={open ? hintId : undefined}
      onPointerEnter={event => { if (event.pointerType !== "touch") setActiveId(id); }} onPointerLeave={leave}
      onFocus={() => setActiveId(id)} onBlur={leave} onClick={() => setActiveId(id)}
      onKeyDown={event => {
        const hint = document.getElementById(hintId);
        if (!hint || hint.scrollHeight <= hint.clientHeight || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        switch (event.key) {
          case "PageDown": hint.scrollTop += hint.clientHeight; break;
          case "PageUp": hint.scrollTop -= hint.clientHeight; break;
          case "End": hint.scrollTop = hint.scrollHeight; break;
          case "Home": hint.scrollTop = 0; break;
          default: return;
        }
        event.preventDefault();
      }}
      onCopy={event => {
        if (window.getSelection()?.isCollapsed) {
          event.clipboardData.setData("text/plain", value);
          event.preventDefault();
        }
      }}>{value}</Button>}>
    <Box as="span" id={hintId} role="tooltip" className="explorer-detail-tooltip"
      onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>{value}</Box>
  </Popover>;
}
