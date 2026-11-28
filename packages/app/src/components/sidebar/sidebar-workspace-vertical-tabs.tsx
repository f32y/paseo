import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Text,
  View,
  type GestureResponderEvent,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Copy,
  CopyX,
  Pencil,
  RotateCw,
  X,
} from "lucide-react-native";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { PressHighlight } from "@/components/ui/press-highlight";
import { TrailingActionScrim } from "@/components/ui/trailing-action-scrim";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import { useFilePanelOpenWithMenu } from "@/file-panels";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useAppSettings } from "@/hooks/use-settings";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import { WorkspaceTabRenameModal } from "@/screens/workspace/use-workspace-tab-rename";
import {
  buildWorkspaceTabMenuEntries,
  type WorkspaceTabMenuEntry,
  type WorkspaceTabMenuLabels,
} from "@/screens/workspace/workspace-tab-menu";
import {
  WorkspaceTabIcon,
  WorkspaceTabPresentationResolver,
  type WorkspaceTabPresentation,
} from "@/screens/workspace/workspace-tab-presentation";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import type { SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";
import type { Theme } from "@/styles/theme";
import { useSidebarWorkspaceTabActions } from "@/workspace-tabs/use-sidebar-workspace-tab-actions";
import {
  useSidebarWorkspaceVerticalTabs,
  type SidebarWorkspaceVerticalTabItem,
} from "@/workspace-tabs/vertical-tabs";

const ThemedX = withUnistyles(X);
const ThemedCopy = withUnistyles(Copy);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedArrowUpToLine = withUnistyles(ArrowUpToLine);
const ThemedArrowDownToLine = withUnistyles(ArrowDownToLine);
const ThemedCopyX = withUnistyles(CopyX);
const ThemedPencil = withUnistyles(Pencil);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const CLOSE_BUTTON_SIZE = 18;
const CLOSE_SCRIM_WIDTH = 24;

function useMiddleClickClose(onClose: () => void, enabled: boolean) {
  const ref = useRef<View>(null);

  useEffect(() => {
    if (isNative || !enabled) return;
    const node = ref.current as unknown as HTMLElement | null;
    if (!node) return;

    function handleAuxClick(event: MouseEvent) {
      if (event.button === 1) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }

    node.addEventListener("auxclick", handleAuxClick);
    return () => node.removeEventListener("auxclick", handleAuxClick);
  }, [enabled, onClose]);

  return ref;
}

function renderCloseIcon({ hovered }: PressableStateCallbackType & { hovered?: boolean }) {
  return <ThemedX size={12} uniProps={hovered ? foregroundColorMapping : mutedColorMapping} />;
}

function closeButtonStyle({ hovered = false }: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.closeButton, hovered && styles.closeButtonHovered];
}

function VerticalTabMenuItem({
  entry,
}: {
  entry: Extract<WorkspaceTabMenuEntry, { kind: "item" }>;
}) {
  const leading = useMemo(() => {
    switch (entry.icon) {
      case "copy":
        return <ThemedCopy size={15} uniProps={mutedColorMapping} />;
      case "rotate-cw":
        return <ThemedRotateCw size={15} uniProps={mutedColorMapping} />;
      case "arrow-left-to-line":
        return <ThemedArrowUpToLine size={15} uniProps={mutedColorMapping} />;
      case "arrow-right-to-line":
        return <ThemedArrowDownToLine size={15} uniProps={mutedColorMapping} />;
      case "copy-x":
        return <ThemedCopyX size={15} uniProps={mutedColorMapping} />;
      case "pencil":
        return <ThemedPencil size={15} uniProps={mutedColorMapping} />;
      case "x":
        return <ThemedX size={15} uniProps={mutedColorMapping} />;
      default:
        return undefined;
    }
  }, [entry.icon]);

  const trailing = useMemo(
    () => (entry.hint ? <Text style={styles.menuItemHint}>{entry.hint}</Text> : undefined),
    [entry.hint],
  );

  return (
    <ContextMenuItem
      testID={entry.testID}
      disabled={entry.disabled}
      destructive={entry.destructive}
      onSelect={entry.onSelect}
      tooltip={entry.tooltip}
      leading={leading}
      trailing={trailing}
    >
      {entry.label}
    </ContextMenuItem>
  );
}

