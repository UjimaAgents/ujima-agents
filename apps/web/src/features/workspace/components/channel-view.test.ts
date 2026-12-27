import { expect, it } from "vitest";
import { firstUnreadId } from "./channel-view";

const message = (id: string, senderId: string) => ({ id, senderId, role: "", name: "", time: "", content: "" });

it("finds the message where you stopped reading", () => {
  const messages = [message("1", "ana"), message("2", "me"), message("3", "ana"), message("4", "ana")];
  expect(firstUnreadId(messages, 2, "me")).toBe("3");
  expect(firstUnreadId(messages, 3, "me")).toBe("1");
  expect(firstUnreadId(messages, 0, "me")).toBeUndefined();
});
