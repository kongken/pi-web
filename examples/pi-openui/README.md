# pi-openui

Forms, charts, tables and dashboards for [Pi Web](https://github.com/agegr/pi-web): the agent writes a few lines of
[OpenUI Lang](https://www.openui.com), and Pi Web draws them with OpenUI's own components in a
[web card](../../docs/adr/0008-web-plugins.md) in the chat, while the agent writes it. It is an ordinary pi extension. The pi CLI loads the same package and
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
- "Draw the number of commits per day this week, with a button to explain the busiest day." The chart grows in the
  chat, and its button works then and later.
- Click **OpenUI** at the bottom of the page to keep the last drawing in a panel beside the chat.

## What it adds

| | |
|---|---|
| `ask_openui` | Shows a form and waits. Returns the pressed button's message, every field's value and the button's context |
| `render_openui` | Draws in the chat without waiting. A button pressed there is sent as your next message |
| `openui_reference` | The syntax and signatures, read once per session instead of sent with every request |
| `/openui [request]` | Opens a panel with the last drawing, and sends the request if there is one |

A program is checked before it is shown. An unknown component, a missing argument, a name that is never used or a cut-off
program goes back to the model as an error.

## Limits

- **It needs inline cards**, which this fork of Pi Web has. In a Pi Web without them the cards are folded under their
  calls, nothing streams, and a drawing's buttons work only in the panel.
- **One message every 5 seconds from a card's buttons.** The card says so when it could not send.
- **Fields are disabled while a program is being written**, and what you typed is gone after a page reload.
- **No network in a card.** No remote images, and `Query` / `Mutation` are refused: the data has to be in the program.
  `@OpenUrl` shows the address to copy.
- **A program is at most 60 KiB** as JSON, and a card in the chat scrolls past 2400 px.
- **39 components**, listed in `src/library.js`: OpenUI's own, the headline numbers in `src/components.jsx`, and
  changes to OpenUI's where it lost something: charts in `src/charts.jsx`, inputs in `src/fields.jsx`. Code is not
  highlighted and formulas stay as written: Pi Web takes a card of at most 2 MiB.
- **Tabs that were never opened** answer nothing: put a form's fields outside them.
- **No arrows.** The model is told to write flowcharts as Mermaid in its reply, which Pi Web draws.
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
