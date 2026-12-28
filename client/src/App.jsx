import { Suspense, lazy } from 'react';
import { Routes, Route } from 'react-router-dom';
import AppLayout from './layouts/AppLayout.jsx';
import HomePage from './pages/HomePage.jsx';
import ProblemsPage from './pages/ProblemsPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import SignupPage from './pages/SignupPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';

// Lazy-load heavy workspaces so Monaco Editor, Yjs, Socket.IO, and AI forms
// are downloaded only when the user opens those routes.
const ProblemDetailPage = lazy(() => import('./pages/ProblemDetailPage.jsx'));
const StudyRoomPage = lazy(() => import('./pages/StudyRoomPage.jsx'));
const AddProblemPage = lazy(() => import('./pages/AddProblemPage.jsx'));
const EditProblemPage = lazy(() => import('./pages/EditProblemPage.jsx'));
const HistoryPage = lazy(() => import('./pages/HistoryPage.jsx'));
const ProgressPage = lazy(() => import('./pages/ProgressPage.jsx'));
const StudyLobbyPage = lazy(() => import('./pages/StudyLobbyPage.jsx'));

function RouteLoadingFallback() {
  return (
    <section className="page-container">
      <div className="panel">
        <p className="muted-text">Loading page...</p>
      </div>
    </section>
  );
}

export default function App() {
  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <Routes>
        {/* AppLayout wraps all pages so the sidebar, status indicator, and session modal stay mounted */}
        <Route element={<AppLayout />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/problems" element={<ProblemsPage />} />
          <Route path="/problems/new" element={<AddProblemPage />} />
          <Route path="/problems/:slug/edit" element={<EditProblemPage />} />
          <Route path="/problems/:slug" element={<ProblemDetailPage />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/progress" element={<ProgressPage />} />
          <Route path="/study" element={<StudyLobbyPage />} />
          <Route path="/study/:roomCode" element={<StudyRoomPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
