import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Cloud, Loader2, LogOut } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export type AppView = 'studio' | 'library' | 'channels' | 'creator';

interface HeaderProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onNewVideo: () => void;
  authUser: User | null;
  signingIn: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

const NAV_ITEMS: Array<{
  id: AppView;
  label: string;
  mobileLabel: string;
  accentClass: string;
  activeTextClass: string;
}> = [
  { id: 'studio', label: 'Studio', mobileLabel: 'Studio', accentClass: 'bg-blue-600', activeTextClass: 'text-slate-950' },
  { id: 'library', label: 'Library', mobileLabel: 'Library', accentClass: 'bg-amber-600', activeTextClass: 'text-slate-950' },
  { id: 'channels', label: 'Channels', mobileLabel: 'Channels', accentClass: 'bg-rose-600', activeTextClass: 'text-slate-950' },
  { id: 'creator', label: 'Creator Studio', mobileLabel: 'Creator', accentClass: 'bg-red-600', activeTextClass: 'text-slate-950' },
];

export const Header: React.FC<HeaderProps> = ({
  activeView,
  onSelectView,
  onNewVideo,
  authUser,
  signingIn,
  onSignIn,
  onSignOut,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [menuOpen]);

  const firstName = authUser?.displayName?.split(' ')[0] || authUser?.email?.split('@')[0] || 'Account';

  return (
    <header className="sticky top-0 z-30 bg-white/92 backdrop-blur-md border-b border-slate-200/85">
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-14 md:h-16 flex items-center justify-between gap-2 sm:gap-4 md:gap-8">
        <button
          type="button"
          onClick={() => onSelectView('studio')}
          className="font-display text-lg font-bold tracking-tight text-slate-950 whitespace-nowrap shrink-0 cursor-pointer transition-transform active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600"
        >
          Frame<span className="text-blue-600">Cut</span>
        </button>

        {/* Desktop navigation */}
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-7">
          {NAV_ITEMS.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectView(item.id)}
                className={`relative text-sm font-medium py-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600 ${
                  isActive ? item.activeTextClass : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.label}
                {isActive && (
                  <motion.span
                    layoutId="header-active-underline"
                    transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                    className={`absolute left-0 right-0 -bottom-[1px] h-[2.5px] rounded-full ${item.accentClass}`}
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          <PWAInstallButton />

          {authUser ? (
            <div ref={menuRef} className="relative">
              <button
                type="button"
                onClick={() => setMenuOpen((o) => !o)}
                aria-expanded={menuOpen}
                aria-label="Google account menu"
                className="inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1 bg-white hover:bg-slate-50 active:scale-[0.97] border border-slate-200 rounded-lg transition-all cursor-pointer"
              >
                {authUser.photoURL ? (
                  <img
                    src={authUser.photoURL}
                    alt={firstName}
                    referrerPolicy="no-referrer"
                    className="w-6 h-6 rounded-full object-cover shrink-0"
                  />
                ) : (
                  <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                    {firstName.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="hidden sm:inline text-xs font-medium text-slate-800 max-w-[96px] truncate">
                  {firstName}
                </span>
              </button>

              <AnimatePresence>
                {menuOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.97 }}
                    transition={{ duration: 0.14 }}
                    className="absolute right-0 mt-2 w-60 bg-white border border-slate-200 rounded-xl shadow-lg p-3 space-y-2.5 z-40"
                  >
                    <div className="pb-2 border-b border-slate-100">
                      <p className="text-xs font-semibold text-slate-950 truncate">
                        {authUser.displayName || firstName}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {authUser.email}
                      </p>
                      <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 mt-1.5">
                        <Cloud className="w-3.5 h-3.5" />
                        Cloud records synced
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onSignOut();
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign out
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ) : (
            <button
              type="button"
              disabled={signingIn}
              onClick={onSignIn}
              className="inline-flex items-center justify-center gap-2 px-2.5 sm:px-3 py-1.5 sm:py-2 bg-white hover:bg-slate-50 active:scale-[0.97] disabled:opacity-60 text-slate-800 border border-slate-300 rounded-lg text-xs font-medium shadow-2xs transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              {signingIn ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              ) : (
                <svg
                  version="1.1"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 48 48"
                  className="w-3.5 h-3.5 shrink-0 block"
                  aria-hidden="true"
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
              )}
              <span className="hidden sm:inline">Sign in with Google</span>
              <span className="sm:hidden">Sign in</span>
            </button>
          )}

          <button
            type="button"
            onClick={onNewVideo}
            className="px-3 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-medium text-white bg-slate-950 hover:bg-blue-600 active:scale-[0.97] rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            New Video
          </button>
        </div>
      </div>

      {/* Mobile full-width 4-tab navigation strip */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden grid grid-cols-4 border-t border-slate-100 bg-white/95 px-2"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              className={`relative py-2.5 text-center text-xs font-medium transition-colors whitespace-nowrap cursor-pointer active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                isActive ? item.activeTextClass : 'text-slate-500 active:text-slate-900'
              }`}
            >
              {item.mobileLabel}
              {isActive && (
                <motion.span
                  layoutId="header-active-underline-mobile"
                  transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                  className={`absolute left-3 right-3 bottom-0 h-[2.5px] rounded-full ${item.accentClass}`}
                />
              )}
            </button>
          );
        })}
      </nav>
    </header>
  );
};
