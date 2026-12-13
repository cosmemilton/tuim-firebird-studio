import { cache } from "react";
import { getConsoleStateAction } from "@/actions/console";

// The layout and page share a single snapshot for this server render.
export const getWorkspaceState = cache(getConsoleStateAction);
