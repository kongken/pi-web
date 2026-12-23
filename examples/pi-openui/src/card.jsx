// The browser half (ADR 0008), one module for three places: ask_openui's card, render_openui's
// card, and the /openui panel. It runs in a sandboxed frame with no network.
import { builtInValidators, Renderer } from "@openuidev/react-lang";
import { Component, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import defaults from "@openuidev/react-ui/defaults.css";
import styles from "@openuidev/react-ui/index.css";
import { library } from "./library.js";
import reset from "./reset.css";
import theme from "./theme.css";

const TEXT = {
  en: {
    empty: "Nothing drawn yet. Ask the agent for a chart, a table or a dashboard.",
    answered: "Answered",
    declined: "Not answered",
    inPanel: "Buttons work in the OpenUI panel: click OpenUI at the bottom of the page, then ask to draw it there.",
    link: "This card cannot open links. Copy it:",
    sent: "Pressed",
    wait: "Not sent: try again in a few seconds.",
    failed: "This view could not be drawn.",
  },
  zh: {
    empty: "还没有内容。可以让 AI 画图表、表格或看板。",
    answered: "已回答",
    declined: "未回答",
    inPanel: "按钮要在 OpenUI 面板里才有效：点页面底部的 OpenUI，再让 AI 画到面板里。",
    link: "卡片里不能打开链接，请复制：",
    sent: "已按下",
    wait: "没有发出，请过几秒再按。",
    failed: "这个界面画不出来。",
  },
};

// OpenUI checks a form's fields in English only.
const PROBLEMS_ZH = {
  required: () => "请填写或选择",
  email: () => "请填写有效的邮箱",
  url: () => "请填写有效的网址",
  numeric: () => "请填写数字",
  min: (limit) => `不能小于 ${limit}`,
  max: (limit) => `不能大于 ${limit}`,
  minLength: (limit) => `至少 ${limit} 个字符`,
  maxLength: (limit) => `最多 ${limit} 个字符`,
  pattern: () => "格式不对",
};
function checkInChinese() {
  for (const [rule, problem] of Object.entries(PROBLEMS_ZH)) {
    const validate = builtInValidators[rule];
    builtInValidators[rule] = (value, limit) => (validate(value, limit) ? problem(limit) : undefined);
  }
}

/** A component that throws must not leave the frame blank. The next version of the program gets a new try. */
class Guard extends Component {
  state = { failed: false, source: this.props.source };
  static getDerivedStateFromProps({ source }, state) {
    return source === state.source ? null : { failed: false, source };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p className="pi-openui-note">{this.props.text}</p> : this.props.children;
  }
}

/** What an answer holds beside its form: `$variables`, and fields in no form. OpenUI leaves both out once the form has a value. */
const outsideForms = (state) => Object.fromEntries(Object.entries(state).filter(([name, entry]) => (
  name.startsWith("$") || (typeof entry === "object" && entry !== null && "componentType" in entry)
)));

function View({ card }) {
  const text = card.locale?.startsWith("zh") ? TEXT.zh : TEXT.en;
  const [note, setNote] = useState("");
  const state = useRef({});
  const { tool, props } = card;
  const source = tool ? tool.args?.ui : props?.ui;
  const asks = tool?.name === "ask_openui";
  const settled = asks && !card.waiting && tool.status !== "running";
  const answer = tool?.result?.details?.answer;

  useEffect(() => setNote(""), [source]);
  const page = tool ? "call" : source;
  useEffect(() => () => { state.current = {}; }, [page]);

  // A call whose program has not begun shows nothing; only the panel says it is empty.
  if (typeof source !== "string" || source === "") return tool ? null : <p className="pi-openui-empty">{text.empty}</p>;

  const onAction = (pressed) => {
    const event = { ...pressed, formState: { ...outsideForms(state.current), ...pressed.formState } };
    if (event.type === "open_url") {
      setNote(`${text.link} ${String(event.params?.url ?? "")}`);
      return;
    }
    if (asks) card.done(event);
    else if (card.send?.({ type: "action", event })) setNote(`${text.sent}: ${event.humanFriendlyMessage}`);
    // Undefined where Pi Web has no inline cards: a tool's card takes no message there.
    else setNote(tool && card.interactive === undefined ? text.inPanel : text.wait);
  };
  return (
    <>
      {settled && <p className="pi-openui-note">{answer ? `${text.answered}: ${answer.message}` : text.declined}</p>}
      <div inert={asks && !card.waiting}>
        {/* One call is one program, so its fields stay as it is written and answered. The panel
            shows one program after another, and each starts with fresh fields. */}
        <Guard key={page} source={source} text={text.failed}>
          <Renderer library={library} response={source} isStreaming={tool?.partial === true} initialState={answer?.formState} onAction={onAction} onStateUpdate={(next) => { state.current = next; }} />
        </Guard>
      </div>
      {/* Below: a card is often taller than the view, and its buttons come last. */}
      {note && <p className="pi-openui-note after" role="status">{note}</p>}
    </>
  );
}

export default function openuiCard(card) {
  const style = document.createElement("style");
  style.textContent = `${reset}\n${defaults}\n${styles}\n${theme}`;
  document.head.append(style);
  if (card.locale?.startsWith("zh")) checkInChinese();
  const root = createRoot(card.el);
  const draw = (next) => {
    document.documentElement.dataset.openuiTheme = next.colorScheme;
    root.render(<View card={next} />);
  };
  draw(card);
  return {
    update: draw,
    dispose() {
      root.unmount();
      style.remove();
    },
  };
}
