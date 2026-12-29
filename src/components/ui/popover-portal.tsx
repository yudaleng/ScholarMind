import * as React from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";

interface PopoverPortalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  align?: "start" | "end";
  side?: "bottom" | "top";
  sideOffset?: number;
  className?: string;
  role?: "menu" | "dialog" | "listbox";
  children: React.ReactNode;
}

/**
 * Lightweight Portal-based popover/menu anchored to a trigger element.
 * Renders directly into `document.body` with viewport clamping so it is never
 * clipped by `overflow-y-auto` scroll containers (fixing M8).
 */
export function PopoverPortal({
  open,
  onOpenChange,
  anchorRef,
  align = "end",
  side = "bottom",
  sideOffset = 6,
  className,
  role = "menu",
  children,
}: PopoverPortalProps) {
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = React.useState<{
    top: number;
    left: number;
    ready: boolean;
  }>({ top: -9999, left: -9999, ready: false });

  const updatePosition = React.useCallback(() => {
    const anchor = anchorRef.current;
    const content = contentRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const contentWidth = content?.offsetWidth || 220;
    const contentHeight = content?.offsetHeight || 160;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;

    let left =
      align === "end" ? rect.right - contentWidth : rect.left;
    if (left + contentWidth > vw - pad) {
      left = vw - contentWidth - pad;
    }
    if (left < pad) {
      left = pad;
    }

    let top =
      side === "top"
        ? rect.top - contentHeight - sideOffset
        : rect.bottom + sideOffset;

    if (side === "bottom" && top + contentHeight > vh - pad) {
      const flipped = rect.top - contentHeight - sideOffset;
      if (flipped >= pad) {
        top = flipped;
      } else {
        top = Math.max(pad, vh - contentHeight - pad);
      }
    } else if (side === "top" && top < pad) {
      const flipped = rect.bottom + sideOffset;
      if (flipped + contentHeight <= vh - pad) {
        top = flipped;
      } else {
        top = pad;
      }
    }

    setCoords({ top, left, ready: true });
  }, [align, anchorRef, side, sideOffset]);

  React.useLayoutEffect(() => {
    if (!open) {
      setCoords((prev) => ({ ...prev, ready: false }));
      return;
    }
    updatePosition();
    const frame = window.requestAnimationFrame(updatePosition);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        contentRef.current?.contains(target) ||
        anchorRef.current?.contains(target)
      ) {
        return;
      }
      // P1-3: Allow interacting with nested Radix Select/Menu portals rendered into document.body
      if (
        target instanceof Element &&
        target.closest(
          '[data-radix-popper-content-wrapper], [role="listbox"], [role="option"]',
        )
      ) {
        return;
      }
      onOpenChange(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onOpenChange(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchorRef, onOpenChange, open]);

  if (!open || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      ref={contentRef}
      role={role}
      style={{
        position: "fixed",
        top: coords.top,
        left: coords.left,
        zIndex: 70,
        visibility: coords.ready ? "visible" : "hidden",
      }}
      className={cn(
        "rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xl",
        className,
      )}
    >
      {children}
    </div>,
    document.body,
  );
}
