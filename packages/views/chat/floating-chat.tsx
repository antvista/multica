"use client";

import { lazy, useState } from "react";
import { LazyContentBoundary } from "../common/lazy-content-boundary";
import { useChatStore } from "@multica/core/chat";
import { useWorkspacePaths } from "@multica/core/paths";
import { useNavigation } from "../navigation";
import { ChatFab } from "./components/chat-fab";
import { LoadingIndicator } from "../common/loading-indicator";
import { isFloatingChatRouteSuppressed } from "./floating-chat-visibility";

const ChatWindow = lazy(() => import("./components/chat-window").then((m) => ({ default: m.ChatWindow })));

/**
 * Mount point for the floating chat overlay (FAB + window). Rendered once in
 * each app shell's dashboard layout; owns the two gates that decide whether the
 * overlay exists at all:
 *
 *  1. The Settings → Chat preference (`floatingChatEnabled`). When a user turns
 *     the floating window off, Chat lives only in its dedicated tab.
 *  2. The Chat tab route itself. On `/:slug/chat` the full-page surface already
 *     owns the conversation, so a floating copy of the same `activeSessionId`
 *     would be pure duplication — hide it there.
 */
export function FloatingChat() {
  const enabled = useChatStore((s) => s.floatingChatEnabled);
  const isOpen = useChatStore((s) => s.isOpen);
  const { pathname } = useNavigation();
  const wsPaths = useWorkspacePaths();
  const visible = enabled && !isFloatingChatRouteSuppressed(pathname, wsPaths.chat());
  const [hasOpened, setHasOpened] = useState(false);

  // After first use, retain the composer on close to preserve its live draft.
  if (visible && isOpen && !hasOpened) setHasOpened(true);
  if (!visible) return null;

  return (
    <>
      {hasOpened && (
        <LazyContentBoundary
          visible={isOpen}
          onClose={() => { if (useChatStore.getState().isOpen) useChatStore.getState().toggle(); }}
          fallback={isOpen ? <div className="absolute bottom-6 right-6 z-50 rounded-lg bg-popover shadow-lg"><LoadingIndicator /></div> : null}
        >
          <ChatWindow />
        </LazyContentBoundary>
      )}
      <ChatFab />
    </>
  );
}
