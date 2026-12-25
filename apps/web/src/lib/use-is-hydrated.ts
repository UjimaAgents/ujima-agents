import { useSyncExternalStore } from "react";

const subscribe = () => () => undefined;

/** False on the server and in the first render in the browser, which must show the same as the server. */
export function useIsHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
