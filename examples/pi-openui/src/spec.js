// Run at build time: what the extension half needs of the library, without React or CSS.
import { library, ROOT } from "./library.js";

// The library's own prompt tells the model that its whole reply is OpenUI Lang, and how to order
// lines for streaming. Here the program is a tool's argument, so only the language is kept.
const prompt = library.prompt();
const from = prompt.indexOf("## Syntax Rules");
const to = prompt.indexOf("## Hoisting");
if (from < 0 || to < from) throw new Error("OpenUI's prompt changed shape: check src/spec.js");

export const spec = { root: ROOT, schema: library.toJSONSchema(), reference: prompt.slice(from, to).trim() };
