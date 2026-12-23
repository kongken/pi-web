// OpenUI's inputs, where the value on the screen is not the value it reports.
import { defineComponent, parseStructuredRules, useFormName, useFormValidation, useGetFieldValue, useIsStreaming, useStateField } from "@openuidev/react-lang";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { Input } from "@openuidev/react-ui/Input";
import { useEffect, useMemo, useState } from "react";

const official = openuiLibrary.components;

/**
 * A field that holds what it starts with. OpenUI's only draw it: until it is touched a required
 * field counts as empty, and an answer leaves the field out.
 */
function useStartedField({ name, value }, initial) {
  const field = useStateField(name, value);
  const stored = useGetFieldValue()(useFormName(), name);
  const streaming = useIsStreaming();
  // A pass later than the first: the renderer's own effect, which stores the values the program
  // declares for its $variables, runs after this one and does not replace what is there.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(!streaming), [streaming]);
  const held = field.isReactive ? field.value : stored;
  const start = ready && !streaming && held == null ? (field.value ?? initial) : undefined;
  useEffect(() => {
    if (start != null) field.setValue(start);
  }, [field, start]);
  return field;
}

function withDefault(name, initial) {
  const { description, props, component } = official[name];
  return defineComponent({
    name,
    description,
    props,
    component: function OpenUIDefault(input) {
      useStartedField(input.props, initial(input.props));
      return component(input);
    },
  });
}

const checks = ({ items }) => Object.fromEntries((items ?? []).map(({ props }) => [props.name, props.defaultChecked === true]));

const day = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
/** A day as an input takes it, or "": a model may write one in another form, and cards answered before this component hold an instant. */
function asDay(value) {
  if (typeof value !== "string" || /^\d{4}-\d{2}-\d{2}$/.test(value)) return typeof value === "string" ? value : "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : day(date);
}

// The browser's own date input: in the reader's language, and a day, where OpenUI's calendar
// answers with midnight as an instant, which in UTC is the day before for anyone east of it.
const DatePicker = defineComponent({
  name: "DatePicker",
  description: 'Answers "YYYY-MM-DD", or {from, to} for a range',
  props: official.DatePicker.props,
  component: function OpenUIDate({ props }) {
    const streaming = useIsStreaming();
    const validation = useFormValidation();
    const field = useStartedField(props);
    const rules = useMemo(() => parseStructuredRules(props.rules), [props.rules]);
    const range = props.mode === "range";
    const from = asDay(field.value?.from);
    const to = asDay(field.value?.to);
    // Half a range, or one that ends before it starts, is not filled in.
    const checked = range ? (from && to && from <= to ? `${from} ${to}` : "") : asDay(field.value);
    useEffect(() => {
      if (streaming || !validation || rules.length === 0) return undefined;
      validation.registerField(field.name, rules, () => checked);
      return () => validation.unregisterField(field.name);
    }, [checked, field.name, rules, streaming, validation]);
    // Without a max, Chrome takes six digits for the year. A cleared field holds "", so that it does not start again.
    const input = (value, change, more) => (
      <Input type="date" max="9999-12-31" value={value} disabled={streaming} onChange={(event) => {
        change(event.target.value);
        validation?.clearFieldError(field.name);
      }} {...more} />
    );
    if (!range) return input(checked, field.setValue, { id: field.name, name: field.name });
    const set = (part) => (value) => field.setValue({ from, to, [part]: value });
    return (
      <div className="pi-range">
        {input(from, set("from"), { id: field.name, name: `${field.name}.from`, "aria-label": "from", max: to || "9999-12-31" })}
        <span>–</span>
        {input(to, set("to"), { name: `${field.name}.to`, "aria-label": "to", min: from || undefined })}
      </div>
    );
  },
});

export const fields = {
  DatePicker,
  Input: withDefault("Input", () => undefined),
  TextArea: withDefault("TextArea", () => undefined),
  Select: withDefault("Select", () => undefined),
  Slider: withDefault("Slider", ({ defaultValue, min }) => defaultValue ?? (typeof min === "number" ? [min] : undefined)),
  RadioGroup: withDefault("RadioGroup", ({ defaultValue, items }) => (items?.some(({ props }) => props.value === defaultValue) ? defaultValue : undefined)),
  CheckBoxGroup: withDefault("CheckBoxGroup", checks),
  SwitchGroup: withDefault("SwitchGroup", checks),
};
