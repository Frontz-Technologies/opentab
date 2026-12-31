// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { MoneyInput } from "../components/ui/money-input";
import { SEPARATORS, readMoneyText } from "../lib/validation/money";

function Wrap(props: {
  format: "us" | "eu" | "fr";
  initial?: string;
  decimalScale?: 2 | 4 | 6;
  allowNegative?: boolean;
  onChange?: (v: string) => void;
}) {
  const [value, setValue] = React.useState(props.initial ?? "");
  return (
    <NumberFormatProvider value={props.format}>
      <MoneyInput
        value={value}
        onChange={(next) => {
          setValue(next);
          props.onChange?.(next);
        }}
        decimalScale={props.decimalScale ?? 2}
        // Four decimals is the quantity field of the line items.
        readAs={props.decimalScale === 4 ? "number" : "amount"}
        allowNegative={props.allowNegative}
        aria-label="amount"
      />
    </NumberFormatProvider>
  );
}

describe("MoneyInput", () => {
  it("us: pasting 1234.56 emits canonical 1234.56", () => {
    const onChange = vi.fn();
    render(<Wrap format="us" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1234.56" } });
    expect(onChange).toHaveBeenLastCalledWith("1234.56");
  });

  it("eu: pasting 1234,56 emits canonical 1234.56", () => {
    const onChange = vi.fn();
    render(<Wrap format="eu" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1234,56" } });
    expect(onChange).toHaveBeenLastCalledWith("1234.56");
  });

  it("fr: pasting 1234,56 emits canonical 1234.56", () => {
    const onChange = vi.fn();
    render(<Wrap format="fr" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1234,56" } });
    expect(onChange).toHaveBeenLastCalledWith("1234.56");
  });

  it("decimalScale=2 caps to 2 decimals", () => {
    const onChange = vi.fn();
    render(<Wrap format="us" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "3.999" } });
    expect(onChange).toHaveBeenLastCalledWith("3.99");
  });

  it("decimalScale=4 allows 4 decimals", () => {
    const onChange = vi.fn();
    render(<Wrap format="us" decimalScale={4} onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1.1234" } });
    expect(onChange).toHaveBeenLastCalledWith("1.1234");
  });

  it("rejects negative input by default", () => {
    const onChange = vi.fn();
    render(<Wrap format="us" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "-5" } });
    expect(onChange).not.toHaveBeenCalledWith("-5");
  });

  it("us: pasting 1,234.56 (with thousand separator) emits canonical 1234.56", () => {
    const onChange = vi.fn();
    render(<Wrap format="us" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1,234.56" } });
    expect(onChange).toHaveBeenLastCalledWith("1234.56");
  });
});

type Format = "us" | "eu" | "fr";

function paste(format: Format, text: string, decimalScale: 2 | 4 | 6 = 2) {
  const onChange = vi.fn();
  const view = render(
    <Wrap format={format} decimalScale={decimalScale} onChange={onChange} />,
  );
  const input = screen.getByLabelText("amount") as HTMLInputElement;
  fireEvent.change(input, { target: { value: text } });
  const last = onChange.mock.calls.at(-1)?.[0];
  view.unmount();
  return last;
}

describe("MoneyInput reads typed and pasted text", () => {
  const money: [Format, string, string][] = [
    ["eu", "42.50", "42.50"],
    ["eu", "62.5", "62.5"],
    ["eu", "1.000", "1000"],
    ["eu", "1.234,56", "1234.56"],
    ["eu", "1,234.56", "1234.56"],
    ["eu", "1.234.567", "1234567"],
    ["eu", "1 234,56", "1234.56"],
    ["eu", "€ 42,50", "42.50"],
    ["eu", "42,50", "42.50"],
    ["eu", "42,50 kr.", "42.50"],
    ["eu", "1.234,56 kr.", "1234.56"],
    ["eu", "kr. 500", "500"],
    ["us", "12e.50", "12.50"],
    ["us", "1234e.56", "1234.56"],
    ["fr", "Fr. 500", "500"],
    ["eu", "kr. 1.234,56", "1234.56"],
    ["eu", "42,50.", "42.50"],
    ["us", "42.50,", "42.50"],
    ["eu", "0.5", "0.5"],
    ["eu", "0.500", "0.50"],
    ["us", "0,500", "0.50"],
    ["eu", "1234.567", "1234.56"],
    ["fr", "42.50", "42.50"],
    ["fr", "1 234,56", "1234.56"],
    ["fr", "1.000", "1000"],
    ["us", "42,50", "42.50"],
    ["us", "1,000", "1000"],
    ["us", "1.234,56", "1234.56"],
    ["us", "1,234.56", "1234.56"],
    ["us", "42.50", "42.50"],
  ];
  it.each(money)("%s money: %j reads as %j", (format, text, expected) => {
    expect(paste(format, text)).toBe(expected);
  });

  it("reads .5 as a half", () => {
    expect(Number(paste("eu", ".5"))).toBe(0.5);
  });

  const quantity: [Format, string, string][] = [
    ["eu", "1.500", "1.500"],
    ["eu", "1.5", "1.5"],
    ["eu", "1.000", "1.000"],
    ["us", "1,500", "1.500"],
    ["eu", "1.234,5", "1234.5"],
  ];
  it.each(quantity)("%s quantity: %j reads as %j", (format, text, expected) => {
    expect(paste(format, text, 4)).toBe(expected);
  });

  it("clearing the field emits an empty string", () => {
    const onChange = vi.fn();
    render(<Wrap format="eu" initial="12.5" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith("");
  });

  it("zero stays zero", () => {
    expect(paste("eu", "0")).toBe("0");
  });

  it("a pasted negative is dropped when negatives are not allowed", () => {
    expect(paste("eu", "-42.50")).toBe("42.50");
  });

  it("a pasted negative is kept when allowed", () => {
    const onChange = vi.fn();
    render(
      <NumberFormatProvider value="eu">
        <MoneyInput value="" onChange={onChange} allowNegative aria-label="a" />
      </NumberFormatProvider>,
    );
    fireEvent.change(screen.getByLabelText("a"), {
      target: { value: "-1.234,50" },
    });
    expect(onChange).toHaveBeenLastCalledWith("-1234.50");
  });

  it("typing key by key gives 42.50 with a dot or a comma", () => {
    for (const sep of [".", ","]) {
      const onChange = vi.fn();
      const view = render(<Wrap format="eu" onChange={onChange} />);
      const input = screen.getByLabelText("amount") as HTMLInputElement;
      for (const ch of ["4", "2", sep, "5", "0"]) {
        fireEvent.change(input, { target: { value: input.value + ch } });
      }
      expect(onChange).toHaveBeenLastCalledWith("42.50");
      // The text stays as typed while the field has focus.
      expect(input.value).toBe(`42${sep}50`);
      fireEvent.blur(input);
      expect(input.value).toBe("42,50");
      view.unmount();
    }
  });

  it("shows no thousands separator while focused and groups on blur", () => {
    render(<Wrap format="eu" initial="1234567.5" />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    expect(input.value).toBe("1.234.567,5");
    fireEvent.focus(input);
    return vi
      .waitFor(() => expect(input.value).toBe("1234567,5"))
      .then(() => {
        fireEvent.blur(input);
        expect(input.value).toBe("1.234.567,5");
      });
  });

  it.each<Format>(["us", "eu", "fr"])(
    "%s: a stored value opened, focused and left is not changed",
    async (format) => {
      for (const stored of ["1234.50", "1000", "0.5", "42.5", "1234567.89"]) {
        const onChange = vi.fn();
        const view = render(
          <Wrap format={format} initial={stored} onChange={onChange} />,
        );
        const input = screen.getByLabelText("amount") as HTMLInputElement;
        fireEvent.focus(input);
        await vi.waitFor(
          () => expect(input.value).not.toContain(SEPARATORS[format].thousand),
          { timeout: 2_000 },
        );
        fireEvent.blur(input);
        for (const [v] of onChange.mock.calls) {
          expect(v).toBe(stored);
        }
        view.unmount();
      }
    },
  );

  it("keeps select-all when focus removes the grouping", async () => {
    render(<Wrap format="eu" initial="1000" />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    expect(input.value).toBe("1.000");
    fireEvent.focus(input);
    input.select();
    await vi.waitFor(() => expect(input.value).toBe("1000"), {
      timeout: 2_000,
    });
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
  });

  it("a value set from outside while focused is shown ungrouped", () => {
    const view = render(
      <NumberFormatProvider value="eu">
        <MoneyInput value="1" onChange={() => {}} aria-label="a" />
      </NumberFormatProvider>,
    );
    const input = screen.getByLabelText("a") as HTMLInputElement;
    fireEvent.focus(input);
    view.rerender(
      <NumberFormatProvider value="eu">
        <MoneyInput value="1234.5" onChange={() => {}} aria-label="a" />
      </NumberFormatProvider>,
    );
    expect(input.value).toBe("1234,5");
  });

  it("switching the number format reformats the same value", () => {
    const tree = (format: Format) => (
      <NumberFormatProvider value={format}>
        <MoneyInput value="1234.5" onChange={() => {}} aria-label="a" />
      </NumberFormatProvider>
    );
    const view = render(tree("eu"));
    const input = screen.getByLabelText("a") as HTMLInputElement;
    expect(input.value).toBe("1.234,5");
    view.rerender(tree("us"));
    expect(input.value).toBe("1,234.5");
    view.rerender(tree("fr"));
    expect(input.value).toBe("1 234,5");
  });

  it("asks phones for the decimal keypad", () => {
    render(<Wrap format="eu" />);
    expect(screen.getByLabelText("amount").getAttribute("inputmode")).toBe(
      "decimal",
    );
  });
});

describe("MoneyInput typed key by key gives what a paste gives", () => {
  async function typeThroughBlur(
    format: Format,
    text: string,
    decimalScale: 2 | 4 | 6 = 2,
  ) {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const view = render(
      <Wrap format={format} decimalScale={decimalScale} onChange={onChange} />,
    );
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    await user.click(input);
    await user.type(input, text);
    const saved = onChange.mock.calls.at(-1)?.[0];
    await user.tab();
    const shown = input.value;
    view.unmount();
    return { saved, shown };
  }

  const money: [Format, string, string, string][] = [
    ["eu", "1.000", "1000", "1.000"],
    ["eu", "42.50", "42.50", "42,50"],
    ["eu", "42,50", "42.50", "42,50"],
    ["eu", "62.5", "62.5", "62,5"],
    ["eu", "1.234,56", "1234.56", "1.234,56"],
    ["eu", "12.345,6", "12345.6", "12.345,6"],
    ["eu", "12.345", "12345", "12.345"],
    ["eu", "0.500", "0.50", "0,50"],
    ["eu", "1.0005", "1.00", "1,00"],
    ["us", "1,000", "1000", "1,000"],
    ["us", "42.50", "42.50", "42.50"],
    ["us", "62,5", "62.5", "62.5"],
    ["us", "1,234.56", "1234.56", "1,234.56"],
    ["us", "12,345.6", "12345.6", "12,345.6"],
    ["us", "1,0005", "1.00", "1.00"],
    ["fr", "1.000", "1000", "1 000"],
    ["fr", "1 234,56", "1234.56", "1 234,56"],
  ];
  it.each(money)(
    "%s: typing %j saves %j and shows %j after blur",
    async (format, text, saved, shown) => {
      const typed = await typeThroughBlur(format, text);
      expect(typed.saved).toBe(saved);
      expect(typed.shown).toBe(shown);
      expect(typed.saved).toBe(paste(format, text));
    },
  );

  it("a minus typed where negatives are not allowed is dropped, as before", async () => {
    const typed = await typeThroughBlur("eu", "-5");
    expect(typed.saved).toBe("5");
    expect(typed.shown).toBe("5");
  });

  it("quantity: typing 1.500 stays 1.500", async () => {
    const typed = await typeThroughBlur("eu", "1.500", 4);
    expect(typed.saved).toBe("1.500");
    expect(typed.shown).toBe("1,500");
  });

  it("deleting the dot in the middle with Backspace re-reads the text", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Wrap format="eu" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    await user.click(input);
    await user.type(input, "42.50");
    expect(onChange).toHaveBeenLastCalledWith("42.50");
    await user.type(input, "{Backspace}", {
      initialSelectionStart: 3,
      initialSelectionEnd: 3,
    });
    expect(onChange).toHaveBeenLastCalledWith("4250");
    await user.tab();
    expect(input.value).toBe("4.250");
  });

  it("tabbing into a filled field selects it, typing replaces it", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Wrap format="eu" initial="1234.5" onChange={onChange} />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    expect(input.value).toBe("1.234,5");
    await user.tab();
    await user.keyboard("7.000");
    expect(onChange).toHaveBeenLastCalledWith("7000");
    await user.tab();
    expect(input.value).toBe("7.000");
  });

  it("a minus typed where negatives are allowed is kept", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Wrap format="eu" allowNegative onChange={onChange} />);
    await user.type(screen.getByLabelText("amount"), "-1.000");
    expect(onChange).toHaveBeenLastCalledWith("-1000");
  });
});

