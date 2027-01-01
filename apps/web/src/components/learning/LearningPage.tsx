import { itemsOfKind, unusedItems } from "@t3tools/client-runtime/learning";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LearningProposal, LearningSnapshot } from "@t3tools/contracts/learning";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { BrainIcon, FolderGit2Icon, MessageCircleIcon, ListChecksIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { EditLearnedDialog } from "./EditLearnedDialog";
import { useCanChangeLearning, useKindLabel, useLearning } from "./useLearning";

const KIND_ICONS = {
  behaviour: MessageCircleIcon,
  skill: ListChecksIcon,
  rule: FolderGit2Icon,
};

const clock = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

const day = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(
    new Date(iso),
  );

/** Calendar days between then and today, on this device's clock. */
const daysAgo = (iso: string) =>
  Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);

function ProposalCard({
  proposal,
  disabled,
  onKeep,
  onEdit,
  onNo,
}: {
  readonly proposal: LearningProposal;
  readonly disabled: boolean;
  readonly onKeep: () => void;
  readonly onEdit: () => void;
  readonly onNo: () => void;
}) {
  const gt = useGT();
  const kindLabel = useKindLabel();
  const Icon = KIND_ICONS[proposal.kind];
  const conflict = proposal.conflictsWith;
  return (
    <li className="grid gap-3 rounded-xl border bg-card p-4">
      <div className="flex items-center gap-3">
        <Icon aria-hidden className="size-4 shrink-0" />
        <h3 className="min-w-0 flex-1 text-sm font-semibold break-words">{proposal.title}</h3>
        <span className="text-xs text-muted-foreground">{kindLabel(proposal.kind)}</span>
      </div>
      {proposal.reason === "" ? null : (
        <p className="text-sm break-words text-muted-foreground">{proposal.reason}</p>
      )}
      {proposal.body === "" || proposal.body === proposal.title ? null : (
        <p className="text-sm break-words whitespace-pre-wrap">{proposal.body}</p>
      )}
      <ul className="grid gap-1 rounded-lg bg-muted px-3 py-2">
        {proposal.quotes.map((quote) => (
          <li key={`${quote.saidAt}:${quote.text}`} className="flex justify-between gap-3 text-xs">
            <q className="min-w-0 break-words">{quote.text}</q>
            <span className="shrink-0 text-muted-foreground">
              {gt`To ${{ thread: quote.threadTitle }}, ${{ time: clock(quote.saidAt) }}`}
            </span>
          </li>
        ))}
      </ul>
      {conflict === null ? null : (
        <p className="text-sm text-warning-foreground">
          {gt`This goes against what you kept before: “${{ title: conflict.title }}”. Which is right?`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {proposal.kind === "rule"
            ? gt`Used by: Only the ${{ project: proposal.projectTitle ?? "" }} project`
            : proposal.kind === "skill"
              ? gt`Used by: Any agent, when a task needs it`
              : gt`Used by: Every agent, every answer`}
        </p>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={onNo}>
          {conflict === null ? <T>No</T> : <T>Keep the old one</T>}
        </Button>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={onEdit}>
          <T>Edit</T>
        </Button>
        <Button size="sm" disabled={disabled} onClick={onKeep}>
          {conflict === null ? <T>Remember it</T> : <T>Use the new one</T>}
        </Button>
      </div>
    </li>
  );
}

function Count({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function Aside({ snapshot }: { readonly snapshot: LearningSnapshot }) {
  const gt = useGT();
  const review = snapshot.lastReview;
  const never = [
    gt`Emails and chats from others`,
    gt`Secrets and passwords`,
    gt`Projects you skip`,
  ];
  return (
    <aside className="grid content-start gap-5 border-t bg-card p-5 @3xl:border-s @3xl:border-t-0">
      {review === null ? null : (
        <section className="grid gap-2 border-b pb-5">
          <h2 className="text-sm font-semibold">
            <T>What I read</T>
          </h2>
          <dl className="grid gap-2">
            <Count label={gt`Your messages`} value={review.messages} />
            <Count label={gt`Conversations`} value={review.conversations} />
          </dl>
        </section>
      )}
      <section className="grid gap-2 border-b pb-5">
        <h2 className="text-sm font-semibold">
          <T>Never used for learning</T>
        </h2>
        <ul className="grid gap-2">
          {never.map((label) => (
            <li key={label} className="flex items-center gap-2 text-sm text-muted-foreground">
              <XIcon aria-hidden className="size-3.5" />
              {label}
            </li>
          ))}
        </ul>
      </section>
      <section className="grid gap-2 border-b pb-5">
        <h2 className="text-sm font-semibold">
          <T>Learned so far</T>
        </h2>
        <dl className="grid gap-2">
          <Count label={gt`Behaviours`} value={itemsOfKind(snapshot, "behaviour").length} />
          <Count label={gt`Skills`} value={itemsOfKind(snapshot, "skill").length} />
          <Count label={gt`Project rules`} value={itemsOfKind(snapshot, "rule").length} />
        </dl>
      </section>
      <p className="text-sm text-muted-foreground">
        <T>You can change or delete everything in Settings, Learning.</T>
      </p>
    </aside>
  );
}

function Review({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: LearningSnapshot;
}) {
  const gt = useGT();
  const decide = useAtomCommand(serverEnvironment.decideLearning);
  const keepItem = useAtomCommand(serverEnvironment.keepLearnedItem);
  const deleteItem = useAtomCommand(serverEnvironment.deleteLearnedItem);
  const disabled = !useCanChangeLearning(environmentId);
  const [editing, setEditing] = useState<LearningProposal | null>(null);
  const count = snapshot.proposals.length;
  const unused = unusedItems(snapshot);
  const answer = (proposalId: string, decision: "keep" | "no") =>
    void decide({ environmentId, input: { proposalId, decision } });

  return (
    <div className="grid min-h-full @3xl:grid-cols-[minmax(0,1fr)_18.75rem]">
      <div className="grid content-start gap-4 p-6">
        {snapshot.error === null ? null : (
          <p className="text-sm text-warning-foreground">{snapshot.error}</p>
        )}
        {count === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BrainIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>Nothing to review</T>
              </EmptyTitle>
              <EmptyDescription>
                {snapshot.settings.enabled
                  ? gt`The next check is at ${{ time: snapshot.settings.reviewTime }}.`
                  : gt`Learning is off. Turn it on in Settings, Learning.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <div>
              <h2 className="text-lg font-semibold">
                {count === 1
                  ? gt`I noticed 1 thing. Should I remember it?`
                  : gt`I noticed ${{ count }} things. Should I remember them?`}
              </h2>
              <p className="text-sm text-muted-foreground">
                <T>Nothing is kept until you say yes.</T>
              </p>
            </div>
            <ul className="grid gap-4">
              {snapshot.proposals.map((proposal) => (
                <ProposalCard
                  key={proposal.id}
                  proposal={proposal}
                  disabled={disabled}
                  onKeep={() => answer(proposal.id, "keep")}
                  onNo={() => answer(proposal.id, "no")}
                  onEdit={() => setEditing(proposal)}
                />
              ))}
            </ul>
          </>
        )}
        {unused.length === 0 ? null : (
          <section className="grid gap-2">
            <h2 className="text-sm font-semibold">
              <T>Not used for a long time. Forget them?</T>
            </h2>
            <ul className="rounded-xl border bg-card">
              {unused.map((item) => (
                <li key={item.id} className="flex items-center gap-2 border-b p-3 last:border-b-0">
                  <span className="min-w-0 flex-1 text-sm break-words">{item.title}</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={disabled}
                    onClick={() => void keepItem({ environmentId, input: { id: item.id } })}
                  >
                    <T>Keep</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive-outline"
                    disabled={disabled}
                    onClick={() => void deleteItem({ environmentId, input: { id: item.id } })}
                  >
                    <T>Forget</T>
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <Aside snapshot={snapshot} />
      {editing === null ? null : (
        <EditLearnedDialog
          initial={editing}
          saveLabel={gt`Remember it`}
          onClose={() => setEditing(null)}
          onSave={({ title, body }) => {
            void decide({
              environmentId,
              input: { proposalId: editing.id, decision: "keep", title, body },
            });
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

export function LearningPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, snapshot, error } = useLearning();
  const reviewedAt = snapshot?.lastReview?.at;
  return (
    <SidebarInset
      {...workspaceAreaProps("learning", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <div className="flex min-w-0 flex-1 items-baseline gap-3">
          <h1 className="text-base font-semibold">
            <T>Daily review</T>
          </h1>
          {reviewedAt === undefined ? null : (
            <span className="truncate text-xs text-muted-foreground">
              {daysAgo(reviewedAt) === 0
                ? gt`Today, ${{ date: day(reviewedAt) }}`
                : daysAgo(reviewedAt) === 1
                  ? gt`Yesterday, ${{ date: day(reviewedAt) }}`
                  : day(reviewedAt)}
            </span>
          )}
        </div>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void navigate({ to: "/settings/learning" })}
        >
          <T>Learning settings</T>
        </Button>
      </WorkspacePageHeader>
      <div className="@container min-h-0 flex-1 overflow-y-auto">
        {environmentId !== null && snapshot !== null ? (
          <Review environmentId={environmentId} snapshot={snapshot} />
        ) : error === null ? null : (
          <p className="p-6 text-sm text-muted-foreground">
            {gt`Learning is not available: ${{ reason: error }}`}
          </p>
        )}
      </div>
    </SidebarInset>
  );
}
