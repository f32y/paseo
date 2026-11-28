import { useMemo } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { PaneHost } from "@/panels/panel-manifest";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useSessionStore } from "@/stores/session-store";
import {
  collectAllPanes,
  collectAllTabs,
  DEFAULT_PANE_ID,
  resolveExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import {
  createWorkspaceAgentVisibilitySelector,
  workspaceAgentVisibilityEqual,
  type WorkspaceAgentVisibility,
} from "@/workspace-tabs/agent-visibility";
import {
  buildDeterministicWorkspaceTabId,
  normalizeWorkspaceTabTarget,
  workspaceTabTargetsEqual,
} from "@/workspace-tabs/identity";
import type { WorkspaceTab } from "@/workspace-tabs/model";

export interface SidebarWorkspaceVerticalTabItem {
  descriptor: WorkspaceTabDescriptor;
  paneId: string | null;
  isActiveInWorkspace: boolean;
}

export interface SidebarWorkspaceVerticalTabsResult {
  tabs: SidebarWorkspaceVerticalTabItem[];
  activeTabId: string | null;
  hasMultipleMainPanes: boolean;
}

export interface DeriveSidebarWorkspaceTabsInput {
  layout: WorkspaceLayout | null | undefined;
  registeredExplorerPaneId?: string | null;
  pinnedAgentIds?: ReadonlySet<string>;
  hiddenAgentIds?: ReadonlySet<string>;
  agentsHydrated: boolean;
  agentVisibility: WorkspaceAgentVisibility;
}

const EMPTY_RESULT: SidebarWorkspaceVerticalTabsResult = {
  tabs: [],
  activeTabId: null,
  hasMultipleMainPanes: false,
};

function computeEffectiveAgentSets(input: {
  agentsHydrated: boolean;
  agentVisibility: WorkspaceAgentVisibility;
  pinnedAgentIds: ReadonlySet<string> | undefined;
  hiddenAgentIds: ReadonlySet<string> | undefined;
}): {
  visibleAgentIds: Set<string>;
  autoOpenAgentIds: Set<string>;
} {
  const { activeAgentIds, autoOpenAgentIds, foreignAgentIds } = input.agentVisibility;
  const pinned = new Set<string>();
  for (const agentId of input.pinnedAgentIds ?? []) {
    if (!input.agentsHydrated || (!activeAgentIds.has(agentId) && !foreignAgentIds.has(agentId))) {
      pinned.add(agentId);
    }
  }
  const visible = new Set<string>([...activeAgentIds, ...pinned]);
  const autoOpen = new Set<string>([...autoOpenAgentIds, ...pinned]);
  for (const hiddenId of input.hiddenAgentIds ?? []) {
    visible.delete(hiddenId);
    autoOpen.delete(hiddenId);
  }
  return {
    visibleAgentIds: visible,
    autoOpenAgentIds: autoOpen,
  };
}

function buildAgentTabDescriptor(agentId: string): WorkspaceTabDescriptor {
  const target = { kind: "agent" as const, agentId };
  const tabId = buildDeterministicWorkspaceTabId(target);
  return {
    key: tabId,
    tabId,
    kind: "agent",
    target,
  };
}

function toTabDescriptor(tab: WorkspaceTab): WorkspaceTabDescriptor | null {
  const tabId = tab.tabId.trim();
  if (!tabId) return null;
  const target = normalizeWorkspaceTabTarget(tab.target);
  if (!target) return null;
  return {
    key: tabId,
    tabId,
    kind: target.kind,
    target,
    state: tab.state,
  };
}

interface RawPaneTabItem {
  descriptor: WorkspaceTabDescriptor;
  paneId: string;
}

function buildUnvisitedWorkspaceVerticalTabs(
  sortedAutoOpenAgentIds: readonly string[],
): SidebarWorkspaceVerticalTabsResult {
  if (sortedAutoOpenAgentIds.length === 0) {
    return EMPTY_RESULT;
  }
  const tabs: SidebarWorkspaceVerticalTabItem[] = sortedAutoOpenAgentIds.map((agentId, index) => ({
    descriptor: buildAgentTabDescriptor(agentId),
    paneId: null,
    isActiveInWorkspace: index === 0,
  }));
  return {
    tabs,
    activeTabId: tabs[0]?.descriptor.tabId ?? null,
    hasMultipleMainPanes: false,
  };
}

function collectMainPaneTabItems(input: {
  mainPanes: ReturnType<typeof collectAllPanes>;
  allTabs: WorkspaceTab[];
  agentsHydrated: boolean;
  visibleAgentIds: ReadonlySet<string>;
  sortedAutoOpenAgentIds: readonly string[];
  fallbackPaneId: string;
}): RawPaneTabItem[] {
  const tabsById = new Map<string, WorkspaceTab>();
  const representedAgentIds = new Set<string>();
  for (const tab of input.allTabs) {
    tabsById.set(tab.tabId, tab);
    if (tab.target.kind === "agent") {
      representedAgentIds.add(tab.target.agentId);
    }
  }

  const seenTabIds = new Set<string>();
  const rawItems: RawPaneTabItem[] = [];

  for (const pane of input.mainPanes) {
    for (const tabId of pane.tabIds) {
      const tab = tabsById.get(tabId);
      const descriptor = tab ? toTabDescriptor(tab) : null;
      if (!descriptor || seenTabIds.has(descriptor.tabId)) continue;
      if (
        descriptor.target.kind === "agent" &&
        input.agentsHydrated &&
        !input.visibleAgentIds.has(descriptor.target.agentId)
      ) {
        continue;
      }
      seenTabIds.add(descriptor.tabId);
      rawItems.push({ descriptor, paneId: pane.id });
    }
  }

  for (const agentId of input.sortedAutoOpenAgentIds) {
    if (representedAgentIds.has(agentId)) continue;
    const descriptor = buildAgentTabDescriptor(agentId);
    if (seenTabIds.has(descriptor.tabId)) continue;
    seenTabIds.add(descriptor.tabId);
    rawItems.push({ descriptor, paneId: input.fallbackPaneId });
  }

  return rawItems;
}

function resolveActiveVerticalTabId(
  focusedMainPane: ReturnType<typeof collectAllPanes>[number] | null,
  rawItems: readonly RawPaneTabItem[],
): string | null {
  const focusedPaneItems = focusedMainPane
    ? rawItems.filter((item) => item.paneId === focusedMainPane.id)
    : [];
  const preferredFocusedTabId = focusedMainPane?.focusedTabId ?? null;
  if (
    preferredFocusedTabId &&
    focusedPaneItems.some((item) => item.descriptor.tabId === preferredFocusedTabId)
  ) {
    return preferredFocusedTabId;
  }
  return focusedPaneItems[0]?.descriptor.tabId ?? rawItems[0]?.descriptor.tabId ?? null;
}

/**
 * Derives the main-workspace tabs shown beneath a sidebar workspace row without requiring
 * `WorkspaceScreen` to be mounted. Explorer dock tabs (`files`, `changes_tree`, or tabs docked in
 * the Explorer pane) stay excluded.
 */
export function deriveSidebarWorkspaceTabs(
  input: DeriveSidebarWorkspaceTabsInput,
): SidebarWorkspaceVerticalTabsResult {
  const { visibleAgentIds, autoOpenAgentIds } = computeEffectiveAgentSets({
    agentsHydrated: input.agentsHydrated,
    agentVisibility: input.agentVisibility,
    pinnedAgentIds: input.pinnedAgentIds,
    hiddenAgentIds: input.hiddenAgentIds,
  });
  const sortedAutoOpenAgentIds = [...autoOpenAgentIds].sort();

  if (!input.layout) {
    return buildUnvisitedWorkspaceVerticalTabs(sortedAutoOpenAgentIds);
  }

  const explorerPaneId = resolveExplorerSidebarPaneId(input.layout, input.registeredExplorerPaneId);
  const mainPanes = collectAllPanes(input.layout.root).filter(
    (pane) => pane.id !== explorerPaneId && pane.hidden !== true,
  );
  const hasMultipleMainPanes = mainPanes.length > 1;
  const focusedMainPane =
    mainPanes.find((pane) => pane.id === input.layout?.focusedPaneId) ?? mainPanes[0] ?? null;

  const rawItems = collectMainPaneTabItems({
    mainPanes,
    allTabs: collectAllTabs(input.layout.root),
    agentsHydrated: input.agentsHydrated,
    visibleAgentIds,
    sortedAutoOpenAgentIds,
    fallbackPaneId: focusedMainPane?.id ?? DEFAULT_PANE_ID,
  });

  if (rawItems.length === 0) {
    return hasMultipleMainPanes
      ? { tabs: [], activeTabId: null, hasMultipleMainPanes: true }
      : EMPTY_RESULT;
  }

  const activeTabId = resolveActiveVerticalTabId(focusedMainPane, rawItems);

  return {
    tabs: rawItems.map((item) => ({
      descriptor: item.descriptor,
      paneId: item.paneId,
      isActiveInWorkspace: item.descriptor.tabId === activeTabId,
    })),
    activeTabId,
    hasMultipleMainPanes,
  };
}

export function sidebarWorkspaceVerticalTabsEqual(
  left: SidebarWorkspaceVerticalTabsResult,
  right: SidebarWorkspaceVerticalTabsResult,
): boolean {
  if (left === right) return true;
  if (
    left.activeTabId !== right.activeTabId ||
    left.hasMultipleMainPanes !== right.hasMultipleMainPanes ||
    left.tabs.length !== right.tabs.length
  ) {
    return false;
  }
  for (let i = 0; i < left.tabs.length; i += 1) {
    const a = left.tabs[i];
    const b = right.tabs[i];
    if (
      !a ||
      !b ||
      a.paneId !== b.paneId ||
      a.isActiveInWorkspace !== b.isActiveInWorkspace ||
      a.descriptor.key !== b.descriptor.key ||
      a.descriptor.tabId !== b.descriptor.tabId ||
      a.descriptor.kind !== b.descriptor.kind ||
      a.descriptor.state !== b.descriptor.state ||
      !workspaceTabTargetsEqual(a.descriptor.target, b.descriptor.target)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Hides the main desktop horizontal tab rail when vertical tabs are enabled and the workspace has
 * only a single main pane. Split panes restore their per-pane tab rails automatically, and the
 * Explorer sidebar always keeps its own rail.
 */
export function shouldHideDesktopPaneTabsRow(input: {
  verticalTabs: boolean;
  isCompact: boolean;
  workspaceHasMultiplePanes: boolean;
  host?: PaneHost;
}): boolean {
  if (input.host === "explorer") return false;
  return input.verticalTabs && !input.isCompact && !input.workspaceHasMultiplePanes;
}

export function useSidebarWorkspaceVerticalTabs(input: {
  serverId: string;
  workspaceId: string;
  workspaceKey: string;
  enabled: boolean;
}): SidebarWorkspaceVerticalTabsResult {
  const { serverId, workspaceId, workspaceKey, enabled } = input;

  const selectAgentVisibility = useMemo(
    () => createWorkspaceAgentVisibilitySelector({ serverId, workspaceId }),
    [serverId, workspaceId],
  );
  const agentVisibility = useStoreWithEqualityFn(
    useSessionStore,
    selectAgentVisibility,
    workspaceAgentVisibilityEqual,
  );
  const agentsHydrated = useSessionStore(
    (state) => state.sessions[serverId]?.hasHydratedAgents ?? false,
  );

  const layoutSlice = useStoreWithEqualityFn(
    useWorkspaceLayoutStore,
    (state) =>
      enabled
        ? {
            layout: state.layoutByWorkspace[workspaceKey],
            registeredExplorerPaneId: state.explorerSidebarPaneIdByWorkspace[workspaceKey],
            pinnedAgentIds: state.pinnedAgentIdsByWorkspace[workspaceKey],
            hiddenAgentIds: state.hiddenAgentIdsByWorkspace[workspaceKey],
          }
        : null,
    (a, b) =>
      a === b ||
      (a !== null &&
        b !== null &&
        a.layout === b.layout &&
        a.registeredExplorerPaneId === b.registeredExplorerPaneId &&
        a.pinnedAgentIds === b.pinnedAgentIds &&
        a.hiddenAgentIds === b.hiddenAgentIds),
  );

  const prevRef = useMemo<{ current: SidebarWorkspaceVerticalTabsResult }>(
    () => ({ current: EMPTY_RESULT }),
    [],
  );

  return useMemo(() => {
    if (!enabled || !layoutSlice) {
      prevRef.current = EMPTY_RESULT;
      return EMPTY_RESULT;
    }
    const next = deriveSidebarWorkspaceTabs({
      layout: layoutSlice.layout,
      registeredExplorerPaneId: layoutSlice.registeredExplorerPaneId,
      pinnedAgentIds: layoutSlice.pinnedAgentIds,
      hiddenAgentIds: layoutSlice.hiddenAgentIds,
      agentsHydrated,
      agentVisibility,
    });
    if (sidebarWorkspaceVerticalTabsEqual(prevRef.current, next)) {
      return prevRef.current;
    }
    prevRef.current = next;
    return next;
  }, [agentVisibility, agentsHydrated, enabled, layoutSlice, prevRef]);
}
