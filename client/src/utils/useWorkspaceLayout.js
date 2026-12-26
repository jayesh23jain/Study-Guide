import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'study-guide:workspace-layout:v1';
const DEFAULT_LEFT_PERCENT = 42;
const DEFAULT_DRAWER_PERCENT = 38;
const MIN_LEFT_PERCENT = 22;
const MAX_LEFT_PERCENT = 65;
const MIN_DRAWER_PERCENT = 18;
const MAX_DRAWER_PERCENT = 70;

function readSavedLayout() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return {
      leftPercent:
        typeof parsed.leftPercent === 'number' &&
        parsed.leftPercent >= MIN_LEFT_PERCENT &&
        parsed.leftPercent <= MAX_LEFT_PERCENT
          ? parsed.leftPercent
          : DEFAULT_LEFT_PERCENT,
      drawerPercent:
        typeof parsed.drawerPercent === 'number' &&
        parsed.drawerPercent >= MIN_DRAWER_PERCENT &&
        parsed.drawerPercent <= MAX_DRAWER_PERCENT
          ? parsed.drawerPercent
          : DEFAULT_DRAWER_PERCENT,
      questionCollapsed: Boolean(parsed.questionCollapsed),
    };
  } catch {
    return null;
  }
}

/**
 * Shared persistent split-layout hook for ProblemDetailPage and StudyRoomPage.
 * - Remembers question/editor width, editor/results height, and collapsed question in localStorage.
 * - Supports smooth pointer dragging on both dividers + double-click to reset each divider.
 */
export function useWorkspaceLayout() {
  const initial = readSavedLayout();
  const [leftPercent, setLeftPercent] = useState(
    initial?.leftPercent ?? DEFAULT_LEFT_PERCENT
  );
  const [drawerPercent, setDrawerPercent] = useState(
    initial?.drawerPercent ?? DEFAULT_DRAWER_PERCENT
  );
  const [questionCollapsed, setQuestionCollapsed] = useState(
    initial?.questionCollapsed ?? false
  );
  const [draggingAxis, setDraggingAxis] = useState(null); // 'col' | 'row' | null

  const workspaceRef = useRef(null);
  const editorColumnRef = useRef(null);

  // Persist user's divider positions & collapsed question preference
  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          leftPercent,
          drawerPercent,
          questionCollapsed,
        })
      );
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [leftPercent, drawerPercent, questionCollapsed]);

  useEffect(() => {
    if (!draggingAxis) return undefined;

    function handleMove(e) {
      if (draggingAxis === 'col' && workspaceRef.current) {
        const rect = workspaceRef.current.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = ((e.clientX - rect.left) / rect.width) * 100;
        const clamped = Math.max(
          MIN_LEFT_PERCENT,
          Math.min(MAX_LEFT_PERCENT, pct)
        );
        setLeftPercent(Math.round(clamped * 10) / 10);
      } else if (draggingAxis === 'row' && editorColumnRef.current) {
        const rect = editorColumnRef.current.getBoundingClientRect();
        if (rect.height <= 0) return;
        const bottomPct = ((rect.bottom - e.clientY) / rect.height) * 100;
        const clamped = Math.max(
          MIN_DRAWER_PERCENT,
          Math.min(MAX_DRAWER_PERCENT, bottomPct)
        );
        setDrawerPercent(Math.round(clamped * 10) / 10);
      }
    }

    function handleUp() {
      setDraggingAxis(null);
    }

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [draggingAxis]);

  const startColDrag = useCallback((e) => {
    e.preventDefault();
    setDraggingAxis('col');
  }, []);

  const startRowDrag = useCallback((e) => {
    e.preventDefault();
    setDraggingAxis('row');
  }, []);

  const resetLeftSplit = useCallback(() => {
    setLeftPercent(DEFAULT_LEFT_PERCENT);
  }, []);

  const resetDrawerSplit = useCallback(() => {
    setDrawerPercent(DEFAULT_DRAWER_PERCENT);
  }, []);

  const toggleQuestionCollapsed = useCallback(() => {
    setQuestionCollapsed((prev) => !prev);
  }, []);

  return {
    workspaceRef,
    editorColumnRef,
    leftPercent,
    drawerPercent,
    questionCollapsed,
    setQuestionCollapsed,
    toggleQuestionCollapsed,
    draggingAxis,
    startColDrag,
    startRowDrag,
    resetLeftSplit,
    resetDrawerSplit,
  };
}
