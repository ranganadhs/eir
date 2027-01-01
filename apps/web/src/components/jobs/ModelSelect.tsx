import { useAtomValue } from "@effect/atom-react";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { primaryServerProvidersAtom } from "../../state/server";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

/** Which agent and model; `empty` names the choice of none. */
export function ModelSelect(props: {
  readonly label: string;
  readonly value: ModelSelection | null;
  readonly empty?: string;
  readonly onChange: (selection: ModelSelection | null) => void;
}) {
  const providers = useAtomValue(primaryServerProvidersAtom);
  const options = [
    ...(props.empty === undefined ? [] : [{ value: "", label: props.empty }]),
    ...providers
      .filter((provider) => provider.enabled && provider.installed)
      .flatMap((provider) =>
        provider.models.map((model) => ({
          value: JSON.stringify([provider.instanceId, model.slug]),
          label: `${provider.displayName ?? provider.instanceId}, ${model.name}`,
        })),
      ),
  ];
  const value = props.value ? JSON.stringify([props.value.instanceId, props.value.model]) : "";
  // A saved choice whose provider is gone or off still reads by name.
  if (props.value && !options.some((option) => option.value === value)) {
    options.push({ value, label: `${props.value.instanceId}, ${props.value.model}` });
  }
  return (
    <Select
      value={value}
      items={options}
      onValueChange={(next) => {
        if (!next) {
          props.onChange(null);
          return;
        }
        const [instanceId, model] = JSON.parse(String(next)) as [string, string];
        props.onChange({ instanceId: ProviderInstanceId.make(instanceId), model });
      }}
    >
      <SelectTrigger size="sm" variant="ghost" aria-label={props.label}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
