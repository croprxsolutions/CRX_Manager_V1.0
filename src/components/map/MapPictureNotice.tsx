interface MapPictureNoticeProps {
  message: string | null;
  onRetry?: () => void;
}

export default function MapPictureNotice({ message, onRetry }: MapPictureNoticeProps) {
  if (!message) return null;

  // FieldSetup sets crx-field-setup-drawing and its picture menu can retry Google satellite.
  return (
    <div
      role="status"
      aria-live="polite"
      className="crx-map-picture-notice pointer-events-none absolute left-1/2 top-14 z-[5] -translate-x-1/2 rounded-md bg-white/95 px-2.5 py-1.5 text-center text-xs text-gray-700 shadow-sm max-sm:[.crx-field-setup-drawing_&]:sr-only"
    >
      {message}
      {onRetry && (
        <button type="button" className="pointer-events-auto ms-2 min-h-11 rounded px-2 font-semibold underline sm:min-h-10 max-sm:[.crx-field-setup-drawing_&]:hidden" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
