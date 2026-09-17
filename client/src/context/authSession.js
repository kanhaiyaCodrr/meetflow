import { createContext } from 'react';

/**
 * The raw context object, kept in a module with no component in it so the
 * provider (AuthContext.jsx) and the consumer hook (hooks/useAuth.js) can both
 * import it without either file exporting a mix of components and values.
 */
export const AuthContext = createContext(null);
