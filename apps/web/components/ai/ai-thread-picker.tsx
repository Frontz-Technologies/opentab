"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { History, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AI_CHAT_INPUT_ID } from "@/components/ai/ai-chat-input";
import { cn } from "@/lib/utils";

type AiThreadPickerProps = {
  threads: { id: string; title: string }[];
  activeId: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  /** True while a reply streams: switching then would cut it off. */
  disabled: boolean;
};

export function AiThreadPicker({
  threads,
  activeId,
  onSelect,
  onNew,
  onDelete,
  disabled,
}: AiThreadPickerProps) {
  const t = useTranslations("ai.threads");
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Set when the menu closes because a thread was picked.
  const picked = useRef(false);
  const isSaved = threads.some((thread) => thread.id === activeId);

  return (
    <div className="flex items-center gap-1">
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) picked.current = false;
        }}
      >
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              disabled={disabled}
              aria-label={t("history")}
            />
          }
        >
          <History className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="max-h-80 w-64"
          // After a pick, typing continues in the message input. Without this
          // the menu gives the focus back to the history button, which can
          // take it from the input once the thread has loaded.
          finalFocus={() =>
            picked.current ? document.getElementById(AI_CHAT_INPUT_ID) : true
          }
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t("history")}</DropdownMenuLabel>
          </DropdownMenuGroup>
          {threads.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-on-surface/60">
              {t("empty")}
            </p>
          ) : (
            threads.map((thread) => (
              <DropdownMenuItem
                key={thread.id}
                onClick={() => {
                  picked.current = true;
                  onSelect(thread.id);
                }}
                className={cn(
                  "cursor-pointer",
                  thread.id === activeId && "bg-primary/10 text-primary",
                )}
              >
                <span className="truncate">
                  {thread.title || t("untitled")}
                </span>
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        variant="ghost"
        size="icon"
        disabled={disabled}
        onClick={onNew}
        aria-label={t("newChat")}
      >
        <Plus className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        disabled={disabled || !isSaved}
        onClick={() => setConfirmOpen(true)}
        aria-label={t("delete")}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent
          finalFocus={() => document.getElementById(AI_CHAT_INPUT_ID)}
        >
          <DialogHeader>
            <DialogTitle>{t("deleteTitle")}</DialogTitle>
            <DialogDescription>{t("deleteBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false);
                onDelete(activeId);
              }}
            >
              {t("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
