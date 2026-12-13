export type ProposalId = "A" | "B" | "C";

function choiceKey(projectId: string | null) {
  // Versioned and isolated from scanner settings, project files and production data.
  return "taskdock:component-library:find-sample:v1:" + JSON.stringify(projectId);
}

type StoredProposalChoice = { selected: ProposalId | null; readFailed: boolean };

export function readProposalChoice(projectId: string | null): StoredProposalChoice {
  try {
    const value = localStorage.getItem(choiceKey(projectId));
    return { selected: value === "A" || value === "B" || value === "C" ? value : null, readFailed: false };
  } catch {
    return { selected: null, readFailed: true };
  }
}

export function saveProposalChoice(projectId: string | null, id: ProposalId): boolean {
  try {
    localStorage.setItem(choiceKey(projectId), id);
    return true;
  } catch {
    return false;
  }
}
