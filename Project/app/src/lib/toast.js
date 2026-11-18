// Short messages that appear for a few seconds (toasts). Components call
// useToast() and then toast('Saved', { kind: 'success' }). The list itself
// is drawn by <ToastProvider> (components/Toasts.jsx).
import { createContext, useContext } from 'react'

export const ToastContext = createContext(() => {})

/** Returns toast(message, { kind: 'success' | 'info' | 'error', id, sticky }). */
export const useToast = () => useContext(ToastContext)
