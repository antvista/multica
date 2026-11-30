"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import type { AgentRuntime } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Loader2, RefreshCw, Search } from "@multica/ui/icons";
import { useT } from "../../i18n";

export function RuntimeDiscoveryActions({ runtimes }: { runtimes?: AgentRuntime[] }) {
  const { t } = useT("runtimes");
  const wsId = useWorkspaceId();
  const owner = useAuthStore((state) => state.user?.id);
  const query = useQuery(runtimeListOptions(wsId));
  const [selected, setSelected] = useState("");
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [refreshing,setRefreshing]=useState(false);
  const [refreshed,setRefreshed]=useState<{time:string;count:number}|null>(null);
  const qc=useQueryClient();
  const refreshGeneration=useRef(0);
  useEffect(()=>{refreshGeneration.current++;setRefreshed(null);setRefreshFailed(false);setRefreshing(false);},[wsId,owner]);
  const machines = new Map<string, AgentRuntime>();
  for (const runtime of runtimes ?? query.data ?? []) {
    if (!owner || !wsId || runtime.workspace_id !== wsId || runtime.owner_id !== owner || runtime.runtime_mode !== "local" || !runtime.daemon_id || runtime.provider === "qoder_cloud") continue;
    if (!machines.has(runtime.daemon_id)) machines.set(runtime.daemon_id, runtime);
  }
  const candidates = [...machines.values()];
  const target = candidates.find((runtime) => runtime.id === selected) ?? candidates[0];
  const scan = useMutation({
    mutationFn: (request: { runtimeId: string; workspaceId: string; ownerId: string }) => api.scanRuntime(request.runtimeId, request.workspaceId),
    retry: false,
    onSuccess:(_data,request)=>{void qc.invalidateQueries({queryKey:runtimeListOptions(request.workspaceId).queryKey,exact:true});},
  });
  const { reset: resetScan } = scan;
  const targetId = target?.id;
  useEffect(() => { resetScan(); }, [wsId, owner, targetId, resetScan]);
  const currentScan = !!target && scan.variables?.runtimeId === target.id && scan.variables?.workspaceId === wsId && scan.variables?.ownerId === owner;
  const scanning = currentScan && scan.isPending;
  const errorCode=scan.error&&typeof scan.error==="object"&&"body" in scan.error&&scan.error.body&&typeof scan.error.body==="object"&&"code" in scan.error.body?scan.error.body.code:undefined;
  const scanError=errorCode==="runtime_scan_unsupported"?t(($)=>$.discovery.unsupported):errorCode==="runtime_scan_busy"?t(($)=>$.discovery.busy):errorCode==="runtime_scan_timeout"?t(($)=>$.discovery.timeout):errorCode==="runtime_scan_unavailable"?t(($)=>$.discovery.unavailable):t(($)=>$.discovery.failed);
  const refresh = async () => {
    const generation=++refreshGeneration.current;
    setRefreshFailed(false);setRefreshed(null);setRefreshing(true);
    const previous=new Map((query.data??[]).map(item=>[item.id,item.status]));
    try{
     const result = await query.refetch();if(generation!==refreshGeneration.current)return;setRefreshFailed(result.isError);
     if(!result.isError){const next=new Map((result.data??[]).map(item=>[item.id,item.status]));const changed=new Set([...previous.keys(),...next.keys()].filter(id=>previous.get(id)!==next.get(id)));setRefreshed({time:new Date().toLocaleTimeString(),count:changed.size});}
    }finally{if(generation===refreshGeneration.current)setRefreshing(false);}
  };
  return (
    <div data-material-part="panel" className="flex max-w-full flex-col gap-3 rounded-xl border border-surface-border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={refreshing || query.isFetching || scan.isPending} onClick={() => void refresh()}>
          <RefreshCw aria-hidden="true" className={query.isFetching ? "size-3.5 animate-spin" : "size-3.5"} />
          {refreshing?t(($)=>$.discovery.refreshing):t(($) => $.discovery.refresh)}
        </Button>
        {candidates.length > 1 && <select aria-label={t(($) => $.discovery.machine)} className="h-8 max-w-56 rounded-md border bg-background px-2 text-body" value={target?.id ?? ""} disabled={scan.isPending} onChange={(event) => { setSelected(event.target.value); scan.reset(); }}>
          {candidates.map((runtime) => <option key={runtime.id} value={runtime.id}>{runtime.name}</option>)}
        </select>}
        <Button type="button" variant="outline" size="sm" disabled={!target || scanning || query.isFetching} onClick={() => { if (target && owner) scan.mutate({ runtimeId: target.id, workspaceId: wsId, ownerId: owner }); }} title={t(($) => $.discovery.hint)}>
          {scanning ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : <Search aria-hidden="true" className="size-3.5" />}
          {scanning ? t(($) => $.discovery.scanning) : t(($) => $.discovery.scan)}
        </Button>
      </div>
      <p className="max-w-xl text-caption text-muted-foreground">{t(($) => $.discovery.hint)}</p>
      {refreshFailed && <p role="alert" className="max-w-xl text-caption text-destructive">{t(($) => $.discovery.refresh_failed)}</p>}
      {refreshed&&!refreshFailed&&<p role="status" className="text-caption text-muted-foreground">{refreshed.count?t(($)=>$.discovery.changed,{count:refreshed.count,time:refreshed.time}):t(($)=>$.discovery.unchanged,{time:refreshed.time})}</p>}
      {currentScan && scan.isError && <p role="alert" className="rounded-md border border-destructive/25 bg-destructive/5 p-3 text-caption text-destructive">{scanError}</p>}
      {currentScan && scan.isSuccess && <p role="status" className="max-w-xl text-caption">{t(($) => $.discovery.result, { count: scan.data.providers.length, providers: scan.data.providers.join(", ") || "—" })}</p>}
    </div>
  );
}
