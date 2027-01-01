import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { T3Wordmark } from "../T3Wordmark";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

/** The first-start frame: what Eir is on the left, and the step to do on the right. */
export function WelcomeShell({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const gt = useGT();
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Welcome`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 bg-background">
        <aside
          className={cn(
            "hidden w-[36%] max-w-130 shrink-0 flex-col justify-between bg-sidebar px-16 pt-24 pb-10 text-sidebar-foreground lg:flex",
            isElectron && "drag-region",
          )}
        >
          <div className="my-auto">
            <T3Wordmark aria-hidden finish="silver" className="h-26 w-auto" />
            <p className="mt-6 text-4xl leading-tight font-bold tracking-tight">
              <T>
                Give Eir the work.
                <br />
                Keep the decisions.
              </T>
            </p>
            <p className="mt-6 text-base leading-relaxed text-sidebar-muted-foreground">
              <T>
                Hand your coding agents a job, follow it from your machine or your phone, and
                approve what matters.
              </T>
            </p>
          </div>
          <p className="text-sm text-sidebar-muted-foreground">
            <T>
              Your data stays on this machine, except what your agents and connected accounts need.
            </T>
          </p>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
          {isElectron ? <WorkspacePageHeader electron /> : null}
          <div
            className={cn("flex min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both", className)}
          >
            {children}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
