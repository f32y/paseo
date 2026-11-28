import { useCallback, useMemo, useRef, useState } from "react";
import { getOpenAgentTabLabel } from "@getpaseo/protocol/agent-labels";
import type { ListTerminalsResponse } from "@getpaseo/protocol/messages";
import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { removeResidentBrowserWebview } from "@/desktop/browser/resident-webviews";
import { useBrowserStore } from "@/desktop/browser/store";
import { getDesktopHost } from "@/desktop/host";
import { useArchiveAgent } from "@/hooks/use-archive-agent";
import { getPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { buildTerminalsQueryKey } from "@/screens/workspace/terminals/state";
import { useWorkspaceTabRename } from "@/screens/workspace/use-workspace-tab-rename";
import {
  buildBulkCloseConfirmationMessage,
  classifyBulkClosableTabs,
  closeBulkWorkspaceTabs,
  type BulkCloseConfirmationLabels,
} from "@/screens/workspace/workspace-bulk-close";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  navigateToWorkspace,
  useActiveWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { FOCUSED_PANE_PLACEMENT, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { resolveCloseAgentTabPolicy } from "@/subagents";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { getOrCreateClientId } from "@/utils/client-id";
import { confirmDialog } from "@/utils/confirm-dialog";
import { buildProviderCommand } from "@/utils/provider-command-templates";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { revealWorkspaceTab } from "@/workspace-tabs/navigation";
import type { SidebarWorkspaceVerticalTabItem } from "./vertical-tabs";

const EMPTY_CLOSING_SET = new Set<string>();

export function openNewWorkspaceTabFromSidebar(input: {
  serverId: string;
  workspaceId: string;
  workspaceKey: string;
  onBeforeNavigate?: () => void;
}): void {
  const { serverId, workspaceId, workspaceKey, onBeforeNavigate } = input;
  if (!serverId || !workspaceId || !workspaceKey) return;
  onBeforeNavigate?.();
  const layoutStore = useWorkspaceLayoutStore.getState();
  const tabId = layoutStore.openTab({
    workspaceKey,
    target: { kind: "new_tab" },
    intent: "new",
    placement: FOCUSED_PANE_PLACEMENT,
  });
  revealWorkspaceTab(workspaceKey, tabId);
  navigateToWorkspace({ serverId, workspaceId });
}

export function useSidebarWorkspaceTabActions(input: {
  serverId: string;
  workspaceId: string;
  workspaceKey: string;
  workspaceDirectory: string | null;
  items: readonly SidebarWorkspaceVerticalTabItem[];
  onBeforeNavigate?: () => void;
}) {
  const { serverId, workspaceId, workspaceKey, workspaceDirectory, items, onBeforeNavigate } =
    input;
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { archiveAgent } = useArchiveAgent();
  const activeWorkspace = useActiveWorkspaceSelection();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);

  const pendingCloseRef = useRef(new Set<string>());
  const [closingTabIds, setClosingTabIds] = useState<Set<string>>(EMPTY_CLOSING_SET);

  const runSerializedClose = useCallback(async (tabId: string, action: () => Promise<void>) => {
    const normalized = tabId.trim();
    if (!normalized || pendingCloseRef.current.has(normalized)) return;
    pendingCloseRef.current.add(normalized);
    setClosingTabIds(new Set(pendingCloseRef.current));
    try {
      await action();
    } finally {
      pendingCloseRef.current.delete(normalized);
      setClosingTabIds(
        pendingCloseRef.current.size > 0 ? new Set(pendingCloseRef.current) : EMPTY_CLOSING_SET,
      );
    }
  }, []);

  const terminalsQueryKey = useMemo(
    () => buildTerminalsQueryKey(serverId, workspaceDirectory, workspaceId || null),
    [serverId, workspaceDirectory, workspaceId],
  );
  const terminalsData =
    queryClient.getQueryData<ListTerminalsResponse["payload"]>(terminalsQueryKey);

  const rename = useWorkspaceTabRename({
    client,
    normalizedServerId: serverId,
    queryClient,
    terminalsData,
    terminalsQueryKey,
  });

  const tabs = useMemo(() => items.map((item) => item.descriptor), [items]);
  const tabsById = useMemo(
    () => new Map(tabs.map((descriptor) => [descriptor.tabId, descriptor])),
    [tabs],
  );

  const closeWorkspaceTabWithCleanup = useCallback(
    (cleanupInput: { tabId: string; target?: WorkspaceTabTarget | null }) => {
      const normalizedTabId = cleanupInput.tabId.trim();
      if (!normalizedTabId || !workspaceKey) return;
      const store = useWorkspaceLayoutStore.getState();
      if (cleanupInput.target?.kind === "agent") {
        store.unpinAgent(workspaceKey, cleanupInput.target.agentId);
        store.hideAgent(workspaceKey, cleanupInput.target.agentId);
      }
      if (cleanupInput.target?.kind === "browser") {
        const { browserId } = cleanupInput.target;
        useBrowserStore.getState().removeBrowser(browserId);
        removeResidentBrowserWebview(browserId);
        void getDesktopHost()?.browser?.unregisterWorkspaceBrowser?.(browserId);
      }
      store.closeTab(workspaceKey, normalizedTabId);
    },
    [workspaceKey],
  );

  const confirmDiscardModifiedTab = useCallback(
    async (tabId: string): Promise<boolean> => {
      const attributes = getPanelInstanceAttributes({
        serverId,
        workspaceId,
        tabId,
      });
      if (!attributes.modified) return true;
      const resumePendingSave = attributes.suspendPendingSave?.();
      const confirmed = await confirmDialog({
        title: t("workspace.tabs.confirmations.unsavedTitle"),
        message: t("workspace.tabs.confirmations.unsavedMessage"),
        confirmLabel: t("workspace.tabs.confirmations.closeWithoutSaving"),
        cancelLabel: t("workspace.tabs.confirmations.cancel"),
        destructive: true,
      });
      if (!confirmed) resumePendingSave?.();
      return confirmed;
    },
    [serverId, t, workspaceId],
  );

  const handleCloseTerminalTab = useCallback(
    async (tabId: string, terminalId: string) => {
      await runSerializedClose(tabId, async () => {
        const confirmed = await confirmDialog({
          title: t("workspace.tabs.confirmations.closeTerminalTitle"),
          message: t("workspace.tabs.confirmations.closeTerminalMessage"),
          confirmLabel: t("workspace.tabs.confirmations.close"),
          cancelLabel: t("workspace.tabs.confirmations.cancel"),
          destructive: true,
        });
        if (!confirmed) return;

        closeWorkspaceTabWithCleanup({
          tabId,
          target: { kind: "terminal", terminalId },
        });
        const sessionClient = useSessionStore.getState().sessions[serverId]?.client;
        if (sessionClient) {
          void sessionClient
            .killTerminal(terminalId)
            .catch(() => undefined)
            .finally(() => {
              void queryClient.invalidateQueries({ queryKey: terminalsQueryKey });
            });
        }
      });
    },
    [closeWorkspaceTabWithCleanup, queryClient, runSerializedClose, serverId, t, terminalsQueryKey],
  );

  const handleCloseAgentTab = useCallback(
    async (tabId: string, agentId: string) => {
      await runSerializedClose(tabId, async () => {
        if (!serverId) return;
        const agent = useSessionStore.getState().sessions[serverId]?.agents?.get(agentId) ?? null;
        let closePolicy = resolveCloseAgentTabPolicy(agent);
        const isRunning = agent?.status === "running";

        if (isRunning && closePolicy.kind === "archive-on-close") {
          const confirmed = await confirmDialog({
            title: t("workspace.tabs.confirmations.archiveRunningAgentTitle"),
            message: t("workspace.tabs.confirmations.archiveRunningAgentMessage"),
            confirmLabel: t("workspace.tabs.confirmations.archive"),
            cancelLabel: t("workspace.tabs.confirmations.cancel"),
            destructive: true,
          });
          if (!confirmed) return;
        }

        if (closePolicy.kind === "layout-only") {
          const sessionClient = useSessionStore.getState().sessions[serverId]?.client;
          if (!sessionClient) {
            toast.error(t("common.errors.daemonClientUnavailable"));
            return;
          }
          try {
            const clientId = await getOrCreateClientId();
            await sessionClient.updateAgent(agentId, {
              labels: { [getOpenAgentTabLabel(clientId)]: "false" },
            });
            const latestAgent =
              useSessionStore.getState().sessions[serverId]?.agents?.get(agentId) ?? null;
            closePolicy = resolveCloseAgentTabPolicy(latestAgent);
          } catch (error) {
            console.error("[SidebarVerticalTabs] Failed to close subagent tab", { error, agentId });
            toast.error(t("workspace.tabs.toasts.failedToCloseAgent"));
            return;
          }
        }

        closeWorkspaceTabWithCleanup({
          tabId,
          target: { kind: "agent", agentId },
        });

        if (closePolicy.kind === "layout-only") return;
        void archiveAgent({ serverId, agentId }).catch(() => {});
      });
    },
    [archiveAgent, closeWorkspaceTabWithCleanup, runSerializedClose, serverId, t, toast],
  );

  const handleCloseTab = useCallback(
    async (tabId: string) => {
      const tab = tabsById.get(tabId);
      if (!tab) return;
      if (!(await confirmDiscardModifiedTab(tabId))) return;
      if (tab.target.kind === "terminal") {
        await handleCloseTerminalTab(tabId, tab.target.terminalId);
        return;
      }
      if (tab.target.kind === "agent") {
        await handleCloseAgentTab(tabId, tab.target.agentId);
        return;
      }
      closeWorkspaceTabWithCleanup({ tabId, target: tab.target });
    },
    [
      closeWorkspaceTabWithCleanup,
      confirmDiscardModifiedTab,
      handleCloseAgentTab,
      handleCloseTerminalTab,
      tabsById,
    ],
  );

  const bulkCloseConfirmationLabels = useMemo<BulkCloseConfirmationLabels>(
    () => ({
      all: ({ agents, terminals: terminalCount, tabs: tabCount }) =>
        t("workspace.tabs.confirmations.bulk.all", {
          agents,
          terminals: terminalCount,
          tabs: tabCount,
        }),
      agentsAndTerminals: ({ agents, terminals: terminalCount }) =>
        t("workspace.tabs.confirmations.bulk.agentsAndTerminals", {
          agents,
          terminals: terminalCount,
        }),
      terminalsAndTabs: ({ terminals: terminalCount, tabs: tabCount }) =>
        t("workspace.tabs.confirmations.bulk.terminalsAndTabs", {
          terminals: terminalCount,
          tabs: tabCount,
        }),
      agentsAndTabs: ({ agents, tabs: tabCount }) =>
        t("workspace.tabs.confirmations.bulk.agentsAndTabs", { agents, tabs: tabCount }),
      terminals: ({ terminals: terminalCount }) =>
        t("workspace.tabs.confirmations.bulk.terminals", { terminals: terminalCount }),
      tabs: ({ tabs: tabCount }) => t("workspace.tabs.confirmations.bulk.tabs", { tabs: tabCount }),
      agents: ({ agents }) => t("workspace.tabs.confirmations.bulk.agents", { agents }),
    }),
    [t],
  );

  const handleBulkCloseTabs = useCallback(
    async (tabsToClose: WorkspaceTabDescriptor[], title: string, logLabel: string) => {
      if (tabsToClose.length === 0) return;
      const groups = classifyBulkClosableTabs(tabsToClose, (agentId) => {
        const agent = useSessionStore.getState().sessions[serverId]?.agents?.get(agentId);
        return resolveCloseAgentTabPolicy(agent).kind === "layout-only" ? "layout-only" : "archive";
      });
      const modifiedCount = tabsToClose.filter(
        (tab) =>
          getPanelInstanceAttributes({
            serverId,
            workspaceId,
            tabId: tab.tabId,
          }).modified,
      ).length;
      const bulkMessage = buildBulkCloseConfirmationMessage(groups, bulkCloseConfirmationLabels);
      const confirmed = await confirmDialog({
        title,
        message:
          modifiedCount > 0
            ? `${bulkMessage}\n\n${t("workspace.tabs.confirmations.bulkUnsaved", { count: modifiedCount })}`
            : bulkMessage,
        confirmLabel: t("workspace.tabs.confirmations.close"),
        cancelLabel: t("workspace.tabs.confirmations.cancel"),
        destructive: true,
      });
      if (!confirmed) return;

      await closeBulkWorkspaceTabs({
        client,
        groups,
        closeTab: runSerializedClose,
        closeLayoutOnlyAgent: async (agentId) => {
          if (!client) {
            throw new Error(t("common.errors.daemonClientUnavailable"));
          }
          const clientId = await getOrCreateClientId();
          await client.updateAgent(agentId, {
            labels: { [getOpenAgentTabLabel(clientId)]: "false" },
          });
          const latestAgent =
            useSessionStore.getState().sessions[serverId]?.agents?.get(agentId) ?? null;
          if (resolveCloseAgentTabPolicy(latestAgent).kind === "archive-on-close") {
            await archiveAgent({ serverId, agentId });
          }
        },
        closeWorkspaceTabWithCleanup,
        logLabel,
        warn: (message, payload) => {
          console.warn(message, payload);
        },
      });
    },
    [
      archiveAgent,
      bulkCloseConfirmationLabels,
      client,
      closeWorkspaceTabWithCleanup,
      runSerializedClose,
      serverId,
      t,
      workspaceId,
    ],
  );

  const handleCloseTabsAbove = useCallback(
    async (tabId: string) => {
      const index = tabs.findIndex((tab) => tab.tabId === tabId);
      if (index < 0) return;
      await handleBulkCloseTabs(
        tabs.slice(0, index),
        t("workspace.tabs.confirmations.closeTabsAboveTitle", {
          defaultValue: t("workspace.tabs.confirmations.closeTabsLeftTitle"),
        }),
        "above",
      );
    },
    [handleBulkCloseTabs, t, tabs],
  );

  const handleCloseTabsBelow = useCallback(
    async (tabId: string) => {
      const index = tabs.findIndex((tab) => tab.tabId === tabId);
      if (index < 0) return;
      await handleBulkCloseTabs(
        tabs.slice(index + 1),
        t("workspace.tabs.confirmations.closeTabsBelowTitle", {
          defaultValue: t("workspace.tabs.confirmations.closeTabsRightTitle"),
        }),
        "below",
      );
    },
    [handleBulkCloseTabs, t, tabs],
  );

  const handleCloseOtherTabs = useCallback(
    async (tabId: string) => {
      await handleBulkCloseTabs(
        tabs.filter((tab) => tab.tabId !== tabId),
        t("workspace.tabs.confirmations.closeOtherTabsTitle"),
        "from close other tabs",
      );
    },
    [handleBulkCloseTabs, t, tabs],
  );

  const handleSelectTab = useCallback(
    (item: SidebarWorkspaceVerticalTabItem) => {
      if (!serverId || !workspaceId) return;
      onBeforeNavigate?.();
      const layoutStore = useWorkspaceLayoutStore.getState();
      const existingDestination = layoutStore.getTabDestination(
        workspaceKey,
        item.descriptor.tabId,
      );
      const isCurrentWorkspace =
        activeWorkspace?.serverId === serverId && activeWorkspace?.workspaceId === workspaceId;

      if (existingDestination) {
        if (isCurrentWorkspace) {
          revealWorkspaceTab(workspaceKey, item.descriptor.tabId);
        } else {
          layoutStore.focusTab(workspaceKey, item.descriptor.tabId);
          navigateToWorkspace({ serverId, workspaceId });
        }
        return;
      }

      navigateToWorkspace({
        serverId,
        workspaceId,
        target: item.descriptor.target,
        asTab: true,
      });
    },
    [
      activeWorkspace?.serverId,
      activeWorkspace?.workspaceId,
      onBeforeNavigate,
      serverId,
      workspaceId,
      workspaceKey,
    ],
  );

  const handleCopyAgentId = useCallback(
    async (agentId: string) => {
      if (!agentId) return;
      try {
        await Clipboard.setStringAsync(agentId);
        toast.copied(t("workspace.tabs.toasts.agentIdCopiedLabel"));
      } catch {
        toast.error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
    [t, toast],
  );

  const handleCopyTerminalId = useCallback(
    async (terminalId: string) => {
      if (!terminalId) return;
      try {
        await Clipboard.setStringAsync(terminalId);
        toast.copied(t("workspace.tabs.toasts.terminalIdCopiedLabel"));
      } catch {
        toast.error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
    [t, toast],
  );

  const handleCopyFilePath = useCallback(
    async (path: string) => {
      if (!path) return;
      try {
        await Clipboard.setStringAsync(path);
        toast.copied(t("workspace.tabs.toasts.filePathCopiedLabel"));
      } catch {
        toast.error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
    [t, toast],
  );

  const handleCopyResumeCommand = useCallback(
    async (agentId: string) => {
      if (!agentId) return;
      const agent = useSessionStore.getState().sessions[serverId]?.agents?.get(agentId) ?? null;
      const providerSessionId =
        agent?.runtimeInfo?.sessionId ?? agent?.persistence?.sessionId ?? null;
      if (!agent || !providerSessionId) {
        toast.error(t("workspace.tabs.toasts.resumeIdUnavailable"));
        return;
      }
      const command =
        buildProviderCommand({
          provider: agent.provider,
          id: "resume",
          sessionId: providerSessionId,
        }) ?? null;
      if (!command) {
        toast.error(t("workspace.tabs.toasts.resumeCommandUnavailable"));
        return;
      }
      try {
        await Clipboard.setStringAsync(command);
        toast.copied(t("workspace.tabs.toasts.resumeCommandCopiedLabel"));
      } catch {
        toast.error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
    [serverId, t, toast],
  );

  const handleReloadAgent = useCallback(
    async (agentId: string) => {
      if (!client || !isConnected) {
        toast.error(t("workspace.terminal.hostDisconnected"));
        return;
      }
      toast.show(t("workspace.tabs.toasts.reloadingAgent"), { durationMs: null });
      try {
        await client.refreshAgent(agentId);
        const sessionState = useSessionStore.getState().sessions[serverId];
        const currentCursor = sessionState?.agentTimelineCursor.get(agentId);
        await getHostRuntimeStore().fetchAgentTimeline(serverId, agentId, {
          ...planTimelineTailFetch(),
          ...(currentCursor
            ? { cursor: { epoch: currentCursor.epoch, seq: currentCursor.endSeq } }
            : {}),
        });
        toast.show(t("workspace.tabs.toasts.reloadedAgent"), { variant: "success" });
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("workspace.tabs.toasts.failedToReloadAgent"),
        );
      }
    },
    [client, isConnected, serverId, t, toast],
  );

  return {
    closingTabIds,
    renamingTab: rename.renamingTab,
    handleRenameTab: rename.handleRenameTab,
    handleRenameModalSubmit: rename.handleRenameModalSubmit,
    handleRenameModalClose: rename.handleRenameModalClose,
    handleSelectTab,
    handleCloseTab,
    handleCloseTabsAbove,
    handleCloseTabsBelow,
    handleCloseOtherTabs,
    handleCopyResumeCommand,
    handleCopyAgentId,
    handleCopyTerminalId,
    handleCopyFilePath,
    handleReloadAgent,
  };
}
