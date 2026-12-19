import { type ReactElement } from 'react';
import { Navigate } from 'react-router';

/**
 * `/auth/callback` [PLT-03] (plan D14): kept for old links, unused by the SRP flow. It
 * redirects to `/`.
 */
export function AuthCallback(): ReactElement {
  return <Navigate to="/" replace />;
}
