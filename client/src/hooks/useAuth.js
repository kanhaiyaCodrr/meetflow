import { useContext } from 'react';

import { AuthContext } from '../context/authSession';

/**
 * Lives apart from the context module so both files export exactly one kind of
 * thing (a component / a hook), which is what keeps React Fast Refresh able to
 * swap the provider without a full reload during development.
 */
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}
