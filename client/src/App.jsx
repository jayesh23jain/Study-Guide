import { Routes, Route } from 'react-router-dom';
import AppLayout from './layouts/AppLayout.jsx';
import HomePage from './pages/HomePage.jsx';
import ProblemsPage from './pages/ProblemsPage.jsx';
import AddProblemPage from './pages/AddProblemPage.jsx';
import EditProblemPage from './pages/EditProblemPage.jsx';
import ProblemDetailPage from './pages/ProblemDetailPage.jsx';
import PlaceholderPage from './pages/PlaceholderPage.jsx';

export default function App() {
  return (
    <Routes>
      {/* AppLayout wraps all pages so the navbar and status bar stay mounted */}
      <Route element={<AppLayout />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/problems" element={<ProblemsPage />} />
        <Route path="/problems/new" element={<AddProblemPage />} />
        <Route path="/problems/:slug/edit" element={<EditProblemPage />} />
        <Route path="/problems/:slug" element={<ProblemDetailPage />} />
        <Route
          path="/history"
          element={
            <PlaceholderPage
              phase="Phase 4"
              title="History"
              description="Saved attempts, filters, and searchable learning notes will arrive in Phases 4 and 5."
            />
          }
        />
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
