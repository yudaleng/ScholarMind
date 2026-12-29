import * as React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PopoverPortal } from "@/components/ui/popover-portal";

function PopoverHarness({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
}) {
  const anchorRef = React.useRef<HTMLButtonElement | null>(null);
  return (
    <div>
      <button ref={anchorRef} type="button">
        打开快切
      </button>
      <PopoverPortal
        open
        onOpenChange={onOpenChange}
        anchorRef={anchorRef}
        role="dialog"
      >
        <div>双模型快切内容</div>
      </PopoverPortal>
      <div data-testid="outside-area">外部区域</div>
      {/* Simulates Radix Select portal mounted in document.body */}
      <div data-radix-popper-content-wrapper="">
        <div role="listbox">
          <div role="option" data-testid="radix-select-option">
            deepseek-ai/DeepSeek-V3.2
          </div>
        </div>
      </div>
    </div>
  );
}

describe("PopoverPortal nested Radix Select compatibility (P1-3)", () => {
  it("does NOT dismiss popover when mousedown targets a Radix Select option, and DOES dismiss on outside clicks", () => {
    const onOpenChange = vi.fn();
    render(<PopoverHarness onOpenChange={onOpenChange} />);

    expect(screen.getByText("双模型快切内容")).toBeInTheDocument();

    // Clicking inside Radix Select portal must keep popover open
    fireEvent.mouseDown(screen.getByTestId("radix-select-option"));
    expect(onOpenChange).not.toHaveBeenCalled();

    // Clicking genuinely outside must close popover
    fireEvent.mouseDown(screen.getByTestId("outside-area"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
