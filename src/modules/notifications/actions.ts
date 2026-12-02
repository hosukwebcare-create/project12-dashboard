"use server";

import { withQuietActionRls } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import { getCtx } from "@/lib/auth/ctx";
import { markAllRead } from "./repo";

export async function markAllReadAction(): Promise<void> {
  return withQuietActionRls(
    async () => {
      const ctx = await getCtx();
      await markAllRead(ctx);
    },
    () => revalidatePath("/", "layout"),
  );
}
