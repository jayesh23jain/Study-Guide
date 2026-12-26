import { Routes, Route } from 'react-router-dom';
import AppLayout from './layouts/AppLayout.jsx';
import HomePage from './pages/HomePage.jsx';
import ProblemsPage from './pages/ProblemsPage.jsx';
import AddProblemPage from './pages/AddProblemPage.jsx';
import EditProblemPage from './pages/EditProblemPage.jsx';
import ProblemDetailPage from './pages/ProblemDetailPage.jsx';
import HistoryPage from './pages/HistoryPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import SignupPage from './pages/SignupPage.jsx';
import PlaceholderPage from './pages/PlaceholderPage.jsx';

export default function App() {
  return (
    <Routes>
      {/* AppLayout wraps all pages so the navbar, status bar, and session modal stay mounted */}
      <Route element={<AppLayout />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/problems" element={<ProblemsPage />} />
        <Route path="/problems/new" element={<AddProblemPage />} />
        <Route path="/problems/:slug/edit" element={<EditProblemPage />} />
        <Route path="/problems/:slug" element={<ProblemDetailPage />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route
          path="/study"
          element={
            <PlaceholderPage
              phase="Phase 9"
              title="Study Together"
              description="Two-person collaborative rooms powered by Socket.IO and Yjs will be built in Phase 9."
            />
          }
        />
      </Route>
    </Routes>
  );
}
