"use client";

import type { ReactNode } from "react";
import { Button } from "./button";
import { Modal } from "./modal";
import { Notice } from "./notice";

export function ConfirmDialog({
  isOpen,
  onClose,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  busy = false,
  errorMessage,
  onConfirm,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** The action cannot be undone. */
  danger?: boolean;
  busy?: boolean;
  errorMessage?: string;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      contentClassName="max-w-110"
      footer={
        <>
          <Button kind="soft" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button kind={danger ? "danger" : "main"} busy={busy} onClick={() => void onConfirm()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-mute">{message}</div>
      {errorMessage ? <Notice kind="bad" title={errorMessage} className="mt-4" /> : null}
    </Modal>
  );
}
