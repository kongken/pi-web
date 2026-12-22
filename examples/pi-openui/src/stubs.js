// Stands in for react-syntax-highlighter and its themes: a code block stays plain text.
import { createElement } from "react";

export function Prism({ children }) {
  return createElement("pre", null, createElement("code", null, children));
}
export default Prism;
export const oneLight = {};
export const vscDarkPlus = {};
