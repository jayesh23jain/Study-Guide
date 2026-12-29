import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import CodeEditor from '../components/CodeEditor.jsx';
import TestInputPanel from '../components/TestInputPanel.jsx';
import ResultPanel from '../components/ResultPanel.jsx';
import LearningNotesBox from '../components/LearningNotesBox.jsx';
import HintPanel from '../components/HintPanel.jsx';
import ExplanationPanel from '../components/ExplanationPanel.jsx';
import DryRunPlayer, {
  DryRunControlsBar,
  DryRunInspector,
} from '../components/DryRunPlayer.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useWorkspaceLayout } from '../utils/useWorkspaceLayout.js';
import { authFetch, getLocalDateKey, getStoredToken } from '../utils/authFetch.js';
import {
  clearNotesDraft,
  readNotesDraft,
  resolveNotesDraft,
  saveNotesDraft,
} from '../utils/notesDraftStorage.js';
import {
  clearRevisionCodeDraft,
  readRevisionCodeDraft,
  saveRevisionCodeDraft,
} from '../utils/revisionDraftStorage.js';
import {
  estimateArgsSize,
  findSmallerFailingCase,
  isInputTooLargeForDryRun,
} from '../utils/dryRunSubmitHelper.js';
import {
  formatParamForInput,
  getDefaultInputText,
  parseFreeformArgs,
  parseParamValue,
} from '../utils/inputParser.js';
import { validateParamConstraints } from '../utils/constraintValidator.js';
import {
  describeInputSize,
  formatTruncatedInput,
} from '../utils/testTierPlanner.js';
import {
  runCodeInWorker,
  runSeedTestInWorker,
} from '../utils/runInWorker.js';
import { runDryRunInWorker } from '../utils/runDryRunInWorker.js';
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
import {
  runLocalTierUpgrade,
  runStage1,
  runStage2,
  runStage3,
} from '../utils/generateTestsFlow.js';
import {
  detectConvertibleTreeProblem,
  runConvertToTreeFlow,
} from '../utils/treeConversionHelper.js';
import { postAiWithProgress } from '../utils/streamAiRequest.js';
import { verifyBundleInWorker } from '../utils/verifyInWorker.js';

function formatValue(value) {
  return JSON.stringify(value);
}