interface VerticalTabRowContentProps {
  serverId: string;
  workspaceId: string;
  item: SidebarWorkspaceVerticalTabItem;
  index: number;
  tabCount: number;
  presentation: WorkspaceTabPresentation;
  isSelected: boolean;
  isClosing: boolean;
  menuLabels: WorkspaceTabMenuLabels;
  onSelect: (item: SidebarWorkspaceVerticalTabItem) => void;
  onCloseTab: (tabId: string) => Promise<void> | void;
  onCloseTabsAbove: (tabId: string) => Promise<void> | void;
  onCloseTabsBelow: (tabId: string) => Promise<void> | void;
  onCloseOtherTabs: (tabId: string) => Promise<void> | void;
  onCopyResumeCommand: (agentId: string) => Promise<void> | void;
  onCopyAgentId: (agentId: string) => Promise<void> | void;
  onCopyTerminalId: (terminalId: string) => Promise<void> | void;
  onCopyFilePath: (path: string) => Promise<void> | void;
  onReloadAgent: (agentId: string) => Promise<void> | void;
  onRenameTab: (tab: WorkspaceTabDescriptor) => void;
}

const VerticalTabRowContent = memo(function VerticalTabRowContent({
  serverId,
  workspaceId,
  item,
  index,
  tabCount,
  presentation,
  isSelected,
  isClosing,
  menuLabels,
  onSelect,
  onCloseTab,
  onCloseTabsAbove,
  onCloseTabsBelow,
  onCloseOtherTabs,
  onCopyResumeCommand,
  onCopyAgentId,
  onCopyTerminalId,
  onCopyFilePath,
  onReloadAgent,
  onRenameTab,
}: VerticalTabRowContentProps) {
  const { t } = useTranslation();
  const { descriptor } = item;
  const [hovered, setHovered] = useState(false);
  const [isHighlighted, setIsHighlighted] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);

  const isHovered = hovered && !contextMenuOpen;
  const canClose = presentation.showCloseButton;
  const showClose = canClose && (isHovered || isNative || isClosing);

  const handleClose = useCallback(() => {
    void onCloseTab(descriptor.tabId);
  }, [descriptor.tabId, onCloseTab]);

  const handleClosePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      handleClose();
    },
    [handleClose],
  );

  const handleClosePressIn = useCallback((event: GestureResponderEvent) => {
    event.stopPropagation();
  }, []);

  const middleClickRef = useMiddleClickClose(handleClose, canClose);

  const handlePointerEnter = useCallback(() => {
    if (!contextMenuOpen) setHovered(true);
  }, [contextMenuOpen]);

  const handlePointerLeave = useCallback(() => {
    setHovered(false);
  }, []);

  const handleContextMenuOpenChange = useCallback((open: boolean) => {
    setContextMenuOpen(open);
    if (open) setHovered(false);
  }, []);

  const handleSelect = useCallback(() => {
    onSelect(item);
  }, [item, onSelect]);

  const contextMenuTestId = `sidebar-vertical-tab-context-${descriptor.tabId}`;
  const openWith = useFilePanelOpenWithMenu(
    { serverId, workspaceId, tabId: descriptor.tabId },
    contextMenuTestId,
  );

  const menuEntries = useMemo(
    () =>
      buildWorkspaceTabMenuEntries({
        surface: "vertical",
        tab: descriptor,
        index,
        tabCount,
        menuTestIDBase: contextMenuTestId,
        onCopyResumeCommand,
        onCopyAgentId,
        onCopyTerminalId,
        onCopyFilePath,
        onReloadAgent,
        onRenameTab,
        onCloseTab,
        onCloseTabsBefore: onCloseTabsAbove,
        onCloseTabsAfter: onCloseTabsBelow,
        onCloseOtherTabs,
        labels: menuLabels,
      }),
    [
      contextMenuTestId,
      descriptor,
      index,
      menuLabels,
      onCloseOtherTabs,
      onCloseTab,
      onCloseTabsAbove,
      onCloseTabsBelow,
      onCopyAgentId,
      onCopyFilePath,
      onCopyResumeCommand,
      onCopyTerminalId,
      onReloadAgent,
      onRenameTab,
      tabCount,
    ],
  );

  let backdrop: SidebarSurfaceBackdrop = "surfaceSidebar";
  if (isHighlighted) {
    backdrop = "surface2";
  } else if (isSelected) {
    backdrop = "surfaceSidebarSelected";
  } else if (isHovered) {
    backdrop = "surfaceSidebarHover";
  }

  const rowStyle = useMemo(
    () => [styles.tabRow, isHovered && styles.tabRowHovered, isSelected && styles.tabRowSelected],
    [isHovered, isSelected],
  );

  const labelStyle = useMemo(
    () => [styles.tabLabel, (isSelected || isHovered) && styles.tabLabelActive],
    [isHovered, isSelected],
  );

  const accessibilityState = useMemo(() => ({ selected: isSelected }), [isSelected]);

  return (
    <View
      ref={middleClickRef}
      style={styles.rowContainer}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <ContextMenu open={contextMenuOpen} onOpenChange={handleContextMenuOpenChange}>
        <ContextMenuTrigger
          enabledOnMobile={false}
          accessibilityRole="button"
          accessibilityLabel={presentation.label}
          accessibilityState={accessibilityState}
          style={rowStyle}
          highlightStyle={styles.tabRowPressed}
          onHighlightChange={setIsHighlighted}
          onPress={handleSelect}
          testID={`sidebar-vertical-tab-${descriptor.tabId}`}
        >
          <View style={styles.iconSlot}>
            <WorkspaceTabIcon
              presentation={presentation}
              active={isSelected || isHovered}
              size={13}
              backdrop={backdrop}
            />
          </View>
          {presentation.titleState === "loading" ? (
            <View style={styles.labelSkeleton} />
          ) : (
            <Text style={labelStyle} selectable={false} numberOfLines={1} ellipsizeMode="tail">
              {presentation.label}
            </Text>
          )}
          {presentation.modified ? (
            <View
              style={styles.modifiedDot}
              accessibilityLabel={t("workspace.tabs.modified")}
              testID={`sidebar-vertical-tab-modified-${descriptor.tabId}`}
            />
          ) : null}
        </ContextMenuTrigger>
        <ContextMenuContent
          align="start"
          width={220}
          pages={openWith.pages}
          testID={contextMenuTestId}
        >
          {menuEntries.map((entry) => {
            if (entry.kind === "separator") {
              return <ContextMenuSeparator key={entry.key} />;
            }
            if (entry.kind === "file-panel-open-with") {
              return openWith.trigger;
            }
            return <VerticalTabMenuItem key={entry.key} entry={entry} />;
          })}
        </ContextMenuContent>
      </ContextMenu>

      {canClose ? (
        <View
          style={[styles.closeOverlay, !showClose && styles.closeOverlayHidden]}
          pointerEvents={showClose ? "auto" : "none"}
        >
          {showClose && isHovered ? (
            <TrailingActionScrim backdrop={backdrop} width={CLOSE_SCRIM_WIDTH} />
          ) : null}
          <PressHighlight
            hitSlop={4}
            style={closeButtonStyle}
            onPressIn={handleClosePressIn}
            onPress={handleClosePress}
            disabled={isClosing}
            accessibilityRole={isWeb ? undefined : "button"}
            accessibilityLabel={`${t("workspace.tabs.menu.close")} ${presentation.label}`}
            testID={`sidebar-vertical-tab-close-${descriptor.tabId}`}
          >
            {isClosing ? (
              <ThemedLoadingSpinner size={12} uniProps={mutedColorMapping} />
            ) : (
              renderCloseIcon
            )}
          </PressHighlight>
        </View>
      ) : null}
    </View>
  );
});

