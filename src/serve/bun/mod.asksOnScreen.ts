// A question with boxes to tick is "done" for herdr. Its last line tells: "… space to toggle · esc to cancel".
// A narrow pane wraps that line, so the last few lines are read as one. Only the end counts: an agent may well
// write "esc to cancel" somewhere in its answer.
const KEYS = /\bto (?:navigate|select|toggle|confirm)\b.*\besc to cancel$/i;

export function asksOnScreen(screen: string): boolean {
  const lines = screen.split('\n').map(line => line.trim()).filter(Boolean).slice(-4);
  return KEYS.test(lines.join(' ').replace(/\s+/g, ' '));
}