function formatDuration(ms) {
  if (typeof ms !== 'number') return '';
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatSignature(problem) {
  if (!problem.functionName) return null;
  const paramsText = (problem.params || [])
    .map((p) => `${p.name}: ${p.type}`)
    .join(', ');
  const ret = problem.returnType ? ` -> ${problem.returnType}` : '';
  return `${problem.functionName}(${paramsText})${ret}`;
}

function buildInitialParamInputs(problem) {
  const firstExample = problem.examples?.[0] || problem.tests?.[0];
  const initial = {};
  for (const param of problem.params || []) {
    const sampleVal = firstExample?.input?.[param.name];
    initial[param.name] =
      sampleVal !== undefined
        ? formatParamForInput(sampleVal, param.type)
        : getDefaultInputText(param.type);
  }
  return initial;
}

const INITIAL_STAGES = {
  stage1: { status: 'idle', message: '', durationMs: null, noExamples: false },
  stage2: { status: 'idle', message: '', durationMs: null },
  stage3: { status: 'idle', message: '', durationMs: null },
};

export default function ProblemDetailPage() {
  const { slug } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const attemptIdFromQuery = searchParams.get('attempt') || '';
  const isReviseMode = searchParams.get('revise') === '1';
  const navigate = useNavigate();
  const { user, loading: authLoading, sessionExpired } = useAuth();
  const loadedKeyRef = useRef('');

  const [problem, setProblem] = useState(null);
  const [language, setLanguage] = useState('javascript');
  const [code, setCode] = useState('');
  const codeByLangRef = useRef({});
  const [compilerStatus, setCompilerStatus] = useState(null); // { phase, percent, message, fromCache }
  const [runningMessage, setRunningMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // Phase 4 active/restored attempt state (one active attempt per problem)
  const [activeAttempt, setActiveAttempt] = useState(null);
  const [restoredFromHistory, setRestoredFromHistory] = useState(false);
  const [attemptNotice, setAttemptNotice] = useState('');
  const [savingAttempt, setSavingAttempt] = useState(false);
  const activeAttemptIdRef = useRef(null);
  const activeRevisionKeyRef = useRef(null);
  const [revisionBanner, setRevisionBanner] = useState(null);

  // Phase 5 learning notes state (user-ID-scoped local draft + timestamp conflict protection)
  const [notes, setNotes] = useState('');
  const [notesSaveState, setNotesSaveState] = useState('idle');
  const [notesSaveMessage, setNotesSaveMessage] = useState('');
  const [notesConflict, setNotesConflict] = useState(null);
  const notesRef = useRef('');
  const lastSavedNotesRef = useRef('');
  const loadedOwnerUserIdRef = useRef(null);
  const problemSlugRef = useRef('');
  const attemptScopeRef = useRef('active');
  const notesConflictRef = useRef(null);

  // Runner & input state
  const [rawInputs, setRawInputs] = useState({});
  const [freeformArgsText, setFreeformArgsText] = useState('');
  const [bottomTab, setBottomTab] = useState('input'); // 'input' | 'result' | 'dryrun'
  const [running, setRunning] = useState(false);
  const [activeMode, setActiveMode] = useState(null); // 'run' | 'submit'
  const [runResult, setRunResult] = useState(null);
  const [submitResult, setSubmitResult] = useState(null);

  // Phase 6 Hint-only AI state (saved on active attempt, levels unlock 1 -> 2 -> 3)
  const [hints, setHints] = useState([]);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [hintRequesting, setHintRequesting] = useState(false);
  const [hintRequestLevel, setHintRequestLevel] = useState(null);
  const [hintRetryingLevel, setHintRetryingLevel] = useState(null);
  const [aiHelpQuota, setAiHelpQuota] = useState(null);
  const [hintError, setHintError] = useState(null);
  const [lastFailedTest, setLastFailedTest] = useState(null);

  // Phase 7 Easier question fallback state
  const [easierOfferUnlocked, setEasierOfferUnlocked] = useState(false);
  const [easierCreating, setEasierCreating] = useState(false);
  const [easierProgress, setEasierProgress] = useState('');
  const [easierError, setEasierError] = useState(null);

  // Phase 8 Explanation after success state (Groq only)
  const [explanation, setExplanation] = useState(null);
  const [explanationLoading, setExplanationLoading] = useState(false);
  const [explanationError, setExplanationError] = useState(null);
  const [dryRunCodeOverride, setDryRunCodeOverride] = useState(null);
  const [dryRunTestContext, setDryRunTestContext] = useState(null);

  // Phase 9 Study Together button state
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Convert-to-Tree upgrade state for existing saved tree-as-array user problems
  const [convertingToTree, setConvertingToTree] = useState(false);
  const [convertProgress, setConvertProgress] = useState('');
  const [convertError, setConvertError] = useState('');
  const [convertNotice, setConvertNotice] = useState('');
  const [dismissConvertBanner, setDismissConvertBanner] = useState(false);

  // Persistent resizable split layout & narrow-screen pane switcher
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
  const [mobilePane, setMobilePane] = useState('question'); // 'question' | 'code' | 'results'

  // Phase 3 Dry Run state & dedicated full-viewport layout state
  const [dryRunMode, setDryRunMode] = useState(false);
  const [showStatementInDryRun, setShowStatementInDryRun] = useState(false);
  const [dryRunPhase, setDryRunPhase] = useState('idle'); // 'idle' | 'preparing' | 'running' | 'ready'
  const [dryRunData, setDryRunData] = useState(null);
  const [dryRunStepIndex, setDryRunStepIndex] = useState(0);
  const [dryRunPlaying, setDryRunPlaying] = useState(false);
  const [splitPercent, setSplitPercent] = useState(52);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const splitContainerRef = useRef(null);

  // Staged test creation state (Stage 1 -> Stage 2 -> Stage 3)
  const [stages, setStages] = useState(INITIAL_STAGES);
  const autoTriggeredKeyRef = useRef('');
  const lastStarterRef = useRef('');
  const activeRunIdRef = useRef(0);
  const loadSeqRef = useRef(0);

  const applyProblemUpdate = useCallback((updated) => {
    setProblem(updated);
    setRawInputs(buildInitialParamInputs(updated));
    setCode((currentCode) => {
      const untouched =
        !currentCode.trim() || currentCode === lastStarterRef.current;
      const nextStarter = getStarterCodeForLanguage(updated, language);
      lastStarterRef.current = nextStarter;
      return untouched ? nextStarter : currentCode;
    });
  }, [language]);

  /**
   * Executes Stage 1 -> Stage 2 -> Stage 3 (or resumes from a specific stage on Retry).
   * - Stage 1 (~1-5s) enables Run immediately if examples exist.
   * - Stage 2 runs in background and enables Submit when done.
   * - Stage 3 runs last in background without blocking Run or Submit.
   */
  const runStagedPipeline = useCallback(
    async (startProblem, { fromStage = 1 } = {}) => {
      if (!startProblem || startProblem.source !== 'user') return;

      const runId = ++activeRunIdRef.current;
      const isActive = () => activeRunIdRef.current === runId;

      const updateStage = (key, patch) => {
        if (!isActive()) return;
        setStages((prev) => ({
          ...prev,
          [key]: { ...prev[key], ...patch },
        }));
      };

      let current = startProblem;

      // ---------- STAGE 1: Signature, params, constraints & statement examples ----------
      if (fromStage <= 1) {
        updateStage('stage1', {
          status: 'running',
          message: 'Extracting signature, params, constraints & examples...',
          durationMs: null,
          noExamples: false,
        });

        try {
          const s1 = await runStage1(current, {
            onProgress: (msg) => updateStage('stage1', { message: msg }),
          });
          if (!isActive()) return;

          current = s1.problem;
          if (!s1.skipped) {
            applyProblemUpdate(current);
          }

          updateStage('stage1', {
            status: 'done',
            durationMs: s1.durationMs,
            noExamples: !s1.hasExamples,
            message: s1.hasExamples
              ? `Ready (${current.examples.length} example${current.examples.length === 1 ? '' : 's'}) — Run is enabled`
              : 'No examples found in statement — waiting for Stage 2 to generate test inputs',
          });
        } catch (err) {
          updateStage('stage1', {
            status: 'error',
            message: err.message || 'Stage 1 failed.',
          });
          return;
        }
      }

      // ---------- STAGE 2: Reference, brute force, generator & Web Worker verification ----------
      if (fromStage <= 2) {
        // When a user problem already has referenceSolution + functionName + params
        // (already saved before this update, or after editing constraints), try a
        // ZERO-AI local Web Worker tier rebuild first before spending a Gemini call.
        const canTryLocalFirst =
          fromStage === 2 &&
          Boolean(current.referenceSolution) &&
          Boolean(current.functionName) &&
          (current.params || []).length > 0 &&
          !current._forceAiStage2;

        if (canTryLocalFirst) {
          updateStage('stage2', {
            status: 'running',
            message: 'Rebuilding constraint tiers in Web Worker (0 AI calls)...',
            durationMs: null,
          });
          try {
            const localRes = await runLocalTierUpgrade(current, {
              onProgress: (msg) => updateStage('stage2', { message: msg }),
            });
            if (!isActive()) return;

            current = localRes.problem;
            applyProblemUpdate(current);

            updateStage('stage2', {
              status:
                current.verificationStatus === 'verified' ? 'done' : 'warn',
              durationMs: localRes.durationMs,
              message:
                current.verificationStatus === 'verified'
                  ? `Upgraded with 0 AI calls (${current.tests.length} small + ${current.seedTests.length} large seed tests)`
                  : `Upgraded locally (${current.totalTests} tests, unverified) — click Retry for fresh AI generation`,
            });
          } catch (localErr) {
            // Fall back to full AI Stage 2 if local upgrade could not satisfy constraints
            updateStage('stage2', {
              status: 'running',
              message: `Local rebuild failed (${localErr.message}) — running AI Stage 2...`,
              durationMs: null,
            });
            try {
              const s2 = await runStage2(current, {
                onProgress: (msg) => updateStage('stage2', { message: msg }),
              });
              if (!isActive()) return;
              current = s2.problem;
              applyProblemUpdate(current);
              updateStage('stage2', {
                status:
                  current.verificationStatus === 'verified' ? 'done' : 'warn',
                durationMs: s2.durationMs,
                message:
                  current.verificationStatus === 'verified'
                    ? `Verified (${current.tests.length} small + ${current.seedTests.length} large seed tests) — Submit is enabled`
                    : `Unverified (${current.totalTests} tests) — ${current.verificationNote || 'mismatch detected'}`,
              });
            } catch (err) {
              updateStage('stage2', {
                status: 'error',
                message: err.message || 'Stage 2 failed.',
              });
              return;
            }
          }
        } else {
          updateStage('stage2', {
            status: 'running',
            message: 'Creating solutions & constraint-tiered tests in background...',
            durationMs: null,
          });

          try {
            const s2 = await runStage2(current, {
              onProgress: (msg) => updateStage('stage2', { message: msg }),
            });
            if (!isActive()) return;

            current = s2.problem;
            applyProblemUpdate(current);

            updateStage('stage2', {
              status:
                current.verificationStatus === 'verified' ? 'done' : 'warn',
              durationMs: s2.durationMs,
              message:
                current.verificationStatus === 'verified'
                  ? `Verified (${current.tests.length} small + ${current.seedTests.length} large seed tests) — Submit is enabled`
                  : `Unverified (${current.totalTests} tests) — ${current.verificationNote || 'mismatch detected'}`,
            });
          } catch (err) {
            updateStage('stage2', {
              status: 'error',
              message: err.message || 'Stage 2 failed.',
            });
            return;
          }
        }
      }
      // Note (Phase 7): Stage 3 (warm-up problem) is no longer auto-run here.
      // It is created on demand ONLY if missing when the user clicks "Try an easier one".
    },
    [applyProblemUpdate]
  );

  const persistAttempt = useCallback(
    async ({
      status = null,
      passedTests,
      totalTests,
      examplesOnly = false,
      easierOfferUnlocked: unlockEasier = false,
      codeValue = code,
      languageValue = language,
      rawInputsValue = rawInputs,
      freeformValue = freeformArgsText,
      showSavedToast = false,
    } = {}) => {
      if (!user || !problem) return null;
      // Guard: never sync another account's in-memory state under a new login
      if (
        loadedOwnerUserIdRef.current &&
        String(loadedOwnerUserIdRef.current) !== String(user._id)
      ) {
        return null;
      }

      setSavingAttempt(true);
      try {
        const bodyPayload = {
          problemSlug: problem.slug,
          attemptId: activeAttemptIdRef.current || undefined,
          revisionKey: activeRevisionKeyRef.current || undefined,
          language: languageValue,
          code: codeValue,
          status: status || undefined,
          passedTests,
          totalTests,
          dryRunInput: {
            rawInputs: rawInputsValue,
            freeformArgsText: freeformValue,
          },
          examplesOnly,
          easierOfferUnlocked: unlockEasier || undefined,
        };

        // Include latest notes unless the user hasn't resolved a timestamp conflict yet
        if (!notesConflictRef.current) {
          bodyPayload.notes = notesRef.current;
        }

        const res = await authFetch('/api/attempts/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          // On 401 expired session, authFetch pops up SessionExpiredModal while
          // keeping both editor code AND unsaved notes completely intact!
          return null;
        }

        if (data.attempt) {
          activeAttemptIdRef.current = data.attempt._id;
          setActiveAttempt(data.attempt);
          if (activeRevisionKeyRef.current) {
            clearRevisionCodeDraft({
              userId: user._id,
              slug: problem.slug,
              revisionKey: activeRevisionKeyRef.current,
            });
          }
          if (!notesConflictRef.current) {
            lastSavedNotesRef.current = data.attempt.notes ?? '';
            clearNotesDraft({
              userId: user._id,
              slug: problem.slug,
              attemptScope: attemptScopeRef.current,
            });
            setNotesSaveState('saved');
            setNotesSaveMessage('Saved to active attempt.');
          }
          if (data.reviewUpdate?.action === 'completed') {
            setRevisionBanner((prev) =>
              prev ? { ...prev, completed: true } : prev
            );
            setAttemptNotice(
              'Day 7 revision complete — removed from Revise today!'
            );
          } else if (data.reviewUpdate?.action === 'advanced') {
            setRevisionBanner((prev) =>
              prev
                ? {
                    ...prev,
                    completed: true,
                    nextIntervalDays: data.reviewUpdate.nextIntervalDays,
                  }
                : prev
            );
            setAttemptNotice(
              `Revision passed! Next review scheduled in ${data.reviewUpdate.nextIntervalDays} days.`
            );
          } else if (data.examplesOnlyDowngraded) {
            setAttemptNotice(
              'Examples only — saved as In Progress (not marked Passed until full tests run).'
            );
          } else if (showSavedToast) {
            setAttemptNotice('Attempt saved.');
          }
        }
        return data.attempt || null;
      } catch {
        return null;
      } finally {
        setSavingAttempt(false);
      }
    },
    [user, problem, code, language, rawInputs, freeformArgsText]
  );

  // Sync only "What I learned" notes to the active attempt without touching code/status
  const syncNotesOnly = useCallback(
    async (textToSave) => {
      if (!user || !problem) return false;
      if (String(loadedOwnerUserIdRef.current) !== String(user._id)) {
        return false;
      }

      setNotesSaveState('saving');
      setNotesSaveMessage('Saving notes...');

      try {
        const res = await authFetch('/api/attempts/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            problemSlug: problem.slug,
            attemptId: activeAttemptIdRef.current || undefined,
            notes: textToSave,
          }),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (res.status === 401) {
            setNotesSaveState('local-only');
            setNotesSaveMessage(
              'Login expired — notes are safe locally under your account. Log in again to sync.'
            );
          } else {
            setNotesSaveState('error');
            setNotesSaveMessage(data.error || 'Could not save notes (kept locally).');
          }
          return false;
        }

        if (data.attempt) {
          activeAttemptIdRef.current = data.attempt._id;
          setActiveAttempt(data.attempt);
          lastSavedNotesRef.current = data.attempt.notes ?? textToSave;

          // Clear local draft only if the user hasn't typed more text while saving
          if (notesRef.current === textToSave) {
            clearNotesDraft({
              userId: user._id,
              slug: problem.slug,
              attemptScope: attemptScopeRef.current,
            });
            setNotesSaveState('saved');
            setNotesSaveMessage('Saved to active attempt.');
          }
        }
        return true;
      } catch {
        setNotesSaveState('error');
        setNotesSaveMessage('Offline — notes kept safely in your browser draft.');
        return false;
      }
    },
    [user, problem]
  );

  function handleNotesChange(nextText) {
    setNotes(nextText);
    notesRef.current = nextText;

    // Scope local draft strictly to the owning account ID (never another user's key)
    const draftOwnerId = user?._id
      ? String(user._id)
      : sessionExpired
        ? loadedOwnerUserIdRef.current
        : null;

    if (draftOwnerId && problem?.slug) {
      saveNotesDraft({
        userId: draftOwnerId,
        slug: problem.slug,
        attemptScope: attemptScopeRef.current,
        text: nextText,
      });
    }

    if (user) {
      setNotesSaveState('dirty');
      setNotesSaveMessage('Auto-saving shortly...');
    } else if (sessionExpired) {
      setNotesSaveState('local-only');
      setNotesSaveMessage(
        'Login expired — draft kept locally under your account; log in again to sync.'
      );
    } else {
      setNotesSaveState('local-only');
      setNotesSaveMessage('Log in to save learning notes to History.');
    }
  }

  function handleKeepServerNotes() {
    if (!notesConflict || !user || !problem) return;
    clearNotesDraft({
      userId: user._id,
      slug: problem.slug,
      attemptScope: attemptScopeRef.current,
    });
    const serverText = notesConflict.serverNotes;
    setNotes(serverText);
    notesRef.current = serverText;
    lastSavedNotesRef.current = serverText;
    setNotesConflict(null);
    notesConflictRef.current = null;
    setNotesSaveState('saved');
    setNotesSaveMessage('Kept server notes.');
  }

  async function handleUseLocalDraft() {
    if (!notesConflict || !user || !problem) return;
    const draftText = notesConflict.draft.text;
    setNotesConflict(null);
    notesConflictRef.current = null;
    setNotes(draftText);
    notesRef.current = draftText;
    saveNotesDraft({
      userId: user._id,
      slug: problem.slug,
      attemptScope: attemptScopeRef.current,
      text: draftText,
    });
    await syncNotesOnly(draftText);
  }

  async function handleStartFresh() {
    if (!problem) return;

    const resetInputs = buildInitialParamInputs(problem);
    const freshStarter = getStarterCodeForLanguage(problem, language);
    codeByLangRef.current = { [language]: freshStarter };
    setCode(freshStarter);
    lastStarterRef.current = freshStarter;
    setRawInputs(resetInputs);
    setFreeformArgsText('');
    setRunResult(null);
    setSubmitResult(null);
    setDryRunData(null);
    setDryRunPhase('idle');
    setDryRunStepIndex(0);
    setDryRunMode(false);
    setRestoredFromHistory(false);
    setAttemptNotice('');

    if (user) {
      clearNotesDraft({
        userId: user._id,
        slug: problem.slug,
        attemptScope: attemptScopeRef.current,
      });
    }
    setNotes('');
    notesRef.current = '';
    lastSavedNotesRef.current = '';
    setNotesConflict(null);
    notesConflictRef.current = null;
    setNotesSaveState('idle');
    setNotesSaveMessage('');
    setHints([]);
    setHintsUsed(0);
    setHintError(null);
    setLastFailedTest(null);
    setEasierOfferUnlocked(false);
    setEasierCreating(false);
    setEasierProgress('');
    setEasierError(null);
    setExplanation(null);
    setExplanationLoading(false);
    setExplanationError(null);
    setDryRunCodeOverride(null);
    attemptScopeRef.current = 'active';

    if (attemptIdFromQuery) {
      setSearchParams({}, { replace: true });
    }

    if (!user) return;

    setSavingAttempt(true);
    try {
      const res = await authFetch('/api/attempts/start-fresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          problemSlug: problem.slug,
          language,
          starterCode: freshStarter,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.attempt) {
        activeAttemptIdRef.current = data.attempt._id;
        setActiveAttempt(data.attempt);
        setAttemptNotice(
          'Started a fresh attempt (previous attempt kept in History).'
        );
      }
    } finally {
      setSavingAttempt(false);
    }
  }

  // Debounced auto-save (1s after typing pause, or immediately after same user re-logs in)
  useEffect(() => {
    if (!user || !problem || loading || notesConflict) return undefined;
    if (String(loadedOwnerUserIdRef.current) !== String(user._id)) {
      return undefined;
    }
    if (notes === lastSavedNotesRef.current) return undefined;

    const timer = setTimeout(() => {
      syncNotesOnly(notes);
    }, 1000);

    return () => clearTimeout(timer);
  }, [notes, user, problem, loading, notesConflict, syncNotesOnly]);

  // Flush unsaved notes on page leave / tab close using keepalive fetch
  useEffect(() => {
    const flushUnsavedNotes = () => {
      const token = getStoredToken();
      const ownerId = loadedOwnerUserIdRef.current;
      const currentSlug = problemSlugRef.current;
      if (!token || !ownerId || !currentSlug) return;
      if (notesConflictRef.current) return;
      if (notesRef.current === lastSavedNotesRef.current) return;
      // Ensure logged-in user still owns the loaded notes
      if (!user || String(user._id) !== String(ownerId)) return;

      fetch('/api/attempts/save', {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          problemSlug: currentSlug,
          attemptId: activeAttemptIdRef.current || undefined,
          notes: notesRef.current,
        }),
      }).catch(() => {});
    };

    window.addEventListener('beforeunload', flushUnsavedNotes);
    return () => {
      window.removeEventListener('beforeunload', flushUnsavedNotes);
      flushUnsavedNotes();
    };
  }, [user]);

  useEffect(() => {
    if (authLoading) return;

    const currentKey = `${slug}:${attemptIdFromQuery}:${isReviseMode ? 'revise' : 'solo'}`;
    const incomingUserId = user?._id ? String(user._id) : null;
    const loadedOwnerId = loadedOwnerUserIdRef.current;

    // 1. If the session just expired mid-edit, keep the current user's code & notes intact
    //    behind SessionExpiredModal (do NOT reload or wipe state!).
    if (sessionExpired && loadedKeyRef.current === currentKey) {
      return;
    }

    // 2. If the EXACT SAME user re-logged in via SessionExpiredModal on this same problem,
    //    keep their unsaved code & notes intact so debounced auto-save syncs them immediately!
    if (
      loadedKeyRef.current === currentKey &&
      problem &&
      !error &&
      incomingUserId &&
      loadedOwnerId === incomingUserId
    ) {
      return;
    }

    // 3. Otherwise (new problem, logged out, OR a DIFFERENT user logged in inside the modal),
    //    never show or sync the previous account's notes — reload cleanly for the current user!
    let cancelled = false;
    const loadSeq = ++loadSeqRef.current;
    const isStaleLoad = () => cancelled || loadSeq !== loadSeqRef.current;
    activeRunIdRef.current += 1;

    async function loadProblem() {
      setLoading(true);
      setError(null);
      setRunResult(null);
      setSubmitResult(null);
      setDryRunMode(false);
      setShowStatementInDryRun(false);
      setDryRunData(null);
      setDryRunPhase('idle');
      setDryRunStepIndex(0);
      setDryRunPlaying(false);
      setActiveMode(null);
      setBottomTab('input');
      setStages(INITIAL_STAGES);
      setActiveAttempt(null);
      activeAttemptIdRef.current = null;
      activeRevisionKeyRef.current = null;
      setRevisionBanner(null);
      setRestoredFromHistory(false);
      setAttemptNotice('');
      setNotes('');
      notesRef.current = '';
      lastSavedNotesRef.current = '';
      setNotesConflict(null);
      notesConflictRef.current = null;
      setNotesSaveState('idle');
      setNotesSaveMessage('');
      setHints([]);
      setHintsUsed(0);
      setHintError(null);
      setLastFailedTest(null);
      setEasierOfferUnlocked(false);
      setEasierCreating(false);
      setEasierProgress('');
      setEasierError(null);
      setExplanation(null);
      setExplanationLoading(false);
      setExplanationError(null);
      setDryRunCodeOverride(null);
      setDryRunTestContext(null);
      setConvertingToTree(false);
      setConvertProgress('');
      setConvertError('');
      setConvertNotice('');
      setDismissConvertBanner(false);
      loadedOwnerUserIdRef.current = incomingUserId;
      attemptScopeRef.current = attemptIdFromQuery || 'active';

      try {
        // Launch problem, saved attempt, and AI quota requests in parallel so
        // they don't waterfall. We still await all of them before applying state
        // so starter code can NEVER overwrite the user's saved attempt code, and
        // any late reply from a previously opened problem is ignored via loadSeq.
        const problemPromise = authFetch(
          `/api/problems/${encodeURIComponent(slug)}`
        ).then(async (res) => ({
          ok: res.ok,
          status: res.status,
          data: await res.json().catch(() => ({})),
        }));

        const attemptPromise = user
          ? authFetch(
              attemptIdFromQuery
                ? `/api/attempts/${encodeURIComponent(attemptIdFromQuery)}`
                : `/api/attempts/active/${encodeURIComponent(slug)}`
            )
              .then(async (res) =>
                res.ok ? await res.json().catch(() => null) : null
              )
              .catch(() => null)
          : Promise.resolve(null);

        const quotaPromise = user
          ? authFetch('/api/hints/quota')
              .then(async (res) =>
                res.ok ? await res.json().catch(() => null) : null
              )
              .catch(() => null)
          : Promise.resolve(null);

        const [problemRes, attData, qData] = await Promise.all([
          problemPromise,
          attemptPromise,
          quotaPromise,
        ]);

        if (isStaleLoad()) return;

        if (!problemRes.ok) {
          throw new Error(
            problemRes.data?.error ||
              `Problem not found (HTTP ${problemRes.status})`
          );
        }

        // Apply problem first, then overlay saved attempt so starterCode never
        // overwrites saved user code.
        const loaded = problemRes.data.problem;
        problemSlugRef.current = loaded.slug;
        setProblem(loaded);
        let initialLanguage = 'javascript';
        let initialCode = loaded.starterCode || '';
        let initialInputs = buildInitialParamInputs(loaded);
        let initialFreeform = '';
        let serverNotes = '';
        let serverNotesUpdatedAt = null;
        codeByLangRef.current = {};

        if (user && qData?.quota) {
          setAiHelpQuota(qData.quota);
        }

        const found = user ? attData?.attempt : null;
        const attemptMatchesProblem =
          found &&
          (!found.problem?.slug || found.problem.slug === loaded.slug);

        const todayKey = getLocalDateKey();
        const activeRev = loaded.activeReview || null;
        const isReviewDueToday = Boolean(
          activeRev &&
            activeRev.status === 'active' &&
            activeRev.dueDateKey <= todayKey
        );

        // Revision mode (?revise=1):
        // - Start from a clean editor without deleting the user's old attempt in History.
        // - Assign a deterministic `revisionKey` so at most ONE new attempt is created
        //   per revision cycle and refreshing `?revise=1` restores the user's revision code.
        const useRevisionFlow = Boolean(
          isReviseMode && user && !loaded.isEasierProblem && !attemptIdFromQuery
        );

        let shouldHydrateFoundAttempt = Boolean(attemptMatchesProblem);

        if (useRevisionFlow) {
          const targetRevisionKey = isReviewDueToday
            ? activeRev.revisionKey
            : attemptMatchesProblem && found.revisionKey
              ? found.revisionKey
              : `manual:${todayKey}`;

          activeRevisionKeyRef.current = targetRevisionKey;
          attemptScopeRef.current = `revise:${targetRevisionKey}`;

          const isSameRevisionAttempt = Boolean(
            attemptMatchesProblem && found.revisionKey === targetRevisionKey
          );

          if (isSameRevisionAttempt) {
            // Refreshing `?revise=1` after saving/submitting restores THAT exact revision attempt
            shouldHydrateFoundAttempt = true;
            setRevisionBanner({
              intervalDays: activeRev?.intervalDays || 1,
              dueDateKey: activeRev?.dueDateKey || todayKey,
              previousAttemptId: null,
              completed: !isReviewDueToday && found.status === 'passed',
            });
          } else {
            // Clean revision start: leave old attempt untouched in History!
            shouldHydrateFoundAttempt = false;
            const unsavedRevisionCode = readRevisionCodeDraft({
              userId: user._id,
              slug: loaded.slug,
              revisionKey: targetRevisionKey,
            });
            if (unsavedRevisionCode !== null) {
              initialCode = unsavedRevisionCode;
            }
            setRevisionBanner({
              intervalDays: activeRev?.intervalDays || 1,
              dueDateKey: activeRev?.dueDateKey || todayKey,
              previousAttemptId: attemptMatchesProblem ? found._id : null,
              completed: false,
            });
          }
        }

        if (shouldHydrateFoundAttempt && attemptMatchesProblem) {
          activeAttemptIdRef.current = found._id;
          setActiveAttempt(found);
          setRestoredFromHistory(Boolean(attemptIdFromQuery));
          initialLanguage = normalizeLanguage(found.language);
          setHints(Array.isArray(found.hints) ? found.hints : []);
          setHintsUsed(Number(found.hintsUsed) || 0);
          setEasierOfferUnlocked(
            Boolean(!loaded.isEasierProblem && found.easierOfferUnlocked)
          );
          setExplanation(
            found.explanation && found.explanation.idea
              ? found.explanation
              : null
          );
          serverNotes = typeof found.notes === 'string' ? found.notes : '';
          serverNotesUpdatedAt =
            found.notesUpdatedAt || found.updatedAt || found.date || null;

          if (typeof found.code === 'string' && found.code.trim()) {
            initialCode = found.code;
          } else {
            initialCode = getStarterCodeForLanguage(loaded, initialLanguage);
          }
          if (found.dryRunInput && typeof found.dryRunInput === 'object') {
            if (
              found.dryRunInput.rawInputs &&
              typeof found.dryRunInput.rawInputs === 'object'
            ) {
              initialInputs = {
                ...initialInputs,
                ...found.dryRunInput.rawInputs,
              };
            }
            if (typeof found.dryRunInput.freeformArgsText === 'string') {
              initialFreeform = found.dryRunInput.freeformArgsText;
            }
          }
        }

        if (isStaleLoad()) return;
        loadedKeyRef.current = currentKey;
        lastStarterRef.current = getStarterCodeForLanguage(loaded, initialLanguage);
        codeByLangRef.current = { [initialLanguage]: initialCode };
        setLanguage(initialLanguage);
        setCode(initialCode);
        setRawInputs(initialInputs);
        setFreeformArgsText(initialFreeform);
        if (initialLanguage === 'cpp' && !isCppCompilerReady()) {
          ensureCppCompilerReady({
            onProgress: (info) => setCompilerStatus(info),
          }).catch(() => {});
        } else if (initialLanguage === 'java' && !isJavaCompilerReady()) {
          ensureJavaCompilerReady({
            onProgress: (info) => setCompilerStatus(info),
          }).catch(() => {});
        } else if (initialLanguage === 'python' && !isPythonRuntimeReady()) {
          ensurePythonRuntimeReady({
            onProgress: (info) => setCompilerStatus(info),
          }).catch(() => {});
        }

        // Resolve user-ID-scoped local draft vs server notes by timestamp
        if (user) {
          const draft = readNotesDraft({
            userId: user._id,
            slug: loaded.slug,
            attemptScope: attemptScopeRef.current,
          });
          const resolution = resolveNotesDraft({
            draft,
            serverNotes,
            serverUpdatedAt: serverNotesUpdatedAt,
          });

          if (resolution.action === 'use-draft') {
            lastSavedNotesRef.current = serverNotes;
            setNotes(resolution.draft.text);
            notesRef.current = resolution.draft.text;
            setNotesSaveState('dirty');
            setNotesSaveMessage('Restored unsaved local draft — syncing...');
          } else if (resolution.action === 'conflict') {
            lastSavedNotesRef.current = serverNotes;
            setNotes(serverNotes);
            notesRef.current = serverNotes;
            setNotesConflict(resolution);
            notesConflictRef.current = resolution;
            setNotesSaveState('conflict');
            setNotesSaveMessage(
              'Choose whether to keep server notes or use your older local draft.'
            );
          } else {
            clearNotesDraft({
              userId: user._id,
              slug: loaded.slug,
              attemptScope: attemptScopeRef.current,
            });
            lastSavedNotesRef.current = serverNotes;
            setNotes(serverNotes);
            notesRef.current = serverNotes;
            setNotesSaveState(serverNotes ? 'saved' : 'idle');
            setNotesSaveMessage('');
          }
        }

        const hasRefAndSig =
          Boolean(loaded.referenceSolution) &&
          Boolean(loaded.functionName) &&
          (loaded.params || []).length > 0;
        const missingSeedTiers =
          loaded.source === 'user' &&
          hasRefAndSig &&
          (loaded.seedTests || []).length === 0 &&
          (loaded.tierWarnings || []).length === 0;
        const canUpgradeWithoutAi =
          loaded.source === 'user' &&
          hasRefAndSig &&
          (loaded.testsStale || missingSeedTiers);
        const needsFullAi =
          loaded.source === 'user' &&
          !canUpgradeWithoutAi &&
          (loaded.testsStale ||
            loaded.totalTests === 0 ||
            !loaded.referenceSolution);
        const triggerKey = `${loaded.slug}:${loaded.testsStale}:${loaded.totalTests}:${(loaded.seedTests || []).length}`;
        if (canUpgradeWithoutAi && autoTriggeredKeyRef.current !== triggerKey) {
          autoTriggeredKeyRef.current = triggerKey;
          runStagedPipeline(loaded, { fromStage: 2 });
        } else if (needsFullAi && autoTriggeredKeyRef.current !== triggerKey) {
          autoTriggeredKeyRef.current = triggerKey;
          runStagedPipeline(loaded, { fromStage: 1 });
        }
      } catch (err) {
        if (!isStaleLoad()) {
          setError(err.message || 'Could not load problem');
        }
      } finally {
        if (!isStaleLoad()) {
          setLoading(false);
        }
      }
    }

    loadProblem();
    return () => {
      cancelled = true;
      loadSeqRef.current += 1;
      activeRunIdRef.current += 1;
    };
  }, [slug, attemptIdFromQuery, isReviseMode, user?._id, authLoading, sessionExpired, runStagedPipeline]);

  // Re-validate typed inputs AND constraints on every keystroke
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
      if (constraintError) {
        map[param.name] = { ok: false, error: constraintError };
      } else {
        map[param.name] = parsed;
      }
    }
    return map;
  }, [problem, rawInputs]);

  const freeformParsed = useMemo(
    () => parseFreeformArgs(freeformArgsText),
    [freeformArgsText]
  );

  const hasInputError = useMemo(() => {
    if (!problem) return false;
    if (problem.params?.length > 0) {
      return problem.params.some((p) => !parsedParams[p.name]?.ok);
    }
    return !freeformParsed.ok;
  }, [problem, parsedParams, freeformParsed]);

  async function handleDeleteProblem() {
    if (!problem || problem.source !== 'user' || deleting) return;

    const confirmed = window.confirm(
      `Delete "${problem.title}"? This will also remove its generated tests and hidden warm-up problem.`
    );
    if (!confirmed) return;

    setDeleting(true);
    try {
      const response = await authFetch(
        `/api/problems/${encodeURIComponent(problem.slug)}`,
        { method: 'DELETE' }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Delete failed (HTTP ${response.status})`);
      }
      navigate('/problems');
    } catch (err) {
      setError(err.message || 'Could not delete problem');
      setDeleting(false);
    }
  }

  function handleChangeParam(name, nextText) {
    setRawInputs((prev) => ({ ...prev, [name]: nextText }));
  }

  // Stage-aware Run / Submit gating:
  // - Run is enabled as soon as Stage 1 finishes with examples (not blocked by Stage 2 or 3).
  // - If Stage 1 found no examples, wait for Stage 2.
  // - Submit is enabled as soon as Stage 2 finishes (not blocked by Stage 3).
  const stage1Busy = stages.stage1.status === 'running';
  const stage2Busy = stages.stage2.status === 'running';
  const dryRunBusy = dryRunPhase === 'preparing' || dryRunPhase === 'running';
  const waitingForExamples =
    stages.stage1.noExamples &&
    (problem?.totalTests || 0) === 0 &&
    stage2Busy;
  const runDisabled = running || dryRunBusy || stage1Busy || waitingForExamples;
  const submitDisabled = running || dryRunBusy || stage1Busy || stage2Busy;

  function handleCodeChange(nextCode) {
    setCode(nextCode);
    codeByLangRef.current[language] = nextCode;
    if (user && problem?.slug && activeRevisionKeyRef.current) {
      saveRevisionCodeDraft(
        {
          userId: user._id,
          slug: problem.slug,
          revisionKey: activeRevisionKeyRef.current,
        },
        nextCode
      );
    }
    // Clear stale line highlight when editing code
    if (dryRunData) {
      setDryRunData(null);
      setDryRunPhase('idle');
      setDryRunStepIndex(0);
    }
  }

  function handleLanguageChange(nextLangRaw) {
    const nextLang = normalizeLanguage(nextLangRaw);
    if (nextLang === language || !problem) return;

    // Preserve current language's code in memory so switching never discards edits
    codeByLangRef.current[language] = code;
    const savedForNext = codeByLangRef.current[nextLang];
    const nextStarter = getStarterCodeForLanguage(problem, nextLang);
    const nextCode =
      typeof savedForNext === 'string' && savedForNext.trim()
        ? savedForNext
        : nextStarter;

    lastStarterRef.current = nextStarter;
    setLanguage(nextLang);
    setCode(nextCode);
    setRunResult(null);
    setSubmitResult(null);
    setDryRunData(null);
    setDryRunPhase('idle');
    setDryRunMode(false);

    // Lazy-load the C++ or Java compiler ONLY when that language is chosen, with live progress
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

  // Auto-play timer for Dry Run mode
  const dryRunStepCount = dryRunData?.steps?.length || 0;
  useEffect(() => {
    if (!dryRunPlaying || dryRunStepCount === 0) return undefined;
    if (dryRunStepIndex >= dryRunStepCount - 1) {
      setDryRunPlaying(false);
      return undefined;
    }
    const timer = setTimeout(() => {
      setDryRunStepIndex((prev) => Math.min(dryRunStepCount - 1, prev + 1));
    }, 480);
    return () => clearTimeout(timer);
  }, [dryRunPlaying, dryRunStepIndex, dryRunStepCount]);

  // Left/Right arrow keys step Back/Next while in Dry Run mode when editor is NOT focused
  useEffect(() => {
    if (!dryRunMode || dryRunStepCount === 0) return undefined;

    function handleKeyDown(event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;

      const active = document.activeElement;
      if (active?.closest?.('.monaco-editor')) return;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }

      event.preventDefault();
      setDryRunPlaying(false);
      if (event.key === 'ArrowLeft') {
        setDryRunStepIndex((prev) => Math.max(0, prev - 1));
      } else {
        setDryRunStepIndex((prev) => Math.min(dryRunStepCount - 1, prev + 1));
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dryRunMode, dryRunStepCount]);

  // Draggable divider between Code (left) and Variables (right) in Dry Run mode
  function handleDividerPointerDown(event) {
    event.preventDefault();
    setDraggingSplit(true);

    const handleMove = (moveEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.max(25, Math.min(75, pct)));
    };

    const handleUp = () => {
      setDraggingSplit(false);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  }

  function handleExitDryRun() {
    setDryRunPlaying(false);
    setDryRunMode(false);
    setShowStatementInDryRun(false);
    setDryRunCodeOverride(null);
    setDryRunTestContext(null);
  }

  /**
   * "Dry run this test" on a failed Submit case:
   * - Traces the exact submitted code on that failing test's input.
   * - Shows Expected vs. Actual output beside the Dry run inspector.
   * - Only skips very large inputs (>= 5,000 items or huge seeds) up front;
   *   otherwise traces normally and relies on the 500-step cap, offering a
   *   smaller failing test if one exists.
   */
  async function handleDryRunFailedCase(caseItem) {
    if (!problem || !caseItem) return;

    if (document.activeElement?.closest?.('.monaco-editor')) {
      document.activeElement.blur();
    }

    const submittedCode =
      typeof submitResult?.submittedCode === 'string'
        ? submitResult.submittedCode
        : code;
    const allCases = submitResult?.cases || [];
    const smallerFailingTest = findSmallerFailingCase(allCases, caseItem);
    const tooLargeUpFront = isInputTooLargeForDryRun(caseItem);

    setDryRunCodeOverride(submittedCode);
    setDryRunTestContext({
      label: caseItem.label || 'Failed Test',
      sizeSummary: caseItem.sizeSummary || '',
      inputDisplay: caseItem.inputDisplay || '',
      expected: caseItem.expected,
      actual: caseItem.actual,
      status: caseItem.status,
      error: caseItem.error || '',
      errorName: caseItem.errorName || '',
      isUnverified: !stage2Busy && problem.verificationStatus === 'unverified',
      tooLargeUpFront,
      smallerFailingTest,
      caseObj: caseItem,
    });
    setDryRunMode(true);
    setShowStatementInDryRun(false);
    setDryRunPlaying(false);
    setDryRunStepIndex(0);

    if (tooLargeUpFront) {
      setDryRunData({
        status: 'ok',
        steps: [],
        truncated: true,
        limit: 500,
        skippedTooLarge: true,
      });
      setDryRunPhase('ready');
      return;
    }

    setDryRunData(null);
    setDryRunPhase('preparing');

    const trace = await runDryRunInWorker({
      code: submittedCode,
      functionName: problem.functionName,
      args: Array.isArray(caseItem.args) ? caseItem.args : [],
      params: problem.params || [],
      returnType: problem.returnType || '',
      onPhaseChange: (nextPhase) => setDryRunPhase(nextPhase),
    });

    setDryRunData(trace);
    setDryRunStepIndex(0);
    setDryRunPhase('ready');
  }

  /**
   * Phase 3 Dry Run: enters dedicated full-viewport Dry Run layout, lazy-loads
   * Babel in a Web Worker, instruments user code, and traces up to 500 steps.
   */
  async function handleDryRun() {
    if (!problem || runDisabled || language !== 'javascript') return;

    if (hasInputError) {
      setDryRunMode(false);
      setBottomTab('input');
      return;
    }

    // Blur Monaco so Left/Right arrow keys work immediately for stepping
    if (document.activeElement?.closest?.('.monaco-editor')) {
      document.activeElement.blur();
    }

    const hasTypedParams = (problem.params || []).length > 0;
    const args = hasTypedParams
      ? problem.params.map((p) => parsedParams[p.name].value)
      : freeformParsed.args;

    setDryRunCodeOverride(null);
    setDryRunTestContext(null);
    setDryRunMode(true);
    setShowStatementInDryRun(false);
    setDryRunPlaying(false);
    setDryRunData(null);
    setDryRunStepIndex(0);
    setDryRunPhase('preparing');

    const trace = await runDryRunInWorker({
      code,
      functionName: problem.functionName,
      args,
      params: problem.params || [],
      returnType: problem.returnType || '',
      onPhaseChange: (nextPhase) => setDryRunPhase(nextPhase),
    });

    setDryRunData(trace);
    setDryRunStepIndex(0);
    setDryRunPhase('ready');

    // Update the active attempt with current code + dryRunInput when logged in
    if (user) {
      persistAttempt({});
    }
  }

  /**
   * Phase 8 Dry Run of saved `passedCode` on Example 1 inside the existing
   * Phase 3 Web Worker player without overwriting the user's current editor code.
   */
  async function handleDryRunPassedCode() {
    const savedPassingCode = String(activeAttempt?.passedCode || '').trim();
    if (!problem || !savedPassingCode || !problem.functionName) return;

    if (document.activeElement?.closest?.('.monaco-editor')) {
      document.activeElement.blur();
    }

    const hasTypedParams = (problem.params || []).length > 0;
    const sampleTest = problem.examples?.[0] || problem.tests?.[0] || null;

    let args = [];
    if (hasTypedParams) {
      if (sampleTest && sampleTest.input) {
        args = problem.params.map((p) => sampleTest.input[p.name]);
      } else if (!hasInputError) {
        args = problem.params.map((p) => parsedParams[p.name].value);
      } else {
        setExplanationError('Provide a valid test input first to dry run.');
        return;
      }
    } else {
      args = freeformParsed.args || [];
    }

    setDryRunCodeOverride(savedPassingCode);
    setDryRunTestContext(null);
    setDryRunMode(true);
    setShowStatementInDryRun(false);
    setDryRunPlaying(false);
    setDryRunData(null);
    setDryRunStepIndex(0);
    setDryRunPhase('preparing');

    const trace = await runDryRunInWorker({
      code: savedPassingCode,
      functionName: problem.functionName,
      args,
      params: problem.params || [],
      returnType: problem.returnType || '',
      onPhaseChange: (nextPhase) => setDryRunPhase(nextPhase),
    });

    setDryRunData(trace);
    setDryRunStepIndex(0);
    setDryRunPhase('ready');
  }

  /**
   * Run on custom input inside a browser Web Worker (3s timeout).
   * - If Stage 2's referenceSolution is ready, runs it in a Web Worker for expected output.
   * - If Stage 2 is still running in the background, checks if the input matches an
   *   extracted example from Stage 1 to show expected output immediately!
   */
  async function handleRun() {
    if (!problem || runDisabled) return;

    if (hasInputError) {
      setBottomTab('input');
      return;
    }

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

    // ---------- Compiled / WASM language Run (C++23 / Java TeaVM / Python 3 Pyodide) ----------
    if (language === 'cpp' || language === 'java' || language === 'python') {
      const isJava = language === 'java';
      const isPython = language === 'python';
      const langShort = isPython ? 'Python' : isJava ? 'Java' : 'C++';
      const compileLabel = isPython
        ? 'Checking Python 3 syntax...'
        : isJava
          ? 'Compiling Java (TeaVM)...'
          : 'Compiling C++ (gnu++23)...';

      if (!hasTypedParams || !problem.functionName) {
        setRunResult({
          status: 'error',
          errorName: 'ConfigurationError',
          error: `${langShort} requires typed parameters and a function signature. Edit this problem or wait for Stage 1 to finish.`,
          logs: [],
          runtimeMs: 0,
          inputDisplay,
          hasExpected: false,
        });
        setRunning(false);
        return;
      }

      // Compute expected output (prefer instant example match first, then JS referenceSolution)
      // so we know whether expected exceeds 32-bit int before compiling
      let hasExpected = false;
      let expectedVal = undefined;
      let referenceError = '';

      if (inputObj && (problem.examples || []).length > 0) {
        const matchedExample = problem.examples.find((ex) =>
          areOutputsEqual(ex.input, inputObj, false)
        );
        if (matchedExample && matchedExample.expected !== undefined) {
          hasExpected = true;
          expectedVal = matchedExample.expected;
        }
      }

      if (!hasExpected && problem.referenceSolution) {
        setRunningMessage('Computing expected output...');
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
        } else {
          referenceError = refExec.error || 'Reference solution failed.';
        }
      }

      const extraCases = inputObj
        ? [{ input: inputObj, ...(hasExpected ? { expected: expectedVal } : {}) }]
        : [];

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
        setLastFailedTest({
          label: `Custom Run (${langShort} Compile)`,
          status: 'compile_error',
          inputDisplay,
          error: compiled.error,
        });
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

      if (compiledExec.status !== 'ok') {
        setLastFailedTest({
          label: 'Custom Run',
          status: compiledExec.status,
          inputDisplay,
          error: compiledExec.error,
        });
        setRunResult({
          ...compiledExec,
          compileMs: compiled.compileMs,
          inputDisplay,
          hasExpected: false,
        });
        setRunning(false);
        setRunningMessage('');
        return;
      }

      if (hasExpected) {
        const passed = areOutputsEqual(
          compiledExec.result,
          expectedVal,
          problem.anyOrder
        );
        if (!passed) {
          setLastFailedTest({
            label: 'Custom Run',
            status: 'wrong_answer',
            inputDisplay,
            expected: expectedVal,
            actual: compiledExec.result,
          });
        } else {
          setLastFailedTest(null);
        }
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
      } else {
        setRunResult({
          status: 'ok',
          actual: compiledExec.result,
          hasExpected: false,
          referenceError,
          logs: compiledExec.logs,
          runtimeMs: compiledExec.runtimeMs,
          compileMs: compiled.compileMs,
          inputDisplay,
        });
      }

      setRunning(false);
      setRunningMessage('');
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
      setLastFailedTest({
        label: 'Custom Run',
        status: userExec.status,
        inputDisplay,
        error: userExec.error,
      });
      setRunResult({
        ...userExec,
        inputDisplay,
        hasExpected: false,
      });
      setRunning(false);
      return;
    }

    // 1. Prefer referenceSolution in Web Worker when Stage 2 is complete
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
        if (!passed) {
          setLastFailedTest({
            label: 'Custom Run',
            status: 'wrong_answer',
            inputDisplay,
            expected: refExec.result,
            actual: userExec.result,
          });
        } else {
          setLastFailedTest(null);
        }
        setRunResult({
          status: 'ok',
          actual: userExec.result,
          expected: refExec.result,
          hasExpected: true,
          passed,
          logs: userExec.logs,
          runtimeMs: userExec.runtimeMs,
          inputDisplay,
        });
        setRunning(false);
        return;
      }

      setRunResult({
        status: 'ok',
        actual: userExec.result,
        hasExpected: false,
        referenceError: refExec.error,
        logs: userExec.logs,
        runtimeMs: userExec.runtimeMs,
        inputDisplay,
      });
      setRunning(false);
      return;
    }

    // 2. While Stage 2 is still running, match against Stage 1's stated examples
    if (inputObj && (problem.examples || []).length > 0) {
      const matchedExample = problem.examples.find((ex) =>
        areOutputsEqual(ex.input, inputObj, false)
      );
      if (matchedExample && matchedExample.expected !== undefined) {
        const passed = areOutputsEqual(
          userExec.result,
          matchedExample.expected,
          problem.anyOrder
        );
        setRunResult({
          status: 'ok',
          actual: userExec.result,
          expected: matchedExample.expected,
          hasExpected: true,
          passed,
          logs: userExec.logs,
          runtimeMs: userExec.runtimeMs,
          inputDisplay,
        });
        setRunning(false);
        return;
      }
    }

    // 3. Custom input without reference solution yet -> still show Actual output
    setRunResult({
      status: 'ok',
      actual: userExec.result,
      hasExpected: false,
      logs: userExec.logs,
      runtimeMs: userExec.runtimeMs,
      inputDisplay,
    });
    setRunning(false);
  }

  /**
   * Submit: runs all stored small/example tests PLUS all large seedTests
   * (regenerated deterministically from saved seeds inside fresh 3s Web Workers).
   */
  async function handleSubmit() {
    if (!problem || submitDisabled) return;

    setActiveMode('submit');
    setBottomTab('result');
    setMobilePane('results');

    const storedTests = problem.tests || [];
    const seedTests = problem.seedTests || [];
    if (storedTests.length === 0 && seedTests.length === 0) {
      setSubmitResult({ noTests: true, cases: [] });
      return;
    }

    setRunning(true);
    setRunningMessage('');
    const submittedCode = code;
    const submittedLanguage = language;
    const cases = [];
    let submitCompileMs = undefined;

    // ---------- Compiled / WASM Submit (C++23 / Java TeaVM / Python 3 Pyodide): compile ONCE, 3s/test ----------
    if (
      submittedLanguage === 'cpp' ||
      submittedLanguage === 'java' ||
      submittedLanguage === 'python'
    ) {
      const isJava = submittedLanguage === 'java';
      const isPython = submittedLanguage === 'python';
      const langShort = isPython ? 'Python' : isJava ? 'Java' : 'C++';
      const compileLabel = isPython
        ? 'Checking Python 3 syntax...'
        : isJava
          ? 'Compiling Java (TeaVM)...'
          : 'Compiling C++ (gnu++23)...';

      // 1. Pre-generate seed inputs + expected values via JS referenceSolution in /sandbox.html
      const preparedSeeds = [];
      const extraCasesForWidths = [];

      if (seedTests.length > 0) {
        setRunningMessage(
          `Preparing ${seedTests.length} large seed test(s) via reference solution...`
        );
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
          returnSeedArgs: true,
        });
        preparedSeeds.push({ seedTest, refExec });
        if (refExec.status === 'ok' && Array.isArray(refExec.traceArgs)) {
          const inputMap = Object.fromEntries(
            (problem.params || []).map((p, idx) => [p.name, refExec.traceArgs[idx]])
          );
          extraCasesForWidths.push({
            input: inputMap,
            expected: refExec.result,
          });
        }
      }

      // 2. Compile ONCE
      const compiled = isPython
        ? await compilePythonSolution({
            code: submittedCode,
            problem,
            onProgress: (info) => {
              setCompilerStatus(info);
              setRunningMessage(info.message || compileLabel);
            },
          })
        : isJava
          ? await compileJavaSolution({
              code: submittedCode,
              problem,
              extraCases: extraCasesForWidths,
              onProgress: (info) => {
                setCompilerStatus(info);
                setRunningMessage(info.message || compileLabel);
              },
            })
          : await compileCppSolution({
              code: submittedCode,
              problem,
              extraCases: extraCasesForWidths,
              onProgress: (info) => {
                setCompilerStatus(info);
                setRunningMessage(info.message || compileLabel);
              },
            });

      if (!compiled.ok) {
        setLastFailedTest({
          label: `${langShort} Compile`,
          status: 'compile_error',
          error: compiled.error,
        });
        setSubmitResult({
          noTests: false,
          submittedCode,
          compileError: compiled.error,
          compileMs: compiled.compileMs,
          passedCount: 0,
          totalCount: storedTests.length + seedTests.length,
          allPassed: false,
          cases: [],
        });
        setRunning(false);
        setRunningMessage('');
        if (user) {
          persistAttempt({
            status: 'failed',
            passedTests: 0,
            totalTests: storedTests.length + seedTests.length,
            languageValue: submittedLanguage,
            codeValue: submittedCode,
          });
        }
        return;
      }

      submitCompileMs = compiled.compileMs;
      const totalToRun = storedTests.length + preparedSeeds.length;
      let doneCount = 0;

      // 3. Run all stored tests against the single compiled .wasm (3s per test)
      for (let i = 0; i < storedTests.length; i++) {
        doneCount += 1;
        const test = storedTests[i];
        const args = (problem.params || []).map((p) => test.input?.[p.name]);
        const inputSizeEstimate = estimateArgsSize(args);
        const inputDisplay = formatTruncatedInput(test.input, problem.params);
        const sizeSummary =
          test.sizeSummary || describeInputSize(test.input, problem.params);
        const label =
          test.label || (test.isExample ? `Example ${i + 1}` : `Case ${i + 1}`);

        setRunningMessage(
          `Running ${langShort} test ${doneCount} / ${totalToRun} (${label})...`
        );
        const exec = isPython
          ? await runCompiledPythonTest({
              problem,
              args,
              userCode: submittedCode,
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
            sizeSummary,
            isLargeSeed: false,
            args,
            inputSizeEstimate,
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
            sizeSummary,
            isLargeSeed: false,
            args,
            inputSizeEstimate,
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

      // 4. Run all prepared large seed tests against the same compiled .wasm (3s per test)
      for (const { seedTest, refExec } of preparedSeeds) {
        doneCount += 1;
        if (refExec.status !== 'ok' || !Array.isArray(refExec.traceArgs)) {
          cases.push({
            label: seedTest.label,
            sizeSummary: refExec.sizeSummary || seedTest.sizeSummary,
            isLargeSeed: true,
            seedTest,
            inputSizeEstimate: Number(seedTest.sizeHint || 0),
            status: 'error',
            passed: false,
            errorName: 'TestGenerationError',
            error: `Could not generate seed test ${seedTest.label}: ${refExec.error || 'missing seed args'}`,
            logs: [],
            runtimeMs: refExec.runtimeMs || 0,
            inputDisplay: refExec.inputDisplay || `Seed #${seedTest.seed}`,
          });
          continue;
        }

        const sizeSummary = refExec.sizeSummary || seedTest.sizeSummary;
        const inputDisplay = refExec.inputDisplay || `Seed #${seedTest.seed}`;
        setRunningMessage(
          `Running ${langShort} test ${doneCount} / ${totalToRun} (${seedTest.label})...`
        );

        const userExec = isPython
          ? await runCompiledPythonTest({
              problem,
              args: refExec.traceArgs,
              userCode: submittedCode,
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

        if (userExec.status !== 'ok') {
          cases.push({
            label: seedTest.label,
            sizeSummary,
            isLargeSeed: true,
            seedTest,
            inputSizeEstimate: Number(seedTest.sizeHint || 0),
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
            sizeSummary,
            isLargeSeed: true,
            seedTest,
            inputSizeEstimate: Number(seedTest.sizeHint || 0),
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
    } else {
      // ---------- JavaScript Submit (existing flow untouched) ----------
      // 1. Stored small/example tests
      for (let i = 0; i < storedTests.length; i++) {
        const test = storedTests[i];
        const args = (problem.params || []).map((p) => test.input?.[p.name]);
        const inputSizeEstimate = estimateArgsSize(args);
        const inputDisplay = formatTruncatedInput(test.input, problem.params);
        const sizeSummary =
          test.sizeSummary || describeInputSize(test.input, problem.params);
        const label =
          test.label || (test.isExample ? `Example ${i + 1}` : `Case ${i + 1}`);

        const exec = await runCodeInWorker({
          code: submittedCode,
          functionName: problem.functionName,
          args,
          params: problem.params || [],
          returnType: problem.returnType || '',
        });

        if (exec.status !== 'ok') {
          cases.push({
            label,
            sizeSummary,
            isLargeSeed: false,
            args,
            inputSizeEstimate,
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
            sizeSummary,
            isLargeSeed: false,
            args,
            inputSizeEstimate,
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

      // 2. Large seed-based tests (regenerated inside Web Worker — never stored in MongoDB)
      for (const seedTest of seedTests) {
        // Worker 1: compute expected output from referenceSolution (never brute force)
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
            sizeSummary: refExec.sizeSummary || seedTest.sizeSummary,
            isLargeSeed: true,
            seedTest,
            inputSizeEstimate: Number(seedTest.sizeHint || 0),
            status: 'error',
            passed: false,
            errorName: 'TestGenerationError',
            error: `Could not run reference solution for ${seedTest.label}: ${refExec.error}`,
            logs: [],
            runtimeMs: refExec.runtimeMs || 0,
            inputDisplay: refExec.inputDisplay || `Seed #${seedTest.seed}`,
          });
          continue;
        }

        // Worker 2: run user code on the exact same seeded input with a strict 3s timeout
        const userExec = await runSeedTestInWorker({
          code: submittedCode,
          functionName: problem.functionName,
          seedTest,
          inputGenerator: problem.inputGenerator,
          params: problem.params,
          returnType: problem.returnType || '',
          constraints: problem.constraints,
          statement: problem.statement || '',
          returnTraceArgs: true,
        });

        const sizeSummary =
          userExec.sizeSummary || refExec.sizeSummary || seedTest.sizeSummary;
        const inputDisplay =
          userExec.inputDisplay || refExec.inputDisplay || `Seed #${seedTest.seed}`;

        if (userExec.status !== 'ok') {
          cases.push({
            label: seedTest.label,
            sizeSummary,
            isLargeSeed: true,
            seedTest,
            args: Array.isArray(userExec.traceArgs) ? userExec.traceArgs : null,
            inputSizeEstimate: Number(seedTest.sizeHint || 0),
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
            sizeSummary,
            isLargeSeed: true,
            seedTest,
            args: Array.isArray(userExec.traceArgs) ? userExec.traceArgs : null,
            inputSizeEstimate: Number(seedTest.sizeHint || 0),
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
    }

    const passedCount = cases.filter((c) => c.passed).length;
    const allPassed = passedCount === cases.length;
    const examplesOnly =
      seedTests.length === 0 && storedTests.every((t) => t.isExample);

    if (allPassed) {
      setLastFailedTest(null);
    } else {
      const firstFail = cases.find((c) => !c.passed);
      if (firstFail) {
        setLastFailedTest({
          label: firstFail.label,
          sizeSummary: firstFail.sizeSummary,
          status: firstFail.status === 'ok' ? 'wrong_answer' : firstFail.status,
          inputDisplay: firstFail.inputDisplay,
          expected: firstFail.expected,
          actual: firstFail.actual,
          error: firstFail.error,
        });
      }
    }

    setSubmitResult({
      noTests: false,
      submittedCode,
      compileMs: submitCompileMs,
      passedCount,
      totalCount: cases.length,
      allPassed,
      cases,
    });
    setRunning(false);
    setRunningMessage('');

    // Phase 7: unlock "Try an easier one" on a non-easier problem after
    // all 3 hints have been used AND another Submit fails.
    const newlyUnlockedEasier =
      !problem.isEasierProblem && !allPassed && hintsUsed >= 3;
    if (newlyUnlockedEasier) {
      setEasierOfferUnlocked(true);
    }

    // Update the active attempt with Submit results (server enforces:
    // examples-only never saved as "passed", and "passed" stays sticky once reached).
    if (user) {
      persistAttempt({
        status: allPassed ? 'passed' : 'failed',
        passedTests: passedCount,
        totalTests: cases.length,
        examplesOnly,
        easierOfferUnlocked: newlyUnlockedEasier || easierOfferUnlocked,
      });
    }
  }

  /**
   * Phase 7: Opens the saved verified warm-up problem, or creates & verifies one
   * on demand if missing (for user problems).
   * - Never opens an unverified warm-up.
   * - Saves current code on the original problem first so returning restores it.
   * - On failure (AI limit, busy, error, or unverified), shows the reason + Retry
   *   and keeps the user on their original problem with their code untouched.
   */
  async function handleTryEasier() {
    if (!problem || problem.isEasierProblem || easierCreating) return;

    // Save current editor code before leaving (or before creating warm-up)
    if (user) {
      await persistAttempt({
        codeValue: code,
        easierOfferUnlocked: true,
      });
    }

    // 1. Saved verified warm-up already exists -> navigate immediately (0 AI calls)
    if (problem.easierProblemStatus === 'verified' && problem.easierProblemSlug) {
      navigate(
        `/problems/${encodeURIComponent(problem.easierProblemSlug)}?from=${encodeURIComponent(problem.slug)}`
      );
      return;
    }

    // Samples only use their seeded verified warm-up
    if (problem.source !== 'user') {
      setEasierError(
        'No verified warm-up problem is available for this sample problem.'
      );
      return;
    }

    // 2. Missing or previously unverified -> create & verify on demand in Web Worker
    setEasierCreating(true);
    setEasierError(null);
    setEasierProgress(
      problem.easierProblemStatus === 'unverified' && problem.savedUnverifiedEasier
        ? 'Re-verifying saved warm-up (no AI call)...'
        : 'Creating warm-up problem...'
    );

    try {
      const s3 = await runStage3(problem, {
        onProgress: (msg) => setEasierProgress(msg),
      });
      const fresh = s3.problem;
      // Update problem metadata WITHOUT resetting the user's editor code
      setProblem(fresh);

      if (fresh.easierProblemStatus === 'verified' && fresh.easierProblemSlug) {
        navigate(
          `/problems/${encodeURIComponent(fresh.easierProblemSlug)}?from=${encodeURIComponent(fresh.slug)}`
        );
        return;
      }

      setEasierError(
        fresh.easierProblemNote ||
          'The generated warm-up could not be verified in the browser Web Worker, so it will not be offered.'
      );
    } catch (err) {
      setEasierError(
        err.message || 'Could not create a warm-up problem right now.'
      );
    } finally {
      setEasierCreating(false);
      setEasierProgress('');
    }
  }

  async function handleRequestHint(level, userQuestion, { retry = false } = {}) {
    if (!problem || !user || hintRequesting) return false;

    setHintRequesting(true);
    setHintRequestLevel(level);
    setHintRetryingLevel(retry ? level : null);
    setHintError(null);

    try {
      const res = await authFetch('/api/hints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          problemSlug: problem.slug,
          attemptId: activeAttemptIdRef.current || undefined,
          level,
          language,
          userCode: code,
          userQuestion,
          lastFailedTest,
          retry,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (data.quota) {
        setAiHelpQuota(data.quota);
      }
      if (!res.ok) {
        throw new Error(data.error || `Hint request failed (HTTP ${res.status}).`);
      }

      if (data.attemptId) {
        activeAttemptIdRef.current = data.attemptId;
      }
      setHints(Array.isArray(data.hints) ? data.hints : []);
      setHintsUsed(Number(data.hintsUsed) || 0);
      setActiveAttempt((prev) =>
        prev
          ? { ...prev, hints: data.hints, hintsUsed: data.hintsUsed }
          : {
              _id: data.attemptId,
              status: 'in_progress',
              hints: data.hints,
              hintsUsed: data.hintsUsed,
              date: new Date().toISOString(),
            }
      );
      return true;
    } catch (err) {
      setHintError(err.message || 'Could not get hint.');
      return false;
    } finally {
      setHintRequesting(false);
      setHintRequestLevel(null);
      setHintRetryingLevel(null);
    }
  }

  /**
   * Phase 8: Requests or reuses the saved Groq explanation for `attempt.passedCode`.
   * Never calls Gemini. Never explains unsubmitted editor code.
   */
  async function handleGenerateExplanation(regenerate = false) {
    if (!problem || !user || explanationLoading) return;

    setExplanationLoading(true);
    setExplanationError(null);

    try {
      const res = await authFetch('/api/explanations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          problemSlug: problem.slug,
          attemptId: activeAttemptIdRef.current || undefined,
          regenerate: Boolean(regenerate),
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (data.quota) {
        setAiHelpQuota(data.quota);
      }
      if (!res.ok) {
        throw new Error(
          data.error || `Could not generate explanation (HTTP ${res.status}).`
        );
      }

      if (data.explanation) {
        setExplanation(data.explanation);
        setActiveAttempt((prev) =>
          prev
            ? { ...prev, explanation: data.explanation, explanationViewed: true }
            : prev
        );
      }
    } catch (err) {
      setExplanationError(err.message || 'Could not generate explanation.');
    } finally {
      setExplanationLoading(false);
    }
  }

  if (loading) {
    return (
      <section className="page-container">
        <div className="panel">
          <p className="muted-text">Loading problem...</p>
        </div>
      </section>
    );
  }

  if (error || !problem) {
    return (
      <section className="page-container">
        <div className="panel">
          <div className="status-banner error">
            <span className="status-dot err" />
            <span>{error || 'Problem not found'}</span>
          </div>
          <div style={{ marginTop: 16 }}>
            <Link to="/problems" className="btn">
              &larr; Back to Problems
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const signature = formatSignature(problem);
  const langMeta = getLanguageMeta(language);
  const fileName = getFileNameForLanguage(problem, language);
  const isUnverified = problem.verificationStatus === 'unverified';
  const passedLanguage = normalizeLanguage(
    activeAttempt?.passedLanguage || activeAttempt?.language || 'javascript'
  );

  const hasActivePipeline =
    stages.stage1.status !== 'idle' ||
    stages.stage2.status !== 'idle' ||
    stages.stage3.status !== 'idle';

  const showStaticRetryBanners =
    problem.source === 'user' && !hasActivePipeline;

  let resultTabDot = null;
  if (activeMode === 'submit' && submitResult && !submitResult.noTests) {
    resultTabDot = submitResult.allPassed
      ? 'ok'
      : isUnverified
        ? 'warn'
        : 'err';
  } else if (activeMode === 'run' && runResult) {
    if (runResult.status !== 'ok') resultTabDot = 'err';
    else if (runResult.hasExpected) {
      resultTabDot = runResult.passed ? 'ok' : isUnverified ? 'warn' : 'err';
    } else resultTabDot = 'ok';
  }

  const stageDotClass = (st) => {
    if (st === 'done') return 'ok';
    if (st === 'running') return 'warn pulse-dot';
    if (st === 'warn') return 'warn';
    if (st === 'error') return 'err';
    return '';
  };

  const activeDryRunLine =
    (dryRunMode || bottomTab === 'dryrun') &&
    dryRunData?.steps?.length > 0 &&
    dryRunData.steps[dryRunStepIndex]
      ? dryRunData.steps[dryRunStepIndex].line
      : null;

  // Dedicated zero-page-scroll Dry Run Mode layout:
  // Statement hidden by default (toggleable), Code on left, Variables on right,
  // draggable divider between them, and controls fixed at the bottom.
  if (dryRunMode) {
    return (
      <div
        className={`dry-run-workspace ${draggingSplit ? 'is-dragging' : ''}`}
      >
        <div className="dry-run-topbar">
          <div className="editor-tab">
            <span className="editor-tab-dot" />
            <span>{fileName}</span>
            <span className="badge badge-size">Dry Run</span>
            {dryRunTestContext ? (
              <span className="badge badge-diff-hard">
                Failed Submit · {dryRunTestContext.label}
              </span>
            ) : (
              dryRunCodeOverride !== null && (
                <span className="badge badge-diff-easy">
                  Passing code · Example 1
                </span>
              )
            )}
            <span className="muted-inline">{problem.title}</span>
          </div>

          <div className="editor-toolbar-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setShowStatementInDryRun((prev) => !prev)}
            >
              {showStatementInDryRun ? 'Hide Statement' : 'Show Statement'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={dryRunBusy}
              onClick={
                dryRunTestContext
                  ? () => handleDryRunFailedCase(dryRunTestContext.caseObj)
                  : dryRunCodeOverride !== null
                    ? handleDryRunPassedCode
                    : handleDryRun
              }
            >
              {dryRunPhase === 'preparing'
                ? 'Preparing...'
                : dryRunPhase === 'running'
                  ? 'Tracing...'
                  : 'Re-run'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleExitDryRun}
            >
              Exit dry run
            </button>
          </div>
        </div>

        <div className="dry-run-middle">
          {showStatementInDryRun && (
            <aside className="dry-statement-drawer" aria-label="Problem statement">
              <div className="dry-drawer-head">
                <span className="panel-title">{problem.title}</span>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setShowStatementInDryRun(false)}
                >
                  Hide
                </button>
              </div>
              <div className="statement-block">{problem.statement}</div>
              {signature && (
                <div className="detail-section">
                  <h2 className="detail-heading">Function Signature</h2>
                  <pre className="code-block">{signature}</pre>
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
          )}

          <div className="dry-run-panes" ref={splitContainerRef}>
            <section
              className="dry-run-code-pane"
              style={{ flexBasis: `${splitPercent}%` }}
              aria-label="Code editor"
            >
              <CodeEditor
                value={dryRunCodeOverride !== null ? dryRunCodeOverride : code}
                onChange={
                  dryRunCodeOverride !== null ? () => {} : handleCodeChange
                }
                highlightedLine={activeDryRunLine}
              />
            </section>

            <div
              className="dry-run-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize code and variables panes"
              onPointerDown={handleDividerPointerDown}
            />

            <section
              className="dry-run-vars-pane"
              aria-label="Variables and execution state"
            >
              {dryRunTestContext && (
                <div className="dry-test-compare-card">
                  <div className="dry-test-compare-head">
                    <strong>{dryRunTestContext.label}</strong>
                    {dryRunTestContext.sizeSummary && (
                      <span className="badge badge-size">
                        {dryRunTestContext.sizeSummary}
                      </span>
                    )}
                  </div>

                  {dryRunTestContext.inputDisplay && (
                    <div className="dry-test-compare-input">
                      <span className="result-label">Input</span>
                      <pre className="result-code">
                        {dryRunTestContext.inputDisplay}
                      </pre>
                    </div>
                  )}

                  <div className="result-compare-grid">
                    <div className="result-section">
                      <div className="result-label">Your Actual Output</div>
                      <pre className="result-code result-code-err">
                        {dryRunTestContext.status !== 'ok'
                          ? dryRunTestContext.error ||
                            dryRunTestContext.errorName ||
                            'Error'
                          : formatValue(dryRunTestContext.actual)}
                      </pre>
                    </div>
                    <div className="result-section">
                      <div className="result-label">
                        Expected Output
                        {dryRunTestContext.isUnverified ? ' (Unverified)' : ''}
                      </div>
                      <pre className="result-code">
                        {formatValue(dryRunTestContext.expected)}
                      </pre>
                    </div>
                  </div>

                  {(dryRunTestContext.tooLargeUpFront ||
                    dryRunData?.truncated) && (
                    <div className="unverified-warning" role="status">
                      <div>
                        <strong>
                          {dryRunTestContext.tooLargeUpFront
                            ? 'Input too big to trace in 500 steps.'
                            : 'Trace hit the 500-step limit.'}
                        </strong>{' '}
                        {dryRunTestContext.tooLargeUpFront
                          ? 'Very large inputs cannot be stepped line-by-line within 500 steps.'
                          : 'This input took more than 500 execution steps to finish.'}
                      </div>
                      {dryRunTestContext.smallerFailingTest ? (
                        <button
                          type="button"
                          className="btn-secondary stage-retry-btn"
                          style={{ marginTop: 8 }}
                          onClick={() =>
                            handleDryRunFailedCase(
                              dryRunTestContext.smallerFailingTest
                            )
                          }
                        >
                          Dry run smaller failing test:{' '}
                          {dryRunTestContext.smallerFailingTest.label}
                          {dryRunTestContext.smallerFailingTest.sizeSummary
                            ? ` (${dryRunTestContext.smallerFailingTest.sizeSummary})`
                            : ''}
                        </button>
                      ) : (
                        <div className="muted-inline" style={{ marginTop: 6 }}>
                          No smaller failing test was found in this Submit.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {!dryRunTestContext?.tooLargeUpFront && (
                <DryRunInspector
                  phase={dryRunPhase}
                dryRunData={dryRunData}
                currentStepIndex={dryRunStepIndex}
              />
              )}
            </section>
          </div>
        </div>

        <DryRunControlsBar
          dryRunData={dryRunData}
          currentStepIndex={dryRunStepIndex}
          onStepChange={setDryRunStepIndex}
          isPlaying={dryRunPlaying}
          onStopPlay={() => setDryRunPlaying(false)}
          onTogglePlay={() => {
            if (dryRunStepIndex >= dryRunStepCount - 1) {
              setDryRunStepIndex(0);
              setDryRunPlaying(true);
            } else {
              setDryRunPlaying((prev) => !prev);
            }
          }}
        />
      </div>
    );
  }

  const fromProblemSlug = searchParams.get('from');
  const parentProblemSlug = problem.isEasierProblem
    ? problem.parentProblemSlug || fromProblemSlug || null
    : null;
  const parentProblemTitle = problem.isEasierProblem
    ? problem.parentProblemTitle || null
    : null;
  const warmupSolved =
    problem.isEasierProblem &&
    (Boolean(submitResult?.allPassed) || activeAttempt?.status === 'passed');
  const mainProblemSolved =
    !problem.isEasierProblem &&
    (Boolean(submitResult?.allPassed) || activeAttempt?.status === 'passed');
  const showEasierOffer =
    !problem.isEasierProblem &&
    (problem.easierProblemStatus === 'verified' || problem.source === 'user');
  const attemptPassed = activeAttempt?.status === 'passed';
  const savedPassedCode = String(activeAttempt?.passedCode || '');
  const explanationOutdated = Boolean(
    explanation &&
      savedPassedCode.trim() &&
      String(explanation.explainedCode || '').trim() !== savedPassedCode.trim()
  );
  const canConvertToTree =
    !dismissConvertBanner && detectConvertibleTreeProblem(problem);
  const problemUsesTree =
    problem.returnType === 'tree' ||
    (problem.params || []).some((p) => p?.type === 'tree');

  async function handleConvertToTree() {
    if (!problem || convertingToTree) return;
    setConvertingToTree(true);
    setConvertError('');
    setConvertNotice('');
    setConvertProgress('Preparing TreeNode conversion...');

    try {
      const outcome = await runConvertToTreeFlow(problem, {
        onProgress: (msg) => setConvertProgress(msg),
        postStage2: (payload) =>
          postAiWithProgress(
            '/api/ai/stage2-tests',
            { problem: payload },
            { onProgress: (msg) => setConvertProgress(msg) }
          ),
        postStage3: (payload) =>
          postAiWithProgress(
            '/api/ai/stage3-easier',
            { problem: payload },
            { onProgress: (msg) => setConvertProgress(msg) }
          ),
        verifyBundle: verifyBundleInWorker,
        commitConversion: async (body) => {
          const res = await authFetch(
            `/api/problems/${encodeURIComponent(problem.slug)}/convert-to-tree`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          );
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(
              data.error || `Conversion save failed (HTTP ${res.status}).`
            );
          }
          return data;
        },
      });

      // Reload updated problem metadata WITHOUT overwriting the user's code in the editor!
      const freshRes = await authFetch(
        `/api/problems/${encodeURIComponent(problem.slug)}`
      );
      const freshData = await freshRes.json().catch(() => ({}));
      if (freshRes.ok && freshData.problem) {
        setProblem(freshData.problem);
        setRawInputs(buildInitialParamInputs(freshData.problem));
        lastStarterRef.current = freshData.problem.starterCode || '';
      }

      setConvertNotice(
        outcome.warmupWarning ||
          `Converted to native binary tree inputs (${outcome.spec.convertedParamNames.join(', ')}). Your existing code and History attempts were kept unchanged${outcome.warmupUpdated ? ', and the warm-up was regenerated in TreeNode format' : ''}. Update your function to use TreeNode ({ val, left, right }) or click Start Fresh for the new starter template.`
      );
    } catch (err) {
      setConvertError(
        err.message ||
          'Conversion failed — your old problem type and tests were kept unchanged.'
      );
    } finally {
      setConvertingToTree(false);
      setConvertProgress('');
    }
  }

  async function handleStartStudyRoom() {
    if (!problem || !user || problem.isEasierProblem || creatingRoom) return;
    setCreatingRoom(true);
    try {
      const res = await authFetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          problemSlug: problem.slug,
          language,
          starterCode: getStarterCodeForLanguage(problem, language),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.room?.roomCode) {
        navigate(`/study/${encodeURIComponent(data.room.roomCode)}`);
      } else {
        setAttemptNotice(data.error || 'Could not create study room.');
      }
    } finally {
      setCreatingRoom(false);
    }
  }

  return (
    <div
      className={`workspace-page-shell ${
        draggingAxis ? `is-dragging-${draggingAxis}` : ''
      } mobile-pane-${mobilePane}`}
    >
      {/* Narrow-screen pane switcher (<= 860px): avoids squeezing question, editor & results */}
      <div className="mobile-pane-tabs" role="tablist" aria-label="Workspace sections">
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
          <span>Results</span>
          {resultTabDot && <span className={`status-dot ${resultTabDot}`} />}
        </button>
      </div>

      <div
        className={`resizable-workspace ${
          questionCollapsed ? 'question-collapsed' : ''
        }`}
        ref={workspaceRef}
      >
        {/* Left Pane: Problem Description & Staged Test Generation Status */}
        <aside
          className="problem-pane"
          style={
            questionCollapsed ? undefined : { flexBasis: `${leftPercent}%` }
          }
        >
          <div className="problem-pane-top">
            <Link to="/problems" className="back-link">
              &larr; All Problems
            </Link>

            <div className="problem-pane-actions">
              {!problem.isEasierProblem && user && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={creatingRoom}
                  onClick={handleStartStudyRoom}
                >
                  {creatingRoom ? 'Creating...' : 'Study Together'}
                </button>
              )}
              {!problem.isEasierProblem && problem.source === 'user' && (
                <>
                  <Link
                    to={`/problems/${problem.slug}/edit`}
                    className="btn-secondary"
                  >
                    Edit
                  </Link>
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={deleting}
                    onClick={handleDeleteProblem}
                  >
                    {deleting ? '...' : 'Delete'}
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn-ghost collapse-question-btn"
                onClick={toggleQuestionCollapsed}
                title="Collapse question panel"
                aria-label="Collapse question panel"
              >
                &laquo;
              </button>
            </div>
          </div>

        {/* Phase 7: Warm-up context / solved banner (always offers Back to your problem) */}
        {problem.isEasierProblem && parentProblemSlug && (
          <div
            className={`warmup-return-banner ${warmupSolved ? 'solved' : ''}`}
            role="status"
          >
            <div className="warmup-return-body">
              <strong className="warmup-return-title">
                {warmupSolved
                  ? 'Warm-up solved!'
                  : `Warm-up for ${parentProblemTitle || 'your problem'}`}
              </strong>
              <span className="muted-inline">
                {warmupSolved
                  ? `Ready to finish ${parentProblemTitle || 'your original problem'}? Your saved code is waiting there.`
                  : 'Practice the core idea here, or head back anytime — your code on the original problem stays saved.'}
              </span>
            </div>
            <Link
              to={`/problems/${encodeURIComponent(parentProblemSlug)}`}
              className={warmupSolved ? 'btn' : 'btn-secondary'}
            >
              Back to your problem
            </Link>
          </div>
        )}

        <div className="problem-header">
          <h1 className="problem-detail-title">{problem.title}</h1>
          <div className="badge-row">
            <span
              className={`badge badge-diff-${problem.difficulty.toLowerCase()}`}
            >
              {problem.difficulty}
            </span>
            {problem.isEasierProblem ? (
              <span className="badge badge-size">Warm-up</span>
            ) : (
              <span className={`badge badge-source-${problem.source}`}>
                {problem.source === 'user' ? 'My Problem' : 'Sample'}
              </span>
            )}
            {problem.verificationStatus === 'verified' ? (
              <span className="badge badge-diff-easy">verified</span>
            ) : (
              <span className="badge badge-unverified">unverified</span>
            )}
            {problem.anyOrder && (
              <span className="badge badge-neutral">any order</span>
            )}
          </div>
        </div>

        {/* Offer non-destructive Convert to Tree for existing saved tree-as-array problems */}
        {canConvertToTree && (
          <div className="convert-tree-banner" role="region" aria-label="Convert to binary tree">
            <div>
              <strong>Binary tree detected — Convert to Tree?</strong>
              <p className="muted-text" style={{ margin: '4px 0 0' }}>
                Switch this problem to native <code>TreeNode</code> inputs (
                <code>{'{ val, left, right }'}</code>) with tree diagrams in Test
                Input and Dry Run.{' '}
                <strong>
                  Warning: your old array-based code will stay unchanged in the
                  editor and History, but it won&apos;t run against TreeNode
                  inputs until you update it.
                </strong>{' '}
                {problem.easierProblemStatus !== 'none' &&
                !problem.easierProblemUsesTree
                  ? 'Its existing warm-up will also be regenerated in TreeNode format. '
                  : ''}
                If generating or verifying new tree tests fails, your old tests
                and type stay untouched.
              </p>
            </div>

            {convertingToTree && (
              <div className="status-banner">
                <span className="status-dot warn pulse-dot" />
                <span>{convertProgress || 'Converting to Tree...'}</span>
              </div>
            )}

            {!convertingToTree && convertError && (
              <div className="status-banner error" role="alert">
                <span className="status-dot err" />
                <span>{convertError}</span>
              </div>
            )}

            <div className="convert-tree-banner-actions">
              <button
                type="button"
                className="btn"
                disabled={convertingToTree}
                onClick={handleConvertToTree}
              >
                {convertingToTree ? 'Converting...' : 'Convert to Tree'}
              </button>
              {!convertingToTree && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setDismissConvertBanner(true)}
                >
                  Keep as array for now
                </button>
              )}
            </div>
          </div>
        )}

        {convertNotice && (
          <div className="status-banner connected" role="status" style={{ marginBottom: 14 }}>
            <span className="status-dot ok" />
            <span>{convertNotice}</span>
          </div>
        )}

        {restoredFromHistory && problemUsesTree && hasInputError && (
          <div className="hint-box" style={{ marginTop: 0, marginBottom: 14 }}>
            This saved History attempt uses an older array input format — your
            code and notes remain fully readable below. Click an Example preset
            in Test Input if you want to run it with TreeNode inputs.
          </div>
        )}

        {/* Phase 7: Always show "Try an easier one" on original problems (never on easier problems) */}
        {showEasierOffer && (
          <div className="easier-offer-banner" role="region" aria-label="Warm-up suggestion">
            <div className="easier-offer-top">
              <div className="easier-offer-copy">
                <strong className="easier-offer-title">
                  {problem.easierProblemStatus === 'unverified'
                    ? 'Warm-up could not be verified'
                    : easierOfferUnlocked
                      ? 'Stuck after all 3 hints?'
                      : 'Want a quicker warm-up first?'}
                </strong>
                <p className="easier-offer-text">
                  {problem.easierProblemStatus === 'verified'
                    ? `Try a verified warm-up${problem.easierProblemTitle ? ` (${problem.easierProblemTitle})` : ''} anytime. Your code here is saved first.`
                    : problem.easierProblemStatus === 'unverified'
                      ? 'An unverified warm-up is never offered. Retry to generate and verify a new one — your code here stays untouched.'
                      : 'Create and verify a warm-up problem with Gemini on click. Your code here is saved first.'}
                </p>
              </div>

              {problem.easierProblemStatus === 'verified' ? (
                <button
                  type="button"
                  className="btn easier-offer-btn"
                  disabled={easierCreating}
                  onClick={handleTryEasier}
                >
                  Try an easier one
                </button>
              ) : (
                <button
                  type="button"
                  className="btn easier-offer-btn"
                  disabled={easierCreating}
                  onClick={handleTryEasier}
                >
                  {easierCreating
                    ? problem.easierProblemStatus === 'unverified' &&
                      problem.savedUnverifiedEasier
                      ? 'Re-verifying...'
                      : 'Creating warm-up...'
                    : problem.easierProblemStatus === 'unverified' || easierError
                      ? 'Retry'
                      : 'Try an easier one'}
                </button>
              )}
            </div>

            {easierCreating && (
              <div className="status-banner" style={{ marginTop: 8 }}>
                <span className="status-dot warn pulse-dot" />
                <span>
                  {easierProgress ||
                    'Creating and verifying warm-up in browser Web Worker...'}
                </span>
              </div>
            )}

            {!easierCreating &&
              (easierError ||
                (problem.easierProblemStatus === 'unverified' &&
                  problem.easierProblemNote)) && (
                <div className="status-banner error" role="alert" style={{ marginTop: 8 }}>
                  <span className="status-dot err" />
                  <span>
                    {easierError || problem.easierProblemNote}
                  </span>
                </div>
              )}
          </div>
        )}

        {/* Phase 4: Active / Restored Attempt Status + Start Fresh */}
        {user && (activeAttempt || attemptNotice) && (
          <div className="attempt-status-bar">
            <div className="attempt-status-info">
              <span className="attempt-status-title">
                {restoredFromHistory
                  ? 'Restored attempt'
                  : activeAttempt
                    ? 'Active attempt'
                    : 'Attempt'}
              </span>
              {activeAttempt && (
                <span
                  className={`badge ${
                    activeAttempt.status === 'passed'
                      ? 'badge-diff-easy'
                      : activeAttempt.status === 'failed'
                        ? 'badge-diff-hard'
                        : 'badge-diff-medium'
                  }`}
                >
                  {activeAttempt.status === 'passed'
                    ? 'Passed'
                    : activeAttempt.status === 'failed'
                      ? 'Failed'
                      : 'In Progress'}
                </span>
              )}
              {activeAttempt?.date && (
                <span className="muted-inline">
                  {new Date(activeAttempt.date).toLocaleString()}
                </span>
              )}
              {activeAttempt?.hintsUsed > 0 && (
                <span className="muted-inline">
                  · Hints: {activeAttempt.hintsUsed}
                </span>
              )}
              {activeAttempt?.explanationViewed && (
                <span className="muted-inline">· Explanation viewed</span>
              )}
              {attemptNotice && (
                <span className="attempt-notice">{attemptNotice}</span>
              )}
            </div>
            <button
              type="button"
              className="btn-secondary stage-retry-btn"
              disabled={savingAttempt}
              onClick={handleStartFresh}
              title="Archive current attempt in History and start a fresh attempt"
            >
              Start Fresh
            </button>
          </div>
        )}

        {!user && !authLoading && (
          <div className="hint-box" style={{ marginTop: 0, marginBottom: 16 }}>
            <Link to="/login" state={{ from: `/problems/${problem.slug}` }}>
              Log in
            </Link>{' '}
            to save your attempts and track your History.
          </div>
        )}

        {/* 3-Stage Test Creation Tracker */}
        {problem.source === 'user' && hasActivePipeline && (
          <div className="stage-tracker" role="status">
            <div className="stage-tracker-header">
              <span>Test Creation Progress</span>
              {(stage1Busy || stage2Busy || stages.stage3.status === 'running') && (
                <span className="muted-inline">
                  {stage1Busy
                    ? 'Stage 1 running...'
                    : stage2Busy
                      ? 'Stage 2 running in background...'
                      : 'Stage 3 running in background...'}
                </span>
              )}
            </div>

            {[
              {
                key: 'stage1',
                num: 1,
                label: 'Stage 1 · Signature & Examples',
                state: stages.stage1,
              },
              {
                key: 'stage2',
                num: 2,
                label: 'Stage 2 · Reference & 200 Tests',
                state: stages.stage2,
              },
            ].map(({ key, num, label, state }) => (
              <div key={key} className="stage-row">
                <span className={`status-dot ${stageDotClass(state.status)}`} />
                <div className="stage-row-body">
                  <div className="stage-row-top">
                    <span className="stage-row-title">{label}</span>
                    {state.durationMs !== null && (
                      <span className="stage-duration">
                        {formatDuration(state.durationMs)}
                      </span>
                    )}
                  </div>
                  <div className="stage-row-msg">
                    {state.message || (state.status === 'idle' ? 'Waiting...' : '')}
                  </div>
                </div>
                {(state.status === 'error' || state.status === 'warn') && (
                  <button
                    type="button"
                    className="btn stage-retry-btn"
                    onClick={() =>
                      runStagedPipeline(
                        num === 2
                          ? { ...problem, _forceAiStage2: true }
                          : problem,
                        { fromStage: num }
                      )
                    }
                  >
                    Retry
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Visible warnings if any large tier was capped or could not be generated */}
        {problem.tierWarnings?.length > 0 && (
          <div className="unverified-warning" style={{ marginBottom: 16 }}>
            <strong>Test size notices:</strong>
            <ul className="tier-warning-list">
              {problem.tierWarnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Static retry banners for already-saved unverified problems */}
        {showStaticRetryBanners && isUnverified && (
          <div className="gen-banner gen-banner-warn" role="status">
            <div className="gen-banner-text">
              <strong>Tests are unverified</strong>
              <span>
                {problem.verificationNote ||
                  'Tests could not be verified against 200 random brute-force runs.'}
              </span>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() =>
                runStagedPipeline(
                  { ...problem, _forceAiStage2: true },
                  { fromStage: 2 }
                )
              }
            >
              Retry
            </button>
          </div>
        )}

        {problem.concepts?.length > 0 && (
          <div className="concept-list" style={{ marginBottom: 18 }}>
            {problem.concepts.map((concept) => (
              <span key={concept} className="concept-chip">
                {concept}
              </span>
            ))}
          </div>
        )}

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
            <div className="examples-list">
              {problem.examples.map((example, index) => (
                <div key={index} className="example-card">
                  <div className="example-title">Example {index + 1}</div>
                  <div className="example-line">
                    <span className="example-key">Input:</span>{' '}
                    <code>
                      {Object.entries(example.input || {})
                        .map(([k, v]) => `${k} = ${formatValue(v)}`)
                        .join(', ')}
                    </code>
                  </div>
                  <div className="example-line">
                    <span className="example-key">Output:</span>{' '}
                    <code>{formatValue(example.expected)}</code>
                  </div>
                  {example.explanation && (
                    <div className="example-explanation">
                      {example.explanation}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {problem.constraints?.length > 0 && (
          <div className="detail-section">
            <h2 className="detail-heading">Constraints</h2>
            <ul className="constraints-list">
              {problem.constraints.map((constraint, index) => (
                <li key={index}>
                  <code>{constraint.description}</code>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Phase 5: "What I learned" auto-saved notes box */}
        <LearningNotesBox
          notes={notes}
          onChange={handleNotesChange}
          saveState={notesSaveState}
          saveMessage={notesSaveMessage}
          isLoggedIn={Boolean(user)}
          conflict={notesConflict}
          onKeepServerNotes={handleKeepServerNotes}
          onUseLocalDraft={handleUseLocalDraft}
        />
      </aside>

      {/* Draggable vertical divider between Question and Editor (double-click resets) */}
      {!questionCollapsed && (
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

      {/* Right Pane: Monaco Editor + Test Input / Result Drawer */}
      <section
        className="editor-pane"
        ref={editorColumnRef}
        aria-label="Code editor and runner"
      >
        <div className="editor-toolbar">
          <div className="editor-tab">
            {questionCollapsed && (
              <button
                type="button"
                className="btn-secondary show-question-btn"
                onClick={toggleQuestionCollapsed}
                title="Show question panel"
              >
                &raquo; Question
              </button>
            )}
            <span className="editor-tab-dot" />
            <span>{fileName}</span>
            <select
              className="lang-select"
              aria-label="Programming language"
              value={language}
              disabled={running || dryRunBusy}
              onChange={(e) => handleLanguageChange(e.target.value)}
            >
              {SUPPORTED_LANGUAGES.map((lang) => (
                <option key={lang.id} value={lang.id}>
                  {lang.label}
                </option>
              ))}
            </select>
          </div>

          <div className="editor-toolbar-actions">
            {user && (
              <button
                type="button"
                className="btn-secondary"
                disabled={savingAttempt || running}
                onClick={() => persistAttempt({ showSavedToast: true })}
                title="Save current code and test input to your active attempt"
              >
                {savingAttempt ? 'Saving...' : 'Save'}
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              disabled={running || dryRunBusy || stage1Busy}
              onClick={() =>
                handleCodeChange(getStarterCodeForLanguage(problem, language))
              }
            >
              Reset
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={runDisabled || !langMeta.supportsDryRun}
              title={
                langMeta.supportsDryRun
                  ? 'Step through your code line-by-line on the current Test Input'
                  : 'Dry run is available for JavaScript only'
              }
              onClick={handleDryRun}
            >
              {dryRunPhase === 'preparing'
                ? 'Preparing...'
                : dryRunPhase === 'running'
                  ? 'Tracing...'
                  : 'Dry run'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={runDisabled}
              title={
                waitingForExamples
                  ? 'No examples in statement — waiting for Stage 2'
                  : undefined
              }
              onClick={handleRun}
            >
              {running && activeMode === 'run'
                ? 'Running...'
                : waitingForExamples
                  ? 'Run (waiting...)'
                  : 'Run'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitDisabled}
              title={
                stage2Busy
                  ? 'Stage 2 is creating and verifying tests in the background'
                  : undefined
              }
              onClick={handleSubmit}
            >
              {running && activeMode === 'submit'
                ? 'Submitting...'
                : stage2Busy
                  ? 'Submit (creating tests...)'
                  : `Submit${problem.totalTests ? ` (${problem.totalTests})` : ''}`}
            </button>
          </div>
        </div>

        {revisionBanner && (
          <div className="revise-editor-banner" role="status">
            <div className="revise-editor-banner-text">
              <span className="badge revise-count-badge">
                Day {revisionBanner.intervalDays || 1} revision
              </span>
              <span>
                {revisionBanner.completed
                  ? revisionBanner.nextIntervalDays
                    ? `Revision passed! Next review in ${revisionBanner.nextIntervalDays} days.`
                    : 'Revision completed! Your previous attempts stay saved in History.'
                  : 'Clean editor — your previous code is still saved safely in History.'}
              </span>
            </div>
            {revisionBanner.previousAttemptId && (
              <Link
                to={`/problems/${encodeURIComponent(problem.slug)}?attempt=${encodeURIComponent(revisionBanner.previousAttemptId)}`}
                className="btn-ghost stage-retry-btn"
              >
                View previous code &rarr;
              </Link>
            )}
          </div>
        )}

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
          <CodeEditor
            value={code}
            onChange={handleCodeChange}
            language={langMeta.monacoLanguage}
            highlightedLine={activeDryRunLine}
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
              {resultTabDot && <span className={`status-dot ${resultTabDot}`} />}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={bottomTab === 'dryrun'}
              className={`drawer-tab ${bottomTab === 'dryrun' ? 'active' : ''}`}
              onClick={() => setBottomTab('dryrun')}
            >
              <span>Dry Run</span>
              {dryRunData?.steps?.length > 0 && (
                <span className="status-dot ok" />
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={bottomTab === 'hints'}
              className={`drawer-tab ${bottomTab === 'hints' ? 'active' : ''}`}
              onClick={() => setBottomTab('hints')}
            >
              <span>Hints ({hintsUsed}/3)</span>
              {hintsUsed > 0 && <span className="status-dot warn" />}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={bottomTab === 'explanation'}
              className={`drawer-tab ${bottomTab === 'explanation' ? 'active' : ''}`}
              onClick={() => setBottomTab('explanation')}
            >
              <span>{attemptPassed ? 'Explanation' : '🔒 Explanation'}</span>
              {explanation && <span className="status-dot ok" />}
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
          ) : bottomTab === 'result' ? (
            <ResultPanel
              running={running}
              runningMessage={runningMessage}
              runResult={runResult}
              submitResult={submitResult}
              activeMode={activeMode}
              verificationStatus={
                stage2Busy ? 'verified' : problem.verificationStatus
              }
              verificationNote={problem.verificationNote}
              tierWarnings={problem.tierWarnings}
              onDryRunFailedCase={
                langMeta.supportsDryRun ? handleDryRunFailedCase : null
              }
            />
          ) : bottomTab === 'dryrun' ? (
            langMeta.supportsDryRun ? (
              <DryRunPlayer
                phase={dryRunPhase}
                dryRunData={dryRunData}
                currentStepIndex={dryRunStepIndex}
                onStepChange={setDryRunStepIndex}
              />
            ) : (
              <div className="runner-panel-body">
                <div className="hint-box" style={{ marginTop: 0 }}>
                  Dry run is available for <strong>JavaScript</strong> only.
                  Switch the language dropdown to JavaScript to step through
                  your code line by line.
                </div>
              </div>
            )
          ) : bottomTab === 'hints' ? (
            <HintPanel
              isLoggedIn={Boolean(user)}
              problemSlug={problem.slug}
              hints={hints}
              hintsUsed={hintsUsed}
              lastFailedTest={lastFailedTest}
              aiHelpQuota={aiHelpQuota}
              requesting={hintRequesting}
              requestingLevel={hintRequestLevel}
              retryingLevel={hintRetryingLevel}
              error={hintError}
              onRequestHint={handleRequestHint}
              onRetryHint={(lvl, q) =>
                handleRequestHint(lvl, q, { retry: true })
              }
            />
          ) : (
            <ExplanationPanel
              isLoggedIn={Boolean(user)}
              problemSlug={problem.slug}
              isPassed={attemptPassed}
              passedCode={savedPassedCode}
              explanation={explanation}
              explanationOutdated={explanationOutdated}
              aiHelpQuota={aiHelpQuota}
              loading={explanationLoading}
              error={explanationError}
              canDryRun={Boolean(
                problem.functionName &&
                  savedPassedCode.trim() &&
                  passedLanguage === 'javascript'
              )}
              dryRunDisabledReason={
                passedLanguage !== 'javascript'
                  ? 'Dry run is available for JavaScript passing solutions only.'
                  : ''
              }
              hasExample={Boolean(problem.examples?.length > 0)}
              onGenerate={handleGenerateExplanation}
              onDryRunPassedCode={handleDryRunPassedCode}
            />
          )}
        </div>
      </section>
      </div>
    </div>
  );
}
