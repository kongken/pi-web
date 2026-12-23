// The components the model may use: a subset of OpenUI's own library, drawn by OpenUI's own
// renderers, and the few in components.jsx. Left out: whatever needs the network (images), the
// full icon set or a syntax highlighter, none of which fit a card.
import { createLibrary } from "@openuidev/react-lang";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { own } from "./components.jsx";

export const ROOT = "Stack";

const NAMES = [
  "Stack", "CardHeader", "TextContent", "MarkDownRenderer", "Callout", "Separator", "TagBlock", "Steps", "StepsItem",
  "Metrics", "Metric", "Tabs", "TabItem", "Accordion", "AccordionItem",
  "Table", "Col",
  "BarChart", "HorizontalBarChart", "LineChart", "AreaChart", "PieChart", "Series",
  "Form", "FormControl", "Input", "TextArea", "Select", "SelectItem", "DatePicker", "Slider",
  "CheckBoxGroup", "CheckBoxItem", "RadioGroup", "RadioItem", "SwitchGroup", "SwitchItem",
  "Buttons", "Button",
];

export const library = createLibrary({
  root: ROOT,
  components: NAMES.map((name) => {
    const component = own[name] ?? openuiLibrary.components[name];
    if (!component) throw new Error(`OpenUI's library has no ${name}`);
    return component;
  }),
});
