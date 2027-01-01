import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection } from "@t3tools/shared/model";
import { useMessages } from "gt-react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { primaryServerProvidersAtom } from "../../state/server";
import { ComposerEffortColumn, describeComposerEffort } from "../chat/ComposerModelEffort";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "../chat/TraitsPicker";

/** The chat's model picker, with its effort column, for the lead. */
export function LeadModelPicker(props: {
  readonly environmentId: EnvironmentId | null;
  readonly value: ModelSelection;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const m = useMessages();
  const settings = usePrimarySettings();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const { instanceId, model, options } = props.value;
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  const traits: TraitsSelectionInput | null = entry
    ? {
        provider: entry.driverKind,
        instanceId,
        models: entry.models,
        model,
        modelOptions: options ?? [],
        allowPromptInjectedEffort: false,
        onModelOptionsChange: (next) =>
          props.onChange(createModelSelection(instanceId, model, next)),
      }
    : null;
  return (
    <ProviderModelPicker
      environmentId={props.environmentId}
      activeInstanceId={instanceId}
      model={model}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={getCustomModelOptionsByInstance(
        settings,
        providers,
        instanceId,
        model,
      )}
      triggerSuffix={describeComposerEffort(traits, "label", "sm", m).suffix}
      effortColumn={<ComposerEffortColumn traits={traits} />}
      onInstanceModelChange={(nextInstance, nextModel) =>
        props.onChange(createModelSelection(nextInstance, nextModel))
      }
    />
  );
}
