import { forwardRef, type InputHTMLAttributes } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  /** ID for the input's error description, with a line reserved for validation feedback. */
  errorId?: string;
}

const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, errorId, className = '', id, ...props }, ref) => {
    const inputId = id || label?.toLowerCase().replace(/\s+/g, '-');

    return (
      <div className="w-full">
        {label && (
          <label
            htmlFor={inputId}
            className="block text-sm font-medium text-secondary mb-1"
          >
            {label}
            {props.required && <span className="text-red-600 ml-0.5">*</span>}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={`
            w-full px-3 py-2.5 text-sm text-nav-dark bg-white
            border border-gray-300 rounded-lg
            placeholder:text-gray-500
            focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green
            disabled:opacity-50 disabled:bg-gray-50
            transition-colors duration-150
            ${error ? 'border-red-500 focus:ring-red-200 focus:border-red-500' : ''}
            ${className}
          `}
          {...props}
        />
        {(error || errorId) && (
          <p id={errorId} role={errorId ? 'status' : undefined} className={`mt-1 text-xs text-red-600 ${errorId ? 'min-h-4' : ''}`}>
            {error}
          </p>
        )}
      </div>
    );
  }
);

Input.displayName = 'Input';
export default Input;
