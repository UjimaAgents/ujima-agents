/** "senior-engineer" reads as the first title listed for it, or as "Senior Engineer". */
export function roleTitle(roleName: string, presets: readonly { name: string; title: string }[]) {
  return (
    presets.find((preset) => preset.name === roleName)?.title ??
    roleName.split("-").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ")
  );
}
