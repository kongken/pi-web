# pi-openui

Forms, charts, tables and dashboards for [Pi Web](https://github.com/agegr/pi-web): the agent writes a few lines of
[OpenUI Lang](https://www.openui.com), and Pi Web draws them with OpenUI's own components in a
[web card](../../docs/adr/0008-web-plugins.md). It is an ordinary pi extension. The pi CLI loads the same package and
shows each program in words.

A prototype: not published to npm.

## Try it

```bash
cd examples/pi-openui
npm ci --ignore-scripts
npm run bundle
pi install "$PWD"
```

`--ignore-scripts` skips the install telemetry `@openuidev/lang-core` sends from its `postinstall`. The built package
has no dependencies of its own.

Start a new session in Pi Web and ask, for example:

- "Ask me with a form where and when to deploy." The form opens in the transcript and waits for a button.
- Click **OpenUI** at the bottom of the page, then "Draw the number of commits per day this week." The chart shows in the panel.

## What it adds

| | |
|---|---|
| `ask_openui` | Shows a form and waits. Returns the pressed button's message, every field's value and the button's context |
| `render_openui` | Draws without waiting. The panel shows the last one, also after a reload |
| `openui_reference` | The syntax and signatures, read once per session instead of sent with every request |
| `/openui [request]` | Opens the panel, and sends the request if there is one. A button pressed there is sent as your next message |

A program is checked before it is shown. An unknown component, a missing argument, a name that is never used or a cut-off
program goes back to the model as an error.

## Limits

- **Nothing streams.** Pi Web draws a card once the tool call's arguments are complete.
- **`render_openui`'s card is folded** in the transcript, as every tool card is. The panel is the place to look.
- **No network in a card.** No remote images, and `Query` / `Mutation` are refused: the data has to be in the program.
  `@OpenUrl` shows the address to copy.
- **A program is at most 60 KiB** as JSON, and a card scrolls past 720 px.
- **33 of OpenUI's components**, listed in `src/library.js`. Code is not highlighted and formulas stay as written: Pi Web
  takes a card of at most 2 MiB.
- **In a terminal the form's fields cannot be filled in.** You pick a button or answer in your own words.

## Development

```bash
npm test                # builds, then the parser, answer and session tests; needs `npm ci` in the repository root
npm run test:browser    # drives a real Pi Web in Chrome with a scripted model
```

The browser check starts `next dev`, which may rewrite its own block in the repository's `AGENTS.md`: leave that out of
commits.

`bundle.mjs` builds two files into `dist/`: `card.mjs`, the browser half, and `lang.mjs`, the parser with the language
reference generated from the same component list.
