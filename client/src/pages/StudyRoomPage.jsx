import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import * as Y from 'yjs';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import CollaborativeEditor from '../components/CollaborativeEditor.jsx';
import StudyCallDock from '../components/StudyCallDock.jsx';
import StudyChatPanel from '../components/StudyChatPanel.jsx';
import {
  createChunkReceiver,
  emitYjsChunked,
} from '../utils/yjsChunkTransport.js';

// Lazy-loaded ONLY when the user opens Shared Notepad (keeps initial Study Room load fast)
const SharedNotepad = lazy(() => import('../components/SharedNotepad.jsx'));
import {
  ArrowLeftIcon,
  CopyIcon,
  FileTextIcon,
  MessageSquareIcon,
  MicIcon,
  MicOffIcon,
  MoreHorizontalIcon,
  PhoneIcon,
  PhoneOffIcon,
  RefreshCwIcon,
  Trash2Icon,
  UserMinusIcon,
  VideoIcon,
  VideoOffIcon,
} from '../components/StudyIcons.jsx';
import TestInputPanel from '../components/TestInputPanel.jsx';
import ResultPanel from '../components/ResultPanel.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useStudyCall } from '../hooks/useStudyCall.js';
import { useWorkspaceLayout } from '../utils/useWorkspaceLayout.js';
import { authFetch, getStoredToken } from '../utils/authFetch.js';
import {
  formatParamForInput,
  getDefaultInputText,
  parseFreeformArgs,
  parseParamValue,
} from '../utils/inputParser.js';
import { validateParamConstraints } from '../utils/constraintValidator.js';
import {
  runCodeInWorker,
  runSeedTestInWorker,
} from '../utils/runInWorker.js';
import {
  compileCppSolution,
  ensureCppCompilerReady,
  isCppCompilerReady,
  runCompiledCppTest,
} from '../utils/cppRunner.js';
import {
  compileJavaSolution,
  ensureJavaCompilerReady,
  isJavaCompilerReady,
  runCompiledJavaTest,
} from '../utils/javaRunner.js';
import {
  compilePythonSolution,
  ensurePythonRuntimeReady,
  isPythonRuntimeReady,
  runCompiledPythonTest,
} from '../utils/pythonRunner.js';
import {
  SUPPORTED_LANGUAGES,
  getFileNameForLanguage,
  getLanguageMeta,
  getStarterCodeForLanguage,
  normalizeLanguage,
} from '../utils/languages.js';
import { areOutputsEqual } from '../utils/compareOutputs.js';

