import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  GripHorizontalIcon,
  Maximize2Icon,
  MicIcon,
  MicOffIcon,
  Minimize2Icon,
  PhoneIcon,
  VideoIcon,
  VideoOffIcon,
} from './StudyIcons.jsx';

const VIEWPORT_MARGIN = 12;
const AVOID_GAP = 8;

function rectsOverlap(a, b) {
  return !(
    a.right <= b.left ||
    a.left >= b.right ||
    a.bottom <= b.top ||
    a.top >= b.bottom
  );
}

function getBlockedRects() {
  if (typeof document === 'undefined') return [];
  const nodes = document.querySelectorAll('[data-floating-avoid]');
  const rects = [];
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      rects.push({
        left: r.left - AVOID_GAP,
        right: r.right + AVOID_GAP,
        top: r.top - AVOID_GAP,
        bottom: r.bottom + AVOID_GAP,
      });
    }
  }
  return rects;
}

/**
 * Clamps the floating video inside the viewport and nudges it clear of
 * protected controls (Run/Submit buttons and the Chat input/Send footer).
 */
function resolveSafePosition(x, y, width, height) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const minX = VIEWPORT_MARGIN;
  const maxX = Math.max(minX, vw - width - VIEWPORT_MARGIN);
  const minY = 52; // stay below the single-row topbar
  const maxY = Math.max(minY, vh - height - VIEWPORT_MARGIN);

  const clamp = (cx, cy) => ({
    x: Math.min(Math.max(cx, minX), maxX),
    y: Math.min(Math.max(cy, minY), maxY),
  });

  const base = clamp(x, y);
  const blocked = getBlockedRects();
  if (blocked.length === 0) return base;

  const overlapsAny = (pos) => {
    const box = {
      left: pos.x,
      right: pos.x + width,
      top: pos.y,
      bottom: pos.y + height,
    };
    return blocked.some((r) => rectsOverlap(box, r));
  };

  if (!overlapsAny(base)) return base;

  // Try deterministic nearby candidates around every blocked rect (left, above, below, right)
  // plus safe viewport corners so we pick the closest clear spot to the user's drop point.
  const candidates = [
    clamp(minX, maxY), // bottom-left
    clamp(maxX, maxY), // bottom-right
    clamp(minX, minY), // top-left
    clamp(maxX, minY), // top-right
  ];

  for (const r of blocked) {
    candidates.push(clamp(r.left - width, base.y));
    candidates.push(clamp(base.x, r.top - height));
    candidates.push(clamp(base.x, r.bottom));
    candidates.push(clamp(r.right, base.y));
    candidates.push(clamp(r.left - width, r.top - height));
  }

  let best = null;
  let bestDist = Infinity;
  for (const cand of candidates) {
    if (overlapsAny(cand)) continue;
    const dx = cand.x - base.x;
    const dy = cand.y - base.y;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = cand;
    }
  }

  return best || base;
}

/**
 * Silent video element (ALWAYS muted) — remote audio is played exclusively by the
 * single <audio> element in StudyCallDock so there is NEVER any audio echo.
 */
function SilentVideoTile({ stream, mirror, name, color, micOn, camOn }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = stream || null;
    if (stream) {
      el.play?.().catch(() => {});
    }
    return () => {
      if (el) el.srcObject = null;
    };
  }, [stream]);

  return (
    <div className="floating-video-tile" style={{ borderColor: color }}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`floating-video-el ${mirror ? 'mirrored' : ''}`}
      />
      <div className="floating-video-tile-bar">
        <span className="floating-video-name">{name}</span>
        <span className="floating-video-badges">
          <span
            className={`floating-icon-badge ${micOn ? 'on' : 'off'}`}
            title={micOn ? 'Mic on' : 'Mic off'}
            aria-label={micOn ? 'Mic on' : 'Mic off'}
          >
            {micOn ? <MicIcon size={11} /> : <MicOffIcon size={11} />}
          </span>
          <span
            className={`floating-icon-badge ${camOn ? 'on' : 'off'}`}
            title={camOn ? 'Camera on' : 'Camera off'}
            aria-label={camOn ? 'Camera on' : 'Camera off'}
          >
            {camOn ? <VideoIcon size={11} /> : <VideoOffIcon size={11} />}
          </span>
        </span>
      </div>
    </div>
  );
}

