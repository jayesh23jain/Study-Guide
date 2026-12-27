/**
 * Strict validation for remote partner cursor CSS in Study Together rooms.
 * Prevents a malicious partner from injecting arbitrary CSS via Yjs awareness.
 */

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const DEFAULT_PARTNER_COLOR = '#4fc1ff';

export function sanitizeCursorColor(rawColor) {
  const str = String(rawColor || '').trim();
  return SAFE_HEX_COLOR_RE.test(str) ? str : DEFAULT_PARTNER_COLOR;
}

export function isValidClientId(clientID) {
  return Number.isInteger(clientID) && clientID >= 0;
}

export function buildRemoteCursorCss(states, localClientId) {
  const rules = [];
  states.forEach((state, clientID) => {
    if (clientID === localClientId || !isValidClientId(clientID)) return;
    const user = state?.user;
    if (!user) return;
    const color = sanitizeCursorColor(user.color);
    rules.push(`
          .yRemoteSelection-${clientID} {
            background-color: ${color}2e;
          }
          .yRemoteSelectionHead-${clientID} {
            border-left: 2px solid ${color};
            height: 100%;
            box-sizing: border-box;
          }
        `);
  });
  return rules.join('\n');
}
