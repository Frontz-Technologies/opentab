// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

afterEach(cleanup);

function Field({
  initial,
  disabled,
  onPick,
}: {
  initial?: string;
  disabled?: boolean;
  onPick?: (v: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <label htmlFor="type">Type</label>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(v) => {
          setValue(v);
          onPick?.(v);
        }}
      >
        <SelectTrigger id="type">
          <SelectValue placeholder="Pick one" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="c">Client</SelectItem>
          {["Supplier"].map((name) => (
            <SelectItem key={name} value="s">
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}

const trigger = () => screen.getByRole("combobox", { name: "Type" });

describe("Select", () => {
  it("shows the label of the value before the list opens", () => {
    render(<Field initial="s" />);
    expect(trigger().textContent).toBe("Supplier");
  });

  it("shows the placeholder, then the label picked with the keyboard", async () => {
    const onPick = vi.fn();
    const user = userEvent.setup();
    render(<Field onPick={onPick} />);
    expect(trigger().textContent).toBe("Pick one");

    await user.tab();
    await user.keyboard("{ArrowDown}");
    await screen.findByRole("option", { name: "Client" });
    await user.keyboard("{ArrowDown}{Enter}");

    expect(onPick).toHaveBeenCalledExactlyOnceWith("s");
    expect(trigger().textContent).toBe("Supplier");
  });

  it("does not open when disabled", async () => {
    render(<Field disabled />);
    await userEvent.setup().click(trigger());
    expect(screen.queryByRole("option")).toBeNull();
  });
});
