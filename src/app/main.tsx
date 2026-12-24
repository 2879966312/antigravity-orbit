import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
import './styles.css';

class OrbitErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="orbit-shell">
          <div className="pt-card" style={{ padding: 16, color: '#dc2626' }}>
            <strong>Orbit UI Render Error</strong>
            <pre style={{ fontSize: 11, whiteSpace: 'pre-wrap', marginTop: 8 }}>
              {this.state.error.message}
            </pre>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OrbitErrorBoundary>
      <App />
    </OrbitErrorBoundary>
  </StrictMode>,
);
