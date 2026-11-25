"use client";

import { RotateCcw } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { demoClientStore } from "@/lib/data/demo-client-store";

export function ResetDemoDataButton() {
  const [open, setOpen] = useState(false);
  const { toast } = useToast();
  const cancel = useCallback(() => setOpen(false), []);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} icon={<RotateCcw className="size-4" aria-hidden />}>
        Reset demo data
      </Button>
      <ConfirmDialog
        open={open}
        title="Reset demo data?"
        description="This restores the original fictional clients and discards any demo changes made in this browser."
        confirmLabel="Reset demo data"
        icon={<RotateCcw className="size-5" />}
        onConfirm={() => {
          demoClientStore.reset();
          setOpen(false);
          toast({ tone: "success", title: "Demo data reset", description: "The original fictional clients have been restored." });
        }}
        onCancel={cancel}
      />
    </>
  );
}
