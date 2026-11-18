// The one error style for a screen that could not load or run: stays until
// fixed, says what failed, and offers Retry when trying again can help.
export default function ErrorBanner({ children, onRetry, retrying = false, inline = false }) {
  return (
    <div className={`error-banner${inline ? ' inline' : ''}`} role="alert">
      <span>{children}</span>
      {onRetry && (
        <button type="button" className="btn-retry" onClick={onRetry} disabled={retrying}>
          {retrying ? 'Retrying…' : 'Retry'}
        </button>
      )}
    </div>
  )
}
