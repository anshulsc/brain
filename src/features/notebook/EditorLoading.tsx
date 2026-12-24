export function EditorLoading() {
  return (
    <div className="notebook-editor-loading" aria-label="Loading Markdown editor" aria-busy="true">
      <span className="notebook-loading-line is-short" />
      <span className="notebook-loading-line" />
      <span className="notebook-loading-line" />
      <span className="notebook-loading-line is-medium" />
      <span className="notebook-loading-code" />
    </div>
  );
}
