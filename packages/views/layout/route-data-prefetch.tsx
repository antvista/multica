"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  agentActivity30dOptions,
  agentRunCounts30dOptions,
  agentTaskSnapshotOptions,
} from "@multica/core/agents/queries";
import { autopilotListOptions } from "@multica/core/autopilots/queries";
import { chatSessionsOptions } from "@multica/core/chat/queries";
import { inboxListOptions } from "@multica/core/inbox/queries";
import { useWorkspacePaths } from "@multica/core/paths";
import { pinListOptions } from "@multica/core/pins/queries";
import { projectListOptions } from "@multica/core/projects/queries";
import { runtimeProfileListOptions } from "@multica/core/runtimes";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import {
  agentListOptions,
  memberListOptions,
  skillListOptions,
  squadListOptions,
} from "@multica/core/workspace/queries";
import { RouteDataPrefetchProvider, RouteNavigationPrepareProvider } from "../navigation/route-data-prefetch";
import { useReportNavigating, useNavigationIntent } from "../navigation/context";

type WarmRoute = (qc: QueryClient, wsId: string, userId: string | null) => Promise<unknown>;

// Each entry warms what its page holds its first paint on — the list behind
// the skeleton plus the queries its default sort or columns gate on (Agents'
// lastActive sort waits on activity + run counts). An entry that drifts from
// its page just prefetches the wrong keys, so keep them in step.
// prefetchQuery honours each query's staleTime, so a warm cache costs nothing.
const ROUTES = {
  agents: (qc, wsId) => Promise.all([
    qc.prefetchQuery(agentListOptions(wsId)),
    qc.prefetchQuery(runtimeListOptions(wsId)),
    qc.prefetchQuery(memberListOptions(wsId)),
    qc.prefetchQuery(agentRunCounts30dOptions(wsId)),
    qc.prefetchQuery(agentActivity30dOptions(wsId)),
    qc.prefetchQuery(agentTaskSnapshotOptions(wsId)),
  ]),
  skills: (qc, wsId) => Promise.all([
    qc.prefetchQuery(skillListOptions(wsId)),
    qc.prefetchQuery(agentListOptions(wsId)),
    qc.prefetchQuery(memberListOptions(wsId)),
    qc.prefetchQuery(runtimeListOptions(wsId)),
  ]),
  squads: (qc, wsId) => Promise.all([
    qc.prefetchQuery(squadListOptions(wsId)),
    qc.prefetchQuery(agentListOptions(wsId)),
    qc.prefetchQuery(memberListOptions(wsId)),
  ]),
  autopilots: (qc, wsId) => qc.prefetchQuery(autopilotListOptions(wsId)),
  projects: (qc, wsId, userId) => Promise.all([
    qc.prefetchQuery(projectListOptions(wsId)),
    qc.prefetchQuery(memberListOptions(wsId)),
    ...(userId ? [qc.prefetchQuery(pinListOptions(wsId, userId))] : []),
  ]),
  runtimes: (qc, wsId) => Promise.all([
    qc.prefetchQuery(runtimeListOptions(wsId)),
    qc.prefetchQuery(runtimeProfileListOptions(wsId)),
    qc.prefetchQuery(agentListOptions(wsId)),
    qc.prefetchQuery(chatSessionsOptions(wsId)),
    qc.prefetchQuery(memberListOptions(wsId)),
  ]),
  inbox: (qc, wsId) => qc.prefetchQuery(inboxListOptions(wsId)),
} satisfies Record<string, WarmRoute>;

type RouteKey = keyof typeof ROUTES;

// Small, workspace-scoped lists worth fetching before anyone asks, so the
// first visit to each is already warm. Unobserved queries are collected after
// their gcTime; hover/focus prefetch covers visits after that.
const WARM_ON_IDLE: RouteKey[] = [
  "agents",
  "skills",
  "squads",
  "autopilots",
  "projects",
];

/**
 * Feeds `AppLink`'s hover/focus prefetch with the destination page's data and
 * warms the common list pages once the workspace is idle. Mount inside the
 * workspace shell, around the navigation that should benefit.
 */
export function RouteDataPrefetch({
  wsId,
  userId,
  children,
}: {
  wsId: string | undefined;
  userId: string | null;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const p = useWorkspacePaths();
  const generation=useRef(0);
  const [preparing,setPreparing]=useState(false);
  useReportNavigating(preparing);
  const invalidate=useCallback(()=>{generation.current++;setPreparing(false)},[]);
  useNavigationIntent(invalidate);
  useEffect(()=>{const counter=generation;counter.current++;setPreparing(false);return()=>{counter.current++}},[wsId,userId]);

  const routeByHref = useMemo(
    () =>
      new Map<string, WarmRoute>(
        (Object.keys(ROUTES) as RouteKey[]).map((key) => [p[key](), ROUTES[key]]),
      ),
    [p],
  );

  const prepare=useCallback((href:string,commit:()=>void)=>{
    const current=++generation.current;
    const path=href.split(/[?#]/)[0]??href;
    const warm=routeByHref.get(path);
    if(!wsId||!warm){setPreparing(false);return false}
    setPreparing(true);
    let timer:ReturnType<typeof setTimeout>;
    const limit=new Promise<void>(resolve=>{timer=setTimeout(resolve,8000)});
    void Promise.race([warm(qc,wsId,userId),limit]).catch(()=>undefined).then(()=>{
      clearTimeout(timer);if(generation.current!==current)return;
      setPreparing(false);commit();
    });
    return true;
  },[qc,routeByHref,wsId,userId]);

  const prefetch = useCallback(
    (href: string) => {
      if (!wsId) return;
      const path = href.split(/[?#]/)[0] ?? href;
      routeByHref.get(path)?.(qc, wsId, userId);
    },
    [qc, routeByHref, wsId, userId],
  );

  useEffect(() => {
    if (!wsId) return;
    const warm = () => {
      for (const key of WARM_ON_IDLE) ROUTES[key](qc, wsId, userId);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(warm, 1500);
    return () => window.clearTimeout(timer);
  }, [qc, wsId, userId]);

  return (
    <RouteDataPrefetchProvider value={prefetch}>
      <RouteNavigationPrepareProvider value={prepare}>{children}</RouteNavigationPrepareProvider>
    </RouteDataPrefetchProvider>
  );
}
