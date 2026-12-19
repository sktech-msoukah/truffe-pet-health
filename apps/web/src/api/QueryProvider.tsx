import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useState, type ReactElement, type ReactNode } from 'react';
import { createQueryClient } from './queries.ts';

export interface QueryProviderProps {
  children: ReactNode;
  /** Tests inject their own client. */
  client?: QueryClient;
}

/** TanStack Query provider with the app defaults [D13]. */
export function QueryProvider({ children, client }: QueryProviderProps): ReactElement {
  const [queryClient] = useState<QueryClient>(() => client ?? createQueryClient());
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
