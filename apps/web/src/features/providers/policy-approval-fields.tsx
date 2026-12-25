"use client";

import { Group, Row, Toggle } from "@/components/ui/parts";

export function PolicyToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <Group>
      <Row
        primary={label}
        secondary={description}
        actions={<Toggle label={label} checked={checked} onChange={onChange} />}
      />
    </Group>
  );
}
