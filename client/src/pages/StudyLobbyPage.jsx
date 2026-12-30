import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { authFetch } from '../utils/authFetch.js';

function extractRoomCode(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const match = trimmed.match(/\/study\/([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  return trimmed.replace(/[^a-zA-Z0-9_-]/g, '');
}

export default function StudyLobbyPage() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  const [problems, setProblems] = useState([]);
  const [selectedSlug, setSelectedSlug] = useState('');
  const [rooms, setRooms] = useState([]);
  const [joinInput, setJoinInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deletingCode, setDeletingCode] = useState(null);
  const [error, setError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    async function loadLobby() {
      setLoading(true);
      setError(null);
      try {
        const [probRes, roomRes] = await Promise.all([
          authFetch('/api/problems'),
          authFetch('/api/rooms'),
        ]);
        const probData = await probRes.json().catch(() => ({}));
        const roomData = await roomRes.json().catch(() => ({}));
        if (!cancelled) {
          const list = probData.problems || [];
          setProblems(list);
          if (list.length > 0) {
            setSelectedSlug((prev) => prev || list[0].slug);
          }
          setRooms(roomData.rooms || []);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Could not load study rooms.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadLobby();
    return () => {
      cancelled = true;
    };
  }, [user, reloadTick]);

  async function handleCreateRoom(e) {
    e.preventDefault();
    if (!selectedSlug || creating) return;

    setCreating(true);
    setError(null);
    try {
      const res = await authFetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ problemSlug: selectedSlug }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Failed to create room (HTTP ${res.status})`);
      }
      navigate(`/study/${encodeURIComponent(data.room.roomCode)}`);
    } catch (err) {
      setError(err.message || 'Could not create study room.');
    } finally {
      setCreating(false);
    }
  }

  function handleJoinRoom(e) {
    e.preventDefault();
    const code = extractRoomCode(joinInput);
    if (!code) {
      setError('Paste a study room link or room code first.');
      return;
    }
    navigate(`/study/${encodeURIComponent(code)}`);
  }

  async function handleDeleteRoom(roomCode) {
    const confirmed = window.confirm(
      'Delete this study room? The link will stop working for both people (saved shared notepads stay in History).'
    );
    if (!confirmed) return;

    setDeletingCode(roomCode);
    setError(null);
    try {
      const res = await authFetch(`/api/rooms/${encodeURIComponent(roomCode)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Delete failed (HTTP ${res.status})`);
      }
      setRooms((prev) => prev.filter((r) => r.roomCode !== roomCode));
    } catch (err) {
      setError(err.message || 'Could not delete study room.');
    } finally {
      setDeletingCode(null);
    }
  }

  if (authLoading) {
    return (
      <section className="page-container">
        <div className="panel">
          <p className="muted-text">Loading...</p>
        </div>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="page-container">
        <div className="page-header">
          <span className="eyebrow">Realtime · Yjs + Socket.IO</span>
          <h1 className="page-title">Study Together</h1>
          <p className="page-subtitle">
            Solve a problem together in real time with a shared editor, live cursors,
            and a shared notepad saved to both histories.
          </p>
        </div>
        <div className="panel empty-state">
          <p className="muted-text">
            Both participants must be logged in to create or join a study room.
          </p>
          <div className="badge-row">
            <Link to="/login" state={{ from: '/study' }} className="btn btn-primary">
              Log in
            </Link>
            <Link to="/signup" className="btn-secondary">
              Sign up
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="page-container">
      <div className="page-header">
        <span className="eyebrow">Realtime · Yjs + Socket.IO</span>
        <h1 className="page-title">Study Together</h1>
        <p className="page-subtitle">
          Create a private 2-person room link on any problem, share live code &amp;
          cursors, and keep your shared notepad in both histories.
        </p>
      </div>

      {error && (
        <div className="status-banner error" role="alert" style={{ marginBottom: 16 }}>
          <span className="status-dot err" />
          <span style={{ flex: 1 }}>{error}</span>
          <button
            type="button"
            className="btn-secondary stage-retry-btn"
            onClick={() => setReloadTick((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}

      <div className="form-grid-2 lobby-action-grid" style={{ marginBottom: 20 }}>
        <form className="panel lobby-card" onSubmit={handleCreateRoom}>
          <span className="eyebrow">Host a Session</span>
          <h2 className="detail-heading" style={{ marginTop: 4 }}>
            Start a Study Room
          </h2>
          <p className="muted-text" style={{ marginBottom: 12 }}>
            Pick a sample or one of your private problems. A private problem is
            shared only inside the room — your partner cannot access your other
            problems or solo attempts.
          </p>
          <div className="form-field">
            <label htmlFor="study-problem-select" className="field-label">
              Problem
            </label>
            <select
              id="study-problem-select"
              className="input"
              value={selectedSlug}
              onChange={(e) => setSelectedSlug(e.target.value)}
              disabled={loading || problems.length === 0}
            >
              {problems.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.title} ({p.difficulty} · {p.source === 'user' ? 'Private' : 'Sample'})
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={creating || !selectedSlug}
            style={{ marginTop: 14 }}
          >
            {creating ? 'Creating room...' : 'Create Study Room'}
          </button>
        </form>

        <form className="panel lobby-card" onSubmit={handleJoinRoom}>
          <span className="eyebrow">Join Partner</span>
          <h2 className="detail-heading" style={{ marginTop: 4 }}>
            Join with a Room Link
          </h2>
          <p className="muted-text" style={{ marginBottom: 12 }}>
            Paste the room link (or room code) shared by your study partner.
          </p>
          <div className="form-field">
            <label htmlFor="study-join-input" className="field-label">
              Room link or code
            </label>
            <input
              id="study-join-input"
              type="text"
              className="input"
              placeholder="e.g. http://localhost:5173/study/a1b2c3d4... or a1b2c3d4..."
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value)}
            />
          </div>
          <button
            type="submit"
            className="btn-secondary"
            style={{ marginTop: 14 }}
          >
            Join Room &rarr;
          </button>
        </form>
      </div>

      <div className="panel">
        <h2 className="detail-heading" style={{ marginTop: 0 }}>
          Your Recent Study Rooms
        </h2>
        {loading ? (
          <p className="muted-text">Loading rooms...</p>
        ) : rooms.length === 0 ? (
          <p className="muted-text">
            No study rooms yet. Create one above or click &ldquo;Study Together&rdquo;
            from any problem page.
          </p>
        ) : (
          <div className="problem-list">
            {rooms.map((r) => (
              <div key={r.roomCode} className="history-card">
                <div className="history-card-main">
                  <div className="problem-card-title-row">
                    <Link
                      to={`/study/${encodeURIComponent(r.roomCode)}`}
                      className="problem-card-title history-title-link"
                    >
                      {r.problemTitle}
                    </Link>
                    <span
                      className={`badge badge-diff-${r.problemDifficulty.toLowerCase()}`}
                    >
                      {r.problemDifficulty}
                    </span>
                    <span className="badge badge-neutral">
                      {r.role === 'host' ? 'Host' : 'Guest'}
                    </span>
                    {r.hasNotepad && (
                      <span className="badge badge-size">Notepad saved</span>
                    )}
                  </div>
                  <div className="history-meta-row">
                    <span>
                      {r.role === 'host'
                        ? r.guestName
                          ? `Partner: ${r.guestName}`
                          : 'Waiting for partner'
                        : `Host: ${r.hostName}`}
                    </span>
                    <span>
                      Updated {new Date(r.updatedAt).toLocaleString()}
                    </span>
                  </div>
                </div>
                <div className="history-card-actions">
                  <Link
                    to={`/study/${encodeURIComponent(r.roomCode)}`}
                    className="btn"
                  >
                    Open Room &rarr;
                  </Link>
                  {r.role === 'host' && (
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={deletingCode === r.roomCode}
                      onClick={() => handleDeleteRoom(r.roomCode)}
                    >
                      {deletingCode === r.roomCode ? '...' : 'Delete'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
