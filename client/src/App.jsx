import { Routes, Route } from 'react-router-dom';
import AppLayout from './layouts/AppLayout.jsx';
import HomePage from './pages/HomePage.jsx';
import PlaceholderPage from './pages/PlaceholderPage.jsx';

export default function App() {
  return (
    <Routes>
      {/* AppLayout wraps all pages so the navbar and status bar stay mounted */}
      <Route element={<AppLayout />}>
        <Route path="/" element={<HomePage />} />
        <Route
          path="/problems"
          element={
            <PlaceholderPage
              phase="Phase 1"
              title="Problems"
              description="Problem list and Monaco code editor will be built in Phase 1."
            />
          }
        />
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
