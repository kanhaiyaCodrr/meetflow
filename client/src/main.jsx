import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import { AppRoutes } from './routes/AppRoutes';
import { AuthProvider } from './context/AuthContext';
import './index.css';

const container = document.getElementById('root');

if (!container) {
  throw new Error('Missing #root element — index.html and main.jsx are out of sync.');
}

createRoot(container).render(
  <StrictMode>
    <BrowserRouter>
      {/* Above the router, not inside it: session restore must start before any
          route decides whether the visitor is allowed here. */}
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>
);
