import { Component, type ReactNode } from "react";

/** Keeps a fault in one screen from leaving the whole window blank. */
export class CrashScreen extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="plain" role="alert">
        <h1>This screen stopped working</h1>
        <p>Your text is saved as you type, so nothing you wrote should be lost. Reload to continue.</p>
        <p className="hint">{this.state.error.message}</p>
        <button type="button" className="button primary" onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
}
