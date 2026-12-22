// What comes back from a card. It is the browser's word, so it is read as untrusted JSON.

export type Answer = {
  /** What the pressed button says to the agent, or the person's own words. */
  message: string;
  /** The value the model attached to the button. */
  context?: unknown;
  /** OpenUI's own form state, kept to draw an answered card again. */
  formState?: Record<string, unknown>;
  /** Answered in a terminal, where fields cannot be filled in. */
  terminal?: true;
};

export const MAX_MESSAGE_CHARS = 8000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A card's action event as an answer, or undefined for anything that is not one. */
export function readAnswer(value: unknown): Answer | undefined {
  if (!isRecord(value) || value.type !== "continue_conversation") return undefined;
  const message = typeof value.humanFriendlyMessage === "string" ? value.humanFriendlyMessage.trim().slice(0, MAX_MESSAGE_CHARS) : "";
  if (!message) return undefined;
  const answer: Answer = { message };
  const context = isRecord(value.params) ? value.params.context : undefined;
  if (context !== undefined && context !== null) answer.context = context;
  if (isRecord(value.formState) && Object.keys(value.formState).length > 0) answer.formState = value.formState;
  if (value.terminal === true) answer.terminal = true;
  return answer;
}

/** The fields' values by name. OpenUI wraps each as `{ value, componentType }`, and groups a form's under its name. */
export function fieldValues(formState: Record<string, unknown> | undefined): [string, unknown][] {
  const values: [string, unknown][] = [];
  for (const [name, entry] of Object.entries(formState ?? {})) {
    if (isRecord(entry) && "value" in entry) values.push([name, entry.value]);
    else if (isRecord(entry)) values.push(...fieldValues(entry));
    else values.push([name, entry]);
  }
  return values;
}

/** The answer as the model reads it, after `lead`: values as JSON, so no field's text can pass for another line. */
export function describeAnswer(answer: Answer, lead = "The user answered"): string {
  const lines = [`${lead}: ${JSON.stringify(answer.message)}`];
  const values = fieldValues(answer.formState).filter(([, value]) => value !== undefined);
  if (values.length > 0) lines.push("Fields:", ...values.map(([name, value]) => `- ${JSON.stringify(name)}: ${JSON.stringify(value)}`));
  if (answer.context !== undefined) lines.push(`Button context: ${JSON.stringify(answer.context)}`);
  if (answer.terminal) lines.push("They answered in a terminal, which cannot fill in the form's fields: ask in words for any you still need.");
  return lines.join("\n");
}
