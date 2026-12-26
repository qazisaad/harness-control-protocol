/**
 * The text of one message to the host. JavaScript text can hold half of a surrogate pair, such as an emoji that was
 * cut in two. Other languages refuse the whole message then, and a saved message would be refused again on every
 * connection. Half a pair becomes U+FFFD, which is also what UTF-8, and so every content hash, makes of it.
 */
export function wireText(message: unknown): string {
  const text = JSON.stringify(message);
  // JSON.stringify escapes only half pairs this way. Reading escape by escape leaves a written-out "\\ud83d" alone.
  return text.includes("\\ud") ? text.replace(/\\(?:ud[89a-f][0-9a-f]{2}|.)/g, escape => escape.length > 2 ? "\ufffd" : escape) : text;
}
