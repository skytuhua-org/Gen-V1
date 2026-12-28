const CHAT_MIN_WIDTH = 420;
/** Side by side, a chat may be this narrow (shell.css). */
const CHAT_BESIDE_MIN_WIDTH = 340;
const PANEL_MIN_WIDTH = 280;
const PANEL_MAX_WIDTH = 720;
const PANEL_GAP = 6;

export function workspacePanelBounds(ownerWidth: number, preferred: number, chats = 1) {
  const chatWidth = Math.max(CHAT_MIN_WIDTH, chats * CHAT_BESIDE_MIN_WIDTH);
  const owner = Math.max(0, Number.isFinite(ownerWidth) ? ownerWidth : 0);
  const stacked = owner < chatWidth + PANEL_MIN_WIDTH + PANEL_GAP;
  const maximum = stacked ? owner : Math.min(PANEL_MAX_WIDTH, owner - chatWidth - PANEL_GAP);
  const minimum = stacked ? owner : PANEL_MIN_WIDTH;
  const desired = Number.isFinite(preferred) ? preferred : 520;
  return { stacked, minimum, maximum, width: Math.max(minimum, Math.min(maximum, desired)) };
}
