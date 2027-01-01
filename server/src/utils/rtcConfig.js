/**
 * Builds the WebRTC RTCIceServer list for authenticated Study Together room members.
 *
 * - Defaults to public STUN servers so direct peer-to-peer calls work out of the box.
 * - Optional TURN relay settings are read ONLY from server environment variables:
 *     TURN_URLS       (comma-separated, e.g. "turn:turn.example.com:3478,turns:turn.example.com:5349")
 *     TURN_USERNAME   (optional username for TURN auth)
 *     TURN_CREDENTIAL (optional credential/password for TURN auth)
 * - Optional STUN_URLS (comma-separated) overrides the default public STUN list.
 */

const DEFAULT_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
];

function parseUrlList(raw) {
  return String(raw || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function getRtcConfig(env = process.env) {
  const customStun = parseUrlList(env.STUN_URLS);
  const stunUrls = customStun.length > 0 ? customStun : DEFAULT_STUN_URLS;

  const iceServers = [{ urls: stunUrls }];

  const turnUrls = parseUrlList(env.TURN_URLS);
  if (turnUrls.length > 0) {
    const turnEntry = {
      urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
    };
    const username = String(env.TURN_USERNAME || '').trim();
    const credential = String(env.TURN_CREDENTIAL || '').trim();
    if (username) turnEntry.username = username;
    if (credential) turnEntry.credential = credential;
    iceServers.push(turnEntry);
  }

  return {
    iceServers,
    hasTurn: turnUrls.length > 0,
  };
}