export const SidebarWorkspaceVerticalTabs = memo(function SidebarWorkspaceVerticalTabs({
  workspace,
  workspaceSelected,
  indented = false,
  disabled = false,
  onBeforeNavigate,
}: {
  workspace: SidebarWorkspaceEntry;
  workspaceSelected: boolean;
  /** Matches status-mode indented workspace rows so the vertical rail stays aligned. */
  indented?: boolean;
  disabled?: boolean;
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const {
    settings: { verticalTabs },
  } = useAppSettings();
  const enabled = verticalTabs && !isCompact && !disabled;

  if (enabled) {
    ensurePanelsRegistered();
  }

  const { tabs: items } = useSidebarWorkspaceVerticalTabs({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
    workspaceKey: workspace.workspaceKey,
    enabled,
  });

  const actions = useSidebarWorkspaceTabActions({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
    workspaceKey: workspace.workspaceKey,
    workspaceDirectory: workspace.workspaceDirectory ?? workspace.projectRootPath ?? null,
    items,
    onBeforeNavigate,
  });

  const menuLabels = useMemo<WorkspaceTabMenuLabels>(
    () => ({
      copyResumeCommand: t("workspace.tabs.menu.copyResumeCommand"),
      copyAgentId: t("workspace.tabs.menu.copyAgentId"),
      copyTerminalId: t("workspace.tabs.menu.copyTerminalId"),
      copyFilePath: t("workspace.tabs.menu.copyFilePath"),
      rename: t("workspace.tabs.menu.rename"),
      closeAbove: t("workspace.tabs.menu.closeAbove"),
      closeBelow: t("workspace.tabs.menu.closeBelow"),
      closeLeft: t("workspace.tabs.menu.closeLeft"),
      closeRight: t("workspace.tabs.menu.closeRight"),
      closeOthers: t("workspace.tabs.menu.closeOthers"),
      reloadAgent: t("workspace.tabs.menu.reloadAgent"),
      reloadAgentTooltip: t("workspace.tabs.menu.reloadAgentTooltip"),
      close: t("workspace.tabs.menu.close"),
    }),
    [t],
  );

  if (!enabled || items.length === 0) {
    return null;
  }

  return (
    <View
      style={[styles.listContainer, indented && styles.listContainerIndented]}
      testID={`sidebar-workspace-vertical-tabs-${workspace.workspaceKey}`}
    >
      <View style={styles.rail}>
        {items.map((item, index) => (
          <WorkspaceTabPresentationResolver
            key={`${item.descriptor.key}:${item.descriptor.kind}`}
            tab={item.descriptor}
            serverId={workspace.serverId}
            workspaceId={workspace.workspaceId}
          >
            {(presentation) => (
              <VerticalTabRowContent
                serverId={workspace.serverId}
                workspaceId={workspace.workspaceId}
                item={item}
                index={index}
                tabCount={items.length}
                presentation={presentation}
                isSelected={workspaceSelected && item.isActiveInWorkspace}
                isClosing={actions.closingTabIds.has(item.descriptor.tabId)}
                menuLabels={menuLabels}
                onSelect={actions.handleSelectTab}
                onCloseTab={actions.handleCloseTab}
                onCloseTabsAbove={actions.handleCloseTabsAbove}
                onCloseTabsBelow={actions.handleCloseTabsBelow}
                onCloseOtherTabs={actions.handleCloseOtherTabs}
                onCopyResumeCommand={actions.handleCopyResumeCommand}
                onCopyAgentId={actions.handleCopyAgentId}
                onCopyTerminalId={actions.handleCopyTerminalId}
                onCopyFilePath={actions.handleCopyFilePath}
                onReloadAgent={actions.handleReloadAgent}
                onRenameTab={actions.handleRenameTab}
              />
            )}
          </WorkspaceTabPresentationResolver>
        ))}
      </View>
      <WorkspaceTabRenameModal
        renamingTab={actions.renamingTab}
        onSubmit={actions.handleRenameModalSubmit}
        onClose={actions.handleRenameModalClose}
      />
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  listContainer: {
    // Centers the guide line under the workspace row's 20px status slot (8px row padding + 10px).
    marginLeft: theme.spacing[2] + 10,
    marginBottom: theme.spacing[1],
  },
  listContainerIndented: {
    marginLeft: theme.spacing[4] + 10,
  },
  rail: {
    borderLeftWidth: theme.borderWidth[1],
    borderLeftColor: theme.colors.border,
    paddingLeft: theme.spacing[2],
    gap: 1,
  },
  rowContainer: {
    position: "relative",
  },
  tabRow: {
    minHeight: 28,
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[2],
    paddingRight: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    userSelect: "none",
  },
  tabRowHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  tabRowSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
  },
  tabRowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  iconSlot: {
    width: 14,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  tabLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
    color: theme.colors.foregroundMuted,
  },
  tabLabelActive: {
    color: theme.colors.foreground,
  },
  labelSkeleton: {
    width: 88,
    maxWidth: "70%",
    height: 11,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    opacity: 0.35,
  },
  modifiedDot: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundMuted,
    flexShrink: 0,
  },
  closeOverlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: theme.spacing[1.5],
    flexDirection: "row",
    alignItems: "center",
  },
  closeOverlayHidden: {
    opacity: 0,
  },
  closeButton: {
    width: CLOSE_BUTTON_SIZE,
    height: CLOSE_BUTTON_SIZE,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  closeButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  menuItemHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundExtraMuted,
  },
}));
