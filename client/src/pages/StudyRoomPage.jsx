import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import SharedNotepad from '../components/SharedNotepad.jsx';
import TestInputPanel from '../components/TestInputPanel.jsx';
import ResultPanel from '../components/ResultPanel.jsx';
import { useAuth } from '../context/AuthContext.jsx';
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
  const [problem, setProblem] = useState(null);
  const [loading, setLoading] = useState(true);
  const [roomError, setRoomError] = useState(null);
  const [kickedMessage, setKickedMessage] = useState(null);

  // Realtime collaboration state
  const [connectionState, setConnectionState] = useState('connecting'); // 'connecting' | 'connected' | 'reconnecting' | 'disconnected'
  const [participants, setParticipants] = useState([]);
  const [notepadOpen, setNotepadOpen] = useState(false);
  const [notepadNotice, setNotepadNotice] = useState('');
  const [savedAt, setSavedAt] = useState(null);
  const [savingNow, setSavingNow] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [hostActionBusy, setHostActionBusy] = useState(false);
  const [hostNotice, setHostNotice] = useState('');
  const [partnerRunStatus, setPartnerRunStatus] = useState(null);

  // Shared Yjs doc + Awareness (persists across disconnects/reconnects so offline edits merge!)
  const [collabSession, setCollabSession] = useState(null); // { ydoc, awareness }
  const socketRef = useRef(null);
  const activeRoomCodeRef = useRef(urlRoomCode);
  const latestCodeRef = useRef('');

  // Local Web Worker runner state (never modifies solo attempts!)
  const [rawInputs, setRawInputs] = useState({});
  const [freeformArgsText, setFreeformArgsText] = useState('');
  const [bottomTab, setBottomTab] = useState('input');
  const [running, setRunning] = useState(false);
  const [activeMode, setActiveMode] = useState(null);
  const [runResult, setRunResult] = useState(null);
  const [submitResult, setSubmitResult] = useState(null);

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
        setProblem(data.problem);
        setRawInputs(buildInitialParamInputs(data.problem));
        setFreeformArgsText('');
        activeRoomCodeRef.current = data.room.roomCode;

        const ydoc = new Y.Doc();
        const awareness = new Awareness(ydoc);
        setCollabSession({ ydoc, awareness });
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

    const sendJoinWithStateVector = () => {
      setConnectionState('connected');
      const sv = Y.encodeStateVector(ydoc);
      socket.emit('room:join', {
        roomCode: activeRoomCodeRef.current,
        stateVector: Array.from(sv),
      });
    };

    socket.on('connect', sendJoinWithStateVector);

    socket.on('disconnect', () => {
      setConnectionState('reconnecting');
    });

    socket.on('connect_error', (err) => {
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

      // Send any offline local edits that the server is missing
      if (payload.serverStateVector) {
        const clientDiff = Y.encodeStateAsUpdate(
          ydoc,
          new Uint8Array(payload.serverStateVector)
        );
        // An empty Yjs update is 2 bytes ([0, 0]); only emit when real edits exist
        if (clientDiff.byteLength > 2) {
          socket.emit('yjs:update', {
            roomCode: activeRoomCodeRef.current,
            update: clientDiff,
          });
        }
      }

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
      if (payload.notepadOpen) {
        setNotepadOpen(true);
      }
      if (payload.lastRunStatus && payload.lastRunStatus.userId !== user._id) {
        setPartnerRunStatus(payload.lastRunStatus);
      }
    });

    socket.on('yjs:update', ({ update }) => {
      if (!update) return;
      Y.applyUpdate(ydoc, new Uint8Array(update), 'remote');
    });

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

    socket.on('run:status', (status) => {
      setPartnerRunStatus(status);
    });

    socket.on('room:saved', ({ savedAt: ts }) => {
      if (ts) setSavedAt(ts);
    });

    socket.on('room:link-rotated', ({ roomCode: nextCode }) => {
      if (!nextCode) return;
      activeRoomCodeRef.current = nextCode;
      setRoom((prev) => (prev ? { ...prev, roomCode: nextCode, guest: null } : prev));
      navigate(`/study/${encodeURIComponent(nextCode)}`, { replace: true });
    });

    socket.on('room:kicked', ({ reason }) => {
      setKickedMessage(
        reason || 'You were removed from this study room by the host.'
      );
      socket.disconnect();
    });

    socket.on('room:deleted', ({ reason }) => {
      setKickedMessage(
        reason || 'This study room was deleted by the host.'
      );
      socket.disconnect();
    });

    socket.on('room:error', ({ error }) => {
      if (error) setRoomError(error);
    });

    // Forward local Yjs edits (both code and shared notepad) to server when online
    const handleLocalDocUpdate = (update, origin) => {
      if (origin === 'remote') return;
      if (socket.connected) {
        socket.emit('yjs:update', {
          roomCode: activeRoomCodeRef.current,
          update,
        });
      }
    };
    ydoc.on('update', handleLocalDocUpdate);

    // Forward local cursor/selection awareness updates from y-monaco
    const handleAwarenessUpdate = ({ added, updated, removed }, origin) => {
      if (origin === 'remote') return;
      const changed = [...added, ...updated, ...removed];
      if (changed.length === 0 || !socket.connected) return;
      const bytes = encodeAwarenessUpdate(awareness, changed);
      socket.emit('awareness:update', {
        roomCode: activeRoomCodeRef.current,
        update: bytes,
        clientId: ydoc.clientID,
      });
    };
    awareness.on('update', handleAwarenessUpdate);

    return () => {
      ydoc.off('update', handleLocalDocUpdate);
      awareness.off('update', handleAwarenessUpdate);
      awareness.destroy();
      ydoc.destroy();
      socket.disconnect();
      socketRef.current = null;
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
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      window.prompt('Copy this study room link:', link);
    }
  }

  async function handleRemoveGuest({ rotateLink = false } = {}) {
    if (!room || room.role !== 'host' || hostActionBusy) return;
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

    setHostActionBusy(true);
    setHostNotice('');
    try {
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
    const inputDisplay = hasTypedParams
      ? problem.params
          .map((p) => `${p.name} = ${formatValue(parsedParams[p.name].value)}`)
          .join(', ')
      : args.length > 0
        ? args.map(formatValue).join(', ')
        : '(no arguments)';

    setRunning(true);
    setActiveMode('run');
    setBottomTab('result');
    emitRunStatus({ mode: 'run', state: 'running', summary: 'Running custom input...' });

    const userExec = await runCodeInWorker({
      code,
      functionName: problem.functionName,
      args,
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
        constraints: problem.constraints,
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
        constraints: problem.constraints,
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

  return (
    <div className="study-room-shell">
      {/* Top Study Room Bar */}
      <div className="study-room-topbar">
        <div className="study-topbar-left">
          <Link to="/study" className="back-link">
            &larr; Study
          </Link>
          <span className="study-room-title">{problem.title}</span>
          <span className="badge badge-neutral">
            {connectionState === 'connected'
              ? 'Live · Synced'
              : 'Reconnecting (offline edits will merge)...'}
          </span>
        </div>

        <div className="study-topbar-center">
          {participants.map((p) => (
            <span
              key={p.userId}
              className="participant-pill"
              style={{ borderColor: p.color }}
            >
              <span
                className="participant-dot"
                style={{ backgroundColor: p.color }}
              />
              <span>
                {p.name} ({p.role})
              </span>
            </span>
          ))}
          {!room.guest && (
            <span className="muted-inline">Waiting for partner to join...</span>
          )}
        </div>

        <div className="study-topbar-actions">
          <button
            type="button"
            className="btn-secondary stage-retry-btn"
            onClick={handleCopyLink}
          >
            {copiedLink ? 'Link copied!' : 'Copy room link'}
          </button>

          <button
            type="button"
            className={`stage-retry-btn ${notepadOpen ? 'btn' : 'btn-secondary'}`}
            onClick={handleToggleNotepad}
          >
            {notepadOpen ? 'Hide Notepad' : 'Shared Notepad'}
          </button>

          {isHost && room.guest && (
            <button
              type="button"
              className="btn-danger stage-retry-btn"
              disabled={hostActionBusy}
              onClick={() => handleRemoveGuest({ rotateLink: false })}
              title="Immediately remove guest from this room"
            >
              Remove guest
            </button>
          )}

          {isHost && (
            <button
              type="button"
              className="btn-secondary stage-retry-btn"
              disabled={hostActionBusy}
              onClick={() => handleRemoveGuest({ rotateLink: true })}
              title="Invalidate current link, remove guest if present, and create a new link"
            >
              {room.guest ? 'Remove & new link' : 'New link'}
            </button>
          )}

          {isHost && (
            <button
              type="button"
              className="btn-danger stage-retry-btn"
              disabled={hostActionBusy}
              onClick={handleDeleteRoom}
              title="Delete this study room permanently"
            >
              Delete room
            </button>
          )}
        </div>
      </div>

      {/* Notices: host action, notepad toggle, partner Run/Submit live status */}
      {(hostNotice || notepadNotice || partnerRunStatus) && (
        <div className="study-status-strip">
          {hostNotice && <span className="muted-inline">{hostNotice}</span>}
          {notepadNotice && (
            <span className="muted-inline">· {notepadNotice}</span>
          )}
          {partnerRunStatus && (
            <span
              className={`partner-run-pill partner-run-${partnerRunStatus.state}`}
            >
              <span
                className="participant-dot"
                style={{ backgroundColor: partnerRunStatus.color || '#4fc1ff' }}
              />
              <strong>{partnerRunStatus.name}:</strong>{' '}
              {partnerRunStatus.summary}
            </span>
          )}
        </div>
      )}

      <div className="workspace-split study-workspace-split">
        {/* Left Pane: Scoped Read-Only Problem Statement */}
        <aside className="problem-pane">
          <div className="problem-header">
            <h1 className="problem-detail-title">{problem.title}</h1>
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

        {/* Right Pane: Collaborative Monaco Editor + Optional Shared Notepad + Runner */}
        <section className="editor-pane">
          <div className="editor-toolbar">
            <div className="editor-tab">
              <span className="editor-tab-dot" />
              <span>
                {problem.functionName
                  ? `${problem.functionName}.js`
                  : 'solution.js'}
              </span>
              <span className="badge badge-size">Shared · Yjs</span>
            </div>

            <div className="editor-toolbar-actions">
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

          {notepadOpen && (
            <SharedNotepad
              ydoc={collabSession.ydoc}
              savedAt={savedAt}
              saving={savingNow}
              onSaveNow={handleSaveNow}
              onClose={handleToggleNotepad}
            />
          )}

          <div className="editor-area">
            <CollaborativeEditor
              ydoc={collabSession.ydoc}
              awareness={collabSession.awareness}
              onCodeChange={handleCodeChange}
            />
          </div>

          <div className="runner-drawer">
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
      </div>
    </div>
  );
}
