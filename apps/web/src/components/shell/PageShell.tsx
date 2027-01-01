import { useGT } from "gt-react";
import { PanelRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { Button } from "../ui/button";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

/** The designs' page frame: a 56px title bar, the page, and an optional 316px panel. */
export function PageShell({
  area,
  title,
  subtitle,
  actions,
  rightPanel,
  rightPanelLabel,
  className,
  children,
}: {
  /** Workspace focus area name. */
  readonly area: string;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  /** Right-aligned in the title bar. */
  readonly actions?: ReactNode;
  readonly rightPanel?: ReactNode;
  readonly rightPanelLabel?: string;
  /** For the body below the title bar; it is a flex column that does not scroll itself. */
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const wide = useMediaQuery("(min-width: 1100px)");
  const [panelOpen, setPanelOpen] = useState(false);
  const hasPanel = rightPanel !== undefined && rightPanel !== null;
  const panelName = rightPanelLabel ?? gt`Details`;
  return (
    <SidebarInset
      {...workspaceAreaProps(area, 1)}
      className="h-dvh min-h-0 flex-row overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <WorkspacePageHeader
          electron={isElectron}
          reserveNativeControls={isElectron && !(hasPanel && wide)}
          className="border-b [--workspace-topbar-height:56px] md:pl-8"
        >
          <h1 className="shrink-0 text-base font-semibold">{title}</h1>
          <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{subtitle}</p>
          {actions}
          {hasPanel && !wide ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={panelName}
              onClick={() => setPanelOpen(true)}
            >
              <PanelRightIcon />
            </Button>
          ) : null}
        </WorkspacePageHeader>
        <div className={cn("flex min-h-0 flex-1 flex-col", className)}>{children}</div>
      </div>
      {hasPanel && wide ? (
        <aside
          aria-label={panelName}
          className={cn(
            "flex w-79 shrink-0 flex-col overflow-y-auto border-l bg-sidebar p-5",
            isElectron && "wco:pt-(--workspace-topbar-height)",
          )}
        >
          {rightPanel}
        </aside>
      ) : null}
      {hasPanel && !wide ? (
        <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
          <SheetPopup side="right" className="w-79">
            <SheetTitle className="sr-only">{panelName}</SheetTitle>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">{rightPanel}</div>
          </SheetPopup>
        </Sheet>
      ) : null}
    </SidebarInset>
  );
}
