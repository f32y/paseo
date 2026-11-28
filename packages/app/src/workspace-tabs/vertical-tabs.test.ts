import { describe, expect, it } from "vitest";
import {
  createWorkspaceLayoutWithExplorerSidebar,
  openTabInLayoutBackground,
  splitPaneEmptyInLayout,
  EXPLORER_SIDEBAR_PANE_ID,
  DEFAULT_PANE_ID,
} from "@/stores/workspace-layout-actions";
import { defaultWorkspaceLayoutIds } from "@/stores/workspace-layout-ids";
import { buildDeterministicWorkspaceTabId } from "@/workspace-tabs/identity";
import {
  deriveSidebarWorkspaceTabs,
  shouldHideDesktopPaneTabsRow,
  sidebarWorkspaceVerticalTabsEqual,
} from "./vertical-tabs";

describe("deriveSidebarWorkspaceTabs", () => {
  it("derives sorted auto-open agent tabs when a workspace has no persisted layout yet", () => {
    const result = deriveSidebarWorkspaceTabs({
      layout: undefined,
      agentsHydrated: true,
      agentVisibility: {
        activeAgentIds: new Set(["ag_b", "ag_a"]),
        autoOpenAgentIds: new Set(["ag_b", "ag_a"]),
        foreignAgentIds: new Set(),
      },
    });

    expect(result.hasMultipleMainPanes).toBe(false);
    expect(result.tabs.map((item) => item.descriptor.target)).toEqual([
      { kind: "agent", agentId: "ag_a" },
      { kind: "agent", agentId: "ag_b" },
    ]);
    expect(result.tabs[0]?.isActiveInWorkspace).toBe(true);
    expect(result.tabs[1]?.isActiveInWorkspace).toBe(false);
    expect(result.activeTabId).toBe(
      buildDeterministicWorkspaceTabId({ kind: "agent", agentId: "ag_a" }),
    );
  });

  it("returns empty tabs for an unvisited workspace with no auto-open agents", () => {
    const result = deriveSidebarWorkspaceTabs({
      layout: undefined,
      agentsHydrated: true,
      agentVisibility: {
        activeAgentIds: new Set(),
        autoOpenAgentIds: new Set(),
        foreignAgentIds: new Set(),
      },
    });

    expect(result.tabs).toEqual([]);
    expect(result.activeTabId).toBeNull();
  });

  it("excludes Explorer sidebar tabs, prunes archived agents, and appends new auto-open agents", () => {
    let layout = createWorkspaceLayoutWithExplorerSidebar();
    const first = openTabInLayoutBackground({
      layout,
      target: { kind: "agent", agentId: "ag_stale" },
      now: 1,
      placement: { mode: "pane", paneId: DEFAULT_PANE_ID },
      explorerSidebarPaneId: EXPLORER_SIDEBAR_PANE_ID,
    });
    if (first) layout = first.layout;

    const second = openTabInLayoutBackground({
      layout,
      target: { kind: "terminal", terminalId: "term_1" },
      now: 2,
      placement: { mode: "pane", paneId: DEFAULT_PANE_ID },
      explorerSidebarPaneId: EXPLORER_SIDEBAR_PANE_ID,
    });
    if (second) layout = second.layout;

    const result = deriveSidebarWorkspaceTabs({
      layout,
      registeredExplorerPaneId: EXPLORER_SIDEBAR_PANE_ID,
      agentsHydrated: true,
      agentVisibility: {
        activeAgentIds: new Set(["ag_live"]),
        autoOpenAgentIds: new Set(["ag_live"]),
        foreignAgentIds: new Set(),
      },
    });

    const kinds = result.tabs.map((item) => item.descriptor.kind);
    expect(kinds).not.toContain("files");
    expect(kinds).not.toContain("changes_tree");
    expect(
      result.tabs.some(
        (item) =>
          item.descriptor.target.kind === "agent" && item.descriptor.target.agentId === "ag_stale",
      ),
    ).toBe(false);
    expect(result.tabs.map((item) => item.descriptor.target)).toContainEqual({
      kind: "terminal",
      terminalId: "term_1",
    });
    expect(result.tabs.map((item) => item.descriptor.target)).toContainEqual({
      kind: "agent",
      agentId: "ag_live",
    });
  });

  it("detects multiple visible main panes while ignoring hidden Explorer pane", () => {
    const base = createWorkspaceLayoutWithExplorerSidebar();
    const singleResult = deriveSidebarWorkspaceTabs({
      layout: base,
      registeredExplorerPaneId: EXPLORER_SIDEBAR_PANE_ID,
      agentsHydrated: true,
      agentVisibility: {
        activeAgentIds: new Set(),
        autoOpenAgentIds: new Set(),
        foreignAgentIds: new Set(),
      },
    });
    expect(singleResult.hasMultipleMainPanes).toBe(false);

    const split = splitPaneEmptyInLayout({
      layout: base,
      targetPaneId: DEFAULT_PANE_ID,
      position: "right",
      createNodeId: defaultWorkspaceLayoutIds.createNodeId,
      maxTreeDepth: 5,
    });
    expect(split).not.toBeNull();
    const splitResult = deriveSidebarWorkspaceTabs({
      layout: split?.layout,
      registeredExplorerPaneId: EXPLORER_SIDEBAR_PANE_ID,
      agentsHydrated: true,
      agentVisibility: {
        activeAgentIds: new Set(),
        autoOpenAgentIds: new Set(),
        foreignAgentIds: new Set(),
      },
    });
    expect(splitResult.hasMultipleMainPanes).toBe(true);
    expect(sidebarWorkspaceVerticalTabsEqual(singleResult, splitResult)).toBe(false);
  });
});

describe("shouldHideDesktopPaneTabsRow", () => {
  it("hides main single-pane desktop tab row only when verticalTabs is enabled on wide layouts", () => {
    expect(
      shouldHideDesktopPaneTabsRow({
        verticalTabs: true,
        isCompact: false,
        workspaceHasMultiplePanes: false,
        host: "main",
      }),
    ).toBe(true);

    // Restores automatically when split into multiple main panes
    expect(
      shouldHideDesktopPaneTabsRow({
        verticalTabs: true,
        isCompact: false,
        workspaceHasMultiplePanes: true,
        host: "main",
      }),
    ).toBe(false);

    // Explorer dock keeps its tab row
    expect(
      shouldHideDesktopPaneTabsRow({
        verticalTabs: true,
        isCompact: false,
        workspaceHasMultiplePanes: false,
        host: "explorer",
      }),
    ).toBe(false);

    // Disabled or compact keeps standard behavior
    expect(
      shouldHideDesktopPaneTabsRow({
        verticalTabs: false,
        isCompact: false,
        workspaceHasMultiplePanes: false,
      }),
    ).toBe(false);
    expect(
      shouldHideDesktopPaneTabsRow({
        verticalTabs: true,
        isCompact: true,
        workspaceHasMultiplePanes: false,
      }),
    ).toBe(false);
  });
});
