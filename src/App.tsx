import { lazy, Suspense, useEffect, useState } from 'react';
import { createHashRouter, Navigate, RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { useAuth } from '@/hooks/useAuth';
import { LoginScreen } from '@/features/auth/LoginScreen';
import { Shell } from '@/components/Shell';
import { RouteErrorBoundary } from '@/components/RouteErrorBoundary';
import { Toaster } from '@/components/ui/Toast';

// Hash router, not browser router: GitHub Pages has no rewrites and a refresh
// on /graph would 404 (memory/ARCHITECTURE.md §1).
//
// Every route past the shell is lazy — the initial chunk carries auth and the
// Command Center only (ADR 0001 §6).
const CommandCenter = lazy(() => import('@/routes/CommandCenter'));
const Morning = lazy(() => import('@/routes/Morning'));
const Library = lazy(() => import('@/routes/Library'));
const Inbox = lazy(() => import('@/routes/Inbox'));
const Focus = lazy(() => import('@/routes/Focus'));
const Graph = lazy(() => import('@/routes/Graph'));
const Garden = lazy(() => import('@/routes/Garden'));
const Professors = lazy(() => import('@/routes/focus/Professors'));
const Applications = lazy(() => import('@/routes/focus/Applications'));
const Reading = lazy(() => import('@/routes/focus/Reading'));
const Week = lazy(() => import('@/routes/focus/Week'));
const Timeline = lazy(() => import('@/routes/Timeline'));
const Calendar = lazy(() => import('@/routes/Calendar'));
const Agents = lazy(() => import('@/routes/Agents'));
const Review = lazy(() => import('@/routes/Review'));
const Area = lazy(() => import('@/routes/Area'));
const Shared = lazy(() => import('@/routes/Shared'));

const newQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        // Firestore listeners are the source of freshness; refetching on focus
        // would fight them and burn reads.
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        staleTime: Infinity,
        retry: 1,
      },
    },
  });

const routeError = <RouteErrorBoundary />;

const router = createHashRouter([
  {
    path: '/',
    element: <Shell />,
    errorElement: routeError,
    children: [
      { index: true, element: <CommandCenter />, errorElement: routeError },
      { path: 'morning', element: <Morning />, errorElement: routeError },
      { path: 'library', element: <Library />, errorElement: routeError },
      { path: 'inbox', element: <Inbox />, errorElement: routeError },
      { path: 'graph', element: <Graph />, errorElement: routeError },
      { path: 'garden', element: <Garden />, errorElement: routeError },
      { path: 'focus', element: <Focus />, errorElement: routeError },
      { path: 'focus/professors', element: <Professors />, errorElement: routeError },
      { path: 'focus/applications', element: <Applications />, errorElement: routeError },
      { path: 'focus/reading', element: <Reading />, errorElement: routeError },
      { path: 'focus/week', element: <Week />, errorElement: routeError },
      { path: 'timeline', element: <Timeline />, errorElement: routeError },
      { path: 'calendar', element: <Calendar />, errorElement: routeError },
      { path: 'agents', element: <Agents />, errorElement: routeError },
      { path: 'review', element: <Review />, errorElement: routeError },
      { path: 'shared', element: <Shared />, errorElement: routeError },
      { path: 'area/:id', element: <Area />, errorElement: routeError },
      { path: '*', element: <Navigate to="/" replace />, errorElement: routeError },
    ],
  },
]);

export function App() {
  const auth = useAuth();

  // No full-page spinner, ever (DESIGN.md §7). The session resolves from disk
  // in a frame or two; a blank void is quieter than a flash of login.
  if (auth.status === 'loading') return <div className="min-h-dvh bg-void" />;
  if (auth.status === 'signed-out') return <LoginScreen />;

  // Keyed on the account: every query key is account-relative, so a second
  // account signing in on this device must start from an empty cache.
  return <Session key={auth.user.uid} />;
}

function Session() {
  const [queryClient] = useState(newQueryClient);

  useEffect(
    () => () => {
      queryClient.clear();
    },
    [queryClient],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={<div className="min-h-dvh bg-void" />}>
        <RouterProvider router={router} />
      </Suspense>
      <Toaster />
    </QueryClientProvider>
  );
}
