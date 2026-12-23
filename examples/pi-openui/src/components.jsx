// What OpenUI's library does not have as this package needs it: a headline number that is one
// call, and shorter signatures for containers that name every component they may hold.
import { defineComponent } from "@openuidev/react-lang";
import * as accordion from "@openuidev/react-ui/Accordion";
import * as tabs from "@openuidev/react-ui/Tabs";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { useState } from "react";
import { z } from "zod/v4";

const official = openuiLibrary.components;

const Metric = defineComponent({
  name: "Metric",
  description: 'One headline number. change is short text such as "+12%"; tone says whether that change is good or bad, whichever way it went',
  props: z.object({
    label: z.string(),
    value: z.union([z.string(), z.number()]),
    change: z.string().optional(),
    tone: z.enum(["good", "bad", "neutral"]).optional(),
    hint: z.string().optional(),
  }),
  component: ({ props }) => (
    <div className="pi-metric">
      <div className="pi-metric-label">{props.label}</div>
      <div className="pi-metric-line">
        <span className="pi-metric-value">{props.value}</span>
        {props.change && <span className={`pi-metric-change ${props.tone ?? "neutral"}`}>{props.change}</span>}
      </div>
      {props.hint && <div className="pi-metric-hint">{props.hint}</div>}
    </div>
  ),
});

const Metrics = defineComponent({
  name: "Metrics",
  description: "A row of Metric tiles that wraps; put a dashboard's key numbers here, above its charts",
  props: z.object({ items: z.array(Metric.ref) }),
  component: ({ props, renderNode }) => <div className="pi-metrics">{renderNode(props.items)}</div>,
});

// OpenUI's parts under signatures that say `any[]` where its own list 32 components, and with
// their own choice of what is open: OpenUI's follow what is being written, and so end on the
// last tab and section, where a reload shows the first.
const section = (name, description) => defineComponent({
  name,
  description,
  props: z.object({ value: z.string(), trigger: z.string(), content: z.array(z.any()) }),
  component: () => null,
});
/** The items written far enough to show; a repeated id would open two at once. */
const shown = (items) => (items ?? []).filter((item, index, all) => (
  item?.props?.value != null && all.findIndex((other) => other?.props?.value === item.props.value) === index
));
const TabItem = section("TabItem", "value is a unique id, trigger is the tab's label, content is any components");
const AccordionItem = section("AccordionItem", "value is a unique id, trigger is the section's title, content is any components");
const Tabs = defineComponent({
  name: "Tabs",
  description: "Alternative views of the same thing, one shown at a time",
  props: z.object({ items: z.array(TabItem.ref) }),
  component: function OpenUITabs({ props, renderNode }) {
    const [picked, setPicked] = useState(null);
    const items = shown(props.items);
    if (items.length === 0) return null;
    const active = items.some((item) => item.props.value === picked) ? picked : items[0].props.value;
    return (
      <tabs.Tabs value={active} onValueChange={setPicked}>
        <tabs.TabsList>
          {items.map(({ props: { value, trigger } }) => <tabs.TabsTrigger key={value} value={value} text={trigger} />)}
        </tabs.TabsList>
        {items.map(({ props: { value, content } }) => <tabs.TabsContent key={value} value={value}>{renderNode(content)}</tabs.TabsContent>)}
      </tabs.Tabs>
    );
  },
});
const Accordion = defineComponent({
  name: "Accordion",
  description: "Collapsible sections, for detail most readers skip; all start closed",
  props: z.object({ items: z.array(AccordionItem.ref) }),
  component: ({ props, renderNode }) => (
    <accordion.Accordion type="multiple">
      {shown(props.items).map(({ props: { value, trigger, content } }) => (
        <accordion.AccordionItem key={value} value={value}>
          <accordion.AccordionTrigger text={trigger} />
          <accordion.AccordionContent>{renderNode(content)}</accordion.AccordionContent>
        </accordion.AccordionItem>
      ))}
    </accordion.Accordion>
  ),
});

// Theirs also names the inputs this package leaves out, which a model then tries.
const INPUTS = ["Input", "TextArea", "Select", "DatePicker", "Slider", "CheckBoxGroup", "RadioGroup", "SwitchGroup"];
const FormControl = defineComponent({
  name: "FormControl",
  description: official.FormControl.description,
  props: z.object({ label: z.string(), input: z.union(INPUTS.map((name) => official[name].ref)), hint: z.string().optional() }),
  component: official.FormControl.component,
});
const Form = defineComponent({
  name: "Form",
  description: official.Form.description,
  props: z.object({ name: z.string(), buttons: official.Buttons.ref, fields: z.array(FormControl.ref).default([]) }),
  component: official.Form.component,
});

export const own = { Metric, Metrics, TabItem, Tabs, AccordionItem, Accordion, FormControl, Form };
