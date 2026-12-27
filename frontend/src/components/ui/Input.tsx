'use client';

interface InputProps {
  id?: string;
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  maxLength?: number;
  className?: string;
  autoFocus?: boolean;
  'aria-label'?: string;
}

export default function Input({
  id, value, onChange, placeholder, maxLength, className = '', autoFocus, 'aria-label': ariaLabel,
}: InputProps) {
  return (
    <input
      id={id}
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      maxLength={maxLength}
      autoFocus={autoFocus}
      aria-label={ariaLabel}
      className={`w-full px-4 py-3 bg-white border-2 border-pink-200 rounded-cute text-cute-text
        placeholder:text-cute-muted focus:outline-none focus:border-primary focus:ring-2 focus:ring-pink-200
        transition-all duration-200 ${className}`}
    />
  );
}
