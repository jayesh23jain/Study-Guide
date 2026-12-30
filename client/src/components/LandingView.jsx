import { Link } from 'react-router-dom';

const LANGUAGES = [
  {
    badge: 'JS',
    name: 'JavaScript',
    engine: 'Browser Web Worker + Visual Dry Run',
    detail: 'Zero-latency execution with line-by-line stepping, call stack, and live data inspection.',
  },
  {
    badge: 'C++23',
    name: 'C++ (gnu++23)',
    engine: 'Self-hosted Clang 22 WASM',
    detail: 'Includes bits/stdc++.h, automatic 64-bit long long promotion, and compile-once Submit.',
  },
  {
    badge: 'JAVA',
    name: 'Java (TeaVM)',
    engine: 'Self-hosted TeaVM WASM',
    detail: 'Compiles once to WebAssembly GC with automatic 64-bit long support and TreeNode codecs.',
  },
  {
    badge: 'PY 3',
    name: 'Python 3.14',
    engine: 'Self-hosted Pyodide WASM',
    detail: 'Full CPython stdlib, native arbitrary-precision ints, and instant isolated namespaces.',
  },
];

const BENTO_FEATURES = [
  {
    span: 'wide',
    eyebrow: 'Air-Gapped Browser Sandboxes',
    title: '4 languages compiled & run 100% locally',
    body: 'JavaScript, C++23, Java, and Python 3 execute inside opaque-origin iframes with connect-src none and a strict 3-second per-test timeout. Compilers lazy-load once, cache in your browser, and never run user code on the server.',
    meta: ['Compile once per Submit', 'Random-marker anti-spoofing', '0 server code execution'],
  },
  {
    span: 'narrow',
    eyebrow: 'Typed Inputs & Trees',
    title: 'Zero-boilerplate inputs with live previews',
    body: 'Write only the solution function—no stdin parsing needed. Arrays, 2D matrices, strings, booleans, and level-order binary trees convert to real TreeNode objects automatically with interactive SVG tree previews.',
    meta: ['int[] · int[][] · tree', 'Constraint validation'],
  },
  {
    span: 'narrow',
    eyebrow: 'JavaScript Debugger',
    title: 'Visual Dry Run step-by-step player',
    body: 'Step forward, backward, or scrub with a slider across up to 500 execution steps. Watch line highlights, recursive call stacks, variables, Maps, Sets, and active binary tree nodes update in real time.',
    meta: ['Arrow keys & slider', 'Dry run failed test'],
  },
  {
    span: 'wide',
    eyebrow: 'Groq AI Tutor',
    title: 'Hint-only tutoring & post-solve explanations',
    body: 'Stuck? Unlock 3 progressive hint levels tailored to your code and last failing test—filtered to never spoil full code. Need a stepping stone? Try a verified easier warm-up. After passing all tests, unlock an explanation of your own solution.',
    meta: ['3 progressive levels', 'No full-code spoilers', 'Easier warm-up fallback'],
  },
  {
    span: 'third',
    eyebrow: 'Gemini Auto-Fill',
    title: 'Import from text, image, or PDF',
    body: 'Paste any problem statement or upload a screenshot/PDF. Auto-fill extracts the signature, constraints, and examples, then verifies 200 local brute-force & max-constraint seeded tests in your browser.',
    meta: ['200 verified tests'],
  },
  {
    span: 'third',
    eyebrow: 'Realtime · Yjs + Socket.IO',
    title: '2-person Study Together rooms',
    body: 'Share a private room link with a partner. Code together with live colored cursors, synced language switching, run status pills, and a shared notepad saved to both accounts’ histories.',
    meta: ['CRDT sync · Shared notepad'],
  },
  {
    span: 'third',
    eyebrow: 'Retention & Analytics',
    title: 'Spaced repetition, streaks & notes',
    body: 'Failed submits, hints, and warm-ups automatically enter your 1 → 3 → 7 day “Revise today” queue. Track daily streaks in your local timezone, spot weak topics, and search “What I learned” notes.',
    meta: ['1 → 3 → 7 day reviews'],
  },
];

