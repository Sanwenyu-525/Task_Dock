export interface GoalManagementCapabilities {
  gameLifecycleStage: boolean;
  playerRequirements: boolean;
  productionItems: boolean;
}

/** Shared project management defaults to common capabilities for unknown kinds. */
export function goalManagementCapabilities(kind: string, requirementsAvailable = true): GoalManagementCapabilities {
  const game = kind === "game";
  return {
    gameLifecycleStage: game,
    playerRequirements: game && requirementsAvailable,
    productionItems: game,
  };
}
