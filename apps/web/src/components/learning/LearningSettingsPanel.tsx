import { itemsOfKind, reviewTimeChoices, stepCount } from "@t3tools/client-runtime/learning";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  LearnedItem,
  LearningConfigureInput,
  LearningSnapshot,
} from "@t3tools/contracts/learning";
import { T, useGT } from "gt-react";
import { ListChecksIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { EditLearnedDialog } from "./EditLearnedDialog";
import { useCanChangeLearning, useKindLabel, useLearning } from "./useLearning";

const UNUSED_CHOICES = [30, 90, 180];

function Choice({
  label,
  value,
  choices,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly choices: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      items={choices}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger size="sm" aria-label={label} className="w-auto min-w-0">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {choices.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>
            {choice.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function Panel({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: LearningSnapshot;
}) {
  const gt = useGT();
  const kindLabel = useKindLabel();
  const configure = useAtomCommand(serverEnvironment.configureLearning);
  const saveItem = useAtomCommand(serverEnvironment.saveLearnedItem);
  const deleteItem = useAtomCommand(serverEnvironment.deleteLearnedItem);
  const allowAgain = useAtomCommand(serverEnvironment.allowLearningAgain);
  const forget = useAtomCommand(serverEnvironment.forgetLearning);
  const disabled = !useCanChangeLearning(environmentId);
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [editing, setEditing] = useState<LearnedItem | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const { settings } = snapshot;
  const change = (input: LearningConfigureInput) => void configure({ environmentId, input });
  const save = (item: LearnedItem, patch: Partial<LearnedItem>) =>
    void saveItem({
      environmentId,
      input: {
        id: item.id,
        title: item.title,
        body: item.body,
        enabled: item.enabled,
        ...patch,
      },
    });

  const skipped = projects.filter(({ id }) => settings.skipProjects.includes(id));
  const projectTitle = (folder: string) =>
    projects.find((project) => project.workspaceRoot === folder || project.title === folder)
      ?.title ?? folder;
  const learnedOn = (item: LearnedItem) => {
    const date = item.learnedAt === null ? null : new Date(item.learnedAt);
    return date === null || Number.isNaN(date.getTime())
      ? null
      : new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" }).format(date);
  };
  const used = (item: LearnedItem) =>
    item.usedCount === 1 ? gt`used 1 time` : gt`used ${{ count: item.usedCount }} times`;
  const detail = (item: LearnedItem) => {
    if (item.kind === "skill") {
      const steps = stepCount(item.body);
      return steps === 0 ? used(item) : gt`${{ steps }} steps, ${{ used: used(item) }}`;
    }
    const date = learnedOn(item);
    return date === null ? used(item) : gt`Learned on ${{ date }}, ${{ used: used(item) }}`;
  };

  const rows = (items: ReadonlyArray<LearnedItem>, empty: string): ReactNode =>
    items.length === 0 ? (
      <SettingsRow title={<span className="text-muted-foreground">{empty}</span>} />
    ) : (
      items.map((item) => (
        <SettingsRow
          key={item.id}
          title={
            <span className="flex items-center gap-2 break-words">
              {item.kind === "skill" ? <ListChecksIcon aria-hidden className="size-4" /> : null}
              {item.kind === "rule" && item.project !== null
                ? `${projectTitle(item.project)}: ${item.title}`
                : item.title}
            </span>
          }
          description={detail(item)}
          control={
            <div className="flex items-center gap-3">
              <Switch
                aria-label={gt`Use ${{ title: item.title }}`}
                checked={item.enabled}
                disabled={disabled}
                onCheckedChange={(enabled) => save(item, { enabled })}
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={disabled}
                onClick={() => setEditing(item)}
              >
                {item.kind === "skill" ? <T context="show a skill">Open</T> : <T>Edit</T>}
              </Button>
            </div>
          }
        />
      ))
    );

  return (
    <SettingsPageContainer>
      <SettingsSection
        title={gt`Learn my way`}
        description={gt`Once a day what you wrote to your agents is read, and you are asked what to remember.`}
      >
        <SettingsRow
          title={gt`Learn from my chats`}
          description={gt`Only your own words. Never emails, chats from others, or secrets.`}
          control={
            <Switch
              aria-label={gt`Learn from my chats`}
              checked={settings.enabled}
              disabled={disabled}
              onCheckedChange={(enabled) => change({ enabled })}
            />
          }
        />
        <SettingsRow
          title={gt`Daily review`}
          control={
            <Choice
              label={gt`Daily review`}
              value={settings.reviewTime}
              choices={reviewTimeChoices(settings.reviewTime).map((time) => ({
                value: time,
                label: time,
              }))}
              disabled={disabled}
              onChange={(reviewTime) => change({ reviewTime })}
            />
          }
        />
        <SettingsRow
          title={gt`Before it keeps something`}
          description={gt`It never learns on its own`}
          control={
            <span className="text-sm text-muted-foreground">
              <T>Always ask me</T>
            </span>
          }
        />
        <SettingsRow
          title={gt`Skip these projects`}
          description={
            skipped.length === 0 ? gt`None` : skipped.map(({ title }) => title).join(", ")
          }
          control={
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              onClick={() => setChoosing(true)}
            >
              <T>Edit list</T>
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Behaviours`} description={gt`Small rules every agent follows.`}>
        {rows(itemsOfKind(snapshot, "behaviour"), gt`Nothing yet`)}
      </SettingsSection>
      <SettingsSection
        title={gt`Project rules`}
        description={gt`Used only when an agent works in that project.`}
      >
        {rows(itemsOfKind(snapshot, "rule"), gt`Nothing yet`)}
      </SettingsSection>
      <SettingsSection
        title={gt`Skills`}
        description={gt`Steps you repeat, saved as one thing an agent can do alone.`}
      >
        {rows(itemsOfKind(snapshot, "skill"), gt`Nothing yet`)}
      </SettingsSection>

      {snapshot.rejected.length === 0 ? null : (
        <SettingsSection title={gt`You said no`} description={gt`These are not suggested again.`}>
          {snapshot.rejected.map((item) => (
            <SettingsRow
              key={item.id}
              title={<span className="break-words">{item.title}</span>}
              description={kindLabel(item.kind)}
              control={
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => void allowAgain({ environmentId, input: { id: item.id } })}
                >
                  <T>Allow again</T>
                </Button>
              }
            />
          ))}
        </SettingsSection>
      )}

      <SettingsSection
        title={gt`Clean up`}
        description={gt`Saved as plain files in ${{ folder: snapshot.directory }}`}
      >
        <SettingsRow
          title={gt`Ask about unused rules after`}
          description={gt`You are asked if it should be forgotten`}
          control={
            <Choice
              label={gt`Ask about unused rules after`}
              value={String(settings.unusedAfterDays ?? "none")}
              choices={[
                { value: "none", label: gt`None` },
                ...UNUSED_CHOICES.map((days) => ({
                  value: String(days),
                  label: gt`${{ days }} days`,
                })),
              ]}
              disabled={disabled}
              onChange={(value) =>
                change({ unusedAfterDays: value === "none" ? null : Number(value) })
              }
            />
          }
        />
        <SettingsRow
          title={gt`Forget everything it learned`}
          control={
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={disabled}
              onClick={() => setForgetting(true)}
            >
              <T>Forget</T>
            </Button>
          }
        />
      </SettingsSection>

      {editing === null ? null : (
        <EditLearnedDialog
          initial={editing}
          saveLabel={gt`Save`}
          onClose={() => setEditing(null)}
          onSave={(value) => {
            save(editing, value);
            setEditing(null);
          }}
          onDelete={() => {
            void deleteItem({ environmentId, input: { id: editing.id } });
            setEditing(null);
          }}
        />
      )}
      {!choosing ? null : (
        <Dialog open onOpenChange={setChoosing}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                <T>Skip these projects</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <ul className="grid gap-2">
                {projects.map((project) => (
                  <li key={project.id}>
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={settings.skipProjects.includes(project.id)}
                        onCheckedChange={(checked) =>
                          change({
                            skipProjects: checked
                              ? [...settings.skipProjects, project.id]
                              : settings.skipProjects.filter((id) => id !== project.id),
                          })
                        }
                      />
                      <span className="min-w-0 break-words">{project.title}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </DialogPanel>
            <DialogFooter variant="bare">
              <Button onClick={() => setChoosing(false)}>
                <T>Done</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
      <AlertDialog open={forgetting} onOpenChange={setForgetting}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Forget everything it learned?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Every behaviour, rule and skill is deleted, and the list of what you said no to.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="secondary" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <AlertDialogClose
              render={<Button variant="destructive" />}
              onClick={() => void forget({ environmentId, input: {} })}
            >
              <T>Forget</T>
            </AlertDialogClose>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}

export function LearningSettingsPanel() {
  const { environmentId, snapshot, error } = useLearning();
  return environmentId !== null && snapshot !== null ? (
    <Panel environmentId={environmentId} snapshot={snapshot} />
  ) : (
    <SettingsPageContainer>
      <p className="text-sm text-muted-foreground">{error}</p>
    </SettingsPageContainer>
  );
}
