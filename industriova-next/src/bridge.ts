import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Action, Catalog, ContractTerms, InvitationPreview, PlayerProfileData, Snapshot } from "./types";

function desktop<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) return Promise.reject(new Error("Open Industriova in its Tauri desktop window."));
  return invoke<T>(command, args);
}

export const loadCatalog = () => desktop<Catalog>("game_catalog");
export const loadSnapshot = () => desktop<Snapshot>("game_snapshot");
export const loadPlayerProfile = () => desktop<Omit<PlayerProfileData, "source">>("player_profile");
export const applyAction = (action: Action) => desktop<Snapshot>("game_action", { action });
export const loadContractQuote = (kind: string, products: string[], group: boolean) =>
  desktop<ContractTerms>("contract_quote", { kind, products, group });
export const previewInvitation = (group: string, query: string) =>
  desktop<InvitationPreview>("invitation_preview", { group, query });
