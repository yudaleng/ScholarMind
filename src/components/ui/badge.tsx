import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-[var(--accent-soft)] text-[var(--accent-soft-text)]",
        secondary:
          "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
        outline:
          "border-[var(--border-default)] bg-transparent text-[var(--text-secondary)]",
        success:
          "border-transparent bg-[var(--status-success-bg)] text-[var(--status-success)]",
        warning:
          "border-transparent bg-[var(--status-warning-bg)] text-[var(--status-warning)]",
        danger:
          "border-transparent bg-[var(--status-danger-bg)] text-[var(--status-danger)]",
      },
    },
    defaultVariants: {
      variant: "secondary",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
