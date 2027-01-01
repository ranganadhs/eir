import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useGT } from "gt-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { useToastFailure } from "./jobsUi";
import { ModelSelect } from "./ModelSelect";

/** Puts a job of one task straight into the queue. */
export function NewJobDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onAdded: (jobId: string) => void;
}) {
  const gt = useGT();
  const toastFailure = useToastFailure();
  const add = useAtomCommand(serverEnvironment.addJobTasks, { reportFailure: false });
  const projects = useProjects().filter((project) => project.environmentId === props.environmentId);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [projectId, setProjectId] = useState("");
  const [model, setModel] = useState<ModelSelection | null>(null);
  const [adding, setAdding] = useState(false);
  const [asksFirst, setAsksFirst] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(false);
  const projectItems = [
    { value: "", label: gt`No project` },
    ...projects.map((project) => ({ value: project.id, label: project.title })),
  ];
  const submit = async () => {
    const project = projects.find(({ id }) => id === projectId);
    setAdding(true);
    const result = await add({
      environmentId: props.environmentId,
      input: {
        tasks: [
          {
            title: title.trim(),
            details: details.trim() || title.trim(),
            ...(project ? { projectId: project.id } : {}),
            ...(model ? { modelSelection: model } : {}),
            needsApproval: asksFirst,
            needsCheck,
          },
        ],
      },
    });
    setAdding(false);
    if (result._tag === "Failure") {
      toastFailure(gt`Could not add the job`, result);
      return;
    }
    props.onAdded(result.value.jobId);
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`New job`}</DialogTitle>
          <DialogDescription>
            {gt`It waits in line and starts when memory allows.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <Input
              autoFocus
              aria-label={gt`Title`}
              placeholder={gt`Title`}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <Textarea
              aria-label={gt`What the agent should do`}
              placeholder={gt`What the agent should do`}
              value={details}
              onChange={(event) => setDetails(event.target.value)}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={projectId}
                items={projectItems}
                onValueChange={(next) => setProjectId(String(next ?? ""))}
              >
                <SelectTrigger size="sm" variant="ghost" aria-label={gt`Project`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {projectItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <ModelSelect
                label={gt`Agent`}
                empty={gt`Default agent`}
                value={model}
                onChange={setModel}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={asksFirst} onCheckedChange={(on) => setAsksFirst(on === true)} />
              {gt`Ask me before it starts`}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={needsCheck} onCheckedChange={(on) => setNeedsCheck(on === true)} />
              {gt`Let me check the result before it is done`}
            </label>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="secondary" onClick={props.onClose}>
            {gt`Cancel`}
          </Button>
          <Button disabled={adding || title.trim() === ""} onClick={() => void submit()}>
            {gt`Add to the queue`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
