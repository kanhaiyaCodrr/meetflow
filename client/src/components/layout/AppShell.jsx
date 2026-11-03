import { Icon } from '../ui/Icon';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useState } from 'react';

import { cn } from '../../utils/cn';
import { useAuth } from '../../hooks/useAuth';
import { Button } from '../ui/Button';
import { initialsFromName } from '../../utils/displayName';

const NAV = [
  { to: '/', label: 'MeetFlow', end: true },
];

/** App-wide chrome: header, main slot, footer. */
export function AppShell({ children }) {
  const location = useLocation();
  const isRoom = location.pathname.includes('/room');

  if (isRoom) {
    return (
      <div className="flex h-screen w-screen overflow-hidden bg-canvas text-ink">
        <main id="main" className="h-full w-full flex flex-col overflow-hidden">
          {children}
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <Header />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 pb-20 pt-8 sm:px-6 lg:px-8">
        {children}
      </main>
      <Footer />
    </div>
  );
}

function Header() {
  const { isAuthenticated: authed, user } = useAuth();

  return (
    <header className="sticky top-0 z-30 border-b border-border-subtle bg-canvas/85 backdrop-blur-md">
      {/*
       * `min-w-0` on the row and on the right-hand cluster is what lets the name
       * truncate instead of pushing the header wider than the viewport, and the two
       * clusters below appear at `lg` rather than `sm` because measured on a 768px
       * screen the logo, three nav links, the connection pill, the avatar and a
       * labelled button needed 815px: the header was the one thing on the room page
       * that overflowed. In between, the second row further down already carries the
       * links, which is what it does on a phone.
       */}
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-4 px-4 sm:px-6 lg:px-8">
        <NavLink to="/" className="flex items-center gap-2.5 rounded-md" aria-label="MeetFlow home">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent-soft text-accent ring-1 ring-accent/30">
            <Icon name="logo" size={20} />
          </span>
          <span className="text-[17px] font-semibold tracking-tight text-ink">
            Our<span className="text-accent">Talk</span>
          </span>
        </NavLink>

        <nav aria-label="Primary" className="ml-4 hidden min-w-0 items-center gap-1 lg:flex">
          {[...NAV, ...(authed ? [{ to: '/dashboard', label: 'Dashboard' }] : [])].map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                cn(
                  'rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
                  isActive ? 'bg-surface-raised text-ink' : 'text-ink-muted hover:text-ink'
                )
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-2">
          {authed ? <AccountChip name={user?.name} /> : <SignInLinks />}
        </div>
      </div>

      {/* Mobile nav: a second row beats a hamburger for two links. */}
      <nav aria-label="Primary mobile" className="flex gap-1 border-t border-border-subtle px-3 py-2 lg:hidden">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              cn(
                'flex-1 rounded-lg px-3 py-1.5 text-center text-sm font-medium',
                isActive ? 'bg-surface-raised text-ink' : 'text-ink-muted'
              )
            }
          >
            {item.label}
          </NavLink>
        ))}
      </nav>
    </header>
  );
}

/**
 * Sign-out lives in the chrome rather than only on the dashboard, because the
 * moment someone wants it is usually "this shared laptop, right now".
 */
function AccountChip({ name }) {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  async function handleSignOut() {
    setBusy(true);
    try {
      await signOut();
      navigate('/', { replace: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-1.5">
      <Link
        to="/dashboard"
        title={name ?? 'Your account'}
        className="hidden items-center gap-2 rounded-full border border-border-subtle bg-surface py-1 pl-1 pr-3 text-xs font-medium text-ink transition-colors hover:border-border-strong lg:flex"
      >
        <span className="grid h-6 w-6 place-items-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">
          {initialsFromName(name)}
        </span>
        <span className="max-w-[10ch] truncate">{name}</span>
      </Link>
      <Button variant="ghost" size="sm" icon="logout" onClick={handleSignOut} loading={busy} aria-label="Sign out">
        <span className="hidden lg:inline">Sign out</span>
      </Button>
    </div>
  );
}

function SignInLinks() {
  return (
    <>
      <Button as={Link} to="/login" variant="ghost" size="sm">
        Sign in
      </Button>
      <Button as={Link} to="/register" variant="secondary" size="sm" className="hidden lg:inline-flex">
        Create account
      </Button>
    </>
  );
}

/** The footer states what this build *is*, so it cannot drift behind the roadmap. */
function year() {
  return new Date().getFullYear();
}

function Footer() {
  return (
    <footer className="border-t border-border-subtle py-6">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-1 px-4 text-xs text-ink-faint sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <p>MeetFlow — Secure video meetings for everyone.</p>
        <p>© {year()} MeetFlow. All rights reserved.</p>
      </div>
    </footer>
  );
}
