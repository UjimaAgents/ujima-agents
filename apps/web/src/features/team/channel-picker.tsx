"use client";

export interface ChannelPickerOption {
  id: string;
  name: string;
}

export function ChannelPicker({
  channels,
  selectedIds,
  onChange,
}: {
  channels: ChannelPickerOption[];
  selectedIds: string[];
  onChange: (channelIds: string[]) => void;
}) {
  const toggle = (channelId: string) => {
    onChange(
      selectedIds.includes(channelId)
        ? selectedIds.filter((id) => id !== channelId)
        : [...selectedIds, channelId],
    );
  };

  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 ml-1 font-bold">Channels</legend>
      <div className="flex flex-wrap gap-2">
        {channels.length === 0 ? <p className="ml-1 text-small text-mute">Add a channel first.</p> : null}
        {channels.map((channel) => (
          <label
            key={channel.id}
            className="flex h-10 items-center gap-2 rounded-full bg-fill px-4 text-sub font-bold has-checked:bg-tint-strong has-checked:text-accent-ink"
          >
            <input
              type="checkbox"
              checked={selectedIds.includes(channel.id)}
              onChange={() => toggle(channel.id)}
              className="size-4 accent-accent"
            />
            # {channel.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
