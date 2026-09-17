import { Navigate, Route, Routes } from 'react-router-dom';

import { AppShell } from '../components/layout/AppShell';
import { HomePage } from '../pages/HomePage';
import { DiagnosticsPage } from '../pages/DiagnosticsPage';
import { MeetingLobbyPage } from '../pages/MeetingLobbyPage';
import { MeetingRoomPage } from '../pages/MeetingRoomPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { DashboardPage } from '../pages/DashboardPage';
import { LoginPage } from '../pages/auth/LoginPage';
import { RegisterPage } from '../pages/auth/RegisterPage';
import { GuestRoute, ProtectedRoute } from './ProtectedRoute';

/**
 * Route table.
 *
 * Meeting URLs resolve to real data; nothing here fakes a call.
 *
 * `/dashboard` is wrapped in ProtectedRoute: that gate is the point of this
 * phase, so it is exercised by the app itself rather than only by tests.
 */
export function AppRoutes() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<HomePage />} />
        {import.meta.env.DEV ? <Route path="/diagnostics" element={<DiagnosticsPage />} /> : null}

        {/* Phase 2 — authentication */}
        <Route
          path="/login"
          element={
            <GuestRoute>
              <LoginPage />
            </GuestRoute>
          }
        />
        <Route
          path="/register"
          element={
            <GuestRoute>
              <RegisterPage />
            </GuestRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <DashboardPage />
            </ProtectedRoute>
          }
        />

        {/* Meetings. `/meet/new` used to be a placeholder; the real creation flow
            lives on the dashboard, so the typed URL lands there instead of on a
            dead end. `/meet/:code` is the pre-join lobby — it resolves the code,
            checks the camera and microphone and collects the display name. The room
            it hands off to is a staging screen until two-way media exists. */}
        <Route path="/meet/new" element={<Navigate to="/dashboard" replace />} />
        <Route
          path="/meet/:code"
          element={
            <ProtectedRoute>
              <MeetingLobbyPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/meet/:code/room"
          element={
            <ProtectedRoute>
              <MeetingRoomPage />
            </ProtectedRoute>
          }
        />

        {/* Pre-Phase-2 alias kept so old bookmarks still land somewhere sane. */}
        <Route path="/signin" element={<Navigate to="/login" replace />} />
        <Route path="/index.html" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AppShell>
  );
}
