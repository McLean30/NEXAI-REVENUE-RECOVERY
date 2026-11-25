import type { Metadata } from "next";
import { ClientEditor } from "@/components/clients/client-editor";

export const metadata: Metadata = { title: "Add client" };

export default function NewClientPage() {
  return <ClientEditor />;
}