describe("MoneyInput: what is shown is what is saved, key by key", () => {
  const cases: [Format, string, string, string][] = [
    ["us", "1.234,56", "1.23", "1.23"],
    ["eu", "1,234.56", "1,23", "1.23"],
    ["fr", "1,234.56", "1,23", "1.23"],
    ["us", "1,234.56", "1,234.56", "1234.56"],
    ["eu", "1.234,56", "1.234,56", "1234.56"],
  ];
  it.each(cases)(
    "%s: typing %j shows %j and saves %j, agreeing after every key",
    async (format, text, shown, saved) => {
      const onChange = vi.fn();
      const user = userEvent.setup();
      render(<Wrap format={format} onChange={onChange} />);
      const input = screen.getByLabelText("amount") as HTMLInputElement;
      await user.click(input);
      const own = format === "us" ? "." : ",";
      for (const ch of text) {
        await user.keyboard(ch);
        const read = readMoneyText(input.value, format, "amount").replace(
          own,
          ".",
        );
        expect(read.replace(/^0+(?=\d)/, "")).toBe(
          onChange.mock.calls.at(-1)?.[0],
        );
      }
      expect(input.value).toBe(shown);
      expect(onChange).toHaveBeenLastCalledWith(saved);
    },
  );
});

describe("MoneyInput shows no digit past the decimal limit", () => {
  it.each<[Format, string, 2 | 4, string]>([
    ["eu", "1234,567", 2, "1234,56"],
    ["eu", "1.234,567", 2, "1.234,56"],
    ["eu", "1234.567", 2, "1234.56"],
    ["us", "1,234.567", 2, "1,234.56"],
    ["eu", "1,23456", 4, "1,2345"],
    ["eu", "-1234,567", 2, "-1234,56"],
  ])("%s: pasting %j shows %j", (format, text, scale, shown) => {
    render(<Wrap format={format} decimalScale={scale} allowNegative />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: text } });
    expect(input.value).toBe(shown);
  });

  it("typing key by key never shows a third decimal", async () => {
    const user = userEvent.setup();
    render(<Wrap format="eu" />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    await user.click(input);
    await user.type(input, "1234,567");
    expect(input.value).toBe("1234,56");
    await user.tab();
    expect(input.value).toBe("1.234,56");
  });

  it("a space typed mid-number is dropped and the caret stays after the 1", async () => {
    const user = userEvent.setup();
    render(<Wrap format="eu" initial="1234" />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    await user.click(input);
    await user.type(input, " 9", {
      initialSelectionStart: 1,
      initialSelectionEnd: 1,
    });
    expect(input.value).toBe("19234");
  });

  it("keeps the caret where the typed digit went", async () => {
    const user = userEvent.setup();
    render(<Wrap format="eu" initial="12.34" />);
    const input = screen.getByLabelText("amount") as HTMLInputElement;
    await user.click(input);
    await user.type(input, "5", {
      initialSelectionStart: 3,
      initialSelectionEnd: 3,
    });
    expect(input.value).toBe("12,53");
    expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4]);
  });
});

describe("a unit price with six decimals reads thousands like any amount", () => {
  it.each<[Format, string, string]>([
    ["eu", "1.234", "1234"],
    ["us", "1,234", "1234"],
    ["eu", "1.234,5678", "1234.5678"],
    ["eu", "0,1234", "0.1234"],
    ["eu", "1234.5678", "1234.5678"],
    ["us", "1234.5678", "1234.5678"],
    ["eu", "0.125", "0.125"],
  ])("%s: pasting %j saves %j", (format, text, saved) => {
    expect(paste(format, text, 6)).toBe(saved);
  });
});