function formatValue(val) {
  if (val === undefined) return 'undefined';
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function buildInitialParamInputs(problem) {
  const map = {};
  const firstExample = problem?.examples?.[0] || problem?.tests?.[0];
  for (const param of problem?.params || []) {
    if (
      firstExample &&
      firstExample.input &&
      Object.prototype.hasOwnProperty.call(firstExample.input, param.name)
    ) {
      map[param.name] = formatParamForInput(
        firstExample.input[param.name],
        param.type
      );
    } else {
      map[param.name] = getDefaultInputText(param.type);
    }
  }
  return map;
}

function buildSignatureText(problem) {
  if (!problem?.functionName) return '';
  const args = (problem.params || [])
    .map((p) => `${p.name}: ${p.type}`)
    .join(', ');
  return `function ${problem.functionName}(${args})${
    problem.returnType ? ` -> ${problem.returnType}` : ''
  }`;
}

export default function StudyRoomPage() {
  const { roomCode: urlRoomCode } = useParams();
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();

  const [room, setRoom] = useState(null);
  const [rtcConfig, setRtcConfig] = useState(null);
  const [problem, setProblem] = useState(null);
  const [loading, setLoading] = useState(true);
  const [roomError, setRoomError] = useState(null);
  const [kickedMessage, setKickedMessage] = useState(null);

  // Realtime collaboration state
  const [connectionState, setConnectionState] = useState('connecting'); // 'connecting' | 'connected' | 'reconnecting' | 'disconnected'
  const [participants, setParticipants] = useState([]);
  const [notepadOpen, setNotepadOpen] = useState(false);
  const [notepadNotice, setNotepadNotice] = useState('');
  const [notepadUsage, setNotepadUsage] = useState(null);
  const [savedAt, setSavedAt] = useState(null);
  const [savingNow, setSavingNow] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [hostActionBusy, setHostActionBusy] = useState(false);
  const [hostNotice, setHostNotice] = useState('');
  const [syncWarning, setSyncWarning] = useState('');
  const [partnerRunStatus, setPartnerRunStatus] = useState(null);

  // Call & Chat state (camera & mic OFF by default; no auto-join)
  const [liveSocket, setLiveSocket] = useState(null);
  const [syncedCallPeers, setSyncedCallPeers] = useState([]);
  const [joinPopoverOpen, setJoinPopoverOpen] = useState(false);
  const [roomMenuOpen, setRoomMenuOpen] = useState(false);
  const [videoAutoCollapsed, setVideoAutoCollapsed] = useState(false);
  const [notepadAutoCollapsed, setNotepadAutoCollapsed] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [chatError, setChatError] = useState('');

  // Shared Yjs doc + Awareness (persists across disconnects/reconnects and React StrictMode!)
  const [collabSession, setCollabSession] = useState(null); // { ydoc, awareness }
  const socketRef = useRef(null);
  const roomSyncedRef = useRef(false);
  const activeRoomCodeRef = useRef(urlRoomCode);
  const latestCodeRef = useRef('');
  const flushLocalUpdatesRef = useRef(null);
  const flushNotepadUpdatesRef = useRef(null);
  const isChatVisibleRef = useRef(false);
  const endCallLocalRef = useRef(null);
  const roomMenuRef = useRef(null);
  const prevVideoShowingRef = useRef(false);
  const prevNotepadOpenRef = useRef(false);

  // Local Web Worker runner state (never modifies solo attempts!)
  const [language, setLanguage] = useState('javascript');
  const [compilerStatus, setCompilerStatus] = useState(null);
  const [runningMessage, setRunningMessage] = useState('');
  const [rawInputs, setRawInputs] = useState({});
  const [freeformArgsText, setFreeformArgsText] = useState('');
  const [bottomTab, setBottomTab] = useState('input');
  const [running, setRunning] = useState(false);
  const [activeMode, setActiveMode] = useState(null);
  const [runResult, setRunResult] = useState(null);
  const [submitResult, setSubmitResult] = useState(null);

  // Persistent split layout & narrow-screen pane switcher
  const {
    workspaceRef,
    editorColumnRef,
    leftPercent,
    drawerPercent,
    questionCollapsed,
    toggleQuestionCollapsed,
    draggingAxis,
    startColDrag,
    startRowDrag,
    resetLeftSplit,
    resetDrawerSplit,
  } = useWorkspaceLayout();
  const [mobilePane, setMobilePane] = useState('code'); // 'question' | 'code' | 'results' | 'chat'

  // WebRTC 1-on-1 call hook (never connects or plays audio until user clicks Join call)
  const call = useStudyCall({
    socket: liveSocket,
    roomCode: room?.roomCode || urlRoomCode,
    role: room?.role || 'guest',
    userId: user?._id || '',
    rtcConfig,
    initialCallPeers: syncedCallPeers,
  });

  useEffect(() => {
    endCallLocalRef.current = call.endCallLocal;
  }, [call.endCallLocal]);

  // Auto-collapse question pane while video is showing; restore exact pre-video layout when video stops.
  const isVideoShowing =
    call.inCall && (call.camOn || Boolean(call.partnerPeer?.camOn));
  useEffect(() => {
    const wasShowing = prevVideoShowingRef.current;
    prevVideoShowingRef.current = isVideoShowing;
    if (!wasShowing && isVideoShowing) {
      if (!questionCollapsed) {
        setVideoAutoCollapsed(true);
      }
    } else if (wasShowing && !isVideoShowing) {
      setVideoAutoCollapsed(false);
    }
  }, [isVideoShowing, questionCollapsed]);

  // Auto-collapse question pane whenever Shared Notepad opens; restore layout when it closes.
  useEffect(() => {
    const wasOpen = prevNotepadOpenRef.current;
    prevNotepadOpenRef.current = notepadOpen;
    if (!wasOpen && notepadOpen) {
      if (!questionCollapsed) {
        setNotepadAutoCollapsed(true);
      }
    } else if (wasOpen && !notepadOpen) {
      setNotepadAutoCollapsed(false);
    }
  }, [notepadOpen, questionCollapsed]);

  const effectiveQuestionCollapsed =
    questionCollapsed || videoAutoCollapsed || notepadAutoCollapsed;

  function handleToggleOrRestoreQuestion() {
    if (videoAutoCollapsed || notepadAutoCollapsed) {
      setVideoAutoCollapsed(false);
      setNotepadAutoCollapsed(false);
      return;
    }
    toggleQuestionCollapsed();
  }

  // Close "..." room options menu on outside click or Escape
  useEffect(() => {
    if (!roomMenuOpen) return undefined;
    const onPointerDown = (e) => {
      if (roomMenuRef.current && !roomMenuRef.current.contains(e.target)) {
        setRoomMenuOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setRoomMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [roomMenuOpen]);

  // Close pre-join popover once user enters the call
  useEffect(() => {
    if (call.inCall) setJoinPopoverOpen(false);
  }, [call.inCall]);

  // Track whether Chat is currently visible on screen (desktop drawer OR mobile Chat tab)
  useEffect(() => {
    const isNarrow =
      typeof window !== 'undefined' && window.innerWidth <= 860;
    const visible = isNarrow ? mobilePane === 'chat' : chatOpen;
    isChatVisibleRef.current = visible;
    if (visible) {
      setUnreadChatCount(0);
    }
  }, [chatOpen, mobilePane]);

  // Keep ref aligned when host rotates link cleanly without remounting
  useEffect(() => {
    activeRoomCodeRef.current = urlRoomCode;
  }, [urlRoomCode]);

  // 1. Load room metadata + scoped problem via REST
  useEffect(() => {
    if (authLoading || !user) return;

    // If the host just rotated the link and navigated in-place, don't tear down the live Y.Doc
    if (room && room.roomCode === urlRoomCode && collabSession) {
      return;
    }

    let cancelled = false;
    setLoading(true);
    setRoomError(null);
    setKickedMessage(null);
    setCollabSession(null);
    setPartnerRunStatus(null);
    setRunResult(null);
    setSubmitResult(null);

    async function loadRoom() {
      try {
        const res = await authFetch(
          `/api/rooms/${encodeURIComponent(urlRoomCode)}`
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `Could not open study room (HTTP ${res.status})`);
        }
        if (cancelled) return;

        setRoom(data.room);
        setRtcConfig(data.rtcConfig || null);
        setProblem(data.problem);
        setChatMessages([]);
        setUnreadChatCount(0);
        setChatError('');
        setSyncedCallPeers([]);
        const roomLang = normalizeLanguage(data.room?.language);
        setLanguage(roomLang);
        if (roomLang === 'cpp' && !isCppCompilerReady()) {
          ensureCppCompilerReady({
            onProgress: (info) => setCompilerStatus(info),
          }).catch(() => {});
        }
        setRawInputs(buildInitialParamInputs(data.problem));
        setFreeformArgsText('');
        activeRoomCodeRef.current = data.room.roomCode;

        const ydoc = new Y.Doc();
        const notepadYdoc = new Y.Doc();
        const awareness = new Awareness(ydoc);
        setCollabSession({ ydoc, notepadYdoc, awareness });
      } catch (err) {
        if (!cancelled) {
          setRoomError(err.message || 'Could not load study room.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadRoom();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlRoomCode, user?._id, authLoading]);

  // 2. Connect Socket.IO and run two-way Yjs state-vector merge on join & reconnect
  useEffect(() => {
    if (!collabSession || !user || kickedMessage) return;

    const { ydoc, awareness } = collabSession;
    const token = getStoredToken();
    if (!token) return;

    const socket = io('/', {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });
    socketRef.current = socket;
    setLiveSocket(socket);

    const sendJoinWithStateVector = () => {
      roomSyncedRef.current = false;
      setConnectionState('connected');
      const sv = Y.encodeStateVector(ydoc);
      socket.emit('room:join', {
        roomCode: activeRoomCodeRef.current,
        stateVector: Array.from(sv),
      });
    };

    let pendingLocalUpdates = [];
    let batchFlushTimer = null;
    let resyncTimer = null;
    let skipOversizedPushOnce = false;

    const flushPendingLocalUpdates = () => {
      if (batchFlushTimer) {
        clearTimeout(batchFlushTimer);
        batchFlushTimer = null;
      }
      if (pendingLocalUpdates.length === 0) return;
      if (!socket.connected || !roomSyncedRef.current) return;

      const merged =
        pendingLocalUpdates.length === 1
          ? pendingLocalUpdates[0]
          : Y.mergeUpdates(pendingLocalUpdates);
      pendingLocalUpdates = [];

      emitYjsChunked(socket, 'yjs', activeRoomCodeRef.current, merged);
    };
    flushLocalUpdatesRef.current = flushPendingLocalUpdates;

    const codeChunkReceiver = createChunkReceiver((fullBytes) => {
      Y.applyUpdate(ydoc, fullBytes, 'remote');
    });

    socket.on('connect', sendJoinWithStateVector);

    socket.on('disconnect', () => {
      roomSyncedRef.current = false;
      setConnectionState('reconnecting');
    });

    socket.on('connect_error', (err) => {
      roomSyncedRef.current = false;
      setConnectionState('reconnecting');
      if (err?.message?.toLowerCase().includes('session')) {
        setRoomError(err.message);
      }
    });

    // Two-way Yjs merge on join AND reconnect — never wipes local offline edits!
    socket.on('room:sync', (payload) => {
      if (payload.update && payload.update.byteLength > 0) {
        Y.applyUpdate(ydoc, new Uint8Array(payload.update), 'remote');
      }

      // Mark joined before flushing local offline diff so live updates stay in order
      roomSyncedRef.current = true;
      pendingLocalUpdates = [];

      // Send any offline or pre-sync local edits that the server is missing
      // (unless we just resynced after an oversized-paste rejection to avoid looping).
      if (payload.serverStateVector && !skipOversizedPushOnce) {
        const clientDiff = Y.encodeStateAsUpdate(
          ydoc,
          new Uint8Array(payload.serverStateVector)
        );
        // An empty Yjs update is 2 bytes ([0, 0]); only emit when real edits exist
        if (clientDiff.byteLength > 2) {
          emitYjsChunked(socket, 'yjs', activeRoomCodeRef.current, clientDiff);
        }
      }
      skipOversizedPushOnce = false;

      awareness.setLocalStateField('user', {
        name: user.name,
        color: payload.color || '#ff6b6b',
      });
      const awarenessBytes = encodeAwarenessUpdate(awareness, [ydoc.clientID]);
      socket.emit('awareness:update', {
        roomCode: activeRoomCodeRef.current,
        update: awarenessBytes,
        clientId: ydoc.clientID,
      });

      setParticipants(payload.participants || []);
      setRoom((prev) =>
        prev
          ? {
              ...prev,
              role: payload.role || prev.role,
              guest: payload.guest !== undefined ? payload.guest : prev.guest,
            }
          : prev
      );
      if (payload.language) {
        const syncedLang = normalizeLanguage(payload.language);
        setLanguage(syncedLang);
        if (syncedLang === 'cpp' && !isCppCompilerReady()) {
          ensureCppCompilerReady({
            onProgress: (info) => setCompilerStatus(info),
          }).catch(() => {});
        } else if (syncedLang === 'java' && !isJavaCompilerReady()) {
          ensureJavaCompilerReady({
            onProgress: (info) => setCompilerStatus(info),
          }).catch(() => {});
        } else if (syncedLang === 'python' && !isPythonRuntimeReady()) {
          ensurePythonRuntimeReady({
            onProgress: (info) => setCompilerStatus(info),
          }).catch(() => {});
        }
      }
      if (payload.notepadOpen) {
        setNotepadOpen(true);
      }
      if (payload.notepadUsage) {
        setNotepadUsage(payload.notepadUsage);
      }
      if (payload.lastRunStatus && payload.lastRunStatus.userId !== user._id) {
        setPartnerRunStatus(payload.lastRunStatus);
      }
      if (Array.isArray(payload.callPeers)) {
        setSyncedCallPeers(payload.callPeers);
      }
      if (Array.isArray(payload.chatMessages)) {
        setChatMessages(payload.chatMessages);
      }
    });

    // Never silently lose edits when the server rejects a Yjs update (rate limit or size cap):
    // show a clear warning and trigger a two-way Yjs state-vector resync.
    socket.on('room:resync-needed', ({ code, reason, retryAfterMs } = {}) => {
      if (batchFlushTimer) {
        clearTimeout(batchFlushTimer);
        batchFlushTimer = null;
      }
      pendingLocalUpdates = [];
      roomSyncedRef.current = false;

      const isSizeRejection =
        code === 'YJS_UPDATE_TOO_LARGE' || code === 'ROOM_DOC_TOO_LARGE';
      skipOversizedPushOnce = isSizeRejection;

      setSyncWarning(
        isSizeRejection
          ? `${reason || 'Edit exceeded study room size limit.'} Your editor has been resynced; trim large pastes to keep syncing.`
          : reason ||
              'Sync limit reached — resyncing your editor with the study room.'
      );

      if (resyncTimer) clearTimeout(resyncTimer);
      const waitMs = Math.min(Math.max(Number(retryAfterMs) || 300, 150), 5000);
      resyncTimer = setTimeout(() => {
        resyncTimer = null;
        if (socket.connected) {
          sendJoinWithStateVector();
        }
      }, waitMs);
    });

    socket.on('yjs:update', ({ update }) => {
      if (!update) return;
      Y.applyUpdate(ydoc, new Uint8Array(update), 'remote');
    });

    socket.on('yjs:chunk', codeChunkReceiver.handleChunk);

    socket.on('awareness:update', ({ update }) => {
      if (!update) return;
      applyAwarenessUpdate(awareness, new Uint8Array(update), 'remote');
    });

    socket.on('awareness:remove', ({ clientIds }) => {
      if (Array.isArray(clientIds) && clientIds.length > 0) {
        removeAwarenessStates(awareness, clientIds, 'remote');
      }
    });

    socket.on('room:presence', ({ participants: nextList, guest }) => {
      if (Array.isArray(nextList)) {
        setParticipants(nextList);
      }
      if (guest !== undefined) {
        setRoom((prev) => (prev ? { ...prev, guest } : prev));
      }
    });

    socket.on('notepad:toggled', ({ open, byName }) => {
      if (open) {
        setNotepadNotice(`${byName} opened the shared notepad`);
      } else {
        setNotepadNotice(`${byName} hid the shared notepad`);
      }
    });

    socket.on('room:language', ({ language: nextLang, byName }) => {
      const normalized = normalizeLanguage(nextLang);
      setLanguage(normalized);
      setHostNotice(`${byName} switched language to ${getLanguageMeta(normalized).label}`);
      if (normalized === 'cpp' && !isCppCompilerReady()) {
        ensureCppCompilerReady({
          onProgress: (info) => setCompilerStatus(info),
        }).catch(() => {});
      } else if (normalized === 'java' && !isJavaCompilerReady()) {
        ensureJavaCompilerReady({
          onProgress: (info) => setCompilerStatus(info),
        }).catch(() => {});
      } else if (normalized === 'python' && !isPythonRuntimeReady()) {
        ensurePythonRuntimeReady({
          onProgress: (info) => setCompilerStatus(info),
        }).catch(() => {});
      }
    });

    socket.on('run:status', (status) => {
      setPartnerRunStatus(status);
    });

    socket.on('room:saved', ({ savedAt: ts }) => {
      if (ts) setSavedAt(ts);
    });

    socket.on('chat:message', ({ message } = {}) => {
      if (!message || !message.id) return;
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === message.id)) return prev;
        return [...prev, message].slice(-200);
      });
      if (message.senderId !== user._id && !isChatVisibleRef.current) {
        setUnreadChatCount((count) => count + 1);
      }
    });

    socket.on('chat:cleared', () => {
      setChatMessages([]);
      setUnreadChatCount(0);
      setChatError('');
    });

    socket.on('chat:error', ({ error } = {}) => {
      if (error) setChatError(error);
    });

    socket.on('room:link-rotated', ({ roomCode: nextCode }) => {
      if (!nextCode) return;
      activeRoomCodeRef.current = nextCode;
      setRoom((prev) => (prev ? { ...prev, roomCode: nextCode, guest: null } : prev));
      setChatMessages([]);
      setUnreadChatCount(0);
      setSyncedCallPeers([]);
      navigate(`/study/${encodeURIComponent(nextCode)}`, { replace: true });
    });

    socket.on('room:kicked', ({ reason }) => {
      endCallLocalRef.current?.(reason || 'Removed from study room.', {
        emitLeave: false,
        clearPeers: true,
      });
      setChatMessages([]);
      setUnreadChatCount(0);
      setKickedMessage(
        reason || 'You were removed from this study room by the host.'
      );
      socket.disconnect();
    });

    socket.on('room:deleted', ({ reason }) => {
      endCallLocalRef.current?.(reason || 'Study room deleted.', {
        emitLeave: false,
        clearPeers: true,
      });
      setChatMessages([]);
      setUnreadChatCount(0);
      setKickedMessage(
        reason || 'This study room was deleted by the host.'
      );
      socket.disconnect();
    });

    socket.on('room:error', ({ error }) => {
      if (error) setRoomError(error);
    });

    // Micro-batch rapid local Yjs edits (25ms) so fast typing stays smooth and
    // well within socket burst limits; edits while disconnected stay in ydoc and
    // flush automatically via two-way room:sync diff.
    const handleLocalDocUpdate = (update, origin) => {
      if (origin === 'remote') return;
      if (!socket.connected || !roomSyncedRef.current) return;
      pendingLocalUpdates.push(update);
      if (pendingLocalUpdates.length >= 25) {
        flushPendingLocalUpdates();
      } else if (!batchFlushTimer) {
        batchFlushTimer = setTimeout(flushPendingLocalUpdates, 25);
      }
    };
    ydoc.on('update', handleLocalDocUpdate);

    // Forward local cursor/selection awareness updates from y-monaco
    const handleAwarenessUpdate = ({ added, updated, removed }, origin) => {
      if (origin === 'remote') return;
      const changed = [...added, ...updated, ...removed];
      if (changed.length === 0 || !socket.connected || !roomSyncedRef.current) return;
      const bytes = encodeAwarenessUpdate(awareness, changed);
      socket.emit('awareness:update', {
        roomCode: activeRoomCodeRef.current,
        update: bytes,
        clientId: ydoc.clientID,
      });
    };
    awareness.on('update', handleAwarenessUpdate);

    return () => {
      // Important: Do NOT destroy ydoc/awareness here — React <StrictMode> runs this
      // cleanup and immediately remounts with the same collabSession!
      if (batchFlushTimer) clearTimeout(batchFlushTimer);
      if (resyncTimer) clearTimeout(resyncTimer);
      flushPendingLocalUpdates();
      flushLocalUpdatesRef.current = null;
      codeChunkReceiver.clear();
      roomSyncedRef.current = false;
      ydoc.off('update', handleLocalDocUpdate);
      awareness.off('update', handleAwarenessUpdate);
      socket.disconnect();
      socketRef.current = null;
      setLiveSocket(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collabSession, user?._id]);

  const handleCodeChange = useCallback((nextCode) => {
    latestCodeRef.current = nextCode;
  }, []);

  // Validate typed inputs & constraints for local Web Worker Run
  const parsedParams = useMemo(() => {
    const map = {};
    for (const param of problem?.params || []) {
      const parsed = parseParamValue(
        rawInputs[param.name] ?? '',
        param.type,
        param.name
      );
      if (!parsed.ok) {
        map[param.name] = parsed;
        continue;
      }
      const constraintError = validateParamConstraints(
        param.name,
        parsed.value,
        param.type,
        problem?.constraints || []
      );
      map[param.name] = constraintError
        ? { ok: false, error: constraintError }
        : parsed;
    }
    return map;
  }, [problem, rawInputs]);

  const freeformParsed = useMemo(
    () => parseFreeformArgs(freeformArgsText),
    [freeformArgsText]
  );

  const hasInputError = useMemo(() => {
    if (!problem) return false;
    if ((problem.params || []).length > 0) {
      return problem.params.some((p) => !parsedParams[p.name]?.ok);
    }
    return !freeformParsed.ok;
  }, [problem, parsedParams, freeformParsed]);

  function handleChangeParam(name, text) {
    setRawInputs((prev) => ({ ...prev, [name]: text }));
  }

  function emitRunStatus(payload) {
    if (socketRef.current?.connected) {
      socketRef.current.emit('run:status', {
        roomCode: activeRoomCodeRef.current,
        ...payload,
      });
    }
  }

  function handleToggleNotepad() {
    setNotepadOpen((prev) => {
      const next = !prev;
      setNotepadNotice('');
      if (socketRef.current?.connected) {
        socketRef.current.emit('notepad:toggle', {
          roomCode: activeRoomCodeRef.current,
          open: next,
        });
      }
      return next;
    });
  }

  function handleSaveNow() {
    if (!socketRef.current?.connected || savingNow) return;
    flushLocalUpdatesRef.current?.();
    flushNotepadUpdatesRef.current?.();
    setSavingNow(true);
    socketRef.current.emit(
      'room:save-now',
      { roomCode: activeRoomCodeRef.current },
      (ack) => {
        setSavingNow(false);
        if (ack?.savedAt) setSavedAt(ack.savedAt);
      }
    );
  }

  async function handleCopyLink() {
    const link = `${window.location.origin}/study/${activeRoomCodeRef.current}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedLink(true);
      setHostNotice('Room link copied to clipboard.');
      setTimeout(() => {
        setCopiedLink(false);
        setHostNotice((prev) =>
          prev === 'Room link copied to clipboard.' ? '' : prev
        );
      }, 2000);
    } catch {
      window.prompt('Copy this study room link:', link);
    }
  }

  function handleToggleChat() {
    const isNarrow =
      typeof window !== 'undefined' && window.innerWidth <= 860;
    if (isNarrow) {
      setMobilePane((prev) => (prev === 'chat' ? 'code' : 'chat'));
      setUnreadChatCount(0);
      return;
    }
    setChatOpen((prev) => {
      const next = !prev;
      if (next) setUnreadChatCount(0);
      return next;
    });
  }

  function handleSendChatMessage(text) {
    return new Promise((resolve) => {
      if (!socketRef.current?.connected) {
        setChatError('Not connected to study room yet.');
        resolve(false);
        return;
      }
      setChatError('');
      socketRef.current.emit(
        'chat:send',
        { roomCode: activeRoomCodeRef.current, text },
        (ack) => {
          if (ack?.ok) {
            resolve(true);
          } else {
            setChatError(ack?.error || 'Could not send message.');
            resolve(false);
          }
        }
      );
    });
  }

  async function handleRemoveGuest({ rotateLink = false } = {}) {
    if (!room || room.role !== 'host' || hostActionBusy) return;
    const confirmText = rotateLink
      ? room.guest
        ? `Remove ${room.guest.name} and create a new link? The old link, active call, and room chat will end immediately.`
        : 'Create a new room link? The old link will stop working and room chat will be cleared.'
      : `Remove ${room.guest?.name || 'this guest'} from the room? Their access, active call, and room chat will end immediately.`;
    if (!window.confirm(confirmText)) return;

    setRoomMenuOpen(false);
    setHostActionBusy(true);
    setHostNotice('');

    try {
      const endpoint = rotateLink
        ? `/api/rooms/${encodeURIComponent(activeRoomCodeRef.current)}/rotate-link`
        : `/api/rooms/${encodeURIComponent(activeRoomCodeRef.current)}/remove-guest`;

      const res = await authFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rotateLink }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Action failed (HTTP ${res.status})`);
      }

      // Host's own browser closes the call and clears chat immediately —
      // never relying on the guest's browser to disconnect or send call:leave.
      call.endCallLocal(
        rotateLink
          ? 'Room link rotated — call ended.'
          : 'Guest removed — call ended.',
        { emitLeave: false, clearPeers: true }
      );
      setSyncedCallPeers([]);
      setChatMessages([]);
      setUnreadChatCount(0);
      setChatError('');

      if (rotateLink && data.roomCode) {
        activeRoomCodeRef.current = data.roomCode;
        setRoom((prev) =>
          prev ? { ...prev, roomCode: data.roomCode, guest: null } : prev
        );
        navigate(`/study/${encodeURIComponent(data.roomCode)}`, { replace: true });
        setHostNotice(
          data.removed
            ? 'Guest removed and a new room link was created. Old link no longer works.'
            : 'Created a new room link. Old link no longer works.'
        );
      } else {
        setRoom((prev) => (prev ? { ...prev, guest: null } : prev));
        setHostNotice('Guest removed from the room immediately.');
      }
      setPartnerRunStatus(null);
    } catch (err) {
      setHostNotice(err.message || 'Could not update room.');
    } finally {
      setHostActionBusy(false);
    }
  }

  async function handleDeleteRoom() {
    if (!room || room.role !== 'host' || hostActionBusy) return;
    const confirmed = window.confirm(
      'Delete this study room? The room link will stop working for both people (any saved shared notepad stays in History).'
    );
    if (!confirmed) return;

    setRoomMenuOpen(false);
    setHostActionBusy(true);
    setHostNotice('');
    try {
      call.endCallLocal('', { emitLeave: true, clearPeers: true });
      const res = await authFetch(
        `/api/rooms/${encodeURIComponent(activeRoomCodeRef.current)}`,
        { method: 'DELETE' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Delete failed (HTTP ${res.status})`);
      }
      navigate('/study', { replace: true });
    } catch (err) {
      setHostNotice(err.message || 'Could not delete study room.');
      setHostActionBusy(false);
    }
  }

  function handleLanguageChange(nextLangRaw) {
    const nextLang = normalizeLanguage(nextLangRaw);
    if (nextLang === language || !problem) return;

    const nextStarter = getStarterCodeForLanguage(problem, nextLang).replace(
      /\r\n|\r/g,
      '\n'
    );

    // Save the current language's code inside the shared Y.Doc (`codeByLang` map)
    // and swap the editor to either previously saved code for `nextLang` or its boilerplate.
    if (collabSession?.ydoc) {
      const yCode = collabSession.ydoc.getText('code');
      const yCodeByLang = collabSession.ydoc.getMap('codeByLang');
      const currentFull = yCode.toString().replace(/\r\n|\r/g, '\n');
      const savedNext = yCodeByLang.get(nextLang);
      const nextCode =
        typeof savedNext === 'string' && savedNext.trim()
          ? savedNext.replace(/\r\n|\r/g, '\n')
          : nextStarter;

      collabSession.ydoc.transact(() => {
        if (currentFull.trim()) {
          yCodeByLang.set(language, currentFull);
        }
        if (yCode.length > 0) yCode.delete(0, yCode.length);
        yCode.insert(0, nextCode);
      });
      latestCodeRef.current = nextCode;
    }

    setLanguage(nextLang);
    setRunResult(null);
    setSubmitResult(null);
    if (socketRef.current?.connected) {
      socketRef.current.emit('room:language', {
        roomCode: activeRoomCodeRef.current,
        language: nextLang,
      });
    }
    if (nextLang === 'cpp') {
      ensureCppCompilerReady({
        onProgress: (info) => setCompilerStatus(info),
      }).catch((err) => {
        setCompilerStatus({
          phase: 'error',
          percent: 0,
          message: err.message || 'Failed to load C++ compiler.',
        });
      });
    } else if (nextLang === 'java') {
      ensureJavaCompilerReady({
        onProgress: (info) => setCompilerStatus(info),
      }).catch((err) => {
        setCompilerStatus({
          phase: 'error',
          percent: 0,
          message: err.message || 'Failed to load Java compiler.',
        });
      });
    } else if (nextLang === 'python') {
      ensurePythonRuntimeReady({
        onProgress: (info) => setCompilerStatus(info),
      }).catch((err) => {
        setCompilerStatus({
          phase: 'error',
          percent: 0,
          message: err.message || 'Failed to load Python 3 runtime.',
        });
      });
    } else {
      setCompilerStatus(null);
    }
  }

  /**
   * Run shared code in browser Web Worker (3s timeout).
   * Broadcasts status to partner; NEVER updates either user's solo Attempt.
   */
  async function handleRun() {
    if (!problem || running) return;
    if (hasInputError) {
      setBottomTab('input');
      return;
    }

    const code = latestCodeRef.current;
    const hasTypedParams = (problem.params || []).length > 0;
    const args = hasTypedParams
      ? problem.params.map((p) => parsedParams[p.name].value)
      : freeformParsed.args;
    const inputObj = hasTypedParams
      ? Object.fromEntries(
          problem.params.map((p) => [p.name, parsedParams[p.name].value])
        )
      : null;
    const inputDisplay = hasTypedParams
      ? problem.params
          .map((p) => `${p.name} = ${formatValue(parsedParams[p.name].value)}`)
          .join(', ')
      : args.length > 0
        ? args.map(formatValue).join(', ')
        : '(no arguments)';

    setRunning(true);
    setRunningMessage('');
    setActiveMode('run');
    setBottomTab('result');
    setMobilePane('results');
    emitRunStatus({
      mode: 'run',
      state: 'running',
      summary: `Running ${getLanguageMeta(language).shortLabel} custom input...`,
    });

    if (language === 'cpp' || language === 'java' || language === 'python') {
      const isJava = language === 'java';
      const isPython = language === 'python';
      const langShort = isPython ? 'Python' : isJava ? 'Java' : 'C++';
      const compileLabel = isPython
        ? 'Checking Python 3 syntax...'
        : isJava
          ? 'Compiling Java (TeaVM)...'
          : 'Compiling C++ (gnu++23)...';

      let hasExpected = false;
      let expectedVal = undefined;
      if (inputObj && (problem.examples || []).length > 0) {
        const matchedExample = problem.examples.find((ex) =>
          areOutputsEqual(ex.input, inputObj, false)
        );
        if (matchedExample && matchedExample.expected !== undefined) {
          hasExpected = true;
          expectedVal = matchedExample.expected;
        }
      }
      if (!hasExpected && problem.referenceSolution && hasTypedParams) {
        const refExec = await runCodeInWorker({
          code: problem.referenceSolution,
          functionName: problem.functionName,
          args,
          params: problem.params || [],
          returnType: problem.returnType || '',
        });
        if (refExec.status === 'ok') {
          hasExpected = true;
          expectedVal = refExec.result;
        }
      }

      const compiled = isPython
        ? await compilePythonSolution({
            code,
            problem,
            onProgress: (info) => {
              setCompilerStatus(info);
              setRunningMessage(info.message || compileLabel);
            },
          })
        : isJava
          ? await compileJavaSolution({
              code,
              problem,
              extraCases: inputObj
                ? [{ input: inputObj, ...(hasExpected ? { expected: expectedVal } : {}) }]
                : [],
              onProgress: (info) => {
                setCompilerStatus(info);
                setRunningMessage(info.message || compileLabel);
              },
            })
          : await compileCppSolution({
              code,
              problem,
              extraCases: inputObj
                ? [{ input: inputObj, ...(hasExpected ? { expected: expectedVal } : {}) }]
                : [],
              onProgress: (info) => {
                setCompilerStatus(info);
                setRunningMessage(info.message || compileLabel);
              },
            });
      if (!compiled.ok) {
        setRunResult({
          status: 'error',
          errorName: compiled.timedOut ? 'CompileTimeout' : 'CompileError',
          error: compiled.error,
          logs: [],
          runtimeMs: 0,
          compileMs: compiled.compileMs,
          inputDisplay,
          hasExpected: false,
        });
        setRunning(false);
        setRunningMessage('');
        emitRunStatus({
          mode: 'run',
          state: 'error',
          summary: `${langShort} compile error`,
        });
        return;
      }

      setRunningMessage(`Running ${langShort} in sandbox (3s timeout)...`);
      const compiledExec = isPython
        ? await runCompiledPythonTest({
            problem,
            args,
            userCode: code,
          })
        : isJava
          ? await runCompiledJavaTest({
              wasmBytes: compiled.wasmBytes,
              runtimeJsText: compiled.runtimeJsText,
              params: problem.params || [],
              args,
              expected: hasExpected ? expectedVal : undefined,
              hasExpected,
            })
          : await runCompiledCppTest({
              wasmBytes: compiled.wasmBytes,
              params: problem.params || [],
              args,
              expected: hasExpected ? expectedVal : undefined,
            });
      setRunning(false);
      setRunningMessage('');

      if (compiledExec.status !== 'ok') {
        setRunResult({
          ...compiledExec,
          compileMs: compiled.compileMs,
          inputDisplay,
          hasExpected: false,
        });
        emitRunStatus({
          mode: 'run',
          state: compiledExec.status === 'timeout' ? 'timeout' : 'error',
          runtimeMs: compiledExec.runtimeMs,
          summary:
            compiledExec.status === 'timeout'
              ? `${langShort} Run hit Time Limit Exceeded (3s)`
              : `${langShort} Run error: ${compiledExec.error || 'Runtime error'}`,
        });
        return;
      }

      if (hasExpected) {
        const passed = areOutputsEqual(
          compiledExec.result,
          expectedVal,
          problem.anyOrder
        );
        setRunResult({
          status: 'ok',
          actual: compiledExec.result,
          expected: expectedVal,
          hasExpected: true,
          passed,
          logs: compiledExec.logs,
          runtimeMs: compiledExec.runtimeMs,
          compileMs: compiled.compileMs,
          inputDisplay,
        });
        emitRunStatus({
          mode: 'run',
          state: passed ? 'passed' : 'failed',
          runtimeMs: compiledExec.runtimeMs,
          summary: passed
            ? `${langShort} Run passed (${compiledExec.runtimeMs}ms)`
            : `${langShort} Run output differed from expected`,
        });
        return;
      }

      setRunResult({
        status: 'ok',
        actual: compiledExec.result,
        hasExpected: false,
        logs: compiledExec.logs,
        runtimeMs: compiledExec.runtimeMs,
        compileMs: compiled.compileMs,
        inputDisplay,
      });
      emitRunStatus({
        mode: 'run',
        state: 'passed',
        runtimeMs: compiledExec.runtimeMs,
        summary: `${langShort} Run finished (${compiledExec.runtimeMs}ms)`,
      });
      return;
    }

    const userExec = await runCodeInWorker({
      code,
      functionName: problem.functionName,
      args,
      params: problem.params || [],
      returnType: problem.returnType || '',
    });

    if (userExec.status !== 'ok') {
      setRunResult({ ...userExec, inputDisplay, hasExpected: false });
      setRunning(false);
      emitRunStatus({
        mode: 'run',
        state: userExec.status === 'timeout' ? 'timeout' : 'error',
        runtimeMs: userExec.runtimeMs,
        summary:
          userExec.status === 'timeout'
            ? 'Run hit Time Limit Exceeded (3s)'
            : `Run error: ${userExec.error || 'Runtime error'}`,
      });
      return;
    }

    if (problem.referenceSolution && hasTypedParams) {
      const refExec = await runCodeInWorker({
        code: problem.referenceSolution,
        functionName: problem.functionName,
        args,
        params: problem.params || [],
        returnType: problem.returnType || '',
      });
      if (refExec.status === 'ok') {
        const passed = areOutputsEqual(
          userExec.result,
          refExec.result,
          problem.anyOrder
        );
        setRunResult({
          ...userExec,
          inputDisplay,
          hasExpected: true,
          expected: refExec.result,
          passed,
        });
        setRunning(false);
        emitRunStatus({
          mode: 'run',
          state: passed ? 'passed' : 'failed',
          runtimeMs: userExec.runtimeMs,
          summary: passed
            ? `Run passed (${userExec.runtimeMs}ms)`
            : 'Run output differed from expected',
        });
        return;
      }
    }

    setRunResult({ ...userExec, inputDisplay, hasExpected: false });
    setRunning(false);
    emitRunStatus({
      mode: 'run',
      state: 'passed',
      runtimeMs: userExec.runtimeMs,
      summary: `Run finished (${userExec.runtimeMs}ms)`,
    });
  }

  /**
   * Submit shared code against all tests in browser Web Worker (3s timeout).
   * Broadcasts status to partner; NEVER marks either user's solo Attempt as passed!
   */
  async function handleSubmit() {
    if (!problem || running) return;
    const storedTests = problem.tests || [];
    const seedTests = problem.seedTests || [];

    setRunning(true);
    setActiveMode('submit');
    setBottomTab('result');
    setMobilePane('results');

    if (storedTests.length === 0 && seedTests.length === 0) {
      setSubmitResult({ noTests: true, cases: [] });
      setRunning(false);
      return;
    }

    const totalExpected = storedTests.length + seedTests.length;
    emitRunStatus({
      mode: 'submit',
      state: 'running',
      totalCount: totalExpected,
      summary: `Running Submit (${totalExpected} tests)...`,
    });

    const code = latestCodeRef.current;
    const cases = [];
    let submitCompileMs = undefined;

    if (language === 'cpp' || language === 'java' || language === 'python') {
      const isJava = language === 'java';
      const isPython = language === 'python';
      const langShort = isPython ? 'Python' : isJava ? 'Java' : 'C++';
      const compileLabel = isPython
        ? 'Checking Python 3 syntax...'
        : isJava
          ? 'Compiling Java (TeaVM)...'
          : 'Compiling C++ (gnu++23)...';

      const preparedSeeds = [];
      const extraCases = [];
      for (const seedTest of seedTests) {
        const refExec = await runSeedTestInWorker({
          code: problem.referenceSolution,
          functionName: problem.functionName,
          seedTest,
          inputGenerator: problem.inputGenerator,
          params: problem.params,
          returnType: problem.returnType || '',
          constraints: problem.constraints,
          statement: problem.statement || '',
          returnSeedArgs: true,
        });
        preparedSeeds.push({ seedTest, refExec });
        if (refExec.status === 'ok' && Array.isArray(refExec.traceArgs)) {
          extraCases.push({
            input: Object.fromEntries(
              (problem.params || []).map((p, idx) => [p.name, refExec.traceArgs[idx]])
            ),
            expected: refExec.result,
          });
        }
      }

      const compiled = isPython
        ? await compilePythonSolution({
            code,
            problem,
            onProgress: (info) => {
              setCompilerStatus(info);
              setRunningMessage(info.message || compileLabel);
            },
          })
        : isJava
          ? await compileJavaSolution({
              code,
              problem,
              extraCases,
              onProgress: (info) => {
                setCompilerStatus(info);
                setRunningMessage(info.message || compileLabel);
              },
            })
          : await compileCppSolution({
              code,
              problem,
              extraCases,
              onProgress: (info) => {
                setCompilerStatus(info);
                setRunningMessage(info.message || compileLabel);
              },
            });
      if (!compiled.ok) {
        setSubmitResult({
          noTests: false,
          compileError: compiled.error,
          compileMs: compiled.compileMs,
          passedCount: 0,
          totalCount: totalExpected,
          allPassed: false,
          cases: [],
        });
        setRunning(false);
        setRunningMessage('');
        emitRunStatus({
          mode: 'submit',
          state: 'error',
          summary: `${langShort} Submit compile error`,
        });
        return;
      }

      submitCompileMs = compiled.compileMs;
      for (let i = 0; i < storedTests.length; i++) {
        const test = storedTests[i];
        const args = (problem.params || []).map((p) => test.input?.[p.name]);
        const inputDisplay = (problem.params || [])
          .map((p) => `${p.name} = ${formatValue(test.input?.[p.name])}`)
          .join(', ');
        const label =
          test.label || (test.isExample ? `Example ${i + 1}` : `Test ${i + 1}`);
        setRunningMessage(`Running ${langShort} test ${i + 1} / ${totalExpected}...`);
        const exec = isPython
          ? await runCompiledPythonTest({
              problem,
              args,
              userCode: code,
            })
          : isJava
            ? await runCompiledJavaTest({
                wasmBytes: compiled.wasmBytes,
                runtimeJsText: compiled.runtimeJsText,
                params: problem.params || [],
                args,
                expected: test.expected,
                hasExpected: true,
              })
            : await runCompiledCppTest({
                wasmBytes: compiled.wasmBytes,
                params: problem.params || [],
                args,
                expected: test.expected,
              });
        if (exec.status !== 'ok') {
          cases.push({
            label,
            sizeSummary: test.sizeSummary || '',
            isLargeSeed: false,
            status: exec.status,
            passed: false,
            error: exec.error,
            errorName: exec.errorName,
            logs: exec.logs,
            runtimeMs: exec.runtimeMs,
            expected: test.expected,
            inputDisplay,
          });
        } else {
          const passed = areOutputsEqual(exec.result, test.expected, problem.anyOrder);
          cases.push({
            label,
            sizeSummary: test.sizeSummary || '',
            isLargeSeed: false,
            status: 'ok',
            passed,
            actual: exec.result,
            expected: test.expected,
            logs: exec.logs,
            runtimeMs: exec.runtimeMs,
            inputDisplay,
          });
        }
      }

      for (const { seedTest, refExec } of preparedSeeds) {
        if (refExec.status !== 'ok' || !Array.isArray(refExec.traceArgs)) {
          cases.push({
            label: seedTest.label,
            sizeSummary: seedTest.sizeSummary,
            isLargeSeed: true,
            status: 'error',
            passed: false,
            error: refExec.error || 'Could not generate seed input',
            logs: [],
            runtimeMs: 0,
            inputDisplay: `Seed #${seedTest.seed}`,
          });
          continue;
        }
        const userExec = isPython
          ? await runCompiledPythonTest({
              problem,
              args: refExec.traceArgs,
              userCode: code,
            })
          : isJava
            ? await runCompiledJavaTest({
                wasmBytes: compiled.wasmBytes,
                runtimeJsText: compiled.runtimeJsText,
                params: problem.params || [],
                args: refExec.traceArgs,
                expected: refExec.result,
                hasExpected: true,
              })
            : await runCompiledCppTest({
                wasmBytes: compiled.wasmBytes,
                params: problem.params || [],
                args: refExec.traceArgs,
                expected: refExec.result,
              });
        const inputDisplay = refExec.inputDisplay || `Seed #${seedTest.seed}`;
        if (userExec.status !== 'ok') {
          cases.push({
            label: seedTest.label,
            sizeSummary: refExec.sizeSummary || seedTest.sizeSummary,
            isLargeSeed: true,
            status: userExec.status,
            passed: false,
            error: userExec.error,
            errorName: userExec.errorName,
            logs: userExec.logs,
            runtimeMs: userExec.runtimeMs,
            expected: refExec.result,
            inputDisplay,
          });
        } else {
          const passed = areOutputsEqual(userExec.result, refExec.result, problem.anyOrder);
          cases.push({
            label: seedTest.label,
            sizeSummary: refExec.sizeSummary || seedTest.sizeSummary,
            isLargeSeed: true,
            status: 'ok',
            passed,
            actual: userExec.result,
            expected: refExec.result,
            logs: userExec.logs,
            runtimeMs: userExec.runtimeMs,
            inputDisplay,
          });
        }
      }

      const passedCount = cases.filter((c) => c.passed).length;
      const allPassed = passedCount === cases.length;
      const hadTimeout = cases.some((c) => c.status === 'timeout');
      setSubmitResult({
        noTests: false,
        compileMs: submitCompileMs,
        passedCount,
        totalCount: cases.length,
        allPassed,
        cases,
      });
      setRunning(false);
      setRunningMessage('');
      emitRunStatus({
        mode: 'submit',
        state: allPassed ? 'passed' : hadTimeout ? 'timeout' : 'failed',
        passedCount,
        totalCount: cases.length,
        summary: allPassed
          ? `C++ Submit passed all ${cases.length}/${cases.length} tests`
          : `C++ Submit: ${passedCount}/${cases.length} passed${hadTimeout ? ' (TLE)' : ''}`,
      });
      return;
    }

    for (let i = 0; i < storedTests.length; i++) {
      const test = storedTests[i];
      const args = (problem.params || []).map((p) => test.input?.[p.name]);
      const inputDisplay = (problem.params || [])
        .map((p) => `${p.name} = ${formatValue(test.input?.[p.name])}`)
        .join(', ');
      const label =
        test.label || (test.isExample ? `Example ${i + 1}` : `Test ${i + 1}`);

      const exec = await runCodeInWorker({
        code,
        functionName: problem.functionName,
        args,
        params: problem.params || [],
        returnType: problem.returnType || '',
      });

      if (exec.status !== 'ok') {
        cases.push({
          label,
          sizeSummary: test.sizeSummary || '',
          isLargeSeed: false,
          status: exec.status,
          passed: false,
          error: exec.error,
          errorName: exec.errorName,
          logs: exec.logs,
          runtimeMs: exec.runtimeMs,
          expected: test.expected,
          inputDisplay,
        });
      } else {
        const passed = areOutputsEqual(
          exec.result,
          test.expected,
          problem.anyOrder
        );
        cases.push({
          label,
          sizeSummary: test.sizeSummary || '',
          isLargeSeed: false,
          status: 'ok',
          passed,
          actual: exec.result,
          expected: test.expected,
          logs: exec.logs,
          runtimeMs: exec.runtimeMs,
          inputDisplay,
        });
      }
    }

    for (const seedTest of seedTests) {
      const refExec = await runSeedTestInWorker({
        code: problem.referenceSolution,
        functionName: problem.functionName,
        seedTest,
        inputGenerator: problem.inputGenerator,
        params: problem.params,
        returnType: problem.returnType || '',
        constraints: problem.constraints,
        statement: problem.statement || '',
      });
      if (refExec.status !== 'ok') {
        cases.push({
          label: seedTest.label,
          sizeSummary: seedTest.sizeSummary,
          isLargeSeed: true,
          status: 'error',
          passed: false,
          error: refExec.error,
          logs: [],
          runtimeMs: 0,
          inputDisplay: `Seed #${seedTest.seed}`,
        });
        continue;
      }

      const userExec = await runSeedTestInWorker({
        code,
        functionName: problem.functionName,
        seedTest,
        inputGenerator: problem.inputGenerator,
        params: problem.params,
        returnType: problem.returnType || '',
        constraints: problem.constraints,
        statement: problem.statement || '',
      });
      const inputDisplay =
        userExec.inputDisplay || refExec.inputDisplay || `Seed #${seedTest.seed}`;

      if (userExec.status !== 'ok') {
        cases.push({
          label: seedTest.label,
          sizeSummary: userExec.sizeSummary || seedTest.sizeSummary,
          isLargeSeed: true,
          status: userExec.status,
          passed: false,
          error: userExec.error,
          errorName: userExec.errorName,
          logs: userExec.logs,
          runtimeMs: userExec.runtimeMs,
          expected: refExec.result,
          inputDisplay,
        });
      } else {
        const passed = areOutputsEqual(
          userExec.result,
          refExec.result,
          problem.anyOrder
        );
        cases.push({
          label: seedTest.label,
          sizeSummary: userExec.sizeSummary || seedTest.sizeSummary,
          isLargeSeed: true,
          status: 'ok',
          passed,
          actual: userExec.result,
          expected: refExec.result,
          logs: userExec.logs,
          runtimeMs: userExec.runtimeMs,
          inputDisplay,
        });
      }
    }

    const passedCount = cases.filter((c) => c.passed).length;
    const allPassed = passedCount === cases.length;
    const hadTimeout = cases.some((c) => c.status === 'timeout');

    setSubmitResult({
      noTests: false,
      passedCount,
      totalCount: cases.length,
      allPassed,
      cases,
    });
    setRunning(false);

    emitRunStatus({
      mode: 'submit',
      state: allPassed ? 'passed' : hadTimeout ? 'timeout' : 'failed',
      passedCount,
      totalCount: cases.length,
      summary: allPassed
        ? `Submit passed all ${cases.length}/${cases.length} tests`
        : `Submit: ${passedCount}/${cases.length} passed${hadTimeout ? ' (TLE)' : ''}`,
    });
  }

  // Redirect logged-out visitors to /login and bring them straight back here after login
  if (!authLoading && !user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `/study/${encodeURIComponent(urlRoomCode)}` }}
      />
    );
  }

  if (authLoading || loading) {
    return (
      <section className="page-container">
        <div className="panel">
          <p className="muted-text">Joining study room...</p>
        </div>
      </section>
    );
  }

  if (kickedMessage) {
    return (
      <section className="page-container">
        <div className="panel empty-state">
          <h1 className="page-title" style={{ fontSize: '1.25rem' }}>
            Removed from Study Room
          </h1>
          <p className="error-text">{kickedMessage}</p>
          <div style={{ display: 'flex', gap: 10 }}>
            <Link to="/study" className="btn">
              Study Lobby
            </Link>
            <Link to="/history" className="btn-secondary">
              View History
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (roomError || !room || !problem || !collabSession) {
    return (
      <section className="page-container">
        <div className="panel empty-state">
          <p className="error-text">{roomError || 'Study room unavailable.'}</p>
          <Link to="/study" className="btn">
            Back to Study Together
          </Link>
        </div>
      </section>
    );
  }

  const signature = buildSignatureText(problem);
  const isHost = room.role === 'host';
  const callPeerById = new Map(
    (call.callPeers || []).map((peer) => [peer.userId, peer])
  );

  return (
    <div
      className={`workspace-page-shell study-room-shell ${
        draggingAxis ? `is-dragging-${draggingAxis}` : ''
      } mobile-pane-${mobilePane}`}
    >
      {/* Tidy single-row Study Room header */}
      <header className="study-room-topbar">
        <div className="study-topbar-left">
          <Link
            to="/study"
            className="icon-btn study-back-icon"
            title="Back to Study Lobby"
            aria-label="Back to Study Lobby"
          >
            <ArrowLeftIcon size={16} />
          </Link>
          <span className="study-room-title" title={problem.title}>
            {problem.title}
          </span>
          {connectionState === 'connected' ? (
            <span
              className="study-sync-dot-wrap"
              title="Connected and syncing live"
              aria-label="Synced"
            >
              <span className="status-dot ok" />
            </span>
          ) : (
            <span
              className="study-reconnecting-pill"
              role="status"
              title="Reconnecting — offline edits will merge automatically"
            >
              <span className="status-dot warn pulse-dot" />
              <span>
                {connectionState === 'connecting'
                  ? 'Connecting...'
                  : 'Reconnecting...'}
              </span>
            </span>
          )}
        </div>

        {/* Small participant avatars with live mic status badge during calls */}
        <div className="study-topbar-center" aria-label="Room participants">
          {participants.map((p) => {
            const peer = callPeerById.get(p.userId);
            const isSelf = p.userId === user._id;
            const peerInCall = isSelf ? call.inCall : Boolean(peer);
            const peerMicOn = isSelf ? call.micOn : Boolean(peer?.micOn);
            const initial = (p.name || '?').trim().charAt(0).toUpperCase() || '?';
            const statusSuffix = peerInCall
              ? ` · In call (${peerMicOn ? 'Mic on' : 'Mic muted'})`
              : '';
            return (
              <span
                key={p.userId}
                className={`study-avatar ${peerInCall ? 'in-call' : ''}`}
                style={{ borderColor: p.color }}
                title={`${p.name} (${p.role})${statusSuffix}`}
                aria-label={`${p.name} (${p.role})${statusSuffix}`}
              >
                <span
                  className="study-avatar-initial"
                  style={{ color: p.color }}
                >
                  {initial}
                </span>
                {peerInCall && (
                  <span
                    className={`study-avatar-mic ${peerMicOn ? 'on' : 'off'}`}
                    aria-hidden="true"
                  >
                    {peerMicOn ? (
                      <MicIcon size={9} />
                    ) : (
                      <MicOffIcon size={9} />
                    )}
                  </span>
                )}
              </span>
            );
          })}
          {!room.guest && (
            <span
              className="study-avatar study-avatar-empty"
              title="Waiting for partner to join"
              aria-label="Waiting for partner"
            >
              ?
            </span>
          )}
        </div>

        {/* Compact icon actions + "..." room options menu */}
        <div className="study-topbar-actions">
          {!call.inCall ? (
            <button
              type="button"
              className={`icon-btn ${
                call.partnerPeer
                  ? 'icon-btn-call-waiting'
                  : joinPopoverOpen
                    ? 'icon-btn-active'
                    : ''
              }`}
              onClick={() => {
                setRoomMenuOpen(false);
                setJoinPopoverOpen((open) => !open);
              }}
              aria-label={
                call.partnerPeer
                  ? `${call.partnerPeer.name} is in the call — click to join`
                  : 'Call (camera and mic start off)'
              }
              title={
                call.partnerPeer
                  ? `${call.partnerPeer.name} is in the call — click to join`
                  : 'Join call (camera & mic start off)'
              }
            >
              <PhoneIcon size={16} />
              {call.partnerPeer && (
                <span className="icon-btn-indicator pulse-dot" />
              )}
            </button>
          ) : (
            <div className="study-call-icon-group" role="group" aria-label="Call controls">
              <button
                type="button"
                className={`icon-btn ${call.micOn ? 'icon-btn-live' : 'icon-btn-off'}`}
                onClick={call.toggleMic}
                aria-pressed={call.micOn}
                aria-label={call.micOn ? 'Mute microphone' : 'Unmute microphone'}
                title={call.micOn ? 'Mic on — click to mute' : 'Mic off — click to unmute'}
              >
                {call.micOn ? <MicIcon size={16} /> : <MicOffIcon size={16} />}
              </button>
              <button
                type="button"
                className={`icon-btn ${call.camOn ? 'icon-btn-live' : 'icon-btn-off'}`}
                onClick={call.toggleCam}
                aria-pressed={call.camOn}
                aria-label={call.camOn ? 'Turn camera off' : 'Turn camera on'}
                title={call.camOn ? 'Camera on — click to turn off' : 'Camera off — click to turn on'}
              >
                {call.camOn ? <VideoIcon size={16} /> : <VideoOffIcon size={16} />}
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-leave-call"
                onClick={call.leaveCall}
                aria-label="Leave call"
                title="Leave call"
              >
                <PhoneOffIcon size={16} />
              </button>
            </div>
          )}

          <button
            type="button"
            className={`icon-btn study-chat-toggle-btn ${
              chatOpen ? 'icon-btn-active' : ''
            }`}
            onClick={handleToggleChat}
            aria-pressed={chatOpen}
            aria-label={
              unreadChatCount > 0
                ? `Room chat (${unreadChatCount} unread)`
                : 'Toggle room chat'
            }
            title={chatOpen ? 'Hide room chat' : 'Open room chat'}
          >
            <MessageSquareIcon size={16} />
            {unreadChatCount > 0 && (
              <span className="chat-unread-badge icon-unread-badge">
                {unreadChatCount > 99 ? '99+' : unreadChatCount}
              </span>
            )}
          </button>

          <button
            type="button"
            className={`icon-btn ${notepadOpen ? 'icon-btn-active' : ''}`}
            onClick={() => {
              handleToggleNotepad();
              if (!notepadOpen) setMobilePane('code');
            }}
            aria-pressed={notepadOpen}
            aria-label={notepadOpen ? 'Hide shared notepad' : 'Open shared notepad'}
            title={notepadNotice || (notepadOpen ? 'Hide shared notepad' : 'Shared notepad')}
          >
            <FileTextIcon size={16} />
          </button>

          <div className="study-menu-wrap" ref={roomMenuRef}>
            <button
              type="button"
              className={`icon-btn ${roomMenuOpen ? 'icon-btn-active' : ''}`}
              onClick={() => {
                setJoinPopoverOpen(false);
                setRoomMenuOpen((open) => !open);
              }}
              aria-haspopup="menu"
              aria-expanded={roomMenuOpen}
              aria-label="More room options"
              title="Room options"
            >
              <MoreHorizontalIcon size={16} />
            </button>

            {roomMenuOpen && (
              <div className="study-overflow-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="study-menu-item"
                  onClick={() => {
                    handleCopyLink();
                    setRoomMenuOpen(false);
                  }}
                >
                  <CopyIcon size={15} />
                  <span>{copiedLink ? 'Link copied!' : 'Copy link'}</span>
                </button>

                {isHost && room.guest && (
                  <button
                    type="button"
                    role="menuitem"
                    className="study-menu-item danger"
                    disabled={hostActionBusy}
                    onClick={() => handleRemoveGuest({ rotateLink: false })}
                  >
                    <UserMinusIcon size={15} />
                    <span>Remove guest</span>
                  </button>
                )}

                {isHost && (
                  <button
                    type="button"
                    role="menuitem"
                    className="study-menu-item"
                    disabled={hostActionBusy}
                    onClick={() => handleRemoveGuest({ rotateLink: true })}
                  >
                    <RefreshCwIcon size={15} />
                    <span>{room.guest ? 'Remove & new link' : 'New link'}</span>
                  </button>
                )}

                {isHost && (
                  <>
                    <div className="study-menu-divider" />
                    <button
                      type="button"
                      role="menuitem"
                      className="study-menu-item danger"
                      disabled={hostActionBusy}
                      onClick={handleDeleteRoom}
                    >
                      <Trash2Icon size={15} />
                      <span>Delete room</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Warning banner when a Yjs update was rejected and resynced */}
      {syncWarning && (
        <div
          className="verify-warning-banner"
          role="alert"
          style={{
            margin: '6px 12px 0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <span>{syncWarning}</span>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setSyncWarning('')}
            aria-label="Dismiss sync warning"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Narrow-screen pane switcher (<= 860px) */}
      <div className="mobile-pane-tabs" role="tablist" aria-label="Study room sections">
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'question'}
          className={`mobile-pane-tab ${mobilePane === 'question' ? 'active' : ''}`}
          onClick={() => setMobilePane('question')}
        >
          Question
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'code'}
          className={`mobile-pane-tab ${mobilePane === 'code' ? 'active' : ''}`}
          onClick={() => setMobilePane('code')}
        >
          Code
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'results'}
          className={`mobile-pane-tab ${mobilePane === 'results' ? 'active' : ''}`}
          onClick={() => setMobilePane('results')}
        >
          Results
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'chat'}
          className={`mobile-pane-tab ${mobilePane === 'chat' ? 'active' : ''}`}
          onClick={() => {
            setMobilePane('chat');
            setUnreadChatCount(0);
          }}
        >
          <span>Chat</span>
          {unreadChatCount > 0 && (
            <span className="chat-unread-badge">
              {unreadChatCount > 99 ? '99+' : unreadChatCount}
            </span>
          )}
        </button>
      </div>

      {/* Pre-join call popover, single remote audio sink, & floating video (only when camera is on) */}
      <StudyCallDock
        joinPopoverOpen={joinPopoverOpen}
        inCall={call.inCall}
        micOn={call.micOn}
        camOn={call.camOn}
        callStatus={call.callStatus}
        callError={call.callError}
        callNotice={call.callNotice}
        localName={user.name}
        localColor={room.role === 'host' ? '#ff6b6b' : '#4fc1ff'}
        partnerPeer={call.partnerPeer}
        partnerName={room.role === 'host' ? room.guest?.name : room.host?.name}
        localVideoStream={call.localVideoStream}
        remoteStream={call.remoteStream}
        hasTurn={Boolean(rtcConfig?.hasTurn)}
        layoutSignal={`${chatOpen}-${mobilePane}-${effectiveQuestionCollapsed}`}
        onJoinCall={() => {
          setJoinPopoverOpen(false);
          call.joinCall();
        }}
        onCloseJoinPopover={() => setJoinPopoverOpen(false)}
        onDismissError={call.clearCallError}
        onDismissNotice={call.clearCallNotice}
      />

      <div
        className={`resizable-workspace ${
          effectiveQuestionCollapsed ? 'question-collapsed' : ''
        } ${chatOpen ? 'has-chat-open' : ''} ${
          notepadOpen ? 'has-notepad-open' : ''
        }`}
        ref={workspaceRef}
      >
        {/* Left Pane: Scoped Read-Only Problem Statement */}
        <aside
          className="problem-pane"
          style={
            effectiveQuestionCollapsed ? undefined : { flexBasis: `${leftPercent}%` }
          }
        >
          <div className="problem-pane-top">
            <div className="badge-row">
              <span
                className={`badge badge-diff-${problem.difficulty.toLowerCase()}`}
              >
                {problem.difficulty}
              </span>
              <span className="badge badge-size">Study Room</span>
              {problem.anyOrder && (
                <span className="badge badge-neutral">any order</span>
              )}
            </div>
            <button
              type="button"
              className="btn-ghost collapse-question-btn"
              onClick={handleToggleOrRestoreQuestion}
              title="Collapse question panel"
              aria-label="Collapse question panel"
            >
              &laquo;
            </button>
          </div>

          <div className="problem-header" style={{ marginBottom: 10 }}>
            <h1 className="problem-detail-title">{problem.title}</h1>
          </div>

          <p className="ai-disclaimer" style={{ marginBottom: 12 }}>
            Room Run/Submit is shared for practice only — solo attempt status is
            not modified from a study room.
          </p>

          <div className="statement-block">{problem.statement}</div>

          {signature && (
            <div className="detail-section">
              <h2 className="detail-heading">Function Signature</h2>
              <pre className="code-block">{signature}</pre>
            </div>
          )}

          {problem.examples?.length > 0 && (
            <div className="detail-section">
              <h2 className="detail-heading">Examples</h2>
              {problem.examples.map((ex, idx) => (
                <div key={idx} className="example-card">
                  <div className="example-title">Example {idx + 1}</div>
                  <div className="example-line">
                    <span className="example-key">Input:</span>{' '}
                    <code>
                      {(problem.params || [])
                        .map((p) => `${p.name} = ${formatValue(ex.input?.[p.name])}`)
                        .join(', ')}
                    </code>
                  </div>
                  <div className="example-line">
                    <span className="example-key">Output:</span>{' '}
                    <code>{formatValue(ex.expected)}</code>
                  </div>
                </div>
              ))}
            </div>
          )}

          {problem.constraints?.length > 0 && (
            <div className="detail-section">
              <h2 className="detail-heading">Constraints</h2>
              <ul className="constraints-list">
                {problem.constraints.map((c, idx) => (
                  <li key={idx}>
                    <code>{c.description}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>

        {/* Draggable vertical divider between Question and Editor (double-click resets) */}
        {!effectiveQuestionCollapsed && (
          <div
            className="split-divider-v"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize question and editor panels"
            title="Drag to resize · Double-click to reset"
            onPointerDown={startColDrag}
            onDoubleClick={resetLeftSplit}
          />
        )}

        {/* Right Pane: Collaborative Monaco Editor + Optional Shared Notepad + Runner */}
        <section className="editor-pane" ref={editorColumnRef}>
          <div className="editor-toolbar">
            <div className="editor-tab">
              {effectiveQuestionCollapsed && (
                <button
                  type="button"
                  className="btn-secondary show-question-btn"
                  onClick={handleToggleOrRestoreQuestion}
                  title="Show question panel"
                >
                  &raquo; Question
                </button>
              )}
              <span className="editor-tab-dot" />
              <span>{getFileNameForLanguage(problem, language)}</span>
              <select
                className="lang-select"
                aria-label="Study room language"
                value={language}
                disabled={running}
                onChange={(e) => handleLanguageChange(e.target.value)}
              >
                {SUPPORTED_LANGUAGES.map((lang) => (
                  <option key={lang.id} value={lang.id}>
                    {lang.label}
                  </option>
                ))}
              </select>
              {partnerRunStatus && (
                <span
                  className={`partner-run-pill partner-run-${partnerRunStatus.state}`}
                >
                  <span
                    className="participant-dot"
                    style={{
                      backgroundColor: partnerRunStatus.color || '#4fc1ff',
                    }}
                  />
                  <strong>{partnerRunStatus.name}:</strong>{' '}
                  {partnerRunStatus.summary}
                </span>
              )}
              {hostNotice && <span className="muted-inline">{hostNotice}</span>}
              {!hostNotice && notepadNotice && (
                <span className="muted-inline">{notepadNotice}</span>
              )}
            </div>

            <div className="editor-toolbar-actions" data-floating-avoid="run-submit">
              <button
                type="button"
                className="btn-secondary"
                disabled={running}
                onClick={handleRun}
              >
                {running && activeMode === 'run' ? 'Running...' : 'Run'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={running}
                onClick={handleSubmit}
              >
                {running && activeMode === 'submit'
                  ? 'Submitting...'
                  : `Submit${problem.totalTests ? ` (${problem.totalTests})` : ''}`}
              </button>
            </div>
          </div>

          {(language === 'cpp' || language === 'java' || language === 'python') &&
            compilerStatus &&
            compilerStatus.phase !== 'ready' && (
              <div
                className={`compiler-status-bar ${
                  compilerStatus.phase === 'error' ? 'error' : ''
                }`}
                role="status"
              >
                <span
                  className={`status-dot ${
                    compilerStatus.phase === 'error' ? 'err' : 'warn pulse-dot'
                  }`}
                />
                <span>{compilerStatus.message}</span>
                {compilerStatus.phase === 'downloading' && (
                  <div className="compiler-progress-track">
                    <div
                      className="compiler-progress-fill"
                      style={{ width: `${compilerStatus.percent || 0}%` }}
                    />
                  </div>
                )}
              </div>
            )}

          <div className="editor-area">
            <CollaborativeEditor
              ydoc={collabSession.ydoc}
              awareness={collabSession.awareness}
              language={getLanguageMeta(language).monacoLanguage}
              onCodeChange={handleCodeChange}
            />
          </div>

          {/* Draggable horizontal divider between Editor and Results (double-click resets) */}
          <div
            className="split-divider-h"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize editor and results panels"
            title="Drag to resize · Double-click to reset"
            onPointerDown={startRowDrag}
            onDoubleClick={resetDrawerSplit}
          />

          <div
            className="runner-drawer"
            style={{ flexBasis: `${drawerPercent}%` }}
          >
            <div className="drawer-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={bottomTab === 'input'}
                className={`drawer-tab ${bottomTab === 'input' ? 'active' : ''}`}
                onClick={() => setBottomTab('input')}
              >
                <span>Test Input</span>
                {hasInputError && <span className="status-dot err" />}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={bottomTab === 'result'}
                className={`drawer-tab ${bottomTab === 'result' ? 'active' : ''}`}
                onClick={() => setBottomTab('result')}
              >
                <span>Result &amp; Console</span>
              </button>
            </div>

            {bottomTab === 'input' ? (
              <TestInputPanel
                params={problem.params}
                examples={problem.examples}
                rawInputs={rawInputs}
                parsedParams={parsedParams}
                onChangeParam={handleChangeParam}
                onApplyPreset={setRawInputs}
                freeformArgsText={freeformArgsText}
                freeformParsed={freeformParsed}
                onChangeFreeformArgs={setFreeformArgsText}
              />
            ) : (
              <ResultPanel
                running={running}
                runningMessage={runningMessage}
                runResult={runResult}
                submitResult={submitResult}
                activeMode={activeMode}
                verificationStatus={problem.verificationStatus}
                verificationNote={problem.verificationNote}
                tierWarnings={problem.tierWarnings}
              />
            )}
          </div>
        </section>

        {/* Wider, resizable, lazy-loaded Shared Notepad (Write + Draw tabs) */}
        {notepadOpen && (
          <Suspense
            fallback={
              <aside className="shared-notepad-drawer notepad-suspense">
                <div className="notepad-loading">Loading Shared Notepad...</div>
              </aside>
            }
          >
            <SharedNotepad
              notepadYdoc={collabSession.notepadYdoc}
              awareness={collabSession.awareness}
              socket={liveSocket}
              roomCode={activeRoomCodeRef.current}
              userName={user.name}
              userColor={room.role === 'host' ? '#ff6b6b' : '#4fc1ff'}
              initialUsage={notepadUsage}
              savedAt={savedAt}
              saving={savingNow}
              onSaveNow={handleSaveNow}
              onClose={handleToggleNotepad}
              onFlushRef={flushNotepadUpdatesRef}
            />
          </Suspense>
        )}

        {/* Right Chat Drawer (desktop when toggled; mobile when Chat tab is selected) */}
        {(chatOpen || mobilePane === 'chat') && (
          <StudyChatPanel
            messages={chatMessages}
            currentUserId={user._id}
            connected={connectionState === 'connected'}
            chatError={chatError}
            onSendMessage={handleSendChatMessage}
            onDismissError={() => setChatError('')}
            onClose={() => {
              setChatOpen(false);
              if (mobilePane === 'chat') setMobilePane('code');
            }}
          />
        )}
      </div>
    </div>
  );
}
