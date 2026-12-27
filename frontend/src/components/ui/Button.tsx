'use client';

import { motion } from 'framer-motion';

interface ButtonProps {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  className?: string;
}

export default function Button({
  children, onClick, variant = 'primary', size = 'md',
  disabled = false, className = '',
}: ButtonProps) {
  const base = 'font-bold rounded-button transition-all duration-200 inline-flex items-center justify-center';
  const variants = {
    primary: 'bg-pink-500 text-white hover:bg-pink-600 active:bg-pink-700 disabled:bg-pink-200 disabled:text-gray-800',
    secondary: 'bg-secondary text-gray-800 hover:bg-sky-300 active:bg-sky-400 disabled:bg-sky-100 disabled:text-gray-700',
    ghost: 'bg-transparent text-cute-text hover:bg-pink-50 disabled:bg-gray-100 disabled:text-gray-600',
  };
  const sizes = {
    sm: 'px-4 py-2 text-sm',
    md: 'px-6 py-3 text-base',
    lg: 'px-8 py-4 text-lg',
  };

  return (
    <motion.button
      whileHover={!disabled ? { scale: 1.05 } : {}}
      whileTap={!disabled ? { scale: 0.95 } : {}}
      onClick={onClick}
      disabled={disabled}
      className={`${base} ${variants[variant]} ${sizes[size]} ${
        disabled ? 'cursor-not-allowed' : 'cursor-pointer shadow-soft'
      } ${className}`}
    >
      {children}
    </motion.button>
  );
}
