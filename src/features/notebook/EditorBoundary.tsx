import { Component, type ReactNode } from 'react';

interface EditorBoundaryProps {
  content: string;
  onChange: (content: string) => void;
  children: ReactNode;
}

export class EditorBoundary extends Component<EditorBoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return (
        <div className="notebook-source-fallback">
          <p role="alert">
            The rendered editor is unavailable. Your Markdown is still here and can be edited
            safely.
          </p>
          <textarea
            aria-label="Markdown source fallback"
            value={this.props.content}
            onChange={(event) => {
              this.props.onChange(event.target.value);
            }}
            spellCheck
          />
        </div>
      );
    }
    return this.props.children;
  }
}