/**
 * Handles Study Room call overlays without taking any permanent vertical bar:
 * 1. Single dedicated <audio> sink for remote audio (only active when `inCall === true`).
 *    All <video> elements stay muted so there is NEVER echo across minimise/restore.
 * 2. Compact pre-join popover (shows "Nothing is recorded" + IP disclosure before Join).
 * 3. Small draggable, minimisable floating video window ONLY when at least one camera is on,
 *    automatically avoiding the Run/Submit buttons and the Chat input/Send footer.
 */
export default function StudyCallDock({
  joinPopoverOpen,
  inCall,
  micOn,
  camOn,
  callStatus,
  callError,
  callNotice,
  localName,
  localColor,
  partnerPeer,
  partnerName,
  localVideoStream,
  remoteStream,
  hasTurn,
  layoutSignal,
  onJoinCall,
  onCloseJoinPopover,
  onDismissError,
  onDismissNotice,
}) {
  const [minimized, setMinimized] = useState(false);
  const [position, setPosition] = useState(null); // { x, y }
  const remoteAudioRef = useRef(null);
  const floatingRef = useRef(null);
  const dragRef = useRef(null);

  const partnerCamOn = Boolean(partnerPeer?.camOn);
  const showFloatingVideo = inCall && (camOn || partnerCamOn);

  // Single audio sink: remote audio ALWAYS plays ONLY from this element while inCall.
  // Never unmounted on minimise/restore -> zero echo, zero audio drop on toggle.
  useEffect(() => {
    const el = remoteAudioRef.current;
    if (!el) return;
    if (inCall && remoteStream) {
      if (el.srcObject !== remoteStream) {
        el.srcObject = remoteStream;
      }
      el.play?.().catch(() => {});
    } else {
      el.srcObject = null;
    }
    return () => {
      if (el) el.srcObject = null;
    };
  }, [inCall, remoteStream]);

  // Reset minimised state whenever video turns off completely
  useEffect(() => {
    if (!showFloatingVideo) {
      setMinimized(false);
    }
  }, [showFloatingVideo]);

  const placeSafely = useCallback((preferredPos = null) => {
    const el = floatingRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const w = rect.width || (minimized ? 210 : 270);
    const h = rect.height || (minimized ? 40 : 190);
    const targetX =
      preferredPos?.x ?? Math.max(VIEWPORT_MARGIN, window.innerWidth - w - 18);
    const targetY =
      preferredPos?.y ?? Math.max(60, window.innerHeight - h - 18);
    const safe = resolveSafePosition(targetX, targetY, w, h);
    setPosition(safe);
  }, [minimized]);

  // Reposition cleanly when video appears, toggles minimise, chat opens/closes, or window resizes
  useLayoutEffect(() => {
    if (!showFloatingVideo) return;
    const raf = window.requestAnimationFrame(() => {
      placeSafely(position);
    });
    const handleResize = () => placeSafely(position);
    window.addEventListener('resize', handleResize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', handleResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showFloatingVideo, minimized, camOn, partnerCamOn, layoutSignal]);

  // Pointer drag handlers for floating video window/pill
  const handleDragStart = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('button')) return;
    const el = floatingRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    };
    e.preventDefault();

    const handleMove = (ev) => {
      if (!dragRef.current) return;
      const nextX = ev.clientX - dragRef.current.offsetX;
      const nextY = ev.clientY - dragRef.current.offsetY;
      const maxX = Math.max(
        VIEWPORT_MARGIN,
        window.innerWidth - dragRef.current.width - VIEWPORT_MARGIN
      );
      const maxY = Math.max(
        52,
        window.innerHeight - dragRef.current.height - VIEWPORT_MARGIN
      );
      setPosition({
        x: Math.min(Math.max(nextX, VIEWPORT_MARGIN), maxX),
        y: Math.min(Math.max(nextY, 52), maxY),
      });
    };

    const handleUp = (ev) => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      if (!dragRef.current) return;
      const dropX = ev.clientX - dragRef.current.offsetX;
      const dropY = ev.clientY - dragRef.current.offsetY;
      const safe = resolveSafePosition(
        dropX,
        dropY,
        dragRef.current.width,
        dragRef.current.height
      );
      dragRef.current = null;
      setPosition(safe);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  // Close pre-join popover on Escape
  useEffect(() => {
    if (!joinPopoverOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onCloseJoinPopover?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [joinPopoverOpen, onCloseJoinPopover]);

  const connectionLabel =
    callStatus === 'connected'
      ? 'Connected'
      : callStatus === 'reconnecting'
        ? 'Reconnecting...'
        : partnerPeer
          ? 'Connecting...'
          : 'Waiting';

  return (
    <>
      {/* Single remote audio element: NEVER duplicated; inactive when !inCall */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        style={{ display: 'none' }}
      />

      {/* Pre-join popover (anchored top-right below the Call icon button) */}
      {joinPopoverOpen && !inCall && (
        <div
          className="call-join-popover"
          role="dialog"
          aria-label="Join study room call"
        >
          <div className="call-join-popover-title">
            <PhoneIcon size={15} />
            <span>
              {partnerPeer
                ? `${partnerPeer.name || partnerName || 'Partner'} is in the call`
                : 'Start a peer-to-peer call'}
            </span>
          </div>
          <p className="call-join-popover-note">
            Camera and microphone start off. Nothing is recorded or stored. A
            direct peer-to-peer call can reveal your IP address to your partner
            {hasTurn ? ' (TURN relay configured)' : ''}.
          </p>
          <div className="call-join-popover-actions">
            <button
              type="button"
              className="btn-secondary stage-retry-btn"
              onClick={onCloseJoinPopover}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn stage-retry-btn"
              onClick={onJoinCall}
            >
              Join call
            </button>
          </div>
        </div>
      )}

      {/* Slim transient alert strip ONLY when there is a real error or notice */}
      {(callError || callNotice) && (
        <div
          className={`study-call-toast ${callError ? 'error' : 'info'}`}
          role={callError ? 'alert' : 'status'}
        >
          <span>{callError || callNotice}</span>
          <button
            type="button"
            className="btn-ghost"
            onClick={callError ? onDismissError : onDismissNotice}
            aria-label="Dismiss call notification"
          >
            &times;
          </button>
        </div>
      )}

      {/* Draggable, minimisable floating video — ONLY when at least one camera is ON */}
      {showFloatingVideo && (
        <div
          ref={floatingRef}
          className={`floating-video-shell ${minimized ? 'is-minimized' : ''}`}
          style={
            position
              ? { left: `${position.x}px`, top: `${position.y}px` }
              : { right: '18px', bottom: '18px' }
          }
          role="region"
          aria-label="Floating call video"
        >
          {minimized ? (
            <div
              className="floating-video-pill"
              onPointerDown={handleDragStart}
              title="Drag to move floating video"
            >
              <span className="floating-drag-grip">
                <GripHorizontalIcon size={14} />
              </span>
              {camOn ? (
                <span
                  className="floating-pill-cam-live"
                  title="Your camera is still streaming"
                >
                  <span className="status-dot err pulse-dot" />
                  <VideoIcon size={13} />
                  <span>Your cam is ON</span>
                </span>
              ) : (
                <span className="floating-pill-label">
                  <VideoIcon size={13} />
                  <span>{partnerPeer?.name || 'Partner'} video</span>
                </span>
              )}
              <button
                type="button"
                className="icon-btn icon-btn-xs"
                onClick={() => setMinimized(false)}
                aria-label="Show floating video"
                title="Show video"
              >
                <Maximize2Icon size={13} />
              </button>
            </div>
          ) : (
            <>
              <div
                className="floating-video-header"
                onPointerDown={handleDragStart}
                title="Drag to move floating video"
              >
                <span className="floating-video-header-left">
                  <GripHorizontalIcon size={14} />
                  <span
                    className={`status-dot ${
                      callStatus === 'connected' ? 'ok' : 'warn pulse-dot'
                    }`}
                  />
                  <span className="floating-video-status">{connectionLabel}</span>
                </span>
                <button
                  type="button"
                  className="icon-btn icon-btn-xs"
                  onClick={() => setMinimized(true)}
                  aria-label="Minimise floating video"
                  title="Minimise video"
                >
                  <Minimize2Icon size={13} />
                </button>
              </div>

              <div
                className={`floating-video-grid ${
                  camOn && partnerCamOn ? 'two-up' : 'one-up'
                }`}
              >
                {partnerCamOn && (
                  <SilentVideoTile
                    stream={remoteStream}
                    mirror={false}
                    name={partnerPeer?.name || partnerName || 'Partner'}
                    color={partnerPeer?.color || '#4fc1ff'}
                    micOn={Boolean(partnerPeer?.micOn)}
                    camOn={partnerCamOn}
                  />
                )}
                {camOn && (
                  <SilentVideoTile
                    stream={localVideoStream}
                    mirror
                    name={`${localName} (You)`}
                    color={localColor}
                    micOn={micOn}
                    camOn={camOn}
                  />
                )}
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