const WORKFLOW_STEPS = [
  {
    num: '01',
    title: 'Pick a sample or import your own',
    body: 'Start with built-in problems right away, or paste any question / upload an image or PDF to auto-fill constraints and generate verified local stress tests.',
  },
  {
    num: '02',
    title: 'Code, dry run & stress-test locally',
    body: 'Switch seamlessly between JavaScript, C++23, Java, and Python 3. Step visually through JS code with Dry Run, then submit against full constraint-sized tests in your browser.',
  },
  {
    num: '03',
    title: 'Revise, explain & study together',
    body: 'Use 3-level hints without spoilers, unlock post-solve explanations of your passing code, save searchable notes, follow 1 → 3 → 7 day reviews, or pair up in a live room.',
  },
];

export default function LandingView() {
  return (
    <div className="landing-page">
      {/* Sticky Top Navigation */}
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <Link to="/" className="landing-brand" aria-label="Study Guide Home">
            <span className="brand-mark">{'</>'}</span>
            <span className="landing-brand-name">Study Guide</span>
          </Link>

          <nav className="landing-nav-links" aria-label="Primary">
            <Link to="/problems" className="landing-nav-link">
              Try Sample Problems
            </Link>
            <Link to="/login" className="btn-secondary landing-nav-btn">
              Log in
            </Link>
            <Link to="/signup" className="btn btn-primary landing-nav-btn">
              Sign up
            </Link>
          </nav>
        </div>
      </header>

      {/* Hero Section */}
      <section className="landing-hero">
        <div className="landing-hero-inner">
          <div className="landing-hero-copy">
            <span className="landing-kicker">
              <span className="landing-kicker-dot" aria-hidden="true" />
              Local Browser Sandboxes · Zero Server Code Execution
            </span>

            <h1 className="landing-title">
              Master coding interviews inside a{' '}
              <span className="landing-title-accent">real dark workbench.</span>
            </h1>

            <p className="landing-lead">
              Compile and test <strong>JavaScript</strong>, <strong>C++23</strong>,{' '}
              <strong>Java</strong>, and <strong>Python 3</strong> right in your
              browser—with visual Dry Run debugging, hint-only Groq tutoring,
              Gemini problem import, spaced repetition, and real-time Study Together rooms.
            </p>

            <div className="landing-hero-actions">
              <Link to="/signup" className="btn btn-primary landing-cta-lg">
                Start practicing free &rarr;
              </Link>
              <Link to="/problems" className="btn-secondary landing-cta-lg">
                Try Sample Problems
              </Link>
            </div>

            <div className="landing-trust-strip" aria-label="Highlights">
              <span className="landing-trust-item">
                <code>JS · C++23 · Java · Py3</code>
              </span>
              <span className="landing-trust-sep" aria-hidden="true">&middot;</span>
              <span className="landing-trust-item">Air-gapped 3s per-test sandbox</span>
              <span className="landing-trust-sep" aria-hidden="true">&middot;</span>
              <span className="landing-trust-item">Private problems &amp; notes</span>
            </div>
          </div>

          {/* Static Pure HTML/CSS IDE & Dry-Run Workbench Preview */}
          <div className="landing-ide-frame" aria-hidden="true">
            <div className="landing-ide-titlebar">
              <div className="landing-ide-dots">
                <span className="ide-dot ide-dot-coral" />
                <span className="ide-dot ide-dot-amber" />
                <span className="ide-dot ide-dot-mint" />
              </div>
              <div className="landing-ide-tabs">
                <span className="landing-ide-tab active">twoSum.js</span>
                <span className="landing-ide-tab">twoSum.cpp</span>
                <span className="landing-ide-tab">Solution.java</span>
                <span className="landing-ide-tab">twoSum.py</span>
              </div>
              <span className="landing-ide-pill">Dry Run · 5 / 9</span>
            </div>

            <div className="landing-ide-body">
              <div className="landing-ide-code">
                <div className="ide-code-line">
                  <span className="ide-ln">1</span>
                  <span className="ide-txt">
                    <span className="tok-kw">function</span>{' '}
                    <span className="tok-fn">twoSum</span>(nums, target) {'{'}
                  </span>
                </div>
                <div className="ide-code-line">
                  <span className="ide-ln">2</span>
                  <span className="ide-txt">
                    {'  '}
                    <span className="tok-kw">const</span> seen ={' '}
                    <span className="tok-kw">new</span>{' '}
                    <span className="tok-type">Map</span>();
                  </span>
                </div>
                <div className="ide-code-line">
                  <span className="ide-ln">3</span>
                  <span className="ide-txt">
                    {'  '}
                    <span className="tok-kw">for</span> (
                    <span className="tok-kw">let</span> i ={' '}
                    <span className="tok-num">0</span>; i &lt; nums.length; i++) {'{'}
                  </span>
                </div>
                <div className="ide-code-line">
                  <span className="ide-ln">4</span>
                  <span className="ide-txt">
                    {'    '}
                    <span className="tok-kw">const</span> need = target - nums[i];
                    <span className="ide-partner-cursor">
                      <span className="ide-partner-flag">Sam</span>
                    </span>
                  </span>
                </div>
                <div className="ide-code-line active">
                  <span className="ide-ln">5</span>
                  <span className="ide-txt">
                    {'    '}
                    <span className="tok-kw">if</span> (seen.has(need)) {'{'}
                  </span>
                </div>
                <div className="ide-code-line active">
                  <span className="ide-ln">6</span>
                  <span className="ide-txt">
                    {'      '}
                    <span className="tok-kw">return</span> [seen.get(need), i];
                  </span>
                </div>
                <div className="ide-code-line">
                  <span className="ide-ln">7</span>
                  <span className="ide-txt">
                    {'    }'}
                  </span>
                </div>
                <div className="ide-code-line">
                  <span className="ide-ln">8</span>
                  <span className="ide-txt">
                    {'    '}seen.set(nums[i], i);
                  </span>
                </div>
                <div className="ide-code-line">
                  <span className="ide-ln">9</span>
                  <span className="ide-txt">{'  }'}</span>
                </div>
                <div className="ide-code-line">
                  <span className="ide-ln">10</span>
                  <span className="ide-txt">{'}'}</span>
                </div>
              </div>

              <div className="landing-ide-inspector">
                <div className="ide-insp-section">
                  <div className="ide-insp-heading">Variables · Step 5</div>
                  <div className="ide-var-row">
                    <span className="ide-var-key">i</span>
                    <span className="ide-var-val">1</span>
                  </div>
                  <div className="ide-var-row">
                    <span className="ide-var-key">need</span>
                    <span className="ide-var-val ide-var-hot">2</span>
                  </div>
                  <div className="ide-var-row">
                    <span className="ide-var-key">seen</span>
                    <span className="ide-var-val">Map {'{ 2 => 0 }'}</span>
                  </div>
                </div>

                <div className="ide-insp-section ide-tree-preview">
                  <div className="ide-insp-heading">Tree Preview</div>
                  <svg
                    viewBox="0 0 140 66"
                    className="ide-mini-tree"
                    role="presentation"
                  >
                    <line x1="70" y1="16" x2="38" y2="48" className="ide-tree-edge" />
                    <line x1="70" y1="16" x2="102" y2="48" className="ide-tree-edge" />
                    <circle cx="70" cy="16" r="11" className="ide-tree-node" />
                    <text x="70" y="20" textAnchor="middle" className="ide-tree-label">4</text>
                    <circle cx="38" cy="48" r="11" className="ide-tree-node active" />
                    <text x="38" y="52" textAnchor="middle" className="ide-tree-label active">2</text>
                    <circle cx="102" cy="48" r="11" className="ide-tree-node" />
                    <text x="102" y="52" textAnchor="middle" className="ide-tree-label">7</text>
                  </svg>
                </div>
              </div>
            </div>

            <div className="landing-ide-statusbar">
              <span className="ide-status-ok">
                <span className="status-dot ok" /> Accepted · 200 / 200 verified tests
              </span>
              <span className="ide-status-meta">
                connect-src &apos;none&apos; · 0.4ms
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 4-Language Local Sandbox Strip */}
      <section className="landing-section landing-langs-section">
        <div className="landing-section-inner">
          <div className="landing-section-head">
            <span className="eyebrow">Four Languages · Zero Remote Runners</span>
            <h2 className="landing-h2">
              Real compilers cached in your browser, loaded only when you switch.
            </h2>
          </div>

          <div className="landing-langs-grid">
            {LANGUAGES.map((lang) => (
              <div key={lang.badge} className="landing-lang-card">
                <div className="landing-lang-top">
                  <span className="landing-lang-badge">{lang.badge}</span>
                  <span className="landing-lang-engine">{lang.engine}</span>
                </div>
                <h3 className="landing-lang-name">{lang.name}</h3>
                <p className="landing-lang-desc">{lang.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Feature Bento Grid */}
      <section className="landing-section">
        <div className="landing-section-inner">
          <div className="landing-section-head">
            <span className="eyebrow">Built for Deep Practice</span>
            <h2 className="landing-h2">
              Everything you need to understand algorithms—not just memorize solutions.
            </h2>
          </div>

          <div className="landing-bento-grid">
            {BENTO_FEATURES.map((feat) => (
              <article
                key={feat.title}
                className={`landing-bento-card landing-bento-${feat.span}`}
              >
                <span className="eyebrow">{feat.eyebrow}</span>
                <h3 className="landing-bento-title">{feat.title}</h3>
                <p className="landing-bento-body">{feat.body}</p>
                <div className="landing-bento-tags">
                  {feat.meta.map((tag) => (
                    <span key={tag} className="landing-meta-pill">
                      {tag}
                    </span>
                  ))}
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* 3-Step How It Works */}
      <section className="landing-section landing-steps-section">
        <div className="landing-section-inner">
          <div className="landing-section-head">
            <span className="eyebrow">How It Works</span>
            <h2 className="landing-h2">From problem statement to mastery in three steps.</h2>
          </div>

          <div className="landing-steps-grid">
            {WORKFLOW_STEPS.map((step) => (
              <div key={step.num} className="landing-step-card">
                <span className="landing-step-num">{step.num}</span>
                <h3 className="landing-step-title">{step.title}</h3>
                <p className="landing-step-body">{step.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Bottom CTA Band */}
      <section className="landing-section">
        <div className="landing-section-inner">
          <div className="landing-cta-band">
            <div>
              <span className="eyebrow">Ready to code?</span>
              <h2 className="landing-cta-title">
                Start solving in seconds—no local compiler setup required.
              </h2>
              <p className="landing-cta-sub">
                Try sample problems immediately without signing up, or create a
                free private account to save attempts, notes, streaks, and Study Together rooms.
              </p>
            </div>

            <div className="landing-cta-actions">
              <Link to="/signup" className="btn btn-primary landing-cta-lg">
                Create free account &rarr;
              </Link>
              <Link to="/problems" className="btn-secondary landing-cta-lg">
                Browse Sample Problems
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Clean Footer */}
      <footer className="landing-footer">
        <div className="landing-footer-inner">
          <div className="landing-footer-brand">
            <span className="brand-mark">{'</>'}</span>
            <div>
              <div className="landing-footer-name">Study Guide</div>
              <div className="landing-footer-note">
                100% browser-sandboxed JS, C++23, Java &amp; Python 3 practice workbench.
              </div>
            </div>
          </div>

          <div className="landing-footer-links">
            <Link to="/problems" className="landing-nav-link">
              Sample Problems
            </Link>
            <Link to="/login" className="landing-nav-link">
              Log in
            </Link>
            <Link to="/signup" className="landing-nav-link">
              Sign up
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
