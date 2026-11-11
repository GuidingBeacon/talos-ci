/** Talos's two-part mark. Keep the geometry in sync with public/talos-mark.svg. */
export function TalosMark({ loading = false }: { loading?: boolean }) {
  return <span className={`brand-mark${loading ? " brand-mark--loading" : ""}`} aria-hidden="true">
    <svg className="talos-brand-glyph" viewBox="0 0 64 64" fill="currentColor" focusable="false">
      <path d="M20.3 8H54.9a4.05 4.05 0 0 1 0 8.1H20.3a7.2 7.2 0 0 0 0 14.4v8.1a15.3 15.3 0 0 1 0-30.6Z" />
      <path d="M37 23.2H55a4.1 4.1 0 0 1 0 8.2H37a4.8 4.8 0 0 0-4.8 4.8v16.2a4.1 4.1 0 0 1-8.2 0V36.2a13 13 0 0 1 13-13Z" />
    </svg>
  </span>;
}
